import { describe, expect, it } from 'vitest';
import { importAsciiGrid } from '../src/data/importers/asciiImporter';

function makeFile(content: string, name = 'demo.asc'): File {
  // Node 环境下 File 来自 undici/buffer,vitest 已注入全局
  return new File([content], name, { type: 'text/plain' });
}

describe('ASCII 格网导入器', () => {
  it('正确解析头部、数据与 NODATA,并完成切片', async () => {
    const rows: string[] = [];
    for (let y = 0; y < 6; y++) {
      const row: number[] = [];
      for (let x = 0; x < 8; x++) {
        row.push(y === 0 && x === 0 ? -9999 : 100 + y * 10 + x);
      }
      rows.push(row.join(' '));
    }
    const asc = [
      'ncols 8',
      'nrows 6',
      'xllcorner 500000',
      'yllcorner 3000000',
      'cellsize 25',
      'NODATA_value -9999',
      ...rows,
    ].join('\n');

    const { dataset, full } = await importAsciiGrid(makeFile(asc), 'asc-test', 4);
    expect(dataset.width).toBe(8);
    expect(dataset.height).toBe(6);
    expect(dataset.cellSize).toBe(25);
    expect(dataset.noDataRaw).toBe(-9999);
    expect(dataset.tilesX).toBe(2);
    expect(dataset.tilesY).toBe(2);
    expect(Number.isNaN(full[0])).toBe(true);
    expect(full[1]).toBe(101);
    expect(full[8 * 0 + 7]).toBe(107);
    // 末行最后一格
    expect(full[6 * 8 - 1]).toBe(157);
    expect(dataset.overview.width).toBeGreaterThan(0);
  });

  it('数据长度不符时抛错', async () => {
    const asc = ['ncols 4', 'nrows 4', 'xllcorner 0', 'yllcorner 0', 'cellsize 10', 'NODATA_value -9999', '1 2 3'].join('\n');
    await expect(importAsciiGrid(makeFile(asc), 'bad', 4)).rejects.toThrow(/长度不匹配/);
  });
});
