import type { CancellationSignal } from '@xiaobaibaifqy/jingchuanchu-core';
import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';

export type TaskErrorPolicy = 'strict' | 'report-and-continue';
export type TweenEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
export type TweenValue = number | Readonly<Record<string, number>>;
export type TweenOutput<T extends TweenValue> = T extends number
  ? number
  : { readonly [K in keyof T]: number };
export type TweenStatus = 'pending' | 'completed' | 'cancelled' | 'failed';
export interface TweenHandle {
  readonly status: TweenStatus;
  cancel(): void;
}
export interface TweenOptions<T extends TweenValue> {
  readonly from: T;
  readonly to: TweenOutput<NoInfer<T>>;
  readonly duration: number;
  readonly easing?: TweenEasing;
  readonly target?: Entity;
  readonly signal?: CancellationSignal;
  readonly onUpdate: (value: TweenOutput<NoInfer<T>>) => void;
  readonly onComplete?: () => void;
}
export interface TweenQueueOptions {
  readonly world?: World;
  readonly taskErrorPolicy?: TaskErrorPolicy;
  readonly onError?: (error: TweenError) => void;
}
export class TweenError extends Error {
  readonly module = 'game-feedback';
  constructor(
    readonly source: string,
    readonly operation: string,
    readonly taskId: number | null,
    cause: unknown,
  ) {
    super(
      `Tween ${source}${taskId === null ? '' : ` task ${taskId}`}: ${operation} failed${cause instanceof Error ? ': ' + cause.message : ''}`,
      { cause },
    );
    this.name = 'TweenError';
  }
}
interface Task {
  readonly id: number;
  readonly from: TweenValue;
  readonly to: TweenValue;
  readonly duration: number;
  readonly easing: TweenEasing;
  readonly update: (value: TweenValue) => void;
  readonly complete: (() => void) | undefined;
  readonly target: Entity | undefined;
  offSignal: (() => void) | undefined;
  elapsed: number;
  status: TweenStatus;
}
const easings = {
  linear: (t: number) => t,
  'ease-in': (t: number) => t * t,
  'ease-out': (t: number) => t * (2 - t),
  'ease-in-out': (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
} satisfies Record<TweenEasing, (t: number) => number>;
const CANCELLED_HANDLE: TweenHandle = Object.freeze({
  status: 'cancelled' as const,
  cancel() {},
});
function sameEntity(a: Entity, b: Entity): boolean {
  return a.worldId === b.worldId && a.index === b.index && a.generation === b.generation;
}
function isEntityHandle(value: unknown): value is Entity {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as Entity).worldId === 'symbol' &&
    typeof (value as Entity).index === 'number' &&
    typeof (value as Entity).generation === 'number'
  );
}
function isCancellationSignal(value: unknown): value is CancellationSignal {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as CancellationSignal).aborted === 'boolean' &&
    typeof (value as CancellationSignal).subscribe === 'function'
  );
}
function isValidTaskErrorPolicy(value: unknown): value is TaskErrorPolicy {
  return value === 'strict' || value === 'report-and-continue';
}
function copy(value: TweenValue): TweenValue {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Endpoints must be finite');
    return value;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error('Endpoint must be a number or plain numeric record');
  if (
    !Object.keys(value).length ||
    !Object.values(value).every((v) => typeof v === 'number' && Number.isFinite(v))
  )
    throw new Error('Endpoint record must have finite numeric fields');
  return Object.freeze({ ...value });
}
function interpolate(task: Task, progress: number): TweenValue {
  const amount = easings[task.easing](progress);
  const lerp = (from: number, to: number) =>
    progress >= 1 ? to : (1 - amount) * from + amount * to;
  if (typeof task.from === 'number') return lerp(task.from, task.to as number);
  const target = task.to as Readonly<Record<string, number>>;
  return Object.freeze(
    Object.fromEntries(
      Object.entries(task.from).map(([key, value]) => [key, lerp(value, target[key]!)]),
    ),
  );
}
function invoke(callback: () => void): void {
  const value: unknown = callback();
  if (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  ) {
    void Promise.resolve(value).catch(() => {});
    throw new Error('Tween callbacks must be synchronous');
  }
}

/** Internal queue; the clock captures this batch before dispatching any timer callback. */
export class TweenQueue {
  private readonly tasks = new Map<number, Task>();
  private readonly targets = new Map<number, Set<Task>>();
  private readonly world: World | undefined;
  private readonly taskErrorPolicy: TaskErrorPolicy;
  private readonly onError: ((error: TweenError) => void) | undefined;
  private offWorld: (() => void) | undefined;
  private closed = false;
  private nextId = 0;
  constructor(
    private readonly source: string,
    options: TweenQueueOptions = {},
  ) {
    const policy = options.taskErrorPolicy ?? 'strict';
    if (!isValidTaskErrorPolicy(policy)) {
      throw this.fail('create', new Error('Invalid task error policy'));
    }
    if (options.onError !== undefined && typeof options.onError !== 'function') {
      throw this.fail('create', new Error('Task error handler must be a function'));
    }
    this.world = options.world;
    this.taskErrorPolicy = policy;
    this.onError = options.onError;
  }
  private fail(operation: string, cause: unknown, taskId: number | null = null): TweenError {
    return new TweenError(this.source, operation, taskId, cause);
  }
  private reportError(error: TweenError): void {
    if (!this.onError) return;
    try {
      this.onError(error);
    } catch {
      // 隔离错误报告回调异常，避免日志/上报失败反向中断同批表现任务或停机。
    }
  }
  private attachTarget(task: Task, target: Entity): void {
    let bucket = this.targets.get(target.index);
    if (!bucket) {
      bucket = new Set();
      this.targets.set(target.index, bucket);
    }
    bucket.add(task);
    // 整个队列共享单个销毁监听，避免大量受绑缓动在 World 上反复注册回调。
    if (!this.offWorld && this.world) {
      this.offWorld = this.world.onDestroy((destroyed) => {
        const bound = this.targets.get(destroyed.index);
        if (!bound) return;
        for (const item of [...bound]) {
          if (item.target && sameEntity(item.target, destroyed)) {
            this.cancel(item);
          }
        }
      });
    }
  }
  private release(task: Task): void {
    this.tasks.delete(task.id);
    if (task.offSignal) {
      const off = task.offSignal;
      task.offSignal = undefined;
      off();
    }
    if (task.target) {
      const bucket = this.targets.get(task.target.index);
      if (bucket) {
        bucket.delete(task);
        if (bucket.size === 0) this.targets.delete(task.target.index);
      }
      if (this.targets.size === 0 && this.offWorld) {
        const off = this.offWorld;
        this.offWorld = undefined;
        off();
      }
    }
  }
  private cancel(task: Task): void {
    if (task.status !== 'pending') return;
    task.status = 'cancelled';
    this.release(task);
  }
  tween<T extends TweenValue>(options: TweenOptions<T>): TweenHandle {
    if (this.closed) throw this.fail('create', new Error('Clock is disposed'));
    let from: TweenValue, to: TweenValue;
    try {
      from = copy(options.from);
      to = copy(options.to);
      if (
        typeof from !== typeof to ||
        (typeof from !== 'number' &&
          (Object.keys(from).length !== Object.keys(to).length ||
            !Object.keys(from).every((key) =>
              Object.hasOwn(to as Readonly<Record<string, number>>, key),
            )))
      )
        throw new Error('Endpoint kinds and field names must match');
      if (!Number.isFinite(options.duration) || options.duration <= 0)
        throw new Error('Duration must be positive and finite');
      if (!Object.hasOwn(easings, options.easing ?? 'linear')) throw new Error('Unknown easing');
      if (
        typeof options.onUpdate !== 'function' ||
        (options.onComplete !== undefined && typeof options.onComplete !== 'function')
      )
        throw new Error('Synchronous callbacks are required');
      if (options.target !== undefined) {
        if (!this.world) throw new Error('Tween target requires a World bound to the clock');
        if (!isEntityHandle(options.target)) throw new Error('Invalid tween target entity');
      }
      if (options.signal !== undefined && !isCancellationSignal(options.signal)) {
        throw new Error('Invalid cancellation signal');
      }
    } catch (error) {
      throw this.fail('create', error);
    }
    const target = options.target;
    const signal = options.signal;
    if (signal?.aborted) return CANCELLED_HANDLE;
    if (target !== undefined && !this.world!.isAlive(target)) return CANCELLED_HANDLE;
    const task: Task = {
      id: ++this.nextId,
      from,
      to,
      duration: options.duration,
      easing: options.easing ?? 'linear',
      update: options.onUpdate as (value: TweenValue) => void,
      complete: options.onComplete,
      target,
      offSignal: undefined,
      elapsed: 0,
      status: 'pending',
    };
    this.tasks.set(task.id, task);
    if (target !== undefined) {
      this.attachTarget(task, target);
    }
    if (signal !== undefined) {
      const off = signal.subscribe(() => {
        this.cancel(task);
      });
      if (task.status === 'pending') {
        task.offSignal = off;
      } else {
        off();
      }
    }
    return Object.freeze({
      get status() {
        return task.status;
      },
      cancel: () => this.cancel(task),
    });
  }
  capture(delta: number, active: () => boolean): () => void {
    const batch = [...this.tasks.values()];
    return () => {
      for (const task of batch) {
        if (this.closed || !active()) break;
        if (task.status !== 'pending') continue;
        if (task.target && (!this.world || !this.world.isAlive(task.target))) {
          this.cancel(task);
          continue;
        }
        const nextElapsed = Math.min(task.duration, task.elapsed + delta);
        const progress =
          task.duration - nextElapsed <= Number.EPSILON * 8 * task.duration
            ? 1
            : nextElapsed / task.duration;
        let operation = 'update';
        try {
          invoke(() => task.update(interpolate(task, progress)));
          if (task.status !== 'pending' || this.closed) continue;
          if (task.target && (!this.world || !this.world.isAlive(task.target))) {
            this.cancel(task);
            continue;
          }
          // 回调正常结束后再提交进度与完成状态，避免单任务异常时其余任务丢步或提前消耗时间。
          task.elapsed = nextElapsed;
          if (progress >= 1) {
            task.status = 'completed';
            this.release(task);
            operation = 'complete';
            if (task.complete) invoke(task.complete);
          }
        } catch (error) {
          task.status = 'failed';
          this.release(task);
          const failure = this.fail(operation, error, task.id);
          if (this.taskErrorPolicy === 'report-and-continue') {
            this.reportError(failure);
            continue;
          }
          throw failure;
        }
      }
    };
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const task of [...this.tasks.values()]) this.cancel(task);
    if (this.offWorld) {
      const off = this.offWorld;
      this.offWorld = undefined;
      off();
    }
    this.targets.clear();
  }
}
