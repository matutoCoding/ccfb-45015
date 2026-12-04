// 全局领域类型定义

/** 单块 DEM 切片(行优先,无效值为 NaN) */
export interface DemTile {
  /** 切片在整个格网中的列索引(像素对齐) */
  col: number;
  /** 切片在整个格网中的行索引 */
  row: number;
  width: number;
  height: number;
  /** 高程数据,长度 width*height */
  data: Float32Array;
}

/** 全图概览(降采样),用于标注布局、三维预览与 UI 缩略 */
export interface DemOverview {
  width: number;
  height: number;
  cellSize: number;
  /** 概览每格对应原始 DEM 的像素边长 */
  factor: number;
  data: Float32Array;
}

/** 一个已加载的 DEM 数据集 */
export interface DemDataset {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 像元地面尺寸(米或经纬度,仅用于比例尺与三维垂向比例) */
  cellSize: number;
  /** 坐标参考系名称(可读字符串,展示用) */
  crs: string;
  noDataRaw: number | null;
  min: number;
  max: number;
  tileSize: number;
  /** 切片行列数 */
  tilesX: number;
  tilesY: number;
  tiles: Map<string, DemTile>;
  overview: DemOverview;
  /** 湖盆掩膜:原始分辨率,true=水面(由湖平面提取或导入) */
  waterMask: Uint8Array;
  /** 每个水面连通体的压平高程 */
  waterLevel: Float32Array;
  importedAt: number;
}

/** 方向光源(方位角/高度角均为度) */
export interface DirectionalLight {
  id: string;
  /** 方位角,正北=0,顺时针 */
  azimuth: number;
  /** 高度角,地平线=0,天顶=90 */
  elevation: number;
  /** 强度权重 */
  intensity: number;
  /** 是否启用 */
  enabled: boolean;
}

/** 晕渲设置 */
export interface HillshadeSettings {
  /** 多光源组合 */
  lights: DirectionalLight[];
  /** 按坡向自动微调主光照方向的强度 0~1 */
  aspectAdaptive: number;
  /** 垂直夸张系数 */
  verticalExaggeration: number;
  /** 环境光(天光)亮度 0~1 */
  ambient: number;
  /** 软阴影强度 0~1,0 关闭 */
  shadow: number;
  /** 环境光遮蔽强度 0~1 */
  ao: number;
  /** AO 采样半径(像元) */
  aoRadius: number;
  /** 阴影光线步进长度(像元) */
  shadowStep: number;
  /** 阴影最大追踪距离(像元) */
  shadowMaxDist: number;
  /** 晕渲整体对比度 */
  contrast: number;
  /** 晕渲亮度 */
  brightness: number;
}

/** 分层设色颜色带控制点 */
export interface ColorStop {
  id: string;
  /** 高程值 */
  elevation: number;
  /** 0~1 RGB */
  color: [number, number, number];
}

export interface HypsometrySettings {
  enabled: boolean;
  /** 与晕渲混合的比例 0=纯晕渲 1=纯设色 */
  blend: number;
  /** 颜色带按此范围归一化(默认取 DEM 最小/最大值) */
  min: number;
  max: number;
  stops: ColorStop[];
  /** 水面以下统一用设色(不参与渐变) */
  waterColor: [number, number, number];
  /** 色带是否已按某个 DEM 高程范围初始化(避免重复覆盖用户编辑) */
  initialized: boolean;
}

/** 标注类型 */
export type LabelKind = 'mountain' | 'river' | 'lake' | 'place';

export interface MapLabel {
  id: string;
  kind: LabelKind;
  text: string;
  /** 原始 DEM 像素坐标(标注锚点) */
  x: number;
  y: number;
  /** 排版角度(度,沿地形走向) */
  angle: number;
  fontSize: number;
  color: string;
  /** 文字沿走向的跨度(像素),用于碰撞检测 */
  length: number;
  visible: boolean;
}

/** 出图纸张(毫米)与比例尺设置 */
export interface ExportSettings {
  paper: 'A4' | 'A3' | 'A2' | 'custom';
  widthMm: number;
  heightMm: number;
  orientation: 'portrait' | 'landscape';
  dpi: number;
  /** 比例尺分母,1:scale */
  scale: number;
  showGrid: boolean;
  showScaleBar: boolean;
  showLegend: boolean;
}

/** 工程(持久化到 IndexedDB) */
export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** DEM 数据切片的二进制存储句柄(见 storage 层) */
  demStorageKey: string | null;
  hillshade: HillshadeSettings;
  hypsometry: HypsometrySettings;
  export: ExportSettings;
  labels: MapLabel[];
}

export const TILE_KEY = (col: number, row: number) => `${col}/${row}`;
