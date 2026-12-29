import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Position2D, type Point } from './components.js';
import {
  createTransformResolver,
  inverse,
  Transform2D,
  TransformFrameCache,
  type Matrix2D,
} from './features.js';
import {
  buildWorldColliderShape,
  Collider2D,
  computeShapeContact,
  getWorldSpatialIndex,
  sameEntity,
  SpatialIndex2D,
  type CollisionContact,
  type ContactMode,
  type RaycastHit,
  type SpatialBroadphaseMode,
  type SpatialIndexOptions,
  type SpatialIndexStats,
  type WorldColliderKind,
  type WorldColliderShape,
} from './spatial-index.js';

export {
  getWorldSpatialIndex,
  SpatialIndex2D,
  type CollisionContact,
  type ContactMode,
  type RaycastHit,
  type SpatialBroadphaseMode,
  type SpatialIndexOptions,
  type SpatialIndexStats,
  type WorldColliderKind,
  type WorldColliderShape,
};

export interface DetectCollisionContactsOptions {
  readonly cache?: TransformFrameCache;
  /** Contact inclusion semantics. Default: 'penetrating' (0.6.0 compatible). */
  readonly contactMode?: ContactMode;
  /** Optional shared SpatialIndex2D instance (defaults to the per-World shared index). */
  readonly spatialIndex?: SpatialIndex2D;
  /** Set false when the caller already synced `spatialIndex` for the current state. Default: true. */
  readonly autoSync?: boolean;
}

export interface MoveAndSlideOptions {
  readonly solidMask?: number;
  readonly oneWayMask?: number;
  readonly maxIterations?: number;
  readonly cache?: TransformFrameCache;
  /** Optional shared SpatialIndex2D instance (defaults to the per-World shared index). */
  readonly spatialIndex?: SpatialIndex2D;
  /** Set false when the caller already synced `spatialIndex` for the current state. Default: true. */
  readonly autoSync?: boolean;
}

export interface MoveAndSlideResult {
  /** Resolved world-space X coordinate of the entity origin. */
  readonly x: number;
  /** Resolved world-space Y coordinate of the entity origin. */
  readonly y: number;
  readonly grounded: boolean;
  readonly hitCeiling: boolean;
  readonly hitWallLeft: boolean;
  readonly hitWallRight: boolean;
  readonly contacts: readonly CollisionContact[];
}

export interface RaycastOptions {
  readonly mask?: number;
  readonly ignore?: Entity;
  readonly all?: boolean;
  readonly cache?: TransformFrameCache;
  /** Optional shared SpatialIndex2D instance (defaults to the per-World shared index). */
  readonly spatialIndex?: SpatialIndex2D;
  /** Set false when the caller already synced `spatialIndex` for the current state. Default: true. */
  readonly autoSync?: boolean;
}

const EPS = 1e-12;
const TOUCH_EPS = 1e-11;
const RESOLVE_EPS = 1e-10;
const ONE_WAY_EPSILON = 1e-3;
const SWEEP_PERP_EPSILON = 1e-9;

// moveAndSlide 为纯同步无回调过程，复用模块级临时缓冲区可避免每帧数十次高频调用产生 GC 压力。
const scratchRawCandidates: WorldColliderShape[] = [];
const scratchSolids: WorldColliderShape[] = [];
const scratchOneWays: WorldColliderShape[] = [];
const scratchSlideNormalsX: number[] = [];
const scratchSlideNormalsY: number[] = [];

interface MutableWorldShape {
  readonly entity: Entity;
  readonly kind: WorldColliderKind;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  centerX: number;
  centerY: number;
  readonly radius: number | undefined;
  readonly vertices: number[] | undefined;
  readonly axes: readonly number[] | undefined;
  readonly slabBounds: number[] | undefined;
  readonly group: number;
  readonly mask: number;
  readonly isStatic: boolean;
}

interface SweepCandidate {
  readonly t: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly preOverlap: boolean;
}

function toMutableShape(shape: WorldColliderShape): MutableWorldShape {
  return {
    entity: shape.entity,
    kind: shape.kind,
    minX: shape.minX,
    maxX: shape.maxX,
    minY: shape.minY,
    maxY: shape.maxY,
    centerX: shape.centerX,
    centerY: shape.centerY,
    radius: shape.radius,
    vertices: shape.vertices ? [...shape.vertices] : undefined,
    axes: shape.axes,
    slabBounds: shape.slabBounds ? [...shape.slabBounds] : undefined,
    group: shape.group,
    mask: shape.mask,
    isStatic: shape.isStatic,
  };
}

function shiftMutableShape(shape: MutableWorldShape, dx: number, dy: number): void {
  shape.minX += dx;
  shape.maxX += dx;
  shape.minY += dy;
  shape.maxY += dy;
  shape.centerX += dx;
  shape.centerY += dy;

  if (shape.vertices) {
    for (let i = 0; i < shape.vertices.length; i += 2) {
      shape.vertices[i] = shape.vertices[i]! + dx;
      shape.vertices[i + 1] = shape.vertices[i + 1]! + dy;
    }
  }
  if (shape.axes && shape.slabBounds) {
    const d0 = dx * shape.axes[0]! + dy * shape.axes[1]!;
    const d1 = dx * shape.axes[2]! + dy * shape.axes[3]!;
    shape.slabBounds[0] = shape.slabBounds[0]! + d0;
    shape.slabBounds[1] = shape.slabBounds[1]! + d0;
    shape.slabBounds[2] = shape.slabBounds[2]! + d1;
    shape.slabBounds[3] = shape.slabBounds[3]! + d1;
  }
}

function projectShapeOntoAxis(
  shape: WorldColliderShape,
  nx: number,
  ny: number,
): [number, number] {
  if (shape.kind === 'aabb') {
    const p0 = shape.minX * nx + shape.minY * ny;
    const p1 = shape.maxX * nx + shape.minY * ny;
    const p2 = shape.maxX * nx + shape.maxY * ny;
    const p3 = shape.minX * nx + shape.maxY * ny;
    return [Math.min(p0, p1, p2, p3), Math.max(p0, p1, p2, p3)];
  }
  const verts = shape.vertices!;
  let min = verts[0]! * nx + verts[1]! * ny;
  let max = min;
  for (let i = 2; i < verts.length; i += 2) {
    const p = verts[i]! * nx + verts[i + 1]! * ny;
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return [min, max];
}

function sweepPolygonVsPolygon(
  self: WorldColliderShape,
  obs: WorldColliderShape,
  vx: number,
  vy: number,
): SweepCandidate | null {
  let tFirst = -Infinity;
  let tLast = 1;
  let hitNx = 0;
  let hitNy = 0;
  let hasEntryAxis = false;

  const testAxis = (
    nx: number,
    ny: number,
    minA: number,
    maxA: number,
    minB: number,
    maxB: number,
  ): boolean => {
    const vProj = vx * nx + vy * ny;

    if (maxA <= minB + TOUCH_EPS) {
      if (vProj <= TOUCH_EPS) return false;
      const gap = minB - maxA;
      const t0 = gap > 0 ? gap / vProj : 0;
      const t1 = (maxB - minA) / vProj;
      if (t0 > tFirst) {
        tFirst = t0;
        hitNx = -nx;
        hitNy = -ny;
        hasEntryAxis = true;
      }
      if (t1 < tLast) tLast = t1;
    } else if (minA >= maxB - TOUCH_EPS) {
      if (vProj >= -TOUCH_EPS) return false;
      const gap = maxB - minA;
      const t0 = gap < 0 ? gap / vProj : 0;
      const t1 = (minB - maxA) / vProj;
      if (t0 > tFirst) {
        tFirst = t0;
        hitNx = nx;
        hitNy = ny;
        hasEntryAxis = true;
      }
      if (t1 < tLast) tLast = t1;
    } else {
      if (vProj > EPS) {
        const t1 = (maxB - minA) / vProj;
        if (t1 < tLast) tLast = t1;
      } else if (vProj < -EPS) {
        const t1 = (minB - maxA) / vProj;
        if (t1 < tLast) tLast = t1;
      }
    }

    if (tFirst >= 1 || tLast <= 0 || tFirst > tLast) return false;
    return true;
  };

  if (self.kind === 'aabb' && obs.kind === 'aabb') {
    if (!testAxis(1, 0, self.minX, self.maxX, obs.minX, obs.maxX)) return null;
    if (!testAxis(0, 1, self.minY, self.maxY, obs.minY, obs.maxY)) return null;
  } else {
    if (self.kind === 'aabb') {
      if (!testAxis(1, 0, self.minX, self.maxX, obs.minX, obs.maxX)) return null;
      if (!testAxis(0, 1, self.minY, self.maxY, obs.minY, obs.maxY)) return null;
    } else {
      const axesA = self.axes!;
      const slabsA = self.slabBounds!;
      const [bMin0, bMax0] = projectShapeOntoAxis(obs, axesA[0]!, axesA[1]!);
      if (!testAxis(axesA[0]!, axesA[1]!, slabsA[0]!, slabsA[1]!, bMin0, bMax0)) return null;
      const [bMin1, bMax1] = projectShapeOntoAxis(obs, axesA[2]!, axesA[3]!);
      if (!testAxis(axesA[2]!, axesA[3]!, slabsA[2]!, slabsA[3]!, bMin1, bMax1)) return null;
    }

    if (obs.kind === 'aabb') {
      if (!testAxis(1, 0, self.minX, self.maxX, obs.minX, obs.maxX)) return null;
      if (!testAxis(0, 1, self.minY, self.maxY, obs.minY, obs.maxY)) return null;
    } else {
      const axesB = obs.axes!;
      const slabsB = obs.slabBounds!;
      const [aMin0, aMax0] = projectShapeOntoAxis(self, axesB[0]!, axesB[1]!);
      if (!testAxis(axesB[0]!, axesB[1]!, aMin0, aMax0, slabsB[0]!, slabsB[1]!)) return null;
      const [aMin1, aMax1] = projectShapeOntoAxis(self, axesB[2]!, axesB[3]!);
      if (!testAxis(axesB[2]!, axesB[3]!, aMin1, aMax1, slabsB[2]!, slabsB[3]!)) return null;
    }
  }

  if (hasEntryAxis) {
    if (tFirst >= tLast - EPS || tFirst < 0 || tFirst >= 1) return null;
    return { t: tFirst, normalX: hitNx, normalY: hitNy, preOverlap: false };
  }

  const contact = computeShapeContact(self, obs, 'penetrating');
  if (!contact || contact.penetration <= RESOLVE_EPS) return null;
  if (vx * contact.normalX + vy * contact.normalY < -EPS) {
    return { t: 0, normalX: contact.normalX, normalY: contact.normalY, preOverlap: true };
  }
  return null;
}

function sweepCircleVsCircle(
  self: WorldColliderShape,
  obs: WorldColliderShape,
  vx: number,
  vy: number,
): SweepCandidate | null {
  const sumR = self.radius! + obs.radius!;
  if (sumR <= 0) return null;
  const rx = self.centerX - obs.centerX;
  const ry = self.centerY - obs.centerY;
  const a = vx * vx + vy * vy;
  if (a <= EPS * EPS) return null;
  const b = rx * vx + ry * vy;
  const c = rx * rx + ry * ry - sumR * sumR;
  const touchTol = TOUCH_EPS * (sumR + 1);

  if (c < -touchTol) {
    if (b < -EPS) {
      const dist = Math.hypot(rx, ry);
      return {
        t: 0,
        normalX: dist > EPS ? rx / dist : 1,
        normalY: dist > EPS ? ry / dist : 0,
        preOverlap: true,
      };
    }
    return null;
  }

  if (b >= -EPS) return null;

  if (c <= touchTol) {
    const dist = Math.hypot(rx, ry);
    const invV = 1 / Math.sqrt(a);
    return {
      t: 0,
      normalX: dist > EPS ? rx / dist : -vx * invV,
      normalY: dist > EPS ? ry / dist : -vy * invV,
      preOverlap: false,
    };
  }

  const disc = b * b - a * c;
  if (disc <= 0) return null;

  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0 || t >= 1) return null;

  const hx = rx + t * vx;
  const hy = ry + t * vy;
  const hLen = Math.hypot(hx, hy);
  return {
    t,
    normalX: hLen > EPS ? hx / hLen : 1,
    normalY: hLen > EPS ? hy / hLen : 0,
    preOverlap: false,
  };
}

function sweepCircleVsPolygon(
  circle: WorldColliderShape,
  poly: WorldColliderShape,
  vx: number,
  vy: number,
  flipNormal: boolean,
): SweepCandidate | null {
  const vLenSq = vx * vx + vy * vy;
  if (vLenSq <= EPS * EPS) return null;

  const preContact = computeShapeContact(circle, poly, 'penetrating');
  if (preContact && preContact.penetration > RESOLVE_EPS) {
    if (vx * preContact.normalX + vy * preContact.normalY < -EPS) {
      return {
        t: 0,
        normalX: flipNormal ? -preContact.normalX : preContact.normalX,
        normalY: flipNormal ? -preContact.normalY : preContact.normalY,
        preOverlap: true,
      };
    }
    return null;
  }

  const r = circle.radius!;
  const cx = circle.centerX;
  const cy = circle.centerY;
  const invV = 1 / Math.sqrt(vLenSq);

  let bestT = 1;
  let bestNx = 0;
  let bestNy = 0;
  let found = false;

  // 将圆与凸多边形扫掠等价为射线与 Minkowski 膨胀圆角多边形（偏移边 + 顶点圆）求最近交点。
  const testOffsetEdge = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    nx: number,
    ny: number,
  ): void => {
    const denom = vx * nx + vy * ny;
    if (denom >= -EPS) return;
    const ox = ax + nx * r;
    const oy = ay + ny * r;
    const signedDist = (cx - ox) * nx + (cy - oy) * ny;
    if (signedDist < -TOUCH_EPS) return;
    const t = signedDist <= 0 ? 0 : -signedDist / denom;
    if (t >= bestT) return;

    const hx = cx + t * vx;
    const hy = cy + t * vy;
    const ex = bx - ax;
    const ey = by - ay;
    const eLenSq = ex * ex + ey * ey;
    const proj = (hx - ox) * ex + (hy - oy) * ey;
    const edgeTol = TOUCH_EPS * Math.sqrt(eLenSq);
    if (proj >= -edgeTol && proj <= eLenSq + edgeTol) {
      bestT = t;
      bestNx = nx;
      bestNy = ny;
      found = true;
    }
  };

  const testVertexCircle = (px: number, py: number): void => {
    if (r <= 0) return;
    const rx = cx - px;
    const ry = cy - py;
    const b = rx * vx + ry * vy;
    if (b >= -EPS) return;
    const c = rx * rx + ry * ry - r * r;
    const touchTol = TOUCH_EPS * (r + 1);
    if (c <= touchTol && c >= -touchTol) {
      if (0 < bestT) {
        const d = Math.hypot(rx, ry);
        bestT = 0;
        bestNx = d > EPS ? rx / d : -vx * invV;
        bestNy = d > EPS ? ry / d : -vy * invV;
        found = true;
      }
      return;
    }
    if (c <= 0) return;
    const disc = b * b - vLenSq * c;
    if (disc <= 0) return;
    const t = (-b - Math.sqrt(disc)) / vLenSq;
    if (t < 0 || t >= bestT) return;
    const hx = rx + t * vx;
    const hy = ry + t * vy;
    const d = Math.hypot(hx, hy);
    bestT = t;
    bestNx = d > EPS ? hx / d : -vx * invV;
    bestNy = d > EPS ? hy / d : -vy * invV;
    found = true;
  };

  if (poly.kind === 'aabb') {
    const x0 = poly.minX;
    const y0 = poly.minY;
    const x1 = poly.maxX;
    const y1 = poly.maxY;
    testOffsetEdge(x0, y0, x1, y0, 0, -1);
    testOffsetEdge(x1, y0, x1, y1, 1, 0);
    testOffsetEdge(x1, y1, x0, y1, 0, 1);
    testOffsetEdge(x0, y1, x0, y0, -1, 0);
    testVertexCircle(x0, y0);
    testVertexCircle(x1, y0);
    testVertexCircle(x1, y1);
    testVertexCircle(x0, y1);
  } else {
    const verts = poly.vertices!;
    const axes = poly.axes!;
    if (verts.length === 4) {
      testOffsetEdge(verts[0]!, verts[1]!, verts[2]!, verts[3]!, axes[0]!, axes[1]!);
      testOffsetEdge(verts[2]!, verts[3]!, verts[0]!, verts[1]!, -axes[0]!, -axes[1]!);
      testVertexCircle(verts[0]!, verts[1]!);
      testVertexCircle(verts[2]!, verts[3]!);
    } else {
      testOffsetEdge(verts[0]!, verts[1]!, verts[2]!, verts[3]!, axes[0]!, axes[1]!);
      testOffsetEdge(verts[2]!, verts[3]!, verts[4]!, verts[5]!, axes[2]!, axes[3]!);
      testOffsetEdge(verts[4]!, verts[5]!, verts[6]!, verts[7]!, -axes[0]!, -axes[1]!);
      testOffsetEdge(verts[6]!, verts[7]!, verts[0]!, verts[1]!, -axes[2]!, -axes[3]!);
      testVertexCircle(verts[0]!, verts[1]!);
      testVertexCircle(verts[2]!, verts[3]!);
      testVertexCircle(verts[4]!, verts[5]!);
      testVertexCircle(verts[6]!, verts[7]!);
    }
  }

  if (!found) return null;
  return {
    t: bestT,
    normalX: flipNormal ? -bestNx : bestNx,
    normalY: flipNormal ? -bestNy : bestNy,
    preOverlap: false,
  };
}

function sweepShapeVsSolid(
  self: WorldColliderShape,
  obs: WorldColliderShape,
  vx: number,
  vy: number,
): SweepCandidate | null {
  if (self.kind === 'circle' && obs.kind === 'circle') {
    return sweepCircleVsCircle(self, obs, vx, vy);
  }
  if (self.kind === 'circle') {
    return sweepCircleVsPolygon(self, obs, vx, vy, false);
  }
  if (obs.kind === 'circle') {
    return sweepCircleVsPolygon(obs, self, -vx, -vy, true);
  }
  return sweepPolygonVsPolygon(self, obs, vx, vy);
}

/**
 * Detects collider contacts with MTV normals using the shared SpatialIndex2D and exact OBB/quad SAT.
 * Defaults to `contactMode: 'penetrating'` for 0.6.0 compatibility; pass `{ contactMode: 'touching' }`
 * to match inclusive touching semantics identically with `detectCollisions`.
 */
export function detectCollisionContacts(
  world: World,
  cacheOrOptions?: TransformFrameCache | DetectCollisionContactsOptions,
): CollisionContact[] {
  const isCache = cacheOrOptions instanceof TransformFrameCache;
  const cache = isCache ? cacheOrOptions : cacheOrOptions?.cache;
  const contactMode: ContactMode = isCache
    ? 'penetrating'
    : (cacheOrOptions?.contactMode ?? 'penetrating');
  const spatialIndex = isCache ? undefined : cacheOrOptions?.spatialIndex;
  const autoSync = isCache ? undefined : cacheOrOptions?.autoSync;

  const index = spatialIndex ?? getWorldSpatialIndex(world);
  if (autoSync !== false) {
    index.sync(world, cache);
  }
  return index.detectContacts(contactMode);
}

/**
 * Moves an entity by world-space displacement (dx, dy) using 2D swept first-contact sliding
 * and iterative MTV depenetration against solid (AABB/Circle/OBB/sheared quad) and one-way colliders.
 * Incrementally invalidates `TransformFrameCache` and `SpatialIndex2D` ONLY when final motion is non-zero.
 */
export function moveAndSlide(
  world: World,
  entity: Entity,
  dx: number,
  dy: number,
  options: MoveAndSlideOptions = {},
): MoveAndSlideResult {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    throw new Error('Invalid moveAndSlide delta');
  }

  const collider = world.require(entity, Collider2D);
  const transform = world.get(entity, Transform2D);
  const position = transform ? undefined : world.get(entity, Position2D);
  const target = transform ?? position;
  if (!target) throw new Error('Entity requires Transform2D or Position2D');

  const solidMask = options.solidMask ?? ~0;
  const oneWayMask = options.oneWayMask ?? 0;
  const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 4));
  const queryMask = solidMask | oneWayMask;

  // 独立解析运动实体自身矩阵（不读可能过期的缓存），并校验父变换可逆性。
  const selfResolve = createTransformResolver(world);
  let invParentMatrix: Matrix2D | undefined;
  if (transform?.parent !== undefined) {
    invParentMatrix = inverse(selfResolve(transform.parent));
  }
  const selfMatrix = selfResolve(entity);
  const initialWorldX = selfMatrix[4];
  const initialWorldY = selfMatrix[5];
  const selfShape = toMutableShape(buildWorldColliderShape(entity, collider, selfMatrix, false));
  const prevBottom = selfShape.maxY;

  const spatialIndex = options.spatialIndex ?? getWorldSpatialIndex(world);
  if (options.autoSync !== false) {
    spatialIndex.sync(world, options.cache);
  }

  const rawCandidates = scratchRawCandidates;
  const solids = scratchSolids;
  const oneWays = scratchOneWays;
  rawCandidates.length = 0;
  solids.length = 0;
  oneWays.length = 0;
  scratchSlideNormalsX.length = 0;
  scratchSlideNormalsY.length = 0;

  let qMinX = Infinity;
  let qMaxX = -Infinity;
  let qMinY = Infinity;
  let qMaxY = -Infinity;

  try {
    const fetchCandidates = (minX: number, minY: number, maxX: number, maxY: number): void => {
      qMinX = minX;
      qMinY = minY;
      qMaxX = maxX;
      qMaxY = maxY;
      solids.length = 0;
      oneWays.length = 0;
      if (queryMask === 0) return;

      spatialIndex.queryAabbCandidates(minX, minY, maxX, maxY, queryMask, rawCandidates);
      for (let i = 0; i < rawCandidates.length; i++) {
        const obs = rawCandidates[i]!;
        if (sameEntity(obs.entity, entity)) continue;
        const isOneWay = oneWayMask !== 0 && (obs.group & oneWayMask) !== 0;
        if (isOneWay) {
          // 单向平台仅在向下运动且起始底边不低于平台顶边时阻挡。
          if (dy >= 0 && prevBottom <= obs.minY + ONE_WAY_EPSILON) {
            oneWays.push(obs);
          }
          continue;
        }
        if ((obs.group & solidMask) !== 0) {
          solids.push(obs);
        }
      }
    };

    const initialReach = Math.hypot(dx, dy) + 1;
    fetchCandidates(
      selfShape.minX - initialReach,
      selfShape.minY - initialReach,
      selfShape.maxX + initialReach,
      selfShape.maxY + initialReach,
    );

    const ensureCandidatesCover = (remX: number, remY: number): void => {
      const reach = Math.hypot(remX, remY);
      const needMinX = Math.min(selfShape.minX, selfShape.minX + remX) - reach;
      const needMaxX = Math.max(selfShape.maxX, selfShape.maxX + remX) + reach;
      const needMinY = Math.min(selfShape.minY, selfShape.minY + remY) - reach;
      const needMaxY = Math.max(selfShape.maxY, selfShape.maxY + remY) + reach;
      if (needMinX < qMinX || needMaxX > qMaxX || needMinY < qMinY || needMaxY > qMaxY) {
        const expand = reach + 8;
        fetchCandidates(
          Math.min(qMinX, needMinX - expand),
          Math.min(qMinY, needMinY - expand),
          Math.max(qMaxX, needMaxX + expand),
          Math.max(qMaxY, needMaxY + expand),
        );
      }
    };

    let grounded = false;
    let hitCeiling = false;
    let hitWallLeft = false;
    let hitWallRight = false;
    const contacts: CollisionContact[] = [];
    let totalWorldDx = 0;
    let totalWorldDy = 0;

    const applyWorldDelta = (mx: number, my: number): void => {
      totalWorldDx += mx;
      totalWorldDy += my;
      shiftMutableShape(selfShape, mx, my);
    };

    const recordFlags = (contact: CollisionContact): void => {
      if (contact.normalY < -0.5) grounded = true;
      if (contact.normalY > 0.5) hitCeiling = true;
      if (contact.normalX > 0.5) hitWallLeft = true;
      if (contact.normalX < -0.5) hitWallRight = true;
    };

    const resolveStep = (includeOneWay: boolean): void => {
      for (let iter = 0; iter < maxIterations; iter++) {
        ensureCandidatesCover(0, 0);
        let deepest: CollisionContact | null = null;

        for (let i = 0; i < solids.length; i++) {
          const obs = solids[i]!;
          if (
            obs.minX >= selfShape.maxX ||
            selfShape.minX >= obs.maxX ||
            obs.minY >= selfShape.maxY ||
            selfShape.minY >= obs.maxY
          ) {
            continue;
          }
          const contact = computeShapeContact(selfShape, obs, 'penetrating');
          if (
            contact &&
            contact.penetration > RESOLVE_EPS &&
            (!deepest || contact.penetration > deepest.penetration)
          ) {
            deepest = contact;
          }
        }

        if (includeOneWay) {
          for (let i = 0; i < oneWays.length; i++) {
            const obs = oneWays[i]!;
            if (obs.minX >= selfShape.maxX || selfShape.minX >= obs.maxX) continue;
            const penetration = selfShape.maxY - obs.minY;
            if (penetration <= RESOLVE_EPS) continue;
            const contact: CollisionContact = {
              a: selfShape.entity,
              b: obs.entity,
              normalX: 0,
              normalY: -1,
              penetration,
              mtvX: 0,
              mtvY: -penetration,
            };
            if (!deepest || contact.penetration > deepest.penetration) {
              deepest = contact;
            }
          }
        }

        if (!deepest) break;

        applyWorldDelta(deepest.mtvX, deepest.mtvY);
        contacts.push(deepest);
        recordFlags(deepest);
      }
    };

    if (dx !== 0 || dy !== 0) {
      let remX = dx;
      let remY = dy;
      const maxSlideSteps = Math.max(4, maxIterations + 2);

      for (let step = 0; step < maxSlideSteps; step++) {
        if (remX * remX + remY * remY <= 1e-18) break;
        ensureCandidatesCover(remX, remY);

        let best: SweepCandidate | null = null;
        let bestEntity: Entity | undefined;

        for (let i = 0; i < solids.length; i++) {
          const obs = solids[i]!;
          const candidate = sweepShapeVsSolid(selfShape, obs, remX, remY);
          if (!candidate) continue;
          if (
            !best ||
            candidate.t < best.t - EPS ||
            (Math.abs(candidate.t - best.t) <= EPS && candidate.preOverlap && !best.preOverlap)
          ) {
            best = candidate;
            bestEntity = obs.entity;
          }
        }

        if (remY > EPS && oneWays.length > 0) {
          const epsX = Math.min(SWEEP_PERP_EPSILON, (selfShape.maxX - selfShape.minX) * 0.25);
          for (let i = 0; i < oneWays.length; i++) {
            const obs = oneWays[i]!;
            const rawDist = obs.minY - selfShape.maxY;
            if (rawDist < -TOUCH_EPS) {
              if (selfShape.maxX - epsX <= obs.minX || obs.maxX <= selfShape.minX + epsX) continue;
              const candidate: SweepCandidate = {
                t: 0,
                normalX: 0,
                normalY: -1,
                preOverlap: true,
              };
              if (!best || candidate.t < best.t - EPS || (Math.abs(candidate.t - best.t) <= EPS && !best.preOverlap)) {
                best = candidate;
                bestEntity = obs.entity;
              }
              continue;
            }
            const t = rawDist > 0 ? rawDist / remY : 0;
            if (t >= 1) continue;
            const hitMinX = selfShape.minX + t * remX;
            const hitMaxX = selfShape.maxX + t * remX;
            if (hitMaxX - epsX <= obs.minX || obs.maxX <= hitMinX + epsX) continue;
            const candidate: SweepCandidate = {
              t,
              normalX: 0,
              normalY: -1,
              preOverlap: false,
            };
            if (!best || candidate.t < best.t - EPS) {
              best = candidate;
              bestEntity = obs.entity;
            }
          }
        }

        if (!best) {
          applyWorldDelta(remX, remY);
          break;
        }

        if (best.preOverlap) {
          resolveStep(dy >= 0);
          continue;
        }

        if (best.t > 0) {
          applyWorldDelta(remX * best.t, remY * best.t);
        }

        const leftX = remX * (1 - best.t);
        const leftY = remY * (1 - best.t);
        const dot = leftX * best.normalX + leftY * best.normalY;
        const blocked = dot < 0 ? -dot : 0;

        const contact: CollisionContact = {
          a: selfShape.entity,
          b: bestEntity!,
          normalX: best.normalX,
          normalY: best.normalY,
          penetration: blocked,
          mtvX: best.normalX * blocked,
          mtvY: best.normalY * blocked,
        };
        contacts.push(contact);
        recordFlags(contact);

        // 沿命中平面的切向投影剩余位移，支持斜面/OBB 平滑滑动。
        const nextX = leftX - dot * best.normalX;
        const nextY = leftY - dot * best.normalY;

        let wedged = false;
        for (let k = 0; k < scratchSlideNormalsX.length; k++) {
          if (nextX * scratchSlideNormalsX[k]! + nextY * scratchSlideNormalsY[k]! < -EPS) {
            wedged = true;
            break;
          }
        }
        if (wedged) break;

        scratchSlideNormalsX.push(best.normalX);
        scratchSlideNormalsY.push(best.normalY);
        remX = nextX;
        remY = nextY;
      }

      resolveStep(dy >= 0);
    } else {
      resolveStep(true);
    }

    const moved = totalWorldDx !== 0 || totalWorldDy !== 0;
    if (moved) {
      if (invParentMatrix) {
        target.x += invParentMatrix[0] * totalWorldDx + invParentMatrix[2] * totalWorldDy;
        target.y += invParentMatrix[1] * totalWorldDx + invParentMatrix[3] * totalWorldDy;
      } else {
        target.x += totalWorldDx;
        target.y += totalWorldDy;
      }

      // 仅在最终位移非零时按实体增量失效缓存与空间索引（含子孙 Collider），零位移时绝不清空共享 TransformFrameCache。
      options.cache?.invalidateSubtree(entity);
      spatialIndex.updateSubtree(world, entity);
    }

    return {
      x: initialWorldX + totalWorldDx,
      y: initialWorldY + totalWorldDy,
      grounded,
      hitCeiling,
      hitWallLeft,
      hitWallRight,
      contacts,
    };
  } finally {
    rawCandidates.length = 0;
    solids.length = 0;
    oneWays.length = 0;
    scratchSlideNormalsX.length = 0;
    scratchSlideNormalsY.length = 0;
  }
}

/**
 * Casts a 2D ray against matching colliders using the shared SpatialIndex2D and exact OBB/quad intersection.
 * Returns hits sorted by ascending distance (nearest only unless options.all is true).
 */
export function raycast2D(
  world: World,
  origin: Point,
  direction: Point,
  maxDistance: number,
  options: RaycastOptions = {},
): RaycastHit[] {
  if (
    !Number.isFinite(origin.x) ||
    !Number.isFinite(origin.y) ||
    !Number.isFinite(direction.x) ||
    !Number.isFinite(direction.y) ||
    !Number.isFinite(maxDistance)
  ) {
    throw new Error('Invalid raycast parameters');
  }

  if (maxDistance <= 0) return [];
  const len = Math.hypot(direction.x, direction.y);
  if (len < EPS) return [];

  const index = options.spatialIndex ?? getWorldSpatialIndex(world);
  if (options.autoSync !== false) {
    index.sync(world, options.cache);
  }
  return index.raycast(origin, direction, maxDistance, options);
}
