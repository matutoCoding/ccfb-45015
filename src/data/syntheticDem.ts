// 测试用合成 DEM:确定性值噪声 + 山脊噪声 + 蜿蜒河谷下切 + 湖盆填充
// 含一块无效值区域,用于验证 nodata 处理。纯函数,无 DOM 依赖,可单测。

export interface SyntheticTerrain {
  width: number;
  height: number;
  cellSize: number;
  /** 高程,无效值为 NaN */
  data: Float32Array;
  waterMask: Uint8Array;
  /** 每个水面格网的压平高程(本生成器只有一个湖,全湖同值) */
  waterLevel: Float32Array;
  noDataValue: number;
  /** 河谷中心线(像素坐标折线),供水系标注测试 */
  riverCenterlines: Array<Array<[number, number]>>;
  lakeLevel: number;
}

/** 整数格网确定性哈希 -> [0,1) */
function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695040) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 双线性平滑值噪声,输出 [0,1) */
function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const v00 = hash2(ix, iy, seed);
  const v10 = hash2(ix + 1, iy, seed);
  const v01 = hash2(ix, iy + 1, seed);
  const v11 = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(v00, v10, fx), lerp(v01, v11, fx), fy);
}

/** 分形布朗运动,叠加 5 个倍频 */
function fbm(x: number, y: number, seed: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(x * freq, y * freq, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** 山脊噪声:1-|噪声| 产生锐利脊线 */
function ridgedFbm(x: number, y: number, seed: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(valueNoise(x * freq, y * freq, seed + o * 71) * 2 - 1);
    sum += amp * n * n;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

/** 点到折线的最近距离(像素) */
function distToPolyline(x: number, y: number, line: Array<[number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-9;
    let t = ((x - ax) * dx + (y - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d = Math.hypot(x - px, y - py);
    if (d < best) best = d;
  }
  return best;
}

export function generateSyntheticTerrain(width = 2048, height = 2048, seed = 42): SyntheticTerrain {
  const data = new Float32Array(width * height);
  const cellSize = 30; // 30m 像元
  const base = Math.min(width, height);

  // 两条蜿蜒干流(自北向南 / 自西向东)
  const riverA: Array<[number, number]> = [];
  const riverB: Array<[number, number]> = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    riverA.push([width * (0.28 + 0.06 * Math.sin(t * 7 + 1.3)), t * height]);
    riverB.push([t * width, height * (0.62 + 0.07 * Math.sin(t * 6 + 0.4))]);
  }

  // 一条显著山脊(与干流走向不同,便于检验标注不压山脊)
  const ridge: Array<[number, number]> = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    ridge.push([width * (0.62 + 0.1 * Math.sin(t * 5 + 2.1)), t * height]);
  }

  const lakeCx = width * 0.78;
  const lakeCy = height * 0.8;
  const lakeRx = width * 0.13;
  const lakeRy = height * 0.1;
  const lakeLevel = 520;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = x / base;
      const ny = y / base;

      // 低缓基底丘陵 200~700m
      let z = 200 + 500 * fbm(nx * 3.2, ny * 3.2, seed);

      // 中高山:山脊噪声,主峰 ~2600m
      const mountainMask = fbm(nx * 1.6 + 5.2, ny * 1.6 + 1.7, seed + 17);
      z += 1900 * ridgedFbm(nx * 4.5, ny * 4.5, seed + 7) * Math.pow(mountainMask, 1.4);

      // 显著脊线抬升(高斯脊)
      const dRidge = distToPolyline(x, y, ridge);
      z += 650 * Math.exp(-(dRidge * dRidge) / (2 * (base * 0.035) ** 2));

      // 河谷下切:距河越近切得越深,V 型谷
      const dA = distToPolyline(x, y, riverA);
      const dB = distToPolyline(x, y, riverB);
      const valleyA = 480 * Math.exp(-(dA * dA) / (2 * (base * 0.02) ** 2));
      const valleyB = 420 * Math.exp(-(dB * dB) / (2 * (base * 0.018) ** 2));
      z -= Math.max(valleyA, valleyB);

      // 湖盆:椭圆洼地
      const ex = (x - lakeCx) / lakeRx;
      const ey = (y - lakeCy) / lakeRy;
      const basin = Math.exp(-(ex * ex + ey * ey) * 1.6);
      z -= 700 * basin;

      data[y * width + x] = z;
    }
  }

  // 水面提取:湖盆内低于湖平面的格网压平
  const waterMask = new Uint8Array(width * height);
  const waterLevel = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) {
    if (data[i] < lakeLevel) {
      // 限制在湖盆椭圆附近,避免低地基底被误填
      const px = i % width;
      const py = (i / width) | 0;
      const ex = (px - lakeCx) / lakeRx;
      const ey = (py - lakeCy) / lakeRy;
      if (ex * ex + ey * ey < 1.9) {
        waterMask[i] = 1;
        waterLevel[i] = lakeLevel;
        data[i] = lakeLevel;
      }
    }
  }

  // 无效值:左上角一块不规则区域(约 6%),模拟数据空洞
  const noDataValue = -9999;
  for (let y = 0; y < height * 0.16; y++) {
    for (let x = 0; x < width * 0.22; x++) {
      const edge = x / (width * 0.22) + y / (height * 0.16);
      if (edge < 0.9 + 0.25 * valueNoise(x * 0.05, y * 0.05, seed + 31)) {
        const i = y * width + x;
        if (!waterMask[i]) data[i] = NaN;
      }
    }
  }

  return {
    width,
    height,
    cellSize,
    data,
    waterMask,
    waterLevel,
    noDataValue,
    riverCenterlines: [riverA, riverB],
    lakeLevel,
  };
}
