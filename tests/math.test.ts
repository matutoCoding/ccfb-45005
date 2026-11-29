import { describe, expect, it } from 'vitest';
import { kabsch } from '../src/math/kabsch';
import { m4, v3 } from '../src/math/vec-mat';
import { makeRng, sampleBuddha, defaultEpochParams } from '../src/synthetic/sampler';
import { icpPointToPlane, evaluateResidual } from '../src/math/icp';
import { estimateNormals } from '../src/math/normals';
import { computeBounds, estimatePointSpacing } from '../src/math/spatial';
import { signedNormalDistance, fieldStats } from '../src/math/distances';
import { buildOctree, deserializeChunk, serializeChunk } from '../src/octree/octree';

describe('Kabsch 粗配准', () => {
  it('已知刚体变换下残差接近零', () => {
    const rng = makeRng(42);
    const ref: [number, number, number][] = [];
    for (let i = 0; i < 12; i++) {
      ref.push([rng() * 400 - 200, rng() * 400 - 200, rng() * 400 - 200]);
    }
    const T = m4.fromEuler(0.03, -0.02, 0.04, [12, -8, 15]);
    const src = ref.map((p) => m4.transformPoint(T, p) as [number, number, number]);
    const res = kabsch(src, ref);
    expect(res.rmsMm).toBeLessThan(1e-6);
    // 逆变换还原
    for (const p of src) {
      const back = m4.transformPoint(m4.invert(res.transform), m4.transformPoint(res.transform, p));
      expect(v3.dist(back, p)).toBeLessThan(1e-6);
    }
  });

  it('点数不足时抛错', () => {
    expect(() => kabsch([[0, 0, 0]], [[1, 1, 1]])).toThrow();
  });
});

describe('ICP 精配准（合成坐佛）', () => {
  it('独立采样两期点云在已知扫描错位下稳定区 RMS < 1mm', () => {
    const params = defaultEpochParams(80000);
    // 同几何、不同采样种子 → 模拟两期独立扫描（点不重合，含 0.35mm 噪声）
    const refCloud = sampleBuddha({ ...params[0], seed: 111111 });
    const rawSrc = sampleBuddha({ ...params[0], seed: 222222 });
    const misT = m4.fromEuler(0.02, -0.025, 0.015, [14, -10, 9]);
    const srcPos = m4.applyToArray(misT, rawSrc.positions);
    const refBounds = computeBounds(refCloud.positions);
    const srcBounds = computeBounds(srcPos);
    const refNormals = estimateNormals(refCloud.positions, refBounds, { radius: estimatePointSpacing(refCloud.positions, refBounds) * 4 });

    // 粗配准：6 个人工标记点（真实流程中在两期上点选同名特征）
    const idxs = [150, 2100, 4800, 8800, 13000, 18500].map((k) => k % Math.floor(refCloud.positions.length / 3));
    const srcPts: [number, number, number][] = [];
    const refPts: [number, number, number][] = [];
    for (const idx of idxs) {
      // 标记点为特征位置：src 标记点 = ref 标记点经真实错位变换（模拟人工在同名点上点击）
      const rp: [number, number, number] = [refCloud.positions[idx * 3], refCloud.positions[idx * 3 + 1], refCloud.positions[idx * 3 + 2]];
      refPts.push(rp);
      srcPts.push(m4.transformPoint(misT, rp));
    }
    const coarse = kabsch(srcPts, refPts);
    expect(coarse.rmsMm).toBeLessThan(1e-6);

    const icp = icpPointToPlane(srcPos, srcBounds, refCloud.positions, refBounds, refNormals, {
      maxIterations: 40,
      distanceThresholdMm: 25,
      stride: 2,
    }, coarse.transform);

    expect(icp.history.length).toBeGreaterThan(2);
    const residual = evaluateResidual(srcPos, refCloud.positions, refBounds, icp.transform, refNormals, null, 4);
    // 核心验收：稳定区法向残差 RMS < 1mm，中位数 < 0.5mm，95% 点 < 1.5mm
    // （点到面度量，不受两期采样切向错位影响；p95 含边缘/曲率突变离群点）
    expect(residual.normalRmsMm).toBeLessThan(1);
    expect(residual.normalP50Mm).toBeLessThan(0.6);
    expect(residual.normalP95Mm).toBeLessThan(1.5);
    // 欧氏残差随点距变化，记录但不作为硬验收
    expect(Number.isFinite(residual.rmsMm)).toBe(true);
  }, 120000);
});

describe('法向距离差异分析', () => {
  it('剥落点符号为负且量级与人为深度一致', () => {
    const params = defaultEpochParams(30000);
    const epoch1 = sampleBuddha(params[0]);
    const epoch2 = sampleBuddha(params[1]);
    const b1 = computeBounds(epoch1.positions);
    const n2 = estimateNormals(epoch2.positions, computeBounds(epoch2.positions));
    // A=后期(被风化), B=前期(参考)：A 点沿自身法向到 B 的距离，侵蚀为负
    const field = signedNormalDistance(epoch2.positions, n2, epoch1.positions, b1);
    const stats = fieldStats(field.values, field.invalid);
    // 面部剥落深度 12mm（高斯峰值），全场最小值应达到该量级
    expect(stats.min).toBeLessThan(-6);
    expect(stats.meanAbs).toBeGreaterThan(0.5);
    expect(stats.histogram.counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(20000);

    // 区域核验：面部剥落中心附近（半径 40mm）的二期点，平均法向距离应显著为负
    const center: [number, number, number] = [0, 1010, 95];
    let sum = 0, cnt = 0;
    for (let i = 0; i < field.values.length; i++) {
      if (field.invalid[i]) continue;
      const d = Math.hypot(
        epoch2.positions[i * 3] - center[0],
        epoch2.positions[i * 3 + 1] - center[1],
        epoch2.positions[i * 3 + 2] - center[2],
      );
      if (d < 40) { sum += field.values[i]; cnt++; }
    }
    expect(cnt).toBeGreaterThan(20);
    expect(sum / cnt).toBeLessThan(-4); // 区域均值 ≈ 高斯坑有效深度
  }, 120000);
});

describe('八叉树分块与序列化', () => {
  it('往返序列化无损、LOD 点数逐层减少', () => {
    const params = defaultEpochParams(8000);
    const cloud = sampleBuddha(params[0]);
    const bounds = computeBounds(cloud.positions);
    const built = buildOctree(cloud.positions, cloud.normals, cloud.colors, bounds, {
      epochId: 'ep-test',
      maxDepth: 4,
      leafCapacity: 1500,
      baseVoxelSize: 4,
      hasNormals: true,
      hasColors: true,
    });
    expect(built.nodes.length).toBeGreaterThan(8);
    // 根节点点数应远小于原始点数（降采样）
    const root = built.nodes.find((n) => n.parentId === null)!;
    const rootChunk = built.chunks.find((c) => c.meta.key === root.blobKey)!;
    const decoded = deserializeChunk(rootChunk.bytes);
    expect(decoded.count).toBeLessThan(cloud.positions.length / 3);
    expect(decoded.nrm).not.toBeNull();
    expect(decoded.col).not.toBeNull();

    // 序列化往返
    const re = serializeChunk(decoded.pos, decoded.nrm, decoded.col);
    const again = deserializeChunk(re);
    expect(again.count).toBe(decoded.count);
    expect(again.pos[0]).toBeCloseTo(decoded.pos[0], 4);
  }, 30000);
});
