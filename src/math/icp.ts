import type { IcpIterationStat, Mat4, Vec3 } from '../types';
import { m4 } from './vec-mat';
import { UniformGrid, estimatePointSpacing } from './spatial';

/** Gauss-Jordan 解线性方程组，奇异返回零向量 */
function solve(A: number[], b: number[], n: number): number[] {
  const m = A.slice();
  const y = b.slice();
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r * n + col]) > Math.abs(m[pivot * n + col])) pivot = r;
    if (Math.abs(m[pivot * n + col]) < 1e-14) return new Array<number>(n).fill(0);
    for (let k = 0; k < n; k++) {
      const tmp = m[pivot * n + k]; m[pivot * n + k] = m[col * n + k]; m[col * n + k] = tmp;
    }
    const tb = y[pivot]; y[pivot] = y[col]; y[col] = tb;
    const piv = m[col * n + col];
    for (let k = 0; k < n; k++) m[col * n + k] /= piv;
    y[col] /= piv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r * n + col];
      if (f === 0) continue;
      for (let k = 0; k < n; k++) m[r * n + k] -= f * m[col * n + k];
      y[r] -= f * y[col];
    }
  }
  return y;
}

export interface IcpOptions {
  maxIterations: number;
  /** 初始对应距离阈值（毫米），每轮按比例收缩 */
  distanceThresholdMm: number;
  /** 稳定区掩码（src 点索引 -> 是否参与），null 表示全部参与 */
  stableMask?: Uint8Array | null;
  /** 每 N 个 src 点取 1 个参与优化 */
  stride?: number;
  onProgress?: (ratio: number, stat: IcpIterationStat) => void;
  signal?: { cancelled: boolean };
}

export interface IcpResult {
  transform: Mat4;
  history: IcpIterationStat[];
  rmsMm: number;
  maxMm: number;
  inlierRatio: number;
  iterations: number;
}

/**
 * point-to-plane ICP（CPU 参考实现 / GPU 后端的回退）。
 * src/ref 均为紧凑 xyz Float32Array；refNormals 为 ref 每点法向。
 * 初始 current 可为粗配准矩阵（默认单位阵）。
 */
export function icpPointToPlane(
  src: Float32Array,
  _srcBounds: { min: Vec3; max: Vec3 },
  ref: Float32Array,
  refBounds: { min: Vec3; max: Vec3 },
  refNormals: Float32Array,
  opts: IcpOptions,
  current: Mat4 = m4.identity(),
): IcpResult {
  const spacing = estimatePointSpacing(ref, refBounds);
  const grid = new UniformGrid(ref, refBounds, Math.max(spacing, opts.distanceThresholdMm / 2)).attachPositions(ref);
  const nSrc = src.length / 3;
  const stride = Math.max(1, opts.stride ?? 1);
  const history: IcpIterationStat[] = [];
  let T = current.slice();
  let rms = Infinity;
  let maxD = 0;
  let inlierRatio = 0;
  let iter = 0;

  for (iter = 1; iter <= opts.maxIterations; iter++) {
    if (opts.signal?.cancelled) break;
    // 阈值仅在已进入精调阶段（RMS 较小）后温和收缩，避免早期 inlier 归零
    let threshold = opts.distanceThresholdMm;
    if (rms < threshold * 0.5) threshold = Math.max(spacing * 2.5, rms * 2.2);
    // 6x6 正规方程 JtJ, Jtr；运动参数 [α β γ tx ty tz]
    const JtJ = new Float64Array(36);
    const Jtr = new Float64Array(6);
    let pairCount = 0;
    let sqSum = 0;
    let localMax = 0;
    let usedCount = 0;

    for (let i = 0; i < nSrc; i += stride) {
      if (opts.stableMask && !opts.stableMask[i]) continue;
      usedCount++;
      const sx = src[i * 3], sy = src[i * 3 + 1], sz = src[i * 3 + 2];
      const p = m4.transformPoint(T, [sx, sy, sz]);
      const nn = grid.nearest(p[0], p[1], p[2], threshold);
      if (!nn) continue;
      const j = nn.index;
      const qx = ref[j * 3], qy = ref[j * 3 + 1], qz = ref[j * 3 + 2];
      const nx = refNormals[j * 3], ny = refNormals[j * 3 + 1], nz = refNormals[j * 3 + 2];
      // 平面残差 r = n·(q - p)
      const r = nx * (qx - p[0]) + ny * (qy - p[1]) + nz * (qz - p[2]);
      // 叉乘 (p × n)：J 旋转块
      const ca = p[1] * nz - p[2] * ny;
      const cb = p[2] * nx - p[0] * nz;
      const cc = p[0] * ny - p[1] * nx;
      const J = [ca, cb, cc, nx, ny, nz];
      for (let a = 0; a < 6; a++) {
        Jtr[a] += J[a] * r;
        for (let b = 0; b < 6; b++) JtJ[a * 6 + b] += J[a] * J[b];
      }
      pairCount++;
      sqSum += r * r;
      const ad = Math.abs(r);
      if (ad > localMax) localMax = ad;
    }

    if (pairCount < 12) break;
    // Levenberg 阻尼，保证数值稳定
    for (let a = 0; a < 6; a++) JtJ[a * 6 + a] *= 1 + 1e-6;
    const x = solve(Array.from(JtJ), Array.from(Jtr), 6);
    const [alpha, beta, gamma, tx, ty, tz] = x;
    const deltaAngle = Math.hypot(alpha, beta, gamma);
    const deltaT = Math.hypot(tx, ty, tz);

    // 增量变换（小角度 Rodrigues 线性近似）
    const D = m4.fromRigid(
      [
        1, -gamma, beta,
        gamma, 1, -alpha,
        -beta, alpha, 1,
      ],
      [tx, ty, tz],
    );
    T = m4.multiply(D, T);
    rms = Math.sqrt(sqSum / pairCount);
    maxD = localMax;
    inlierRatio = pairCount / Math.max(1, usedCount);
    const stat: IcpIterationStat = {
      iteration: iter,
      rmse: rms,
      inlierRatio,
      deltaAngleRad: deltaAngle,
      deltaTranslation: deltaT,
    };
    history.push(stat);
    opts.onProgress?.(iter / opts.maxIterations, stat);

    if (deltaAngle < 1e-7 && deltaT < 1e-5) break;
  }

  return { transform: T, history, rmsMm: rms, maxMm: maxD, inlierRatio, iterations: iter - 1 };
}

/**
 * 应用变换后的残差评估，同时给两种度量：
 * - normalRms/normalP50/normalP95：点到面（法向）残差 —— 配准精度主指标，
 *   不受切向采样错位影响；边缘离群点用分位数稳健验收
 * - rmsMm：欧氏最近邻距离 —— 辅助对照，量级受点距限制
 */
export function evaluateResidual(
  src: Float32Array,
  ref: Float32Array,
  refBounds: { min: Vec3; max: Vec3 },
  transform: Mat4,
  refNormals: Float32Array,
  mask?: Uint8Array | null,
  stride = 4,
): {
  rmsMm: number; maxMm: number; meanMm: number;
  normalRmsMm: number; normalMaxMm: number; normalP50Mm: number; normalP95Mm: number;
} {
  const spacing = estimatePointSpacing(ref, refBounds);
  const grid = new UniformGrid(ref, refBounds, spacing * 4).attachPositions(ref);
  let sq = 0, sum = 0, max = 0, nsq = 0, nmax = 0, cnt = 0;
  const normalAbs: number[] = [];
  const n = src.length / 3;
  for (let i = 0; i < n; i += stride) {
    if (mask && !mask[i]) continue;
    const p = m4.transformPoint(transform, [src[i * 3], src[i * 3 + 1], src[i * 3 + 2]]);
    const nn = grid.nearest(p[0], p[1], p[2], spacing * 8);
    if (!nn) continue;
    sq += nn.dist * nn.dist;
    sum += nn.dist;
    if (nn.dist > max) max = nn.dist;
    const j = nn.index;
    const nd = Math.abs(
      (ref[j * 3] - p[0]) * refNormals[j * 3] +
      (ref[j * 3 + 1] - p[1]) * refNormals[j * 3 + 1] +
      (ref[j * 3 + 2] - p[2]) * refNormals[j * 3 + 2],
    );
    nsq += nd * nd;
    if (nd > nmax) nmax = nd;
    normalAbs.push(nd);
    cnt++;
  }
  normalAbs.sort((a, b) => a - b);
  const q = (p: number) => normalAbs[Math.min(normalAbs.length - 1, Math.floor(p * normalAbs.length))];
  return cnt
    ? {
        rmsMm: Math.sqrt(sq / cnt), maxMm: max, meanMm: sum / cnt,
        normalRmsMm: Math.sqrt(nsq / cnt), normalMaxMm: nmax,
        normalP50Mm: q(0.5), normalP95Mm: q(0.95),
      }
    : { rmsMm: NaN, maxMm: NaN, meanMm: NaN, normalRmsMm: NaN, normalMaxMm: NaN, normalP50Mm: NaN, normalP95Mm: NaN };
}
