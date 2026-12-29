import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Engine } from '@xiaobaibaifqy/jingchuanchu-core';
import { World, type Entity } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Position2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  Collider2D,
  collisionModule,
  detectCollisions,
  queryCircle,
  queryPoint,
  queryRect,
  SpatialIndex2D,
  type ContactMode,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import {
  createTransformResolver,
  Transform2D,
  TransformFrameCache,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/features';
import {
  detectCollisionContacts,
  moveAndSlide,
  raycast2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/physics';
import {
  buildWorldColliderShape,
  computeShapeContact,
  type WorldColliderShape,
} from '../packages/renderer-2d/spatial-index.js';

function approx(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function pairKeys(pairs: readonly { a: Entity; b: Entity }[]): string[] {
  return pairs
    .map((p) => {
      const lo = Math.min(p.a.index, p.b.index);
      const hi = Math.max(p.a.index, p.b.index);
      return `${lo}:${hi}`;
    })
    .sort();
}

function bruteForcePairs(world: World, mode: ContactMode): string[] {
  const resolve = createTransformResolver(world);
  const shapes: WorldColliderShape[] = [];
  for (const entity of world.query(Collider2D)) {
    shapes.push(buildWorldColliderShape(entity, world.require(entity, Collider2D), resolve(entity)));
  }
  const out: string[] = [];
  for (let i = 0; i < shapes.length; i++) {
    const a = shapes[i]!;
    for (let j = i + 1; j < shapes.length; j++) {
      const b = shapes[j]!;
      if (!(a.group & b.mask) || !(b.group & a.mask)) continue;
      if (computeShapeContact(a, b, mode) !== null) {
        const lo = Math.min(a.entity.index, b.entity.index);
        const hi = Math.max(a.entity.index, b.entity.index);
        out.push(`${lo}:${hi}`);
      }
    }
  }
  return out.sort();
}

describe('H7: unified bounds/narrow-phase and explicit ContactMode', () => {
  it('aligns detectCollisions and detectCollisionContacts 100% under explicit contactMode while preserving legacy defaults', () => {
    const world = new World();
    try {
      const a = world.create();
      const b = world.create();
      world.set(a, Position2D, { x: 0, y: 0 });
      world.set(a, Collider2D, { kind: 'rect', width: 10, height: 10 });
      world.set(b, Position2D, { x: 10, y: 0 });
      world.set(b, Collider2D, { kind: 'rect', width: 10, height: 10 });

      // 0.6.0 backward-compatible defaults
      assert.equal(detectCollisions(world).length, 1);
      assert.equal(detectCollisionContacts(world).length, 0);

      // Explicit touching mode: both return 1 with zero MTV and unit normal
      const touchPairs = detectCollisions(world, { contactMode: 'touching' });
      const touchContacts = detectCollisionContacts(world, { contactMode: 'touching' });
      assert.equal(touchPairs.length, 1);
      assert.equal(touchContacts.length, 1);
      assert.equal(touchContacts[0]!.a, a);
      assert.equal(touchContacts[0]!.b, b);
      approx(Math.hypot(touchContacts[0]!.normalX, touchContacts[0]!.normalY), 1);
      approx(touchContacts[0]!.normalX, -1);
      approx(touchContacts[0]!.normalY, 0);
      approx(touchContacts[0]!.penetration, 0);
      approx(touchContacts[0]!.mtvX, 0);
      approx(touchContacts[0]!.mtvY, 0);

      // Explicit penetrating mode: both return 0
      assert.equal(detectCollisions(world, { contactMode: 'penetrating' }).length, 0);
      assert.equal(detectCollisionContacts(world, { contactMode: 'penetrating' }).length, 0);
    } finally {
      world.dispose();
    }
  });

  it('keeps detectCollisions and detectCollisionContacts identical across touching circle, AABB, OBB, and sheared quads', () => {
    const world = new World();
    try {
      // Touching circles
      const c1 = world.create();
      const c2 = world.create();
      world.set(c1, Position2D, { x: 0, y: 0 });
      world.set(c1, Collider2D, { kind: 'circle', radius: 5 });
      world.set(c2, Position2D, { x: 10, y: 0 });
      world.set(c2, Collider2D, { kind: 'circle', radius: 5 });

      // Touching rotated OBB and circle: 45-deg bar half-thickness 4 at x=100, circle r=6 at perpendicular dist 10
      const obb = world.create();
      const obbCircle = world.create();
      world.set(obb, Transform2D, { x: 100, y: 0, rotation: Math.PI / 4 });
      world.set(obb, Collider2D, { kind: 'rect', width: 40, height: 8, offsetX: -20, offsetY: -4 });
      world.set(obbCircle, Position2D, { x: 100 + 10 * Math.SQRT1_2, y: -10 * Math.SQRT1_2 });
      world.set(obbCircle, Collider2D, { kind: 'circle', radius: 6 });

      // Touching rotated OBB vs rotated OBB (parallel 45-deg bars separated by exactly 8 perpendicular)
      const obbA = world.create();
      const obbB = world.create();
      world.set(obbA, Transform2D, { x: 200, y: 0, rotation: Math.PI / 4 });
      world.set(obbA, Collider2D, { kind: 'rect', width: 30, height: 8, offsetX: -15, offsetY: -4 });
      world.set(obbB, Transform2D, {
        x: 200 + 8 * Math.SQRT1_2,
        y: -8 * Math.SQRT1_2,
        rotation: Math.PI / 4,
      });
      world.set(obbB, Collider2D, { kind: 'rect', width: 30, height: 8, offsetX: -15, offsetY: -4 });

      // Strictly penetrating AABB pair
      const p1 = world.create();
      const p2 = world.create();
      world.set(p1, Position2D, { x: 300, y: 0 });
      world.set(p1, Collider2D, { kind: 'rect', width: 10, height: 10 });
      world.set(p2, Position2D, { x: 306, y: 0 });
      world.set(p2, Collider2D, { kind: 'rect', width: 10, height: 10 });

      for (const mode of ['touching', 'penetrating'] as const) {
        const pairs = detectCollisions(world, { contactMode: mode });
        const contacts = detectCollisionContacts(world, { contactMode: mode });
        assert.deepEqual(pairKeys(pairs), pairKeys(contacts));
        assert.deepEqual(pairKeys(pairs), bruteForcePairs(world, mode));
      }

      assert.equal(detectCollisions(world, { contactMode: 'touching' }).length, 4);
      assert.equal(detectCollisions(world, { contactMode: 'penetrating' }).length, 1);
    } finally {
      world.dispose();
    }
  });

  it('supports contactMode in collisionModule and spatial queries', () => {
    const engine = new Engine({ tickRate: 60 });
    const events: string[] = [];
    engine.install([
      collisionModule({
        contactMode: 'penetrating',
        onEnter: () => events.push('enter'),
        onStay: () => events.push('stay'),
        onExitEvent: (e) => events.push(`exit:${e.reason}`),
      }),
    ]);

    try {
      const a = engine.world.create();
      const b = engine.world.create();
      engine.world.set(a, Position2D, { x: 0, y: 0 });
      engine.world.set(a, Collider2D, { kind: 'rect', width: 10, height: 10 });
      engine.world.set(b, Position2D, { x: 10, y: 0 });
      engine.world.set(b, Collider2D, { kind: 'rect', width: 10, height: 10 });

      // Boundary point & touching rect queries respect contactMode
      assert.deepEqual(queryPoint(engine.world, 0, 5, { contactMode: 'touching' }), [a]);
      assert.deepEqual(queryPoint(engine.world, 0, 5, { contactMode: 'penetrating' }), []);
      assert.deepEqual(queryRect(engine.world, -10, 0, 10, 10, { contactMode: 'touching' }), [a]);
      assert.deepEqual(queryRect(engine.world, -10, 0, 10, 10, { contactMode: 'penetrating' }), []);
      assert.deepEqual(queryCircle(engine.world, -5, 5, 5, { contactMode: 'touching' }), [a]);
      assert.deepEqual(queryCircle(engine.world, -5, 5, 5, { contactMode: 'penetrating' }), []);

      engine.start();
      // Touching only -> no enter in penetrating mode
      engine.advance(1 / 60);
      assert.deepEqual(events, []);

      // Overlap by 1px -> enter
      engine.world.require(b, Position2D).x = 9;
      engine.advance(1 / 60);
      assert.deepEqual(events, ['enter']);

      // Back to touching -> exit:separated
      engine.world.require(b, Position2D).x = 10;
      engine.advance(1 / 60);
      assert.deepEqual(events, ['enter', 'exit:separated']);
    } finally {
      engine.dispose();
    }
  });
});

describe('E4 / ADR-08: shared two-level SpatialIndex2D and incremental invalidation', () => {
  it('routes colliders into StaticGrid(64), DynamicFine(32), DynamicCoarse(128), and ExceptionalBounds', () => {
    const world = new World();
    const index = new SpatialIndex2D({ staticMask: 1 });
    try {
      const staticTile = world.create();
      world.set(staticTile, Position2D, { x: 0, y: 0 });
      world.set(staticTile, Collider2D, { kind: 'rect', width: 48, height: 48, group: 1 });

      const staticFlagged = world.create();
      world.set(staticFlagged, Position2D, { x: 100, y: 0 });
      world.set(staticFlagged, Collider2D, { kind: 'rect', width: 32, height: 32, group: 2, static: true });

      const staticLongWall = world.create();
      world.set(staticLongWall, Position2D, { x: 0, y: 500 });
      world.set(staticLongWall, Collider2D, { kind: 'rect', width: 1500, height: 16, group: 1 });

      const dynamicSmall = world.create();
      world.set(dynamicSmall, Position2D, { x: 200, y: 200 });
      world.set(dynamicSmall, Collider2D, { kind: 'circle', radius: 10, group: 4 });

      const dynamicBig = world.create();
      world.set(dynamicBig, Position2D, { x: 300, y: 200 });
      world.set(dynamicBig, Collider2D, { kind: 'rect', width: 80, height: 80, group: 4 });

      const dynamicGiant = world.create();
      world.set(dynamicGiant, Position2D, { x: 0, y: 800 });
      world.set(dynamicGiant, Collider2D, { kind: 'rect', width: 2500, height: 40, group: 4 });

      index.sync(world);
      const stats = index.getStats();
      assert.equal(stats.total, 6);
      assert.equal(stats.staticGrid, 2);
      assert.equal(stats.staticExceptional, 1);
      assert.equal(stats.dynamicFine, 1);
      assert.equal(stats.dynamicCoarse, 1);
      assert.equal(stats.dynamicExceptional, 1);

      // Static cache reuse across syncs and syncDynamic
      const v1 = stats.staticVersion;
      index.sync(world);
      index.syncDynamic(world);
      const statsAfter = index.getStats();
      assert.equal(statsAfter.staticVersion, v1);
      assert.ok(statsAfter.staticCacheHits >= 6);

      // Explicit static invalidation refreshes moved static collider
      world.require(staticTile, Position2D).x = 200;
      index.invalidateStatic(staticTile);
      index.syncDynamic(world);
      assert.ok(index.getStats().staticVersion > v1);
      assert.deepEqual(index.queryPoint(210, 10), [staticTile]);
    } finally {
      index.dispose();
      world.dispose();
    }
  });

  it('applies SAP hysteresis (enter <= 48, exit >= 96) without a 64->65 transition cliff', () => {
    const world = new World();
    const index = new SpatialIndex2D();
    const spawned: Entity[] = [];
    const spawnOne = (i: number): void => {
      const e = world.create();
      world.set(e, Position2D, { x: (i % 12) * 40, y: Math.floor(i / 12) * 40 });
      world.set(e, Collider2D, { kind: 'rect', width: 20, height: 20 });
      spawned.push(e);
    };

    try {
      for (let i = 0; i < 64; i++) spawnOne(i);
      index.sync(world);
      assert.equal(index.broadphaseMode, 'sap');

      // 64 -> 65 stays in SAP (eliminates 0.6.0 64-entity threshold cliff)
      spawnOne(64);
      index.sync(world);
      assert.equal(index.broadphaseMode, 'sap');

      for (let i = 65; i < 95; i++) spawnOne(i);
      index.sync(world);
      assert.equal(index.broadphaseMode, 'sap');

      // Reaching 96 switches to grid
      spawnOne(95);
      index.sync(world);
      assert.equal(index.broadphaseMode, 'grid');

      // Dropping across 65 -> 64 -> 49 stays in grid (hysteresis prevents thrashing)
      while (spawned.length > 49) {
        world.destroy(spawned.pop()!);
      }
      index.sync(world);
      assert.equal(index.size, 49);
      assert.equal(index.broadphaseMode, 'grid');

      // Dropping to 48 switches cleanly back to SAP
      world.destroy(spawned.pop()!);
      index.sync(world);
      assert.equal(index.size, 48);
      assert.equal(index.broadphaseMode, 'sap');
    } finally {
      index.dispose();
      world.dispose();
    }
  });

  it('matches brute-force oracle across all grid layers, group/mask filtering, and oversized query fallbacks', () => {
    const world = new World();
    const index = new SpatialIndex2D();
    const WALL = 1;
    const PLAYER = 2;
    const BULLET = 4;
    const BOSS = 8;

    try {
      // 40 static walls
      for (let i = 0; i < 40; i++) {
        const e = world.create();
        world.set(e, Position2D, { x: (i % 10) * 70, y: Math.floor(i / 10) * 70 });
        world.set(e, Collider2D, { kind: 'rect', width: 40, height: 40, group: WALL, mask: PLAYER | BULLET, static: true });
      }
      // 1 static exceptional wall intersecting row 0
      const longWall = world.create();
      world.set(longWall, Position2D, { x: -200, y: 15 });
      world.set(longWall, Collider2D, { kind: 'rect', width: 1600, height: 10, group: WALL, mask: PLAYER | BULLET, static: true });

      // 80 same-faction clustered bullets (should never collide with each other)
      for (let i = 0; i < 80; i++) {
        const e = world.create();
        world.set(e, Position2D, { x: 20 + (i % 8) * 6, y: 12 + Math.floor(i / 8) * 6 });
        world.set(e, Collider2D, { kind: 'circle', radius: 6, group: BULLET, mask: WALL | BOSS });
      }

      // 10 dynamic coarse bosses
      for (let i = 0; i < 10; i++) {
        const e = world.create();
        world.set(e, Transform2D, { x: 35 + i * 75, y: 35, rotation: i % 2 === 0 ? Math.PI / 6 : 0 });
        world.set(e, Collider2D, { kind: 'rect', width: 72, height: 72, offsetX: -36, offsetY: -36, group: BOSS, mask: BULLET | PLAYER });
      }

      // 1 dynamic exceptional sweep beam
      const beam = world.create();
      world.set(beam, Position2D, { x: -100, y: 18 });
      world.set(beam, Collider2D, { kind: 'rect', width: 2400, height: 8, group: PLAYER, mask: WALL | BOSS });

      index.sync(world);
      assert.equal(index.broadphaseMode, 'grid');
      const stats = index.getStats();
      assert.ok(stats.staticGrid > 0);
      assert.ok(stats.staticExceptional > 0);
      assert.ok(stats.dynamicFine > 0);
      assert.ok(stats.dynamicCoarse > 0);
      assert.ok(stats.dynamicExceptional > 0);

      for (const mode of ['touching', 'penetrating'] as const) {
        const expected = bruteForcePairs(world, mode);
        const actualPairs = pairKeys(detectCollisions(world, { spatialIndex: index, contactMode: mode }));
        const actualContacts = pairKeys(
          detectCollisionContacts(world, { spatialIndex: index, contactMode: mode }),
        );
        assert.deepEqual(actualPairs, expected);
        assert.deepEqual(actualContacts, expected);
      }

      // Oversized queries trigger auto full-scan fallback and return every entity accurately
      const beforeFallbacks = index.getStats().fullScanFallbacks;
      const allByRect = queryRect(world, -50000, -50000, 100000, 100000, {
        spatialIndex: index,
        autoSync: false,
      });
      const allByCircle = queryCircle(world, 0, 0, 50000, {
        spatialIndex: index,
        autoSync: false,
      });
      const longRayHits = raycast2D(world, { x: -5000, y: 20 }, { x: 1, y: 0 }, 20000, {
        spatialIndex: index,
        autoSync: false,
        all: true,
      });
      assert.equal(allByRect.length, index.size);
      assert.equal(allByCircle.length, index.size);
      assert.ok(longRayHits.length > 0);
      assert.ok(index.getStats().fullScanFallbacks > beforeFallbacks);
    } finally {
      index.dispose();
      world.dispose();
    }
  });

  it('incrementally invalidates TransformFrameCache and SpatialIndex2D in moveAndSlide only on non-zero displacement', () => {
    const world = new World();
    const cache = new TransformFrameCache();
    const index = new SpatialIndex2D();

    let clearCalls = 0;
    let invalidateSubtreeCalls = 0;
    const origClear = cache.clear.bind(cache);
    const origInvalidateSubtree = cache.invalidateSubtree.bind(cache);
    cache.clear = () => {
      clearCalls++;
      origClear();
    };
    cache.invalidateSubtree = (entity: Entity) => {
      invalidateSubtreeCalls++;
      origInvalidateSubtree(entity);
    };

    try {
      const mover = world.create();
      world.set(mover, Transform2D, { x: 0, y: 0 });
      world.set(mover, Collider2D, { kind: 'rect', width: 10, height: 10 });

      const moverChild = world.create();
      world.set(moverChild, Transform2D, { x: 5, y: 0, parent: mover });
      world.set(moverChild, Collider2D, { kind: 'rect', width: 2, height: 2, group: 2 });

      const wall = world.create();
      world.set(wall, Transform2D, { x: 10, y: 0 });
      world.set(wall, Collider2D, { kind: 'rect', width: 10, height: 20, group: 1, static: true });

      const bystander = world.create();
      world.set(bystander, Transform2D, { x: 500, y: 500, rotation: 0.25 });
      world.set(bystander, Collider2D, { kind: 'rect', width: 10, height: 10, group: 1 });

      // Populate cache and spatial index
      const resolve = createTransformResolver(world, cache);
      resolve(mover);
      resolve(moverChild);
      resolve(wall);
      resolve(bystander);
      index.sync(world, cache);

      // 1. Explicit zero delta: never clears or invalidates cache
      const zeroRes = moveAndSlide(world, mover, 0, 0, {
        solidMask: 1,
        cache,
        spatialIndex: index,
        autoSync: false,
      });
      approx(zeroRes.x, 0);
      approx(zeroRes.y, 0);
      assert.equal(clearCalls, 0);
      assert.equal(invalidateSubtreeCalls, 0);
      assert.ok(cache.get(mover) !== undefined);
      assert.ok(cache.get(moverChild) !== undefined);
      assert.ok(cache.get(bystander) !== undefined);

      // 2. Pushing into flush wall -> blocked with 0 actual displacement: still never clears or invalidates!
      const blockedRes = moveAndSlide(world, mover, 8, 0, {
        solidMask: 1,
        cache,
        spatialIndex: index,
        autoSync: false,
      });
      approx(blockedRes.x, 0);
      approx(blockedRes.y, 0);
      assert.equal(blockedRes.hitWallRight, true);
      assert.equal(clearCalls, 0);
      assert.equal(invalidateSubtreeCalls, 0);
      assert.ok(cache.get(mover) !== undefined);
      assert.ok(cache.get(bystander) !== undefined);

      // 3. Non-zero displacement away from wall: invalidates mover subtree ONLY; bystander stays cached!
      const movedRes = moveAndSlide(world, mover, -6, 0, {
        solidMask: 1,
        cache,
        spatialIndex: index,
        autoSync: false,
      });
      approx(movedRes.x, -6);
      assert.equal(clearCalls, 0);
      assert.equal(invalidateSubtreeCalls, 1);
      assert.equal(cache.get(mover), undefined);
      assert.equal(cache.get(moverChild), undefined);
      assert.ok(cache.get(bystander) !== undefined);

      // Spatial index was incrementally updated without a full sync
      assert.deepEqual(index.queryPoint(-3, 5), [mover]);
      assert.deepEqual(index.queryPoint(8, 5), []);

      // Child world matrix resolves freshly via cache
      approx(createTransformResolver(world, cache)(moverChild)[4], -1);
    } finally {
      index.dispose();
      world.dispose();
    }
  });
});

describe('E5 / ADR-09: exact OBB and sheared convex quad SAT, queries, raycast, and moveAndSlide', () => {
  it('eliminates empty-corner false hits and raycast air-walls on rotated 64x8 OBB (E5)', () => {
    const world = new World();
    try {
      const bar = world.create();
      world.set(bar, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4 });
      world.set(bar, Collider2D, { kind: 'rect', width: 64, height: 8, offsetX: -32, offsetY: -4 });

      // Empty corner of inflated AABB must NOT trigger point, circle, rect, or ray queries
      assert.deepEqual(queryPoint(world, 15, -15), []);
      assert.deepEqual(queryCircle(world, 15, -15, 5), []);
      assert.deepEqual(queryRect(world, 10, -20, 10, 10), []);
      assert.deepEqual(raycast2D(world, { x: 0, y: -15 }, { x: 1, y: 0 }, 100), []);

      // Interior points/queries hit accurately
      assert.deepEqual(queryPoint(world, 0, 0), [bar]);
      assert.deepEqual(queryPoint(world, 18, 18), [bar]);
      assert.deepEqual(queryCircle(world, 15, -15, 18), [bar]); // perpendicular dist = 15*sqrt(2) - 4 ≈ 17.213 < 18
      assert.deepEqual(queryRect(world, -2, -2, 4, 4), [bar]);

      // Ray hitting actual rotated face at y = -15:
      // Bar centerline is y = x, half-thickness 4 -> left face at y = -15 is x = -15 - 4*sqrt(2)
      const hits = raycast2D(world, { x: -40, y: -15 }, { x: 1, y: 0 }, 100);
      assert.equal(hits.length, 1);
      const expectedDist = 25 - 4 * Math.SQRT2;
      approx(hits[0]!.distance, expectedDist);
      approx(hits[0]!.pointX, -40 + expectedDist);
      approx(hits[0]!.pointY, -15);
      approx(hits[0]!.normalX, -Math.SQRT1_2);
      approx(hits[0]!.normalY, Math.SQRT1_2);

      // Collider placed in empty AABB corner does not collide with bar
      const probe = world.create();
      world.set(probe, Position2D, { x: 12, y: -18 });
      world.set(probe, Collider2D, { kind: 'rect', width: 6, height: 6 });
      assert.equal(detectCollisions(world).length, 0);
      assert.equal(detectCollisionContacts(world).length, 0);

      // Moving probe into bar computes exact SAT MTV that cleanly separates them
      world.require(probe, Position2D).x = 2;
      world.require(probe, Position2D).y = -2;
      const contacts = detectCollisionContacts(world);
      assert.equal(contacts.length, 1);
      const c = contacts[0]!;
      const movedPos = world.require(c.a === probe ? probe : bar, c.a === probe ? Position2D : Transform2D);
      movedPos.x += c.mtvX;
      movedPos.y += c.mtvY;
      assert.equal(detectCollisionContacts(world).length, 0);
    } finally {
      world.dispose();
    }
  });

  it('handles non-uniformly scaled sheared convex quads and negative-scale flips accurately', () => {
    const world = new World();
    try {
      // Non-uniform parent scale (2, 1) + rotated child (45 deg) => true sheared parallelogram (u · v != 0)
      const parent = world.create();
      world.set(parent, Transform2D, { x: 0, y: 0, scaleX: 2, scaleY: 1 });
      const quad = world.create();
      world.set(quad, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4, parent });
      world.set(quad, Collider2D, { kind: 'rect', width: 20, height: 10, offsetX: -10, offsetY: -5 });

      // Center is inside; empty AABB corner (-15, 8) is outside sheared quad
      assert.deepEqual(queryPoint(world, 0, 0), [quad]);
      assert.deepEqual(queryPoint(world, -15, 8), []);
      assert.deepEqual(queryCircle(world, -15, 8, 2), []);

      // Ray hitting sheared top-left edge from above has outward normal (1/sqrt(5), -2/sqrt(5))
      const hit = raycast2D(world, { x: 0, y: -30 }, { x: 0, y: 1 }, 60);
      assert.equal(hit.length, 1);
      // Top edge line: (x, y) · (1, -2) = 10*sqrt(2) => at x=0, y = -5*sqrt(2)
      approx(hit[0]!.pointX, 0);
      approx(hit[0]!.pointY, -5 * Math.SQRT2);
      approx(hit[0]!.normalX, 1 / Math.sqrt(5));
      approx(hit[0]!.normalY, -2 / Math.sqrt(5));

      // Negative scale flip (scaleX: -2) flips winding; outward normal must remain outward
      world.require(parent, Transform2D).scaleX = -2;
      const flippedHit = raycast2D(world, { x: 0, y: -30 }, { x: 0, y: 1 }, 60);
      assert.equal(flippedHit.length, 1);
      assert.ok(flippedHit[0]!.normalY < 0, `expected outward normalY < 0, got ${flippedHit[0]!.normalY}`);

      // Circle overlapping sheared quad separates cleanly in one MTV step
      const ball = world.create();
      world.set(ball, Position2D, { x: 0, y: -8 });
      world.set(ball, Collider2D, { kind: 'circle', radius: 3 });
      const contacts = detectCollisionContacts(world);
      assert.equal(contacts.length, 1);
      const contact = contacts[0]!;
      const ballPos = world.require(ball, Position2D);
      if (contact.a === ball) {
        ballPos.x += contact.mtvX;
        ballPos.y += contact.mtvY;
      } else {
        ballPos.x -= contact.mtvX;
        ballPos.y -= contact.mtvY;
      }
      assert.equal(detectCollisionContacts(world).length, 0);
    } finally {
      world.dispose();
    }
  });

  it('handles degenerate rotated zero-thickness segments without NaN or air-walls', () => {
    const world = new World();
    try {
      const seg = world.create();
      world.set(seg, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4 });
      world.set(seg, Collider2D, { kind: 'rect', width: 40, height: 0, offsetX: -20, offsetY: 0 });

      assert.deepEqual(queryPoint(world, 0, 0, { contactMode: 'touching' }), [seg]);
      assert.deepEqual(queryPoint(world, 0, 0, { contactMode: 'penetrating' }), []);
      assert.deepEqual(queryPoint(world, 10, -10), []);

      const hit = raycast2D(world, { x: -20, y: 0 }, { x: 1, y: 0 }, 50);
      assert.equal(hit.length, 1);
      approx(hit[0]!.distance, 20);
      approx(hit[0]!.pointX, 0);
      approx(hit[0]!.pointY, 0);
      approx(Math.hypot(hit[0]!.normalX, hit[0]!.normalY), 1);
    } finally {
      world.dispose();
    }
  });

  it('moveAndSlide slides AABB and Circle smoothly against static and dynamic rotated OBB and sheared quad obstacles', () => {
    // 1. Exact numeric verification on 45-deg ramp (face x + y = 30, outward normal (-sqrt2/2, -sqrt2/2))
    {
      const world = new World();
      try {
        const ramp = world.create();
        world.set(ramp, Transform2D, { x: 20, y: 10, rotation: -Math.PI / 4 });
        world.set(ramp, Collider2D, {
          kind: 'rect',
          width: 40,
          height: 8,
          offsetX: -20,
          offsetY: 0,
          static: true,
        });

        // Box [0, 10] x [-5, 5]: bottom-right (10, 5) hits ramp line x + y = 30 at x = 25 (dx = 15),
        // remaining dx = 5 projects onto slope tangent (1/sqrt2, -1/sqrt2) => (+2.5, -2.5), final box (17.5, -7.5)!
        const box = world.create();
        world.set(box, Transform2D, { x: 0, y: -5 });
        world.set(box, Collider2D, { kind: 'rect', width: 10, height: 10 });

        const res = moveAndSlide(world, box, 20, 0);
        assert.equal(res.contacts.length, 1);
        approx(res.contacts[0]!.normalX, -Math.SQRT1_2);
        approx(res.contacts[0]!.normalY, -Math.SQRT1_2);
        approx(res.x, 17.5);
        approx(res.y, -7.5);
        assert.equal(res.grounded, true);
        assert.equal(detectCollisionContacts(world).length, 0);
      } finally {
        world.dispose();
      }
    }

    // 2. AABB passes freely through empty corner of a 45-deg bar (no air-wall!)
    {
      const world = new World();
      try {
        const bar = world.create();
        world.set(bar, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4 });
        world.set(bar, Collider2D, { kind: 'rect', width: 64, height: 8, offsetX: -32, offsetY: -4, static: true });

        const mover = world.create();
        world.set(mover, Transform2D, { x: 10, y: -22 });
        world.set(mover, Collider2D, { kind: 'rect', width: 6, height: 6 });

        const res = moveAndSlide(world, mover, 12, 0);
        approx(res.x, 22);
        approx(res.y, -22);
        assert.equal(res.contacts.length, 0);
      } finally {
        world.dispose();
      }
    }

    // 3. Circle sliding against dynamic sheared convex quad obstacle
    {
      const world = new World();
      try {
        const parent = world.create();
        world.set(parent, Transform2D, { x: 50, y: 0, scaleX: 2, scaleY: 1 });
        const shearedObs = world.create();
        world.set(shearedObs, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4, parent });
        world.set(shearedObs, Collider2D, { kind: 'rect', width: 20, height: 10, offsetX: -10, offsetY: -5 });

        const circle = world.create();
        world.set(circle, Transform2D, { x: 50, y: -25 });
        world.set(circle, Collider2D, { kind: 'circle', radius: 4 });

        // Fall straight down onto the sheared top edge (outward normal (1/sqrt5, -2/sqrt5))
        const res = moveAndSlide(world, circle, 0, 30);
        assert.ok(res.contacts.length >= 1);
        approx(res.contacts[0]!.normalX, 1 / Math.sqrt(5));
        approx(res.contacts[0]!.normalY, -2 / Math.sqrt(5));
        // Sliding along sheared top edge moves circle right (+X) and down (+Y)
        assert.ok(res.x > 50, `expected circle to slide right along sheared slope, got x=${res.x}`);
        assert.equal(res.grounded, true);
        assert.equal(detectCollisionContacts(world).length, 0);
      } finally {
        world.dispose();
      }
    }

    // 4. Circle moving into an acute V-wedge of two rotated OBBs stops cleanly without tunneling
    {
      const world = new World();
      try {
        const topWall = world.create();
        world.set(topWall, Transform2D, { x: 40, y: -14, rotation: Math.PI / 6 });
        world.set(topWall, Collider2D, {
          kind: 'rect',
          width: 60,
          height: 6,
          offsetX: -30,
          offsetY: -3,
          group: 1,
          mask: 2,
          static: true,
        });

        const bottomWall = world.create();
        world.set(bottomWall, Transform2D, { x: 40, y: 14, rotation: -Math.PI / 6 });
        world.set(bottomWall, Collider2D, {
          kind: 'rect',
          width: 60,
          height: 6,
          offsetX: -30,
          offsetY: -3,
          group: 1,
          mask: 2,
          static: true,
        });

        const ball = world.create();
        world.set(ball, Transform2D, { x: 0, y: 0 });
        world.set(ball, Collider2D, { kind: 'circle', radius: 6, group: 2, mask: 1 });

        const res = moveAndSlide(world, ball, 80, 0, { solidMask: 1 });
        // Exact wedge apex for radius-6 ball between two 30-deg walls of half-thickness 3 at (40, ±14):
        // (x - 40)*sin(30°) = 14*cos(30°) - (3 + 6) => x = 40 + 14*sqrt(3) - 18 ≈ 46.2487
        approx(res.x, 40 + 14 * Math.sqrt(3) - 18);
        approx(res.y, 0);
        assert.ok(res.contacts.length >= 2);
        assert.equal(detectCollisionContacts(world).length, 0);
      } finally {
        world.dispose();
      }
    }
  });

  it('P1-08: moveAndSlide synchronously updates descendant colliders in shared SpatialIndex2D under autoSync: false', () => {
    const world = new World();
    const index = new SpatialIndex2D();
    const cache = new TransformFrameCache();
    try {
      const parent = world.create();
      world.set(parent, Transform2D, { x: 0, y: 0 });
      world.set(parent, Collider2D, { kind: 'rect', width: 10, height: 10, group: 2, mask: 1 });

      // Direct child collider + grandchild collider through a non-collider intermediate mount
      const child = world.create();
      world.set(child, Transform2D, { x: 20, y: 0, parent });
      world.set(child, Collider2D, { kind: 'rect', width: 10, height: 10, group: 4, mask: 1 });

      const mount = world.create();
      world.set(mount, Transform2D, { x: 40, y: 0, parent });

      const grandchild = world.create();
      world.set(grandchild, Transform2D, { x: 10, y: 0, parent: mount });
      world.set(grandchild, Collider2D, { kind: 'rect', width: 10, height: 10, group: 8, mask: 1 });

      index.sync(world, cache);
      assert.deepEqual(index.queryPoint(25, 5), [child]);
      assert.deepEqual(index.queryPoint(55, 5), [grandchild]);

      const res = moveAndSlide(world, parent, 100, 0, {
        solidMask: 1,
        cache,
        spatialIndex: index,
        autoSync: false,
      });
      approx(res.x, 100);

      // Without calling index.sync(), both child and grandchild must be updated to their new grid cells
      assert.deepEqual(index.queryPoint(25, 5), []);
      assert.deepEqual(index.queryPoint(55, 5), []);
      assert.deepEqual(index.queryPoint(125, 5), [child]);
      assert.deepEqual(index.queryPoint(155, 5), [grandchild]);

      const hit = raycast2D(
        world,
        { x: 155, y: -20 },
        { x: 0, y: 1 },
        40,
        { mask: 8, spatialIndex: index, autoSync: false },
      );
      assert.equal(hit.length, 1);
      assert.equal(hit[0]!.entity.index, grandchild.index);
    } finally {
      index.dispose();
      world.dispose();
    }
  });

  it('P1-08: SpatialIndex2D.updateSubtree updates descendants deeper than 1024 levels without hitting a depth cap', () => {
    const world = new World();
    const index = new SpatialIndex2D();
    const cache = new TransformFrameCache();
    try {
      const root = world.create();
      world.set(root, Transform2D, { x: 0, y: 0 });
      world.set(root, Collider2D, { kind: 'rect', width: 10, height: 10, group: 2, mask: 1 });

      let prev = root;
      for (let depth = 1; depth <= 1025; depth++) {
        const node = world.create();
        world.set(node, Transform2D, { x: 1, y: 0, parent: prev });
        prev = node;
      }
      const deepest = prev;
      world.set(deepest, Collider2D, { kind: 'rect', width: 10, height: 10, group: 8, mask: 1 });

      index.sync(world, cache);
      // Initial world position of deepest is x = 1025, rect [1025, 1035] x [0, 10]
      assert.deepEqual(index.queryPoint(1030, 5), [deepest]);
      assert.deepEqual(index.queryPoint(1130, 5), []);

      const res = moveAndSlide(world, root, 100, 0, {
        solidMask: 1,
        cache,
        spatialIndex: index,
        autoSync: false,
      });
      approx(res.x, 100);

      // Deepest descendant (depth 1025) must move to [1125, 1135] and leave [1025, 1035]
      assert.deepEqual(index.queryPoint(1030, 5), []);
      assert.deepEqual(index.queryPoint(1130, 5), [deepest]);
    } finally {
      index.dispose();
      world.dispose();
    }
  });
});
