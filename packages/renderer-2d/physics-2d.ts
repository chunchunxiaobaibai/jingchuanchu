import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Collider2D } from './collision.js';
import { Position2D, type Point } from './components.js';
import {
  createTransformResolver,
  inverse,
  Transform2D,
  type Matrix2D,
  type TransformFrameCache,
} from './features.js';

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

export interface MoveAndSlideOptions {
  readonly solidMask?: number;
  readonly oneWayMask?: number;
  readonly maxIterations?: number;
  readonly cache?: TransformFrameCache;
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

export interface RaycastHit {
  readonly entity: Entity;
  readonly distance: number;
  readonly pointX: number;
  readonly pointY: number;
  readonly normalX: number;
  readonly normalY: number;
}

export interface RaycastOptions {
  readonly mask?: number;
  readonly ignore?: Entity;
  readonly all?: boolean;
  readonly cache?: TransformFrameCache;
}

interface Bounds {
  entity: Entity;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  centerX: number;
  centerY: number;
  radius: number | undefined;
  group: number;
  mask: number;
}

const ONE_WAY_EPSILON = 1e-3;
const SWEEP_PERP_EPSILON = 1e-9;

function sameEntity(a: Entity, b: Entity): boolean {
  return (
    a === b ||
    (a.worldId === b.worldId && a.index === b.index && a.generation === b.generation)
  );
}

function buildBounds(
  world: World,
  entity: Entity,
  resolve: (target: Entity) => readonly [number, number, number, number, number, number],
): Bounds {
  const collider = world.require(entity, Collider2D);
  const matrix = resolve(entity);
  const offsetX = collider.offsetX ?? 0;
  const offsetY = collider.offsetY ?? 0;
  const originX = matrix[0] * offsetX + matrix[2] * offsetY + matrix[4];
  const originY = matrix[1] * offsetX + matrix[3] * offsetY + matrix[5];

  let radius: number | undefined;
  let minX: number;
  let maxX: number;
  let minY: number;
  let maxY: number;
  let centerX: number;
  let centerY: number;

  if (collider.kind === 'circle') {
    if (!Number.isFinite(collider.radius) || collider.radius < 0)
      throw new Error('Invalid collider radius');
    const a = matrix[0] ** 2 + matrix[1] ** 2;
    const b = matrix[2] ** 2 + matrix[3] ** 2;
    const c = matrix[0] * matrix[2] + matrix[1] * matrix[3];
    radius = collider.radius * Math.sqrt((a + b + Math.sqrt((a - b) ** 2 + 4 * c * c)) / 2);
    centerX = originX;
    centerY = originY;
    minX = centerX - radius;
    maxX = centerX + radius;
    minY = centerY - radius;
    maxY = centerY + radius;
  } else {
    if (
      !Number.isFinite(collider.width) ||
      collider.width < 0 ||
      !Number.isFinite(collider.height) ||
      collider.height < 0
    )
      throw new Error('Invalid collider dimensions');
    const right = offsetX + collider.width;
    const bottom = offsetY + collider.height;
    const x1 = matrix[0] * right + matrix[2] * offsetY + matrix[4];
    const y1 = matrix[1] * right + matrix[3] * offsetY + matrix[5];
    const x2 = matrix[0] * offsetX + matrix[2] * bottom + matrix[4];
    const y2 = matrix[1] * offsetX + matrix[3] * bottom + matrix[5];
    const x3 = matrix[0] * right + matrix[2] * bottom + matrix[4];
    const y3 = matrix[1] * right + matrix[3] * bottom + matrix[5];
    minX = Math.min(originX, x1, x2, x3);
    maxX = Math.max(originX, x1, x2, x3);
    minY = Math.min(originY, y1, y2, y3);
    maxY = Math.max(originY, y1, y2, y3);
    centerX = (minX + maxX) * 0.5;
    centerY = (minY + maxY) * 0.5;
  }

  return {
    entity,
    minX,
    maxX,
    minY,
    maxY,
    centerX,
    centerY,
    radius,
    group: collider.group ?? 1,
    mask: collider.mask ?? -1,
  };
}

function collectBounds(world: World, cache?: TransformFrameCache): Bounds[] {
  const resolve = createTransformResolver(world, cache);
  const bounds: Bounds[] = [];
  for (const entity of world.query(Collider2D)) {
    bounds.push(buildBounds(world, entity, resolve));
  }
  return bounds;
}

/**
 * Computes MTV contact with normal pointing from b toward a.
 * Returns null if the two shapes are separated or only touching with zero penetration.
 */
function computeContact(a: Bounds, b: Bounds): CollisionContact | null {
  if (a.radius === undefined && b.radius === undefined) {
    // rect vs rect (world AABB): compare all 4 directed exit distances so containment separates fully in one step.
    const pushLeft = a.maxX - b.minX;
    const pushRight = b.maxX - a.minX;
    const pushUp = a.maxY - b.minY;
    const pushDown = b.maxY - a.minY;
    if (pushLeft <= 0 || pushRight <= 0 || pushUp <= 0 || pushDown <= 0) return null;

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

  if (a.radius !== undefined && b.radius !== undefined) {
    // circle vs circle
    const dx = a.centerX - b.centerX;
    const dy = a.centerY - b.centerY;
    const sumR = a.radius + b.radius;
    const distSq = dx * dx + dy * dy;
    if (sumR <= 0 || distSq >= sumR * sumR) return null;

    const dist = Math.sqrt(distSq);
    if (dist < 1e-9) {
      // Concentric fallback: push along +X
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
    const penetration = sumR - dist;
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

  // rect vs circle: compute normal from rect toward circle, then flip if a is rect
  const aIsCircle = a.radius !== undefined;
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
    if (distSq >= r * r) return null;
    const dist = Math.sqrt(distSq);
    normalX = dx / dist;
    normalY = dy / dist;
    penetration = r - dist;
  } else {
    // Circle center is inside or on the boundary of the rect; push out via nearest edge.
    const leftDist = circle.centerX - rect.minX;
    const rightDist = rect.maxX - circle.centerX;
    const topDist = circle.centerY - rect.minY;
    const bottomDist = rect.maxY - circle.centerY;
    const minDist = Math.min(leftDist, rightDist, topDist, bottomDist);
    penetration = minDist + r;
    if (penetration <= 0) return null;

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

/**
 * Detects overlapping collider pairs and computes MTV contacts.
 * Uses 1D sweep-and-prune for <= 64 colliders and 2D spatial hashing for > 64 colliders.
 */
export function detectCollisionContacts(
  world: World,
  cache?: TransformFrameCache,
): CollisionContact[] {
  const bounds = collectBounds(world, cache);
  const count = bounds.length;
  const contacts: CollisionContact[] = [];
  if (count <= 1) return contacts;

  const checkPair = (first: Bounds, second: Bounds): void => {
    if (
      second.minX >= first.maxX ||
      first.minX >= second.maxX ||
      second.minY >= first.maxY ||
      first.minY >= second.maxY ||
      !(first.group & second.mask) ||
      !(second.group & first.mask)
    )
      return;

    const a = first.entity.index < second.entity.index ? first : second;
    const b = first.entity.index < second.entity.index ? second : first;
    const contact = computeContact(a, b);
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
    sizeSum += b.maxX - b.minX + (b.maxY - b.minY);
  }
  const avgSize = sizeSum / (count * 2);
  const cellSize = Math.max(16, Math.min(512, Math.ceil(avgSize * 2) || 64));
  const invCell = 1 / cellSize;
  const cells = new Map<number, number[]>();
  const oversized: number[] = [];

  for (let i = 0; i < count; i++) {
    const b = bounds[i]!;
    const minCx = Math.floor(b.minX * invCell);
    const maxCx = Math.floor(b.maxX * invCell);
    const minCy = Math.floor(b.minY * invCell);
    const maxCy = Math.floor(b.maxY * invCell);
    if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > 16) {
      oversized.push(i);
      continue;
    }
    for (let cx = minCx; cx <= maxCx; cx++) {
      const rowKey = (cx + 0x200000) * 0x400000;
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = rowKey + (cy + 0x200000);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(i);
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
      for (let b = a + 1; b < bucket.length; b++) testIndices(i, bucket[b]!);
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

function shiftBounds(bounds: Bounds, dx: number, dy: number): void {
  bounds.minX += dx;
  bounds.maxX += dx;
  bounds.minY += dy;
  bounds.maxY += dy;
  bounds.centerX += dx;
  bounds.centerY += dy;
}

interface SweepCandidate {
  distance: number;
  travel: number;
  normalX: number;
  normalY: number;
  preOverlap: boolean;
}

function sweepSolidAxis(
  self: Bounds,
  obs: Bounds,
  axis: 'x' | 'y',
  delta: number,
): SweepCandidate | null {
  const absDelta = Math.abs(delta);

  if (self.radius === undefined && obs.radius === undefined) {
    if (axis === 'x') {
      const epsY = Math.min(SWEEP_PERP_EPSILON, (self.maxY - self.minY) * 0.25);
      if (self.maxY - epsY <= obs.minY || obs.maxY <= self.minY + epsY) return null;

      if (delta > 0) {
        if (self.maxX <= obs.minX) {
          const dist = obs.minX - self.maxX;
          if (dist < delta) {
            return { distance: dist, travel: dist, normalX: -1, normalY: 0, preOverlap: false };
          }
          return null;
        }
        if (self.minX >= obs.maxX) return null;
        const pushLeft = self.maxX - obs.minX;
        const pushRight = obs.maxX - self.minX;
        if (pushLeft <= pushRight) {
          return { distance: 0, travel: 0, normalX: -1, normalY: 0, preOverlap: true };
        }
        return null;
      }

      if (self.minX >= obs.maxX) {
        const dist = self.minX - obs.maxX;
        if (dist < absDelta) {
          return { distance: dist, travel: -dist, normalX: 1, normalY: 0, preOverlap: false };
        }
        return null;
      }
      if (self.maxX <= obs.minX) return null;
      const pushLeft = self.maxX - obs.minX;
      const pushRight = obs.maxX - self.minX;
      if (pushRight <= pushLeft) {
        return { distance: 0, travel: 0, normalX: 1, normalY: 0, preOverlap: true };
      }
      return null;
    }

    const epsX = Math.min(SWEEP_PERP_EPSILON, (self.maxX - self.minX) * 0.25);
    if (self.maxX - epsX <= obs.minX || obs.maxX <= self.minX + epsX) return null;

    if (delta > 0) {
      if (self.maxY <= obs.minY) {
        const dist = obs.minY - self.maxY;
        if (dist < delta) {
          return { distance: dist, travel: dist, normalX: 0, normalY: -1, preOverlap: false };
        }
        return null;
      }
      if (self.minY >= obs.maxY) return null;
      const pushUp = self.maxY - obs.minY;
      const pushDown = obs.maxY - self.minY;
      if (pushUp <= pushDown) {
        return { distance: 0, travel: 0, normalX: 0, normalY: -1, preOverlap: true };
      }
      return null;
    }

    if (self.minY >= obs.maxY) {
      const dist = self.minY - obs.maxY;
      if (dist < absDelta) {
        return { distance: dist, travel: -dist, normalX: 0, normalY: 1, preOverlap: false };
      }
      return null;
    }
    if (self.maxY <= obs.minY) return null;
    const pushUp = self.maxY - obs.minY;
    const pushDown = obs.maxY - self.minY;
    if (pushDown <= pushUp) {
      return { distance: 0, travel: 0, normalX: 0, normalY: 1, preOverlap: true };
    }
    return null;
  }

  if (self.radius !== undefined && obs.radius !== undefined) {
    const sumR = self.radius + obs.radius;
    if (sumR <= 0) return null;
    const vx = axis === 'x' ? delta : 0;
    const vy = axis === 'y' ? delta : 0;
    const rx = self.centerX - obs.centerX;
    const ry = self.centerY - obs.centerY;
    const a = vx * vx + vy * vy;
    const b = rx * vx + ry * vy;
    const c = rx * rx + ry * ry - sumR * sumR;

    if (c < 0) {
      if (b <= 0) {
        return { distance: 0, travel: 0, normalX: 0, normalY: 0, preOverlap: true };
      }
      return null;
    }
    if (b >= 0) return null;
    const disc = b * b - a * c;
    if (disc <= 0) return null;

    const t = Math.max(0, (-b - Math.sqrt(disc)) / a);
    if (t >= 1) return null;

    const hitRx = rx + t * vx;
    const hitRy = ry + t * vy;
    const len = Math.hypot(hitRx, hitRy);
    const normalX = len > 1e-12 ? hitRx / len : axis === 'x' ? (delta > 0 ? -1 : 1) : 0;
    const normalY = len > 1e-12 ? hitRy / len : axis === 'y' ? (delta > 0 ? -1 : 1) : 0;
    return {
      distance: t * absDelta,
      travel: t * delta,
      normalX,
      normalY,
      preOverlap: false,
    };
  }

  const selfIsCircle = self.radius !== undefined;
  const circle = selfIsCircle ? self : obs;
  const rect = selfIsCircle ? obs : self;
  const r = circle.radius!;
  if (r <= 0) return null;
  const circleDelta = selfIsCircle ? delta : -delta;

  if (axis === 'x') {
    const closestY = Math.max(rect.minY, Math.min(rect.maxY, circle.centerY));
    const dyRect = circle.centerY - closestY;
    const chordSq = r * r - dyRect * dyRect;
    if (chordSq <= 1e-18) return null;
    const halfChord = Math.sqrt(chordSq);
    const extMinX = rect.minX - halfChord;
    const extMaxX = rect.maxX + halfChord;

    if (circleDelta > 0) {
      if (circle.centerX <= extMinX) {
        const dist = extMinX - circle.centerX;
        if (dist < absDelta) {
          let nx = -halfChord / r;
          let ny = dyRect / r;
          if (!selfIsCircle) {
            nx = -nx;
            ny = -ny;
          }
          return {
            distance: dist,
            travel: delta > 0 ? dist : -dist,
            normalX: nx,
            normalY: ny,
            preOverlap: false,
          };
        }
        return null;
      }
      if (circle.centerX >= extMaxX) return null;
      if (circle.centerX - extMinX <= extMaxX - circle.centerX) {
        return { distance: 0, travel: 0, normalX: 0, normalY: 0, preOverlap: true };
      }
      return null;
    }

    if (circle.centerX >= extMaxX) {
      const dist = circle.centerX - extMaxX;
      if (dist < absDelta) {
        let nx = halfChord / r;
        let ny = dyRect / r;
        if (!selfIsCircle) {
          nx = -nx;
          ny = -ny;
        }
        return {
          distance: dist,
          travel: delta > 0 ? dist : -dist,
          normalX: nx,
          normalY: ny,
          preOverlap: false,
        };
      }
      return null;
    }
    if (circle.centerX <= extMinX) return null;
    if (extMaxX - circle.centerX <= circle.centerX - extMinX) {
      return { distance: 0, travel: 0, normalX: 0, normalY: 0, preOverlap: true };
    }
    return null;
  }

  const closestX = Math.max(rect.minX, Math.min(rect.maxX, circle.centerX));
  const dxRect = circle.centerX - closestX;
  const chordSq = r * r - dxRect * dxRect;
  if (chordSq <= 1e-18) return null;
  const halfChord = Math.sqrt(chordSq);
  const extMinY = rect.minY - halfChord;
  const extMaxY = rect.maxY + halfChord;

  if (circleDelta > 0) {
    if (circle.centerY <= extMinY) {
      const dist = extMinY - circle.centerY;
      if (dist < absDelta) {
        let nx = dxRect / r;
        let ny = -halfChord / r;
        if (!selfIsCircle) {
          nx = -nx;
          ny = -ny;
        }
        return {
          distance: dist,
          travel: delta > 0 ? dist : -dist,
          normalX: nx,
          normalY: ny,
          preOverlap: false,
        };
      }
      return null;
    }
    if (circle.centerY >= extMaxY) return null;
    if (circle.centerY - extMinY <= extMaxY - circle.centerY) {
      return { distance: 0, travel: 0, normalX: 0, normalY: 0, preOverlap: true };
    }
    return null;
  }

  if (circle.centerY >= extMaxY) {
    const dist = circle.centerY - extMaxY;
    if (dist < absDelta) {
      let nx = dxRect / r;
      let ny = halfChord / r;
      if (!selfIsCircle) {
        nx = -nx;
        ny = -ny;
      }
      return {
        distance: dist,
        travel: delta > 0 ? dist : -dist,
        normalX: nx,
        normalY: ny,
        preOverlap: false,
      };
    }
    return null;
  }
  if (circle.centerY <= extMinY) return null;
  if (extMaxY - circle.centerY <= circle.centerY - extMinY) {
    return { distance: 0, travel: 0, normalX: 0, normalY: 0, preOverlap: true };
  }
  return null;
}

/**
 * Moves an entity by world-space displacement (dx, dy) with axis-separated swept first-contact
 * and iterative MTV resolution against solid and optional one-way platform colliders.
 * When the entity has a parent Transform2D, world-space motion is mapped into local Transform2D
 * coordinates via the inverse parent matrix (throwing if the parent transform is non-invertible).
 */
export function moveAndSlide(
  world: World,
  entity: Entity,
  dx: number,
  dy: number,
  options: MoveAndSlideOptions = {},
): MoveAndSlideResult {
  if (!Number.isFinite(dx) || !Number.isFinite(dy))
    throw new Error('Invalid moveAndSlide delta');

  // Ensure entity has a collider and a mutable transform or position component.
  world.require(entity, Collider2D);
  const transform = world.get(entity, Transform2D);
  const position = transform ? undefined : world.get(entity, Position2D);
  const target = transform ?? position;
  if (!target) throw new Error('Entity requires Transform2D or Position2D');

  const solidMask = options.solidMask ?? ~0;
  const oneWayMask = options.oneWayMask ?? 0;
  const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 4));

  // Resolve the moving entity without reading a potentially stale frame cache entry.
  const selfResolve = createTransformResolver(world);
  let invParentMatrix: Matrix2D | undefined;
  if (transform?.parent !== undefined) {
    invParentMatrix = inverse(selfResolve(transform.parent));
  }
  const selfMatrix = selfResolve(entity);
  const initialWorldX = selfMatrix[4];
  const initialWorldY = selfMatrix[5];
  const selfBounds = buildBounds(world, entity, selfResolve);
  const prevBottom = selfBounds.maxY;

  const otherResolve = createTransformResolver(world, options.cache);
  const solids: Bounds[] = [];
  const oneWays: Bounds[] = [];

  for (const other of world.query(Collider2D)) {
    if (sameEntity(other, entity)) continue;
    const otherBounds = buildBounds(world, other, otherResolve);
    const isOneWay = oneWayMask !== 0 && (otherBounds.group & oneWayMask) !== 0;
    if (isOneWay) {
      // One-way platforms only block downward motion when previously at or above the top edge.
      if (dy >= 0 && prevBottom <= otherBounds.minY + ONE_WAY_EPSILON) {
        oneWays.push(otherBounds);
      }
      continue;
    }
    if ((otherBounds.group & solidMask) !== 0) {
      solids.push(otherBounds);
    }
  }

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
    shiftBounds(selfBounds, mx, my);
  };

  const recordFlags = (contact: CollisionContact): void => {
    if (contact.normalY < -0.5) grounded = true;
    if (contact.normalY > 0.5) hitCeiling = true;
    if (contact.normalX > 0.5) hitWallLeft = true;
    if (contact.normalX < -0.5) hitWallRight = true;
  };

  const resolveStep = (includeOneWay: boolean): void => {
    for (let iter = 0; iter < maxIterations; iter++) {
      let deepest: CollisionContact | null = null;

      for (let i = 0; i < solids.length; i++) {
        const obs = solids[i]!;
        if (
          obs.minX >= selfBounds.maxX ||
          selfBounds.minX >= obs.maxX ||
          obs.minY >= selfBounds.maxY ||
          selfBounds.minY >= obs.maxY
        )
          continue;
        const contact = computeContact(selfBounds, obs);
        if (contact && (!deepest || contact.penetration > deepest.penetration)) {
          deepest = contact;
        }
      }

      if (includeOneWay) {
        for (let i = 0; i < oneWays.length; i++) {
          const obs = oneWays[i]!;
          // One-way platforms resolve strictly upward onto their top edge (obs.minY),
          // preventing fast downward steps from tunneling through thin platforms.
          if (obs.minX >= selfBounds.maxX || selfBounds.minX >= obs.maxX) continue;
          const penetration = selfBounds.maxY - obs.minY;
          if (penetration <= 0) continue;
          const contact: CollisionContact = {
            a: selfBounds.entity,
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

  const sweepAxis = (axis: 'x' | 'y', delta: number, includeOneWay: boolean): void => {
    const absDelta = Math.abs(delta);
    let best: SweepCandidate | null = null;
    let bestEntity: Entity | undefined;

    for (let i = 0; i < solids.length; i++) {
      const obs = solids[i]!;
      const candidate = sweepSolidAxis(selfBounds, obs, axis, delta);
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

    if (includeOneWay && axis === 'y' && delta > 0) {
      const epsX = Math.min(SWEEP_PERP_EPSILON, (selfBounds.maxX - selfBounds.minX) * 0.25);
      for (let i = 0; i < oneWays.length; i++) {
        const obs = oneWays[i]!;
        if (selfBounds.maxX - epsX <= obs.minX || obs.maxX <= selfBounds.minX + epsX) continue;
        if (selfBounds.maxY + delta <= obs.minY) continue;
        const rawDist = obs.minY - selfBounds.maxY;
        const candidate: SweepCandidate =
          rawDist < 0
            ? { distance: 0, travel: 0, normalX: 0, normalY: -1, preOverlap: true }
            : { distance: rawDist, travel: rawDist, normalX: 0, normalY: -1, preOverlap: false };
        if (
          !best ||
          candidate.distance < best.distance ||
          (candidate.distance === best.distance && candidate.preOverlap && !best.preOverlap)
        ) {
          best = candidate;
          bestEntity = obs.entity;
        }
      }
    }

    if (!best) {
      applyWorldDelta(axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
      resolveStep(includeOneWay);
      return;
    }

    if (best.preOverlap) {
      resolveStep(includeOneWay);
      return;
    }

    applyWorldDelta(axis === 'x' ? best.travel : 0, axis === 'y' ? best.travel : 0);
    const remaining = absDelta - best.distance;
    const contact: CollisionContact = {
      a: selfBounds.entity,
      b: bestEntity!,
      normalX: best.normalX,
      normalY: best.normalY,
      penetration: remaining,
      mtvX: best.normalX * remaining,
      mtvY: best.normalY * remaining,
    };
    contacts.push(contact);
    recordFlags(contact);
    resolveStep(includeOneWay);
  };

  if (dx !== 0) {
    sweepAxis('x', dx, false);
  }

  if (dy !== 0) {
    sweepAxis('y', dy, true);
  } else if (dx === 0) {
    resolveStep(true);
  }

  if (totalWorldDx !== 0 || totalWorldDy !== 0) {
    if (invParentMatrix) {
      target.x += invParentMatrix[0] * totalWorldDx + invParentMatrix[2] * totalWorldDy;
      target.y += invParentMatrix[1] * totalWorldDx + invParentMatrix[3] * totalWorldDy;
    } else {
      target.x += totalWorldDx;
      target.y += totalWorldDy;
    }
  }

  // Clear the frame cache so descendants of a moved entity never read stale cached matrices.
  if (options.cache) {
    options.cache.clear();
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
}

function intersectRayAabb(
  ox: number,
  oy: number,
  dirX: number,
  dirY: number,
  maxDistance: number,
  bounds: Bounds,
): RaycastHit | null {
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

  if (Math.abs(dirY) < 1e-12) {
    if (oy < bounds.minY || oy > bounds.maxY) return null;
    tMinY = -Infinity;
    tMaxY = Infinity;
  } else {
    const invDy = 1 / dirY;
    const t1 = (bounds.minY - oy) * invDy;
    const t2 = (bounds.maxY - oy) * invDy;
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
      entity: bounds.entity,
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
    entity: bounds.entity,
    distance: tEnter,
    pointX: ox + dirX * tEnter,
    pointY: oy + dirY * tEnter,
    normalX,
    normalY,
  };
}

function intersectRayCircle(
  ox: number,
  oy: number,
  dirX: number,
  dirY: number,
  maxDistance: number,
  bounds: Bounds,
): RaycastHit | null {
  const r = bounds.radius!;
  const mx = ox - bounds.centerX;
  const my = oy - bounds.centerY;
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
      entity: bounds.entity,
      distance: 0,
      pointX: ox,
      pointY: oy,
      normalX: dist > 1e-12 ? mx / dist : -dirX,
      normalY: dist > 1e-12 ? my / dist : -dirY,
    };
  }

  const pointX = ox + dirX * t;
  const pointY = oy + dirY * t;
  const nx = pointX - bounds.centerX;
  const ny = pointY - bounds.centerY;
  const nLen = Math.hypot(nx, ny);

  return {
    entity: bounds.entity,
    distance: t,
    pointX,
    pointY,
    normalX: nLen > 1e-12 ? nx / nLen : -dirX,
    normalY: nLen > 1e-12 ? ny / nLen : -dirY,
  };
}

/**
 * Casts a 2D ray against all matching colliders in the world.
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
  )
    throw new Error('Invalid raycast parameters');

  if (maxDistance <= 0) return [];
  const len = Math.hypot(direction.x, direction.y);
  if (len < 1e-12) return [];

  const dirX = direction.x / len;
  const dirY = direction.y / len;
  const mask = options.mask ?? -1;
  const ignore = options.ignore;
  const hits: RaycastHit[] = [];

  for (const bounds of collectBounds(world, options.cache)) {
    if (ignore !== undefined && sameEntity(bounds.entity, ignore)) continue;
    if (!(bounds.group & mask)) continue;

    const hit =
      bounds.radius !== undefined
        ? intersectRayCircle(origin.x, origin.y, dirX, dirY, maxDistance, bounds)
        : intersectRayAabb(origin.x, origin.y, dirX, dirY, maxDistance, bounds);
    if (hit) hits.push(hit);
  }

  hits.sort((a, b) => a.distance - b.distance);
  if (options.all) return hits;
  return hits.length > 0 ? [hits[0]!] : [];
}
