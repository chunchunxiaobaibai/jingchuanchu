import { component, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Position2D, type Point } from './components.js';
import {
  createTransformResolver,
  Transform2D,
  type Matrix2D,
  type TransformFrameCache,
} from './features.js';

export type Collider = (
  { kind: 'rect'; width: number; height: number } | { kind: 'circle'; radius: number }
) & {
  offsetX?: number;
  offsetY?: number;
  group?: number;
  mask?: number;
  /** Optional static hint allowing SpatialIndex2D to route this collider into StaticGrid. */
  static?: boolean;
};

export const Collider2D = component<Collider>('Collider2D');

/** Explicit contact inclusion mode shared across collision detection and physics contact queries. */
export type ContactMode = 'touching' | 'penetrating';

export interface CollisionPair {
  a: Entity;
  b: Entity;
}

export interface CollisionContact {
  readonly a: Entity;
  readonly b: Entity;
  /** Unit normal pointing from b toward a. */
  readonly normalX: number;
  readonly normalY: number;
  readonly penetration: number;
  /** Minimum translation vector to separate a out of b: (normalX * penetration, normalY * penetration). */
  readonly mtvX: number;
  readonly mtvY: number;
}

export interface RaycastHit {
  readonly entity: Entity;
  readonly distance: number;
  readonly pointX: number;
  readonly pointY: number;
  readonly normalX: number;
  readonly normalY: number;
}

export type WorldColliderKind = 'circle' | 'aabb' | 'polygon';

/**
 * Unified world-space collider representation shared by collision detection,
 * spatial queries, raycasting, and moveAndSlide narrow-phase solvers.
 */
export interface WorldColliderShape {
  readonly entity: Entity;
  readonly kind: WorldColliderKind;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly centerX: number;
  readonly centerY: number;
  /** World-space enclosing radius for circles; undefined for AABB and polygon shapes. */
  readonly radius: number | undefined;
  /**
   * World-space vertices [x0, y0, ...] in positive orientation (4 vertices for OBB/sheared quad,
   * 2 vertices for a rotated degenerate line segment); undefined for circle and AABB.
   */
  readonly vertices: readonly number[] | undefined;
  /** Unit SAT axis normals [ax0, ay0, ax1, ay1] for polygon shapes; undefined otherwise. */
  readonly axes: readonly number[] | undefined;
  /** Precomputed polygon projection intervals [min0, max0, min1, max1] along `axes`. */
  readonly slabBounds: readonly number[] | undefined;
  readonly group: number;
  readonly mask: number;
  readonly isStatic: boolean;
}

export type SpatialBroadphaseMode = 'sap' | 'grid';

export interface SpatialIndexOptions {
  /** Cell size in world units for StaticGrid. Default: 64. */
  readonly staticCellSize?: number;
  /** Cell size in world units for DynamicFine. Default: 32. */
  readonly dynamicFineCellSize?: number;
  /** Cell size in world units for DynamicCoarse. Default: 128. */
  readonly dynamicCoarseCellSize?: number;
  /** Maximum AABB extent routed to DynamicFine. Default: dynamicFineCellSize (32). */
  readonly dynamicFineMaxExtent?: number;
  /** Maximum cell count before routing an entry to ExceptionalBounds. Default: 16. */
  readonly maxCellsPerEntry?: number;
  /** Switch from grid to SAP when indexed entity count <= this value. Default: 48. */
  readonly sapEnterThreshold?: number;
  /** Switch from SAP to grid when indexed entity count >= this value. Default: 96. */
  readonly sapExitThreshold?: number;
  /** Optional collider group bitmask automatically classified as static. */
  readonly staticMask?: number;
  /** Optional predicate classifying colliders as static. */
  readonly isStatic?: (entity: Entity, collider: Collider) => boolean;
}

export interface SpatialIndexStats {
  readonly total: number;
  readonly staticGrid: number;
  readonly dynamicFine: number;
  readonly dynamicCoarse: number;
  readonly staticExceptional: number;
  readonly dynamicExceptional: number;
  readonly broadphaseMode: SpatialBroadphaseMode;
  readonly staticVersion: number;
  readonly staticCacheHits: number;
  readonly fullScanFallbacks: number;
}

export interface SpatialIndexQueryOptions {
  readonly mask?: number;
  readonly contactMode?: ContactMode;
}

export interface SpatialIndexRaycastOptions {
  readonly mask?: number;
  readonly ignore?: Entity;
  readonly all?: boolean;
}

const EPS = 1e-12;
const TOUCH_EPS = 1e-11;
const MAX_CELL_COORD = 0x1ffffff;
const CELL_KEY_OFFSET = 0x2000000;
const CELL_KEY_STRIDE = 0x4000000;
const MAX_GRID_QUERY_CELLS = 256;

const DEFAULT_STATIC_CELL_SIZE = 64;
const DEFAULT_DYNAMIC_FINE_CELL_SIZE = 32;
const DEFAULT_DYNAMIC_COARSE_CELL_SIZE = 128;
const DEFAULT_MAX_CELLS_PER_ENTRY = 16;
const DEFAULT_SAP_ENTER_THRESHOLD = 48;
const DEFAULT_SAP_EXIT_THRESHOLD = 96;

const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

export function sameEntity(a: Entity, b: Entity): boolean {
  return (
    a === b ||
    (a.worldId === b.worldId && a.index === b.index && a.generation === b.generation)
  );
}

function makeCellKey(cx: number, cy: number): number {
  return (cx + CELL_KEY_OFFSET) * CELL_KEY_STRIDE + (cy + CELL_KEY_OFFSET);
}

function isSafeCellRange(minCx: number, maxCx: number, minCy: number, maxCy: number): boolean {
  return (
    minCx >= -MAX_CELL_COORD &&
    maxCx <= MAX_CELL_COORD &&
    minCy >= -MAX_CELL_COORD &&
    maxCy <= MAX_CELL_COORD
  );
}

/**
 * Builds the canonical world-space collider shape for circle, AABB, OBB,
 * or non-uniformly scaled sheared parallelogram colliders.
 */
export function buildWorldColliderShape(
  entity: Entity,
  collider: Collider,
  matrix: Matrix2D,
  isStatic = false,
): WorldColliderShape {
  const offsetX = collider.offsetX ?? 0;
  const offsetY = collider.offsetY ?? 0;
  const group = collider.group ?? 1;
  const mask = collider.mask ?? -1;

  const m0 = matrix[0];
  const m1 = matrix[1];
  const m2 = matrix[2];
  const m3 = matrix[3];
  const m4 = matrix[4];
  const m5 = matrix[5];

  const originX = m0 * offsetX + m2 * offsetY + m4;
  const originY = m1 * offsetX + m3 * offsetY + m5;

  if (collider.kind === 'circle') {
    if (!Number.isFinite(collider.radius) || collider.radius < 0) {
      throw new Error('Invalid collider radius');
    }
    const a = m0 * m0 + m1 * m1;
    const b = m2 * m2 + m3 * m3;
    const c = m0 * m2 + m1 * m3;
    const disc = Math.sqrt(Math.max(0, (a - b) * (a - b) + 4 * c * c));
    const radius = collider.radius * Math.sqrt(Math.max(0, (a + b + disc) * 0.5));
    return {
      entity,
      kind: 'circle',
      minX: originX - radius,
      maxX: originX + radius,
      minY: originY - radius,
      maxY: originY + radius,
      centerX: originX,
      centerY: originY,
      radius,
      vertices: undefined,
      axes: undefined,
      slabBounds: undefined,
      group,
      mask,
      isStatic,
    };
  }

  if (
    !Number.isFinite(collider.width) ||
    collider.width < 0 ||
    !Number.isFinite(collider.height) ||
    collider.height < 0
  ) {
    throw new Error('Invalid collider dimensions');
  }

  const right = offsetX + collider.width;
  const bottom = offsetY + collider.height;
  const x0 = originX;
  const y0 = originY;
  const x1 = m0 * right + m2 * offsetY + m4;
  const y1 = m1 * right + m3 * offsetY + m5;
  const x2 = m0 * right + m2 * bottom + m4;
  const y2 = m1 * right + m3 * bottom + m5;
  const x3 = m0 * offsetX + m2 * bottom + m4;
  const y3 = m1 * offsetX + m3 * bottom + m5;

  const minX = Math.min(x0, x1, x2, x3);
  const maxX = Math.max(x0, x1, x2, x3);
  const minY = Math.min(y0, y1, y2, y3);
  const maxY = Math.max(y0, y1, y2, y3);
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;

  const ux = m0 * collider.width;
  const uy = m1 * collider.width;
  const vx = m2 * collider.height;
  const vy = m3 * collider.height;
  const uLen = Math.hypot(ux, uy);
  const vLen = Math.hypot(vx, vy);

  const uAxisAligned = uLen <= EPS || Math.abs(ux) <= EPS * uLen || Math.abs(uy) <= EPS * uLen;
  const vAxisAligned = vLen <= EPS || Math.abs(vx) <= EPS * vLen || Math.abs(vy) <= EPS * vLen;

  if (uAxisAligned && vAxisAligned) {
    return {
      entity,
      kind: 'aabb',
      minX,
      maxX,
      minY,
      maxY,
      centerX,
      centerY,
      radius: undefined,
      vertices: undefined,
      axes: undefined,
      slabBounds: undefined,
      group,
      mask,
      isStatic,
    };
  }

  // 非轴对齐矩形退化为线段时（零宽/零高或奇异缩放），保留精确的 2 顶点旋转线段表示。
  const det = ux * vy - uy * vx;
  if (Math.abs(det) <= EPS * uLen * vLen) {
    const useU = uLen >= vLen;
    const len = useU ? uLen : vLen;
    const tx = (useU ? ux : vx) / len;
    const ty = (useU ? uy : vy) / len;
    const nx = ty;
    const ny = -tx;

    const p0 = x0 * tx + y0 * ty;
    const p1 = x1 * tx + y1 * ty;
    const p2 = x2 * tx + y2 * ty;
    const p3 = x3 * tx + y3 * ty;

    let minT = p0;
    let sx0 = x0;
    let sy0 = y0;
    let maxT = p0;
    let sx1 = x0;
    let sy1 = y0;

    if (p1 < minT) {
      minT = p1;
      sx0 = x1;
      sy0 = y1;
    }
    if (p1 > maxT) {
      maxT = p1;
      sx1 = x1;
      sy1 = y1;
    }
    if (p2 < minT) {
      minT = p2;
      sx0 = x2;
      sy0 = y2;
    }
    if (p2 > maxT) {
      maxT = p2;
      sx1 = x2;
      sy1 = y2;
    }
    if (p3 < minT) {
      minT = p3;
      sx0 = x3;
      sy0 = y3;
    }
    if (p3 > maxT) {
      maxT = p3;
      sx1 = x3;
      sy1 = y3;
    }

    const nProj = sx0 * nx + sy0 * ny;
    return {
      entity,
      kind: 'polygon',
      minX,
      maxX,
      minY,
      maxY,
      centerX,
      centerY,
      radius: undefined,
      vertices: [sx0, sy0, sx1, sy1],
      axes: [nx, ny, tx, ty],
      slabBounds: [nProj, nProj, minT, maxT],
      group,
      mask,
      isStatic,
    };
  }

  // 负缩放翻转绕序时交换 p1 与 p3，统一保证正定向，使 (ey, -ex) 恒指向凸四边形外侧。
  const vertices: readonly number[] =
    det > 0 ? [x0, y0, x1, y1, x2, y2, x3, y3] : [x0, y0, x3, y3, x2, y2, x1, y1];

  const e0x = vertices[2]! - vertices[0]!;
  const e0y = vertices[3]! - vertices[1]!;
  const e0Len = Math.hypot(e0x, e0y);
  const ax0 = e0y / e0Len;
  const ay0 = -e0x / e0Len;

  const e1x = vertices[4]! - vertices[2]!;
  const e1y = vertices[5]! - vertices[3]!;
  const e1Len = Math.hypot(e1x, e1y);
  const ax1 = e1y / e1Len;
  const ay1 = -e1x / e1Len;

  const a00 = vertices[0]! * ax0 + vertices[1]! * ay0;
  const a01 = vertices[2]! * ax0 + vertices[3]! * ay0;
  const a02 = vertices[4]! * ax0 + vertices[5]! * ay0;
  const a03 = vertices[6]! * ax0 + vertices[7]! * ay0;
  const min0 = Math.min(a00, a01, a02, a03);
  const max0 = Math.max(a00, a01, a02, a03);

  const a10 = vertices[0]! * ax1 + vertices[1]! * ay1;
  const a11 = vertices[2]! * ax1 + vertices[3]! * ay1;
  const a12 = vertices[4]! * ax1 + vertices[5]! * ay1;
  const a13 = vertices[6]! * ax1 + vertices[7]! * ay1;
  const min1 = Math.min(a10, a11, a12, a13);
  const max1 = Math.max(a10, a11, a12, a13);

  return {
    entity,
    kind: 'polygon',
    minX,
    maxX,
    minY,
    maxY,
    centerX,
    centerY,
    radius: undefined,
    vertices,
    axes: [ax0, ay0, ax1, ay1],
    slabBounds: [min0, max0, min1, max1],
    group,
    mask,
    isStatic,
  };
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

function computePolygonVsPolygonContact(
  a: WorldColliderShape,
  b: WorldColliderShape,
  mode: ContactMode,
): CollisionContact | null {
  const penetrating = mode === 'penetrating';
  let bestPen = Infinity;
  let bestNx = 1;
  let bestNy = 0;

  const testAxis = (
    nx: number,
    ny: number,
    minA: number,
    maxA: number,
    minB: number,
    maxB: number,
  ): boolean => {
    const pushNeg = maxA - minB;
    const pushPos = maxB - minA;
    if (penetrating) {
      if (pushNeg <= EPS || pushPos <= EPS) return false;
    } else {
      if (pushNeg < -TOUCH_EPS || pushPos < -TOUCH_EPS) return false;
    }

    let axisPen: number;
    let dirX: number;
    let dirY: number;
    if (pushNeg < pushPos) {
      axisPen = pushNeg > 0 ? pushNeg : 0;
      dirX = -nx;
      dirY = -ny;
    } else {
      axisPen = pushPos > 0 ? pushPos : 0;
      dirX = nx;
      dirY = ny;
    }

    if (axisPen < bestPen) {
      bestPen = axisPen;
      bestNx = dirX;
      bestNy = dirY;
    }
    return true;
  };

  if (a.kind === 'aabb') {
    if (!testAxis(1, 0, a.minX, a.maxX, b.minX, b.maxX)) return null;
    if (!testAxis(0, 1, a.minY, a.maxY, b.minY, b.maxY)) return null;
  } else {
    const axesA = a.axes!;
    const slabsA = a.slabBounds!;
    const [bMin0, bMax0] = projectShapeOntoAxis(b, axesA[0]!, axesA[1]!);
    if (!testAxis(axesA[0]!, axesA[1]!, slabsA[0]!, slabsA[1]!, bMin0, bMax0)) return null;
    const [bMin1, bMax1] = projectShapeOntoAxis(b, axesA[2]!, axesA[3]!);
    if (!testAxis(axesA[2]!, axesA[3]!, slabsA[2]!, slabsA[3]!, bMin1, bMax1)) return null;
  }

  if (b.kind === 'aabb') {
    if (!testAxis(1, 0, a.minX, a.maxX, b.minX, b.maxX)) return null;
    if (!testAxis(0, 1, a.minY, a.maxY, b.minY, b.maxY)) return null;
  } else {
    const axesB = b.axes!;
    const slabsB = b.slabBounds!;
    const [aMin0, aMax0] = projectShapeOntoAxis(a, axesB[0]!, axesB[1]!);
    if (!testAxis(axesB[0]!, axesB[1]!, aMin0, aMax0, slabsB[0]!, slabsB[1]!)) return null;
    const [aMin1, aMax1] = projectShapeOntoAxis(a, axesB[2]!, axesB[3]!);
    if (!testAxis(axesB[2]!, axesB[3]!, aMin1, aMax1, slabsB[2]!, slabsB[3]!)) return null;
  }

  const pen = bestPen > 0 ? bestPen : 0;
  return {
    a: a.entity,
    b: b.entity,
    normalX: bestNx,
    normalY: bestNy,
    penetration: pen,
    mtvX: bestNx * pen,
    mtvY: bestNy * pen,
  };
}

function closestPointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): [number, number] {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= EPS * EPS) return [ax, ay];
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return [ax + abx * t, ay + aby * t];
}

function computePolygonVsCircleContact(
  a: WorldColliderShape,
  b: WorldColliderShape,
  mode: ContactMode,
): CollisionContact | null {
  const aIsCircle = a.kind === 'circle';
  const circle = aIsCircle ? a : b;
  const poly = aIsCircle ? b : a;
  const cx = circle.centerX;
  const cy = circle.centerY;
  const r = circle.radius!;
  const verts = poly.vertices!;
  const axes = poly.axes!;
  const slabs = poly.slabBounds!;
  const penetrating = mode === 'penetrating';

  let normalX: number;
  let normalY: number;
  let penetration: number;

  if (verts.length === 4) {
    // 2 顶点退化旋转线段与圆求最近点。
    const [qx, qy] = closestPointOnSegment(cx, cy, verts[0]!, verts[1]!, verts[2]!, verts[3]!);
    const dx = cx - qx;
    const dy = cy - qy;
    const distSq = dx * dx + dy * dy;
    const dist = Math.sqrt(distSq);
    if (dist > EPS) {
      if (penetrating ? r - dist <= EPS : dist - r > TOUCH_EPS) return null;
      normalX = dx / dist;
      normalY = dy / dist;
      penetration = r > dist ? r - dist : 0;
    } else {
      if (penetrating && r <= EPS) return null;
      normalX = axes[0]!;
      normalY = axes[1]!;
      penetration = r;
    }
  } else {
    const ax0 = axes[0]!;
    const ay0 = axes[1]!;
    const ax1 = axes[2]!;
    const ay1 = axes[3]!;
    const p0 = cx * ax0 + cy * ay0;
    const p1 = cx * ax1 + cy * ay1;

    const d0 = p0 - slabs[1]!;
    const d1 = p1 - slabs[3]!;
    const d2 = slabs[0]! - p0;
    const d3 = slabs[2]! - p1;

    let maxSigned = d0;
    let bestNx = ax0;
    let bestNy = ay0;
    if (d1 > maxSigned) {
      maxSigned = d1;
      bestNx = ax1;
      bestNy = ay1;
    }
    if (d2 > maxSigned) {
      maxSigned = d2;
      bestNx = -ax0;
      bestNy = -ay0;
    }
    if (d3 > maxSigned) {
      maxSigned = d3;
      bestNx = -ax1;
      bestNy = -ay1;
    }

    if (maxSigned <= 0) {
      // 圆心位于凸四边形内部或边界上，沿最近边法线推出。
      penetration = -maxSigned + r;
      if (penetrating && penetration <= EPS) return null;
      normalX = bestNx;
      normalY = bestNy;
    } else {
      let bestDistSq = Infinity;
      let bestDx = 0;
      let bestDy = 0;
      for (let i = 0; i < 4; i++) {
        const i0 = i * 2;
        const i1 = ((i + 1) & 3) * 2;
        const [qx, qy] = closestPointOnSegment(
          cx,
          cy,
          verts[i0]!,
          verts[i0 + 1]!,
          verts[i1]!,
          verts[i1 + 1]!,
        );
        const dx = cx - qx;
        const dy = cy - qy;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestDx = dx;
          bestDy = dy;
        }
      }
      const dist = Math.sqrt(bestDistSq);
      if (penetrating ? r - dist <= EPS : dist - r > TOUCH_EPS) return null;
      if (dist > EPS) {
        normalX = bestDx / dist;
        normalY = bestDy / dist;
      } else {
        normalX = bestNx;
        normalY = bestNy;
      }
      penetration = r > dist ? r - dist : 0;
    }
  }

  if (!aIsCircle) {
    normalX = -normalX;
    normalY = -normalY;
  }

  return {
    a: a.entity,
    b: b.entity,
    normalX,
    normalY,
    penetration,
    mtvX: normalX * penetration,
    mtvY: normalY * penetration,
  };
}

/**
 * Unified narrow-phase contact solver with normal pointing from b toward a.
 * Supports circle, AABB, OBB, and sheared convex quad under explicit ContactMode.
 */
export function computeShapeContact(
  a: WorldColliderShape,
  b: WorldColliderShape,
  mode: ContactMode = 'penetrating',
): CollisionContact | null {
  const penetrating = mode === 'penetrating';

  if (a.kind === 'aabb' && b.kind === 'aabb') {
    const pushLeft = a.maxX - b.minX;
    const pushRight = b.maxX - a.minX;
    const pushUp = a.maxY - b.minY;
    const pushDown = b.maxY - a.minY;
    if (penetrating) {
      if (pushLeft <= 0 || pushRight <= 0 || pushUp <= 0 || pushDown <= 0) return null;
    } else {
      if (pushLeft < 0 || pushRight < 0 || pushUp < 0 || pushDown < 0) return null;
    }

    const penX = pushLeft < pushRight ? pushLeft : pushRight;
    const normalX = pushLeft < pushRight ? -1 : 1;
    const penY = pushUp < pushDown ? pushUp : pushDown;
    const normalY = pushUp < pushDown ? -1 : 1;

    if (penX < penY) {
      return {
        a: a.entity,
        b: b.entity,
        normalX,
        normalY: 0,
        penetration: penX,
        mtvX: normalX * penX,
        mtvY: 0,
      };
    }

    return {
      a: a.entity,
      b: b.entity,
      normalX: 0,
      normalY,
      penetration: penY,
      mtvX: 0,
      mtvY: normalY * penY,
    };
  }

  if (a.kind === 'circle' && b.kind === 'circle') {
    const dx = a.centerX - b.centerX;
    const dy = a.centerY - b.centerY;
    const sumR = a.radius! + b.radius!;
    const distSq = dx * dx + dy * dy;
    if (penetrating) {
      if (sumR <= 0 || distSq >= sumR * sumR) return null;
    } else {
      if (distSq > sumR * sumR) return null;
    }

    const dist = Math.sqrt(distSq);
    if (dist < 1e-9) {
      return {
        a: a.entity,
        b: b.entity,
        normalX: 1,
        normalY: 0,
        penetration: sumR,
        mtvX: sumR,
        mtvY: 0,
      };
    }

    const normalX = dx / dist;
    const normalY = dy / dist;
    const penetration = sumR > dist ? sumR - dist : 0;
    return {
      a: a.entity,
      b: b.entity,
      normalX,
      normalY,
      penetration,
      mtvX: normalX * penetration,
      mtvY: normalY * penetration,
    };
  }

  if ((a.kind === 'aabb' && b.kind === 'circle') || (a.kind === 'circle' && b.kind === 'aabb')) {
    const aIsCircle = a.kind === 'circle';
    const circle = aIsCircle ? a : b;
    const rect = aIsCircle ? b : a;
    const r = circle.radius!;

    const closestX = Math.max(rect.minX, Math.min(rect.maxX, circle.centerX));
    const closestY = Math.max(rect.minY, Math.min(rect.maxY, circle.centerY));
    const dx = circle.centerX - closestX;
    const dy = circle.centerY - closestY;
    const distSq = dx * dx + dy * dy;

    let normalX: number;
    let normalY: number;
    let penetration: number;

    if (distSq > 0) {
      if (penetrating ? distSq >= r * r : distSq > r * r) return null;
      const dist = Math.sqrt(distSq);
      normalX = dx / dist;
      normalY = dy / dist;
      penetration = r > dist ? r - dist : 0;
    } else {
      const leftDist = circle.centerX - rect.minX;
      const rightDist = rect.maxX - circle.centerX;
      const topDist = circle.centerY - rect.minY;
      const bottomDist = rect.maxY - circle.centerY;
      const minDist = Math.min(leftDist, rightDist, topDist, bottomDist);
      penetration = minDist + r;
      if (penetrating && penetration <= 0) return null;

      if (minDist === leftDist) {
        normalX = -1;
        normalY = 0;
      } else if (minDist === rightDist) {
        normalX = 1;
        normalY = 0;
      } else if (minDist === topDist) {
        normalX = 0;
        normalY = -1;
      } else {
        normalX = 0;
        normalY = 1;
      }
    }

    if (!aIsCircle) {
      normalX = -normalX;
      normalY = -normalY;
    }

    return {
      a: a.entity,
      b: b.entity,
      normalX,
      normalY,
      penetration,
      mtvX: normalX * penetration,
      mtvY: normalY * penetration,
    };
  }

  if (a.kind === 'circle' || b.kind === 'circle') {
    return computePolygonVsCircleContact(a, b, mode);
  }

  return computePolygonVsPolygonContact(a, b, mode);
}

/**
 * Boolean narrow-phase intersection test guaranteed to match `computeShapeContact(a, b, mode) !== null`.
 */
export function shapesIntersect(
  a: WorldColliderShape,
  b: WorldColliderShape,
  mode: ContactMode = 'touching',
): boolean {
  const penetrating = mode === 'penetrating';

  if (a.kind === 'aabb' && b.kind === 'aabb') {
    if (penetrating) {
      return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
    }
    return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
  }

  if (a.kind === 'circle' && b.kind === 'circle') {
    const dx = a.centerX - b.centerX;
    const dy = a.centerY - b.centerY;
    const sumR = a.radius! + b.radius!;
    if (penetrating) {
      return sumR > 0 && dx * dx + dy * dy < sumR * sumR;
    }
    return dx * dx + dy * dy <= sumR * sumR;
  }

  if ((a.kind === 'aabb' && b.kind === 'circle') || (a.kind === 'circle' && b.kind === 'aabb')) {
    const circle = a.kind === 'circle' ? a : b;
    const rect = a.kind === 'circle' ? b : a;
    const r = circle.radius!;
    const closestX = Math.max(rect.minX, Math.min(rect.maxX, circle.centerX));
    const closestY = Math.max(rect.minY, Math.min(rect.maxY, circle.centerY));
    const dx = circle.centerX - closestX;
    const dy = circle.centerY - closestY;
    const distSq = dx * dx + dy * dy;
    if (distSq > 0) {
      return penetrating ? distSq < r * r : distSq <= r * r;
    }
    if (!penetrating) return true;
    const minDist = Math.min(
      circle.centerX - rect.minX,
      rect.maxX - circle.centerX,
      circle.centerY - rect.minY,
      rect.maxY - circle.centerY,
    );
    return minDist + r > 0;
  }

  return computeShapeContact(a, b, mode) !== null;
}

/** Tests whether world point (x, y) lies inside (or on boundary in touching mode) of `shape`. */
export function pointInShape(
  x: number,
  y: number,
  shape: WorldColliderShape,
  mode: ContactMode = 'touching',
): boolean {
  const penetrating = mode === 'penetrating';
  if (shape.kind === 'aabb') {
    if (penetrating) {
      return x > shape.minX && x < shape.maxX && y > shape.minY && y < shape.maxY;
    }
    return x >= shape.minX && x <= shape.maxX && y >= shape.minY && y <= shape.maxY;
  }

  if (shape.kind === 'circle') {
    const dx = x - shape.centerX;
    const dy = y - shape.centerY;
    const rSq = shape.radius! * shape.radius!;
    return penetrating ? dx * dx + dy * dy < rSq : dx * dx + dy * dy <= rSq;
  }

  // 2 轴平面对（Slab）判定同时精确覆盖 OBB、剪切平行四边形与退化旋转线段。
  const axes = shape.axes!;
  const slabs = shape.slabBounds!;
  const p0 = x * axes[0]! + y * axes[1]!;
  const p1 = x * axes[2]! + y * axes[3]!;
  if (penetrating) {
    return (
      p0 > slabs[0]! + TOUCH_EPS &&
      p0 < slabs[1]! - TOUCH_EPS &&
      p1 > slabs[2]! + TOUCH_EPS &&
      p1 < slabs[3]! - TOUCH_EPS
    );
  }
  return (
    p0 >= slabs[0]! - TOUCH_EPS &&
    p0 <= slabs[1]! + TOUCH_EPS &&
    p1 >= slabs[2]! - TOUCH_EPS &&
    p1 <= slabs[3]! + TOUCH_EPS
  );
}

/** Exact ray intersection against circle, AABB, OBB, or sheared convex quad. */
export function raycastShape(
  ox: number,
  oy: number,
  dirX: number,
  dirY: number,
  maxDistance: number,
  shape: WorldColliderShape,
): RaycastHit | null {
  if (shape.kind === 'circle') {
    const r = shape.radius!;
    const mx = ox - shape.centerX;
    const my = oy - shape.centerY;
    const b = mx * dirX + my * dirY;
    const c = mx * mx + my * my - r * r;

    if (c > 0 && b > 0) return null;
    const disc = b * b - c;
    if (disc < 0) return null;

    const t = -b - Math.sqrt(disc);
    if (t > maxDistance) return null;

    if (t < 0) {
      const dist = Math.hypot(mx, my);
      return {
        entity: shape.entity,
        distance: 0,
        pointX: ox,
        pointY: oy,
        normalX: dist > EPS ? mx / dist : -dirX,
        normalY: dist > EPS ? my / dist : -dirY,
      };
    }

    const pointX = ox + dirX * t;
    const pointY = oy + dirY * t;
    const nx = pointX - shape.centerX;
    const ny = pointY - shape.centerY;
    const nLen = Math.hypot(nx, ny);
    return {
      entity: shape.entity,
      distance: t,
      pointX,
      pointY,
      normalX: nLen > EPS ? nx / nLen : -dirX,
      normalY: nLen > EPS ? ny / nLen : -dirY,
    };
  }

  if (shape.kind === 'aabb') {
    let tMinX: number;
    let tMaxX: number;
    let nx = 0;

    if (Math.abs(dirX) < EPS) {
      if (ox < shape.minX || ox > shape.maxX) return null;
      tMinX = -Infinity;
      tMaxX = Infinity;
    } else {
      const invDx = 1 / dirX;
      const t1 = (shape.minX - ox) * invDx;
      const t2 = (shape.maxX - ox) * invDx;
      if (t1 <= t2) {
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

    if (Math.abs(dirY) < EPS) {
      if (oy < shape.minY || oy > shape.maxY) return null;
      tMinY = -Infinity;
      tMaxY = Infinity;
    } else {
      const invDy = 1 / dirY;
      const t1 = (shape.minY - oy) * invDy;
      const t2 = (shape.maxY - oy) * invDy;
      if (t1 <= t2) {
        tMinY = t1;
        tMaxY = t2;
        ny = -1;
      } else {
        tMinY = t2;
        tMaxY = t1;
        ny = 1;
      }
    }

    const tEnter = Math.max(tMinX, tMinY);
    const tExit = Math.min(tMaxX, tMaxY);
    if (tExit < 0 || tEnter > tExit || tEnter > maxDistance) return null;

    if (tEnter < 0) {
      return {
        entity: shape.entity,
        distance: 0,
        pointX: ox,
        pointY: oy,
        normalX: -dirX,
        normalY: -dirY,
      };
    }

    let normalX: number;
    let normalY: number;
    if (tMinX > tMinY) {
      normalX = nx;
      normalY = 0;
    } else if (tMinY > tMinX) {
      normalX = 0;
      normalY = ny;
    } else {
      const len = Math.hypot(nx, ny);
      normalX = len > 0 ? nx / len : -dirX;
      normalY = len > 0 ? ny / len : -dirY;
    }

    return {
      entity: shape.entity,
      distance: tEnter,
      pointX: ox + dirX * tEnter,
      pointY: oy + dirY * tEnter,
      normalX,
      normalY,
    };
  }

  // OBB / 剪切凸四边形：利用预计算双平面对（Cyrus-Beck Slab）求精确交点与外法线。
  const axes = shape.axes!;
  const slabs = shape.slabBounds!;
  const ax0 = axes[0]!;
  const ay0 = axes[1]!;
  const ax1 = axes[2]!;
  const ay1 = axes[3]!;
  const min0 = slabs[0]!;
  const max0 = slabs[1]!;
  const min1 = slabs[2]!;
  const max1 = slabs[3]!;

  let tMin0: number;
  let tMax0: number;
  let n0x = 0;
  let n0y = 0;
  const o0 = ox * ax0 + oy * ay0;
  const d0 = dirX * ax0 + dirY * ay0;
  if (Math.abs(d0) < EPS) {
    if (o0 < min0 - TOUCH_EPS || o0 > max0 + TOUCH_EPS) return null;
    tMin0 = -Infinity;
    tMax0 = Infinity;
  } else {
    const invD0 = 1 / d0;
    const t1 = (min0 - o0) * invD0;
    const t2 = (max0 - o0) * invD0;
    if (t1 <= t2) {
      tMin0 = t1;
      tMax0 = t2;
      n0x = -ax0;
      n0y = -ay0;
    } else {
      tMin0 = t2;
      tMax0 = t1;
      n0x = ax0;
      n0y = ay0;
    }
  }

  let tMin1: number;
  let tMax1: number;
  let n1x = 0;
  let n1y = 0;
  const o1 = ox * ax1 + oy * ay1;
  const d1 = dirX * ax1 + dirY * ay1;
  if (Math.abs(d1) < EPS) {
    if (o1 < min1 - TOUCH_EPS || o1 > max1 + TOUCH_EPS) return null;
    tMin1 = -Infinity;
    tMax1 = Infinity;
  } else {
    const invD1 = 1 / d1;
    const t1 = (min1 - o1) * invD1;
    const t2 = (max1 - o1) * invD1;
    if (t1 <= t2) {
      tMin1 = t1;
      tMax1 = t2;
      n1x = -ax1;
      n1y = -ay1;
    } else {
      tMin1 = t2;
      tMax1 = t1;
      n1x = ax1;
      n1y = ay1;
    }
  }

  const tEnter = Math.max(tMin0, tMin1);
  const tExit = Math.min(tMax0, tMax1);
  if (tExit < -TOUCH_EPS || tEnter > tExit + TOUCH_EPS || tEnter > maxDistance) return null;

  if (tEnter < 0) {
    return {
      entity: shape.entity,
      distance: 0,
      pointX: ox,
      pointY: oy,
      normalX: -dirX,
      normalY: -dirY,
    };
  }

  let normalX: number;
  let normalY: number;
  if (tMin0 > tMin1 + EPS) {
    normalX = n0x;
    normalY = n0y;
  } else if (tMin1 > tMin0 + EPS) {
    normalX = n1x;
    normalY = n1y;
  } else {
    const avgX = n0x + n1x;
    const avgY = n0y + n1y;
    const len = Math.hypot(avgX, avgY);
    normalX = len > EPS ? avgX / len : -dirX;
    normalY = len > EPS ? avgY / len : -dirY;
  }

  return {
    entity: shape.entity,
    distance: tEnter,
    pointX: ox + dirX * tEnter,
    pointY: oy + dirY * tEnter,
    normalX,
    normalY,
  };
}

function rayIntersectsAabb(
  ox: number,
  oy: number,
  dirX: number,
  dirY: number,
  maxDistance: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): boolean {
  let tMin = 0;
  let tMax = maxDistance;
  if (Math.abs(dirX) < EPS) {
    if (ox < minX || ox > maxX) return false;
  } else {
    const inv = 1 / dirX;
    let t1 = (minX - ox) * inv;
    let t2 = (maxX - ox) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  if (Math.abs(dirY) < EPS) {
    if (oy < minY || oy > maxY) return false;
  } else {
    const inv = 1 / dirY;
    let t1 = (minY - oy) * inv;
    let t2 = (maxY - oy) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return tMax >= 0 && tMin <= maxDistance;
}

type PartitionKind =
  | 'static-grid'
  | 'dynamic-fine'
  | 'dynamic-coarse'
  | 'static-exceptional'
  | 'dynamic-exceptional';

interface IndexEntry {
  entity: Entity;
  entityIndex: number;
  entityGeneration: number;
  denseSlot: number;
  layerSlot: number;
  shape: WorldColliderShape;
  partition: PartitionKind;
  minCx: number;
  maxCx: number;
  minCy: number;
  maxCy: number;
  m0: number;
  m1: number;
  m2: number;
  m3: number;
  m4: number;
  m5: number;
  colliderKind: 'rect' | 'circle';
  dimA: number;
  dimB: number;
  offsetX: number;
  offsetY: number;
  group: number;
  mask: number;
  isStatic: boolean;
  hasParent: boolean;
  dirty: boolean;
  seenStamp: number;
  queryStamp: number;
}

interface GridBucket {
  readonly cx: number;
  readonly cy: number;
  readonly entries: IndexEntry[];
}

class UniformGridLayer {
  readonly invCellSize: number;
  readonly cells = new Map<number, GridBucket>();
  readonly entries: IndexEntry[] = [];

  constructor(readonly cellSize: number) {
    this.invCellSize = 1 / cellSize;
  }

  insert(entry: IndexEntry, minCx: number, maxCx: number, minCy: number, maxCy: number): void {
    entry.layerSlot = this.entries.length;
    this.entries.push(entry);
    entry.minCx = minCx;
    entry.maxCx = maxCx;
    entry.minCy = minCy;
    entry.maxCy = maxCy;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = makeCellKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = { cx, cy, entries: [] };
          this.cells.set(key, bucket);
        }
        bucket.entries.push(entry);
      }
    }
  }

  updateCells(entry: IndexEntry, minCx: number, maxCx: number, minCy: number, maxCy: number): void {
    if (
      entry.minCx === minCx &&
      entry.maxCx === maxCx &&
      entry.minCy === minCy &&
      entry.maxCy === maxCy
    ) {
      return;
    }
    this.removeFromCells(entry);
    entry.minCx = minCx;
    entry.maxCx = maxCx;
    entry.minCy = minCy;
    entry.maxCy = maxCy;
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = makeCellKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = { cx, cy, entries: [] };
          this.cells.set(key, bucket);
        }
        bucket.entries.push(entry);
      }
    }
  }

  remove(entry: IndexEntry): void {
    this.removeFromCells(entry);
    const slot = entry.layerSlot;
    const last = this.entries.length - 1;
    if (slot >= 0 && slot <= last) {
      if (slot !== last) {
        const moved = this.entries[last]!;
        this.entries[slot] = moved;
        moved.layerSlot = slot;
      }
      this.entries.pop();
    }
    entry.layerSlot = -1;
  }

  clear(): void {
    this.cells.clear();
    this.entries.length = 0;
  }

  private removeFromCells(entry: IndexEntry): void {
    for (let cx = entry.minCx; cx <= entry.maxCx; cx++) {
      for (let cy = entry.minCy; cy <= entry.maxCy; cy++) {
        const key = makeCellKey(cx, cy);
        const bucket = this.cells.get(key);
        if (!bucket) continue;
        const list = bucket.entries;
        const idx = list.indexOf(entry);
        if (idx !== -1) {
          const last = list.length - 1;
          if (idx !== last) list[idx] = list[last]!;
          list.pop();
          if (list.length === 0) this.cells.delete(key);
        }
      }
    }
  }
}

function removeFromEntryList(list: IndexEntry[], entry: IndexEntry): void {
  const slot = entry.layerSlot;
  const last = list.length - 1;
  if (slot >= 0 && slot <= last) {
    if (slot !== last) {
      const moved = list[last]!;
      list[slot] = moved;
      moved.layerSlot = slot;
    }
    list.pop();
  }
  entry.layerSlot = -1;
}

/**
 * Shared two-level spatial index (ADR-08):
 * StaticGrid (64px) + DynamicFine (32px) + DynamicCoarse (128px) + ExceptionalBounds
 * with small-scene SAP hysteresis (enter <= 48, exit >= 96).
 */
export class SpatialIndex2D {
  private readonly staticCellSize: number;
  private readonly dynamicFineCellSize: number;
  private readonly dynamicCoarseCellSize: number;
  private readonly dynamicFineMaxExtent: number;
  private readonly maxCellsPerEntry: number;
  private readonly sapEnterThreshold: number;
  private readonly sapExitThreshold: number;
  private readonly staticMask: number | undefined;
  private readonly isStaticPredicate: ((entity: Entity, collider: Collider) => boolean) | undefined;

  private readonly staticGrid: UniformGridLayer;
  private readonly dynamicFine: UniformGridLayer;
  private readonly dynamicCoarse: UniformGridLayer;
  private readonly staticExceptional: IndexEntry[] = [];
  private readonly dynamicExceptional: IndexEntry[] = [];

  private readonly entries: IndexEntry[] = [];
  private readonly entriesByIndex: Array<IndexEntry | undefined> = [];
  private readonly staticOverrides = new Map<number, { generation: number; isStatic: boolean }>();

  private boundWorld: World | undefined;
  private unsubscribeDestroy: (() => void) | undefined;
  private mode: SpatialBroadphaseMode = 'sap';

  private syncStamp = 0;
  private queryStamp = 0;
  private staticVersion = 0;
  private cachedStaticPairVersion = -1;
  private readonly cachedStaticPairs: Array<readonly [IndexEntry, IndexEntry]> = [];
  private staticCacheHits = 0;
  private fullScanFallbacks = 0;
  private hasHierarchyEntities = false;

  constructor(options: SpatialIndexOptions = {}) {
    this.staticCellSize = Math.max(8, options.staticCellSize ?? DEFAULT_STATIC_CELL_SIZE);
    this.dynamicFineCellSize = Math.max(
      4,
      options.dynamicFineCellSize ?? DEFAULT_DYNAMIC_FINE_CELL_SIZE,
    );
    this.dynamicCoarseCellSize = Math.max(
      this.dynamicFineCellSize,
      options.dynamicCoarseCellSize ?? DEFAULT_DYNAMIC_COARSE_CELL_SIZE,
    );
    this.dynamicFineMaxExtent = Math.max(
      0,
      options.dynamicFineMaxExtent ?? this.dynamicFineCellSize,
    );
    this.maxCellsPerEntry = Math.max(1, Math.floor(options.maxCellsPerEntry ?? DEFAULT_MAX_CELLS_PER_ENTRY));
    this.sapEnterThreshold = Math.max(0, Math.floor(options.sapEnterThreshold ?? DEFAULT_SAP_ENTER_THRESHOLD));
    this.sapExitThreshold = Math.max(
      this.sapEnterThreshold + 1,
      Math.floor(options.sapExitThreshold ?? DEFAULT_SAP_EXIT_THRESHOLD),
    );
    this.staticMask = options.staticMask;
    this.isStaticPredicate = options.isStatic;

    this.staticGrid = new UniformGridLayer(this.staticCellSize);
    this.dynamicFine = new UniformGridLayer(this.dynamicFineCellSize);
    this.dynamicCoarse = new UniformGridLayer(this.dynamicCoarseCellSize);
  }

  get size(): number {
    return this.entries.length;
  }

  get broadphaseMode(): SpatialBroadphaseMode {
    return this.mode;
  }

  getStats(): SpatialIndexStats {
    return {
      total: this.entries.length,
      staticGrid: this.staticGrid.entries.length,
      dynamicFine: this.dynamicFine.entries.length,
      dynamicCoarse: this.dynamicCoarse.entries.length,
      staticExceptional: this.staticExceptional.length,
      dynamicExceptional: this.dynamicExceptional.length,
      broadphaseMode: this.mode,
      staticVersion: this.staticVersion,
      staticCacheHits: this.staticCacheHits,
      fullScanFallbacks: this.fullScanFallbacks,
    };
  }

  /** Explicitly overrides static/dynamic classification for an entity. */
  setStatic(entity: Entity, isStatic: boolean): void {
    this.staticOverrides.set(entity.index, { generation: entity.generation, isStatic });
    const entry = this.getValidEntry(entity);
    if (entry && entry.isStatic !== isStatic) {
      entry.dirty = true;
    }
  }

  /** Marks one static entity (or all static entities if omitted) dirty for the next sync. */
  invalidateStatic(entity?: Entity): void {
    if (entity !== undefined) {
      const entry = this.getValidEntry(entity);
      if (entry && entry.isStatic) {
        entry.dirty = true;
      }
      return;
    }
    for (let i = 0; i < this.staticGrid.entries.length; i++) {
      this.staticGrid.entries[i]!.dirty = true;
    }
    for (let i = 0; i < this.staticExceptional.length; i++) {
      this.staticExceptional[i]!.dirty = true;
    }
  }

  /** Synchronizes all Collider2D entities from `world`, incrementally updating only changed entries. */
  sync(world: World, cache?: TransformFrameCache): void {
    this.syncInternal(world, cache, false);
  }

  /**
   * Synchronizes dynamic colliders and newly added/removed entities while skipping re-validation
   * of clean static entries (for high-frequency frame updates with immutable level geometry).
   */
  syncDynamic(world: World, cache?: TransformFrameCache): void {
    this.syncInternal(world, cache, true);
  }

  /** Incrementally updates (or inserts/removes) a single entity in the index. */
  updateEntity(world: World, entity: Entity, cache?: TransformFrameCache): boolean {
    this.ensureBoundWorld(world);
    if (!world.isAlive(entity) || !world.has(entity, Collider2D)) {
      return this.removeEntity(entity);
    }
    let resolve: ((target: Entity) => Matrix2D) | undefined;
    const getResolver = (): ((target: Entity) => Matrix2D) => {
      if (!resolve) resolve = createTransformResolver(world, cache);
      return resolve;
    };
    if (this.upsertEntity(world, entity, getResolver, this.syncStamp)) {
      this.hasHierarchyEntities = true;
    }
    this.updateHysteresisMode();
    return true;
  }

  /**
   * Incrementally updates `entity` and any indexed descendant colliders whose Transform2D
   * ancestor chain passes through `entity`. Keeps an O(1) fast path when no hierarchical
   * colliders exist in the index.
   */
  updateSubtree(world: World, entity: Entity, cache?: TransformFrameCache): number {
    this.ensureBoundWorld(world);
    if (!this.hasHierarchyEntities) {
      return this.updateEntity(world, entity, cache) ? 1 : 0;
    }
    let resolve: ((target: Entity) => Matrix2D) | undefined;
    const getResolver = (): ((target: Entity) => Matrix2D) => {
      if (!resolve) resolve = createTransformResolver(world, cache);
      return resolve;
    };
    let updated = 0;
    if (!world.isAlive(entity) || !world.has(entity, Collider2D)) {
      if (this.removeEntity(entity)) updated++;
    } else {
      if (this.upsertEntity(world, entity, getResolver, this.syncStamp)) {
        this.hasHierarchyEntities = true;
      }
      updated++;
    }

    const entries = this.entries;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (!entry.hasParent) continue;
      const candidate = entry.entity;
      if (sameEntity(candidate, entity)) continue;
      if (!world.isAlive(candidate) || !world.has(candidate, Collider2D)) continue;

      let cursor = world.get(candidate, Transform2D)?.parent;
      let isDescendant = false;
      let visited: Set<number> | undefined;
      while (cursor !== undefined) {
        if (sameEntity(cursor, entity)) {
          isDescendant = true;
          break;
        }
        if (!world.isAlive(cursor)) break;
        if (visited) {
          if (visited.has(cursor.index)) break;
          visited.add(cursor.index);
        } else {
          visited = new Set<number>([candidate.index, cursor.index]);
        }
        cursor = world.get(cursor, Transform2D)?.parent;
      }
      if (isDescendant) {
        this.upsertEntity(world, candidate, getResolver, this.syncStamp);
        updated++;
      }
    }

    this.updateHysteresisMode();
    return updated;
  }

  /** Removes an entity from all index partitions if present. */
  removeEntity(entity: Entity): boolean {
    const entry = this.entriesByIndex[entity.index];
    if (!entry || entry.entityGeneration !== entity.generation || entry.entity.worldId !== entity.worldId) {
      return false;
    }
    this.removeEntry(entry);
    this.updateHysteresisMode();
    return true;
  }

  /** Clears all indexed entries while preserving configuration. */
  clear(): void {
    this.staticGrid.clear();
    this.dynamicFine.clear();
    this.dynamicCoarse.clear();
    this.staticExceptional.length = 0;
    this.dynamicExceptional.length = 0;
    this.entries.length = 0;
    this.entriesByIndex.length = 0;
    this.staticOverrides.clear();
    this.cachedStaticPairs.length = 0;
    this.cachedStaticPairVersion = -1;
    this.staticVersion++;
    this.hasHierarchyEntities = false;
    this.mode = 'sap';
  }

  /** Unsubscribes from World destroy notifications and releases indexed entries. */
  dispose(): void {
    if (this.unsubscribeDestroy) {
      this.unsubscribeDestroy();
      this.unsubscribeDestroy = undefined;
    }
    this.boundWorld = undefined;
    this.clear();
  }

  /** Detects colliding entity pairs using the current indexed snapshot. */
  detectPairs(contactMode: ContactMode = 'touching'): CollisionPair[] {
    const pairs: CollisionPair[] = [];
    if (this.entries.length <= 1) return pairs;
    this.forEachCandidatePair(contactMode, (first, second) => {
      if (!shapesIntersect(first, second, contactMode)) return;
      pairs.push(
        first.entity.index < second.entity.index
          ? { a: first.entity, b: second.entity }
          : { a: second.entity, b: first.entity },
      );
    });
    return pairs;
  }

  /** Detects colliding contacts with MTV normals using the current indexed snapshot. */
  detectContacts(contactMode: ContactMode = 'penetrating'): CollisionContact[] {
    const contacts: CollisionContact[] = [];
    if (this.entries.length <= 1) return contacts;
    this.forEachCandidatePair(contactMode, (first, second) => {
      const a = first.entity.index < second.entity.index ? first : second;
      const b = first.entity.index < second.entity.index ? second : first;
      const contact = computeShapeContact(a, b, contactMode);
      if (contact) contacts.push(contact);
    });
    return contacts;
  }

  /** Queries all indexed colliders covering world point (x, y). */
  queryPoint(x: number, y: number, options: SpatialIndexQueryOptions = {}): Entity[] {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid query point');
    const mask = options.mask ?? -1;
    const mode = options.contactMode ?? 'touching';
    const result: Entity[] = [];
    if (this.entries.length === 0) return result;

    const pad = mode === 'touching' ? TOUCH_EPS : 0;
    this.visitAabbCandidates(x - pad, y - pad, x + pad, y + pad, mask, (shape) => {
      if (pointInShape(x, y, shape, mode)) result.push(shape.entity);
    });
    if (result.length > 1) result.sort((a, b) => a.index - b.index);
    return result;
  }

  /** Queries all indexed colliders intersecting the world-space circle. */
  queryCircle(
    x: number,
    y: number,
    radius: number,
    options: SpatialIndexQueryOptions = {},
  ): Entity[] {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0) {
      throw new Error('Invalid query circle');
    }
    const mask = options.mask ?? -1;
    const mode = options.contactMode ?? 'touching';
    const result: Entity[] = [];
    if (this.entries.length === 0) return result;

    const probe: WorldColliderShape = {
      entity: undefined as unknown as Entity,
      kind: 'circle',
      minX: x - radius,
      maxX: x + radius,
      minY: y - radius,
      maxY: y + radius,
      centerX: x,
      centerY: y,
      radius,
      vertices: undefined,
      axes: undefined,
      slabBounds: undefined,
      group: -1,
      mask,
      isStatic: false,
    };

    const pad = mode === 'touching' ? TOUCH_EPS : 0;
    this.visitAabbCandidates(
      probe.minX - pad,
      probe.minY - pad,
      probe.maxX + pad,
      probe.maxY + pad,
      mask,
      (shape) => {
        if (shapesIntersect(shape, probe, mode)) result.push(shape.entity);
      },
    );
    if (result.length > 1) result.sort((a, b) => a.index - b.index);
    return result;
  }

  /** Queries all indexed colliders intersecting the world-space axis-aligned rectangle. */
  queryRect(
    x: number,
    y: number,
    width: number,
    height: number,
    options: SpatialIndexQueryOptions = {},
  ): Entity[] {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      width < 0 ||
      !Number.isFinite(height) ||
      height < 0
    ) {
      throw new Error('Invalid query rect');
    }
    const mask = options.mask ?? -1;
    const mode = options.contactMode ?? 'touching';
    const result: Entity[] = [];
    if (this.entries.length === 0) return result;

    const probe: WorldColliderShape = {
      entity: undefined as unknown as Entity,
      kind: 'aabb',
      minX: x,
      maxX: x + width,
      minY: y,
      maxY: y + height,
      centerX: x + width * 0.5,
      centerY: y + height * 0.5,
      radius: undefined,
      vertices: undefined,
      axes: undefined,
      slabBounds: undefined,
      group: -1,
      mask,
      isStatic: false,
    };

    const pad = mode === 'touching' ? TOUCH_EPS : 0;
    this.visitAabbCandidates(
      probe.minX - pad,
      probe.minY - pad,
      probe.maxX + pad,
      probe.maxY + pad,
      mask,
      (shape) => {
        if (shapesIntersect(shape, probe, mode)) result.push(shape.entity);
      },
    );
    if (result.length > 1) result.sort((a, b) => a.index - b.index);
    return result;
  }

  /** Casts a 2D ray against the indexed colliders using 2D DDA traversal with auto fallback. */
  raycast(
    origin: Point,
    direction: Point,
    maxDistance: number,
    options: SpatialIndexRaycastOptions = {},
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

    const ox = origin.x;
    const oy = origin.y;
    const dirX = direction.x / len;
    const dirY = direction.y / len;
    const mask = options.mask ?? -1;
    const ignore = options.ignore;
    const collectAll = options.all === true;

    const hits: RaycastHit[] = [];
    let bestHit: RaycastHit | null = null;
    let bestDistance = maxDistance;

    const testEntry = (entry: IndexEntry, stamp: number): void => {
      if (entry.queryStamp === stamp) return;
      entry.queryStamp = stamp;
      const shape = entry.shape;
      if (!(shape.group & mask)) return;
      if (ignore !== undefined && sameEntity(shape.entity, ignore)) return;
      if (
        !rayIntersectsAabb(
          ox,
          oy,
          dirX,
          dirY,
          bestDistance,
          shape.minX,
          shape.maxX,
          shape.minY,
          shape.maxY,
        )
      ) {
        return;
      }
      const hit = raycastShape(ox, oy, dirX, dirY, bestDistance, shape);
      if (!hit) return;
      if (collectAll) {
        hits.push(hit);
      } else if (
        !bestHit ||
        hit.distance < bestHit.distance ||
        (hit.distance === bestHit.distance && hit.entity.index < bestHit.entity.index)
      ) {
        bestHit = hit;
        bestDistance = hit.distance;
      }
    };

    const stamp = ++this.queryStamp;

    if (this.mode === 'sap' || this.entries.length === 0) {
      for (let i = 0; i < this.entries.length; i++) {
        testEntry(this.entries[i]!, stamp);
      }
    } else {
      this.raycastGridLayer(this.staticGrid, ox, oy, dirX, dirY, () => bestDistance, stamp, testEntry);
      this.raycastGridLayer(this.dynamicFine, ox, oy, dirX, dirY, () => bestDistance, stamp, testEntry);
      this.raycastGridLayer(this.dynamicCoarse, ox, oy, dirX, dirY, () => bestDistance, stamp, testEntry);
      for (let i = 0; i < this.staticExceptional.length; i++) {
        testEntry(this.staticExceptional[i]!, stamp);
      }
      for (let i = 0; i < this.dynamicExceptional.length; i++) {
        testEntry(this.dynamicExceptional[i]!, stamp);
      }
    }

    if (collectAll) {
      hits.sort((a, b) => a.distance - b.distance || a.entity.index - b.entity.index);
      return hits;
    }
    return bestHit ? [bestHit] : [];
  }

  /** Appends all shapes overlapping [minX, maxX] x [minY, maxY] matching `mask` into `out`. */
  queryAabbCandidates(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    mask: number,
    out: WorldColliderShape[],
  ): void {
    out.length = 0;
    if (this.entries.length === 0) return;
    this.visitAabbCandidates(minX, minY, maxX, maxY, mask, (shape) => {
      out.push(shape);
    });
  }

  /** Internal hint indicating whether any indexed entity currently has a Transform2D parent. */
  get hasHierarchicalColliders(): boolean {
    return this.hasHierarchyEntities;
  }

  /** Returns the currently cached WorldColliderShape for an entity if indexed. */
  getShape(entity: Entity): WorldColliderShape | undefined {
    return this.getValidEntry(entity)?.shape;
  }

  private getValidEntry(entity: Entity): IndexEntry | undefined {
    const entry = this.entriesByIndex[entity.index];
    if (!entry || entry.entityGeneration !== entity.generation || entry.entity.worldId !== entity.worldId) {
      return undefined;
    }
    return entry;
  }

  private ensureBoundWorld(world: World): void {
    if (this.boundWorld === world) return;
    if (this.unsubscribeDestroy) {
      this.unsubscribeDestroy();
      this.unsubscribeDestroy = undefined;
    }
    this.clear();
    this.boundWorld = world;
    this.unsubscribeDestroy = world.onDestroy((entity) => {
      this.staticOverrides.delete(entity.index);
      this.removeEntity(entity);
    });
  }

  private classifyStatic(entity: Entity, collider: Collider, group: number): boolean {
    if (this.staticOverrides.size > 0) {
      const override = this.staticOverrides.get(entity.index);
      if (override && override.generation === entity.generation) {
        return override.isStatic;
      }
    }
    if (collider.static === true) return true;
    if (this.staticMask !== undefined && (group & this.staticMask) !== 0) return true;
    if (this.isStaticPredicate && this.isStaticPredicate(entity, collider)) return true;
    return false;
  }

  private syncInternal(
    world: World,
    cache: TransformFrameCache | undefined,
    skipCleanStatic: boolean,
  ): void {
    this.ensureBoundWorld(world);
    const stamp = ++this.syncStamp;
    const prevCount = this.entries.length;
    let matchedExisting = 0;
    let resolve: ((target: Entity) => Matrix2D) | undefined;
    const getResolver = (): ((target: Entity) => Matrix2D) => {
      if (!resolve) resolve = createTransformResolver(world, cache);
      return resolve;
    };

    const entriesByIndex = this.entriesByIndex;
    const hasOverrides = this.staticOverrides.size > 0;
    const staticMask = this.staticMask;
    const isStaticPred = this.isStaticPredicate;
    let sawHierarchy = false;

    world.withBulkQuery([Collider2D], (entities) => {
      const len = entities.length;
      for (let i = 0; i < len; i++) {
        const entity = entities[i]!;
        const existing = entriesByIndex[entity.index];
        const isSameExisting =
          existing !== undefined &&
          existing.entityGeneration === entity.generation &&
          existing.entity.worldId === entity.worldId;

        if (isSameExisting) {
          matchedExisting++;
          if (skipCleanStatic && existing.isStatic && !existing.dirty) {
            existing.seenStamp = stamp;
            if (existing.hasParent) sawHierarchy = true;
            this.staticCacheHits++;
            continue;
          }

          // 热点内联快路径：绝大多数未改动/纯平移实体直接完成快照比对，避免函数调用与临时矩阵分配。
          const collider = world.require(entity, Collider2D);
          const transform = world.get(entity, Transform2D);
          let hasParent = false;
          let m0 = 1;
          let m1 = 0;
          let m2 = 0;
          let m3 = 1;
          let m4 = 0;
          let m5 = 0;
          let resolvedMatrix: Matrix2D | undefined;

          if (transform === undefined) {
            const position = world.get(entity, Position2D);
            m4 = position?.x ?? 0;
            m5 = position?.y ?? 0;
            if (!Number.isFinite(m4) || !Number.isFinite(m5)) {
              resolvedMatrix = getResolver()(entity);
            }
          } else if (
            transform.parent === undefined &&
            (transform.rotation === undefined || transform.rotation === 0) &&
            (transform.scaleX === undefined || transform.scaleX === 1) &&
            (transform.scaleY === undefined || transform.scaleY === 1) &&
            Number.isFinite(transform.x) &&
            Number.isFinite(transform.y)
          ) {
            m4 = transform.x;
            m5 = transform.y;
          } else {
            hasParent = transform.parent !== undefined;
            resolvedMatrix = getResolver()(entity);
          }

          if (resolvedMatrix !== undefined) {
            m0 = resolvedMatrix[0];
            m1 = resolvedMatrix[1];
            m2 = resolvedMatrix[2];
            m3 = resolvedMatrix[3];
            m4 = resolvedMatrix[4];
            m5 = resolvedMatrix[5];
          }

          const offsetX = collider.offsetX ?? 0;
          const offsetY = collider.offsetY ?? 0;
          const group = collider.group ?? 1;
          const mask = collider.mask ?? -1;
          let isStatic = collider.static === true;
          if (!isStatic && staticMask !== undefined && (group & staticMask) !== 0) isStatic = true;
          if (!isStatic && isStaticPred && isStaticPred(entity, collider)) isStatic = true;
          if (hasOverrides) {
            const override = this.staticOverrides.get(entity.index);
            if (override && override.generation === entity.generation) isStatic = override.isStatic;
          }
          const colliderKind = collider.kind;
          const dimA = colliderKind === 'circle' ? collider.radius : collider.width;
          const dimB = colliderKind === 'circle' ? 0 : collider.height;

          existing.seenStamp = stamp;
          if (hasParent) sawHierarchy = true;

          if (
            !existing.dirty &&
            existing.m0 === m0 &&
            existing.m1 === m1 &&
            existing.m2 === m2 &&
            existing.m3 === m3 &&
            existing.m4 === m4 &&
            existing.m5 === m5 &&
            existing.colliderKind === colliderKind &&
            existing.dimA === dimA &&
            existing.dimB === dimB &&
            existing.offsetX === offsetX &&
            existing.offsetY === offsetY &&
            existing.group === group &&
            existing.mask === mask &&
            existing.isStatic === isStatic
          ) {
            existing.hasParent = hasParent;
            if (isStatic) this.staticCacheHits++;
            continue;
          }

          const matrix: Matrix2D =
            resolvedMatrix ?? (m4 === 0 && m5 === 0 ? IDENTITY_MATRIX : [1, 0, 0, 1, m4, m5]);
          const shape = buildWorldColliderShape(entity, collider, matrix, isStatic);
          const wasStatic = existing.isStatic;

          existing.shape = shape;
          existing.m0 = m0;
          existing.m1 = m1;
          existing.m2 = m2;
          existing.m3 = m3;
          existing.m4 = m4;
          existing.m5 = m5;
          existing.colliderKind = colliderKind;
          existing.dimA = dimA;
          existing.dimB = dimB;
          existing.offsetX = offsetX;
          existing.offsetY = offsetY;
          existing.group = group;
          existing.mask = mask;
          existing.isStatic = isStatic;
          existing.hasParent = hasParent;
          existing.dirty = false;

          this.repositionEntry(existing);
          if (wasStatic || isStatic) this.staticVersion++;
          continue;
        }

        const hasParent = this.upsertEntity(world, entity, getResolver, stamp);
        if (hasParent) sawHierarchy = true;
      }
    });

    this.hasHierarchyEntities = sawHierarchy;

    // 若所有旧条目均在本次遍历命中，则无移除项，直接跳过 O(N) 残留清扫。
    if (matchedExisting < prevCount) {
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const entry = this.entries[i]!;
        if (entry.seenStamp !== stamp) {
          this.removeEntry(entry);
        }
      }
    }

    this.updateHysteresisMode();
  }

  private upsertEntity(
    world: World,
    entity: Entity,
    getResolver: () => (target: Entity) => Matrix2D,
    seenStamp: number,
  ): boolean {
    const collider = world.require(entity, Collider2D);
    const transform = world.get(entity, Transform2D);
    let hasParent = false;
    let m0 = 1;
    let m1 = 0;
    let m2 = 0;
    let m3 = 1;
    let m4 = 0;
    let m5 = 0;
    let resolvedMatrix: Matrix2D | undefined;

    // 对无父节点且无旋转/缩放的常见实体走零分配直读快路径，避免构造临时数组与递归解析器。
    if (transform === undefined) {
      const position = world.get(entity, Position2D);
      m4 = position?.x ?? 0;
      m5 = position?.y ?? 0;
      if (!Number.isFinite(m4) || !Number.isFinite(m5)) {
        resolvedMatrix = getResolver()(entity);
      }
    } else if (
      transform.parent === undefined &&
      (transform.rotation === undefined || transform.rotation === 0) &&
      (transform.scaleX === undefined || transform.scaleX === 1) &&
      (transform.scaleY === undefined || transform.scaleY === 1) &&
      Number.isFinite(transform.x) &&
      Number.isFinite(transform.y)
    ) {
      m4 = transform.x;
      m5 = transform.y;
    } else {
      hasParent = transform.parent !== undefined;
      resolvedMatrix = getResolver()(entity);
    }

    if (resolvedMatrix !== undefined) {
      m0 = resolvedMatrix[0];
      m1 = resolvedMatrix[1];
      m2 = resolvedMatrix[2];
      m3 = resolvedMatrix[3];
      m4 = resolvedMatrix[4];
      m5 = resolvedMatrix[5];
    }

    const offsetX = collider.offsetX ?? 0;
    const offsetY = collider.offsetY ?? 0;
    const group = collider.group ?? 1;
    const mask = collider.mask ?? -1;
    const isStatic = this.classifyStatic(entity, collider, group);
    const colliderKind = collider.kind;
    const dimA = colliderKind === 'circle' ? collider.radius : collider.width;
    const dimB = colliderKind === 'circle' ? 0 : collider.height;

    const existing = this.entriesByIndex[entity.index];
    if (
      existing &&
      existing.entityGeneration === entity.generation &&
      existing.entity.worldId === entity.worldId
    ) {
      existing.seenStamp = seenStamp;
      if (
        !existing.dirty &&
        existing.m0 === m0 &&
        existing.m1 === m1 &&
        existing.m2 === m2 &&
        existing.m3 === m3 &&
        existing.m4 === m4 &&
        existing.m5 === m5 &&
        existing.colliderKind === colliderKind &&
        existing.dimA === dimA &&
        existing.dimB === dimB &&
        existing.offsetX === offsetX &&
        existing.offsetY === offsetY &&
        existing.group === group &&
        existing.mask === mask &&
        existing.isStatic === isStatic
      ) {
        existing.hasParent = hasParent;
        if (isStatic) this.staticCacheHits++;
        return hasParent;
      }

      const matrix: Matrix2D =
        resolvedMatrix ?? (m4 === 0 && m5 === 0 ? IDENTITY_MATRIX : [1, 0, 0, 1, m4, m5]);
      const shape = buildWorldColliderShape(entity, collider, matrix, isStatic);
      const wasStatic = existing.isStatic;

      existing.shape = shape;
      existing.m0 = m0;
      existing.m1 = m1;
      existing.m2 = m2;
      existing.m3 = m3;
      existing.m4 = m4;
      existing.m5 = m5;
      existing.colliderKind = colliderKind;
      existing.dimA = dimA;
      existing.dimB = dimB;
      existing.offsetX = offsetX;
      existing.offsetY = offsetY;
      existing.group = group;
      existing.mask = mask;
      existing.isStatic = isStatic;
      existing.hasParent = hasParent;
      existing.dirty = false;

      this.repositionEntry(existing);
      if (wasStatic || isStatic) this.staticVersion++;
      return hasParent;
    }

    if (existing) {
      this.removeEntry(existing);
    }

    const matrix: Matrix2D =
      resolvedMatrix ?? (m4 === 0 && m5 === 0 ? IDENTITY_MATRIX : [1, 0, 0, 1, m4, m5]);
    const shape = buildWorldColliderShape(entity, collider, matrix, isStatic);
    const entry: IndexEntry = {
      entity,
      entityIndex: entity.index,
      entityGeneration: entity.generation,
      denseSlot: this.entries.length,
      layerSlot: -1,
      shape,
      partition: isStatic ? 'static-grid' : 'dynamic-fine',
      minCx: 0,
      maxCx: -1,
      minCy: 0,
      maxCy: -1,
      m0,
      m1,
      m2,
      m3,
      m4,
      m5,
      colliderKind,
      dimA,
      dimB,
      offsetX,
      offsetY,
      group,
      mask,
      isStatic,
      hasParent,
      dirty: false,
      seenStamp,
      queryStamp: 0,
    };

    this.entries.push(entry);
    this.entriesByIndex[entity.index] = entry;
    this.insertIntoPartition(entry);
    if (isStatic) this.staticVersion++;
    return hasParent;
  }

  private computeTargetPartition(shape: WorldColliderShape): {
    partition: PartitionKind;
    minCx: number;
    maxCx: number;
    minCy: number;
    maxCy: number;
  } {
    if (shape.isStatic) {
      const inv = this.staticGrid.invCellSize;
      const minCx = Math.floor(shape.minX * inv);
      const maxCx = Math.floor(shape.maxX * inv);
      const minCy = Math.floor(shape.minY * inv);
      const maxCy = Math.floor(shape.maxY * inv);
      if (
        isSafeCellRange(minCx, maxCx, minCy, maxCy) &&
        (maxCx - minCx + 1) * (maxCy - minCy + 1) <= this.maxCellsPerEntry
      ) {
        return { partition: 'static-grid', minCx, maxCx, minCy, maxCy };
      }
      return { partition: 'static-exceptional', minCx: 0, maxCx: -1, minCy: 0, maxCy: -1 };
    }

    const extent = Math.max(shape.maxX - shape.minX, shape.maxY - shape.minY);
    if (extent <= this.dynamicFineMaxExtent) {
      const inv = this.dynamicFine.invCellSize;
      const minCx = Math.floor(shape.minX * inv);
      const maxCx = Math.floor(shape.maxX * inv);
      const minCy = Math.floor(shape.minY * inv);
      const maxCy = Math.floor(shape.maxY * inv);
      if (
        isSafeCellRange(minCx, maxCx, minCy, maxCy) &&
        (maxCx - minCx + 1) * (maxCy - minCy + 1) <= this.maxCellsPerEntry
      ) {
        return { partition: 'dynamic-fine', minCx, maxCx, minCy, maxCy };
      }
    }

    const invCoarse = this.dynamicCoarse.invCellSize;
    const minCx = Math.floor(shape.minX * invCoarse);
    const maxCx = Math.floor(shape.maxX * invCoarse);
    const minCy = Math.floor(shape.minY * invCoarse);
    const maxCy = Math.floor(shape.maxY * invCoarse);
    if (
      isSafeCellRange(minCx, maxCx, minCy, maxCy) &&
      (maxCx - minCx + 1) * (maxCy - minCy + 1) <= this.maxCellsPerEntry
    ) {
      return { partition: 'dynamic-coarse', minCx, maxCx, minCy, maxCy };
    }

    return { partition: 'dynamic-exceptional', minCx: 0, maxCx: -1, minCy: 0, maxCy: -1 };
  }

  private insertIntoPartition(entry: IndexEntry): void {
    const target = this.computeTargetPartition(entry.shape);
    entry.partition = target.partition;
    switch (target.partition) {
      case 'static-grid':
        this.staticGrid.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'dynamic-fine':
        this.dynamicFine.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'dynamic-coarse':
        this.dynamicCoarse.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'static-exceptional':
        entry.layerSlot = this.staticExceptional.length;
        this.staticExceptional.push(entry);
        break;
      case 'dynamic-exceptional':
        entry.layerSlot = this.dynamicExceptional.length;
        this.dynamicExceptional.push(entry);
        break;
    }
  }

  private removeFromPartition(entry: IndexEntry): void {
    switch (entry.partition) {
      case 'static-grid':
        this.staticGrid.remove(entry);
        break;
      case 'dynamic-fine':
        this.dynamicFine.remove(entry);
        break;
      case 'dynamic-coarse':
        this.dynamicCoarse.remove(entry);
        break;
      case 'static-exceptional':
        removeFromEntryList(this.staticExceptional, entry);
        break;
      case 'dynamic-exceptional':
        removeFromEntryList(this.dynamicExceptional, entry);
        break;
    }
  }

  private repositionEntry(entry: IndexEntry): void {
    const target = this.computeTargetPartition(entry.shape);
    if (target.partition === entry.partition) {
      if (target.partition === 'static-grid') {
        this.staticGrid.updateCells(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
      } else if (target.partition === 'dynamic-fine') {
        this.dynamicFine.updateCells(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
      } else if (target.partition === 'dynamic-coarse') {
        this.dynamicCoarse.updateCells(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
      }
      return;
    }
    this.removeFromPartition(entry);
    entry.partition = target.partition;
    switch (target.partition) {
      case 'static-grid':
        this.staticGrid.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'dynamic-fine':
        this.dynamicFine.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'dynamic-coarse':
        this.dynamicCoarse.insert(entry, target.minCx, target.maxCx, target.minCy, target.maxCy);
        break;
      case 'static-exceptional':
        entry.layerSlot = this.staticExceptional.length;
        this.staticExceptional.push(entry);
        break;
      case 'dynamic-exceptional':
        entry.layerSlot = this.dynamicExceptional.length;
        this.dynamicExceptional.push(entry);
        break;
    }
  }

  private removeEntry(entry: IndexEntry): void {
    this.removeFromPartition(entry);
    if (this.entriesByIndex[entry.entityIndex] === entry) {
      this.entriesByIndex[entry.entityIndex] = undefined;
    }
    const slot = entry.denseSlot;
    const last = this.entries.length - 1;
    if (slot >= 0 && slot <= last) {
      if (slot !== last) {
        const moved = this.entries[last]!;
        this.entries[slot] = moved;
        moved.denseSlot = slot;
      }
      this.entries.pop();
    }
    entry.denseSlot = -1;
    if (entry.isStatic) this.staticVersion++;
  }

  private updateHysteresisMode(): void {
    const count = this.entries.length;
    // 滞回切换（enter <= 48, exit >= 96）消除 64->65 实体临界跳变与边界抖动。
    if (this.mode === 'sap') {
      if (count >= this.sapExitThreshold) this.mode = 'grid';
    } else if (count <= this.sapEnterThreshold) {
      this.mode = 'sap';
    }
  }

  private refreshStaticPairCache(): void {
    if (this.cachedStaticPairVersion === this.staticVersion) return;
    this.cachedStaticPairVersion = this.staticVersion;
    this.cachedStaticPairs.length = 0;

    // StaticGrid 内部配对：利用“首个共享单元格”唯一性去重，零 Set 分配。
    for (const bucket of this.staticGrid.cells.values()) {
      const list = bucket.entries;
      const len = list.length;
      if (len <= 1) continue;
      const cx = bucket.cx;
      const cy = bucket.cy;
      for (let i = 0; i < len; i++) {
        const a = list[i]!;
        const aShape = a.shape;
        const aGroup = aShape.group;
        const aMask = aShape.mask;
        for (let j = i + 1; j < len; j++) {
          const b = list[j]!;
          const bShape = b.shape;
          if (!(aGroup & bShape.mask) || !(bShape.group & aMask)) continue;
          const firstCx = a.minCx > b.minCx ? a.minCx : b.minCx;
          const firstCy = a.minCy > b.minCy ? a.minCy : b.minCy;
          if (cx !== firstCx || cy !== firstCy) continue;
          const pad = aShape.kind === 'polygon' || bShape.kind === 'polygon' ? TOUCH_EPS : 0;
          if (
            bShape.minX > aShape.maxX + pad ||
            aShape.minX > bShape.maxX + pad ||
            bShape.minY > aShape.maxY + pad ||
            aShape.minY > bShape.maxY + pad
          ) {
            continue;
          }
          this.cachedStaticPairs.push([a, b]);
        }
      }
    }

    // staticExceptional 与 staticGrid / staticExceptional 配对。
    const sEx = this.staticExceptional;
    const sGrid = this.staticGrid.entries;
    for (let i = 0; i < sEx.length; i++) {
      const a = sEx[i]!;
      const aShape = a.shape;
      const aGroup = aShape.group;
      const aMask = aShape.mask;
      for (let j = i + 1; j < sEx.length; j++) {
        const b = sEx[j]!;
        const bShape = b.shape;
        if (!(aGroup & bShape.mask) || !(bShape.group & aMask)) continue;
        const pad = aShape.kind === 'polygon' || bShape.kind === 'polygon' ? TOUCH_EPS : 0;
        if (
          bShape.minX > aShape.maxX + pad ||
          aShape.minX > bShape.maxX + pad ||
          bShape.minY > aShape.maxY + pad ||
          aShape.minY > bShape.maxY + pad
        ) {
          continue;
        }
        this.cachedStaticPairs.push([a, b]);
      }
      for (let j = 0; j < sGrid.length; j++) {
        const b = sGrid[j]!;
        const bShape = b.shape;
        if (!(aGroup & bShape.mask) || !(bShape.group & aMask)) continue;
        const pad = aShape.kind === 'polygon' || bShape.kind === 'polygon' ? TOUCH_EPS : 0;
        if (
          bShape.minX > aShape.maxX + pad ||
          aShape.minX > bShape.maxX + pad ||
          bShape.minY > aShape.maxY + pad ||
          aShape.minY > bShape.maxY + pad
        ) {
          continue;
        }
        this.cachedStaticPairs.push([a, b]);
      }
    }
  }

  private forEachCandidatePair(
    mode: ContactMode,
    visit: (a: WorldColliderShape, b: WorldColliderShape) => void,
  ): void {
    const penetrating = mode === 'penetrating';

    if (this.mode === 'sap') {
      const list = this.entries;
      const count = list.length;
      // 帧间近乎有序的小规模数组用插入排序可达 O(n)，且无闭包分配开销。
      for (let i = 1; i < count; i++) {
        const current = list[i]!;
        const key = current.shape.minX;
        let j = i - 1;
        while (j >= 0 && list[j]!.shape.minX > key) {
          const moved = list[j]!;
          list[j + 1] = moved;
          moved.denseSlot = j + 1;
          j--;
        }
        list[j + 1] = current;
        current.denseSlot = j + 1;
      }

      for (let i = 0; i < count; i++) {
        const aShape = list[i]!.shape;
        const aMaxX = aShape.maxX;
        const aMinY = aShape.minY;
        const aMaxY = aShape.maxY;
        const aGroup = aShape.group;
        const aMask = aShape.mask;
        const aIsPoly = aShape.kind === 'polygon';
        for (let j = i + 1; j < count; j++) {
          const bShape = list[j]!.shape;
          if (penetrating) {
            if (bShape.minX >= aMaxX) break;
          } else {
            if (bShape.minX > aMaxX + TOUCH_EPS) break;
            const xPad = aIsPoly || bShape.kind === 'polygon' ? TOUCH_EPS : 0;
            if (bShape.minX > aMaxX + xPad) continue;
          }
          // 优先过滤 group/mask，同阵营弹幕直接跳过，不进入后续包围盒与窄相。
          if (!(aGroup & bShape.mask) || !(bShape.group & aMask)) continue;
          const yPad = !penetrating && (aIsPoly || bShape.kind === 'polygon') ? TOUCH_EPS : 0;
          if (
            penetrating
              ? bShape.minY >= aMaxY || aMinY >= bShape.maxY
              : bShape.minY > aMaxY + yPad || aMinY > bShape.maxY + yPad
          ) {
            continue;
          }
          visit(aShape, bShape);
        }
      }
      return;
    }

    const emitIfAabbOverlaps = (aShape: WorldColliderShape, bShape: WorldColliderShape): void => {
      if (!(aShape.group & bShape.mask) || !(bShape.group & aShape.mask)) return;
      if (penetrating) {
        if (
          bShape.minX >= aShape.maxX ||
          aShape.minX >= bShape.maxX ||
          bShape.minY >= aShape.maxY ||
          aShape.minY >= bShape.maxY
        ) {
          return;
        }
      } else {
        const pad = aShape.kind === 'polygon' || bShape.kind === 'polygon' ? TOUCH_EPS : 0;
        if (
          bShape.minX > aShape.maxX + pad ||
          aShape.minX > bShape.maxX + pad ||
          bShape.minY > aShape.maxY + pad ||
          aShape.minY > bShape.maxY + pad
        ) {
          return;
        }
      }
      visit(aShape, bShape);
    };

    // 1. 静态 vs 静态（按 staticVersion 复用缓存，稳态零遍历 StaticGrid）。
    if (this.staticGrid.entries.length + this.staticExceptional.length > 1) {
      this.refreshStaticPairCache();
      for (let i = 0; i < this.cachedStaticPairs.length; i++) {
        const pair = this.cachedStaticPairs[i]!;
        emitIfAabbOverlaps(pair[0].shape, pair[1].shape);
      }
    }

    // 2. DynamicFine 内部 & DynamicCoarse 内部（首个共享格唯一性去重，零 Set 分配）。
    this.emitSameLayerPairs(this.dynamicFine, emitIfAabbOverlaps);
    this.emitSameLayerPairs(this.dynamicCoarse, emitIfAabbOverlaps);

    // 3. 跨层配对（互不相交集合，使用 queryStamp 去重，零 Set 分配）：
    //    DynamicFine vs StaticGrid & DynamicCoarse
    const fineEntries = this.dynamicFine.entries;
    const hasStaticGrid = this.staticGrid.entries.length > 0;
    const hasCoarse = this.dynamicCoarse.entries.length > 0;
    const crossPad = penetrating ? 0 : TOUCH_EPS;
    for (let i = 0; i < fineEntries.length; i++) {
      const aShape = fineEntries[i]!.shape;
      if (hasStaticGrid) {
        this.visitLayerInAabb(
          this.staticGrid,
          aShape.minX - crossPad,
          aShape.minY - crossPad,
          aShape.maxX + crossPad,
          aShape.maxY + crossPad,
          aShape.mask,
          ++this.queryStamp,
          (bShape) => emitIfAabbOverlaps(aShape, bShape),
        );
      }
      if (hasCoarse) {
        this.visitLayerInAabb(
          this.dynamicCoarse,
          aShape.minX - crossPad,
          aShape.minY - crossPad,
          aShape.maxX + crossPad,
          aShape.maxY + crossPad,
          aShape.mask,
          ++this.queryStamp,
          (bShape) => emitIfAabbOverlaps(aShape, bShape),
        );
      }
    }

    // 4. DynamicCoarse vs StaticGrid
    if (hasCoarse && hasStaticGrid) {
      const coarseEntries = this.dynamicCoarse.entries;
      for (let i = 0; i < coarseEntries.length; i++) {
        const aShape = coarseEntries[i]!.shape;
        this.visitLayerInAabb(
          this.staticGrid,
          aShape.minX - crossPad,
          aShape.minY - crossPad,
          aShape.maxX + crossPad,
          aShape.maxY + crossPad,
          aShape.mask,
          ++this.queryStamp,
          (bShape) => emitIfAabbOverlaps(aShape, bShape),
        );
      }
    }

    // 5. ExceptionalBounds 跨层配对：
    //    staticExceptional vs dynamic (fine, coarse, dynamicExceptional)
    //    (staticExceptional vs staticGrid & self 已在 cachedStaticPairs 处理)
    const sEx = this.staticExceptional;
    const dEx = this.dynamicExceptional;
    const coarseEntries = this.dynamicCoarse.entries;

    for (let i = 0; i < sEx.length; i++) {
      const aShape = sEx[i]!.shape;
      for (let j = 0; j < fineEntries.length; j++) emitIfAabbOverlaps(aShape, fineEntries[j]!.shape);
      for (let j = 0; j < coarseEntries.length; j++) emitIfAabbOverlaps(aShape, coarseEntries[j]!.shape);
      for (let j = 0; j < dEx.length; j++) emitIfAabbOverlaps(aShape, dEx[j]!.shape);
    }

    // dynamicExceptional vs staticGrid, dynamicFine, dynamicCoarse, self
    const sGrid = this.staticGrid.entries;
    for (let i = 0; i < dEx.length; i++) {
      const aShape = dEx[i]!.shape;
      for (let j = 0; j < sGrid.length; j++) emitIfAabbOverlaps(aShape, sGrid[j]!.shape);
      for (let j = 0; j < fineEntries.length; j++) emitIfAabbOverlaps(aShape, fineEntries[j]!.shape);
      for (let j = 0; j < coarseEntries.length; j++) emitIfAabbOverlaps(aShape, coarseEntries[j]!.shape);
      for (let j = i + 1; j < dEx.length; j++) emitIfAabbOverlaps(aShape, dEx[j]!.shape);
    }
  }

  private emitSameLayerPairs(
    layer: UniformGridLayer,
    emit: (a: WorldColliderShape, b: WorldColliderShape) => void,
  ): void {
    if (layer.entries.length <= 1) return;
    for (const bucket of layer.cells.values()) {
      const list = bucket.entries;
      const len = list.length;
      if (len <= 1) continue;
      const cx = bucket.cx;
      const cy = bucket.cy;
      for (let i = 0; i < len; i++) {
        const a = list[i]!;
        const aShape = a.shape;
        const aGroup = aShape.group;
        const aMask = aShape.mask;
        for (let j = i + 1; j < len; j++) {
          const b = list[j]!;
          const bShape = b.shape;
          if (!(aGroup & bShape.mask) || !(bShape.group & aMask)) continue;
          const firstCx = a.minCx > b.minCx ? a.minCx : b.minCx;
          const firstCy = a.minCy > b.minCy ? a.minCy : b.minCy;
          if (cx !== firstCx || cy !== firstCy) continue;
          emit(aShape, bShape);
        }
      }
    }
  }

  private visitAabbCandidates(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    mask: number,
    visit: (shape: WorldColliderShape) => void,
  ): void {
    if (this.mode === 'sap') {
      for (let i = 0; i < this.entries.length; i++) {
        const shape = this.entries[i]!.shape;
        if (!(shape.group & mask)) continue;
        if (shape.maxX < minX || shape.minX > maxX || shape.maxY < minY || shape.minY > maxY) {
          continue;
        }
        visit(shape);
      }
      return;
    }

    const stamp = ++this.queryStamp;
    this.visitLayerInAabb(this.staticGrid, minX, minY, maxX, maxY, mask, stamp, visit);
    this.visitLayerInAabb(this.dynamicFine, minX, minY, maxX, maxY, mask, stamp, visit);
    this.visitLayerInAabb(this.dynamicCoarse, minX, minY, maxX, maxY, mask, stamp, visit);

    for (let i = 0; i < this.staticExceptional.length; i++) {
      const entry = this.staticExceptional[i]!;
      const shape = entry.shape;
      if (!(shape.group & mask)) continue;
      if (shape.maxX < minX || shape.minX > maxX || shape.maxY < minY || shape.minY > maxY) {
        continue;
      }
      visit(shape);
    }
    for (let i = 0; i < this.dynamicExceptional.length; i++) {
      const entry = this.dynamicExceptional[i]!;
      const shape = entry.shape;
      if (!(shape.group & mask)) continue;
      if (shape.maxX < minX || shape.minX > maxX || shape.maxY < minY || shape.minY > maxY) {
        continue;
      }
      visit(shape);
    }
  }

  private visitLayerInAabb(
    layer: UniformGridLayer,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    mask: number,
    stamp: number,
    visit: (shape: WorldColliderShape) => void,
  ): void {
    const count = layer.entries.length;
    if (count === 0) return;

    const inv = layer.invCellSize;
    const minCx = Math.floor(minX * inv);
    const maxCx = Math.floor(maxX * inv);
    const minCy = Math.floor(minY * inv);
    const maxCy = Math.floor(maxY * inv);

    const cellSpanX = maxCx - minCx + 1;
    const cellSpanY = maxCy - minCy + 1;
    const queryCells = cellSpanX * cellSpanY;

    // 超大范围查询自动回退致密数组全扫，避免海量空网格查表。
    if (
      !isSafeCellRange(minCx, maxCx, minCy, maxCy) ||
      queryCells > MAX_GRID_QUERY_CELLS ||
      queryCells > count
    ) {
      this.fullScanFallbacks++;
      for (let i = 0; i < count; i++) {
        const entry = layer.entries[i]!;
        if (entry.queryStamp === stamp) continue;
        entry.queryStamp = stamp;
        const shape = entry.shape;
        if (!(shape.group & mask)) continue;
        if (shape.maxX < minX || shape.minX > maxX || shape.maxY < minY || shape.minY > maxY) {
          continue;
        }
        visit(shape);
      }
      return;
    }

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = layer.cells.get(makeCellKey(cx, cy));
        if (!bucket) continue;
        const list = bucket.entries;
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]!;
          if (entry.queryStamp === stamp) continue;
          entry.queryStamp = stamp;
          const shape = entry.shape;
          if (!(shape.group & mask)) continue;
          if (shape.maxX < minX || shape.minX > maxX || shape.maxY < minY || shape.minY > maxY) {
            continue;
          }
          visit(shape);
        }
      }
    }
  }

  private raycastGridLayer(
    layer: UniformGridLayer,
    ox: number,
    oy: number,
    dirX: number,
    dirY: number,
    getMaxDist: () => number,
    stamp: number,
    testEntry: (entry: IndexEntry, stamp: number) => void,
  ): void {
    const count = layer.entries.length;
    if (count === 0) return;

    const maxDist = getMaxDist();
    const cellSize = layer.cellSize;
    const inv = layer.invCellSize;
    const endX = ox + dirX * maxDist;
    const endY = oy + dirY * maxDist;

    let cx = Math.floor(ox * inv);
    let cy = Math.floor(oy * inv);
    const endCx = Math.floor(endX * inv);
    const endCy = Math.floor(endY * inv);

    const estimatedSteps = Math.abs(endCx - cx) + Math.abs(endCy - cy) + 1;
    if (
      !isSafeCellRange(Math.min(cx, endCx), Math.max(cx, endCx), Math.min(cy, endCy), Math.max(cy, endCy)) ||
      estimatedSteps > MAX_GRID_QUERY_CELLS ||
      estimatedSteps > count
    ) {
      this.fullScanFallbacks++;
      for (let i = 0; i < count; i++) {
        testEntry(layer.entries[i]!, stamp);
      }
      return;
    }

    const visitCell = (cellX: number, cellY: number): void => {
      const bucket = layer.cells.get(makeCellKey(cellX, cellY));
      if (!bucket) return;
      const list = bucket.entries;
      for (let i = 0; i < list.length; i++) {
        testEntry(list[i]!, stamp);
      }
    };

    const stepX = dirX > 0 ? 1 : dirX < 0 ? -1 : 0;
    const stepY = dirY > 0 ? 1 : dirY < 0 ? -1 : 0;
    const tDeltaX = Math.abs(dirX) < EPS ? Infinity : cellSize / Math.abs(dirX);
    const tDeltaY = Math.abs(dirY) < EPS ? Infinity : cellSize / Math.abs(dirY);

    let tMaxX =
      stepX > 0
        ? ((cx + 1) * cellSize - ox) / dirX
        : stepX < 0
          ? (cx * cellSize - ox) / dirX
          : Infinity;
    let tMaxY =
      stepY > 0
        ? ((cy + 1) * cellSize - oy) / dirY
        : stepY < 0
          ? (cy * cellSize - oy) / dirY
          : Infinity;

    let t = 0;
    const maxSteps = estimatedSteps + 4;
    for (let step = 0; step <= maxSteps; step++) {
      visitCell(cx, cy);
      if (cx === endCx && cy === endCy) break;
      const limit = getMaxDist();
      const nextT = tMaxX < tMaxY ? tMaxX : tMaxY;
      if (nextT > limit + TOUCH_EPS) break;

      if (Math.abs(tMaxX - tMaxY) <= EPS) {
        // 射线精确穿过格点角时补查两侧邻格，防止漏检紧贴格点的斜向实体。
        visitCell(cx + stepX, cy);
        visitCell(cx, cy + stepY);
        cx += stepX;
        cy += stepY;
        t = tMaxX;
        tMaxX += tDeltaX;
        tMaxY += tDeltaY;
      } else if (tMaxX < tMaxY) {
        cx += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
      } else {
        cy += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
      }
      if (t > limit + TOUCH_EPS) break;
    }
  }
}

const worldSpatialIndices = new WeakMap<World, SpatialIndex2D>();

/** Returns the default shared SpatialIndex2D lazily associated with a World. */
export function getWorldSpatialIndex(world: World): SpatialIndex2D {
  let index = worldSpatialIndices.get(world);
  if (!index) {
    index = new SpatialIndex2D();
    worldSpatialIndices.set(world, index);
  }
  return index;
}
