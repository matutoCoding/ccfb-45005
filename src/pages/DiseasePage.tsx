import { useEffect, useState } from 'react';
import { useApp } from '../state/AppContext';
import { Button, Card, Empty, Field } from '../components/ui';
import { diseaseRepo, mediaRepo } from '../db/repositories';
import { newId } from '../db/db';
import { DISEASE_LABEL, type DiseaseAnnotation, type DiseaseType } from '../types';

const TYPES: DiseaseType[] = ['flaking', 'efflorescence', 'crack', 'spalling', 'other'];

export function DiseasePage() {
  const { currentCave, epochs, refresh } = useApp();
  const [epochId, setEpochId] = useState(epochs[0]?.id ?? '');
  const [type, setType] = useState<DiseaseType>('flaking');
  const [severity, setSeverity] = useState<1 | 2 | 3>(2);
  const [note, setNote] = useState('');
  const [items, setItems] = useState<DiseaseAnnotation[]>([]);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);

  const load = async () => {
    if (!currentCave) return;
    setItems(await diseaseRepo.byCave(currentCave.id));
  };
  useEffect(() => { void load(); /* eslint-disable-next-line */ }, [currentCave?.id]);

  if (!currentCave) return <Empty text="请先选择洞窟" />;
  const targetEpoch = epochs.find((e) => e.id === epochId) ?? epochs[0];

  /** 范围：在佛像表面生成一个示意多边形（真实流程由视口点选拾取） */
  const makePolygon = (): [number, number, number][] => {
    const cx = (Math.random() - 0.5) * 200;
    const cy = 400 + Math.random() * 600;
    const cz = 150 + Math.random() * 60;
    const r = 40 + Math.random() * 50;
    return Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.7, cz] as [number, number, number];
    });
  };

  const save = async () => {
    if (!targetEpoch) { alert('请先选择期次'); return; }
    const ann: DiseaseAnnotation = {
      id: newId('dis'),
      caveId: currentCave.id,
      epochId: targetEpoch.id,
      type, severity,
      polygon: makePolygon(),
      photoKeys: [],
      note,
      createdAt: Date.now(),
    };
    await diseaseRepo.put(ann);
    setNote('');
    await refresh();
    void load();
  };

  const attachPhoto = async (ann: DiseaseAnnotation, file: File) => {
    const key = `media/${ann.id}/${Date.now().toString(36)}-${file.name}`;
    await mediaRepo.put(key, file.type, await file.arrayBuffer());
    await diseaseRepo.put({ ...ann, photoKeys: [...ann.photoKeys, key] });
    await refresh();
    void load();
  };

  const viewPhoto = async (key: string) => {
    const m = await mediaRepo.get(key);
    if (!m) return;
    const blob = new Blob([m.bytes], { type: m.type });
    setPhotoPreview(URL.createObjectURL(blob));
  };

  const remove = async (ann: DiseaseAnnotation) => {
    for (const k of ann.photoKeys) await mediaRepo.remove(k);
    await diseaseRepo.remove(ann.id);
    await refresh();
    void load();
  };

  return (
    <div className="page">
      <Card title="病害标注（起甲 / 酥碱 / 裂隙 / 剥落 / 其他）">
        <div className="form-grid">
          <Field label="所属期次">
            <select value={targetEpoch?.id} onChange={(e) => setEpochId(e.target.value)}>
              {epochs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="病害类型">
            <select value={type} onChange={(e) => setType(e.target.value as DiseaseType)}>
              {TYPES.map((t) => <option key={t} value={t}>{DISEASE_LABEL[t]}</option>)}
            </select>
          </Field>
          <Field label="严重度">
            <select value={severity} onChange={(e) => setSeverity(+e.target.value as 1 | 2 | 3)}>
              <option value={1}>轻度</option>
              <option value={2}>中度</option>
              <option value={3}>重度</option>
            </select>
          </Field>
        </div>
        <Field label="备注">
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="位置、现状描述…" />
        </Field>
        <Button variant="primary" onClick={save}>添加标注（在表面生成范围多边形）</Button>
        <p className="hint">范围以 6 点三维多边形存储；生产版本中通过视口点选拾取表面点构建，可挂接多张现场照片。</p>
      </Card>

      <Card title={`标注列表（${items.length}）`}>
        {items.length === 0 && <Empty text="暂无标注" />}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>类型</th><th>严重度</th><th>期次</th><th>备注</th><th>照片</th><th>操作</th></tr></thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td><span className={`disease-tag disease-${a.type}`}>{DISEASE_LABEL[a.type]}</span></td>
                  <td>{['', '轻度', '中度', '重度'][a.severity]}</td>
                  <td>{epochs.find((e) => e.id === a.epochId)?.name ?? '—'}</td>
                  <td className="note-cell">{a.note || '—'}</td>
                  <td>
                    {a.photoKeys.map((k) => (
                      <button key={k} className="link-btn" onClick={() => void viewPhoto(k)}>📷 查看</button>
                    ))}
                    <label className="link-btn">
                      + 挂照片
                      <input type="file" accept="image/*" hidden onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void attachPhoto(a, f);
                      }} />
                    </label>
                  </td>
                  <td><Button variant="danger" onClick={() => void remove(a)}>删除</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {photoPreview && (
        <div className="modal-mask" onClick={() => { URL.revokeObjectURL(photoPreview); setPhotoPreview(null); }}>
          <img src={photoPreview} className="modal-img" alt="病害照片" />
        </div>
      )}
    </div>
  );
}
