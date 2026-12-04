import { fromBlob, type GeoTIFFImage, type TypedArray } from 'geotiff';
import type { DemDataset, DemTile } from '../../types';
import { TILE_KEY } from '../../types';
import { buildOverview } from '../../core/overview';
import { elevationStats } from '../tileUtils';

export interface ImportProgress {
  phase: 'read' | 'tile' | 'overview';
  loaded: number;
  total: number;
}

export interface ImportResult {
  dataset: DemDataset;
  /** 全分辨率副本(导入期使用,导入后由调用方释放) */
  full: Float32Array;
}

/** 从 GeoTIFF 头部提取像元尺寸与坐标系描述 */
function readGeoMeta(image: GeoTIFFImage): { cellSize: number; crs: string } {
  const fd = image.getFileDirectory();
  let cellSize = 1;
  const scale = fd.getValue('ModelPixelScale') as number[] | undefined;
  if (scale && scale.length >= 2) {
    // ModelPixelScale: [ScaleX, ScaleY, ScaleZ]
    cellSize = (scale[0] + scale[1]) / 2;
  } else {
    const transform = fd.getValue('ModelTransformation') as number[] | undefined;
    if (transform && transform.length >= 5) {
      cellSize = (Math.abs(transform[0]) + Math.abs(transform[5])) / 2;
    }
  }
  const keys = image.getGeoKeys();
  let crs = '未知坐标系';
  if (keys) {
    const projected = keys.ProjectedCSTypeGeoKey;
    const geographic = keys.GeographicTypeGeoKey;
    if (typeof projected === 'number' && projected !== 32767) {
      crs = `EPSG:${projected}(投影)`;
    } else if (typeof geographic === 'number' && geographic !== 32767) {
      crs = `EPSG:${geographic}(地理)`;
    }
  }
  return { cellSize, crs };
}

/**
 * 导入 GeoTIFF(支持分块/带状存储)。
 * 大图通过 readRasters 的 window 按目标切片逐块解码,避免一次性解码后再切分。
 */
export async function importGeoTIFF(
  blob: Blob,
  id: string,
  tileSize: number,
  onProgress?: (p: ImportProgress) => void,
): Promise<ImportResult> {
  const tiff = await fromBlob(blob);
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();

  if (image.getSamplesPerPixel() > 1) {
    throw new Error('请导入单波段 DEM(多波段影像不支持)');
  }

  const noDataRaw = image.getGDALNoData();
  const { cellSize, crs } = readGeoMeta(image);
  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  const tiles = new Map<string, DemTile>();
  const full = new Float32Array(width * height);

  onProgress?.({ phase: 'tile', loaded: 0, total: tilesX * tilesY });
  let done = 0;
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * tileSize;
      const y0 = ty * tileSize;
      const x1 = Math.min(width, x0 + tileSize);
      const y1 = Math.min(height, y0 + tileSize);
      const tw = x1 - x0;
      const th = y1 - y0;

      const result = await image.readRasters({
        window: [x0, y0, x1, y1],
        interleave: false,
      });
      const band = (Array.isArray(result) ? result[0] : (result as unknown as TypedArray[])[0]) as TypedArray;

      const data = new Float32Array(tw * th);
      for (let i = 0; i < tw * th; i++) {
        const v = band[i];
        data[i] = noDataRaw !== null && v === noDataRaw ? NaN : v;
      }
      tiles.set(TILE_KEY(tx, ty), { col: tx, row: ty, width: tw, height: th, data });
      full.set(data, y0 * width + x0);
      done++;
      onProgress?.({ phase: 'tile', loaded: done, total: tilesX * tilesY });
    }
  }
  await Promise.resolve(tiff.close()).catch(() => undefined);

  return finalize(id, (blob as File).name || 'GeoTIFF 数据', width, height, cellSize, crs, noDataRaw, tileSize, tilesX, tilesY, tiles, full);
}

/** 汇总概览、统计与空水面掩膜,供两个导入器共用 */
export function finalize(
  id: string,
  name: string,
  width: number,
  height: number,
  cellSize: number,
  crs: string,
  noDataRaw: number | null,
  tileSize: number,
  tilesX: number,
  tilesY: number,
  tiles: Map<string, DemTile>,
  full: Float32Array,
  onProgress?: (p: ImportProgress) => void,
): ImportResult {
  onProgress?.({ phase: 'overview', loaded: 0, total: 1 });
  const overview = buildOverview(full, width, height);
  const { min, max } = elevationStats(full);
  onProgress?.({ phase: 'overview', loaded: 1, total: 1 });

  const dataset: DemDataset = {
    id,
    name,
    width,
    height,
    cellSize,
    crs,
    noDataRaw,
    min,
    max,
    tileSize,
    tilesX,
    tilesY,
    tiles,
    overview,
    waterMask: new Uint8Array(width * height),
    waterLevel: new Float32Array(width * height),
    importedAt: Date.now(),
  };
  return { dataset, full };
}
