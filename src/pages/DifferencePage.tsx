import { useMemo, useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, StatGrid, formatMm, formatVolume } from '../components/ui';
import { runDifference, runPartitionStats, type PartitionStatRow } from '../services/difference-service';
import { latestRegistration, loadFullCloud } from '../services/registration-service';
import { partitionRepo } from '../db/repositories';
import { newId } from '../db/db';
import { viewerStore } from '../state/viewer-store';
import { useShowEpoch } from '../state/use-viewer';
import { blobRepo } from '../db/repositories';
import type { DifferenceResult, Partition } from '../types';

const PART_LABEL: Record<Partition['bodyPart'], string> = {
  head: '头', hand: '手', robe: '衣纹', pedestal: '台座', halo: '背光', custom: '自定义',
};

export function DifferencePage() {
  const { currentCave, epochs, differences, partitions, refresh } = useApp();
  const { attach } = useShowEpoch();
  const [aId, setAId] = useState('');
  const [bId, setBId] = useState('');
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<PartitionStatRow[] | null>(null);
  const [polarity, setPolarity] = useState<'all' | 'erosion' | 'deposition'>('all');
  const [rampScale, setRampScale] = useState(1);

  const epochA = epochs.find((e) => e.id === aId) ?? epochs[epochs.length - 1];
  const epochB = epochs.find((e) => e.id === bId) ?? epochs[0];
  const latest = differences
    .filter((d) => d.epochAId === epochA?.id && d.epochBId === epochB?.id)
    .sort((x, y) => y.createdAt - x.createdAt)[0];

  const newPartition = async (bodyPart: Partition['bodyPart']) => {
    if (!currentCave) return;
    const name = prompt(`输入${PART_LABEL[bodyPart]}分区名称`, `${PART_LABEL[bodyPart]}分区`);
    if (!name) return;
    const radius = Number(prompt('球半径（mm）', '120')) || 120;
    const centerStr = prompt('球心 x,y,z（mm，佛像坐标）', '0,800,0');
    const center = centerStr!.split(',').map(Number) as [number, number, number];
    await partitionRepo.put({
      id: newId('part'), caveId: currentCave.id, name, bodyPart,
      shape: { kind: 'sphere', center, radius },
      color: '#81b29a', createdAt: Date.now(),
    });
    await refresh();
  };

  const run = async () => {
    if (!currentCave || !epochA || !epochB) return;
    const reg = await latestRegistration(epochA.id, epochB.id);
    if (!reg) { alert('两期之间尚无配准，请先到「配准」页完成粗配准+精配准'); return; }
    setRunning(true);
    try {
      const diff = await runDifference({
        caveId: currentCave.id, epochA, epochB, registration: reg,
      });
      await attach(epochB);
      await attach(epochA, reg.transform);
      await applyRamp(diff);
      await refresh();
    } finally {
      setRunning(false);
    }
  };

  const applyRamp = async (diff: DifferenceResult) => {
    const buf = await blobRepo.get(diff.scalarKey);
    if (!buf) return;
    const values = new Float32Array(buf);
    const lod = viewerStore.lodByEpoch.get(epochA!.id);
    if (lod) {
      // 全量云 + 全量标量一一对应，绕过 LOD 几何直接着色
      const full = await loadFullCloud(epochA!);
      await lod.showFullCloud(
        { positions: full.positions, normals: full.normals, colors: null },
        values,
      );
    }
    const bound = Math.max(Math.abs(diff.quantiles.p5), Math.abs(diff.quantiles.p95), 1) * rampScale;
    viewerStore.patchParams({ colorMode: 2, rampMin: -bound, rampMax: bound });
  };

  const stats = async () => {
    if (!epochA || !latest) return;
    setRows(await runPartitionStats(epochA, latest));
  };

  const togglePolarity = (p: typeof polarity) => {
    setPolarity(p);
    if (!latest) return;
    const bound = Math.max(Math.abs(latest.quantiles.p5), Math.abs(latest.quantiles.p95), 1) * rampScale;
    if (p === 'all') viewerStore.patchParams({ rampMin: -bound, rampMax: bound });
    if (p === 'erosion') viewerStore.patchParams({ rampMin: -bound, rampMax: 0 });
    if (p === 'deposition') viewerStore.patchParams({ rampMin: 0, rampMax: bound });
  };

  const histMax = useMemo(() => latest ? Math.max(...latest.histogram.counts) : 0, [latest]);

  if (!currentCave || epochs.length < 2) return <Empty text="需要至少两期点云" />;

  return (
    <div className="page">
      <Card title="法向距离差异分析（负=剥落/侵蚀，正=堆积）">
        <div className="form-grid">
          <Field label="后期 A（被风化）">
            <select value={epochA?.id} onChange={(e) => setAId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="前期 B（基准）">
            <select value={epochB?.id} onChange={(e) => setBId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label={`色带量程系数 ${rampScale.toFixed(1)}×`}>
            <input type="range" min={0.5} max={3} step={0.1} value={rampScale}
              onChange={(e) => { setRampScale(+e.target.value); if (latest) void applyRamp(latest); }} />
          </Field>
        </div>
        <div className="row-actions">
          <Button variant="primary" disabled={running} onClick={run}>计算差异场</Button>
          <Button onClick={() => latest && applyRamp(latest)}>应用色带</Button>
          <Button onClick={() => viewerStore.patchParams({ colorMode: 0 })}>恢复原色</Button>
        </div>
        <div className="chip-row">
          {(['all', 'erosion', 'deposition'] as const).map((p) => (
            <button key={p} className={`chip ${polarity === p ? 'chip-on' : ''}`} onClick={() => togglePolarity(p)}>
              {p === 'all' ? '全部' : p === 'erosion' ? '仅剥落（蓝）' : '仅堆积（红）'}
            </button>
          ))}
        </div>
      </Card>

      {latest && (
        <>
          <Card title="全场统计">
            <StatGrid items={[
              { label: '最小（最深剥落）', value: formatMm(latest.minMm), tone: 'bad' },
              { label: '最大（堆积）', value: formatMm(latest.maxMm), tone: 'warn' },
              { label: '平均绝对距离', value: formatMm(latest.meanAbsMm) },
              { label: 'RMS', value: formatMm(latest.rmsMm) },
              { label: '剥落体积', value: formatVolume(latest.erosionVolumeMm3), tone: 'bad' },
              { label: '堆积体积', value: formatVolume(latest.depositionVolumeMm3), tone: 'warn' },
            ]} />
            <div className="chart">
              <div className="chart-title">差异分布直方图（mm）</div>
              <div className="hist">
                {latest.histogram.counts.map((c, i) => {
                  const start = latest.histogram.binStart + i * latest.histogram.binWidth;
                  return (
                    <div key={i} className="hist-col" title={`${start.toFixed(1)}mm: ${c} 点`}>
                      <div className={start < 0 ? 'hist-bar erosion' : 'hist-bar deposition'}
                        style={{ height: `${(c / histMax) * 100}%` }} />
                    </div>
                  );
                })}
              </div>
            </div>
          </Card>

          <Card title="部位分区与体积损失">
            <div className="row-actions">
              {(['head', 'hand', 'robe', 'pedestal', 'custom'] as const).map((bp) => (
                <Button key={bp} onClick={() => void newPartition(bp)}>+ {PART_LABEL[bp]}分区</Button>
              ))}
              <Button variant="primary" onClick={stats}>计算分区统计</Button>
            </div>
            <div className="chip-row">
              {partitions.map((p) => (
                <span key={p.id} className="chip"><span style={{ color: p.color }}>●</span> {p.name}</span>
              ))}
            </div>
            {rows && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>分区</th><th>点数</th><th>平均|d|</th><th>RMS</th><th>体积损失</th><th>体积增加</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.partition.id}>
                        <td>{r.partition.name}</td>
                        <td className="num">{r.count.toLocaleString()}</td>
                        <td className="num">{formatMm(r.meanAbsMm)}</td>
                        <td className="num">{formatMm(r.rmsMm)}</td>
                        <td className="num bad">{formatVolume(r.lossMm3)}</td>
                        <td className="num warn">{formatVolume(r.gainMm3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
