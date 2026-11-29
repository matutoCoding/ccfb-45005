/**
 * 全局数据模型 —— IndexedDB 中持久化的实体与枚举。
 * 点云本体与标量场以分块 Blob 存储，库内只保留键与元数据。
 */

export type Vec3 = [number, number, number];
/** 列主序 4x4，与 WebGPU 一致 */
export type Mat4 = number[];

export type ID = string;

export interface Box3 {
  min: Vec3;
  max: Vec3;
}

// ---------------------------------------------------------------- 洞窟 / 期次

export interface Cave {
  id: ID;
  name: string;
  location: string;
  /** 洞窟朝向，正北=0，顺时针，度 */
  orientationAzimuth: number;
  /** 地理坐标，用于太阳轨迹计算 */
  latitude: number;
  longitude: number;
  note: string;
  createdAt: number;
}

export type PointFormat = 'ply-ascii' | 'ply-binary' | 'las' | 'synthetic';

export interface Epoch {
  id: ID;
  caveId: ID;
  name: string;
  scannedAt: number;
  format: PointFormat;
  pointCount: number;
  /** 是否含法向 */
  hasNormals: boolean;
  hasColors: boolean;
  bounds: Box3;
  octreeRootId: ID;
  octreeDepth: number;
  lodLevels: number;
  /** 导入/生成耗时，毫秒 */
  buildTimeMs: number;
  note: string;
  createdAt: number;
}

// ---------------------------------------------------------------- 配准

export interface LandmarkPair {
  id: ID;
  caveId: ID;
  srcEpochId: ID;
  refEpochId: ID;
  label: string;
  srcPoint: Vec3;
  refPoint: Vec3;
}

export type RegistrationKind = 'coarse-landmark' | 'fine-icp';

export interface IcpIterationStat {
  iteration: number;
  rmse: number;
  inlierRatio: number;
  deltaAngleRad: number;
  deltaTranslation: number;
}

export interface Registration {
  id: ID;
  caveId: ID;
  srcEpochId: ID;
  refEpochId: ID;
  kind: RegistrationKind;
  /** 将 src 变换到 ref 坐标系的刚性变换（列主序） */
  transform: Mat4;
  /** 稳定区点到面（法向）残差 RMS，毫米 —— 配准精度主指标 */
  rmsResidualMm: number;
  /** 欧氏最近邻残差 RMS（受点距切向错位影响，辅助对照） */
  euclideanRmsMm: number;
  maxResidualMm: number;
  inlierRatio: number;
  stablePartitionIds: ID[];
  iterations: number;
  history: IcpIterationStat[];
  params: {
    distanceThresholdMm?: number;
    landmarkCount?: number;
  };
  createdAt: number;
}

// ---------------------------------------------------------------- 差异分析

export type DifferencePolarity = 'signed-normal' | 'absolute';

export interface DifferenceResult {
  id: ID;
  caveId: ID;
  epochAId: ID;
  epochBId: ID;
  /** A→B 配准记录 */
  registrationId: ID;
  polarity: DifferencePolarity;
  /** 每个 A 点一个 float32，单位毫米；负=剥落(后退)，正=堆积 */
  scalarKey: string;
  pointCount: number;
  minMm: number;
  maxMm: number;
  meanAbsMm: number;
  rmsMm: number;
  quantiles: { p5: number; p50: number; p95: number };
  /** 直方图，等宽 bin */
  histogram: { binStart: number; binWidth: number; counts: number[] };
  erosionVolumeMm3: number;
  depositionVolumeMm3: number;
  createdAt: number;
}

// ---------------------------------------------------------------- 分区

export type PartitionShape =
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'box'; center: Vec3; halfSize: Vec3 }
  | { kind: 'polygon'; /** 世界坐标平面多边形，沿法向挤出 */ points: Vec3[]; normal: Vec3; extrude: number };

export interface Partition {
  id: ID;
  caveId: ID;
  name: string;
  /** 预设部位：头/手/衣纹/台座/背光/自定义 */
  bodyPart: 'head' | 'hand' | 'robe' | 'pedestal' | 'halo' | 'custom';
  shape: PartitionShape;
  color: string;
  createdAt: number;
}

// ---------------------------------------------------------------- 病害标注

export type DiseaseType = 'flaking' | 'efflorescence' | 'crack' | 'spalling' | 'other';

export const DISEASE_LABEL: Record<DiseaseType, string> = {
  flaking: '起甲',
  efflorescence: '酥碱',
  crack: '裂隙',
  spalling: '剥落',
  other: '其他',
};

export interface DiseaseAnnotation {
  id: ID;
  caveId: ID;
  epochId: ID;
  type: DiseaseType;
  severity: 1 | 2 | 3;
  /** 三维范围多边形（点选拾取得到） */
  polygon: Vec3[];
  /** 关联照片在 media store 的 key */
  photoKeys: string[];
  note: string;
  createdAt: number;
}

// ---------------------------------------------------------------- 光照 / 剖面 / 报告

export interface SolarResult {
  id: ID;
  caveId: ID;
  epochId: ID;
  year: number;
  /** 每点年日照时长（小时）标量场 key */
  scalarKey: string;
  pointCount: number;
  stats: { minHours: number; maxHours: number; meanHours: number };
  /** 与风化标量的皮尔逊相关系数 */
  weatheringCorrelation: number | null;
  createdAt: number;
}

export interface ProfileSection {
  id: ID;
  caveId: ID;
  name: string;
  /** 平面: normal·x + d = 0 */
  normal: Vec3;
  d: number;
  /** 剖切厚度（毫米），落在此带宽内的点投影成轮廓 */
  bandWidthMm: number;
  createdAt: number;
}

export interface ReportRecord {
  id: ID;
  caveId: ID;
  title: string;
  periodText: string;
  differenceIds: ID[];
  partitionStats: { partitionId: ID; partitionName: string; lossMm3: number; gainMm3: number; meanAbsMm: number }[];
  snapshotKey: string | null;
  note: string;
  createdAt: number;
}

// ---------------------------------------------------------------- 八叉树分块

export interface OctreeNode {
  id: ID;
  epochId: ID;
  parentId: ID | null;
  depth: number;
  bounds: Box3;
  pointCount: number;
  /** 叶子/中间节点均有 blob：体素降采样的 LOD 数据 */
  blobKey: string;
  lodLevel: number;
  childIds: ID[];
}

/** Blob 内点块的二进制布局：positions Float32(x,y,z) [, normals] [, colors u8] */
export interface ChunkMeta {
  key: string;
  bytes: number;
  hasNormals: boolean;
  hasColors: boolean;
  pointCount: number;
}

export interface Settings {
  id: 'singleton';
  gpuRequired: boolean;
  /** 渲染预算：单次绘制最大点数 */
  renderBudget: number;
  /** LOD 目标屏幕像素误差 */
  lodErrorPx: number;
}
