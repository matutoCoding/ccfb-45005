import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { detectGpu, type GpuCaps } from './gpu/caps';
import { WebGpuRenderer } from './gpu/webgpu-renderer';
import { WebGl2Renderer } from './gpu/webgl2-renderer';
import type { PointCloudRenderer } from './gpu/renderer-types';
import { AppContext, type AppState } from './state/AppContext';
import { viewerStore } from './state/viewer-store';
import { createCamera } from './math/camera';
import {
  caveRepo, epochRepo, registrationRepo, differenceRepo, partitionRepo,
} from './db/repositories';
import type { Cave, DifferenceResult, Epoch, Partition, Registration } from './types';
import { Nav } from './components/Nav';
import { MainViewer } from './components/MainViewer';
import { routes } from './routes';

export default function App() {
  const [gpuCaps, setGpuCaps] = useState<GpuCaps | null>(null);
  const [renderer, setRenderer] = useState<PointCloudRenderer | null>(null);
  const [route, setRoute] = useState(location.hash.slice(1) || '/caves');
  const [caves, setCaves] = useState<Cave[]>([]);
  const [currentCave, setCurrentCaveState] = useState<Cave | null>(null);
  const [epochs, setEpochs] = useState<Epoch[]>([]);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [differences, setDifferences] = useState<DifferenceResult[]>([]);
  const [partitions, setPartitions] = useState<Partition[]>([]);

  useEffect(() => {
    const onHash = () => setRoute(location.hash.slice(1) || '/caves');
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // GPU 初始化（StrictMode 双调用下通过缓存守卫，只建一次渲染器）
  useEffect(() => {
    let cancelled = false;
    if (viewerStore.renderer) {
      setGpuCaps(gpuCaps);
      setRenderer(viewerStore.renderer);
      return;
    }
    detectGpu().then((caps) => {
      if (cancelled || viewerStore.renderer) return;
      setGpuCaps(caps);
      const canvas = document.getElementById('main-canvas') as HTMLCanvasElement | null;
      if (!canvas) { console.error('主 canvas 未就绪'); return; }
      try {
        const r: PointCloudRenderer = caps.webgpu && caps.device
          ? new WebGpuRenderer(canvas, caps.device)
          : new WebGl2Renderer(canvas);
        const cam = createCamera({ min: [-600, 0, -400], max: [600, 1300, 400] }, 16 / 9);
        viewerStore.setRenderer(r, cam);
        setRenderer(r);
      } catch (e) {
        console.error('渲染器初始化失败', e);
      }
    });
    return () => { cancelled = true; };
  }, []);

  const refresh = async () => {
    const [c, ep, rg, df, pt] = await Promise.all([
      caveRepo.all(),
      currentCave ? epochRepo.byCave(currentCave.id) : Promise.resolve([]),
      currentCave ? registrationRepo.byCave(currentCave.id) : Promise.resolve([]),
      currentCave ? differenceRepo.byCave(currentCave.id) : Promise.resolve([]),
      currentCave ? partitionRepo.byCave(currentCave.id) : Promise.resolve([]),
    ]);
    setCaves(c.sort((a, b) => b.createdAt - a.createdAt));
    setEpochs(ep);
    setRegistrations(rg);
    setDifferences(df);
    setPartitions(pt);
  };

  useEffect(() => { void refresh(); /* eslint-disable-next-line */ }, [currentCave?.id]);

  const setCurrentCave = (id: string) => {
    const cave = caves.find((c) => c.id === id) ?? null;
    viewerStore.clearAllLod();
    setCurrentCaveState(cave);
  };

  useSyncExternalStore(viewerStore.subscribe, viewerStore.getSnapshot);

  const ctx: AppState = useMemo(() => ({
    gpuCaps, renderer, caves, currentCave, epochs,
    registrations, differences, partitions,
    refresh, setCurrentCave,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [gpuCaps, renderer, caves, currentCave, epochs, registrations, differences, partitions]);

  const Page = routes.find((r) => route.startsWith(r.path))?.component ?? routes[0].component;

  return (
    <AppContext.Provider value={ctx}>
      <div className="app-shell">
        <Nav route={route} gpuInfo={gpuCaps?.info ?? '初始化中…'} />
        <main className="app-main">
          <div className="viewer-pane">
            <MainViewer />
            <GpuBadge caps={gpuCaps} />
          </div>
          <div className="page-pane">
            <Page />
          </div>
        </main>
      </div>
    </AppContext.Provider>
  );
}

function GpuBadge({ caps }: { caps: GpuCaps | null }) {
  if (!caps) return <div className="gpu-badge">GPU 探测中…</div>;
  return (
    <div className={`gpu-badge ${caps.webgpu ? 'gpu-ok' : 'gpu-fallback'}`}>
      {caps.webgpu ? '🟢 WebGPU' : '🟡 WebGL2 后备'} · {caps.info}
    </div>
  );
}
