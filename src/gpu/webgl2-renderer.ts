import type { Mat4 } from '../types';
import type { ClipPlane, GpuCloud, PointCloudRenderer, RenderParams } from './renderer-types';
import { viewProj } from '../math/camera';

/**
 * WebGL2 后备渲染器：实现与 WebGPU 渲染器相同的接口，
 * 点精灵 + 差异色带 + 剖面裁剪。计算类功能（ICP/距离）仍由 CPU 完成。
 */

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in float aScalar;
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uPointSize;
uniform int uClipCount;
uniform vec4 uClip[4];
out vec3 vColor;
out vec3 vNormal;
out float vScalar;
out float vClip;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  float clipped = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i < uClipCount && dot(uClip[i].xyz, world.xyz) + uClip[i].w < 0.0) clipped = 1.0;
  }
  vClip = clipped;
  gl_Position = uViewProj * world;
  // 透视点尺寸：与 WebGPU 端一致，按裁剪空间 w（相机空间深度）衰减
  gl_PointSize = clamp(uPointSize * 600.0 / max(gl_Position.w, 1.0), 1.0, 16.0);
  vColor = aColor;
  vNormal = mat3(uModel) * aNormal;
  vScalar = aScalar;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vColor;
in vec3 vNormal;
in float vScalar;
in float vClip;
uniform int uColorMode;
uniform float uRampMin;
uniform float uRampMax;
uniform vec4 uSolid;
out vec4 outColor;
vec3 diverging(float t) {
  t = clamp(t, 0.0, 1.0);
  if (t < 0.25) return mix(vec3(0.10,0.20,0.85), vec3(0.05,0.75,0.85), t/0.25);
  if (t < 0.5) return mix(vec3(0.05,0.75,0.85), vec3(0.92,0.95,0.92), (t-0.25)/0.25);
  if (t < 0.75) return mix(vec3(0.92,0.95,0.92), vec3(0.95,0.80,0.15), (t-0.5)/0.25);
  return mix(vec3(0.95,0.80,0.15), vec3(0.85,0.12,0.10), (t-0.75)/0.25);
}
vec3 solar(float t) {
  t = clamp(t,0.0,1.0);
  vec3 c0=vec3(0.18,0.10,0.35), c1=vec3(0.90,0.45,0.15), c2=vec3(1.0,0.92,0.55);
  return t<0.5 ? mix(c0,c1,t*2.0) : mix(c1,c2,(t-0.5)*2.0);
}
void main() {
  if (vClip > 0.5) discard;
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c,c) > 0.25) discard;
  vec3 col;
  float range = max(uRampMax - uRampMin, 1e-6);
  float t = (vScalar - uRampMin) / range;
  if (uColorMode == 0) col = vColor;
  else if (uColorMode == 1) col = normalize(vNormal) * 0.5 + 0.5;
  else if (uColorMode == 2) col = diverging(t);
  else if (uColorMode == 3) col = solar(t);
  else if (uColorMode == 5) col = vColor;
  else col = uSolid.rgb;
  outColor = vec4(col, 1.0);
}`;

interface GlCloud extends GpuCloud {
  vao: WebGLVertexArrayObject;
  posBuf: WebGLBuffer;
  nrmBuf: WebGLBuffer;
  colBuf: WebGLBuffer;
  scalarBuf: WebGLBuffer;
  count: number;
}

export class WebGl2Renderer implements PointCloudRenderer {
  readonly kind = 'webgl2' as const;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private clouds = new Map<string, GlCloud>();
  private width = 1;
  private height = 1;
  private dpr = 1;
  private frameTimes: number[] = [];
  private lastDrawn = 0;
  private lastGpuMs = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL2 不可用');
    this.gl = gl;
    this.program = this.link(VERT, FRAG);
    gl.useProgram(this.program);
    for (const name of ['uViewProj', 'uModel', 'uPointSize', 'uClipCount', 'uClip[0]', 'uColorMode', 'uRampMin', 'uRampMax', 'uSolid']) {
      this.loc[name] = gl.getUniformLocation(this.program, name);
    }
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader 编译失败');
    return sh;
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link 失败');
    return p;
  }

  resize(w: number, h: number, dpr: number) {
    this.width = Math.max(1, Math.floor(w * dpr));
    this.height = Math.max(1, Math.floor(h * dpr));
    this.dpr = dpr;
    const canvas = this.gl.canvas as HTMLCanvasElement;
    if (canvas.width !== this.width) canvas.width = this.width;
    if (canvas.height !== this.height) canvas.height = this.height;
  }

  private makeBuf(data: ArrayBufferView): WebGLBuffer {
    const gl = this.gl;
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  }

  async uploadCloud(id: string, data: {
    positions: Float32Array; normals: Float32Array; colors: Uint8Array | null;
  }): Promise<GpuCloud> {
    this.removeCloud(id);
    const gl = this.gl;
    const n = data.positions.length / 3;
    const colF = new Float32Array(n * 3);
    if (data.colors) for (let i = 0; i < n * 3; i++) colF[i] = data.colors[i] / 255;
    else colF.fill(0.62);
    const scalar = new Float32Array(n);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const posBuf = this.makeBuf(data.positions);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const nrmBuf = this.makeBuf(data.normals);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    const colBuf = this.makeBuf(colF);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    const scalarBuf = this.makeBuf(scalar);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    const self = this;
    const cloud: GlCloud = {
      id, pointCount: n, model: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      vao, posBuf, nrmBuf, colBuf, scalarBuf, count: n,
      async setScalar(values: Float32Array | null) {
        const v = values ?? new Float32Array(n);
        gl.bindBuffer(gl.ARRAY_BUFFER, scalarBuf);
        gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
      },
      dispose() { self.removeCloud(id); },
    };
    this.clouds.set(id, cloud);
    return cloud;
  }

  setCloudModel(id: string, model: Mat4) {
    const c = this.clouds.get(id);
    if (c) c.model = model.slice();
  }

  removeCloud(id: string) {
    const gl = this.gl;
    const c = this.clouds.get(id);
    if (!c) return;
    [c.posBuf, c.nrmBuf, c.colBuf, c.scalarBuf].forEach((b) => gl.deleteBuffer(b));
    gl.deleteVertexArray(c.vao);
    this.clouds.delete(id);
  }

  getCloud(id: string) { return this.clouds.get(id); }

  render(params: RenderParams) {
    const gl = this.gl;
    const t0 = performance.now();
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(params.background[0], params.background[1], params.background[2], params.background[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.program);
    const aspect = this.width / Math.max(1, this.height);
    const vp = viewProj(params.camera, aspect);
    gl.uniformMatrix4fv(this.loc.uViewProj, false, vp);
    gl.uniform1f(this.loc.uPointSize, params.pointSize * this.dpr);
    gl.uniform1i(this.loc.uColorMode, params.colorMode);
    gl.uniform1f(this.loc.uRampMin, params.rampMin);
    gl.uniform1f(this.loc.uRampMax, params.rampMax);
    gl.uniform4fv(this.loc.uSolid, params.solidColor);
    gl.uniform1i(this.loc.uClipCount, params.clipPlanes.length);
    params.clipPlanes.slice(0, 4).forEach((pl: ClipPlane, i) => {
      gl.uniform4f(gl.getUniformLocation(this.program, `uClip[${i}]`), pl.normal[0], pl.normal[1], pl.normal[2], pl.d);
    });
    let drawn = 0;
    for (const c of this.clouds.values()) {
      gl.uniformMatrix4fv(this.loc.uModel, false, c.model);
      gl.bindVertexArray(c.vao);
      gl.drawArrays(gl.POINTS, 0, c.count);
      drawn += c.count;
    }
    this.lastDrawn = drawn;
    const dt = performance.now() - t0;
    this.lastGpuMs = dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
  }

  lastFrameStats() {
    const avg = this.frameTimes.length ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length : 0;
    return { gpuMs: this.lastGpuMs, drawnPoints: this.lastDrawn, fps: avg > 0 ? 1000 / avg : 0 };
  }

  dispose() {
    for (const id of [...this.clouds.keys()]) this.removeCloud(id);
    this.gl.deleteProgram(this.program);
  }
}
