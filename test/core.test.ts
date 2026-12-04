import { describe, expect, it } from 'vitest';
import { generateSyntheticTerrain } from '../src/data/syntheticDem';
import { buildOverview } from '../src/core/overview';
import { aspectDeg, computeGradients, lightDirection, slopeDeg } from '../src/core/terrainMath';
import { extractAndFlattenLakes } from '../src/core/water';
import { buildRampLUT, makeDefaultStops, sampleColorRamp } from '../src/core/hypsometry';
import { autoPlaceLabels, flowAccumulation, ridgeStrength } from '../src/core/labelLayout';
import { sliceIntoTiles, elevationStats } from '../src/data/tileUtils';

describe('合成 DEM 生成器', () => {
  it('生成指定尺寸且含山脊/河谷/湖泊/无效值', () => {
    const t = generateSyntheticTerrain(512, 512, 7);
    expect(t.data.length).toBe(512 * 512);
    let nan = 0;
    let water = 0;
    for (let i = 0; i < t.data.length; i++) {
      if (Number.isNaN(t.data[i])) nan++;
      if (t.waterMask[i]) water++;
    }
    expect(nan).toBeGreaterThan(512 * 512 * 0.01); // 有空洞
    expect(water).toBeGreaterThan(200);           // 有湖
    expect(t.riverCenterlines.length).toBe(2);
    const stats = elevationStats(t.data);
    expect(stats.max).toBeGreaterThan(1500);      // 有高山
    expect(stats.min).toBeLessThan(300);          // 有低谷
  });

  it('同一种子结果确定性一致', () => {
    const a = generateSyntheticTerrain(256, 256, 99);
    const b = generateSyntheticTerrain(256, 256, 99);
    expect(a.data.every((v, i) => (Number.isNaN(v) && Number.isNaN(b.data[i])) || v === b.data[i])).toBe(true);
  });
});

describe('概览降采样', () => {
  it('NaN 块正确传播,尺寸向上取整', () => {
    const data = new Float32Array(100 * 100);
    data.fill(10);
    data.fill(NaN, 0, 4 * 100); // 前 4 行无效(对应 factor=4 的整块)
    const ov = buildOverview(data, 100, 100, 25);
    expect(ov.factor).toBe(4);
    expect(ov.width).toBe(25);
    expect(ov.height).toBe(25);
    expect(ov.data[0]).toBeNaN();
    expect(ov.data[ov.width + 1]).toBe(10);
  });
});

describe('地形梯度/坡向/光源', () => {
  it('朝北坡面的坡向为 0°,朝东坡面为 90°', () => {
    const w = 5;
    const h = 5;
    const data = new Float32Array(w * h);
    // 南高北低(y 越大越高) -> 坡面朝北
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = y * 10;
    const g = computeGradients(data, w, h, 1);
    const c = 2 * w + 2;
    expect(aspectDeg(g.gx[c], g.gy[c])).toBeCloseTo(0, 0);
    expect(slopeDeg(g.gx[c], g.gy[c])).toBeCloseTo(84.3, 0);

    // 西高东低 -> 朝东坡
    const data2 = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data2[y * w + x] = (w - x) * 10;
    const g2 = computeGradients(data2, w, h, 1);
    expect(aspectDeg(g2.gx[c], g2.gy[c])).toBeCloseTo(90, 0);
  });

  it('光源向量单位化且方向约定正确(西北主光 x<0,y<0)', () => {
    const [x, y, z] = lightDirection(315, 45);
    expect(x).toBeCloseTo(-0.5, 2);
    expect(y).toBeCloseTo(-0.5, 2);
    expect(z).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('NaN 邻域不污染中心梯度', () => {
    const data = new Float32Array([NaN, 5, NaN, 4, 5, 6, NaN, 5, NaN]);
    const g = computeGradients(data, 3, 3, 1);
    const c = 4;
    expect(Number.isFinite(g.gx[c])).toBe(true);
    expect(Number.isFinite(g.gy[c])).toBe(true);
  });
});

describe('湖盆提取与压平', () => {
  it('连通洼地被压平且小噪声块被过滤', () => {
    const w = 10;
    const h = 10;
    const data = new Float32Array(w * h).fill(100);
    // 大洼地 3x3
    for (let y = 3; y < 6; y++) for (let x = 3; x < 6; x++) data[y * w + x] = 20;
    // 孤立单格低值(应被 minCells 过滤)
    data[8 * w + 8] = 10;
    const r = extractAndFlattenLakes(data, w, h, 60, 4);
    expect(r.lakeCount).toBe(1);
    expect(r.waterMask[4 * w + 4]).toBe(1);
    expect(r.waterMask[8 * w + 8]).toBe(0);
    // 压平后洼地内部高程一致
    const level = data[4 * w + 4];
    expect(data[3 * w + 3]).toBe(level);
    expect(data[5 * w + 5]).toBe(level);
  });
});

describe('分层设色', () => {
  it('颜色带单调插值且无效值返回 null', () => {
    const stops = makeDefaultStops(0, 1000);
    const low = sampleColorRamp(stops, 0)!;
    const high = sampleColorRamp(stops, 1000)!;
    // 低地为深绿(G 占主导),高山雪线趋近白色(三通道都很高)
    expect(low[1]).toBeGreaterThan(low[0]);
    expect(high[0]).toBeGreaterThan(230);
    expect(high[2]).toBeGreaterThan(230);
    const mid = sampleColorRamp(stops, 500)!;
    expect(mid.every((v) => v >= 0 && v <= 255)).toBe(true);
    expect(sampleColorRamp(stops, NaN)).toBeNull();
  });

  it('LUT 长度为 256*3 且无写越界', () => {
    const lut = buildRampLUT(makeDefaultStops(0, 2000), 0, 2000);
    expect(lut.length).toBe(256 * 3);
    expect(lut[0]).toBeGreaterThan(0);
    expect(lut[255 * 3 + 2]).toBeGreaterThan(200);
  });
});

describe('切片与统计', () => {
  it('边缘切片尺寸正确且可还原', () => {
    const w = 600;
    const h = 300;
    const full = Float32Array.from({ length: w * h }, (_, i) => i % 997);
    const { tiles, tilesX, tilesY } = sliceIntoTiles(full, w, h, 256);
    expect(tilesX).toBe(3);
    expect(tilesY).toBe(2);
    const corner = tiles.get('2/1')!;
    expect(corner.width).toBe(88);
    expect(corner.height).toBe(44);
    expect(corner.data[corner.height - 1 * 0 - 1]).toBeDefined();
  });
});

describe('水文与标注布局', () => {
  it('汇流累积在沟谷处高于两侧山坡', () => {
    const w = 40;
    const h = 40;
    const data = new Float32Array(w * h);
    // 中间一条南北向沟谷(x=20 最低)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data[y * w + x] = Math.abs(x - 20) * 8 + (h - y) * 2;
      }
    }
    const ov = buildOverview(data, w, h, 64);
    const acc = flowAccumulation(ov);
    const valley = acc[20 * ov.width + 20];
    const slope = acc[20 * ov.width + 5];
    expect(valley).toBeGreaterThan(slope * 2);
  });

  it('脊线强度在隆起处为正且有限', () => {
    const w = 32;
    const h = 32;
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data[y * w + x] = 500 - Math.abs(x - 16) * 20 + y;
      }
    }
    const ov = buildOverview(data, w, h, 64);
    const r = ridgeStrength(ov);
    expect(r[16 * w + 16]).toBeGreaterThan(0);
    let finite = 0;
    for (const v of r) if (Number.isFinite(v)) finite++;
    expect(finite).toBeGreaterThan(w * h * 0.8);
  });

  it('自动标注数量受控、角度在 [-90,90] 且不越界', () => {
    const t = generateSyntheticTerrain(300, 300, 3);
    const ov = buildOverview(t.data, 300, 300, 128);
    const labels = autoPlaceLabels(ov, {
      mountainCount: 5,
      riverCount: 4,
      mountainNamePool: ['甲山', '乙峰', '丙岭', '丁岩', '戊梁'],
      riverNamePool: ['甲河', '乙溪', '丙沟', '丁水'],
      padding: 1,
    });
    expect(labels.filter((l) => l.kind === 'mountain').length).toBeLessThanOrEqual(5);
    expect(labels.filter((l) => l.kind === 'river').length).toBeLessThanOrEqual(4);
    for (const l of labels) {
      expect(l.angle).toBeGreaterThanOrEqual(-90);
      expect(l.angle).toBeLessThanOrEqual(90);
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.x).toBeLessThanOrEqual(300);
    }
  });
});
