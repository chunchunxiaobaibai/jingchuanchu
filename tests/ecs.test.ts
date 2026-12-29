import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EntityGroup, World, component, resource } from '@xiaobaibaifqy/jingchuanchu-ecs';

test('reused index cannot be accessed by an old entity handle', () => {
  const world = new World();
  const Position = component<{ x: number }>('Position');
  const old = world.create();
  world.set(old, Position, { x: 1 });
  world.destroy(old);
  const next = world.create();
  world.set(next, Position, { x: 2 });
  assert.equal(old.index, next.index);
  assert.notEqual(old.generation, next.generation);
  assert.equal(world.get(old, Position), undefined);
  assert.equal(world.destroy(old), false);
  assert.throws(() => world.set(old, Position, { x: 3 }));
  assert.equal(world.require(next, Position).x, 2);
});

test('entities belong to a single world even when indices and generations match', () => {
  const a = new World();
  const b = new World();
  const Value = component<number>('Value');
  const foreign = a.create();
  const local = b.create();
  b.set(local, Value, 42);
  assert.equal(b.isAlive(foreign), false);
  assert.equal(b.get(foreign, Value), undefined);
  assert.equal(b.destroy(foreign), false);
  assert.throws(() => b.set(foreign, Value, 1));
  assert.equal(b.require(local, Value), 42);
});

test('intersection queries survive swap removals and deferred changes', () => {
  const world = new World();
  const A = component<number>('A');
  const B = component<boolean>('B');
  const entities = Array.from({ length: 100 }, () => world.create());
  entities.forEach((entity, i) => {
    world.set(entity, A, i);
    if (i % 2 === 0) world.set(entity, B, true);
  });
  for (const entity of world.query(A, B)) world.defer((w) => w.destroy(entity));
  assert.equal(world.size, 100);
  world.flush();
  assert.equal(world.size, 50);
  assert.equal([...world.query(A, B)].length, 0);
  assert.deepEqual(
    [...world.query(A)].map((e) => world.require(e, A)).sort((a, b) => a - b),
    entities.map((_, i) => i).filter((i) => i % 2),
  );
});

test('query snapshots do not visit recycled entities; resources and disposal work', () => {
  const world = new World();
  const A = component<number>('A');
  const first = world.create();
  const second = world.create();
  world.set(first, A, 1);
  world.set(second, A, 2);
  const iterator = world.query(A);
  assert.equal(iterator.next().value?.index, first.index);
  world.destroy(second);
  const replacement = world.create();
  world.set(replacement, A, 3);
  assert.equal(iterator.next().done, true);
  const Clock = resource<number>('Clock');
  world.setResource(Clock, 42);
  assert.equal(world.getResource(Clock), 42);
  world.dispose();
  assert.equal(world.size, 0);
  assert.throws(() => world.create());
});

test('active intersections keep snapshot order while checking current component membership', () => {
  const world = new World(),
    A = component<number>('A'),
    B = component<boolean>('B');
  const entities = Array.from({ length: 4 }, () => world.create());
  for (const entity of entities) {
    world.set(entity, A, 1);
    world.set(entity, B, true);
  }
  const iterator = world.query(A, B);
  assert.equal(iterator.next().value, entities[0]);
  world.remove(entities[1]!, B);
  world.remove(entities[2]!, B);
  world.set(entities[2]!, B, true);
  world.destroy(entities[3]!);
  const replacement = world.create();
  world.set(replacement, A, 1);
  world.set(replacement, B, true);
  assert.deepEqual([...iterator], [entities[2]]);
  assert.deepEqual([...world.query(A, A)], [...world.query(A)]);
  assert.deepEqual([...world.query(component('missing'))], []);
  world.dispose();
});

test('unfiltered queries snapshot at first next and do not follow index recycling or later creation', () => {
  const world = new World(),
    first = world.create();
  const iterator = world.query();
  const second = world.create();
  assert.equal(iterator.next().value, first);
  world.destroy(second);
  world.create();
  world.create();
  assert.equal(iterator.next().done, true);
  const active = world.query();
  assert.equal(active.next().value, first);
  world.dispose();
  assert.equal(active.next().done, true);
  assert.throws(() => world.query().next(), /World is disposed/);
});

test('require distinguishes stored undefined from missing slots and preserves stale-handle errors', () => {
  const world = new World();
  const Value = component<number | boolean | undefined>('Value');
  const a = world.create(),
    b = world.create();
  assert.throws(() => world.require(a, Value), /Missing component: Value/);
  world.set(a, Value, undefined);
  assert.equal(world.require(a, Value), undefined);
  assert.throws(() => world.require(b, Value), /Missing component: Value/);
  world.set(b, Value, false);
  world.remove(a, Value);
  assert.throws(() => world.require(a, Value), /Missing component: Value/);
  assert.equal(world.require(b, Value), false);
  world.set(a, Value, 0);
  assert.equal(world.require(a, Value), 0);
  world.destroy(a);
  const replacement = world.create();
  world.set(replacement, Value, undefined);
  assert.throws(() => world.require(a, Value), /Stale or destroyed entity/);
  assert.equal(world.require(replacement, Value), undefined);
  world.dispose();
  assert.throws(() => world.require(b, Value), /World is disposed/);
});

test('EntityGroup enforces single ownership, auto-detaches on world.destroy, and cleans up safely', () => {
  const world = new World();
  const otherWorld = new World();
  const groupA = world.createGroup();
  const groupB = new EntityGroup(world);

  const created = groupA.create();
  const external = world.create();
  const foreign = otherWorld.create();
  assert.equal(groupA.size, 1);
  assert.equal(groupA.has(created), true);
  assert.deepEqual([...groupA], [created]);

  // 重复 adopt 幂等；跨组或跨 world/已销毁实体均拒绝。
  assert.equal(groupA.adopt(created), created);
  assert.throws(
    () => groupB.adopt(created),
    /Entity already belongs to another EntityGroup/,
  );
  assert.throws(() => groupA.adopt(foreign), /Stale or destroyed entity/);

  groupA.adopt(external);
  assert.equal(groupA.size, 2);
  assert.equal(groupB.destroy(external), false);
  assert.equal(world.isAlive(external), true);

  // 显式 detach 后可移交其他组，且不销毁实体。
  assert.equal(groupA.detach(external), true);
  assert.equal(groupA.detach(external), false);
  assert.equal(world.isAlive(external), true);
  groupB.adopt(external);
  assert.equal(groupB.has(external), true);

  // world.destroy 自动从所属组摘除，且索引复用后旧句柄不会命中。
  assert.equal(world.destroy(created), true);
  assert.equal(groupA.size, 0);
  assert.equal(groupA.has(created), false);
  const recycled = groupA.create();
  assert.equal(recycled.index, created.index);
  assert.equal(groupA.has(created), false);
  assert.equal(groupA.has(recycled), true);
  assert.throws(() => groupA.adopt(created), /Stale or destroyed entity/);

  // 迭代快照期间销毁当前实体安全，clear/dispose 只销毁各自成员。
  const extra = groupA.create();
  const visited: number[] = [];
  for (const entity of groupA) {
    visited.push(entity.generation);
    if (entity === recycled) world.destroy(extra);
  }
  assert.deepEqual(visited, [recycled.generation]);
  assert.equal(groupA.clear(), 1);
  assert.equal(groupA.size, 0);
  assert.equal(groupB.size, 1);

  groupB.dispose();
  groupB.dispose();
  assert.equal(groupB.isDisposed, true);
  assert.equal(world.isAlive(external), false);
  assert.throws(() => groupB.create(), /EntityGroup is disposed/);
  assert.throws(() => groupB.adopt(world.create()), /EntityGroup is disposed/);
  assert.throws(() => groupB.clear(), /EntityGroup is disposed/);

  // bulkQuery 迭代锁保护 group.clear() / group.dispose()，且不会提前标记 group 为已销毁。
  const locked = groupA.create();
  const iter = world.bulkQuery();
  iter.next();
  try {
    assert.throws(() => groupA.clear(), /Cannot destroy entities during bulkQuery iteration/);
    assert.throws(() => groupA.dispose(), /Cannot destroy entities during bulkQuery iteration/);
    assert.equal(groupA.isDisposed, false);
    assert.equal(groupA.has(locked), true);
  } finally {
    iter.return?.();
  }

  world.dispose();
  assert.equal(groupA.size, 0);
  assert.equal(groupA.has(locked), false);
  assert.throws(() => world.createGroup(), /World is disposed/);
  assert.throws(() => new EntityGroup(world), /World is disposed/);
  groupA.dispose();
  assert.equal(groupA.isDisposed, true);
  otherWorld.dispose();
});

test('world.onDestroy notifies after removal and isolates listener errors during group cleanup', () => {
  const world = new World();
  const Tag = component<string>('Tag');
  const group = world.createGroup();
  const a = group.create();
  const b = group.create();
  world.set(a, Tag, 'a');

  const events: string[] = [];
  const offState = world.onDestroy((entity) => {
    assert.equal(world.isAlive(entity), false);
    assert.equal(world.has(entity, Tag), false);
    assert.equal(group.has(entity), false);
    // 已处于销毁后状态，再次 destroy 必须幂等返回 false 而不递归。
    assert.equal(world.destroy(entity), false);
    events.push(`seen:${entity.index}:${entity.generation}`);
  });
  const offThrowing = world.onDestroy((entity) => {
    if (entity === a) throw new Error('listener boom a');
    throw new Error('listener boom b');
  });
  const offTrailing = world.onDestroy((entity) => {
    events.push(`trailing:${entity.index}:${entity.generation}`);
  });

  // 单个实体销毁抛出原错误，但前后监听器均已执行。
  assert.throws(() => world.destroy(a), /listener boom a/);
  assert.deepEqual(events, [
    `seen:${a.index}:${a.generation}`,
    `trailing:${a.index}:${a.generation}`,
  ]);

  // 组清理期间即使某监听器抛错仍继续销毁其余实体并抛出对应错误。
  const c = group.create();
  assert.throws(
    () => group.clear(),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.errors.every((item) => item instanceof Error && item.message === 'listener boom b'),
  );
  assert.equal(group.size, 0);
  assert.equal(world.isAlive(b), false);
  assert.equal(world.isAlive(c), false);

  // 取消订阅后不再触发；world.dispose() 后取消订阅仍幂等安全。
  offThrowing();
  offTrailing();
  const d = world.create();
  world.destroy(d);
  assert.equal(events.includes(`seen:${d.index}:${d.generation}`), true);
  assert.equal(events.includes(`trailing:${d.index}:${d.generation}`), false);

  world.dispose();
  offState();
  assert.throws(() => world.onDestroy(() => {}), /World is disposed/);
});

test('world.defer supports abort-object and predicate guards without leaking pre-aborted commands', () => {
  const world = new World();
  const calls: string[] = [];

  const signal = { aborted: false };
  const preAborted = { aborted: true };
  let active = true;

  world.defer(() => calls.push('plain'));
  world.defer(() => calls.push('signal-ok-1'), { guard: signal });
  world.defer(() => calls.push('signal-ok-2'), { guard: signal });
  world.defer(() => calls.push('pre-aborted'), { guard: preAborted });
  world.defer(() => calls.push('predicate-ok'), { guard: () => active });
  world.defer(() => calls.push('predicate-pre-false'), { guard: () => false });

  // 在 flush 前将 preAborted 改回 false，证明入队时已丢弃而不是滞留。
  preAborted.aborted = false;
  // 第一条带 guard 的命令在 flush 途中取消后续命令。
  world.defer(() => {
    calls.push('cancel-rest');
    signal.aborted = true;
    active = false;
  });
  world.defer(() => calls.push('after-cancel-signal'), { guard: signal });
  world.defer(() => calls.push('after-cancel-predicate'), { guard: () => active });

  world.flush();
  assert.deepEqual(calls, [
    'plain',
    'signal-ok-1',
    'signal-ok-2',
    'predicate-ok',
    'cancel-rest',
  ]);

  // 入队后、flush 前取消的命令同样被跳过。
  const late = { aborted: false };
  let lateActive = true;
  world.defer(() => calls.push('late-signal'), { guard: late });
  world.defer(() => calls.push('late-predicate'), { guard: () => lateActive });
  late.aborted = true;
  lateActive = false;
  world.flush();
  assert.equal(calls.length, 5);
  world.dispose();
});

test('world.withGuard blocks resource writes and flush synchronously and restores on exit', () => {
  const world = new World();
  const Token = resource<string>('Token');
  world.setResource(Token, 'initial');
  let allow = false;

  assert.throws(() => {
    world.withGuard(
      {
        canMutateResources: () => allow,
        canFlush: () => false,
        resourceError: (name) => `blocked:${name}`,
        flushError: () => 'blocked:flush',
      },
      () => {
        assert.equal(world.hasResource(Token), true);
        assert.equal(world.getResource(Token), 'initial');
        assert.throws(() => world.setResource(Token, 'bad'), /blocked:Token/);
        assert.throws(() => world.removeResource(Token), /blocked:Token/);
        assert.throws(() => world.flush(), /blocked:flush/);

        // 内层守卫不能越权放宽外层禁止条件。
        world.withGuard({ canMutateResources: () => true, canFlush: () => true }, () => {
          assert.throws(() => world.setResource(Token, 'nested'), /blocked:Token/);
          assert.throws(() => world.flush(), /blocked:flush/);
        });

        allow = true;
        world.setResource(Token, 'managed');
        assert.equal(world.getResource(Token), 'managed');
        allow = false;
        throw new Error('guard boom');
      },
    );
  }, /guard boom/);

  // 异常后自动解除守卫。
  world.setResource(Token, 'after');
  assert.equal(world.getResource(Token), 'after');
  world.flush();

  // 禁止返回 Promise/thenable。
  assert.throws(
    () => world.withGuard({ canFlush: () => false }, () => Promise.resolve(1)),
    /World guard callback must be synchronous/,
  );
  world.flush();

  // 回调内 dispose() 安全。
  world.withGuard({ canFlush: () => false }, () => {
    world.dispose();
  });
});

test('world.withGuard isolateDefer stages deferred commands and discards them on failure', () => {
  const world = new World();
  const calls: string[] = [];
  const signal = { aborted: false };

  // 事务前已入队的命令不受事务回滚影响。
  world.defer(() => calls.push('before-tx'));

  // 事务抛错时，事务内无 guard 与带 guard 的 defer 均被丢弃。
  assert.throws(() => {
    world.withGuard({ isolateDefer: true, canFlush: () => false }, () => {
      world.defer(() => calls.push('rolled-back-plain'));
      world.defer(() => calls.push('rolled-back-guarded'), { guard: signal });
      throw new Error('tx failed');
    });
  }, /tx failed/);

  // 事务返回 Promise 时同样回滚丢弃，且不泄漏 unhandledRejection。
  assert.throws(() => {
    world.withGuard({ isolateDefer: true }, () => {
      world.defer(() => calls.push('rolled-back-async'));
      return Promise.resolve(1);
    });
  }, /World guard callback must be synchronous/);

  // 嵌套 isolateDefer：内层失败仅丢弃内层，外层成功时提交外层命令并保留 guard 语义。
  world.withGuard({ isolateDefer: true }, () => {
    world.defer(() => calls.push('outer-1'));
    assert.throws(() => {
      world.withGuard({ isolateDefer: true }, () => {
        world.defer(() => calls.push('inner-rolled-back'));
        throw new Error('inner failed');
      });
    }, /inner failed/);
    world.defer(() => calls.push('outer-guarded'), { guard: signal });
  });

  signal.aborted = true;
  world.flush();
  assert.deepEqual(calls, ['before-tx', 'outer-1']);
  world.dispose();
});
