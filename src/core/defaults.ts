import type { ExportSettings, HillshadeSettings, HypsometrySettings } from '../types';

let seq = 0;
const lid = () => `light-${Date.now().toString(36)}-${seq++}`;
const sid = (i: number) => `stop-${i}`;

/**
 * 默认多光源:西北主光(测绘传统) + 北补光 + 东向低角度补光。
 * 补光保证北坡不会一片黑 —— 北坡同时接收东/北补光与天光。
 */
export function defaultHillshade(): HillshadeSettings {
  return {
    lights: [
      { id: lid(), azimuth: 315, elevation: 45, intensity: 0.85, enabled: true },
      { id: lid(), azimuth: 0, elevation: 35, intensity: 0.45, enabled: true },
      { id: lid(), azimuth: 90, elevation: 25, intensity: 0.3, enabled: true },
    ],
    aspectAdaptive: 0.55,
    verticalExaggeration: 1.6,
    ambient: 0.32,
    shadow: 0.55,
    ao: 0.6,
    aoRadius: 6,
    shadowStep: 4,
    shadowMaxDist: 120,
    contrast: 1.08,
    brightness: 1.0,
  };
}

export function defaultHypsometry(min: number, max: number): HypsometrySettings {
  // 延迟 import 避免循环;色带控制点按 DEM 实际高程展开
  const stops = [
    { t: 0.0, color: [0.16, 0.32, 0.18] as [number, number, number] },
    { t: 0.18, color: [0.36, 0.55, 0.29] as [number, number, number] },
    { t: 0.38, color: [0.72, 0.68, 0.42] as [number, number, number] },
    { t: 0.58, color: [0.76, 0.55, 0.34] as [number, number, number] },
    { t: 0.78, color: [0.62, 0.45, 0.38] as [number, number, number] },
    { t: 0.92, color: [0.86, 0.84, 0.8] as [number, number, number] },
    { t: 1.0, color: [0.97, 0.98, 1.0] as [number, number, number] },
  ].map((s, i) => ({ id: sid(i), elevation: min + s.t * (max - min), color: s.color }));

  return {
    enabled: true,
    blend: 0.42,
    min,
    max,
    stops,
    waterColor: [0.27, 0.47, 0.66],
    initialized: true,
  };
}

export function defaultExport(): ExportSettings {
  return {
    paper: 'A3',
    widthMm: 420,
    heightMm: 297,
    orientation: 'landscape',
    dpi: 300,
    scale: 50000,
    showGrid: true,
    showScaleBar: true,
    showLegend: true,
  };
}
