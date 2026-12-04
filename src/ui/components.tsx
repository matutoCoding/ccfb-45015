import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { store, useStore } from '../state/store';
import { ReliefRenderer } from '../gl/ReliefRenderer';

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <label class="field">
      <span>
        {props.label}
        <span class="mono" style="float:right">
          {round3(props.value)}
          {props.unit ?? ''}
        </span>
      </span>
      <div class="row">
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={props.step ?? 0.01}
          value={props.value}
          disabled={props.disabled}
          onInput={(e) => props.onChange(parseFloat((e.target as HTMLInputElement).value))}
        />
      </div>
    </label>
  );
}

export function NumberField(props: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label class="field">
      <span>{props.label}</span>
      <input
        type="number"
        value={props.value}
        step={props.step ?? 1}
        min={props.min}
        onInput={(e) => props.onChange(parseFloat((e.target as HTMLInputElement).value))}
      />
    </label>
  );
}

export function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="checkbox">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />
      <span>{props.label}</span>
    </label>
  );
}

export function SectionTitle(props: { children: ComponentChildren }) {
  return <h3>{props.children}</h3>;
}

export function Toast() {
  const error = useStore((s) => s.error);
  const busy = useStore((s) => s.busy);
  if (error) return <div class="toast error">⚠ {error}</div>;
  if (busy) return <div class="toast">⏳ {busy}…</div>;
  return null;
}

/** 渲染视口:持有 ReliefRenderer,数据集/设置变化时重绘;children 绝对定位叠加在画布上 */
export function ReliefViewport(props: { height?: number; children?: ComponentChildren }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<import('../gl/ReliefRenderer').ReliefRenderer | null>(null);
  const uploadedRef = useRef<unknown>(null);
  const dataset = useStore((s) => s.dataset);
  const hillshade = useStore((s) => s.project.hillshade);
  const hypsometry = useStore((s) => s.project.hypsometry);
  const timing = useStore((s) => s.renderTiming);

  useEffect(() => {
    if (!canvasRef.current || rendererRef.current) return;
    try {
      rendererRef.current = new ReliefRenderer(canvasRef.current);
    } catch (err) {
      store.setError((err as Error).message);
    }
  }, []);

  // 仅数据集变化时重传纹理(调滑块不重传,避免大图重复上传)
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !dataset) return;
    try {
      renderer.uploadDem(dataset);
      uploadedRef.current = dataset;
      (window as any).__reliefDataset = dataset;
    } catch (err) {
      store.setError((err as Error).message);
    }
  }, [dataset]);

  useEffect(() => {
    let cancelled = false;
    async function draw() {
      const renderer = rendererRef.current;
      if (!renderer || !dataset || !canvasRef.current || uploadedRef.current !== dataset) return;
      try {
        const t = renderer.render(dataset, hillshade, hypsometry);
        if (!cancelled) {
          renderer.blitToCanvas(canvasRef.current);
          // 自动化/调试钩子:暴露渲染器以便读回 FBO 像素
          (window as any).__reliefRenderer = renderer;
          store.setTiming(t);
        }
      } catch (err) {
        if (!cancelled) store.setError((err as Error).message);
      }
    }
    draw();
    return () => {
      cancelled = true;
    };
  }, [dataset, hillshade, hypsometry]);

  return (
    <div class="viewport">
      <div class="canvas-wrap" style={props.height ? `min-height:${props.height}px` : ''}>
        <canvas ref={canvasRef} style="object-fit:contain" />
        {!dataset && (
          <div class="empty">
            <div class="big">🏔</div>
            尚未加载 DEM,请先到「DEM 数据」页导入或生成测试地形
          </div>
        )}
        {props.children}
      </div>
      {timing && (
        <div class="hud">
          <span>
            法线 <b>{timing.normalMs.toFixed(1)}ms</b>
          </span>
          <span>
            环境光遮蔽 <b>{timing.aoMs.toFixed(1)}ms</b>
          </span>
          <span>
            阴影 <b>{timing.shadowMs.toFixed(1)}ms</b>
          </span>
          <span>
            合成 <b>{timing.compositeMs.toFixed(1)}ms</b>
          </span>
          <span>
            总计 <b style="color:var(--brand-dark)">{timing.totalMs.toFixed(1)}ms</b>
          </span>
        </div>
      )}
    </div>
  );
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
