import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  BLEND_EQUATION_2D,
  COMPOSITE_BLEND_EQUATION_2D,
  Camera2D,
  Canvas2D,
  Position2D,
  RenderList2D,
  RenderTarget2D,
  Shape2D,
  Sprite2D,
  Transform2D,
  TransformFrameCache,
  blendPremultipliedPixel2D,
  createRenderList2D,
  createRenderTarget2D,
  createSceneGraphics2D,
  createTexture2D,
  evaluateSpriteMaterialPixel2D,
  isRenderTarget2D,
  normalizeSpriteMaterial2D,
  parseColor2D,
  resolveBlendState2D,
  type PortableTextureSource,
  type SpriteEffect2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import { Tilemap2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/tilemap';
import {
  createGridBitmapFont,
  layoutBitmapText,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/bitmap-text';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import {
  createWebGPURenderer,
  type WebGPUDeviceLike,
  type WebGPUDeviceLostInfoLike,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { visitWorldDrawItems } from '../packages/renderer-2d/draw-world.js';
import { INSTANCE_FLOATS } from '../packages/renderer-2d/webgpu-pipeline.js';
import { mockWebGL2 } from './fixtures/webgl2.js';

function approx(actual: number, expected: number, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function fakeImage(width = 16, height = 16): HTMLImageElement {
  return {
    [Symbol.toStringTag]: 'HTMLImageElement',
    naturalWidth: width,
    naturalHeight: height,
  } as unknown as HTMLImageElement;
}

function rgbaPixels(width: number, height: number, r: number, g: number, b: number, a: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { data, width, height };
}

interface PixelCanvasOp {
  readonly op: string;
  readonly composite: string;
  readonly alpha: number;
  readonly fillStyle?: string;
  readonly args: unknown[];
}

interface PixelCanvasMock {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: Record<string, unknown>;
  readonly ops: PixelCanvasOp[];
  readonly createdChildren: PixelCanvasMock[];
  readonly pixels: Uint8ClampedArray;
}

/** In-memory RGBA canvas mock supporting fillRect, clearRect, drawImage, getImageData, and putImageData. */
function createPixelCanvasMock(initialW = 0, initialH = 0): PixelCanvasMock {
  let width = initialW;
  let height = initialH;
  let pixels = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4);
  const ops: PixelCanvasOp[] = [];

  const realloc = () => {
    pixels = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4);
  };

  const state = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over' as GlobalCompositeOperation,
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
  };

  const parseCssFill = (css: string): [number, number, number, number] => {
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(css.trim());
    if (rgb) {
      const parts = rgb[1]!.split(',').map((s) => Number(s.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, Math.round((parts[3] ?? 1) * 255)];
    }
    const hex = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(css.trim());
    if (hex) {
      const r = parseInt(hex[1]!.slice(0, 2), 16);
      const g = parseInt(hex[1]!.slice(2, 4), 16);
      const b = parseInt(hex[1]!.slice(4, 6), 16);
      const a = hex[2] ? parseInt(hex[2], 16) : 255;
      return [r, g, b, a];
    }
    return [0, 0, 0, 255];
  };

  const ctx = {
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      state.globalCompositeOperation = v;
    },
    get imageSmoothingEnabled() {
      return state.imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(v: boolean) {
      state.imageSmoothingEnabled = v;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      state.lineCap = v;
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      state.lineJoin = v;
    },
    setTransform() {},
    save() {},
    restore() {},
    transform() {},
    scale() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    stroke() {
      ops.push({
        op: 'stroke',
        composite: state.globalCompositeOperation,
        alpha: state.globalAlpha,
        args: [],
      });
    },
    fill() {
      ops.push({
        op: 'fill',
        composite: state.globalCompositeOperation,
        alpha: state.globalAlpha,
        fillStyle: state.fillStyle,
        args: [],
      });
    },
    clearRect(...args: unknown[]) {
      pixels.fill(0);
      ops.push({
        op: 'clearRect',
        composite: state.globalCompositeOperation,
        alpha: state.globalAlpha,
        args,
      });
    },
    fillRect(...args: unknown[]) {
      const [r, g, b, a] = parseCssFill(state.fillStyle);
      const effA = Math.round(a * state.globalAlpha);
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        pixels[i + 3] = effA;
      }
      ops.push({
        op: 'fillRect',
        composite: state.globalCompositeOperation,
        alpha: state.globalAlpha,
        fillStyle: state.fillStyle,
        args,
      });
    },
    drawImage(source: unknown, ...args: unknown[]) {
      const srcMock = source as { __pixels?: () => Uint8ClampedArray };
      if (typeof srcMock?.__pixels === 'function') {
        const srcPixels = srcMock.__pixels();
        const len = Math.min(pixels.length, srcPixels.length);
        for (let i = 0; i < len; i += 4) {
          const sa = ((srcPixels[i + 3] ?? 0) / 255) * state.globalAlpha;
          if (sa <= 0) continue;
          if (state.globalCompositeOperation === 'source-over') {
            pixels[i] = srcPixels[i]!;
            pixels[i + 1] = srcPixels[i + 1]!;
            pixels[i + 2] = srcPixels[i + 2]!;
            pixels[i + 3] = Math.round(sa * 255);
          }
        }
      }
      ops.push({
        op: 'drawImage',
        composite: state.globalCompositeOperation,
        alpha: state.globalAlpha,
        args: [source, ...args],
      });
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const out = new Uint8ClampedArray(w * h * 4);
      out.set(pixels.subarray(0, Math.min(out.length, pixels.length)));
      return { data: out, width: w, height: h } as ImageData;
    },
    putImageData(imageData: ImageData) {
      pixels.set(imageData.data.subarray(0, Math.min(pixels.length, imageData.data.length)));
    },
  };

  const createdChildren: PixelCanvasMock[] = [];
  const canvas = {
    get width() {
      return width;
    },
    set width(v: number) {
      width = v;
      realloc();
    },
    get height() {
      return height;
    },
    set height(v: number) {
      height = v;
      realloc();
    },
    __pixels: () => pixels,
    ownerDocument: {
      createElement(tag: string) {
        assert.equal(tag, 'canvas');
        const child = createPixelCanvasMock();
        createdChildren.push(child);
        return child.canvas;
      },
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: width || 200, height: height || 100 }),
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    ctx,
    ops,
    createdChildren,
    get pixels() {
      return pixels;
    },
  };
}

function createPipelineWebGL2Fixture() {
  const blendSeparateCalls: Array<[number, number, number, number]> = [];
  const uniform4fCalls: Array<{ name: string; values: [number, number, number, number] }> = [];
  const framebuffers: Array<{ id: number; deleted: boolean }> = [];
  const boundFramebuffers: Array<object | null> = [];
  const drawFramebuffers: Array<object | null> = [];
  const clearColors: Array<[number, number, number, number]> = [];
  let currentFbo: object | null = null;
  let nextFboId = 1;

  const canvas = Object.assign(new EventTarget(), {
    width: 200,
    height: 100,
    ownerDocument: {
      defaultView: null,
      createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
  }) as unknown as HTMLCanvasElement;

  const base = mockWebGL2(canvas);
  const gl = new Proxy(base.gl as unknown as Record<PropertyKey, unknown>, {
    get(target, key) {
      if (key === 'getUniformLocation') {
        return (_program: unknown, name: string) => ({ name });
      }
      if (key === 'uniform4f') {
        return (loc: { name: string }, a: number, b: number, c: number, d: number) => {
          uniform4fCalls.push({ name: loc.name, values: [a, b, c, d] });
        };
      }
      if (key === 'blendFuncSeparate') {
        return (cSrc: number, cDst: number, aSrc: number, aDst: number) => {
          blendSeparateCalls.push([cSrc, cDst, aSrc, aDst]);
        };
      }
      if (key === 'createFramebuffer') {
        return () => {
          const fbo = { id: nextFboId++, deleted: false };
          framebuffers.push(fbo);
          return fbo;
        };
      }
      if (key === 'deleteFramebuffer') {
        return (fbo: { deleted: boolean } | null) => {
          if (fbo) fbo.deleted = true;
        };
      }
      if (key === 'bindFramebuffer') {
        return (_target: number, fbo: object | null) => {
          currentFbo = fbo;
          boundFramebuffers.push(fbo);
        };
      }
      if (key === 'drawArrays') {
        return (...args: unknown[]) => {
          drawFramebuffers.push(currentFbo);
          return (target.drawArrays as (...a: unknown[]) => unknown)(...args);
        };
      }
      if (key === 'checkFramebufferStatus') {
        return () => (base.gl as unknown as Record<string, number>).FRAMEBUFFER_COMPLETE;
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
    blendSeparateCalls,
    uniform4fCalls,
    framebuffers,
    boundFramebuffers,
    drawFramebuffers,
    clearColors,
  };
}

function createPipelineWebGPUFixture() {
  let resolveLost!: (info: WebGPUDeviceLostInfoLike) => void;
  const lost = new Promise<WebGPUDeviceLostInfoLike>((resolve) => {
    resolveLost = resolve;
  });

  const pipelineDescriptors: Array<Record<string, unknown>> = [];
  const createdTextures: Array<{
    id: number;
    size: { width: number; height: number; depthOrArrayLayers?: number };
    format: string;
    usage: number;
    view: { id: number };
    destroyed: boolean;
  }> = [];
  const renderPasses: Array<{
    view: unknown;
    loadOp: 'clear' | 'load';
    clearValue?: { r: number; g: number; b: number; a: number };
    draws: Array<{ pipelineIndex: number; instanceCount: number; firstInstance: number }>;
  }> = [];
  let submitCount = 0;
  let lastInstanceFloats = new Float32Array(0);
  const uniformBuffers = new Set<unknown>();
  let nextTextureId = 0;
  let nextPipelineIndex = 0;
  const pipelineIndexMap = new Map<unknown, number>();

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
        if (!uniformBuffers.has(buffer)) {
          lastInstanceFloats = new Float32Array(view);
        }
      },
      writeTexture() {},
      copyExternalImageToTexture() {},
      submit() {
        submitCount++;
      },
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline(descriptor) {
      const idx = nextPipelineIndex++;
      const handle = { pipelineIndex: idx };
      pipelineDescriptors.push(descriptor);
      pipelineIndexMap.set(handle, idx);
      return handle;
    },
    createBuffer(descriptor) {
      const buf = { size: descriptor.size, destroy() {} };
      if (descriptor.size === 16) uniformBuffers.add(buf);
      return buf;
    },
    createTexture(descriptor) {
      const id = ++nextTextureId;
      const view = { id };
      const record = {
        id,
        size: descriptor.size,
        format: descriptor.format,
        usage: descriptor.usage,
        view,
        destroyed: false,
      };
      createdTextures.push(record);
      return {
        createView: () => view,
        destroy() {
          record.destroyed = true;
        },
      };
    },
    createSampler: () => ({}),
    createBindGroup: (descriptor) => ({ entries: descriptor.entries }),
    createCommandEncoder() {
      return {
        beginRenderPass(descriptor) {
          const att = descriptor.colorAttachments[0]!;
          const passRecord = {
            view: att.view,
            loadOp: att.loadOp,
            ...(att.clearValue !== undefined ? { clearValue: att.clearValue } : {}),
            draws: [] as Array<{ pipelineIndex: number; instanceCount: number; firstInstance: number }>,
          };
          renderPasses.push(passRecord);
          let currentPipelineIndex = -1;
          return {
            setPipeline(pipeline) {
              currentPipelineIndex = pipelineIndexMap.get(pipeline) ?? -1;
            },
            setBindGroup() {},
            setVertexBuffer() {},
            draw(_v, instanceCount = 1, _fv = 0, firstInstance = 0) {
              passRecord.draws.push({
                pipelineIndex: currentPipelineIndex,
                instanceCount,
                firstInstance,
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

  const screenView = { surface: true };
  const surfaceTexture = { createView: () => screenView, destroy() {} };
  const context = {
    configure() {},
    getCurrentTexture: () => surfaceTexture,
    unconfigure() {},
  };
  const canvas = {
    width: 200,
    height: 100,
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    getContext: (kind: string) => (kind === 'webgpu' ? context : null),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    device,
    screenView,
    pipelineDescriptors,
    createdTextures,
    renderPasses,
    get submitCount() {
      return submitCount;
    },
    get lastInstanceFloats() {
      return lastInstanceFloats;
    },
    triggerLost: () => resolveLost({ reason: 'unknown', message: 'simulated loss' }),
  };
}

test('E6: default viewport culling runs with identity camera when camera is omitted', () => {
  const world = new World();
  try {
    const offFar = world.create();
    world.set(offFar, Position2D, { x: 5000, y: 5000 });
    world.set(offFar, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#ff0000', layer: 0 });

    const offLeft = world.create();
    world.set(offLeft, Transform2D, { x: -50, y: 20 });
    world.set(offLeft, Sprite2D, { image: fakeImage(), width: 10, height: 10, layer: 1 });

    const inside = world.create();
    world.set(inside, Position2D, { x: 20, y: 20 });
    world.set(inside, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#00ff00', layer: 0 });

    const partialEdge = world.create();
    world.set(partialEdge, Position2D, { x: -2, y: 10 });
    world.set(partialEdge, Shape2D, {
      kind: 'circle',
      width: 8,
      height: 8,
      color: '#0000ff',
      layer: 0,
    });

    const visited: number[] = [];
    visitWorldDrawItems(
      world,
      new TransformFrameCache(),
      undefined,
      (item) => visited.push(item.entity.index),
      { width: 100, height: 100 },
    );
    assert.deepEqual(visited, [inside.index, partialEdge.index]);

    // Omitting viewport preserves unculled traversal.
    const unculled: number[] = [];
    visitWorldDrawItems(world, new TransformFrameCache(), undefined, (item) =>
      unculled.push(item.entity.index),
    );
    assert.equal(unculled.length, 4);

    // WebGL2 and WebGPU drawWorld also cull (5000, 5000) without camera.
    const glWorld = new World();
    const farOnly = glWorld.create();
    glWorld.set(farOnly, Position2D, { x: 5000, y: 5000 });
    glWorld.set(farOnly, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#ff0000', layer: 0 });

    const glFix = createPipelineWebGL2Fixture();
    const glRenderer = createWebGL2Renderer(glFix.canvas, 100, 100, 1);
    glRenderer.drawWorld(glWorld);
    assert.equal(glRenderer.drawCalls, 0);
    glRenderer.dispose();

    const gpuFix = createPipelineWebGPUFixture();
    const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 100, 100, 1, {
      device: gpuFix.device,
      format: 'bgra8unorm',
    });
    gpuRenderer.drawWorld(glWorld);
    assert.equal(gpuRenderer.drawCalls, 0);
    gpuRenderer.dispose();

    const c2dMock = createPixelCanvasMock(100, 100);
    const c2d = new Canvas2D(c2dMock.canvas, 100, 100, 1);
    c2dMock.ops.length = 0;
    c2d.drawWorld(glWorld);
    assert.equal(c2dMock.ops.length, 0);
    glWorld.dispose();
  } finally {
    world.dispose();
  }
});

test('ADR-02: RenderList2D supports all primitives, ribbon, trail, native bitmapText/tilemap, appendWorld, and stable layer sorting', () => {
  const list = createRenderList2D();
  assert.ok(list instanceof RenderList2D);
  const spriteImg = fakeImage(32, 32);

  // Out-of-order layers must sort stably by layer ascending, preserving submission order on ties.
  list
    .rect({ x: 0, y: 0, width: 10, height: 10, color: '#111111', layer: 5 })
    .circle({ x: 10, y: 10, radius: 4, color: '#222222', layer: 1 })
    .line({ x1: 0, y1: 0, x2: 20, y2: 0, width: 2, color: '#333333', cap: 'round', layer: 1 })
    .sprite(spriteImg, { x: 5, y: 5, width: 16, height: 16, layer: 1 })
    .ribbon({
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 10 },
        { x: 40, y: 0 },
      ],
      width: 10,
      endWidth: 2,
      color: '#ff0000',
      endColor: '#ffff00',
      opacity: 1,
      endOpacity: 0.1,
      blendMode: 'additive',
      layer: 2,
    })
    .trail(spriteImg, {
      samples: [
        { x: 10, y: 10 },
        { x: 20, y: 10 },
        { x: 30, y: 10 },
      ],
      width: 16,
      height: 16,
      startOpacity: 0.6,
      endOpacity: 0.1,
      tint: '#00ffff',
      endTint: '#0000ff',
      material: { effect: 'silhouette', effectColor: '#38bdf8' },
      layer: 0,
    });

  const sorted = list.commands;
  assert.equal(sorted.length, 8);
  assert.deepEqual(
    sorted.map((c) => `${c.kind}:${c.layer}`),
    [
      'sprite:0',
      'sprite:0',
      'sprite:0',
      'circle:1',
      'line:1',
      'sprite:1',
      'ribbon:2',
      'rect:5',
    ],
  );
  // Trail opacity interpolated cleanly across 3 samples.
  approx((sorted[0] as { opacity: number }).opacity, 0.6);
  approx((sorted[1] as { opacity: number }).opacity, 0.35);
  approx((sorted[2] as { opacity: number }).opacity, 0.1);

  // Native bitmapText & tilemap expand directly into sprite commands with ZERO ECS entities.
  list.clear();
  assert.equal(list.length, 0);

  const fontImg = fakeImage(64, 16);
  const baseFont = createGridBitmapFont(fontImg, 'AB?', 8, 8);
  const extendedFont = {
    ...baseFont,
    advances: { A: 6, B: 8 },
    fallbackChar: '?',
  };
  list.bitmapText({
    font: extendedFont,
    text: 'AZ\nB',
    x: 10,
    y: 20,
    layer: 3,
  });
  // 'A', fallback '?' for 'Z', and 'B' -> 3 glyphs without touching any ECS World.
  assert.equal(list.length, 3);
  assert.equal((list.commands[0] as { x: number }).x, 10);
  assert.equal((list.commands[1] as { x: number }).x, 16); // A used custom advance 6
  assert.deepEqual((list.commands[1] as { frame?: { x: number } }).frame?.x, 16); // '?' glyph at index 2
  assert.equal((list.commands[2] as { y: number }).y, 28); // second line

  const tilemap = new Tilemap2D({
    width: 4,
    height: 2,
    tileWidth: 16,
    tileHeight: 16,
    tileset: { image: fakeImage(64, 64), tileWidth: 16, tileHeight: 16, columns: 4 },
    layers: [{ name: 'ground', data: [1, 2, 0, 3, 0, 1, 2, 0], layer: -2 }],
  });
  list.tilemap({ tilemap, viewport: { x: 0, y: 0, width: 32, height: 32 } });
  // Only cols 0..1 visible: row 0 has [1, 2], row 1 has [0, 1] -> 3 visible tiles!
  assert.equal(list.length, 6);
  assert.deepEqual(
    list.commands.slice(0, 3).map((c) => c.layer),
    [-2, -2, -2],
  );

  // appendWorld adapts ECS entities into the same RenderList2D.
  const world = new World();
  const e = world.create();
  world.set(e, Position2D, { x: 4, y: 4 });
  world.set(e, Shape2D, { kind: 'rect', width: 8, height: 8, color: '#ff0000', layer: 0 });
  list.appendWorld(world);
  assert.equal(list.length, 7);

  // Execute the rich RenderList2D across all three backends without error.
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 200, 100, 1);
  glRenderer.drawList(list);
  assert.ok(glRenderer.drawCalls >= 1);
  glRenderer.dispose();

  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 200, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  gpuRenderer.drawList(list);
  assert.ok(gpuRenderer.drawCalls >= 1);
  gpuRenderer.dispose();

  const c2dMock = createPixelCanvasMock(200, 100);
  const c2d = new Canvas2D(c2dMock.canvas, 200, 100, 1);
  c2d.drawList(list);
  assert.ok(c2dMock.ops.length > 0);
  world.dispose();
});

test('ADR-05 + H6: unified premultiplied blend protocol aligns WebGL2, WebGPU, and Canvas2D', () => {
  assert.deepEqual(resolveBlendState2D('normal'), BLEND_EQUATION_2D.normal);
  assert.deepEqual(resolveBlendState2D('additive'), BLEND_EQUATION_2D.additive);
  assert.equal(BLEND_EQUATION_2D.additive.premultipliedAlpha, true);
  assert.deepEqual(BLEND_EQUATION_2D.additive.color, {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'add',
  });
  assert.deepEqual(BLEND_EQUATION_2D.additive.alpha, {
    srcFactor: 'zero',
    dstFactor: 'one',
    operation: 'add',
  });
  assert.deepEqual(COMPOSITE_BLEND_EQUATION_2D.darkness.color, {
    srcFactor: 'dst',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  });

  // Reference premultiplied additive blend preserves translucent destination alpha exactly (H6).
  const blended = blendPremultipliedPixel2D([0.3, 0.1, 0, 0.4], [0.2, 0.2, 0.2, 0.5], 'additive');
  approx(blended[0], 0.5);
  approx(blended[1], 0.3);
  approx(blended[2], 0.2);
  approx(blended[3], 0.5);

  // 1. WebGPU pipeline descriptors match BLEND_EQUATION_2D exactly.
  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 200, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  try {
    type BlendDesc = {
      fragment: {
        targets: Array<{
          blend: {
            color: { srcFactor: string; dstFactor: string; operation: string };
            alpha: { srcFactor: string; dstFactor: string; operation: string };
          };
        }>;
      };
    };
    const normalBlend = (gpuFix.pipelineDescriptors[0] as unknown as BlendDesc).fragment.targets[0]!
      .blend;
    const additiveBlend = (gpuFix.pipelineDescriptors[1] as unknown as BlendDesc).fragment
      .targets[0]!.blend;
    const multiplyBlend = (gpuFix.pipelineDescriptors[2] as unknown as BlendDesc).fragment
      .targets[0]!.blend;

    assert.deepEqual(normalBlend.color, BLEND_EQUATION_2D.normal.color);
    assert.deepEqual(normalBlend.alpha, BLEND_EQUATION_2D.normal.alpha);
    assert.deepEqual(additiveBlend.color, BLEND_EQUATION_2D.additive.color);
    assert.deepEqual(additiveBlend.alpha, BLEND_EQUATION_2D.additive.alpha);
    assert.deepEqual(multiplyBlend.color, COMPOSITE_BLEND_EQUATION_2D.multiply.color);
    assert.deepEqual(multiplyBlend.alpha, COMPOSITE_BLEND_EQUATION_2D.multiply.alpha);
  } finally {
    gpuRenderer.dispose();
  }

  // 2. WebGL2 uses blendFuncSeparate with exact RGB/Alpha factors for normal & additive.
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 200, 100, 1);
  try {
    const list = createRenderList2D();
    list.rect({ x: 0, y: 0, width: 10, height: 10, color: '#ff0000', blendMode: 'normal' });
    list.rect({ x: 10, y: 0, width: 10, height: 10, color: '#00ff00', blendMode: 'additive' });
    glRenderer.drawList(list);

    const gl = glFix.gl;
    assert.ok(
      glFix.blendSeparateCalls.some(
        (c) =>
          c[0] === gl.ONE &&
          c[1] === gl.ONE_MINUS_SRC_ALPHA &&
          c[2] === gl.ONE &&
          c[3] === gl.ONE_MINUS_SRC_ALPHA,
      ),
      'Expected normal blendFuncSeparate(ONE, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA)',
    );
    assert.ok(
      glFix.blendSeparateCalls.some(
        (c) => c[0] === gl.ONE && c[1] === gl.ONE && c[2] === gl.ZERO && c[3] === gl.ONE,
      ),
      'Expected additive blendFuncSeparate(ONE, ONE, ZERO, ONE)',
    );
  } finally {
    glRenderer.dispose();
  }

  // 3. Canvas2D preserves destination alpha on translucent offscreen RenderTarget2D under additive blend.
  const c2dMock = createPixelCanvasMock(4, 4);
  const c2d = new Canvas2D(c2dMock.canvas, 4, 4, 1);
  const offscreen = createRenderTarget2D({ width: 4, height: 4 });
  c2d.renderFrame((frame) => {
    frame.pass({ target: offscreen, clear: 'rgba(100, 100, 100, 0.5)' }, (list) => {
      list.rect({
        x: 0,
        y: 0,
        width: 4,
        height: 4,
        color: 'rgba(200, 50, 0, 0.4)',
        blendMode: 'additive',
      });
    });
  });
  const targetCanvas = c2dMock.createdChildren[0]!;
  // Destination alpha stayed ~128 (0.5), NOT inflated to 230 (0.9)!
  assert.ok(
    Math.abs(targetCanvas.pixels[3]! - 128) <= 2,
    `Expected destination alpha ~128, got ${targetCanvas.pixels[3]}`,
  );
  // RGB brightened over destination!
  assert.ok(targetCanvas.pixels[0]! > 100, `Expected brightened red > 100, got ${targetCanvas.pixels[0]}`);
  offscreen.dispose();
  c2d.dispose();
});

test('ADR-05: all 6 standard SpriteEffect2D modes + colorAdd match across evaluator, WebGL2, WebGPU, and Canvas2D', () => {
  // Base pixel: red-tinted (0.8, 0.2, 0.1) at alpha 0.5 -> premultiplied (0.4, 0.1, 0.05, 0.5)
  const white: readonly [number, number, number, number] = [1, 1, 1, 1];

  const noneOut = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({ effect: 'none' }),
  );
  approx(noneOut[0], 0.4);
  approx(noneOut[1], 0.1);
  approx(noneOut[2], 0.05);
  approx(noneOut[3], 0.5);

  // Flash to pure white at intensity 1 -> straight (1,1,1), premul (0.5, 0.5, 0.5, 0.5)
  const flashOut = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({ effect: 'flash', intensity: 1, effectColor: '#ffffff' }),
  );
  approx(flashOut[0], 0.5);
  approx(flashOut[1], 0.5);
  approx(flashOut[2], 0.5);
  approx(flashOut[3], 0.5);

  // Colorize with alphaThreshold: pixel with a=0.5 below threshold 0.8 stays untouched; above threshold recolors!
  const colorizeBelow = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({
      effect: 'colorize',
      intensity: 1,
      effectColor: '#00ff00',
      alphaThreshold: 0.8,
    }),
  );
  approx(colorizeBelow[0], 0.4);
  const colorizeAbove = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({
      effect: 'colorize',
      intensity: 1,
      effectColor: '#00ff00',
      alphaThreshold: 0.2,
    }),
  );
  const expectedLuma = 0.8 * 0.299 + 0.2 * 0.587 + 0.1 * 0.114;
  approx(colorizeAbove[0], 0);
  approx(colorizeAbove[1], expectedLuma * 0.5);
  approx(colorizeAbove[2], 0);

  // Grayscale
  const grayOut = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({ effect: 'grayscale', intensity: 1 }),
  );
  approx(grayOut[0], expectedLuma * 0.5);
  approx(grayOut[1], expectedLuma * 0.5);
  approx(grayOut[2], expectedLuma * 0.5);

  // Brightness (1.5x)
  const brightOut = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({ effect: 'brightness', intensity: 1.5 }),
  );
  approx(brightOut[0], 0.5); // min(1, 0.8 * 1.5) * 0.5
  approx(brightOut[1], 0.15); // 0.2 * 1.5 * 0.5

  // Silhouette with alphaThreshold: drops pixels below threshold, replaces opaque pixels with effectColor
  const silDropped = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({
      effect: 'silhouette',
      intensity: 1,
      effectColor: '#0080ff',
      alphaThreshold: 0.75,
    }),
  );
  approx(silDropped[3], 0);
  const silKept = evaluateSpriteMaterialPixel2D(
    0.4,
    0.1,
    0.05,
    0.5,
    white,
    normalizeSpriteMaterial2D({
      effect: 'silhouette',
      intensity: 1,
      effectColor: '#0080ff',
      alphaThreshold: 0.25,
    }),
  );
  approx(silKept[0], 0);
  approx(silKept[1], (128 / 255) * 0.5);
  approx(silKept[2], 0.5);
  approx(silKept[3], 0.5);

  // colorAdd adds RGB in straight space without illuminating transparent pixels (a=0 stays 0)
  const addOpaque = evaluateSpriteMaterialPixel2D(
    0.2,
    0.2,
    0.2,
    1,
    white,
    normalizeSpriteMaterial2D({ effect: 'none', colorAdd: [0.5, 0, 0.25] }),
  );
  approx(addOpaque[0], 0.7);
  approx(addOpaque[1], 0.2);
  approx(addOpaque[2], 0.45);
  const addTransparent = evaluateSpriteMaterialPixel2D(
    0,
    0,
    0,
    0,
    white,
    normalizeSpriteMaterial2D({ effect: 'none', colorAdd: '#ffffff' }),
  );
  assert.deepEqual(addTransparent, [0, 0, 0, 0]);

  // Verify WebGPU batches all 6 effects into 1 draw call while populating instance slots 24..35.
  const effects: readonly SpriteEffect2D[] = [
    'none',
    'flash',
    'colorize',
    'grayscale',
    'brightness',
    'silhouette',
  ];
  const tex = createTexture2D(rgbaPixels(4, 4, 200, 50, 25, 255) as PortableTextureSource);
  const list = createRenderList2D();
  effects.forEach((effect, i) => {
    list.sprite(tex, {
      x: i * 10,
      y: 0,
      width: 8,
      height: 8,
      material: {
        effect,
        intensity: effect === 'brightness' ? 1.5 : 0.8,
        effectColor: '#00ff80',
        alphaThreshold: 0.25,
        ...(i === 0 ? { colorAdd: [0.2, 0.1, 0] as const } : {}),
      },
    });
  });

  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 200, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  gpuRenderer.drawList(list);
  assert.equal(gpuRenderer.drawCalls, 1);
  for (let i = 0; i < effects.length; i++) {
    const base = i * INSTANCE_FLOATS;
    assert.equal(gpuFix.lastInstanceFloats[base + 24], i);
    approx(gpuFix.lastInstanceFloats[base + 25]!, effects[i] === 'brightness' ? 1.5 : 0.8);
    approx(gpuFix.lastInstanceFloats[base + 26]!, 0.25);
  }
  assert.equal(gpuFix.lastInstanceFloats[27], 1); // hasColorAdd on instance 0
  approx(gpuFix.lastInstanceFloats[32]!, 0.2);
  gpuRenderer.dispose();

  // Verify WebGL2 updates effectParams/effectColor/colorAdd uniforms and restores default at end.
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 200, 100, 1);
  glFix.uniform4fCalls.length = 0;
  glRenderer.drawList(list);
  assert.equal(glRenderer.drawCalls, 6);
  const effectParamUpdates = glFix.uniform4fCalls.filter((u) => u.name === 'effectParams');
  assert.deepEqual(
    effectParamUpdates.slice(0, 6).map((u) => u.values[0]),
    [0, 1, 2, 3, 4, 5],
  );
  // Final uniform restore returns effectParams to (0, 0, 0, 0).
  assert.deepEqual(effectParamUpdates.at(-1)!.values, [0, 0, 0, 0]);
  glRenderer.dispose();

  // Verify Canvas2D pixel pass executes flash material accurately on a pixel texture.
  const c2dMock = createPixelCanvasMock(16, 16);
  const c2d = new Canvas2D(c2dMock.canvas, 16, 16, 1);
  const flashList = createRenderList2D();
  flashList.sprite(tex, {
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    material: { effect: 'flash', intensity: 1, effectColor: '#ffffff' },
  });
  c2d.drawList(flashList);
  // Pixel canvas mock received white flashed pixels (255, 255, 255, 255).
  assert.equal(c2dMock.pixels[0], 255);
  assert.equal(c2dMock.pixels[1], 255);
  assert.equal(c2dMock.pixels[2], 255);
  assert.equal(c2dMock.pixels[3], 255);

  tex.dispose();
  c2d.dispose();
});

test('ADR-04 + H5: WebGPU and WebGL2 multi-pass renderFrame preserves prior passes (loadOp: load) and advances texture TTL once per frame', () => {
  // 1. WebGPU multi-pass loadOp & single TTL tick per renderFrame
  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 200, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
  });
  try {
    const texA = fakeImage(16, 16);
    const texB = fakeImage(16, 16);

    gpuRenderer.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: '#102030' }, (list) => {
        list.sprite(texA, { x: 0, y: 0, width: 16, height: 16 });
      });
      frame.pass({ target: 'screen', clear: false }, (list) => {
        list.sprite(texB, { x: 20, y: 0, width: 16, height: 16 });
      });
      frame.pass({ target: 'screen', loadOp: 'load' }, (list) => {
        list.rect({ x: 40, y: 0, width: 10, height: 10, color: '#ffffff' });
      });
    });

    assert.equal(gpuFix.submitCount, 1);
    assert.equal(gpuFix.renderPasses.length, 3);
    assert.equal(gpuFix.renderPasses[0]!.loadOp, 'clear');
    approx(gpuFix.renderPasses[0]!.clearValue!.r, 16 / 255);
    assert.equal(gpuFix.renderPasses[1]!.loadOp, 'load');
    assert.equal(gpuFix.renderPasses[1]!.clearValue, undefined);
    assert.equal(gpuFix.renderPasses[2]!.loadOp, 'load');
    assert.equal(gpuFix.renderPasses[2]!.clearValue, undefined);

    // Run 2 logical frames with 5 passes each without using texA:
    // frame advances +1 per renderFrame (NOT +5 per pass), so texA stays alive within TTL=2!
    for (let f = 0; f < 2; f++) {
      gpuRenderer.renderFrame((frame) => {
        for (let p = 0; p < 5; p++) {
          frame.pass({ target: 'screen', clear: p === 0 ? '#000000' : false }, (list) => {
            list.sprite(texB, { x: 0, y: 0, width: 16, height: 16 });
          });
        }
      });
    }
    assert.equal(gpuRenderer.stats.textureCount, 2);

    // 3rd unused logical frame exceeds TTL=2 -> texA is evicted while texB stays alive.
    gpuRenderer.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: '#000000' }, (list) => {
        list.sprite(texB, { x: 0, y: 0, width: 16, height: 16 });
      });
    });
    assert.equal(gpuRenderer.stats.textureCount, 1);
  } finally {
    gpuRenderer.dispose();
  }

  // 2. WebGL2 multi-pass clear vs load & single TTL tick per renderFrame
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 200, 100, 1, { textureTtlFrames: 2 });
  try {
    const texA = fakeImage(16, 16);
    const texB = fakeImage(16, 16);

    glRenderer.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: '#102030' }, (list) => {
        list.sprite(texA, { x: 0, y: 0, width: 16, height: 16 });
      });
      frame.pass({ target: 'screen', clear: false }, (list) => {
        list.sprite(texB, { x: 20, y: 0, width: 16, height: 16 });
      });
      frame.pass({ target: 'screen', loadOp: 'load' }, (list) => {
        list.rect({ x: 40, y: 0, width: 10, height: 10, color: '#ffffff' });
      });
    });
    // Only Pass 1 cleared; Passes 2 & 3 preserved previous contents.
    assert.equal(glFix.counts.clears, 1);
    assert.equal(glRenderer.stats.textureCount, 2);

    for (let f = 0; f < 2; f++) {
      glRenderer.renderFrame((frame) => {
        for (let p = 0; p < 5; p++) {
          frame.pass({ target: 'screen', clear: p === 0 ? '#000000' : false }, (list) => {
            list.sprite(texB, { x: 0, y: 0, width: 16, height: 16 });
          });
        }
      });
    }
    assert.equal(glFix.deletedTextures.length, 0);

    glRenderer.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: '#000000' }, (list) => {
        list.sprite(texB, { x: 0, y: 0, width: 16, height: 16 });
      });
    });
    assert.equal(glFix.deletedTextures.length, 1);
    assert.equal(glRenderer.stats.textureCount, 1);
  } finally {
    glRenderer.dispose();
  }
});

test('ADR-04 + H5: half-res LightTarget (scale 0.5) + WorldTarget (scale 1) + composite(darkness) works across WebGPU, WebGL2, and Canvas2D', () => {
  const graphics = createSceneGraphics2D();
  const worldTarget = graphics.createTarget({ scale: 1, label: 'world' });
  const lightTarget = graphics.createTarget({ scale: 0.5, label: 'light' });
  const minimapTarget = graphics.createTarget({ width: 64, height: 64, filter: 'nearest', label: 'minimap' });
  const heroTex = graphics.createTexture(rgbaPixels(8, 8, 255, 200, 100, 255) as PortableTextureSource);
  const camera = new Camera2D(0, 0, 1);

  assert.equal(isRenderTarget2D(worldTarget), true);
  assert.equal(isRenderTarget2D(heroTex), false);

  // 1. WebGPU
  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 200, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  try {
    assert.equal(gpuRenderer.isTargetValid(worldTarget), false);
    assert.equal(gpuRenderer.isTargetValid(minimapTarget), false);

    let minimapValidBeforeDraw = true;
    let minimapValidAfterDraw = false;
    gpuRenderer.renderFrame((frame) => {
      minimapValidBeforeDraw = frame.isValid(minimapTarget);
      frame.pass({ target: minimapTarget, clear: '#001122' }, (list) => {
        list.rect({ x: 4, y: 4, width: 8, height: 8, color: '#00ff00' });
      });
      minimapValidAfterDraw = frame.isValid(minimapTarget);

      frame.pass({ target: worldTarget, camera, clear: '#203040' }, (list) => {
        list.sprite(heroTex, { x: 100, y: 50, width: 16, height: 16 });
      });
      frame.pass({ target: lightTarget, camera, clear: '#101020' }, (list) => {
        list.circle({ x: 100, y: 50, radius: 30, color: '#ffffff', blendMode: 'additive' });
      });
      frame.composite({ source: worldTarget, target: 'screen', mode: 'normal', clear: '#000000' });
      frame.composite({ source: lightTarget, target: 'screen', mode: 'darkness', opacity: 0.9 });
      frame.pass({ target: 'screen', clear: false }, (list) => {
        // Sample cached minimap RenderTarget2D directly as a HUD sprite!
        list.sprite(minimapTarget, { x: 10, y: 10, width: 64, height: 64 });
      });
    });

    assert.equal(minimapValidBeforeDraw, false);
    assert.equal(minimapValidAfterDraw, true);
    assert.equal(gpuRenderer.isTargetValid(worldTarget), true);
    assert.equal(gpuRenderer.isTargetValid(lightTarget), true);
    assert.equal(gpuRenderer.isTargetValid(minimapTarget), true);

    // Check created offscreen texture sizes: minimap 64x64, world 200x100, light 100x50 (half-res!).
    const targetSizes = gpuFix.createdTextures
      .filter((t) => t.size.width > 16)
      .map((t) => `${t.size.width}x${t.size.height}`);
    assert.deepEqual(targetSizes, ['64x64', '200x100', '100x50']);

    // 6 passes submitted in 1 encoder: minimap, world, light, composite(world), composite(light darkness), HUD.
    assert.equal(gpuFix.submitCount, 1);
    assert.equal(gpuFix.renderPasses.length, 6);
    assert.equal(gpuFix.renderPasses[3]!.loadOp, 'clear');
    assert.equal(gpuFix.renderPasses[4]!.loadOp, 'load');
    assert.equal(gpuFix.renderPasses[4]!.draws[0]!.pipelineIndex, 2); // multiplyPipeline
    assert.equal(gpuFix.renderPasses[5]!.loadOp, 'load');

    // Resizing invalidates scaled targets (worldTarget & lightTarget) while keeping fixed-size minimapTarget valid!
    gpuRenderer.resize(400, 200, 1);
    assert.equal(gpuRenderer.isTargetValid(worldTarget), false);
    assert.equal(gpuRenderer.isTargetValid(lightTarget), false);
    assert.equal(gpuRenderer.isTargetValid(minimapTarget), true);

    // Explicit invalidate() marks minimapTarget stale.
    minimapTarget.invalidate();
    assert.equal(gpuRenderer.isTargetValid(minimapTarget), false);
  } finally {
    gpuRenderer.dispose();
  }

  // 2. WebGL2
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 200, 100, 1);
  try {
    glRenderer.renderFrame((frame) => {
      frame.pass({ target: worldTarget, camera, clear: '#203040' }, (list) => {
        list.sprite(heroTex, { x: 100, y: 50, width: 16, height: 16 });
      });
      frame.pass({ target: lightTarget, camera, clear: '#101020' }, (list) => {
        list.circle({ x: 100, y: 50, radius: 30, color: '#ffffff', blendMode: 'additive' });
      });
      frame.composite({ source: worldTarget, target: 'screen', mode: 'normal', clear: '#000000' });
      frame.composite({ source: lightTarget, target: 'screen', mode: 'darkness', opacity: 0.85 });
    });

    assert.equal(glFix.framebuffers.length, 2);
    assert.equal(glRenderer.isTargetValid(worldTarget), true);
    assert.equal(glRenderer.isTargetValid(lightTarget), true);
    // LightTarget bound with half-res viewport [0, 0, 100, 50] while keeping logical extent [200, 100]!
    assert.ok(
      glFix.viewports.some((v) => v[0] === 0 && v[1] === 0 && v[2] === 100 && v[3] === 50),
      `Expected half-res LightTarget viewport [0,0,100,50], got ${JSON.stringify(glFix.viewports)}`,
    );
    // Darkness composite set effectParams[0] === 6 and blendFuncSeparate(DST_COLOR, ONE_MINUS_SRC_ALPHA, ZERO, ONE).
    assert.ok(
      glFix.uniform4fCalls.some((u) => u.name === 'effectParams' && u.values[0] === 6),
      'Expected WebGL2 darkness composite shader effectId=6',
    );
    const gl = glFix.gl;
    assert.ok(
      glFix.blendSeparateCalls.some(
        (c) =>
          c[0] === gl.DST_COLOR &&
          c[1] === gl.ONE_MINUS_SRC_ALPHA &&
          c[2] === gl.ZERO &&
          c[3] === gl.ONE,
      ),
      'Expected WebGL2 darkness/multiply blendFuncSeparate',
    );
    // Composite quad flipped V coordinate [0, 1, 1, 0] for FBO texture orientation.
    const lastSub = glFix.submissions.at(-1)!;
    assert.deepEqual(lastSub.vertices.slice(2, 4), [0, 1]);
    assert.deepEqual(lastSub.vertices.slice(5 * 13 + 2, 5 * 13 + 4), [1, 0]);
    // Screen FBO null restored at end of frame.
    assert.equal(glFix.boundFramebuffers.at(-1), null);

    // Context loss invalidates all RenderTarget2D entries.
    glFix.state.lost = true;
    glFix.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    assert.equal(glRenderer.isTargetValid(worldTarget), false);
    assert.equal(glRenderer.isTargetValid(lightTarget), false);
  } finally {
    glRenderer.dispose();
  }

  // 3. Canvas2D
  const c2dMock = createPixelCanvasMock(200, 100);
  const c2d = new Canvas2D(c2dMock.canvas, 200, 100, 1);
  try {
    c2d.renderFrame((frame) => {
      frame.pass({ target: worldTarget, camera, clear: '#203040' }, (list) => {
        list.rect({ x: 10, y: 10, width: 20, height: 20, color: '#ffffff' });
      });
      frame.pass({ target: lightTarget, camera, clear: 'rgba(0, 0, 0, 0)' }, (list) => {
        list.circle({ x: 20, y: 20, radius: 15, color: '#ffffff' });
      });
      frame.composite({ source: worldTarget, target: 'screen', mode: 'normal', clear: '#000000' });
      frame.composite({ source: lightTarget, target: 'screen', mode: 'darkness', opacity: 0.9 });
    });

    assert.equal(c2d.isTargetValid(worldTarget), true);
    assert.equal(c2d.isTargetValid(lightTarget), true);
    assert.equal(c2dMock.createdChildren[0]!.canvas.width, 200);
    assert.equal(c2dMock.createdChildren[0]!.canvas.height, 100);
    assert.equal(c2dMock.createdChildren[1]!.canvas.width, 100);
    assert.equal(c2dMock.createdChildren[1]!.canvas.height, 50);
    // Screen received composite drawImage with multiply for darkness!
    assert.ok(
      c2dMock.ops.some((op) => op.op === 'drawImage' && op.composite === 'multiply'),
      'Expected Canvas2D darkness composite using multiply',
    );
  } finally {
    c2d.dispose();
  }

  // SceneGraphics2D.dispose() cascades disposal to all created textures and targets idempotently.
  graphics.dispose();
  assert.equal(graphics.disposed, true);
  assert.equal(worldTarget.disposed, true);
  assert.equal(lightTarget.disposed, true);
  assert.equal(minimapTarget.disposed, true);
  assert.equal(heroTex.disposed, true);
  assert.throws(() => graphics.createTarget(), /disposed SceneGraphics2D/);
  graphics.dispose();
});

test('Frame2D enforces borrow lifetime, nesting, loadOp conflict, and target feedback-loop guards', () => {
  const gpuFix = createPipelineWebGPUFixture();
  const renderer = createWebGPURenderer(gpuFix.canvas, 100, 100, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  const target = createRenderTarget2D({ width: 64, height: 64 });
  try {
    let leakedFrame: Parameters<Parameters<typeof renderer.renderFrame>[0]>[0] | undefined;
    renderer.renderFrame((frame) => {
      leakedFrame = frame;
      assert.throws(() => renderer.renderFrame(() => {}), /Cannot nest renderFrame/);
      assert.throws(
        () => frame.pass({ clear: false, loadOp: 'clear' }, () => {}),
        /cannot combine clear: false with loadOp: 'clear'/,
      );
      assert.throws(
        () => frame.pass({ clear: '#000000', loadOp: 'load' }, () => {}),
        /cannot combine a clear color with loadOp: 'load'/,
      );
      assert.throws(
        () => frame.composite({ source: target, target, mode: 'normal' }),
        /into itself/,
      );
    });

    // Borrowed Frame2D cannot be invoked after renderFrame() exits.
    assert.throws(() => leakedFrame!.pass({}, () => {}), /outside renderFrame/);
    assert.throws(() => leakedFrame!.isValid(target), /outside renderFrame/);

    // Sampling a RenderTarget2D inside a pass rendering to that same target throws.
    assert.throws(
      () =>
        renderer.renderFrame((frame) => {
          frame.pass({ target, clear: '#000000' }, (list) => {
            list.sprite(target, { x: 0, y: 0, width: 16, height: 16 });
          });
        }),
      /while it is bound as the active render target/,
    );

    // Disposed target cannot be rendered into.
    target.dispose();
    assert.ok(target instanceof RenderTarget2D);
    assert.throws(
      () =>
        renderer.renderFrame((frame) => {
          frame.pass({ target }, () => {});
        }),
      /disposed RenderTarget2D/,
    );
  } finally {
    renderer.dispose();
  }
});

test('P1-03: WebGL2 ensureRenderTarget saves and restores active FBO when sampling an unallocated target', () => {
  const glFix = createPipelineWebGL2Fixture();
  const renderer = createWebGL2Renderer(glFix.canvas, 128, 64, 1);
  const targetA = createRenderTarget2D({ width: 64, height: 64 });
  const targetB = createRenderTarget2D({ width: 64, height: 64 });
  try {
    renderer.renderFrame((frame) => {
      // Pass renders into targetA while sampling previously unallocated targetB.
      frame.pass({ target: targetA, clear: '#000000' }, (list) => {
        list.sprite(targetB, { x: 0, y: 0, width: 32, height: 32 });
        list.rect({ x: 32, y: 0, width: 16, height: 16, color: '#ff0000' });
      });
    });

    assert.equal(glFix.framebuffers.length, 2);
    const fboA = glFix.framebuffers[0]!;
    assert.ok(glFix.drawFramebuffers.length >= 2, 'Expected at least two drawArrays calls inside targetA pass');
    for (const boundAtDraw of glFix.drawFramebuffers) {
      assert.strictEqual(
        boundAtDraw,
        fboA,
        'Expected drawArrays() inside targetA pass to remain bound to targetA FBO after allocating targetB',
      );
    }
  } finally {
    targetA.dispose();
    targetB.dispose();
    renderer.dispose();
  }
});

test('P1-04: GPU semi-transparent clear converts straight RGBA to premultiplied alpha across WebGL2 and WebGPU', () => {
  // parseColor2D keeps straight RGBA contract
  const straight = parseColor2D('rgba(255, 0, 0, 0.5)');
  approx(straight[0], 1);
  approx(straight[1], 0);
  approx(straight[2], 0);
  approx(straight[3], 0.5);

  // WebGL2: renderFrame pass clear, composite clear, and legacy clear()
  const glFix = createPipelineWebGL2Fixture();
  const glRenderer = createWebGL2Renderer(glFix.canvas, 64, 64, 1);
  const rtGl = createRenderTarget2D({ width: 64, height: 64 });
  try {
    glRenderer.clear('rgba(255, 0, 0, 0.5)');
    glRenderer.renderFrame((frame) => {
      frame.pass({ target: rtGl, clear: 'rgba(255, 128, 0, 0.5)' }, () => {});
      frame.composite({
        source: rtGl,
        target: 'screen',
        clear: 'rgba(0, 255, 0, 0.25)',
        mode: 'normal',
      });
    });

    assert.equal(glFix.clearColors.length, 3);
    // Legacy clear('rgba(255, 0, 0, 0.5)') -> premultiplied [0.5, 0, 0, 0.5]
    approx(glFix.clearColors[0]![0], 0.5);
    approx(glFix.clearColors[0]![1], 0);
    approx(glFix.clearColors[0]![2], 0);
    approx(glFix.clearColors[0]![3], 0.5);
    // Pass clear -> premultiplied [0.5, (128/255)*0.5, 0, 0.5]
    approx(glFix.clearColors[1]![0], 0.5);
    approx(glFix.clearColors[1]![1], (128 / 255) * 0.5);
    approx(glFix.clearColors[1]![2], 0);
    approx(glFix.clearColors[1]![3], 0.5);
    // Composite clear -> premultiplied [0, 0.25, 0, 0.25]
    approx(glFix.clearColors[2]![0], 0);
    approx(glFix.clearColors[2]![1], 0.25);
    approx(glFix.clearColors[2]![2], 0);
    approx(glFix.clearColors[2]![3], 0.25);
  } finally {
    rtGl.dispose();
    glRenderer.dispose();
  }

  // WebGPU: legacy clear() + drawList, renderFrame pass clear, and composite clear
  const gpuFix = createPipelineWebGPUFixture();
  const gpuRenderer = createWebGPURenderer(gpuFix.canvas, 64, 64, 1, {
    device: gpuFix.device,
    format: 'bgra8unorm',
  });
  const rtGpu = createRenderTarget2D({ width: 64, height: 64 });
  try {
    gpuRenderer.clear('rgba(255, 0, 0, 0.5)');
    gpuRenderer.drawList(createRenderList2D());
    gpuRenderer.renderFrame((frame) => {
      frame.pass({ target: rtGpu, clear: 'rgba(255, 128, 0, 0.5)' }, () => {});
      frame.composite({
        source: rtGpu,
        target: 'screen',
        clear: 'rgba(0, 255, 0, 0.25)',
        mode: 'normal',
      });
    });

    assert.equal(gpuFix.renderPasses.length, 3);
    const cv0 = gpuFix.renderPasses[0]!.clearValue!;
    approx(cv0.r, 0.5);
    approx(cv0.g, 0);
    approx(cv0.b, 0);
    approx(cv0.a, 0.5);

    const cv1 = gpuFix.renderPasses[1]!.clearValue!;
    approx(cv1.r, 0.5);
    approx(cv1.g, (128 / 255) * 0.5);
    approx(cv1.b, 0);
    approx(cv1.a, 0.5);

    const cv2 = gpuFix.renderPasses[2]!.clearValue!;
    approx(cv2.r, 0);
    approx(cv2.g, 0.25);
    approx(cv2.b, 0);
    approx(cv2.a, 0.25);
  } finally {
    rtGpu.dispose();
    gpuRenderer.dispose();
  }
});

test('P1-05: Canvas2D aligns transparent screen and offscreen additive/multiply/darkness blending with GPU alpha rules', () => {
  // 1. Translucent screen target: additive does NOT inflate screen alpha.
  const screenMock = createPixelCanvasMock(4, 4);
  const c2dScreen = new Canvas2D(screenMock.canvas, 4, 4, 1);
  try {
    c2dScreen.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: 'rgba(100, 100, 100, 0.5)' }, (list) => {
        list.rect({
          x: 0,
          y: 0,
          width: 4,
          height: 4,
          color: 'rgba(200, 50, 0, 0.4)',
          blendMode: 'additive',
        });
      });
    });
    assert.ok(
      Math.abs(screenMock.pixels[3]! - 128) <= 2,
      `Expected translucent screen alpha to stay ~128, got ${screenMock.pixels[3]}`,
    );
    assert.ok(screenMock.pixels[0]! > 100, `Expected brightened screen red > 100, got ${screenMock.pixels[0]}`);
  } finally {
    c2dScreen.dispose();
  }

  // 2. Alpha=0 offscreen target: additive preserves computed RGB without zeroing it or inflating alpha=0.
  const zeroMock = createPixelCanvasMock(4, 4);
  const c2dZero = new Canvas2D(zeroMock.canvas, 4, 4, 1);
  const emptyTarget = createRenderTarget2D({ width: 4, height: 4 });
  try {
    c2dZero.renderFrame((frame) => {
      frame.pass({ target: emptyTarget, clear: 'transparent' }, (list) => {
        list.rect({
          x: 0,
          y: 0,
          width: 4,
          height: 4,
          color: 'rgba(200, 100, 0, 0.5)',
          blendMode: 'additive',
        });
      });
    });
    const rtPixels = zeroMock.createdChildren[0]!.pixels;
    assert.equal(rtPixels[3], 0, 'Expected dstA === 0 to remain 0');
    assert.ok(
      rtPixels[0]! >= 95 && rtPixels[0]! <= 105,
      `Expected preserved premultiplied red ~100 on alpha=0 target, got ${rtPixels[0]}`,
    );
    assert.ok(
      rtPixels[1]! >= 45 && rtPixels[1]! <= 55,
      `Expected preserved premultiplied green ~50 on alpha=0 target, got ${rtPixels[1]}`,
    );
  } finally {
    emptyTarget.dispose();
    c2dZero.dispose();
  }

  // 3. Translucent screen target: multiply composite preserves destination alpha via blendPremultipliedPixel2D.
  const mulMock = createPixelCanvasMock(4, 4);
  const c2dMul = new Canvas2D(mulMock.canvas, 4, 4, 1);
  const srcTarget = createRenderTarget2D({ width: 4, height: 4 });
  try {
    c2dMul.renderFrame((frame) => {
      frame.pass({ target: srcTarget, clear: 'rgba(128, 255, 0, 1)' }, () => {});
      frame.pass({ target: 'screen', clear: 'rgba(200, 100, 100, 0.5)' }, () => {});
      frame.composite({ source: srcTarget, target: 'screen', mode: 'multiply', opacity: 1 });
    });
    // Destination alpha stays ~128 (0.5), NOT overwritten to 255!
    assert.ok(
      Math.abs(mulMock.pixels[3]! - 128) <= 2,
      `Expected multiply composite on translucent screen to preserve alpha ~128, got ${mulMock.pixels[3]}`,
    );
    // Green channel multiplied by 1.0 stays ~100; blue channel multiplied by 0.0 drops to 0.
    assert.ok(
      Math.abs(mulMock.pixels[1]! - 100) <= 3,
      `Expected multiplied green ~100, got ${mulMock.pixels[1]}`,
    );
    assert.equal(mulMock.pixels[2], 0);
  } finally {
    srcTarget.dispose();
    c2dMul.dispose();
  }
});

test('P2-04: RenderList2D.bitmapText() matches layoutBitmapText() by keeping missing spaces blank even with fallbackChar', () => {
  const font = createGridBitmapFont(fakeImage(32, 8), 'A?', 8, 8, { fallbackChar: '?' });
  const text = 'A A';

  const layout = layoutBitmapText(font, text, { x: 10, y: 20 });

  const list = createRenderList2D();
  list.bitmapText({ font, text, x: 10, y: 20 });

  assert.equal(layout.glyphs.length, 2);
  assert.equal(list.commands.length, 2);
  for (let i = 0; i < 2; i++) {
    const cmd = list.commands[i]!;
    const glyph = layout.glyphs[i]!;
    assert.equal(cmd.kind, 'sprite');
    assert.equal(cmd.x, glyph.x);
    assert.equal(cmd.y, glyph.y);
    assert.equal(cmd.frame?.x, glyph.frame.x);
  }
});

test('P2-04: RenderList2D.bitmapText() delegates to layoutBitmapText() with custom advances for AA and A A', () => {
  const font = createGridBitmapFont(fakeImage(32, 8), 'A?', 8, 8, {
    advances: { A: 7 },
    fallbackChar: '?',
  });

  for (const text of ['AA', 'A A']) {
    for (const align of ['left', 'center', 'right'] as const) {
      const layout = layoutBitmapText(font, text, { x: 20, y: 30, align, scale: 2, letterSpacing: 1 });
      const list = createRenderList2D();
      list.bitmapText({ font, text, x: 20, y: 30, align, scale: 2, letterSpacing: 1 });

      assert.equal(list.commands.length, layout.glyphs.length);
      for (let i = 0; i < layout.glyphs.length; i++) {
        const cmd = list.commands[i]!;
        const glyph = layout.glyphs[i]!;
        assert.equal(cmd.kind, 'sprite');
        assert.equal(cmd.x, glyph.x, `Mismatch x for "${text}" align=${align} glyph=${i}`);
        assert.equal(cmd.y, glyph.y, `Mismatch y for "${text}" align=${align} glyph=${i}`);
        assert.equal(cmd.width, glyph.width);
        assert.equal(cmd.height, glyph.height);
      }
    }
  }
});

function createStrictBrowserPixelCanvasMock(initialW = 4, initialH = 4) {
  const base = createPixelCanvasMock(initialW, initialH);
  const wrapStrict = (mock: ReturnType<typeof createPixelCanvasMock>) => {
    const origPut = (
      mock.ctx.putImageData as (imageData: ImageData, dx: number, dy: number) => void
    ).bind(mock.ctx);
    mock.ctx.putImageData = (imageData: ImageData, dx: number, dy: number) => {
      // 模拟真实浏览器 Canvas2D 底层预乘 8-bit 存储：a=0 时 RGB 清零，且 RGB 不可超过 alpha。
      const clamped = new Uint8ClampedArray(imageData.data.length);
      for (let i = 0; i < imageData.data.length; i += 4) {
        const a = imageData.data[i + 3] ?? 0;
        if (a === 0) {
          clamped[i] = 0;
          clamped[i + 1] = 0;
          clamped[i + 2] = 0;
          clamped[i + 3] = 0;
        } else {
          const pr = Math.min(a, Math.round(((imageData.data[i] ?? 0) * a) / 255));
          const pg = Math.min(a, Math.round(((imageData.data[i + 1] ?? 0) * a) / 255));
          const pb = Math.min(a, Math.round(((imageData.data[i + 2] ?? 0) * a) / 255));
          clamped[i] = Math.min(255, Math.round((pr / a) * 255));
          clamped[i + 1] = Math.min(255, Math.round((pg / a) * 255));
          clamped[i + 2] = Math.min(255, Math.round((pb / a) * 255));
          clamped[i + 3] = a;
        }
      }
      origPut({ data: clamped, width: imageData.width, height: imageData.height } as ImageData, dx, dy);
    };
    const origCreate = mock.canvas.ownerDocument.createElement.bind(mock.canvas.ownerDocument);
    mock.canvas.ownerDocument.createElement = ((tag: string) => {
      const childCanvas = origCreate(tag);
      const childMock = mock.createdChildren[mock.createdChildren.length - 1]!;
      wrapStrict(childMock);
      return childCanvas;
    }) as typeof mock.canvas.ownerDocument.createElement;
  };
  wrapStrict(base);
  return base;
}

test('P1-05: Canvas2D premultipliedBuffer preserves RGB > Alpha on dstA=0 and dstA=0.25 under strict browser ImageData clamping', () => {
  // Case 1: dstA = 0 offscreen target + additive red (0.5) -> composite('normal') & list.sprite() onto opaque black screen
  const mockZero = createStrictBrowserPixelCanvasMock(4, 4);
  const c2dZero = new Canvas2D(mockZero.canvas, 4, 4, 1);
  const rtZero = createRenderTarget2D({ width: 4, height: 4 });
  try {
    c2dZero.renderFrame((frame) => {
      frame.pass({ target: rtZero, clear: 'transparent' }, (list) => {
        list.rect({
          x: 0,
          y: 0,
          width: 4,
          height: 4,
          color: 'rgba(255, 0, 0, 0.5)',
          blendMode: 'additive',
        });
      });
      frame.pass({ target: 'screen', clear: '#000000' }, () => {});
      frame.composite({ source: rtZero, target: 'screen', mode: 'normal', opacity: 1 });
    });

    // Strict browser backing store zeroes rtZero ImageData RGB because a === 0
    assert.equal(mockZero.createdChildren[0]!.pixels[0], 0);
    assert.equal(mockZero.createdChildren[0]!.pixels[3], 0);

    // Yet final screen pixel preserves full 0.5 premultiplied red glow matching GPU
    const expectedZero = blendPremultipliedPixel2D(
      blendPremultipliedPixel2D([0.5, 0, 0, 0.5], [0, 0, 0, 0], 'additive'),
      [0, 0, 0, 1],
      'normal',
    );
    assert.ok(
      Math.abs(mockZero.pixels[0]! - Math.round(expectedZero[0] * 255)) <= 1,
      `Expected composite screen red ~${Math.round(expectedZero[0] * 255)}, got ${mockZero.pixels[0]}`,
    );
    assert.equal(mockZero.pixels[3], 255);

    // Also verify list.sprite(rtZero, ...) preserves full 0.5 red contribution
    c2dZero.renderFrame((frame) => {
      frame.pass({ target: 'screen', clear: '#000000' }, (list) => {
        list.sprite(rtZero, { x: 0, y: 0, width: 4, height: 4 });
      });
    });
    assert.ok(
      Math.abs(mockZero.pixels[0]! - Math.round(expectedZero[0] * 255)) <= 1,
      `Expected sprite screen red ~${Math.round(expectedZero[0] * 255)}, got ${mockZero.pixels[0]}`,
    );
  } finally {
    rtZero.dispose();
    c2dZero.dispose();
  }

  // Case 2: dstA = 0.25 offscreen target + additive red (0.5) -> composite('normal') onto opaque rgb(0, 128, 0) screen
  const mockQuarter = createStrictBrowserPixelCanvasMock(4, 4);
  const c2dQuarter = new Canvas2D(mockQuarter.canvas, 4, 4, 1);
  const rtQuarter = createRenderTarget2D({ width: 4, height: 4 });
  try {
    c2dQuarter.renderFrame((frame) => {
      frame.pass({ target: rtQuarter, clear: 'rgba(0, 0, 255, 0.25)' }, (list) => {
        list.rect({
          x: 0,
          y: 0,
          width: 4,
          height: 4,
          color: 'rgba(255, 0, 0, 0.5)',
          blendMode: 'additive',
        });
      });
      frame.pass({ target: 'screen', clear: 'rgb(0, 128, 0)' }, () => {});
      frame.composite({ source: rtQuarter, target: 'screen', mode: 'normal', opacity: 1 });
    });

    const afterAdd = blendPremultipliedPixel2D(
      [0.5, 0, 0, 0.5],
      [0, 0, 64 / 255, 64 / 255],
      'additive',
    );
    const expectedQuarter = blendPremultipliedPixel2D(afterAdd, [0, 128 / 255, 0, 1], 'normal');
    assert.ok(
      Math.abs(mockQuarter.pixels[0]! - Math.round(expectedQuarter[0] * 255)) <= 2,
      `Expected red ~${Math.round(expectedQuarter[0] * 255)} (full 0.5 glow), got ${mockQuarter.pixels[0]}`,
    );
    assert.ok(
      Math.abs(mockQuarter.pixels[1]! - Math.round(expectedQuarter[1] * 255)) <= 2,
      `Expected green ~${Math.round(expectedQuarter[1] * 255)}, got ${mockQuarter.pixels[1]}`,
    );
    assert.ok(
      Math.abs(mockQuarter.pixels[2]! - Math.round(expectedQuarter[2] * 255)) <= 2,
      `Expected blue ~${Math.round(expectedQuarter[2] * 255)}, got ${mockQuarter.pixels[2]}`,
    );
    assert.equal(mockQuarter.pixels[3], 255);
  } finally {
    rtQuarter.dispose();
    c2dQuarter.dispose();
  }

  // Case 3: Canvas2D.clear() erases old pixels via clearRect when alpha < 1 (including 'transparent')
  const clearMock = createPixelCanvasMock(4, 4);
  const c2dClear = new Canvas2D(clearMock.canvas, 4, 4, 1);
  try {
    c2dClear.clear('#ff0000');
    assert.equal(clearMock.pixels[0], 255);
    assert.equal(clearMock.pixels[3], 255);

    clearMock.ops.length = 0;
    c2dClear.clear('transparent');
    assert.ok(clearMock.ops.some((op) => op.op === 'clearRect'));
    assert.equal(clearMock.pixels[0], 0);
    assert.equal(clearMock.pixels[3], 0);
  } finally {
    c2dClear.dispose();
  }
});

test('P1-05 R3: Canvas2D bilinear premultiplied upsampling clamps left/right edges like GPU clamp-to-edge', () => {
  const mock = createStrictBrowserPixelCanvasMock(4, 1);
  const c2d = new Canvas2D(mock.canvas, 4, 1, 1);
  const rt = createRenderTarget2D({ width: 2, height: 1, filter: 'linear' });
  const twoPixelTex = createTexture2D(
    {
      width: 2,
      height: 1,
      // Pixel 0 = red @ 50% alpha, Pixel 1 = blue @ 50% alpha
      data: new Uint8ClampedArray([255, 0, 0, 128, 0, 0, 255, 128]),
    },
    { filter: 'nearest' },
  );
  try {
    c2d.renderFrame((frame) => {
      frame.pass({ target: rt, clear: 'rgba(0,0,0,0)' }, (list) => {
        list.sprite(twoPixelTex, { x: 0, y: 0, width: 2, height: 1, blendMode: 'additive' });
      });
      frame.pass({ clear: '#000000' }, () => {});
      frame.composite({ source: rt, mode: 'normal', width: 4, height: 1 });
    });
    // Leftmost pixel (fx = -0.25) must clamp strictly to texel 0 -> [128, 0, 0, 255] without blue bleed.
    assert.ok(Math.abs(mock.pixels[0]! - 128) <= 2, `expected R~128, got ${mock.pixels[0]}`);
    assert.equal(mock.pixels[2], 0, `expected B=0 at left edge, got ${mock.pixels[2]}`);
    assert.equal(mock.pixels[3], 255);
    // Rightmost pixel (fx = 1.25) must clamp strictly to texel 1 -> [0, 0, 128, 255] without red bleed.
    const last = 3 * 4;
    assert.equal(mock.pixels[last], 0, `expected R=0 at right edge, got ${mock.pixels[last]}`);
    assert.ok(Math.abs(mock.pixels[last + 2]! - 128) <= 2, `expected B~128, got ${mock.pixels[last + 2]}`);
    assert.equal(mock.pixels[last + 3], 255);
  } finally {
    twoPixelTex.dispose();
    rt.dispose();
    c2d.dispose();
  }
});

test('P2-04 R3: manually constructed BitmapFont with advances produces identical positions in layoutBitmapText and RenderList2D.bitmapText', () => {
  const manualFont = {
    image: { width: 16, height: 8 } as unknown as CanvasImageSource,
    lineHeight: 8,
    defaultAdvance: 4,
    glyphs: {
      A: { x: 0, y: 0, width: 4, height: 8 },
    },
    advances: { A: 7 },
  };
  const layout = layoutBitmapText(manualFont, 'AA');
  const list = createRenderList2D();
  list.bitmapText({ font: manualFont, text: 'AA', x: 0, y: 0 });
  assert.deepEqual(
    layout.glyphs.map((g) => g.x),
    [0, 7],
  );
  assert.deepEqual(
    list.commands.map((c) => (c.kind === 'sprite' ? c.x : -1)),
    [0, 7],
  );
});
