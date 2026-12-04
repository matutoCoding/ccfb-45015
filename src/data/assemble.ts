import type { DemDataset } from '../types';
import { buildOverview } from '../core/overview';
import { elevationStats, sliceIntoTiles } from '../data/tileUtils';
import { extractAndFlattenLakes } from '../core/water';

export interface AssembleOptions {
  id: string;
  name: string;
  width: number;
  height: number;
  cellSize: number;
  crs: string;
  noDataRaw: number | null;
  tileSize: number;
  /** 湖平面阈值(NaN 安全);null 表示不提取 */
  lakeLevel: number | null;
}

/**
 * 全分辨率数组 -> 切片 + 概览 + 湖盆提取/压平 的统一装配流程。
 * 注意:若已有水面掩膜(合成 DEM),传入的 data 应已压平, lakeLevel 传 null。
 */
export function assembleDataset(full: Float32Array, opts: AssembleOptions): {
  dataset: DemDataset;
  full: Float32Array;
  lakeInfo: { lakeCount: number; lakeCells: number } | null;
} {
  let waterMask: Uint8Array;
  let waterLevel: Float32Array;
  let lakeInfo: { lakeCount: number; lakeCells: number } | null = null;

  if (opts.lakeLevel !== null) {
    const r = extractAndFlattenLakes(full, opts.width, opts.height, opts.lakeLevel);
    waterMask = r.waterMask;
    waterLevel = r.waterLevel;
    lakeInfo = { lakeCount: r.lakeCount, lakeCells: r.lakeCells };
  } else {
    waterMask = new Uint8Array(opts.width * opts.height);
    waterLevel = new Float32Array(opts.width * opts.height);
  }

  const { tiles, tilesX, tilesY } = sliceIntoTiles(full, opts.width, opts.height, opts.tileSize);
  const overview = buildOverview(full, opts.width, opts.height);
  const { min, max } = elevationStats(full);

  const dataset: DemDataset = {
    id: opts.id,
    name: opts.name,
    width: opts.width,
    height: opts.height,
    cellSize: opts.cellSize,
    crs: opts.crs,
    noDataRaw: opts.noDataRaw,
    min,
    max,
    tileSize: opts.tileSize,
    tilesX,
    tilesY,
    tiles,
    overview,
    waterMask,
    waterLevel,
    importedAt: Date.now(),
  };
  return { dataset, full, lakeInfo };
}
