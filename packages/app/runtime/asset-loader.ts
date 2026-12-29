import {
  AssetCache,
  AssetScheduler,
  type AssetLoadPriority,
} from '@xiaobaibaifqy/jingchuanchu-assets';
import type { CancellationSignal, Cleanup } from '@xiaobaibaifqy/jingchuanchu-core';
import { decodeAssetEntry } from './assets.js';
import {
  ASSET_GROUP,
  AssetError,
  type AssetGroup,
  type AssetEntries,
  type AssetEntry,
  type AssetTransport,
  type AssetGroupProgress,
  type AssetGroupLease,
  type AssetKeyLease,
  type AssetLoadOptions,
  type AssetValue,
} from './asset-types.js';

interface Request {
  group: AssetGroup<AssetEntries>;
  key: string;
  entry: AssetEntry;
  priority: AssetLoadPriority;
}
interface Resource {
  request: Request;
  entry: AssetEntry;
  raw: unknown;
  value: unknown;
}
export interface AssetBatch<E extends AssetEntries = AssetEntries> {
  readonly ready: Promise<AssetGroupLease<E>>;
  release(): void;
}
export interface AssetKeyBatch<T = unknown> {
  readonly ready: Promise<AssetKeyLease<T>>;
  release(): void;
}

function createProgressReporter(
  groupName: string,
  key: string,
  url: string,
  total: number,
  onProgress: AssetLoadOptions['onProgress'],
  counts: () => { completed: number; failed: number },
  isReleased: () => boolean,
  onObserverError: (error: AssetError) => void,
): (status: AssetGroupProgress['status']) => void {
  let observerFailed = false;
  return (status) => {
    if ((isReleased() && status !== 'cancelled') || observerFailed) return;
    try {
      const { completed, failed } = counts();
      const result = onProgress?.(
        Object.freeze({ status, total, completed, failed, pending: total - completed - failed }),
      ) as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => {});
        throw new Error('Progress observers must be synchronous');
      }
    } catch (error) {
      observerFailed = true;
      onObserverError(new AssetError(groupName, key, url, 'progress', error));
    }
  };
}

/** Internal shared transport pool. Public leases/owner integration follow in T18. */
export class AssetLoader {
  private readonly cache: AssetCache<Resource>;
  private readonly scheduler: AssetScheduler;
  private readonly requests = new Map<string, Request>();
  private readonly decoders = new WeakMap<object, number>();
  private nextDecoder = 0;
  private readonly batches = new Set<Cleanup>();
  private closed = false;
  constructor(
    private readonly transport: AssetTransport,
    options: {
      concurrency?: number;
      agingMs?: number;
      onReleaseError?: (error: unknown) => void;
    } = {},
  ) {
    this.scheduler = new AssetScheduler({
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
      ...(options.agingMs !== undefined ? { agingMs: options.agingMs } : {}),
    });
    this.cache = new AssetCache(
      (key, signal) => this.enqueue(key, this.requests.get(key)!, signal),
      async (resource) => {
        try {
          await this.transport.release?.(resource.entry, resource.raw);
        } catch (error) {
          throw new AssetError(
            resource.request.group.name,
            resource.request.key,
            resource.entry.url,
            'release',
            error,
          );
        }
      },
      options,
    );
  }
  private parsedKey(entry: AssetEntry): string {
    let decoder: number | string = 0;
    if (entry.kind === 'json') {
      decoder = this.decoders.get(entry.parse) ?? ++this.nextDecoder;
      this.decoders.set(entry.parse, decoder);
    } else if (entry.kind === 'atlas')
      decoder = JSON.stringify(Object.entries(entry.frames).sort(([a], [b]) => a.localeCompare(b)));
    return JSON.stringify([entry.kind, entry.url, decoder]);
  }
  private enqueue(
    parsedKey: string,
    request: Request,
    signal: CancellationSignal,
  ): Promise<Resource> {
    if (this.closed) return Promise.reject(new Error('Asset loader is disposed'));
    return this.scheduler.enqueue(
      parsedKey,
      (taskSignal) => this.execute(request, taskSignal ?? signal),
      { priority: request.priority, signal },
    );
  }
  private promote(parsedKey: string, priority: AssetLoadPriority): void {
    if (this.scheduler.promote(parsedKey, priority)) {
      const request = this.requests.get(parsedKey);
      if (request) request.priority = priority;
    }
  }
  private async execute(request: Request, signal: CancellationSignal): Promise<Resource> {
    signal.throwIfAborted();
    const raw = await this.transport.load(request.entry, signal);
    try {
      signal.throwIfAborted();
      const value = decodeAssetEntry(request.group, request.key, raw);
      return { request, entry: request.entry, raw, value };
    } catch (error) {
      try {
        await this.transport.release?.(request.entry, raw);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Asset decode and cleanup failed');
      }
      throw error;
    }
  }
  retain<E extends AssetEntries>(
    group: AssetGroup<E>,
    key: keyof E & string,
    priority: AssetLoadPriority = 'normal',
  ) {
    if (this.closed) throw new Error('Asset loader is disposed');
    if (group[ASSET_GROUP] !== true) throw new Error('Expected defineAssetGroup(...)');
    const entry = group.entries[key] as AssetEntry | undefined;
    if (!entry) throw new AssetError(group.name, key, '', 'load', new Error('Unknown asset key'));
    const parsed = this.parsedKey(entry);
    if (!this.requests.has(parsed) || this.cache.getStatus(parsed) === 'failed')
      this.requests.set(parsed, {
        group: group as AssetGroup<AssetEntries>,
        key,
        entry,
        priority,
      });
    const held = this.cache.retain(parsed);
    this.promote(parsed, priority);
    return {
      promise: held.promise
        .then((resource) => resource.value)
        .catch((error) => {
          throw new AssetError(
            group.name,
            key,
            entry.url,
            error instanceof AssetError ? error.operation : 'load',
            error instanceof AssetError ? error.cause : error,
          );
        }),
      release: () => {
        held.release();
        if (this.cache.getStatus(parsed) === 'idle') this.requests.delete(parsed);
      },
    };
  }
  start<E extends AssetEntries>(
    group: AssetGroup<E>,
    options: AssetLoadOptions = {},
  ): AssetBatch<E> {
    if (this.closed) throw new Error('Asset loader is disposed');
    if (group[ASSET_GROUP] !== true) throw new Error('Expected defineAssetGroup(...)');
    const keys = Object.keys(group.entries),
      total = keys.length;
    const held: ReturnType<AssetLoader['retain']>[] = [];
    const values = new Map<string, unknown>(),
      failures: AssetError[] = [];
    let completed = 0,
      failed = 0,
      released = false;
    let phase: AssetGroupProgress['status'] = 'loading';
    let off: Cleanup | undefined;
    let resolve!: (lease: AssetGroupLease<E>) => void, reject!: (error: unknown) => void;
    const ready = new Promise<AssetGroupLease<E>>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const progress = createProgressReporter(
      group.name,
      '<group>',
      '',
      total,
      options.onProgress,
      () => ({ completed, failed }),
      () => released,
      (error) => {
        failures.push(error);
      },
    );
    const release = (): void => {
      if (released) return;
      released = true;
      this.batches.delete(release);
      off?.();
      off = undefined;
      values.clear();
      const errors: unknown[] = [];
      for (const reference of held.splice(0)) {
        try {
          reference.release();
        } catch (error) {
          errors.push(error);
        }
      }
      if (phase === 'loading') {
        phase = 'cancelled';
        progress('cancelled');
        const reason = options.signal?.reason ?? new Error('Asset batch released before ready');
        reject(
          new AssetError(
            group.name,
            '<group>',
            '',
            'cancel',
            errors.length ? new AggregateError([reason, ...errors]) : reason,
          ),
        );
      }
      if (errors.length) throw new AggregateError(errors, 'Asset batch release failed');
    };
    const lease: AssetGroupLease<E> = Object.freeze({
      get<K extends keyof E & string>(key: K): AssetValue<E[K]> {
        const entry = group.entries[key] as AssetEntry | undefined;
        if (!entry || released)
          throw new AssetError(
            group.name,
            key,
            entry?.url ?? '',
            'read',
            new Error(released ? 'Asset lease is released' : 'Unknown asset key'),
          );
        return values.get(key) as AssetValue<E[K]>;
      },
      release,
    });
    this.batches.add(release);
    off = options.signal?.subscribe(release);
    if (!released) progress('loading');
    const settled = released
      ? []
      : keys.map(async (key) => {
          if (released) return;
          try {
            const reference = this.retain(group, key, options.priority ?? 'normal');
            // A synchronous adapter may cancel the group before retain returns.
            if (released) reference.release();
            else held.push(reference);
            const value = await reference.promise;
            if (released) return;
            values.set(key, value);
            completed++;
          } catch (error) {
            if (released) return;
            failed++;
            if (!group.entries[key]!.optional)
              failures.push(
                error instanceof AssetError
                  ? error
                  : new AssetError(group.name, key, group.entries[key]!.url, 'load', error),
              );
          }
          progress('loading');
        });
    void Promise.all(settled).then(() => {
      if (released) return;
      progress(failures.length ? 'failed' : 'ready');
      if (released) return;
      phase = failures.length ? 'failed' : 'ready';
      if (failures.length)
        reject(
          failures.length === 1
            ? failures[0]
            : new AggregateError(failures, `Asset group ${group.name} failed`),
        );
      else resolve(lease);
    });
    return { ready, release };
  }
  startKey<E extends AssetEntries, K extends keyof E & string>(
    group: AssetGroup<E>,
    key: K,
    options: AssetLoadOptions = {},
  ): AssetKeyBatch<AssetValue<E[K]>> {
    if (this.closed) throw new Error('Asset loader is disposed');
    if (group[ASSET_GROUP] !== true) throw new Error('Expected defineAssetGroup(...)');
    const entry = group.entries[key] as AssetEntry | undefined;
    if (!entry) throw new AssetError(group.name, key, '', 'load', new Error('Unknown asset key'));
    let value: unknown = undefined,
      completed = 0,
      failed = 0,
      released = false,
      observerFailed = false;
    let phase: AssetGroupProgress['status'] = 'loading';
    let reference: ReturnType<AssetLoader['retain']> | undefined;
    let off: Cleanup | undefined;
    const failures: AssetError[] = [];
    let resolve!: (lease: AssetKeyLease<AssetValue<E[K]>>) => void,
      reject!: (error: unknown) => void;
    const ready = new Promise<AssetKeyLease<AssetValue<E[K]>>>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const progress = createProgressReporter(
      group.name,
      key,
      entry.url,
      1,
      options.onProgress,
      () => ({ completed, failed }),
      () => released,
      (error) => {
        observerFailed = true;
        failures.push(error);
      },
    );
    const releaseRef = (): unknown[] => {
      const errors: unknown[] = [];
      const current = reference;
      reference = undefined;
      if (current) {
        try {
          current.release();
        } catch (error) {
          errors.push(error);
        }
      }
      return errors;
    };
    const release = (): void => {
      if (released) return;
      released = true;
      this.batches.delete(release);
      off?.();
      off = undefined;
      value = undefined;
      const errors = releaseRef();
      if (phase === 'loading') {
        phase = 'cancelled';
        progress('cancelled');
        const reason = options.signal?.reason ?? new Error('Asset key released before ready');
        reject(
          new AssetError(
            group.name,
            key,
            entry.url,
            'cancel',
            errors.length ? new AggregateError([reason, ...errors]) : reason,
          ),
        );
      }
      if (errors.length) throw new AggregateError(errors, 'Asset key release failed');
    };
    const lease: AssetKeyLease<AssetValue<E[K]>> = Object.freeze({
      get value(): AssetValue<E[K]> {
        if (released)
          throw new AssetError(
            group.name,
            key,
            entry.url,
            'read',
            new Error('Asset lease is released'),
          );
        return value as AssetValue<E[K]>;
      },
      release,
    });
    const finishFailure = (): void => {
      this.batches.delete(release);
      off?.();
      off = undefined;
      value = undefined;
      const releaseErrors = releaseRef();
      phase = 'failed';
      const all = [...failures, ...releaseErrors];
      reject(
        all.length === 1 ? all[0] : new AggregateError(all, `Asset ${group.name}.${key} failed`),
      );
    };
    this.batches.add(release);
    off = options.signal?.subscribe(release);
    if (!released) progress('loading');
    if (!released && observerFailed) finishFailure();
    else if (!released) {
      void (async () => {
        try {
          const held = this.retain(group, key, options.priority ?? 'normal');
          if (released) {
            held.release();
            return;
          }
          reference = held;
          value = await held.promise;
          if (released) return;
          completed = 1;
        } catch (error) {
          if (released) return;
          failed = 1;
          releaseRef();
          if (!entry.optional)
            failures.push(
              error instanceof AssetError
                ? error
                : new AssetError(group.name, key, entry.url, 'load', error),
            );
        }
        progress('loading');
        if (released) return;
        progress(failures.length ? 'failed' : 'ready');
        if (released) return;
        if (failures.length || observerFailed) finishFailure();
        else {
          phase = 'ready';
          resolve(lease);
        }
      })();
    }
    return { ready, release };
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    const errors: unknown[] = [];
    for (const release of [...this.batches]) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      this.cache.dispose();
    } catch (error) {
      errors.push(error);
    }
    this.scheduler.dispose();
    this.requests.clear();
    if (errors.length) throw new AggregateError(errors, 'Asset loader disposal failed');
  }
}
