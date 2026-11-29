import type { Box3, Mat4, Partition, Vec3 } from '../types';
import { m4, v3 } from './vec-mat';
import { UniformGrid, estimatePointSpacing } from './spatial';

export interface DistanceField {
  /** 每个 A 点一个值，毫米；负=表面后退(剥落)，正=前进(堆积) */
  values: Float32Array;
  /** 无对应（超出搜索半径）的点标记为 1 */
  invalid: Uint8Array;
}

/**
 * 有向法向距离：对 A 的每个点，找 B 上最近点，
 * d = (a - b)·n_a（沿 A 自身法向）。
 * 约定：d < 0 表示 B 相对 A 表面后退（剥落/侵蚀），d > 0 表示堆积。
 * 需要 A 的法向。
 */
export function signedNormalDistance(
  a: Float32Array,
  aNormals: Float32Array,
  b: Float32Array,
  bBounds: Box3,
  transformA: Mat4 = m4.identity(),
  searchRadiusMm?: number,
): DistanceField {
  const spacing = estimatePointSpacing(b, bBounds);
  const radius = searchRadiusMm ?? spacing * 12;
  const grid = new UniformGrid(b, bBounds, Math.max(spacing, radius / 3)).attachPositions(b);
  const n = a.length / 3;
  const values = new Float32Array(n);
  const invalid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = m4.transformPoint(transformA, [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]);
    const nn = grid.nearest(p[0], p[1], p[2], radius);
    if (!nn) {
      invalid[i] = 1;
      values[i] = 0;
      continue;
    }
    const j = nn.index;
    const dx = p[0] - b[j * 3];
    const dy = p[1] - b[j * 3 + 1];
    const dz = p[2] - b[j * 3 + 2];
    // A 的法向需随 transformA 旋转
    const nA = m4.transformDir(transformA, [aNormals[i * 3], aNormals[i * 3 + 1], aNormals[i * 3 + 2]]);
    values[i] = dx * nA[0] + dy * nA[1] + dz * nA[2];
  }
  return { values, invalid };
}

export interface FieldStats {
  min: number;
  max: number;
  meanAbs: number;
  rms: number;
  p5: number;
  p50: number;
  p95: number;
  histogram: { binStart: number; binWidth: number; counts: number[] };
}

export function fieldStats(values: Float32Array, invalid: Uint8Array, binCount = 64): FieldStats {
  let min = Infinity, max = -Infinity, sumAbs = 0, sq = 0, n = 0;
  for (let i = 0; i < values.length; i++) {
    if (invalid[i]) continue;
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sumAbs += Math.abs(v);
    sq += v * v;
    n++;
  }
  if (!n) return { min: 0, max: 0, meanAbs: 0, rms: 0, p5: 0, p50: 0, p95: 0, histogram: { binStart: 0, binWidth: 1, counts: new Array(binCount).fill(0) } };
  // 分位数：拷贝有效数据排序
  const valid: number[] = [];
  for (let i = 0; i < values.length; i++) if (!invalid[i]) valid.push(values[i]);
  valid.sort((x, y) => x - y);
  const q = (p: number) => valid[Math.min(valid.length - 1, Math.floor(p * valid.length))];
  const binWidth = (max - min) / binCount || 1;
  const counts = new Array<number>(binCount).fill(0);
  for (const v of valid) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((v - min) / binWidth)));
    counts[idx]++;
  }
  return {
    min, max,
    meanAbs: sumAbs / n,
    rms: Math.sqrt(sq / n),
    p5: q(0.05), p50: q(0.5), p95: q(0.95),
    histogram: { binStart: min, binWidth, counts },
  };
}

/**
 * 体积变化估计：每个点代表一个局部面积元（按局部点密度推估），
 * V ≈ Σ |d_i| · A_i，A_i = 1 / 局部密度。剥落与堆积分别求和。
 */
export function volumeChange(values: Float32Array, invalid: Uint8Array, positions: Float32Array, bounds: Box3) {
  const spacing = estimatePointSpacing(positions, bounds);
  const cellArea = spacing * spacing;
  let erosion = 0, deposition = 0;
  for (let i = 0; i < values.length; i++) {
    if (invalid[i]) continue;
    const v = values[i] * cellArea;
    if (values[i] < 0) erosion += -v;
    else deposition += v;
  }
  return { erosionVolumeMm3: erosion, depositionVolumeMm3: deposition };
}

// ---------------------------------------------------------------- 分区

export function pointInPartition(p: Vec3, part: Partition): boolean {
  const s = part.shape;
  if (s.kind === 'sphere') {
    return v3.dist(p, s.center) <= s.radius;
  }
  if (s.kind === 'box') {
    return (
      Math.abs(p[0] - s.center[0]) <= s.halfSize[0] &&
      Math.abs(p[1] - s.center[1]) <= s.halfSize[1] &&
      Math.abs(p[2] - s.center[2]) <= s.halfSize[2]
    );
  }
  // 多边形：投影到多边形所在平面做点内判断 + 挤出厚度
  const n = v3.normalize(s.normal);
  const ref = s.points[0];
  const h = v3.dot(v3.sub(p, ref), n);
  if (Math.abs(h) > s.extrude) return false;
  // 3D 多边形点内：在平面内构造二维基
  let helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = v3.normalize(v3.cross(helper, n));
  const w = v3.cross(n, u);
  const rel = v3.sub(p, ref);
  const px = v3.dot(rel, u);
  const py = v3.dot(rel, w);
  let inside = false;
  const pts = s.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ri = v3.sub(pts[i], ref), rj = v3.sub(pts[j], ref);
    const xi = v3.dot(ri, u), yi = v3.dot(ri, w);
    const xj = v3.dot(rj, u), yj = v3.dot(rj, w);
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function partitionMask(positions: Float32Array, part: Partition): Uint8Array {
  const n = positions.length / 3;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (pointInPartition([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], part)) mask[i] = 1;
  }
  return mask;
}

export function partitionStats(values: Float32Array, invalid: Uint8Array, mask: Uint8Array) {
  let n = 0, sumAbs = 0, sq = 0, loss = 0, gain = 0;
  for (let i = 0; i < values.length; i++) {
    if (!mask[i] || invalid[i]) continue;
    n++;
    sumAbs += Math.abs(values[i]);
    sq += values[i] * values[i];
    if (values[i] < 0) loss += -values[i];
    else gain += values[i];
  }
  return {
    count: n,
    meanAbsMm: n ? sumAbs / n : 0,
    rmsMm: n ? Math.sqrt(sq / n) : 0,
    signedSumMm: gain - loss,
  };
}

/** 皮尔逊相关系数（忽略 invalid） */
export function pearson(x: Float32Array, y: Float32Array, invalid: Uint8Array): number | null {
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < x.length; i++) {
    if (invalid[i]) continue;
    sx += x[i]; sy += y[i]; n++;
  }
  if (n < 8) return null;
  const mx = sx / n, my = sy / n;
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < x.length; i++) {
    if (invalid[i]) continue;
    const dx = x[i] - mx, dy = y[i] - my;
    cov += dx * dy; vx += dx * dx; vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return null;
  return cov / Math.sqrt(vx * vy);
}
