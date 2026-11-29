/**
 * PLY 解析：支持 ascii / binary_little_endian，
 * vertex 元素的 x,y,z（必需）、nx,ny,nz、red,green,blue（uchar/ushort）。
 */

export interface ParsedCloud {
  positions: Float32Array;
  normals: Float32Array | null;
  colors: Uint8Array | null;
  pointCount: number;
}

interface PropertyDef {
  name: string;
  type: string;
  offset: number;
  size: number;
}

const TYPE_SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function readScalar(dv: DataView, type: string, offset: number, littleEndian: boolean): number {
  switch (type) {
    case 'char': case 'int8': return dv.getInt8(offset);
    case 'uchar': case 'uint8': return dv.getUint8(offset);
    case 'short': case 'int16': return dv.getInt16(offset, littleEndian);
    case 'ushort': case 'uint16': return dv.getUint16(offset, littleEndian);
    case 'int': case 'int32': return dv.getInt32(offset, littleEndian);
    case 'uint': case 'uint32': return dv.getUint32(offset, littleEndian);
    case 'float': case 'float32': return dv.getFloat32(offset, littleEndian);
    case 'double': case 'float64': return dv.getFloat64(offset, littleEndian);
    default: throw new Error(`不支持的 PLY 标量类型: ${type}`);
  }
}

export function parsePLY(buffer: ArrayBuffer): ParsedCloud {
  const headBytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 64 * 1024));
  const headerText = new TextDecoder().decode(headBytes);
  const headerEnd = headerText.indexOf('end_header');
  if (headerEnd < 0) throw new Error('PLY 头缺失 end_header');
  const header = headerText.slice(0, headerEnd).split(/\r?\n/);
  if (header[0]?.trim() !== 'ply') throw new Error('不是 PLY 文件');

  let format: 'ascii' | 'binary_little_endian' | 'binary_big_endian' = 'ascii';
  let vertexCount = 0;
  let inVertex = false;
  const props: PropertyDef[] = [];
  let stride = 0;

  for (const line of header) {
    const t = line.trim().split(/\s+/);
    if (t[0] === 'format') format = t[1] as typeof format;
    if (t[0] === 'element') {
      inVertex = t[1] === 'vertex';
      if (inVertex) vertexCount = Number(t[2]);
    }
    if (t[0] === 'property' && inVertex) {
      if (t[1] === 'list') continue; // 跳过列表属性
      const type = t[1];
      const name = t[2];
      props.push({ name, type, offset: stride, size: TYPE_SIZE[type] ?? 0 });
      stride += TYPE_SIZE[type] ?? 0;
    }
  }

  const prop = (name: string) => props.find((p) => p.name === name);
  const px = prop('x'), py = prop('y'), pz = prop('z');
  if (!px || !py || !pz) throw new Error('PLY vertex 缺少 x/y/z');
  const pnx = prop('nx'), pny = prop('ny'), pnz = prop('nz');
  const pr = prop('red'), pg = prop('green'), pb = prop('blue');

  const positions = new Float32Array(vertexCount * 3);
  const normals = pnx && pny && pnz ? new Float32Array(vertexCount * 3) : null;
  const colors = pr && pg && pb ? new Uint8Array(vertexCount * 3) : null;

  const headerByteLen = headerText.indexOf('end_header') + 'end_header'.length;
  // 跳过换行
  let bodyStart = headerByteLen;
  const all = new Uint8Array(buffer);
  while (bodyStart < all.length && (all[bodyStart] === 10 || all[bodyStart] === 13)) bodyStart++;

  if (format === 'ascii') {
    const text = new TextDecoder().decode(new Uint8Array(buffer, bodyStart));
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (let i = 0; i < Math.min(vertexCount, lines.length); i++) {
      const f = lines[i].trim().split(/\s+/).map(Number);
      // ascii 无显式 offset，按属性声明顺序索引
      const idx = new Map(props.map((p, k) => [p.name, k]));
      positions[i * 3] = f[idx.get('x')!];
      positions[i * 3 + 1] = f[idx.get('y')!];
      positions[i * 3 + 2] = f[idx.get('z')!];
      if (normals) {
        normals[i * 3] = f[idx.get('nx')!];
        normals[i * 3 + 1] = f[idx.get('ny')!];
        normals[i * 3 + 2] = f[idx.get('nz')!];
      }
      if (colors) {
        const scale = (pr!.type === 'ushort' || pr!.type === 'uint16') ? 1 / 257 : 1;
        colors[i * 3] = Math.min(255, f[idx.get('red')!] * scale);
        colors[i * 3 + 1] = Math.min(255, f[idx.get('green')!] * scale);
        colors[i * 3 + 2] = Math.min(255, f[idx.get('blue')!] * scale);
      }
    }
  } else {
    const little = format === 'binary_little_endian';
    const dv = new DataView(buffer, bodyStart);
    const colorScale = (pr && (pr.type === 'ushort' || pr.type === 'uint16')) ? 1 / 257 : 1;
    for (let i = 0; i < vertexCount; i++) {
      const base = i * stride;
      positions[i * 3] = readScalar(dv, px.type, base + px.offset, little);
      positions[i * 3 + 1] = readScalar(dv, py.type, base + py.offset, little);
      positions[i * 3 + 2] = readScalar(dv, pz.type, base + pz.offset, little);
      if (normals && pnx && pny && pnz) {
        normals[i * 3] = readScalar(dv, pnx.type, base + pnx.offset, little);
        normals[i * 3 + 1] = readScalar(dv, pny.type, base + pny.offset, little);
        normals[i * 3 + 2] = readScalar(dv, pnz.type, base + pnz.offset, little);
      }
      if (colors && pr && pg && pb) {
        colors[i * 3] = Math.min(255, readScalar(dv, pr.type, base + pr.offset, little) * colorScale);
        colors[i * 3 + 1] = Math.min(255, readScalar(dv, pg.type, base + pg.offset, little) * colorScale);
        colors[i * 3 + 2] = Math.min(255, readScalar(dv, pb.type, base + pb.offset, little) * colorScale);
      }
    }
  }

  return { positions, normals, colors, pointCount: vertexCount };
}
