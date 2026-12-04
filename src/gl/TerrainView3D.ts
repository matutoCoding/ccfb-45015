// 三维地形预览:概览网格构网,鼠标拖拽轨道旋转,滚轮缩放。
// 仅用于立体查看,不参与二维出图。

import type { DemDataset } from '../types';

const VS = `#version 300 es
in vec2 a_grid;       // 网格归一化坐标 0~1
uniform sampler2D u_dem;
uniform vec2 u_size;
uniform mat4 u_mvp;
uniform float u_elevNorm; // 高程归一化系数
uniform float u_min;
out float v_h;
out vec3 v_normal;
out float v_valid;
void main() {
  vec2 uv = a_grid;
  float raw = texture(u_dem, uv).r;
  v_valid = raw < u_min - 1000.0 ? 0.0 : 1.0;
  float h = v_valid > 0.5 ? raw : u_min;
  v_h = h;
  float x = (uv.x - 0.5) * u_size.x;
  float y = (0.5 - uv.y) * u_size.y;
  vec3 pos = vec3(x, y, (h - u_min) * u_elevNorm);
  // 数值法线
  float hl = texture(u_dem, uv - vec2(1.0 / u_size.x, 0.0)).r;
  float hr = texture(u_dem, uv + vec2(1.0 / u_size.x, 0.0)).r;
  float hd = texture(u_dem, uv + vec2(0.0, 1.0 / u_size.y)).r;
  float hu = texture(u_dem, uv - vec2(0.0, 1.0 / u_size.y)).r;
  hl = hl < u_min - 1000.0 ? h : hl;
  hr = hr < u_min - 1000.0 ? h : hr;
  hd = hd < u_min - 1000.0 ? h : hd;
  hu = hu < u_min - 1000.0 ? h : hu;
  v_normal = normalize(vec3(hl - hr, hd - hu, 2.0 / max(u_elevNorm, 1e-6)));
  gl_Position = u_mvp * vec4(pos, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in float v_h;
in vec3 v_normal;
in float v_valid;
uniform vec3 u_light;
uniform vec3 u_low;
uniform vec3 u_high;
uniform float u_min;
uniform float u_max;
out vec4 outColor;
void main() {
  if (v_valid < 0.5) {
    outColor = vec4(0.82, 0.84, 0.86, 1.0);
    return;
  }
  float diff = max(dot(normalize(v_normal), normalize(u_light)), 0.0);
  float t = clamp((v_h - u_min) / max(u_max - u_min, 1e-6), 0.0, 1.0);
  vec3 base = mix(u_low, u_high, t);
  outColor = vec4(base * (0.35 + 0.75 * diff), 1.0);
}`;

function mat4Perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4RotateY(rad: number): Float32Array {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}

function mat4RotateX(rad: number): Float32Array {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

export class TerrainView3D {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private demTex: WebGLTexture | null = null;
  private vbo: WebGLBuffer | null = null;
  private ibo: WebGLBuffer | null = null;
  private dataset: DemDataset | null = null;
  private yaw = -0.7;
  private pitch = 0.45;
  private distance = 1.4;
  private raf = 0;
  private u: Record<string, WebGLUniformLocation | null> = {};

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('三维预览需要 WebGL2');
    this.gl = gl;
    this.program = this.link(VS, FS);
    this.vao = gl.createVertexArray()!;
    this.bindEvents();
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error');
    }
    return sh;
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_grid');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
    }
    gl.useProgram(p);
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(p, i)!;
      this.u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return p;
  }

  setDataset(dataset: DemDataset): void {
    this.dataset = dataset;
    const gl = this.gl;
    const ov = dataset.overview;
    if (this.demTex) gl.deleteTexture(this.demTex);
    this.demTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.demTex);
    // NaN 用极负值替代上传(R32F),着色器内再还原
    const safe = new Float32Array(ov.data.length);
    for (let i = 0; i < ov.data.length; i++) {
      safe[i] = Number.isNaN(ov.data[i]) ? dataset.min - 1e6 : ov.data[i];
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, ov.width, ov.height, 0, gl.RED, gl.FLOAT, safe);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 网格顶点(每个概览格网一个顶点);复用 buffer,重复加载不泄漏
    gl.bindVertexArray(this.vao);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const grid: number[] = [];
    for (let y = 0; y < ov.height; y++) {
      for (let x = 0; x < ov.width; x++) {
        grid.push((x + 0.5) / ov.width, (y + 0.5) / ov.height);
      }
    }
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(grid), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    if (this.ibo) gl.deleteBuffer(this.ibo);
    this.ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const idx: number[] = [];
    for (let y = 0; y < ov.height - 1; y++) {
      for (let x = 0; x < ov.width - 1; x++) {
        const a = y * ov.width + x;
        const b = a + 1;
        const c = a + ov.width;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    this.indexCount = idx.length;
    this.render();
  }

  private indexCount = 0;

  private bindEvents(): void {
    let dragging = false;
    let lx = 0;
    let ly = 0;
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lx = e.clientX;
      ly = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw += (e.clientX - lx) * 0.008;
      this.pitch = Math.max(0.08, Math.min(1.3, this.pitch + (e.clientY - ly) * 0.006));
      lx = e.clientX;
      ly = e.clientY;
      this.render();
    });
    this.canvas.addEventListener('pointerup', () => (dragging = false));
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.distance = Math.max(0.7, Math.min(4, this.distance + e.deltaY * 0.0012));
      this.render();
    }, { passive: false });
  }

  render(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.draw());
  }

  private draw(): void {
    const ds = this.dataset;
    if (!ds || !this.demTex) return;
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.floor(this.canvas.clientWidth * dpr);
    const h = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.93, 0.95, 0.97, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.demTex);
    gl.uniform1i(this.u.u_dem, 0);

    const ov = ds.overview;
    const aspect = w / h;
    const proj = mat4Perspective((45 * Math.PI) / 180, aspect, 1, 10000);
    const rot = mat4Multiply(mat4RotateX(this.pitch), mat4RotateY(this.yaw));
    const scale = Math.max(ov.width, ov.height);
    const eye: Float32Array = new Float32Array([...rot.slice(0, 3), ...rot.slice(4, 7), ...rot.slice(8, 11)]);
    // 平移:把相机沿旋转后的 -z 拉开
    const view = new Float32Array(rot);
    view[12] = 0;
    view[13] = 0;
    view[14] = -scale * this.distance;
    const mvp = mat4Multiply(proj, view);
    void eye;

    gl.uniform2f(this.u.u_size, ov.width, ov.height);
    gl.uniform1f(this.u.u_elevNorm, scale / Math.max(ds.max - ds.min, 1));
    gl.uniformMatrix4fv(this.u.u_mvp, false, mvp);
    gl.uniform3f(this.u.u_light, -0.5, -0.6, 0.8);
    gl.uniform3f(this.u.u_low, 0.25, 0.45, 0.25);
    gl.uniform3f(this.u.u_high, 0.75, 0.68, 0.6);
    gl.uniform1f(this.u.u_min, ds.min);
    gl.uniform1f(this.u.u_max, ds.max);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
  }

  dispose(): void {
    if (this.demTex) this.gl.deleteTexture(this.demTex);
    if (this.vbo) this.gl.deleteBuffer(this.vbo);
    if (this.ibo) this.gl.deleteBuffer(this.ibo);
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    cancelAnimationFrame(this.raf);
  }
}
