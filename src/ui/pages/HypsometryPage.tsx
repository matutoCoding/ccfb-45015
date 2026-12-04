import type { ColorStop } from '../../types';
import { store, useStore } from '../../state/store';
import { ReliefViewport, Slider, Toggle } from '../components';
import { makeDefaultStops } from '../../core/hypsometry';

const uid = () => `stop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function rgbCss(c: [number, number, number]): string {
  return `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
}

function parseHex(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

function toHex(c: [number, number, number]): string {
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`;
}

export function HypsometryPage() {
  const hyp = useStore((s) => s.project.hypsometry);
  const dataset = useStore((s) => s.dataset);
  const stops = [...hyp.stops].sort((a, b) => a.elevation - b.elevation);

  function update(id: string, patch: Partial<ColorStop>) {
    store.updateHypsometry({ stops: hyp.stops.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  }
  function remove(id: string) {
    if (hyp.stops.length <= 2) return;
    store.updateHypsometry({ stops: hyp.stops.filter((s) => s.id !== id) });
  }
  function add() {
    const elev = (hyp.min + hyp.max) / 2;
    store.updateHypsometry({
      stops: [...hyp.stops, { id: uid(), elevation: elev, color: [0.6, 0.55, 0.4] }],
    });
  }

  return (
    <div class="page">
      <div class="panel">
        <h2>分层设色</h2>
        <Toggle label="启用分层设色" checked={hyp.enabled} onChange={(v) => store.updateHypsometry({ enabled: v })} />
        <Slider label="与晕渲混合比例" value={hyp.blend} min={0} max={1} step={0.02}
          onChange={(v) => store.updateHypsometry({ blend: v })} />

        <h3>高程归一化范围</h3>
        <Slider label="下限(m)" value={hyp.min} min={dataset?.min ?? 0} max={hyp.max - 1} step={1}
          onChange={(v) => store.updateHypsometry({ min: v })} />
        <Slider label="上限(m)" value={hyp.max} min={hyp.min + 1} max={dataset?.max ?? 9000} step={1}
          onChange={(v) => store.updateHypsometry({ max: v })} />
        {dataset && (
          <button class="btn ghost small" style="margin-bottom:12px"
            onClick={() => store.updateHypsometry({ min: dataset.min, max: dataset.max })}>
            重置为 DEM 实际范围 ({dataset.min.toFixed(0)}~{dataset.max.toFixed(0)}m)
          </button>
        )}

        <h3>颜色带预览(低 → 高)</h3>
        <div class="ramp-editor">
          {stops.map((s) => (
            <div class="seg" key={s.id} style={`flex:1;background:${rgbCss(s.color)}`}
              title={`${s.elevation.toFixed(0)}m`} />
          ))}
        </div>
        <p class="muted" style="font-size:11px;margin-top:-4px">
          色带在 GPU 中按相邻控制点线性 mix,低地到高山过渡平滑;雪线以上自动趋近白色。
        </p>

        <h3>控制点编辑 ({stops.length})</h3>
        {stops.map((s) => (
          <div class="stop-card" key={s.id}>
            <div class="head">
              <input
                type="color"
                value={toHex(s.color)}
                onInput={(e) => update(s.id, { color: parseHex((e.target as HTMLInputElement).value) })}
              />
              <b class="mono">{s.elevation.toFixed(0)} m</b>
              <button class="btn small ghost" disabled={hyp.stops.length <= 2} onClick={() => remove(s.id)}>删</button>
            </div>
            <input
              type="range"
              min={hyp.min}
              max={hyp.max}
              step={1}
              value={s.elevation}
              style="width:100%;accent-color:var(--brand)"
              onInput={(e) => update(s.id, { elevation: parseFloat((e.target as HTMLInputElement).value) })}
            />
          </div>
        ))}
        <div class="row-actions">
          <button class="btn secondary small" onClick={add} disabled={hyp.stops.length >= 12}>＋ 添加控制点</button>
          {dataset && (
            <button class="btn ghost small"
              onClick={() => store.updateHypsometry({ stops: makeDefaultStops(dataset.min, dataset.max) })}>
              恢复测绘默认色带
            </button>
          )}
        </div>

        <h3>水面颜色</h3>
        <div class="row">
          <input type="color" value={toHex(hyp.waterColor)}
            onInput={(e) => store.updateHypsometry({ waterColor: parseHex((e.target as HTMLInputElement).value) })} />
          <span class="muted" style="font-size:12px">湖泊统一水色,不受高程渐变影响</span>
        </div>
      </div>

      <ReliefViewport height={620} />
    </div>
  );
}
