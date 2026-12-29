import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { resource } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Canvas2D,
  Position2D,
  Shape2D,
  Sprite2D,
  Transform2D,
  type Texture2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import {
  GameCanvas,
  defineGameScene,
  defineActions,
  mountComponent,
  createViewport,
  GameSceneError,
  type GameCanvasHandle,
  type GameCanvasOptions,
  type GameCanvasStatus,
  type CanvasHostError,
} from '@xiaobaibaifqy/jingchuanchu-app/application';
import { ComponentOwner } from '../packages/app/runtime/component-owner.js';
import {
  createCanvasRuntime,
  type CanvasBackendKind,
  type CanvasBackendProvider,
  type CanvasRuntimeRenderer,
  type CanvasSurfaceStateEvent,
  type SurfaceState,
} from '../packages/app/runtime/canvas-runtime.js';
import type {
  Frame2D,
  RenderTarget2D,
} from '../packages/app/runtime/game-scene.js';
import { mockWebGL2 } from './fixtures/webgl2.js';

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function createTrackedWindow(initialDpr = 1) {
  const window = new Window();
  const document = window.document as unknown as Document;
  let dpr = initialDpr;

  Object.defineProperty(window, 'devicePixelRatio', {
    configurable: true,
    get: () => dpr,
  });

  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { get: () => 200, configurable: true },
    clientHeight: { get: () => 100, configurable: true },
  });
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function () {
      return { left: 10, top: 20, width: 200, height: 100 };
    },
  });

  // Track window/document event listeners to verify zero leaks across 100 switches.
  let windowListeners = 0;
  let documentListeners = 0;
  const origWinAdd = window.addEventListener.bind(window);
  const origWinRemove = window.removeEventListener.bind(window);
  window.addEventListener = ((...args: Parameters<typeof origWinAdd>) => {
    windowListeners++;
    return origWinAdd(...args);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((...args: Parameters<typeof origWinRemove>) => {
    windowListeners--;
    return origWinRemove(...args);
  }) as typeof window.removeEventListener;

  const origDocAdd = document.addEventListener.bind(document);
  const origDocRemove = document.removeEventListener.bind(document);
  document.addEventListener = ((...args: Parameters<typeof origDocAdd>) => {
    documentListeners++;
    return origDocAdd(...args);
  }) as typeof document.addEventListener;
  document.removeEventListener = ((...args: Parameters<typeof origDocRemove>) => {
    documentListeners--;
    return origDocRemove(...args);
  }) as typeof document.removeEventListener;

  const createMock2DContext = () => ({
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    save() {},
    restore() {},
    transform() {},
    setTransform() {},
    translate() {},
    rotate() {},
    scale() {},
    clearRect() {},
    fillRect() {},
    fillText() {},
    drawImage() {},
    putImageData() {},
    beginPath() {},
    arc() {},
    fill() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  });

  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: function (this: HTMLCanvasElement, kind: string) {
      if (kind === '2d') return createMock2DContext();
      return null;
    },
  });

  const frames = new Map<number, (time: number) => void>();
  const visibilityListeners = new Set<() => void>();
  let nextFrameId = 0;
  const driver = {
    requestFrame(callback: (time: number) => void) {
      const id = ++nextFrameId;
      frames.set(id, callback);
      return id;
    },
    cancelFrame(id: number) {
      frames.delete(id);
    },
    isHidden: () => false,
    subscribeVisibility(callback: () => void) {
      visibilityListeners.add(callback);
      return () => {
        visibilityListeners.delete(callback);
      };
    },
  };

  return {
    window,
    document,
    driver,
    frames,
    visibilityListeners,
    setDpr(next: number) {
      dpr = next;
    },
    listenerCounts: () => ({ windowListeners, documentListeners }),
    frame(time: number) {
      const batch = [...frames.values()];
      frames.clear();
      for (const cb of batch) cb(time);
    },
  };
}

function makeFakeRenderer(
  canvas: HTMLCanvasElement,
  backend: CanvasBackendKind,
  hooks?: {
    onResize?: (w: number, h: number, ratio: number) => void;
    onClear?: (color?: string) => void;
    onDrawWorld?: () => void;
    onDispose?: () => void;
    renderFrame?: (draw: (frame: Frame2D) => void) => void;
    onDeviceLost?: (listener: (info: { reason: string; message?: string }) => void) => () => void;
    deviceLost?: Promise<{ reason: string; message?: string }>;
  },
): CanvasRuntimeRenderer {
  let width = 100;
  let height = 50;
  return {
    backend,
    canvas,
    resize(w = width, h = height, ratio = 1) {
      width = w;
      height = h;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      hooks?.onResize?.(w, h, ratio);
    },
    toPoint(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(width, ((clientX - rect.left) * width) / rect.width)),
        y: Math.max(0, Math.min(height, ((clientY - rect.top) * height) / rect.height)),
      };
    },
    clear(color?: string) {
      hooks?.onClear?.(color);
    },
    drawWorld() {
      hooks?.onDrawWorld?.();
    },
    ...(hooks?.renderFrame ? { renderFrame: hooks.renderFrame } : {}),
    ...(hooks?.onDeviceLost ? { onDeviceLost: hooks.onDeviceLost } : {}),
    ...(hooks?.deviceLost ? { deviceLost: hooks.deviceLost } : {}),
    dispose() {
      hooks?.onDispose?.();
    },
  };
}

function makePixelSource(width = 4, height = 4) {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4).fill(255),
  };
}

test('ADR-06 / Gate 6: switchRenderer replaces only SurfaceScope with atomic canvas swap, preserves SceneScope/entities/state/focus/inputs/resources', async () => {
  const env = createTrackedWindow(2);
  const host = env.document.createElement('div');
  env.document.body.append(host);

  const ScoreToken = resource<{ score: number; rngSeed: number; ticks: number }>('score-state');
  const surfaceEvents: CanvasSurfaceStateEvent[] = [];
  const statusEvents: GameCanvasStatus[] = [];
  let handle: GameCanvasHandle | undefined;
  let setupCalls = 0;
  let minimapRenders = 0;
  let screenRenders = 0;
  let firePresses = 0;
  let sharedTexture: Texture2D | undefined;
  let minimapTarget: RenderTarget2D | undefined;
  let lightTarget: RenderTarget2D | undefined;
  let lastRenderBackend: CanvasBackendKind | undefined;
  let latestScoreSnapshot: { score: number; rngSeed: number; ticks: number } | undefined;

  const disposedRenderers: string[] = [];
  const createdRenderers: string[] = [];

  const scene = defineGameScene({
    id: 'action-stage',
    actions: defineActions({
      fire: { kind: 'button', keys: ['Space'] },
    }),
    setup(ctx) {
      setupCalls++;
      const state = { score: 100, rngSeed: 4242, ticks: 0 };
      ctx.setResource(ScoreToken, state);

      sharedTexture = ctx.graphics.createTexture(makePixelSource(8, 8), {
        filter: 'nearest',
        label: 'hero',
      });
      minimapTarget = ctx.graphics.createTarget({ width: 64, height: 64, label: 'minimap' });
      lightTarget = ctx.graphics.createTarget({ scale: 0.5, label: 'light' });

      const hero = ctx.create();
      ctx.world.set(hero, Position2D, { x: 12, y: 24 });
      ctx.world.set(hero, Transform2D, { x: 12, y: 24 });
      ctx.world.set(hero, Shape2D, { kind: 'rect', width: 16, height: 16, color: '#00ff88', layer: 0 });
      ctx.world.set(hero, Sprite2D, {
        image: sharedTexture as unknown as CanvasImageSource,
        width: 16,
        height: 16,
      });

      ctx.clock.every(0.1, () => {
        state.score += 10;
      });
      ctx.addSystem({
        id: 'gameplay',
        update() {
          state.ticks++;
          state.rngSeed = (state.rngSeed * 1664525 + 1013904223) >>> 0;
          if (ctx.actions.buttons.fire.pressed) firePresses++;
        },
      });
    },
    render(ctx) {
      lastRenderBackend = ctx.renderer.backend;
      latestScoreSnapshot = ctx.getResource(ScoreToken);
      assert.equal(ctx.graphics.textureCount, 1);
      assert.equal(ctx.graphics.targetCount, 2);
      if (!ctx.frame.isValid(minimapTarget!)) {
        minimapRenders++;
        ctx.frame.pass({ target: minimapTarget!, clear: '#000000' }, (list) => {
          list.rect({ x: 0, y: 0, width: 8, height: 8, color: '#ffffff' });
        });
      }
      ctx.frame.pass({ target: lightTarget!, clear: '#111111' }, (list) => {
        list.circle({ x: 25, y: 12, radius: 10, color: '#ffffaa' });
      });
      ctx.frame.pass({ clear: '#202020' }, (list) => {
        list.appendWorld(ctx.world);
      });
      ctx.frame.composite({ source: lightTarget!, mode: 'darkness' });
      screenRenders++;
    },
  });

  const options: GameCanvasOptions = {
    width: 100,
    height: 50,
    clock: { tickRate: 10 },
    driver: env.driver,
    backendProviders: {
      webgl2: {
        backend: 'webgl2',
        createRenderer(canvas, w, h, ratio) {
          createdRenderers.push('webgl2');
          const r = makeFakeRenderer(canvas, 'webgl2', {
            onDispose: () => disposedRenderers.push('webgl2'),
          });
          r.resize(w, h, ratio);
          return r;
        },
      },
      webgpu: {
        backend: 'webgpu',
        async createRenderer(canvas, w, h, ratio) {
          await Promise.resolve();
          createdRenderers.push('webgpu');
          const r = makeFakeRenderer(canvas, 'webgpu', {
            onDispose: () => disposedRenderers.push('webgpu'),
          });
          r.resize(w, h, ratio);
          return r;
        },
      },
    },
    createRenderer(canvas, w, h, ratio) {
      createdRenderers.push('canvas2d');
      const inner = new Canvas2D(canvas, w, h, ratio);
      return {
        backend: 'canvas2d',
        canvas,
        resize: inner.resize.bind(inner),
        toPoint: inner.toPoint.bind(inner),
        clear: inner.clear.bind(inner),
        drawWorld: inner.drawWorld.bind(inner),
        dispose() {
          disposedRenderers.push('canvas2d');
        },
      };
    },
  };

  const mounted = mountComponent(host, GameCanvas, {
    inputs: { scene, options },
    outputs: {
      ready: (value) => {
        handle = value;
      },
      statusChanged: (value) => statusEvents.push(value),
      surfaceStateChanged: (event) => surfaceEvents.push(event),
    },
  });

  try {
    await settle();
    assert.ok(handle);
    assert.equal(handle.status(), 'running');
    assert.equal(handle.surfaceState(), 'ready');
    assert.equal(handle.backend(), 'canvas2d');
    assert.equal(setupCalls, 1);
    assert.equal(lightTarget!.width, 50);
    assert.equal(lightTarget!.height, 25);

    const firstCanvas = host.querySelector('canvas')!;
    assert.ok(firstCanvas);
    firstCanvas.focus();
    assert.equal(env.document.activeElement, firstCanvas);

    // Advance 2 ticks on canvas2d.
    const controls = handle.forScene(scene);
    controls.setVirtual('fire', true, 'pad');
    env.frame(0);
    env.frame(100);
    controls.setVirtual('fire', false, 'pad');
    env.frame(200);

    assert.equal(minimapRenders, 1, 'cached minimap should only render once per surface');
    assert.equal(screenRenders, 3);
    assert.equal(firePresses, 1);
    assert.equal(lastRenderBackend, 'canvas2d');
    const scoreBeforeSwitch = { ...latestScoreSnapshot! };
    assert.equal(scoreBeforeSwitch.score, 120);
    assert.equal(scoreBeforeSwitch.ticks, 2);

    // Switch to WebGL2 without interrupting SceneScope!
    surfaceEvents.length = 0;
    const statusBeforeSwitch = [...statusEvents];
    const switched = await handle.switchRenderer('webgl2');
    assert.equal(switched.backend, 'webgl2');
    assert.equal(handle.backend(), 'webgl2');
    assert.equal(handle.surfaceState(), 'ready');
    assert.equal(handle.status(), 'running');
    assert.deepEqual(statusEvents, statusBeforeSwitch, 'GameCanvasStatus must not churn on switchRenderer');
    assert.deepEqual(
      surfaceEvents.map((e) => e.state),
      ['switching', 'creating', 'ready'],
    );

    // DOM canvas atomically replaced, old canvas zeroed & disposed, focus transferred!
    const secondCanvas = host.querySelector('canvas')!;
    assert.notEqual(secondCanvas, firstCanvas);
    assert.equal(host.querySelectorAll('canvas').length, 1);
    assert.equal(firstCanvas.parentNode, null);
    assert.equal(firstCanvas.width, 0);
    assert.equal(firstCanvas.height, 0);
    assert.deepEqual(disposedRenderers, ['canvas2d']);
    assert.equal(env.document.activeElement, secondCanvas, 'focus must migrate to new canvas');

    // SceneScope was NOT restarted; logical graphics survived; cached minimap re-rendered once on new surface!
    assert.equal(setupCalls, 1);
    assert.deepEqual(latestScoreSnapshot, scoreBeforeSwitch, 'score, RNG seed, and tick counter must be preserved verbatim');
    assert.equal(sharedTexture!.disposed, false);
    assert.equal(minimapTarget!.disposed, false);
    assert.equal(lightTarget!.disposed, false);
    assert.equal(minimapRenders, 2, 'new SurfaceScope invalidates RenderTarget2D once (trial draw)');
    assert.equal(lastRenderBackend, 'webgl2');

    // Existing controls handle & DOM keyboard input both work seamlessly on the new canvas.
    secondCanvas.dispatchEvent(
      new env.window.KeyboardEvent('keydown', { code: 'Space', bubbles: true }) as unknown as Event,
    );
    env.frame(300);
    assert.equal(firePresses, 2);
    assert.equal(latestScoreSnapshot!.score, 130);
    assert.equal(latestScoreSnapshot!.ticks, 3);
    assert.equal(minimapRenders, 2, 'cached minimap stays valid on subsequent frames of new surface');

    // Async switch to WebGPU also preserves SceneScope!
    const webgpuInfo = await handle.switchRenderer('webgpu');
    assert.equal(webgpuInfo.backend, 'webgpu');
    assert.equal(setupCalls, 1);
    assert.equal(minimapRenders, 3);
    assert.equal(disposedRenderers.includes('webgl2'), true);

    // Verify ADR-06: no imperative setRenderPipeline API exists on handle.
    assert.equal('setRenderPipeline' in handle, false);
  } finally {
    mounted.dispose();
  }

  assert.equal(host.children.length, 0, 'unmounting after canvas swap must leave host empty');
  assert.equal(sharedTexture!.disposed, true);
  assert.equal(minimapTarget!.disposed, true);
  assert.equal(lightTarget!.disposed, true);
  assert.equal(handle!.surfaceState(), 'disposed');
  assert.equal(env.frames.size, 0);
  assert.equal(env.visibilityListeners.size, 0);
  assert.deepEqual(env.listenerCounts(), { windowListeners: 0, documentListeners: 0 });
});

test('candidate canvas creation or trial-draw failure destroys candidate without touching DOM, and fallback chain works', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const initialCanvas = env.document.createElement('canvas');
  container.append(initialCanvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  const states: SurfaceState[] = [];
  const errors: CanvasHostError[] = [];
  let activeRenderDraws = 0;
  let initialDisposed = 0;
  let brokenDisposed = 0;
  let candidateCanvases: HTMLCanvasElement[] = [];

  const runtime = createCanvasRuntime({
    canvas: initialCanvas,
    owner,
    scope,
    width: 100,
    height: 50,
    clock: { tickRate: 10 },
    driver: env.driver,
    onSurfaceStateChange: (event) => states.push(event.state),
    onError: (err) => errors.push(err),
    createRenderer(canvas, w, h, ratio) {
      const r = makeFakeRenderer(canvas, 'canvas2d', {
        onDrawWorld: () => activeRenderDraws++,
        onDispose: () => initialDisposed++,
      });
      r.resize(w, h, ratio);
      return r;
    },
  });

  try {
    await runtime.controller.switchTo(defineGameScene({ id: 'keep-alive', setup() {} }), {});
    assert.equal(runtime.surfaceState(), 'ready');

    // 1. Trial-draw failure: candidate renderer creates context OK, then throws during trial draw.
    states.length = 0;
    await assert.rejects(
      runtime.switchRenderer({
        backend: 'webgl2',
        createRenderer(canvas, w, h, ratio) {
          candidateCanvases.push(canvas);
          assert.equal(canvas.parentNode, null, 'candidate must be detached during creation');
          const r = makeFakeRenderer(canvas, 'webgl2', {
            onDrawWorld() {
              throw new Error('shader compile failed on trial draw');
            },
            onDispose: () => brokenDisposed++,
          });
          r.resize(w, h, ratio);
          return r;
        },
      }),
      /shader compile failed on trial draw/,
    );

    // Failed candidate is destroyed & zeroed; original canvas stays untouched in DOM and keeps drawing!
    assert.equal(brokenDisposed, 1);
    assert.equal(candidateCanvases[0]!.width, 0);
    assert.equal(candidateCanvases[0]!.height, 0);
    assert.equal(candidateCanvases[0]!.parentNode, null);
    assert.equal(container.firstElementChild, initialCanvas);
    assert.equal(runtime.canvas, initialCanvas);
    assert.equal(initialDisposed, 0);
    assert.equal(runtime.surfaceState(), 'ready');
    assert.equal(runtime.backend(), 'canvas2d');
    assert.deepEqual(states, ['switching', 'creating', 'ready']);

    env.frame(0);
    assert.equal(activeRenderDraws, 1);

    // 2. Switch with fallback: primary fails creation -> next-backend -> fallback succeeds!
    states.length = 0;
    const info = await runtime.switchRenderer(
      {
        backend: 'webgpu',
        createRenderer() {
          throw new Error('no adapter');
        },
      },
      {
        fallback: [
          {
            backend: 'webgl2',
            createRenderer(canvas, w, h, ratio) {
              const r = makeFakeRenderer(canvas, 'webgl2');
              r.resize(w, h, ratio);
              return r;
            },
          },
        ],
      },
    );
    assert.equal(info.backend, 'webgl2');
    assert.equal(runtime.backend(), 'webgl2');
    assert.equal(initialDisposed, 1);
    assert.equal(container.firstElementChild, info.canvas);
    assert.deepEqual(states, ['switching', 'creating', 'next-backend', 'creating', 'ready']);
  } finally {
    scope.dispose();
    owner.dispose();
  }
  assert.equal(errors.length, 0);
});

test('multi-backend initial probe degrades via next-backend and enters failed when all backends fail', async () => {
  const env = createTrackedWindow(1);

  // Case A: webgpu fails -> webgl2 trial draw fails -> canvas2d succeeds
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    const states: SurfaceState[] = [];
    let webglDisposed = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      backends: ['webgpu', 'webgl2', 'canvas2d'],
      backendProviders: {
        webgpu: {
          backend: 'webgpu',
          async createRenderer() {
            throw new Error('webgpu unavailable');
          },
        },
        webgl2: {
          backend: 'webgl2',
          createRenderer(c) {
            return makeFakeRenderer(c, 'webgl2', {
              onDrawWorld() {
                throw new Error('webgl2 trial failed');
              },
              onDispose: () => webglDisposed++,
            });
          },
        },
      },
      onSurfaceStateChange: (e) => states.push(e.state),
      onError(err) {
        throw err;
      },
    });

    const info = await runtime.whenSurfaceReady();
    assert.equal(info.backend, 'canvas2d');
    assert.equal(webglDisposed, 1);
    assert.notEqual(info.canvas, canvas);
    assert.equal(container.firstElementChild, info.canvas);
    assert.deepEqual(states, ['creating', 'next-backend', 'creating', 'next-backend', 'creating', 'ready']);

    scope.dispose();
    owner.dispose();
    container.remove();
  }

  // Case B: all backends fail -> failed state + onError
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    const states: SurfaceState[] = [];
    const errors: CanvasHostError[] = [];

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      backends: ['webgpu', 'webgl2'],
      backendProviders: {
        webgpu: {
          backend: 'webgpu',
          async createRenderer() {
            throw new Error('no webgpu');
          },
        },
        webgl2: {
          backend: 'webgl2',
          createRenderer() {
            throw new Error('no webgl2');
          },
        },
      },
      onSurfaceStateChange: (e) => states.push(e.state),
      onError: (err) => errors.push(err),
    });

    await assert.rejects(runtime.whenSurfaceReady(), /no webgl2/);
    assert.equal(runtime.surfaceState(), 'failed');
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.operation, 'surface');
    assert.deepEqual(states, ['creating', 'next-backend', 'creating', 'next-backend', 'failed']);

    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('device_lost & webglcontextlost recover on same backend, auto-degrade on retry failure, enter failed when exhausted, and discard late results after dispose', async () => {
  const env = createTrackedWindow(1);

  // Subcase 1: webglcontextlost -> same-backend retry succeeds without restarting SceneScope!
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    const states: SurfaceState[] = [];
    let setups = 0;
    let score = 0;
    let webglCreates = 0;
    let webglDisposes = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      clock: { tickRate: 10 },
      driver: env.driver,
      backend: 'webgl2',
      backendProviders: {
        webgl2: {
          backend: 'webgl2',
          createRenderer(c, w, h, ratio) {
            webglCreates++;
            const r = makeFakeRenderer(c, 'webgl2', { onDispose: () => webglDisposes++ });
            r.resize(w, h, ratio);
            return r;
          },
        },
      },
      onSurfaceStateChange: (e) => states.push(e.state),
      onError(err) {
        throw err;
      },
    });

    await runtime.whenSurfaceReady();
    await runtime.controller.switchTo(
      defineGameScene({
        id: 'persist',
        setup(ctx) {
          setups++;
          ctx.create();
          ctx.addSystem({
            id: 'tick',
            update() {
              score += 5;
            },
          });
        },
      }),
      {},
    );
    env.frame(0);
    env.frame(100);
    assert.equal(score, 5);
    assert.equal(setups, 1);

    const lostCanvas = runtime.canvas;
    states.length = 0;
    lostCanvas.dispatchEvent(
      new env.window.Event('webglcontextlost', { cancelable: true }) as unknown as Event,
    );
    assert.equal(runtime.surfaceState(), 'lost');

    const recovered = await runtime.whenSurfaceReady();
    assert.equal(recovered.backend, 'webgl2');
    assert.notEqual(recovered.canvas, lostCanvas);
    assert.equal(webglCreates, 2);
    assert.equal(webglDisposes, 1);
    assert.equal(setups, 1, 'device recovery must NOT re-run scene.setup()');
    assert.equal(runtime.controller.engine.world.size, 1);
    assert.deepEqual(states, ['lost', 'recovering', 'ready']);

    env.frame(200);
    assert.equal(score, 10);

    scope.dispose();
    owner.dispose();
    container.remove();
  }

  // Subcase 2: WebGPU device.lost -> same-backend retry fails -> automatic next-backend fallback to canvas2d!
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    const states: SurfaceState[] = [];
    let setups = 0;
    let triggerLost!: (info: { reason: string; message: string }) => void;
    let gpuAttempts = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      backends: ['webgpu', 'canvas2d'],
      backendProviders: {
        webgpu: {
          backend: 'webgpu',
          async createRenderer(c, w, h, ratio, ctx) {
            gpuAttempts++;
            if (gpuAttempts > 1) throw new Error('GPU adapter permanently lost');
            triggerLost = (info) => ctx.onDeviceLost(info);
            const r = makeFakeRenderer(c, 'webgpu');
            r.resize(w, h, ratio);
            return r;
          },
        },
      },
      onSurfaceStateChange: (e) => states.push(e.state),
      onError(err) {
        throw err;
      },
    });

    await runtime.whenSurfaceReady();
    await runtime.controller.switchTo(
      defineGameScene({
        id: 'gpu-scene',
        setup(ctx) {
          setups++;
          ctx.create();
        },
      }),
      {},
    );
    assert.equal(runtime.backend(), 'webgpu');

    states.length = 0;
    triggerLost({ reason: 'destroyed', message: 'GPU reset' });
    assert.equal(runtime.surfaceState(), 'lost');

    const degraded = await runtime.whenSurfaceReady();
    assert.equal(degraded.backend, 'canvas2d');
    assert.equal(setups, 1);
    assert.equal(runtime.controller.engine.world.size, 1);
    assert.deepEqual(states, ['lost', 'recovering', 'next-backend', 'creating', 'ready']);

    scope.dispose();
    owner.dispose();
    container.remove();
  }

  // Subcase 3: Exhausted recovery & fallback enters 'failed'
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    const states: SurfaceState[] = [];
    const errors: CanvasHostError[] = [];
    let attempts = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      backend: 'webgl2',
      fallbackBackends: [],
      backendProviders: {
        webgl2: {
          backend: 'webgl2',
          createRenderer(c) {
            attempts++;
            if (attempts > 1) throw new Error('permanently dead');
            return makeFakeRenderer(c, 'webgl2');
          },
        },
      },
      onSurfaceStateChange: (e) => states.push(e.state),
      onError: (err) => errors.push(err),
    });

    await runtime.whenSurfaceReady();
    states.length = 0;
    runtime.notifyDeviceLost({ reason: 'hardware-crash' });
    await assert.rejects(runtime.whenSurfaceReady(), /permanently dead/);
    assert.equal(runtime.surfaceState(), 'failed');
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.operation, 'recover');
    assert.deepEqual(states, ['lost', 'recovering', 'next-backend', 'failed']);

    scope.dispose();
    owner.dispose();
    container.remove();
  }

  // Subcase 4: HostScope exit discards late async recovery & late device_lost safely without leaks
  {
    const container = env.document.createElement('div');
    const canvas = env.document.createElement('canvas');
    container.append(canvas);
    env.document.body.append(container);
    const owner = new ComponentOwner();
    const scope = new Scope();
    let resolveLateRenderer!: (renderer: CanvasRuntimeRenderer) => void;
    let lateDisposed = 0;
    let fireLateLoss!: () => void;
    let call = 0;
    const statesAfterDispose: SurfaceState[] = [];
    let disposedFlag = false;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      backend: 'webgpu',
      fallbackBackends: [],
      backendProviders: {
        webgpu: {
          backend: 'webgpu',
          createRenderer(c, _w, _h, _ratio, ctx) {
            call++;
            if (call === 1) {
              fireLateLoss = () => ctx.onDeviceLost({ reason: 'late-loss' });
              return makeFakeRenderer(c, 'webgpu');
            }
            return new Promise<CanvasRuntimeRenderer>((resolve) => {
              resolveLateRenderer = (renderer) => resolve(renderer);
            });
          },
        },
      },
      onSurfaceStateChange: (e) => {
        if (disposedFlag) statesAfterDispose.push(e.state);
      },
      onError() {
        assert.fail('must not report errors after HostScope disposal');
      },
    });

    await runtime.whenSurfaceReady();
    const lateCandidate = env.document.createElement('canvas');
    // Start async switch that suspends while creating candidate.
    const pendingSwitch = runtime
      .switchRenderer({
        backend: 'webgpu',
        createRenderer(c) {
          return new Promise<CanvasRuntimeRenderer>((resolve) => {
            resolveLateRenderer = () =>
              resolve(
                makeFakeRenderer(c, 'webgpu', {
                  onDispose: () => lateDisposed++,
                }),
              );
          });
        },
      })
      .then(
        () => false,
        () => true,
      );

    await Promise.resolve();
    scope.dispose();
    owner.dispose();
    disposedFlag = true;

    assert.equal(await pendingSwitch, true);
    // Late renderer resolution and late device loss after HostScope disposal must dispose cleanly.
    resolveLateRenderer(makeFakeRenderer(lateCandidate, 'webgpu'));
    fireLateLoss();
    await settle();

    assert.equal(lateDisposed, 1, 'late candidate renderer resolved after dispose must be disposed immediately');
    assert.deepEqual(statesAfterDispose, []);
    container.remove();
  }
});

test('declarative defineGameScene({ render }) passes native Frame2D when supported, uses Frame2D adapter otherwise, guards cross-frame use, and preserves 0.6.0 default path', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);

  // Validation: non-function render rejected; async render rejected at runtime.
  assert.throws(
    () =>
      defineGameScene({
        id: 'bad-render',
        setup() {},
        render: 'invalid' as never,
      }),
    GameSceneError,
  );

  // 1. Renderer implementing native renderFrame(draw) passes its own Frame2D directly.
  {
    const owner = new ComponentOwner();
    const scope = new Scope();
    const nativeSentinelFrame: Frame2D = {
      pass() {},
      composite() {},
      isValid: () => true,
    };
    let receivedNativeFrame: Frame2D | undefined;
    let renderFrameInvocations = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      onError(err) {
        throw err;
      },
      createRenderer(c) {
        return makeFakeRenderer(c, 'custom', {
          renderFrame(draw) {
            renderFrameInvocations++;
            draw(nativeSentinelFrame);
          },
        });
      },
    });

    await runtime.controller.switchTo(
      defineGameScene({
        id: 'native-frame',
        setup() {},
        render(ctx) {
          receivedNativeFrame = ctx.frame;
        },
      }),
      {},
    );
    env.frame(0);
    assert.equal(renderFrameInvocations, 1);
    assert.equal(receivedNativeFrame, nativeSentinelFrame);
    scope.dispose();
    owner.dispose();
  }

  // 2. Renderer without renderFrame uses default Frame2D adapter; escaping frame throws after end.
  {
    const owner = new ComponentOwner();
    const scope = new Scope();
    let leakedFrame: Frame2D | undefined;
    let draws = 0;

    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      onError(err) {
        throw err;
      },
      createRenderer(c) {
        return makeFakeRenderer(c, 'canvas2d', {
          onDrawWorld: () => draws++,
        });
      },
    });

    const scene = defineGameScene({
      id: 'default-frame-adapter',
      setup() {},
      render(ctx) {
        leakedFrame = ctx.frame;
        ctx.frame.pass({ clear: '#000' }, (list) => {
          list.appendWorld(ctx.world);
        });
      },
    });

    await runtime.controller.switchTo(scene, {});
    env.frame(0);
    assert.equal(draws, 1);
    assert.throws(
      () => leakedFrame!.pass({}, () => {}),
      /cannot be called after the frame has ended/,
    );

    // Switching to a scene without render falls back cleanly to 0.6.0 clear + drawWorld.
    let clears = 0;
    await runtime.switchRenderer((c) =>
      makeFakeRenderer(c, 'canvas2d', {
        onClear: () => clears++,
        onDrawWorld: () => draws++,
      }),
    );
    clears = 0;
    draws = 0;
    await runtime.controller.switchTo(defineGameScene({ id: 'legacy-default', setup() {} }), {});
    env.frame(100);
    assert.equal(clears, 1);
    assert.equal(draws, 1);

    scope.dispose();
    owner.dispose();
  }

  container.remove();
});

test('unified resolveRenderResolution supports maxPixelRatio up to 3 and fixed pixelRatio across viewport and canvas runtime', () => {
  const env = createTrackedWindow(3);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);

  // 1. Default maxPixelRatio = 2 clamps DPR 3 to 2
  {
    const scope = new Scope();
    const vp = createViewport({ canvas, width: 100, height: 50, scope });
    assert.equal(vp.layout().pixelRatio, 2);
    assert.equal(vp.layout().bufferWidth, 200);
    assert.equal(vp.layout().bufferHeight, 100);
    scope.dispose();
  }

  // 2. maxPixelRatio = 3 allows DPR 3 cleanly!
  {
    const scope = new Scope();
    const vp = createViewport({ canvas, width: 100, height: 50, maxPixelRatio: 3, scope });
    assert.equal(vp.layout().pixelRatio, 3);
    assert.equal(vp.layout().bufferWidth, 300);
    assert.equal(vp.layout().bufferHeight, 150);
    scope.dispose();
  }

  // 3. Fixed pixelRatio overrides devicePixelRatio and maxPixelRatio!
  {
    const scope = new Scope();
    const vp = createViewport({
      canvas,
      width: 100,
      height: 50,
      maxPixelRatio: 2,
      pixelRatio: 2.5,
      scope,
    });
    assert.equal(vp.layout().pixelRatio, 2.5);
    assert.equal(vp.layout().bufferWidth, 250);
    assert.equal(vp.layout().bufferHeight, 125);
    scope.dispose();
  }

  // 4. CanvasRuntime forwards maxPixelRatio=3 and fixed pixelRatio cleanly to renderer and viewport!
  {
    const owner = new ComponentOwner();
    const scope = new Scope();
    const seenRatios: number[] = [];
    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      maxPixelRatio: 3,
      driver: env.driver,
      onError(err) {
        throw err;
      },
      createRenderer(c, w, h, ratio) {
        seenRatios.push(ratio);
        const r = makeFakeRenderer(c, 'custom', {
          onResize(_rw, _rh, nextRatio) {
            seenRatios.push(nextRatio);
          },
        });
        r.resize(w, h, ratio);
        return r;
      },
    });
    assert.equal(runtime.viewport.layout().pixelRatio, 3);
    assert.equal(runtime.viewport.layout().bufferWidth, 300);
    assert.equal(runtime.viewport.layout().bufferHeight, 150);
    assert.ok(seenRatios.every((ratio) => ratio === 3));
    scope.dispose();
    owner.dispose();
  }

  {
    const owner = new ComponentOwner();
    const scope = new Scope();
    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      pixelRatio: 1.5,
      driver: env.driver,
      onError(err) {
        throw err;
      },
      createRenderer(c, w, h, ratio) {
        const r = makeFakeRenderer(c, 'custom');
        r.resize(w, h, ratio);
        return r;
      },
    });
    assert.equal(runtime.viewport.layout().pixelRatio, 1.5);
    assert.equal(runtime.viewport.layout().bufferWidth, 150);
    assert.equal(runtime.viewport.layout().bufferHeight, 75);
    scope.dispose();
    owner.dispose();
  }

  container.remove();
});

test('Gate 8: 100 consecutive switchRenderer cycles leave zero leaked renderers, canvases, listeners, systems, or GPU/logical resources', async () => {
  const env = createTrackedWindow(2);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  let activeRenderers = 0;
  let totalCreated = 0;
  let totalDisposed = 0;
  let setups = 0;
  let ticks = 0;
  let textureRef: Texture2D | undefined;
  let targetRef: RenderTarget2D | undefined;

  const makeTrackedProvider = (backend: CanvasBackendKind): CanvasBackendProvider => ({
    backend,
    createRenderer(c, w, h, ratio) {
      activeRenderers++;
      totalCreated++;
      if (backend === 'webgl2') {
        const mock = mockWebGL2(c);
        Object.defineProperty(c, 'getContext', {
          configurable: true,
          value: (kind: string) => (kind === 'webgl2' ? mock.gl : null),
        });
        const real = createWebGL2Renderer(c, w, h, ratio);
        return {
          backend: 'webgl2',
          canvas: c,
          resize: real.resize.bind(real),
          toPoint: real.toPoint.bind(real),
          clear: real.clear.bind(real),
          drawWorld: real.drawWorld.bind(real),
          dispose() {
            real.dispose();
            activeRenderers--;
            totalDisposed++;
          },
        };
      }
      const r = makeFakeRenderer(c, backend, {
        onDispose() {
          activeRenderers--;
          totalDisposed++;
        },
      });
      r.resize(w, h, ratio);
      return r;
    },
  });

  const runtime = createCanvasRuntime({
    canvas,
    owner,
    scope,
    width: 100,
    height: 50,
    clock: { tickRate: 10 },
    driver: env.driver,
    backendProviders: {
      canvas2d: makeTrackedProvider('canvas2d'),
      webgl2: makeTrackedProvider('webgl2'),
      webgpu: makeTrackedProvider('webgpu'),
    },
    createRenderer(c, w, h, ratio) {
      activeRenderers++;
      totalCreated++;
      const r = makeFakeRenderer(c, 'canvas2d', {
        onDispose() {
          activeRenderers--;
          totalDisposed++;
        },
      });
      r.resize(w, h, ratio);
      return r;
    },
    onError(err) {
      throw err;
    },
  });

  await runtime.controller.switchTo(
    defineGameScene({
      id: 'stress-100',
      actions: defineActions({
        jump: { kind: 'button', keys: ['Space'] },
      }),
      setup(ctx) {
        setups++;
        textureRef = ctx.graphics.createTexture(makePixelSource(4, 4), { filter: 'nearest' });
        targetRef = ctx.graphics.createTarget({ width: 32, height: 32 });
        const entity = ctx.create();
        ctx.world.set(entity, Position2D, { x: 1, y: 2 });
        ctx.world.set(entity, Transform2D, { x: 1, y: 2 });
        ctx.world.set(entity, Sprite2D, {
          image: textureRef as unknown as CanvasImageSource,
          width: 4,
          height: 4,
        });
        ctx.addSystem({
          id: 'counter',
          update() {
            ticks++;
          },
        });
      },
      render(ctx) {
        if (!ctx.frame.isValid(targetRef!)) {
          ctx.frame.pass({ target: targetRef!, clear: '#000' }, () => {});
        }
        ctx.frame.pass({ clear: '#111' }, (list) => {
          list.appendWorld(ctx.world);
        });
      },
    }),
    {},
  );

  const baselineSystems = runtime.controller.engine.getSystems().length;
  const baselineListeners = env.listenerCounts();
  const cycle: Array<'webgl2' | 'webgpu' | 'canvas2d'> = ['webgl2', 'webgpu', 'canvas2d'];

  for (let i = 0; i < 100; i++) {
    const nextBackend = cycle[i % cycle.length]!;
    await runtime.switchRenderer(nextBackend);
    env.frame(i * 100);
  }

  assert.equal(setups, 1, '100 switches must never re-run scene.setup()');
  assert.equal(runtime.controller.engine.world.size, 1);
  assert.equal(ticks, 99);
  assert.equal(activeRenderers, 1);
  assert.equal(totalCreated, 101);
  assert.equal(totalDisposed, 100);
  assert.equal(container.children.length, 1);
  assert.equal(runtime.controller.engine.getSystems().length, baselineSystems);
  assert.deepEqual(env.listenerCounts(), baselineListeners, 'DOM listener counts must remain constant across 100 switches');
  assert.equal(textureRef!.disposed, false);
  assert.equal(targetRef!.disposed, false);

  scope.dispose();
  owner.dispose();

  assert.equal(activeRenderers, 0);
  assert.equal(totalDisposed, 101);
  assert.equal(textureRef!.disposed, true);
  assert.equal(targetRef!.disposed, true);
  assert.equal(env.frames.size, 0);
  assert.equal(env.visibilityListeners.size, 0);
  assert.deepEqual(env.listenerCounts(), { windowListeners: 0, documentListeners: 0 });
  container.remove();
});

test('P0-01: async renderer initialization defers Engine start across multiple fixed ticks and starts cleanly once first surface commits', async () => {
  const env = createTrackedWindow(1);
  const host = env.document.createElement('div');
  env.document.body.append(host);

  let resolveRenderer!: (renderer: CanvasRuntimeRenderer) => void;
  let candidateCanvas!: HTMLCanvasElement;
  let handle: GameCanvasHandle | undefined;
  const errors: CanvasHostError[] = [];
  let ticks = 0;
  let jumpPresses = 0;
  let draws = 0;

  const scene = defineGameScene({
    id: 'async-boot-scene',
    actions: defineActions({
      jump: { kind: 'button', keys: ['Space'] },
    }),
    setup(ctx) {
      ctx.addSystem({
        id: 'gameplay',
        update() {
          ticks++;
          if (ctx.actions.buttons.jump.pressed) jumpPresses++;
        },
      });
    },
  });

  const options: GameCanvasOptions = {
    width: 100,
    height: 50,
    clock: { tickRate: 10 },
    driver: env.driver,
    backends: ['webgpu'],
    backendProviders: {
      webgpu: {
        backend: 'webgpu',
        createRenderer(canvas) {
          candidateCanvas = canvas;
          return new Promise<CanvasRuntimeRenderer>((resolve) => {
            resolveRenderer = resolve;
          });
        },
      },
    },
  };

  const mounted = mountComponent(host, GameCanvas, {
    inputs: { scene, options },
    outputs: {
      ready: (value) => {
        handle = value;
      },
      error: (err) => errors.push(err),
    },
  });

  try {
    await settle();
    assert.equal(handle, undefined, 'ready must not emit before first surface commits');
    assert.equal(errors.length, 0);

    // 异步 GPU 初始化跨越多个 fixed tick 期间，Engine 尚未启动，不应因缺少 action binding 崩溃。
    env.frame(0);
    env.frame(100);
    env.frame(200);
    env.frame(300);
    assert.equal(ticks, 0);
    assert.equal(errors.length, 0);

    resolveRenderer(
      makeFakeRenderer(candidateCanvas, 'webgpu', {
        onDrawWorld: () => draws++,
      }),
    );
    await settle();

    const readyHandle = handle as GameCanvasHandle | undefined;
    assert.ok(readyHandle, 'ready should emit once first surface commits');
    assert.equal(readyHandle.status(), 'running');
    assert.equal(readyHandle.surfaceState(), 'ready');
    assert.equal(readyHandle.backend(), 'webgpu');
    assert.equal(errors.length, 0);

    // 首次 Surface 就绪后，Engine 启动并正常处理虚拟/DOM 输入与固定步长 tick。
    readyHandle.forScene(scene).setVirtual('jump', true, 'pad');
    env.frame(400);
    env.frame(500);
    assert.equal(ticks, 1);
    assert.equal(jumpPresses, 1);
    assert.ok(draws >= 2);
    assert.equal(errors.length, 0);
  } finally {
    mounted.dispose();
    host.remove();
  }
});

test('P1-01: commitSurface failure during viewport resize keeps previous surface canvas, viewport, actions intact and disposes candidate', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const initialCanvas = env.document.createElement('canvas');
  container.append(initialCanvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  const errors: CanvasHostError[] = [];
  let initialDisposed = 0;
  let candidateDisposed = 0;
  let candidateCanvas: HTMLCanvasElement | undefined;
  let initialDraws = 0;
  let firePresses = 0;

  const runtime = createCanvasRuntime({
    canvas: initialCanvas,
    owner,
    scope,
    width: 100,
    height: 50,
    clock: { tickRate: 10 },
    driver: env.driver,
    onError: (err) => errors.push(err),
    createRenderer(canvas, w, h, ratio) {
      const r = makeFakeRenderer(canvas, 'canvas2d', {
        onDrawWorld: () => initialDraws++,
        onDispose: () => initialDisposed++,
      });
      r.resize(w, h, ratio);
      return r;
    },
  });

  try {
    await runtime.controller.switchTo(
      defineGameScene({
        id: 'commit-rollback',
        actions: defineActions({
          fire: { kind: 'button', keys: ['Space'] },
        }),
        setup(ctx) {
          ctx.addSystem({
            id: 'input-check',
            update() {
              if (ctx.actions.buttons.fire.pressed) firePresses++;
            },
          });
        },
      }),
      {},
    );

    const prevViewport = runtime.viewport;
    const prevActions = runtime.actions;
    assert.ok(prevActions);
    assert.equal(prevViewport.disposed, false);

    // 注入 commitSurface 阶段的 viewport resize 失败（第 1 次 resize 在试绘前成功，第 2 次在 createViewport 中抛错）。
    await assert.rejects(
      runtime.switchRenderer({
        backend: 'webgl2',
        createRenderer(canvas) {
          candidateCanvas = canvas;
          let resizeCalls = 0;
          return makeFakeRenderer(canvas, 'webgl2', {
            onResize() {
              resizeCalls++;
              if (resizeCalls >= 2) {
                throw new Error('commit viewport resize failed');
              }
            },
            onDispose: () => candidateDisposed++,
          });
        },
      }),
      /commit viewport resize failed/,
    );

    // 候选已释放清零，旧 Surface 的 DOM、viewport 与 actions 全部保持完整可用。
    assert.equal(candidateDisposed, 1);
    assert.equal(candidateCanvas!.width, 0);
    assert.equal(candidateCanvas!.height, 0);
    assert.equal(candidateCanvas!.parentNode, null);
    assert.equal(initialDisposed, 0);
    assert.equal(container.firstElementChild, initialCanvas);
    assert.equal(runtime.canvas, initialCanvas);
    assert.equal(runtime.viewport, prevViewport);
    assert.equal(runtime.viewport.disposed, false);
    assert.equal(runtime.viewport.layout().active, true);
    assert.equal(runtime.actions, prevActions);
    assert.equal(runtime.surfaceState(), 'ready');
    assert.equal(runtime.backend(), 'canvas2d');

    initialCanvas.dispatchEvent(
      new env.window.KeyboardEvent('keydown', { code: 'Space', bubbles: true }) as unknown as Event,
    );
    env.frame(0);
    env.frame(100);
    assert.equal(firePresses, 1);
    assert.ok(initialDraws >= 2);
    assert.equal(errors.length, 0);
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('P1-02: device_lost during trial draw rejects candidate commit and falls back via next-backend', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const initialCanvas = env.document.createElement('canvas');
  container.append(initialCanvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  const states: SurfaceState[] = [];
  let lostCandidateDisposed = 0;
  let lostFlagCandidateDisposed = 0;

  const runtime = createCanvasRuntime({
    canvas: initialCanvas,
    owner,
    scope,
    width: 100,
    height: 50,
    driver: env.driver,
    onSurfaceStateChange: (event) => states.push(event.state),
    onError(err) {
      throw err;
    },
    createRenderer(canvas, w, h, ratio) {
      const r = makeFakeRenderer(canvas, 'canvas2d');
      r.resize(w, h, ratio);
      return r;
    },
  });

  try {
    await runtime.controller.switchTo(defineGameScene({ id: 'trial-loss', setup() {} }), {});

    // 场景 A：试绘期间通过 factoryContext.onDeviceLost 报告丢失，必须拦截提交并走 fallback。
    states.length = 0;
    const switched = await runtime.switchRenderer(
      {
        backend: 'webgpu',
        createRenderer(canvas, _w, _h, _ratio, ctx) {
          return makeFakeRenderer(canvas, 'webgpu', {
            onDrawWorld() {
              ctx.onDeviceLost({ reason: 'destroyed', message: 'lost during trial draw' });
            },
            onDispose: () => lostCandidateDisposed++,
          });
        },
      },
      {
        fallback: [
          {
            backend: 'webgl2',
            createRenderer(canvas, w, h, ratio) {
              const r = makeFakeRenderer(canvas, 'webgl2');
              r.resize(w, h, ratio);
              return r;
            },
          },
        ],
      },
    );

    assert.equal(lostCandidateDisposed, 1);
    assert.equal(switched.backend, 'webgl2');
    assert.equal(runtime.backend(), 'webgl2');
    assert.equal(runtime.surfaceState(), 'ready');
    assert.deepEqual(states, ['switching', 'creating', 'next-backend', 'creating', 'ready']);

    // 场景 B：试绘期间 renderer.lost 置为 true 且无 fallback，必须拦截提交并保持旧 Surface 健康。
    await assert.rejects(
      runtime.switchRenderer({
        backend: 'webgpu',
        createRenderer(canvas) {
          let isLost = false;
          const r = makeFakeRenderer(canvas, 'webgpu', {
            onDrawWorld() {
              isLost = true;
            },
            onDispose: () => lostFlagCandidateDisposed++,
          });
          Object.defineProperty(r, 'lost', { get: () => isLost });
          return r;
        },
      }),
      /lost device during trial draw/,
    );
    assert.equal(lostFlagCandidateDisposed, 1);
    assert.equal(runtime.backend(), 'webgl2');
    assert.equal(runtime.surfaceState(), 'ready');
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('P1-06: default Frame2D adapter honors loadOp/clear contract on pass and composite and rejects conflicting options', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  const clearCalls: Array<string | undefined> = [];
  let targetRef: RenderTarget2D | undefined;
  let capturedErrors: unknown[] = [];

  const runtime = createCanvasRuntime({
    canvas,
    owner,
    scope,
    width: 100,
    height: 50,
    driver: env.driver,
    onError(err) {
      throw err;
    },
    createRenderer(c) {
      return makeFakeRenderer(c, 'canvas2d', {
        onClear: (color) => clearCalls.push(color),
      });
    },
  });

  try {
    await runtime.controller.switchTo(
      defineGameScene({
        id: 'frame-loadop-contract',
        setup(ctx) {
          targetRef = ctx.graphics.createTarget({ width: 32, height: 32 });
        },
        render(ctx) {
          // 1. 省略 clear/loadOp、loadOp: 'load'、clear: false 均不得调用 renderer.clear()。
          ctx.frame.pass({}, () => {});
          ctx.frame.pass({ loadOp: 'load' }, () => {});
          ctx.frame.pass({ clear: false }, () => {});

          // 2. 显式 loadOp: 'clear' 与 clear: string 分别清屏。
          ctx.frame.pass({ loadOp: 'clear' }, () => {});
          ctx.frame.pass({ clear: '#112233' }, () => {});

          // 3. 离屏 target 写入后，测试 composite 的 loadOp / clear 规则。
          ctx.frame.pass({ target: targetRef!, clear: '#000000' }, () => {});
          ctx.frame.composite({ source: targetRef!, mode: 'normal' });
          ctx.frame.composite({ source: targetRef!, mode: 'normal', loadOp: 'load' });
          ctx.frame.composite({ source: targetRef!, mode: 'normal', loadOp: 'clear' });
          ctx.frame.composite({ source: targetRef!, mode: 'normal', clear: '#445566' });

          // 4. 冲突参数必须抛出 RangeError。
          for (const bad of [
            () => ctx.frame.pass({ clear: '#112233', loadOp: 'load' }, () => {}),
            () => ctx.frame.pass({ clear: false, loadOp: 'clear' }, () => {}),
            () =>
              ctx.frame.composite({
                source: targetRef!,
                mode: 'normal',
                clear: '#445566',
                loadOp: 'load',
              }),
            () =>
              ctx.frame.composite({
                source: targetRef!,
                mode: 'normal',
                clear: false,
                loadOp: 'clear',
              }),
          ]) {
            try {
              bad();
            } catch (err) {
              capturedErrors.push(err);
            }
          }
        },
      }),
      {},
    );

    env.frame(0);
    assert.deepEqual(clearCalls, ['transparent', '#112233', 'transparent', '#445566']);
    assert.equal(capturedErrors.length, 4);
    for (const err of capturedErrors) {
      assert.ok(err instanceof RangeError);
    }
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('P1-06: default Frame2D screen clear erases old pixels via clearRect on Canvas2D-backed compat renderer', async () => {
  const env = createTrackedWindow(2);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);

  let hasDirtyPixels = false;
  const clearRectCalls: Array<{ x: number; y: number; w: number; h: number; transform: number[] }> =
    [];
  const fillRectCalls: Array<{ style: string; w: number; h: number }> = [];
  let currentTransform = [1, 0, 0, 1, 0, 0];
  const transformStack: number[][] = [];

  const trackedCtx = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    save() {
      transformStack.push([...currentTransform]);
    },
    restore() {
      currentTransform = transformStack.pop() ?? [1, 0, 0, 1, 0, 0];
    },
    transform() {},
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      currentTransform = [a, b, c, d, e, f];
    },
    translate() {},
    rotate() {},
    scale() {},
    clearRect(x: number, y: number, w: number, h: number) {
      clearRectCalls.push({ x, y, w, h, transform: [...currentTransform] });
      hasDirtyPixels = false;
    },
    fillRect(_x: number, _y: number, w: number, h: number) {
      fillRectCalls.push({ style: String(this.fillStyle), w, h });
      if (String(this.fillStyle) !== 'transparent') {
        hasDirtyPixels = true;
      }
    },
    fillText() {},
    drawImage() {},
    putImageData() {},
    beginPath() {},
    arc() {},
    fill() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  };

  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value(kind: string) {
      return kind === '2d' ? trackedCtx : null;
    },
  });

  const owner = new ComponentOwner();
  const scope = new Scope();
  let targetRef: RenderTarget2D | undefined;
  let dirtyAfterLoadOpClear: boolean | undefined;
  let dirtyAfterTransparentClear: boolean | undefined;
  let dirtyAfterCompositeClear: boolean | undefined;

  const runtime = createCanvasRuntime({
    canvas,
    owner,
    scope,
    width: 100,
    height: 50,
    driver: env.driver,
    onError(err) {
      throw err;
    },
    createRenderer(c, w, h, ratio) {
      const inner = new Canvas2D(c, w, h, ratio);
      // 模拟不实现 renderFrame 但暴露 2D context 的兼容渲染器，强制走 runWithDefaultFrame2D。
      return {
        backend: 'canvas2d',
        canvas: c,
        context: inner.context,
        resize: inner.resize.bind(inner),
        toPoint: inner.toPoint.bind(inner),
        clear: inner.clear.bind(inner),
        drawWorld: inner.drawWorld.bind(inner),
      } as CanvasRuntimeRenderer;
    },
  });

  try {
    await runtime.controller.switchTo(
      defineGameScene({
        id: 'compat-transparent-clear',
        setup(ctx) {
          targetRef = ctx.graphics.createTarget({ width: 32, height: 32 });
        },
        render(ctx) {
          ctx.frame.pass({ target: targetRef!, clear: '#000000' }, () => {});

          // 1. 写入旧像素后调用 loadOp: 'clear'，必须真正调用 clearRect 擦除像素且不 fillRect。
          hasDirtyPixels = true;
          ctx.frame.pass({ loadOp: 'clear' }, () => {});
          dirtyAfterLoadOpClear = hasDirtyPixels;

          // 2. 再次写入旧像素后调用 clear: 'transparent'，必须再次 clearRect 擦除且不 fillRect。
          hasDirtyPixels = true;
          ctx.frame.pass({ clear: 'transparent' }, () => {});
          dirtyAfterTransparentClear = hasDirtyPixels;

          // 3. composite 对屏幕目标执行透明清屏，也必须调用 clearRect 擦除旧像素。
          hasDirtyPixels = true;
          ctx.frame.composite({ source: targetRef!, mode: 'normal', loadOp: 'clear' });
          dirtyAfterCompositeClear = hasDirtyPixels;

          // 4. 非透明清屏色应先 clearRect 再以指定颜色 fillRect。
          ctx.frame.pass({ clear: '#112233' }, () => {});
        },
      }),
      {},
    );

    env.frame(0);
    assert.equal(dirtyAfterLoadOpClear, false, 'loadOp: clear must erase existing pixels');
    assert.equal(dirtyAfterTransparentClear, false, 'clear: transparent must erase existing pixels');
    assert.equal(dirtyAfterCompositeClear, false, 'composite loadOp: clear must erase existing pixels');
    assert.ok(clearRectCalls.length >= 3, `expected at least 3 clearRect calls, got ${clearRectCalls.length}`);
    for (const call of clearRectCalls) {
      assert.equal(call.x, 0);
      assert.equal(call.y, 0);
      assert.equal(call.w * call.transform[0]!, 200);
      assert.equal(call.h * call.transform[3]!, 100);
    }
    assert.equal(fillRectCalls.length, 1);
    assert.equal(fillRectCalls[0]!.style, '#112233');
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('P1-12: synchronous runtime.dispose() during commitSurface createViewport/resize rolls back candidate without publishing zombie surface', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const initialCanvas = env.document.createElement('canvas');
  container.append(initialCanvas);
  env.document.body.append(container);

  const owner = new ComponentOwner();
  const scope = new Scope();
  let candidateCanvas: HTMLCanvasElement | undefined;
  let candidateDisposeCount = 0;
  let candidateResizeCalls = 0;

  const runtime = createCanvasRuntime({
    canvas: initialCanvas,
    owner,
    scope,
    width: 100,
    height: 50,
    driver: env.driver,
    onError(err) {
      throw err;
    },
    createRenderer(canvas, w, h, ratio) {
      const r = makeFakeRenderer(canvas, 'canvas2d');
      r.resize(w, h, ratio);
      return r;
    },
  });

  try {
    await runtime.controller.switchTo(defineGameScene({ id: 'commit-reentry', setup() {} }), {});
    assert.equal(runtime.surfaceState(), 'ready');

    await assert.rejects(
      runtime.switchRenderer({
        backend: 'webgl2',
        createRenderer(canvas) {
          candidateCanvas = canvas;
          return makeFakeRenderer(canvas, 'webgl2', {
            onResize() {
              candidateResizeCalls++;
              // 第 1 次 resize 发生在 prepareCandidateAsync，第 2 次发生在 commitSurface -> createViewport。
              if (candidateResizeCalls === 2) {
                runtime.dispose();
              }
            },
            onDispose() {
              candidateDisposeCount++;
            },
          });
        },
      }),
      /superseded|disposed/i,
    );

    assert.equal(candidateResizeCalls, 2);
    assert.equal(runtime.disposed, true);
    assert.equal(runtime.surfaceState(), 'disposed');
    assert.equal(runtime.surfaceScope, undefined);
    assert.equal(candidateDisposeCount, 1);
    assert.ok(candidateCanvas);
    assert.equal(candidateCanvas.width, 0);
    assert.equal(candidateCanvas.height, 0);
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});

test('P1-12 R3: re-entrant switchRenderer triggered inside old surface dispose() is not overwritten by first switch ready state', async () => {
  const env = createTrackedWindow(1);
  const container = env.document.createElement('div');
  const canvas = env.document.createElement('canvas');
  container.append(canvas);
  env.document.body.append(container);
  const owner = new ComponentOwner();
  const scope = new Scope();
  let resolveSecond!: (renderer: CanvasRuntimeRenderer) => void;
  let secondSwitchPromise: Promise<unknown> | undefined;

  try {
    const runtime = createCanvasRuntime({
      canvas,
      owner,
      scope,
      width: 100,
      height: 50,
      driver: env.driver,
      onError(err) {
        throw err;
      },
      backendProviders: {
        webgl2: {
          backend: 'webgl2',
          createRenderer(c) {
            return makeFakeRenderer(c, 'webgl2');
          },
        },
        webgpu: {
          backend: 'webgpu',
          createRenderer(c) {
            return new Promise<CanvasRuntimeRenderer>((resolve) => {
              resolveSecond = () => resolve(makeFakeRenderer(c, 'webgpu'));
            });
          },
        },
      },
      createRenderer(c) {
        return makeFakeRenderer(c, 'canvas2d', {
          onDispose() {
            // Re-entrantly start a second async switch while old surface is being disposed!
            secondSwitchPromise = runtime.switchRenderer('webgpu');
          },
        });
      },
    });

    // First switch commits webgl2, whose teardown of canvas2d triggers webgpu switch.
    await assert.rejects(runtime.switchRenderer('webgl2'), /superseded/i);
    assert.ok(secondSwitchPromise);
    // Surface state must remain in the second switch's creating state, NOT prematurely 'ready'!
    assert.equal(runtime.surfaceState(), 'creating');

    let readySettledEarly = false;
    const readyPromise = runtime.whenSurfaceReady().then((info) => {
      readySettledEarly = true;
      return info;
    });
    await settle();
    assert.equal(readySettledEarly, false, 'whenSurfaceReady must not resolve early with webgl2');

    resolveSecond(makeFakeRenderer(env.document.createElement('canvas'), 'webgpu'));
    const info = await readyPromise;
    await secondSwitchPromise;
    assert.equal(info.backend, 'webgpu');
    assert.equal(runtime.backend(), 'webgpu');
    assert.equal(runtime.surfaceState(), 'ready');
  } finally {
    scope.dispose();
    owner.dispose();
    container.remove();
  }
});
