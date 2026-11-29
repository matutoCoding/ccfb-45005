import { useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, Progress, StatGrid } from '../components/ui';
import { ingestFile } from '../services/point-cloud-service';
import { epochRepo, blobRepo, octreeRepo } from '../db/repositories';
import { getDB } from '../db/db';
import { useShowEpoch } from '../state/use-viewer';
import { viewerStore } from '../state/viewer-store';
import { COLOR_MODES } from '../gpu/shaders';
import type { Epoch } from '../types';

export function EpochsPage() {
  const { currentCave, epochs, refresh } = useApp();
  const { attach, detach } = useShowEpoch();
  const [busy, setBusy] = useState<{ stage: string; ratio: number } | null>(null);
  const [visible, setVisible] = useState<Set<string>>(new Set());
  const [colorMode, setColorMode] = useState(0);
  const [pointSize, setPointSize] = useState(2);

  if (!currentCave) return <Empty text="请先在「洞窟」页选择或创建一个洞窟" />;

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      setBusy({ stage: `导入 ${file.name}`, ratio: 0 });
      try {
        await ingestFile(file, {
          caveId: currentCave.id,
          name: file.name.replace(/\.(ply|las)$/i, ''),
          scannedAt: Date.now(),
          onProgress: (stage, ratio) => setBusy({ stage: `${file.name} · ${stage}`, ratio }),
        });
      } catch (e) {
        alert(`导入失败：${(e as Error).message}`);
      }
    }
    setBusy(null);
    await refresh();
  };

  const toggle = async (ep: Epoch) => {
    if (visible.has(ep.id)) {
      detach(ep.id);
      const next = new Set(visible); next.delete(ep.id); setVisible(next);
    } else {
      await attach(ep);
      setVisible(new Set([ep.id]));
    }
  };

  const remove = async (ep: Epoch) => {
    if (!confirm(`删除期次「${ep.name}」及其分块数据？`)) return;
    detach(ep.id);
    await blobRepo.deleteByPrefix(`chunk/${ep.id}/`);
    await blobRepo.deleteByPrefix(`scalar/${ep.id}/`);
    const nodes = await octreeRepo.byEpoch(ep.id);
    const db = await getDB();
    for (const n of nodes) await db.delete('octreeNodes', n.id);
    await epochRepo.remove(ep.id);
    await refresh();
  };

  return (
    <div className="page">
      <Card title={`扫描期次 · ${currentCave.name}`}>
        <StatGrid items={[
          { label: '期次数', value: String(epochs.length) },
          { label: '总点数', value: epochs.reduce((s, e) => s + e.pointCount, 0).toLocaleString() },
          { label: '八叉树深度', value: epochs[0] ? String(epochs[0].octreeDepth) : '—' },
        ]} />
      </Card>

      <Card title="导入点云（PLY / LAS，千万级自动八叉树分块 + LOD）">
        <input type="file" accept=".ply,.las" multiple onChange={(e) => void onFiles(e.target.files)} />
        {busy && <Progress ratio={busy.ratio} label={busy.stage} />}
        <p className="hint">导入流水线：解析 → 法向估计（PCA）→ 八叉树体素分块 → 分块 Blob 写入 IndexedDB。</p>
      </Card>

      <Card title="显示设置">
        <div className="form-grid">
          <Field label="颜色模式">
            <select value={colorMode} onChange={(e) => { setColorMode(+e.target.value); viewerStore.patchParams({ colorMode: +e.target.value }); }}>
              {COLOR_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label={`点尺寸 ${pointSize.toFixed(1)}px`}>
            <input type="range" min={1} max={8} step={0.5} value={pointSize}
              onChange={(e) => { setPointSize(+e.target.value); viewerStore.patchParams({ pointSize: +e.target.value }); }} />
          </Field>
          <Field label={`绘制预算 ${(viewerStore.pointBudget / 1e6).toFixed(1)}M 点`}>
            <input type="range" min={500000} max={8000000} step={500000}
              value={viewerStore.pointBudget}
              onChange={(e) => viewerStore.setBudget(+e.target.value, viewerStore.errorPx)} />
          </Field>
        </div>
      </Card>

      <Card title="期次列表">
        {epochs.length === 0 && <Empty text="暂无期次，可导入 PLY/LAS 或在洞窟页生成演示数据" />}
        <div className="epoch-list">
          {epochs.map((ep) => (
            <div key={ep.id} className="epoch-item">
              <div>
                <div className="epoch-name">
                  {ep.name}
                  <span className="tag">{ep.format}</span>
                  {visible.has(ep.id) && <span className="tag tag-ok">显示中</span>}
                </div>
                <div className="cave-meta">
                  {new Date(ep.scannedAt).toLocaleDateString()} · {ep.pointCount.toLocaleString()} 点 ·
                  构建 {ep.buildTimeMs.toFixed(0)}ms · {ep.lodLevels} 级 LOD
                </div>
                <div className="cave-meta">
                  包围盒 {ep.bounds.min.map((v) => v.toFixed(0)).join(', ')} → {ep.bounds.max.map((v) => v.toFixed(0)).join(', ')}
                </div>
              </div>
              <div className="row-actions">
                <Button variant={visible.has(ep.id) ? 'default' : 'primary'} onClick={() => void toggle(ep)}>
                  {visible.has(ep.id) ? '隐藏' : '查看'}
                </Button>
                <Button variant="danger" onClick={() => void remove(ep)}>删除</Button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
