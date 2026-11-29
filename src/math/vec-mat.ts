import type { Mat4, Vec3 } from '../types';

// ---------------------------------------------------------------- vec3

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross(a: Vec3, b: Vec3): Vec3 {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  },
  length: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  dist: (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  normalize(a: Vec3): Vec3 {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
  centroid(points: Vec3[] | Float32Array, stride = 3, offset = 0): Vec3 {
    let sx = 0, sy = 0, sz = 0;
    const n = 'length' in points && points instanceof Float32Array ? points.length / stride : (points as Vec3[]).length;
    if (points instanceof Float32Array) {
      for (let i = 0; i < n; i++) {
        sx += points[i * stride + offset];
        sy += points[i * stride + offset + 1];
        sz += points[i * stride + offset + 2];
      }
    } else {
      for (const p of points as Vec3[]) {
        sx += p[0]; sy += p[1]; sz += p[2];
      }
      return [sx / n, sy / n, sz / n];
    }
    return [sx / n, sy / n, sz / n];
  },
};

// ---------------------------------------------------------------- mat4 (列主序)

export const m4 = {
  identity(): Mat4 {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  },

  /** R(3x3 行主序 9 元素) + t 组合为列主序 4x4 刚体变换 */
  fromRigid(R: number[], t: Vec3): Mat4 {
    // 行主序 R[r*3+c] → 列主序下标 c*4+r
    return [
      R[0], R[3], R[6], 0,
      R[1], R[4], R[7], 0,
      R[2], R[5], R[8], 0,
      t[0], t[1], t[2], 1,
    ];
  },

  multiply(a: Mat4, b: Mat4): Mat4 {
    const o = new Array<number>(16).fill(0);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    }
    return o;
  },

  /** 伴随矩阵法求逆（刚体/通用 4x4 均适用），输入奇异时返回零矩阵 */
  invert(a: Mat4): Mat4 {
    const out = new Array<number>(16).fill(0);
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    const c00 = a11 * (a22 * a33 - a23 * a32) - a12 * (a21 * a33 - a23 * a31) + a13 * (a21 * a32 - a22 * a31);
    const c01 = -(a10 * (a22 * a33 - a23 * a32) - a12 * (a20 * a33 - a23 * a30) + a13 * (a20 * a32 - a22 * a30));
    const c02 = a10 * (a21 * a33 - a23 * a31) - a11 * (a20 * a33 - a23 * a30) + a13 * (a20 * a31 - a21 * a30);
    const c03 = -(a10 * (a21 * a32 - a22 * a31) - a11 * (a20 * a32 - a22 * a30) + a12 * (a20 * a31 - a21 * a30));
    const c10 = -(a01 * (a22 * a33 - a23 * a32) - a02 * (a21 * a33 - a23 * a31) + a03 * (a21 * a32 - a22 * a31));
    const c11 = a00 * (a22 * a33 - a23 * a32) - a02 * (a20 * a33 - a23 * a30) + a03 * (a20 * a32 - a22 * a30);
    const c12 = -(a00 * (a21 * a33 - a23 * a31) - a01 * (a20 * a33 - a23 * a30) + a03 * (a20 * a31 - a21 * a30));
    const c13 = a00 * (a21 * a32 - a22 * a31) - a01 * (a20 * a32 - a22 * a30) + a02 * (a20 * a31 - a21 * a30);
    const c20 = a01 * (a12 * a33 - a13 * a32) - a02 * (a11 * a33 - a13 * a31) + a03 * (a11 * a32 - a12 * a31);
    const c21 = -(a00 * (a12 * a33 - a13 * a32) - a02 * (a10 * a33 - a13 * a30) + a03 * (a10 * a32 - a12 * a30));
    const c22 = a00 * (a11 * a33 - a13 * a31) - a01 * (a10 * a33 - a13 * a30) + a03 * (a10 * a31 - a11 * a30);
    const c23 = -(a00 * (a11 * a32 - a12 * a31) - a01 * (a10 * a32 - a12 * a30) + a02 * (a10 * a31 - a11 * a30));
    const c30 = -(a01 * (a12 * a23 - a13 * a22) - a02 * (a11 * a23 - a13 * a21) + a03 * (a11 * a22 - a12 * a21));
    const c31 = a00 * (a12 * a23 - a13 * a22) - a02 * (a10 * a23 - a13 * a20) + a03 * (a10 * a22 - a12 * a20);
    const c32 = -(a00 * (a11 * a23 - a13 * a21) - a01 * (a10 * a23 - a13 * a20) + a03 * (a10 * a21 - a11 * a20));
    const c33 = a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
    // det = 第一行与其余子式的点积
    const det = a00 * c00 + a01 * c01 + a02 * c02 + a03 * c03;
    if (Math.abs(det) < 1e-15) return out;
    const invDet = 1 / det;
    out[0] = c00 * invDet; out[1] = c10 * invDet; out[2] = c20 * invDet; out[3] = c30 * invDet;
    out[4] = c01 * invDet; out[5] = c11 * invDet; out[6] = c21 * invDet; out[7] = c31 * invDet;
    out[8] = c02 * invDet; out[9] = c12 * invDet; out[10] = c22 * invDet; out[11] = c32 * invDet;
    out[12] = c03 * invDet; out[13] = c13 * invDet; out[14] = c23 * invDet; out[15] = c33 * invDet;
    return out;
  },

  transformPoint(m: Mat4, p: Vec3): Vec3 {
    const x = p[0], y = p[1], z = p[2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    const iw = 1 / w;
    return [
      (m[0] * x + m[4] * y + m[8] * z + m[12]) * iw,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) * iw,
    ];
  },

  /** 变换方向（忽略平移） */
  transformDir(m: Mat4, p: Vec3): Vec3 {
    const x = p[0], y = p[1], z = p[2];
    return [
      m[0] * x + m[4] * y + m[8] * z,
      m[1] * x + m[5] * y + m[9] * z,
      m[2] * x + m[6] * y + m[10] * z,
    ];
  },

  /** 提取平移分量 */
  translation(m: Mat4): Vec3 {
    return [m[12], m[13], m[14]];
  },

  /** XYZ 欧拉角（弧度）+ 平移 → 列主序刚体矩阵 */
  fromEuler(rx: number, ry: number, rz: number, t: Vec3 = [0, 0, 0]): Mat4 {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    // R = Rz·Ry·Rx
    const R = [
      cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz,
      -cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz,
      sy, -sx * cy, cx * cy,
    ];
    return m4.fromRigid(R, t);
  },

  /** 把矩阵应用到紧凑 xyz 数组，返回新 Float32Array */
  applyToArray(m: Mat4, points: Float32Array): Float32Array {
    const out = new Float32Array(points.length);
    const n = points.length / 3;
    for (let i = 0; i < n; i++) {
      const p = m4.transformPoint(m, [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]);
      out[i * 3] = p[0];
      out[i * 3 + 1] = p[1];
      out[i * 3 + 2] = p[2];
    }
    return out;
  },
};
