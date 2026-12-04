// 无效值哨兵:R32F 纹理在部分 GPU/ANGLE 后端会把 NaN 静默归零,
// 不能依赖 isnan() 判断,因此用真实地形不可能出现的极小值显式标记无效像元。
export const NODATA_SENTINEL = -1e9;

/** CPU 高程数组(可能含 NaN)转成可安全上传 GPU 的哨兵数组 */
export function toGpuElevation(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = Number.isNaN(v) ? NODATA_SENTINEL : v;
  }
  return out;
}
