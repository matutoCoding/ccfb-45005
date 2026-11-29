import type { Vec3 } from '../types';
import { UniformGrid, estimatePointSpacing } from './spatial';
import { v3 } from './vec-mat';
import { svd3 } from './svd';

export interface NormalOptions {
  /** 邻域半径，毫米；默认 6 倍点距 */
  radius?: number;
  /** 法向定向参考点（如造像中心），法向朝远离该点方向 */
  orientFrom?: Vec3;
  onProgress?: (ratio: number) => void;
}

/**
 * 局部 PCA 法向：邻居协方差最小特征向量。
 * 邻域不足时退化为与参考点方向对齐的径向向量。
 */
export function estimateNormals(positions: Float32Array, bounds: { min: Vec3; max: Vec3 }, opts: NormalOptions = {}): Float32Array {
  const spacing = estimatePointSpacing(positions, bounds);
  const radius = opts.radius ?? spacing * 6;
  const grid = new UniformGrid(positions, bounds, radius).attachPositions(positions);
  const n = positions.length / 3;
  const normals = new Float32Array(n * 3);
  const center: Vec3 = opts.orientFrom ?? [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];

  for (let i = 0; i < n; i++) {
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    const neigh: number[] = [];
    grid.forEachNeighbor(px, py, pz, radius, (pi) => {
      neigh.push(pi);
      sx += positions[pi * 3];
      sy += positions[pi * 3 + 1];
      sz += positions[pi * 3 + 2];
      cnt++;
    });
    let nx: number, ny: number, nz: number;
    if (cnt >= 4) {
      const mx = sx / cnt, my = sy / cnt, mz = sz / cnt;
      const C = new Array<number>(9).fill(0);
      for (const pi of neigh) {
        const dx = positions[pi * 3] - mx;
        const dy = positions[pi * 3 + 1] - my;
        const dz = positions[pi * 3 + 2] - mz;
        C[0] += dx * dx; C[1] += dx * dy; C[2] += dx * dz;
        C[3] += dy * dx; C[4] += dy * dy; C[5] += dy * dz;
        C[6] += dz * dx; C[7] += dz * dy; C[8] += dz * dz;
      }
      // 最小奇异值对应列即最小特征向量
      const { U, S } = svd3(C);
      let k = 0;
      if (S[1] < S[k]) k = 1;
      if (S[2] < S[k]) k = 2;
      nx = U[k]; ny = U[3 + k]; nz = U[6 + k];
    } else {
      const radial = v3.normalize([px - center[0], py - center[1], pz - center[2]]);
      nx = radial[0]; ny = radial[1]; nz = radial[2];
    }
    // 定向：朝外（远离参考中心）
    if ((px - center[0]) * nx + (py - center[1]) * ny + (pz - center[2]) * nz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    normals[i * 3] = nx / nl;
    normals[i * 3 + 1] = ny / nl;
    normals[i * 3 + 2] = nz / nl;
    if ((i & 4095) === 0) opts.onProgress?.(i / n);
  }
  opts.onProgress?.(1);
  return normals;
}
