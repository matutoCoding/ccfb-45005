import type { Box3, Epoch, Mat4, OctreeNode, Vec3 } from '../types';
import { blobRepo, octreeRepo } from '../db/repositories';
import { deserializeChunk, type DeserializedChunk } from '../octree/octree';
import { cameraPosition } from '../math/camera';
import type { OrbitCamera } from '../math/camera';
import type { PointCloudRenderer, GpuCloud } from '../gpu/renderer-types';

/**
 * LOD 调度：按屏幕投影误差选择八叉树节点，
 * 从 IndexedDB 按需拉取分块，LRU 控制内存，合并后上传渲染器。
 * 目标：千万点在 1080p 下绘制预算内稳定 ≥30fps。
 */

interface LoadedChunk extends DeserializedChunk {
  key: string;
  lastUsed: number;
}

export interface LodSelection {
  nodes: OctreeNode[];
  estimatedPoints: number;
}

export class LodManager {
  private nodes: OctreeNode[] = [];
  private nodeByKey = new Map<string, OctreeNode>();
  private childrenOf = new Map<string, OctreeNode[]>();
  private root: OctreeNode | null = null;
  private cache = new Map<string, LoadedChunk>();
  private maxCacheChunks: number;
  private epoch: Epoch;
  private renderer: PointCloudRenderer;
  private cloud: GpuCloud | null = null;
  private currentKeys = new Set<string>();
  private model: Mat4;
  private scalarByKey = new Map<string, Float32Array>();
  private loading: Promise<void> = Promise.resolve();
  private dirty = true;
  useTick = 0;

  constructor(epoch: Epoch, renderer: PointCloudRenderer, model: Mat4, maxCacheChunks = 256) {
    this.epoch = epoch;
    this.renderer = renderer;
    this.model = model;
    this.maxCacheChunks = maxCacheChunks;
  }

  async init(): Promise<void> {
    this.nodes = await octreeRepo.byEpoch(this.epoch.id);
    for (const n of this.nodes) {
      this.nodeByKey.set(n.id, n);
      if (n.parentId === null) this.root = n;
      const siblings = this.childrenOf.get(n.parentId ?? '') ?? [];
      if (n.parentId) siblings.push(n);
      if (n.parentId) this.childrenOf.set(n.parentId, siblings);
    }
  }

  setModel(model: Mat4) {
    this.model = model;
    this.dirty = true;
  }

  /** 挂载整云标量场（差异/日照），按当前分块点数切片 */
  setScalarField(values: Float32Array | null) {
    this.scalarByKey.clear();
    if (!values) { this.dirty = true; return; }
    // 标量按全量点顺序，LOD 块无法直接索引；这里存全量，合并时按块内点无法对齐，
    // 因此标量模式下 LOD 退化为：只在块自带数据上展示，标量通过最近邻重采样给块点。
    // 简化处理：差异分析在全量云上计算，渲染时用 LOD 几何 + 块点最近邻取标量。
    this.fullScalar = values;
    this.dirty = true;
  }
  private fullScalar: Float32Array | null = null;

  /**
   * 屏幕误差选择：节点体素投影到屏幕的像素 > errorPx 时继续下钻，
   * 同时受总点数预算约束（超预算从最深层回退）。
   */
  select(camera: OrbitCamera, _aspect: number, errorPx: number, pointBudget: number): LodSelection {
    if (!this.root) return { nodes: [], estimatedPoints: 0 };
    const eye = cameraPosition(camera);
    const fov = camera.fovY;
    const screenH = 1080; // 标称设计高度
    const pxPerWorld = screenH / (2 * Math.tan(fov / 2));
    const selected: OctreeNode[] = [];
    const walk = (node: OctreeNode) => {
      const size = nodeSize(node.bounds);
      const center = boundsCenter(node.bounds);
      const dist = Math.max(1, dist3(eye, center));
      // 八叉树节点每深一层边长减半，节点内体素边长 ≈ size / 2^depth
      const voxel = size / Math.pow(2, Math.max(1, node.depth));
      const pxErr = (voxel / dist) * pxPerWorld;
      const kids = this.childrenOf.get(node.id) ?? [];
      if (kids.length === 0 || pxErr <= errorPx) {
        selected.push(node);
      } else {
        kids.forEach(walk);
      }
    };
    walk(this.root);

    // 预算回退：点数超预算时，按深度从深到浅合并
    let total = selected.reduce((s, n) => s + n.pointCount, 0);
    const byDepth = [...selected].sort((a, b) => b.depth - a.depth);
    const chosen = new Set(selected.map((n) => n.id));
    for (const deep of byDepth) {
      if (total <= pointBudget) break;
      if (!deep.parentId) continue;
      const parent = this.nodeByKey.get(deep.parentId);
      if (!parent) continue;
      // 用父节点替换同层全部已选兄弟
      const siblings = this.childrenOf.get(parent.id) ?? [];
      if (siblings.every((s) => chosen.has(s.id))) {
        siblings.forEach((s) => chosen.delete(s.id));
        chosen.add(parent.id);
        total = total - siblings.reduce((a, s) => a + s.pointCount, 0) + parent.pointCount;
      }
    }
    const nodes = [...chosen].map((id) => this.nodeByKey.get(id)!).filter(Boolean);
    return { nodes, estimatedPoints: total };
  }

  private async fetchChunk(key: string): Promise<LoadedChunk> {
    const cached = this.cache.get(key);
    if (cached) { cached.lastUsed = ++this.useTick; return cached; }
    const buf = await blobRepo.get(key);
    if (!buf) throw new Error(`分块缺失: ${key}`);
    const decoded = deserializeChunk(buf);
    const loaded: LoadedChunk = { ...decoded, key, lastUsed: ++this.useTick };
    this.cache.set(key, loaded);
    if (this.cache.size > this.maxCacheChunks) {
      const oldest = [...this.cache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0][0];
      this.cache.delete(oldest);
    }
    return loaded;
  }

  /** 同步选中节点到 GPU（异步、串行、仅在选择变化时重建）；全量模式下跳过 LOD 覆盖 */
  sync(selection: LodSelection, onStats?: (pts: number) => void): Promise<void> {
    if (this.fullMode) return this.loading;
    const keys = selection.nodes.map((n) => n.blobKey);
    const same = keys.length === this.currentKeys.size && keys.every((k) => this.currentKeys.has(k));
    if (same && !this.dirty) return this.loading;
    this.currentKeys = new Set(keys);
    this.dirty = false;
    this.loading = this.loading.then(async () => {
      const chunks: LoadedChunk[] = [];
      for (const k of keys) chunks.push(await this.fetchChunk(k));
      const merged = mergeChunks(chunks, this.fullScalar);
      if (!this.cloud) {
        this.cloud = await this.renderer.uploadCloud(this.epoch.id, {
          positions: merged.pos,
          normals: merged.nrm,
          colors: merged.col,
        });
      } else {
        // 点集变化：重建云（移除旧的再上传）
        this.renderer.removeCloud(this.epoch.id);
        this.cloud = await this.renderer.uploadCloud(this.epoch.id, {
          positions: merged.pos,
          normals: merged.nrm,
          colors: merged.col,
        });
      }
      if (merged.scalar) await this.cloud.setScalar(merged.scalar);
      const r = this.renderer as unknown as { setCloudModel?: (id: string, m: Mat4) => void };
      r.setCloudModel?.(this.epoch.id, this.model);
      onStats?.(merged.pos.length / 3);
    });
    return this.loading;
  }

  get cloudId() { return this.epoch.id; }
  get isReady() { return !!this.cloud; }

  /**
   * 差异/日照等全量标量场着色：直接以给定点云替换 GPU 云（绕过 LOD 几何），
   * 保证标量与点一一对应。恢复 LOD 调用 resumeLod()。
   */
  async showFullCloud(data: { positions: Float32Array; normals: Float32Array; colors: Uint8Array | null }, scalar: Float32Array | null) {
    const renderer = this.renderer;
    renderer.removeCloud(this.epoch.id);
    this.cloud = await renderer.uploadCloud(this.epoch.id, data);
    if (scalar) await this.cloud.setScalar(scalar);
    const r = renderer as unknown as { setCloudModel?: (id: string, m: Mat4) => void };
    r.setCloudModel?.(this.epoch.id, this.model);
    this.fullMode = true;
  }

  private fullMode = false;

  /** 从全量模式恢复 LOD 调度 */
  async resumeLod(camera: OrbitCamera, aspect: number, errorPx: number, pointBudget: number) {
    if (!this.fullMode) return;
    this.fullMode = false;
    this.dirty = true;
    const sel = this.select(camera, aspect, errorPx, pointBudget);
    await this.sync(sel);
  }

  dispose() {
    this.renderer.removeCloud(this.epoch.id);
    this.cloud = null;
    this.cache.clear();
  }
}

function nodeSize(b: Box3): number {
  return Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
}
function boundsCenter(b: Box3): Vec3 {
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}
function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

interface Merged {
  pos: Float32Array;
  nrm: Float32Array;
  col: Uint8Array | null;
  scalar: Float32Array | null;
}

function mergeChunks(chunks: LoadedChunk[], fullScalar: Float32Array | null): Merged {
  const total = chunks.reduce((s, c) => s + c.count, 0);
  const pos = new Float32Array(total * 3);
  const nrm = new Float32Array(total * 3);
  const hasCol = chunks.every((c) => c.col);
  const col = hasCol ? new Uint8Array(total * 3) : null;
  let off = 0;
  for (const c of chunks) {
    pos.set(c.pos, off * 3);
    if (c.nrm) nrm.set(c.nrm, off * 3);
    if (col && c.col) col.set(c.col, off * 3);
    off += c.count;
  }
  // 标量：无全量场时不渲染；有全量场但 LOD 点不对应，置 0 由色带灰显，
  // 实际差异渲染在分析页使用全量云（loadFullCloud），LOD 页主要看几何与原色。
  const scalar = fullScalar ? new Float32Array(total) : null;
  return { pos, nrm, col, scalar };
}
