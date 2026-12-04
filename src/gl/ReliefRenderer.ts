// WebGL2 晕渲渲染引擎:
//  DEM 切片 -> R32F 纹理数组(带 2px 重叠边带) -> 法线/AO/阴影/合成 四个 pass
//  输出 RGBA8 纹理,可贴预览画布,也可读回用于高分辨率出图。

import type { DemDataset, HillshadeSettings, HypsometrySettings } from '../types';
import { TILE_KEY } from '../types';
import { lightDirection } from '../core/terrainMath';
import { buildRampLUT } from '../core/hypsometry';
import { NODATA_SENTINEL } from './nodata';
import {
  AO_FS,
  COMPOSITE_FS,
  NORMAL_FS,
  QUAD_VS,
  SHADOW_FS,
} from './shaders';

const BORDER = 2;
const MAX_LIGHTS = 6;

interface CompiledProgram {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

export interface RenderTiming {
  normalMs: number;
  aoMs: number;
  shadowMs: number;
  compositeMs: number;
  totalMs: number;
}

export class ReliefRenderer {
  readonly gl: WebGL2RenderingContext;
  private tileTex: WebGLTexture | null = null;
  private waterTex: WebGLTexture | null = null;
  private rampTex: WebGLTexture | null = null;
  private normalTex: WebGLTexture | null = null;
  private aoTex: WebGLTexture | null = null;
  private shadowTex: WebGLTexture | null = null;
  private outTex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer;
  private vao: WebGLVertexArrayObject;
  private programs: Record<'normal' | 'ao' | 'shadow' | 'composite', CompiledProgram>;
  private width = 0;
  private height = 0;
  private tileSize = 0;
  private tilesX = 0;
  private tilesY = 0;
  private lastTiming: RenderTiming = { normalMs: 0, aoMs: 0, shadowMs: 0, compositeMs: 0, totalMs: 0 };

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: false,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2,请使用最新版 Chrome/Edge/Firefox');
    // R32F 纹理需要的浮点支持
    const floatColor = gl.getExtension('EXT_color_buffer_float');
    if (!floatColor) throw new Error('缺少 EXT_color_buffer_float,无法渲染浮点高程纹理');
    gl.getExtension('OES_texture_float_linear');
    this.gl = gl;

    this.fbo = gl.createFramebuffer()!;
    this.vao = this.createQuad();
    this.programs = {
      normal: this.buildProgram(QUAD_VS, NORMAL_FS),
      ao: this.buildProgram(QUAD_VS, AO_FS),
      shadow: this.buildProgram(QUAD_VS, SHADOW_FS),
      composite: this.buildProgram(QUAD_VS, COMPOSITE_FS),
    };
  }

  get timing(): RenderTiming {
    return this.lastTiming;
  }

  private createQuad(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return vao;
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`着色器编译失败: ${log}\n${src.split('\n').slice(0, 30).join('\n')}`);
    }
    return sh;
  }

  private buildProgram(vsSrc: string, fsSrc: string): CompiledProgram {
    const gl = this.gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, this.compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, this.compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.bindAttribLocation(prog, 0, 'a_pos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`着色器链接失败: ${gl.getProgramInfoLog(prog)}`);
    }
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(prog, i)!;
      uniforms.set(info.name, gl.getUniformLocation(prog, info.name));
    }
    return { program: prog, uniforms };
  }

  private u(p: CompiledProgram, name: string): WebGLUniformLocation | null {
    const loc = p.uniforms.get(name);
    return loc ?? null;
  }

  /** 上传/重建 DEM 纹理数组(切片带 2px 重叠边带) */
  uploadDem(dataset: DemDataset): void {
    const gl = this.gl;
    this.width = dataset.width;
    this.height = dataset.height;
    this.tileSize = dataset.tileSize;
    this.tilesX = dataset.tilesX;
    this.tilesY = dataset.tilesY;
    const layerCount = this.tilesX * this.tilesY;
    const texW = this.tileSize + BORDER * 2;
    const texH = this.tileSize + BORDER * 2;

    if (this.tileTex) gl.deleteTexture(this.tileTex);
    this.tileTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tileTex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R32F, texW, texH, layerCount);
    // 高程用 NEAREST:片元着色器内自行做 8 邻域 Horn 梯度;
    // LINEAR 会把无效值哨兵与有效高程插值,导致无效判定扩散到全图
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 边带外填充无效值哨兵(部分 GPU 会把 NaN 归零,不能用 NaN)
    const layer = new Float32Array(texW * texH).fill(NODATA_SENTINEL);
    for (let ty = 0; ty < this.tilesY; ty++) {
      for (let tx = 0; tx < this.tilesX; tx++) {
        const tile = dataset.tiles.get(TILE_KEY(tx, ty));
        if (!tile) continue;
        layer.fill(NODATA_SENTINEL);
        const baseX = tx * this.tileSize;
        const baseY = ty * this.tileSize;
        // 边带:从邻接切片复制,边缘外保持哨兵(着色器内回退中心值)
        for (let ly = -BORDER; ly < tile.height + BORDER; ly++) {
          for (let lx = -BORDER; lx < tile.width + BORDER; lx++) {
            const gx = baseX + lx;
            const gy = baseY + ly;
            if (gx < 0 || gy < 0 || gx >= this.width || gy >= this.height) continue;
            const ntx = Math.min(this.tilesX - 1, Math.floor(gx / this.tileSize));
            const nty = Math.min(this.tilesY - 1, Math.floor(gy / this.tileSize));
            const neighbor = dataset.tiles.get(TILE_KEY(ntx, nty));
            if (!neighbor) continue;
            const lx2 = gx - ntx * this.tileSize;
            const ly2 = gy - nty * this.tileSize;
            const v = neighbor.data[ly2 * neighbor.width + lx2];
            layer[(ly + BORDER) * texW + (lx + BORDER)] = Number.isNaN(v) ? NODATA_SENTINEL : v;
          }
        }
        const layerIndex = ty * this.tilesX + tx;
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY, 0,
          0, 0, layerIndex,
          texW, texH, 1,
          gl.RED, gl.FLOAT, layer,
        );
      }
    }

    this.uploadWaterMask(dataset);
    this.ensureTargets();
  }

  private uploadWaterMask(dataset: DemDataset): void {
    const gl = this.gl;
    if (this.waterTex) gl.deleteTexture(this.waterTex);
    this.waterTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.waterTex);
    const rgba = new Uint8Array(this.width * this.height * 4);
    for (let i = 0; i < dataset.waterMask.length; i++) {
      rgba[i * 4] = dataset.waterMask[i] ? 255 : 0;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  uploadRamp(settings: HypsometrySettings): void {
    const gl = this.gl;
    if (!this.rampTex) {
      this.rampTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    const lut = buildRampLUT(settings.stops, settings.min, settings.max);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, lut);
  }

  private makeFloatTex(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.width, this.height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private ensureTargets(): void {
    const gl = this.gl;
    if (this.normalTex) gl.deleteTexture(this.normalTex);
    if (this.aoTex) gl.deleteTexture(this.aoTex);
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    if (this.outTex) gl.deleteTexture(this.outTex);
    this.normalTex = this.makeFloatTex();
    this.aoTex = this.makeFloatTex();
    this.shadowTex = this.makeFloatTex();
    this.outTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.outTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private bindFBO(tex: WebGLTexture): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, this.width, this.height);
  }

  private commonUniforms(p: CompiledProgram, dataset: DemDataset, hs: HillshadeSettings): void {
    const gl = this.gl;
    gl.uniform2f(this.u(p, 'u_demSize'), this.width, this.height);
    gl.uniform1f(this.u(p, 'u_tileSize'), this.tileSize);
    gl.uniform1f(this.u(p, 'u_border'), BORDER);
    gl.uniform1f(this.u(p, 'u_cellSize'), dataset.cellSize);
    gl.uniform1f(this.u(p, 'u_zScale'), hs.verticalExaggeration / Math.max(dataset.cellSize, 1e-6));
    gl.uniform2i(this.u(p, 'u_tilesGrid'), this.tilesX, this.tilesY);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tileTex);
    gl.uniform1i(this.u(p, 'u_tiles'), 0);
  }

  /** 执行完整渲染管线,结果保留在 outTex;同时返回各 pass 耗时 */
  render(dataset: DemDataset, hs: HillshadeSettings, hypso: HypsometrySettings): RenderTiming {
    const gl = this.gl;
    const t0 = performance.now();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // Pass 1 法线
    const tn0 = performance.now();
    const pn = this.programs.normal;
    gl.useProgram(pn.program);
    this.bindFBO(this.normalTex!);
    this.commonUniforms(pn, dataset, hs);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const tn1 = performance.now();

    // Pass 2 AO
    const ta0 = performance.now();
    const pa = this.programs.ao;
    gl.useProgram(pa.program);
    this.bindFBO(this.aoTex!);
    this.commonUniforms(pa, dataset, hs);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    gl.uniform1i(this.u(pa, 'u_normalTex'), 1);
    gl.uniform1i(this.u(pa, 'u_radius'), hs.aoRadius);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const ta1 = performance.now();

    // Pass 3 阴影(取最强启用光为主光)
    const ts0 = performance.now();
    const ps = this.programs.shadow;
    gl.useProgram(ps.program);
    this.bindFBO(this.shadowTex!);
    this.commonUniforms(ps, dataset, hs);
    const sun = this.dominantLight(hs);
    gl.uniform3f(this.u(ps, 'u_sunDir'), sun[0], sun[1], sun[2]);
    gl.uniform1i(this.u(ps, 'u_step'), hs.shadowStep);
    gl.uniform1i(this.u(ps, 'u_maxDist'), hs.shadowMaxDist);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const ts1 = performance.now();

    // Pass 4 合成
    const tc0 = performance.now();
    const pc = this.programs.composite;
    gl.useProgram(pc.program);
    this.bindFBO(this.outTex!);
    this.commonUniforms(pc, dataset, hs);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    gl.uniform1i(this.u(pc, 'u_normalTex'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.aoTex);
    gl.uniform1i(this.u(pc, 'u_aoTex'), 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.uniform1i(this.u(pc, 'u_shadowTex'), 3);
    this.uploadRamp(hypso);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.uniform1i(this.u(pc, 'u_rampTex'), 4);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.waterTex);
    gl.uniform1i(this.u(pc, 'u_waterMaskTex'), 5);

    const lights = hs.lights.filter((l) => l.enabled).slice(0, MAX_LIGHTS);
    const dirs = new Float32Array(MAX_LIGHTS * 3);
    const weights = new Float32Array(MAX_LIGHTS);
    lights.forEach((l, i) => {
      const d = lightDirection(l.azimuth, l.elevation);
      dirs[i * 3] = d[0];
      dirs[i * 3 + 1] = d[1];
      dirs[i * 3 + 2] = d[2];
      weights[i] = l.intensity;
    });
    gl.uniform1i(this.u(pc, 'u_lightCount'), lights.length);
    gl.uniform3fv(this.u(pc, 'u_lights'), dirs);
    gl.uniform1fv(this.u(pc, 'u_intensity'), weights);
    gl.uniform1f(this.u(pc, 'u_ambient'), hs.ambient);
    gl.uniform1f(this.u(pc, 'u_aspectAdaptive'), hs.aspectAdaptive);
    gl.uniform1f(this.u(pc, 'u_shadowStrength'), hs.shadow);
    gl.uniform1f(this.u(pc, 'u_aoStrength'), hs.ao);
    gl.uniform1f(this.u(pc, 'u_contrast'), hs.contrast);
    gl.uniform1f(this.u(pc, 'u_brightness'), hs.brightness);
    gl.uniform1f(this.u(pc, 'u_hypsoBlend'), hypso.blend);
    gl.uniform1i(this.u(pc, 'u_hypsoEnabled'), hypso.enabled ? 1 : 0);
    gl.uniform2f(this.u(pc, 'u_rampRange'), hypso.min, hypso.max);
    gl.uniform3f(this.u(pc, 'u_waterColor'), hypso.waterColor[0], hypso.waterColor[1], hypso.waterColor[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const tc1 = performance.now();

    const t1 = performance.now();
    this.lastTiming = {
      normalMs: tn1 - tn0,
      aoMs: ta1 - ta0,
      shadowMs: ts1 - ts0,
      compositeMs: tc1 - tc0,
      totalMs: t1 - t0,
    };
    return this.lastTiming;
  }

  private dominantLight(hs: HillshadeSettings): [number, number, number] {
    const enabled = hs.lights.filter((l) => l.enabled);
    if (enabled.length === 0) return lightDirection(315, 45);
    const top = [...enabled].sort((a, b) => b.intensity - a.intensity)[0];
    return lightDirection(top.azimuth, top.elevation);
  }

  /** 把结果纹理 blit 到默认帧缓冲(canvas 显示) */
  blitToCanvas(target: HTMLCanvasElement): void {
    const gl = this.gl;
    target.width = this.width;
    target.height = this.height;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.outTex, 0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** 分块读回像素,避免大尺寸时的分配卡顿;返回自下而上的 RGBA */
  readPixelsRGBA(tilePx = 1024): Uint8Array {
    const gl = this.gl;
    this.bindFBO(this.outTex!);
    const out = new Uint8Array(this.width * this.height * 4);
    const rows = Math.ceil(this.height / tilePx);
    const cols = Math.ceil(this.width / tilePx);
    const buf = new Uint8Array(tilePx * tilePx * 4);
    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        const x0 = rx * tilePx;
        const y0 = ry * tilePx;
        const w = Math.min(tilePx, this.width - x0);
        const h = Math.min(tilePx, this.height - y0);
        gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        // 翻转 Y 写入
        for (let row = 0; row < h; row++) {
          const srcStart = row * w * 4;
          const dstY = this.height - 1 - (y0 + row);
          out.set(buf.subarray(srcStart, srcStart + w * 4), (dstY * this.width + x0) * 4);
        }
      }
    }
    return out;
  }

  get outputTexture(): WebGLTexture | null {
    return this.outTex;
  }

  dispose(): void {
    const gl = this.gl;
    [this.tileTex, this.waterTex, this.rampTex, this.normalTex, this.aoTex, this.shadowTex, this.outTex]
      .filter(Boolean)
      .forEach((t) => gl.deleteTexture(t));
    gl.deleteFramebuffer(this.fbo);
    gl.deleteVertexArray(this.vao);
    Object.values(this.programs).forEach((p) => gl.deleteProgram(p.program));
  }
}
