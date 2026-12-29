import type { CancellationSignal, Cleanup } from '@xiaobaibaifqy/jingchuanchu-core';
import type {
  AudioDriver,
  AudioSourceToken,
  AudioVoice,
  DecodedAudio,
} from '@xiaobaibaifqy/jingchuanchu-core/audio';

export interface WebAudioParamLike {
  value: number;
  setValueAtTime?(value: number, startTime: number): unknown;
  linearRampToValueAtTime?(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime?(value: number, endTime: number): unknown;
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues?(cancelTime: number): unknown;
}

export interface WebAudioNodeLike {
  connect(destination: WebAudioNodeLike): unknown;
  disconnect(): void;
}

export interface WebAudioGainNodeLike extends WebAudioNodeLike {
  readonly gain: WebAudioParamLike;
}

export interface WebAudioOscillatorNodeLike extends WebAudioNodeLike {
  type: OscillatorType;
  readonly frequency: WebAudioParamLike;
  readonly detune?: WebAudioParamLike;
  onended: ((event: Event) => unknown) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface WebAudioBiquadFilterNodeLike extends WebAudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: WebAudioParamLike;
  readonly Q: WebAudioParamLike;
  readonly gain?: WebAudioParamLike;
  readonly detune?: WebAudioParamLike;
}

export interface WebAudioDynamicsCompressorNodeLike extends WebAudioNodeLike {
  readonly threshold: WebAudioParamLike;
  readonly knee: WebAudioParamLike;
  readonly ratio: WebAudioParamLike;
  readonly attack: WebAudioParamLike;
  readonly release: WebAudioParamLike;
}

export interface WebAudioStereoPannerNodeLike extends WebAudioNodeLike {
  readonly pan: WebAudioParamLike;
}

export interface WebAudioWaveShaperNodeLike extends WebAudioNodeLike {
  curve: Float32Array | null;
  oversample: OverSampleType;
}

export interface WebAudioBufferLike {
  readonly duration: number;
  readonly sampleRate?: number;
  readonly length?: number;
  readonly numberOfChannels?: number;
  getChannelData?(channel: number): Float32Array;
}

export interface WebAudioBufferSourceLike extends WebAudioNodeLike {
  buffer: WebAudioBufferLike | null;
  loop: boolean;
  readonly playbackRate: WebAudioParamLike;
  onended: ((event: Event) => unknown) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
}

export interface WebAudioContextLike {
  readonly state: AudioContextState | 'interrupted';
  readonly currentTime: number;
  readonly sampleRate?: number;
  readonly destination: WebAudioNodeLike;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  decodeAudioData(audioData: ArrayBuffer): Promise<WebAudioBufferLike>;
  createBufferSource(): WebAudioBufferSourceLike;
  createGain(): WebAudioGainNodeLike;
  createOscillator?(): WebAudioOscillatorNodeLike;
  createBiquadFilter?(): WebAudioBiquadFilterNodeLike;
  createBuffer?(numberOfChannels: number, length: number, sampleRate: number): WebAudioBufferLike;
  createDynamicsCompressor?(): WebAudioDynamicsCompressorNodeLike;
  createStereoPanner?(): WebAudioStereoPannerNodeLike;
  createWaveShaper?(): WebAudioWaveShaperNodeLike;
}

/** 具备完整 Web Audio 合成节点工厂的上下文子集，便于编写程序化音频源。 */
export interface WebAudioSynthContextLike extends WebAudioContextLike {
  readonly sampleRate: number;
  createOscillator(): WebAudioOscillatorNodeLike;
  createBiquadFilter(): WebAudioBiquadFilterNodeLike;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): WebAudioBufferLike;
}

export interface WebAudioDocumentLike {
  readonly hidden?: boolean;
  readonly visibilityState?: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WebAudioDriverOptions {
  /** 可注入 AudioContext 构造工厂，便于纯 Node 测试或定制参数。 */
  readonly createContext?: () => WebAudioContextLike;
  /** 可注入 document 边界以测试页面显隐自动挂起/恢复。 */
  readonly document?: WebAudioDocumentLike;
  /** 页面隐藏时自动 suspend、恢复可见时自动 resume，默认关闭。 */
  readonly autoSuspendOnHidden?: boolean;
}

export interface WebAudioStartOptions {
  readonly loop: boolean;
  readonly gain: number;
  readonly onEnded: () => void;
  readonly playbackRate?: number;
  readonly offset?: number;
}

export interface WebAudioVoice extends AudioVoice {
  readonly playbackRate: number;
  readonly position: number;
  setPlaybackRate(rate: number): void;
}

export interface ProceduralAudioSourceContext<
  Options = void,
  Context extends WebAudioContextLike = WebAudioContextLike,
> {
  readonly context: Context;
  readonly destination: WebAudioGainNodeLike;
  readonly options: Options;
  readonly onEnded: () => void;
}

export interface ProceduralAudioInstance {
  stop?(): void;
  pause?(): void;
  resume?(): void;
}

export type ProceduralAudioSourceFactory<Options = void> = (
  ctx: ProceduralAudioSourceContext<Options>,
) => ProceduralAudioInstance | (() => void) | void;

export interface PlayProceduralOptions<Options = void> {
  readonly gain?: number;
  readonly onEnded?: () => void;
  readonly options?: Options;
}

export interface WebAudioDriver extends AudioDriver {
  unlock(): Promise<'locked' | 'ready' | 'suspended'>;
  decode(data: ArrayBuffer, signal: CancellationSignal): Promise<DecodedAudio>;
  start(audio: DecodedAudio, options: WebAudioStartOptions): WebAudioVoice;
  /** 在当前调用栈同步起音，适用于已解码短音效及交互手势起音。 */
  startNow(audio: DecodedAudio, options: WebAudioStartOptions): WebAudioVoice;
  registerSource<Options = void>(
    token: AudioSourceToken<Options>,
    factory: ProceduralAudioSourceFactory<Options>,
  ): Cleanup;
  hasSource(token: AudioSourceToken<unknown>): boolean;
  playSource<Options = void>(
    token: AudioSourceToken<Options>,
    options?: PlayProceduralOptions<Options>,
  ): AudioVoice;
  close(): void | Promise<void>;
}

function assertValidGain(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`Audio gain must be a finite non-negative number, got ${value}`);
  }
  return value;
}

function assertValidPlaybackRate(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Audio playbackRate must be a finite positive number, got ${value}`);
  }
  return value;
}

function normalizeOffset(value: number, loop: boolean, duration: number): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  if (loop) return value % duration;
  return Math.min(value, duration);
}

function defaultCreateContext(): WebAudioContextLike {
  const scope = globalThis as {
    AudioContext?: new () => WebAudioContextLike;
    webkitAudioContext?: new () => WebAudioContextLike;
  };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Constructor) {
    throw new Error('WebAudio AudioContext is not available in this environment');
  }
  return new Constructor();
}

function resolveDocument(options: WebAudioDriverOptions): WebAudioDocumentLike | undefined {
  if (options.document) return options.document;
  if (typeof document !== 'undefined') return document;
  return undefined;
}

function isDocumentHidden(doc: WebAudioDocumentLike): boolean {
  return doc.hidden === true || doc.visibilityState === 'hidden';
}

function safeStopAndDisconnectSource(source: WebAudioBufferSourceLike): void {
  source.onended = null;
  try {
    source.stop();
  } catch {
    // 节点尚未开始或已结束时 stop() 可能抛 InvalidStateError，安全忽略。
  }
  source.disconnect();
}

/**
 * 创建基于 Web Audio API 的音频驱动。
 * 保留同步 unlock()/startNow() 以维持浏览器交互授权，并支持播放速率偏移结算与程序化音源令牌。
 */
export function createWebAudioDriver(options: WebAudioDriverOptions = {}): WebAudioDriver {
  const createContext = options.createContext ?? defaultCreateContext;
  const decodedBuffers = new Map<DecodedAudio, WebAudioBufferLike>();
  const activeVoices = new Set<AudioVoice>();
  const sources = new Map<symbol, ProceduralAudioSourceFactory<unknown>>();

  let context: WebAudioContextLike | undefined;
  let hasBeenRunning = false;
  let suspendedByVisibility = false;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const assertOpen = (): void => {
    if (closed) throw new Error('WebAudio driver is closed');
  };

  const ensureContext = (): WebAudioContextLike => {
    assertOpen();
    if (!context) {
      context = createContext();
      if (context.state === 'running') hasBeenRunning = true;
    }
    return context;
  };

  const mapContextState = (state: WebAudioContextLike['state']): 'locked' | 'ready' | 'suspended' => {
    if (state === 'running') return 'ready';
    if (state === 'interrupted' || state === 'closed') return 'suspended';
    return hasBeenRunning ? 'suspended' : 'locked';
  };

  const doc = options.autoSuspendOnHidden ? resolveDocument(options) : undefined;
  const handleVisibilityChange = (): void => {
    if (!doc || !context || closed || context.state === 'closed') return;
    if (isDocumentHidden(doc)) {
      if (context.state === 'running') {
        suspendedByVisibility = true;
        void Promise.resolve(context.suspend()).catch(() => {});
      }
    } else if (suspendedByVisibility) {
      suspendedByVisibility = false;
      if (context.state === 'suspended' || context.state === 'interrupted') {
        void Promise.resolve(context.resume()).catch(() => {});
      }
    }
  };
  doc?.addEventListener('visibilitychange', handleVisibilityChange);

  const createBufferVoice = (
    buffer: WebAudioBufferLike,
    startOptions: WebAudioStartOptions,
  ): WebAudioVoice => {
    const ctx = ensureContext();
    const loop = startOptions.loop;
    const duration = Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : 0;
    let rate = assertValidPlaybackRate(startOptions.playbackRate ?? 1);
    let gainValue = assertValidGain(startOptions.gain);
    let offset = normalizeOffset(startOptions.offset ?? 0, loop, duration);
    let began: number | undefined;
    let source: WebAudioBufferSourceLike | undefined;
    let paused = false;
    let stopped = false;
    let ended = false;

    const gainNode = ctx.createGain();
    gainNode.gain.value = gainValue;
    gainNode.connect(ctx.destination);

    const finalizeEnded = (): void => {
      if (stopped || ended) return;
      ended = true;
      began = undefined;
      if (source) {
        const current = source;
        source = undefined;
        current.onended = null;
        current.disconnect();
      }
      gainNode.disconnect();
      activeVoices.delete(voice);
      startOptions.onEnded();
    };

    const commitElapsed = (now: number): number => {
      if (began === undefined) return offset;
      // 使用变更前的 rate 结算实际推进偏移，避免运行期变速导致跳音或续播错位。
      offset = normalizeOffset(offset + Math.max(0, now - began) * rate, loop, duration);
      began = now;
      return offset;
    };

    const spawnSource = (): void => {
      if (!loop && duration > 0 && offset >= duration) {
        finalizeEnded();
        return;
      }
      const nextSource = ctx.createBufferSource();
      nextSource.buffer = buffer;
      nextSource.loop = loop;
      nextSource.playbackRate.value = rate;
      nextSource.connect(gainNode);
      nextSource.onended = () => {
        if (source !== nextSource || paused || stopped || ended) return;
        finalizeEnded();
      };
      source = nextSource;
      began = ctx.currentTime;
      nextSource.start(0, offset);
    };

    const voice: WebAudioVoice = {
      get playbackRate() {
        return rate;
      },
      get position() {
        if (source && !paused && !stopped && !ended && began !== undefined) {
          return normalizeOffset(
            offset + Math.max(0, ctx.currentTime - began) * rate,
            loop,
            duration,
          );
        }
        return offset;
      },
      setGain(value) {
        gainValue = assertValidGain(value);
        if (stopped || ended) return;
        gainNode.gain.value = gainValue;
      },
      setPlaybackRate(nextRate) {
        const validRate = assertValidPlaybackRate(nextRate);
        if (validRate === rate) return;
        if (source && !paused && !stopped && !ended) {
          const now = ctx.currentTime;
          commitElapsed(now);
          rate = validRate;
          source.playbackRate.value = rate;
          source.playbackRate.setValueAtTime?.(rate, now);
        } else {
          rate = validRate;
        }
      },
      pause() {
        if (paused || stopped || ended) return;
        commitElapsed(ctx.currentTime);
        began = undefined;
        paused = true;
        if (source) {
          const current = source;
          source = undefined;
          safeStopAndDisconnectSource(current);
        }
        if (!loop && duration > 0 && offset >= duration) {
          finalizeEnded();
        }
      },
      resume() {
        if (!paused || stopped || ended || closed) return;
        paused = false;
        spawnSource();
      },
      stop() {
        if (stopped || ended) return;
        stopped = true;
        began = undefined;
        if (source) {
          const current = source;
          source = undefined;
          safeStopAndDisconnectSource(current);
        }
        gainNode.disconnect();
        activeVoices.delete(voice);
      },
    };

    activeVoices.add(voice);
    try {
      spawnSource();
    } catch (error) {
      activeVoices.delete(voice);
      gainNode.disconnect();
      throw error;
    }
    return voice;
  };

  const startNow = (audio: DecodedAudio, startOptions: WebAudioStartOptions): WebAudioVoice => {
    assertOpen();
    const buffer = decodedBuffers.get(audio);
    if (!buffer) {
      throw new Error('Decoded audio handle is unknown or already released');
    }
    return createBufferVoice(buffer, startOptions);
  };

  const driver: WebAudioDriver = {
    unlock(): Promise<'locked' | 'ready' | 'suspended'> {
      if (closed) return Promise.reject(new Error('WebAudio driver is closed'));
      let activeCtx: WebAudioContextLike;
      try {
        activeCtx = ensureContext();
      } catch (error) {
        return Promise.reject(error);
      }
      if (activeCtx.state === 'running') {
        hasBeenRunning = true;
        suspendedByVisibility = false;
        return Promise.resolve('ready');
      }
      if (activeCtx.state === 'closed') {
        return Promise.resolve('suspended');
      }
      let resuming: Promise<void>;
      try {
        // 必须在用户交互调用栈内同步调用 resume()，避免经微任务调度后失去授权。
        resuming = activeCtx.resume();
      } catch {
        return Promise.resolve(mapContextState(activeCtx.state));
      }
      return Promise.resolve(resuming).then(
        () => {
          if (closed) return 'suspended';
          const mapped = mapContextState(activeCtx.state);
          if (mapped === 'ready') {
            hasBeenRunning = true;
            suspendedByVisibility = false;
          }
          return mapped;
        },
        () => (closed ? 'suspended' : mapContextState(activeCtx.state)),
      );
    },
    async decode(data: ArrayBuffer, signal: CancellationSignal): Promise<DecodedAudio> {
      assertOpen();
      signal.throwIfAborted();
      const ctx = ensureContext();
      let offAbort: Cleanup = () => {};
      const aborted = new Promise<never>((_, reject) => {
        offAbort = signal.subscribe(() => reject(signal.reason));
      });
      void aborted.catch(() => {});
      try {
        // decodeAudioData 会 detach 入参缓冲，复制一份避免破坏上层缓存或重试数据。
        const buffer = await Promise.race([ctx.decodeAudioData(data.slice(0)), aborted]);
        signal.throwIfAborted();
        assertOpen();
        const handle: DecodedAudio = Object.freeze({ duration: buffer.duration });
        decodedBuffers.set(handle, buffer);
        return handle;
      } finally {
        offAbort();
      }
    },
    start(audio: DecodedAudio, startOptions: WebAudioStartOptions): WebAudioVoice {
      return startNow(audio, startOptions);
    },
    startNow,
    release(audio: DecodedAudio): void {
      decodedBuffers.delete(audio);
    },
    registerSource<Options = void>(
      token: AudioSourceToken<Options>,
      factory: ProceduralAudioSourceFactory<Options>,
    ): Cleanup {
      if (!token || typeof token.key !== 'symbol') {
        throw new TypeError('Expected an AudioSourceToken created by defineAudioSource()');
      }
      if (typeof factory !== 'function') {
        throw new TypeError('Procedural audio source factory must be a function');
      }
      assertOpen();
      const stored = factory as ProceduralAudioSourceFactory<unknown>;
      sources.set(token.key, stored);
      return () => {
        if (sources.get(token.key) === stored) {
          sources.delete(token.key);
        }
      };
    },
    hasSource(token: AudioSourceToken<unknown>): boolean {
      return Boolean(token && typeof token.key === 'symbol' && sources.has(token.key));
    },
    playSource<Options = void>(
      token: AudioSourceToken<Options>,
      playOptions: PlayProceduralOptions<Options> = {},
    ): AudioVoice {
      assertOpen();
      const factory = sources.get(token.key);
      if (!factory) {
        throw new Error(`Unregistered procedural audio source: ${token.name}`);
      }
      const ctx = ensureContext();
      let gainValue = assertValidGain(playOptions.gain ?? 1);
      const gainNode = ctx.createGain();
      gainNode.gain.value = gainValue;
      gainNode.connect(ctx.destination);

      let stopped = false;
      let paused = false;
      let ended = false;
      let instance: ProceduralAudioInstance = {};

      const handleEnded = (): void => {
        if (stopped || ended) return;
        ended = true;
        gainNode.disconnect();
        activeVoices.delete(voice);
        playOptions.onEnded?.();
      };

      const voice: AudioVoice = {
        setGain(value) {
          gainValue = assertValidGain(value);
          if (stopped || ended || (paused && !instance.pause)) return;
          gainNode.gain.value = gainValue;
        },
        pause() {
          if (paused || stopped || ended) return;
          paused = true;
          if (instance.pause) instance.pause();
          else gainNode.gain.value = 0;
        },
        resume() {
          if (!paused || stopped || ended || closed) return;
          paused = false;
          if (instance.resume) instance.resume();
          else gainNode.gain.value = gainValue;
        },
        stop() {
          if (stopped || ended) return;
          stopped = true;
          try {
            instance.stop?.();
          } finally {
            gainNode.disconnect();
            activeVoices.delete(voice);
          }
        },
      };

      activeVoices.add(voice);
      try {
        const result = factory({
          context: ctx,
          destination: gainNode,
          options: playOptions.options as Options,
          onEnded: handleEnded,
        });
        if (typeof result === 'function') {
          instance = { stop: result };
        } else if (result && typeof result === 'object') {
          instance = result;
        }
      } catch (error) {
        activeVoices.delete(voice);
        gainNode.disconnect();
        throw error;
      }
      return voice;
    },
    close(): void | Promise<void> {
      if (closed) return closePromise;
      closed = true;
      suspendedByVisibility = false;
      doc?.removeEventListener('visibilitychange', handleVisibilityChange);
      const errors: unknown[] = [];
      for (const voice of [...activeVoices]) {
        try {
          voice.stop();
        } catch (error) {
          errors.push(error);
        }
      }
      activeVoices.clear();
      decodedBuffers.clear();
      sources.clear();
      const activeCtx = context;
      context = undefined;
      if (activeCtx && activeCtx.state !== 'closed') {
        closePromise = Promise.resolve(activeCtx.close()).then(() => {
          if (errors.length === 1) throw errors[0];
          if (errors.length > 1) {
            throw new AggregateError(errors, 'WebAudio driver close failed');
          }
        });
        return closePromise;
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, 'WebAudio driver close failed');
      }
      return undefined;
    },
  };

  return Object.freeze(driver);
}
