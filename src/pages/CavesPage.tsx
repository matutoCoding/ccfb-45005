import { useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field, Progress } from '../components/ui';
import { caveRepo } from '../db/repositories';
import { deleteCaveCascade } from '../db/repositories';
import { generateDemoDataset, type DemoProgress } from '../services/demo-service';
import { storageUsage } from '../db/db';

export function CavesPage() {
  const { caves, refresh, setCurrentCave, currentCave } = useApp();
  const [form, setForm] = useState({ name: '', location: '', azimuth: 180, lat: 40, lon: 95 });
  const [demo, setDemo] = useState<DemoProgress | null>(null);
  const [points, setPoints] = useState(120000);
  const [usage, setUsage] = useState(0);

  const create = async () => {
    if (!form.name.trim()) return;
    await caveRepo.create(form.name.trim(), form.location, form.azimuth, form.lat, form.lon);
    setForm({ name: '', location: '', azimuth: 180, lat: 40, lon: 95 });
    await refresh();
  };

  const genDemo = async () => {
    await generateDemoDataset(points, (p) => setDemo(p));
    setDemo(null);
    await refresh();
    setUsage((await storageUsage()).usage);
  };

  const remove = async (id: string) => {
    if (!confirm('删除洞窟将级联删除其全部期次、配准、标注与点云分块，确认？')) return;
    await deleteCaveCascade(id);
    await refresh();
  };

  return (
    <div className="page">
      <Card title="洞窟档案">
        {caves.length === 0 && <Empty text="还没有洞窟。可新建档案，或一键生成演示坐佛数据集。" />}
        <div className="cave-list">
          {caves.map((c) => (
            <div
              key={c.id}
              className={`cave-item ${currentCave?.id === c.id ? 'selected' : ''}`}
              onClick={() => setCurrentCave(c.id)}
            >
              <div>
                <div className="cave-name">{c.name}</div>
                <div className="cave-meta">
                  {c.location} · 朝向 {c.orientationAzimuth}° · {c.latitude.toFixed(2)}°, {c.longitude.toFixed(2)}°
                </div>
                {c.note && <div className="cave-note">{c.note}</div>}
              </div>
              <Button variant="danger" onClick={(e) => { e.stopPropagation(); void remove(c.id); }}>
                删除
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <Card title="新建洞窟">
        <div className="form-grid">
          <Field label="名称">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：第 220 窟" />
          </Field>
          <Field label="位置">
            <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
          </Field>
          <Field label="洞口朝向（度，正北 0）">
            <input type="number" value={form.azimuth} onChange={(e) => setForm({ ...form, azimuth: +e.target.value })} />
          </Field>
          <Field label="纬度">
            <input type="number" step="0.0001" value={form.lat} onChange={(e) => setForm({ ...form, lat: +e.target.value })} />
          </Field>
          <Field label="经度">
            <input type="number" step="0.0001" value={form.lon} onChange={(e) => setForm({ ...form, lon: +e.target.value })} />
          </Field>
        </div>
        <Button variant="primary" onClick={create}>创建洞窟</Button>
      </Card>

      <Card title="演示数据（程序化坐佛 · 三期 · 人为剥落）">
        <p className="hint">
          生成一尊约 1.2m 坐佛的三期点云：二期起 3 处剥落、三期扩至 6 处，并对后两期施加已知扫描错位用于考核配准精度。
        </p>
        <Field label={`每期点数：${points.toLocaleString()}`}>
          <input type="range" min={20000} max={500000} step={20000} value={points}
            onChange={(e) => setPoints(+e.target.value)} />
        </Field>
        {demo ? (
          <div>
            <Progress ratio={demo.ratio} label={`${demo.stage} ${demo.detail ?? ''}`} />
          </div>
        ) : (
          <Button variant="primary" onClick={genDemo}>一键生成演示数据集</Button>
        )}
        {usage > 0 && <div className="hint">IndexedDB 占用 {(usage / 1048576).toFixed(1)} MB</div>}
      </Card>
    </div>
  );
}
