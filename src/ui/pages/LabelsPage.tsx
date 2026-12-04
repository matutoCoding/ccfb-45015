import { useEffect, useRef, useState } from 'preact/hooks';
import type { MapLabel } from '../../types';
import { store, useStore } from '../../state/store';
import { ReliefViewport } from '../components';
import { autoPlaceLabels, DEFAULT_NAME_POOLS } from '../../core/labelLayout';

const uid = (kind: string) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** 在晕渲画布上叠加标注层,与 WebGL 底图坐标对齐 */
function LabelOverlay() {
  const dataset = useStore((s) => s.dataset);
  const labels = useStore((s) => s.project.labels);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  if (!dataset) return null;
  // contain 适配:DEM 等比缩放到容器
  const scale = Math.min(box.w / dataset.width, box.h / dataset.height);
  const drawW = dataset.width * scale;
  const drawH = dataset.height * scale;
  const offX = (box.w - drawW) / 2;
  const offY = (box.h - drawH) / 2;

  return (
    <div ref={wrapRef} style="position:absolute;inset:0;pointer-events:none">
      <div style={`position:absolute;left:${offX}px;top:${offY}px;width:${drawW}px;height:${drawH}px`}>
        {labels.filter((l) => l.visible).map((l) => {
          const cx = l.x * scale;
          const cy = l.y * scale;
          const fs = Math.max(9, l.fontSize * Math.max(0.85, scale * 2.4));
          return (
            <div
              key={l.id}
              style={`position:absolute;left:${cx}px;top:${cy}px;transform:translate(-50%,-50%) rotate(${l.angle}deg);
                color:${l.color};font-size:${fs}px;font-weight:${l.kind === 'mountain' ? 700 : 600};
                font-style:${l.kind === 'river' ? 'italic' : 'normal'};white-space:nowrap;
                text-shadow:0 0 3px #fff,0 0 3px #fff,0 0 2px #fff;`}
            >
              {l.text}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function LabelsPage() {
  const dataset = useStore((s) => s.dataset);
  const labels = useStore((s) => s.project.labels);
  const [mtnCount, setMtnCount] = useState(8);
  const [riverCount, setRiverCount] = useState(5);
  const [selected, setSelected] = useState<string | null>(null);

  function runAuto() {
    if (!dataset) return;
    const placed = autoPlaceLabels(dataset.overview, {
      mountainCount: mtnCount,
      riverCount: riverCount,
      mountainNamePool: DEFAULT_NAME_POOLS.mountains,
      riverNamePool: DEFAULT_NAME_POOLS.rivers,
      padding: 1.5,
    });
    // 保留用户手动添加的湖名/地名,只替换自动山名/河名
    const manual = labels.filter((l) => l.kind === 'lake' || l.kind === 'place');
    store.setLabels([...manual, ...placed]);
    store.setError(`自动排布 ${placed.length} 条标注(山名沿脊线切线、河名沿河谷流向,碰撞已避让)`);
    setTimeout(() => store.setError(null), 4500);
  }

  function addManual(kind: MapLabel['kind']) {
    if (!dataset) return;
    const label: MapLabel = {
      id: uid(kind),
      kind,
      text: kind === 'lake' ? '新湖泊' : '新地名',
      x: dataset.width / 2,
      y: dataset.height / 2,
      angle: 0,
      fontSize: kind === 'lake' ? 18 : 14,
      color: kind === 'lake' ? '#1d4e77' : '#222',
      length: 80,
      visible: true,
    };
    store.upsertLabel(label);
    setSelected(label.id);
  }

  const current = labels.find((l) => l.id === selected) ?? null;

  return (
    <div class="page">
      <div class="panel">
        <h2>标注排版</h2>
        <h3>自动排布</h3>
        <p class="muted" style="font-size:12px">
          引擎在概览格网上做 D8 汇流累积提取河谷线、曲率+局部高点提取山脊:
          河名沿水流方向排,山名沿脊线切线排且只落在脊顶,自动做轴对齐碰撞避让,不会压到另一侧山坡。
        </p>
        <label class="field">
          <span>山名数量</span>
          <input type="number" min={1} max={30} value={mtnCount}
            onInput={(e) => setMtnCount(parseInt((e.target as HTMLInputElement).value))} />
        </label>
        <label class="field">
          <span>河名数量</span>
          <input type="number" min={1} max={20} value={riverCount}
            onInput={(e) => setRiverCount(parseInt((e.target as HTMLInputElement).value))} />
        </label>
        <button class="btn" style="width:100%" disabled={!dataset} onClick={runAuto}>
          按地形走向自动排布
        </button>

        <h3>手动标注</h3>
        <div class="row-actions" style="margin-bottom:12px">
          <button class="btn secondary small" disabled={!dataset} onClick={() => addManual('lake')}>＋ 湖名</button>
          <button class="btn secondary small" disabled={!dataset} onClick={() => addManual('place')}>＋ 地名</button>
          <button class="btn ghost small" disabled={labels.length === 0}
            onClick={() => { store.setLabels([]); setSelected(null); }}>清空全部</button>
        </div>

        <h3>标注列表 ({labels.length})</h3>
        <div style="max-height:260px;overflow:auto">
          {labels.length === 0 && <p class="muted" style="font-size:12px">暂无标注</p>}
          {labels.map((l) => (
            <div class="label-card" key={l.id}
              style={`cursor:pointer;border-color:${selected === l.id ? 'var(--brand)' : 'var(--line)'}`}
              onClick={() => setSelected(l.id)}>
              <div class="head">
                <b>{l.text}</b>
                <span class="badge">{l.kind === 'mountain' ? '山' : l.kind === 'river' ? '河' : l.kind === 'lake' ? '湖' : '地'}</span>
              </div>
              <div class="muted mono" style="font-size:11px">
                ({l.x.toFixed(0)}, {l.y.toFixed(0)}) · {l.angle.toFixed(1)}°
              </div>
            </div>
          ))}
        </div>

        {current && (
          <>
            <h3>编辑选中标注</h3>
            <label class="field">
              <span>文字</span>
              <input type="text" value={current.text}
                onInput={(e) => store.upsertLabel({ ...current, text: (e.target as HTMLInputElement).value })} />
            </label>
            <label class="field">
              <span>x / y(DEM 像素)</span>
              <div class="row">
                <input type="number" value={Math.round(current.x)}
                  onInput={(e) => store.upsertLabel({ ...current, x: parseFloat((e.target as HTMLInputElement).value) })} />
                <input type="number" value={Math.round(current.y)}
                  onInput={(e) => store.upsertLabel({ ...current, y: parseFloat((e.target as HTMLInputElement).value) })} />
              </div>
            </label>
            <label class="field">
              <span>排版角度 {current.angle.toFixed(1)}°</span>
              <input type="range" min={-90} max={90} step={0.5} value={current.angle} style="width:100%"
                onInput={(e) => store.upsertLabel({ ...current, angle: parseFloat((e.target as HTMLInputElement).value) })} />
            </label>
            <label class="field">
              <span>字号</span>
              <input type="number" min={8} max={40} value={current.fontSize}
                onInput={(e) => store.upsertLabel({ ...current, fontSize: parseFloat((e.target as HTMLInputElement).value) })} />
            </label>
            <div class="row-actions">
              <button class="btn ghost small" onClick={() => store.upsertLabel({ ...current, visible: !current.visible })}>
                {current.visible ? '隐藏' : '显示'}
              </button>
              <button class="btn danger small" onClick={() => { store.removeLabel(current.id); setSelected(null); }}>
                删除
              </button>
            </div>
          </>
        )}
      </div>

      <ReliefViewport height={620}>
        <LabelOverlay />
      </ReliefViewport>
    </div>
  );
}
