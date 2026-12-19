import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Engine } from '@xiaobaibaifqy/jingchuanchu-core';
import { Sprite2D, type SpriteFrame } from '../packages/renderer-2d/features.js';
import {
  SpriteAnimator2D,
  createSpriteAnimator,
  playAnimation,
  getCurrentAnimationFrame,
  stepSpriteAnimations,
  spriteAnimationModule,
  type AnimationClip,
  type AnimationStepEvent,
  type AnimationCompleteEvent,
} from '../packages/renderer-2d/animation.js';

const MOCK_IMAGE = {} as CanvasImageSource;

function makeFrames(count: number, size = 16): SpriteFrame[] {
  return Array.from({ length: count }, (_, i) => ({
    x: i * size,
    y: 0,
    width: size,
    height: size,
  }));
}

function spawnAnimatedEntity(
  world: World,
  clips: Readonly<Record<string, AnimationClip>>,
  initialState: string,
  options?: { speed?: number; paused?: boolean },
) {
  const entity = world.create();
  world.set(entity, Sprite2D, {
    image: MOCK_IMAGE,
    width: 16,
    height: 16,
  });
  const animator = createSpriteAnimator(clips, initialState, options);
  world.set(entity, SpriteAnimator2D, animator);
  return { entity, animator };
}

test('createSpriteAnimator validates state and frames, and getCurrentAnimationFrame returns active frame', () => {
  const frames = makeFrames(2);
  assert.throws(() => createSpriteAnimator({ idle: { frames, fps: 10 } }, 'missing'));
  assert.throws(() => createSpriteAnimator({ empty: { frames: [], fps: 10 } }, 'empty'));

  const animator = createSpriteAnimator({ idle: { frames, fps: 10 } }, 'idle');
  assert.deepEqual(getCurrentAnimationFrame(animator), frames[0]);
});

test('looping animation cycles frames and guards dt <= 0 or non-finite', () => {
  const world = new World();
  const frames = makeFrames(3);
  const { entity, animator } = spawnAnimatedEntity(world, { run: { frames, fps: 10 } }, 'run');

  // dt === 0 syncs initial frame without advancing
  stepSpriteAnimations(world, 0);
  assert.equal(animator.frameIndex, 0);
  assert.deepEqual(world.require(entity, Sprite2D).frame, frames[0]);

  // negative / NaN dt is safely ignored
  stepSpriteAnimations(world, -0.5);
  stepSpriteAnimations(world, Number.NaN);
  assert.equal(animator.frameIndex, 0);

  stepSpriteAnimations(world, 0.1);
  assert.equal(animator.frameIndex, 1);
  assert.deepEqual(world.require(entity, Sprite2D).frame, frames[1]);

  stepSpriteAnimations(world, 0.1);
  assert.equal(animator.frameIndex, 2);
  assert.deepEqual(world.require(entity, Sprite2D).frame, frames[2]);

  // wraps back to frame 0
  stepSpriteAnimations(world, 0.1);
  assert.equal(animator.frameIndex, 0);
  assert.deepEqual(world.require(entity, Sprite2D).frame, frames[0]);
  assert.equal(animator.finished, false);
});

test('non-looping animation clamps to last frame, sets finished, and fires onComplete once', () => {
  const world = new World();
  const frames = makeFrames(3);
  const { entity, animator } = spawnAnimatedEntity(
    world,
    { attack: { frames, fps: 10, loop: false } },
    'attack',
  );

  const completions: AnimationCompleteEvent[] = [];
  const callbacks = {
    onComplete(event: AnimationCompleteEvent) {
      completions.push(event);
    },
  };

  stepSpriteAnimations(world, 0.2, callbacks);
  assert.equal(animator.frameIndex, 2);
  assert.equal(animator.finished, false);
  assert.equal(completions.length, 0);

  stepSpriteAnimations(world, 0.1, callbacks);
  assert.equal(animator.frameIndex, 2);
  assert.equal(animator.finished, true);
  assert.deepEqual(world.require(entity, Sprite2D).frame, frames[2]);
  assert.equal(completions.length, 1);
  assert.deepEqual(completions[0], { entity, state: 'attack' });

  // subsequent steps must not fire onComplete again
  stepSpriteAnimations(world, 0.5, callbacks);
  assert.equal(animator.frameIndex, 2);
  assert.equal(completions.length, 1);
});

test('playAnimation preserves progress on same state unless reset is true, and resets on state change', () => {
  const world = new World();
  const idleFrames = makeFrames(3, 16);
  const runFrames = makeFrames(4, 32);
  const { entity, animator } = spawnAnimatedEntity(
    world,
    {
      idle: { frames: idleFrames, fps: 10, loop: false },
      run: { frames: runFrames, fps: 10 },
    },
    'idle',
  );

  stepSpriteAnimations(world, 0.15);
  assert.equal(animator.frameIndex, 1);
  assert.ok(animator.elapsed > 0.04);

  // same state without reset preserves progress
  playAnimation(animator, 'idle');
  assert.equal(animator.frameIndex, 1);
  assert.ok(animator.elapsed > 0.04);

  // same state with reset restarts from frame 0
  playAnimation(animator, 'idle', { reset: true, speed: 2 });
  assert.equal(animator.frameIndex, 0);
  assert.equal(animator.elapsed, 0);
  assert.equal(animator.finished, false);
  assert.equal(animator.speed, 2);

  // switching to another state resets progress and syncs on next step
  stepSpriteAnimations(world, 0.1);
  playAnimation(animator, 'run');
  assert.equal(animator.state, 'run');
  assert.equal(animator.frameIndex, 0);
  assert.equal(animator.elapsed, 0);
  stepSpriteAnimations(world, 0);
  assert.deepEqual(world.require(entity, Sprite2D).frame, runFrames[0]);

  assert.throws(() => playAnimation(animator, 'unknown'));
});

test('keyframe events fire in exact chronological order including multi-frame jumps in a single dt', () => {
  const world = new World();
  const frames = makeFrames(4);
  const { entity, animator } = spawnAnimatedEntity(
    world,
    {
      combo: {
        frames,
        fps: 10,
        loop: true,
        events: {
          0: 'loop_start',
          1: 'swing_1',
          3: 'hit_heavy',
        },
      },
    },
    'combo',
  );

  const fired: AnimationStepEvent[] = [];
  // 0.55s at 10fps crosses frames: 1 -> 2 -> 3 -> 0 (wrap) -> 1
  stepSpriteAnimations(world, 0.55, {
    onEvent(ev) {
      fired.push(ev);
    },
  });

  assert.equal(animator.frameIndex, 1);
  assert.deepEqual(
    fired.map((e) => ({ state: e.state, frameIndex: e.frameIndex, event: e.event })),
    [
      { state: 'combo', frameIndex: 1, event: 'swing_1' },
      { state: 'combo', frameIndex: 3, event: 'hit_heavy' },
      { state: 'combo', frameIndex: 0, event: 'loop_start' },
      { state: 'combo', frameIndex: 1, event: 'swing_1' },
    ],
  );
  assert.equal(fired[0]?.entity, entity);
});

test('per-frame frameDurations, speed multiplier, and pause/zero-speed work accurately', () => {
  const world = new World();
  const frames = makeFrames(3);
  const { animator } = spawnAnimatedEntity(
    world,
    {
      heavy: {
        frames,
        fps: 10,
        frameDurations: [0.2, 0.05, 0.15],
        loop: true,
      },
    },
    'heavy',
    { speed: 2 },
  );

  // effective dt = 0.1 * 2 = 0.2 -> finishes frame 0 (0.2s), now at frame 1
  stepSpriteAnimations(world, 0.1);
  assert.equal(animator.frameIndex, 1);

  // effective dt = 0.025 * 2 = 0.05 -> finishes frame 1 (0.05s), now at frame 2
  stepSpriteAnimations(world, 0.025);
  assert.equal(animator.frameIndex, 2);

  // paused skips advancing
  animator.paused = true;
  stepSpriteAnimations(world, 1.0);
  assert.equal(animator.frameIndex, 2);

  // speed <= 0 skips advancing
  animator.paused = false;
  animator.speed = 0;
  stepSpriteAnimations(world, 1.0);
  assert.equal(animator.frameIndex, 2);

  // restore speed = 1 and advance 0.15s to wrap to frame 0
  animator.speed = 1;
  stepSpriteAnimations(world, 0.15);
  assert.equal(animator.frameIndex, 0);
});

test('spriteAnimationModule integrates with Engine and respects system order', () => {
  const engine = new Engine({ tickRate: 10 });
  const frames = makeFrames(3);
  const events: string[] = [];
  const completions: string[] = [];

  engine.install([
    spriteAnimationModule({
      onEvent: (ev) => events.push(`${ev.state}:${ev.frameIndex}:${ev.event}`),
      onComplete: (ev) => completions.push(ev.state),
    }),
  ]);

  const systems = engine.getSystems();
  const animSystem = systems.find((s) => s.id === 'sprite-animation-2d:step');
  assert.ok(animSystem);
  assert.equal(animSystem.order, 40);

  const { entity, animator } = spawnAnimatedEntity(
    engine.world,
    {
      cast: {
        frames,
        fps: 10,
        loop: false,
        events: { 1: 'charge', 2: 'release' },
      },
    },
    'cast',
  );

  engine.start();
  // 3 fixed ticks at 10Hz = 0.3s total
  engine.advance(0.3);

  assert.equal(animator.frameIndex, 2);
  assert.equal(animator.finished, true);
  assert.deepEqual(engine.world.require(entity, Sprite2D).frame, frames[2]);
  assert.deepEqual(events, ['cast:1:charge', 'cast:2:release']);
  assert.deepEqual(completions, ['cast']);

  engine.stop();
});

test('ultra-short looping frame durations advance exactly once per frame duration and reject invalid configs', () => {
  const frames = makeFrames(1);
  assert.throws(() => createSpriteAnimator({ badFps: { frames, fps: 0 } }, 'badFps'), /Invalid animation fps/);
  assert.throws(() => createSpriteAnimator({ negFps: { frames, fps: -10 } }, 'negFps'), /Invalid animation fps/);
  assert.throws(
    () => createSpriteAnimator({ badDur: { frames, fps: 10, frameDurations: [0] } }, 'badDur'),
    /Invalid animation frame duration/,
  );
  assert.throws(
    () => createSpriteAnimator({ nanDur: { frames, fps: 10, frameDurations: [Number.NaN] } }, 'nanDur'),
    /Invalid animation frame duration/,
  );

  const world = new World();
  const { animator } = spawnAnimatedEntity(
    world,
    {
      pulse: {
        frames,
        fps: 10,
        frameDurations: [1e-10],
        loop: true,
        events: { 0: 'tick' },
      },
    },
    'pulse',
  );

  let ticks = 0;
  const callbacks = {
    onEvent() {
      ticks++;
      if (ticks > 5) animator.paused = true;
    },
  };

  // dt === 0 never advances
  stepSpriteAnimations(world, 0, callbacks);
  assert.equal(ticks, 0);

  // dt === frameDuration advances exactly once and exits when elapsed reaches 0
  stepSpriteAnimations(world, 1e-10, callbacks);
  assert.equal(ticks, 1);
  assert.equal(animator.elapsed, 0);
  assert.equal(animator.paused, undefined);

  // Non-finite scaled delta or zero-progress step throws cleanly instead of hanging
  animator.speed = 10;
  assert.throws(() => stepSpriteAnimations(world, 1e308, callbacks), /finite/);
  animator.speed = 1;
  assert.throws(() => stepSpriteAnimations(world, 1e7, callbacks), /cannot make progress/);
});
