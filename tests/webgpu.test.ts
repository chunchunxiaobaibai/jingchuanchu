import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Camera2D,
  Position2D,
  Shape2D,
  Sprite2D,
  Transform2D,
  type Sprite,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  createWebGPURenderer,
  preparePreferredRendererFactory,
  requestWebGPUDevice,
  type WebGPUDeviceLike,
  type WebGPUDeviceLostInfoLike,
  type WebGPUProviderLike,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { INSTANCE_FLOATS } from '../packages/renderer-2d/webgpu-pipeline.js';

function createMockWebGPU() {
  let resolveLost!: (info: WebGPUDeviceLostInfoLike) => void;
  const lost = new Promise<WebGPUDeviceLostInfoLike>((resolve) => {
    resolveLost = resolve;
  });

  const draws: Array<{
    vertexCount: number;
    instanceCount: number;
    firstVertex: number;
    firstInstance: number;
    textures: unknown[];
  }> = [];
  const uploads: unknown[] = [];
  const destroyedTextures: unknown[] = [];
  const destroyedBuffers: unknown[] = [];
  const configured: Array<{ format: string; alphaMode?: string }> = [];
  let lastInstanceFloats = new Float32Array(0);
  let lastUniformFloats = new Float32Array(0);
  let lastClear: { r: number; g: number; b: number; a: number } | undefined;
  let deviceDestroyed = false;
  let unconfigured = false;

  const uniformBuffers = new Set<unknown>();
  let textureId = 0;

  const device: WebGPUDeviceLike = {
    lost,
    queue: {
      writeBuffer(buffer, _offset, data) {
        const view =
          data instanceof Float32Array
            ? data
            : ArrayBuffer.isView(data)
              ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
              : new Float32Array(data);
        if (uniformBuffers.has(buffer)) {
          lastUniformFloats = new Float32Array(view);
        } else {
          lastInstanceFloats = new Float32Array(view);
        }
      },
      writeTexture() {},
      copyExternalImageToTexture(source) {
        uploads.push(source.source);
      },
      submit() {},
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer(descriptor) {
      const buffer = {
        size: descriptor.size,
        destroy() {
          destroyedBuffers.push(buffer);
        },
      };
      if (descriptor.size === 16) uniformBuffers.add(buffer);
      return buffer;
    },
    createTexture() {
      const id = ++textureId;
      const view = { id };
      const texture = {
        id,
        createView: () => view,
        destroy() {
          destroyedTextures.push(texture);
        },
      };
      return texture;
    },
    createSampler: () => ({}),
    createBindGroup(descriptor) {
      return {
        textures: descriptor.entries.filter((e) => e.binding >= 2).map((e) => e.resource),
      };
    },
    createCommandEncoder() {
      let currentBindGroup: { textures: unknown[] } | undefined;
      return {
        beginRenderPass(descriptor) {
          lastClear = descriptor.colorAttachments[0]?.clearValue;
          return {
            setPipeline() {},
            setBindGroup(_index, group) {
              currentBindGroup = group as { textures: unknown[] };
            },
            setVertexBuffer() {},
            draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
              draws.push({
                vertexCount,
                instanceCount,
                firstVertex,
                firstInstance,
                textures: currentBindGroup?.textures ?? [],
              });
            },
            end() {},
          };
        },
        finish: () => ({}),
      };
    },
    destroy() {
      deviceDestroyed = true;
    },
  };

  const surfaceTexture = {
    createView: () => ({ surface: true }),
    destroy() {},
  };

  const context = {
    configure(config: { format: string; alphaMode?: string }) {
      configured.push(config);
    },
    getCurrentTexture: () => surfaceTexture,
    unconfigure() {
      unconfigured = true;
    },
  };

  const canvas = {
    width: 300,
    height: 150,
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    getContext(kind: string) {
      if (kind === 'webgpu') return context;
      return null;
    },
  } as unknown as HTMLCanvasElement;

  const provider: WebGPUProviderLike = {
    async requestAdapter() {
      return {
        async requestDevice() {
          return device;
        },
      };
    },
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };

  return {
    canvas,
    device,
    provider,
    draws,
    uploads,
    destroyedTextures,
    destroyedBuffers,
    configured,
    triggerLost: (reason = 'unknown', message = 'simulated loss') =>
      resolveLost({ reason, message }),
    get lastInstanceFloats() {
      return lastInstanceFloats;
    },
    get lastUniformFloats() {
      return lastUniformFloats;
    },
    get lastClear() {
      return lastClear;
    },
    get deviceDestroyed() {
      return deviceDestroyed;
    },
    get unconfigured() {
      return unconfigured;
    },
  };
}

function makeImage(width = 16, height = 8) {
  return {
    [Symbol.toStringTag]: 'HTMLImageElement',
    naturalWidth: width,
    naturalHeight: height,
  } as unknown as HTMLImageElement;
}

function addSprite(world: World, source: CanvasImageSource, options: Partial<Sprite> = {}) {
  const entity = world.create();
  world.set(entity, Sprite2D, { image: source, width: 8, height: 4, layer: 1, ...options });
  return entity;
}

test('WebGPU merges alternating multi-atlas sprites and shapes into a single instanced batch', () => {
  const m = createMockWebGPU();
  const renderer = createWebGPURenderer(m.canvas, 100, 50, 2, {
    device: m.device,
    format: 'bgra8unorm',
  });
  const world = new World();
  try {
    const atlasA = makeImage(16, 8);
    const atlasB = makeImage(16, 8);

    const rect = world.create();
    world.set(rect, Position2D, { x: 2, y: 4 });
    world.set(rect, Shape2D, { kind: 'rect', width: 10, height: 6, color: '#0080ff80', layer: 0 });

    // Alternate two atlases on the same layer inside camera view: should stay in 1 draw call (slots 1 and 2).
    const s1 = addSprite(world, atlasA, {
      anchorX: 0.5,
      anchorY: 0.25,
      flipX: true,
      opacity: 0.5,
      frame: { x: 4, y: 2, width: 8, height: 4 },
    });
    world.set(s1, Position2D, { x: 12, y: 12 });
    const s2 = addSprite(world, atlasB);
    world.set(s2, Position2D, { x: 16, y: 12 });
    const s3 = addSprite(world, atlasA);
    world.set(s3, Position2D, { x: 20, y: 12 });
    const s4 = addSprite(world, atlasB);
    world.set(s4, Position2D, { x: 24, y: 12 });

    const circle = world.create();
    world.set(circle, Position2D, { x: 20, y: 15 });
    world.set(circle, Shape2D, { kind: 'circle', width: 12, height: 12, color: '#ff0000', layer: 2 });

    renderer.clear('#102030');
    renderer.drawWorld(world, new Camera2D(2, 4, 2));

    assert.equal(renderer.drawCalls, 1);
    assert.equal(m.draws.length, 1);
    assert.equal(m.draws[0]!.vertexCount, 6);
    assert.equal(m.draws[0]!.instanceCount, 6);
    assert.deepEqual(m.uploads, [atlasA, atlasB]);
    assert.deepEqual(Array.from(m.lastUniformFloats.slice(0, 2)), [100, 50]);
    assert.deepEqual(renderer.toPoint(110, 70), { x: 50, y: 25 });
    assert.ok(m.lastClear && Math.abs(m.lastClear.r - 16 / 255) < 1e-5);

    // Instance 0 is rect (slot 0, circleMask 0); instance 5 is circle (slot 0, circleMask 1).
    assert.equal(m.lastInstanceFloats[10], 0);
    assert.equal(m.lastInstanceFloats[11], 0);
    assert.equal(m.lastInstanceFloats[5 * INSTANCE_FLOATS + 10], 1);
    assert.equal(m.lastInstanceFloats[5 * INSTANCE_FLOATS + 11], 0);
    // Instance 1 uses atlasA (slot 1), instance 2 uses atlasB (slot 2), instance 3 reuses slot 1.
    assert.equal(m.lastInstanceFloats[1 * INSTANCE_FLOATS + 11], 1);
    assert.equal(m.lastInstanceFloats[2 * INSTANCE_FLOATS + 11], 2);
    assert.equal(m.lastInstanceFloats[3 * INSTANCE_FLOATS + 11], 1);
  } finally {
    world.dispose();
    renderer.dispose();
  }
  assert.equal(m.unconfigured, true);
  assert.equal(m.deviceDestroyed, false);
});

test('WebGPU splits batches only when exceeding 7 distinct sprite textures', () => {
  const m = createMockWebGPU();
  const renderer = createWebGPURenderer(m.canvas, 100, 50, 1, {
    device: m.device,
    format: 'bgra8unorm',
  });
  const world = new World();
  try {
    for (let i = 0; i < 8; i++) addSprite(world, makeImage());
    renderer.drawWorld(world);
    assert.equal(renderer.drawCalls, 2);
    assert.deepEqual(
      m.draws.map((d) => ({ first: d.firstInstance, count: d.instanceCount })),
      [
        { first: 0, count: 7 },
        { first: 7, count: 1 },
      ],
    );
  } finally {
    world.dispose();
    renderer.dispose();
  }
});

test('WebGPU retains unused textures until textureTtlFrames expires and handles device loss', async () => {
  const m = createMockWebGPU();
  let lostInfo: { reason: string; message: string } | undefined;
  const renderer = createWebGPURenderer(m.canvas, 100, 50, 1, {
    device: m.device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
    ownsDevice: true,
    onDeviceLost(info) {
      lostInfo = info;
    },
  });
  const world = new World();
  try {
    const img = makeImage();
    const e = addSprite(world, img);
    renderer.drawWorld(world);
    assert.equal(m.uploads.length, 1);

    // Remove sprite and render 2 frames: still within TTL (not destroyed yet).
    world.destroy(e);
    renderer.drawWorld(world);
    renderer.drawWorld(world);
    assert.equal(m.destroyedTextures.length, 0);

    // 3rd frame without use exceeds TTL=2 -> evicted.
    renderer.drawWorld(world);
    assert.equal(m.destroyedTextures.length, 1);

    // Re-upload and simulate device loss.
    addSprite(world, img);
    renderer.drawWorld(world);
    assert.equal(m.uploads.length, 2);

    m.triggerLost('destroyed', 'gpu reset');
    await Promise.resolve();
    assert.equal(renderer.lost, true);
    assert.deepEqual(lostInfo, { reason: 'destroyed', message: 'gpu reset' });

    const drawsBefore = m.draws.length;
    renderer.drawWorld(world);
    assert.equal(m.draws.length, drawsBefore);
  } finally {
    world.dispose();
    renderer.dispose();
  }
  assert.equal(m.deviceDestroyed, true);
});

test('requestWebGPUDevice respects abort and preparePreferredRendererFactory falls back cleanly', async () => {
  const controller = new AbortController();
  controller.abort();
  const aborted = await requestWebGPUDevice({
    gpu: createMockWebGPU().provider,
    signal: controller.signal,
  });
  assert.equal(aborted, null);

  // 1. WebGPU preferred when available
  const m = createMockWebGPU();
  const preferredGpu = await preparePreferredRendererFactory({
    gpu: m.provider,
    canUseWebGL2: () => true,
  });
  assert.equal(preferredGpu.backend, 'webgpu');
  const r = preferredGpu.createRenderer(m.canvas, 100, 50, 1);
  assert.equal((r as { backend?: string }).backend, 'webgpu');
  if ('dispose' in r) r.dispose();
  preferredGpu.dispose();
  assert.equal(m.deviceDestroyed, true);

  // 2. Fallback to WebGL 2 when WebGPU unavailable
  const fallbackGl = await preparePreferredRendererFactory({
    gpu: null,
    canUseWebGL2: () => true,
  });
  assert.equal(fallbackGl.backend, 'webgl2');
  fallbackGl.dispose();

  // 3. Fallback to Canvas 2D when both WebGPU and WebGL 2 unavailable
  const fallback2d = await preparePreferredRendererFactory({
    gpu: null,
    canUseWebGL2: () => false,
  });
  assert.equal(fallback2d.backend, 'canvas2d');
  fallback2d.dispose();
});

test('preparePreferredRendererFactory falls back on rejected adapter/device requests and preserves abort/validation semantics', async () => {
  const adapterErr = new Error('adapter request rejected');
  let webglProbes = 0;
  const fromAdapterRejectGl = await preparePreferredRendererFactory({
    gpu: {
      requestAdapter: () => Promise.reject(adapterErr),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    },
    canUseWebGL2: () => {
      webglProbes++;
      return true;
    },
  });
  assert.equal(fromAdapterRejectGl.backend, 'webgl2');
  assert.equal(webglProbes, 1);
  assert.equal(fromAdapterRejectGl.diagnostics?.webgpuError, adapterErr);
  assert.equal(fromAdapterRejectGl.diagnostics?.webgpuReason, 'adapter request rejected');
  fromAdapterRejectGl.dispose();

  const deviceErr = new Error('device request rejected');
  webglProbes = 0;
  const fromDeviceReject2d = await preparePreferredRendererFactory({
    gpu: {
      async requestAdapter() {
        return {
          requestDevice: () => Promise.reject(deviceErr),
        };
      },
      getPreferredCanvasFormat: () => 'bgra8unorm',
    },
    canUseWebGL2: () => {
      webglProbes++;
      return false;
    },
  });
  assert.equal(fromDeviceReject2d.backend, 'canvas2d');
  assert.equal(webglProbes, 1);
  assert.equal(fromDeviceReject2d.diagnostics?.webgpuError, deviceErr);
  assert.equal(fromDeviceReject2d.diagnostics?.webgpuReason, 'device request rejected');
  fromDeviceReject2d.dispose();

  // Aborting in-flight device acquisition must reject without probing WebGL 2 and destroy the acquired device.
  const m = createMockWebGPU();
  let resolveDevice!: (device: WebGPUDeviceLike) => void;
  const controller = new AbortController();
  let abortedProbes = 0;
  const pending = preparePreferredRendererFactory({
    signal: controller.signal,
    gpu: {
      async requestAdapter() {
        return {
          requestDevice: () =>
            new Promise<WebGPUDeviceLike>((resolve) => {
              resolveDevice = resolve;
            }),
        };
      },
      getPreferredCanvasFormat: () => 'bgra8unorm',
    },
    canUseWebGL2: () => {
      abortedProbes++;
      return true;
    },
  });
  await Promise.resolve();
  controller.abort(new Error('cancelled-by-caller'));
  resolveDevice(m.device);
  await assert.rejects(pending, /cancelled-by-caller/);
  assert.equal(abortedProbes, 0);
  assert.equal(m.deviceDestroyed, true);

  // Invalid options must fail directly instead of silently falling back.
  await assert.rejects(
    preparePreferredRendererFactory({
      textureTtlFrames: -1,
      canUseWebGL2: () => true,
    }),
    /Invalid textureTtlFrames/,
  );
  await assert.rejects(
    preparePreferredRendererFactory({
      powerPreference: 'invalid' as 'high-performance',
      canUseWebGL2: () => true,
    }),
    /Invalid powerPreference/,
  );
});

test('drawWorld unlocks bulkQuery iterator even when an entity throws during traversal', () => {
  const m = createMockWebGPU();
  const renderer = createWebGPURenderer(m.canvas, 100, 50, 1, {
    device: m.device,
    format: 'bgra8unorm',
  });
  const world = new World();
  try {
    const bad = world.create();
    world.set(bad, Transform2D, { x: Number.NaN, y: 0 });
    world.set(bad, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#ffffff', layer: 0 });
    assert.throws(() => renderer.drawWorld(world));

    // World must remain writable after failed drawWorld (bulkIteratorActive unlocked).
    const ok = world.create();
    assert.doesNotThrow(() => world.set(ok, Position2D, { x: 1, y: 2 }));
  } finally {
    world.dispose();
    renderer.dispose();
  }
});
