import type { IcpIterationStat, Mat4, Registration, Vec3 } from '../types';
import { kabsch } from '../math/kabsch';
import { icpPointToPlane, evaluateResidual } from '../math/icp';
import { estimateNormals } from '../math/normals';
import { computeBounds } from '../math/spatial';
import { m4 } from '../math/vec-mat';
import { registrationRepo, landmarkRepo, blobRepo, octreeRepo } from '../db/repositories';
import { newId } from '../db/db';
import { deserializeChunk } from '../octree/octree';
import type { Epoch } from '../types';

/** 加载某期点云的全量精确点（合并所有叶子块）。百万级以下场景使用；更大规模走 LOD 抽样。 */
export async function loadFullCloud(epoch: Epoch, maxPoints = 600000): Promise<{
  positions: Float32Array;
  normals: Float32Array;
}> {
  const nodes = await octreeRepo.byEpoch(epoch.id);
  // 取最深层节点（叶子），按点数降序，预算内合并
  const maxDepth = Math.max(...nodes.map((n) => n.depth));
  const leaves = nodes.filter((n) => n.depth === maxDepth).sort((a, b) => b.pointCount - a.pointCount);
  const posChunks: Float32Array[] = [];
  const nrmChunks: Float32Array[] = [];
  let total = 0;
  for (const leaf of leaves) {
    if (total >= maxPoints) break;
    const buf = await blobRepo.get(leaf.blobKey);
    if (!buf) continue;
    const chunk = deserializeChunk(buf);
    posChunks.push(chunk.pos);
    if (chunk.nrm) nrmChunks.push(chunk.nrm);
    total += chunk.count;
  }
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  let off = 0;
  for (let k = 0; k < posChunks.length; k++) {
    positions.set(posChunks[k], off * 3);
    if (nrmChunks[k]) normals.set(nrmChunks[k], off * 3);
    off += posChunks[k].length / 3;
  }
  return { positions: positions.slice(0, off * 3), normals: normals.slice(0, off * 3) };
}

export interface CoarseOptions {
  caveId: string;
  srcEpoch: Epoch;
  refEpoch: Epoch;
  /** 标记点对（src 点，ref 点） */
  pairs: { src: Vec3; ref: Vec3 }[];
}

/** 标记点粗配准（Kabsch） */
export async function runCoarseRegistration(opts: CoarseOptions): Promise<Registration> {
  if (opts.pairs.length < 3) throw new Error('至少需要 3 个标记点对');
  const src = opts.pairs.map((p) => p.src);
  const ref = opts.pairs.map((p) => p.ref);
  const result = kabsch(src, ref);
  const reg: Registration = {
    id: newId('reg'),
    caveId: opts.caveId,
    srcEpochId: opts.srcEpoch.id,
    refEpochId: opts.refEpoch.id,
    kind: 'coarse-landmark',
    transform: result.transform,
    rmsResidualMm: result.rmsMm,
    euclideanRmsMm: result.rmsMm,
    maxResidualMm: result.maxMm,
    inlierRatio: 1,
    stablePartitionIds: [],
    iterations: 0,
    history: [],
    params: { landmarkCount: opts.pairs.length },
    createdAt: Date.now(),
  };
  await registrationRepo.put(reg);
  return reg;
}

export interface FineOptions {
  caveId: string;
  srcEpoch: Epoch;
  refEpoch: Epoch;
  /** 粗配准结果（作为 ICP 初值） */
  coarse: Registration;
  maxIterations?: number;
  distanceThresholdMm?: number;
  /** 稳定区掩码：src 点索引 -> 是否参与；null 表示全部 */
  stableMask?: Uint8Array | null;
  stablePartitionIds?: string[];
  onProgress?: (ratio: number, stat: IcpIterationStat) => void;
  signal?: { cancelled: boolean };
}

/** ICP 精配准（point-to-plane），输出含法向/欧氏双残差的 Registration */
export async function runFineRegistration(opts: FineOptions): Promise<Registration> {
  const [{ positions: srcPos }, refCloud] = await Promise.all([
    loadFullCloud(opts.srcEpoch),
    loadFullCloud(opts.refEpoch),
  ]);
  const srcBounds = computeBounds(srcPos);
  const refBounds = computeBounds(refCloud.positions);
  // ref 法向缺失则估计（合成数据自带，导入数据在入库时已估计）
  let refNormals = refCloud.normals;
  if (!refNormals || refNormals.every((v) => v === 0)) {
    refNormals = estimateNormals(refCloud.positions, refBounds);
  }

  const icp = icpPointToPlane(
    srcPos, srcBounds, refCloud.positions, refBounds, refNormals,
    {
      maxIterations: opts.maxIterations ?? 30,
      distanceThresholdMm: opts.distanceThresholdMm ?? 20,
      stableMask: opts.stableMask ?? null,
      onProgress: opts.onProgress,
      signal: opts.signal,
    },
    opts.coarse.transform,
  );

  const residual = evaluateResidual(
    srcPos, refCloud.positions, refBounds, icp.transform, refNormals,
    opts.stableMask ?? null, 4,
  );

  const reg: Registration = {
    id: newId('reg'),
    caveId: opts.caveId,
    srcEpochId: opts.srcEpoch.id,
    refEpochId: opts.refEpoch.id,
    kind: 'fine-icp',
    transform: icp.transform,
    rmsResidualMm: residual.normalRmsMm,
    euclideanRmsMm: residual.rmsMm,
    maxResidualMm: residual.normalMaxMm,
    inlierRatio: icp.inlierRatio,
    stablePartitionIds: opts.stablePartitionIds ?? [],
    iterations: icp.iterations,
    history: icp.history,
    params: {
      distanceThresholdMm: opts.distanceThresholdMm ?? 20,
    },
    createdAt: Date.now(),
  };
  await registrationRepo.put(reg);
  return reg;
}

/** 取某 src→ref 最新的有效配准（优先 fine，否则 coarse） */
export async function latestRegistration(srcEpochId: string, refEpochId: string): Promise<Registration | null> {
  const all = await registrationRepo.all();
  const matched = all
    .filter((r) => r.srcEpochId === srcEpochId && r.refEpochId === refEpochId)
    .sort((a, b) => b.createdAt - a.createdAt);
  const fine = matched.find((r) => r.kind === 'fine-icp');
  return fine ?? matched[0] ?? null;
}

/** 组合变换：若只有粗配准则用粗配准，否则精配准已含初值累积 */
export function composeWithCoarse(coarse: Mat4, fine: Mat4): Mat4 {
  // ICP 内部已在 coarse 基础上累积，fine 即最终 src→ref 变换
  return fine ?? coarse;
}

export { landmarkRepo, m4 };
