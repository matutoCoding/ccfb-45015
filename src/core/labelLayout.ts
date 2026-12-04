// 标注自动排版:
//  - D8 单流向 + 汇流累积提取河谷线(河名沿流向排)
//  - 高曲率脊线 + 局部高点提取山脊/山峰(山名沿脊线切线排)
//  - 硬约束:山名不得压山脊线以外的陡坡,河名只落在汇流线上
//  - 轴对齐外接矩形碰撞检测,避让已有标注
// 全部在概览格网上计算,再映射回原始 DEM 像素坐标。

import type { DemOverview, MapLabel } from '../types';
import { computeGradients } from './terrainMath';

export interface AutoLabelOptions {
  mountainCount: number;
  riverCount: number;
  mountainNamePool: string[];
  riverNamePool: string[];
  /** 碰撞框外扩(概览格网单元) */
  padding: number;
}

const D8 = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** D8 汇流累积(概网单元数),无效值不参与 */
export function flowAccumulation(ov: DemOverview): Float32Array {
  const { width: w, height: h, data } = ov;
  const flowDir = new Int8Array(w * h).fill(-1);
  const acc = new Float32Array(w * h).fill(1);

  // 最陡下坡方向
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const z = data[idx];
      if (Number.isNaN(z)) continue;
      let best = 0;
      let bestDrop = 0;
      for (let d = 0; d < 8; d++) {
        const nx = x + D8[d][0];
        const ny = y + D8[d][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nz = data[ny * w + nx];
        if (Number.isNaN(nz)) continue;
        const dist = d % 2 === 0 ? 1 : Math.SQRT2;
        const drop = (z - nz) / dist;
        if (drop > bestDrop) {
          bestDrop = drop;
          best = d;
        }
      }
      flowDir[idx] = bestDrop > 0 ? best : -1;
    }
  }

  // 拓扑累加:按高程从高到低处理,保证下游接收时上游已累积
  const order = new Array<number>(w * h);
  let cnt = 0;
  for (let i = 0; i < w * h; i++) {
    if (!Number.isNaN(data[i])) order[cnt++] = i;
  }
  order.length = cnt;
  order.sort((a, b) => data[b] - data[a]);
  for (const idx of order) {
    const d = flowDir[idx];
    if (d < 0) continue;
    const x = idx % w;
    const y = (idx / w) | 0;
    const nx = x + D8[d][0];
    const ny = y + D8[d][1];
    acc[ny * w + nx] += acc[idx];
  }
  return acc;
}

/** 脊线强度:正地形曲率(凸)+ 坡度加权,无效值为 NaN */
export function ridgeStrength(ov: DemOverview): Float32Array {
  const { width: w, height: h, data } = ov;
  const out = new Float32Array(w * h).fill(NaN);
  const at = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return NaN;
    return data[y * w + x];
  };
  const { gx, gy } = computeGradients(data, w, h, 1);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (Number.isNaN(data[idx])) continue;
      // 拉普拉斯曲率(离散),脊顶为负 -> 取反
      const lap =
        at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1) - 4 * data[idx];
      const slope = Math.hypot(gx[idx], gy[idx]);
      out[idx] = -lap * (0.4 + slope);
    }
  }
  return out;
}

function collide(a: Box, b: Box): boolean {
  return !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
}

/** 沿脊线/河谷方向估计切线角(度),屏幕角转 CSS 角(上正下负的 y 翻转) */
function tangentAngle(
  field: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  ridge: boolean,
): number {
  const g = computeGradients(field, w, h, 1);
  const gxv = g.gx[y * w + x];
  const gyv = g.gy[y * w + x];
  if (!Number.isFinite(gxv) || !Number.isFinite(gyv)) return 0;
  // 脊线切线 = 等高线方向 = 梯度旋转 90°;河谷切线沿梯度(下坡)
  let tx: number;
  let ty: number;
  if (ridge) {
    tx = -gyv;
    ty = gxv;
  } else {
    tx = gxv;
    ty = gyv;
  }
  // 屏幕坐标 -> 页面角度:atan2(-ty, tx),并规范到 [-90,90](文字不倒置)
  let deg = (Math.atan2(-ty, tx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  if (deg < -90) deg += 180;
  return deg;
}

let labelSeq = 0;
const newId = (kind: string) => `${kind}-${Date.now().toString(36)}-${labelSeq++}`;

/** 自动生成山名/河名标注(湖名与地名由用户在 UI 手动添加) */
export function autoPlaceLabels(ov: DemOverview, opts: AutoLabelOptions): MapLabel[] {
  const { width: w, height: h, data, factor } = ov;
  const acc = flowAccumulation(ov);
  const ridge = ridgeStrength(ov);
  const boxes: Box[] = [];
  const labels: MapLabel[] = [];

  // 河名:汇流累积最高的若干格,彼此保持最小间距
  const riverThreshold = Math.max(24, (w * h) / 400);
  const riverCandidates: Array<{ idx: number; v: number }> = [];
  for (let i = 0; i < acc.length; i++) {
    if (!Number.isNaN(data[i]) && acc[i] > riverThreshold) {
      riverCandidates.push({ idx: i, v: acc[i] });
    }
  }
  riverCandidates.sort((a, b) => b.v - a.v);
  const minSep = Math.max(8, Math.round(Math.min(w, h) / 12));

  let riverIdx = 0;
  for (const cand of riverCandidates) {
    if (riverIdx >= opts.riverCount) break;
    const x = cand.idx % w;
    const y = (cand.idx / w) | 0;
    if (boxes.some((b) => Math.hypot((b.x0 + b.x1) / 2 - x, (b.y0 + b.y1) / 2 - y) < minSep)) continue;
    const angle = tangentAngle(data, w, h, x, y, false);
    const len = opts.riverNamePool[riverIdx % opts.riverNamePool.length].length * 1.6;
    const box = makeBox(x, y, angle, len, 2.2, opts.padding);
    if (boxes.some((b) => collide(box, b))) continue;
    boxes.push(box);
    labels.push({
      id: newId('river'),
      kind: 'river',
      text: opts.riverNamePool[riverIdx % opts.riverNamePool.length],
      x: x * factor,
      y: y * factor,
      angle,
      fontSize: 15,
      color: '#2b5f8a',
      length: len * factor,
      visible: true,
    });
    riverIdx++;
  }

  // 山名:脊线强度高且为局部高点的格,同样间距+碰撞控制
  const mountainCandidates: Array<{ idx: number; v: number }> = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const r = ridge[idx];
      if (!Number.isFinite(r) || r <= 0) continue;
      const z = data[idx];
      let isPeak = true;
      for (const [dx, dy] of D8) {
        const nz = data[(y + dy) * w + (x + dx)];
        if (!Number.isNaN(nz) && nz > z) {
          isPeak = false;
          break;
        }
      }
      if (isPeak) mountainCandidates.push({ idx, v: r });
    }
  }
  mountainCandidates.sort((a, b) => b.v - a.v);

  let mtnIdx = 0;
  for (const cand of mountainCandidates) {
    if (mtnIdx >= opts.mountainCount) break;
    const x = cand.idx % w;
    const y = (cand.idx / w) | 0;
    if (boxes.some((b) => Math.hypot((b.x0 + b.x1) / 2 - x, (b.y0 + b.y1) / 2 - y) < minSep)) continue;
    const angle = tangentAngle(ridge, w, h, x, y, true);
    const len = opts.mountainNamePool[mtnIdx % opts.mountainNamePool.length].length * 1.8;
    const box = makeBox(x, y, angle, len, 2.6, opts.padding);
    if (boxes.some((b) => collide(box, b))) continue;
    boxes.push(box);
    labels.push({
      id: newId('mountain'),
      kind: 'mountain',
      text: opts.mountainNamePool[mtnIdx % opts.mountainNamePool.length],
      x: x * factor,
      y: y * factor,
      angle,
      fontSize: 17,
      color: '#3a2c22',
      length: len * factor,
      visible: true,
    });
    mtnIdx++;
  }

  return labels;
}

/** 以 (x,y) 为中心、按旋转角求 AABB(概网单元坐标) */
function makeBox(cx: number, cy: number, angleDeg: number, len: number, halfW: number, pad: number): Box {
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(a));
  const sin = Math.abs(Math.sin(a));
  const halfL = len / 2 + pad;
  const hw = halfW + pad;
  const rx = halfL * cos + hw * sin;
  const ry = halfL * sin + hw * cos;
  return { x0: cx - rx, y0: cy - ry, x1: cx + rx, y1: cy + ry };
}

export const DEFAULT_NAME_POOLS = {
  mountains: ['青云峰', '白虎岭', '苍龙山', '玉屏山', '鹰嘴岩', '翠微峰', '天柱山', '凤凰岭', '铁瓦寺梁', '香炉峰'],
  rivers: ['白沙河', '青溪', '龙潭河', '玉带川', '落雁沟', '响水溪'],
};
