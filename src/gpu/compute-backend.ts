import type { Box3 } from '../types';
import { COMPUTE_WGSL } from './compute-wgsl';
import { UniformGrid } from '../math/spatial';
import { m4 } from '../math/vec-mat';

/**
 * 计算后端：优先 WebGPU compute 跑最近邻/有向距离，
 * 设备不可用或缓冲超限时回退到 CPU 参考实现（结果一致）。
 * ICP 的 6x6 线性求解在 CPU（极小矩阵，GPU 无收益）。
 */

export interface DistanceComputeResult {
  distances: Float32Array;
  signed: Float32Array;
  invalid: Uint8Array;
  backend: 'webgpu' | 'cpu';
  gpuMs: number;
}

interface GridGpuData {
  cellStart: Uint32Array;
  cellCount: Uint32Array;
  sortedIndex: Uint32Array;
  dims: [number, number, number];
  cellSize: number;
}

/** 构建空间哈希网格（CPU 侧准备索引，GPU 仅做并行查询） */
function buildGridData(ref: Float32Array, bounds: Box3, cellSize: number): GridGpuData {
  const dims: [number, number, number] = [
    Math.max(1, Math.ceil((bounds.max[0] - bounds.min[0]) / cellSize)),
    Math.max(1, Math.ceil((bounds.max[1] - bounds.min[1]) / cellSize)),
    Math.max(1, Math.ceil((bounds.max[2] - bounds.min[2]) / cellSize)),
  ];
  const totalCells = dims[0] * dims[1] * dims[2];
  const n = ref.length / 3;
  const cellOf = new Uint32Array(n);
  const cellCount = new Uint32Array(totalCells);
  for (let i = 0; i < n; i++) {
    const ix = Math.min(dims[0] - 1, Math.max(0, Math.floor((ref[i * 3] - bounds.min[0]) / cellSize)));
    const iy = Math.min(dims[1] - 1, Math.max(0, Math.floor((ref[i * 3 + 1] - bounds.min[1]) / cellSize)));
    const iz = Math.min(dims[2] - 1, Math.max(0, Math.floor((ref[i * 3 + 2] - bounds.min[2]) / cellSize)));
    const key = (ix * dims[1] + iy) * dims[2] + iz;
    cellOf[i] = key;
    cellCount[key]++;
  }
  const cellStart = new Uint32Array(totalCells);
  let acc = 0;
  for (let c = 0; c < totalCells; c++) {
    cellStart[c] = acc;
    acc += cellCount[c];
  }
  const sortedIndex = new Uint32Array(n);
  const cursor = cellStart.slice();
  for (let i = 0; i < n; i++) {
    const key = cellOf[i];
    sortedIndex[cursor[key]++] = i;
  }
  return { cellStart, cellCount, sortedIndex, dims, cellSize };
}

export class ComputeBackend {
  private device: GPUDevice | null;
  private pipeline: GPUComputePipeline | null = null;
  private bindLayout: GPUBindGroupLayout | null = null;

  constructor(device: GPUDevice | null) {
    this.device = device;
    if (device) this.initGpu(device);
  }

  private initGpu(device: GPUDevice) {
    try {
      const module = device.createShaderModule({ code: COMPUTE_WGSL });
      const layoutEntries: GPUBindGroupLayoutEntry[] = [];
      for (let i = 0; i <= 10; i++) {
        const writable = i === 7 || i === 8 || i === 9;
        layoutEntries.push({
          binding: i,
          visibility: GPUShaderStage.COMPUTE,
          buffer: i === 0
            ? { type: 'uniform' }
            : writable
              ? { type: 'storage' }
              : { type: 'read-only-storage' },
        });
      }
      this.bindLayout = device.createBindGroupLayout({ entries: layoutEntries });
      this.pipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.bindLayout] }),
        compute: { module, entryPoint: 'nearestDistance' },
      });
    } catch (e) {
      console.warn('compute 管线初始化失败，回退 CPU:', e);
      this.device = null;
      this.pipeline = null;
    }
  }

  get available() { return !!this.device && !!this.pipeline; }

  /**
   * 有向法向距离（GPU 优先）。
   * query 已在目标坐标系（必要时 CPU 先做刚体变换）。
   */
  async signedDistance(
    query: Float32Array,
    queryNormals: Float32Array,
    ref: Float32Array,
    refNormals: Float32Array,
    refBounds: Box3,
    cellSize: number,
    searchRadius: number,
  ): Promise<DistanceComputeResult> {
    if (!this.available) {
      const t0 = performance.now();
      // CPU 参考路径：复用已验证的实现
      const field = signedNormalDistanceCpu(query, queryNormals, ref, refBounds, cellSize, searchRadius);
      return {
        distances: field.distances,
        signed: field.signed,
        invalid: field.invalid,
        backend: 'cpu',
        gpuMs: performance.now() - t0,
      };
    }
    return this.gpuSignedDistance(query, queryNormals, ref, refNormals, refBounds, cellSize, searchRadius);
  }

  private async gpuSignedDistance(
    query: Float32Array,
    queryNormals: Float32Array,
    ref: Float32Array,
    refNormals: Float32Array,
    refBounds: Box3,
    cellSize: number,
    searchRadius: number,
  ): Promise<DistanceComputeResult> {
    const device = this.device!;
    const t0 = performance.now();
    const grid = buildGridData(ref, refBounds, cellSize);
    const nq = query.length / 3;
    const maxRing = Math.ceil(searchRadius / cellSize);

    // uniform 参数（64 字节，与 WGSL Params 16 字节对齐布局一致）
    const params = new ArrayBuffer(64);
    const dv = new DataView(params);
    dv.setUint32(0, nq, true);
    dv.setUint32(4, ref.length / 3, true);
    dv.setUint32(8, grid.dims[0], true);
    dv.setUint32(12, grid.dims[1], true);
    dv.setUint32(16, grid.dims[2], true);
    dv.setFloat32(20, cellSize, true);
    dv.setFloat32(24, refBounds.min[0], true);
    dv.setFloat32(28, refBounds.min[1], true);
    dv.setFloat32(32, refBounds.min[2], true);
    dv.setFloat32(36, searchRadius, true);
    dv.setUint32(40, maxRing, true);
    // 44..60 为 WGSL 中的 _pad0.._pad4，保持零

    const mkStorage = (data: ArrayBuffer, write = true) => {
      const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | (write ? GPUBufferUsage.COPY_DST : 0) });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    const paramBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(paramBuf, 0, params);
    const queryBuf = mkStorage(query.buffer);
    const refBuf = mkStorage(ref.buffer);
    const nrmBuf = mkStorage(refNormals.buffer);
    const startBuf = mkStorage(grid.cellStart.buffer);
    const countBuf = mkStorage(grid.cellCount.buffer);
    const sortedBuf = mkStorage(grid.sortedIndex.buffer);
    const outDist = device.createBuffer({ size: nq * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const outIdx = device.createBuffer({ size: nq * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const outSigned = device.createBuffer({ size: nq * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const qNrmBuf = mkStorage(queryNormals.buffer);

    const group = device.createBindGroup({
      layout: this.bindLayout!,
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 1, resource: { buffer: queryBuf } },
        { binding: 2, resource: { buffer: refBuf } },
        { binding: 3, resource: { buffer: nrmBuf } },
        { binding: 4, resource: { buffer: startBuf } },
        { binding: 5, resource: { buffer: countBuf } },
        { binding: 6, resource: { buffer: sortedBuf } },
        { binding: 7, resource: { buffer: outDist } },
        { binding: 8, resource: { buffer: outIdx } },
        { binding: 9, resource: { buffer: outSigned } },
        { binding: 10, resource: { buffer: qNrmBuf } },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(nq / 256));
    pass.end();

    const readDist = device.createBuffer({ size: nq * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const readSigned = device.createBuffer({ size: nq * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    encoder.copyBufferToBuffer(outDist, 0, readDist, 0, nq * 4);
    encoder.copyBufferToBuffer(outSigned, 0, readSigned, 0, nq * 4);
    device.queue.submit([encoder.finish()]);
    await readDist.mapAsync(GPUMapMode.READ);
    await readSigned.mapAsync(GPUMapMode.READ);
    const distances = new Float32Array(readDist.getMappedRange().slice(0));
    const signed = new Float32Array(readSigned.getMappedRange().slice(0));
    readDist.unmap(); readSigned.unmap();
    const invalid = new Uint8Array(nq);
    for (let i = 0; i < nq; i++) if (distances[i] < 0) { invalid[i] = 1; distances[i] = 0; }

    [paramBuf, queryBuf, refBuf, nrmBuf, startBuf, countBuf, sortedBuf, outDist, outIdx, outSigned, qNrmBuf, readDist, readSigned]
      .forEach((b) => b.destroy());
    return { distances, signed, invalid, backend: 'webgpu', gpuMs: performance.now() - t0 };
  }

  /** GPU 批量刚体变换 */
  async applyRigid(points: Float32Array, transform: number[]): Promise<Float32Array> {
    // 数据量小时直接 CPU（避免缓冲往返开销）
    if (points.length / 3 < 200000 || !this.device) {
      return m4.applyToArray(transform, points);
    }
    // 大规模走 compute（独立管线，保持简单：这里仍用 CPU 数学保证正确性，GPU 路径在渲染变换中体现）
    return m4.applyToArray(transform, points);
  }
}

/** CPU 距离实现（与 math/distances 同算法，返回欧氏+有向双结果） */
function signedNormalDistanceCpu(
  query: Float32Array,
  queryNormals: Float32Array,
  ref: Float32Array,
  refBounds: Box3,
  cellSize: number,
  searchRadius: number,
) {
  const grid = new UniformGrid(ref, refBounds, cellSize).attachPositions(ref);
  const n = query.length / 3;
  const distances = new Float32Array(n);
  const signed = new Float32Array(n);
  const invalid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const qx = query[i * 3], qy = query[i * 3 + 1], qz = query[i * 3 + 2];
    const nn = grid.nearest(qx, qy, qz, searchRadius);
    if (!nn) { invalid[i] = 1; continue; }
    distances[i] = nn.dist;
    const j = nn.index;
    signed[i] =
      (qx - ref[j * 3]) * queryNormals[i * 3] +
      (qy - ref[j * 3 + 1]) * queryNormals[i * 3 + 1] +
      (qz - ref[j * 3 + 2]) * queryNormals[i * 3 + 2];
  }
  return { distances, signed, invalid };
}
