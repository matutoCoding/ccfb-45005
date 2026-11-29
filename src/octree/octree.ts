import type { Box3, ChunkMeta, OctreeNode, Vec3 } from '../types';

/**
 * 八叉树分块 + LOD。
 * 每个节点存一份体素降采样点云 Blob：叶子为原始点，
 * 父节点为子节点点云在更粗体素栅格上的合并代表点。
 * 渲染时按屏幕误差选择层级，预算内的节点合并绘制。
 */

export interface BuildOctreeOptions {
  epochId: string;
  maxDepth: number;
  /** 叶子目标点数 */
  leafCapacity: number;
  /** 每级体素边长（毫米），与深度对应；最后一级≈点距 */
  baseVoxelSize: number;
  hasNormals: boolean;
  hasColors: boolean;
  onProgress?: (ratio: number) => void;
}

export interface BuiltOctree {
  nodes: OctreeNode[];
  chunks: { meta: ChunkMeta; bytes: ArrayBuffer }[];
  rootId: string;
  depth: number;
}

interface BuildNode {
  bounds: Box3;
  pointIndices: number[];
  depth: number;
  parent: BuildNode | null;
  id: string;
  children: BuildNode[];
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter++;
  return `${prefix}-${idCounter.toString(36)}-${Date.now().toString(36)}`;
}

function splitBounds(b: Box3, octant: number): Box3 {
  const c: Vec3 = [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
  const min: Vec3 = [...b.min];
  const max: Vec3 = [...b.max];
  if (octant & 1) { min[0] = c[0]; } else { max[0] = c[0]; }
  if (octant & 2) { min[1] = c[1]; } else { max[1] = c[1]; }
  if (octant & 4) { min[2] = c[2]; } else { max[2] = c[2]; }
  return { min, max };
}

function octantOf(p: Vec3, b: Box3): number {
  const c: Vec3 = [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
  return (p[0] >= c[0] ? 1 : 0) | (p[1] >= c[1] ? 2 : 0) | (p[2] >= c[2] ? 4 : 0);
}

/** 体素降采样：同一体素内的点取坐标/法向/颜色平均，返回紧凑点集 */
function voxelDownsample(
  positions: Float32Array,
  normals: Float32Array | null,
  colors: Uint8Array | null,
  indices: number[],
  voxelSize: number,
  origin: Vec3,
): { pos: Float32Array; nrm: Float32Array | null; col: Uint8Array | null } {
  const map = new Map<number, { sx: number; sy: number; sz: number; nx: number; ny: number; nz: number; r: number; g: number; b: number; n: number }>();
  const dim = 1 << 20;
  for (const i of indices) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const ix = Math.floor((x - origin[0]) / voxelSize);
    const iy = Math.floor((y - origin[1]) / voxelSize);
    const iz = Math.floor((z - origin[2]) / voxelSize);
    const key = ((ix + dim / 2) * dim + (iy + dim / 2)) * dim + (iz + dim / 2);
    let e = map.get(key);
    if (!e) {
      e = { sx: 0, sy: 0, sz: 0, nx: 0, ny: 0, nz: 0, r: 0, g: 0, b: 0, n: 0 };
      map.set(key, e);
    }
    e.sx += x; e.sy += y; e.sz += z;
    if (normals) {
      e.nx += normals[i * 3]; e.ny += normals[i * 3 + 1]; e.nz += normals[i * 3 + 2];
    }
    if (colors) {
      e.r += colors[i * 3]; e.g += colors[i * 3 + 1]; e.b += colors[i * 3 + 2];
    }
    e.n++;
  }
  const count = map.size;
  const pos = new Float32Array(count * 3);
  const nrm = normals ? new Float32Array(count * 3) : null;
  const col = colors ? new Uint8Array(count * 3) : null;
  let k = 0;
  for (const e of map.values()) {
    pos[k * 3] = e.sx / e.n;
    pos[k * 3 + 1] = e.sy / e.n;
    pos[k * 3 + 2] = e.sz / e.n;
    if (nrm) {
      const nl = Math.hypot(e.nx, e.ny, e.nz) || 1;
      nrm[k * 3] = e.nx / nl;
      nrm[k * 3 + 1] = e.ny / nl;
      nrm[k * 3 + 2] = e.nz / nl;
    }
    if (col) {
      col[k * 3] = Math.round(e.r / e.n);
      col[k * 3 + 1] = Math.round(e.g / e.n);
      col[k * 3 + 2] = Math.round(e.b / e.n);
    }
    k++;
  }
  return { pos, nrm, col };
}

/**
 * 序列化为自定义二进制块（头部 16 字节，保证 float32 4 字节对齐）：
 * magic(4) | version(u16) | flags(u8: bit0 normals, bit1 colors) | reserved(u8)
 * | count(u32) | reserved2(u32)
 * | positions f32*3n [| normals f32*3n] [| colors u8*3n]
 */
export function serializeChunk(
  pos: Float32Array,
  nrm: Float32Array | null,
  col: Uint8Array | null,
): ArrayBuffer {
  const n = pos.length / 3;
  const normBytes = nrm ? n * 3 * 4 : 0;
  const colBytes = col ? n * 3 : 0;
  const header = 16;
  const buf = new ArrayBuffer(header + pos.byteLength + normBytes + colBytes);
  const dv = new DataView(buf);
  new Uint8Array(buf, 0, 4).set([0x47, 0x57, 0x43, 0x4b]); // GWCK
  dv.setUint16(4, 1, true);
  dv.setUint8(6, (nrm ? 1 : 0) | (col ? 2 : 0));
  dv.setUint8(7, 0);
  dv.setUint32(8, n, true);
  dv.setUint32(12, 0, true);
  let off = header;
  new Float32Array(buf, off, pos.length).set(pos);
  off += pos.byteLength;
  if (nrm) {
    new Float32Array(buf, off, nrm.length).set(nrm);
    off += nrm.byteLength;
  }
  if (col) {
    new Uint8Array(buf, off, col.length).set(col);
  }
  return buf;
}

export interface DeserializedChunk {
  pos: Float32Array;
  nrm: Float32Array | null;
  col: Uint8Array | null;
  count: number;
}

export function deserializeChunk(buf: ArrayBuffer): DeserializedChunk {
  const dv = new DataView(buf);
  const magic = new Uint8Array(buf, 0, 4);
  if (magic[0] !== 0x47 || magic[1] !== 0x57 || magic[2] !== 0x43 || magic[3] !== 0x4b) {
    throw new Error('非法点云块：magic 不匹配');
  }
  const flags = dv.getUint8(6);
  const n = dv.getUint32(8, true);
  const header = 16;
  let off = header;
  const pos = new Float32Array(buf.slice(off, off + n * 12));
  off += n * 12;
  let nrm: Float32Array | null = null;
  if (flags & 1) {
    nrm = new Float32Array(buf.slice(off, off + n * 12));
    off += n * 12;
  }
  let col: Uint8Array | null = null;
  if (flags & 2) {
    col = new Uint8Array(buf.slice(off, off + n * 3));
  }
  return { pos, nrm, col, count: n };
}

export function buildOctree(
  positions: Float32Array,
  normals: Float32Array | null,
  colors: Uint8Array | null,
  bounds: Box3,
  opts: BuildOctreeOptions,
): BuiltOctree {
  const n = positions.length / 3;
  const allIndices = Array.from({ length: n }, (_, i) => i);
  const root: BuildNode = { bounds, pointIndices: allIndices, depth: 0, parent: null, id: nextId('node'), children: [] };

  // 递归划分
  const stack: BuildNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.depth >= opts.maxDepth || node.pointIndices.length <= opts.leafCapacity) continue;
    const buckets: number[][] = Array.from({ length: 8 }, () => []);
    for (const i of node.pointIndices) {
      buckets[octantOf([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], node.bounds)].push(i);
    }
    for (let o = 0; o < 8; o++) {
      if (buckets[o].length === 0) continue;
      const child: BuildNode = {
        bounds: splitBounds(node.bounds, o),
        pointIndices: buckets[o],
        depth: node.depth + 1,
        parent: node,
        id: nextId('node'),
        children: [],
      };
      node.children.push(child);
      stack.push(child);
    }
  }

  // 收集节点（DFS 顺序便于 LOD 调度）
  const ordered: BuildNode[] = [];
  const walk = (nd: BuildNode) => {
    ordered.push(nd);
    for (const c of nd.children) walk(c);
  };
  walk(root);

  const nodes: OctreeNode[] = [];
  const chunks: { meta: ChunkMeta; bytes: ArrayBuffer }[] = [];
  const origin = bounds.min;
  ordered.forEach((nd, idx) => {
    // 深度越深体素越细；叶子直接用原始点（voxelSize 取 baseVoxelSize 保证近无损）
    const levelScale = 2 ** (opts.maxDepth - nd.depth);
    const voxelSize = opts.baseVoxelSize * levelScale;
    const ds = voxelDownsample(positions, normals, colors, nd.pointIndices, nd.children.length ? voxelSize : opts.baseVoxelSize * 0.5, origin);
    const bytes = serializeChunk(ds.pos, ds.nrm, ds.col);
    const blobKey = `chunk/${opts.epochId}/${nd.id}.bin`;
    chunks.push({
      meta: {
        key: blobKey,
        bytes: bytes.byteLength,
        hasNormals: !!opts.hasNormals,
        hasColors: !!opts.hasColors,
        pointCount: ds.pos.length / 3,
      },
      bytes,
    });
    nodes.push({
      id: nd.id,
      epochId: opts.epochId,
      parentId: nd.parent?.id ?? null,
      depth: nd.depth,
      bounds: nd.bounds,
      pointCount: nd.pointIndices.length,
      blobKey,
      lodLevel: opts.maxDepth - nd.depth,
      childIds: nd.children.map((c) => c.id),
    });
    opts.onProgress?.((idx + 1) / ordered.length);
  });

  return { nodes, chunks, rootId: root.id, depth: opts.maxDepth };
}
