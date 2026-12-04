import type { ColorStop } from '../types';

/** 测绘常用分层设色默认色带(低地→高山),高程在使用时按 DEM 范围归一化 */
export const DEFAULT_COLOR_STOPS: Array<{ t: number; color: [number, number, number]; name: string }> = [
  { t: 0.0, color: [0.16, 0.32, 0.18], name: '低谷深绿' },
  { t: 0.18, color: [0.36, 0.55, 0.29], name: '丘陵浅绿' },
  { t: 0.38, color: [0.72, 0.68, 0.42], name: '低山黄绿' },
  { t: 0.58, color: [0.76, 0.55, 0.34], name: '中山棕褐' },
  { t: 0.78, color: [0.62, 0.45, 0.38], name: '高山深棕' },
  { t: 0.92, color: [0.86, 0.84, 0.8], name: '裸岩浅灰' },
  { t: 1.0, color: [0.97, 0.98, 1.0], name: '雪线白' },
];

export function makeDefaultStops(min: number, max: number): ColorStop[] {
  return DEFAULT_COLOR_STOPS.map((s, i) => ({
    id: `stop-${i}`,
    elevation: min + s.t * (max - min),
    color: s.color,
  }));
}

/** 线性插值颜色带,返回 0~255 RGB;NaN 返回 null(无效值) */
export function sampleColorRamp(
  stops: ColorStop[],
  elevation: number,
): [number, number, number] | null {
  if (Number.isNaN(elevation)) return null;
  const sorted = [...stops].sort((a, b) => a.elevation - b.elevation);
  if (sorted.length === 0) return [128, 128, 128];
  if (elevation <= sorted[0].elevation) return scale255(sorted[0].color);
  if (elevation >= sorted[sorted.length - 1].elevation) return scale255(sorted[sorted.length - 1].color);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (elevation >= a.elevation && elevation <= b.elevation) {
      const t = (elevation - a.elevation) / Math.max(1e-9, b.elevation - a.elevation);
      return [
        Math.round((a.color[0] + (b.color[0] - a.color[0]) * t) * 255),
        Math.round((a.color[1] + (b.color[1] - a.color[1]) * t) * 255),
        Math.round((a.color[2] + (b.color[2] - a.color[2]) * t) * 255),
      ];
    }
  }
  return scale255(sorted[sorted.length - 1].color);
}

function scale255(c: [number, number, number]): [number, number, number] {
  return [Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255)];
}

/** 给 GLSL 的 256 级查找表(平滑过渡在 shader 内也会再做一次 mix) */
export function buildRampLUT(
  stops: ColorStop[],
  min: number,
  max: number,
): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const e = min + (i / 255) * (max - min);
    const c = sampleColorRamp(stops, e) ?? [0, 0, 0];
    lut[i * 3] = c[0];
    lut[i * 3 + 1] = c[1];
    lut[i * 3 + 2] = c[2];
  }
  return lut;
}
