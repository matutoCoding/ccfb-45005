/**
 * GPU 能力探测。WebGPU 不可用时回退 WebGL2 渲染（计算仍走 CPU 参考实现）。
 */
export interface GpuCaps {
  webgpu: boolean;
  adapter: GPUAdapter | null;
  device: GPUDevice | null;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  maxComputeWorkgroups: [number, number, number];
  renderer: 'webgpu' | 'webgl2' | 'none';
  info: string;
}

let cached: GpuCaps | null = null;

export async function detectGpu(): Promise<GpuCaps> {
  if (cached) return cached;
  const nav = navigator as Navigator & { gpu?: GPU };
  if (nav.gpu?.requestAdapter) {
    try {
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        const device = await adapter.requestDevice();
        const limits = adapter.limits;
        cached = {
          webgpu: true,
          adapter,
          device,
          maxBufferSize: limits.maxBufferSize,
          maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
          maxComputeWorkgroups: [
            limits.maxComputeWorkgroupsPerDimension,
            limits.maxComputeWorkgroupsPerDimension,
            limits.maxComputeWorkgroupsPerDimension,
          ],
          renderer: 'webgpu',
          info: `WebGPU · ${adapter.info?.vendor ?? '未知厂商'} · ${adapter.info?.architecture ?? ''}`,
        };
        device.lost.then((info) => {
          console.warn('WebGPU device lost:', info.message);
          cached = null;
        });
        return cached;
      }
    } catch (e) {
      console.warn('WebGPU 初始化失败，回退 WebGL2:', e);
    }
  }
  cached = {
    webgpu: false,
    adapter: null,
    device: null,
    maxBufferSize: 0,
    maxStorageBufferBindingSize: 0,
    maxComputeWorkgroups: [0, 0, 0],
    renderer: 'webgl2',
    info: 'WebGL2 后备（计算在 CPU 执行）',
  };
  return cached;
}

export function getCachedGpu(): GpuCaps | null {
  return cached;
}
