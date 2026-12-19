import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Collider2D } from '../packages/renderer-2d/collision.js';
import { Position2D } from '../packages/renderer-2d/components.js';
import {
  createTransformResolver,
  Transform2D,
  TransformFrameCache,
} from '../packages/renderer-2d/features.js';
import {
  detectCollisionContacts,
  moveAndSlide,
  raycast2D,
} from '../packages/renderer-2d/physics-2d.js';

function approx(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

describe('physics-2d: detectCollisionContacts (MTV)', () => {
  it('computes rect-rect MTV along minimum penetration axis and separates a out of b', () => {
    const world = new World();
    const a = world.create();
    world.set(a, Position2D, { x: 0, y: 0 });
    world.set(a, Collider2D, { kind: 'rect', width: 10, height: 10 });

    const b = world.create();
    world.set(b, Position2D, { x: 8, y: 2 });
    world.set(b, Collider2D, { kind: 'rect', width: 10, height: 10 });

    const contacts = detectCollisionContacts(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, a);
    assert.equal(c.b, b);
    approx(c.normalX, -1);
    approx(c.normalY, 0);
    approx(c.penetration, 2);
    approx(c.mtvX, -2);
    approx(c.mtvY, 0);

    // Applying MTV to a resolves overlap cleanly
    const posA = world.require(a, Position2D);
    posA.x += c.mtvX;
    posA.y += c.mtvY;
    assert.equal(detectCollisionContacts(world).length, 0);
  });

  it('computes circle-circle MTV and handles concentric fallback (1, 0)', () => {
    const world = new World();
    const a = world.create();
    world.set(a, Position2D, { x: 15, y: 0 });
    world.set(a, Collider2D, { kind: 'circle', radius: 10 });

    const b = world.create();
    world.set(b, Position2D, { x: 0, y: 0 });
    world.set(b, Collider2D, { kind: 'circle', radius: 10 });

    const contacts = detectCollisionContacts(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, a);
    assert.equal(c.b, b);
    approx(c.normalX, 1);
    approx(c.normalY, 0);
    approx(c.penetration, 5);
    approx(c.mtvX, 5);
    approx(c.mtvY, 0);

    // Concentric circles
    world.require(a, Position2D).x = 0;
    const concentric = detectCollisionContacts(world);
    assert.equal(concentric.length, 1);
    approx(concentric[0]!.normalX, 1);
    approx(concentric[0]!.normalY, 0);
    approx(concentric[0]!.penetration, 20);
  });

  it('computes rect-circle MTV for both exterior overlap and circle center inside rect', () => {
    const world = new World();
    const rect = world.create();
    world.set(rect, Position2D, { x: 0, y: 0 });
    world.set(rect, Collider2D, { kind: 'rect', width: 10, height: 10 });

    const circle = world.create();
    world.set(circle, Position2D, { x: 14, y: 5 });
    world.set(circle, Collider2D, { kind: 'circle', radius: 6 });

    // rect has lower index, so a = rect, b = circle; normal points from circle toward rect (-1, 0)
    const contacts = detectCollisionContacts(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, rect);
    assert.equal(c.b, circle);
    approx(c.normalX, -1);
    approx(c.normalY, 0);
    approx(c.penetration, 2);
    approx(c.mtvX, -2);
    approx(c.mtvY, 0);

    // Circle center inside rect near left edge (x = 2, r = 3): circle pushed left => rect pushed right (+1, 0)
    world.require(circle, Position2D).x = 2;
    world.set(circle, Collider2D, { kind: 'circle', radius: 3 });
    const inside = detectCollisionContacts(world);
    assert.equal(inside.length, 1);
    approx(inside[0]!.normalX, 1);
    approx(inside[0]!.normalY, 0);
    approx(inside[0]!.penetration, 5);
    approx(inside[0]!.mtvX, 5);
    approx(inside[0]!.mtvY, 0);

    // Applying MTV to rect separates them
    world.require(rect, Position2D).x += inside[0]!.mtvX;
    assert.equal(detectCollisionContacts(world).length, 0);
  });

  it('respects group/mask bitmasks and handles > 64 colliders via spatial hash', () => {
    const world = new World();
    const a = world.create();
    world.set(a, Position2D, { x: 0, y: 0 });
    world.set(a, Collider2D, { kind: 'rect', width: 10, height: 10, group: 1, mask: 2 });

    const b = world.create();
    world.set(b, Position2D, { x: 5, y: 0 });
    world.set(b, Collider2D, { kind: 'rect', width: 10, height: 10, group: 4, mask: 1 });

    assert.equal(detectCollisionContacts(world).length, 0);

    // Spawn > 64 spaced colliders plus one colliding pair
    for (let i = 0; i < 70; i++) {
      const e = world.create();
      world.set(e, Position2D, { x: 100 + i * 30, y: 0 });
      world.set(e, Collider2D, { kind: 'rect', width: 10, height: 10 });
    }
    const overlap = world.create();
    world.set(overlap, Position2D, { x: 105, y: 0 });
    world.set(overlap, Collider2D, { kind: 'rect', width: 10, height: 10 });

    const contacts = detectCollisionContacts(world);
    assert.equal(contacts.length, 1);
    approx(contacts[0]!.penetration, 5);
  });

  it('computes full exit MTV for completely contained rectangles regardless of creation order (R06)', () => {
    for (const bigFirst of [false, true]) {
      const world = new World();
      const createSmall = () => {
        const e = world.create();
        world.set(e, Position2D, { x: 4, y: 4 });
        world.set(e, Collider2D, { kind: 'rect', width: 2, height: 2 });
        return e;
      };
      const createBig = () => {
        const e = world.create();
        world.set(e, Position2D, { x: 0, y: 0 });
        world.set(e, Collider2D, { kind: 'rect', width: 10, height: 10 });
        return e;
      };

      const first = bigFirst ? createBig() : createSmall();
      const second = bigFirst ? createSmall() : createBig();
      const contacts = detectCollisionContacts(world);
      assert.equal(contacts.length, 1);
      const c = contacts[0]!;
      assert.equal(c.a, first);
      assert.equal(c.b, second);
      approx(c.penetration, 6);

      const posA = world.require(c.a, Position2D);
      posA.x += c.mtvX;
      posA.y += c.mtvY;
      assert.equal(detectCollisionContacts(world).length, 0);
    }

    // Off-center containment picks the shortest exit edge (distance 3 to left edge)
    const offWorld = new World();
    const inner = offWorld.create();
    offWorld.set(inner, Position2D, { x: 1, y: 4 });
    offWorld.set(inner, Collider2D, { kind: 'rect', width: 2, height: 2 });
    const outer = offWorld.create();
    offWorld.set(outer, Position2D, { x: 0, y: 0 });
    offWorld.set(outer, Collider2D, { kind: 'rect', width: 10, height: 10 });

    const offContacts = detectCollisionContacts(offWorld);
    assert.equal(offContacts.length, 1);
    approx(offContacts[0]!.normalX, -1);
    approx(offContacts[0]!.normalY, 0);
    approx(offContacts[0]!.penetration, 3);
    offWorld.require(inner, Position2D).x += offContacts[0]!.mtvX;
    assert.equal(detectCollisionContacts(offWorld).length, 0);
  });
});

describe('physics-2d: moveAndSlide', () => {
  it('lands on solid ground with grounded: true and slides along walls', () => {
    const world = new World();
    const player = world.create();
    world.set(player, Transform2D, { x: 10, y: 75 });
    world.set(player, Collider2D, { kind: 'rect', width: 20, height: 20 });

    const floor = world.create();
    world.set(floor, Transform2D, { x: 0, y: 100 });
    world.set(floor, Collider2D, { kind: 'rect', width: 200, height: 20 });

    const rightWall = world.create();
    world.set(rightWall, Transform2D, { x: 40, y: 0 });
    world.set(rightWall, Collider2D, { kind: 'rect', width: 20, height: 100 });

    // Move diagonally down-right into both right wall and floor
    const res = moveAndSlide(world, player, 25, 15);
    approx(res.x, 20);
    approx(res.y, 80);
    assert.equal(res.grounded, true);
    assert.equal(res.hitWallRight, true);
    assert.equal(res.hitWallLeft, false);
    assert.equal(res.hitCeiling, false);
    assert.ok(res.contacts.length >= 2);

    // Transform2D was updated in place
    const t = world.require(player, Transform2D);
    approx(t.x, 20);
    approx(t.y, 80);
  });

  it('passes upward through one-way platform and lands on top when falling', () => {
    const SOLID = 1;
    const ONE_WAY = 2;

    const world = new World();
    const player = world.create();
    world.set(player, Position2D, { x: 20, y: 120 });
    world.set(player, Collider2D, { kind: 'rect', width: 20, height: 20, group: 4 });

    const platform = world.create();
    world.set(platform, Position2D, { x: 0, y: 100 });
    world.set(platform, Collider2D, { kind: 'rect', width: 100, height: 10, group: ONE_WAY });

    // Jump upward through the one-way platform
    const jumpRes = moveAndSlide(world, player, 0, -50, {
      solidMask: SOLID,
      oneWayMask: ONE_WAY,
    });
    approx(jumpRes.y, 70);
    assert.equal(jumpRes.hitCeiling, false);
    assert.equal(jumpRes.grounded, false);
    assert.equal(jumpRes.contacts.length, 0);

    // Now above platform (bottom = 70 + 20 = 90 <= 100): fall down and land on top
    const landRes = moveAndSlide(world, player, 0, 25, {
      solidMask: SOLID,
      oneWayMask: ONE_WAY,
    });
    approx(landRes.y, 80);
    assert.equal(landRes.grounded, true);
    assert.equal(landRes.contacts.length, 1);
  });

  it('prevents tunneling through thin solid walls/floors and preserves tangential sliding (R03)', () => {
    // Forward X sweeps of 6, 9, and 12 against a 2x20 wall at (8, 0) all stop at x=4 with hitWallRight
    for (const dx of [6, 9, 12]) {
      const world = new World();
      const body = world.create();
      world.set(body, Transform2D, { x: 0, y: 0 });
      world.set(body, Collider2D, { kind: 'rect', width: 4, height: 4 });
      const wall = world.create();
      world.set(wall, Transform2D, { x: 8, y: 0 });
      world.set(wall, Collider2D, { kind: 'rect', width: 2, height: 20 });

      const res = moveAndSlide(world, body, dx, 0);
      approx(res.x, 4);
      approx(res.y, 0);
      assert.equal(res.hitWallRight, true);
      assert.equal(res.hitWallLeft, false);
      assert.equal(res.contacts.length, 1);
      approx(res.contacts[0]!.normalX, -1);
    }

    // Reverse X sweeps against the same thin wall stop at x=10 with hitWallLeft
    for (const dx of [-6, -9, -12]) {
      const world = new World();
      const body = world.create();
      world.set(body, Transform2D, { x: 14, y: 0 });
      world.set(body, Collider2D, { kind: 'rect', width: 4, height: 4 });
      const wall = world.create();
      world.set(wall, Transform2D, { x: 8, y: 0 });
      world.set(wall, Collider2D, { kind: 'rect', width: 2, height: 20 });

      const res = moveAndSlide(world, body, dx, 0);
      approx(res.x, 10);
      approx(res.y, 0);
      assert.equal(res.hitWallLeft, true);
      assert.equal(res.hitWallRight, false);
    }

    // Downward sweeps across a thin 20x2 floor at (0, 8) all land at y=4 with grounded: true
    for (const dy of [6, 9, 12]) {
      const world = new World();
      const body = world.create();
      world.set(body, Transform2D, { x: 0, y: 0 });
      world.set(body, Collider2D, { kind: 'rect', width: 4, height: 4 });
      const floor = world.create();
      world.set(floor, Transform2D, { x: 0, y: 8 });
      world.set(floor, Collider2D, { kind: 'rect', width: 20, height: 2 });

      const res = moveAndSlide(world, body, 0, dy);
      approx(res.x, 0);
      approx(res.y, 4);
      assert.equal(res.grounded, true);
      assert.equal(res.hitCeiling, false);
    }

    // Diagonal sweep preserves tangential slide along the thin wall
    const slideWorld = new World();
    const slider = slideWorld.create();
    slideWorld.set(slider, Transform2D, { x: 0, y: 0 });
    slideWorld.set(slider, Collider2D, { kind: 'rect', width: 4, height: 4 });
    const thinWall = slideWorld.create();
    slideWorld.set(thinWall, Transform2D, { x: 8, y: 0 });
    slideWorld.set(thinWall, Collider2D, { kind: 'rect', width: 2, height: 20 });

    const slideRes = moveAndSlide(slideWorld, slider, 12, 5);
    approx(slideRes.x, 4);
    approx(slideRes.y, 5);
    assert.equal(slideRes.hitWallRight, true);
    assert.equal(slideRes.grounded, false);
  });

  it('converts world-space motion through scaled, rotated, and rejects non-invertible parent transforms (R04)', () => {
    const worldBoundsOf = (world: World, entity: ReturnType<World['create']>) => {
      const m = createTransformResolver(world)(entity);
      const c = world.require(entity, Collider2D);
      assert.equal(c.kind, 'rect');
      const xs = [
        m[4],
        m[0] * c.width + m[4],
        m[2] * c.height + m[4],
        m[0] * c.width + m[2] * c.height + m[4],
      ];
      const ys = [
        m[5],
        m[1] * c.width + m[5],
        m[3] * c.height + m[5],
        m[1] * c.width + m[3] * c.height + m[5],
      ];
      return {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      };
    };

    // Scaled parent (scaleX = 2), child local 2x4 => world 4x4, wall at (8, 0)
    const scaledWorld = new World();
    const scaledParent = scaledWorld.create();
    scaledWorld.set(scaledParent, Transform2D, { x: 0, y: 0, scaleX: 2, scaleY: 1 });
    const scaledChild = scaledWorld.create();
    scaledWorld.set(scaledChild, Transform2D, { x: 0, y: 0, parent: scaledParent });
    scaledWorld.set(scaledChild, Collider2D, { kind: 'rect', width: 2, height: 4 });
    const wall = scaledWorld.create();
    scaledWorld.set(wall, Transform2D, { x: 8, y: 0 });
    scaledWorld.set(wall, Collider2D, { kind: 'rect', width: 2, height: 20 });

    const step1 = moveAndSlide(scaledWorld, scaledChild, 3, 0);
    assert.equal(step1.hitWallRight, false);
    approx(step1.x, 3);
    approx(scaledWorld.require(scaledChild, Transform2D).x, 1.5);
    const bounds1 = worldBoundsOf(scaledWorld, scaledChild);
    approx(bounds1.minX, 3);
    approx(bounds1.maxX, 7);
    assert.equal(detectCollisionContacts(scaledWorld).length, 0);

    // Pushing into wall stops flush at world [4, 8]
    const step2 = moveAndSlide(scaledWorld, scaledChild, 6, 0);
    assert.equal(step2.hitWallRight, true);
    approx(step2.x, 4);
    approx(scaledWorld.require(scaledChild, Transform2D).x, 2);
    const bounds2 = worldBoundsOf(scaledWorld, scaledChild);
    approx(bounds2.minX, 4);
    approx(bounds2.maxX, 8);
    assert.equal(detectCollisionContacts(scaledWorld).length, 0);

    // Rotated parent (90 deg CCW): local 4x2 => world [-2, 0] x [0, 4], wall at (4, 0)
    const rotWorld = new World();
    const rotParent = rotWorld.create();
    rotWorld.set(rotParent, Transform2D, { x: 0, y: 0, rotation: Math.PI / 2 });
    const rotChild = rotWorld.create();
    rotWorld.set(rotChild, Transform2D, { x: 0, y: 0, parent: rotParent });
    rotWorld.set(rotChild, Collider2D, { kind: 'rect', width: 4, height: 2 });
    const rotWall = rotWorld.create();
    rotWorld.set(rotWall, Transform2D, { x: 4, y: 0 });
    rotWorld.set(rotWall, Collider2D, { kind: 'rect', width: 2, height: 20 });

    const rotRes = moveAndSlide(rotWorld, rotChild, 10, 0);
    assert.equal(rotRes.hitWallRight, true);
    approx(rotRes.x, 4);
    approx(rotRes.y, 0);
    const rotBounds = worldBoundsOf(rotWorld, rotChild);
    approx(rotBounds.minX, 2);
    approx(rotBounds.maxX, 4);
    approx(rotBounds.minY, 0);
    approx(rotBounds.maxY, 4);
    assert.equal(detectCollisionContacts(rotWorld).length, 0);

    // Non-invertible parent (scaleX = 0) throws a clear error
    const singularWorld = new World();
    const singularParent = singularWorld.create();
    singularWorld.set(singularParent, Transform2D, { x: 0, y: 0, scaleX: 0, scaleY: 1 });
    const singularChild = singularWorld.create();
    singularWorld.set(singularChild, Transform2D, { x: 0, y: 0, parent: singularParent });
    singularWorld.set(singularChild, Collider2D, { kind: 'rect', width: 2, height: 2 });

    assert.throws(() => moveAndSlide(singularWorld, singularChild, 1, 0), /not invertible/i);
  });

  it('invalidates cached descendant matrices in TransformFrameCache when parent moves (R07)', () => {
    const world = new World();
    const parent = world.create();
    world.set(parent, Transform2D, { x: 0, y: 0 });
    world.set(parent, Collider2D, { kind: 'rect', width: 2, height: 2 });

    const child = world.create();
    world.set(child, Transform2D, { x: 10, y: 0, parent });
    world.set(child, Collider2D, { kind: 'rect', width: 2, height: 2 });

    const cache = new TransformFrameCache();
    moveAndSlide(world, parent, 3, 0, { cache });

    const cachedChildMatrix = createTransformResolver(world, cache)(child);
    const freshChildMatrix = createTransformResolver(world)(child);
    approx(cachedChildMatrix[4], 13);
    approx(freshChildMatrix[4], 13);
    assert.deepEqual(cachedChildMatrix, freshChildMatrix);
  });
});

describe('physics-2d: raycast2D', () => {
  it('returns nearest hit, all sorted hits, and respects mask & ignore filtering', () => {
    const world = new World();
    const first = world.create();
    world.set(first, Position2D, { x: 20, y: 0 });
    world.set(first, Collider2D, { kind: 'rect', width: 10, height: 20, group: 1 });

    const second = world.create();
    world.set(second, Position2D, { x: 50, y: 0 });
    world.set(second, Collider2D, { kind: 'rect', width: 10, height: 20, group: 2 });

    // Zero direction or non-positive maxDistance returns []
    assert.deepEqual(raycast2D(world, { x: 0, y: 10 }, { x: 0, y: 0 }, 100), []);
    assert.deepEqual(raycast2D(world, { x: 0, y: 10 }, { x: 1, y: 0 }, 0), []);

    // Nearest hit (non-unit direction should be normalized)
    const nearest = raycast2D(world, { x: 0, y: 10 }, { x: 5, y: 0 }, 100);
    assert.equal(nearest.length, 1);
    assert.equal(nearest[0]!.entity, first);
    approx(nearest[0]!.distance, 20);
    approx(nearest[0]!.pointX, 20);
    approx(nearest[0]!.pointY, 10);
    approx(nearest[0]!.normalX, -1);
    approx(nearest[0]!.normalY, 0);

    // all: true returns hits sorted by ascending distance
    const allHits = raycast2D(world, { x: 0, y: 10 }, { x: 1, y: 0 }, 100, { all: true });
    assert.equal(allHits.length, 2);
    assert.equal(allHits[0]!.entity, first);
    assert.equal(allHits[1]!.entity, second);
    approx(allHits[0]!.distance, 20);
    approx(allHits[1]!.distance, 50);

    // mask filtering
    const masked = raycast2D(world, { x: 0, y: 10 }, { x: 1, y: 0 }, 100, { mask: 2 });
    assert.equal(masked.length, 1);
    assert.equal(masked[0]!.entity, second);

    // ignore filtering
    const ignored = raycast2D(world, { x: 0, y: 10 }, { x: 1, y: 0 }, 100, { ignore: first });
    assert.equal(ignored.length, 1);
    assert.equal(ignored[0]!.entity, second);
  });

  it('computes accurate circle raycast hit point and outward unit normal', () => {
    const world = new World();
    const circle = world.create();
    world.set(circle, Position2D, { x: 10, y: 10 });
    world.set(circle, Collider2D, { kind: 'circle', radius: 2 });

    const hits = raycast2D(world, { x: 0, y: 0 }, { x: 1, y: 1 }, 50);
    assert.equal(hits.length, 1);
    const hit = hits[0]!;
    assert.equal(hit.entity, circle);
    approx(hit.distance, Math.hypot(10, 10) - 2);
    approx(hit.pointX, 10 - Math.SQRT2);
    approx(hit.pointY, 10 - Math.SQRT2);
    approx(hit.normalX, -Math.SQRT1_2);
    approx(hit.normalY, -Math.SQRT1_2);
  });

  it('does not ignore an entity from another World that shares index and generation (R16)', () => {
    const world1 = new World();
    const target = world1.create();
    world1.set(target, Position2D, { x: 5, y: 0 });
    world1.set(target, Collider2D, { kind: 'rect', width: 4, height: 4 });

    const world2 = new World();
    const foreign = world2.create();
    assert.equal(foreign.index, target.index);
    assert.equal(foreign.generation, target.generation);

    // Foreign handle must not filter out world1's entity
    const hitsWithForeign = raycast2D(world1, { x: 0, y: 2 }, { x: 1, y: 0 }, 10, {
      ignore: foreign,
    });
    assert.equal(hitsWithForeign.length, 1);
    assert.equal(hitsWithForeign[0]!.entity, target);

    // Same-world ignore still filters out the entity
    const hitsWithSelf = raycast2D(world1, { x: 0, y: 2 }, { x: 1, y: 0 }, 10, {
      ignore: target,
    });
    assert.equal(hitsWithSelf.length, 0);
  });
});
