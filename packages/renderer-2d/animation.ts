import { component, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { EngineModule } from '@xiaobaibaifqy/jingchuanchu-core';
import { Sprite2D, type SpriteFrame } from './features.js';

const FRAME_EPSILON = 1e-10;

export interface AnimationClip {
  readonly frames: readonly SpriteFrame[];
  readonly fps: number;
  readonly loop?: boolean;
  readonly frameDurations?: readonly number[];
  readonly events?: Readonly<Record<number, string>>;
}

export interface SpriteAnimator {
  clips: Readonly<Record<string, AnimationClip>>;
  state: string;
  frameIndex: number;
  elapsed: number;
  speed?: number;
  paused?: boolean;
  finished?: boolean;
}

export const SpriteAnimator2D = component<SpriteAnimator>('SpriteAnimator2D');

export interface AnimationStepEvent {
  readonly entity: Entity;
  readonly state: string;
  readonly frameIndex: number;
  readonly event: string;
}

export interface AnimationCompleteEvent {
  readonly entity: Entity;
  readonly state: string;
}

export interface AnimationCallbacks {
  onEvent?(event: AnimationStepEvent): void;
  onComplete?(event: AnimationCompleteEvent): void;
}

export interface CreateSpriteAnimatorOptions {
  speed?: number;
  paused?: boolean;
}

export interface PlayAnimationOptions {
  reset?: boolean;
  speed?: number;
}

export interface SpriteAnimationModuleOptions extends AnimationCallbacks {
  order?: number;
}

function validateClip(clip: AnimationClip, state: string): void {
  if (!Number.isFinite(clip.fps) || clip.fps <= 0 || !Number.isFinite(1 / clip.fps) || 1 / clip.fps <= 0) {
    throw new Error(`Invalid animation fps in clip '${state}': ${String(clip.fps)}`);
  }
  if (clip.frameDurations !== undefined) {
    for (let i = 0; i < clip.frameDurations.length; i++) {
      const duration = clip.frameDurations[i];
      if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) {
        throw new Error(
          `Invalid animation frame duration at frame ${i} in clip '${state}': ${String(duration)}`,
        );
      }
    }
  }
}

function getClipOrThrow(
  clips: Readonly<Record<string, AnimationClip>>,
  state: string,
): AnimationClip {
  if (!Object.prototype.hasOwnProperty.call(clips, state)) {
    throw new Error(`Animation state not found: ${state}`);
  }
  const clip = clips[state];
  if (!clip || clip.frames.length === 0) {
    throw new Error(`Animation clip has no frames: ${state}`);
  }
  validateClip(clip, state);
  return clip;
}

function getFrameDuration(clip: AnimationClip, frameIndex: number, state: string): number {
  const customDuration = clip.frameDurations?.[frameIndex];
  if (customDuration !== undefined) {
    if (!Number.isFinite(customDuration) || customDuration <= 0) {
      throw new Error(
        `Invalid animation frame duration at frame ${frameIndex} in clip '${state}': ${String(customDuration)}`,
      );
    }
    return customDuration;
  }
  if (!Number.isFinite(clip.fps) || clip.fps <= 0) {
    throw new Error(`Invalid animation fps in clip '${state}': ${String(clip.fps)}`);
  }
  const duration = 1 / clip.fps;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Invalid animation fps in clip '${state}': ${String(clip.fps)}`);
  }
  return duration;
}

export function createSpriteAnimator(
  clips: Readonly<Record<string, AnimationClip>>,
  initialState: string,
  options?: CreateSpriteAnimatorOptions,
): SpriteAnimator {
  getClipOrThrow(clips, initialState);
  const animator: SpriteAnimator = {
    clips,
    state: initialState,
    frameIndex: 0,
    elapsed: 0,
    finished: false,
  };
  if (options?.speed !== undefined) animator.speed = options.speed;
  if (options?.paused !== undefined) animator.paused = options.paused;
  return animator;
}

export function playAnimation(
  animator: SpriteAnimator,
  state: string,
  options?: PlayAnimationOptions,
): void {
  getClipOrThrow(animator.clips, state);
  if (options?.speed !== undefined) animator.speed = options.speed;
  if (animator.state === state && !options?.reset) return;
  animator.state = state;
  animator.frameIndex = 0;
  animator.elapsed = 0;
  animator.finished = false;
}

export function getCurrentAnimationFrame(animator: SpriteAnimator): SpriteFrame | undefined {
  if (!Object.prototype.hasOwnProperty.call(animator.clips, animator.state)) return undefined;
  const clip = animator.clips[animator.state];
  if (!clip || clip.frames.length === 0) return undefined;
  return clip.frames[animator.frameIndex];
}

function shouldStopAdvancing(animator: SpriteAnimator, expectedState: string): boolean {
  return animator.state !== expectedState || animator.paused === true || animator.finished === true;
}

export function stepSpriteAnimations(
  world: World,
  dt: number,
  callbacks?: AnimationCallbacks,
): void {
  if (!Number.isFinite(dt) || dt < 0) return;

  for (const entity of world.query(SpriteAnimator2D, Sprite2D)) {
    const animator = world.require(entity, SpriteAnimator2D);
    const sprite = world.require(entity, Sprite2D);

    if (!Object.prototype.hasOwnProperty.call(animator.clips, animator.state)) continue;
    const clip = animator.clips[animator.state];
    if (!clip || clip.frames.length === 0) continue;

    if (animator.frameIndex < 0) animator.frameIndex = 0;
    else if (animator.frameIndex >= clip.frames.length) {
      animator.frameIndex = clip.frames.length - 1;
    }

    const speed = animator.speed ?? 1;
    if (
      dt === 0 ||
      animator.paused === true ||
      animator.finished === true ||
      !Number.isFinite(speed) ||
      speed <= 0
    ) {
      sprite.frame = clip.frames[animator.frameIndex]!;
      continue;
    }

    const activeState = animator.state;
    const loop = clip.loop !== false;
    const frameCount = clip.frames.length;
    const scaledDt = dt * speed;
    if (!Number.isFinite(scaledDt) || scaledDt <= 0) {
      if (!Number.isFinite(scaledDt)) {
        throw new RangeError(`Scaled animation delta must be finite in clip '${activeState}'`);
      }
      sprite.frame = clip.frames[animator.frameIndex]!;
      continue;
    }
    if (!Number.isFinite(animator.elapsed) || animator.elapsed < 0) {
      throw new RangeError(
        `Invalid animation elapsed time in clip '${activeState}': ${String(animator.elapsed)}`,
      );
    }
    const nextTotalElapsed = animator.elapsed + scaledDt;
    if (!Number.isFinite(nextTotalElapsed)) {
      throw new RangeError(`Animation elapsed time overflowed in clip '${activeState}'`);
    }
    animator.elapsed = nextTotalElapsed;

    while (true) {
      const duration = getFrameDuration(clip, animator.frameIndex, activeState);
      // 容差必须严格小于当前帧时长，避免极短帧在 elapsed 归零后仍重复推进
      const epsilon = Math.min(FRAME_EPSILON, duration * 1e-6);
      if (animator.elapsed + epsilon < duration) break;
      const previousElapsed = animator.elapsed;
      const remainingElapsed = Math.max(0, previousElapsed - duration);
      if (!(remainingElapsed < previousElapsed)) {
        throw new RangeError(
          `Animation step cannot make progress in clip '${activeState}' (elapsed=${previousElapsed}, duration=${duration})`,
        );
      }
      animator.elapsed = remainingElapsed;

      const nextIndex = animator.frameIndex + 1;
      if (nextIndex < frameCount) {
        animator.frameIndex = nextIndex;
        const eventName = clip.events?.[animator.frameIndex];
        if (eventName !== undefined) {
          callbacks?.onEvent?.({
            entity,
            state: activeState,
            frameIndex: animator.frameIndex,
            event: eventName,
          });
          // 回调可能切换状态或暂停动画，立即停止当前 clip 的剩余推进
          if (shouldStopAdvancing(animator, activeState)) {
            break;
          }
        }
      } else if (loop) {
        animator.frameIndex = 0;
        const eventName = clip.events?.[0];
        if (eventName !== undefined) {
          callbacks?.onEvent?.({
            entity,
            state: activeState,
            frameIndex: 0,
            event: eventName,
          });
          if (shouldStopAdvancing(animator, activeState)) {
            break;
          }
        }
      } else {
        animator.frameIndex = frameCount - 1;
        animator.elapsed = 0;
        animator.finished = true;
        callbacks?.onComplete?.({
          entity,
          state: activeState,
        });
        break;
      }
    }

    const activeFrame = getCurrentAnimationFrame(animator);
    if (activeFrame !== undefined) {
      sprite.frame = activeFrame;
    }
  }
}

export function spriteAnimationModule(
  options: SpriteAnimationModuleOptions = {},
): EngineModule {
  return {
    id: 'sprite-animation-2d',
    setup(engine, scope) {
      engine.addSystem(
        {
          id: 'sprite-animation-2d:step',
          order: options.order ?? 40,
          update({ world, delta }) {
            stepSpriteAnimations(world, delta, options);
          },
        },
        scope,
      );
    },
  };
}
