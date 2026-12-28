import { component, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  createTransform3DResolver,
  Transform3D,
  type Transform3DFrameCache,
} from './features.js';
import {
  mat4Invert,
  mat4TransformDirection,
  type Mat4,
  type Ray3,
  type Vec3,
} from './math.js';

export type Collider3DData = (
  | {
      readonly kind: 'box';
      readonly width: number;
      readonly height: number;
      readonly depth: number;
    }
  | {
      readonly kind: 'sphere';
      readonly radius: number;
    }
) & {
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly offsetZ?: number;
  readonly group?: number;
  readonly mask?: number;
  readonly solid?: boolean;
};

export const Collider3D = component<Collider3DData>('Collider3D');

export interface CollisionContact3D {
  readonly a: Entity;
  readonly b: Entity;
  /** Unit normal pointing from b toward a. */
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly penetration: number;
  /** Minimum translation vector to separate a out of b: normal * penetration. */
  readonly mtvX: number;
  readonly mtvY: number;
  readonly mtvZ: number;
}

export interface MoveAndSlide3DOptions {
  readonly solidMask?: number;
  readonly maxIterations?: number;
  readonly cache?: Transform3DFrameCache;
}

export interface MoveAndSlide3DResult {
  /** Resolved world-space X coordinate of the entity origin. */
  readonly x: number;
  /** Resolved world-space Y coordinate of the entity origin. */
  readonly y: number;
  /** Resolved world-space Z coordinate of the entity origin. */
  readonly z: number;
  readonly grounded: boolean;
  readonly hitCeiling: boolean;
  readonly hitWall: boolean;
  readonly contacts: readonly CollisionContact3D[];
}

export interface RaycastHit3D {
  readonly entity: Entity;
  readonly distance: number;
  readonly point: Vec3;
  readonly normal: Vec3;
}

export interface Raycast3DOptions {
  readonly mask?: number;
  readonly ignore?: Entity;
  readonly all?: boolean;
  readonly cache?: Transform3DFrameCache;
}

interface Bounds3D {
  entity: Entity;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number | undefined;
  group: number;
  mask: number;
  solid: boolean;
}

type Axis3D = 'x' | 'y' | 'z';

const FLOAT32_CONTACT_EPSILON = 5e-7;
const SWEEP_PERP_EPSILON = 1e-6;
const HASH_COORD_OFFSET = 0x10000;
const HASH_STRIDE_Y = 0x20000;
const HASH_STRIDE_X = 0x400000000;

function contactEpsilon(a: Bounds3D, b: Bounds3D): number {
  // Mat4 使用 Float32Array，坐标量化误差随坐标量级线性增长；按量级缩放容差可消除贴面幽灵重叠。
  const scale = Math.max(
    1,
    Math.abs(a.centerX),
    Math.abs(a.centerY),
    Math.abs(a.centerZ),
    Math.abs(b.centerX),
    Math.abs(b.centerY),
    Math.abs(b.centerZ),
  );
  return FLOAT32_CONTACT_EPSILON * scale;
}

function sameEntity(a: Entity, b: Entity): boolean {
  return (
    a === b ||
    (a.worldId === b.worldId && a.index === b.index && a.generation === b.generation)
  );
}

/**
 * Computes the largest singular value (spectral norm) of the upper-left 3x3 linear block of `m`
 * so bounding spheres remain conservative even under rotated/non-uniformly scaled hierarchies.
 */
function maxLinearScale3D(m: Mat4): number {
  const m00 = m[0]!,
    m10 = m[1]!,
    m20 = m[2]!;
  const m01 = m[4]!,
    m11 = m[5]!,
    m21 = m[6]!;
  const m02 = m[8]!,
    m12 = m[9]!,
    m22 = m[10]!;

  // Gram matrix G = A^T * A (real symmetric positive semi-definite).
  const g00 = m00 * m00 + m10 * m10 + m20 * m20;
  const g11 = m01 * m01 + m11 * m11 + m21 * m21;
  const g22 = m02 * m02 + m12 * m12 + m22 * m22;
  const g01 = m00 * m01 + m10 * m11 + m20 * m21;
  const g02 = m00 * m02 + m10 * m12 + m20 * m22;
  const g12 = m01 * m02 + m11 * m12 + m21 * m22;

  const p1 = g01 * g01 + g02 * g02 + g12 * g12;
  if (p1 <= 1e-24) {
    return Math.sqrt(Math.max(0, g00, g11, g22));
  }

  const q = (g00 + g11 + g22) / 3;
  const d00 = g00 - q;
  const d11 = g11 - q;
  const d22 = g22 - q;
  const p2 = d00 * d00 + d11 * d11 + d22 * d22 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  if (p <= 1e-18) {
    return Math.sqrt(Math.max(0, q));
  }

  const invP = 1 / p;
  const b00 = d00 * invP;
  const b11 = d11 * invP;
  const b22 = d22 * invP;
  const b01 = g01 * invP;
  const b02 = g02 * invP;
  const b12 = g12 * invP;
  const detB =
    b00 * (b11 * b22 - b12 * b12) -
    b01 * (b01 * b22 - b12 * b02) +
    b02 * (b01 * b12 - b11 * b02);
  const r = detB * 0.5;
  const phi = r <= -1 ? Math.PI / 3 : r >= 1 ? 0 : Math.acos(r) / 3;
  const maxEig = q + 2 * p * Math.cos(phi);
  return Math.sqrt(Math.max(0, maxEig));
}

function buildBounds3D(
  world: World,
  entity: Entity,
  resolve: (target: Entity) => Mat4,
): Bounds3D {
  const collider = world.require(entity, Collider3D);
  const offsetX = collider.offsetX ?? 0;
  const offsetY = collider.offsetY ?? 0;
  const offsetZ = collider.offsetZ ?? 0;
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isFinite(offsetZ)) {
    throw new Error('Invalid collider offset');
  }

  const m = resolve(entity);
  const centerX = m[0]! * offsetX + m[4]! * offsetY + m[8]! * offsetZ + m[12]!;
  const centerY = m[1]! * offsetX + m[5]! * offsetY + m[9]! * offsetZ + m[13]!;
  const centerZ = m[2]! * offsetX + m[6]! * offsetY + m[10]! * offsetZ + m[14]!;

  let radius: number | undefined;
  let minX: number;
  let maxX: number;
  let minY: number;
  let maxY: number;
  let minZ: number;
  let maxZ: number;

  if (collider.kind === 'sphere') {
    if (!Number.isFinite(collider.radius) || collider.radius < 0) {
      throw new Error('Invalid collider radius');
    }
    radius = collider.radius * maxLinearScale3D(m);
    minX = centerX - radius;
    maxX = centerX + radius;
    minY = centerY - radius;
    maxY = centerY + radius;
    minZ = centerZ - radius;
    maxZ = centerZ + radius;
  } else {
    if (
      !Number.isFinite(collider.width) ||
      collider.width < 0 ||
      !Number.isFinite(collider.height) ||
      collider.height < 0 ||
      !Number.isFinite(collider.depth) ||
      collider.depth < 0
    ) {
      throw new Error('Invalid collider dimensions');
    }
    // 3D 盒体与 createBoxGeometry 一致，以本地偏移为中心对称分布；用 Arvo 法求精确世界 AABB。
    const hx = collider.width * 0.5;
    const hy = collider.height * 0.5;
    const hz = collider.depth * 0.5;
    const extX = Math.abs(m[0]!) * hx + Math.abs(m[4]!) * hy + Math.abs(m[8]!) * hz;
    const extY = Math.abs(m[1]!) * hx + Math.abs(m[5]!) * hy + Math.abs(m[9]!) * hz;
    const extZ = Math.abs(m[2]!) * hx + Math.abs(m[6]!) * hy + Math.abs(m[10]!) * hz;
    minX = centerX - extX;
    maxX = centerX + extX;
    minY = centerY - extY;
    maxY = centerY + extY;
    minZ = centerZ - extZ;
    maxZ = centerZ + extZ;
  }

  return {
    entity,
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    centerX,
    centerY,
    centerZ,
    radius,
    group: collider.group ?? 1,
    mask: collider.mask ?? ~0,
    solid: collider.solid ?? true,
  };
}

function collectBounds3D(world: World, cache?: Transform3DFrameCache): Bounds3D[] {
  const resolve = createTransform3DResolver(world, cache);
  const bounds: Bounds3D[] = [];
  for (const entity of world.query(Collider3D)) {
    bounds.push(buildBounds3D(world, entity, resolve));
  }
  return bounds;
}

/**
 * Computes 3D MTV contact with unit normal pointing from `b` toward `a`.
 * Returns `null` if the two shapes are separated or only touching with zero penetration.
 */
function computeContact3D(a: Bounds3D, b: Bounds3D): CollisionContact3D | null {
  const eps = contactEpsilon(a, b);

  if (a.radius === undefined && b.radius === undefined) {
    // box vs box (world AABB): 比较全部 6 个定向退出距离，确保完全包含时单次 MTV 即可彻底分离。
    const pushNegX = a.maxX - b.minX;
    const pushPosX = b.maxX - a.minX;
    const pushNegY = a.maxY - b.minY;
    const pushPosY = b.maxY - a.minY;
    const pushNegZ = a.maxZ - b.minZ;
    const pushPosZ = b.maxZ - a.minZ;
    if (
      pushNegX <= eps ||
      pushPosX <= eps ||
      pushNegY <= eps ||
      pushPosY <= eps ||
      pushNegZ <= eps ||
      pushPosZ <= eps
    ) {
      return null;
    }

    const penX = pushNegX < pushPosX ? pushNegX : pushPosX;
    const normalX = pushNegX < pushPosX ? -1 : 1;
    const penY = pushNegY < pushPosY ? pushNegY : pushPosY;
    const normalY = pushNegY < pushPosY ? -1 : 1;
    const penZ = pushNegZ < pushPosZ ? pushNegZ : pushPosZ;
    const normalZ = pushNegZ < pushPosZ ? -1 : 1;

    if (penX <= penY && penX <= penZ) {
      return {
        a: a.entity,
        b: b.entity,
        normalX,
        normalY: 0,
        normalZ: 0,
        penetration: penX,
        mtvX: normalX * penX,
        mtvY: 0,
        mtvZ: 0,
      };
    }

    if (penY <= penZ) {
      return {
        a: a.entity,
        b: b.entity,
        normalX: 0,
        normalY,
        normalZ: 0,
        penetration: penY,
        mtvX: 0,
        mtvY: normalY * penY,
        mtvZ: 0,
      };
    }

    return {
      a: a.entity,
      b: b.entity,
      normalX: 0,
      normalY: 0,
      normalZ,
      penetration: penZ,
      mtvX: 0,
      mtvY: 0,
      mtvZ: normalZ * penZ,
    };
  }

  if (a.radius !== undefined && b.radius !== undefined) {
    // sphere vs sphere
    const dx = a.centerX - b.centerX;
    const dy = a.centerY - b.centerY;
    const dz = a.centerZ - b.centerZ;
    const sumR = a.radius + b.radius;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (sumR <= 0 || distSq >= sumR * sumR) return null;

    const dist = Math.sqrt(distSq);
    if (dist < 1e-9) {
      // 同心球退化回退：沿 +X 推出。
      return {
        a: a.entity,
        b: b.entity,
        normalX: 1,
        normalY: 0,
        normalZ: 0,
        penetration: sumR,
        mtvX: sumR,
        mtvY: 0,
        mtvZ: 0,
      };
    }

    const invDist = 1 / dist;
    const normalX = dx * invDist;
    const normalY = dy * invDist;
    const normalZ = dz * invDist;
    const penetration = sumR - dist;
    if (penetration <= eps) return null;
    return {
      a: a.entity,
      b: b.entity,
      normalX,
      normalY,
      normalZ,
      penetration,
      mtvX: normalX * penetration,
      mtvY: normalY * penetration,
      mtvZ: normalZ * penetration,
    };
  }

  // box vs sphere: 先按“由 box 指向 sphere”计算法线，若 a 为 box 再取反。
  const aIsSphere = a.radius !== undefined;
  const sphere = aIsSphere ? a : b;
  const box = aIsSphere ? b : a;
  const r = sphere.radius!;

  const closestX = Math.max(box.minX, Math.min(box.maxX, sphere.centerX));
  const closestY = Math.max(box.minY, Math.min(box.maxY, sphere.centerY));
  const closestZ = Math.max(box.minZ, Math.min(box.maxZ, sphere.centerZ));
  const dx = sphere.centerX - closestX;
  const dy = sphere.centerY - closestY;
  const dz = sphere.centerZ - closestZ;
  const distSq = dx * dx + dy * dy + dz * dz;

  let normalX: number;
  let normalY: number;
  let normalZ: number;
  let penetration: number;

  if (distSq > 0) {
    if (distSq >= r * r) return null;
    const dist = Math.sqrt(distSq);
    const invDist = 1 / dist;
    normalX = dx * invDist;
    normalY = dy * invDist;
    normalZ = dz * invDist;
    penetration = r - dist;
    if (penetration <= eps) return null;
  } else {
    // 球心位于盒体内部或表面：沿最近盒面推离。
    const negXDist = sphere.centerX - box.minX;
    const posXDist = box.maxX - sphere.centerX;
    const negYDist = sphere.centerY - box.minY;
    const posYDist = box.maxY - sphere.centerY;
    const negZDist = sphere.centerZ - box.minZ;
    const posZDist = box.maxZ - sphere.centerZ;
    const minDist = Math.min(negXDist, posXDist, negYDist, posYDist, negZDist, posZDist);
    penetration = minDist + r;
    if (penetration <= 0) return null;

    if (minDist === negXDist) {
      normalX = -1;
      normalY = 0;
      normalZ = 0;
    } else if (minDist === posXDist) {
      normalX = 1;
      normalY = 0;
      normalZ = 0;
    } else if (minDist === negYDist) {
      normalX = 0;
      normalY = -1;
      normalZ = 0;
    } else if (minDist === posYDist) {
      normalX = 0;
      normalY = 1;
      normalZ = 0;
    } else if (minDist === negZDist) {
      normalX = 0;
      normalY = 0;
      normalZ = -1;
    } else {
      normalX = 0;
      normalY = 0;
      normalZ = 1;
    }
  }

  if (!aIsSphere) {
    normalX = -normalX;
    normalY = -normalY;
    normalZ = -normalZ;
  }

  return {
    a: a.entity,
    b: b.entity,
    normalX,
    normalY,
    normalZ,
    penetration,
    mtvX: normalX * penetration,
    mtvY: normalY * penetration,
    mtvZ: normalZ * penetration,
  };
}

/**
 * Detects overlapping 3D collider pairs and computes MTV contacts.
 * Uses 1D sweep-and-prune for <= 64 colliders and 3D spatial hashing for > 64 colliders.
 */
export function detectCollisionContacts3D(
  world: World,
  cache?: Transform3DFrameCache,
): CollisionContact3D[] {
  const bounds = collectBounds3D(world, cache);
  const count = bounds.length;
  const contacts: CollisionContact3D[] = [];
  if (count <= 1) return contacts;

  const checkPair = (first: Bounds3D, second: Bounds3D): void => {
    if (
      second.minX >= first.maxX ||
      first.minX >= second.maxX ||
      second.minY >= first.maxY ||
      first.minY >= second.maxY ||
      second.minZ >= first.maxZ ||
      first.minZ >= second.maxZ ||
      !(first.group & second.mask) ||
      !(second.group & first.mask)
    ) {
      return;
    }

    const a = first.entity.index < second.entity.index ? first : second;
    const b = first.entity.index < second.entity.index ? second : first;
    const contact = computeContact3D(a, b);
    if (contact) contacts.push(contact);
  };

  if (count <= 64) {
    bounds.sort((a, b) => a.minX - b.minX);
    for (let i = 0; i < count; i++) {
      const a = bounds[i]!;
      for (let j = i + 1; j < count; j++) {
        const b = bounds[j]!;
        if (b.minX >= a.maxX) break;
        checkPair(a, b);
      }
    }
    return contacts;
  }

  let sizeSum = 0;
  for (let i = 0; i < count; i++) {
    const b = bounds[i]!;
    sizeSum += b.maxX - b.minX + (b.maxY - b.minY) + (b.maxZ - b.minZ);
  }
  const avgSize = sizeSum / (count * 3);
  const cellSize = Math.max(1, Math.min(512, Math.ceil(avgSize * 2) || 4));
  const invCell = 1 / cellSize;
  const cells = new Map<number, number[]>();
  const oversized: number[] = [];

  for (let i = 0; i < count; i++) {
    const b = bounds[i]!;
    const minCx = Math.floor(b.minX * invCell);
    const maxCx = Math.floor(b.maxX * invCell);
    const minCy = Math.floor(b.minY * invCell);
    const maxCy = Math.floor(b.maxY * invCell);
    const minCz = Math.floor(b.minZ * invCell);
    const maxCz = Math.floor(b.maxZ * invCell);
    if (
      minCx < -HASH_COORD_OFFSET ||
      maxCx >= HASH_COORD_OFFSET ||
      minCy < -HASH_COORD_OFFSET ||
      maxCy >= HASH_COORD_OFFSET ||
      minCz < -HASH_COORD_OFFSET ||
      maxCz >= HASH_COORD_OFFSET ||
      (maxCx - minCx + 1) * (maxCy - minCy + 1) * (maxCz - minCz + 1) > 27
    ) {
      oversized.push(i);
      continue;
    }
    for (let cx = minCx; cx <= maxCx; cx++) {
      const xKey = (cx + HASH_COORD_OFFSET) * HASH_STRIDE_X;
      for (let cy = minCy; cy <= maxCy; cy++) {
        const xyKey = xKey + (cy + HASH_COORD_OFFSET) * HASH_STRIDE_Y;
        for (let cz = minCz; cz <= maxCz; cz++) {
          const key = xyKey + (cz + HASH_COORD_OFFSET);
          let bucket = cells.get(key);
          if (!bucket) {
            bucket = [];
            cells.set(key, bucket);
          }
          bucket.push(i);
        }
      }
    }
  }

  const tested = new Set<number>();
  const testIndices = (i: number, j: number): void => {
    const lo = i < j ? i : j;
    const hi = i < j ? j : i;
    const pairKey = lo * count + hi;
    if (tested.has(pairKey)) return;
    tested.add(pairKey);
    checkPair(bounds[lo]!, bounds[hi]!);
  };

  for (const bucket of cells.values()) {
    for (let a = 0; a < bucket.length; a++) {
      const i = bucket[a]!;
      for (let b = a + 1; b < bucket.length; b++) {
        testIndices(i, bucket[b]!);
      }
    }
  }
  for (let a = 0; a < oversized.length; a++) {
    const i = oversized[a]!;
    for (let j = 0; j < count; j++) {
      if (j !== i) testIndices(i, j);
    }
  }

  return contacts;
}

function shiftBounds3D(bounds: Bounds3D, dx: number, dy: number, dz: number): void {
  bounds.minX += dx;
  bounds.maxX += dx;
  bounds.minY += dy;
  bounds.maxY += dy;
  bounds.minZ += dz;
  bounds.maxZ += dz;
  bounds.centerX += dx;
  bounds.centerY += dy;
  bounds.centerZ += dz;
}

interface SweepCandidate3D {
  distance: number;
  travel: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  preOverlap: boolean;
}

function axisVector(axis: Axis3D, aVal: number, p1Val: number, p2Val: number): Vec3 {
  if (axis === 'x') return { x: aVal, y: p1Val, z: p2Val };
  if (axis === 'y') return { x: p1Val, y: aVal, z: p2Val };
  return { x: p1Val, y: p2Val, z: aVal };
}

function axisMin(b: Bounds3D, axis: Axis3D): number {
  return axis === 'x' ? b.minX : axis === 'y' ? b.minY : b.minZ;
}

function axisMax(b: Bounds3D, axis: Axis3D): number {
  return axis === 'x' ? b.maxX : axis === 'y' ? b.maxY : b.maxZ;
}

function axisCenter(b: Bounds3D, axis: Axis3D): number {
  return axis === 'x' ? b.centerX : axis === 'y' ? b.centerY : b.centerZ;
}

function perpAxes(axis: Axis3D): readonly [Axis3D, Axis3D] {
  if (axis === 'x') return ['y', 'z'];
  if (axis === 'y') return ['x', 'z'];
  return ['x', 'y'];
}

function sweepSolidAxis3D(
  self: Bounds3D,
  obs: Bounds3D,
  axis: Axis3D,
  delta: number,
): SweepCandidate3D | null {
  const absDelta = Math.abs(delta);
  const [p1, p2] = perpAxes(axis);
  const touchEps = contactEpsilon(self, obs);

  if (self.radius === undefined && obs.radius === undefined) {
    const sMinP1 = axisMin(self, p1);
    const sMaxP1 = axisMax(self, p1);
    const oMinP1 = axisMin(obs, p1);
    const oMaxP1 = axisMax(obs, p1);
    const scaleP1 = Math.max(1, Math.abs(sMinP1), Math.abs(sMaxP1));
    const epsP1 = Math.min(SWEEP_PERP_EPSILON * scaleP1, (sMaxP1 - sMinP1) * 0.25);
    if (sMaxP1 - epsP1 <= oMinP1 || oMaxP1 <= sMinP1 + epsP1) return null;

    const sMinP2 = axisMin(self, p2);
    const sMaxP2 = axisMax(self, p2);
    const oMinP2 = axisMin(obs, p2);
    const oMaxP2 = axisMax(obs, p2);
    const scaleP2 = Math.max(1, Math.abs(sMinP2), Math.abs(sMaxP2));
    const epsP2 = Math.min(SWEEP_PERP_EPSILON * scaleP2, (sMaxP2 - sMinP2) * 0.25);
    if (sMaxP2 - epsP2 <= oMinP2 || oMaxP2 <= sMinP2 + epsP2) return null;

    const sMinA = axisMin(self, axis);
    const sMaxA = axisMax(self, axis);
    const oMinA = axisMin(obs, axis);
    const oMaxA = axisMax(obs, axis);

    if (delta > 0) {
      const n = axisVector(axis, -1, 0, 0);
      if (sMaxA <= oMinA + touchEps) {
        const dist = Math.max(0, oMinA - sMaxA);
        if (dist < delta) {
          return {
            distance: dist,
            travel: dist,
            normalX: n.x,
            normalY: n.y,
            normalZ: n.z,
            preOverlap: false,
          };
        }
        return null;
      }
      if (sMinA >= oMaxA - touchEps) return null;
      const pushNeg = sMaxA - oMinA;
      const pushPos = oMaxA - sMinA;
      if (pushNeg <= pushPos) {
        return {
          distance: 0,
          travel: 0,
          normalX: n.x,
          normalY: n.y,
          normalZ: n.z,
          preOverlap: true,
        };
      }
      return null;
    }

    const n = axisVector(axis, 1, 0, 0);
    if (sMinA >= oMaxA - touchEps) {
      const dist = Math.max(0, sMinA - oMaxA);
      if (dist < absDelta) {
        return {
          distance: dist,
          travel: -dist,
          normalX: n.x,
          normalY: n.y,
          normalZ: n.z,
          preOverlap: false,
        };
      }
      return null;
    }
    if (sMaxA <= oMinA + touchEps) return null;
    const pushNeg = sMaxA - oMinA;
    const pushPos = oMaxA - sMinA;
    if (pushPos <= pushNeg) {
      return {
        distance: 0,
        travel: 0,
        normalX: n.x,
        normalY: n.y,
        normalZ: n.z,
        preOverlap: true,
      };
    }
    return null;
  }

  if (self.radius !== undefined && obs.radius !== undefined) {
    const sumR = self.radius + obs.radius;
    if (sumR <= 0) return null;
    const vx = axis === 'x' ? delta : 0;
    const vy = axis === 'y' ? delta : 0;
    const vz = axis === 'z' ? delta : 0;
    const rx = self.centerX - obs.centerX;
    const ry = self.centerY - obs.centerY;
    const rz = self.centerZ - obs.centerZ;
    const a = vx * vx + vy * vy + vz * vz;
    const b = rx * vx + ry * vy + rz * vz;
    const c = rx * rx + ry * ry + rz * rz - sumR * sumR;

    if (c < 0) {
      if (b >= 0) return null;
      const dist = Math.hypot(rx, ry, rz);
      if (sumR - dist <= touchEps) {
        const fallback = axisVector(axis, delta > 0 ? -1 : 1, 0, 0);
        return {
          distance: 0,
          travel: 0,
          normalX: dist > 1e-12 ? rx / dist : fallback.x,
          normalY: dist > 1e-12 ? ry / dist : fallback.y,
          normalZ: dist > 1e-12 ? rz / dist : fallback.z,
          preOverlap: false,
        };
      }
      return { distance: 0, travel: 0, normalX: 0, normalY: 0, normalZ: 0, preOverlap: true };
    }
    if (b >= 0) return null;
    const disc = b * b - a * c;
    if (disc <= 0) return null;

    const t = Math.max(0, (-b - Math.sqrt(disc)) / a);
    if (t >= 1) return null;

    const hitRx = rx + t * vx;
    const hitRy = ry + t * vy;
    const hitRz = rz + t * vz;
    const len = Math.hypot(hitRx, hitRy, hitRz);
    const fallback = axisVector(axis, delta > 0 ? -1 : 1, 0, 0);
    const normalX = len > 1e-12 ? hitRx / len : fallback.x;
    const normalY = len > 1e-12 ? hitRy / len : fallback.y;
    const normalZ = len > 1e-12 ? hitRz / len : fallback.z;
    return {
      distance: t * absDelta,
      travel: t * delta,
      normalX,
      normalY,
      normalZ,
      preOverlap: false,
    };
  }

  // box vs sphere 单轴扫掠：垂直于运动轴的两个分量固定，问题化简为球心沿单轴与扩展区间求首次接触。
  const selfIsSphere = self.radius !== undefined;
  const sphere = selfIsSphere ? self : obs;
  const box = selfIsSphere ? obs : self;
  const r = sphere.radius!;
  if (r <= 0) return null;
  const sphereDelta = selfIsSphere ? delta : -delta;

  const spP1 = axisCenter(sphere, p1);
  const spP2 = axisCenter(sphere, p2);
  const closestP1 = Math.max(axisMin(box, p1), Math.min(axisMax(box, p1), spP1));
  const closestP2 = Math.max(axisMin(box, p2), Math.min(axisMax(box, p2), spP2));
  const dP1 = spP1 - closestP1;
  const dP2 = spP2 - closestP2;
  const perpDistSq = dP1 * dP1 + dP2 * dP2;
  // 垂直平面距离接近球半径时视为贴面相切，防止球体贴地/贴墙水平滑动时被 Float32 舍入卡住。
  const perpR = r - Math.min(touchEps, r * 0.25);
  if (perpDistSq >= perpR * perpR) return null;
  const chordSq = r * r - perpDistSq;
  if (chordSq <= 1e-18) return null;

  const halfChord = Math.sqrt(chordSq);
  const extMinA = axisMin(box, axis) - halfChord;
  const extMaxA = axisMax(box, axis) + halfChord;
  const spA = axisCenter(sphere, axis);

  if (sphereDelta > 0) {
    if (spA <= extMinA + touchEps) {
      const dist = Math.max(0, extMinA - spA);
      if (dist < absDelta) {
        const sign = selfIsSphere ? 1 : -1;
        const n = axisVector(axis, (-halfChord / r) * sign, (dP1 / r) * sign, (dP2 / r) * sign);
        return {
          distance: dist,
          travel: delta > 0 ? dist : -dist,
          normalX: n.x,
          normalY: n.y,
          normalZ: n.z,
          preOverlap: false,
        };
      }
      return null;
    }
    if (spA >= extMaxA - touchEps) return null;
    if (spA - extMinA <= extMaxA - spA) {
      return { distance: 0, travel: 0, normalX: 0, normalY: 0, normalZ: 0, preOverlap: true };
    }
    return null;
  }

  if (spA >= extMaxA - touchEps) {
    const dist = Math.max(0, spA - extMaxA);
    if (dist < absDelta) {
      const sign = selfIsSphere ? 1 : -1;
      const n = axisVector(axis, (halfChord / r) * sign, (dP1 / r) * sign, (dP2 / r) * sign);
      return {
        distance: dist,
        travel: delta > 0 ? dist : -dist,
        normalX: n.x,
        normalY: n.y,
        normalZ: n.z,
        preOverlap: false,
      };
    }
    return null;
  }
  if (spA <= extMinA + touchEps) return null;
  if (extMaxA - spA <= spA - extMinA) {
    return { distance: 0, travel: 0, normalX: 0, normalY: 0, normalZ: 0, preOverlap: true };
  }
  return null;
}

/**
 * Moves an entity by world-space displacement `(dx, dy, dz)` using per-axis swept
 * first-contact resolution (X, then Z, then Y) followed by iterative MTV separation.
 * In right-handed 3D (+Y up), floor contacts report `normalY > 0.5` (`grounded: true`)
 * and ceiling contacts report `normalY < -0.5` (`hitCeiling: true`).
 */
export function moveAndSlide3D(
  world: World,
  entity: Entity,
  dx: number,
  dy: number,
  dz: number,
  options: MoveAndSlide3DOptions = {},
): MoveAndSlide3DResult {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    throw new Error('Invalid moveAndSlide3D delta');
  }
  if (options.maxIterations !== undefined && !Number.isFinite(options.maxIterations)) {
    throw new Error('Invalid moveAndSlide3D options');
  }

  world.require(entity, Collider3D);
  const transform = world.get(entity, Transform3D);
  if (!transform) {
    throw new Error('Entity requires Transform3D');
  }

  const solidMask = options.solidMask ?? ~0;
  const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 4));

  // 移动主体不读取可能过期的帧缓存，并在存在父节点时提前校验父矩阵可逆性。
  const selfResolve = createTransform3DResolver(world);
  let invParentMatrix: Mat4 | undefined;
  if (transform.parent !== undefined) {
    const inverted = mat4Invert(selfResolve(transform.parent));
    if (!inverted) {
      throw new Error('Parent Transform3D matrix is not invertible');
    }
    invParentMatrix = inverted;
  }
  const selfMatrix = selfResolve(entity);
  const initialWorldX = selfMatrix[12]!;
  const initialWorldY = selfMatrix[13]!;
  const initialWorldZ = selfMatrix[14]!;
  const selfBounds = buildBounds3D(world, entity, selfResolve);

  const otherResolve = createTransform3DResolver(world, options.cache);
  const solids: Bounds3D[] = [];
  for (const other of world.query(Collider3D)) {
    if (sameEntity(other, entity)) continue;
    const otherBounds = buildBounds3D(world, other, otherResolve);
    if (!otherBounds.solid) continue;
    if ((otherBounds.group & solidMask) !== 0) {
      solids.push(otherBounds);
    }
  }

  let grounded = false;
  let hitCeiling = false;
  let hitWall = false;
  const contacts: CollisionContact3D[] = [];
  let totalWorldDx = 0;
  let totalWorldDy = 0;
  let totalWorldDz = 0;

  const applyWorldDelta = (mx: number, my: number, mz: number): void => {
    totalWorldDx += mx;
    totalWorldDy += my;
    totalWorldDz += mz;
    shiftBounds3D(selfBounds, mx, my, mz);
  };

  const recordFlags = (contact: CollisionContact3D): void => {
    if (contact.normalY > 0.5) grounded = true;
    if (contact.normalY < -0.5) hitCeiling = true;
    if (contact.normalX * contact.normalX + contact.normalZ * contact.normalZ > 0.25) {
      hitWall = true;
    }
  };

  const resolveStep = (): void => {
    for (let iter = 0; iter < maxIterations; iter++) {
      let deepest: CollisionContact3D | null = null;

      for (let i = 0; i < solids.length; i++) {
        const obs = solids[i]!;
        if (
          obs.minX >= selfBounds.maxX ||
          selfBounds.minX >= obs.maxX ||
          obs.minY >= selfBounds.maxY ||
          selfBounds.minY >= obs.maxY ||
          obs.minZ >= selfBounds.maxZ ||
          selfBounds.minZ >= obs.maxZ
        ) {
          continue;
        }
        const contact = computeContact3D(selfBounds, obs);
        if (contact && (!deepest || contact.penetration > deepest.penetration)) {
          deepest = contact;
        }
      }

      if (!deepest) break;

      applyWorldDelta(deepest.mtvX, deepest.mtvY, deepest.mtvZ);
      contacts.push(deepest);
      recordFlags(deepest);
    }
  };

  const sweepAxis = (axis: Axis3D, delta: number): void => {
    const absDelta = Math.abs(delta);
    let best: SweepCandidate3D | null = null;
    let bestEntity: Entity | undefined;

    for (let i = 0; i < solids.length; i++) {
      const obs = solids[i]!;
      const candidate = sweepSolidAxis3D(selfBounds, obs, axis, delta);
      if (!candidate) continue;
      if (
        !best ||
        candidate.distance < best.distance ||
        (candidate.distance === best.distance && candidate.preOverlap && !best.preOverlap)
      ) {
        best = candidate;
        bestEntity = obs.entity;
      }
    }

    if (!best) {
      applyWorldDelta(
        axis === 'x' ? delta : 0,
        axis === 'y' ? delta : 0,
        axis === 'z' ? delta : 0,
      );
      resolveStep();
      return;
    }

    if (best.preOverlap) {
      resolveStep();
      return;
    }

    applyWorldDelta(
      axis === 'x' ? best.travel : 0,
      axis === 'y' ? best.travel : 0,
      axis === 'z' ? best.travel : 0,
    );
    const remaining = absDelta - best.distance;
    const contact: CollisionContact3D = {
      a: selfBounds.entity,
      b: bestEntity!,
      normalX: best.normalX,
      normalY: best.normalY,
      normalZ: best.normalZ,
      penetration: remaining,
      mtvX: best.normalX * remaining,
      mtvY: best.normalY * remaining,
      mtvZ: best.normalZ * remaining,
    };
    contacts.push(contact);
    recordFlags(contact);
    resolveStep();
  };

  // 先消除初始穿透，避免垂直方向轻微预重叠在单轴扫掠时直接丢弃切向位移。
  resolveStep();

  // 按 X -> Z -> Y 顺序执行单轴防穿透扫掠，保证水平贴墙滑动与垂直落地稳定。
  if (dx !== 0) {
    sweepAxis('x', dx);
  }
  if (dz !== 0) {
    sweepAxis('z', dz);
  }
  if (dy !== 0) {
    sweepAxis('y', dy);
  }

  if (totalWorldDx !== 0 || totalWorldDy !== 0 || totalWorldDz !== 0) {
    if (invParentMatrix) {
      const localDelta = mat4TransformDirection(invParentMatrix, {
        x: totalWorldDx,
        y: totalWorldDy,
        z: totalWorldDz,
      });
      transform.x += localDelta.x;
      transform.y += localDelta.y;
      transform.z += localDelta.z;
    } else {
      transform.x += totalWorldDx;
      transform.y += totalWorldDy;
      transform.z += totalWorldDz;
    }
  }

  // 清空帧缓存，避免移动实体的后代节点读取到过期世界矩阵。
  if (options.cache) {
    options.cache.clear();
  }

  return {
    x: initialWorldX + totalWorldDx,
    y: initialWorldY + totalWorldDy,
    z: initialWorldZ + totalWorldDz,
    grounded,
    hitCeiling,
    hitWall,
    contacts,
  };
}

function intersectRayAabb3D(
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDistance: number,
  bounds: Bounds3D,
): RaycastHit3D | null {
  let tMinX: number;
  let tMaxX: number;
  let nx = 0;

  if (Math.abs(dirX) < 1e-12) {
    if (ox < bounds.minX || ox > bounds.maxX) return null;
    tMinX = -Infinity;
    tMaxX = Infinity;
  } else {
    const invDx = 1 / dirX;
    const t1 = (bounds.minX - ox) * invDx;
    const t2 = (bounds.maxX - ox) * invDx;
    // 按射线方向符号决定入射面法线，避免零厚度 AABB (t1 === t2) 沿负向命中时法线反转。
    if (invDx >= 0) {
      tMinX = t1;
      tMaxX = t2;
      nx = -1;
    } else {
      tMinX = t2;
      tMaxX = t1;
      nx = 1;
    }
  }

  let tMinY: number;
  let tMaxY: number;
  let ny = 0;

  if (Math.abs(dirY) < 1e-12) {
    if (oy < bounds.minY || oy > bounds.maxY) return null;
    tMinY = -Infinity;
    tMaxY = Infinity;
  } else {
    const invDy = 1 / dirY;
    const t1 = (bounds.minY - oy) * invDy;
    const t2 = (bounds.maxY - oy) * invDy;
    if (invDy >= 0) {
      tMinY = t1;
      tMaxY = t2;
      ny = -1;
    } else {
      tMinY = t2;
      tMaxY = t1;
      ny = 1;
    }
  }

  let tMinZ: number;
  let tMaxZ: number;
  let nz = 0;

  if (Math.abs(dirZ) < 1e-12) {
    if (oz < bounds.minZ || oz > bounds.maxZ) return null;
    tMinZ = -Infinity;
    tMaxZ = Infinity;
  } else {
    const invDz = 1 / dirZ;
    const t1 = (bounds.minZ - oz) * invDz;
    const t2 = (bounds.maxZ - oz) * invDz;
    if (invDz >= 0) {
      tMinZ = t1;
      tMaxZ = t2;
      nz = -1;
    } else {
      tMinZ = t2;
      tMaxZ = t1;
      nz = 1;
    }
  }

  const tEnter = Math.max(tMinX, tMinY, tMinZ);
  const tExit = Math.min(tMaxX, tMaxY, tMaxZ);
  if (tExit < 0 || tEnter > tExit || tEnter > maxDistance) return null;

  if (tEnter < 0) {
    return {
      entity: bounds.entity,
      distance: 0,
      point: { x: ox, y: oy, z: oz },
      normal: { x: -dirX, y: -dirY, z: -dirZ },
    };
  }

  const rawNx = tMinX === tEnter ? nx : 0;
  const rawNy = tMinY === tEnter ? ny : 0;
  const rawNz = tMinZ === tEnter ? nz : 0;
  const nLen = Math.hypot(rawNx, rawNy, rawNz);

  return {
    entity: bounds.entity,
    distance: tEnter,
    point: {
      x: ox + dirX * tEnter,
      y: oy + dirY * tEnter,
      z: oz + dirZ * tEnter,
    },
    normal:
      nLen > 0
        ? { x: rawNx / nLen, y: rawNy / nLen, z: rawNz / nLen }
        : { x: -dirX, y: -dirY, z: -dirZ },
  };
}

function intersectRaySphere3D(
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDistance: number,
  bounds: Bounds3D,
): RaycastHit3D | null {
  const r = bounds.radius!;
  const mx = ox - bounds.centerX;
  const my = oy - bounds.centerY;
  const mz = oz - bounds.centerZ;
  const b = mx * dirX + my * dirY + mz * dirZ;
  const c = mx * mx + my * my + mz * mz - r * r;

  if (c > 0 && b > 0) return null;
  const disc = b * b - c;
  if (disc < 0) return null;

  const t = -b - Math.sqrt(disc);
  if (t > maxDistance) return null;

  if (t < 0) {
    const dist = Math.hypot(mx, my, mz);
    return {
      entity: bounds.entity,
      distance: 0,
      point: { x: ox, y: oy, z: oz },
      normal:
        dist > 1e-12
          ? { x: mx / dist, y: my / dist, z: mz / dist }
          : { x: -dirX, y: -dirY, z: -dirZ },
    };
  }

  const px = ox + dirX * t;
  const py = oy + dirY * t;
  const pz = oz + dirZ * t;
  const nx = px - bounds.centerX;
  const ny = py - bounds.centerY;
  const nz = pz - bounds.centerZ;
  const nLen = Math.hypot(nx, ny, nz);

  return {
    entity: bounds.entity,
    distance: t,
    point: { x: px, y: py, z: pz },
    normal:
      nLen > 1e-12
        ? { x: nx / nLen, y: ny / nLen, z: nz / nLen }
        : { x: -dirX, y: -dirY, z: -dirZ },
  };
}

/**
 * Casts a 3D ray (e.g. from `Camera3D.screenToRay(...)`) against all matching 3D colliders.
 * Returns hits sorted by ascending distance (nearest only unless `options.all` is true).
 */
export function raycast3D(
  world: World,
  ray: Ray3,
  maxDistance: number,
  options: Raycast3DOptions = {},
): RaycastHit3D[] {
  const { origin, direction } = ray;
  if (
    !Number.isFinite(origin.x) ||
    !Number.isFinite(origin.y) ||
    !Number.isFinite(origin.z) ||
    !Number.isFinite(direction.x) ||
    !Number.isFinite(direction.y) ||
    !Number.isFinite(direction.z) ||
    !Number.isFinite(maxDistance)
  ) {
    throw new Error('Invalid raycast parameters');
  }

  if (maxDistance <= 0) return [];
  const len = Math.hypot(direction.x, direction.y, direction.z);
  if (len < 1e-12) return [];

  const invLen = 1 / len;
  const dirX = direction.x * invLen;
  const dirY = direction.y * invLen;
  const dirZ = direction.z * invLen;
  const mask = options.mask ?? ~0;
  const ignore = options.ignore;
  const hits: RaycastHit3D[] = [];

  for (const bounds of collectBounds3D(world, options.cache)) {
    if (ignore !== undefined && sameEntity(bounds.entity, ignore)) continue;
    if (!(bounds.group & mask)) continue;

    const hit =
      bounds.radius !== undefined
        ? intersectRaySphere3D(origin.x, origin.y, origin.z, dirX, dirY, dirZ, maxDistance, bounds)
        : intersectRayAabb3D(origin.x, origin.y, origin.z, dirX, dirY, dirZ, maxDistance, bounds);
    if (hit) hits.push(hit);
  }

  hits.sort((a, b) => a.distance - b.distance);
  if (options.all) return hits;
  return hits.length > 0 ? [hits[0]!] : [];
}
