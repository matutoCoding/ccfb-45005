import type { Mat4, Vec3 } from '../types';
import type { OrbitCamera } from '../math/camera';

export interface ClipPlane {
  normal: Vec3;
  d: number;
}

export interface RenderParams {
  camera: OrbitCamera;
  colorMode: number;
  rampMin: number;
  rampMax: number;
  pointSize: number;
  solidColor: [number, number, number, number];
  clipPlanes: ClipPlane[];
  background: [number, number, number, number];
}

/** 一个可绘制点云对象（数据已在 GPU 缓冲） */
export interface GpuCloud {
  id: string;
  pointCount: number;
  /** 每实例模型矩阵（配准变换） */
  model: Mat4;
  setScalar(values: Float32Array | null): Promise<void>;
  dispose(): void;
}

export interface PointCloudRenderer {
  readonly kind: 'webgpu' | 'webgl2';
  resize(w: number, h: number, dpr: number): void;
  uploadCloud(id: string, data: {
    positions: Float32Array;
    normals: Float32Array;
    colors: Uint8Array | null;
  }): Promise<GpuCloud>;
  removeCloud(id: string): void;
  getCloud(id: string): GpuCloud | undefined;
  render(params: RenderParams): void;
  /** 上一帧 GPU 耗时（毫秒）与实际绘制点数 */
  lastFrameStats(): { gpuMs: number; drawnPoints: number; fps: number };
  dispose(): void;
}
