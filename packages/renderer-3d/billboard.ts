import { component } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  vec3Cross,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type Mat4,
  type Vec3,
} from './math.js';
import type { MeshGeometry } from './primitives.js';

export interface BillboardFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type BillboardBlendMode = 'normal' | 'additive';

export type BillboardMode = 'spherical' | 'cylindrical';

export interface Billboard3DData {
  image?: CanvasImageSource;
  width: number;
  height: number;
  frame?: BillboardFrame;
  tint?: string;
  opacity?: number;
  blendMode?: BillboardBlendMode;
  mode?: BillboardMode;
  /** Horizontal anchor in `[0..1]` (`0` = left edge, `0.5` = center, `1` = right edge). Default `0.5`. */
  anchorX?: number;
  /** Vertical anchor in `[0..1]` (`0` = bottom edge, `0.5` = center, `1` = top edge). Default `0.5`. */
  anchorY?: number;
  visible?: boolean;
}

export const Billboard3D = component<Billboard3DData>('Billboard3D');

const EPSILON = 1e-12;
const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * Computes a column-major world transform matrix that orients a unit XY quad (`[-0.5..0.5]`,
 * facing `+Z`) toward the camera at `worldPos`, scaled to `(width, height)` and shifted by
 * `(anchorX, anchorY)` (default `0.5, 0.5` centered).
 */
export function computeBillboardMatrix(
  worldPos: Vec3,
  cameraPos: Vec3,
  cameraUp: Vec3,
  width: number,
  height: number,
  mode: BillboardMode,
  anchorX = 0.5,
  anchorY = 0.5,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  if (
    !Number.isFinite(worldPos.x) ||
    !Number.isFinite(worldPos.y) ||
    !Number.isFinite(worldPos.z) ||
    !Number.isFinite(cameraPos.x) ||
    !Number.isFinite(cameraPos.y) ||
    !Number.isFinite(cameraPos.z) ||
    !Number.isFinite(cameraUp.x) ||
    !Number.isFinite(cameraUp.y) ||
    !Number.isFinite(cameraUp.z) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(anchorX) ||
    !Number.isFinite(anchorY)
  ) {
    throw new RangeError('Billboard matrix inputs must be finite numbers');
  }

  let right: Vec3;
  let up: Vec3;
  let forward: Vec3;

  if (mode === 'cylindrical') {
    // 柱面模式锁定世界 +Y 轴竖直向上，仅绕 Y 轴朝向相机水平方向。
    const dx = cameraPos.x - worldPos.x;
    const dz = cameraPos.z - worldPos.z;
    const horizLen = Math.hypot(dx, dz);
    if (horizLen > EPSILON) {
      const inv = 1 / horizLen;
      forward = { x: dx * inv, y: 0, z: dz * inv };
    } else {
      forward = { x: 0, y: 0, z: 1 };
    }
    up = WORLD_UP;
    right = vec3Cross(up, forward);
  } else {
    // 球面模式完全面向相机，若相机与目标重合或视线与 cameraUp 平行则安全回退。
    const diff = vec3Sub(cameraPos, worldPos);
    const dist = vec3Length(diff);
    forward = dist > EPSILON ? vec3Scale(diff, 1 / dist) : { x: 0, y: 0, z: 1 };

    const upLen = vec3Length(cameraUp);
    const upRef = upLen > EPSILON ? vec3Scale(cameraUp, 1 / upLen) : WORLD_UP;

    let rawRight = vec3Cross(upRef, forward);
    let rightLen = vec3Length(rawRight);
    if (rightLen <= EPSILON) {
      const fallbackUp = Math.abs(forward.y) < 0.99 ? WORLD_UP : { x: 1, y: 0, z: 0 };
      rawRight = vec3Cross(fallbackUp, forward);
      rightLen = vec3Length(rawRight);
    }
    right = vec3Scale(rawRight, 1 / rightLen);
    up = vec3Normalize(vec3Cross(forward, right));
  }

  const offsetX = (0.5 - anchorX) * width;
  const offsetY = (0.5 - anchorY) * height;

  out[0] = right.x * width;
  out[1] = right.y * width;
  out[2] = right.z * width;
  out[3] = 0;

  out[4] = up.x * height;
  out[5] = up.y * height;
  out[6] = up.z * height;
  out[7] = 0;

  out[8] = forward.x;
  out[9] = forward.y;
  out[10] = forward.z;
  out[11] = 0;

  out[12] = worldPos.x + right.x * offsetX + up.x * offsetY;
  out[13] = worldPos.y + right.y * offsetX + up.y * offsetY;
  out[14] = worldPos.z + right.z * offsetX + up.z * offsetY;
  out[15] = 1;

  return out;
}

/**
 * Creates a unit quad on the XY plane (`[-0.5..0.5]`) facing `+Z` with CCW winding
 * and configurable UV coordinates for texture atlas cropping.
 */
export function createBillboardQuadGeometry(u0 = 0, v0 = 0, u1 = 1, v1 = 1): MeshGeometry {
  if (![u0, v0, u1, v1].every(Number.isFinite)) {
    throw new RangeError('Billboard quad UV coordinates must be finite numbers');
  }

  const positions = new Float32Array([
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.5,  0.5, 0,
    -0.5,  0.5, 0,
  ]);

  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);

  // WebGPU 纹理坐标系原点在左上角 (0, 0)，因此顶部顶点对应 v0、底部顶点对应 v1。
  const uvs = new Float32Array([
    u0, v1,
    u1, v1,
    u1, v0,
    u0, v0,
  ]);

  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount: 4,
    indexCount: 6,
    boundingRadius: Math.SQRT1_2,
  };
}
