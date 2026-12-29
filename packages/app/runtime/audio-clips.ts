import {
  Cancellation,
  type CancellationSignal,
  type Cleanup,
  type Scope,
} from '@xiaobaibaifqy/jingchuanchu-core';
import type {
  AssetContext,
  AssetGroup,
  AssetEntries,
  AudioAssetEntry,
  AssetKeyLease,
} from './asset-types.js';
import { AudioError, type AudioDriver, type DecodedAudio } from './audio-driver.js';
import { reportApplicationError } from './errors.js';

export type AudioKey<E extends AssetEntries> = {
  [K in keyof E & string]: E[K] extends AudioAssetEntry ? K : never;
}[keyof E & string];

export interface AudioClipLease {
  readonly decoded: DecodedAudio;
  release(): void;
}

export interface AudioClipRefCounts {
  readonly pins: number;
  readonly voices: number;
  readonly pending: number;
}

export interface AudioClipPin {
  readonly decoded: DecodedAudio | undefined;
  readonly ready: boolean;
  readonly promise: Promise<DecodedAudio>;
  /** 同步登记一条活跃播放语音引用，防止 pins 释放时提前回收 decoded。 */
  acquireVoice(): () => void;
  /** 幂等解除常驻 pin；若记录仍有活跃 voices 或 pending，则在完全归零后触发 onRetired。 */
  release(onRetired?: () => void): void;
}

interface DecodeRecord {
  pins: number;
  voices: number;
  pending: number;
  readonly cancellation: Cancellation;
  promise: Promise<DecodedAudio>;
  decoded: DecodedAudio | undefined;
  settled: boolean;
  failed: boolean;
  retired: boolean;
  readonly retiredListeners: Set<() => void>;
  readonly source: { group: string; key: string };
}

function hasActiveRefs(record: DecodeRecord): boolean {
  return record.pins > 0 || record.voices > 0 || record.pending > 0;
}

/** 音频解码缓存：采用 pins + voices + pending 三计数器安全回收 decoded 与原始字节引用。 */
export class AudioClipCache {
  private readonly records = new Map<ArrayBuffer, DecodeRecord>();
  private readonly requests = new Set<() => void>();
  private closed = false;
  constructor(
    private readonly driver: AudioDriver,
    scope: Scope,
    private readonly onError?: (error: AudioError) => void,
  ) {
    scope.own(() => this.dispose());
    if (this.closed)
      throw new AudioError('<driver>', '<clips>', 'create', new Error('Scope is disposed'));
  }
  private report(error: AudioError): void {
    reportApplicationError(error, this.onError ? () => this.onError!(error) : undefined);
  }
  private releaseDecoded(record: DecodeRecord): void {
    const decoded = record.decoded;
    record.decoded = undefined;
    if (decoded)
      try {
        this.driver.release(decoded);
      } catch (error) {
        throw new AudioError(record.source.group, record.source.key, 'release', error);
      }
  }
  private notifyRetired(record: DecodeRecord): void {
    if (record.retiredListeners.size === 0) return;
    const listeners = [...record.retiredListeners];
    record.retiredListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        this.report(
          error instanceof AudioError
            ? error
            : new AudioError(record.source.group, record.source.key, 'retire', error),
        );
      }
    }
  }
  private maybeRetire(data: ArrayBuffer, record: DecodeRecord): void {
    if (record.retired || hasActiveRefs(record)) return;
    record.retired = true;
    if (this.records.get(data) === record) this.records.delete(data);
    const errors: unknown[] = [];
    try {
      record.cancellation.cancel();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.releaseDecoded(record);
    } catch (error) {
      errors.push(error);
    }
    this.notifyRetired(record);
    if (errors.length)
      throw new AudioError(
        record.source.group,
        record.source.key,
        'release',
        new AggregateError(errors),
      );
  }
  private getOrCreate(
    data: ArrayBuffer,
    source: { group: string; key: string },
    kind: 'pin' | 'pending',
  ): DecodeRecord {
    const existing = this.records.get(data);
    if (existing && !existing.failed && !existing.retired) {
      if (kind === 'pin') existing.pins++;
      else existing.pending++;
      return existing;
    }
    const record: DecodeRecord = {
      pins: kind === 'pin' ? 1 : 0,
      voices: 0,
      pending: kind === 'pending' ? 1 : 0,
      cancellation: new Cancellation(),
      decoded: undefined,
      settled: false,
      failed: false,
      retired: false,
      retiredListeners: new Set(),
      source,
      promise: undefined!,
    };
    this.records.set(data, record);
    record.promise = Promise.resolve()
      .then(() => {
        record.cancellation.throwIfAborted();
        // 宿主解码器可能消费/分离入参缓冲，拷贝一份保护资产缓存里的原始字节。
        return this.driver.decode(data.slice(0), record.cancellation);
      })
      .then(
        (decoded) => {
          if (!decoded || typeof decoded !== 'object')
            throw new Error('Driver decode must return an object');
          record.decoded = decoded;
          record.settled = true;
          // 即使记录已因提前取消/dispose 标记 retired，也必须立即回收迟到的 decoded 句柄。
          if (record.retired || !hasActiveRefs(record)) {
            record.retired = true;
            if (this.records.get(data) === record) this.records.delete(data);
            try {
              this.releaseDecoded(record);
            } catch (error) {
              this.report(error as AudioError);
            }
            this.notifyRetired(record);
          }
          return decoded;
        },
        (error) => {
          record.failed = true;
          record.settled = true;
          // 失败条目立即摘除缓存映射，允许调用方随后重试解码。
          if (this.records.get(data) === record) this.records.delete(data);
          if (!hasActiveRefs(record)) {
            try {
              this.maybeRetire(data, record);
            } catch (releaseError) {
              this.report(releaseError as AudioError);
            }
          }
          throw error;
        },
      );
    return record;
  }
  getRefCounts(data: ArrayBuffer): AudioClipRefCounts | undefined {
    const record = this.records.get(data);
    if (!record) return undefined;
    return Object.freeze({
      pins: record.pins,
      voices: record.voices,
      pending: record.pending,
    });
  }
  /** 为 AudioBank 获取常驻解码引用（pins++）；在 pin 释放前短音效结束不会释放 decoded。 */
  pin(data: ArrayBuffer, source: { group: string; key: string }): AudioClipPin {
    if (this.closed) {
      throw new AudioError(source.group, source.key, 'pin', new Error('Decoder cache is disposed'));
    }
    const record = this.getOrCreate(data, source, 'pin');
    let released = false;
    const close = (): void => {
      if (released) return;
      released = true;
      this.requests.delete(close);
      record.pins = Math.max(0, record.pins - 1);
      this.maybeRetire(data, record);
    };
    this.requests.add(close);
    return Object.freeze({
      get decoded() {
        return record.decoded;
      },
      get ready() {
        return record.decoded !== undefined && !record.failed && !record.retired;
      },
      promise: record.promise,
      acquireVoice: () => {
        if (record.retired || record.failed || !record.decoded) {
          throw new AudioError(
            source.group,
            source.key,
            'play',
            new Error('Audio clip is not ready for playback'),
          );
        }
        record.voices++;
        let voiceReleased = false;
        return () => {
          if (voiceReleased) return;
          voiceReleased = true;
          record.voices = Math.max(0, record.voices - 1);
          try {
            this.maybeRetire(data, record);
          } catch (error) {
            this.report(error as AudioError);
          }
        };
      },
      release: (onRetired?: () => void) => {
        if (onRetired) {
          if (record.retired) onRetired();
          else record.retiredListeners.add(onRetired);
        }
        close();
        if (onRetired && record.retired && record.retiredListeners.delete(onRetired)) {
          onRetired();
        }
      },
    });
  }
  async load<E extends AssetEntries>(
    assets: AssetContext,
    group: AssetGroup<E>,
    key: AudioKey<E>,
    signal: CancellationSignal,
  ): Promise<AudioClipLease> {
    const failure = (operation: string, error: unknown) =>
      new AudioError(group.name, String(key), operation, error);
    if (this.closed) throw failure('load', new Error('Decoder cache is disposed'));
    if (!Object.hasOwn(group.entries, key) || group.entries[key]?.kind !== 'audio')
      throw failure('load', new Error('Expected an audio resource key'));
    let closed = false,
      promoted = false,
      lease: AssetKeyLease<unknown> | undefined,
      record: DecodeRecord | undefined,
      data: ArrayBuffer | undefined,
      off: Cleanup | undefined;
    let operation = 'load';
    const cancellation = new Cancellation();
    const close = (): void => {
      if (closed) return;
      closed = true;
      off?.();
      off = undefined;
      this.requests.delete(close);
      const errors: unknown[] = [];
      for (const cleanup of [
        () => cancellation.cancel(),
        () => {
          if (record && data) {
            if (promoted) record.voices = Math.max(0, record.voices - 1);
            else record.pending = Math.max(0, record.pending - 1);
            this.maybeRetire(data, record);
          }
        },
        () => lease?.release(),
      ])
        try {
          cleanup();
        } catch (error) {
          errors.push(error);
        }
      record = undefined;
      lease = undefined;
      data = undefined;
      if (errors.length) throw failure('release', new AggregateError(errors));
    };
    const quiet = (): void => {
      try {
        close();
      } catch (error) {
        this.report(error as AudioError);
      }
    };
    this.requests.add(close);
    off = signal.subscribe(quiet);
    let offAbort: Cleanup = () => {};
    const abort = new Promise<never>((_, reject) => {
      offAbort = cancellation.subscribe(() =>
        reject(failure('cancel', signal.reason ?? new Error('Audio reference released'))),
      );
    });
    const work = async (): Promise<AudioClipLease> => {
      cancellation.throwIfAborted();
      const acquired = await assets.loadKey(group, key, { signal: cancellation });
      if (closed) {
        acquired.release();
        throw failure('cancel', new Error('Audio reference released'));
      }
      lease = acquired;
      const value = lease.value;
      if (Object.prototype.toString.call(value) !== '[object ArrayBuffer]')
        throw new Error('Audio bytes are missing or invalid');
      data = value as ArrayBuffer;
      operation = 'decode';
      record = this.getOrCreate(data, { group: group.name, key: String(key) }, 'pending');
      await record.promise;
      if (closed) throw failure('cancel', new Error('Audio reference released'));
      // 原子将等待计数转为活跃播放引用计数，避免切换瞬间归零误回收。
      record.voices++;
      record.pending = Math.max(0, record.pending - 1);
      promoted = true;
      return Object.freeze({
        get decoded() {
          if (closed) throw failure('read', new Error('Audio clip released'));
          return record!.decoded!;
        },
        release: close,
      });
    };
    try {
      const result = await Promise.race([work(), abort]);
      if (closed) throw failure('cancel', new Error('Audio reference released'));
      return result;
    } catch (error) {
      quiet();
      throw error instanceof AudioError ? error : failure(operation, error);
    } finally {
      offAbort();
    }
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    const errors: unknown[] = [];
    for (const close of [...this.requests])
      try {
        close();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length)
      throw new AudioError('<driver>', '<clips>', 'dispose', new AggregateError(errors));
  }
}
