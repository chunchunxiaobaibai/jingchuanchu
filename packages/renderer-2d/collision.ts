import { component, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { EngineModule } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  createTransformResolver,
  TransformFrameCache,
  type TransformFrameCache as TransformFrameCacheType,
} from './features.js';
export type Collider = (
  { kind: 'rect'; width: number; height: number } | { kind: 'circle'; radius: number }
) & { offsetX?: number; offsetY?: number; group?: number; mask?: number };
export const Collider2D = component<Collider>('Collider2D');
export interface CollisionPair {
  a: Entity;
  b: Entity;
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
function intersects(a: Bounds, b: Bounds): boolean {
  if (a.radius === undefined && b.radius === undefined) return true;
  if (a.radius !== undefined && b.radius !== undefined)
    return (
      (a.centerX - b.centerX) ** 2 + (a.centerY - b.centerY) ** 2 <= (a.radius + b.radius) ** 2
    );
  const circle = a.radius === undefined ? b : a,
    rect = a.radius === undefined ? a : b;
  const x = Math.max(rect.minX, Math.min(rect.maxX, circle.centerX)),
    y = Math.max(rect.minY, Math.min(rect.maxY, circle.centerY));
  return (circle.centerX - x) ** 2 + (circle.centerY - y) ** 2 <= circle.radius! ** 2;
}
function collectBounds(world: World, cache?: TransformFrameCacheType): Bounds[] {
  const resolve = createTransformResolver(world, cache);
  const bounds: Bounds[] = [];
  for (const entity of world.query(Collider2D)) {
    const collider = world.require(entity, Collider2D),
      matrix = resolve(entity),
      offsetX = collider.offsetX ?? 0,
      offsetY = collider.offsetY ?? 0;
    const centerX = matrix[0] * offsetX + matrix[2] * offsetY + matrix[4],
      centerY = matrix[1] * offsetX + matrix[3] * offsetY + matrix[5];
    let radius: number | undefined, minX: number, maxX: number, minY: number, maxY: number;
    if (collider.kind === 'circle') {
      if (!Number.isFinite(collider.radius) || collider.radius < 0)
        throw new Error('Invalid collider radius');
      const a = matrix[0] ** 2 + matrix[1] ** 2,
        b = matrix[2] ** 2 + matrix[3] ** 2,
        c = matrix[0] * matrix[2] + matrix[1] * matrix[3];
      radius = collider.radius * Math.sqrt((a + b + Math.sqrt((a - b) ** 2 + 4 * c * c)) / 2);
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
      // Preserve the original four-corner arithmetic, without point/map arrays.
      const right = offsetX + collider.width,
        bottom = offsetY + collider.height;
      const x1 = matrix[0] * right + matrix[2] * offsetY + matrix[4],
        y1 = matrix[1] * right + matrix[3] * offsetY + matrix[5],
        x2 = matrix[0] * offsetX + matrix[2] * bottom + matrix[4],
        y2 = matrix[1] * offsetX + matrix[3] * bottom + matrix[5],
        x3 = matrix[0] * right + matrix[2] * bottom + matrix[4],
        y3 = matrix[1] * right + matrix[3] * bottom + matrix[5];
      minX = Math.min(centerX, x1, x2, x3);
      maxX = Math.max(centerX, x1, x2, x3);
      minY = Math.min(centerY, y1, y2, y3);
      maxY = Math.max(centerY, y1, y2, y3);
    }
    bounds.push({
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
    });
  }
  return bounds;
}

export interface SpatialQueryOptions {
  readonly mask?: number;
  readonly cache?: TransformFrameCacheType;
}

/** Returns all collider entities covering world point (x, y). */
export function queryPoint(
  world: World,
  x: number,
  y: number,
  options: SpatialQueryOptions = {},
): Entity[] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid query point');
  const mask = options.mask ?? -1;
  const result: Entity[] = [];
  for (const b of collectBounds(world, options.cache)) {
    if (!(b.group & mask)) continue;
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
    if (b.radius !== undefined) {
      if ((x - b.centerX) ** 2 + (y - b.centerY) ** 2 > b.radius ** 2) continue;
    }
    result.push(b.entity);
  }
  return result;
}

/** Returns all collider entities intersecting the world-space circle. */
export function queryCircle(
  world: World,
  x: number,
  y: number,
  radius: number,
  options: SpatialQueryOptions = {},
): Entity[] {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0)
    throw new Error('Invalid query circle');
  const mask = options.mask ?? -1;
  const probe: Bounds = {
    entity: undefined as unknown as Entity,
    minX: x - radius,
    maxX: x + radius,
    minY: y - radius,
    maxY: y + radius,
    centerX: x,
    centerY: y,
    radius,
    group: -1,
    mask,
  };
  const result: Entity[] = [];
  for (const b of collectBounds(world, options.cache)) {
    if (!(b.group & mask)) continue;
    if (b.maxX < probe.minX || b.minX > probe.maxX || b.maxY < probe.minY || b.minY > probe.maxY)
      continue;
    if (intersects(b, probe)) result.push(b.entity);
  }
  return result;
}

/** Returns all collider entities intersecting the world-space axis-aligned rectangle. */
export function queryRect(
  world: World,
  x: number,
  y: number,
  width: number,
  height: number,
  options: SpatialQueryOptions = {},
): Entity[] {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    width < 0 ||
    !Number.isFinite(height) ||
    height < 0
  )
    throw new Error('Invalid query rect');
  const mask = options.mask ?? -1;
  const probe: Bounds = {
    entity: undefined as unknown as Entity,
    minX: x,
    maxX: x + width,
    minY: y,
    maxY: y + height,
    centerX: x + width / 2,
    centerY: y + height / 2,
    radius: undefined,
    group: -1,
    mask,
  };
  const result: Entity[] = [];
  for (const b of collectBounds(world, options.cache)) {
    if (!(b.group & mask)) continue;
    if (b.maxX < probe.minX || b.minX > probe.maxX || b.maxY < probe.minY || b.minY > probe.maxY)
      continue;
    if (intersects(b, probe)) result.push(b.entity);
  }
  return result;
}

/** Rectangles use world-space AABBs; transformed circles use a conservative enclosing circle. */
export function detectCollisions(world: World, cache?: TransformFrameCacheType): CollisionPair[] {
  const bounds = collectBounds(world, cache);
  const count = bounds.length;
  const pairs: CollisionPair[] = [];
  if (count <= 1) return pairs;

  const checkPair = (a: Bounds, b: Bounds): void => {
    if (
      b.minX > a.maxX ||
      a.minX > b.maxX ||
      b.minY > a.maxY ||
      a.minY > b.maxY ||
      !(a.group & b.mask) ||
      !(b.group & a.mask)
    )
      return;
    if (intersects(a, b))
      pairs.push(
        a.entity.index < b.entity.index
          ? { a: a.entity, b: b.entity }
          : { a: b.entity, b: a.entity },
      );
  };

  // Small scenes use 1D sweep-and-prune; larger scenes use 2D spatial hashing to avoid vertical-column O(n^2).
  if (count <= 64) {
    bounds.sort((a, b) => a.minX - b.minX);
    for (let i = 0; i < count; i++) {
      const a = bounds[i]!;
      for (let j = i + 1; j < count; j++) {
        const b = bounds[j]!;
        if (b.minX > a.maxX) break;
        checkPair(a, b);
      }
    }
    return pairs;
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
  return pairs;
}
export function collisionModule(
  options: {
    onEnter?: (pair: CollisionPair) => void;
    onStay?: (pair: CollisionPair) => void;
    onExit?: (pair: CollisionPair) => void;
  } = {},
): EngineModule {
  return {
    id: 'collision-2d',
    setup(engine, scope) {
      let previous = new Map<string, CollisionPair>();
      const frameCache = new TransformFrameCache();
      scope.own(() => {
        previous.clear();
        frameCache.clear();
      });
      engine.addSystem(
        {
          id: 'collision-2d:detect',
          order: 50,
          update({ world }) {
            frameCache.clear();
            const current = new Map<string, CollisionPair>();
            for (const pair of detectCollisions(world, frameCache)) {
              const key = `${pair.a.index}:${pair.a.generation}:${pair.b.index}:${pair.b.generation}`;
              current.set(key, pair);
              if (previous.has(key)) options.onStay?.(pair);
              else options.onEnter?.(pair);
            }
            for (const [key, pair] of previous) if (!current.has(key)) options.onExit?.(pair);
            previous = current;
          },
        },
        scope,
      );
    },
  };
}
