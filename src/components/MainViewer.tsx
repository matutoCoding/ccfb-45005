import { useEffect, useRef, useSyncExternalStore } from 'react';
import { viewerStore } from '../state/viewer-store';
import { createOrbitControls } from '../math/camera';

/**
 * 主查看器：挂载在 App 左侧持久 canvas 上，
 * 负责轨道交互、RAF 渲染循环、LOD 选择与 FPS 统计。
 */
export function MainViewer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useSyncExternalStore(viewerStore.subscribe, viewerStore.getSnapshot);
  const fpsRef = useRef<HTMLDivElement>(null);
  const ptsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    let raf = 0;
    let disposed = false;

    const waitRenderer = window.setInterval(() => {
      if (disposed) { clearInterval(waitRenderer); return; }
      const renderer = viewerStore.renderer;
      const cam = viewerStore.camera;
      if (!renderer || !cam) return;
      clearInterval(waitRenderer);

      const controls = createOrbitControls(cam);
      const resize = () => {
        const rect = canvas.getBoundingClientRect();
        renderer.resize(rect.width, rect.height, Math.min(2, window.devicePixelRatio || 1));
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(canvas);

      const drag = { x: 0, y: 0, button: 0, active: false };
      const onDown = (e: PointerEvent) => {
        canvas.setPointerCapture(e.pointerId);
        drag.active = true; drag.x = e.clientX; drag.y = e.clientY; drag.button = e.button;
      };
      const onMove = (e: PointerEvent) => {
        if (!drag.active) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        if (drag.button === 2 || e.shiftKey) controls.pan(dx, dy);
        else controls.rotate(-dx * 0.006, -dy * 0.006);
      };
      const onUp = () => { drag.active = false; };
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        controls.zoom(e.deltaY > 0 ? 1.12 : 0.89);
      };
      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      let frames = 0;
      let fpsT0 = performance.now();
      let lodTick = 0;
      const loop = () => {
        renderer.render({ ...viewerStore.params, camera: cam });
        frames++;
        const now = performance.now();
        if (now - fpsT0 >= 500) {
          const s = renderer.lastFrameStats();
          if (fpsRef.current) fpsRef.current.textContent = `${Math.round((frames * 1000) / (now - fpsT0))} FPS`;
          if (ptsRef.current) ptsRef.current.textContent = `${s.drawnPoints.toLocaleString()} 点`;
          frames = 0; fpsT0 = now;
        }
        // LOD：每 20 帧重选一次，避免每帧遍历八叉树
        if (++lodTick % 20 === 0) {
          const rect = canvas.getBoundingClientRect();
          const aspect = rect.width / Math.max(1, rect.height);
          for (const lod of viewerStore.lodByEpoch.values()) {
            if (!lod.isReady) continue;
            const sel = lod.select(cam, aspect, viewerStore.errorPx, viewerStore.pointBudget);
            void lod.sync(sel);
          }
        }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);

      cleanup = () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('wheel', onWheel);
      };
    }, 60);

    let cleanup = () => {};
    return () => {
      disposed = true;
      clearInterval(waitRenderer);
      cleanup();
    };
  }, []);

  return (
    <>
      <canvas ref={canvasRef} id="main-canvas" className="main-canvas" />
      <div className="viewport-hud">
        <span ref={fpsRef} className="badge">— FPS</span>
        <span ref={ptsRef} className="badge">0 点</span>
      </div>
    </>
  );
}
