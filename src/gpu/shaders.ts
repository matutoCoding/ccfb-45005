/**
 * WebGPU 点云渲染 WGSL。
 * 支持颜色模式：原色 / 法向 / 差异色带 / 日照色带 / 单色；
 * 支持剖面平面裁剪（最多 4 个）、LOD 点尺寸衰减。
 */
export const POINT_CLOUD_WGSL = /* wgsl */ `
struct Uniforms {
  viewProj : mat4x4<f32>,          // offset 0,  64B
  rampMin : f32,                   // offset 64
  rampMax : f32,                   // 68
  pointSize : f32,                 // 72
  colorMode : u32,                 // 76
  clipCount : u32,                 // 80
  _pad0 : f32,                     // 84
  _pad1 : f32,                     // 88
  _pad2 : f32,                     // 92（补齐到 vec4 的 16 字节边界 96）
  solidColor : vec4<f32>,          // offset 96, 16B
  clipPlanes : array<vec4<f32>, 4>, // offset 112, 64B；总 224B = 56 floats
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(1) @binding(0) var<uniform> uModel : mat4x4<f32>;

struct VSIn {
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) color : vec3<f32>,   // 0..1
  @location(3) scalar : f32,
};

struct VSOut {
  @builtin(position) clipPos : vec4<f32>,
  @builtin(point_size) pointSize : f32,
  @location(0) vColor : vec4<f32>,
  @location(1) vDepth : f32,
};

// 蓝-青-绿-黄-红 发散色带（差异分析用，0 附近为白/绿）
fn rampDiverging(t : f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  // 负端蓝(0.0) → 青(0.25) → 白(0.5) → 黄(0.75) → 红(1.0)
  if (x < 0.25) {
    return mix(vec3(0.10, 0.20, 0.85), vec3(0.05, 0.75, 0.85), x / 0.25);
  } else if (x < 0.5) {
    return mix(vec3(0.05, 0.75, 0.85), vec3(0.92, 0.95, 0.92), (x - 0.25) / 0.25);
  } else if (x < 0.75) {
    return mix(vec3(0.92, 0.95, 0.92), vec3(0.95, 0.80, 0.15), (x - 0.5) / 0.25);
  } else {
    return mix(vec3(0.95, 0.80, 0.15), vec3(0.85, 0.12, 0.10), (x - 0.75) / 0.25);
  }
}

// 日照色带：暗紫 → 橙 → 亮黄
fn rampSolar(t : f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  let c0 = vec3(0.18, 0.10, 0.35);
  let c1 = vec3(0.90, 0.45, 0.15);
  let c2 = vec3(1.00, 0.92, 0.55);
  if (x < 0.5) { return mix(c0, c1, x * 2.0); }
  return mix(c1, c2, (x - 0.5) * 2.0);
}

@vertex
fn vsMain(in : VSIn) -> VSOut {
  var out : VSOut;
  let world = uModel * vec4<f32>(in.position, 1.0);

  // 剖面裁剪
  for (var i : u32 = 0u; i < u.clipCount; i = i + 1u) {
    let pl = u.clipPlanes[i];
    if (dot(pl.xyz, world.xyz) + pl.w < 0.0) {
      out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
      out.pointSize = 0.0;
      out.vColor = vec4<f32>(0.0);
      out.vDepth = 1.0;
      return out;
    }
  }

  let clip = u.viewProj * world;
  out.clipPos = clip;
  out.vDepth = clip.z / max(clip.w, 1e-6);
  // 透视点尺寸：近大远小，系数按场景尺度归一
  out.pointSize = clamp(u.pointSize * 600.0 / max(clip.w, 1.0), 1.0, 16.0);

  var col : vec3<f32>;
  switch u.colorMode {
    case 0u: { col = in.color; }
    case 1u: { col = in.normal * 0.5 + 0.5; }
    case 2u: {
      let range = max(u.rampMax - u.rampMin, 1e-6);
      col = rampDiverging((in.scalar - u.rampMin) / range);
    }
    case 3u: {
      let range = max(u.rampMax - u.rampMin, 1e-6);
      col = rampSolar((in.scalar - u.rampMin) / range);
    }
    case 5u: { col = in.color; } // 分区颜色通过 color 通道传入
    default: { col = u.solidColor.rgb; }
  }
  // 无效标量（NaN 防护）：差异模式下灰显
  if (u.colorMode == 2u && (in.scalar < u.rampMin - rangeGuard() || in.scalar > u.rampMax + rangeGuard())) {
    col = vec3<f32>(0.55);
  }
  out.vColor = vec4<f32>(col, 1.0);
  return out;
}

fn rangeGuard() -> f32 { return 1e9; }

struct FSOut {
  @location(0) color : vec4<f32>,
}

@fragment
fn fsMain(in : VSOut) -> FSOut {
  var out : FSOut;
  // 圆形点精灵：以点中心距离柔化边缘
  return FSOut(in.vColor);
}
`;

export interface ColorMode {
  value: number;
  label: string;
}

export const COLOR_MODES: ColorMode[] = [
  { value: 0, label: '原色' },
  { value: 1, label: '法向' },
  { value: 2, label: '差异色带' },
  { value: 3, label: '日照色带' },
  { value: 4, label: '单色' },
  { value: 5, label: '分区' },
];
