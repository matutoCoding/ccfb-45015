import type { DemTile } from '../../types';
import { TILE_KEY } from '../../types';
import { finalize, type ImportProgress } from './geotiffImporter';
import type { ImportResult } from './geotiffImporter';

interface AscHeader {
  ncols: number;
  nrows: number;
  xllcorner: number;
  yllcorner: number;
  cellsize: number;
  nodata: number;
}

/**
 * 流式解析 ESRI Arc/Info ASCII Grid (.asc/.grd/.txt)。
 * 用文件流 + TextDecoder 增量切 token,避免把整个大文件读成字符串。
 */
export async function importAsciiGrid(
  file: File,
  id: string,
  tileSize: number,
  onProgress?: (p: ImportProgress) => void,
): Promise<ImportResult> {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let header: AscHeader | null = null;
  const headerTokens: string[] = [];
  let full: Float32Array | null = null;
  let cellIndex = 0;
  let totalBytes = file.size;
  let bytesRead = 0;
  let pending = '';

  const pushToken = (tok: string): void => {
    if (header === null || headerTokens.length < 12) {
      headerTokens.push(tok);
      if (headerTokens.length === 12) {
        const h = parseHeader(headerTokens);
        header = h;
        const buf = new Float32Array(h.ncols * h.nrows);
        full = buf;
        onProgress?.({ phase: 'read', loaded: 0, total: totalBytes });
      }
      return;
    }
    const v = parseFloat(tok);
    const hdr: AscHeader = header;
    const buf = full as Float32Array;
    buf[cellIndex++] = hdr.nodata !== undefined && v === hdr.nodata ? NaN : v;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytesRead += value.byteLength;
    buffer = pending + decoder.decode(value, { stream: true });
    // 按空白切分,最后一段可能不完整,留到下一轮
    const parts = buffer.split(/\s+/);
    pending = parts.pop() ?? '';
    for (const tok of parts) {
      if (tok.length > 0) pushToken(tok);
    }
    if (header) onProgress?.({ phase: 'read', loaded: bytesRead, total: totalBytes });
  }
  if (pending.length > 0) pushToken(pending);

  if (header === null || full === null) {
    throw new Error('ASCII 格网头部不完整(需要 ncols/nrows/xllcorner/yllcorner/cellsize/NODATA_value)');
  }
  const hdr: AscHeader = header;
  const buf: Float32Array = full;
  if (cellIndex !== hdr.ncols * hdr.nrows) {
    throw new Error(`数据长度不匹配:头部声明 ${hdr.ncols * hdr.nrows} 格,实际 ${cellIndex} 格`);
  }

  const { ncols, nrows, cellsize, nodata } = hdr;
  const tilesX = Math.ceil(ncols / tileSize);
  const tilesY = Math.ceil(nrows / tileSize);
  const tiles = new Map<string, DemTile>();
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * tileSize;
      const y0 = ty * tileSize;
      const tw = Math.min(tileSize, ncols - x0);
      const th = Math.min(tileSize, nrows - y0);
      const data = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) {
        data.set(buf.subarray((y0 + y) * ncols + x0, (y0 + y) * ncols + x0 + tw), y * tw);
      }
      tiles.set(TILE_KEY(tx, ty), { col: tx, row: ty, width: tw, height: th, data });
    }
  }

  return finalize(
    id,
    file.name || 'ASCII 格网',
    ncols,
    nrows,
    cellsize,
    '局部直角坐标(ASCII 头不含 CRS)',
    Number.isFinite(nodata) ? nodata : null,
    tileSize,
    tilesX,
    tilesY,
    tiles,
    buf,
    onProgress,
  );
}

function parseHeader(tokens: string[]): AscHeader {
  const map = new Map<string, string>();
  for (let i = 0; i < tokens.length; i += 2) {
    map.set(tokens[i].toLowerCase(), tokens[i + 1]);
  }
  const need = (k: string): number => {
    const v = map.get(k);
    if (v === undefined) throw new Error(`ASCII 头部缺少 ${k}`);
    return parseFloat(v);
  };
  return {
    ncols: need('ncols'),
    nrows: need('nrows'),
    xllcorner: need(map.has('xllcorner') ? 'xllcorner' : 'xllcenter'),
    yllcorner: need(map.has('yllcorner') ? 'yllcorner' : 'yllcenter'),
    cellsize: need('cellsize'),
    nodata: map.has('nodata_value') ? parseFloat(map.get('nodata_value')!) : -9999,
  };
}
