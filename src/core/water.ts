// 水体处理:按湖平面阈值提取候选水面,4 连通标记连通体,
// 过滤过小的洼地噪声后,将每个连通体压平到自身最低高程(水面压平)。

export interface WaterResult {
  waterMask: Uint8Array;
  waterLevel: Float32Array;
  lakeCount: number;
  lakeCells: number;
}

export function extractAndFlattenLakes(
  data: Float32Array,
  width: number,
  height: number,
  lakeLevel: number,
  minCells = 64,
): WaterResult {
  const n = width * height;
  const candidate = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = data[i];
    if (!Number.isNaN(v) && v < lakeLevel) candidate[i] = 1;
  }

  const visited = new Uint8Array(n);
  const waterMask = new Uint8Array(n);
  const waterLevel = new Float32Array(n);
  const stack: number[] = [];
  let lakeCount = 0;
  let lakeCells = 0;

  for (let seed = 0; seed < n; seed++) {
    if (!candidate[seed] || visited[seed]) continue;
    // 连通体收集
    const component: number[] = [];
    let minZ = Infinity;
    stack.length = 0;
    stack.push(seed);
    visited[seed] = 1;
    while (stack.length > 0) {
      const idx = stack.pop()!;
      component.push(idx);
      const z = data[idx];
      if (z < minZ) minZ = z;
      const x = idx % width;
      const y = (idx / width) | 0;
      // 4 邻域
      if (x > 0) tryPush(idx - 1);
      if (x < width - 1) tryPush(idx + 1);
      if (y > 0) tryPush(idx - width);
      if (y < height - 1) tryPush(idx + width);
    }

    if (component.length >= minCells) {
      const level = Math.min(minZ + (lakeLevel - minZ) * 0.35, lakeLevel);
      for (const idx of component) {
        waterMask[idx] = 1;
        waterLevel[idx] = level;
        data[idx] = level; // 压平
      }
      lakeCount++;
      lakeCells += component.length;
    }

    function tryPush(nb: number): void {
      if (candidate[nb] && !visited[nb]) {
        visited[nb] = 1;
        stack.push(nb);
      }
    }
  }

  return { waterMask, waterLevel, lakeCount, lakeCells };
}
