import { useEffect, useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, StatGrid } from '../components/ui';
import { runCoarseRegistration, runFineRegistration, loadFullCloud } from '../services/registration-service';
import { demoLandmarks, STABLE_ANCHORS } from '../services/demo-service';
import { partitionMask } from '../math/distances';
import { partitionRepo } from '../db/repositories';
import { useShowEpoch } from '../state/use-viewer';
import { m4 } from '../math/vec-mat';
import type { IcpIterationStat, Registration } from '../types';

export function RegistrationPage() {
  const { currentCave, epochs, registrations, refresh } = useApp();
  const { attach } = useShowEpoch();
  const [srcId, setSrcId] = useState('');
  const [refId, setRefId] = useState('');
  const [threshold, setThreshold] = useState(20);
  const [maxIter, setMaxIter] = useState(30);
  const [stableParts, setStableParts] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<IcpIterationStat[]>([]);

  const src = epochs.find((e) => e.id === srcId);
  const ref = epochs.find((e) => e.id === refId);
  const [partList, setPartList] = useState<Awaited<ReturnType<typeof partitionRepo.byCave>>>([]);
  useEffect(() => {
    if (!currentCave) { setPartList([]); return; }
    void partitionRepo.byCave(currentCave.id).then(setPartList);
  }, [currentCave, registrations.length]);

  if (!currentCave || epochs.length < 2) {
    return <Empty text="需要至少两期点云。请先在洞窟页生成演示数据或导入点云。" />;
  }

  const effectiveSrc = src ?? epochs[1] ?? epochs[0];
  const effectiveRef = ref ?? epochs[0];

  const coarse = async () => {
    if (!effectiveSrc || !effectiveRef) return;
    // 演示数据：用已知错位自动生成同名标记点；真实流程由用户在两期点云上点选
    const misalign = inferMisalign(effectiveSrc.name);
    const pairs = demoLandmarks(STABLE_ANCHORS, misalign);
    setRunning(true);
    try {
      const reg = await runCoarseRegistration({
        caveId: currentCave.id,
        srcEpoch: effectiveSrc,
        refEpoch: effectiveRef,
        pairs,
      });
      await attach(effectiveSrc, reg.transform);
      await attach(effectiveRef, m4.identity());
      await refresh();
    } finally {
      setRunning(false);
    }
  };

  const fine = async () => {
    if (!effectiveSrc || !effectiveRef) return;
    const coarseReg = registrations
      .filter((r) => r.srcEpochId === effectiveSrc.id && r.refEpochId === effectiveRef.id && r.kind === 'coarse-landmark')
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!coarseReg) { alert('请先执行标记点粗配准'); return; }
    setRunning(true);
    setHistory([]);
    try {
      // 稳定区掩码
      let mask: Uint8Array | null = null;
      let stableIds: string[] = [];
      if (stableParts.size > 0) {
        const cloud = await loadFullCloud(effectiveSrc);
        mask = new Uint8Array(cloud.positions.length / 3);
        const chosen = partList.filter((p) => stableParts.has(p.id));
        stableIds = chosen.map((p) => p.id);
        for (const p of chosen) {
          const m = partitionMask(cloud.positions, p);
          for (let i = 0; i < mask.length; i++) if (m[i]) mask[i] = 1;
        }
      }
      const reg = await runFineRegistration({
        caveId: currentCave.id,
        srcEpoch: effectiveSrc,
        refEpoch: effectiveRef,
        coarse: coarseReg,
        maxIterations: maxIter,
        distanceThresholdMm: threshold,
        stableMask: mask,
        stablePartitionIds: stableIds,
        onProgress: (_r, stat) => setHistory((h) => [...h, stat]),
      });
      setHistory(reg.history);
      await attach(effectiveSrc, reg.transform);
      await refresh();
    } finally {
      setRunning(false);
    }
  };

  const regsForPair = registrations
    .filter((r) => r.srcEpochId === effectiveSrc?.id && r.refEpochId === effectiveRef?.id)
    .sort((a, b) => b.createdAt - a.createdAt);

  return (
    <div className="page">
      <Card title="配准流程（标记点粗配准 → point-to-plane ICP 精配准）">
        <div className="form-grid">
          <Field label="源期次（被对齐）">
            <select value={effectiveSrc.id} onChange={(e) => setSrcId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="参考期次（基准）">
            <select value={effectiveRef.id} onChange={(e) => setRefId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label={`ICP 距离阈值 ${threshold}mm`}>
            <input type="range" min={5} max={50} value={threshold} onChange={(e) => setThreshold(+e.target.value)} />
          </Field>
          <Field label={`最大迭代 ${maxIter}`}>
            <input type="range" min={10} max={60} value={maxIter} onChange={(e) => setMaxIter(+e.target.value)} />
          </Field>
        </div>
        <div className="row-actions">
          <Button variant="primary" disabled={running} onClick={coarse}>① 标记点粗配准（7 个稳定锚点）</Button>
          <Button variant="primary" disabled={running} onClick={fine}>② ICP 精配准</Button>
        </div>
        <p className="hint">
          演示数据按已知扫描错位自动生成同名标记点；实际项目中在两期点云上人工点选 3 个以上同名特征即可。
        </p>
      </Card>

      <Card title="稳定区域（仅这些分区参与 ICP，规避剥落变化区）">
        {partList.length === 0 && <Empty text="当前洞窟还没有部位分区，可在差异分析页创建" />}
        <div className="chip-row">
          {partList.map((p) => (
            <label key={p.id} className={`chip ${stableParts.has(p.id) ? 'chip-on' : ''}`}>
              <input
                type="checkbox"
                checked={stableParts.has(p.id)}
                onChange={() => {
                  const next = new Set(stableParts);
                  if (next.has(p.id)) next.delete(p.id); else next.add(p.id);
                  setStableParts(next);
                }}
              />
              <span style={{ color: p.color }}>●</span> {p.name}
            </label>
          ))}
        </div>
      </Card>

      <Card title="配准结果与残差">
        {regsForPair.length === 0 && <Empty text="尚未运行配准" />}
        {regsForPair[0] && <RegistrationStats reg={regsForPair[0]} />}
        {history.length > 0 && <ConvergenceChart history={history} />}
        {regsForPair.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>类型</th><th>法向 RMS</th><th>欧氏 RMS</th><th>内点率</th><th>迭代</th><th>时间</th></tr></thead>
              <tbody>
                {regsForPair.map((r) => (
                  <tr key={r.id}>
                    <td>{r.kind === 'fine-icp' ? 'ICP 精配准' : '标记点粗配准'}</td>
                    <td className={r.rmsResidualMm < 1 ? 'num ok' : 'num warn'}>{r.rmsResidualMm.toFixed(3)} mm</td>
                    <td className="num">{r.euclideanRmsMm.toFixed(2)} mm</td>
                    <td className="num">{(r.inlierRatio * 100).toFixed(1)}%</td>
                    <td className="num">{r.iterations}</td>
                    <td>{new Date(r.createdAt).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function RegistrationStats({ reg }: { reg: Registration }) {
  const ok = reg.rmsResidualMm < 1;
  return (
    <StatGrid
      items={[
        { label: '法向残差 RMS（主指标）', value: `${reg.rmsResidualMm.toFixed(3)} mm`, tone: ok ? 'ok' : 'warn' },
        { label: '1mm 精度目标', value: ok ? '达标 ✓' : '未达标', tone: ok ? 'ok' : 'bad' },
        { label: '欧氏残差 RMS', value: `${reg.euclideanRmsMm.toFixed(2)} mm` },
        { label: '最大法向残差', value: `${reg.maxResidualMm.toFixed(2)} mm` },
      ]}
    />
  );
}

function ConvergenceChart({ history }: { history: IcpIterationStat[] }) {
  const max = Math.max(...history.map((h) => h.rmse), 1);
  return (
    <div className="chart">
      <div className="chart-title">ICP 收敛曲线（点到面 RMSE，mm）</div>
      <div className="bars">
        {history.map((h) => (
          <div key={h.iteration} className="bar-col" title={`迭代 ${h.iteration}: ${h.rmse.toFixed(3)}mm`}>
            <div className="bar" style={{ height: `${(h.rmse / max) * 100}%` }} />
            <span className="bar-x">{h.iteration}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 演示数据错位参数（与 demo-service 一致，按名称推断） */
function inferMisalign(name: string) {
  if (name.includes('二期') || name === '二期扫描') {
    return { rotDeg: [1.2, -1.5, 0.9] as [number, number, number], translation: [12, -9, 8] as [number, number, number] };
  }
  if (name.includes('三期') || name === '三期扫描') {
    return { rotDeg: [-1.0, 1.4, -1.1] as [number, number, number], translation: [-10, 11, -7] as [number, number, number] };
  }
  return null;
}
