// 地形数学:坡度/坡向/曲率,NaN(无效值)安全。
// 与 GLSL 中 Horn 8 邻域算法保持一致,CPU 侧用于标注布局与测试。

export interface TerrainGradients {
  /** x 方向高程变化率 dz/dx */
  gx: Float32Array;
  /** y 方向高程变化率 dz/dy(屏幕 y 向下) */
  gy: Float32Array;
}

/** Horn 8 邻域梯度,边界/无效值退化为可用邻域的中心差分 */
export function computeGradients(
  data: Float32Array,
  width: number,
  height: number,
  cellSize: number,
): TerrainGradients {
  const gx = new Float32Array(width * height);
  const gy = new Float32Array(width * height);
  const valid = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return NaN;
    return data[y * width + x];
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = data[y * width + x];
      if (Number.isNaN(c)) {
        gx[y * width + x] = NaN;
        gy[y * width + x] = NaN;
        continue;
      }
      // 8 邻域,缺失的用中心值代替(等效于该方向权重归零)
      const nw = fallback(valid(x - 1, y - 1), c);
      const n = fallback(valid(x, y - 1), c);
      const ne = fallback(valid(x + 1, y - 1), c);
      const w = fallback(valid(x - 1, y), c);
      const e = fallback(valid(x + 1, y), c);
      const sw = fallback(valid(x - 1, y + 1), c);
      const s = fallback(valid(x, y + 1), c);
      const se = fallback(valid(x + 1, y + 1), c);
      gx[y * width + x] = ((ne + 2 * e + se) - (nw + 2 * w + sw)) / (8 * cellSize);
      gy[y * width + x] = ((sw + 2 * s + se) - (nw + 2 * n + ne)) / (8 * cellSize);
    }
  }
  return { gx, gy };
}

function fallback(v: number, c: number): number {
  return Number.isNaN(v) ? c : v;
}

/**
 * 坡向(度,北=0 顺时针,标准测绘约定:坡面朝向的水平方向)。
 * 屏幕坐标 y 向下,gx=dz/dx,gy=dz/dy;梯度指向高程升高方向,
 * 其水平方位 atan2(gx, -gy) 指向山脊一侧,坡面朝向反向 180°。
 */
export function aspectDeg(gx: number, gy: number): number {
  let a = (Math.atan2(gx, -gy) * 180) / Math.PI + 180;
  if (a >= 360) a -= 360;
  return a;
}

/** 坡度(度) */
export function slopeDeg(gx: number, gy: number): number {
  return Math.atan(Math.hypot(gx, gy)) * (180 / Math.PI);
}

/**
 * 方位角(度,北=0 顺时针)+ 高度角(度)转单位方向向量。
 * 取光线射向地面的方向,屏幕 y 向下、z 向上。
 */
export function lightDirection(azimuthDeg: number, elevationDeg: number): [number, number, number] {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const x = Math.sin(az) * Math.cos(el);
  const y = -Math.cos(az) * Math.cos(el);
  const z = Math.sin(el);
  return [x, y, z];
}

/** 高斯模糊(可分离),NaN 当作不存在,输出保持 NaN 位置 */
export function gaussianBlur(
  data: Float32Array,
  width: number,
  height: number,
  radius: number,
  sigma: number,
): Float32Array {
  const tmp = new Float32Array(data.length);
  const out = new Float32Array(data.length);
  const k: number[] = [];
  let ksum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    k.push(w);
    ksum += w;
  }
  for (let i = 0; i < k.length; i++) k[i] /= ksum;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (Number.isNaN(data[idx])) {
        tmp[idx] = NaN;
        continue;
      }
      let sum = 0;
      let wsum = 0;
      for (let i = -radius; i <= radius; i++) {
        const xx = x + i;
        if (xx < 0 || xx >= width) continue;
        const v = data[y * width + xx];
        if (!Number.isNaN(v)) {
          sum += v * k[i + radius];
          wsum += k[i + radius];
        }
      }
      tmp[idx] = wsum > 0 ? sum / wsum : NaN;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (Number.isNaN(tmp[idx])) {
        out[idx] = NaN;
        continue;
      }
      let sum = 0;
      let wsum = 0;
      for (let i = -radius; i <= radius; i++) {
        const yy = y + i;
        if (yy < 0 || yy >= height) continue;
        const v = tmp[yy * width + x];
        if (!Number.isNaN(v)) {
          sum += v * k[i + radius];
          wsum += k[i + radius];
        }
      }
      out[idx] = wsum > 0 ? sum / wsum : NaN;
    }
  }
  return out;
}
