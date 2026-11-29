import type { Vec3 } from '../types';
import {
  BUDDHA_PRIMITIVES,
  EPOCH2_SPALLS,
  EPOCH3_SPALLS,
  SpallDef,
  buddhaSDF,
  sdfNormal,
  spallOffset,
  surfaceDetail,
} from './buddha';

export interface SyntheticEpochParams {
  /** 目标点数 */
  targetCount: number;
  /** 测量噪声标准差（毫米） */
  noiseMm: number;
  /** 剥落定义，空数组表示无剥落 */
  spalls: SpallDef[];
  /** 整体风化均匀退缩（毫米/期） */
  uniformErosionMm: number;
  /** 确定性随机种子 */
  seed: number;
}

/** 可复现的 mulberry32 PRNG */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  // Box-Muller
  const u = Math.max(1e-9, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const PART_COLOR: Record<string, Vec3> = {
  head: [0.72, 0.66, 0.55],
  crown: [0.68, 0.6, 0.48],
  earL: [0.7, 0.63, 0.52],
  earR: [0.7, 0.63, 0.52],
  neck: [0.66, 0.6, 0.5],
  torso: [0.62, 0.55, 0.44],
  armL: [0.6, 0.53, 0.42],
  armR: [0.6, 0.53, 0.42],
  handL: [0.68, 0.61, 0.5],
  handR: [0.68, 0.61, 0.5],
  lap: [0.58, 0.5, 0.4],
  pedestal: [0.55, 0.52, 0.48],
  halo: [0.74, 0.68, 0.5],
  unknown: [0.6, 0.55, 0.45],
};

export interface SyntheticCloud {
  positions: Float32Array;
  normals: Float32Array;
  colors: Uint8Array;
  /** 每个点所属部位 */
  parts: string[];
  /** 每个点的侵蚀深度真值（毫米），0 表示未受侵蚀 */
  erosionTruth: Float32Array;
}

/**
 * 在椭球并集表面采样点云。
 * 思路：按椭球表面积加权在各椭球球面撒点 → 仅保留并集表面点
 * （被其它椭球包住的丢弃）→ 沿 SDF 法向投影到零等值面 → 加细节/剥落/噪声。
 */
export function sampleBuddha(params: SyntheticEpochParams): SyntheticCloud {
  const rng = makeRng(params.seed);
  const prims = BUDDHA_PRIMITIVES;

  // 表面积权重 ∝ 4/3·π·(ab+bc+ca) 的比例项
  const weights = prims.map((p) => {
    const [a, b, c] = p.radius;
    return a * b + b * c + c * a;
  });
  const wSum = weights.reduce((s, w) => s + w, 0);
  const cumulative: number[] = [];
  let acc = 0;
  for (const w of weights) {
    acc += w / wSum;
    cumulative.push(acc);
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const parts: string[] = [];
  const erosionTruth: number[] = [];

  // 过采样以补偿丢弃
  const attempts = Math.floor(params.targetCount * 1.7);
  for (let i = 0; i < attempts; i++) {
    const r = rng();
    let pi = 0;
    while (pi < cumulative.length - 1 && r > cumulative[pi]) pi++;
    const prim = prims[pi];

    // 单位球均匀方向
    const z = 2 * rng() - 1;
    const theta = 2 * Math.PI * rng();
    const rr = Math.sqrt(Math.max(0, 1 - z * z));
    const ux = rr * Math.cos(theta);
    const uy = z;
    const uz = rr * Math.sin(theta);
    const x = prim.center[0] + ux * prim.radius[0];
    const y = prim.center[1] + uy * prim.radius[1];
    const zc = prim.center[2] + uz * prim.radius[2];

    // 并集 SDF：若该点深埋在别的椭球内则丢弃
    const s = buddhaSDF(x, y, zc);
    if (s.dist < -0.12) continue;

    // 投影到零等值面（二分，最多 8 次）
    let lo = 0.9, hi = 1.12;
    const n0 = sdfNormal(x, y, zc);
    let px = x, py = y, pz = zc;
    for (let it = 0; it < 8; it++) {
      const mid = (lo + hi) / 2;
      const cx = x + n0[0] * (mid - 1) * 100;
      const cy = y + n0[1] * (mid - 1) * 100;
      const cz = zc + n0[2] * (mid - 1) * 100;
      if (buddhaSDF(cx, cy, cz).dist > 0) hi = mid;
      else lo = mid;
      px = cx; py = cy; pz = cz;
    }

    const surface = buddhaSDF(px, py, pz);
    const n = sdfNormal(px, py, pz);

    // 衣纹细节：沿法向偏移
    const relief = surfaceDetail(px, py, pz, surface.part);
    px += n[0] * relief;
    py += n[1] * relief;
    pz += n[2] * relief;

    // 剥落：沿 -法向内移
    const spall = spallOffset(px, py, pz, params.spalls);
    px -= n[0] * spall;
    py -= n[1] * spall;
    pz -= n[2] * spall;

    // 均匀退缩
    px -= n[0] * params.uniformErosionMm;
    py -= n[1] * params.uniformErosionMm;
    pz -= n[2] * params.uniformErosionMm;

    // 测量噪声
    const nx = gaussian(rng) * params.noiseMm;
    const ny = gaussian(rng) * params.noiseMm;
    const nz = gaussian(rng) * params.noiseMm;
    px += nx; py += ny; pz += nz;

    positions.push(px, py, pz);
    normals.push(n[0], n[1], n[2]);
    const base = PART_COLOR[surface.part] ?? PART_COLOR.unknown;
    // 老化：后期整体略灰
    const age = params.uniformErosionMm * 0.01;
    colors.push(
      Math.min(255, Math.max(0, Math.round((base[0] - age) * 255))),
      Math.min(255, Math.max(0, Math.round((base[1] - age) * 255))),
      Math.min(255, Math.max(0, Math.round((base[2] - age) * 255))),
    );
    parts.push(surface.part);
    erosionTruth.push(spall + params.uniformErosionMm);

    if (positions.length / 3 >= params.targetCount) break;
  }

  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    colors: Uint8Array.from(colors),
    parts,
    erosionTruth: Float32Array.from(erosionTruth),
  };
}

/** 三期标准参数（可被 UI 覆盖点数）。噪声 0.35mm 对标结构光/激光扫描实测精度 */
export function defaultEpochParams(targetCount: number) {
  return [
    { targetCount, noiseMm: 0.35, spalls: [], uniformErosionMm: 0, seed: 20240101 },
    { targetCount, noiseMm: 0.35, spalls: EPOCH2_SPALLS, uniformErosionMm: 1.2, seed: 20250101 },
    { targetCount, noiseMm: 0.35, spalls: EPOCH3_SPALLS, uniformErosionMm: 2.4, seed: 20260101 },
  ] as SyntheticEpochParams[];
}

/** 生成三期之间的“扫描错位”刚体真值（度/毫米），供配准精度考核 */
export function epochMisalignment(seed: number): { rotDeg: Vec3; translation: Vec3 } {
  const rng = makeRng(seed);
  return {
    rotDeg: [(rng() - 0.5) * 3, (rng() - 0.5) * 3, (rng() - 0.5) * 3],
    translation: [(rng() - 0.5) * 30, (rng() - 0.5) * 30, (rng() - 0.5) * 30],
  };
}
