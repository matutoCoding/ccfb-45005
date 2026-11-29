import { useEffect, useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, formatMm, formatVolume, StatGrid } from '../components/ui';
import { reportRepo, mediaRepo } from '../db/repositories';
import { newId } from '../db/db';
import type { DifferenceResult, ReportRecord } from '../types';

export function ReportPage() {
  const { currentCave, differences, epochs, registrations, refresh } = useApp();
  const [title, setTitle] = useState('石窟造像风化比对报告');
  const [note, setNote] = useState('');
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [snapshot, setSnapshot] = useState<{ key: string; url: string } | null>(null);

  useEffect(() => {
    if (currentCave) void reportRepo.byCave(currentCave.id).then(setReports);
  }, [currentCave?.id]);

  if (!currentCave) return <Empty text="请先选择洞窟" />;

  const takeSnapshot = async () => {
    const canvas = document.getElementById('main-canvas') as HTMLCanvasElement;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const key = `media/snapshot/${newId('shot')}.png`;
    await mediaRepo.put(key, 'image/png', await blob.arrayBuffer());
    setSnapshot({ key, url: URL.createObjectURL(blob) });
  };

  const saveReport = async () => {
    const rec: ReportRecord = {
      id: newId('rpt'),
      caveId: currentCave.id,
      title,
      periodText: epochs.map((e) => e.name).join(' → '),
      differenceIds: differences.map((d) => d.id),
      partitionStats: [],
      snapshotKey: snapshot?.key ?? null,
      note,
      createdAt: Date.now(),
    };
    await reportRepo.put(rec);
    setReports(await reportRepo.byCave(currentCave.id));
    await refresh();
  };

  const exportHtml = () => {
    const html = buildReportHtml(currentCave.name, epochs, differences, registrations, snapshot?.url ?? null, note);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title}.html`;
    a.click();
  };

  // 多期趋势：按差异记录时间排序的 RMS / 剥落体积
  const trend = [...differences].sort((a, b) => a.createdAt - b.createdAt);

  return (
    <div className="page">
      <Card title="报告生成">
        <Field label="报告标题">
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="结论备注">
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="总体风化评价、保护建议…" />
        </Field>
        <div className="row-actions">
          <Button variant="primary" onClick={takeSnapshot}>📷 截取当前视口</Button>
          <Button variant="primary" onClick={saveReport}>保存报告到 IndexedDB</Button>
          <Button onClick={exportHtml}>导出 HTML 报告</Button>
        </div>
        {snapshot && (
          <div className="snapshot-preview">
            <img src={snapshot.url} alt="视口截图" />
          </div>
        )}
      </Card>

      <Card title="多期风化趋势">
        {trend.length === 0 && <Empty text="运行差异分析后自动生成趋势" />}
        {trend.length > 0 && <TrendChart diffs={trend} />}
      </Card>

      <Card title="差异统计汇总">
        {differences.length === 0 && <Empty text="暂无差异记录" />}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>对比</th><th>RMS</th><th>平均|d|</th><th>最深剥落</th><th>剥落体积</th><th>堆积体积</th></tr></thead>
            <tbody>
              {trend.map((d) => {
                const ea = epochs.find((e) => e.id === d.epochAId)?.name ?? '?';
                const eb = epochs.find((e) => e.id === d.epochBId)?.name ?? '?';
                return (
                  <tr key={d.id}>
                    <td>{ea} vs {eb}</td>
                    <td className="num">{formatMm(d.rmsMm)}</td>
                    <td className="num">{formatMm(d.meanAbsMm)}</td>
                    <td className="num bad">{formatMm(d.minMm)}</td>
                    <td className="num bad">{formatVolume(d.erosionVolumeMm3)}</td>
                    <td className="num warn">{formatVolume(d.depositionVolumeMm3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {registrations[0] && (
          <StatGrid items={[
            { label: '配准次数', value: String(registrations.length) },
            { label: '最佳法向 RMS', value: formatMm(Math.min(...registrations.map((r) => r.rmsResidualMm))), tone: 'ok' },
            { label: '1mm 精度', value: registrations.some((r) => r.rmsResidualMm < 1) ? '达标 ✓' : '未达标' },
          ]} />
        )}
      </Card>

      <Card title={`历史报告（${reports.length}）`}>
        {reports.map((r) => (
          <div key={r.id} className="report-item">
            <div>
              <strong>{r.title}</strong>
              <div className="cave-meta">{r.periodText} · {new Date(r.createdAt).toLocaleString()}</div>
            </div>
            <Button variant="danger" onClick={async () => { await reportRepo.remove(r.id); setReports(await reportRepo.byCave(currentCave.id)); }}>
              删除
            </Button>
          </div>
        ))}
      </Card>
    </div>
  );
}

function TrendChart({ diffs }: { diffs: DifferenceResult[] }) {
  const W = 560, H = 240, pad = 40;
  const rms = diffs.map((d) => d.rmsMm);
  const vols = diffs.map((d) => d.erosionVolumeMm3);
  const maxRms = Math.max(...rms, 1);
  const maxVol = Math.max(...vols, 1);
  const x = (i: number) => pad + (i / Math.max(1, diffs.length - 1)) * (W - 2 * pad);
  const yR = (v: number) => H - pad - (v / maxRms) * (H - 2 * pad);
  const path = (vals: number[], yFn: (v: number) => number) =>
    vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${yFn(v).toFixed(1)}`).join(' ');  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="trend-svg">
      <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="#444" />
      <line x1={pad} y1={pad} x2={pad} y2={H - pad} stroke="#444" />
      <path d={path(rms, yR)} fill="none" stroke="#ff6b6b" strokeWidth={2} />
      {rms.map((v, i) => <circle key={`r${i}`} cx={x(i)} cy={yR(v)} r={3.5} fill="#ff6b6b" />)}
      <path d={path(vols, (v) => H - pad - (v / maxVol) * (H - 2 * pad))} fill="none" stroke="#4ea8de" strokeWidth={2} strokeDasharray="5 4" />
      <text x={pad} y={pad - 8} fill="#ff6b6b" fontSize="12">RMS (mm)</text>
      <text x={W - pad - 110} y={pad - 8} fill="#4ea8de" fontSize="12">剥落体积 (mm³)</text>
      {diffs.map((_d, i) => (
        <text key={i} x={x(i)} y={H - pad + 16} fontSize="10" fill="#888" textAnchor="middle">第{i + 1}期对比</text>
      ))}
    </svg>
  );
}

function buildReportHtml(
  caveName: string,
  epochs: { name: string; scannedAt: number; pointCount: number }[],
  diffs: DifferenceResult[],
  regs: { rmsResidualMm: number; kind: string }[],
  snapshotUrl: string | null,
  note: string,
): string {
  const rows = diffs.map((d) => `
    <tr><td>${d.minMm.toFixed(2)}</td><td>${d.maxMm.toFixed(2)}</td>
    <td>${d.rmsMm.toFixed(2)}</td><td>${d.erosionVolumeMm3.toFixed(0)}</td>
    <td>${d.depositionVolumeMm3.toFixed(0)}</td></tr>`).join('');
  const bestReg = regs.length ? Math.min(...regs.map((r) => r.rmsResidualMm)).toFixed(3) : '—';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${caveName} 风化比对报告</title>
<style>body{font-family:"Microsoft YaHei",sans-serif;max-width:900px;margin:30px auto;color:#222}
table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #bbb;padding:6px 10px;text-align:right}
th{background:#f0f0f0}img{max-width:100%;border:1px solid #ccc}.ok{color:#1a7f37;font-weight:bold}</style></head><body>
<h1>${caveName} · 石窟造像风化比对报告</h1>
<p>生成时间：${new Date().toLocaleString()}</p>
<h2>一、扫描期次</h2><ul>${epochs.map((e) => `<li>${e.name}：${new Date(e.scannedAt).toLocaleDateString()}，${e.pointCount.toLocaleString()} 点</li>`).join('')}</ul>
<h2>二、配准精度</h2><p>最佳法向残差 RMS：<span class="ok">${bestReg} mm</span>（目标 &lt; 1mm）</p>
<h2>三、差异统计</h2>
<table><thead><tr><th>最深剥落(mm)</th><th>最大堆积(mm)</th><th>RMS(mm)</th><th>剥落体积(mm³)</th><th>堆积体积(mm³)</th></tr></thead><tbody>${rows}</tbody></table>
${snapshotUrl ? `<h2>四、视口截图</h2><img src="${snapshotUrl}" alt="snapshot"/>` : ''}
<h2>${snapshotUrl ? '五' : '四'}、结论与建议</h2><p>${note || '（无）'}</p>
<hr><p style="color:#888;font-size:12px">由石窟造像风化比对系统（WebGPU + TypeScript）生成</p></body></html>`;
}
