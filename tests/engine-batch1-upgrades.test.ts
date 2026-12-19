import assert from 'node:assert/strict';
import test from 'node:test';
import { Cancellation } from '@xiaobaibaifqy/jingchuanchu-core';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  ActiveCamera2D,
  Camera2D,
  Position2D,
  Sprite2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import { Collider2D, detectCollisions } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import { defineAssetGroup } from '../packages/app/runtime/assets.js';
import { AssetLoader } from '../packages/app/runtime/asset-loader.js';
import { createImageTransport } from '../templates/browser/src/app/image-transport.js';
import { mockWebGL2 } from './fixtures/webgl2.js';

test('detectCollisions uses 2D spatial hash for >64 vertical-column entities accurately', () => {
  const world = new World();
  try {
    // 100 vertical-column non-overlapping bullets (same X = 100, spaced by 40px on Y)
    for (let i = 0; i < 100; i++) {
      const e = world.create();
      world.set(e, Position2D, { x: 100, y: i * 40 });
      world.set(e, Collider2D, { kind: 'circle', radius: 6, group: 1, mask: 2 });
    }
    // Player overlapping exactly bullet #50 (y = 2000)
    const player = world.create();
    world.set(player, Position2D, { x: 102, y: 2000 });
    world.set(player, Collider2D, { kind: 'circle', radius: 8, group: 2, mask: 1 });

    // Oversized wall spanning many cells, only intersecting bullet #0
    const wall = world.create();
    world.set(wall, Position2D, { x: -500, y: -5 });
    world.set(wall, Collider2D, { kind: 'rect', width: 1200, height: 10, group: 2, mask: 1 });

    const pairs = detectCollisions(world);
    assert.equal(pairs.length, 2);
    const indexes = pairs.map((p) => [p.a.index, p.b.index]).sort((a, b) => a[0]! - b[0]!);
    assert.deepEqual(indexes, [
      [0, wall.index],
      [50, player.index],
    ]);
  } finally {
    world.dispose();
  }
});

test('ActiveCamera2D resource token stores and retrieves Camera2D on World', () => {
  const world = new World();
  try {
    assert.equal(world.hasResource(ActiveCamera2D), false);
    const camera = new Camera2D(120, 45, 1.5);
    world.setResource(ActiveCamera2D, camera);
    assert.equal(world.hasResource(ActiveCamera2D), true);
    assert.equal(world.getResource(ActiveCamera2D), camera);
  } finally {
    world.dispose();
  }
});

test('WebGL 2 retains unused textures for configured textureTtlFrames', () => {
  const canvas = Object.assign(new EventTarget(), {
    width: 300,
    height: 150,
    ownerDocument: { defaultView: null, createElement: () => ({ width: 0, height: 0 }) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 150 }),
  }) as unknown as HTMLCanvasElement;
  const mock = mockWebGL2(canvas);
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: () => mock.gl,
  });

  const renderer = createWebGL2Renderer(canvas, 100, 50, 1, { textureTtlFrames: 2 });
  const world = new World();
  try {
    const img = {
      [Symbol.toStringTag]: 'HTMLImageElement',
      naturalWidth: 16,
      naturalHeight: 8,
    } as unknown as HTMLImageElement;
    const entity = world.create();
    world.set(entity, Sprite2D, { image: img, width: 16, height: 8, layer: 0 });
    renderer.drawWorld(world);
    assert.equal(mock.uploads.length, 1);

    world.destroy(entity);
    renderer.drawWorld(world);
    renderer.drawWorld(world);
    assert.equal(mock.deletedTextures.length, 0);

    renderer.drawWorld(world);
    assert.equal(mock.deletedTextures.length, 1);
  } finally {
    world.dispose();
    renderer.dispose();
  }
});

test('createImageTransport awaits image.decode() before resolving', async () => {
  let decodeResolved = false;
  let triggerDecode!: () => void;
  const fakeImage = {
    naturalWidth: 32,
    naturalHeight: 32,
    onload: null as null | (() => void),
    onerror: null as null | (() => void),
    decode() {
      return new Promise<void>((resolve) => {
        triggerDecode = () => {
          decodeResolved = true;
          resolve();
        };
      });
    },
    set src(_value: string) {
      queueMicrotask(() => fakeImage.onload?.());
    },
  };

  const transport = createImageTransport(() => fakeImage as unknown as HTMLImageElement);
  const cancel = new Cancellation();
  const promise = transport.load({ kind: 'image', url: '/hero.png' }, cancel);

  await Promise.resolve();
  await Promise.resolve();
  assert.equal(decodeResolved, false);
  triggerDecode();
  const loaded = (await promise) as { width: number; height: number };
  assert.equal(decodeResolved, true);
  assert.deepEqual({ width: loaded.width, height: loaded.height }, { width: 32, height: 32 });
});

test('AssetLoader schedules high-priority jobs ahead of low-priority queued jobs', async () => {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const loader = new AssetLoader(
    {
      load(entry) {
        started.push(entry.url);
        return new Promise<unknown>((resolve) => {
          gates.set(entry.url, () => resolve({ ok: entry.url }));
        });
      },
    },
    { concurrency: 1 },
  );

  const g1 = defineAssetGroup({
    name: 'first',
    entries: { a: { kind: 'json', url: '/a', parse: (v: unknown) => v } },
  });
  const gLow = defineAssetGroup({
    name: 'low',
    entries: { b: { kind: 'json', url: '/b', parse: (v: unknown) => v } },
  });
  const gHigh = defineAssetGroup({
    name: 'high',
    entries: { c: { kind: 'json', url: '/c', parse: (v: unknown) => v } },
  });

  try {
    const b1 = loader.start(g1, { priority: 'normal' });
    const bLow = loader.start(gLow, { priority: 'low' });
    const bHigh = loader.start(gHigh, { priority: 'high' });

    // /a occupies the single concurrency slot; /b (low) and /c (high) are queued.
    assert.deepEqual(started, ['/a']);
    gates.get('/a')!();
    await b1.ready;

    // /c (high) must dequeue before /b (low).
    assert.deepEqual(started, ['/a', '/c']);
    gates.get('/c')!();
    await bHigh.ready;

    assert.deepEqual(started, ['/a', '/c', '/b']);
    gates.get('/b')!();
    await bLow.ready;

    b1.release();
    bHigh.release();
    bLow.release();
  } finally {
    loader.dispose();
  }
});

test('AssetLoader promotes queued shared asset when a higher-priority request arrives before start', async () => {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const loader = new AssetLoader(
    {
      load(entry) {
        started.push(entry.url);
        return new Promise<unknown>((resolve) => {
          gates.set(entry.url, () => resolve({ ok: entry.url }));
        });
      },
    },
    { concurrency: 1 },
  );

  const parse = (value: unknown) => value;
  const gHold = defineAssetGroup({
    name: 'hold',
    entries: { hold: { kind: 'json', url: '/hold', parse } },
  });
  const gWanted = defineAssetGroup({
    name: 'wanted',
    entries: { wanted: { kind: 'json', url: '/wanted', parse } },
  });
  const gNormal = defineAssetGroup({
    name: 'normal',
    entries: { normal: { kind: 'json', url: '/normal', parse } },
  });
  const gCancel = defineAssetGroup({
    name: 'cancel-promoted',
    entries: { target: { kind: 'json', url: '/cancel-promoted', parse } },
  });

  try {
    const hold = loader.start(gHold, { priority: 'normal' });
    const lowWanted = loader.start(gWanted, { priority: 'low' });
    const normal = loader.start(gNormal, { priority: 'normal' });
    const highWanted = loader.start(gWanted, { priority: 'high' });

    assert.deepEqual(started, ['/hold']);
    gates.get('/hold')!();
    await hold.ready;

    // /wanted 已提升为 high，必须在 /normal 之前启动。
    assert.deepEqual(started, ['/hold', '/wanted']);
    gates.get('/wanted')!();
    const [lowLease, highLease] = await Promise.all([lowWanted.ready, highWanted.ready]);
    assert.equal(lowLease.get('wanted'), highLease.get('wanted'));

    assert.deepEqual(started, ['/hold', '/wanted', '/normal']);
    // 在 /normal 占用并发槽期间，验证已提升任务在全部持有者取消后不会启动。
    const lowCancel = loader.start(gCancel, { priority: 'low' });
    const highCancel = loader.start(gCancel, { priority: 'high' });
    const lowCancelled = assert.rejects(lowCancel.ready, /cancel/);
    const highCancelled = assert.rejects(highCancel.ready, /cancel/);
    lowCancel.release();
    highCancel.release();
    await Promise.all([lowCancelled, highCancelled]);

    gates.get('/normal')!();
    await normal.ready;

    // 确认 /wanted 仅加载一次且已取消的提升任务未启动。
    assert.deepEqual(started, ['/hold', '/wanted', '/normal']);

    hold.release();
    lowWanted.release();
    highWanted.release();
    normal.release();
  } finally {
    loader.dispose();
  }
});
