import type { DemOverview } from '../types';

/**
 * 构建降采样概览:块内有效值求平均,全无效块记 NaN。
 * 概览用于标注布局、三维预览和性能基准。
 */
export function buildOverview(
  data: Float32Array,
  width: number,
  height: number,
  targetMax = 512,
): DemOverview {
  let factor = 1;
  while (Math.ceil(width / factor) > targetMax || Math.ceil(height / factor) > targetMax) {
    factor *= 2;
  }
  const ow = Math.ceil(width / factor);
  const oh = Math.ceil(height / factor);
  const out = new Float32Array(ow * oh);

  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let sum = 0;
      let n = 0;
      const y0 = oy * factor;
      const x0 = ox * factor;
      const y1 = Math.min(height, y0 + factor);
      const x1 = Math.min(width, x0 + factor);
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const v = data[row + x];
          if (!Number.isNaN(v)) {
            sum += v;
            n++;
          }
        }
      }
      out[oy * ow + ox] = n > 0 ? sum / n : NaN;
    }
  }
  return { width: ow, height: oh, factor, cellSize: factor, data: out };
}
