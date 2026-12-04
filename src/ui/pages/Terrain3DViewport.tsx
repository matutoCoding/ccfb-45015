import { useEffect, useRef } from 'preact/hooks';
import { useStore } from '../../state/store';
import { TerrainView3D } from '../../gl/TerrainView3D';

export function Terrain3DViewport(props: { height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<TerrainView3D | null>(null);
  const dataset = useStore((s) => s.dataset);

  useEffect(() => {
    if (!ref.current) return;
    try {
      viewRef.current = new TerrainView3D(ref.current);
    } catch (err) {
      // 上下文创建失败时静默,由二维视口兜底
      console.warn(err);
    }
    return () => viewRef.current?.dispose();
  }, []);

  useEffect(() => {
    if (viewRef.current && dataset) viewRef.current.setDataset(dataset);
  }, [dataset]);

  return (
    <div class="viewport">
      <div class="canvas-wrap" style={props.height ? `min-height:${props.height}px` : ''}>
        <canvas ref={ref} style="width:100%;height:100%" />
      </div>
      <div class="hud">
        <span>🖱 拖拽旋转 · 滚轮缩放</span>
        <span class="muted">三维仅用于立体检查,出图始终为二维正射</span>
      </div>
    </div>
  );
}
