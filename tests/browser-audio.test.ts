import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancellation } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  defineAudioSource,
  type AudioDriver,
} from '@xiaobaibaifqy/jingchuanchu-core/audio';
import {
  createWebAudioDriver,
  type WebAudioBufferSourceLike,
  type WebAudioContextLike,
  type WebAudioDocumentLike,
  type WebAudioGainNodeLike,
  type WebAudioNodeLike,
} from '@xiaobaibaifqy/jingchuanchu-browser/audio';

interface FakeBufferSource extends WebAudioBufferSourceLike {
  startedOffsets: number[];
  stopCalls: number;
  disconnectCalls: number;
  rateChanges: Array<{ value: number; startTime: number }>;
  triggerEnded(): void;
}

interface FakeGainNode extends WebAudioGainNodeLike {
  disconnectCalls: number;
  connectedTo: WebAudioNodeLike[];
}

interface FakeAudioContext extends WebAudioContextLike {
  state: AudioContextState | 'interrupted';
  currentTime: number;
  readonly sources: FakeBufferSource[];
  readonly gains: FakeGainNode[];
  resumeCalls: number;
  suspendCalls: number;
  closeCalls: number;
  decodedLengths: number[];
  lastDecodedInputDetached: boolean;
}

function createFakeAudioContext(options: {
  initialState?: AudioContextState | 'interrupted';
  duration?: number;
  onResume?: (ctx: FakeAudioContext) => Promise<void>;
  onDecode?: (data: ArrayBuffer) => Promise<{ duration: number }>;
} = {}): FakeAudioContext {
  const sources: FakeBufferSource[] = [];
  const gains: FakeGainNode[] = [];
  const ctx: FakeAudioContext = {
    state: options.initialState ?? 'suspended',
    currentTime: 0,
    destination: {
      connect() {},
      disconnect() {},
    },
    sources,
    gains,
    resumeCalls: 0,
    suspendCalls: 0,
    closeCalls: 0,
    decodedLengths: [],
    lastDecodedInputDetached: false,
    resume() {
      ctx.resumeCalls++;
      if (options.onResume) return options.onResume(ctx);
      ctx.state = 'running';
      return Promise.resolve();
    },
    suspend() {
      ctx.suspendCalls++;
      ctx.state = 'suspended';
      return Promise.resolve();
    },
    close() {
      ctx.closeCalls++;
      ctx.state = 'closed';
      return Promise.resolve();
    },
    async decodeAudioData(audioData) {
      ctx.decodedLengths.push(audioData.byteLength);
      if (options.onDecode) return options.onDecode(audioData);
      // 模拟浏览器 detach 入参 ArrayBuffer 的行为，验证驱动已先复制缓冲。
      structuredClone(audioData, { transfer: [audioData] });
      ctx.lastDecodedInputDetached = audioData.byteLength === 0;
      return { duration: options.duration ?? 10 };
    },
    createBufferSource() {
      const source: FakeBufferSource = {
        buffer: null,
        loop: false,
        playbackRate: {
          value: 1,
          setValueAtTime(value, startTime) {
            source.rateChanges.push({ value, startTime });
          },
        },
        onended: null,
        startedOffsets: [],
        stopCalls: 0,
        disconnectCalls: 0,
        rateChanges: [],
        connect() {},
        disconnect() {
          source.disconnectCalls++;
        },
        start(_when = 0, offset = 0) {
          source.startedOffsets.push(offset);
        },
        stop() {
          source.stopCalls++;
          // 模拟原生 WebAudio 在 stop() 后仍异步触发 onended 的情形。
          source.onended?.(new Event('ended'));
        },
        triggerEnded() {
          source.onended?.(new Event('ended'));
        },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const gain: FakeGainNode = {
        gain: { value: 1 },
        disconnectCalls: 0,
        connectedTo: [],
        connect(destination) {
          gain.connectedTo.push(destination);
        },
        disconnect() {
          gain.disconnectCalls++;
        },
      };
      gains.push(gain);
      return gain;
    },
  };
  return ctx;
}

function createFakeDocument(): WebAudioDocumentLike & {
  hidden: boolean;
  visibilityState: string;
  emitVisibility(): void;
  listenerCount(): number;
} {
  const listeners = new Set<() => void>();
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(_type: 'visibilitychange', listener: () => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: 'visibilitychange', listener: () => void) {
      listeners.delete(listener);
    },
    emitVisibility() {
      for (const listener of [...listeners]) listener();
    },
    listenerCount() {
      return listeners.size;
    },
  };
  return doc;
}

test('createWebAudioDriver satisfies AudioDriver and calls createContext/resume synchronously on unlock', async () => {
  const events: string[] = [];
  let ctx: FakeAudioContext | undefined;
  let resolveResume!: () => void;
  const driver = createWebAudioDriver({
    createContext() {
      events.push('createContext');
      ctx = createFakeAudioContext({
        initialState: 'suspended',
        onResume(activeCtx) {
          events.push('resume-called');
          return new Promise<void>((resolve) => {
            resolveResume = () => {
              activeCtx.state = 'running';
              resolve();
            };
          });
        },
      });
      return ctx;
    },
  });

  // 类型契约校验：同时兼容核心 AudioDriver 与真实 DOM AudioContext。
  const baseDriver: AudioDriver = driver;
  assert.ok(baseDriver);
  const acceptNativeContext: () => WebAudioContextLike = () => new AudioContext();
  assert.equal(typeof acceptNativeContext, 'function');

  const unlocking = driver.unlock();
  assert.deepEqual(events, ['createContext', 'resume-called']);
  resolveResume();
  assert.equal(await unlocking, 'ready');
  assert.equal(await driver.unlock(), 'ready');
  assert.equal(ctx!.resumeCalls, 1);

  await driver.close();
});

test('unlock maps blocked suspended contexts to locked before first run and suspended afterwards', async () => {
  let allowRunning = false;
  const ctx = createFakeAudioContext({
    initialState: 'suspended',
    onResume: async (activeCtx) => {
      if (allowRunning) activeCtx.state = 'running';
    },
  });
  const driver = createWebAudioDriver({ createContext: () => ctx });

  assert.equal(await driver.unlock(), 'locked');
  allowRunning = true;
  assert.equal(await driver.unlock(), 'ready');
  ctx.state = 'suspended';
  allowRunning = false;
  assert.equal(await driver.unlock(), 'suspended');

  await driver.close();
});

test('decode preserves caller ArrayBuffer, supports cancellation, and release prevents playback', async () => {
  const ctx = createFakeAudioContext({ duration: 4 });
  const driver = createWebAudioDriver({ createContext: () => ctx });
  const sourceBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const data = sourceBytes.buffer.slice(0);
  const decoded = await driver.decode(data, new Cancellation());

  assert.equal(ctx.lastDecodedInputDetached, true);
  assert.equal(data.byteLength, 8);
  assert.deepEqual(new Uint8Array(data), sourceBytes);

  driver.release(decoded);
  driver.release(decoded);
  assert.throws(() =>
    driver.startNow(decoded, { loop: false, gain: 1, onEnded() {} }),
  );

  let resolveSlow!: (value: { duration: number }) => void;
  const slowCtx = createFakeAudioContext({
    onDecode: () =>
      new Promise((resolve) => {
        resolveSlow = resolve;
      }),
  });
  const slowDriver = createWebAudioDriver({ createContext: () => slowCtx });
  const cancel = new Cancellation();
  const pending = slowDriver.decode(new ArrayBuffer(4), cancel);
  cancel.cancel(new Error('decode-cancelled'));
  await assert.rejects(pending, /decode-cancelled/);
  resolveSlow({ duration: 2 });
  await Promise.resolve();

  await driver.close();
  await slowDriver.close();
});

test('startNow starts synchronously and settles playbackRate offsets accurately across pause/resume and loop', async () => {
  const ctx = createFakeAudioContext({ initialState: 'running', duration: 10 });
  const driver = createWebAudioDriver({ createContext: () => ctx });
  const decoded = await driver.decode(new ArrayBuffer(8), new Cancellation());

  let endedCount = 0;
  const voice = driver.startNow(decoded, {
    loop: true,
    gain: 0.5,
    playbackRate: 1,
    onEnded() {
      endedCount++;
    },
  });
  assert.equal(ctx.sources.length, 1);
  assert.deepEqual(ctx.sources[0]!.startedOffsets, [0]);
  assert.equal(ctx.gains[0]!.gain.value, 0.5);

  ctx.currentTime = 2;
  voice.setPlaybackRate(2);
  assert.equal(voice.playbackRate, 2);
  assert.equal(ctx.sources[0]!.playbackRate.value, 2);
  assert.equal(voice.position, 2);

  ctx.currentTime = 4;
  voice.pause();
  // 暂停停掉旧节点不能误触 onEnded。
  assert.equal(endedCount, 0);
  assert.equal(voice.position, 6);

  ctx.currentTime = 10;
  voice.resume();
  assert.equal(ctx.sources.length, 2);
  assert.deepEqual(ctx.sources[1]!.startedOffsets, [6]);

  // 6 + (13 - 10) * 2 = 12，循环时长 10 取模后为 2。
  ctx.currentTime = 13;
  assert.equal(voice.position, 2);

  voice.pause();
  assert.equal(voice.position, 2);
  voice.resume();
  assert.deepEqual(ctx.sources[2]!.startedOffsets, [2]);

  voice.stop();
  assert.equal(endedCount, 0);

  // 非循环音轨自然结束只触发一次 onEnded。
  let onceEnded = 0;
  const oneShot = driver.startNow(decoded, {
    loop: false,
    gain: 1,
    onEnded() {
      onceEnded++;
    },
  });
  ctx.currentTime = 15;
  ctx.sources[3]!.triggerEnded();
  ctx.sources[3]!.triggerEnded();
  assert.equal(onceEnded, 1);
  oneShot.stop();

  await driver.close();
});

test('autoSuspendOnHidden suspends and resumes on visibilitychange and cleans up listener on close', async () => {
  const ctx = createFakeAudioContext({ initialState: 'running' });
  const doc = createFakeDocument();
  const driver = createWebAudioDriver({
    createContext: () => ctx,
    document: doc,
    autoSuspendOnHidden: true,
  });
  assert.equal(doc.listenerCount(), 1);
  assert.equal(await driver.unlock(), 'ready');

  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.emitVisibility();
  assert.equal(ctx.suspendCalls, 1);
  assert.equal(ctx.state, 'suspended');

  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.emitVisibility();
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(ctx.state, 'running');

  await driver.close();
  assert.equal(doc.listenerCount(), 0);
});

test('registerSource and playSource manage procedural audio tokens and close is idempotent', async () => {
  const ctx = createFakeAudioContext({ initialState: 'running' });
  const driver = createWebAudioDriver({ createContext: () => ctx });
  const synthToken = defineAudioSource<{ frequency: number }>('hit-synth');

  const events: string[] = [];
  let triggerSourceEnd!: () => void;
  const unregister = driver.registerSource(synthToken, ({ options, destination, onEnded }) => {
    events.push(`start:${options.frequency}:${destination.gain.value}`);
    triggerSourceEnd = onEnded;
    return {
      pause() {
        events.push('pause');
      },
      resume() {
        events.push('resume');
      },
      stop() {
        events.push('stop');
      },
    };
  });

  assert.equal(driver.hasSource(synthToken), true);
  let ended = 0;
  const voice = driver.playSource(synthToken, {
    gain: 0.75,
    options: { frequency: 440 },
    onEnded() {
      ended++;
    },
  });
  voice.setGain(0.4);
  assert.equal(ctx.gains[0]!.gain.value, 0.4);
  voice.pause();
  voice.resume();
  triggerSourceEnd();
  triggerSourceEnd();
  assert.equal(ended, 1);

  // 仍在播放的程序化音源必须在 driver.close() 时被停止并释放。
  driver.playSource(synthToken, { options: { frequency: 880 } });
  const closeA = driver.close();
  const closeB = driver.close();
  await closeA;
  await closeB;
  assert.equal(ctx.closeCalls, 1);
  assert.equal(driver.hasSource(synthToken), false);
  assert.deepEqual(events, ['start:440:0.75', 'pause', 'resume', 'start:880:1', 'stop']);

  unregister();
  assert.throws(() => driver.playSource(synthToken));
});

test('ProceduralAudioSourceContext exposes optional Web Audio synth node factories without unsafe casts', async () => {
  const synthCalls: string[] = [];
  const fakeCtx = createFakeAudioContext({ initialState: 'running' });
  const synthCtx = Object.assign(fakeCtx, {
    sampleRate: 44100,
    createOscillator() {
      synthCalls.push('oscillator');
      return {
        type: 'sine' as OscillatorType,
        frequency: {
          value: 440,
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        onended: null,
        connect() {},
        disconnect() {},
        start() {
          synthCalls.push('osc:start');
        },
        stop() {
          synthCalls.push('osc:stop');
        },
      };
    },
    createBiquadFilter() {
      synthCalls.push('filter');
      return {
        type: 'lowpass' as BiquadFilterType,
        frequency: { value: 1000 },
        Q: { value: 1 },
        connect() {},
        disconnect() {},
      };
    },
    createBuffer(channels: number, length: number, sampleRate: number) {
      synthCalls.push(`buffer:${channels}:${length}:${sampleRate}`);
      return { duration: length / sampleRate, sampleRate, length, numberOfChannels: channels };
    },
  });

  const driver = createWebAudioDriver({ createContext: () => synthCtx });
  await driver.unlock();
  const token = defineAudioSource('synth-fx');
  driver.registerSource(token, ({ context, destination }) => {
    const osc = context.createOscillator?.();
    const filter = context.createBiquadFilter?.();
    context.createBuffer?.(1, 256, context.sampleRate ?? 44100);
    osc?.connect(filter ?? destination);
    filter?.connect(destination);
    osc?.start();
    return () => osc?.stop();
  });

  const voice = driver.playSource(token);
  voice.stop();
  await driver.close();
  assert.deepEqual(synthCalls, ['oscillator', 'filter', 'buffer:1:256:44100', 'osc:start', 'osc:stop']);
});
