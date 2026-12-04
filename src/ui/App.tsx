import { store, useStore, type PageId } from '../state/store';
import { Toast } from './components';
import { ProjectPage } from './pages/ProjectPage';
import { DemPage } from './pages/DemPage';
import { HillshadePage } from './pages/HillshadePage';
import { HypsometryPage } from './pages/HypsometryPage';
import { LabelsPage } from './pages/LabelsPage';
import { ExportPage } from './pages/ExportPage';

const TABS: Array<[PageId, string]> = [
  ['project', '工程'],
  ['dem', 'DEM 数据'],
  ['hillshade', '晕渲设置'],
  ['hypsometry', '分层设色'],
  ['labels', '标注排版'],
  ['export', '出图'],
];

export function App() {
  const page = useStore((s) => s.page);
  const projectName = useStore((s) => s.project.name);

  return (
    <div class="app-shell">
      <header class="app-header">
        <h1>山体晕渲制图系统</h1>
        <span class="project-name">{projectName}</span>
        <div class="spacer" />
        <nav class="tabs">
          {TABS.map(([id, label]) => (
            <button key={id} class={page === id ? 'active' : ''} onClick={() => store.setPage(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main>
        {page === 'project' && <ProjectPage />}
        {page === 'dem' && <DemPage />}
        {page === 'hillshade' && <HillshadePage />}
        {page === 'hypsometry' && <HypsometryPage />}
        {page === 'labels' && <LabelsPage />}
        {page === 'export' && <ExportPage />}
      </main>

      <Toast />
    </div>
  );
}
