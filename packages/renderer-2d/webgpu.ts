import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point } from './components.js';
import {
  TransformFrameCache,
  identity,
  type BlendMode,
  type Camera2D,
  type Matrix2D,
} from './features.js';
import { visitWorldDrawItems } from './draw-world.js';
import { Canvas2D } from './index.js';
import { createWebGL2Renderer } from './webgl2.js';
import {
  createWebGPUPipeline,
  INSTANCE_BYTES,
  INSTANCE_FLOATS,
  MAX_TEXTURE_SLOTS,
  type WebGPUPipeline,
} from './webgpu-pipeline.js';
import {
  WEB_GPU_BUFFER_USAGE,
  WEB_GPU_TEXTURE_USAGE,
  type WebGPUAdapterLike,
  type WebGPUBindGroupLike,
  type WebGPUBufferLike,
  type WebGPUCanvasContextLike,
  type WebGPUDeviceLike,
  type WebGPUProviderLike,
  type WebGPUTextureLike,
  type WebGPUTextureViewLike,
} from './webgpu-types.js';

export type {
  WebGPUAdapterLike,
  WebGPUBindGroupLayoutLike,
  WebGPUBindGroupLike,
  WebGPUBufferLike,
  WebGPUCanvasContextLike,
  WebGPUCommandBufferLike,
  WebGPUCommandEncoderLike,
  WebGPUDeviceLike,
  WebGPUDeviceLostInfoLike,
  WebGPUPipelineLayoutLike,
  WebGPUProviderLike,
  WebGPUQueueLike,
  WebGPURenderPassEncoderLike,
  WebGPURenderPipelineLike,
  WebGPUSamplerLike,
  WebGPUShaderModuleLike,
  WebGPUTextureLike,
  WebGPUTextureViewLike,
} from './webgpu-types.js';

type RGBA = readonly [number, number, number, number];
type ImageSource = HTMLImageElement | ImageBitmap;

interface CachedTexture {
  readonly texture: WebGPUTextureLike;
  readonly view: WebGPUTextureViewLike;
  readonly width: number;
  readonly height: number;
  lastFrame: number;
}

interface DrawBatch {
  readonly firstInstance: number;
  count: number;
  readonly blendMode: BlendMode;
  readonly views: WebGPUTextureViewLike[];
}

const white: RGBA = [1, 1, 1, 1];
const fullUV: RGBA = [0, 0, 1, 1];
const DEFAULT_INITIAL_INSTANCES = 1024;
const DEFAULT_TEXTURE_TTL_FRAMES = 180;

function parseColor(color: string, background = false): RGBA {
  const valid = background ? /^#[\da-f]{6}$/i : /^#[\da-f]{6}([\da-f]{2})?$/i;
  if (!valid.test(color))
    throw new Error(
      `Invalid WebGPU color '${color}'; expected ${background ? '#RRGGBB' : '#RRGGBB or #RRGGBBAA'}`,
    );
  return [
    parseInt(color.slice(1, 3), 16) / 255,
    parseInt(color.slice(3, 5), 16) / 255,
    parseInt(color.slice(5, 7), 16) / 255,
    color.length === 9 ? parseInt(color.slice(7, 9), 16) / 255 : 1,
  ];
}

function defaultGPUProvider(): WebGPUProviderLike | undefined {
  const nav = (globalThis as { navigator?: { gpu?: WebGPUProviderLike } }).navigator;
  return nav?.gpu;
}

export interface WebGPUDeviceBundle {
  readonly adapter: WebGPUAdapterLike;
  readonly device: WebGPUDeviceLike;
  readonly format: string;
}

export interface RequestWebGPUDeviceOptions {
  readonly gpu?: WebGPUProviderLike | null;
  readonly powerPreference?: 'low-power' | 'high-performance';
  readonly signal?: AbortSignal;
}

function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  if (typeof DOMException === 'function') {
    return new DOMException('Renderer preparation was aborted', 'AbortError');
  }
  const error = new Error('Renderer preparation was aborted');
  error.name = 'AbortError';
  return error;
}

function errorReason(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function validateRequestWebGPUDeviceOptions(options: RequestWebGPUDeviceOptions): void {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('Invalid WebGPU device options');
  }
  if (
    options.powerPreference !== undefined &&
    options.powerPreference !== 'low-power' &&
    options.powerPreference !== 'high-performance'
  ) {
    throw new RangeError(`Invalid powerPreference '${String(options.powerPreference)}'`);
  }
  if (
    options.signal !== undefined &&
    (typeof options.signal !== 'object' ||
      options.signal === null ||
      typeof options.signal.aborted !== 'boolean')
  ) {
    throw new TypeError('Invalid AbortSignal option');
  }
  if (options.gpu !== undefined && options.gpu !== null && typeof options.gpu !== 'object') {
    throw new TypeError('Invalid WebGPU provider option');
  }
}

function validatePreparePreferredRendererOptions(options: PreparePreferredRendererOptions): void {
  validateRequestWebGPUDeviceOptions(options);
  if (options.canUseWebGL2 !== undefined && typeof options.canUseWebGL2 !== 'function') {
    throw new TypeError('Invalid canUseWebGL2 option');
  }
  if (
    options.textureTtlFrames !== undefined &&
    (!Number.isFinite(options.textureTtlFrames) || options.textureTtlFrames < 0)
  ) {
    throw new RangeError('Invalid textureTtlFrames');
  }
  if (
    options.initialInstances !== undefined &&
    (!Number.isFinite(options.initialInstances) || options.initialInstances < 1)
  ) {
    throw new RangeError('Invalid initialInstances');
  }
  if (options.onDeviceLost !== undefined && typeof options.onDeviceLost !== 'function') {
    throw new TypeError('Invalid onDeviceLost option');
  }
}

/**
 * Asynchronously probes WebGPU support and acquires a GPUDevice without touching any Canvas.
 * Returns null if WebGPU is unavailable or aborted.
 */
export async function requestWebGPUDevice(
  options: RequestWebGPUDeviceOptions = {},
): Promise<WebGPUDeviceBundle | null> {
  validateRequestWebGPUDeviceOptions(options);
  if (options.signal?.aborted) return null;
  const gpu = options.gpu === undefined ? defaultGPUProvider() : options.gpu;
  if (!gpu) return null;
  if (typeof gpu.requestAdapter !== 'function') {
    throw new Error('WebGPU provider is missing requestAdapter');
  }
  const adapter = await gpu.requestAdapter(
    options.powerPreference ? { powerPreference: options.powerPreference } : undefined,
  );
  if (!adapter || options.signal?.aborted) return null;
  if (typeof adapter.requestDevice !== 'function') {
    throw new Error('WebGPU adapter is missing requestDevice');
  }
  const device = await adapter.requestDevice();
  if (!device) return null;
  if (options.signal?.aborted) {
    device.destroy();
    return null;
  }
  let format: string;
  try {
    format =
      typeof gpu.getPreferredCanvasFormat === 'function'
        ? gpu.getPreferredCanvasFormat()
        : 'bgra8unorm';
  } catch (error) {
    device.destroy();
    throw error;
  }
  return {
    adapter,
    device,
    format,
  };
}

export interface WebGPURendererOptions {
  readonly device: WebGPUDeviceLike;
  readonly format?: string;
  readonly ownsDevice?: boolean;
  readonly textureTtlFrames?: number;
  readonly initialInstances?: number;
  readonly onDeviceLost?: (info: { reason: string; message: string }) => void;
}

export interface WebGPURenderer {
  readonly backend: 'webgpu';
  readonly canvas: HTMLCanvasElement;
  /** Number of instanced draw batches submitted by the most recent drawWorld call. */
  readonly drawCalls: number;
  /** CPU time spent preparing and submitting new sprite textures in the most recent drawWorld call. */
  readonly textureUploadMs: number;
  readonly lost: boolean;
  resize(width?: number, height?: number, pixelRatio?: number): void;
  toPoint(clientX: number, clientY: number): Point;
  clear(color?: string): void;
  drawWorld(world: World, camera?: Camera2D): void;
  dispose(): void;
}

/**
 * Creates a WebGPU 2D renderer using instanced quads and multi-texture batching.
 * Compatible with GameCanvasOptions.createRenderer via a pre-acquired GPUDevice.
 */
export function createWebGPURenderer(
  canvas: HTMLCanvasElement,
  width = 960,
  height = 600,
  pixelRatio = canvas.ownerDocument.defaultView?.devicePixelRatio || 1,
  options: WebGPURendererOptions | WebGPUDeviceBundle,
): WebGPURenderer {
  const device = options.device;
  const format =
    ('format' in options && options.format) ||
    defaultGPUProvider()?.getPreferredCanvasFormat() ||
    'bgra8unorm';
  const ownsDevice = 'ownsDevice' in options ? Boolean(options.ownsDevice) : false;
  const textureTtlFrames =
    'textureTtlFrames' in options && options.textureTtlFrames !== undefined
      ? options.textureTtlFrames
      : DEFAULT_TEXTURE_TTL_FRAMES;
  const initialInstances =
    'initialInstances' in options && options.initialInstances !== undefined
      ? Math.max(1, Math.floor(options.initialInstances))
      : DEFAULT_INITIAL_INSTANCES;
  const onDeviceLost = 'onDeviceLost' in options ? options.onDeviceLost : undefined;

  if (!Number.isFinite(textureTtlFrames) || textureTtlFrames < 0)
    throw new Error('Invalid textureTtlFrames');

  const context = canvas.getContext('webgpu') as unknown as WebGPUCanvasContextLike | null;
  if (!context) throw new Error('WebGPU context is unavailable on this canvas');

  const cache = new TransformFrameCache();
  const textures = new Map<ImageSource, CachedTexture>();
  const colorCache = new Map<string, RGBA>();
  const uniformData = new Float32Array(4);

  let pipeline: WebGPUPipeline | undefined;
  let instanceCapacity = initialInstances;
  let instanceData = new Float32Array(instanceCapacity * INSTANCE_FLOATS);
  let instanceBuffer: WebGPUBufferLike | undefined;
  let disposed = false;
  let deviceLost = false;
  let initialized = false;
  let ratio = 1;
  let frame = 0;
  let drawCalls = 0;
  let textureUploadMs = 0;
  let clearRgba: RGBA = [1, 1, 1, 1];
  let clearColorKey = '#ffffff';

  const canDraw = () => !disposed && !deviceLost;

  const updateUniforms = () => {
    if (!pipeline || !canDraw()) return;
    uniformData[0] = canvas.width / ratio;
    uniformData[1] = canvas.height / ratio;
    uniformData[2] = 0;
    uniformData[3] = 0;
    device.queue.writeBuffer(pipeline.uniformBuffer, 0, uniformData);
  };

  const ensureInstanceCapacity = (needed: number) => {
    if (needed <= instanceCapacity && instanceBuffer) return;
    while (instanceCapacity < needed) instanceCapacity *= 2;
    const nextData = new Float32Array(instanceCapacity * INSTANCE_FLOATS);
    nextData.set(instanceData);
    instanceData = nextData;
    instanceBuffer?.destroy();
    instanceBuffer = device.createBuffer({
      size: instanceCapacity * INSTANCE_BYTES,
      usage: WEB_GPU_BUFFER_USAGE.VERTEX | WEB_GPU_BUFFER_USAGE.COPY_DST,
    });
  };

  const configureContext = () => {
    context.configure({
      device,
      format,
      alphaMode: 'premultiplied',
    });
  };

  const resize = (nextWidth = width, nextHeight = height, nextRatio = ratio) => {
    if (disposed) return;
    if (![nextWidth, nextHeight, nextRatio].every((value) => Number.isFinite(value) && value > 0))
      throw new Error('Invalid canvas dimensions');
    const previousRatio = ratio;
    width = nextWidth;
    height = nextHeight;
    ratio = Math.min(nextRatio, 2);
    const bufferWidth = Math.round(width * ratio);
    const bufferHeight = Math.round(height * ratio);
    const changed =
      !initialized ||
      canvas.width !== bufferWidth ||
      canvas.height !== bufferHeight ||
      previousRatio !== ratio;
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
    if (changed && canDraw()) {
      configureContext();
      updateUniforms();
      initialized = true;
    }
  };

  const releaseTextures = () => {
    for (const entry of textures.values()) entry.texture.destroy();
    textures.clear();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    releaseTextures();
    instanceBuffer?.destroy();
    instanceBuffer = undefined;
    pipeline?.dispose();
    pipeline = undefined;
    context.unconfigure?.();
    cache.clear();
    colorCache.clear();
    if (ownsDevice) device.destroy();
  };

  const getCachedColor = (color: string, background = false): RGBA => {
    const key = background ? `bg:${color}` : color;
    const cached = colorCache.get(key);
    if (cached) return cached;
    const parsed = parseColor(color, background);
    colorCache.set(key, parsed);
    return parsed;
  };

  const getTexture = (input: CanvasImageSource): CachedTexture => {
    const cached = textures.get(input as ImageSource);
    if (cached) {
      cached.lastFrame = frame;
      return cached;
    }
    const kind = Object.prototype.toString.call(input);
    if (kind !== '[object HTMLImageElement]' && kind !== '[object ImageBitmap]')
      throw new Error('Expected a static HTMLImageElement or ImageBitmap');
    const image = input as ImageSource;
    const [imageWidth, imageHeight] =
      kind === '[object HTMLImageElement]'
        ? [(image as HTMLImageElement).naturalWidth, (image as HTMLImageElement).naturalHeight]
        : [image.width, image.height];
    if (!imageWidth || !imageHeight)
      throw new Error('Texture source is not ready or has no pixels');

    const started = performance.now();
    const texture = device.createTexture({
      size: { width: imageWidth, height: imageHeight, depthOrArrayLayers: 1 },
      format: 'rgba8unorm',
      usage:
        WEB_GPU_TEXTURE_USAGE.TEXTURE_BINDING |
        WEB_GPU_TEXTURE_USAGE.COPY_DST |
        WEB_GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    let staging: HTMLCanvasElement | undefined;
    try {
      let uploadSource: CanvasImageSource = image;
      // Rasterize HTMLImageElement (including SVG data URLs) via an offscreen 2D canvas
      // when DOM canvas creation is available, ensuring full WebGPU browser compatibility.
      if (
        kind === '[object HTMLImageElement]' &&
        typeof canvas.ownerDocument?.createElement === 'function'
      ) {
        const offscreen = canvas.ownerDocument.createElement('canvas');
        offscreen.width = imageWidth;
        offscreen.height = imageHeight;
        const ctx2d = offscreen.getContext('2d');
        if (ctx2d) {
          ctx2d.drawImage(image, 0, 0, imageWidth, imageHeight);
          staging = offscreen;
          uploadSource = offscreen;
        }
      }
      device.queue.copyExternalImageToTexture(
        { source: uploadSource },
        { texture, premultipliedAlpha: true },
        { width: imageWidth, height: imageHeight, depthOrArrayLayers: 1 },
      );
      const entry: CachedTexture = {
        texture,
        view: texture.createView(),
        width: imageWidth,
        height: imageHeight,
        lastFrame: frame,
      };
      textures.set(image, entry);
      return entry;
    } catch (error) {
      texture.destroy();
      throw error;
    } finally {
      if (staging) staging.width = staging.height = 0;
      textureUploadMs += performance.now() - started;
    }
  };

  const drawWorld = (world: World, camera?: Camera2D) => {
    drawCalls = 0;
    textureUploadMs = 0;
    if (!canDraw() || !pipeline || !canvas.width || !canvas.height) return;
    frame++;

    const batches: DrawBatch[] = [];
    let instanceCount = 0;
    let currentBatch: DrawBatch | undefined;
    const slotMap = new Map<WebGPUTextureViewLike, number>();

    const startBatch = (firstInstance: number, blendMode: BlendMode) => {
      slotMap.clear();
      currentBatch = {
        firstInstance,
        count: 0,
        blendMode,
        views: [pipeline!.solidView],
      };
      batches.push(currentBatch);
      return currentBatch;
    };

    const resolveSlot = (view: WebGPUTextureViewLike, blendMode: BlendMode): number => {
      if (!currentBatch || currentBatch.blendMode !== blendMode) {
        startBatch(instanceCount, blendMode);
      }
      if (view === pipeline!.solidView) {
        return 0;
      }
      const existing = slotMap.get(view);
      if (existing !== undefined) return existing;
      if (currentBatch!.views.length >= MAX_TEXTURE_SLOTS) {
        startBatch(instanceCount, blendMode);
      }
      const slot = currentBatch!.views.length;
      currentBatch!.views.push(view);
      slotMap.set(view, slot);
      return slot;
    };

    const pushInstance = (
      view: WebGPUTextureViewLike,
      transform: Matrix2D,
      x: number,
      y: number,
      w: number,
      h: number,
      tint: RGBA,
      uv: RGBA,
      bounds: RGBA,
      circle = false,
      blendMode: BlendMode = 'normal',
    ) => {
      const slot = resolveSlot(view, blendMode);
      ensureInstanceCapacity(instanceCount + 1);
      const offset = instanceCount * INSTANCE_FLOATS;
      instanceData[offset] = transform[0];
      instanceData[offset + 1] = transform[2];
      instanceData[offset + 2] = transform[4];
      instanceData[offset + 3] = x;

      instanceData[offset + 4] = transform[1];
      instanceData[offset + 5] = transform[3];
      instanceData[offset + 6] = transform[5];
      instanceData[offset + 7] = y;

      instanceData[offset + 8] = w;
      instanceData[offset + 9] = h;
      instanceData[offset + 10] = circle ? 1 : 0;
      instanceData[offset + 11] = slot;

      instanceData[offset + 12] = uv[0];
      instanceData[offset + 13] = uv[1];
      instanceData[offset + 14] = uv[2];
      instanceData[offset + 15] = uv[3];

      instanceData[offset + 16] = bounds[0];
      instanceData[offset + 17] = bounds[1];
      instanceData[offset + 18] = bounds[2];
      instanceData[offset + 19] = bounds[3];

      instanceData[offset + 20] = tint[0];
      instanceData[offset + 21] = tint[1];
      instanceData[offset + 22] = tint[2];
      instanceData[offset + 23] = tint[3];

      instanceCount++;
      currentBatch!.count++;
    };

    visitWorldDrawItems(
      world,
      cache,
      camera,
      (item, matrix) => {
        try {
          if ('shape' in item) {
            const { shape, position } = item;
            const circle = shape.kind === 'circle';
            if (!circle && shape.kind !== 'rect')
              throw new Error(`Unsupported shape '${shape.kind}'`);
            const x = matrix ? 0 : position.x;
            const y = matrix ? 0 : position.y;
            const radius = circle ? shape.width / 2 : 0;
            if (circle) {
              if (!Number.isFinite(radius) || radius === 0) return;
              if (radius < 0) throw new Error('Circle radius must be nonnegative');
            }
            pushInstance(
              pipeline!.solidView,
              matrix ?? identity,
              x - radius,
              y - radius,
              shape.width,
              circle ? shape.width : shape.height,
              getCachedColor(shape.color),
              fullUV,
              fullUV,
              circle,
            );
            return;
          }
          const { sprite } = item;
          if (sprite.width <= 0 || sprite.height <= 0) return;
          const texture = getTexture(sprite.image);
          let uv = fullUV;
          let bounds = fullUV;
          if (sprite.frame) {
            const { x, y, width: w, height: h } = sprite.frame;
            const { width: tw, height: th } = texture;
            if (
              ![x, y, w, h].every(Number.isFinite) ||
              x < 0 ||
              y < 0 ||
              w <= 0 ||
              h <= 0 ||
              x + w > tw ||
              y + h > th
            )
              throw new Error('Sprite frame is outside its texture');
            uv = [x / tw, y / th, (x + w) / tw, (y + h) / th];
            const insetX = Math.min(0.5, w / 2);
            const insetY = Math.min(0.5, h / 2);
            bounds = [
              (x + insetX) / tw,
              (y + insetY) / th,
              (x + w - insetX) / tw,
              (y + h - insetY) / th,
            ];
          }
          const opacity = Math.max(0, Math.min(1, sprite.opacity ?? 1));
          const alpha = Number.isNaN(opacity) ? 1 : opacity;
          const tintRgba = sprite.tint ? getCachedColor(sprite.tint) : white;
          const flipX = sprite.flipX ? -1 : 1;
          const flipY = sprite.flipY ? -1 : 1;
          pushInstance(
            texture.view,
            matrix!,
            -(sprite.anchorX ?? 0) * sprite.width * flipX,
            -(sprite.anchorY ?? 0) * sprite.height * flipY,
            sprite.width * flipX,
            sprite.height * flipY,
            [tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3] * alpha],
            uv,
            bounds,
            false,
            sprite.blendMode ?? 'normal',
          );
        } catch (cause) {
          throw new Error(
            `Cannot draw entity ${item.entity.index}:${item.entity.generation} in WebGPU: ${cause instanceof Error ? cause.message : String(cause)}`,
            { cause },
          );
        }
      },
      { width, height },
    );

    if (instanceCount > 0 && instanceBuffer) {
      device.queue.writeBuffer(
        instanceBuffer,
        0,
        instanceData.subarray(0, instanceCount * INSTANCE_FLOATS),
      );
    }

    const encoder = device.createCommandEncoder();
    const targetView = context.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetView,
          clearValue: {
            r: clearRgba[0],
            g: clearRgba[1],
            b: clearRgba[2],
            a: clearRgba[3],
          },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    if (instanceCount > 0 && instanceBuffer) {
      pass.setVertexBuffer(0, instanceBuffer);
      let activePipeline: unknown;
      for (const batch of batches) {
        const targetPipeline =
          batch.blendMode === 'additive' ? pipeline.additivePipeline : pipeline.renderPipeline;
        if (activePipeline !== targetPipeline) {
          pass.setPipeline(targetPipeline);
          activePipeline = targetPipeline;
        }
        const entries: Array<{ binding: number; resource: unknown }> = [
          { binding: 0, resource: { buffer: pipeline.uniformBuffer } },
          { binding: 1, resource: pipeline.sampler },
        ];
        for (let slot = 0; slot < MAX_TEXTURE_SLOTS; slot++) {
          entries.push({
            binding: 2 + slot,
            resource: batch.views[slot] ?? pipeline.solidView,
          });
        }
        const bindGroup: WebGPUBindGroupLike = device.createBindGroup({
          layout: pipeline.bindGroupLayout,
          entries,
        });
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, batch.count, 0, batch.firstInstance);
        drawCalls++;
      }
    }

    pass.end();
    device.queue.submit([encoder.finish()]);

    // Evict textures unused for more than textureTtlFrames frames.
    for (const [source, entry] of textures) {
      if (frame - entry.lastFrame <= textureTtlFrames) continue;
      entry.texture.destroy();
      textures.delete(source);
    }
  };

  try {
    pipeline = createWebGPUPipeline(device, format);
    instanceBuffer = device.createBuffer({
      size: instanceCapacity * INSTANCE_BYTES,
      usage: WEB_GPU_BUFFER_USAGE.VERTEX | WEB_GPU_BUFFER_USAGE.COPY_DST,
    });
    resize(width, height, pixelRatio);
    void device.lost.then((info) => {
      if (disposed) return;
      deviceLost = true;
      releaseTextures();
      onDeviceLost?.(info);
    });
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    backend: 'webgpu',
    canvas,
    get drawCalls() {
      return drawCalls;
    },
    get textureUploadMs() {
      return textureUploadMs;
    },
    get lost() {
      return deviceLost;
    },
    resize,
    toPoint(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(width, ((clientX - rect.left) * width) / rect.width)),
        y: Math.max(0, Math.min(height, ((clientY - rect.top) * height) / rect.height)),
      };
    },
    clear(color = '#ffffff') {
      if (clearColorKey !== color) {
        clearRgba = getCachedColor(color, true);
        clearColorKey = color;
      }
    },
    drawWorld,
    dispose,
  };
}

export type PreferredBackendKind = 'webgpu' | 'webgl2' | 'canvas2d';

export interface PreferredRendererDiagnostics {
  readonly webgpuReason?: string;
  readonly webgpuError?: unknown;
  readonly webgl2Reason?: string;
  readonly webgl2Error?: unknown;
}

export interface PreferredRendererFactory {
  readonly backend: PreferredBackendKind;
  readonly diagnostics?: PreferredRendererDiagnostics;
  createRenderer(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    pixelRatio: number,
  ): WebGPURenderer | ReturnType<typeof createWebGL2Renderer> | Canvas2D;
  dispose(): void;
}

export interface PreparePreferredRendererOptions extends RequestWebGPUDeviceOptions {
  /** Override WebGL 2 availability detection (useful for Node testing). */
  readonly canUseWebGL2?: () => boolean;
  readonly textureTtlFrames?: number;
  readonly initialInstances?: number;
  readonly onDeviceLost?: (info: { reason: string; message: string }) => void;
}

function defaultCanUseWebGL2(): boolean {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) return false;
  const probe = doc.createElement('canvas');
  try {
    return Boolean(probe.getContext('webgl2', { depth: false }));
  } finally {
    probe.width = 0;
    probe.height = 0;
  }
}

/**
 * Probes rendering capabilities in strict fallback order: WebGPU -> WebGL 2 -> Canvas 2D.
 * Returns a synchronous createRenderer factory directly compatible with GameCanvasOptions.
 */
export async function preparePreferredRendererFactory(
  options: PreparePreferredRendererOptions = {},
): Promise<PreferredRendererFactory> {
  validatePreparePreferredRendererOptions(options);
  if (options.signal?.aborted) {
    throw createAbortError(options.signal);
  }

  let bundle: WebGPUDeviceBundle | null = null;
  let webgpuError: unknown;
  let webgpuReason: string | undefined;

  try {
    bundle = await requestWebGPUDevice(options);
  } catch (error) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }
    webgpuError = error;
    webgpuReason = errorReason(error);
  }

  if (options.signal?.aborted) {
    bundle?.device.destroy();
    throw createAbortError(options.signal);
  }

  if (bundle) {
    let released = false;
    return {
      backend: 'webgpu',
      createRenderer(canvas, width, height, pixelRatio) {
        const rendererOptions: WebGPURendererOptions = {
          device: bundle.device,
          format: bundle.format,
          ownsDevice: false,
          ...(options.textureTtlFrames !== undefined
            ? { textureTtlFrames: options.textureTtlFrames }
            : {}),
          ...(options.initialInstances !== undefined
            ? { initialInstances: options.initialInstances }
            : {}),
          ...(options.onDeviceLost ? { onDeviceLost: options.onDeviceLost } : {}),
        };
        return createWebGPURenderer(canvas, width, height, pixelRatio, rendererOptions);
      },
      dispose() {
        if (released) return;
        released = true;
        bundle.device.destroy();
      },
    };
  }

  if (webgpuReason === undefined) {
    webgpuReason = 'WebGPU unavailable';
  }

  const canWebGL2 = options.canUseWebGL2 ?? defaultCanUseWebGL2;
  let webgl2Available = false;
  let webgl2Error: unknown;
  let webgl2Reason: string | undefined;
  try {
    webgl2Available = Boolean(canWebGL2());
  } catch (error) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }
    webgl2Error = error;
    webgl2Reason = errorReason(error);
  }

  if (options.signal?.aborted) {
    throw createAbortError(options.signal);
  }

  const diagnostics: PreferredRendererDiagnostics = {
    webgpuReason,
    ...(webgpuError !== undefined ? { webgpuError } : {}),
    ...(webgl2Reason !== undefined ? { webgl2Reason } : {}),
    ...(webgl2Error !== undefined ? { webgl2Error } : {}),
  };

  if (webgl2Available) {
    const ttl = options.textureTtlFrames ?? DEFAULT_TEXTURE_TTL_FRAMES;
    return {
      backend: 'webgl2',
      diagnostics,
      createRenderer(canvas, width, height, pixelRatio) {
        return createWebGL2Renderer(canvas, width, height, pixelRatio, { textureTtlFrames: ttl });
      },
      dispose() {},
    };
  }

  return {
    backend: 'canvas2d',
    diagnostics: {
      ...diagnostics,
      ...(webgl2Reason === undefined ? { webgl2Reason: 'WebGL 2 unavailable' } : {}),
    },
    createRenderer(canvas, width, height, pixelRatio) {
      return new Canvas2D(canvas, width, height, pixelRatio);
    },
    dispose() {},
  };
}
