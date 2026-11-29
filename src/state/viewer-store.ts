import type { Mat4 } from '../types';
import type { PointCloudRenderer, RenderParams, ClipPlane } from '../gpu/renderer-types';
import type { OrbitCamera } from '../math/camera';
import { LodManager } from '../gpu/lod-manager';
import type { Epoch } from '../types';
import { m4 } from '../math/vec-mat';

type Listener = () => void;

/**
 * 单例查看器状态：渲染器、各期 LOD 管理器、相机、渲染参数。
 * 采用极简订阅 store，React 用 useSyncExternalStore 接入。
 */
class ViewerStore {
  renderer: PointCloudRenderer | null = null;
  camera: OrbitCamera | null = null;
  lodByEpoch = new Map<string, LodManager>();
  /** 各期显示模型（配准后的 src→ref 变换） */
  models = new Map<string, Mat4>();
  params: Omit<RenderParams, 'camera'> = {
    colorMode: 0,
    rampMin: -10,
    rampMax: 10,
    pointSize: 2,
    solidColor: [0.62, 0.58, 0.5, 1],
    clipPlanes: [],
    background: [0.07, 0.08, 0.1, 1],
  };
  pointBudget = 3_000_000;
  errorPx = 6;
  private listeners = new Set<Listener>();

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): number => this.version;
  private version = 0;
  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  setRenderer(r: PointCloudRenderer, cam: OrbitCamera) {
    this.renderer = r;
    this.camera = cam;
    this.emit();
  }

  registerLod(epochId: string, lod: LodManager) {
    this.lodByEpoch.set(epochId, lod);
    this.emit();
  }
  removeLod(epochId: string) {
    this.lodByEpoch.get(epochId)?.dispose();
    this.lodByEpoch.delete(epochId);
    this.models.delete(epochId);
    this.emit();
  }
  clearAllLod() {
    for (const lod of this.lodByEpoch.values()) lod.dispose();
    this.lodByEpoch.clear();
    this.models.clear();
    this.emit();
  }

  setModel(epochId: string, model: Mat4) {
    this.models.set(epochId, model);
    this.lodByEpoch.get(epochId)?.setModel(model);
    this.emit();
  }
  getModel(epochId: string): Mat4 {
    return this.models.get(epochId) ?? m4.identity();
  }

  patchParams(patch: Partial<Omit<RenderParams, 'camera'>>) {
    this.params = { ...this.params, ...patch };
    this.emit();
  }
  setClipPlanes(planes: ClipPlane[]) {
    this.params.clipPlanes = planes;
    this.emit();
  }
  setBudget(budget: number, errorPx: number) {
    this.pointBudget = budget;
    this.errorPx = errorPx;
    this.emit();
  }
}

export const viewerStore = new ViewerStore();
export type { Epoch };
