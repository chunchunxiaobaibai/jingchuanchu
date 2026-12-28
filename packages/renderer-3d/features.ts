import { component, resource, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  mat4ComposeTRS,
  mat4Identity,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Orthographic,
  mat4Perspective,
  mat4TransformPoint,
  quatFromEuler,
  quatIdentity,
  vec3Normalize,
  vec3Sub,
  type Mat4,
  type Quat,
  type Ray3,
  type Vec3,
} from './math.js';
import type { MeshGeometry } from './primitives.js';

export interface Transform3DData {
  x: number;
  y: number;
  z: number;
  rx?: number;
  ry?: number;
  rz?: number;
  rotation?: Quat;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  parent?: Entity;
}

export const Transform3D = component<Transform3DData>('Transform3D');

/** Frame-level cache for resolved 3D world transform matrices to avoid redundant hierarchy traversal. */
export class Transform3DFrameCache {
  private readonly cache = new Map<Entity, Mat4>();
  get(entity: Entity): Mat4 | undefined {
    return this.cache.get(entity);
  }
  set(entity: Entity, matrix: Mat4): void {
    this.cache.set(entity, matrix);
  }
  clear(): void {
    this.cache.clear();
  }
}

function localMatrix3D(value: Transform3DData): Mat4 {
  const sx = value.scaleX ?? 1;
  const sy = value.scaleY ?? 1;
  const sz = value.scaleZ ?? 1;
  if (![value.x, value.y, value.z, sx, sy, sz].every(Number.isFinite)) {
    throw new Error('Invalid Transform3D');
  }
  let rotation: Quat;
  if (value.rotation) {
    const q = value.rotation;
    if (![q.x, q.y, q.z, q.w].every(Number.isFinite)) {
      throw new Error('Invalid Transform3D rotation');
    }
    rotation = q;
  } else {
    const rx = value.rx ?? 0;
    const ry = value.ry ?? 0;
    const rz = value.rz ?? 0;
    if (![rx, ry, rz].every(Number.isFinite)) {
      throw new Error('Invalid Transform3D Euler angles');
    }
    rotation = rx === 0 && ry === 0 && rz === 0 ? quatIdentity() : quatFromEuler(rx, ry, rz);
  }
  return mat4ComposeTRS({ x: value.x, y: value.y, z: value.z }, rotation, {
    x: sx,
    y: sy,
    z: sz,
  });
}

/** Resolver cache lives for one render/query traversal so direct component mutations take effect next frame. */
export function createTransform3DResolver(
  world: World,
  cache?: Transform3DFrameCache,
): (entity: Entity) => Mat4 {
  const localCache = new Map<Entity, Mat4>();
  const visiting = new Set<Entity>();
  const resolve = (entity: Entity): Mat4 => {
    if (!world.isAlive(entity)) throw new Error('Stale transform parent');
    const frameResult = cache?.get(entity);
    if (frameResult) return frameResult;
    const found = localCache.get(entity);
    if (found) return found;
    if (visiting.has(entity)) throw new Error('Transform parent cycle');
    visiting.add(entity);
    let matrix: Mat4;
    try {
      const value = world.get(entity, Transform3D);
      matrix = value ? localMatrix3D(value) : mat4Identity();
      if (value?.parent) {
        matrix = mat4Multiply(resolve(value.parent), matrix);
      }
    } finally {
      visiting.delete(entity);
    }
    localCache.set(entity, matrix);
    cache?.set(entity, matrix);
    return matrix;
  };
  return resolve;
}

export type Camera3DProjection = 'perspective' | 'orthographic';

export interface Camera3DOptions {
  projection?: Camera3DProjection;
  x?: number;
  y?: number;
  z?: number;
  targetX?: number;
  targetY?: number;
  targetZ?: number;
  upX?: number;
  upY?: number;
  upZ?: number;
  /** Vertical field of view in radians for perspective projection (default `Math.PI / 3`). */
  fov?: number;
  /** Full vertical view height in world units for orthographic projection (default `10`). */
  size?: number;
  near?: number;
  far?: number;
}

export interface Viewport3D {
  readonly width: number;
  readonly height: number;
}

export interface ScreenPoint3D {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly visible: boolean;
}

export class Camera3D {
  projection: Camera3DProjection;
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  upX: number;
  upY: number;
  upZ: number;
  fov: number;
  size: number;
  near: number;
  far: number;

  constructor(options: Camera3DOptions = {}) {
    this.projection = options.projection ?? 'perspective';
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.z = options.z ?? 5;
    this.targetX = options.targetX ?? 0;
    this.targetY = options.targetY ?? 0;
    this.targetZ = options.targetZ ?? 0;
    this.upX = options.upX ?? 0;
    this.upY = options.upY ?? 1;
    this.upZ = options.upZ ?? 0;
    this.fov = options.fov ?? Math.PI / 3;
    this.size = options.size ?? 10;
    this.near = options.near ?? 0.1;
    this.far = options.far ?? 500;
  }

  lookAt(x: number, y: number, z: number): this {
    this.targetX = x;
    this.targetY = y;
    this.targetZ = z;
    return this;
  }

  getViewMatrix(): Mat4 {
    return mat4LookAt(
      { x: this.x, y: this.y, z: this.z },
      { x: this.targetX, y: this.targetY, z: this.targetZ },
      { x: this.upX, y: this.upY, z: this.upZ },
    );
  }

  getProjectionMatrix(aspect: number): Mat4 {
    if (!Number.isFinite(aspect) || aspect <= 0) {
      throw new Error('Invalid camera aspect ratio');
    }
    if (this.projection === 'orthographic') {
      if (!Number.isFinite(this.size) || this.size <= 0) {
        throw new Error('Invalid orthographic camera size');
      }
      const halfH = this.size * 0.5;
      const halfW = halfH * aspect;
      return mat4Orthographic(-halfW, halfW, -halfH, halfH, this.near, this.far);
    }
    return mat4Perspective(this.fov, aspect, this.near, this.far);
  }

  getViewProjectionMatrix(aspect: number): Mat4 {
    return mat4Multiply(this.getProjectionMatrix(aspect), this.getViewMatrix());
  }

  /**
   * Projects a 3D world-space point into logical 2D viewport coordinates (top-left origin).
   * `depth` is the WebGPU clip-space Z in `[0, 1]`.
   */
  worldToScreen(point: Vec3, viewport: Viewport3D): ScreenPoint3D {
    if (
      !Number.isFinite(viewport.width) ||
      viewport.width <= 0 ||
      !Number.isFinite(viewport.height) ||
      viewport.height <= 0
    ) {
      throw new Error('Invalid viewport dimensions');
    }
    const vp = this.getViewProjectionMatrix(viewport.width / viewport.height);
    const cx = vp[0]! * point.x + vp[4]! * point.y + vp[8]! * point.z + vp[12]!;
    const cy = vp[1]! * point.x + vp[5]! * point.y + vp[9]! * point.z + vp[13]!;
    const cz = vp[2]! * point.x + vp[6]! * point.y + vp[10]! * point.z + vp[14]!;
    const cw = vp[3]! * point.x + vp[7]! * point.y + vp[11]! * point.z + vp[15]!;

    if (!Number.isFinite(cw) || Math.abs(cw) < 1e-12) {
      return { x: Number.NaN, y: Number.NaN, depth: Number.NaN, visible: false };
    }
    const invW = 1 / cw;
    const ndcX = cx * invW;
    const ndcY = cy * invW;
    const ndcZ = cz * invW;
    return {
      x: (ndcX * 0.5 + 0.5) * viewport.width,
      y: (0.5 - ndcY * 0.5) * viewport.height,
      depth: ndcZ,
      // cw > 0 排除位于透视相机后方的点，避免投影翻转后误判为可见。
      visible:
        cw > 0 &&
        ndcX >= -1 &&
        ndcX <= 1 &&
        ndcY >= -1 &&
        ndcY <= 1 &&
        ndcZ >= 0 &&
        ndcZ <= 1,
    };
  }

  /**
   * Unprojects a logical 2D viewport coordinate into a normalized world-space ray
   * starting on the camera's near plane.
   */
  screenToRay(screenX: number, screenY: number, viewport: Viewport3D): Ray3 {
    if (
      !Number.isFinite(screenX) ||
      !Number.isFinite(screenY) ||
      !Number.isFinite(viewport.width) ||
      viewport.width <= 0 ||
      !Number.isFinite(viewport.height) ||
      viewport.height <= 0
    ) {
      throw new Error('Invalid screen coordinates or viewport dimensions');
    }
    const ndcX = (screenX / viewport.width) * 2 - 1;
    const ndcY = 1 - (screenY / viewport.height) * 2;
    const invVP = mat4Invert(this.getViewProjectionMatrix(viewport.width / viewport.height));
    if (!invVP) {
      throw new Error('Camera view-projection matrix is not invertible');
    }
    const nearPoint = mat4TransformPoint(invVP, { x: ndcX, y: ndcY, z: 0 });
    const farPoint = mat4TransformPoint(invVP, { x: ndcX, y: ndcY, z: 1 });
    return {
      origin: nearPoint,
      direction: vec3Normalize(vec3Sub(farPoint, nearPoint)),
    };
  }
}

export const ActiveCamera3D = resource<Camera3D>('ActiveCamera3D');

export interface Material3D {
  color?: string;
  texture?: CanvasImageSource;
  opacity?: number;
  doubleSided?: boolean;
  unlit?: boolean;
  shininess?: number;
  specularStrength?: number;
}

export interface Mesh3DData {
  geometry: MeshGeometry;
  material?: Material3D;
  visible?: boolean;
}

export const Mesh3D = component<Mesh3DData>('Mesh3D');

export interface DirectionalLight3DData {
  dirX: number;
  dirY: number;
  dirZ: number;
  color?: string;
  intensity?: number;
}

export const DirectionalLight3D = component<DirectionalLight3DData>('DirectionalLight3D');

export interface AmbientLight3DData {
  color?: string;
  intensity?: number;
}

export const AmbientLight3D = component<AmbientLight3DData>('AmbientLight3D');
