import type { Box3, Vec3 } from '../types';

/**
 * 固定半径均匀网格 —— CPU 端最近邻查询，供 ICP / 法向估计 / 距离计算共用。
 * 点坐标为连续 Float32Array（xyz 紧凑排列）。
 */
export class UniformGrid {
  readonly cellSize: number;
  readonly origin: Vec3;
  readonly dims: [number, number, number];
  /** cell 线性索引 -> 点索引数组 */
  private cells = new Map<number, number[]>();

  constructor(positions: Float32Array, bounds: Box3, cellSize: number) {
    this.cellSize = cellSize;
    this.origin = bounds.min;
    this.dims = [
      Math.max(1, Math.ceil((bounds.max[0] - bounds.min[0]) / cellSize)),
      Math.max(1, Math.ceil((bounds.max[1] - bounds.min[1]) / cellSize)),
      Math.max(1, Math.ceil((bounds.max[2] - bounds.min[2]) / cellSize)),
    ];
    const n = positions.length / 3;
    for (let i = 0; i < n; i++) {
      const key = this.keyOf(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      let arr = this.cells.get(key);
      if (!arr) {
        arr = [];
        this.cells.set(key, arr);
      }
      arr.push(i);
    }
  }

  private keyOf(x: number, y: number, z: number): number {
    const ix = Math.min(this.dims[0] - 1, Math.max(0, Math.floor((x - this.origin[0]) / this.cellSize)));
    const iy = Math.min(this.dims[1] - 1, Math.max(0, Math.floor((y - this.origin[1]) / this.cellSize)));
    const iz = Math.min(this.dims[2] - 1, Math.max(0, Math.floor((z - this.origin[2]) / this.cellSize)));
    return (ix * this.dims[1] + iy) * this.dims[2] + iz;
  }

  private cellKey(ix: number, iy: number, iz: number): number {
    return (ix * this.dims[1] + iy) * this.dims[2] + iz;
  }

  /** 最近邻；返回点索引与距离，无结果返回 null */
  nearest(x: number, y: number, z: number, maxDist = Infinity): { index: number; dist: number } | null {
    const cx = Math.floor((x - this.origin[0]) / this.cellSize);
    const cy = Math.floor((y - this.origin[1]) / this.cellSize);
    const cz = Math.floor((z - this.origin[2]) / this.cellSize);
    const ring = maxDist === Infinity ? 1000 : Math.ceil(maxDist / this.cellSize);
    let best: { index: number; dist: number } | null = null;
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dz = -ring; dz <= ring; dz++) {
          const ix = cx + dx, iy = cy + dy, iz = cz + dz;
          if (ix < 0 || iy < 0 || iz < 0 || ix >= this.dims[0] || iy >= this.dims[1] || iz >= this.dims[2]) continue;
          const arr = this.cells.get(this.cellKey(ix, iy, iz));
          if (!arr) continue;
          for (const pi of arr) {
            const d = Math.hypot(
              this.pos[pi * 3] - x,
              this.pos[pi * 3 + 1] - y,
              this.pos[pi * 3 + 2] - z,
            );
            if ((!best || d < best.dist) && d <= maxDist) best = { index: pi, dist: d };
          }
        }
      }
    }
    return best;
  }

  /** 半径内邻居（含自身），支持回调以避免分配数组 */
  forEachNeighbor(x: number, y: number, z: number, radius: number, cb: (index: number, dist: number) => void): void {
    const cx = Math.floor((x - this.origin[0]) / this.cellSize);
    const cy = Math.floor((y - this.origin[1]) / this.cellSize);
    const cz = Math.floor((z - this.origin[2]) / this.cellSize);
    const ring = Math.ceil(radius / this.cellSize);
    const r2 = radius * radius;
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dz = -ring; dz <= ring; dz++) {
          const ix = cx + dx, iy = cy + dy, iz = cz + dz;
          if (ix < 0 || iy < 0 || iz < 0 || ix >= this.dims[0] || iy >= this.dims[1] || iz >= this.dims[2]) continue;
          const arr = this.cells.get(this.cellKey(ix, iy, iz));
          if (!arr) continue;
          for (const pi of arr) {
            const ax = this.pos[pi * 3] - x;
            const ay = this.pos[pi * 3 + 1] - y;
            const az = this.pos[pi * 3 + 2] - z;
            const d2 = ax * ax + ay * ay + az * az;
            if (d2 <= r2) cb(pi, Math.sqrt(d2));
          }
        }
      }
    }
  }

  private pos!: Float32Array;
  attachPositions(pos: Float32Array): this {
    this.pos = pos;
    return this;
  }
}

export function computeBounds(positions: Float32Array): Box3 {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const n = positions.length / 3;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

/** 平均点距的快速估计：随机抽样取最近邻均值（确定性抽样，不用 Math.random） */
export function estimatePointSpacing(positions: Float32Array, bounds: Box3, samples = 4096): number {
  const n = positions.length / 3;
  if (n < 4) return 1;
  const cell = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 64;
  const grid = new UniformGrid(positions, bounds, cell).attachPositions(positions);
  const step = Math.max(1, Math.floor(n / samples));
  let sum = 0, count = 0;
  for (let i = 0; i < n; i += step) {
    // 找“第二近”（跳过自身）
    let best = Infinity, second = Infinity;
    grid.forEachNeighbor(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], cell * 2, (pi, d) => {
      if (pi === i) return;
      if (d < best) { second = best; best = d; } else if (d < second) second = d;
    });
    if (isFinite(second)) { sum += second; count++; }
  }
  return count ? sum / count : 1;
}
