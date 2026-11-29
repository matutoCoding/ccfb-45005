/**
 * WebGPU compute WGSL 核函数。
 * 1) nearest_distance：每个 query 点在均匀网格中找最近参考点，输出欧氏距离与索引
 * 2) normal_signed：在最近邻基础上算法向有向距离
 * 3) transform_apply：刚体变换批量作用于点
 * 网格采用空间哈希（cell 索引 -> 起始偏移 + 计数，排序后连续存放）。
 */

export const COMPUTE_WGSL = /* wgsl */ `
struct Params {
  queryCount : u32,
  refCount : u32,
  gridDimX : u32,
  gridDimY : u32,
  gridDimZ : u32,       // 16B
  cellSize : f32,
  originX : f32,
  originY : f32,
  originZ : f32,       // 32B
  searchRadius : f32,
  maxRing : u32,
  _pad0 : u32,
  _pad1 : u32,         // 48B
  _pad2 : u32,
  _pad3 : u32,
  _pad4 : u32,         // 64B（uniform 结构 16 字节对齐）
};

@group(0) @binding(0) var<uniform> P : Params;
@group(0) @binding(1) var<storage, read> query : array<f32>;   // xyz*N
@group(0) @binding(2) var<storage, read> refPos : array<f32>;
@group(0) @binding(3) var<storage, read> refNrm : array<f32>;
@group(0) @binding(4) var<storage, read> cellStart : array<u32>; // 每个 cell 起点（按线性索引）
@group(0) @binding(5) var<storage, read> cellCount : array<u32>;
@group(0) @binding(6) var<storage, read> sortedIndex : array<u32>; // 点按 cell 排序后的原索引
@group(0) @binding(7) var<storage, read_write> outDist : array<f32>;
@group(0) @binding(8) var<storage, read_write> outIndex : array<u32>;
@group(0) @binding(9) var<storage, read_write> outSigned : array<f32>;
@group(0) @binding(10) var<storage, read> queryNrm : array<f32>;

fn cellKey(ix : u32, iy : u32, iz : u32) -> u32 {
  return (ix * P.gridDimY + iy) * P.gridDimZ + iz;
}

@compute @workgroup_size(256)
fn nearestDistance(@builtin(global_invocation_id) gid : vec3<u32>) {
  let qi = gid.x;
  if (qi >= P.queryCount) { return; }
  let qx = query[qi * 3u];
  let qy = query[qi * 3u + 1u];
  let qz = query[qi * 3u + 2u];
  let cxf = f32(i32(floor((qx - P.originX) / P.cellSize)));
  let cyf = f32(i32(floor((qy - P.originY) / P.cellSize)));
  let czf = f32(i32(floor((qz - P.originZ) / P.cellSize)));
  var bestD = P.searchRadius;
  var bestIdx = 0xFFFFFFFFu;
  let ring = P.maxRing;
  for (var dx : i32 = -i32(ring); dx <= i32(ring); dx = dx + 1) {
    for (var dy : i32 = -i32(ring); dy <= i32(ring); dy = dy + 1) {
      for (var dz : i32 = -i32(ring); dz <= i32(ring); dz = dz + 1) {
        let ix = i32(cxf) + dx;
        let iy = i32(cyf) + dy;
        let iz = i32(czf) + dz;
        if (ix < 0 || iy < 0 || iz < 0) { continue; }
        if (u32(ix) >= P.gridDimX || u32(iy) >= P.gridDimY || u32(iz) >= P.gridDimZ) { continue; }
        let key = cellKey(u32(ix), u32(iy), u32(iz));
        let start = cellStart[key];
        let cnt = cellCount[key];
        for (var k : u32 = 0u; k < cnt; k = k + 1u) {
          let ri = sortedIndex[start + k];
          let rx = refPos[ri * 3u];
          let ry = refPos[ri * 3u + 1u];
          let rz = refPos[ri * 3u + 2u];
          let ddx = rx - qx;
          let ddy = ry - qy;
          let ddz = rz - qz;
          let d = sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
          if (d < bestD) {
            bestD = d;
            bestIdx = ri;
          }
        }
      }
    }
  }
  outDist[qi] = select(bestD, -1.0, bestIdx == 0xFFFFFFFFu);
  outIndex[qi] = bestIdx;
  // 有向法向距离 d = (q - r)·n_q（侵蚀为负约定，由 CPU 侧统一符号）
  if (bestIdx != 0xFFFFFFFFu) {
    let ri = bestIdx;
    let sdx = qx - refPos[ri * 3u];
    let sdy = qy - refPos[ri * 3u + 1u];
    let sdz = qz - refPos[ri * 3u + 2u];
    outSigned[qi] = sdx * queryNrm[qi * 3u] + sdy * queryNrm[qi * 3u + 1u] + sdz * queryNrm[qi * 3u + 2u];
  } else {
    outSigned[qi] = 0.0;
  }
}

struct Rigid {
  m : array<f32, 16>, // 列主序
};
@group(1) @binding(0) var<uniform> R : Rigid;
@group(1) @binding(1) var<storage, read> inPos : array<f32>;
@group(1) @binding(2) var<storage, read_write> outPos : array<f32>;

@compute @workgroup_size(256)
fn applyRigid(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  let n = arrayLength(&inPos) / 3u;
  if (i >= n) { return; }
  let x = inPos[i * 3u];
  let y = inPos[i * 3u + 1u];
  let z = inPos[i * 3u + 2u];
  let m = R.m;
  outPos[i * 3u]     = m[0]*x + m[4]*y + m[8]*z  + m[12];
  outPos[i * 3u + 1u] = m[1]*x + m[5]*y + m[9]*z  + m[13];
  outPos[i * 3u + 2u] = m[2]*x + m[6]*y + m[10]*z + m[14];
}
`;
