import type { DemTile } from '../types';
import { TILE_KEY } from '../types';

/** 将整幅高程数组切成 tileSize 网格,NaN 原样保留 */
export function sliceIntoTiles(
  full: Float32Array,
  width: number,
  height: number,
  tileSize: number,
): { tiles: Map<string, DemTile>; tilesX: number; tilesY: number } {
  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  const tiles = new Map<string, DemTile>();

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * tileSize;
      const y0 = ty * tileSize;
      const tw = Math.min(tileSize, width - x0);
      const th = Math.min(tileSize, height - y0);
      const data = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) {
        const srcStart = (y0 + y) * width + x0;
        data.set(full.subarray(srcStart, srcStart + tw), y * tw);
      }
      tiles.set(TILE_KEY(tx, ty), { col: tx, row: ty, width: tw, height: th, data });
    }
  }
  return { tiles, tilesX, tilesY };
}

/** 统计有效值范围 */
export function elevationStats(data: Float32Array): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (!Number.isNaN(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min)) return { min: 0, max: 0 };
  return { min, max };
}
