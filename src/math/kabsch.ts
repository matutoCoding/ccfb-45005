import type { Mat4, Vec3 } from '../types';
import { m4 } from './vec-mat';
import { polarRotation, svd3 } from './svd';

export interface KabschResult {
  transform: Mat4;
  /** 配准后对应点 RMS 残差，毫米 */
  rmsMm: number;
  maxMm: number;
  centroidSrc: Vec3;
  centroidRef: Vec3;
}

/**
 * Kabsch 刚性配准：给定一一对应的点对，求 src→ref 的最优旋转+平移。
 * 坐标单位按毫米传入。
 */
export function kabsch(src: Vec3[], ref: Vec3[]): KabschResult {
  if (src.length !== ref.length || src.length < 3) {
    throw new Error(`Kabsch 至少需要 3 对对应点，当前 ${src.length}`);
  }
  const n = src.length;
  const cs: Vec3 = [0, 0, 0];
  const cr: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    cs[0] += src[i][0]; cs[1] += src[i][1]; cs[2] += src[i][2];
    cr[0] += ref[i][0]; cr[1] += ref[i][1]; cr[2] += ref[i][2];
  }
  cs[0] /= n; cs[1] /= n; cs[2] /= n;
  cr[0] /= n; cr[1] /= n; cr[2] /= n;

  // 交叉协方差 H = Σ (p_i - cs)(q_i - cr)^T（src × ref），
  // 配合 R = U·Vt 得到 src→ref 的旋转项
  const H = new Array<number>(9).fill(0);
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - cs[0], py = src[i][1] - cs[1], pz = src[i][2] - cs[2];
    const qx = ref[i][0] - cr[0], qy = ref[i][1] - cr[1], qz = ref[i][2] - cr[2];
    H[0] += px * qx; H[1] += px * qy; H[2] += px * qz;
    H[3] += py * qx; H[4] += py * qy; H[5] += py * qz;
    H[6] += pz * qx; H[7] += pz * qy; H[8] += pz * qz;
  }

  const R = polarRotation(svd3(H)); // 行主序 3x3
  // 统一经列主序 4x4 变换，避免行列主序混淆
  const full = m4.fromRigid(R, [0, 0, 0]);
  const rcs = m4.transformPoint(full, cs);
  const t: Vec3 = [cr[0] - rcs[0], cr[1] - rcs[1], cr[2] - rcs[2]];
  const transform = m4.fromRigid(R, t);

  let sqSum = 0;
  let maxD = 0;
  for (let i = 0; i < n; i++) {
    const rp = m4.transformPoint(transform, src[i]);
    const d = Math.hypot(rp[0] - ref[i][0], rp[1] - ref[i][1], rp[2] - ref[i][2]);
    sqSum += d * d;
    if (d > maxD) maxD = d;
  }
  return { transform, rmsMm: Math.sqrt(sqSum / n), maxMm: maxD, centroidSrc: cs, centroidRef: cr };
}
