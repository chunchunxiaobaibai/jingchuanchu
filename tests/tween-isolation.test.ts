import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Cancellation,
  Engine,
  Scope,
  SystemError,
  type CancellationSignal,
} from '@xiaobaibaifqy/jingchuanchu-core';
import { SceneManager } from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  createGameClock,
  defineActions,
  defineGameScene,
  GameClockError,
  TweenError,
} from '@xiaobaibaifqy/jingchuanchu-app/application';
import { adaptGameScene } from '../packages/app/runtime/game-scene.js';
import { ActionSampler } from '../packages/app/runtime/input-actions.js';
import { TweenQueue } from '../packages/app/runtime/tweens.js';

function adapt(definition: ReturnType<typeof defineGameScene<Record<string, never>, void, {}>>) {
  const sampler = new ActionSampler(defineActions({}));
  return adaptGameScene(definition, {}, () => ({
    assets: {
      load: () => {
        throw new Error('unused');
      },
      loadKey: () => {
        throw new Error('unused');
      },
    },
    useStore: () => {
      throw new Error('unused');
    },
    useTheme: () => {
      throw new Error('unused');
    },
    readActions: () => sampler.read(),
  }));
}

function trackWorldDestroy(world: World) {
  let active = 0;
  let subscriptions = 0;
  const original = world.onDestroy.bind(world);
  world.onDestroy = (listener) => {
    active++;
    subscriptions++;
    const off = original(listener);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      active--;
      off();
    };
  };
  return {
    active: () => active,
    subscriptions: () => subscriptions,
  };
}

function trackSignal(inner: Cancellation) {
  let active = 0;
  let subscriptions = 0;
  const signal: CancellationSignal = {
    get aborted() {
      return inner.aborted;
    },
    get reason() {
      return inner.reason;
    },
    throwIfAborted() {
      inner.throwIfAborted();
    },
    subscribe(listener) {
      active++;
      subscriptions++;
      const off = inner.subscribe(listener);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        active--;
        off();
      };
    },
  };
  return {
    signal,
    active: () => active,
    subscriptions: () => subscriptions,
  };
}

test('E8: TweenQueue advances elapsed per task and preserves remaining tasks on throw or pause', () => {
  const queue = new TweenQueue('e8-strict');
  let firstCalls = 0;
  let secondCalls = 0;
  let secondValue = -1;

  queue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate() {
      firstCalls++;
      throw new Error('boom');
    },
  });
  queue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate(value) {
      secondCalls++;
      secondValue = value;
    },
  });

  const dispatch = queue.capture(0.4, () => true);
  assert.throws(() => dispatch(), /boom/);
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 0);

  // Subsequent 0.1s step starts from 0 instead of 0.4.
  queue.capture(0.1, () => true)();
  assert.equal(secondCalls, 1);
  assert.ok(Math.abs(secondValue - 10) < 1e-9, `expected 10, got ${secondValue}`);

  // Pausing inside task A leaves task B's elapsed untouched.
  const pauseQueue = new TweenQueue('e8-pause');
  let active = true;
  let pausedOnce = false;
  let afterPauseValue = -1;
  pauseQueue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate() {
      if (!pausedOnce) {
        pausedOnce = true;
        active = false;
      }
    },
  });
  pauseQueue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate(value) {
      afterPauseValue = value;
    },
  });
  pauseQueue.capture(0.25, () => active)();
  assert.equal(afterPauseValue, -1);
  active = true;
  pauseQueue.capture(0.2, () => active)();
  assert.ok(Math.abs(afterPauseValue - 20) < 1e-9, `expected 20, got ${afterPauseValue}`);

  // Throwing in onComplete does not advance elapsed for later tasks in the same batch.
  const completeQueue = new TweenQueue('e8-complete');
  let trailingValue = -1;
  completeQueue.tween({
    from: 0,
    to: 1,
    duration: 0.2,
    onUpdate() {},
    onComplete() {
      throw new Error('complete failed');
    },
  });
  completeQueue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate(value) {
      trailingValue = value;
    },
  });
  assert.throws(() => completeQueue.capture(0.2, () => true)(), /complete failed/);
  assert.equal(trailingValue, -1);
  completeQueue.capture(0.1, () => true)();
  assert.ok(Math.abs(trailingValue - 10) < 1e-9, `expected 10, got ${trailingValue}`);
});

test('E8: target entity binding auto-cancels, ignores dead/foreign handles, and detaches listeners cleanly', () => {
  const scope = new Scope();
  const world = new World();
  const otherWorld = new World();
  const tracker = trackWorldDestroy(world);
  const clock = createGameClock({ scope, world, source: 'target-test' });
  const unboundClock = createGameClock({ scope, source: 'unbound' });

  const target = world.create();
  assert.throws(
    () => unboundClock.tween({ from: 0, to: 1, duration: 1, target, onUpdate() {} }),
    /requires a World/,
  );

  // Dead and foreign entities immediately return cancelled handles without subscribing or running callbacks.
  const dead = world.create();
  world.destroy(dead);
  const foreign = otherWorld.create();
  let neverCalled = 0;
  assert.equal(
    clock.tween({
      from: 0,
      to: 1,
      duration: 1,
      target: dead,
      onUpdate: () => neverCalled++,
      onComplete: () => neverCalled++,
    }).status,
    'cancelled',
  );
  assert.equal(
    clock.tween({
      from: 0,
      to: 1,
      duration: 1,
      target: foreign,
      onUpdate: () => neverCalled++,
    }).status,
    'cancelled',
  );
  assert.equal(tracker.subscriptions(), 0);

  // Multiple tweens share one world.onDestroy subscription and clean up when cancelled or target dies.
  let aCalls = 0;
  let bCalls = 0;
  const a = clock.tween({ from: 0, to: 10, duration: 1, target, onUpdate: () => aCalls++ });
  const b = clock.tween({ from: 0, to: 10, duration: 1, target, onUpdate: () => bCalls++ });
  assert.equal(tracker.subscriptions(), 1);
  assert.equal(tracker.active(), 1);
  a.cancel();
  assert.equal(tracker.active(), 1);
  world.destroy(target);
  assert.equal(b.status, 'cancelled');
  assert.equal(tracker.active(), 0);
  clock.advance(1);
  assert.equal(aCalls, 0);
  assert.equal(bCalls, 0);
  assert.equal(neverCalled, 0);

  // Recycled entity index with new generation stays isolated from stale handle.
  const recycled = world.create();
  assert.equal(recycled.index, target.index);
  assert.notEqual(recycled.generation, target.generation);
  let recycledValue = -1;
  const recycledHandle = clock.tween({
    from: 0,
    to: 10,
    duration: 1,
    target: recycled,
    onUpdate(value) {
      recycledValue = value;
    },
  });
  assert.equal(
    clock.tween({ from: 0, to: 1, duration: 1, target, onUpdate: () => neverCalled++ }).status,
    'cancelled',
  );
  clock.advance(0.5);
  assert.equal(recycledValue, 5);
  clock.advance(0.5);
  assert.equal(recycledHandle.status, 'completed');
  assert.equal(tracker.active(), 0);

  // Destroying target during onUpdate at completion suppresses onComplete.
  const fragile = world.create();
  let completed = 0;
  const fragileHandle = clock.tween({
    from: 0,
    to: 1,
    duration: 0.1,
    target: fragile,
    onUpdate() {
      world.destroy(fragile);
    },
    onComplete() {
      completed++;
    },
  });
  clock.advance(0.1);
  assert.equal(fragileHandle.status, 'cancelled');
  assert.equal(completed, 0);
  assert.equal(tracker.active(), 0);

  // Disposing world directly without firing onDestroy still cancels on advance and detaches listener.
  const expiring = world.create();
  let expiringCalls = 0;
  const expiringHandle = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    target: expiring,
    onUpdate: () => expiringCalls++,
    onComplete: () => expiringCalls++,
  });
  world.dispose();
  clock.advance(1);
  assert.equal(expiringHandle.status, 'cancelled');
  assert.equal(expiringCalls, 0);
  assert.equal(tracker.active(), 0);

  scope.dispose();
  otherWorld.dispose();
});

test('E8: CancellationSignal auto-cancels and releases both signal and entity listeners on every terminal path', () => {
  const scope = new Scope();
  const world = new World();
  const worldTracker = trackWorldDestroy(world);
  const clock = createGameClock({ scope, world, source: 'signal-test' });
  const entity = world.create();

  // Pre-aborted signal returns cancelled immediately without subscribing.
  const preAborted = new Cancellation();
  preAborted.cancel(new Error('already aborted'));
  const preTracker = trackSignal(preAborted);
  let called = 0;
  const preHandle = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    target: entity,
    signal: preTracker.signal,
    onUpdate: () => called++,
  });
  assert.equal(preHandle.status, 'cancelled');
  assert.equal(preTracker.subscriptions(), 0);
  assert.equal(worldTracker.subscriptions(), 0);

  // Cancel via signal detaches both signal and world listeners.
  const abortBySignal = new Cancellation();
  const s1 = trackSignal(abortBySignal);
  const h1 = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    target: entity,
    signal: s1.signal,
    onUpdate: () => called++,
  });
  assert.equal(s1.active(), 1);
  assert.equal(worldTracker.active(), 1);
  abortBySignal.cancel();
  assert.equal(h1.status, 'cancelled');
  assert.equal(s1.active(), 0);
  assert.equal(worldTracker.active(), 0);

  // Cancel via entity destroy detaches signal listener.
  const c2 = new Cancellation();
  const s2 = trackSignal(c2);
  const h2 = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    target: entity,
    signal: s2.signal,
    onUpdate: () => called++,
  });
  world.destroy(entity);
  assert.equal(h2.status, 'cancelled');
  assert.equal(s2.active(), 0);
  assert.equal(worldTracker.active(), 0);

  // Normal completion detaches signal listener.
  const c3 = new Cancellation();
  const s3 = trackSignal(c3);
  const h3 = clock.tween({
    from: 0,
    to: 1,
    duration: 0.1,
    signal: s3.signal,
    onUpdate() {},
  });
  clock.advance(0.1);
  assert.equal(h3.status, 'completed');
  assert.equal(s3.active(), 0);

  // Dispose detaches remaining signal and world listeners.
  const e4 = world.create();
  const c4 = new Cancellation();
  const s4 = trackSignal(c4);
  const h4 = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    target: e4,
    signal: s4.signal,
    onUpdate: () => called++,
  });
  scope.dispose();
  assert.equal(h4.status, 'cancelled');
  assert.equal(s4.active(), 0);
  assert.equal(worldTracker.active(), 0);
  assert.equal(called, 0);
  world.dispose();
});

test('H3: report-and-continue isolates sync and async timer/tween failures without breaking batch or Engine', async () => {
  const scope = new Scope();
  const reported: Array<GameClockError | TweenError> = [];
  const defaultClock = createGameClock({ scope });
  assert.equal(defaultClock.taskErrorPolicy, 'strict');

  const clock = createGameClock({
    scope,
    source: 'isolated',
    taskErrorPolicy: 'report-and-continue',
    onTaskError(error) {
      reported.push(error);
    },
  });
  assert.equal(clock.taskErrorPolicy, 'report-and-continue');

  const okEvents: string[] = [];
  let secondTweenValue = -1;
  const badOnce = clock.after(0.1, () => {
    throw new Error('bad timer');
  });
  const badRepeat = clock.every(0.1, () => {
    throw new Error('bad repeat');
  });
  const badAsyncTimer = clock.after(0.1, () => Promise.reject(new Error('async timer')) as never);
  const goodTimer = clock.after(0.1, () => okEvents.push('timer-ok'));

  const badTween = clock.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate() {
      throw new Error('bad tween update');
    },
  });
  const badCompleteTween = clock.tween({
    from: 0,
    to: 1,
    duration: 0.1,
    onUpdate() {},
    onComplete() {
      throw new Error('bad tween complete');
    },
  });
  const badAsyncTween = clock.tween({
    from: 0,
    to: 1,
    duration: 1,
    onUpdate: () => Promise.reject(new Error('async tween')) as never,
  });
  clock.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate(value) {
      secondTweenValue = value;
      okEvents.push('tween-ok');
    },
  });

  clock.advance(0.1);
  await Promise.resolve();
  assert.equal(badOnce.status, 'failed');
  assert.equal(badRepeat.status, 'failed');
  assert.equal(badAsyncTimer.status, 'failed');
  assert.equal(goodTimer.status, 'completed');
  assert.equal(badTween.status, 'failed');
  assert.equal(badCompleteTween.status, 'failed');
  assert.equal(badAsyncTween.status, 'failed');
  assert.deepEqual(okEvents, ['timer-ok', 'tween-ok']);
  assert.ok(Math.abs(secondTweenValue - 10) < 1e-9, `expected 10, got ${secondTweenValue}`);
  assert.equal(reported.length, 6);
  assert.ok(reported[0] instanceof GameClockError && reported[0].operation === 'after.callback');
  assert.ok(reported[1] instanceof GameClockError && reported[1].operation === 'every.callback');
  assert.ok(reported[2] instanceof GameClockError && reported[2].operation === 'after.callback');
  assert.ok(reported[3] instanceof TweenError && reported[3].operation === 'update');
  assert.ok(reported[4] instanceof TweenError && reported[4].operation === 'complete');
  assert.ok(reported[5] instanceof TweenError && reported[5].operation === 'update');

  // Next step does not re-run failed repeat timer and advances healthy tween smoothly.
  clock.advance(0.1);
  assert.equal(reported.length, 6);
  assert.ok(Math.abs(secondTweenValue - 20) < 1e-9, `expected 20, got ${secondTweenValue}`);

  // Throwing inside onTaskError itself does not interrupt remaining tasks.
  const noisyClock = createGameClock({
    scope,
    taskErrorPolicy: 'report-and-continue',
    onTaskError() {
      throw new Error('reporter failed');
    },
  });
  let survived = false;
  noisyClock.tween({
    from: 0,
    to: 1,
    duration: 1,
    onUpdate() {
      throw new Error('task failed');
    },
  });
  noisyClock.tween({
    from: 0,
    to: 1,
    duration: 1,
    onUpdate() {
      survived = true;
    },
  });
  noisyClock.advance(0.1);
  assert.equal(survived, true);
  scope.dispose();
});

test('H3: GameScene defaults to report-and-continue with bound world, and allows opting back into strict', async () => {
  const engine = new Engine({ tickRate: 60 });
  const manager = new SceneManager(engine);
  const errors: Array<{ error: GameClockError | TweenError; world: World }> = [];
  let survivorTicks = 0;
  let boundCalls = 0;

  const isolatedScene = defineGameScene({
    id: 'isolated-scene',
    onTaskError(error, context) {
      errors.push({ error, world: context.world });
    },
    setup(context) {
      assert.equal(context.clock.taskErrorPolicy, 'report-and-continue');
      const target = context.create();
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        onUpdate() {
          throw new Error('visual glitch');
        },
      });
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        target,
        onUpdate() {
          boundCalls++;
        },
      });
      context.clock.every(1 / 60, () => {
        survivorTicks++;
      });
      context.world.destroy(target);
    },
  });

  await manager.switchTo(adapt(isolatedScene));
  engine.start();
  assert.doesNotThrow(() => engine.advance(1 / 60));
  assert.equal(engine.status, 'running');
  assert.equal(survivorTicks, 1);
  assert.equal(boundCalls, 0);
  assert.equal(errors.length, 1);
  assert.ok(errors[0]!.error instanceof TweenError);
  assert.equal(errors[0]!.error.source, 'isolated-scene');
  assert.equal(errors[0]!.world, engine.world);

  const strictScene = defineGameScene({
    id: 'strict-scene',
    taskErrorPolicy: 'strict',
    setup(context) {
      assert.equal(context.clock.taskErrorPolicy, 'strict');
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        onUpdate() {
          throw new Error('fatal glitch');
        },
      });
    },
  });
  await manager.switchTo(adapt(strictScene));
  assert.throws(
    () => engine.advance(1 / 60),
    (error: unknown) =>
      error instanceof SystemError &&
      error.cause instanceof TweenError &&
      error.cause.source === 'strict-scene',
  );
  assert.equal(engine.status, 'stopped');
  engine.dispose();
});
