// 轻量全局 store:useReducer + 发布订阅,动作函数集中管理。
import { useEffect, useReducer } from 'preact/hooks';
import type {
  DemDataset,
  HillshadeSettings,
  HypsometrySettings,
  ExportSettings,
  MapLabel,
  Project,
} from '../types';
import { defaultExport, defaultHillshade, defaultHypsometry } from '../core/defaults';
import { loadDem, saveDem, saveProject, listProjects, deleteProject } from '../storage/indexeddb';

export type PageId = 'project' | 'dem' | 'hillshade' | 'hypsometry' | 'labels' | 'export';

export interface AppState {
  page: PageId;
  project: Project;
  dataset: DemDataset | null;
  /** 全屏合成数据的一份全分辨率副本(仅当前会话,不持久化) */
  fullDem: Float32Array | null;
  projects: Project[];
  busy: string | null;
  error: string | null;
  renderTiming: { normalMs: number; aoMs: number; shadowMs: number; compositeMs: number; totalMs: number } | null;
}

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function newProject(): Project {
  const now = Date.now();
  return {
    id: uid(),
    name: '未命名制图工程',
    createdAt: now,
    updatedAt: now,
    demStorageKey: null,
    hillshade: defaultHillshade(),
    hypsometry: { ...defaultHypsometry(0, 3000), initialized: false },
    export: defaultExport(),
    labels: [],
  };
}

let state: AppState = {
  page: 'project',
  project: newProject(),
  dataset: null,
  fullDem: null,
  projects: [],
  busy: null,
  error: null,
  renderTiming: null,
};

const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  emit();
}

export const store = {
  getState: () => state,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },

  setPage(page: PageId): void {
    setState({ page });
  },

  setError(error: string | null): void {
    setState({ error });
  },

  setBusy(busy: string | null): void {
    setState({ busy });
  },

  setTiming(t: AppState['renderTiming']): void {
    setState({ renderTiming: t });
  },

  updateProject(patch: Partial<Project>): void {
    setState({ project: { ...state.project, ...patch } });
  },

  updateHillshade(patch: Partial<HillshadeSettings>): void {
    setState({ project: { ...state.project, hillshade: { ...state.project.hillshade, ...patch } } });
  },

  updateHypsometry(patch: Partial<HypsometrySettings>): void {
    setState({ project: { ...state.project, hypsometry: { ...state.project.hypsometry, ...patch } } });
  },

  updateExport(patch: Partial<ExportSettings>): void {
    setState({ project: { ...state.project, export: { ...state.project.export, ...patch } } });
  },

  setLabels(labels: MapLabel[]): void {
    setState({ project: { ...state.project, labels } });
  },

  upsertLabel(label: MapLabel): void {
    const labels = state.project.labels.filter((l) => l.id !== label.id);
    labels.push(label);
    setState({ project: { ...state.project, labels } });
  },

  removeLabel(id: string): void {
    setState({ project: { ...state.project, labels: state.project.labels.filter((l) => l.id !== id) } });
  },

  setDataset(dataset: DemDataset, full: Float32Array | null): void {
    const hypsometry = state.project.hypsometry;
    // 仅在色带尚未绑定 DEM 范围时初始化,保留用户已编辑的色带
    const nextHypsometry = hypsometry.initialized
      ? hypsometry
      : { ...defaultHypsometry(dataset.min, dataset.max), enabled: hypsometry.enabled, blend: hypsometry.blend };
    setState({
      dataset,
      fullDem: full,
      project: {
        ...state.project,
        demStorageKey: dataset.id,
        hypsometry: nextHypsometry,
      },
    });
  },

  /** 持久化工程与 DEM 切片 */
  async persist(): Promise<void> {
    const { project, dataset } = state;
    if (dataset) {
      const key = project.demStorageKey ?? dataset.id;
      await saveDem(key, dataset);
      await saveProject({ ...project, demStorageKey: key });
    } else {
      await saveProject(project);
    }
    await this.refreshProjects();
  },

  async refreshProjects(): Promise<void> {
    setState({ projects: await listProjects() });
  },

  async openProject(project: Project): Promise<void> {
    let dataset: DemDataset | null = null;
    let full: Float32Array | null = null;
    if (project.demStorageKey) {
      dataset = await loadDem(project.demStorageKey);
      if (dataset) {
        full = new Float32Array(dataset.width * dataset.height);
        for (const tile of dataset.tiles.values()) {
          for (let y = 0; y < tile.height; y++) {
            full.set(
              tile.data.subarray(y * tile.width, (y + 1) * tile.width),
              (tile.row * dataset.tileSize + y) * dataset.width + tile.col * dataset.tileSize,
            );
          }
        }
      }
    }
    // 旧版本工程无 initialized 字段:已带自定义色带即视为已初始化
    const migrated: Project = {
      ...structuredClone(project),
      hypsometry: { ...project.hypsometry, initialized: project.hypsometry.initialized ?? true },
    };
    setState({ project: migrated, dataset, fullDem: full, page: 'dem' });
  },

  async removeProject(id: string): Promise<void> {
    await deleteProject(id);
    await this.refreshProjects();
  },

  /** 新建空白工程 */
  newProject(): void {
    setState({ project: newProject(), dataset: null, fullDem: null, renderTiming: null, page: 'dem' });
  },
};

export function useStore<T>(selector: (s: AppState) => T): T {
  // 每次通知触发一次 reducer,重渲染时读取最新快照
  const [, tick] = useReducer((n: number, _: unknown) => n + 1, 0);
  useEffect(() => store.subscribe(() => tick(undefined)), []);
  return selector(store.getState());
}
