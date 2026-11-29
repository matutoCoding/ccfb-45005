import type { DifferenceResult, Epoch, Partition, Registration } from '../types';
import { signedNormalDistance, fieldStats, volumeChange, partitionMask, partitionStats, pearson } from '../math/distances';
import { computeBounds } from '../math/spatial';
import { estimateNormals } from '../math/normals';
import { differenceRepo, partitionRepo, blobRepo } from '../db/repositories';
import { newId } from '../db/db';
import { loadFullCloud } from './registration-service';
import { scalarStore } from './point-cloud-service';

export interface DifferenceOptions {
  caveId: string;
  /** 后期（被风化） */
  epochA: Epoch;
  /** 前期（参考基准） */
  epochB: Epoch;
  registration: Registration;
  onProgress?: (stage: string, ratio: number) => void;
}

/** 两期法向距离差异分析，标量场持久化并返回统计记录 */
export async function runDifference(opts: DifferenceOptions): Promise<DifferenceResult> {
  const [cloudA, cloudB] = await Promise.all([
    loadFullCloud(opts.epochA),
    loadFullCloud(opts.epochB),
  ]);
  opts.onProgress?.('load', 1);
  const bBounds = computeBounds(cloudB.positions);
  let normalsA = cloudA.normals;
  if (!normalsA || normalsA.every((v) => v === 0)) {
    normalsA = estimateNormals(cloudA.positions, computeBounds(cloudA.positions));
  }

  const field = signedNormalDistance(
    cloudA.positions, normalsA, cloudB.positions, bBounds,
    opts.registration.transform,
  );
  opts.onProgress?.('distance', 1);
  const stats = fieldStats(field.values, field.invalid);
  const vol = volumeChange(field.values, field.invalid, cloudB.positions, bBounds);

  const scalarKey = scalarStore.key(opts.epochA.id, `diff-${opts.epochB.id}-${Date.now().toString(36)}`);
  await scalarStore.put(scalarKey, field.values);

  const result: DifferenceResult = {
    id: newId('diff'),
    caveId: opts.caveId,
    epochAId: opts.epochA.id,
    epochBId: opts.epochB.id,
    registrationId: opts.registration.id,
    polarity: 'signed-normal',
    scalarKey,
    pointCount: field.values.length,
    minMm: stats.min,
    maxMm: stats.max,
    meanAbsMm: stats.meanAbs,
    rmsMm: stats.rms,
    quantiles: { p5: stats.p5, p50: stats.p50, p95: stats.p95 },
    histogram: stats.histogram,
    erosionVolumeMm3: vol.erosionVolumeMm3,
    depositionVolumeMm3: vol.depositionVolumeMm3,
    createdAt: Date.now(),
  };
  await differenceRepo.put(result);
  return result;
}

export interface PartitionStatRow {
  partition: Partition;
  count: number;
  meanAbsMm: number;
  rmsMm: number;
  signedSumMm: number;
  lossMm3: number;
  gainMm3: number;
}

/** 各部位分区的体积损失统计（基于已算好的差异标量场） */
export async function runPartitionStats(
  epochA: Epoch,
  diff: DifferenceResult,
): Promise<PartitionStatRow[]> {
  const cloudA = await loadFullCloud(epochA);
  const buf = await blobRepo.get(diff.scalarKey);
  if (!buf) throw new Error('差异标量场缺失，请重新运行差异分析');
  const values = new Float32Array(buf);
  const invalid = new Uint8Array(values.length); // 标量场已把无效点置 0，这里简单不剔除
  const partitions = await partitionRepo.byCave(diff.caveId);
  const rows: PartitionStatRow[] = [];
  for (const part of partitions) {
    const mask = partitionMask(cloudA.positions, part);
    const ps = partitionStats(values, invalid, mask);
    // 体积：复用点面积元（点距²）× 法向距离
    const spacing = Math.pow(
      (() => {
        const b = computeBounds(cloudA.positions);
        const vol = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
        return vol / Math.max(1, cloudA.positions.length / 3);
      })(),
      0.5,
    );
    const cellArea = spacing * spacing;
    rows.push({
      partition: part,
      count: ps.count,
      meanAbsMm: ps.meanAbsMm,
      rmsMm: ps.rmsMm,
      signedSumMm: ps.signedSumMm,
      lossMm3: Math.max(0, -ps.signedSumMm) * cellArea,
      gainMm3: Math.max(0, ps.signedSumMm) * cellArea,
    });
  }
  return rows;
}

/** 日照-风化相关性 */
export async function correlateSolarWeathering(
  solarHours: Float32Array,
  diffValues: Float32Array,
): Promise<number | null> {
  const n = Math.min(solarHours.length, diffValues.length);
  const invalid = new Uint8Array(n);
  return pearson(solarHours.slice(0, n), diffValues.slice(0, n), invalid);
}
