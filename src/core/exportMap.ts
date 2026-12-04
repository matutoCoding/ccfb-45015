// 二维出图:按纸张毫米 + DPI + 比例尺计算图面,
// WebGL 渲染结果作为底图,Canvas 2D 叠加标注、格网、比例尺与图例,导出 PNG。

import type { DemDataset, ExportSettings, MapLabel } from '../types';

export interface PaperLayout {
  /** 画布像素尺寸(含页边) */
  canvasW: number;
  canvasH: number;
  /** 地图区在画布中的像素矩形 */
  mapX: number;
  mapY: number;
  mapW: number;
  mapH: number;
  /** 地图区每个画布像素对应的 DEM 像元数(>1 表示降采样) */
  demPerPixel: number;
  /** DEM 到地图区的缩放 */
  scale: number;
}

const MM_PER_INCH = 25.4;
const MARGIN_MM = 12;
const HEADER_MM = 10;

export function mmToPx(mm: number, dpi: number): number {
  return Math.round((mm / MM_PER_INCH) * dpi);
}

/**
 * 计算版面:地图区物理尺寸 = DEM 像元数 * cellSize / 比例尺,
 * 放不下时按纸张等比缩小(等效调整输出比例尺并提示)。
 */
export function computeLayout(dem: DemDataset, settings: ExportSettings): PaperLayout {
  const paperW = settings.orientation === 'landscape' ? Math.max(settings.widthMm, settings.heightMm) : Math.min(settings.widthMm, settings.heightMm);
  const paperH = settings.orientation === 'landscape' ? Math.min(settings.widthMm, settings.heightMm) : Math.max(settings.widthMm, settings.heightMm);
  const canvasW = mmToPx(paperW, settings.dpi);
  const canvasH = mmToPx(paperH, settings.dpi);
  const margin = mmToPx(MARGIN_MM, settings.dpi);
  const header = mmToPx(HEADER_MM, settings.dpi);

  // 地面宽度(米)= 像元数 * cellSize / scale * 1000(mm/m)
  const groundWmm = (dem.width * dem.cellSize / settings.scale) * 1000;
  const groundHmm = (dem.height * dem.cellSize / settings.scale) * 1000;
  const availWmm = paperW - MARGIN_MM * 2;
  const availHmm = paperH - MARGIN_MM * 2 - HEADER_MM;

  const fit = Math.min(1, availWmm / groundWmm, availHmm / groundHmm);
  const mapWmm = groundWmm * fit;
  const mapHmm = groundHmm * fit;
  const mapW = mmToPx(mapWmm, settings.dpi);
  const mapH = mmToPx(mapHmm, settings.dpi);
  const mapX = Math.round((canvasW - mapW) / 2);
  const mapY = margin + header;
  const scale = mapW / dem.width;
  const demPerPixel = 1 / scale;

  return { canvasW, canvasH, mapX, mapY, mapW, mapH, demPerPixel, scale };
}

export interface DrawOverlaysOptions {
  ctx: CanvasRenderingContext2D;
  layout: PaperLayout;
  dem: DemDataset;
  settings: ExportSettings;
  labels: MapLabel[];
}

/** 在地图区上叠加矢量要素(标注/格网/比例尺/图例) */
export function drawOverlays(opts: DrawOverlaysOptions): void {
  const { ctx, layout, dem, settings, labels } = opts;
  const { mapX, mapY, mapW, mapH, scale } = layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(mapX, mapY, mapW, mapH);
  ctx.clip();

  if (settings.showGrid) drawGrid(ctx, layout, dem);

  // 标注:DEM 像素 -> 画布坐标,沿地形走向旋转
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const label of labels) {
    if (!label.visible) continue;
    const cx = mapX + label.x * scale;
    const cy = mapY + label.y * scale;
    if (cx < mapX || cx > mapX + mapW || cy < mapY || cy > mapY + mapH) continue;
    const fs = Math.max(8, label.fontSize * Math.max(0.8, scale * 2.2));
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((label.angle * Math.PI) / 180);
    ctx.font = `${label.kind === 'mountain' ? '700' : 'italic 600'} ${fs}px "Noto Sans SC","Microsoft YaHei",sans-serif`;
    ctx.lineWidth = Math.max(2, fs * 0.18);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.strokeText(label.text, 0, 0);
    ctx.fillStyle = label.color;
    ctx.fillText(label.text, 0, 0);
    ctx.restore();
  }
  ctx.restore();

  // 图廓
  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(mapX, mapY, mapW, mapH);

  if (settings.showScaleBar) drawScaleBar(ctx, layout, dem, settings);
  if (settings.showLegend) drawLegend(ctx, layout);
  drawHeader(ctx, layout, dem, settings);
}

function drawGrid(ctx: CanvasRenderingContext2D, layout: PaperLayout, dem: DemDataset): void {
  const { mapX, mapY, mapW, mapH, scale } = layout;
  // 取约 8~10 条格网线,对齐到漂亮的地面间距
  const groundW = dem.width * dem.cellSize;
  const rawStep = groundW / 8;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const niceSteps = [1, 2, 5, 10].map((m) => m * mag);
  const step = niceSteps.find((s) => s >= rawStep) ?? niceSteps[niceSteps.length - 1];
  ctx.strokeStyle = 'rgba(40,60,90,0.28)';
  ctx.lineWidth = 0.8;
  ctx.fillStyle = 'rgba(40,60,90,0.7)';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'center';
  for (let gx = 0; gx <= dem.width * dem.cellSize; gx += step) {
    const x = mapX + (gx / dem.cellSize) * scale;
    if (x > mapX + mapW) break;
    ctx.beginPath();
    ctx.moveTo(x, mapY);
    ctx.lineTo(x, mapY + mapH);
    ctx.stroke();
    ctx.fillText(`${Math.round(gx)}m`, x, mapY + mapH + 12);
  }
  ctx.textAlign = 'right';
  for (let gy = 0; gy <= dem.height * dem.cellSize; gy += step) {
    const y = mapY + mapH - (gy / dem.cellSize) * scale;
    if (y < mapY) break;
    ctx.beginPath();
    ctx.moveTo(mapX, y);
    ctx.lineTo(mapX + mapW, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(gy)}m`, mapX - 4, y);
  }
}

function drawScaleBar(ctx: CanvasRenderingContext2D, layout: PaperLayout, dem: DemDataset, settings: ExportSettings): void {
  // 比例尺条:选 1/2/5 × 10^n 中约为图幅宽 1/4 的地面长度
  const targetGround = (layout.mapW / mmToPx(1, settings.dpi) / 1000) * settings.scale / 4;
  const mag = 10 ** Math.floor(Math.log10(targetGround));
  const candidates = [1, 2, 5, 10].map((m) => m * mag);
  const ground = candidates.find((c) => c >= targetGround) ?? candidates[candidates.length - 1];
  const barPx = (ground / dem.cellSize) * layout.scale;
  const x0 = layout.mapX;
  const y0 = layout.canvasH - mmToPx(8, settings.dpi);
  const segH = mmToPx(1.6, settings.dpi);

  ctx.fillStyle = '#222';
  ctx.font = `${mmToPx(2.6, settings.dpi)}px sans-serif`;
  ctx.textAlign = 'left';
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#222' : '#fff';
    ctx.fillRect(x0 + (i * barPx) / 4, y0, barPx / 4, segH);
  }
  ctx.strokeStyle = '#222';
  ctx.strokeRect(x0, y0, barPx, segH);
  ctx.fillStyle = '#222';
  ctx.fillText(`0`, x0, y0 + segH + 12);
  ctx.textAlign = 'center';
  ctx.fillText(`${ground / 2}`, x0 + barPx / 2, y0 + segH + 12);
  ctx.textAlign = 'right';
  const unit = ground >= 1000 ? `${ground / 1000} km` : `${ground} m`;
  ctx.fillText(unit, x0 + barPx, y0 + segH + 12);
  ctx.textAlign = 'left';
  ctx.fillText(`1:${settings.scale}`, x0, y0 - 6);
}

function drawLegend(ctx: CanvasRenderingContext2D, layout: PaperLayout): void {
  const w = mmToPx(42, 300);
  const h = mmToPx(6, 300);
  const x0 = layout.mapX + layout.mapW - w;
  const y0 = layout.canvasH - mmToPx(12, 300);
  const grad = ctx.createLinearGradient(x0, 0, x0 + w, 0);
  grad.addColorStop(0, 'rgb(41,82,46)');
  grad.addColorStop(0.4, 'rgb(184,173,107)');
  grad.addColorStop(0.75, 'rgb(158,115,97)');
  grad.addColorStop(1, 'rgb(247,250,255)');
  ctx.fillStyle = grad;
  ctx.fillRect(x0, y0, w, h);
  ctx.strokeStyle = '#333';
  ctx.strokeRect(x0, y0, w, h);
  ctx.fillStyle = '#222';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('高', x0 - 14, y0 + h);
  ctx.textAlign = 'right';
  ctx.fillText('低', x0 + w + 14, y0 + h);
}

function drawHeader(ctx: CanvasRenderingContext2D, layout: PaperLayout, dem: DemDataset, settings: ExportSettings): void {
  ctx.fillStyle = '#1a1a1a';
  ctx.font = `700 ${mmToPx(5, settings.dpi)}px "Noto Sans SC","Microsoft YaHei",sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${dem.name} · 山体晕渲图`, layout.mapX, mmToPx(10, settings.dpi));
  ctx.font = `${mmToPx(2.8, settings.dpi)}px sans-serif`;
  ctx.fillStyle = '#555';
  ctx.textAlign = 'right';
  ctx.fillText(
    `${settings.dpi} DPI · ${settings.widthMm}×${settings.heightMm}mm · ${dem.crs}`,
    layout.mapX + layout.mapW,
    mmToPx(10, settings.dpi),
  );
}

/** 触发浏览器下载 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
