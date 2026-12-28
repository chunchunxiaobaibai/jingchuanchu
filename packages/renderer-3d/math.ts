/**
 * 3D math primitives for WebGPU rendering.
 *
 * Conventions:
 * - Right-handed coordinate system (+X right, +Y up, -Z forward).
 * - Column-major 4x4 matrices (`Float32Array` of length 16) matching WGSL `mat4x4<f32>`.
 * - WebGPU clip-space depth range `[0, 1]`.
 */

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** Column-major 4x4 matrix stored as a 16-element Float32Array. */
export type Mat4 = Float32Array;

export interface Ray3 {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

export interface AABB3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Normalized plane equation `nx*x + ny*y + nz*z + d = 0` with inward-pointing normal. */
export interface FrustumPlane {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly d: number;
}

/** Six frustum planes ordered as [left, right, bottom, top, near, far]. */
export type Frustum = readonly [
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
];

const EPSILON = 1e-12;

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vec3Length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vec3Normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= EPSILON) return { x: 0, y: 0, z: 0 };
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

export function quatIdentity(): Quat {
  return { x: 0, y: 0, z: 0, w: 1 };
}

/**
 * Builds a unit quaternion from Euler angles in radians using intrinsic YXZ order
 * (yaw `ry` around Y, then pitch `rx` around local X, then roll `rz` around local Z;
 * equivalent to `qy * qx * qz`).
 */
export function quatFromEuler(rx: number, ry: number, rz: number): Quat {
  const hx = rx * 0.5;
  const hy = ry * 0.5;
  const hz = rz * 0.5;
  const sx = Math.sin(hx);
  const cx = Math.cos(hx);
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  const sz = Math.sin(hz);
  const cz = Math.cos(hz);
  return {
    x: cy * sx * cz + sy * cx * sz,
    y: sy * cx * cz - cy * sx * sz,
    z: cy * cx * sz - sy * sx * cz,
    w: cy * cx * cz + sy * sx * sz,
  };
}

export function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const len = Math.hypot(axis.x, axis.y, axis.z);
  if (len <= EPSILON) return quatIdentity();
  const half = angle * 0.5;
  const s = Math.sin(half) / len;
  return {
    x: axis.x * s,
    y: axis.y * s,
    z: axis.z * s,
    w: Math.cos(half),
  };
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

export function quatNormalize(q: Quat): Quat {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len <= EPSILON) return quatIdentity();
  const inv = 1 / len;
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

export function mat4Identity(out: Mat4 = new Float32Array(16)): Mat4 {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

/** Computes column-major `out = a * b`. Safe when `out` aliases `a` or `b`. */
export function mat4Multiply(a: Mat4, b: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
  const a00 = a[0]!,
    a01 = a[1]!,
    a02 = a[2]!,
    a03 = a[3]!;
  const a10 = a[4]!,
    a11 = a[5]!,
    a12 = a[6]!,
    a13 = a[7]!;
  const a20 = a[8]!,
    a21 = a[9]!,
    a22 = a[10]!,
    a23 = a[11]!;
  const a30 = a[12]!,
    a31 = a[13]!,
    a32 = a[14]!,
    a33 = a[15]!;

  const b00 = b[0]!,
    b01 = b[1]!,
    b02 = b[2]!,
    b03 = b[3]!;
  const b10 = b[4]!,
    b11 = b[5]!,
    b12 = b[6]!,
    b13 = b[7]!;
  const b20 = b[8]!,
    b21 = b[9]!,
    b22 = b[10]!,
    b23 = b[11]!;
  const b30 = b[12]!,
    b31 = b[13]!,
    b32 = b[14]!,
    b33 = b[15]!;

  out[0] = a00 * b00 + a10 * b01 + a20 * b02 + a30 * b03;
  out[1] = a01 * b00 + a11 * b01 + a21 * b02 + a31 * b03;
  out[2] = a02 * b00 + a12 * b01 + a22 * b02 + a32 * b03;
  out[3] = a03 * b00 + a13 * b01 + a23 * b02 + a33 * b03;

  out[4] = a00 * b10 + a10 * b11 + a20 * b12 + a30 * b13;
  out[5] = a01 * b10 + a11 * b11 + a21 * b12 + a31 * b13;
  out[6] = a02 * b10 + a12 * b11 + a22 * b12 + a32 * b13;
  out[7] = a03 * b10 + a13 * b11 + a23 * b12 + a33 * b13;

  out[8] = a00 * b20 + a10 * b21 + a20 * b22 + a30 * b23;
  out[9] = a01 * b20 + a11 * b21 + a21 * b22 + a31 * b23;
  out[10] = a02 * b20 + a12 * b21 + a22 * b22 + a32 * b23;
  out[11] = a03 * b20 + a13 * b21 + a23 * b22 + a33 * b23;

  out[12] = a00 * b30 + a10 * b31 + a20 * b32 + a30 * b33;
  out[13] = a01 * b30 + a11 * b31 + a21 * b32 + a31 * b33;
  out[14] = a02 * b30 + a12 * b31 + a22 * b32 + a32 * b33;
  out[15] = a03 * b30 + a13 * b31 + a23 * b32 + a33 * b33;
  return out;
}

/** Composes `T * R * S` column-major matrix from position, quaternion rotation, and scale. */
export function mat4ComposeTRS(
  pos: Vec3,
  rot: Quat,
  scale: Vec3,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const q = quatNormalize(rot);
  const x = q.x,
    y = q.y,
    z = q.z,
    w = q.w;
  const x2 = x + x,
    y2 = y + y,
    z2 = z + z;
  const xx = x * x2,
    xy = x * y2,
    xz = x * z2;
  const yy = y * y2,
    yz = y * z2,
    zz = z * z2;
  const wx = w * x2,
    wy = w * y2,
    wz = w * z2;

  const sx = scale.x,
    sy = scale.y,
    sz = scale.z;

  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = pos.x;
  out[13] = pos.y;
  out[14] = pos.z;
  out[15] = 1;
  return out;
}

/** Inverts a 4x4 matrix; returns `null` if singular or non-finite. Safe when `out === m`. */
export function mat4Invert(m: Mat4, out: Mat4 = new Float32Array(16)): Mat4 | null {
  const a00 = m[0]!,
    a01 = m[1]!,
    a02 = m[2]!,
    a03 = m[3]!;
  const a10 = m[4]!,
    a11 = m[5]!,
    a12 = m[6]!,
    a13 = m[7]!;
  const a20 = m[8]!,
    a21 = m[9]!,
    a22 = m[10]!,
    a23 = m[11]!;
  const a30 = m[12]!,
    a31 = m[13]!,
    a32 = m[14]!,
    a33 = m[15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || det === 0) return null;
  const invDet = 1 / det;
  if (!Number.isFinite(invDet)) return null;

  const r00 = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
  const r01 = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
  const r02 = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
  const r03 = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;

  const r10 = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
  const r11 = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
  const r12 = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
  const r13 = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;

  const r20 = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
  const r21 = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
  const r22 = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
  const r23 = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;

  const r30 = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
  const r31 = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
  const r32 = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
  const r33 = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;

  // 在写入 out 前校验 f32 溢出，既避免奇异近似值产生 Infinity/NaN，又保证 out === m 时失败不破坏原矩阵。
  if (
    !Number.isFinite(Math.fround(r00)) ||
    !Number.isFinite(Math.fround(r01)) ||
    !Number.isFinite(Math.fround(r02)) ||
    !Number.isFinite(Math.fround(r03)) ||
    !Number.isFinite(Math.fround(r10)) ||
    !Number.isFinite(Math.fround(r11)) ||
    !Number.isFinite(Math.fround(r12)) ||
    !Number.isFinite(Math.fround(r13)) ||
    !Number.isFinite(Math.fround(r20)) ||
    !Number.isFinite(Math.fround(r21)) ||
    !Number.isFinite(Math.fround(r22)) ||
    !Number.isFinite(Math.fround(r23)) ||
    !Number.isFinite(Math.fround(r30)) ||
    !Number.isFinite(Math.fround(r31)) ||
    !Number.isFinite(Math.fround(r32)) ||
    !Number.isFinite(Math.fround(r33))
  ) {
    return null;
  }

  out[0] = r00;
  out[1] = r01;
  out[2] = r02;
  out[3] = r03;

  out[4] = r10;
  out[5] = r11;
  out[6] = r12;
  out[7] = r13;

  out[8] = r20;
  out[9] = r21;
  out[10] = r22;
  out[11] = r23;

  out[12] = r30;
  out[13] = r31;
  out[14] = r32;
  out[15] = r33;
  return out;
}

/** Transposes a 4x4 matrix. Safe when `out === m`. */
export function mat4Transpose(m: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
  const m01 = m[1]!,
    m02 = m[2]!,
    m03 = m[3]!;
  const m12 = m[6]!,
    m13 = m[7]!;
  const m23 = m[11]!;

  if (out !== m) {
    out[0] = m[0]!;
    out[5] = m[5]!;
    out[10] = m[10]!;
    out[15] = m[15]!;
  }
  out[1] = m[4]!;
  out[2] = m[8]!;
  out[3] = m[12]!;
  out[4] = m01;
  out[6] = m[9]!;
  out[7] = m[13]!;
  out[8] = m02;
  out[9] = m12;
  out[11] = m[14]!;
  out[12] = m03;
  out[13] = m13;
  out[14] = m23;
  return out;
}

/** Right-handed view matrix looking from `eye` toward `target` with camera forward along -Z. */
export function mat4LookAt(
  eye: Vec3,
  target: Vec3,
  up: Vec3,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const diff = vec3Sub(eye, target);
  const zLen = vec3Length(diff);
  const z = zLen > EPSILON ? vec3Scale(diff, 1 / zLen) : { x: 0, y: 0, z: 1 };

  let x = vec3Cross(up, z);
  let xLen = vec3Length(x);
  if (xLen <= EPSILON) {
    // 视线与 up 平行时切换备用参考轴，避免叉积退化为 NaN。
    const fallbackUp = Math.abs(z.y) < 0.99 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    x = vec3Cross(fallbackUp, z);
    xLen = vec3Length(x);
  }
  x = vec3Scale(x, 1 / xLen);
  const y = vec3Cross(z, x);

  out[0] = x.x;
  out[1] = y.x;
  out[2] = z.x;
  out[3] = 0;

  out[4] = x.y;
  out[5] = y.y;
  out[6] = z.y;
  out[7] = 0;

  out[8] = x.z;
  out[9] = y.z;
  out[10] = z.z;
  out[11] = 0;

  out[12] = -vec3Dot(x, eye);
  out[13] = -vec3Dot(y, eye);
  out[14] = -vec3Dot(z, eye);
  out[15] = 1;
  return out;
}

/**
 * Right-handed perspective projection matrix mapping view-space depth
 * `[-near, -far]` to WebGPU clip-space Z `[0, 1]`.
 */
export function mat4Perspective(
  fovYRadians: number,
  aspect: number,
  near: number,
  far: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  if (
    !Number.isFinite(fovYRadians) ||
    fovYRadians <= 0 ||
    fovYRadians >= Math.PI ||
    !Number.isFinite(aspect) ||
    aspect <= 0 ||
    !Number.isFinite(near) ||
    near <= 0 ||
    !Number.isFinite(far) ||
    far <= near
  ) {
    throw new Error('Invalid perspective projection parameters');
  }
  const f = 1 / Math.tan(fovYRadians * 0.5);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far * nf;
  out[11] = -1;
  out[14] = far * near * nf;
  return out;
}

/**
 * Right-handed orthographic projection matrix mapping view-space depth
 * `[-near, -far]` to WebGPU clip-space Z `[0, 1]`.
 */
export function mat4Orthographic(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  if (
    ![left, right, bottom, top, near, far].every(Number.isFinite) ||
    left === right ||
    bottom === top ||
    near === far
  ) {
    throw new Error('Invalid orthographic projection parameters');
  }
  const lr = 1 / (right - left);
  const bt = 1 / (top - bottom);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = 2 * lr;
  out[5] = 2 * bt;
  out[10] = nf;
  out[12] = -(right + left) * lr;
  out[13] = -(top + bottom) * bt;
  out[14] = near * nf;
  out[15] = 1;
  return out;
}

/** Transforms a 3D point `(p.x, p.y, p.z, 1)` with perspective divide when `w !== 1`. */
export function mat4TransformPoint(m: Mat4, p: Vec3): Vec3 {
  const x = m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!;
  const y = m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!;
  const z = m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!;
  const w = m[3]! * p.x + m[7]! * p.y + m[11]! * p.z + m[15]!;
  if (Math.abs(w) > EPSILON && w !== 1) {
    const invW = 1 / w;
    return { x: x * invW, y: y * invW, z: z * invW };
  }
  return { x, y, z };
}

/** Transforms a 3D direction vector `(d.x, d.y, d.z, 0)` without translation. */
export function mat4TransformDirection(m: Mat4, d: Vec3): Vec3 {
  return {
    x: m[0]! * d.x + m[4]! * d.y + m[8]! * d.z,
    y: m[1]! * d.x + m[5]! * d.y + m[9]! * d.z,
    z: m[2]! * d.x + m[6]! * d.y + m[10]! * d.z,
  };
}

function normalizePlane(a: number, b: number, c: number, d: number): FrustumPlane {
  const len = Math.hypot(a, b, c);
  if (len <= EPSILON) return { nx: 0, ny: 0, nz: 0, d };
  const inv = 1 / len;
  return { nx: a * inv, ny: b * inv, nz: c * inv, d: d * inv };
}

/**
 * Extracts normalized frustum planes using Gribb-Hartmann adapted for WebGPU `[0, 1]` Z.
 * Plane order: `[left, right, bottom, top, near, far]`.
 */
export function extractFrustum(viewProjection: Mat4): Frustum {
  const m = viewProjection;
  const r0x = m[0]!,
    r0y = m[4]!,
    r0z = m[8]!,
    r0w = m[12]!;
  const r1x = m[1]!,
    r1y = m[5]!,
    r1z = m[9]!,
    r1w = m[13]!;
  const r2x = m[2]!,
    r2y = m[6]!,
    r2z = m[10]!,
    r2w = m[14]!;
  const r3x = m[3]!,
    r3y = m[7]!,
    r3z = m[11]!,
    r3w = m[15]!;

  return [
    // Left: r3 + r0 >= 0
    normalizePlane(r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w),
    // Right: r3 - r0 >= 0
    normalizePlane(r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w),
    // Bottom: r3 + r1 >= 0
    normalizePlane(r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w),
    // Top: r3 - r1 >= 0
    normalizePlane(r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w),
    // Near (WebGPU Z >= 0): r2 >= 0
    normalizePlane(r2x, r2y, r2z, r2w),
    // Far (WebGPU Z <= w): r3 - r2 >= 0
    normalizePlane(r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w),
  ];
}

/** Tests whether a bounding sphere intersects or lies inside all 6 frustum planes. */
export function isSphereInFrustum(frustum: Frustum, center: Vec3, radius: number): boolean {
  for (let i = 0; i < 6; i++) {
    const plane = frustum[i]!;
    const distance =
      plane.nx * center.x + plane.ny * center.y + plane.nz * center.z + plane.d;
    if (distance < -radius) return false;
  }
  return true;
}
