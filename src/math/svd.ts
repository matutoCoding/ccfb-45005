/**
 * 3x3 单侧 Jacobi SVD —— 列主序输入 A，返回 A = U·diag(S)·Vt。
 * 仅做 3x3，不引第三方库；给 Kabsch 配准与极分解使用。
 * 参考：McAdams et al. "Computing the singular value decomposition of 3x3 matrices..."
 */

export interface SVD3 {
  U: number[]; // 行主序 9
  S: [number, number, number];
  Vt: number[]; // 行主序 9
}

export function svd3(a: number[]): SVD3 {
  // 行主序工作副本
  const A = a.slice();
  const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const eps = 1e-14;
  const maxSweeps = 32;

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        // Gram 矩阵的 (p,p),(q,q),(p,q)
        let app = 0, aqq = 0, apq = 0;
        for (let r = 0; r < 3; r++) {
          const rp = A[r * 3 + p];
          const rq = A[r * 3 + q];
          app += rp * rp;
          aqq += rq * rq;
          apq += rp * rq;
        }
        off += apq * apq;
        if (Math.abs(apq) <= eps * Math.sqrt(app * aqq)) continue;

        const tau = (aqq - app) / (2 * apq);
        let t: number;
        if (tau >= 0) t = 1 / (tau + Math.sqrt(1 + tau * tau));
        else t = -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        // 右乘旋转：列 p,q 同时更新；V 同步累积
        for (let r = 0; r < 3; r++) {
          const ap = A[r * 3 + p];
          const aq = A[r * 3 + q];
          A[r * 3 + p] = c * ap - s * aq;
          A[r * 3 + q] = s * ap + c * aq;
          const vp = V[r * 3 + p];
          const vq = V[r * 3 + q];
          V[r * 3 + p] = c * vp - s * vq;
          V[r * 3 + q] = s * vp + c * vq;
        }
      }
    }
    if (off < 1e-28) break;
  }

  // 奇异值 = A 各列长度，U = 归一化后的 A
  const S: [number, number, number] = [0, 0, 0];
  const U = new Array<number>(9).fill(0);
  for (let k = 0; k < 3; k++) {
    let norm = 0;
    for (let r = 0; r < 3; r++) norm += A[r * 3 + k] ** 2;
    norm = Math.sqrt(norm);
    S[k] = norm;
    if (norm > 1e-14) {
      for (let r = 0; r < 3; r++) U[r * 3 + k] = A[r * 3 + k] / norm;
    } else {
      // 退化列：与已有两列正交补全
      const others = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1];
      const u0 = [U[others[0]], U[3 + others[0]], U[6 + others[0]]];
      const u1 = [U[others[1]], U[3 + others[1]], U[6 + others[1]]];
      const cross = [
        u0[1] * u1[2] - u0[2] * u1[1],
        u0[2] * u1[0] - u0[0] * u1[2],
        u0[0] * u1[1] - u0[1] * u1[0],
      ];
      const cl = Math.hypot(cross[0], cross[1], cross[2]) || 1;
      U[k] = cross[0] / cl;
      U[3 + k] = cross[1] / cl;
      U[6 + k] = cross[2] / cl;
    }
  }

  // Vt = V^T（V 为行主序，转置即行列互换）
  let Vt = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) Vt[r * 3 + c] = V[c * 3 + r];
  }

  // 单侧 Jacobi 不保证奇异值有序：按降序排列，同步置换 U 的列与 Vt 的行
  const order = [0, 1, 2].sort((a, b) => S[b] - S[a]);
  if (order[0] !== 0 || order[1] !== 1 || order[2] !== 2) {
    const sU = new Array<number>(9).fill(0);
    const sVt = new Array<number>(9).fill(0);
    const sS: [number, number, number] = [S[order[0]], S[order[1]], S[order[2]]];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        sU[r * 3 + c] = U[r * 3 + order[c]];
        sVt[c * 3 + r] = Vt[order[c] * 3 + r];
      }
    }
    U.splice(0, 9, ...sU);
    Vt = sVt;
    S[0] = sS[0]; S[1] = sS[1]; S[2] = sS[2];
  }

  return { U, S, Vt };
}

/**
 * 极分解旋转项。
 * - mode 'UVt'：R = U·Vt（当 H = q·p^T，即 ref×src 协方差时使用）
 * - mode 'VUt'：R = V·U^T（当 H = p·q^T，即 src×ref 协方差时使用，Kabsch 采用此约定）
 * 反射时翻转最后一个奇异方向，保证 det(R)=+1。
 */
export function polarRotation(svd: SVD3, mode: 'UVt' | 'VUt' = 'VUt'): number[] {
  const { U, S, Vt } = svd;
  // 反射判据：det(U)·det(V)
  const det3 = (M: number[]) =>
    M[0] * (M[4] * M[8] - M[5] * M[7]) -
    M[1] * (M[3] * M[8] - M[5] * M[6]) +
    M[2] * (M[3] * M[7] - M[4] * M[6]);
  const d = det3(U) * det3(Vt);
  const D = [1, 0, 0, 0, 1, 0, 0, 0, d >= 0 ? 1 : -1];
  void S;
  const R = new Array<number>(9).fill(0);
  if (mode === 'VUt') {
    // R = V·D·U^T，V = Vt^T
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += Vt[k * 3 + r] * D[k * 3 + k] * U[c * 3 + k];
        R[r * 3 + c] = sum;
      }
    }
  } else {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += U[r * 3 + k] * D[k * 3 + k] * Vt[k * 3 + c];
        R[r * 3 + c] = sum;
      }
    }
  }
  return R;
}
