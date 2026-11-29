import type { Box3, Mat4, Vec3 } from '../types';
import { m4 } from './vec-mat';

/** 轨道相机状态 */
export interface OrbitCamera {
  target: Vec3;
  /** 方位角/俯仰角（弧度）、距离（毫米） */
  azimuth: number;
  polar: number;
  distance: number;
  fovY: number;
  near: number;
  far: number;
}

export function createCamera(bounds: Box3, _aspect: number): OrbitCamera {
  const center: Vec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const extent = Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
  const fov = (50 * Math.PI) / 180;
  const distance = (extent * 0.9) / Math.tan(fov / 2);
  return {
    target: center,
    azimuth: Math.PI * 0.25,
    polar: Math.PI * 0.32,
    distance,
    fovY: fov,
    near: Math.max(0.1, distance / 1000),
    far: distance * 100,
  };
}

export function cameraPosition(c: OrbitCamera): Vec3 {
  const sp = Math.sin(c.polar);
  return [
    c.target[0] + c.distance * sp * Math.sin(c.azimuth),
    c.target[1] + c.distance * Math.cos(c.polar),
    c.target[2] + c.distance * sp * Math.cos(c.azimuth),
  ];
}

export function viewMatrix(c: OrbitCamera): Mat4 {
  const eye = cameraPosition(c);
  return lookAt(eye, c.target, [0, 1, 0]);
}

export function perspectiveMatrix(c: OrbitCamera, aspect: number): Mat4 {
  const f = 1 / Math.tan(c.fovY / 2);
  const nf = 1 / (c.near - c.far);
  // 列主序 WebGPU 风格（z 映射 [0,1]）
  return [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, c.far * nf, -1,
    0, 0, c.near * c.far * nf, 0,
  ];
}

export function viewProj(c: OrbitCamera, aspect: number): Mat4 {
  return m4.multiply(perspectiveMatrix(c, aspect), viewMatrix(c));
}

/** 列主序 lookAt */
export function lookAt(eye: Vec3, center: Vec3, upHint: Vec3): Mat4 {
  const f = normalize3(sub3(center, eye));
  const s = normalize3(cross3(f, upHint));
  const u = cross3(s, f);
  // 视图矩阵旋转项（行主序 R）转列主序
  const R = [
    s[0], s[1], s[2],
    u[0], u[1], u[2],
    -f[0], -f[1], -f[2],
  ];
  const t: Vec3 = [
    -(s[0] * eye[0] + s[1] * eye[1] + s[2] * eye[2]),
    -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]),
    f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2],
  ];
  return m4.fromRigid(R, t);
}

function sub3(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize3(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

export interface OrbitControls {
  rotate(dAz: number, dPolar: number): void;
  pan(dx: number, dy: number): void;
  zoom(factor: number): void;
}

export function createOrbitControls(cam: OrbitCamera): OrbitControls {
  return {
    rotate(dAz, dPolar) {
      cam.azimuth += dAz;
      cam.polar = Math.min(Math.PI - 0.05, Math.max(0.05, cam.polar + dPolar));
    },
    pan(dx, dy) {
      const eye = cameraPosition(cam);
      const f = normalize3(sub3(cam.target, eye));
      const right = normalize3(cross3(f, [0, 1, 0]));
      const up = cross3(right, f);
      const scale = cam.distance * 0.0015;
      cam.target = [
        cam.target[0] + (right[0] * dx - up[0] * dy) * scale,
        cam.target[1] + (right[1] * dx - up[1] * dy) * scale,
        cam.target[2] + (right[2] * dx - up[2] * dy) * scale,
      ];
    },
    zoom(factor) {
      cam.distance = Math.min(cam.far * 0.9, Math.max(cam.near * 2, cam.distance * factor));
    },
  };
}

/** 屏幕点射线（用于点选拾取/标记点），返回射线起点与单位方向 */
export function screenRay(cam: OrbitCamera, aspect: number, ndcX: number, ndcY: number): { origin: Vec3; dir: Vec3 } {
  const eye = cameraPosition(cam);
  const f = normalize3(sub3(cam.target, eye));
  const right = normalize3(cross3(f, [0, 1, 0]));
  const up = cross3(right, f);
  const tanHalf = Math.tan(cam.fovY / 2);
  const dir = normalize3([
    f[0] + right[0] * ndcX * tanHalf * aspect + up[0] * ndcY * tanHalf,
    f[1] + right[1] * ndcX * tanHalf * aspect + up[1] * ndcY * tanHalf,
    f[2] + right[2] * ndcX * tanHalf * aspect + up[2] * ndcY * tanHalf,
  ]);
  return { origin: eye, dir };
}
