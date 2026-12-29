import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { Cancellation, Scope, type CancellationSignal } from '@xiaobaibaifqy/jingchuanchu-core';
import { defineAudioSource } from '@xiaobaibaifqy/jingchuanchu-core/audio';
import {
  createWebAudioDriver,
  type WebAudioBufferLike,
  type WebAudioBufferSourceLike,
  type WebAudioContextLike,
  type WebAudioGainNodeLike,
  type WebAudioNodeLike,
} from '@xiaobaibaifqy/jingchuanchu-browser/audio';
import {
  defineApplication,
  defineAssetGroup,
  defineComponent,
  mountApplication,
  mountComponent,
  type AssetEntries,
  type AssetGroupLease,
  type AudioDriver,
  type AudioError,
  type AudioVoice,
  type DecodedAudio,
} from '@xiaobaibaifqy/jingchuanchu-app/application';
import { AssetService } from '../packages/app/runtime/asset-service.js';
import { ComponentOwner } from '../packages/app/runtime/component-owner.js';
import { AudioService } from '../packages/app/runtime/audio.js';
import { AudioClipCache } from '../packages/app/runtime/audio-clips.js';
import { getComponentMount } from '../packages/app/runtime/component-runtime.js';

const SfxGroup = defineAssetGroup({
  name: 'sfx',
  entries: {
    hit: { kind: 'audio', url: '/hit.bin' },
    jump: { kind: 'audio', url: '/jump.bin' },
    coin: { kind: 'audio', url: '/coin.bin' },
    dash: { kind: 'audio', url: '/dash.bin' },
    icon: { kind: 'image', url: '/icon.png' },
  },
});

const VoiceGroup = defineAssetGroup({
  name: 'voices',
  entries: {
    line1: { kind: 'audio', url: '/line1.bin' },
    line2: { kind: 'audio', url: '/line2.bin' },
    bgm: { kind: 'audio', url: '/bgm.bin' },
  },
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

interface MockVoiceRecord {
  voice: AudioVoice & { playbackRate: number; setPlaybackRate(rate: number): void };
  readonly gains: number[];
  readonly rates: number[];
  readonly offsets: number[];
  loop: boolean;
  stops: number;
  pauses: number;
  resumes: number;
  end: () => void;
}

function createFakeDriver(options: {
  initialState?: 'locked' | 'ready' | 'suspended';
  decodeImpl?: (
    data: ArrayBuffer,
    signal: CancellationSignal,
    index: number,
  ) => Promise<DecodedAudio>;
  asyncStart?: boolean;
} = {}) {
  let state: 'locked' | 'ready' | 'suspended' = options.initialState ?? 'locked';
  let decodeCount = 0;
  let releaseCount = 0;
  let closeCount = 0;
  let activeDecodes = 0;
  let maxConcurrentDecodes = 0;
  const decodedInputs: ArrayBuffer[] = [];
  const voices: MockVoiceRecord[] = [];

  const driver: AudioDriver & {
    startNow(
      audio: DecodedAudio,
      startOptions: {
        readonly loop: boolean;
        readonly gain: number;
        readonly onEnded: () => void;
        readonly playbackRate?: number;
        readonly offset?: number;
      },
    ): AudioVoice;
  } = {
    async unlock() {
      state = 'ready';
      return state;
    },
    async decode(data, signal) {
      const index = ++decodeCount;
      activeDecodes++;
      maxConcurrentDecodes = Math.max(maxConcurrentDecodes, activeDecodes);
      decodedInputs.push(data);
      try {
        if (options.decodeImpl) {
          return await options.decodeImpl(data, signal, index);
        }
        return { id: index };
      } finally {
        activeDecodes--;
      }
    },
    start(audio, startOptions) {
      if (options.asyncStart) {
        return Promise.resolve(this.startNow(audio, startOptions));
      }
      return this.startNow(audio, startOptions);
    },
    startNow(_audio, startOptions) {
      let currentRate = startOptions.playbackRate ?? 1;
      const record: MockVoiceRecord = {
        voice: undefined!,
        gains: [startOptions.gain],
        rates: [currentRate],
        offsets: [startOptions.offset ?? 0],
        loop: startOptions.loop,
        stops: 0,
        pauses: 0,
        resumes: 0,
        end: startOptions.onEnded,
      };
      record.voice = {
        get playbackRate() {
          return currentRate;
        },
        setGain(value: number) {
          record.gains.push(value);
        },
        setPlaybackRate(rate: number) {
          currentRate = rate;
          record.rates.push(rate);
        },
        pause() {
          record.pauses++;
        },
        resume() {
          record.resumes++;
        },
        stop() {
          record.stops++;
        },
      };
      voices.push(record);
      return record.voice;
    },
    release() {
      releaseCount++;
    },
    close() {
      closeCount++;
    },
  };

  return {
    driver,
    voices,
    decodedInputs,
    stats: () => ({
      decodeCount,
      releaseCount,
      closeCount,
      activeDecodes,
      maxConcurrentDecodes,
    }),
  };
}

function createFakeLease<
  E extends AssetEntries = Record<string, { readonly kind: 'audio'; readonly url: string }>,
>(buffers: Record<string, ArrayBuffer>, onRelease?: () => void) {
  let releases = 0;
  const lease: AssetGroupLease<E> = {
    get(key) {
      return buffers[key as string] as never;
    },
    release() {
      releases++;
      onRelease?.();
    },
  };
  return {
    lease,
    releases: () => releases,
  };
}

function createServiceHarness(options: {
  initialState?: 'locked' | 'ready' | 'suspended';
  decodeImpl?: (
    data: ArrayBuffer,
    signal: CancellationSignal,
    index: number,
  ) => Promise<DecodedAudio>;
  maxEffects?: number;
  effectPolicy?: 'drop-new' | 'drop-oldest';
  asyncStart?: boolean;
} = {}) {
  const scope = new Scope();
  const owner = new ComponentOwner();
  const errors: AudioError[] = [];
  const fake = createFakeDriver(options);
  const assets = new AssetService(
    {
      transport: () => ({
        async load() {
          return new ArrayBuffer(8);
        },
      }),
    },
    (error) => {
      throw error;
    },
  );
  owner.scope.own(() => assets.dispose());
  const service = new AudioService({
    scope,
    driver: fake.driver,
    assets: assets.forOwner(owner),
    ...(options.maxEffects !== undefined ? { maxEffects: options.maxEffects } : {}),
    ...(options.effectPolicy !== undefined ? { effectPolicy: options.effectPolicy } : {}),
    onError: (error) => errors.push(error),
  });
  return {
    scope,
    owner,
    assets: assets.forOwner(owner),
    service,
    fake,
    errors,
  };
}

test('gate 7: resident AudioBank triggers 1,000 plays with only 1 decode and 0 premature releases', async () => {
  const h = createServiceHarness({ initialState: 'ready', maxEffects: 4 });
  await h.service.mixer.unlock();
  const hitBuffer = new ArrayBuffer(16);
  const fakeLease = createFakeLease<typeof SfxGroup['entries']>({ hit: hitBuffer });

  const bank = h.service.prepare(fakeLease.lease, { group: SfxGroup, keys: ['hit'] });
  await settle();
  assert.equal(bank.status(), 'ready');
  assert.equal(h.fake.stats().decodeCount, 1);
  assert.deepEqual(h.service.getClipRefCounts(hitBuffer), { pins: 1, voices: 0, pending: 0 });

  for (let i = 0; i < 1000; i++) {
    const result = bank.playNow('hit');
    assert.equal(result.status, 'played');
    assert.equal(h.service.getClipRefCounts(hitBuffer)?.pins, 1);
    assert.equal(h.service.getClipRefCounts(hitBuffer)?.voices, 1);
    h.fake.voices[i]!.end();
    assert.equal(h.service.getClipRefCounts(hitBuffer)?.voices, 0);
  }

  assert.equal(h.fake.stats().decodeCount, 1);
  assert.equal(h.fake.stats().releaseCount, 0);
  assert.equal(fakeLease.releases(), 0);

  bank.dispose();
  assert.equal(bank.status(), 'disposed');
  assert.equal(h.fake.stats().releaseCount, 1);
  assert.equal(fakeLease.releases(), 1);
  h.scope.dispose();
  h.owner.dispose();
});

test('locked prepare returns synchronously as waiting-unlock, unlock() batch decodes with bounded concurrency, and bytes stay intact', async () => {
  const resolvers: Array<() => void> = [];
  const h = createServiceHarness({
    initialState: 'locked',
    decodeImpl: (data, _signal, index) => {
      // 模拟宿主解码器污染入参缓冲，验证原始缓冲字节未被改动。
      new Uint8Array(data)[0] = 0xff;
      return new Promise((resolve) => {
        resolvers.push(() => resolve({ id: index }));
      });
    },
  });

  const buffers = {
    hit: new Uint8Array([1, 2, 3, 4]).buffer,
    jump: new Uint8Array([5, 6, 7, 8]).buffer,
    coin: new Uint8Array([9, 10, 11, 12]).buffer,
    dash: new Uint8Array([13, 14, 15, 16]).buffer,
  };
  const fakeLease = createFakeLease<typeof SfxGroup['entries']>(buffers);

  // prepare 必须同步返回 AudioBank 实例，而非 Promise。
  const bank = h.service.prepare(fakeLease.lease, { group: SfxGroup });
  assert.equal(typeof (bank as unknown as PromiseLike<unknown>).then, 'undefined');
  assert.equal(bank.status(), 'waiting-unlock');
  assert.equal(bank.getEntryState('hit'), 'waiting-unlock');
  assert.equal(bank.getEntryState('jump'), 'waiting-unlock');
  assert.equal(bank.getEntryState('coin'), 'waiting-unlock');
  assert.equal(bank.getEntryState('dash'), 'waiting-unlock');
  assert.equal(h.fake.stats().decodeCount, 0);
  assert.deepEqual(bank.playNow('hit'), { status: 'blocked', reason: 'locked' });

  // 解锁后后台 DecodeQueue 默认并发 2 自动启动解码。
  const unlocked = await h.service.mixer.unlock();
  assert.deepEqual(unlocked, { status: 'ready' });
  await settle();
  assert.equal(bank.status(), 'decoding');
  assert.equal(h.fake.stats().activeDecodes, 2);
  assert.equal(h.fake.stats().maxConcurrentDecodes, 2);
  assert.equal(bank.stats().decoding, 2);
  assert.equal(bank.stats().queued, 2);

  // 解码中 playNow 同步返回 not-ready，绝不隐式排队。
  assert.deepEqual(bank.playNow('hit'), { status: 'blocked', reason: 'not-ready' });

  // 完成第一批解码，自动拉起第二批 2 个。
  resolvers.shift()!();
  resolvers.shift()!();
  await settle();
  assert.equal(bank.getEntryState('hit'), 'ready');
  assert.equal(bank.getEntryState('jump'), 'ready');
  assert.equal(h.fake.stats().activeDecodes, 2);
  assert.equal(h.fake.stats().maxConcurrentDecodes, 2);
  assert.equal(h.fake.voices.length, 0);

  // 完成第二批解码，全部 ready。
  resolvers.shift()!();
  resolvers.shift()!();
  await settle();
  assert.equal(bank.status(), 'ready');
  assert.equal(bank.stats().ready, 4);
  assert.equal(new Uint8Array(buffers.hit)[0], 1);
  assert.equal(new Uint8Array(buffers.dash)[0], 13);

  const played = bank.playNow('hit');
  assert.equal(played.status, 'played');
  bank.dispose();
  h.scope.dispose();
  h.owner.dispose();
});

test('play() takes fast sync path when ready and enforces maxDelayMs timeout when decoding', async () => {
  let finishDecode!: (decoded: DecodedAudio) => void;
  const h = createServiceHarness({
    initialState: 'ready',
    decodeImpl: () =>
      new Promise((resolve) => {
        finishDecode = resolve;
      }),
  });
  await h.service.mixer.unlock();
  const fakeLease = createFakeLease<typeof SfxGroup['entries']>({ hit: new ArrayBuffer(4) });
  const bank = h.service.prepare(fakeLease.lease, { group: SfxGroup, keys: ['hit'] });
  await settle();
  assert.equal(bank.getEntryState('hit'), 'decoding');

  const timedOut = await bank.play('hit', { maxDelayMs: 15 });
  assert.deepEqual(timedOut, { status: 'blocked', reason: 'timeout' });

  const waiting = bank.play('hit', { maxDelayMs: 200 });
  finishDecode({ id: 1 });
  const resolved = await waiting;
  assert.equal(resolved.status, 'played');

  // 已就绪条目走同步快路径：调用 play() 的同一同步栈内已经起音。
  const beforeCount = h.fake.voices.length;
  const fastPromise = bank.play('hit');
  assert.equal(h.fake.voices.length, beforeCount + 1);
  assert.equal((await fastPromise).status, 'played');

  bank.dispose();
  h.scope.dispose();
  h.owner.dispose();
});

test('three-counter cache (pins + voices + pending) defers decoded and lease release until last active reference finishes', async () => {
  const scope = new Scope();
  const owner = new ComponentOwner();
  const data = new ArrayBuffer(8);
  let loads = 0;
  let decodes = 0;
  let decodedReleased = 0;
  let finishDecode!: (clip: DecodedAudio) => void;

  const assets = new AssetService(
    {
      transport: () => ({
        async load() {
          loads++;
          return data;
        },
      }),
    },
    (error) => {
      throw error;
    },
  );
  owner.scope.own(() => assets.dispose());

  const driver: AudioDriver = {
    unlock: async () => 'ready',
    decode: () => {
      decodes++;
      return new Promise((resolve) => {
        finishDecode = resolve;
      });
    },
    start() {
      throw new Error('not used');
    },
    release() {
      decodedReleased++;
    },
    close() {},
  };

  const cache = new AudioClipCache(driver, scope);
  const pin = cache.pin(data, { group: 'sfx', key: 'hit' });
  const pin2 = cache.pin(data, { group: 'sfx', key: 'hit' });
  const waiter = cache.load(assets.forOwner(owner), SfxGroup, 'hit', new Cancellation());
  await settle();

  assert.equal(decodes, 1);
  assert.equal(loads, 1);
  assert.deepEqual(cache.getRefCounts(data), { pins: 2, voices: 0, pending: 1 });

  finishDecode({ id: 99 });
  const loadedLease = await waiter;
  assert.deepEqual(cache.getRefCounts(data), { pins: 2, voices: 1, pending: 0 });

  // 释放第一个 pin 后仍有 pins = 1、voices = 1。
  pin2.release();
  assert.equal(decodedReleased, 0);
  assert.deepEqual(cache.getRefCounts(data), { pins: 1, voices: 1, pending: 0 });

  // 解除最后一个 pin 后仍有 voices = 1，绝不释放 decoded。
  let retired = 0;
  pin.release(() => retired++);
  assert.equal(decodedReleased, 0);
  assert.equal(retired, 0);
  assert.deepEqual(cache.getRefCounts(data), { pins: 0, voices: 1, pending: 0 });

  // 最后一个 voice 释放后三计数器全部归零，立即释放 decoded 并触发 onRetired。
  loadedLease.release();
  assert.equal(decodedReleased, 1);
  assert.equal(retired, 1);
  assert.equal(cache.getRefCounts(data), undefined);

  scope.dispose();
  owner.dispose();
});

test('bank.dispose() cancels unstarted decodes and defers lease/decoded release while bank voice is still active', async () => {
  const h = createServiceHarness({ initialState: 'locked' });
  const hitBuf = new ArrayBuffer(4);
  const jumpBuf = new ArrayBuffer(4);
  const fakeLease = createFakeLease<typeof SfxGroup['entries']>({ hit: hitBuf, jump: jumpBuf });

  // locked 期间直接 dispose：绝不触发任何 decode。
  const lockedBank = h.service.prepare(fakeLease.lease, { group: SfxGroup, keys: ['hit', 'jump'] });
  lockedBank.dispose();
  await h.service.mixer.unlock();
  await settle();
  assert.equal(h.fake.stats().decodeCount, 0);
  assert.equal(fakeLease.releases(), 1);

  // 已就绪银行在有活跃 voice 时 dispose：延迟释放 decoded 和 lease，直至 voice 自然结束。
  const lease2 = createFakeLease<typeof SfxGroup['entries']>({ hit: hitBuf });
  const activeBank = h.service.prepare(lease2.lease, { group: SfxGroup, keys: ['hit'] });
  await settle();
  const played = activeBank.playNow('hit');
  assert.equal(played.status, 'played');
  activeBank.dispose();
  assert.equal(h.fake.stats().releaseCount, 0);
  assert.equal(lease2.releases(), 0);
  assert.equal(h.fake.voices[0]!.stops, 0);

  h.fake.voices[0]!.end();
  assert.equal(h.fake.stats().releaseCount, 1);
  assert.equal(lease2.releases(), 1);

  h.scope.dispose();
  h.owner.dispose();
});

test('dedupKey/dedupWindowMs, exclusiveKey, overflow policies and gain multiplier work together', async () => {
  let now = 100;
  const h = createServiceHarness({ initialState: 'ready', maxEffects: 16 });
  await h.service.mixer.unlock();
  const lease = createFakeLease({
    hit: new ArrayBuffer(4),
    line1: new ArrayBuffer(4),
    line2: new ArrayBuffer(4),
  });
  const bank = h.service.prepare(lease.lease, {
    keys: ['hit', 'line1', 'line2'],
    maxVoices: 2,
    overflow: 'drop-new',
    now: () => now,
  });
  await settle();

  // dedupKey + dedupWindowMs：窗口内拦截，过窗放行，且不误杀已有 exclusiveKey 语音。
  const firstHit = bank.playNow('hit', { dedupKey: 'hit-sfx', dedupWindowMs: 80, gain: 0.5 });
  assert.equal(firstHit.status, 'played');
  h.service.mixer.setVolume('master', 0.5);
  h.service.mixer.setVolume('effects', 0.8);
  assert.ok(Math.abs(h.fake.voices[0]!.gains.at(-1)! - 0.2) < 1e-9);
  if (firstHit.status === 'played') {
    firstHit.playback.setGain(0.25);
    assert.ok(Math.abs(h.fake.voices[0]!.gains.at(-1)! - 0.1) < 1e-9);
  }
  now = 150;
  assert.deepEqual(bank.playNow('hit', { dedupKey: 'hit-sfx', dedupWindowMs: 80 }), {
    status: 'blocked',
    reason: 'dedup',
  });

  // exclusiveKey：停旧播新。
  const voice1 = bank.playNow('line1', { exclusiveKey: 'hero-voice' });
  assert.equal(voice1.status, 'played');
  // 已达 maxVoices = 2，drop-new 拦截非抢占的新播放。
  assert.deepEqual(bank.playNow('hit', { overflow: 'drop-new' }), {
    status: 'blocked',
    reason: 'limit',
  });
  // 抢占 hero-voice：先停旧语音释放槽位，再播新语音成功。
  const voice2 = bank.playNow('line2', { exclusiveKey: 'hero-voice' });
  assert.equal(voice2.status, 'played');
  assert.equal(h.fake.voices[1]!.stops, 1);

  // drop-oldest 淘汰最老的 firstHit 语音。
  now = 250;
  const third = bank.playNow('hit', { overflow: 'drop-oldest', dedupKey: 'hit-sfx', dedupWindowMs: 80 });
  assert.equal(third.status, 'played');
  assert.equal(h.fake.voices[0]!.stops, 1);

  bank.dispose();
  h.scope.dispose();
  h.owner.dispose();
});

test('playbackRate and runtime setPlaybackRate integrate with createWebAudioDriver and procedural playSource respects mixer', async () => {
  let fakeNow = 0;
  const createdSources: Array<{
    playbackRate: { value: number; calls: Array<{ value: number; time: number }> };
    loop: boolean;
    startedOffsets: number[];
    stopped: number;
  }> = [];
  const createdGains: Array<{ gain: { value: number }; connected: boolean }> = [];
  let sourceStopped = 0;

  const mockCtx: WebAudioContextLike = {
    state: 'suspended',
    get currentTime() {
      return fakeNow;
    },
    destination: { connect() {}, disconnect() {} } as WebAudioNodeLike,
    async resume() {
      (mockCtx as { state: AudioContextState }).state = 'running';
    },
    async suspend() {
      (mockCtx as { state: AudioContextState }).state = 'suspended';
    },
    async close() {
      (mockCtx as { state: AudioContextState }).state = 'closed';
    },
    async decodeAudioData() {
      return { duration: 10 } satisfies WebAudioBufferLike;
    },
    createBufferSource() {
      const rateCalls: Array<{ value: number; time: number }> = [];
      const rec = {
        playbackRate: {
          value: 1,
          calls: rateCalls,
        },
        loop: false,
        startedOffsets: [] as number[],
        stopped: 0,
      };
      createdSources.push(rec);
      const node: WebAudioBufferSourceLike = {
        buffer: null,
        get loop() {
          return rec.loop;
        },
        set loop(v) {
          rec.loop = v;
        },
        playbackRate: {
          get value() {
            return rec.playbackRate.value;
          },
          set value(v) {
            rec.playbackRate.value = v;
          },
          setValueAtTime(v, t) {
            rateCalls.push({ value: v, time: t });
          },
        },
        onended: null,
        connect() {},
        disconnect() {},
        start(_when = 0, offset = 0) {
          rec.startedOffsets.push(offset);
        },
        stop() {
          rec.stopped++;
        },
      };
      return node;
    },
    createGain() {
      const rec = { gain: { value: 1 }, connected: false };
      createdGains.push(rec);
      return {
        gain: rec.gain,
        connect() {
          rec.connected = true;
        },
        disconnect() {
          rec.connected = false;
        },
      } satisfies WebAudioGainNodeLike;
    },
  };

  const webDriver = createWebAudioDriver({ createContext: () => mockCtx });
  const LaserSource = defineAudioSource<{ readonly pitch: number }>('laser');
  const unregister = webDriver.registerSource(LaserSource, ({ destination, options }) => {
    destination.gain.value = destination.gain.value * options.pitch;
    return () => {
      sourceStopped++;
    };
  });

  const scope = new Scope();
  const owner = new ComponentOwner();
  const assets = new AssetService(
    {
      transport: () => ({
        async load() {
          return new ArrayBuffer(4);
        },
      }),
    },
    (error) => {
      throw error;
    },
  );
  owner.scope.own(() => assets.dispose());
  const service = new AudioService({
    scope,
    driver: webDriver,
    assets: assets.forOwner(owner),
  });

  const lease = createFakeLease<typeof VoiceGroup['entries']>({ bgm: new ArrayBuffer(8) });
  const bank = service.prepare(lease.lease, { group: VoiceGroup, keys: ['bgm'], channel: 'music' });
  await service.mixer.unlock();
  await settle();
  assert.equal(bank.status(), 'ready');

  const played = bank.playNow('bgm', { playbackRate: 1.5, offset: 1 });
  assert.equal(played.status, 'played');
  assert.equal(createdSources[0]!.playbackRate.value, 1.5);
  assert.equal(createdSources[0]!.startedOffsets[0], 1);
  if (played.status === 'played') {
    assert.equal(played.playback.playbackRate, 1.5);
    fakeNow = 2;
    played.playback.setPlaybackRate(2);
    assert.equal(played.playback.playbackRate, 2);
    assert.equal(createdSources[0]!.playbackRate.value, 2);
    assert.deepEqual(createdSources[0]!.playbackRate.calls.at(-1), { value: 2, time: 2 });
    assert.throws(() => played.playback.setPlaybackRate(0), /playbackRate/);
  }

  // 程序化音源接入 AudioMixer 分组增益与静音控制。
  service.mixer.setVolume('master', 0.5);
  service.mixer.setVolume('effects', 0.6);
  const synth = service.playSource(LaserSource, { options: { pitch: 1 }, gain: 0.5 });
  assert.equal(synth.status, 'played');
  const synthGain = createdGains.at(-1)!;
  assert.ok(Math.abs(synthGain.gain.value - 0.15) < 1e-9);
  service.mixer.setMuted(true);
  assert.equal(synthGain.gain.value, 0);
  service.mixer.setMuted(false);
  assert.ok(Math.abs(synthGain.gain.value - 0.15) < 1e-9);

  unregister();
  const missing = service.playSource(LaserSource, { options: { pitch: 1 } });
  assert.equal(missing.status, 'failed');

  scope.dispose();
  owner.dispose();
  assert.equal(sourceStopped, 1);
});

test('owner scope exit automatically disposes component AudioBank, cancels queued decodes and stops voices without affecting siblings', async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  const host = document.createElement('div');
  document.body.append(host);

  const fake = createFakeDriver({ initialState: 'ready' });
  const hitBuf = new ArrayBuffer(4);
  const jumpBuf = new ArrayBuffer(4);
  let parent!: ComponentOwner;

  const Root = defineComponent({
    selector: 'bank-owner-root',
    $template: '',
    onMount(c) {
      parent = getComponentMount(c.scope)!.owner;
    },
  });
  const Child = defineComponent({
    selector: 'bank-owner-child',
    $template: '',
    setup(c) {
      return { audio: c.audio };
    },
  });

  const app = await mountApplication(
    host,
    defineApplication({
      root: Root,
      assets: {
        transport: () => ({
          async load() {
            return hitBuf;
          },
        }),
      },
      audio: {
        driver: () => fake.driver,
      },
    }),
  );
  await app.audio!.unlock();

  const nodeA = document.createElement('div');
  const nodeB = document.createElement('div');
  host.append(nodeA, nodeB);
  const a = mountComponent(nodeA, Child, { owner: parent });
  const b = mountComponent(nodeB, Child, { owner: parent });

  const leaseA = createFakeLease<typeof SfxGroup['entries']>({ hit: hitBuf, jump: jumpBuf });
  const leaseB = createFakeLease<typeof SfxGroup['entries']>({ hit: hitBuf });
  const bankA = a.exposed.audio.prepare(leaseA.lease, { group: SfxGroup, keys: ['hit', 'jump'] });
  const bankB = b.exposed.audio.prepare(leaseB.lease, { group: SfxGroup, keys: ['hit'] });
  await settle();

  assert.equal(bankA.playNow('hit').status, 'played');
  assert.equal(bankB.playNow('hit').status, 'played');
  assert.equal(fake.stats().decodeCount, 2);

  // 卸载组件 A：停止 A 的语音并释放 A 的 bank，不影响 B 的播放与共享 decoded。
  a.dispose();
  assert.equal(bankA.status(), 'disposed');
  assert.equal(fake.voices[0]!.stops, 1);
  assert.equal(fake.voices[1]!.stops, 0);
  assert.equal(leaseA.releases(), 1);
  assert.equal(fake.stats().releaseCount, 1); // jump 仅 A 持有，已释放；hit 仍被 B 持有。

  b.dispose();
  assert.equal(bankB.status(), 'disposed');
  assert.equal(fake.voices[1]!.stops, 1);
  assert.equal(leaseB.releases(), 1);
  assert.equal(fake.stats().releaseCount, 2);

  app.dispose();
});

test('P1-09: AudioBank resumes pumping remaining queued decodes after mixer transitions suspended -> unlock -> ready', async () => {
  const resolvers: Array<() => void> = [];
  let nextUnlockState: 'ready' | 'suspended' = 'ready';
  const h = createServiceHarness({
    initialState: 'ready',
    decodeImpl: (_data, _signal, index) =>
      new Promise((resolve) => {
        resolvers.push(() => resolve({ id: index }));
      }),
  });
  h.fake.driver.unlock = async () => nextUnlockState;

  await h.service.mixer.unlock();
  assert.equal(h.service.mixer.state(), 'ready');

  const buffers = {
    hit: new ArrayBuffer(4),
    jump: new ArrayBuffer(4),
    coin: new ArrayBuffer(4),
    dash: new ArrayBuffer(4),
  };
  const fakeLease = createFakeLease<typeof SfxGroup['entries']>(buffers);
  const bank = h.service.prepare(fakeLease.lease, { group: SfxGroup, concurrency: 2 });
  await settle();

  assert.equal(bank.status(), 'decoding');
  assert.equal(bank.stats().decoding, 2);
  assert.equal(bank.stats().queued, 2);
  assert.equal(h.fake.stats().activeDecodes, 2);

  // Mixer 转入 suspended 后，前 2 个进行中解码完成；剩余 2 个条目停留在 queued 状态。
  nextUnlockState = 'suspended';
  const suspended = await h.service.mixer.unlock();
  assert.deepEqual(suspended, { status: 'blocked', reason: 'suspended' });
  assert.equal(h.service.mixer.state(), 'suspended');

  resolvers.shift()!();
  resolvers.shift()!();
  await settle();
  assert.equal(bank.stats().ready, 2);
  assert.equal(bank.stats().queued, 2);
  assert.equal(bank.stats().decoding, 0);
  assert.equal(h.fake.stats().activeDecodes, 0);

  // 再次 unlock 恢复 ready：即使没有 waiting-unlock 条目，也必须重泵剩余 queued 解码任务。
  nextUnlockState = 'ready';
  const resumed = await h.service.mixer.unlock();
  assert.deepEqual(resumed, { status: 'ready' });
  await settle();
  assert.equal(bank.stats().decoding, 2);
  assert.equal(bank.stats().queued, 0);
  assert.equal(h.fake.stats().activeDecodes, 2);

  resolvers.shift()!();
  resolvers.shift()!();
  await settle();
  assert.equal(bank.status(), 'ready');
  assert.equal(bank.stats().ready, 4);
  assert.equal(bank.playNow('coin').status, 'played');
  assert.equal(bank.playNow('dash').status, 'played');

  bank.dispose();
  h.scope.dispose();
  h.owner.dispose();
});
