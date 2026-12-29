import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Position2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  Transform2D,
  TransformFrameCache,
  createTransformResolver,
  destroyHierarchy,
  detachChildren,
  identity,
  setParent,
  transformPoint,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/features';

function approx(actual: number, expected: number, eps = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function assertMatrix(actual: readonly number[], expected: readonly number[], eps = 1e-9): void {
  assert.equal(actual.length, 6);
  for (let i = 0; i < 6; i++) approx(actual[i]!, expected[i]!, eps);
}

test('setParent validates liveness, cycles, cross-world entities, and keeps world transforms', () => {
  const world = new World();
  const otherWorld = new World();
  try {
    const root = world.create();
    const mid = world.create();
    const leaf = world.create();
    const foreign = otherWorld.create();

    world.set(root, Transform2D, {
      x: 100,
      y: 50,
      rotation: Math.PI / 2,
      scaleX: 2,
      scaleY: -3,
    });
    world.set(leaf, Position2D, { x: 10, y: 20 });

    // Position2D-only child gets a Transform2D initialized from its Position2D.
    setParent(world, leaf, mid);
    assert.equal(world.require(leaf, Transform2D).x, 10);
    assert.equal(world.require(leaf, Transform2D).y, 20);
    assert.equal(world.require(leaf, Transform2D).parent, mid);

    // Cycle checks (self, direct chain, and mixed with direct world.set).
    assert.throws(() => setParent(world, root, root), /cycle/i);
    world.set(mid, Transform2D, { x: 5, y: 0, parent: root });
    assert.throws(() => setParent(world, root, leaf), /cycle/i);

    // Liveness and foreign-world checks.
    const dead = world.create();
    world.destroy(dead);
    assert.throws(() => setParent(world, dead, root), /Stale or destroyed entity/);
    assert.throws(() => setParent(world, leaf, dead), /Stale transform parent/);
    assert.throws(() => setParent(world, foreign, root), /Stale or destroyed entity/);
    assert.throws(() => setParent(world, leaf, foreign), /Stale transform parent/);

    // keepWorldTransform across rotation + non-uniform negative scale + detach to root.
    const before = createTransformResolver(world)(leaf);
    const beforePoint = transformPoint(before, { x: 3, y: -4 });
    setParent(world, leaf, root, { keepWorldTransform: true });
    const afterReparent = createTransformResolver(world)(leaf);
    const afterReparentPoint = transformPoint(afterReparent, { x: 3, y: -4 });
    approx(afterReparentPoint.x, beforePoint.x);
    approx(afterReparentPoint.y, beforePoint.y);

    setParent(world, leaf, null, { keepWorldTransform: true });
    assert.equal(world.require(leaf, Transform2D).parent, undefined);
    const afterDetach = createTransformResolver(world)(leaf);
    const afterDetachPoint = transformPoint(afterDetach, { x: 3, y: -4 });
    approx(afterDetachPoint.x, beforePoint.x);
    approx(afterDetachPoint.y, beforePoint.y);

    // Non-invertible parent throws without corrupting child's existing parent link.
    const singular = world.create();
    world.set(singular, Transform2D, { x: 0, y: 0, scaleX: 0, scaleY: 1 });
    setParent(world, leaf, root);
    assert.throws(
      () => setParent(world, leaf, singular, { keepWorldTransform: true }),
      /not invertible/i,
    );
    assert.equal(world.require(leaf, Transform2D).parent, root);
  } finally {
    world.dispose();
    otherWorld.dispose();
  }
});

test('E3 orphanPolicy governs parent destruction for both setParent and direct world.set', () => {
  const world = new World();
  try {
    // setParent defaults to orphanPolicy: 'detach' when parent is destroyed.
    const parent = world.create();
    const child = world.create();
    world.set(parent, Transform2D, { x: 40, y: 60 });
    world.set(child, Transform2D, { x: 10, y: 20 });
    setParent(world, child, parent);

    world.destroy(parent);
    assert.equal(world.require(child, Transform2D).parent, undefined);
    const detachedMatrix = createTransformResolver(world)(child);
    assertMatrix(detachedMatrix, [1, 0, 0, 1, 10, 20]);

    // Explicit orphanPolicy: 'error' on setParent keeps stale parent so resolver throws.
    const strictParent = world.create();
    const strictChild = world.create();
    world.set(strictChild, Transform2D, { x: 3, y: 4 });
    setParent(world, strictChild, strictParent, { orphanPolicy: 'error' });
    world.destroy(strictParent);
    assert.equal(world.require(strictChild, Transform2D).parent, strictParent);
    assert.throws(() => createTransformResolver(world)(strictChild), /Stale transform parent/);

    // Direct world.set parent + resolver orphanPolicy: 'detach' does not throw or mutate Transform2D.
    const rawGrandparent = world.create();
    const rawParent = world.create();
    const rawChild = world.create();
    world.set(rawGrandparent, Transform2D, { x: 100, y: 0 });
    world.set(rawParent, Transform2D, { x: 10, y: 20, parent: rawGrandparent });
    world.set(rawChild, Transform2D, { x: 5, y: 6, parent: rawParent });
    world.destroy(rawGrandparent);

    assert.throws(() => createTransformResolver(world)(rawChild), /Stale transform parent/);
    const tolerantResolve = createTransformResolver(world, { orphanPolicy: 'detach' });
    assertMatrix(tolerantResolve(rawChild), [1, 0, 0, 1, 15, 26]);
    assert.equal(world.require(rawParent, Transform2D).parent, rawGrandparent);

    // Resolving a dead target entity itself still throws even under orphanPolicy: 'detach'.
    assert.throws(() => tolerantResolve(rawGrandparent), /Stale transform parent/);

    // If caller overwrote child's parent directly, destroying the old parent must not clear the new one.
    const oldParent = world.create();
    const newParent = world.create();
    const reparented = world.create();
    setParent(world, reparented, oldParent);
    world.set(reparented, Transform2D, { x: 1, y: 2, parent: newParent });
    world.destroy(oldParent);
    assert.equal(world.require(reparented, Transform2D).parent, newParent);
  } finally {
    world.dispose();
  }
});

test('detachChildren detaches mixed-source direct children and optionally preserves world transform', () => {
  const world = new World();
  try {
    const parent = world.create();
    const indexedChild = world.create();
    const directChild = world.create();
    const grandchild = world.create();

    world.set(parent, Transform2D, { x: 100, y: 50, rotation: Math.PI / 2 });
    world.set(indexedChild, Transform2D, { x: 10, y: 0 });
    setParent(world, indexedChild, parent);
    world.set(directChild, Transform2D, { x: 0, y: 20, parent });
    setParent(world, grandchild, indexedChild);

    const indexedWorldBefore = createTransformResolver(world)(indexedChild);
    const directWorldBefore = createTransformResolver(world)(directChild);

    const detached = detachChildren(world, parent, { keepWorldTransform: true });
    assert.equal(detached.length, 2);
    assert.equal(world.require(indexedChild, Transform2D).parent, undefined);
    assert.equal(world.require(directChild, Transform2D).parent, undefined);
    assert.equal(world.require(grandchild, Transform2D).parent, indexedChild);

    const resolve = createTransformResolver(world);
    const indexedWorldAfter = resolve(indexedChild);
    const directWorldAfter = resolve(directChild);
    for (let i = 0; i < 6; i++) {
      approx(indexedWorldAfter[i]!, indexedWorldBefore[i]!);
      approx(directWorldAfter[i]!, directWorldBefore[i]!);
    }

    // Dead parent rejects keepWorldTransform, but allows plain detach of direct orphans.
    const orphanParent = world.create();
    const orphan = world.create();
    world.set(orphan, Transform2D, { x: 7, y: 8, parent: orphanParent });
    world.destroy(orphanParent);
    assert.throws(
      () => detachChildren(world, orphanParent, { keepWorldTransform: true }),
      /Stale transform parent/,
    );
    assert.equal(world.require(orphan, Transform2D).parent, orphanParent);
    assert.deepEqual(detachChildren(world, orphanParent), [orphan]);
    assert.equal(world.require(orphan, Transform2D).parent, undefined);
  } finally {
    world.dispose();
  }
});

test('destroyHierarchy destroys mixed subtrees in post-order and handles deep chains and cycles', () => {
  const world = new World();
  try {
    const outer = world.create();
    const root = world.create();
    const childA = world.create();
    const childB = world.create();
    const leafA1 = world.create();
    const leafB1 = world.create();
    const unrelated = world.create();

    setParent(world, root, outer);
    setParent(world, childA, root);
    world.set(childB, Transform2D, { x: 2, y: 0, parent: root });
    setParent(world, leafA1, childA);
    world.set(leafB1, Transform2D, { x: 3, y: 0, parent: childB });
    // Removed Transform2D severs the hierarchy relationship.
    const detachedByRemove = world.create();
    setParent(world, detachedByRemove, root);
    world.remove(detachedByRemove, Transform2D);

    const destroyedOrder: number[] = [];
    const off = world.onDestroy((entity) => destroyedOrder.push(entity.index));
    const count = destroyHierarchy(world, root);
    off();

    assert.equal(count, 5);
    assert.equal(world.isAlive(outer), true);
    assert.equal(world.isAlive(unrelated), true);
    assert.equal(world.isAlive(detachedByRemove), true);
    assert.equal(world.isAlive(root), false);
    assert.equal(destroyHierarchy(world, root), 0);

    // Every child must be destroyed strictly before its parent.
    assert.ok(destroyedOrder.indexOf(leafA1.index) < destroyedOrder.indexOf(childA.index));
    assert.ok(destroyedOrder.indexOf(leafB1.index) < destroyedOrder.indexOf(childB.index));
    assert.ok(destroyedOrder.indexOf(childA.index) < destroyedOrder.indexOf(root.index));
    assert.ok(destroyedOrder.indexOf(childB.index) < destroyedOrder.indexOf(root.index));
    assert.equal(destroyedOrder.at(-1), root.index);

    // Corrupted cycle terminates safely and destroys every reachable node once.
    const c1 = world.create();
    const c2 = world.create();
    world.set(c1, Transform2D, { x: 0, y: 0, parent: c2 });
    world.set(c2, Transform2D, { x: 0, y: 0, parent: c1 });
    assert.equal(destroyHierarchy(world, c1), 2);
    assert.equal(world.isAlive(c1), false);
    assert.equal(world.isAlive(c2), false);
  } finally {
    world.dispose();
  }

  // Deep chain must not overflow the JS call stack.
  const deepWorld = new World();
  try {
    const depth = 15_000;
    const root = deepWorld.create();
    deepWorld.set(root, Transform2D, { x: 0, y: 0 });
    let prev = root;
    for (let i = 1; i < depth; i++) {
      const next = deepWorld.create();
      deepWorld.set(next, Transform2D, { x: 1, y: 0, parent: prev });
      prev = next;
    }
    const destroyed = destroyHierarchy(deepWorld, root);
    assert.equal(destroyed, depth);
    assert.equal(deepWorld.size, 0);
  } finally {
    deepWorld.dispose();
  }
});

test('H8 TransformFrameCache detects destroyed ancestors, policy changes, and in-place edits without clearing', () => {
  const world = new World();
  const cache = new TransformFrameCache();
  try {
    const grandparent = world.create();
    const parent = world.create();
    const child = world.create();
    const siblingRoot = world.create();
    const siblingChild = world.create();

    world.set(grandparent, Transform2D, { x: 10, y: 0 });
    world.set(parent, Transform2D, { x: 20, y: 0, parent: grandparent });
    world.set(child, Transform2D, { x: 30, y: 0, parent });
    world.set(siblingRoot, Transform2D, { x: 100, y: 0 });
    world.set(siblingChild, Transform2D, { x: 5, y: 0, parent: siblingRoot });

    const childBefore = createTransformResolver(world, cache)(child);
    const siblingBefore = createTransformResolver(world, cache)(siblingChild);
    assert.equal(childBefore[4], 60);
    assert.equal(siblingBefore[4], 105);

    // Unchanged subtree hits cache and keeps the exact Matrix2D instance.
    assert.strictEqual(createTransformResolver(world, cache)(child), childBefore);
    assert.strictEqual(createTransformResolver(world, cache)(siblingChild), siblingBefore);

    // In-place ancestor mutation recomputes only the dirty branch.
    world.require(grandparent, Transform2D).x = 50;
    assert.equal(createTransformResolver(world, cache)(child)[4], 100);
    assert.strictEqual(createTransformResolver(world, cache)(siblingChild), siblingBefore);

    // Removing parent's Transform2D falls back to Position2D and propagates to child.
    world.remove(grandparent, Transform2D);
    world.set(grandparent, Position2D, { x: 2, y: 3 });
    const afterFallback = createTransformResolver(world, cache)(child);
    assert.equal(afterFallback[4], 52);
    assert.equal(afterFallback[5], 3);

    // Post-cache Position2D edit is observed on next resolve.
    world.require(grandparent, Position2D).x = 7;
    assert.equal(createTransformResolver(world, cache)(child)[4], 57);

    // Post-cache cycle is detected immediately and leaves resolver reusable after catching.
    world.set(grandparent, Transform2D, { x: 0, y: 0, parent: child });
    const cycleResolver = createTransformResolver(world, cache);
    assert.throws(() => cycleResolver(child), /Transform parent cycle/);
    delete world.require(grandparent, Transform2D).parent;
    assert.equal(cycleResolver(child)[4], 50);

    // Destroying grandparent must NOT be masked by the populated cache.
    world.destroy(grandparent);
    assert.throws(() => createTransformResolver(world, cache)(child), /Stale transform parent/);

    // Same cache honors orphanPolicy: 'detach', yet switches back to throwing on 'error'.
    assert.equal(
      createTransformResolver(world, { cache, orphanPolicy: 'detach' })(child)[4],
      50,
    );
    assert.throws(
      () => createTransformResolver(world, { cache, orphanPolicy: 'error' })(child),
      /Stale transform parent/,
    );
    assert.throws(() => createTransformResolver(world, cache)(child), /Stale transform parent/);

    // Manual cache.set is readable via cache.get, yet never blindly trusted by resolver.
    const manualEntity = world.create();
    world.set(manualEntity, Transform2D, { x: 9, y: 11 });
    cache.set(manualEntity, identity);
    assert.deepEqual(cache.get(manualEntity), identity);
    assertMatrix(createTransformResolver(world, cache)(manualEntity), [1, 0, 0, 1, 9, 11]);
  } finally {
    world.dispose();
  }
});

test('H8 TransformFrameCache handles recycled generations, invalidate, and invalidateSubtree', () => {
  const world = new World();
  const cache = new TransformFrameCache();
  try {
    const parent = world.create();
    const child = world.create();
    const grandchild = world.create();
    const otherParent = world.create();

    world.set(parent, Transform2D, { x: 10, y: 0 });
    world.set(child, Transform2D, { x: 5, y: 0, parent });
    world.set(grandchild, Transform2D, { x: 2, y: 0, parent: child });
    world.set(otherParent, Transform2D, { x: 200, y: 0 });

    const resolve = () => createTransformResolver(world, cache);
    assert.equal(resolve()(grandchild)[4], 17);

    // invalidate(parent) clears parent entry only, yet next resolve(child) sees new parent version.
    cache.invalidate(parent);
    assert.equal(cache.get(parent), undefined);
    assert.notEqual(cache.get(child), undefined);
    world.require(parent, Transform2D).x = 30;
    assert.equal(resolve()(child)[4], 35);
    assert.equal(resolve()(grandchild)[4], 37);

    // invalidate(parent) preserves descendant edges so invalidateSubtree(parent) clears descendants.
    cache.invalidate(parent);
    cache.invalidateSubtree(parent);
    assert.equal(cache.get(parent), undefined);
    assert.equal(cache.get(child), undefined);
    assert.equal(cache.get(grandchild), undefined);

    // Reparenting unlinks child from old parent edge so invalidateSubtree(parent) keeps moved child.
    resolve()(grandchild);
    setParent(world, child, otherParent);
    assert.equal(resolve()(grandchild)[4], 207);
    cache.invalidateSubtree(parent);
    assert.equal(cache.get(parent), undefined);
    assert.notEqual(cache.get(child), undefined);
    assert.notEqual(cache.get(grandchild), undefined);

    // Destroy + index recycling must not leak old matrix or let stale invalidate wipe new occupant.
    const oldEntity = world.create();
    world.set(oldEntity, Transform2D, { x: 123, y: 0 });
    assert.equal(resolve()(oldEntity)[4], 123);
    world.destroy(oldEntity);
    assert.throws(() => resolve()(oldEntity), /Stale transform parent/);
    assert.equal(cache.get(oldEntity), undefined);

    const oldEntity2 = world.create();
    world.set(oldEntity2, Transform2D, { x: 456, y: 0 });
    assert.equal(resolve()(oldEntity2)[4], 456);
    world.destroy(oldEntity2);
    const recycled = world.create();
    assert.equal(recycled.index, oldEntity2.index);
    world.set(recycled, Transform2D, { x: 7, y: 0 });
    assert.equal(resolve()(recycled)[4], 7);
    assert.equal(cache.get(oldEntity2), undefined);
    cache.invalidate(oldEntity2);
    assert.equal(cache.get(recycled)?.[4], 7);

    // setParent default detach + cached child recomputes cleanly without parent offset.
    const liveParent = world.create();
    const linkedChild = world.create();
    world.set(liveParent, Transform2D, { x: 50, y: 0 });
    world.set(linkedChild, Transform2D, { x: 4, y: 0 });
    setParent(world, linkedChild, liveParent);
    assert.equal(resolve()(linkedChild)[4], 54);
    world.destroy(liveParent);
    assert.equal(resolve()(linkedChild)[4], 4);
  } finally {
    world.dispose();
  }
});

test('P1-07: single createTransformResolver validates recycled generation and destroyed ancestors in localCache', () => {
  const world = new World();
  try {
    // 1. Destroy + recycle same index with incremented generation on the SAME resolver instance
    const resolver = createTransformResolver(world);
    const e1 = world.create();
    world.set(e1, Transform2D, { x: 100, y: 20 });
    assert.equal(resolver(e1)[4], 100);
    assert.equal(resolver(e1)[5], 20);

    world.destroy(e1);
    const e2 = world.create();
    assert.equal(e2.index, e1.index);
    assert.notEqual(e2.generation, e1.generation);
    world.set(e2, Transform2D, { x: 7, y: 9 });
    const m2 = resolver(e2);
    assert.equal(m2[4], 7);
    assert.equal(m2[5], 9);

    // 2. Destroy parent after resolving child on the SAME resolver instance
    const parent = world.create();
    const child = world.create();
    world.set(parent, Transform2D, { x: 50, y: 0 });
    world.set(child, Transform2D, { x: 10, y: 0, parent });

    const errorResolver = createTransformResolver(world, { orphanPolicy: 'error' });
    const detachResolver = createTransformResolver(world, { orphanPolicy: 'detach' });
    assert.equal(errorResolver(child)[4], 60);
    assert.equal(detachResolver(child)[4], 60);

    world.destroy(parent);
    assert.throws(() => errorResolver(child), /Stale transform parent/);
    assert.equal(detachResolver(child)[4], 10);
  } finally {
    world.dispose();
  }
});

test('P2-02: keepWorldTransform rejects sheared transforms before mutating components', () => {
  const world = new World();
  try {
    const parent = world.create();
    const child = world.create();
    const otherParent = world.create();

    world.set(parent, Transform2D, { x: 10, y: 20, scaleX: 2, scaleY: 1 });
    world.set(child, Transform2D, { x: 5, y: 0, rotation: Math.PI / 4, parent });
    world.set(otherParent, Transform2D, { x: 0, y: 0 });

    // setParent(..., null, { keepWorldTransform: true }) throws and leaves child untouched
    assert.throws(
      () => setParent(world, child, null, { keepWorldTransform: true }),
      /shear/i,
    );
    assert.equal(world.require(child, Transform2D).parent, parent);
    assert.equal(world.require(child, Transform2D).x, 5);
    assert.equal(world.require(child, Transform2D).rotation, Math.PI / 4);

    // setParent(..., otherParent, { keepWorldTransform: true }) throws and leaves child untouched
    assert.throws(
      () => setParent(world, child, otherParent, { keepWorldTransform: true }),
      /shear/i,
    );
    assert.equal(world.require(child, Transform2D).parent, parent);

    // detachChildren(..., { keepWorldTransform: true }) throws atomically before modifying any child
    const okChild = world.create();
    world.set(okChild, Transform2D, { x: 1, y: 2, parent });
    assert.throws(
      () => detachChildren(world, parent, { keepWorldTransform: true }),
      /shear/i,
    );
    assert.equal(world.require(okChild, Transform2D).parent, parent);
    assert.equal(world.require(child, Transform2D).parent, parent);
  } finally {
    world.dispose();
  }
});
