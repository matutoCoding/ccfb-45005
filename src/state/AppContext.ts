import { createContext, useContext } from 'react';
import type { Cave, DifferenceResult, Epoch, Partition, Registration } from '../types';
import type { PointCloudRenderer } from '../gpu/renderer-types';
import type { GpuCaps } from '../gpu/caps';

/** 全局应用状态（通过 Context 下发，避免层层 props） */
export interface AppState {
  gpuCaps: GpuCaps | null;
  renderer: PointCloudRenderer | null;
  caves: Cave[];
  currentCave: Cave | null;
  epochs: Epoch[];
  registrations: Registration[];
  differences: DifferenceResult[];
  partitions: Partition[];
  refresh: () => Promise<void>;
  setCurrentCave: (id: string) => void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext 未提供');
  return ctx;
}
