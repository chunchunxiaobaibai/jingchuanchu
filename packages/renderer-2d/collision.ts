import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { EngineModule, Scope, System } from '@xiaobaibaifqy/jingchuanchu-core';
import type { SceneModule } from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import { TransformFrameCache } from './features.js';
import {
  Collider2D,
  getWorldSpatialIndex,
  SpatialIndex2D,
  type Collider,
  type CollisionPair,
  type ContactMode,
  type SpatialBroadphaseMode,
  type SpatialIndexOptions,
  type SpatialIndexStats,
  type WorldColliderKind,
  type WorldColliderShape,
} from './spatial-index.js';

export {
  Collider2D,
  getWorldSpatialIndex,
  SpatialIndex2D,
  type Collider,
  type CollisionPair,
  type ContactMode,
  type SpatialBroadphaseMode,
  type SpatialIndexOptions,
  type SpatialIndexStats,
  type WorldColliderKind,
  type WorldColliderShape,
};

export type CollisionExitReason = 'separated' | 'entity-destroyed' | 'collider-removed';

export interface CollisionExitEvent {
  readonly a: Entity;
  readonly b: Entity;
  readonly aliveA: boolean;
  readonly aliveB: boolean;
  readonly reason: CollisionExitReason;
}

export interface CollisionModuleOptions {
  onEnter?: (pair: CollisionPair) => void;
  onStay?: (pair: CollisionPair) => void;
  /** @deprecated Use onExitEvent so exit callbacks include aliveA, aliveB, and reason. */
  onExit?: (pair: CollisionPair) => void;
  onExitEvent?: (event: CollisionExitEvent) => void;
  /** Contact inclusion semantics. Default: 'touching' (0.6.0 compatible). */
  readonly contactMode?: ContactMode;
  /** Optional shared SpatialIndex2D reused across detection ticks and queries. */
  readonly spatialIndex?: SpatialIndex2D;
}

export interface SpatialQueryOptions {
  readonly mask?: number;
  readonly cache?: TransformFrameCache;
  /** Contact inclusion semantics. Default: 'touching'. */
  readonly contactMode?: ContactMode;
  /** Optional shared SpatialIndex2D instance (defaults to the per-World shared index). */
  readonly spatialIndex?: SpatialIndex2D;
  /** Set false when the caller already synced `spatialIndex` for the current state. Default: true. */
  readonly autoSync?: boolean;
}

export interface DetectCollisionsOptions {
  readonly cache?: TransformFrameCache;
  /** Contact inclusion semantics. Default: 'touching' (0.6.0 compatible). */
  readonly contactMode?: ContactMode;
  /** Optional shared SpatialIndex2D instance (defaults to the per-World shared index). */
  readonly spatialIndex?: SpatialIndex2D;
  /** Set false when the caller already synced `spatialIndex` for the current state. Default: true. */
  readonly autoSync?: boolean;
}

function resolveSyncedIndex(
  world: World,
  cache: TransformFrameCache | undefined,
  spatialIndex: SpatialIndex2D | undefined,
  autoSync: boolean | undefined,
): SpatialIndex2D {
  const index = spatialIndex ?? getWorldSpatialIndex(world);
  if (autoSync !== false) {
    index.sync(world, cache);
  }
  return index;
}

/** Returns all collider entities covering world point (x, y) using exact circle/AABB/OBB/quad geometry. */
export function queryPoint(
  world: World,
  x: number,
  y: number,
  options: SpatialQueryOptions = {},
): Entity[] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid query point');
  const index = resolveSyncedIndex(world, options.cache, options.spatialIndex, options.autoSync);
  return index.queryPoint(x, y, options);
}

/** Returns all collider entities intersecting the world-space circle using exact OBB/quad SAT. */
export function queryCircle(
  world: World,
  x: number,
  y: number,
  radius: number,
  options: SpatialQueryOptions = {},
): Entity[] {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0) {
    throw new Error('Invalid query circle');
  }
  const index = resolveSyncedIndex(world, options.cache, options.spatialIndex, options.autoSync);
  return index.queryCircle(x, y, radius, options);
}

/** Returns all collider entities intersecting the world-space axis-aligned rectangle using exact OBB/quad SAT. */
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
  ) {
    throw new Error('Invalid query rect');
  }
  const index = resolveSyncedIndex(world, options.cache, options.spatialIndex, options.autoSync);
  return index.queryRect(x, y, width, height, options);
}

/**
 * Detects colliding collider pairs using exact circle, AABB, OBB, and sheared convex quad SAT.
 * Defaults to `contactMode: 'touching'` for 0.6.0 compatibility; pass `{ contactMode: 'penetrating' }`
 * to match strict penetration semantics identically with `detectCollisionContacts`.
 */
export function detectCollisions(
  world: World,
  cacheOrOptions?: TransformFrameCache | DetectCollisionsOptions,
): CollisionPair[] {
  const isCache = cacheOrOptions instanceof TransformFrameCache;
  const cache = isCache ? cacheOrOptions : cacheOrOptions?.cache;
  const contactMode: ContactMode = isCache
    ? 'touching'
    : (cacheOrOptions?.contactMode ?? 'touching');
  const spatialIndex = isCache ? undefined : cacheOrOptions?.spatialIndex;
  const autoSync = isCache ? undefined : cacheOrOptions?.autoSync;

  const index = resolveSyncedIndex(world, cache, spatialIndex, autoSync);
  return index.detectPairs(contactMode);
}

export function collisionModule(options: CollisionModuleOptions = {}): EngineModule & SceneModule {
  const register = (scope: Scope, addSystem: (system: System) => void): void => {
    let previous = new Map<string, CollisionPair>();
    const frameCache = new TransformFrameCache();
    const ownedIndex = options.spatialIndex ? undefined : new SpatialIndex2D();
    const spatialIndex = options.spatialIndex ?? ownedIndex!;
    const contactMode: ContactMode = options.contactMode ?? 'touching';

    scope.own(() => {
      previous.clear();
      frameCache.clear();
      ownedIndex?.dispose();
    });

    addSystem({
      id: 'collision-2d:detect',
      order: 50,
      update({ world }) {
        frameCache.clear();
        const current = new Map<string, CollisionPair>();
        for (const pair of detectCollisions(world, {
          cache: frameCache,
          spatialIndex,
          contactMode,
        })) {
          const key = `${pair.a.index}:${pair.a.generation}:${pair.b.index}:${pair.b.generation}`;
          current.set(key, pair);
          if (previous.has(key)) options.onStay?.(pair);
          else options.onEnter?.(pair);
        }
        for (const [key, pair] of previous) {
          if (current.has(key)) continue;
          options.onExit?.(pair);
          if (options.onExitEvent) {
            const aliveA = world.isAlive(pair.a);
            const aliveB = world.isAlive(pair.b);
            const reason: CollisionExitReason =
              !aliveA || !aliveB
                ? 'entity-destroyed'
                : !world.has(pair.a, Collider2D) || !world.has(pair.b, Collider2D)
                  ? 'collider-removed'
                  : 'separated';
            options.onExitEvent({ a: pair.a, b: pair.b, aliveA, aliveB, reason });
          }
        }
        previous = current;
      },
    });
  };
  return {
    id: 'collision-2d',
    setup(engine, scope) {
      register(scope, (system) => engine.addSystem(system, scope));
    },
    setupScene(context) {
      register(context.scope, (system) => context.addSystem(system));
    },
  };
}
