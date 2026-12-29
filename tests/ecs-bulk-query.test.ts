import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, component, type Entity } from '@xiaobaibaifqy/jingchuanchu-ecs';

test('bulkQuery returns iterator with reusable buffer', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const entities = Array.from({ length: 10 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
    if (i % 2 === 0) world.set(entity, B, true);
  });

  const iterator = world.bulkQuery(A);
  const firstBuffer = iterator.next().value;
  assert(firstBuffer !== undefined);
  const bufferRef = firstBuffer.buffer;
  assert(Array.isArray(bufferRef));
  assert.equal(bufferRef.length, 10);

  // Verify second iteration reuses same buffer reference
  const secondBuffer = iterator.next().value;
  assert.equal(secondBuffer?.buffer, bufferRef);
  iterator.return?.();
});

test('bulkQuery with multiple tokens returns intersection', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const C = component<string>('C');

  const entities = Array.from({ length: 10 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
    if (i % 2 === 0) world.set(entity, B, true);
    if (i % 3 === 0) world.set(entity, C, `${i}`);
  });

  // A ∩ B: entities 0, 2, 4, 6, 8 (5 entities)
  const iterator = world.bulkQuery(A, B);
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);
  assert.equal(buffer.length, 5);

  // Verify correct entities (0, 2, 4, 6, 8)
  const indices = buffer.map((e: Entity) => e.index).sort((a: number, b: number) => a - b);
  assert.deepEqual(indices, [0, 2, 4, 6, 8]);

  iterator.return?.();
});

test('bulkQuery with empty result', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');

  const entities = Array.from({ length: 5 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
  });

  // No entities have B
  const iterator = world.bulkQuery(A, B);
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);
  assert.equal(buffer.length, 0);

  iterator.return?.();
});

test('bulkQuery with single component', () => {
  const world = new World();
  const A = component<number>('A');

  const entities = Array.from({ length: 20 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
  });

  const iterator = world.bulkQuery(A);
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);
  assert.equal(buffer.length, 20);

  iterator.return?.();
});

test('bulkQuery throws on component modification during iteration', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');

  const entities = Array.from({ length: 5 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
  });

  const iterator = world.bulkQuery(A);
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);

  // Try to modify components during iteration
  if (buffer.length > 0) {
    assert.throws(
      () => {
        world.set(buffer[0]!, B, true);
      },
      /Cannot modify components during bulkQuery iteration/
    );
  }

  iterator.return?.();
});

test('bulkQuery snapshot does not visit recycled entities', () => {
  const world = new World();
  const A = component<number>('A');

  const first = world.create();
  const second = world.create();
  world.set(first, A, 1);
  world.set(second, A, 2);

  const iterator = world.bulkQuery(A);
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);
  assert.equal(buffer.length, 2);

  // Clean up iterator before modifying
  iterator.return?.();

  // Destroy and recreate
  world.destroy(second);
  const replacement = world.create();
  world.set(replacement, A, 3);

  // Buffer should still have snapshot from when iterator was created
  assert.equal(buffer.length, 2);
});

test('bulkQuery with no tokens returns all entities', () => {
  const world = new World();
  const A = component<number>('A');

  const entities = Array.from({ length: 8 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
  });

  // Create entities without A
  world.create();
  world.create();

  const iterator = world.bulkQuery();
  const buffer = iterator.next().value?.buffer;
  assert(buffer !== undefined);
  assert.equal(buffer.length, 10);

  iterator.return?.();
});

test('bulkQuery disposed world throws', () => {
  const world = new World();
  const A = component<number>('A');

  world.dispose();

  assert.throws(
    () => {
      world.bulkQuery(A);
    },
    /World is disposed/
  );
});

test('bulkQuery performance vs query (sanity check)', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');

  const entities = Array.from({ length: 1000 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
    if (i % 2 === 0) world.set(entity, B, true);
  });

  // Test that bulkQuery iteration works correctly
  const bulkIterator = world.bulkQuery(A, B);
  const bulkBuffer = bulkIterator.next().value?.buffer;
  assert(bulkBuffer !== undefined);

  let bulkSum = 0;
  for (const entity of bulkBuffer) {
    bulkSum += world.require(entity, A);
  }

  // Compare with query
  let querySum = 0;
  for (const entity of world.query(A, B)) {
    querySum += world.require(entity, A);
  }

  assert.equal(bulkSum, querySum);

  bulkIterator.return?.();
  world.dispose();
});

test('nested bulkQuery keeps write and destroy protection until the last active iterator closes', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const entity = world.create();
  const stale = world.create();
  world.destroy(stale);
  world.set(entity, A, 1);
  world.set(entity, B, true);

  const outer = world.bulkQuery(A);
  const outerBuffer = outer.next().value?.buffer;
  assert.equal(outerBuffer?.length, 1);

  const inner = world.bulkQuery(B);
  assert.throws(() => {
    try {
      const innerBuffer = inner.next().value?.buffer;
      assert.equal(innerBuffer?.length, 1);
      throw new Error('inner failure');
    } finally {
      inner.return?.();
      // Repeated return on an already-closed iterator must not unlock outer.
      inner.return?.();
    }
  }, /inner failure/);

  assert.throws(() => world.set(entity, A, 2), /Cannot modify components during bulkQuery iteration/);
  assert.throws(() => world.remove(entity, A), /Cannot modify components during bulkQuery iteration/);
  assert.throws(
    () => world.destroy(entity),
    /Cannot destroy entities during bulkQuery iteration/,
  );
  assert.equal(world.destroy(stale), false);
  assert.equal(world.isAlive(entity), true);
  assert.equal(world.get(entity, A), 1);

  outer.return?.();
  outer.return?.();

  world.set(entity, A, 2);
  assert.equal(world.get(entity, A), 2);
  world.remove(entity, B);
  assert.equal(world.has(entity, B), false);
  assert.equal(world.destroy(entity), true);
  world.dispose();
});

test('withBulkQuery returns values, rejects promises, and always releases lock on throw', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const Missing = component<string>('Missing');
  const e1 = world.create();
  const e2 = world.create();
  world.set(e1, A, 10);
  world.set(e1, B, true);
  world.set(e2, A, 20);

  const sum = world.withBulkQuery([A, B], (entities) => {
    assert.deepEqual(entities, [e1]);
    return entities.reduce((acc, entity) => acc + world.require(entity, A), 0);
  });
  assert.equal(sum, 10);
  assert.equal(world.withBulkQuery([A, Missing], (entities) => entities.length), 0);
  assert.equal(world.withBulkQuery([], (entities) => entities.length), 2);

  assert.throws(() => {
    world.withBulkQuery([A], (entities) => {
      assert.throws(() => world.set(e1, A, 99), /Cannot modify components during bulkQuery iteration/);
      assert.throws(() => world.remove(e1, A), /Cannot modify components during bulkQuery iteration/);
      assert.throws(() => world.destroy(e1), /Cannot destroy entities during bulkQuery iteration/);
      assert.equal(entities.length, 2);
      throw new Error('callback boom');
    });
  }, /callback boom/);

  // 异常退出后必须立刻恢复可写与可销毁状态。
  world.set(e1, A, 30);
  assert.equal(world.get(e1, A), 30);

  assert.throws(
    () => world.withBulkQuery([A], () => Promise.resolve(1)),
    /withBulkQuery callback must not return a Promise/,
  );
  assert.throws(
    () => world.withBulkQuery([A], () => ({ then() {} })),
    /withBulkQuery callback must not return a Promise/,
  );
  assert.equal(world.destroy(e2), true);
  world.dispose();
});

test('nested withBulkQuery reuses isolated scratch buffers and handles dispose safely', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const e1 = world.create();
  const e2 = world.create();
  world.set(e1, A, 1);
  world.set(e1, B, true);
  world.set(e2, A, 2);

  let firstOuterRef: readonly Entity[] | undefined;
  let innerRef: readonly Entity[] | undefined;
  world.withBulkQuery([A], (outer) => {
    firstOuterRef = outer;
    world.withBulkQuery([B], (inner) => {
      innerRef = inner;
      assert.notEqual(inner, outer);
      assert.deepEqual(outer, [e1, e2]);
      assert.deepEqual(inner, [e1]);
    });
    // 内层退出后外层快照与写锁必须依然有效。
    assert.deepEqual(outer, [e1, e2]);
    assert.equal(innerRef?.length, 0);
    assert.throws(() => world.set(e1, A, 9), /Cannot modify components during bulkQuery iteration/);
  });
  assert.equal(firstOuterRef?.length, 0);

  // 同深度复跑应复用 scratch buffer，避免反复分配数组。
  world.withBulkQuery([A], (outerAgain) => {
    assert.equal(outerAgain, firstOuterRef);
    assert.equal(outerAgain.length, 2);
  });

  // 与旧式 bulkQuery 嵌套混用时，未关闭的旧迭代器仍保持锁。
  let leaked: ReturnType<World['bulkQuery']> | undefined;
  world.withBulkQuery([A], () => {
    leaked = world.bulkQuery(B);
    leaked.next();
  });
  assert.throws(() => world.set(e1, A, 3), /Cannot modify components during bulkQuery iteration/);
  leaked!.return?.();
  world.set(e1, A, 3);

  // 回调内 dispose 不应回写已归零的深度或抛错。
  world.withBulkQuery([A], () => {
    world.dispose();
  });
  assert.throws(() => world.withBulkQuery([A], () => 0), /World is disposed/);
});

test('withBulkQuery consumes rejected Promises and thenables without unhandledRejection', async () => {
  const world = new World();
  const A = component<number>('A');
  const entity = world.create();
  world.set(entity, A, 1);

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    assert.throws(
      () => world.withBulkQuery([A], () => Promise.reject(new Error('rejected bulk callback'))),
      /withBulkQuery callback must not return a Promise/,
    );
    assert.throws(
      () =>
        world.withBulkQuery([A], () => ({
          then(_resolve?: unknown, reject?: (reason: unknown) => void) {
            queueMicrotask(() => reject?.(new Error('rejected thenable')));
          },
        })),
      /withBulkQuery callback must not return a Promise/,
    );

    // 抛错后锁已释放，可正常写入。
    world.set(entity, A, 2);
    assert.equal(world.get(entity, A), 2);

    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    world.dispose();
  }
});
