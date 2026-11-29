import { useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field } from '../components/ui';
import { loadFullCloud } from '../services/registration-service';
import { latestRegistration } from '../services/registration-service';
import { profileRepo } from '../db/repositories';
import { newId } from '../db/db';
import { viewerStore } from '../state/viewer-store';
import { m4, v3 } from '../math/vec-mat';
import type { ProfileSection, Vec3 } from '../types';

interface ContourPoint {
  u: number;
  v: number;
  epoch: string;
}

export function ProfilePage() {
  const { currentCave, epochs } = useApp();
  const [aId, setAId] = useState(epochs[epochs.length - 1]?.id ?? '');
  const [bId, setBId] = useState(epochs[0]?.id ?? '');
  const [normal, setNormal] = useState<Vec3>([1, 0, 0]);
  const [offset, setOffset] = useState(0);
  const [band, setBand] = useState(8);
  const [contours, setContours] = useState<{ a: ContourPoint[]; b: ContourPoint[]; basis: { u: Vec3; v: Vec3; origin: Vec3 } } | null>(null);
  const [sections, setSections] = useState<ProfileSection[]>([]);

  if (!currentCave || epochs.length < 2) return <Empty text="需要至少两期点云" />;
  const epochA = epochs.find((e) => e.id === aId)!;
  const epochB = epochs.find((e) => e.id === bId)!;

  const cut = async () => {
    const reg = await latestRegistration(epochA.id, epochB.id);
    const [cloudA, cloudB] = await Promise.all([loadFullCloud(epochA, 200000), loadFullCloud(epochB, 200000)]);
    const n = v3.normalize(normal);
    // 平面经过佛像中心 + 沿法向偏移
    const center: Vec3 = [0, 600, 0];
    const planePoint = v3.add(center, v3.scale(n, offset));
    const d = -v3.dot(n, planePoint);

    // 平面二维基
    const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = v3.normalize(v3.cross(helper, n));
    const v = v3.cross(n, u);

    const slice = (pos: Float32Array, transform: number[] | null): ContourPoint[] => {
      const out: ContourPoint[] = [];
      const count = pos.length / 3;
      for (let i = 0; i < count; i++) {
        const raw: Vec3 = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        const p = transform ? m4.transformPoint(transform, raw) : raw;
        const dist = v3.dot(n, p) + d;
        if (Math.abs(dist) <= band) {
          const rel = v3.sub(p, planePoint);
          out.push({ u: v3.dot(rel, u), v: v3.dot(rel, v), epoch: '' });
        }
      }
      return out;
    };

    const ptsA = slice(cloudA.positions, reg?.transform ?? null);
    const ptsB = slice(cloudB.positions, null);
    setContours({ a: ptsA, b: ptsB, basis: { u, v, origin: planePoint } });

    // 视口裁剪（保留平面一侧）
    viewerStore.setClipPlanes([{ normal: n, d }]);

    const section: ProfileSection = {
      id: newId('prof'),
      caveId: currentCave.id,
      name: `剖面 ${sections.length + 1}`,
      normal: n, d, bandWidthMm: band * 2,
      createdAt: Date.now(),
    };
    await profileRepo.put(section);
    setSections([...sections, section]);
  };

  const clearClip = () => viewerStore.setClipPlanes([]);

  return (
    <div className="page">
      <Card title="任意剖面（两期轮廓线对比）">
        <div className="form-grid">
          <Field label="后期">
            <select value={aId} onChange={(e) => setAId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="前期">
            <select value={bId} onChange={(e) => setBId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="剖切方向">
            <select onChange={(e) => setNormal(e.target.value.split(',').map(Number) as Vec3)}
              value={normal.join(',')}>
              <option value="1,0,0">矢状（沿 X 法向，纵切）</option>
              <option value="0,0,1">冠状（沿 Z 法向，前后切）</option>
              <option value="0,1,0">水平（沿 Y 法向，横切）</option>
            </select>
          </Field>
          <Field label={`平面偏移 ${offset} mm`}>
            <input type="range" min={-300} max={300} value={offset} onChange={(e) => setOffset(+e.target.value)} />
          </Field>
          <Field label={`剖切带宽 ±${band} mm`}>
            <input type="range" min={2} max={30} value={band} onChange={(e) => setBand(+e.target.value)} />
          </Field>
        </div>
        <div className="row-actions">
          <Button variant="primary" onClick={cut}>生成剖面轮廓</Button>
          <Button onClick={clearClip}>清除视口裁剪</Button>
        </div>
      </Card>

      {contours && <ContourSvg a={contours.a} b={contours.b} nameA={epochA.name} nameB={epochB.name} />}
    </div>
  );
}

function ContourSvg({ a, b, nameA, nameB }: { a: ContourPoint[]; b: ContourPoint[]; nameA: string; nameB: string }) {
  const all = [...a, ...b];
  if (all.length < 4) return <Card title="轮廓线"><Empty text="带宽内点太少，加宽剖切带宽" /></Card>;
  const us = all.map((p) => p.u), vs = all.map((p) => p.v);
  const minU = Math.min(...us), maxU = Math.max(...us);
  const minV = Math.min(...vs), maxV = Math.max(...vs);
  const W = 520, H = 420, pad = 30;
  const sx = (u: number) => pad + ((u - minU) / (maxU - minU || 1)) * (W - 2 * pad);
  const sy = (v: number) => H - pad - ((v - minV) / (maxV - minV || 1)) * (H - 2 * pad);

  return (
    <Card title={`轮廓线对比（${a.length.toLocaleString()} / ${b.length.toLocaleString()} 点）`}>
      <div className="legend">
        <span className="legend-item"><i className="dot dot-a" />{nameA}（后期）</span>
        <span className="legend-item"><i className="dot dot-b" />{nameB}（前期）</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="contour-svg">
        {b.map((p, i) => <circle key={`b${i}`} cx={sx(p.u)} cy={sy(p.v)} r={1.1} fill="#4ea8de" opacity={0.5} />)}
        {a.map((p, i) => <circle key={`a${i}`} cx={sx(p.u)} cy={sy(p.v)} r={1.1} fill="#ff6b6b" opacity={0.5} />)}
      </svg>
      <p className="hint">两期轮廓线的法向错位即局部风化量；红、蓝点分离越明显，该截面变化越大。</p>
    </Card>
  );
}
