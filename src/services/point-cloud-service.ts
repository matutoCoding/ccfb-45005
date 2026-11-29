import type { Epoch, PointFormat } from '../types';
import { blobRepo, epochRepo, octreeRepo } from '../db/repositories';
import { newId } from '../db/db';
import { computeBounds } from '../math/spatial';
import { estimateNormals } from '../math/normals';
import { buildOctree } from '../octree/octree';
import { parsePLY, type ParsedCloud } from '../io/ply';
import { parseLAS } from '../io/las';
import { sampleBuddha, defaultEpochParams, type SyntheticCloud } from '../synthetic/sampler';
import { m4 } from '../math/vec-mat';

export interface IngestOptions {
  caveId: string;
  name: string;
  scannedAt: number;
  note?: string;
  maxDepth?: number;
  leafCapacity?: number;
  onProgress?: (stage: string, ratio: number) => void;
}

export interface IngestResult {
  epoch: Epoch;
}

/** 给事件循环让出时间片，避免千万点构建时卡死 UI */
const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

async function persistCloud(
  cloud: ParsedCloud | SyntheticCloud,
  format: PointFormat,
  opts: IngestOptions,
): Promise<Epoch> {
  const t0 = performance.now();
  const bounds = computeBounds(cloud.positions);
  const extent = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);

  // 法向：缺失则估计
  let normals = cloud.normals;
  if (!normals) {
    opts.onProgress?.('estimate-normals', 0);
    await yieldFrame();
    normals = estimateNormals(cloud.positions, bounds, {
      onProgress: (r) => opts.onProgress?.('estimate-normals', r),
    });
    await yieldFrame();
  }

  const pointCount = cloud.positions.length / 3;
  const maxDepth = opts.maxDepth ?? Math.min(8, Math.max(4, Math.ceil(Math.log2(pointCount / 2048))));
  const leafCapacity = opts.leafCapacity ?? 4096;
  // 基准体素：按整体尺度与深度推出目标叶子分辨率
  const baseVoxelSize = extent / Math.pow(2, maxDepth) / 2;

  opts.onProgress?.('build-octree', 0);
  await yieldFrame();
  const epochId = newId('epoch');
  const built = buildOctree(cloud.positions, normals, cloud.colors, bounds, {
    epochId,
    maxDepth,
    leafCapacity,
    baseVoxelSize,
    hasNormals: true,
    hasColors: !!cloud.colors,
    onProgress: (r) => opts.onProgress?.('build-octree', r),
  });
  await yieldFrame();

  opts.onProgress?.('write-idb', 0);
  // 分块写入（每批 32 个事务，控制内存）
  for (let i = 0; i < built.chunks.length; i += 32) {
    await Promise.all(built.chunks.slice(i, i + 32).map((c) => blobRepo.put(c.meta.key, c.bytes)));
    opts.onProgress?.('write-idb', (i + 32) / built.chunks.length);
  }
  await octreeRepo.saveNodes(built.nodes);

  const epoch: Epoch = {
    id: epochId,
    caveId: opts.caveId,
    name: opts.name,
    scannedAt: opts.scannedAt,
    format,
    pointCount,
    hasNormals: true,
    hasColors: !!cloud.colors,
    bounds,
    octreeRootId: built.rootId,
    octreeDepth: built.depth,
    lodLevels: built.depth + 1,
    buildTimeMs: performance.now() - t0,
    note: opts.note ?? '',
    createdAt: Date.now(),
  };
  await epochRepo.put(epoch);
  opts.onProgress?.('done', 1);
  return epoch;
}

export async function ingestFile(file: File, opts: IngestOptions): Promise<IngestResult> {
  const buf = await file.arrayBuffer();
  const lower = file.name.toLowerCase();
  let cloud: ParsedCloud;
  let format: PointFormat;
  if (lower.endsWith('.ply')) {
    cloud = parsePLY(buf);
    format = lower.includes('ascii') || isAsciiPLY(buf) ? 'ply-ascii' : 'ply-binary';
  } else if (lower.endsWith('.las')) {
    cloud = parseLAS(buf);
    format = 'las';
  } else {
    throw new Error(`不支持的文件格式: ${file.name}（仅 .ply/.las）`);
  }
  const epoch = await persistCloud(cloud, format, opts);
  return { epoch };
}

function isAsciiPLY(buf: ArrayBuffer): boolean {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, 256));
  return head.includes('format ascii');
}

export interface SyntheticIngestOptions extends IngestOptions {
  targetCount: number;
  epochIndex: 0 | 1 | 2;
  /** 扫描错位（施加到点云坐标上），用于配准考核 */
  misalign?: { rotDeg: [number, number, number]; translation: [number, number, number] } | null;
}

export async function ingestSynthetic(opts: SyntheticIngestOptions): Promise<{ epoch: Epoch; cloud: SyntheticCloud }> {
  const params = defaultEpochParams(opts.targetCount)[opts.epochIndex];
  let cloud = sampleBuddha(params);
  if (opts.misalign) {
    const rad = opts.misalign.rotDeg.map((d) => (d * Math.PI) / 180) as [number, number, number];
    const T = m4.fromEuler(rad[0], rad[1], rad[2], opts.misalign.translation);
    cloud = {
      ...cloud,
      positions: m4.applyToArray(T, cloud.positions),
    };
  }
  const epoch = await persistCloud(cloud, 'synthetic', opts);
  return { epoch, cloud };
}

/** 标量场（距离/日照）存取：float32 per point */
export const scalarStore = {
  key(epochId: string, name: string): string {
    return `scalar/${epochId}/${name}.f32`;
  },
  async put(key: string, values: Float32Array): Promise<void> {
    await blobRepo.put(key, values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength));
  },
  async get(key: string): Promise<Float32Array | null> {
    const buf = await blobRepo.get(key);
    if (!buf) return null;
    return new Float32Array(buf);
  },
};
