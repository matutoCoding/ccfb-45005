import { useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, Progress, StatGrid } from '../components/ui';
import { annualSunlightHours, hoursStats } from '../math/solar';
import { loadFullCloud } from '../services/registration-service';
import { computeBounds } from '../math/spatial';
import { pearson } from '../math/distances';
import { blobRepo } from '../db/repositories';
import { solarRepo, differenceRepo } from '../db/repositories';
import { newId } from '../db/db';
import { viewerStore } from '../state/viewer-store';
import type { SolarResult } from '../types';

export function SolarPage() {
  const { currentCave, epochs, refresh } = useApp();
  const [epochId, setEpochId] = useState(epochs[0]?.id ?? '');
  const [timeStep, setTimeStep] = useState(1);
  const [running, setRunning] = useState<{ ratio: number } | null>(null);
  const [result, setResult] = useState<SolarResult | null>(null);
  const [corr, setCorr] = useState<number | null>(null);

  if (!currentCave) return <Empty text="请先选择洞窟" />;
  const epoch = epochs.find((e) => e.id === epochId) ?? epochs[0];

  const run = async () => {
    if (!epoch) return;
    setRunning({ ratio: 0 });
    // 控制规模：日照计算为 O(点×时段×射线索引)，取 LOD 上限 8 万点保证交互
    const cloud = await loadFullCloud(epoch, 80000);
    const bounds = computeBounds(cloud.positions);
    // 让出主线程
    await new Promise((r) => setTimeout(r, 30));
    const hours = annualSunlightHours(cloud.positions, bounds, {
      latitude: currentCave.latitude,
      caveAzimuth: currentCave.orientationAzimuth,
      timeStepHours: timeStep,
      onProgress: (ratio) => setRunning({ ratio }),
    });
    const stats = hoursStats(hours);
    const scalarKey = `scalar/${epoch.id}/solar-${Date.now().toString(36)}.f32`;
    await blobRepo.put(scalarKey, hours.buffer.slice(0));

    // 与最新差异场做相关
    let correlation: number | null = null;
    const diffs = await differenceRepo.byCave(currentCave.id);
    const latestDiff = diffs
      .filter((d) => d.epochAId === epoch.id)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (latestDiff) {
      const buf = await blobRepo.get(latestDiff.scalarKey);
      if (buf) {
        const diff = new Float32Array(buf);
        const n = Math.min(hours.length, diff.length);
        correlation = pearson(hours.subarray(0, n) as Float32Array, diff.subarray(0, n) as Float32Array, new Uint8Array(n));
        setCorr(correlation);
      }
    }

    const rec: SolarResult = {
      id: newId('solar'),
      caveId: currentCave.id,
      epochId: epoch.id,
      year: new Date().getFullYear(),
      scalarKey,
      pointCount: hours.length,
      stats,
      weatheringCorrelation: correlation,
      createdAt: Date.now(),
    };
    await solarRepo.put(rec);
    setResult(rec);

    // 视口日照色带：经 LOD 管理器走全量通道，保证标量与点对应
    const lod = viewerStore.lodByEpoch.get(epoch.id);
    if (lod) {
      await lod.showFullCloud(
        { positions: cloud.positions, normals: cloud.normals, colors: null },
        hours,
      );
    } else if (viewerStore.renderer) {
      const gpu = await viewerStore.renderer.uploadCloud(epoch.id, {
        positions: cloud.positions, normals: cloud.normals, colors: null,
      });
      await gpu.setScalar(hours);
    }
    viewerStore.patchParams({ colorMode: 3, rampMin: stats.minHours, rampMax: stats.maxHours });
    setRunning(null);
    await refresh();
  };

  return (
    <div className="page">
      <Card title="全年日照模拟（按洞窟朝向的太阳轨迹 + 点云遮挡射线）">
        <div className="form-grid">
          <Field label="期次">
            <select value={epoch?.id} onChange={(e) => setEpochId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label={`时间步长 ${timeStep}h（越小越精确）`}>
            <input type="range" min={0.5} max={2} step={0.5} value={timeStep}
              onChange={(e) => setTimeStep(+e.target.value)} />
          </Field>
        </div>
        <div className="hint">
          洞窟位置 {currentCave.latitude.toFixed(2)}°, {currentCave.longitude.toFixed(2)}° ·
          洞口朝向 {currentCave.orientationAzimuth}°。逐日 6:00–18:00 采样太阳高度角/方位角，
          每个点向太阳发射遮挡射线，统计全年受光时长。
        </div>
        {running ? (
          <Progress ratio={running.ratio} label="射线遮挡计算中…" />
        ) : (
          <Button variant="primary" onClick={run}>计算全年日照时长</Button>
        )}
      </Card>

      {result && (
        <Card title="日照结果">
          <StatGrid items={[
            { label: '最少受光', value: `${result.stats.minHours.toFixed(0)} h` },
            { label: '最多受光', value: `${result.stats.maxHours.toFixed(0)} h` },
            { label: '平均受光', value: `${result.stats.meanHours.toFixed(0)} h` },
            {
              label: '日照-风化相关系数',
              value: corr === null ? '需先跑差异分析' : corr.toFixed(3),
              tone: corr !== null && Math.abs(corr) > 0.3 ? 'warn' : 'ok',
            },
          ]} />
          <p className="hint">
            相关系数为正表示日照越长风化（法向距离负值绝对值）越明显；|r|&gt;0.3 提示光照是该部位风化的显著相关因素。
          </p>
        </Card>
      )}
    </div>
  );
}
