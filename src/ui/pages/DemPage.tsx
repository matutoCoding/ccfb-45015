import { useRef, useState } from 'preact/hooks';
import { store, useStore } from '../../state/store';
import { generateSyntheticTerrain } from '../../data/syntheticDem';
import { importGeoTIFF } from '../../data/importers/geotiffImporter';
import { importAsciiGrid } from '../../data/importers/asciiImporter';
import { assembleDataset } from '../../data/assemble';
import { extractAndFlattenLakes } from '../../core/water';
import { ReliefViewport } from '../components';

const TILE_SIZE = 512;

export function DemPage() {
  const dataset = useStore((s) => s.dataset);
  const [size, setSize] = useState(2048);
  const [seed, setSeed] = useState(42);
  const [lakeLevel, setLakeLevel] = useState(520);
  const [progress, setProgress] = useState<{ loaded: number; total: number; phase: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function generate() {
    store.setBusy(`生成 ${size}×${size} 合成地形`);
    store.setError(null);
    try {
      // 让忙碌提示先渲染
      await new Promise((r) => setTimeout(r, 30));
      const t0 = performance.now();
      const terrain = generateSyntheticTerrain(size, size, seed);
      const { dataset: ds, full } = assembleDataset(terrain.data, {
        id: `syn-${Date.now().toString(36)}`,
        name: `合成测试地形 ${size}×${size}`,
        width: terrain.width,
        height: terrain.height,
        cellSize: terrain.cellSize,
        crs: '局部直角坐标(30m 像元)',
        noDataRaw: terrain.noDataValue,
        tileSize: TILE_SIZE,
        lakeLevel: null, // 合成时已做湖盆压平,直接采用其掩膜
      });
      ds.waterMask = terrain.waterMask;
      ds.waterLevel = terrain.waterLevel;
      store.setDataset(ds, full);
      store.setBusy(null);
      store.setError(`生成完成,耗时 ${(performance.now() - t0).toFixed(0)}ms,含 1 个湖泊与无效值空洞`);
      setTimeout(() => store.setError(null), 4000);
    } catch (err) {
      store.setBusy(null);
      store.setError((err as Error).message);
    }
  }

  async function onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    store.setBusy(`解析 ${file.name}`);
    store.setError(null);
    setProgress(null);
    try {
      const id = `dem-${Date.now().toString(36)}`;
      const lower = file.name.toLowerCase();
      const onP = (p: { loaded: number; total: number; phase: string }) => setProgress(p);
      const result = lower.endsWith('.tif') || lower.endsWith('.tiff')
        ? await importGeoTIFF(file, id, TILE_SIZE, onP)
        : await importAsciiGrid(file, id, TILE_SIZE, onP);
      // 导入后按湖平面阈值做一次湖盆提取(可在面板里再次执行)
      const assembled = assembleDataset(result.full, {
        id,
        name: result.dataset.name,
        width: result.dataset.width,
        height: result.dataset.height,
        cellSize: result.dataset.cellSize,
        crs: result.dataset.crs,
        noDataRaw: result.dataset.noDataRaw,
        tileSize: TILE_SIZE,
        lakeLevel,
      });
      store.setDataset(assembled.dataset, assembled.full);
      store.setBusy(null);
      setProgress(null);
      if (assembled.lakeInfo) {
        store.setError(`导入完成,识别 ${assembled.lakeInfo.lakeCount} 个水面(共 ${assembled.lakeInfo.lakeCells} 格)`);
        setTimeout(() => store.setError(null), 5000);
      }
    } catch (err) {
      store.setBusy(null);
      store.setError((err as Error).message);
    } finally {
      input.value = '';
    }
  }

  function rerunLakeExtract() {
    const ds = dataset;
    const full = store.getState().fullDem;
    if (!ds || !full) return;
    const r = extractAndFlattenLakes(full, ds.width, ds.height, lakeLevel);
    ds.waterMask = r.waterMask;
    ds.waterLevel = r.waterLevel;
    // 同步更新切片里的压平高程
    for (const tile of ds.tiles.values()) {
      for (let y = 0; y < tile.height; y++) {
        for (let x = 0; x < tile.width; x++) {
          const gx = tile.col * ds.tileSize + x;
          const gy = tile.row * ds.tileSize + y;
          const idx = gy * ds.width + gx;
          if (r.waterMask[idx]) tile.data[y * tile.width + x] = r.waterLevel[idx];
        }
      }
    }
    store.setError(`重新提取:${r.lakeCount} 个水面,${r.lakeCells} 格已压平`);
    setTimeout(() => store.setError(null), 4000);
    store.setDataset({ ...ds }, full);
  }

  return (
    <div class="page">
      <div class="panel">
        <h2>DEM 数据</h2>

        <h3>① 程序生成测试 DEM</h3>
        <label class="field">
          <span>格网边长(像素)</span>
          <select value={size} onChange={(e) => setSize(parseInt((e.target as HTMLSelectElement).value))}>
            {[1024, 2048, 3000, 4000].map((n) => (
              <option value={n}>{n}×{n}</option>
            ))}
          </select>
        </label>
        <label class="field">
          <span>随机种子</span>
          <input type="number" value={seed} onInput={(e) => setSeed(parseInt((e.target as HTMLInputElement).value))} />
        </label>
        <button class="btn" style="width:100%" onClick={generate}>生成带山脊/河谷/湖泊的地形</button>

        <h3>② 导入外部 DEM</h3>
        <p class="muted" style="font-size:12px">
          支持单波段 GeoTIFF(.tif/.tiff,含分块/带状压缩)与 ESRI ASCII Grid(.asc/.grd)。
          大图按 {TILE_SIZE}px 切片流式解码,GDAL_NODATA 自动转成无效值(透明)。
        </p>
        <input ref={fileRef} type="file" accept=".tif,.tiff,.asc,.grd,.txt" style="display:none" onChange={onFile} />
        <button class="btn secondary" style="width:100%" onClick={() => fileRef.current?.click()}>选择 DEM 文件…</button>
        {progress && (
          <div>
            <div class="progress">
              <div style={`width:${progress.total ? (progress.loaded / progress.total) * 100 : 0}%`} />
            </div>
            <div class="muted mono" style="font-size:11px">
              {progress.phase} {progress.loaded}/{progress.total}
            </div>
          </div>
        )}

        <h3>③ 水体提取与压平</h3>
        <label class="field">
          <span>湖平面高程阈值(m)</span>
          <input type="number" value={lakeLevel} onInput={(e) => setLakeLevel(parseFloat((e.target as HTMLInputElement).value))} />
        </label>
        <button class="btn ghost" style="width:100%" disabled={!dataset} onClick={rerunLakeExtract}>
          重新提取湖盆并压平水面
        </button>

        {dataset && (
          <>
            <h3>数据集信息</h3>
            <table class="meta">
              <tr><td>名称</td><td>{dataset.name}</td></tr>
              <tr><td>尺寸</td><td class="mono">{dataset.width} × {dataset.height}</td></tr>
              <tr><td>像元大小</td><td class="mono">{dataset.cellSize}</td></tr>
              <tr><td>高程范围</td><td class="mono">{dataset.min.toFixed(1)} ~ {dataset.max.toFixed(1)} m</td></tr>
              <tr><td>坐标系</td><td>{dataset.crs}</td></tr>
              <tr><td>切片</td><td class="mono">{dataset.tilesX}×{dataset.tilesY}（{TILE_SIZE}px/块）</td></tr>
              <tr><td>无效值</td><td>{dataset.noDataRaw ?? '无'}</td></tr>
              <tr><td>水面格网</td><td class="mono">{dataset.waterMask.reduce((a, b) => a + b, 0)}</td></tr>
              <tr><td>概览</td><td class="mono">{dataset.overview.width}×{dataset.overview.height}（1/{dataset.overview.factor}）</td></tr>
            </table>
          </>
        )}
      </div>

      <ReliefViewport height={560} />
    </div>
  );
}
