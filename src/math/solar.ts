import type { Box3, Vec3 } from '../types';
import { v3 } from './vec-mat';
import { UniformGrid } from './spatial';

/**
 * 太阳位置（NOAA 太阳方位算法简化版）。
 * 输入儒日序（年内第几天, 1..365）与小时（小数，当地真太阳时近似），
 * 输出高度角/方位角（弧度，方位自正北顺时针）。
 */
export function sunPosition(latitudeDeg: number, dayOfYear: number, hour: number): { elevation: number; azimuth: number; declination: number } {
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  // 赤纬（度），Spencer 简化式
  const declDeg = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const lat = (latitudeDeg * Math.PI) / 180;
  const dec = (declDeg * Math.PI) / 180;
  // 时角：正午 0，每小时 15°
  const ha = ((hour - 12) * 15 * Math.PI) / 180;
  const sinE = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const elevation = Math.asin(Math.max(-1, Math.min(1, sinE)));
  const cosAz = (Math.sin(dec) - Math.sin(elevation) * Math.sin(lat)) / (Math.cos(elevation) * Math.cos(lat));
  let azimuth = Math.acos(Math.max(-1, Math.min(1, cosAz)));
  if (ha > 0) azimuth = 2 * Math.PI - azimuth; // 下午方位翻转
  return { elevation, azimuth, declination: dec };
}

/**
 * 太阳方向的世界坐标：约定 +Z 北、+X 东、+Y 上，
 * 再按洞窟朝向 azimuthOffset 旋转（洞口朝向的水平旋转）。
 */
export function sunDirection(elevation: number, azimuth: number, caveAzimuthDeg: number): Vec3 {
  const off = (caveAzimuthDeg * Math.PI) / 180;
  const a = azimuth + off;
  const ce = Math.cos(elevation);
  // 北=+Z, 东=+X
  const east = ce * Math.sin(a);
  const north = ce * Math.cos(a);
  const up = Math.sin(elevation);
  return v3.normalize([east, up, north]);
}

export interface SolarOptions {
  latitude: number;
  caveAzimuth: number;
  /** 采样时间步长（小时），默认 0.5 */
  timeStepHours?: number;
  /** 遮蔽判定的射线步长（毫米），默认 2 倍网格 */
  rayStepMm?: number;
  maxRayLengthMm?: number;
  onProgress?: (ratio: number) => void;
}

/**
 * 全年日照时长（小时）：逐天逐时段采样太阳方向，
 * 用点云占据网格做射线遮挡判定。
 * positions 为洞窟场景点（造像+岩壁），每个待求点向太阳发射射线，
 * 命中其它点则该时段被遮挡。
 */
export function annualSunlightHours(
  positions: Float32Array,
  bounds: Box3,
  opts: SolarOptions,
): Float32Array {
  const n = positions.length / 3;
  const extent = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  const gridSize = extent / 80;
  const grid = new UniformGrid(positions, bounds, gridSize).attachPositions(positions);
  const step = opts.rayStepMm ?? gridSize * 1.5;
  const maxLen = opts.maxRayLengthMm ?? extent * 0.6;
  const dt = opts.timeStepHours ?? 0.5;
  const hours = new Float32Array(n);

  // 预计算全年所有有效太阳位置（高度角>0）
  const dirs: Vec3[] = [];
  for (let day = 1; day <= 365; day++) {
    for (let h = 6; h <= 18.0001; h += dt) {
      const sp = sunPosition(opts.latitude, day, h);
      if (sp.elevation <= 0) continue;
      dirs.push(sunDirection(sp.elevation, sp.azimuth, opts.caveAzimuth));
    }
  }

  for (let i = 0; i < n; i++) {
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    let lit = 0;
    for (const d of dirs) {
      let blocked = false;
      for (let t = step; t < maxLen; t += step) {
        const hit = grid.nearest(px + d[0] * t, py + d[1] * t, pz + d[2] * t, gridSize * 0.7);
        if (hit) { blocked = true; break; }
      }
      if (!blocked) lit++;
    }
    hours[i] = lit * dt;
    if ((i & 2047) === 0) opts.onProgress?.(i / n);
  }
  opts.onProgress?.(1);
  return hours;
}

export function hoursStats(hours: Float32Array) {
  let min = Infinity, max = -Infinity, sum = 0;
  for (const h of hours) {
    if (h < min) min = h;
    if (h > max) max = h;
    sum += h;
  }
  return { minHours: min, maxHours: max, meanHours: sum / hours.length };
}
