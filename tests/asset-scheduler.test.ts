import assert from 'node:assert/strict';
import test from 'node:test';
import { AssetScheduler } from '@xiaobaibaifqy/jingchuanchu-assets';
import { Cancellation } from '@xiaobaibaifqy/jingchuanchu-core';

const settle = () => new Promise<void>((done) => setImmediate(done));

test('AssetScheduler validates options and enforces concurrency, 3-lane priority, and FIFO order', async () => {
  assert.throws(() => new AssetScheduler({ concurrency: 0 }), /positive integer/);
  assert.throws(() => new AssetScheduler({ agingMs: -1 }), /agingMs/);
  assert.throws(() => new AssetScheduler({ agingMs: Number.NaN }), /agingMs/);

  const started: string[] = [];
  const gates = new Map<string, () => void>();
  let active = 0;
  let peak = 0;
  const runTask = (id: string) => () => {
    started.push(id);
    active++;
    peak = Math.max(peak, active);
    return new Promise<string>((resolve) => {
      gates.set(id, () => resolve(id));
    }).finally(() => {
      active--;
    });
  };

  const scheduler = new AssetScheduler({ concurrency: 2, agingMs: Number.POSITIVE_INFINITY });
  const tasks = [
    scheduler.enqueue('hold-1', runTask('hold-1'), { priority: 'normal' }),
    scheduler.enqueue('hold-2', runTask('hold-2'), { priority: 'normal' }),
    scheduler.enqueue('low-1', runTask('low-1'), { priority: 'low' }),
    scheduler.enqueue('normal-1', runTask('normal-1'), { priority: 'normal' }),
    scheduler.enqueue('high-1', runTask('high-1'), { priority: 'high' }),
    scheduler.enqueue('high-2', runTask('high-2'), { priority: 'high' }),
  ];

  assert.equal(scheduler.activeCount, 2);
  assert.equal(scheduler.pendingCount, 4);
  assert.equal(scheduler.has('low-1'), true);
  assert.equal(scheduler.has('hold-1'), false);
  assert.deepEqual(started, ['hold-1', 'hold-2']);

  while (gates.size > 0) {
    const [id, done] = gates.entries().next().value!;
    gates.delete(id);
    done();
    await settle();
  }

  assert.deepEqual(await Promise.all(tasks), [
    'hold-1',
    'hold-2',
    'low-1',
    'normal-1',
    'high-1',
    'high-2',
  ]);
  assert.equal(peak, 2);
  assert.deepEqual(started, ['hold-1', 'hold-2', 'high-1', 'high-2', 'normal-1', 'low-1']);
  assert.equal(scheduler.activeCount, 0);
  assert.equal(scheduler.pendingCount, 0);
  scheduler.dispose();
});

test('AssetScheduler promotes queued jobs without downgrading and skips cancelled promoted slots', async () => {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const runTask = (id: string) => () => {
    started.push(id);
    return new Promise<string>((resolve) => {
      gates.set(id, () => resolve(id));
    });
  };

  const scheduler = new AssetScheduler({ concurrency: 1, agingMs: 0 });
  const hold = scheduler.enqueue('hold', runTask('hold'), { priority: 'normal' });
  const target = scheduler.enqueue('target', runTask('target'), { priority: 'low' });
  const normal = scheduler.enqueue('normal', runTask('normal'), { priority: 'normal' });
  const cancel = new Cancellation();
  const cancelled = scheduler.enqueue('cancelled', runTask('cancelled'), {
    priority: 'low',
    signal: cancel,
  });

  assert.equal(scheduler.promote('hold', 'high'), false);
  assert.equal(scheduler.promote('target', 'high'), true);
  assert.equal(scheduler.promote('target', 'normal'), false);
  assert.equal(scheduler.promote('cancelled', 'high'), true);

  const cancelledAssertion = assert.rejects(cancelled, /left-view/);
  cancel.cancel('left-view');
  await cancelledAssertion;
  assert.equal(scheduler.promote('cancelled', 'high'), false);

  gates.get('hold')!();
  await hold;
  await settle();
  assert.deepEqual(started, ['hold', 'target']);

  gates.get('target')!();
  await target;
  await settle();
  assert.deepEqual(started, ['hold', 'target', 'normal']);

  gates.get('normal')!();
  await normal;
  await settle();
  assert.deepEqual(started, ['hold', 'target', 'normal']);
  scheduler.dispose();
});

test('AssetScheduler ages waiting low-priority jobs, preserves age on promote, and handles clock skew', async () => {
  let clock = 0;
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const runTask = (id: string) => () => {
    started.push(id);
    return new Promise<void>((resolve) => {
      gates.set(id, resolve);
    });
  };

  const scheduler = new AssetScheduler({ concurrency: 1, agingMs: 100, now: () => clock });
  const hold = scheduler.enqueue('hold', runTask('hold'), { priority: 'high' });
  const lowOld = scheduler.enqueue('low-old', runTask('low-old'), { priority: 'low' });

  clock = 50;
  const normalFresh = scheduler.enqueue('normal-fresh', runTask('normal-fresh'), {
    priority: 'normal',
  });

  // 尚未跨越一个 agingMs 间隔，normal 仍高于 low。
  gates.get('hold')!();
  await hold;
  await settle();
  assert.deepEqual(started, ['hold', 'normal-fresh']);

  // 时间回拨不应产生负老化；enqueuedAt=100 的任务在 clock=40 出队时按 waited=0 结算。
  clock = 100;
  const lowSkew = scheduler.enqueue('low-skew', runTask('low-skew'), { priority: 'low' });
  clock = 40;
  const normalAtSkew = scheduler.enqueue('normal-skew', runTask('normal-skew'), {
    priority: 'normal',
  });

  gates.get('normal-fresh')!();
  await normalFresh;
  await settle();
  assert.deepEqual(started, ['hold', 'normal-fresh', 'normal-skew']);

  // 前进到 200ms：low-old（enqueuedAt=0）升至 high(2)，早于 t=200 的新 high 任务。
  // 同时 promote 到 normal 不应重置 enqueuedAt：low-promoted(enqueuedAt=0) 仍为 1+2=high(2)。
  clock = 200;
  const highNew = scheduler.enqueue('high-new', runTask('high-new'), { priority: 'high' });
  assert.equal(scheduler.promote('low-old', 'normal'), true);

  gates.get('normal-skew')!();
  await normalAtSkew;
  await settle();
  assert.deepEqual(started, ['hold', 'normal-fresh', 'normal-skew', 'low-old']);

  // 此时 low-skew（enqueuedAt=100，waited=100）等效 normal(1)，仍让位给 high-new(2)。
  gates.get('low-old')!();
  await lowOld;
  await settle();
  assert.deepEqual(started, ['hold', 'normal-fresh', 'normal-skew', 'low-old', 'high-new']);

  gates.get('high-new')!();
  await highNew;
  await settle();
  gates.get('low-skew')!();
  await lowSkew;
  await settle();
  assert.deepEqual(started, [
    'hold',
    'normal-fresh',
    'normal-skew',
    'low-old',
    'high-new',
    'low-skew',
  ]);
  scheduler.dispose();
});

test('AssetScheduler isolates synchronous task throws, rejects duplicates and pre-aborts, and rejects queued tasks on dispose', async () => {
  const scheduler = new AssetScheduler({ concurrency: 1 });
  const preAborted = new Cancellation();
  preAborted.cancel('already-cancelled');
  await assert.rejects(
    scheduler.enqueue('aborted', async () => 'nope', { signal: preAborted }),
    /already-cancelled/,
  );

  const first = scheduler.enqueue('sync-throw', () => {
    throw new Error('boom');
  });
  const duplicate = scheduler.enqueue('queued', async () => 'ok');
  await assert.rejects(
    scheduler.enqueue('queued', async () => 'dup'),
    /already queued/,
  );
  await assert.rejects(first, /boom/);
  assert.equal(await duplicate, 'ok');

  let releaseHold!: () => void;
  const hold = scheduler.enqueue(
    'hold',
    () =>
      new Promise<void>((resolve) => {
        releaseHold = resolve;
      }),
  );
  const waiting = scheduler.enqueue('waiting', async () => 'never');
  const waitingRejected = assert.rejects(waiting, /disposed/);
  scheduler.dispose();
  await waitingRejected;
  await assert.rejects(
    scheduler.enqueue('after-dispose', async () => 'never'),
    /disposed/,
  );
  releaseHold();
  await hold;
});

test('AssetScheduler.promote preserves (enqueuedAt, sequence) ordering within target priority lane', async () => {
  // 场景 1：禁用老化时按 sequence 保序，较早入队的低优任务提权后排在较晚入队的同优任务之前。
  const noAgingStarted: string[] = [];
  const noAgingGates = new Map<string, () => void>();
  const runNoAging = (id: string) => () => {
    noAgingStarted.push(id);
    return new Promise<void>((resolve) => {
      noAgingGates.set(id, resolve);
    });
  };

  const noAging = new AssetScheduler({ concurrency: 1, agingMs: 0 });
  const hold1 = noAging.enqueue('hold', runNoAging('hold'), { priority: 'high' });
  const earlyLow = noAging.enqueue('early-low', runNoAging('early-low'), { priority: 'low' });
  const midHigh = noAging.enqueue('mid-high', runNoAging('mid-high'), { priority: 'high' });
  const lateLow = noAging.enqueue('late-low', runNoAging('late-low'), { priority: 'low' });

  assert.equal(noAging.promote('early-low', 'high'), true);
  assert.equal(noAging.promote('late-low', 'high'), true);

  for (const [id, task] of [
    ['hold', hold1],
    ['early-low', earlyLow],
    ['mid-high', midHigh],
    ['late-low', lateLow],
  ] as const) {
    noAgingGates.get(id)!();
    await task;
    await settle();
  }
  assert.deepEqual(noAgingStarted, ['hold', 'early-low', 'mid-high', 'late-low']);
  noAging.dispose();

  // 场景 2：启用老化时按 (enqueuedAt, sequence) 保序（含相同时间戳按 sequence 区分）。
  let clock = 10;
  const agingStarted: string[] = [];
  const agingGates = new Map<string, () => void>();
  const runAging = (id: string) => () => {
    agingStarted.push(id);
    return new Promise<void>((resolve) => {
      agingGates.set(id, resolve);
    });
  };

  const aging = new AssetScheduler({ concurrency: 1, agingMs: 1_000, now: () => clock });
  const hold2 = aging.enqueue('hold', runAging('hold'), { priority: 'high' });
  const lowT10Seq2 = aging.enqueue('low-t10-s2', runAging('low-t10-s2'), { priority: 'low' });
  const highT10Seq3 = aging.enqueue('high-t10-s3', runAging('high-t10-s3'), { priority: 'high' });
  clock = 20;
  const highT20Seq4 = aging.enqueue('high-t20-s4', runAging('high-t20-s4'), { priority: 'high' });
  const lowT20Seq5 = aging.enqueue('low-t20-s5', runAging('low-t20-s5'), { priority: 'low' });

  assert.equal(aging.promote('low-t10-s2', 'high'), true);
  assert.equal(aging.promote('low-t20-s5', 'high'), true);

  for (const [id, task] of [
    ['hold', hold2],
    ['low-t10-s2', lowT10Seq2],
    ['high-t10-s3', highT10Seq3],
    ['high-t20-s4', highT20Seq4],
    ['low-t20-s5', lowT20Seq5],
  ] as const) {
    agingGates.get(id)!();
    await task;
    await settle();
  }
  assert.deepEqual(agingStarted, ['hold', 'low-t10-s2', 'high-t10-s3', 'high-t20-s4', 'low-t20-s5']);
  aging.dispose();
});
