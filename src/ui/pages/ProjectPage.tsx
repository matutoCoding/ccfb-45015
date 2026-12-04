import { useEffect } from 'preact/hooks';
import { store, useStore } from '../../state/store';

export function ProjectPage() {
  const project = useStore((s) => s.project);
  const projects = useStore((s) => s.projects);
  const dataset = useStore((s) => s.dataset);

  useEffect(() => {
    store.refreshProjects();
  }, []);

  return (
    <div class="page">
      <div class="panel">
        <h2>工程管理</h2>
        <label class="field">
          <span>工程名称</span>
          <input
            type="text"
            value={project.name}
            onInput={(e) => store.updateProject({ name: (e.target as HTMLInputElement).value })}
          />
        </label>
        <div class="kv-grid" style="margin-bottom:14px">
          <span class="k">创建时间</span>
          <span>{new Date(project.createdAt).toLocaleString()}</span>
          <span class="k">最近修改</span>
          <span>{new Date(project.updatedAt).toLocaleString()}</span>
          <span class="k">DEM 数据</span>
          <span>{dataset ? `${dataset.name}（${dataset.width}×${dataset.height}）` : '未加载'}</span>
          <span class="k">标注数量</span>
          <span>{project.labels.length} 条</span>
        </div>
        <div class="row-actions">
          <button class="btn" onClick={() => store.persist().then(() => store.setError('工程已保存到本地 IndexedDB')).catch((e) => store.setError(e.message))}>
            💾 保存工程
          </button>
          <button class="btn secondary" onClick={() => store.newProject()}>＋ 新建工程</button>
        </div>
        <h3>说明</h3>
        <p class="muted" style="font-size:12px">
          工程设置与 DEM 切片均持久化在浏览器 IndexedDB 中,关闭页面后可重新打开。
          单个浏览器站点默认配额通常为磁盘的 60% 左右,4000×4000 的 Float32 DEM 约 64MB。
        </p>
      </div>

      <div class="panel">
        <h2>已保存工程 ({projects.length})</h2>
        {projects.length === 0 && <div class="empty">暂无已保存工程</div>}
        {projects.map((p) => (
          <div class="project-card" key={p.id}>
            <div class="head">
              <b>{p.name}</b>
              <span class="badge">{p.demStorageKey ? '含 DEM' : '仅设置'}</span>
            </div>
            <div class="muted" style="font-size:12px;margin-bottom:8px">
              更新于 {new Date(p.updatedAt).toLocaleString()} · 标注 {p.labels.length} 条
            </div>
            <div class="row-actions">
              <button
                class="btn small"
                disabled={p.id === project.id}
                onClick={() => store.openProject(p).catch((e) => store.setError(e.message))}
              >
                打开
              </button>
              <button
                class="btn small danger"
                onClick={() => {
                  if (confirm(`确定删除工程「${p.name}」?关联的 DEM 切片会一并删除。`)) {
                    store.removeProject(p.id).catch((e) => store.setError(e.message));
                  }
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
