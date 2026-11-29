import { viewerStore } from './viewer-store';
import { LodManager } from '../gpu/lod-manager';
import type { Epoch, Mat4 } from '../types';

/** 让某期点云进入查看器（构建 LOD 并注册），返回 LOD 管理器 */
export function useShowEpoch() {
  const attach = async (epoch: Epoch, model?: Mat4): Promise<LodManager | null> => {
    const renderer = viewerStore.renderer;
    const cam = viewerStore.camera;
    if (!renderer || !cam) return null;
    let lod = viewerStore.lodByEpoch.get(epoch.id);
    if (!lod) {
      lod = new LodManager(epoch, renderer, model ?? viewerStore.getModel(epoch.id));
      await lod.init();
      viewerStore.registerLod(epoch.id, lod);
    }
    if (model) viewerStore.setModel(epoch.id, model);
    const sel = lod.select(cam, 16 / 9, viewerStore.errorPx, viewerStore.pointBudget);
    await lod.sync(sel);
    return lod;
  };
  const detach = (epochId: string) => viewerStore.removeLod(epochId);
  return { attach, detach };
}
