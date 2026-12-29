import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancellation, Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  createBrowserAssetTransport,
  type BrowserImageBitmapLike,
  type BrowserImageElementLike,
} from '@xiaobaibaifqy/jingchuanchu-browser/assets';
import {
  fromAbortSignal,
  toAbortSignal,
} from '@xiaobaibaifqy/jingchuanchu-browser/cancellation';
import {
  DEFAULT_MAX_PIXEL_RATIO,
  resolveRenderResolution,
} from '@xiaobaibaifqy/jingchuanchu-browser/surface';
import type { AssetTransport } from '../packages/app/runtime/asset-types.js';

test('toAbortSignal bridges cancellation across body lifetime and cleans up idempotently', () => {
  const already = new Cancellation();
  already.cancel(new Error('already-aborted'));
  const immediate = toAbortSignal(already);
  assert.equal(immediate.signal.aborted, true);
  assert.equal((immediate.signal.reason as Error).message, 'already-aborted');
  immediate.dispose();
  immediate.dispose();

  const live = new Cancellation();
  const bridge = toAbortSignal(live);
  assert.equal(bridge.signal.aborted, false);
  bridge.dispose();
  bridge.dispose();
  live.cancel(new Error('after-dispose'));
  assert.equal(bridge.signal.aborted, false);

  const active = new Cancellation();
  const activeBridge = toAbortSignal(active);
  active.cancel(new Error('in-flight'));
  assert.equal(activeBridge.signal.aborted, true);
  assert.equal((activeBridge.signal.reason as Error).message, 'in-flight');
  activeBridge.dispose();
});

test('fromAbortSignal bridges AbortSignal and unsubscribes automatically with Scope', () => {
  const aborted = new AbortController();
  aborted.abort(new Error('native-aborted'));
  const immediate = fromAbortSignal(aborted.signal);
  assert.equal(immediate.signal.aborted, true);
  assert.equal((immediate.signal.reason as Error).message, 'native-aborted');
  immediate.dispose();

  const controller = new AbortController();
  const scope = new Scope();
  const scoped = fromAbortSignal(controller.signal, scope);
  assert.equal(scoped.signal.aborted, false);
  scope.dispose();
  controller.abort(new Error('too-late'));
  assert.equal(scoped.signal.aborted, false);

  const closedScope = new Scope();
  closedScope.dispose();
  const neverSubscribed = new AbortController();
  const detached = fromAbortSignal(neverSubscribed.signal, closedScope);
  neverSubscribed.abort(new Error('ignored'));
  assert.equal(detached.signal.aborted, false);

  const live = new AbortController();
  const bridged = fromAbortSignal(live.signal);
  live.abort(new Error('cancelled-now'));
  assert.equal(bridged.signal.aborted, true);
  assert.equal((bridged.signal.reason as Error).message, 'cancelled-now');
  bridged.dispose();
});

test('resolveRenderResolution clamps DPR by default 2, allows custom cap/fixed ratio, and guards zero/non-finite sizes', () => {
  assert.equal(DEFAULT_MAX_PIXEL_RATIO, 2);

  assert.deepEqual(
    resolveRenderResolution({ cssWidth: 400, cssHeight: 300, devicePixelRatio: 3 }),
    {
      cssWidth: 400,
      cssHeight: 300,
      devicePixelRatio: 3,
      maxPixelRatio: 2,
      pixelRatio: 2,
      bufferWidth: 800,
      bufferHeight: 600,
      active: true,
    },
  );

  assert.deepEqual(
    resolveRenderResolution({
      cssWidth: 400,
      cssHeight: 300,
      devicePixelRatio: 3,
      maxPixelRatio: 3,
    }),
    {
      cssWidth: 400,
      cssHeight: 300,
      devicePixelRatio: 3,
      maxPixelRatio: 3,
      pixelRatio: 3,
      bufferWidth: 1200,
      bufferHeight: 900,
      active: true,
    },
  );

  assert.deepEqual(
    resolveRenderResolution({
      cssWidth: 400,
      cssHeight: 300,
      devicePixelRatio: 1,
      pixelRatio: 0.5,
    }),
    {
      cssWidth: 400,
      cssHeight: 300,
      devicePixelRatio: 1,
      maxPixelRatio: 2,
      pixelRatio: 0.5,
      bufferWidth: 200,
      bufferHeight: 150,
      active: true,
    },
  );

  assert.deepEqual(
    resolveRenderResolution({
      cssWidth: 0,
      cssHeight: Number.NaN,
      devicePixelRatio: Number.POSITIVE_INFINITY,
      maxPixelRatio: 0,
      pixelRatio: -1,
    }),
    {
      cssWidth: 0,
      cssHeight: 0,
      devicePixelRatio: 1,
      maxPixelRatio: 2,
      pixelRatio: 1,
      bufferWidth: 1,
      bufferHeight: 1,
      active: false,
    },
  );
});

test('createBrowserAssetTransport supports all 6 asset kinds and matches app AssetTransport structurally', async () => {
  const closedBitmaps: string[] = [];
  const transport = createBrowserAssetTransport({
    fetch: async (input) => {
      const url = String(input);
      if (url.endsWith('.json')) {
        return new Response(JSON.stringify({ ok: true, count: 3 }), { status: 200 });
      }
      if (url.endsWith('.txt')) {
        return new Response('hello jingchuanchu', { status: 200 });
      }
      if (url.endsWith('.bin') || url.endsWith('.wav')) {
        return new Response(new Uint8Array([9, 8, 7]).buffer, { status: 200 });
      }
      return new Response(new Blob(['img'], { type: 'image/png' }), { status: 200 });
    },
    createImageBitmap: async () => {
      const bitmap: BrowserImageBitmapLike = {
        width: 64,
        height: 32,
        close() {
          closedBitmaps.push('closed');
        },
      };
      return bitmap;
    },
  });

  // 结构兼容性校验：无需 browser 反向依赖 app。
  const appTransport: AssetTransport = transport;
  assert.ok(appTransport);

  const signal = new Cancellation();
  const image = (await transport.load({ kind: 'image', url: '/hero.png' }, signal)) as {
    source: BrowserImageBitmapLike;
    width: number;
    height: number;
  };
  assert.equal(image.width, 64);
  assert.equal(image.height, 32);
  transport.release({ kind: 'image', url: '/hero.png' }, image);
  transport.release({ kind: 'image', url: '/hero.png' }, image);
  assert.deepEqual(closedBitmaps, ['closed']);

  const atlas = (await transport.load({ kind: 'atlas', url: '/atlas.png' }, signal)) as {
    width: number;
    height: number;
  };
  assert.equal(atlas.width, 64);
  transport.release({ kind: 'atlas', url: '/atlas.png' }, atlas);
  assert.equal(closedBitmaps.length, 2);

  const audio = (await transport.load({ kind: 'audio', url: '/sfx.wav' }, signal)) as ArrayBuffer;
  assert.deepEqual([...new Uint8Array(audio)], [9, 8, 7]);
  const binary = (await transport.load({ kind: 'binary', url: '/map.bin' }, signal)) as ArrayBuffer;
  assert.deepEqual([...new Uint8Array(binary)], [9, 8, 7]);
  assert.equal(await transport.load({ kind: 'text', url: '/story.txt' }, signal), 'hello jingchuanchu');
  assert.deepEqual(await transport.load({ kind: 'json', url: '/data.json' }, signal), {
    ok: true,
    count: 3,
  });
});

test('createBrowserAssetTransport closes bitmap on late cancel and falls back to Image with revokeObjectURL cleanup', async () => {
  let bitmapClosed = 0;
  const cancelLate = new Cancellation();
  const lateTransport = createBrowserAssetTransport({
    fetch: async () => new Response(new Blob(['img']), { status: 200 }),
    createImageBitmap: async () => {
      cancelLate.cancel(new Error('late-cancel'));
      return {
        width: 16,
        height: 16,
        close() {
          bitmapClosed++;
        },
      };
    },
  });
  await assert.rejects(
    lateTransport.load({ kind: 'image', url: '/late.png' }, cancelLate),
    /late-cancel/,
  );
  assert.equal(bitmapClosed, 1);

  const revoked: string[] = [];
  let urlSeq = 0;
  const urlApi = {
    createObjectURL: () => `blob:test/${++urlSeq}`,
    revokeObjectURL: (url: string) => {
      revoked.push(url);
    },
  };
  let bodySignalAborted = false;
  let capturedSignal!: AbortSignal;
  const cancelBody = new Cancellation();
  const bodyTransport = createBrowserAssetTransport({
    fetch: async (_input, init) => {
      capturedSignal = init!.signal!;
      return {
        ok: true,
        status: 200,
        async blob() {
          cancelBody.cancel(new Error('body-cancelled'));
          bodySignalAborted = capturedSignal.aborted;
          return new Blob(['img']);
        },
      } as unknown as Response;
    },
  });
  await assert.rejects(
    bodyTransport.load({ kind: 'image', url: '/body.png' }, cancelBody),
    /body-cancelled/,
  );
  assert.equal(bodySignalAborted, true);

  // createImageBitmap 失败（非取消）时回退至 Image，并在 onload/abort 时只 revoke 一次。
  const createFallbackImage = (): (() => BrowserImageElementLike) => {
    return () => {
      let currentSrc = '';
      const img: BrowserImageElementLike = {
        get src() {
          return currentSrc;
        },
        set src(value: string) {
          currentSrc = value;
          if (value) {
            queueMicrotask(() => img.onload?.(new Event('load')));
          }
        },
        onload: null,
        onerror: null,
        naturalWidth: 48,
        naturalHeight: 24,
      };
      return img;
    };
  };

  const fallbackLoadTransport = createBrowserAssetTransport({
    fetch: async () => new Response(new Blob(['svg']), { status: 200 }),
    createImageBitmap: async () => {
      throw new Error('unsupported format');
    },
    createImage: createFallbackImage(),
    URL: urlApi,
  });
  const loaded = (await fallbackLoadTransport.load(
    { kind: 'image', url: '/icon.svg' },
    new Cancellation(),
  )) as { width: number; height: number };
  assert.equal(loaded.width, 48);
  assert.equal(loaded.height, 24);
  assert.deepEqual(revoked, ['blob:test/1']);

  let markImageStarted!: () => void;
  const imageStarted = new Promise<void>((resolve) => {
    markImageStarted = resolve;
  });
  let imageSrcCleared = false;
  const cancelImage = new Cancellation();
  const fallbackAbortTransport = createBrowserAssetTransport({
    fetch: async () => new Response(new Blob(['svg']), { status: 200 }),
    createImageBitmap: null,
    createImage: () => {
      let currentSrc = '';
      const img: BrowserImageElementLike = {
        get src() {
          return currentSrc;
        },
        set src(value: string) {
          currentSrc = value;
          if (value) markImageStarted();
          else imageSrcCleared = true;
        },
        onload: null,
        onerror: null,
        naturalWidth: 48,
        naturalHeight: 24,
      };
      return img;
    },
    URL: urlApi,
  });
  const pendingImage = fallbackAbortTransport.load(
    { kind: 'image', url: '/aborted.svg' },
    cancelImage,
  );
  await imageStarted;
  cancelImage.cancel(new Error('image-aborted'));
  await assert.rejects(pendingImage, /image-aborted/);
  assert.equal(imageSrcCleared, true);
  assert.deepEqual(revoked, ['blob:test/1', 'blob:test/2']);

  const errorTransport = createBrowserAssetTransport({
    fetch: async () => new Response('missing', { status: 404 }),
  });
  await assert.rejects(
    errorTransport.load({ kind: 'text', url: '/missing.txt' }, new Cancellation()),
    /HTTP 404/,
  );
});
