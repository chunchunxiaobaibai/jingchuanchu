import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  Canvas2D,
  Position2D,
  Shape2D,
  Sprite2D,
  Transform2D,
  type Texture2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import { collisionModule, Collider2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import { defineAssetGroup } from '../packages/app/runtime/assets.js';
import { AssetService } from '../packages/app/runtime/asset-service.js';
import { ComponentOwner } from '../packages/app/runtime/component-owner.js';
import { createCanvasRuntime } from '../packages/app/runtime/canvas-runtime.js';
import { defineGameScene } from '../packages/app/runtime/game-scene.js';
import { defineActions } from '../packages/app/runtime/input-actions.js';
import { ASSETS_CONTEXT } from '../packages/app/runtime/context-keys.js';

/**
 * GATE-3 / 门禁 8：同 Engine 连续重启 100 次，实体、系统、监听器、逻辑纹理/目标与资产租约全部回到基线无泄漏。
 */
test('Gate 8: 100 consecutive scene restarts on the same Engine leak zero entities, systems, listeners, textures, or asset leases', async () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  Object.defineProperties(win.HTMLElement.prototype, {
    clientWidth: { get: () => 200, configurable: true },
    clientHeight: { get: () => 100, configurable: true },
  });
  Object.defineProperty(win.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: 200, height: 100 }),
  });

  let winListeners = 0;
  let docListeners = 0;
  const origWinAdd = win.addEventListener.bind(win);
  const origWinRem = win.removeEventListener.bind(win);
  win.addEventListener = ((...args: Parameters<typeof origWinAdd>) => {
    winListeners++;
    return origWinAdd(...args);
  }) as typeof win.addEventListener;
  win.removeEventListener = ((...args: Parameters<typeof origWinRem>) => {
    winListeners--;
    return origWinRem(...args);
  }) as typeof win.removeEventListener;
  const origDocAdd = doc.addEventListener.bind(doc);
  const origDocRem = doc.removeEventListener.bind(doc);
  doc.addEventListener = ((...args: Parameters<typeof origDocAdd>) => {
    docListeners++;
    return origDocAdd(...args);
  }) as typeof doc.addEventListener;
  doc.removeEventListener = ((...args: Parameters<typeof origDocRem>) => {
    docListeners--;
    return origDocRem(...args);
  }) as typeof doc.removeEventListener;

  Object.defineProperty(win.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      imageSmoothingEnabled: true,
      fillStyle: '#000',
      save() {},
      restore() {},
      transform() {},
      setTransform() {},
      translate() {},
      rotate() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      drawImage() {},
      putImageData() {},
    }),
  });

  const frames = new Map<number, (time: number) => void>();
  let nextFrame = 0;
  const driver = {
    requestFrame(cb: (time: number) => void) {
      const id = ++nextFrame;
      frames.set(id, cb);
      return id;
    },
    cancelFrame(id: number) {
      frames.delete(id);
    },
    isHidden: () => false,
    subscribeVisibility: () => () => {},
  };

  let retainedAssets = 0;
  const assetsService = new AssetService(
    {
      transport: () => ({
        async load() {
          retainedAssets++;
          return new ArrayBuffer(16);
        },
        release() {
          retainedAssets--;
        },
      }),
    },
    (err) => {
      throw err;
    },
  );
  const StageGroup = defineAssetGroup({
    name: 'stage-restart',
    entries: {
      sheet: { kind: 'binary', url: '/sheet.bin' },
    },
  });

  const container = doc.createElement('div');
  const canvas = doc.createElement('canvas');
  container.append(canvas);
  doc.body.append(container);

  const owner = new ComponentOwner();
  owner.provideContext(ASSETS_CONTEXT, assetsService);
  const scope = new Scope();
  const textures: Texture2D[] = [];

  const runtime = createCanvasRuntime({
    canvas,
    owner,
    scope,
    width: 100,
    height: 50,
    clock: { tickRate: 60 },
    driver,
    createRenderer(c, w, h, ratio) {
      return new Canvas2D(c, w, h, ratio);
    },
    onError(err) {
      throw err;
    },
  });

  const scene = defineGameScene({
    id: 'restart-100',
    actions: defineActions({
      jump: { kind: 'button', keys: ['Space'] },
    }),
    setup(ctx) {
      const tex = ctx.graphics.createTexture(
        { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) },
        { filter: 'nearest' },
      );
      textures.push(tex);
      ctx.graphics.createTarget({ scale: 0.5 });
      ctx.install([collisionModule()]);
      for (let i = 0; i < 5; i++) {
        const e = ctx.create();
        ctx.world.set(e, Position2D, { x: i * 10, y: 0 });
        ctx.world.set(e, Transform2D, { x: i * 10, y: 0 });
        ctx.world.set(e, Collider2D, { kind: 'rect', width: 8, height: 8 });
        ctx.world.set(e, Shape2D, { kind: 'rect', width: 8, height: 8, color: '#fff', layer: 0 });
        ctx.world.set(e, Sprite2D, {
          image: tex as unknown as CanvasImageSource,
          width: 8,
          height: 8,
        });
      }
      ctx.clock.tween({
        from: 0,
        to: 1,
        duration: 1,
        onUpdate() {},
      });
      void ctx.assets.load(StageGroup);
    },
  });

  await runtime.controller.switchTo(scene, {});
  await new Promise((resolve) => setImmediate(resolve));
  const baselineEntities = runtime.controller.engine.world.size;
  const baselineSystems = runtime.controller.engine.getSystems().length;
  const baselineWinListeners = winListeners;
  const baselineDocListeners = docListeners;

  assert.equal(baselineEntities, 5);

  for (let i = 0; i < 100; i++) {
    await runtime.controller.restart();
    const batch = [...frames.values()];
    frames.clear();
    for (const cb of batch) cb(i * 16);
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(runtime.controller.engine.world.size, baselineEntities);
  assert.equal(runtime.controller.engine.getSystems().length, baselineSystems);
  assert.equal(winListeners, baselineWinListeners);
  assert.equal(docListeners, baselineDocListeners);
  assert.equal(textures.length, 101);
  for (let i = 0; i < 100; i++) {
    assert.equal(textures[i]!.disposed, true, `Texture from run ${i} must be disposed`);
  }
  assert.equal(textures[100]!.disposed, false);

  scope.dispose();
  owner.dispose();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assetsService.dispose();

  assert.equal(textures[100]!.disposed, true);
  assert.equal(retainedAssets, 0, 'all scene asset leases must be released back to zero');
  assert.equal(winListeners, 0);
  assert.equal(docListeners, 0);
  assert.equal(frames.size, 0);
  container.remove();
});
