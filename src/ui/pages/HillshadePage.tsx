import { useState } from 'preact/hooks';
import type { DirectionalLight } from '../../types';
import { store, useStore } from '../../state/store';
import { ReliefViewport, Slider, Toggle } from '../components';
import { Terrain3DViewport } from './Terrain3DViewport';

const uid = () => `light-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function HillshadePage() {
  const hs = useStore((s) => s.project.hillshade);
  const dataset = useStore((s) => s.dataset);
  const [view3d, setView3d] = useState(false);

  function updateLight(id: string, patch: Partial<DirectionalLight>) {
    store.updateHillshade({
      lights: hs.lights.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    });
  }

  function addLight() {
    if (hs.lights.length >= 6) return;
    store.updateHillshade({
      lights: [...hs.lights, { id: uid(), azimuth: 180, elevation: 30, intensity: 0.35, enabled: true }],
    });
  }

  function removeLight(id: string) {
    store.updateHillshade({ lights: hs.lights.filter((l) => l.id !== id) });
  }

  return (
    <div class="page">
      <div class="panel">
        <h2>晕渲设置</h2>

        <h3>多方向光源 ({hs.lights.length}/6)</h3>
        <p class="muted" style="font-size:12px">
          每个光源独立计算漫反射并加权,北坡由北向/东向补光与天光托底,不会一片死黑。
          主光(第 1 盏)配合坡向自适应,可按每块地形的坡面朝向微调。
        </p>
        {hs.lights.map((l, i) => (
          <div class="light-card" key={l.id}>
            <div class="head">
              <b>
                {i === 0 ? '主光' : `补光 ${i}`}
                {!l.enabled && <span class="badge" style="margin-left:6px">停用</span>}
              </b>
              <div class="row-actions">
                <Toggle label="" checked={l.enabled} onChange={(v) => updateLight(l.id, { enabled: v })} />
                {hs.lights.length > 1 && (
                  <button class="btn small ghost" onClick={() => removeLight(l.id)}>删除</button>
                )}
              </div>
            </div>
            <Slider label="方位角(北0°,顺时针)" value={l.azimuth} min={0} max={360} step={1} unit="°"
              disabled={!l.enabled} onChange={(v) => updateLight(l.id, { azimuth: v })} />
            <Slider label="高度角" value={l.elevation} min={5} max={89} step={1} unit="°"
              disabled={!l.enabled} onChange={(v) => updateLight(l.id, { elevation: v })} />
            <Slider label="强度权重" value={l.intensity} min={0.05} max={1.5} step={0.05}
              disabled={!l.enabled} onChange={(v) => updateLight(l.id, { intensity: v })} />
          </div>
        ))}
        <button class="btn secondary" style="width:100%;margin-bottom:14px" disabled={hs.lights.length >= 6} onClick={addLight}>
          ＋ 添加光源
        </button>

        <h3>坡向自适应与天光</h3>
        <Slider label="坡向自适应强度" value={hs.aspectAdaptive} min={0} max={1} step={0.05}
          onChange={(v) => store.updateHillshade({ aspectAdaptive: v })} />
        <Slider label="环境天光(北坡托底)" value={hs.ambient} min={0.05} max={0.8} step={0.01}
          onChange={(v) => store.updateHillshade({ ambient: v })} />
        <Slider label="垂直夸张" value={hs.verticalExaggeration} min={0.5} max={4} step={0.1} unit="×"
          onChange={(v) => store.updateHillshade({ verticalExaggeration: v })} />

        <h3>阴影与山谷环境光遮蔽</h3>
        <Slider label="软阴影强度(0=关闭)" value={hs.shadow} min={0} max={1} step={0.05}
          onChange={(v) => store.updateHillshade({ shadow: v })} />
        <Slider label="阴影步长(像元)" value={hs.shadowStep} min={2} max={16} step={1}
          onChange={(v) => store.updateHillshade({ shadowStep: v })} />
        <Slider label="阴影追踪距离(像元)" value={hs.shadowMaxDist} min={16} max={400} step={8}
          onChange={(v) => store.updateHillshade({ shadowMaxDist: v })} />
        <Slider label="环境光遮蔽强度" value={hs.ao} min={0} max={1} step={0.05}
          onChange={(v) => store.updateHillshade({ ao: v })} />
        <Slider label="AO 采样半径(像元)" value={hs.aoRadius} min={2} max={16} step={1}
          onChange={(v) => store.updateHillshade({ aoRadius: v })} />

        <h3>影调</h3>
        <Slider label="对比度" value={hs.contrast} min={0.6} max={1.8} step={0.02}
          onChange={(v) => store.updateHillshade({ contrast: v })} />
        <Slider label="亮度" value={hs.brightness} min={0.5} max={1.6} step={0.02}
          onChange={(v) => store.updateHillshade({ brightness: v })} />
        {!dataset && <p class="warn" style="font-size:12px">请先在 DEM 页加载数据</p>}
      </div>

      <div>
        <div class="row-actions" style="margin-bottom:10px">
          <button class={`btn ${!view3d ? '' : 'secondary'}`} onClick={() => setView3d(false)}>二维晕渲</button>
          <button class={`btn ${view3d ? '' : 'secondary'}`} onClick={() => setView3d(true)} disabled={!dataset}>
            三维立体查看
          </button>
        </div>
        {view3d ? <Terrain3DViewport height={620} /> : <ReliefViewport height={620} />}
      </div>
    </div>
  );
}
