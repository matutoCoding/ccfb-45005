import { caveRepo, partitionRepo, diseaseRepo } from '../db/repositories';
import { newId } from '../db/db';
import { ingestSynthetic } from './point-cloud-service';
import { m4 } from '../math/vec-mat';
import type { Cave, Epoch, Partition } from '../types';

export interface DemoProgress {
  stage: string;
  ratio: number;
  detail?: string;
}

/** 预设部位分区（与 BUDDHA_PRIMITIVES 尺度一致） */
const DEMO_PARTITIONS: Omit<Partition, 'id' | 'caveId' | 'createdAt'>[] = [
  { name: '头部（含面部）', bodyPart: 'head', color: '#e07a5f', shape: { kind: 'sphere', center: [0, 1000, 0], radius: 170 } },
  { name: '左手', bodyPart: 'hand', color: '#81b29a', shape: { kind: 'sphere', center: [-120, 430, 150], radius: 110 } },
  { name: '右手', bodyPart: 'hand', color: '#81b29a', shape: { kind: 'sphere', center: [120, 430, 150], radius: 110 } },
  { name: '衣纹躯干', bodyPart: 'robe', color: '#f2cc8f', shape: { kind: 'box', center: [0, 600, 20], halfSize: [280, 280, 200] } },
  { name: '莲台座', bodyPart: 'pedestal', color: '#7d8ca3', shape: { kind: 'box', center: [0, 180, 30], halfSize: [400, 110, 320] } },
];

/**
 * 一键生成演示项目：一个洞窟 + 三期坐佛点云（含人为剥落），
 * 后两期施加已知扫描错位以考核配准；附带部位分区与示例病害。
 */
export async function generateDemoDataset(
  pointsPerEpoch: number,
  onProgress: (p: DemoProgress) => void,
): Promise<{ cave: Cave; epochs: Epoch[] }> {
  onProgress({ stage: '创建洞窟', ratio: 0.02 });
  const cave = await caveRepo.create(
    '演示洞窟 · 坐佛',
    '敦煌（模拟）',
    160, // 洞口朝南偏东
    40.15,
    94.82,
    '程序化生成的三期坐佛点云，用于功能演示与配准精度考核',
  );

  const epochNames = ['一期扫描', '二期扫描', '三期扫描'];
  const epochDates = [Date.UTC(2024, 0, 15), Date.UTC(2025, 0, 18), Date.UTC(2026, 2, 8)];
  // 后两期的扫描错位（真值），一期为基准不错位
  const misalignments = [
    null,
    { rotDeg: [1.2, -1.5, 0.9] as [number, number, number], translation: [12, -9, 8] as [number, number, number] },
    { rotDeg: [-1.0, 1.4, -1.1] as [number, number, number], translation: [-10, 11, -7] as [number, number, number] },
  ];

  const epochs: Epoch[] = [];
  for (let i = 0; i < 3; i++) {
    onProgress({ stage: `生成 ${epochNames[i]}`, ratio: 0.05 + i * 0.26, detail: `${pointsPerEpoch.toLocaleString()} 点` });
    const { epoch } = await ingestSynthetic({
      caveId: cave.id,
      name: epochNames[i],
      scannedAt: epochDates[i],
      note: i === 0 ? '基准期，无剥落' : `第 ${i} 期，含 ${i + 2} 处人为剥落与均匀风化`,
      targetCount: pointsPerEpoch,
      epochIndex: i as 0 | 1 | 2,
      misalign: misalignments[i],
      onProgress: (stage, r) => onProgress({ stage: `${epochNames[i]} · ${stage}`, ratio: 0.05 + i * 0.26 + r * 0.24 }),
    });
    epochs.push(epoch);
  }

  onProgress({ stage: '建立部位分区', ratio: 0.86 });
  for (const p of DEMO_PARTITIONS) {
    await partitionRepo.put({ ...p, id: newId('part'), caveId: cave.id, createdAt: Date.now() });
  }

  onProgress({ stage: '写入示例病害标注', ratio: 0.92 });
  await diseaseRepo.put({
    id: newId('dis'),
    caveId: cave.id,
    epochId: epochs[2].id,
    type: 'spalling',
    severity: 3,
    polygon: [[-40, 1000, 120], [40, 1000, 120], [30, 1050, 90], [-30, 1050, 90]],
    photoKeys: [],
    note: '面部剥落区（程序生成示例，对应三期最大 20mm 高斯坑）',
    createdAt: Date.now(),
  });
  await diseaseRepo.put({
    id: newId('dis'),
    caveId: cave.id,
    epochId: epochs[2].id,
    type: 'efflorescence',
    severity: 2,
    polygon: [[20, 540, 190], [110, 540, 190], [100, 610, 150], [30, 610, 150]],
    photoKeys: [],
    note: '胸前酥碱样区',
    createdAt: Date.now(),
  });

  onProgress({ stage: '完成', ratio: 1 });
  return { cave, epochs };
}

/** 供配准页使用：在两期上自动生成同名标记点（真实场景由人工点选） */
export function demoLandmarks(
  anchors: [number, number, number][],
  misalign: { rotDeg: [number, number, number]; translation: [number, number, number] } | null,
) {
  if (!misalign) return anchors.map((a) => ({ src: a, ref: a }));
  const rad = misalign.rotDeg.map((d) => (d * Math.PI) / 180) as [number, number, number];
  const T = m4.fromEuler(rad[0], rad[1], rad[2], misalign.translation);
  return anchors.map((a) => ({ src: m4.transformPoint(T, a), ref: a }));
}

/** 演示用稳定特征锚点（分布于头、双肩、双手、台座，避开剥落区） */
export const STABLE_ANCHORS: [number, number, number][] = [
  [0, 1130, 0],     // 肉髻顶
  [-115, 975, 0],   // 左耳
  [115, 975, 0],    // 右耳
  [-230, 600, 30],  // 左肩
  [230, 600, 30],   // 右肩
  [-260, 200, -60], // 台座左
  [260, 200, -60],  // 台座右
];
