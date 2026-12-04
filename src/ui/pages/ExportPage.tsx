import { useRef, useState } from 'preact/hooks';
import type { ExportSettings } from '../../types';
import { store, useStore } from '../../state/store';
import { ReliefRenderer } from '../../gl/ReliefRenderer';
import { computeLayout, drawOverlays, downloadBlob, mmToPx } from '../../core/exportMap';
import { NumberField, Toggle } from '../components';

const PAPERS: Record<string, [number, number]> = {
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
};

export function ExportPage() {
  const dataset = useStore((s) => s.dataset);
  const settings = useStore((s) => s.project.export);
  const hs = useStore((s) => s.project.hillshade);
  const hyp = useStore((s) => s.project.hypsometry);
  const labels = useStore((s) => s.project.labels);
  const [exporting, setExporting] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);

  function update(patch: Partial<typeof settings>) {
    store.updateExport(patch);
  }

  function setPaper(paper: ExportSettings['paper']) {
    if (paper === 'custom') {
      update({ paper });
    } else {
      const [w, h] = PAPERS[paper];
      update({
        paper,
        widthMm: settings.orientation === 'landscape' ? w : h,
        heightMm: settings.orientation === 'landscape' ? h : w,
      });
    }
  }

  function setOrientation(o: 'portrait' | 'landscape') {
    update({ orientation: o, widthMm: settings.heightMm, heightMm: settings.widthMm });
  }

  async function doExport() {
    if (!dataset) return;
    setExporting(true);
    store.setError(null);
    try {
      const layout = computeLayout(dataset, settings);
      // 离屏 WebGL 画布:按全分辨率渲染晕渲
      if (!offscreenRef.current) offscreenRef.current = document.createElement('canvas');
      const glCanvas = offscreenRef.current;
      const renderer = new ReliefRenderer(glCanvas);
      renderer.uploadDem(dataset);
      const timing = renderer.render(dataset, hs, hyp);
      const rgba = renderer.readPixelsRGBA(1024);
      renderer.dispose();

      // 出图画布:纸张尺寸 @ DPI
      const out = document.createElement('canvas');
      out.width = layout.canvasW;
      out.height = layout.canvasH;
      const ctx = out.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);

      // 底图:全分辨率像素 -> 地图区(平滑缩放)
      const demCanvas = document.createElement('canvas');
      demCanvas.width = dataset.width;
      demCanvas.height = dataset.height;
      const dctx = demCanvas.getContext('2d')!;
      const clamped = new Uint8ClampedArray(rgba);
      const img = new ImageData(clamped, dataset.width, dataset.height);
      dctx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(demCanvas, layout.mapX, layout.mapY, layout.mapW, layout.mapH);

      drawOverlays({ ctx, layout, dem: dataset, settings, labels });

      const blob = await new Promise<Blob>((resolve) => out.toBlob((b) => resolve(b!), 'image/png'));
      downloadBlob(blob, `${store.getState().project.name.replace(/\s+/g, '_')}_${settings.dpi}dpi.png`);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(URL.createObjectURL(blob));
      store.setTiming(timing);
      setExporting(false);
      store.setError(`导出完成:${out.width}×${out.height}px @ ${settings.dpi}dpi,晕渲 ${timing.totalMs.toFixed(0)}ms`);
      setTimeout(() => store.setError(null), 6000);
    } catch (err) {
      setExporting(false);
      store.setError((err as Error).message);
    }
  }

  const layout = dataset ? computeLayout(dataset, settings) : null;

  return (
    <div class="page">
      <div class="panel">
        <h2>出图设置</h2>

        <h3>纸张</h3>
        <label class="field">
          <span>幅面</span>
          <select value={settings.paper} onChange={(e) => setPaper((e.target as HTMLSelectElement).value as any)}>
            <option value="A4">A4</option>
            <option value="A3">A3</option>
            <option value="A2">A2</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        <div class="row-actions" style="margin-bottom:12px">
          <button class={`btn small ${settings.orientation === 'landscape' ? '' : 'secondary'}`}
            onClick={() => setOrientation('landscape')}>横向</button>
          <button class={`btn small ${settings.orientation === 'portrait' ? '' : 'secondary'}`}
            onClick={() => setOrientation('portrait')}>纵向</button>
        </div>
        <div class="row" style="gap:8px;margin-bottom:12px">
          <NumberField label="宽(mm)" value={settings.widthMm} step={1}
            onChange={(v) => update({ paper: 'custom', widthMm: v })} />
          <NumberField label="高(mm)" value={settings.heightMm} step={1}
            onChange={(v) => update({ paper: 'custom', heightMm: v })} />
        </div>

        <h3>比例尺与分辨率</h3>
        <label class="field">
          <span>比例尺 1 : </span>
          <input type="number" value={settings.scale} step={1000} min={500}
            onInput={(e) => update({ scale: parseInt((e.target as HTMLInputElement).value) })} />
        </label>
        <label class="field">
          <span>DPI</span>
          <select value={settings.dpi} onChange={(e) => update({ dpi: parseInt((e.target as HTMLSelectElement).value) })}>
            {[150, 200, 300, 400, 600].map((d) => <option value={d}>{d} dpi</option>)}
          </select>
        </label>

        {layout && (
          <table class="meta" style="margin-bottom:12px">
            <tr><td>画布像素</td><td class="mono">{layout.canvasW} × {layout.canvasH}</td></tr>
            <tr><td>地图区像素</td><td class="mono">{layout.mapW} × {layout.mapH}</td></tr>
            <tr><td>每画布像素/DEM 像元</td><td class="mono">{layout.demPerPixel.toFixed(2)}</td></tr>
            <tr><td>地图区物理尺寸</td><td class="mono">
              {(layout.mapW / mmToPx(1, settings.dpi)).toFixed(0)} × {(layout.mapH / mmToPx(1, settings.dpi)).toFixed(0)} mm
            </td></tr>
          </table>
        )}

        <h3>版面要素</h3>
        <Toggle label="坐标格网" checked={settings.showGrid} onChange={(v) => update({ showGrid: v })} />
        <Toggle label="比例尺条" checked={settings.showScaleBar} onChange={(v) => update({ showScaleBar: v })} />
        <Toggle label="分层设色图例" checked={settings.showLegend} onChange={(v) => update({ showLegend: v })} />

        <button class="btn" style="width:100%;margin-top:10px" disabled={!dataset || exporting} onClick={doExport}>
          {exporting ? '渲染导出中…' : `导出 ${settings.dpi}dpi PNG`}
        </button>
        <p class="muted" style="font-size:11px;margin-top:8px">
          导出在离屏画布按 DEM 原生分辨率跑完整 GLSL 管线(法线→AO→阴影→合成),
          再缩放到纸张图面并叠加矢量标注,保证印刷清晰度。
        </p>
      </div>

      <div class="panel">
        <h2>版面预览</h2>
        {!dataset && <div class="empty">请先加载 DEM</div>}
        {dataset && layout && (
          <>
            <div style={`position:relative;width:100%;aspect-ratio:${settings.widthMm}/${settings.heightMm};
              background:#fff;border:1px solid var(--line);border-radius:6px;overflow:hidden;margin-bottom:14px`}>
              <div style={`position:absolute;left:${(layout.mapX / layout.canvasW) * 100}%;
                top:${(layout.mapY / layout.canvasH) * 100}%;
                width:${(layout.mapW / layout.canvasW) * 100}%;
                height:${(layout.mapH / layout.canvasH) * 100}%;
                background:repeating-linear-gradient(45deg,#e8efea,#e8efea 8px,#f6f8f6 8px,#f6f8f6 16px);
                border:1px solid #999;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px`}>
                地图区 {dataset.width}×{dataset.height} DEM
              </div>
            </div>
            {previewUrl && (
              <>
                <h3>最近导出</h3>
                <img src={previewUrl} alt="导出预览" style="max-width:100%;border:1px solid var(--line);border-radius:6px" />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
