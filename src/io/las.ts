import type { ParsedCloud } from './ply';

/**
 * LAS 解析（LAS 1.2–1.4，点格式 0/1/2/3 常见子集）。
 * 依据 Public Header 的 scale/offset 还原真实坐标；
 * 点格式 2/3 含 RGB（uint16，按 16bit→8bit 压缩）。
 */
export function parseLAS(buffer: ArrayBuffer): ParsedCloud {
  const dv = new DataView(buffer);
  const sig = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
  if (sig !== 'LASF') throw new Error('不是 LAS 文件（缺少 LASF 签名）');

  const versionMajor = dv.getUint8(24);
  const versionMinor = dv.getUint8(25);
  const headerSize = dv.getUint16(94, true);
  const offsetToPointData = dv.getUint32(96, true);
  const pointDataRecordFormat = dv.getUint8(104) & 0b111111;
  const pointDataRecordLength = dv.getUint16(105, true);
  const legacyCount = dv.getUint32(107, true);

  const scaleX = dv.getFloat64(131, true);
  const scaleY = dv.getFloat64(139, true);
  const scaleZ = dv.getFloat64(147, true);
  const offX = dv.getFloat64(155, true);
  const offY = dv.getFloat64(163, true);
  const offZ = dv.getFloat64(171, true);

  let pointCount = legacyCount;
  if (versionMajor >= 1 && versionMinor >= 4) {
    const longCount = Number(dv.getBigUint64(247, true));
    if (longCount > 0) pointCount = longCount;
  }
  if (!pointCount) throw new Error('LAS 点数为 0');

  // 点格式 0/1 无 RGB，2/3 有
  const hasColor = pointDataRecordFormat === 2 || pointDataRecordFormat === 3;
  const positions = new Float32Array(pointCount * 3);
  const colors = hasColor ? new Uint8Array(pointCount * 3) : null;

  for (let i = 0; i < pointCount; i++) {
    const base = offsetToPointData + i * pointDataRecordLength;
    const ix = dv.getInt32(base, true);
    const iy = dv.getInt32(base + 4, true);
    const iz = dv.getInt32(base + 8, true);
    positions[i * 3] = ix * scaleX + offX;
    positions[i * 3 + 1] = iy * scaleY + offY;
    positions[i * 3 + 2] = iz * scaleZ + offZ;
    if (hasColor && colors) {
      // RGB 在 record 内偏移 20 字节
      const r = dv.getUint16(base + 20, true);
      const g = dv.getUint16(base + 22, true);
      const b = dv.getUint16(base + 24, true);
      colors[i * 3] = r >> 8;
      colors[i * 3 + 1] = g >> 8;
      colors[i * 3 + 2] = b >> 8;
    }
  }

  void headerSize;
  return { positions, normals: null, colors, pointCount };
}

export function detectFormat(name: string): 'ply' | 'las' | 'unknown' {
  const n = name.toLowerCase();
  if (n.endsWith('.ply')) return 'ply';
  if (n.endsWith('.las') || n.endsWith('.laz')) return 'las';
  return 'unknown';
}
