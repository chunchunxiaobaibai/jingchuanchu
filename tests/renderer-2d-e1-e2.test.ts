import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Camera2D,
  Canvas2D,
  Position2D,
  Shape2D,
  Sprite2D,
  createTexture2D,
  parseColor2D,
  type PortableTextureSource,
  type TextureView2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import {
  createWebGPURenderer,
  type WebGPUDeviceLike,
  type WebGPUDeviceLostInfoLike,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { mockWebGL2 } from './fixtures/webgl2.js';

function approxEqual(actual: number, expected: number, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function approxRgba(
  actual: readonly [number, number, number, number],
  expected: readonly [number, number, number, number],
  eps = 1e-3,
) {
  for (let i = 0; i < 4; i++) {
    approxEqual(actual[i]!, expected[i]!, eps);
  }
}

function fakeSource(tag: string, props: Record<string, unknown>): PortableTextureSource {
  return { [Symbol.toStringTag]: tag, ...props } as unknown as PortableTextureSource;
}

function rgbaPixels(width: number, height: number, r = 255, g = 0, b = 0, a = 128) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { data, width, height };
}

function createExtendedWebGL2Fixture() {
  const staged: unknown[] = [];
  const texParams: Array<{ texture: object; pname: number; param: number }> = [];
  const texImageCalls: Array<{ argCount: number; width?: number; height?: number; source?: unknown }> = [];
  const texSubImageCalls: Array<{ x: number; y: number; width: number; height: number; pixels: Uint8Array }> = [];
  const clearColors: Array<[number, number, number, number]> = [];
  const staging = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (source: unknown) => staged.push(source) }),
  };
  const canvas = Object.assign(new EventTarget(), {
    width: 200,
    height: 100,
    ownerDocument: { defaultView: null, createElement: () => staging },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
  }) as unknown as HTMLCanvasElement;
  const base = mockWebGL2(canvas);
  let boundTexture: object = {};
  const gl = new Proxy(base.gl as unknown as Record<PropertyKey, unknown>, {
    get(target, key) {
      if (key === 'bindTexture') {
        return (_target: number, texture: object) => {
          boundTexture = texture;
          (target.bindTexture as (...args: unknown[]) => void)(_target, texture);
        };
      }
      if (key === 'texParameteri') {
        return (_target: number, pname: number, param: number) => {
          texParams.push({ texture: boundTexture, pname, param });
        };
      }
      if (key === 'texImage2D') {
        return (...args: unknown[]) => {
          if (args.length === 9) {
            texImageCalls.push({
              argCount: 9,
              width: args[3] as number,
              height: args[4] as number,
              source: args[8],
            });
          } else if (args.length === 6) {
            texImageCalls.push({ argCount: 6, source: args[5] });
          }
          (target.texImage2D as (...a: unknown[]) => void)(...args);
        };
      }
      if (key === 'texSubImage2D') {
        return (
          _target: number,
          _level: number,
          x: number,
          y: number,
          width: number,
          height: number,
          _format: number,
          _type: number,
          pixels: Uint8Array,
        ) => {
          texSubImageCalls.push({ x, y, width, height, pixels });
        };
      }
      if (key === 'clearColor') {
        return (r: number, g: number, b: number, a: number) => {
          clearColors.push([r, g, b, a]);
        };
      }
      return target[key];
    },
  }) as unknown as WebGL2RenderingContext;
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: () => gl,
  });
  return {
    ...base,
    canvas,
    gl,
    staged,
    texParams,
    texImageCalls,
    texSubImageCalls,
    clearColors,
  };
}

function createExtendedWebGPUFixture() {
  let resolveLost!: (info: WebGPUDeviceLostInfoLike) => void;
  const lost = new Promise<WebGPUDeviceLostInfoLike>((resolve) => {
    resolveLost = resolve;
  });

  const samplers: Array<Record<string, unknown>> = [];
  const bindGroupCalls: Array<{
    sampler: unknown;
    textures: unknown[];
  }> = [];
  const writeTextureCalls: Array<{
    texture: unknown;
    origin?: { x: number; y: number; z?: number };
    data: Uint8Array;
    size: { width: number; height: number; depthOrArrayLayers?: number };
  }> = [];
  const externalCopies: Array<{ source: unknown; texture: unknown }> = [];
  const destroyedTextures: Array<{ id: number }> = [];
  const draws: Array<{
    instanceCount: number;
    firstInstance: number;
    sampler: unknown;
    textures: unknown[];
  }> = [];
  let lastClear: { r: number; g: number; b: number; a: number } | undefined;
  let textureId = 0;

  const device: WebGPUDeviceLike = {
    lost,
    queue: {
      writeBuffer() {},
      writeTexture(destination, data, _layout, size) {
        const bytes =
          data instanceof Uint8Array
            ? new Uint8Array(data)
            : ArrayBuffer.isView(data)
              ? new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
              : new Uint8Array(data.slice(0));
        writeTextureCalls.push({
          texture: destination.texture,
          ...(destination.origin !== undefined ? { origin: destination.origin } : {}),
          data: bytes,
          size,
        });
      },
      copyExternalImageToTexture(source, destination) {
        externalCopies.push({ source: source.source, texture: destination.texture });
      },
      submit() {},
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: (descriptor) => ({ size: descriptor.size, destroy() {} }),
    createTexture() {
      const id = ++textureId;
      const view = { viewId: id };
      const texture = {
        id,
        createView: () => view,
        destroy() {
          destroyedTextures.push(texture);
        },
      };
      return texture;
    },
    createSampler(descriptor = {}) {
      const sampler = { ...descriptor };
      samplers.push(sampler);
      return sampler;
    },
    createBindGroup(descriptor) {
      const sampler = descriptor.entries.find((e) => e.binding === 1)?.resource;
      const textures = descriptor.entries.filter((e) => e.binding >= 2).map((e) => e.resource);
      const record = { sampler, textures };
      bindGroupCalls.push(record);
      return record;
    },
    createCommandEncoder() {
      let currentBindGroup: { sampler: unknown; textures: unknown[] } | undefined;
      return {
        beginRenderPass(descriptor) {
          lastClear = descriptor.colorAttachments[0]?.clearValue;
          return {
            setPipeline() {},
            setBindGroup(_index, group) {
              currentBindGroup = group as { sampler: unknown; textures: unknown[] };
            },
            setVertexBuffer() {},
            draw(_vertexCount, instanceCount = 1, _firstVertex = 0, firstInstance = 0) {
              draws.push({
                instanceCount,
                firstInstance,
                sampler: currentBindGroup?.sampler,
                textures: currentBindGroup?.textures ?? [],
              });
            },
            end() {},
          };
        },
        finish: () => ({}),
      };
    },
    destroy() {},
  };

  const surfaceTexture = { createView: () => ({ surface: true }), destroy() {} };
  const context = {
    configure() {},
    getCurrentTexture: () => surfaceTexture,
    unconfigure() {},
  };
  const canvas = {
    width: 200,
    height: 100,
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    getContext: (kind: string) => (kind === 'webgpu' ? context : null),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    device,
    samplers,
    bindGroupCalls,
    writeTextureCalls,
    externalCopies,
    destroyedTextures,
    draws,
    get lastClear() {
      return lastClear;
    },
    triggerLost: () => resolveLost({ reason: 'unknown', message: 'lost' }),
  };
}

test('parseColor2D parses hex, rgb/rgba, hsl/hsla, common names, Canvas2D fallback and rejects invalid input', () => {
  approxRgba(parseColor2D('#f0a'), [1, 0, 170 / 255, 1]);
  approxRgba(parseColor2D('#f0a8'), [1, 0, 170 / 255, 136 / 255]);
  approxRgba(parseColor2D(' #112233 '), [17 / 255, 34 / 255, 51 / 255, 1]);
  approxRgba(parseColor2D('#11223380'), [17 / 255, 34 / 255, 51 / 255, 128 / 255]);

  approxRgba(parseColor2D('rgb(255, 0, 128)'), [1, 0, 128 / 255, 1]);
  approxRgba(parseColor2D('rgba(255, 0, 128, 0.5)'), [1, 0, 128 / 255, 0.5]);
  approxRgba(parseColor2D('rgb(255 0 128 / 50%)'), [1, 0, 128 / 255, 0.5]);
  approxRgba(parseColor2D('rgb(100% 50% 0% / 0.25)'), [1, 0.5, 0, 0.25]);
  approxRgba(parseColor2D('rgb(300, -10, 0, 2)'), [1, 0, 0, 1]);

  approxRgba(parseColor2D('hsl(0, 100%, 50%)'), [1, 0, 0, 1]);
  approxRgba(parseColor2D('hsla(120, 100%, 50%, 0.5)'), [0, 1, 0, 0.5]);
  approxRgba(parseColor2D('hsl(240deg 100% 50% / 50%)'), [0, 0, 1, 0.5]);
  approxRgba(parseColor2D('hsl(0.5turn, 100%, 50%)'), [0, 1, 1, 1]);
  approxRgba(parseColor2D('hsl(-120deg, 100%, 50%)'), [0, 0, 1, 1]);
  approxRgba(parseColor2D('hsl(200grad, 100%, 50%)'), [0, 1, 1, 1]);
  approxRgba(parseColor2D(`hsl(${Math.PI}rad, 100%, 50%)`), [0, 1, 1, 1]);

  approxRgba(parseColor2D('transparent'), [0, 0, 0, 0]);
  approxRgba(parseColor2D('Red'), [1, 0, 0, 1]);
  approxRgba(parseColor2D('rebeccapurple'), [102 / 255, 51 / 255, 153 / 255, 1]);
  approxRgba(parseColor2D('cornflowerblue'), [100 / 255, 149 / 255, 237 / 255, 1]);

  assert.throws(() => parseColor2D(''), /Invalid 2D color/);
  assert.throws(() => parseColor2D('#12345'), /Invalid 2D color/);
  assert.throws(() => parseColor2D('rgb(255, 0, 128 / 0.5)'), /Invalid 2D color/);
  assert.throws(() => parseColor2D('hsl(120, 100, 50)'), /Invalid 2D color/);
  assert.throws(() => parseColor2D('unknowncolor'), /Invalid 2D color/);
  assert.throws(() => parseColor2D(42 as unknown as string), TypeError);

  // Simulate browser 1x1 Canvas2D fallback for unlisted CSS named colors while rejecting invalid names.
  const prevDocument = (globalThis as { document?: Document }).document;
  let fillStyle = '#000000';
  const mockCtx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(value: string) {
      if (value === '#010203' || value === '#040506' || value === 'salmon') {
        fillStyle = value === 'salmon' ? '#fa8072' : value;
      }
    },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    clearRect() {},
    fillRect() {},
    getImageData: () => ({ data: new Uint8ClampedArray([250, 128, 114, 255]) }),
  };
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx }),
  };
  try {
    approxRgba(parseColor2D('salmon'), [250 / 255, 128 / 255, 114 / 255, 1]);
    assert.throws(() => parseColor2D('notarealcssname'), /Invalid 2D color/);
  } finally {
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: Document }).document = prevDocument;
  }
});

test('Canvas2D supports Texture2D filter toggling, pixel sources, hsl tint and optional-camera toWorldPoint', () => {
  const smoothingTrace: boolean[] = [];
  const drawn: Array<{ source: unknown; smoothing: boolean }> = [];
  let putCount = 0;
  const scratchCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '',
      clearRect() {},
      drawImage() {},
      fillRect() {},
      putImageData() {
        putCount++;
      },
    }),
  };
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    setTransform() {},
    save() {},
    restore() {},
    transform() {},
    scale() {},
    drawImage(source: unknown) {
      drawn.push({ source, smoothing: this.imageSmoothingEnabled });
      smoothingTrace.push(this.imageSmoothingEnabled);
    },
  };
  const canvas = {
    width: 200,
    height: 100,
    ownerDocument: { createElement: () => scratchCanvas },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  const renderer = new Canvas2D(canvas, 200, 100, 1);
  const world = new World();
  try {
    const cam = new Camera2D(10, 20, 2);
    assert.deepEqual(renderer.toWorldPoint(110, 70), { x: 100, y: 50 });
    assert.deepEqual(renderer.toWorldPoint(110, 70, cam), cam.screenToWorld({ x: 100, y: 50 }));

    const texCanvas = fakeSource('HTMLCanvasElement', { width: 8, height: 8 });
    const nearestTex = createTexture2D(texCanvas, { filter: 'nearest' });
    const pixelTex = createTexture2D(rgbaPixels(2, 2, 255, 255, 255, 255), { filter: 'linear' });

    const e1 = world.create();
    world.set(e1, Sprite2D, {
      image: nearestTex as unknown as CanvasImageSource,
      width: 8,
      height: 8,
      layer: 0,
      tint: 'hsl(0, 100%, 50%)',
    });
    const e2 = world.create();
    world.set(e2, Sprite2D, {
      image: pixelTex as unknown as CanvasImageSource,
      width: 4,
      height: 4,
      layer: 1,
    });
    renderer.drawWorld(world);

    assert.deepEqual(smoothingTrace, [false, true]);
    assert.equal(ctx.imageSmoothingEnabled, true);
    assert.equal(putCount, 1);
    assert.equal(drawn[0]!.source, scratchCanvas);
    assert.equal(drawn[1]!.source, scratchCanvas);

    // Disposed Texture2D and source-less TextureView2D fail loudly.
    nearestTex.dispose();
    assert.throws(() => renderer.drawWorld(world), /disposed Texture2D/);

    world.destroy(e1);
    const bareView: TextureView2D = {
      id: 99999,
      width: 4,
      height: 4,
      filter: 'nearest',
      version: 1,
      disposed: false,
    };
    world.set(e2, Sprite2D, {
      image: bareView as unknown as CanvasImageSource,
      width: 4,
      height: 4,
    });
    assert.throws(() => renderer.drawWorld(world), /no readable source/);
  } finally {
    world.dispose();
  }
});

test('WebGL2 unifies colors, Texture2D/canvas/pixel sources, nearest/linear filters, dirty updates, TTL=180 and toWorldPoint', () => {
  const f = createExtendedWebGL2Fixture();
  const renderer = createWebGL2Renderer(f.canvas, 200, 100, 1);
  const world = new World();
  try {
    const cam = new Camera2D(10, 20, 2);
    assert.deepEqual(renderer.toWorldPoint(110, 70), { x: 100, y: 50 });
    assert.deepEqual(renderer.toWorldPoint(110, 70, cam), cam.screenToWorld({ x: 100, y: 50 }));

    renderer.clear('red');
    renderer.clear('#0f0');
    renderer.clear('hsl(240, 100%, 50%)');
    assert.equal(f.clearColors.length, 3);
    approxRgba(f.clearColors[0]!, [1, 0, 0, 1]);
    approxRgba(f.clearColors[1]!, [0, 1, 0, 1]);
    approxRgba(f.clearColors[2]!, [0, 0, 1, 1]);

    const canvasSource = fakeSource('HTMLCanvasElement', { width: 16, height: 16 });
    const offscreenSource = fakeSource('OffscreenCanvas', { width: 8, height: 8 });
    const pixelBuf = rgbaPixels(4, 4, 10, 20, 30, 255);
    const pixelTex = createTexture2D(pixelBuf, { filter: 'nearest' });

    const s1 = world.create();
    world.set(s1, Sprite2D, {
      image: canvasSource as CanvasImageSource,
      width: 16,
      height: 16,
      tint: 'cornflowerblue',
    });
    const s2 = world.create();
    world.set(s2, Sprite2D, {
      image: offscreenSource as CanvasImageSource,
      width: 8,
      height: 8,
    });
    const s3 = world.create();
    world.set(s3, Sprite2D, {
      image: pixelTex as unknown as CanvasImageSource,
      width: 4,
      height: 4,
    });

    const shape = world.create();
    world.set(shape, Position2D, { x: 0, y: 0 });
    world.set(shape, Shape2D, { kind: 'rect', width: 4, height: 4, color: 'gold', layer: -1 });

    renderer.drawWorld(world);
    assert.equal(renderer.stats.textureCount, 3);
    // 1 initial 1x1 solid texture upload from pipeline init + 3 sprite textures.
    assert.equal(f.texImageCalls.length, 4);
    assert.equal(f.texImageCalls[3]!.argCount, 9);

    const minFilterPname = f.gl.TEXTURE_MIN_FILTER;
    const magFilterPname = f.gl.TEXTURE_MAG_FILTER;
    const nearFilter = f.gl.NEAREST;
    const linFilter = f.gl.LINEAR;
    const canvasMin = f.texParams.find((p) => p.pname === minFilterPname && p.param === linFilter);
    const nearestMin = f.texParams.find((p) => p.pname === minFilterPname && p.param === nearFilter);
    const nearestMag = f.texParams.find((p) => p.pname === magFilterPname && p.param === nearFilter);
    assert.ok(canvasMin, 'raw canvas defaults to LINEAR');
    assert.ok(nearestMin && nearestMag, 'nearest Texture2D sets NEAREST min/mag');

    // Dirty sub-rect update triggers texSubImage2D on next drawWorld.
    pixelBuf.data[4] = 200;
    pixelTex.update({ x: 1, y: 0, width: 2, height: 1 });
    renderer.drawWorld(world);
    assert.equal(f.texSubImageCalls.length, 1);
    assert.equal(f.texSubImageCalls[0]!.x, 1);
    assert.equal(f.texSubImageCalls[0]!.width, 2);
    assert.equal(f.texSubImageCalls[0]!.pixels.byteLength, 2 * 1 * 4);

    // Disposing Texture2D deletes its GPU texture immediately.
    pixelTex.dispose();
    assert.equal(f.deletedTextures.length, 1);
    assert.equal(renderer.stats.textureCount, 2);

    // Default TTL is 180 frames: unused textures stay cached through frame +180 and evict on +181.
    world.destroy(s1);
    world.destroy(s2);
    world.destroy(s3);
    for (let i = 0; i < 180; i++) renderer.drawWorld(world);
    assert.equal(f.deletedTextures.length, 1);
    renderer.drawWorld(world);
    assert.equal(f.deletedTextures.length, 3);
    assert.equal(renderer.stats.textureCount, 0);
  } finally {
    renderer.dispose();
    world.dispose();
  }

  // Explicit textureTtlFrames: 0 preserves immediate next-frame eviction.
  const f0 = createExtendedWebGL2Fixture();
  const r0 = createWebGL2Renderer(f0.canvas, 200, 100, 1, { textureTtlFrames: 0 });
  const w0 = new World();
  try {
    const e = w0.create();
    w0.set(e, Sprite2D, {
      image: fakeSource('HTMLCanvasElement', { width: 4, height: 4 }) as CanvasImageSource,
      width: 4,
      height: 4,
    });
    r0.drawWorld(w0);
    w0.destroy(e);
    r0.drawWorld(w0);
    assert.equal(f0.deletedTextures.length, 1);
  } finally {
    r0.dispose();
    w0.dispose();
  }
});

test('WebGPU unifies colors, Texture2D filters/updates, LRU color/bindGroup caches and stats', () => {
  const m = createExtendedWebGPUFixture();
  const renderer = createWebGPURenderer(m.canvas, 200, 100, 1, {
    device: m.device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
  });
  const world = new World();
  try {
    const cam = new Camera2D(10, 20, 2);
    assert.deepEqual(renderer.toWorldPoint(110, 70), { x: 100, y: 50 });
    assert.deepEqual(renderer.toWorldPoint(110, 70, cam), cam.screenToWorld({ x: 100, y: 50 }));

    assert.equal(m.samplers.length, 2);
    assert.deepEqual(
      m.samplers.map((s) => s.magFilter),
      ['linear', 'nearest'],
    );
    const [linearSampler, nearestSampler] = m.samplers;

    renderer.clear('hsl(120, 100%, 50%)');
    const canvasSource = fakeSource('HTMLCanvasElement', { width: 8, height: 8 });
    const nearestTex = createTexture2D(canvasSource, { filter: 'nearest' });
    const pixelBuf = rgbaPixels(2, 2, 200, 100, 50, 128);
    const linearPixelTex = createTexture2D(pixelBuf, { filter: 'linear' });

    const shape = world.create();
    world.set(shape, Position2D, { x: 0, y: 0 });
    world.set(shape, Shape2D, { kind: 'rect', width: 4, height: 4, color: 'crimson', layer: 0 });
    const s1 = world.create();
    world.set(s1, Sprite2D, {
      image: nearestTex as unknown as CanvasImageSource,
      width: 8,
      height: 8,
      layer: 1,
    });
    const s2 = world.create();
    world.set(s2, Sprite2D, {
      image: linearPixelTex as unknown as CanvasImageSource,
      width: 2,
      height: 2,
      layer: 2,
    });

    renderer.drawWorld(world);
    assert.ok(m.lastClear);
    approxRgba(
      [m.lastClear.r, m.lastClear.g, m.lastClear.b, m.lastClear.a],
      [0, 1, 0, 1],
    );
    // Shape shares batch with first sprite (nearest); second sprite (linear) splits into a 2nd batch.
    assert.equal(renderer.drawCalls, 2);
    assert.equal(m.draws[0]!.sampler, nearestSampler);
    assert.equal(m.draws[0]!.instanceCount, 2);
    assert.equal(m.draws[1]!.sampler, linearSampler);
    assert.equal(m.draws[1]!.instanceCount, 1);

    // Raw pixel upload was premultiplied for WebGPU alpha blending.
    const initialUpload = m.writeTextureCalls.at(-1)!;
    assert.equal(initialUpload.data[0], Math.round((200 * 128) / 255));
    assert.equal(initialUpload.data[1], Math.round((100 * 128) / 255));
    assert.equal(initialUpload.data[2], Math.round((50 * 128) / 255));
    assert.equal(initialUpload.data[3], 128);

    // Steady-state repeated frames reuse cached GPUBindGroups without new allocations.
    assert.equal(renderer.stats.bindGroupCreates, 2);
    assert.equal(renderer.stats.bindGroupReuses, 0);
    for (let i = 0; i < 5; i++) renderer.drawWorld(world);
    assert.equal(renderer.stats.bindGroupCreates, 2);
    assert.equal(renderer.stats.bindGroupReuses, 10);
    assert.equal(renderer.stats.bindGroupCacheSize, 2);

    // Dirty partial update uploads only the dirty sub-rect while keeping the bind group cached.
    pixelBuf.data[4] = 255;
    pixelBuf.data[7] = 255;
    linearPixelTex.update({ x: 1, y: 0, width: 1, height: 1 });
    renderer.drawWorld(world);
    const subUpload = m.writeTextureCalls.at(-1)!;
    assert.deepEqual(subUpload.origin, { x: 1, y: 0, z: 0 });
    assert.equal(subUpload.size.width, 1);
    assert.equal(subUpload.size.height, 1);
    assert.equal(renderer.stats.bindGroupCreates, 2);
    assert.equal(renderer.stats.bindGroupReuses, 12);

    // Resizing a canvas-backed Texture2D swaps physical texture and evicts stale bind groups.
    (canvasSource as { width: number }).width = 16;
    nearestTex.update();
    const evictionsBeforeResize = renderer.stats.bindGroupEvictions;
    renderer.drawWorld(world);
    assert.ok(renderer.stats.bindGroupEvictions > evictionsBeforeResize);
    assert.equal(renderer.stats.bindGroupCreates, 3);
    assert.equal(m.destroyedTextures.length, 1);

    // Disposing Texture2D destroys its GPU texture and evicts dependent bind groups.
    const evictionsBeforeDispose = renderer.stats.bindGroupEvictions;
    nearestTex.dispose();
    assert.ok(renderer.stats.bindGroupEvictions > evictionsBeforeDispose);
    assert.equal(m.destroyedTextures.length, 2);

    // TTL eviction (textureTtlFrames: 2) also drops dependent bind groups instead of leaving stale entries.
    world.destroy(s1);
    world.destroy(s2);
    for (let i = 0; i < 3; i++) renderer.drawWorld(world);
    assert.equal(renderer.stats.textureCount, 0);
    assert.equal(m.destroyedTextures.length, 3);
    assert.equal(renderer.stats.bindGroupCacheSize, 1);

    // colorCache is capped at 1024 entries (LRU).
    for (let i = 0; i < 1200; i++) {
      renderer.clear(`rgb(${i % 256}, ${(i >> 2) % 256}, ${(i >> 4) % 256})`);
    }
    assert.equal(renderer.stats.colorCacheSize, 1024);
  } finally {
    renderer.dispose();
    world.dispose();
  }

  // BindGroup cache is capped at 512 entries (LRU) even when all textures stay alive within TTL.
  const mLru = createExtendedWebGPUFixture();
  const rLru = createWebGPURenderer(mLru.canvas, 200, 100, 1, {
    device: mLru.device,
    format: 'bgra8unorm',
    textureTtlFrames: 1000,
  });
  const wLru = new World();
  try {
    const pool = Array.from({ length: 520 }, () =>
      fakeSource('HTMLCanvasElement', { width: 4, height: 4 }),
    );
    const spriteEntity = wLru.create();
    for (const src of pool) {
      wLru.set(spriteEntity, Sprite2D, {
        image: src as CanvasImageSource,
        width: 4,
        height: 4,
      });
      rLru.drawWorld(wLru);
    }
    assert.equal(rLru.stats.bindGroupCacheSize, 512);
    assert.equal(rLru.stats.bindGroupCreates, 520);
    assert.ok(rLru.stats.bindGroupEvictions >= 8);
  } finally {
    rLru.dispose();
    wLru.dispose();
  }
});

test('P2-01 & P3-01: explicit pixelRatio > 2 is honored across all renderers and Canvas2D.dispose() releases scratch canvases', () => {
  const makeCanvas2DMock = () => {
    const scratchCanvases: Array<{ width: number; height: number }> = [];
    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      setTransform() {},
      save() {},
      restore() {},
      transform() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
    const canvas = {
      width: 0,
      height: 0,
      ownerDocument: {
        createElement: () => {
          const scratch = {
            width: 0,
            height: 0,
            getContext: () => ({
              globalCompositeOperation: 'source-over',
              globalAlpha: 1,
              fillStyle: '',
              setTransform() {},
              clearRect() {},
              drawImage() {},
              fillRect() {},
              putImageData() {},
            }),
          };
          scratchCanvases.push(scratch);
          return scratch;
        },
      },
      getContext: (kind: string) => (kind === '2d' ? ctx : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 50 }),
    } as unknown as HTMLCanvasElement;
    return { canvas, scratchCanvases };
  };

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { devicePixelRatio: 3 };
  try {
    // 1. Canvas2D: explicit DPR=3 honored; omitted DPR still capped at 2
    const c1 = makeCanvas2DMock();
    const rExplicit = new Canvas2D(c1.canvas, 100, 50, 3);
    assert.equal(c1.canvas.width, 300);
    assert.equal(c1.canvas.height, 150);
    rExplicit.resize(100, 50, 4);
    assert.equal(c1.canvas.width, 400);
    assert.equal(c1.canvas.height, 200);
    rExplicit.dispose();

    const cDefault = makeCanvas2DMock();
    const rDefault = new Canvas2D(cDefault.canvas, 100, 50);
    assert.equal(cDefault.canvas.width, 200);
    assert.equal(cDefault.canvas.height, 100);
    rDefault.dispose();

    // 2. WebGL2: explicit DPR=3 honored; omitted DPR capped at 2
    const glFix = createExtendedWebGL2Fixture();
    Object.defineProperty(glFix.canvas, 'ownerDocument', {
      configurable: true,
      value: {
        defaultView: { devicePixelRatio: 3 },
        createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
      },
    });
    const glExplicit = createWebGL2Renderer(glFix.canvas, 100, 50, 3);
    assert.equal(glFix.canvas.width, 300);
    assert.equal(glFix.canvas.height, 150);
    glExplicit.resize(100, 50, 3.5);
    assert.equal(glFix.canvas.width, 350);
    assert.equal(glFix.canvas.height, 175);
    glExplicit.dispose();

    const glDefaultFix = createExtendedWebGL2Fixture();
    Object.defineProperty(glDefaultFix.canvas, 'ownerDocument', {
      configurable: true,
      value: {
        defaultView: { devicePixelRatio: 3 },
        createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
      },
    });
    const glDefault = createWebGL2Renderer(glDefaultFix.canvas, 100, 50);
    assert.equal(glDefaultFix.canvas.width, 200);
    assert.equal(glDefaultFix.canvas.height, 100);
    glDefault.dispose();

    // 3. WebGPU: explicit DPR=3 honored; omitted DPR capped at 2
    const gpuFix = createExtendedWebGPUFixture();
    Object.defineProperty(gpuFix.canvas, 'ownerDocument', {
      configurable: true,
      value: { defaultView: { devicePixelRatio: 3 } },
    });
    const gpuExplicit = createWebGPURenderer(gpuFix.canvas, 100, 50, 3, {
      device: gpuFix.device,
      format: 'bgra8unorm',
    });
    assert.equal(gpuFix.canvas.width, 300);
    assert.equal(gpuFix.canvas.height, 150);
    gpuExplicit.resize(100, 50, 3.5);
    assert.equal(gpuFix.canvas.width, 350);
    assert.equal(gpuFix.canvas.height, 175);
    gpuExplicit.dispose();

    const gpuDefaultFix = createExtendedWebGPUFixture();
    Object.defineProperty(gpuDefaultFix.canvas, 'ownerDocument', {
      configurable: true,
      value: { defaultView: { devicePixelRatio: 3 } },
    });
    const gpuDefault = createWebGPURenderer(gpuDefaultFix.canvas, 100, 50, undefined, {
      device: gpuDefaultFix.device,
      format: 'bgra8unorm',
    });
    assert.equal(gpuDefaultFix.canvas.width, 200);
    assert.equal(gpuDefaultFix.canvas.height, 100);
    gpuDefault.dispose();

    // 4. P3-01: Canvas2D.dispose() zeroes and clears allocated scratch canvases
    const cScratch = makeCanvas2DMock();
    const rScratch = new Canvas2D(cScratch.canvas, 16, 16, 1);
    const scratchWorld = new World();
    try {
      const e1 = scratchWorld.create();
      scratchWorld.set(e1, Sprite2D, {
        image: createTexture2D(rgbaPixels(4, 4, 255, 0, 0, 255)) as unknown as CanvasImageSource,
        width: 4,
        height: 4,
        tint: '#00ff00',
      });
      rScratch.drawWorld(scratchWorld);
      assert.ok(cScratch.scratchCanvases.length >= 2, 'Expected pixelScratch and tintScratch to be allocated');
      assert.ok(cScratch.scratchCanvases.some((s) => s.width > 0 && s.height > 0));
      rScratch.dispose();
      for (const scratch of cScratch.scratchCanvases) {
        assert.equal(scratch.width, 0);
        assert.equal(scratch.height, 0);
      }
    } finally {
      scratchWorld.dispose();
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  }
});
