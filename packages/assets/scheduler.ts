import type { CancellationSignal, Cleanup } from '@xiaobaibaifqy/jingchuanchu-core';

export type AssetLoadPriority = 'high' | 'normal' | 'low';

export interface AssetSchedulerOptions {
  /** 最大并发任务数，须为正安全整数，默认 4。 */
  readonly concurrency?: number;
  /** 防低优先级饥饿的提权间隔（毫秒）；设为 0 或 Infinity 可禁用老化，默认 2000。 */
  readonly agingMs?: number;
  /** 可选毫秒时钟源，便于确定性测试防饥饿逻辑；默认 Date.now。 */
  readonly now?: () => number;
}

export interface AssetScheduleOptions {
  readonly priority?: AssetLoadPriority;
  readonly signal?: CancellationSignal;
}

const PRIORITY_RANK: Record<AssetLoadPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
};
const MAX_PRIORITY_RANK = PRIORITY_RANK.high;
const PRIORITY_ORDER: readonly AssetLoadPriority[] = ['high', 'normal', 'low'];
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_AGING_MS = 2_000;

interface ScheduledJob {
  readonly key: string;
  readonly enqueuedAt: number;
  readonly sequence: number;
  priority: AssetLoadPriority;
  readonly signal: CancellationSignal | undefined;
  readonly run: (signal?: CancellationSignal) => PromiseLike<unknown>;
  started: boolean;
  cancelled: boolean;
  off: Cleanup | undefined;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

interface PriorityLane {
  items: ScheduledJob[];
  head: number;
}

function compareJobOrder(a: ScheduledJob, b: ScheduledJob): number {
  if (a.enqueuedAt !== b.enqueuedAt) return a.enqueuedAt - b.enqueuedAt;
  return a.sequence - b.sequence;
}

/** 通用三级优先级并发调度器，支持排队提权与防低优先级饥饿老化。 */
export class AssetScheduler {
  readonly concurrency: number;
  readonly agingMs: number;
  private readonly now: () => number;
  private readonly pending = new Map<string, ScheduledJob>();
  private readonly queues: Record<AssetLoadPriority, PriorityLane> = {
    high: { items: [], head: 0 },
    normal: { items: [], head: 0 },
    low: { items: [], head: 0 },
  };
  private nextSequence = 0;
  private active = 0;
  private closed = false;

  constructor(options: AssetSchedulerOptions = {}) {
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1)
      throw new Error('Asset concurrency must be a positive integer');
    const agingMs = options.agingMs ?? DEFAULT_AGING_MS;
    if (agingMs !== Number.POSITIVE_INFINITY && (!Number.isFinite(agingMs) || agingMs < 0))
      throw new Error('Asset scheduler agingMs must be a nonnegative finite number or Infinity');
    const now = options.now ?? (() => Date.now());
    if (typeof now !== 'function') throw new Error('Asset scheduler clock must be a function');
    this.concurrency = concurrency;
    this.agingMs = agingMs;
    this.now = now;
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  has(key: string): boolean {
    return this.pending.has(key);
  }

  enqueue<T>(
    key: string,
    run: (signal?: CancellationSignal) => PromiseLike<T>,
    options: AssetScheduleOptions = {},
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Asset scheduler is disposed'));
    if (typeof run !== 'function')
      return Promise.reject(new Error('Asset scheduler task must be a function'));
    if (this.pending.has(key))
      return Promise.reject(new Error(`Asset scheduler key is already queued: ${key}`));
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Asset load cancelled'));

    const priority = options.priority ?? 'normal';
    const agingEnabled = this.agingMs > 0 && Number.isFinite(this.agingMs);
    return new Promise<T>((resolve, reject) => {
      const job: ScheduledJob = {
        key,
        enqueuedAt: agingEnabled ? this.now() : 0,
        sequence: ++this.nextSequence,
        priority,
        signal,
        run,
        started: false,
        cancelled: false,
        off: undefined,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      this.pending.set(key, job);
      if (signal) {
        job.off = signal.subscribe(() => {
          if (job.started || job.cancelled) return;
          job.cancelled = true;
          job.off?.();
          job.off = undefined;
          if (this.pending.get(key) === job) this.pending.delete(key);
          reject(signal.reason ?? new Error('Asset load cancelled'));
        });
      }
      if (!job.cancelled) {
        this.queues[job.priority].items.push(job);
        this.drain();
      }
    });
  }

  /** 将尚在队列中的任务提升到更高优先级；已启动、已取消或非更高优先级时返回 false。 */
  promote(key: string, priority: AssetLoadPriority): boolean {
    const job = this.pending.get(key);
    if (!job || job.started || job.cancelled) return false;
    if (PRIORITY_RANK[priority] <= PRIORITY_RANK[job.priority]) return false;
    // 保留原 enqueuedAt 与 sequence，按 (enqueuedAt, sequence) 有序插入目标队列；旧槽位在出队时自动跳过。
    job.priority = priority;
    this.insertInLane(priority, job);
    this.drain();
    return true;
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    const queued = [...this.pending.values()];
    this.pending.clear();
    for (const lane of [this.queues.high, this.queues.normal, this.queues.low]) {
      lane.items.length = 0;
      lane.head = 0;
    }
    const reason = new Error('Asset scheduler is disposed');
    for (const job of queued) {
      if (job.started || job.cancelled) continue;
      job.cancelled = true;
      job.off?.();
      job.off = undefined;
      job.reject(reason);
    }
  }

  private insertInLane(priority: AssetLoadPriority, job: ScheduledJob): void {
    const lane = this.queues[priority];
    this.peekLane(priority);
    const items = lane.items;
    let insertAt = items.length;
    for (let i = lane.head; i < items.length; i++) {
      const existing = items[i]!;
      if (existing.cancelled || existing.started || existing.priority !== priority) continue;
      if (compareJobOrder(job, existing) < 0) {
        insertAt = i;
        break;
      }
    }
    if (insertAt === items.length) {
      items.push(job);
    } else {
      items.splice(insertAt, 0, job);
    }
  }

  private peekLane(priority: AssetLoadPriority): ScheduledJob | undefined {
    const lane = this.queues[priority];
    while (lane.head < lane.items.length) {
      const job = lane.items[lane.head]!;
      if (!job.cancelled && !job.started && job.priority === priority) return job;
      lane.head++;
    }
    if (lane.items.length > 0) {
      lane.items.length = 0;
      lane.head = 0;
    }
    return undefined;
  }

  private consumeLane(priority: AssetLoadPriority): void {
    const lane = this.queues[priority];
    lane.head++;
    if (lane.head === lane.items.length) {
      lane.items.length = 0;
      lane.head = 0;
    } else if (lane.head >= 64 && lane.head * 2 >= lane.items.length) {
      lane.items = lane.items.slice(lane.head);
      lane.head = 0;
    }
  }

  private effectiveRank(job: ScheduledJob, now: number): number {
    const waited = Math.max(0, now - job.enqueuedAt);
    return Math.min(MAX_PRIORITY_RANK, PRIORITY_RANK[job.priority] + Math.floor(waited / this.agingMs));
  }

  private dequeue(): ScheduledJob | undefined {
    const agingEnabled = this.agingMs > 0 && Number.isFinite(this.agingMs);
    if (!agingEnabled) {
      for (const priority of PRIORITY_ORDER) {
        const job = this.peekLane(priority);
        if (!job) continue;
        this.consumeLane(priority);
        return job;
      }
      return undefined;
    }

    let chosen: ScheduledJob | undefined;
    let chosenLane: AssetLoadPriority | undefined;
    let chosenRank = -1;
    let now = 0;
    let nowLoaded = false;

    for (const priority of PRIORITY_ORDER) {
      const candidate = this.peekLane(priority);
      if (!candidate) continue;
      if (!chosen) {
        chosen = candidate;
        chosenLane = priority;
        continue;
      }
      if (!nowLoaded) {
        now = this.now();
        nowLoaded = true;
        chosenRank = this.effectiveRank(chosen, now);
      }
      const candidateRank = this.effectiveRank(candidate, now);
      if (
        candidateRank > chosenRank ||
        (candidateRank === chosenRank &&
          (candidate.enqueuedAt < chosen.enqueuedAt ||
            (candidate.enqueuedAt === chosen.enqueuedAt && candidate.sequence < chosen.sequence)))
      ) {
        chosen = candidate;
        chosenLane = priority;
        chosenRank = candidateRank;
      }
    }
    if (!chosen || !chosenLane) return undefined;
    this.consumeLane(chosenLane);
    return chosen;
  }

  private drain(): void {
    while (!this.closed && this.active < this.concurrency) {
      const job = this.dequeue();
      if (!job) break;
      job.started = true;
      job.off?.();
      job.off = undefined;
      if (this.pending.get(job.key) === job) this.pending.delete(job.key);
      this.active++;
      let result: PromiseLike<unknown>;
      try {
        result = job.run(job.signal);
      } catch (error) {
        result = Promise.reject(error);
      }
      void Promise.resolve(result)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active--;
          this.drain();
        });
    }
  }
}
