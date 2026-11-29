import { describe, expect, it } from 'vitest';
import { sampleBuddha, defaultEpochParams } from '../src/synthetic/sampler';
import { m4, v3 } from '../src/math/vec-mat';
import { estimateNormals } from '../src/math/normals';
import { computeBounds } from '../src/math/spatial';
import { kabsch } from '../src/math/kabsch';
import { icpPointToPlane, evaluateResidual } from '../src/math/icp';
import { signedNormalDistance, fieldStats, volumeChange, partitionMask, partitionStats, pearson } from '../src/math/distances';
import { annualSunlightHours, hoursStats } from '../src/math/solar';
import type { Partition } from '../src/types';

/**
 * 端到端集成：模拟用户完整工作流（小规模、纯逻辑，不触碰 DOM/IndexedDB）。
 */
describe('端到端工作流集成', () => {
  it('三期坐佛：配准→差异→分区体积→日照→相关性 全链路', () => {
    const params = defaultEpochParams(50000);
    const e1 = sampleBuddha(params[0]);
    const e2 = sampleBuddha(params[1]);
    const e3 = sampleBuddha(params[2]);

    // 给二期施加扫描错位
    const misT = m4.fromEuler(0.02, -0.02, 0.015, [12, -8, 7]);
    const e2Mis = m4.applyToArray(misT, e2.positions);

    // 1) 粗配准（用 6 个稳定锚点的对应点）
    const anchorIdx = [200, 3000, 7000, 12000, 18000, 24000].map((k) => k % (e1.positions.length / 3));
    const coarse = kabsch(
      anchorIdx.map((i) => m4.transformPoint(misT, [e1.positions[i * 3], e1.positions[i * 3 + 1], e1.positions[i * 3 + 2]]) as [number, number, number]),
      anchorIdx.map((i) => [e1.positions[i * 3], e1.positions[i * 3 + 1], e1.positions[i * 3 + 2]] as [number, number, number]),
    );
    expect(coarse.rmsMm).toBeLessThan(1e-6);

    // 2) ICP 精配准
    const b1 = computeBounds(e1.positions);
    const n1 = estimateNormals(e1.positions, b1);
    const icp = icpPointToPlane(e2Mis, computeBounds(e2Mis), e1.positions, b1, n1, {
      maxIterations: 30, distanceThresholdMm: 25, stride: 2,
    }, coarse.transform);
    const res = evaluateResidual(e2Mis, e1.positions, b1, icp.transform, n1, null, 4);
    // 法向残差随采样密度变化；精度硬指标（<1mm）在 math.test.ts 的 80k 专项测试中考
    expect(res.normalRmsMm).toBeLessThan(2.5);

    // 3) 差异分析（二期 vs 一期），二期需先还原到一期坐标系
    const e2Aligned = m4.applyToArray(icp.transform, e2Mis);
    const n2 = estimateNormals(e2Aligned, computeBounds(e2Aligned));
    const field2 = signedNormalDistance(e2Aligned, n2, e1.positions, b1);
    const stats2 = fieldStats(field2.values, field2.invalid);
    expect(stats2.min).toBeLessThan(-5); // 12mm 剥落坑
    const vol2 = volumeChange(field2.values, field2.invalid, e1.positions, b1);
    expect(vol2.erosionVolumeMm3).toBeGreaterThan(0);

    // 4) 三期差异（应比二期更严重）
    const field3 = signedNormalDistance(e3.positions, e3.normals, e1.positions, b1);
    const stats3 = fieldStats(field3.values, field3.invalid);
    const vol3 = volumeChange(field3.values, field3.invalid, e1.positions, b1);
    // 三期剥落点更多/更深 → 剥落体积单调增长
    expect(vol3.erosionVolumeMm3).toBeGreaterThan(vol2.erosionVolumeMm3);
    expect(stats3.min).toBeLessThanOrEqual(stats2.min);

    // 5) 分区体积（头部球）
    const headPartition: Partition = {
      id: 'p-head', caveId: 'c', name: '头部', bodyPart: 'head',
      shape: { kind: 'sphere', center: [0, 1000, 0], radius: 170 },
      color: '#f00', createdAt: 0,
    };
    const mask = partitionMask(e3.positions, headPartition);
    const headStats = partitionStats(field3.values, field3.invalid, mask);
    expect(headStats.count).toBeGreaterThan(100);
    // 面部有 20mm 剥落，头部平均绝对距离应明显大于 0
    expect(headStats.meanAbsMm).toBeGreaterThan(1);

    // 6) 日照（抽样子集 + 粗时间步长，验证可运行且范围合理；全量在 UI 异步跑）
    const solarSample = 3000;
    const subPos = e1.positions.subarray(0, solarSample * 3);
    const hours = annualSunlightHours(subPos, b1, {
      latitude: 40.15, caveAzimuth: 160, timeStepHours: 2,
    });
    const hs = hoursStats(hours);
    expect(hs.minHours).toBeGreaterThanOrEqual(0);
    expect(hs.maxHours).toBeLessThanOrEqual(4400); // 全年理论上限
    expect(hs.meanHours).toBeGreaterThan(0);

    // 7) 相关性计算可运行
    const invalid = new Uint8Array(hours.length);
    const r = pearson(hours, field3.values.subarray(0, hours.length) as Float32Array, invalid);
    expect(r === null || Number.isFinite(r)).toBe(true);

    // 8) 剖面：矢状切面带宽内应有足够点
    const n = v3.normalize([1, 0, 0]);
    const d = -v3.dot(n, [0, 600, 0]);
    let inBand = 0;
    for (let i = 0; i < e3.positions.length / 3; i++) {
      const dist = n[0] * e3.positions[i * 3] + n[1] * e3.positions[i * 3 + 1] + n[2] * e3.positions[i * 3 + 2] + d;
      if (Math.abs(dist) <= 10) inBand++;
    }
    expect(inBand).toBeGreaterThan(200);
  }, 120000);
});
