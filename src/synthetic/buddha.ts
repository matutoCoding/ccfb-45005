import type { Vec3 } from '../types';

/**
 * 坐佛隐式几何：一组椭球 SDF 并集 + 衣纹起伏 + 莲座环。
 * 单位毫米，佛像高约 1200mm（等身坐佛尺度）。
 */

export interface Primitive {
  center: Vec3;
  radius: Vec3;
  part: string;
}

export const BUDDHA_PRIMITIVES: Primitive[] = [
  { center: [0, 980, 0], radius: [110, 130, 105], part: 'head' },        // 头
  { center: [0, 1130, 0], radius: [45, 70, 45], part: 'crown' },         // 肉髻
  { center: [-115, 975, 0], radius: [28, 45, 22], part: 'earL' },        // 长耳
  { center: [115, 975, 0], radius: [28, 45, 22], part: 'earR' },
  { center: [0, 830, 15], radius: [55, 45, 55], part: 'neck' },          // 颈
  { center: [0, 620, 0], radius: [260, 260, 180], part: 'torso' },       // 躯干
  { center: [-230, 600, 30], radius: [75, 210, 80], part: 'armL' },      // 左臂垂落
  { center: [230, 600, 30], radius: [75, 210, 80], part: 'armR' },
  { center: [-120, 430, 150], radius: [85, 55, 60], part: 'handL' },     // 禅定手印
  { center: [120, 430, 150], radius: [85, 55, 60], part: 'handR' },
  { center: [0, 300, 60], radius: [320, 130, 240], part: 'lap' },        // 盘腿
  { center: [0, 170, 0], radius: [380, 90, 300], part: 'pedestal' },     // 莲座
  { center: [0, 650, -165], radius: [270, 320, 45], part: 'halo' },      // 背光
];

/** 椭球并集 SDF：返回 {dist, part}，dist<0 在内部 */
export function buddhaSDF(x: number, y: number, z: number): { dist: number; part: string } {
  let best = Infinity;
  let part = 'unknown';
  for (const p of BUDDHA_PRIMITIVES) {
    const qx = (x - p.center[0]) / p.radius[0];
    const qy = (y - p.center[1]) / p.radius[1];
    const qz = (z - p.center[2]) / p.radius[2];
    const d = Math.hypot(qx, qy, qz) - 1;
    if (d < best) {
      best = d;
      part = p.part;
    }
  }
  return { dist: best, part };
}

/** 衣纹：躯干/腿部表面的周期性浅浮雕起伏（毫米） */
function robeRelief(x: number, y: number, z: number, part: string): number {
  if (part !== 'torso' && part !== 'lap' && part !== 'armL' && part !== 'armR') return 0;
  const wave = Math.sin(y * 0.045 + Math.sin(x * 0.02) * 1.5) * 6
    + Math.sin(y * 0.11 + z * 0.03) * 2.5;
  return wave;
}

/** 剥落坑定义：中心、作用半径、最大深度（毫米） */
export interface SpallDef {
  center: Vec3;
  radius: number;
  depth: number;
  label: string;
}

export const EPOCH2_SPALLS: SpallDef[] = [
  { center: [0, 1010, 95], radius: 55, depth: 12, label: '面部剥落' },
  { center: [-160, 680, 120], radius: 70, depth: 9, label: '左肩起甲' },
  { center: [140, 300, 200], radius: 90, depth: 15, label: '膝部剥落' },
];

export const EPOCH3_SPALLS: SpallDef[] = [
  ...EPOCH2_SPALLS,
  { center: [0, 1010, 95], radius: 75, depth: 20, label: '面部剥落扩大' },
  { center: [60, 560, 170], radius: 60, depth: 11, label: '胸前酥碱' },
  { center: [-90, 200, 240], radius: 80, depth: 8, label: '台座裂隙区' },
];

/**
 * 剥落位移场：表面点沿内法向（朝向最近椭球中心）被“挖”进去。
 * 坑形为平滑高斯；返回该点的侵蚀深度（>=0）。
 */
export function spallOffset(x: number, y: number, z: number, spalls: SpallDef[]): number {
  let offset = 0;
  for (const s of spalls) {
    const d = Math.hypot(x - s.center[0], y - s.center[1], z - s.center[2]);
    if (d < s.radius * 2.2) {
      const g = s.depth * Math.exp(-(d * d) / (2 * (s.radius * 0.7) ** 2));
      if (g > offset) offset = g;
    }
  }
  return offset;
}

/** 数值梯度求 SDF 法向（朝外） */
export function sdfNormal(x: number, y: number, z: number): Vec3 {
  const e = 1.5;
  const n: Vec3 = [
    buddhaSDF(x + e, y, z).dist - buddhaSDF(x - e, y, z).dist,
    buddhaSDF(x, y + e, z).dist - buddhaSDF(x, y - e, z).dist,
    buddhaSDF(x, y, z + e).dist - buddhaSDF(x, y, z - e).dist,
  ];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

/** 衣纹修正后的表面偏移（毫米），正值外凸 */
export function surfaceDetail(x: number, y: number, z: number, part: string): number {
  return robeRelief(x, y, z, part);
}
