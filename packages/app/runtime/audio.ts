import {
  Cancellation,
  Scope,
  type CancellationSignal,
  type Cleanup,
} from '@xiaobaibaifqy/jingchuanchu-core';
import type { AudioSourceToken } from '@xiaobaibaifqy/jingchuanchu-core/audio';
import type { AssetContext, AssetEntries, AssetGroup, AssetGroupLease } from './asset-types.js';
import {
  AudioClipCache,
  type AudioClipLease,
  type AudioClipRefCounts,
  type AudioKey,
} from './audio-clips.js';
import { createAudioMixer } from './audio-mixer.js';
import {
  createAudioBank,
  createGainScaledVoice,
  createPlaybackPolicyContext,
  enforceOverflowLimit,
  isDedupBlocked,
  isValidVoice,
  preemptExclusive,
  validateDedupWindow,
  validateGainMultiplier,
  validatePlaybackRate,
  type AudioBank,
  type AudioBankPlayResult,
  type AudioBankPlayback,
  type AudioOverflowPolicy,
  type AudioPlaybackPolicyContext,
  type AudioPrepareOptions,
  type AudioSourcePlayOptions,
  type ExtendedAudioDriver,
  type RateCapableAudioVoice,
} from './audio-bank.js';
import {
  AudioError,
  type AudioDriver,
  type AudioVoice,
  type AudioChannel,
} from './audio-driver.js';
import { reportApplicationError } from './errors.js';

export type AudioPlaybackState = 'playing' | 'paused' | 'stopped' | 'ended';
export interface AudioPlayback {
  readonly state: AudioPlaybackState;
  readonly playbackRate: number;
  setPlaybackRate(rate: number): void;
  stop(): void;
}
export type AudioPlayResult =
  | { readonly status: 'played'; readonly playback: AudioPlayback }
  | { readonly status: 'blocked'; readonly reason: 'locked' | 'suspended' | 'failed' | 'limit' }
  | { readonly status: 'failed'; readonly error: AudioError }
  | { readonly status: 'cancelled' };
export interface AudioPlaybackOptions {
  readonly loop?: boolean;
  readonly playbackRate?: number;
}
export interface AudioOwner {
  readonly key: object;
  readonly signal: CancellationSignal;
  readonly assets: AssetContext;
}
interface Request {
  readonly owner: object | undefined;
  offOwner: Cleanup | undefined;
  readonly group: string;
  readonly key: string;
  readonly channel: AudioChannel;
  readonly cancellation: Cancellation;
  readonly playback: AudioPlayback;
  closed: boolean;
  started: boolean;
  manualPaused: boolean;
  autoPaused: boolean;
  ended: boolean;
  state: AudioPlaybackState;
  clip: AudioClipLease | undefined;
  voice: AudioVoice | undefined;
  detach: Cleanup | undefined;
  onRelease: (() => void) | undefined;
}

/** 应用级音频播放服务；支持单次加载播放、同步 AudioBank、三计数器回收与程序化音源。 */
export class AudioService {
  readonly mixer: ReturnType<typeof createAudioMixer>;
  private readonly clips: AudioClipCache;
  private readonly life = new Scope();
  private readonly requests = new Set<Request>();
  private readonly effects = new Set<Request>();
  private readonly banks = new Set<() => void>();
  private readonly inactiveOwners = new Set<object>();
  private readonly sourcePolicy = createPlaybackPolicyContext();
  private music: Request | undefined;
  private pendingMusic: Request | undefined;
  private closed = false;
  private readonly maxEffects: number;
  private readonly policy: AudioOverflowPolicy;
  constructor(
    private readonly options: {
      scope: Scope;
      driver: AudioDriver;
      assets: AssetContext;
      ownsDriver?: boolean;
      maxEffects?: number;
      effectPolicy?: AudioOverflowPolicy;
      onError?: (error: AudioError) => void;
    },
  ) {
    this.maxEffects = options.maxEffects ?? 16;
    this.policy = options.effectPolicy ?? 'drop-new';
    if (
      !Number.isSafeInteger(this.maxEffects) ||
      this.maxEffects < 1 ||
      !['drop-new', 'drop-oldest'].includes(this.policy)
    )
      throw new AudioError(
        '<settings>',
        'effects',
        'create',
        new Error('A positive effect limit and drop-new/drop-oldest policy are required'),
      );
    this.mixer = createAudioMixer({
      scope: this.life,
      driver: options.driver,
      ...(options.ownsDriver !== undefined ? { ownsDriver: options.ownsDriver } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
    });
    this.clips = new AudioClipCache(options.driver, this.life, options.onError);
    options.scope.own(() => this.dispose());
    if (this.closed)
      throw new AudioError('<driver>', '<service>', 'create', new Error('Scope is disposed'));
  }
  private report(error: AudioError): void {
    reportApplicationError(
      error,
      this.options.onError ? () => this.options.onError!(error) : undefined,
    );
  }
  private finish(request: Request, ended = false): void {
    if (request.closed) return;
    request.closed = true;
    request.state = ended ? 'ended' : 'stopped';
    this.requests.delete(request);
    this.effects.delete(request);
    if (this.music === request) this.music = undefined;
    if (this.pendingMusic === request) this.pendingMusic = undefined;
    const errors: unknown[] = [];
    const voice = request.voice,
      clip = request.clip,
      detach = request.detach,
      offOwner = request.offOwner,
      onRelease = request.onRelease;
    request.voice = undefined;
    request.clip = undefined;
    request.detach = undefined;
    request.offOwner = undefined;
    request.onRelease = undefined;
    for (const cleanup of [
      () => offOwner?.(),
      () => detach?.(),
      () => {
        if (!ended) voice?.stop();
      },
      () => request.cancellation.cancel(),
      () => clip?.release(),
      () => onRelease?.(),
    ])
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length)
      throw new AudioError(request.group, request.key, 'stop', new AggregateError(errors));
  }
  private quiet(request: Request, ended = false): void {
    try {
      this.finish(request, ended);
    } catch (error) {
      this.report(error as AudioError);
    }
  }
  private startBankVoice(params: {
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
    readonly spawn: (options: { readonly gain: number; readonly onEnded: () => void }) => AudioVoice;
    readonly onRelease: () => void;
  }): AudioBankPlayResult {
    if (this.closed || params.owner?.signal.aborted) return { status: 'cancelled' };
    if (params.owner && this.inactiveOwners.has(params.owner.key))
      return { status: 'blocked', reason: 'suspended' };
    const state = this.mixer.state();
    if (state !== 'ready')
      return state === 'disposed' ? { status: 'cancelled' } : { status: 'blocked', reason: state };

    const timestamp = params.policy.now();
    // 去重检查必须在抢占和溢出淘汰之前执行，避免被拦截请求误杀正在播放的语音。
    if (isDedupBlocked(params.policy, params.dedupKey, params.dedupWindowMs, timestamp)) {
      return { status: 'blocked', reason: 'dedup' };
    }
    preemptExclusive(params.policy, params.exclusiveKey);

    if (params.maxVoices !== undefined) {
      if (!enforceOverflowLimit(params.policy, params.maxVoices, params.overflow)) {
        return { status: 'blocked', reason: 'limit' };
      }
    } else if (params.channel === 'effects' && this.effects.size >= this.maxEffects) {
      if (params.overflow === 'drop-new') return { status: 'blocked', reason: 'limit' };
      const oldest = this.effects.values().next().value!;
      this.quiet(oldest);
    }
    if (params.channel === 'music' && this.pendingMusic) this.quiet(this.pendingMusic);

    let currentMultiplier = params.gainMultiplier;
    let currentRate = params.playbackRate;
    let realVoice: AudioVoice | undefined;
    let request: Request;
    const stopRequest = (): void => this.finish(request);
    const playback: AudioBankPlayback = Object.freeze({
      get state() {
        return request.state;
      },
      get playbackRate() {
        return currentRate;
      },
      setPlaybackRate: (rate: number) => {
        const valid = validatePlaybackRate(rate, params.group, params.key, 'playbackRate');
        currentRate = valid;
        if (request.closed || request.ended || !realVoice) return;
        const rateVoice = realVoice as RateCapableAudioVoice;
        if (typeof rateVoice.setPlaybackRate === 'function') {
          rateVoice.setPlaybackRate(valid);
        }
      },
      setGain: (multiplier: number) => {
        const valid = validateGainMultiplier(multiplier, params.group, params.key, 'gain');
        currentMultiplier = valid;
        if (request.closed || request.ended || !realVoice) return;
        realVoice.setGain(this.mixer.gain(params.channel) * currentMultiplier);
      },
      stop: stopRequest,
    });

    const releasePolicyAndRef = (): void => {
      params.policy.activeStops.delete(stopQuiet);
      if (
        params.exclusiveKey !== undefined &&
        params.policy.exclusiveStops.get(params.exclusiveKey) === stopQuiet
      ) {
        params.policy.exclusiveStops.delete(params.exclusiveKey);
      }
      params.onRelease();
    };
    const stopQuiet = (): void => this.quiet(request);

    request = {
      owner: params.owner?.key,
      offOwner: undefined,
      group: params.group,
      key: params.key,
      channel: params.channel,
      cancellation: new Cancellation(),
      playback,
      closed: false,
      started: false,
      manualPaused: false,
      autoPaused: false,
      ended: false,
      state: 'playing',
      clip: undefined,
      voice: undefined,
      detach: undefined,
      onRelease: releasePolicyAndRef,
    };

    try {
      const voice = params.spawn({
        gain: this.mixer.gain(params.channel) * currentMultiplier,
        onEnded: () => {
          request.ended = true;
          if (request.started) this.quiet(request, true);
        },
      });
      if (!isValidVoice(voice)) throw new Error('Driver returned an invalid voice');
      realVoice = voice;
      const rateVoice = voice as RateCapableAudioVoice;
      if (
        params.playbackRate !== 1 &&
        typeof rateVoice.setPlaybackRate === 'function' &&
        rateVoice.playbackRate !== params.playbackRate
      ) {
        rateVoice.setPlaybackRate(params.playbackRate);
      }
      const adapter = createGainScaledVoice(voice, () => currentMultiplier);
      request.voice = adapter;
      request.detach = this.mixer.attach(adapter, params.channel, {
        group: params.group,
        key: params.key,
      });
      this.requests.add(request);
      if (params.channel === 'music') {
        if (this.music) this.quiet(this.music);
        this.music = request;
      } else {
        this.effects.add(request);
      }
      if (params.owner) request.offOwner = params.owner.signal.subscribe(stopQuiet);
      params.policy.activeStops.add(stopQuiet);
      if (params.exclusiveKey !== undefined) {
        params.policy.exclusiveStops.set(params.exclusiveKey, stopQuiet);
      }
      if (params.dedupKey !== undefined) {
        params.policy.dedupTimestamps.set(params.dedupKey, timestamp);
      }
      request.started = true;
      if (request.ended) this.quiet(request, true);
      return { status: 'played', playback };
    } catch (error) {
      if (realVoice) {
        try {
          realVoice.stop();
        } catch (stopError) {
          this.report(new AudioError(params.group, params.key, 'stop-late', stopError));
        }
      }
      this.quiet(request);
      return {
        status: 'failed',
        error:
          error instanceof AudioError
            ? error
            : new AudioError(params.group, params.key, 'start', error),
      };
    }
  }
  /** 同步创建 AudioBank；若驱动处于 locked 状态则登记 waiting-unlock，unlock 后后台并发预解码。 */
  prepare<E extends AssetEntries>(
    lease: AssetGroupLease<E>,
    options: AudioPrepareOptions<E> = {},
    owner?: AudioOwner,
  ): AudioBank<E> {
    if (this.closed) {
      throw new AudioError(
        options.name ?? options.group?.name ?? '<bank>',
        '<prepare>',
        'prepare',
        new Error('Audio service is disposed'),
      );
    }
    return createAudioBank(
      {
        service: this,
        clips: this.clips,
        driver: this.options.driver as ExtendedAudioDriver,
        getMixerState: () => this.mixer.state(),
        subscribeMixerState: (listener) => this.mixer.subscribeState(listener),
        getMixerGain: (channel) => this.mixer.gain(channel),
        isOwnerActive: (key) => (key ? !this.inactiveOwners.has(key) : true),
        defaultOverflow: this.policy,
        startBankVoice: (params) => this.startBankVoice(params),
        registerBank: (dispose) => {
          this.banks.add(dispose);
          return () => {
            this.banks.delete(dispose);
          };
        },
        ...(this.options.onError ? { onError: this.options.onError } : {}),
      },
      lease,
      options,
      owner,
    );
  }
  /** 播放通过 defineAudioSource 定义的程序化音源，统一接入 AudioMixer 增益/静音与播放策略。 */
  playSource<Options = void>(
    token: AudioSourceToken<Options>,
    options: AudioSourcePlayOptions<Options> = {},
    owner?: AudioOwner,
  ): AudioBankPlayResult {
    if (this.closed || owner?.signal.aborted || options.signal?.aborted) {
      return { status: 'cancelled' };
    }
    if (owner && this.inactiveOwners.has(owner.key)) {
      return { status: 'blocked', reason: 'suspended' };
    }
    const state = this.mixer.state();
    if (state !== 'ready') {
      return state === 'disposed' ? { status: 'cancelled' } : { status: 'blocked', reason: state };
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
    const driver = this.options.driver as ExtendedAudioDriver;
    if (typeof driver.playSource !== 'function') {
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
    if (typeof driver.hasSource === 'function' && !driver.hasSource(token)) {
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
    const channel = options.channel ?? 'effects';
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
    let dedupWindowMs = 0;
    try {
      if (options.gain !== undefined) {
        gainMultiplier = validateGainMultiplier(options.gain, '<source>', sourceName, 'playSource');
      }
      if (options.playbackRate !== undefined) {
        playbackRate = validatePlaybackRate(
          options.playbackRate,
          '<source>',
          sourceName,
          'playSource',
        );
      }
      if (options.dedupWindowMs !== undefined) {
        dedupWindowMs = validateDedupWindow(
          options.dedupWindowMs,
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
    const dedupKey = options.dedupKey ?? (dedupWindowMs > 0 ? `<source>:${sourceName}` : undefined);
    return this.startBankVoice({
      owner,
      channel,
      group: '<source>',
      key: sourceName,
      gainMultiplier,
      playbackRate,
      maxVoices: undefined,
      overflow: options.overflow ?? this.policy,
      policy: this.sourcePolicy,
      dedupKey,
      dedupWindowMs,
      exclusiveKey: options.exclusiveKey,
      spawn: ({ gain, onEnded }) =>
        driver.playSource!(token, {
          gain,
          onEnded,
          ...(options.options !== undefined ? { options: options.options } : {}),
        }),
      onRelease: () => {},
    });
  }
  getClipRefCounts(data: ArrayBuffer): AudioClipRefCounts | undefined {
    return this.clips.getRefCounts(data);
  }
  private async play<E extends AssetEntries>(
    channel: AudioChannel,
    group: AssetGroup<E>,
    key: AudioKey<E>,
    options: AudioPlaybackOptions = {},
    owner?: AudioOwner,
  ): Promise<AudioPlayResult> {
    if (this.closed || owner?.signal.aborted) return { status: 'cancelled' };
    if (owner && this.inactiveOwners.has(owner.key))
      return { status: 'blocked', reason: 'suspended' };
    const state = this.mixer.state();
    if (state !== 'ready')
      return state === 'disposed' ? { status: 'cancelled' } : { status: 'blocked', reason: state };
    if (options.loop !== undefined && typeof options.loop !== 'boolean')
      return {
        status: 'failed',
        error: new AudioError(group.name, String(key), 'play', new Error('Loop must be boolean')),
      };
    let currentRate = 1;
    if (options.playbackRate !== undefined) {
      try {
        currentRate = validatePlaybackRate(options.playbackRate, group.name, String(key), 'play');
      } catch (error) {
        return {
          status: 'failed',
          error:
            error instanceof AudioError
              ? error
              : new AudioError(group.name, String(key), 'play', error),
        };
      }
    }
    if (channel === 'effects' && this.effects.size >= this.maxEffects) {
      if (this.policy === 'drop-new') return { status: 'blocked', reason: 'limit' };
      const oldest = this.effects.values().next().value!;
      this.quiet(oldest);
    }
    if (channel === 'music' && this.pendingMusic) this.quiet(this.pendingMusic);
    let request: Request;
    const playback: AudioPlayback = Object.freeze({
      get state() {
        return request.state;
      },
      get playbackRate() {
        return currentRate;
      },
      setPlaybackRate: (rate: number) => {
        const valid = validatePlaybackRate(rate, group.name, String(key), 'playbackRate');
        currentRate = valid;
        if (request.closed || request.ended || !request.voice) return;
        const rateVoice = request.voice as RateCapableAudioVoice;
        if (typeof rateVoice.setPlaybackRate === 'function') {
          rateVoice.setPlaybackRate(valid);
        }
      },
      stop: () => this.finish(request),
    });
    request = {
      owner: owner?.key,
      offOwner: undefined,
      group: group.name,
      key: String(key),
      channel,
      cancellation: new Cancellation(),
      playback,
      closed: false,
      started: false,
      manualPaused: false,
      autoPaused: false,
      ended: false,
      state: 'playing',
      clip: undefined,
      voice: undefined,
      detach: undefined,
      onRelease: undefined,
    };
    this.requests.add(request);
    if (channel === 'music') this.pendingMusic = request;
    else this.effects.add(request);
    if (owner) request.offOwner = owner.signal.subscribe(() => this.quiet(request));
    let offAbort: Cleanup = () => {};
    const abort = new Promise<never>((_, reject) => {
      offAbort = request.cancellation.subscribe(() => reject(new Error('Playback cancelled')));
    });
    // Decode can settle on cancellation before start() has installed its race.
    void abort.catch(() => {});
    let operation = 'load';
    try {
      const acquired = await this.clips.load(
        owner?.assets ?? this.options.assets,
        group,
        key,
        request.cancellation,
      );
      if (request.closed) {
        acquired.release();
        return { status: 'cancelled' };
      }
      request.clip = acquired;
      operation = 'start';
      const starting = Promise.resolve(
        this.options.driver.start(acquired.decoded, {
          loop: options.loop ?? channel === 'music',
          gain: this.mixer.gain(channel),
          onEnded: () => {
            request.ended = true;
            if (request.started) this.quiet(request, true);
          },
        }),
      ).then((voice) => {
        if (!isValidVoice(voice)) throw new Error('Driver returned an invalid voice');
        if (request.closed) {
          try {
            voice.stop();
          } catch (error) {
            this.report(new AudioError(group.name, String(key), 'stop-late', error));
          }
        } else {
          request.voice = voice;
          const rateVoice = voice as RateCapableAudioVoice;
          if (
            currentRate !== 1 &&
            typeof rateVoice.setPlaybackRate === 'function' &&
            rateVoice.playbackRate !== currentRate
          ) {
            rateVoice.setPlaybackRate(currentRate);
          }
        }
        return voice;
      });
      const voice = await Promise.race([starting, abort]);
      if (request.closed) return { status: 'cancelled' };
      request.detach = this.mixer.attach(voice, channel, { group: group.name, key: String(key) });
      if (request.closed) {
        request.detach();
        request.detach = undefined;
        return { status: 'cancelled' };
      }
      request.started = true;
      if (channel === 'music') {
        if (this.music) this.quiet(this.music);
        if (request.closed) return { status: 'cancelled' };
        this.music = request;
        this.pendingMusic = undefined;
      }
      if (request.ended) this.quiet(request, true);
      return { status: 'played', playback };
    } catch (error) {
      if (request.closed) return { status: 'cancelled' };
      this.quiet(request);
      return {
        status: 'failed',
        error:
          error instanceof AudioError
            ? error
            : new AudioError(group.name, String(key), operation, error),
      };
    } finally {
      offAbort();
    }
  }
  playMusic<E extends AssetEntries>(
    group: AssetGroup<E>,
    key: AudioKey<E>,
    options?: AudioPlaybackOptions,
    owner?: AudioOwner,
  ): Promise<AudioPlayResult> {
    return this.play('music', group, key, options, owner);
  }
  playEffect<E extends AssetEntries>(
    group: AssetGroup<E>,
    key: AudioKey<E>,
    options?: AudioPlaybackOptions,
    owner?: AudioOwner,
  ): Promise<AudioPlayResult> {
    return this.play('effects', group, key, options, owner);
  }
  private syncMusic(request: Request): void {
    if (request.closed || !request.started) return;
    const paused = request.manualPaused || request.autoPaused;
    if (paused && request.state === 'playing') {
      try {
        request.voice!.pause();
        request.state = 'paused';
      } catch (error) {
        throw new AudioError(request.group, request.key, 'pause', error);
      }
    } else if (!paused && request.state === 'paused') {
      try {
        request.voice!.resume();
        request.state = 'playing';
      } catch (error) {
        throw new AudioError(request.group, request.key, 'resume', error);
      }
    }
  }
  pauseMusic(owner?: object): void {
    const request = this.music;
    if (!request || request.owner !== owner || request.closed) return;
    request.manualPaused = true;
    this.syncMusic(request);
  }
  resumeMusic(owner?: object): void {
    const request = this.music;
    if (!request || request.owner !== owner || request.closed) return;
    request.manualPaused = false;
    this.syncMusic(request);
  }
  setOwnerActive(owner: object, active: boolean): void {
    if (this.closed) return;
    if (active) this.inactiveOwners.delete(owner);
    else this.inactiveOwners.add(owner);
    const errors: unknown[] = [];
    for (const request of [...this.requests]) {
      if (request.owner !== owner || request.closed) continue;
      if (!active && (!request.started || request.channel === 'effects')) {
        this.quiet(request);
        continue;
      }
      request.autoPaused = !active;
      try {
        this.syncMusic(request);
      } catch (error) {
        errors.push(error);
        this.quiet(request);
      }
    }
    if (errors.length)
      this.report(new AudioError('<owner>', '<music>', 'activity', new AggregateError(errors)));
  }
  forgetOwner(owner: object): void {
    this.inactiveOwners.delete(owner);
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.inactiveOwners.clear();
    const errors: unknown[] = [];
    for (const request of [...this.requests])
      try {
        this.finish(request);
      } catch (error) {
        errors.push(error);
      }
    for (const disposeBank of [...this.banks])
      try {
        disposeBank();
      } catch (error) {
        errors.push(error);
      }
    this.banks.clear();
    this.sourcePolicy.activeStops.clear();
    this.sourcePolicy.exclusiveStops.clear();
    this.sourcePolicy.dedupTimestamps.clear();
    try {
      this.life.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AudioError('<driver>', '<service>', 'dispose', new AggregateError(errors));
  }
}
