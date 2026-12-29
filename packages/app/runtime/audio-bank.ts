import {
  Cancellation,
  type CancellationSignal,
  type Cleanup,
} from '@xiaobaibaifqy/jingchuanchu-core';
import type { AudioSourceToken } from '@xiaobaibaifqy/jingchuanchu-core/audio';
import { SIGNAL, signal, type ReadSignal } from './reactivity.js';
import type { AssetEntries, AssetGroup, AssetGroupLease } from './asset-types.js';
import type { AudioClipCache, AudioClipPin, AudioKey } from './audio-clips.js';
import type { AudioService, AudioOwner, AudioPlayback, AudioPlaybackState } from './audio.js';
import {
  AudioError,
  type AudioChannel,
  type AudioDriver,
  type AudioState,
  type AudioVoice,
  type DecodedAudio,
} from './audio-driver.js';
import { reportApplicationError } from './errors.js';

export type AudioOverflowPolicy = 'drop-new' | 'drop-oldest';
export type AudioBankStatus = 'waiting-unlock' | 'decoding' | 'ready' | 'failed' | 'disposed';
export type AudioBankEntryState =
  | 'waiting-unlock'
  | 'queued'
  | 'decoding'
  | 'ready'
  | 'failed'
  | 'disposed';
export type AudioBlockedReason =
  | 'locked'
  | 'suspended'
  | 'failed'
  | 'limit'
  | 'not-ready'
  | 'dedup'
  | 'missing'
  | 'timeout';

export interface AudioBankPlayback extends AudioPlayback {
  readonly state: AudioPlaybackState;
  readonly playbackRate: number;
  setPlaybackRate(rate: number): void;
  setGain(multiplier: number): void;
  stop(): void;
}

export type AudioBankPlayResult =
  | { readonly status: 'played'; readonly playback: AudioBankPlayback }
  | { readonly status: 'blocked'; readonly reason: AudioBlockedReason }
  | { readonly status: 'failed'; readonly error: AudioError }
  | { readonly status: 'cancelled' };

export interface AudioBankPlayOptions {
  readonly channel?: AudioChannel;
  readonly loop?: boolean;
  readonly gain?: number;
  readonly playbackRate?: number;
  readonly offset?: number;
  readonly dedupKey?: string;
  readonly dedupWindowMs?: number;
  readonly exclusiveKey?: string;
  readonly maxDelayMs?: number;
  readonly overflow?: AudioOverflowPolicy;
  readonly signal?: CancellationSignal;
}

export interface AudioSourcePlayOptions<Options = void> {
  readonly channel?: AudioChannel;
  readonly gain?: number;
  readonly playbackRate?: number;
  readonly options?: Options;
  readonly dedupKey?: string;
  readonly dedupWindowMs?: number;
  readonly exclusiveKey?: string;
  readonly overflow?: AudioOverflowPolicy;
  readonly signal?: CancellationSignal;
}

export interface AudioBankEntrySpec {
  readonly key: string;
  readonly channel?: AudioChannel;
  readonly group?: string;
}

export interface AudioPrepareOptions<E extends AssetEntries = AssetEntries> {
  /** 指定资产组以自动筛选其中的 audio 条目。 */
  readonly group?: AssetGroup<E>;
  /** 显式指定要预解码的键或条目配置；与 group 同传时取子集。 */
  readonly keys?: ReadonlyArray<AudioKey<E> | AudioBankEntrySpec>;
  /** 逻辑组名，未传时默认使用 group.name 或 '<bank>'。 */
  readonly name?: string;
  /** 默认声道，默认 'effects'。 */
  readonly channel?: AudioChannel;
  /** 后台预解码并发上限，默认 2。 */
  readonly concurrency?: number;
  /** bank 释放且所有活跃语音/共享引用归零后自动调用 lease.release()，默认 true。 */
  readonly ownsLease?: boolean;
  /** 银行级活跃语音上限；未传时沿用 AudioService 的效果上限。 */
  readonly maxVoices?: number;
  /** 银行级默认溢出策略。 */
  readonly overflow?: AudioOverflowPolicy;
  /** 银行级默认去重时间窗（ms）。 */
  readonly dedupWindowMs?: number;
  /** 可注入单调时钟（ms），便于测试时间窗行为。 */
  readonly now?: () => number;
  /** 异步预解码或清理错误回调。 */
  readonly onError?: (error: AudioError) => void;
}

export interface AudioBankStats {
  readonly total: number;
  readonly waitingUnlock: number;
  readonly queued: number;
  readonly decoding: number;
  readonly ready: number;
  readonly failed: number;
  readonly disposed: number;
  readonly activeVoices: number;
}

export interface AudioBank<E extends AssetEntries = AssetEntries> {
  readonly status: ReadSignal<AudioBankStatus>;
  getEntryState(key: AudioKey<E> | string): AudioBankEntryState | undefined;
  stats(): AudioBankStats;
  /** 同步起音：仅对 ready 条目在当前调用栈立即起音，不隐式排队。 */
  playNow(key: AudioKey<E>, options?: AudioBankPlayOptions): AudioBankPlayResult;
  /** ready 条目走同步快路径；解码中条目按 maxDelayMs 有限等待，超时返回 blocked/timeout。 */
  play(key: AudioKey<E>, options?: AudioBankPlayOptions): Promise<AudioBankPlayResult>;
  /** 播放通过 defineAudioSource 定义的程序化音源，统一接入 AudioMixer 与播放策略。 */
  playSource<Options = void>(
    token: AudioSourceToken<Options>,
    options?: AudioSourcePlayOptions<Options>,
  ): AudioBankPlayResult;
  dispose(): void;
}

export interface ExtendedAudioDriver extends AudioDriver {
  startNow?(
    audio: DecodedAudio,
    options: {
      readonly loop: boolean;
      readonly gain: number;
      readonly onEnded: () => void;
      readonly playbackRate?: number;
      readonly offset?: number;
    },
  ): AudioVoice;
  hasSource?(token: AudioSourceToken<unknown>): boolean;
  playSource?<Options = void>(
    token: AudioSourceToken<Options>,
    options?: {
      readonly gain?: number;
      readonly onEnded?: () => void;
      readonly options?: Options;
    },
  ): AudioVoice;
}

export interface RateCapableAudioVoice extends AudioVoice {
  readonly playbackRate?: number;
  setPlaybackRate?(rate: number): void;
}

export interface AudioPlaybackPolicyContext {
  readonly dedupTimestamps: Map<string, number>;
  readonly exclusiveStops: Map<string, () => void>;
  readonly activeStops: Set<() => void>;
  readonly now: () => number;
}

export function createDefaultNow(): () => number {
  return () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
}

export function createPlaybackPolicyContext(
  now: () => number = createDefaultNow(),
): AudioPlaybackPolicyContext {
  return {
    dedupTimestamps: new Map(),
    exclusiveStops: new Map(),
    activeStops: new Set(),
    now,
  };
}

export function isArrayBufferLike(value: unknown): value is ArrayBuffer {
  try {
    const getter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get;
    if (!getter) return value instanceof ArrayBuffer;
    getter.call(value);
    return true;
  } catch {
    return false;
  }
}

export function isValidVoice(voice: unknown): voice is AudioVoice {
  if (!voice || typeof voice !== 'object') return false;
  const candidate = voice as Record<string, unknown>;
  return ['stop', 'pause', 'resume', 'setGain'].every(
    (method) => typeof candidate[method] === 'function',
  );
}

export function validateGainMultiplier(
  value: number,
  group: string,
  key: string,
  operation: string,
): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new AudioError(
      group,
      key,
      operation,
      new RangeError(`Audio gain multiplier must be finite and >= 0, got ${value}`),
    );
  }
  return value;
}

export function validatePlaybackRate(
  value: number,
  group: string,
  key: string,
  operation: string,
): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new AudioError(
      group,
      key,
      operation,
      new RangeError(`Audio playbackRate must be finite and > 0, got ${value}`),
    );
  }
  return value;
}

export function validateDedupWindow(
  value: number,
  group: string,
  key: string,
  operation: string,
): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new AudioError(
      group,
      key,
      operation,
      new RangeError(`Audio dedupWindowMs must be finite and >= 0, got ${value}`),
    );
  }
  return value;
}

export function isDedupBlocked(
  policy: AudioPlaybackPolicyContext,
  dedupKey: string | undefined,
  dedupWindowMs: number,
  timestamp: number,
): boolean {
  if (dedupKey === undefined) return false;
  const previous = policy.dedupTimestamps.get(dedupKey);
  if (previous === undefined) return false;
  // 显式传 dedupKey 但窗口为 0 时仍拦截同一毫秒/同帧重复叠音。
  return dedupWindowMs > 0 ? timestamp - previous < dedupWindowMs : timestamp <= previous;
}

export function preemptExclusive(
  policy: AudioPlaybackPolicyContext,
  exclusiveKey: string | undefined,
): void {
  if (exclusiveKey === undefined) return;
  const previous = policy.exclusiveStops.get(exclusiveKey);
  if (previous) previous();
}

export function enforceOverflowLimit(
  policy: AudioPlaybackPolicyContext,
  maxVoices: number | undefined,
  overflow: AudioOverflowPolicy,
): boolean {
  if (maxVoices === undefined || policy.activeStops.size < maxVoices) return true;
  if (overflow === 'drop-new') return false;
  const oldest = policy.activeStops.values().next().value;
  if (oldest) oldest();
  return true;
}

export function createGainScaledVoice(
  realVoice: AudioVoice,
  getMultiplier: () => number,
): AudioVoice {
  return {
    setGain(channelGain) {
      realVoice.setGain(channelGain * getMultiplier());
    },
    pause() {
      realVoice.pause();
    },
    resume() {
      realVoice.resume();
    },
    stop() {
      realVoice.stop();
    },
  };
}

function readonlySignal<T>(value: ReadSignal<T>): ReadSignal<T> {
  return Object.freeze(
    Object.defineProperty(() => value(), SIGNAL, { value: true }),
  ) as ReadSignal<T>;
}

interface ResolvedSpec {
  readonly key: string;
  readonly group: string;
  readonly channel: AudioChannel;
  readonly optional: boolean;
}

interface BankEntry {
  readonly key: string;
  readonly group: string;
  readonly channel: AudioChannel;
  readonly data: ArrayBuffer;
  state: AudioBankEntryState;
  pin: AudioClipPin | undefined;
  error: AudioError | undefined;
  waiters: Set<() => void>;
}

export interface AudioBankInternalDeps {
  readonly service: AudioService;
  readonly clips: AudioClipCache;
  readonly driver: ExtendedAudioDriver;
  readonly getMixerState: () => AudioState;
  readonly subscribeMixerState: (listener: (state: AudioState) => void) => Cleanup;
  readonly getMixerGain: (channel: AudioChannel) => number;
  readonly isOwnerActive: (owner?: object) => boolean;
  readonly defaultOverflow: AudioOverflowPolicy;
  readonly startBankVoice: (params: {
    readonly owner: AudioOwner | undefined;
    readonly channel: AudioChannel;
    readonly group: string;
    readonly key: string;
    readonly gainMultiplier: number;
    readonly playbackRate: number;
    readonly maxVoices: number | undefined;
    readonly overflow: AudioOverflowPolicy;
    readonly policy: AudioPlaybackPolicyContext;
    readonly dedupKey: string | undefined;
    readonly dedupWindowMs: number;
    readonly exclusiveKey: string | undefined;
    readonly spawn: (options: {
      readonly gain: number;
      readonly onEnded: () => void;
    }) => AudioVoice;
    readonly onRelease: () => void;
  }) => AudioBankPlayResult;
  readonly registerBank: (dispose: () => void) => Cleanup;
  readonly onError?: (error: AudioError) => void;
}

function resolveSpecs<E extends AssetEntries>(
  lease: AssetGroupLease<E>,
  options: AudioPrepareOptions<E>,
): ResolvedSpec[] {
  const defaultChannel = options.channel ?? 'effects';
  if (defaultChannel !== 'music' && defaultChannel !== 'effects') {
    throw new AudioError(
      options.name ?? '<bank>',
      '<prepare>',
      'prepare',
      new Error('Default audio channel must be music or effects'),
    );
  }
  const embeddedGroup = (lease as { readonly group?: AssetGroup<E> }).group;
  const group = options.group ?? embeddedGroup;
  const bankName = options.name ?? group?.name ?? '<bank>';
  if (!group && (!options.keys || options.keys.length === 0)) {
    throw new AudioError(
      bankName,
      '<prepare>',
      'prepare',
      new Error('audio.prepare(lease, options) requires options.group or options.keys'),
    );
  }
  const specs: ResolvedSpec[] = [];
  const seen = new Set<string>();
  const addSpec = (raw: string | AudioBankEntrySpec): void => {
    const key = typeof raw === 'string' ? raw : raw.key;
    if (typeof key !== 'string' || key.length === 0) {
      throw new AudioError(bankName, String(key), 'prepare', new Error('Audio key must be string'));
    }
    if (seen.has(key)) return;
    seen.add(key);
    const channel = typeof raw === 'string' ? defaultChannel : (raw.channel ?? defaultChannel);
    if (channel !== 'music' && channel !== 'effects') {
      throw new AudioError(
        bankName,
        key,
        'prepare',
        new Error('Entry audio channel must be music or effects'),
      );
    }
    const entryMeta = group?.entries[key];
    if (group) {
      if (!Object.hasOwn(group.entries, key) || entryMeta?.kind !== 'audio') {
        throw new AudioError(
          bankName,
          key,
          'prepare',
          new Error('Expected an audio resource key in asset group'),
        );
      }
    }
    specs.push({
      key,
      group: typeof raw === 'string' ? bankName : (raw.group ?? bankName),
      channel,
      optional: entryMeta?.optional === true,
    });
  };
  if (options.keys) {
    for (const item of options.keys) addSpec(item);
  } else if (group) {
    for (const [key, entry] of Object.entries(group.entries)) {
      if (entry.kind === 'audio') addSpec(key);
    }
  }
  return specs;
}

/** 创建同步返回的 AudioBank：在 locked 状态登记为 waiting-unlock，unlock 后按并发上限预解码。 */
export function createAudioBank<E extends AssetEntries>(
  deps: AudioBankInternalDeps,
  lease: AssetGroupLease<E>,
  options: AudioPrepareOptions<E> = {},
  owner?: AudioOwner,
): AudioBank<E> {
  const bankName = options.name ?? options.group?.name ?? '<bank>';
  const concurrency = options.concurrency ?? 2;
  const ownsLease = options.ownsLease !== false;
  const defaultOverflow = options.overflow ?? deps.defaultOverflow;
  const bankDedupWindowMs = options.dedupWindowMs ?? 0;
  const maxVoices = options.maxVoices;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new AudioError(
      bankName,
      '<prepare>',
      'prepare',
      new Error('Decode concurrency must be a positive safe integer'),
    );
  }
  if (maxVoices !== undefined && (!Number.isSafeInteger(maxVoices) || maxVoices < 1)) {
    throw new AudioError(
      bankName,
      '<prepare>',
      'prepare',
      new Error('maxVoices must be a positive safe integer'),
    );
  }
  if (!['drop-new', 'drop-oldest'].includes(defaultOverflow)) {
    throw new AudioError(
      bankName,
      '<prepare>',
      'prepare',
      new Error('overflow policy must be drop-new or drop-oldest'),
    );
  }
  validateDedupWindow(bankDedupWindowMs, bankName, '<prepare>', 'prepare');
  if (!lease || typeof lease.get !== 'function' || typeof lease.release !== 'function') {
    throw new AudioError(
      bankName,
      '<prepare>',
      'prepare',
      new Error('Expected a valid AssetGroupLease'),
    );
  }

  const specs = resolveSpecs(lease, options);
  const statusSignal = signal<AudioBankStatus>('ready');
  const entries = new Map<string, BankEntry>();
  const decodeQueue: BankEntry[] = [];
  const policy = createPlaybackPolicyContext(options.now);
  const disposeCancellation = new Cancellation();
  const report = (error: AudioError): void => {
    reportApplicationError(
      error,
      options.onError
        ? () => options.onError!(error)
        : deps.onError
          ? () => deps.onError!(error)
          : undefined,
    );
  };

  let closed = false;
  let leaseReleased = false;
  let activeDecodes = 0;
  let activeVoices = 0;
  let pendingWaiters = 0;
  let failedEntries = 0;
  let offState: Cleanup | undefined;
  let offOwner: Cleanup | undefined;
  let offService: Cleanup | undefined;

  const computeStatus = (): AudioBankStatus => {
    if (closed) return 'disposed';
    let waitingUnlock = 0;
    let queuedOrDecoding = 0;
    let ready = 0;
    let failed = failedEntries;
    for (const entry of entries.values()) {
      if (entry.state === 'waiting-unlock') waitingUnlock++;
      else if (entry.state === 'queued' || entry.state === 'decoding') queuedOrDecoding++;
      else if (entry.state === 'ready') ready++;
      else if (entry.state === 'failed') failed++;
    }
    if (waitingUnlock > 0) return 'waiting-unlock';
    if (queuedOrDecoding > 0) return 'decoding';
    if (ready === 0 && failed > 0) return 'failed';
    return 'ready';
  };

  const refreshStatus = (): void => {
    statusSignal.set(computeStatus());
  };

  const notifyEntryWaiters = (entry: BankEntry): void => {
    if (entry.waiters.size === 0) return;
    const list = [...entry.waiters];
    entry.waiters.clear();
    for (const resolve of list) resolve();
  };

  const maybeReleaseLease = (): void => {
    if (!closed || !ownsLease || leaseReleased) return;
    if (activeVoices > 0 || pendingWaiters > 0) return;
    leaseReleased = true;
    try {
      lease.release();
    } catch (error) {
      report(
        error instanceof AudioError ? error : new AudioError(bankName, '<lease>', 'release', error),
      );
    }
  };

  const pumpQueue = (): void => {
    if (closed || deps.getMixerState() !== 'ready') return;
    while (activeDecodes < concurrency && decodeQueue.length > 0) {
      const entry = decodeQueue.shift()!;
      if (closed || entry.state !== 'queued') continue;
      entry.state = 'decoding';
      activeDecodes++;
      let pin: AudioClipPin;
      try {
        pin = deps.clips.pin(entry.data, { group: entry.group, key: entry.key });
      } catch (cause) {
        const error =
          cause instanceof AudioError ? cause : new AudioError(entry.group, entry.key, 'pin', cause);
        entry.state = 'failed';
        entry.error = error;
        activeDecodes--;
        report(error);
        notifyEntryWaiters(entry);
        refreshStatus();
        continue;
      }
      entry.pin = pin;
      void pin.promise.then(
        () => {
          activeDecodes--;
          if (closed || entry.state === 'disposed') {
            pumpQueue();
            return;
          }
          entry.state = 'ready';
          notifyEntryWaiters(entry);
          refreshStatus();
          pumpQueue();
        },
        (cause) => {
          activeDecodes--;
          if (closed || entry.state === 'disposed') {
            pumpQueue();
            return;
          }
          const error =
            cause instanceof AudioError
              ? cause
              : new AudioError(entry.group, entry.key, 'decode', cause);
          entry.state = 'failed';
          entry.error = error;
          const currentPin = entry.pin;
          entry.pin = undefined;
          try {
            currentPin?.release();
          } catch (releaseError) {
            report(
              releaseError instanceof AudioError
                ? releaseError
                : new AudioError(entry.group, entry.key, 'release', releaseError),
            );
          }
          report(error);
          notifyEntryWaiters(entry);
          refreshStatus();
          pumpQueue();
        },
      );
    }
    refreshStatus();
  };

  const enqueueWaitingEntries = (): void => {
    if (closed || deps.getMixerState() !== 'ready') return;
    let enqueued = false;
    for (const entry of entries.values()) {
      if (entry.state === 'waiting-unlock') {
        entry.state = 'queued';
        decodeQueue.push(entry);
        enqueued = true;
      }
    }
    if (enqueued || decodeQueue.length > 0) pumpQueue();
    else refreshStatus();
  };

  const dispose = (): void => {
    if (closed) return;
    closed = true;
    disposeCancellation.cancel();
    offState?.();
    offState = undefined;
    offOwner?.();
    offOwner = undefined;
    offService?.();
    offService = undefined;
    decodeQueue.length = 0;

    for (const entry of entries.values()) {
      const prevState = entry.state;
      entry.state = 'disposed';
      notifyEntryWaiters(entry);
      const pin = entry.pin;
      entry.pin = undefined;
      if (pin) {
        try {
          pin.release();
        } catch (error) {
          report(
            error instanceof AudioError ? error : new AudioError(entry.group, entry.key, 'release', error),
          );
        }
      } else if (prevState === 'waiting-unlock' || prevState === 'queued') {
        // 未开始解码的条目直接取消，绝不触发 driver.decode。
      }
    }
    refreshStatus();
    maybeReleaseLease();
  };

  // 同步提取 lease 中的原始 ArrayBuffer 引用，避免依赖异步 resolve 才能拿到字节。
  const initiallyReady = deps.getMixerState() === 'ready';
  for (const spec of specs) {
    let raw: unknown;
    try {
      raw = lease.get(spec.key as AudioKey<E>);
    } catch (cause) {
      failedEntries++;
      report(
        cause instanceof AudioError ? cause : new AudioError(spec.group, spec.key, 'prepare', cause),
      );
      continue;
    }
    if (raw === undefined && spec.optional) continue;
    if (!isArrayBufferLike(raw)) {
      failedEntries++;
      report(
        new AudioError(
          spec.group,
          spec.key,
          'prepare',
          new Error('Audio bytes are missing or invalid ArrayBuffer'),
        ),
      );
      continue;
    }
    const entry: BankEntry = {
      key: spec.key,
      group: spec.group,
      channel: spec.channel,
      data: raw,
      state: initiallyReady ? 'queued' : 'waiting-unlock',
      pin: undefined,
      error: undefined,
      waiters: new Set(),
    };
    entries.set(spec.key, entry);
    if (initiallyReady) decodeQueue.push(entry);
  }

  offState = deps.subscribeMixerState((state) => {
    if (state === 'ready') enqueueWaitingEntries();
    else if (state === 'disposed') dispose();
  });
  if (owner) {
    if (owner.signal.aborted) {
      dispose();
    } else {
      offOwner = owner.signal.subscribe(dispose);
    }
  }
  if (!closed) {
    offService = deps.registerBank(dispose);
    if (initiallyReady && decodeQueue.length > 0) pumpQueue();
    else refreshStatus();
  }

  const playNow = (key: AudioKey<E>, playOptions: AudioBankPlayOptions = {}): AudioBankPlayResult => {
    if (closed || owner?.signal.aborted || playOptions.signal?.aborted) {
      return { status: 'cancelled' };
    }
    if (owner && !deps.isOwnerActive(owner.key)) {
      return { status: 'blocked', reason: 'suspended' };
    }
    const mixerState = deps.getMixerState();
    if (mixerState !== 'ready') {
      return mixerState === 'disposed'
        ? { status: 'cancelled' }
        : { status: 'blocked', reason: mixerState };
    }
    const entry = entries.get(String(key));
    if (!entry) return { status: 'blocked', reason: 'missing' };
    if (entry.state === 'disposed') return { status: 'cancelled' };
    if (entry.state === 'failed') {
      return {
        status: 'failed',
        error:
          entry.error ?? new AudioError(entry.group, entry.key, 'decode', new Error('Decode failed')),
      };
    }
    if (entry.state !== 'ready' || !entry.pin || !entry.pin.ready || !entry.pin.decoded) {
      return { status: 'blocked', reason: 'not-ready' };
    }

    const channel = playOptions.channel ?? entry.channel;
    if (channel !== 'music' && channel !== 'effects') {
      return {
        status: 'failed',
        error: new AudioError(entry.group, entry.key, 'play', new Error('Unknown audio channel')),
      };
    }
    if (playOptions.loop !== undefined && typeof playOptions.loop !== 'boolean') {
      return {
        status: 'failed',
        error: new AudioError(entry.group, entry.key, 'play', new Error('Loop must be boolean')),
      };
    }
    let gainMultiplier = 1;
    let playbackRate = 1;
    let dedupWindowMs = bankDedupWindowMs;
    try {
      if (playOptions.gain !== undefined) {
        gainMultiplier = validateGainMultiplier(playOptions.gain, entry.group, entry.key, 'play');
      }
      if (playOptions.playbackRate !== undefined) {
        playbackRate = validatePlaybackRate(
          playOptions.playbackRate,
          entry.group,
          entry.key,
          'play',
        );
      }
      if (playOptions.dedupWindowMs !== undefined) {
        dedupWindowMs = validateDedupWindow(
          playOptions.dedupWindowMs,
          entry.group,
          entry.key,
          'play',
        );
      }
    } catch (error) {
      return {
        status: 'failed',
        error:
          error instanceof AudioError ? error : new AudioError(entry.group, entry.key, 'play', error),
      };
    }

    const dedupKey =
      playOptions.dedupKey ?? (dedupWindowMs > 0 ? `${entry.group}:${entry.key}` : undefined);
    const decoded = entry.pin.decoded;
    let releaseVoiceRef: (() => void) | undefined;
    try {
      releaseVoiceRef = entry.pin.acquireVoice();
    } catch (error) {
      return {
        status: 'failed',
        error:
          error instanceof AudioError ? error : new AudioError(entry.group, entry.key, 'play', error),
      };
    }

    let releasedVoiceRef = false;
    const releaseOnce = (): void => {
      if (releasedVoiceRef) return;
      releasedVoiceRef = true;
      activeVoices = Math.max(0, activeVoices - 1);
      releaseVoiceRef?.();
      maybeReleaseLease();
    };
    activeVoices++;

    const result = deps.startBankVoice({
      owner,
      channel,
      group: entry.group,
      key: entry.key,
      gainMultiplier,
      playbackRate,
      maxVoices,
      overflow: playOptions.overflow ?? defaultOverflow,
      policy,
      dedupKey,
      dedupWindowMs,
      exclusiveKey: playOptions.exclusiveKey,
      spawn: ({ gain, onEnded }) => {
        const startOptions = {
          loop: playOptions.loop ?? channel === 'music',
          gain,
          onEnded,
          ...(playOptions.playbackRate !== undefined ? { playbackRate } : {}),
          ...(playOptions.offset !== undefined ? { offset: playOptions.offset } : {}),
        };
        const candidate = deps.driver.startNow
          ? deps.driver.startNow(decoded, startOptions)
          : deps.driver.start(decoded, startOptions);
        if (candidate && typeof (candidate as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(candidate).then(
            (lateVoice) => {
              if (isValidVoice(lateVoice)) {
                try {
                  lateVoice.stop();
                } catch {
                  // 忽略迟到同步降级语音的停止异常。
                }
              }
            },
            () => {},
          );
          throw new Error('AudioDriver.start must be synchronous for playNow()');
        }
        return candidate as AudioVoice;
      },
      onRelease: releaseOnce,
    });

    if (result.status !== 'played') {
      releaseOnce();
    }
    return result;
  };

  const play = async (
    key: AudioKey<E>,
    playOptions: AudioBankPlayOptions = {},
  ): Promise<AudioBankPlayResult> => {
    const entry = entries.get(String(key));
    const maxDelayMs = playOptions.maxDelayMs ?? 0;
    if (
      closed ||
      !entry ||
      entry.state === 'ready' ||
      entry.state === 'failed' ||
      entry.state === 'disposed' ||
      entry.state === 'waiting-unlock' ||
      deps.getMixerState() !== 'ready' ||
      maxDelayMs <= 0 ||
      playOptions.signal?.aborted
    ) {
      return playNow(key, playOptions);
    }

    pendingWaiters++;
    try {
      const outcome = await new Promise<'ready' | 'timeout' | 'cancelled'>((resolve) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let offAbort: Cleanup | undefined;
        let offDispose: Cleanup | undefined;
        const onEntrySettled = (): void => finish('ready');
        const finish = (value: 'ready' | 'timeout' | 'cancelled'): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          offAbort?.();
          offDispose?.();
          entry.waiters.delete(onEntrySettled);
          resolve(value);
        };
        entry.waiters.add(onEntrySettled);
        offDispose = disposeCancellation.subscribe(() => finish('cancelled'));
        if (playOptions.signal) {
          offAbort = playOptions.signal.subscribe(() => finish('cancelled'));
        }
        timer = setTimeout(() => finish('timeout'), maxDelayMs);
      });
      if (outcome === 'cancelled' || closed) return { status: 'cancelled' };
      if (outcome === 'timeout') return { status: 'blocked', reason: 'timeout' };
      return playNow(key, playOptions);
    } finally {
      pendingWaiters = Math.max(0, pendingWaiters - 1);
      maybeReleaseLease();
    }
  };

  const playSource = <Options = void>(
    token: AudioSourceToken<Options>,
    sourceOptions: AudioSourcePlayOptions<Options> = {},
  ): AudioBankPlayResult => {
    if (closed || owner?.signal.aborted || sourceOptions.signal?.aborted) {
      return { status: 'cancelled' };
    }
    if (owner && !deps.isOwnerActive(owner.key)) {
      return { status: 'blocked', reason: 'suspended' };
    }
    const mixerState = deps.getMixerState();
    if (mixerState !== 'ready') {
      return mixerState === 'disposed'
        ? { status: 'cancelled' }
        : { status: 'blocked', reason: mixerState };
    }
    const sourceName =
      token && typeof token.name === 'string' && token.name.length > 0 ? token.name : '<source>';
    if (!token || typeof token.key !== 'symbol') {
      return {
        status: 'failed',
        error: new AudioError(
          '<source>',
          sourceName,
          'playSource',
          new TypeError('Expected an AudioSourceToken created by defineAudioSource()'),
        ),
      };
    }
    if (typeof deps.driver.playSource !== 'function') {
      return {
        status: 'failed',
        error: new AudioError(
          '<source>',
          sourceName,
          'playSource',
          new Error('AudioDriver does not support procedural audio sources'),
        ),
      };
    }
    if (typeof deps.driver.hasSource === 'function' && !deps.driver.hasSource(token)) {
      return {
        status: 'failed',
        error: new AudioError(
          '<source>',
          sourceName,
          'playSource',
          new Error(`Unregistered procedural audio source: ${sourceName}`),
        ),
      };
    }
    const channel = sourceOptions.channel ?? 'effects';
    if (channel !== 'music' && channel !== 'effects') {
      return {
        status: 'failed',
        error: new AudioError(
          '<source>',
          sourceName,
          'playSource',
          new Error('Unknown audio channel'),
        ),
      };
    }
    let gainMultiplier = 1;
    let playbackRate = 1;
    let dedupWindowMs = bankDedupWindowMs;
    try {
      if (sourceOptions.gain !== undefined) {
        gainMultiplier = validateGainMultiplier(
          sourceOptions.gain,
          '<source>',
          sourceName,
          'playSource',
        );
      }
      if (sourceOptions.playbackRate !== undefined) {
        playbackRate = validatePlaybackRate(
          sourceOptions.playbackRate,
          '<source>',
          sourceName,
          'playSource',
        );
      }
      if (sourceOptions.dedupWindowMs !== undefined) {
        dedupWindowMs = validateDedupWindow(
          sourceOptions.dedupWindowMs,
          '<source>',
          sourceName,
          'playSource',
        );
      }
    } catch (error) {
      return {
        status: 'failed',
        error:
          error instanceof AudioError
            ? error
            : new AudioError('<source>', sourceName, 'playSource', error),
      };
    }
    const dedupKey =
      sourceOptions.dedupKey ?? (dedupWindowMs > 0 ? `<source>:${sourceName}` : undefined);
    activeVoices++;
    let releasedVoiceRef = false;
    const releaseOnce = (): void => {
      if (releasedVoiceRef) return;
      releasedVoiceRef = true;
      activeVoices = Math.max(0, activeVoices - 1);
      maybeReleaseLease();
    };
    const result = deps.startBankVoice({
      owner,
      channel,
      group: '<source>',
      key: sourceName,
      gainMultiplier,
      playbackRate,
      maxVoices,
      overflow: sourceOptions.overflow ?? defaultOverflow,
      policy,
      dedupKey,
      dedupWindowMs,
      exclusiveKey: sourceOptions.exclusiveKey,
      spawn: ({ gain, onEnded }) =>
        deps.driver.playSource!(token, {
          gain,
          onEnded,
          ...(sourceOptions.options !== undefined ? { options: sourceOptions.options } : {}),
        }),
      onRelease: releaseOnce,
    });
    if (result.status !== 'played') releaseOnce();
    return result;
  };

  return Object.freeze({
    status: readonlySignal(statusSignal),
    getEntryState(key: AudioKey<E> | string): AudioBankEntryState | undefined {
      return entries.get(String(key))?.state;
    },
    stats(): AudioBankStats {
      let waitingUnlock = 0;
      let queued = 0;
      let decoding = 0;
      let ready = 0;
      let failed = failedEntries;
      let disposed = 0;
      for (const entry of entries.values()) {
        switch (entry.state) {
          case 'waiting-unlock':
            waitingUnlock++;
            break;
          case 'queued':
            queued++;
            break;
          case 'decoding':
            decoding++;
            break;
          case 'ready':
            ready++;
            break;
          case 'failed':
            failed++;
            break;
          case 'disposed':
            disposed++;
            break;
        }
      }
      return Object.freeze({
        total: entries.size,
        waitingUnlock,
        queued,
        decoding,
        ready,
        failed,
        disposed,
        activeVoices,
      });
    },
    playNow,
    play,
    playSource,
    dispose,
  });
}
