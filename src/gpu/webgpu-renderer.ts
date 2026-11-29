import type { Mat4 } from '../types';
import { POINT_CLOUD_WGSL } from './shaders';
import type { ClipPlane, GpuCloud, PointCloudRenderer, RenderParams } from './renderer-types';
import { viewProj } from '../math/camera';

/**
 * WebGPU 点云渲染器。
 * 绑定组 0：全局 uniform（viewProj/色带/剖面）；绑定组 1：每云 model 矩阵。
 * 顶点缓冲 position/normal/color/scalar，超 maxBufferSize 自动分片。
 */

// 与 WGSL Uniforms 显式对齐布局一致：viewProj(16) + 标量(8) + solid(4) + clip(16) + 对齐填充
const UNIFORM_FLOATS = 56;
const UNIFORM_SIZE = UNIFORM_FLOATS * 4;

interface ChunkBuffers {
  position: GPUBuffer;
  normal: GPUBuffer;
  color: GPUBuffer;
  scalar: GPUBuffer;
  count: number;
}

interface CloudImpl extends GpuCloud {
  chunks: ChunkBuffers[];
  modelBuffer: GPUBuffer;
  bindGroup1: GPUBindGroup;
}

export class WebGpuRenderer implements PointCloudRenderer {
  readonly kind = 'webgpu' as const;
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private pipeline: GPURenderPipeline;
  private clouds = new Map<string, CloudImpl>();
  private uniformBuffer: GPUBuffer;
  private bindGroup0: GPUBindGroup;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private frameTimes: number[] = [];
  private lastDrawn = 0;
  private lastGpuMs = 0;

  constructor(canvas: HTMLCanvasElement, device: GPUDevice) {
    this.device = device;
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('无法获取 WebGPU canvas context');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.uniformBuffer = device.createBuffer({ size: UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const module = device.createShaderModule({ code: POINT_CLOUD_WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x3' }] },
          { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32' }] },
        ],
      },
      fragment: {
        module, entryPoint: 'fsMain',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'point-list' },
    });
    this.bindGroup0 = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
  }

  resize(w: number, h: number, dpr: number) {
    this.width = Math.max(1, Math.floor(w * dpr));
    this.height = Math.max(1, Math.floor(h * dpr));
    this.dpr = dpr;
    const canvas = this.context.canvas;
    if (canvas.width !== this.width || canvas.height !== this.height) {
      canvas.width = this.width;
      canvas.height = this.height;
    }
  }

  private vertexBuffer(data: ArrayBuffer): GPUBuffer {
    const buf = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data);
    return buf;
  }

  async uploadCloud(id: string, data: {
    positions: Float32Array;
    normals: Float32Array;
    colors: Uint8Array | null;
  }): Promise<GpuCloud> {
    this.removeCloud(id);
    const n = data.positions.length / 3;
    const colF = new Float32Array(n * 3);
    if (data.colors) {
      for (let i = 0; i < n * 3; i++) colF[i] = data.colors[i] / 255;
    } else {
      colF.fill(0.62);
    }
    const maxVerts = Math.max(1, Math.floor(this.device.limits.maxBufferSize / 12) - 4);
    const chunkCount = Math.ceil(n / maxVerts);
    const chunks: ChunkBuffers[] = [];
    for (let c = 0; c < chunkCount; c++) {
      const start = c * maxVerts;
      const cnt = Math.min(maxVerts, n - start);
      const scalar = new Float32Array(cnt);
      chunks.push({
        position: this.vertexBuffer(data.positions.slice(start, start + cnt).buffer),
        normal: this.vertexBuffer(data.normals.slice(start, start + cnt).buffer),
        color: this.vertexBuffer(colF.slice(start, start + cnt).buffer),
        scalar: this.vertexBuffer(scalar.buffer),
        count: cnt,
      });
    }
    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const modelBuffer = this.device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(modelBuffer, 0, identity.buffer);
    const bindGroup1 = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: modelBuffer } }],
    });

    const renderer = this;
    const impl: CloudImpl = {
      id,
      pointCount: n,
      model: Array.from(identity),
      chunks,
      modelBuffer,
      bindGroup1,
      async setScalar(values: Float32Array | null) {
        const v = values ?? new Float32Array(n);
        if (v.length !== n) throw new Error(`标量场长度不匹配：期望 ${n}，实际 ${v.length}`);
        for (let c = 0; c < chunks.length; c++) {
          const start = c * maxVerts;
          const cnt = chunks[c].count;
          renderer.device.queue.writeBuffer(chunks[c].scalar, 0, v.slice(start, start + cnt).buffer);
        }
      },
      dispose() { renderer.removeCloud(id); },
    };
    this.clouds.set(id, impl);
    return impl;
  }

  /** 更新某云的配准模型矩阵（列主序 16 元素） */
  setCloudModel(id: string, model: Mat4) {
    const c = this.clouds.get(id);
    if (!c) return;
    c.model = model.slice();
    this.device.queue.writeBuffer(c.modelBuffer, 0, new Float32Array(model).buffer);
  }

  removeCloud(id: string) {
    const c = this.clouds.get(id);
    if (!c) return;
    c.chunks.forEach((ch) => { ch.position.destroy(); ch.normal.destroy(); ch.color.destroy(); ch.scalar.destroy(); });
    c.modelBuffer.destroy();
    this.clouds.delete(id);
  }

  getCloud(id: string) { return this.clouds.get(id); }

  private writeUniforms(params: RenderParams) {
    const aspect = this.width / Math.max(1, this.height);
    const vp = viewProj(params.camera, aspect);
    const data = new Float32Array(UNIFORM_FLOATS);
    data.set(vp, 0);                 // 0..15 viewProj
    data[16] = params.rampMin;       // 64B
    data[17] = params.rampMax;
    data[18] = params.pointSize * this.dpr;
    data[19] = params.colorMode;
    data[20] = params.clipPlanes.length;
    data[21] = 0; data[22] = 0; data[23] = 0; // _pad0/1/2
    data.set(params.solidColor, 24); // offset 96B = float 24
    params.clipPlanes.slice(0, 4).forEach((pl: ClipPlane, i) => {
      data.set([pl.normal[0], pl.normal[1], pl.normal[2], pl.d], 28 + i * 4); // offset 112B
    });
    this.device.queue.writeBuffer(this.uniformBuffer, 0, data.buffer);
  }

  private beginPass(bg: [number, number, number, number], encoder: GPUCommandEncoder): GPURenderPassEncoder {
    return encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: bg[0], g: bg[1], b: bg[2], a: bg[3] },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
  }

  render(params: RenderParams) {
    const t0 = performance.now();
    this.writeUniforms(params);
    const encoder = this.device.createCommandEncoder();
    if (this.clouds.size === 0) {
      this.beginPass(params.background, encoder).end();
      this.device.queue.submit([encoder.finish()]);
      return;
    }
    const pass = this.beginPass(params.background, encoder);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup0);
    let drawn = 0;
    for (const cloud of this.clouds.values()) {
      pass.setBindGroup(1, cloud.bindGroup1);
      for (const ch of cloud.chunks) {
        pass.setVertexBuffer(0, ch.position);
        pass.setVertexBuffer(1, ch.normal);
        pass.setVertexBuffer(2, ch.color);
        pass.setVertexBuffer(3, ch.scalar);
        pass.draw(ch.count);
        drawn += ch.count;
      }
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.lastDrawn = drawn;
    const dt = performance.now() - t0;
    this.lastGpuMs = dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
  }

  lastFrameStats() {
    const avg = this.frameTimes.length ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length : 0;
    return { gpuMs: this.lastGpuMs, drawnPoints: this.lastDrawn, fps: avg > 0 ? 1000 / avg : 0 };
  }

  dispose() {
    for (const id of [...this.clouds.keys()]) this.removeCloud(id);
    this.uniformBuffer.destroy();
  }

  get gpuDevice() { return this.device; }
}
