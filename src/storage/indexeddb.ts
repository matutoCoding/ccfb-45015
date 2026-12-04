// IndexedDB 持久化:
//  projects: 工程元数据(设置、标注、demStorageKey)
//  demTiles: DEM 切片二进制,key = `${demKey}/${tileKey}`,值 {data: ArrayBuffer, meta}
//  demMeta : 数据集级元数据(概览 Float32、水面掩膜等)
//  blobs  : 导出图等大块二进制

import type { DemDataset, DemTile, Project } from '../types';
import { TILE_KEY } from '../types';

const DB_NAME = 'relief-cartography';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_TILES = 'demTiles';
const STORE_META = 'demMeta';
const STORE_BLOBS = 'blobs';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_TILES)) db.createObjectStore(STORE_TILES);
      if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
      if (!db.objectStoreNames.contains(STORE_BLOBS)) db.createObjectStore(STORE_BLOBS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

// ---------- 工程 ----------

export async function listProjects(): Promise<Project[]> {
  const all = await tx(STORE_PROJECTS, 'readonly', (s) => s.getAll() as IDBRequest<Project[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(project: Project): Promise<void> {
  project.updatedAt = Date.now();
  await tx(STORE_PROJECTS, 'readwrite', (s) => s.put(project));
}

export async function deleteProject(id: string): Promise<void> {
  const project = await tx(STORE_PROJECTS, 'readonly', (s) => s.get(id) as IDBRequest<Project | undefined>);
  if (project?.demStorageKey) await deleteDem(project.demStorageKey);
  await tx(STORE_PROJECTS, 'readwrite', (s) => s.delete(id));
}

// ---------- DEM 切片 ----------

interface StoredTile {
  col: number;
  row: number;
  width: number;
  height: number;
  data: ArrayBuffer;
}

export async function saveDem(demKey: string, dataset: DemDataset): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction([STORE_TILES, STORE_META], 'readwrite');
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    const tileStore = t.objectStore(STORE_TILES);
    for (const [key, tile] of dataset.tiles) {
      const rec: StoredTile = {
        col: tile.col,
        row: tile.row,
        width: tile.width,
        height: tile.height,
        // 复制一份独立 ArrayBuffer,避免视图被外部释放
        data: tile.data.slice().buffer,
      };
      tileStore.put(rec, `${demKey}/${key}`);
    }
    t.objectStore(STORE_META).put(
      {
        id: dataset.id,
        name: dataset.name,
        width: dataset.width,
        height: dataset.height,
        cellSize: dataset.cellSize,
        crs: dataset.crs,
        noDataRaw: dataset.noDataRaw,
        min: dataset.min,
        max: dataset.max,
        tileSize: dataset.tileSize,
        tilesX: dataset.tilesX,
        tilesY: dataset.tilesY,
        importedAt: dataset.importedAt,
        overview: {
          width: dataset.overview.width,
          height: dataset.overview.height,
          factor: dataset.overview.factor,
          cellSize: dataset.overview.cellSize,
          data: dataset.overview.data.slice().buffer,
        },
        waterMask: dataset.waterMask.slice().buffer,
        waterLevel: dataset.waterLevel.slice().buffer,
      },
      demKey,
    );
  });
}

export async function loadDem(demKey: string): Promise<DemDataset | null> {
  const meta = await tx(STORE_META, 'readonly', (s) => s.get(demKey) as IDBRequest<any>);
  if (!meta) return null;
  const db = await openDb();
  const tiles = new Map<string, DemTile>();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(STORE_TILES, 'readonly');
    const store = t.objectStore(STORE_TILES);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    for (let ty = 0; ty < meta.tilesY; ty++) {
      for (let tx0 = 0; tx0 < meta.tilesX; tx0++) {
        const key = TILE_KEY(tx0, ty);
        const req = store.get(`${demKey}/${key}`);
        req.onsuccess = () => {
          const rec = req.result as StoredTile | undefined;
          if (rec) {
            tiles.set(key, {
              col: rec.col,
              row: rec.row,
              width: rec.width,
              height: rec.height,
              data: new Float32Array(rec.data),
            });
          }
        };
      }
    }
  });

  return {
    id: meta.id,
    name: meta.name,
    width: meta.width,
    height: meta.height,
    cellSize: meta.cellSize,
    crs: meta.crs,
    noDataRaw: meta.noDataRaw,
    min: meta.min,
    max: meta.max,
    tileSize: meta.tileSize,
    tilesX: meta.tilesX,
    tilesY: meta.tilesY,
    tiles,
    overview: {
      width: meta.overview.width,
      height: meta.overview.height,
      factor: meta.overview.factor,
      cellSize: meta.overview.cellSize,
      data: new Float32Array(meta.overview.data),
    },
    waterMask: new Uint8Array(meta.waterMask),
    waterLevel: new Float32Array(meta.waterLevel),
    importedAt: meta.importedAt,
  };
}

export async function deleteDem(demKey: string): Promise<void> {
  const meta = await tx(STORE_META, 'readonly', (s) => s.get(demKey) as IDBRequest<any>);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction([STORE_TILES, STORE_META], 'readwrite');
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    const tileStore = t.objectStore(STORE_TILES);
    if (meta) {
      for (let ty = 0; ty < meta.tilesY; ty++) {
        for (let tx0 = 0; tx0 < meta.tilesX; tx0++) {
          tileStore.delete(`${demKey}/${TILE_KEY(tx0, ty)}`);
        }
      }
    }
    t.objectStore(STORE_META).delete(demKey);
  });
}

// ---------- 导出图暂存 ----------

export async function saveBlob(key: string, blob: Blob): Promise<void> {
  await tx(STORE_BLOBS, 'readwrite', (s) => s.put(blob, key));
}

export async function estimateStorage(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
  }
  return { usage: 0, quota: 0 };
}
