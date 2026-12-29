import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point } from './components.js';
import {
  TransformFrameCache,
  identity,
  multiply,
  type Camera2D,
  type Matrix2D,
} from './features.js';
import {
  isAabbVisible,
  isRectVisible,
  resolveTextureInput,
  validateTextureFilter,
  type DrawViewport,
  type ResolvedTextureInput,
} from './draw-world.js';
import { parseColor2D, type ParsedColor2D } from './color.js';
import type { TextureFilter2D, TexturePixelBuffer2D } from './texture.js';
import {
  DARKNESS_COMPOSITE_EFFECT_ID,
  DEFAULT_SPRITE_MATERIAL_2D,
  RenderList2D,
  buildQuadRibbonSegments,
  composeLocalMatrix2D,
  normalizeSpriteMaterial2D,
  type BlendMode2D,
  type CompositeMode2D,
  type NormalizedSpriteMaterial2D,
  type RenderCommand2D,
  type RenderTextureInput2D,
} from './render-list.js';
import {
  isRenderTarget2D,
  recordFrame2D,
  type Frame2D,
  type RenderTarget2D,
} from './frame.js';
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

type RGBA = ParsedColor2D;
type PipelineBlendKey = BlendMode2D | 'multiply';

interface CachedTexture {
  texture: WebGPUTextureLike;
  view: WebGPUTextureViewLike;
  viewId: number;
  width: number;
  height: number;
  filter: TextureFilter2D;
  version: number;
  lastFrame: number;
  unsubscribeDispose?: () => void;
}

interface PhysicalRenderTarget {
  texture: WebGPUTextureLike;
  view: WebGPUTextureViewLike;
  viewId: number;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  filter: TextureFilter2D;
  version: number;
  valid: boolean;
  unsubscribeDispose?: () => void;
}

interface DrawBatch {
  readonly firstInstance: number;
  count: number;
  readonly blendKey: PipelineBlendKey;
  filter: TextureFilter2D;
  filterLocked: boolean;
  readonly views: WebGPUTextureViewLike[];
  readonly viewIds: number[];
}

interface EncodedRenderPass {
  readonly target: RenderTarget2D | 'screen';
  readonly physicalTarget: PhysicalRenderTarget | undefined;
  readonly loadOp: 'clear' | 'load';
  readonly clearRgba: RGBA | undefined;
  readonly batches: DrawBatch[];
}

interface BindGroupCacheEntry {
  readonly bindGroup: WebGPUBindGroupLike;
  readonly viewIds: readonly number[];
}

const white: RGBA = [1, 1, 1, 1];
const fullUV: RGBA = [0, 0, 1, 1];
const DEFAULT_INITIAL_INSTANCES = 1024;
const DEFAULT_TEXTURE_TTL_FRAMES = 180;
const COLOR_CACHE_CAPACITY = 1024;
const BIND_GROUP_CACHE_CAPACITY = 512;

const DARKNESS_MATERIAL: NormalizedSpriteMaterial2D = Object.freeze({
  ...DEFAULT_SPRITE_MATERIAL_2D,
  effectId: DARKNESS_COMPOSITE_EFFECT_ID,
  isDefault: false,
});

function compositeModeToPipelineKey(mode: CompositeMode2D): PipelineBlendKey {
  if (mode === 'additive') return 'additive';
  if (mode === 'multiply' || mode === 'darkness') return 'multiply';
  return 'normal';
}

class LruMap<K, V> {
  private readonly map = new Map<K, V>();

  constructor(
    private readonly maxSize: number,
    private readonly onEvict?: (key: K, value: V) => void,
  ) {}

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    // Refresh insertion order so frequently reused entries stay at the MRU tail.
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxSize) {
      const oldestKey = this.map.keys().next().value as K;
      const oldestValue = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.onEvict?.(oldestKey, oldestValue);
    }
  }

  delete(key: K): boolean {
    const value = this.map.get(key);
    if (value === undefined) return false;
    this.map.delete(key);
    this.onEvict?.(key, value);
    return true;
  }

  clear(): void {
    this.map.clear();
  }
}

function premultiplyRgba(
  source: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  sourceWidth: number,
  originX = 0,
  originY = 0,
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    let srcOffset = ((originY + row) * sourceWidth + originX) * 4;
    let dstOffset = row * width * 4;
    for (let col = 0; col < width; col++) {
      const r = source[srcOffset]!;
      const g = source[srcOffset + 1]!;
      const b = source[srcOffset + 2]!;
      const a = source[srcOffset + 3]!;
      if (a === 255) {
        out[dstOffset] = r;
        out[dstOffset + 1] = g;
        out[dstOffset + 2] = b;
        out[dstOffset + 3] = 255;
      } else if (a === 0) {
        out[dstOffset] = 0;
        out[dstOffset + 1] = 0;
        out[dstOffset + 2] = 0;
        out[dstOffset + 3] = 0;
      } else {
        out[dstOffset] = Math.round((r * a) / 255);
        out[dstOffset + 1] = Math.round((g * a) / 255);
        out[dstOffset + 2] = Math.round((b * a) / 255);
        out[dstOffset + 3] = a;
      }
      srcOffset += 4;
      dstOffset += 4;
    }
  }
  return out;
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
  validateTextureFilter(options.defaultFilter);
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

export interface WebGPURendererStats {
  readonly drawCalls: number;
  readonly textureUploadMs: number;
  readonly textureCount: number;
  readonly colorCacheSize: number;
  readonly bindGroupCacheSize: number;
  /** Cumulative count of GPUBindGroup allocations over the renderer lifetime. */
  readonly bindGroupCreates: number;
  /** Cumulative count of GPUBindGroup LRU cache hits over the renderer lifetime. */
  readonly bindGroupReuses: number;
  /** Cumulative count of GPUBindGroup evictions (LRU overflow or texture invalidation). */
  readonly bindGroupEvictions: number;
}

export interface WebGPURendererOptions {
  readonly device: WebGPUDeviceLike;
  readonly format?: string;
  readonly ownsDevice?: boolean;
  readonly textureTtlFrames?: number;
  readonly defaultFilter?: TextureFilter2D;
  readonly initialInstances?: number;
  readonly onDeviceLost?: (info: { reason: string; message: string }) => void;
}

export interface WebGPURenderer {
  readonly backend: 'webgpu';
  readonly canvas: HTMLCanvasElement;
  /** Number of instanced draw batches submitted by the most recent frame. */
  readonly drawCalls: number;
  /** CPU time spent preparing and submitting new sprite textures in the most recent frame. */
  readonly textureUploadMs: number;
  /** Frame and GPU cache telemetry, including bindGroup create/reuse counters. */
  readonly stats: WebGPURendererStats;
  readonly lost: boolean;
  resize(width?: number, height?: number, pixelRatio?: number): void;
  toPoint(clientX: number, clientY: number): Point;
  toWorldPoint(clientX: number, clientY: number, camera?: Camera2D): Point;
  clear(color?: string): void;
  drawWorld(world: World, camera?: Camera2D): void;
  drawList(list: RenderList2D, camera?: Camera2D): void;
  renderFrame(draw: (frame: Frame2D) => void): void;
  isTargetValid(target: RenderTarget2D): boolean;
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
  pixelRatio: number | undefined = undefined,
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
  const defaultFilter = validateTextureFilter(
    'defaultFilter' in options ? options.defaultFilter : undefined,
  );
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
  const scratchList = new RenderList2D();
  const textures = new Map<number | object, CachedTexture>();
  const renderTargets = new Map<number, PhysicalRenderTarget>();
  const colorCache = new LruMap<string, RGBA>(COLOR_CACHE_CAPACITY);
  const bindGroupKeysByViewId = new Map<number, Set<string>>();
  let bindGroupCreates = 0;
  let bindGroupReuses = 0;
  let bindGroupEvictions = 0;
  const bindGroupCache = new LruMap<string, BindGroupCacheEntry>(
    BIND_GROUP_CACHE_CAPACITY,
    (key, entry) => {
      bindGroupEvictions++;
      for (const viewId of entry.viewIds) {
        if (viewId === 0) continue;
        const keys = bindGroupKeysByViewId.get(viewId);
        if (!keys) continue;
        keys.delete(key);
        if (keys.size === 0) bindGroupKeysByViewId.delete(viewId);
      }
    },
  );
  const uniformData = new Float32Array(4);

  let pipeline: WebGPUPipeline | undefined;
  let deviceGeneration = 1;
  let pipelineLayoutId = 0;
  let uniformGen = 0;
  let nextViewId = 1;
  let instanceCapacity = initialInstances;
  let instanceData = new Float32Array(instanceCapacity * INSTANCE_FLOATS);
  let instanceBuffer: WebGPUBufferLike | undefined;
  let disposed = false;
  let deviceLost = false;
  let initialized = false;
  let inFrame = false;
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
    ratio = nextRatio;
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

  const evictBindGroupsForView = (viewId: number) => {
    const keys = bindGroupKeysByViewId.get(viewId);
    if (!keys) return;
    for (const key of Array.from(keys)) {
      bindGroupCache.delete(key);
    }
    bindGroupKeysByViewId.delete(viewId);
  };

  const clearBindGroupCache = () => {
    bindGroupCache.clear();
    bindGroupKeysByViewId.clear();
  };

  const releaseRenderTargets = (destroyGpuTextures: boolean) => {
    for (const rt of renderTargets.values()) {
      rt.unsubscribeDispose?.();
      evictBindGroupsForView(rt.viewId);
      if (destroyGpuTextures) rt.texture.destroy();
    }
    renderTargets.clear();
  };

  const releaseTextures = () => {
    for (const entry of textures.values()) {
      entry.unsubscribeDispose?.();
      entry.texture.destroy();
    }
    textures.clear();
    releaseRenderTargets(true);
    clearBindGroupCache();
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
    scratchList.clear();
    colorCache.clear();
    if (ownsDevice) device.destroy();
  };

  const getCachedColor = (color: string): RGBA => {
    const cached = colorCache.get(color);
    if (cached) return cached;
    const parsed = parseColor2D(color);
    colorCache.set(color, parsed);
    return parsed;
  };

  const isTargetValid = (target: RenderTarget2D): boolean => {
    if (!canDraw() || !isRenderTarget2D(target) || target.disposed) return false;
    const entry = renderTargets.get(target.id);
    if (!entry || !entry.valid) return false;
    const dims = target.resolveDimensions(width, height, ratio);
    return (
      entry.width === dims.pixelWidth &&
      entry.height === dims.pixelHeight &&
      entry.version === target.version
    );
  };

  const ensureRenderTarget = (target: RenderTarget2D): PhysicalRenderTarget => {
    if (target.disposed) {
      throw new Error('Cannot use a disposed RenderTarget2D');
    }
    const dims = target.resolveDimensions(width, height, ratio);
    const existing = renderTargets.get(target.id);
    if (
      existing &&
      existing.width === dims.pixelWidth &&
      existing.height === dims.pixelHeight
    ) {
      if (existing.version !== target.version) {
        existing.version = target.version;
        existing.valid = false;
      }
      existing.logicalWidth = dims.logicalWidth;
      existing.logicalHeight = dims.logicalHeight;
      existing.filter = target.filter;
      return existing;
    }

    if (existing) {
      existing.unsubscribeDispose?.();
      evictBindGroupsForView(existing.viewId);
      existing.texture.destroy();
      renderTargets.delete(target.id);
    }

    const texture = device.createTexture({
      size: { width: dims.pixelWidth, height: dims.pixelHeight, depthOrArrayLayers: 1 },
      format,
      usage:
        WEB_GPU_TEXTURE_USAGE.TEXTURE_BINDING |
        WEB_GPU_TEXTURE_USAGE.RENDER_ATTACHMENT |
        WEB_GPU_TEXTURE_USAGE.COPY_DST,
    });
    const entry: PhysicalRenderTarget = {
      texture,
      view: texture.createView(),
      viewId: nextViewId++,
      width: dims.pixelWidth,
      height: dims.pixelHeight,
      logicalWidth: dims.logicalWidth,
      logicalHeight: dims.logicalHeight,
      filter: target.filter,
      version: target.version,
      valid: false,
    };
    const id = target.id;
    entry.unsubscribeDispose = target.onDispose(() => {
      const current = renderTargets.get(id);
      if (current !== entry) return;
      renderTargets.delete(id);
      evictBindGroupsForView(entry.viewId);
      if (canDraw()) entry.texture.destroy();
    });
    renderTargets.set(id, entry);
    return entry;
  };

  const uploadSourceToTexture = (
    targetTexture: WebGPUTextureLike,
    resolved: ResolvedTextureInput,
    dirty: { x: number; y: number; width: number; height: number } | 'full',
  ) => {
    if (resolved.kind === 'pixels') {
      const pixels = resolved.source as ImageData | TexturePixelBuffer2D;
      const originX = dirty === 'full' ? 0 : dirty.x;
      const originY = dirty === 'full' ? 0 : dirty.y;
      const uploadW = dirty === 'full' ? resolved.width : dirty.width;
      const uploadH = dirty === 'full' ? resolved.height : dirty.height;
      const premultiplied = premultiplyRgba(
        pixels.data,
        uploadW,
        uploadH,
        resolved.width,
        originX,
        originY,
      );
      device.queue.writeTexture(
        dirty === 'full'
          ? { texture: targetTexture }
          : { texture: targetTexture, origin: { x: originX, y: originY, z: 0 } },
        premultiplied,
        { bytesPerRow: uploadW * 4, rowsPerImage: uploadH },
        { width: uploadW, height: uploadH, depthOrArrayLayers: 1 },
      );
      return;
    }

    let staging: HTMLCanvasElement | undefined;
    try {
      let uploadSource = resolved.source as CanvasImageSource;
      // Rasterize HTMLImageElement (including SVG data URLs) via an offscreen 2D canvas
      // when DOM canvas creation is available, ensuring full WebGPU browser compatibility.
      if (
        resolved.kind === 'image' &&
        typeof canvas.ownerDocument?.createElement === 'function'
      ) {
        const offscreen = canvas.ownerDocument.createElement('canvas');
        offscreen.width = resolved.width;
        offscreen.height = resolved.height;
        const ctx2d = offscreen.getContext('2d');
        if (ctx2d) {
          ctx2d.drawImage(resolved.source as HTMLImageElement, 0, 0, resolved.width, resolved.height);
          staging = offscreen;
          uploadSource = offscreen;
        }
      }
      device.queue.copyExternalImageToTexture(
        { source: uploadSource },
        { texture: targetTexture, premultipliedAlpha: true },
        { width: resolved.width, height: resolved.height, depthOrArrayLayers: 1 },
      );
    } finally {
      if (staging) staging.width = staging.height = 0;
    }
  };

  const createGpuTexture = (resolved: ResolvedTextureInput): {
    texture: WebGPUTextureLike;
    view: WebGPUTextureViewLike;
    viewId: number;
  } => {
    const texture = device.createTexture({
      size: { width: resolved.width, height: resolved.height, depthOrArrayLayers: 1 },
      format: 'rgba8unorm',
      usage:
        WEB_GPU_TEXTURE_USAGE.TEXTURE_BINDING |
        WEB_GPU_TEXTURE_USAGE.COPY_DST |
        WEB_GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    try {
      uploadSourceToTexture(texture, resolved, 'full');
      return { texture, view: texture.createView(), viewId: nextViewId++ };
    } catch (error) {
      texture.destroy();
      throw error;
    }
  };

  const getTexture = (input: unknown): CachedTexture => {
    const resolved = resolveTextureInput(input, defaultFilter);
    const cached = textures.get(resolved.cacheKey);
    if (cached) {
      cached.lastFrame = frame;
      cached.filter = resolved.filter;
      if (cached.version !== resolved.version) {
        const started = performance.now();
        try {
          if (cached.width !== resolved.width || cached.height !== resolved.height) {
            const replacement = createGpuTexture(resolved);
            evictBindGroupsForView(cached.viewId);
            cached.texture.destroy();
            cached.texture = replacement.texture;
            cached.view = replacement.view;
            cached.viewId = replacement.viewId;
            cached.width = resolved.width;
            cached.height = resolved.height;
          } else {
            const dirty =
              resolved.kind === 'pixels'
                ? (resolved.texture?.getDirtyRectSince(cached.version) ?? 'full')
                : 'full';
            if (dirty !== undefined) {
              uploadSourceToTexture(cached.texture, resolved, dirty);
            }
          }
          cached.version = resolved.version;
        } finally {
          textureUploadMs += performance.now() - started;
        }
      }
      return cached;
    }

    const started = performance.now();
    try {
      const allocated = createGpuTexture(resolved);
      const entry: CachedTexture = {
        texture: allocated.texture,
        view: allocated.view,
        viewId: allocated.viewId,
        width: resolved.width,
        height: resolved.height,
        filter: resolved.filter,
        version: resolved.version,
        lastFrame: frame,
      };
      if (resolved.texture) {
        const key = resolved.cacheKey;
        entry.unsubscribeDispose = resolved.texture.onDispose(() => {
          const current = textures.get(key);
          if (current !== entry) return;
          textures.delete(key);
          evictBindGroupsForView(entry.viewId);
          if (canDraw()) entry.texture.destroy();
        });
      }
      textures.set(resolved.cacheKey, entry);
      return entry;
    } finally {
      textureUploadMs += performance.now() - started;
    }
  };

  const resolveSampledTexture = (
    input: RenderTextureInput2D,
    activeTarget: RenderTarget2D | 'screen',
  ): {
    readonly view: WebGPUTextureViewLike;
    readonly viewId: number;
    readonly width: number;
    readonly height: number;
    readonly filter: TextureFilter2D;
  } => {
    if (isRenderTarget2D(input)) {
      if (input === activeTarget) {
        throw new Error('Cannot sample RenderTarget2D while it is bound as the active render target');
      }
      const rt = ensureRenderTarget(input);
      return {
        view: rt.view,
        viewId: rt.viewId,
        width: rt.width,
        height: rt.height,
        filter: rt.filter,
      };
    }
    const tex = getTexture(input);
    return {
      view: tex.view,
      viewId: tex.viewId,
      width: tex.width,
      height: tex.height,
      filter: tex.filter,
    };
  };

  const getOrCreateBindGroup = (batch: DrawBatch): WebGPUBindGroupLike => {
    const active = pipeline!;
    const samplerId = batch.filter === 'nearest' ? 2 : 1;
    const slotIds: number[] = new Array(MAX_TEXTURE_SLOTS);
    for (let slot = 0; slot < MAX_TEXTURE_SLOTS; slot++) {
      slotIds[slot] = batch.viewIds[slot] ?? 0;
    }
    const key = `${deviceGeneration}|${pipelineLayoutId}|${uniformGen}|${samplerId}|${slotIds.join(',')}`;
    const cached = bindGroupCache.get(key);
    if (cached) {
      bindGroupReuses++;
      return cached.bindGroup;
    }

    const sampler = batch.filter === 'nearest' ? active.nearestSampler : active.linearSampler;
    const entries: Array<{ binding: number; resource: unknown }> = [
      { binding: 0, resource: { buffer: active.uniformBuffer } },
      { binding: 1, resource: sampler },
    ];
    for (let slot = 0; slot < MAX_TEXTURE_SLOTS; slot++) {
      entries.push({
        binding: 2 + slot,
        resource: batch.views[slot] ?? active.solidView,
      });
    }
    const bindGroup = device.createBindGroup({
      layout: active.bindGroupLayout,
      entries,
    });
    bindGroupCreates++;

    const trackedViewIds = Array.from(new Set(slotIds.filter((id) => id !== 0)));
    bindGroupCache.set(key, { bindGroup, viewIds: trackedViewIds });
    for (const viewId of trackedViewIds) {
      let keys = bindGroupKeysByViewId.get(viewId);
      if (!keys) {
        keys = new Set();
        bindGroupKeysByViewId.set(viewId, keys);
      }
      keys.add(key);
    }
    return bindGroup;
  };

  const evictExpiredTextures = () => {
    for (const [source, entry] of textures) {
      if (frame - entry.lastFrame <= textureTtlFrames) continue;
      entry.unsubscribeDispose?.();
      evictBindGroupsForView(entry.viewId);
      entry.texture.destroy();
      textures.delete(source);
    }
  };

  const executeEncodedPasses = (
    encodedPasses: readonly EncodedRenderPass[],
    totalInstances: number,
  ) => {
    const active = pipeline!;
    if (totalInstances > 0 && instanceBuffer) {
      device.queue.writeBuffer(
        instanceBuffer,
        0,
        instanceData.subarray(0, totalInstances * INSTANCE_FLOATS),
      );
    }

    const encoder = device.createCommandEncoder();
    let cachedScreenView: WebGPUTextureViewLike | undefined;
    const getScreenView = () => {
      if (!cachedScreenView) {
        cachedScreenView = context.getCurrentTexture().createView();
      }
      return cachedScreenView;
    };

    for (let p = 0; p < encodedPasses.length; p++) {
      const encoded = encodedPasses[p]!;
      const targetView =
        encoded.target === 'screen' ? getScreenView() : encoded.physicalTarget!.view;
      const cr = encoded.clearRgba?.[0] ?? 0;
      const cg = encoded.clearRgba?.[1] ?? 0;
      const cb = encoded.clearRgba?.[2] ?? 0;
      const ca = encoded.clearRgba?.[3] ?? 0;
      const attachment =
        encoded.loadOp === 'clear'
          ? {
              view: targetView,
              clearValue: {
                r: cr * ca,
                g: cg * ca,
                b: cb * ca,
                a: ca,
              },
              loadOp: 'clear' as const,
              storeOp: 'store' as const,
            }
          : {
              view: targetView,
              loadOp: 'load' as const,
              storeOp: 'store' as const,
            };

      const pass = encoder.beginRenderPass({ colorAttachments: [attachment] });

      if (encoded.batches.length > 0 && instanceBuffer) {
        pass.setVertexBuffer(0, instanceBuffer);
        let activePipeline: unknown;
        for (let b = 0; b < encoded.batches.length; b++) {
          const batch = encoded.batches[b]!;
          const targetPipeline =
            batch.blendKey === 'additive'
              ? active.additivePipeline
              : batch.blendKey === 'multiply'
                ? active.multiplyPipeline
                : active.renderPipeline;
          if (activePipeline !== targetPipeline) {
            pass.setPipeline(targetPipeline);
            activePipeline = targetPipeline;
          }
          const bindGroup = getOrCreateBindGroup(batch);
          pass.setBindGroup(0, bindGroup);
          pass.draw(6, batch.count, 0, batch.firstInstance);
          drawCalls++;
        }
      }

      pass.end();
      if (encoded.physicalTarget) {
        encoded.physicalTarget.valid = true;
      }
    }

    device.queue.submit([encoder.finish()]);
  };

  const createPassRecorder = () => {
    let instanceCount = 0;

    const recordPassInstances = (
      list: RenderList2D | undefined,
      camera: Camera2D | undefined,
      viewport: DrawViewport,
      activeTarget: RenderTarget2D | 'screen',
      passExtentScale: Matrix2D | undefined,
      extraDraw?: (push: (
        view: WebGPUTextureViewLike,
        viewId: number,
        transform: Matrix2D,
        x: number,
        y: number,
        w: number,
        h: number,
        tint: RGBA,
        uv: RGBA,
        bounds: RGBA,
        circle: boolean,
        blendKey: PipelineBlendKey,
        filter: TextureFilter2D,
        material: NormalizedSpriteMaterial2D,
      ) => void) => void,
    ): DrawBatch[] => {
      const batches: DrawBatch[] = [];
      let currentBatch: DrawBatch | undefined;
      const slotMap = new Map<WebGPUTextureViewLike, number>();

      const startBatch = (
        firstInstance: number,
        blendKey: PipelineBlendKey,
        filter: TextureFilter2D,
      ) => {
        slotMap.clear();
        currentBatch = {
          firstInstance,
          count: 0,
          blendKey,
          filter,
          filterLocked: false,
          views: [pipeline!.solidView],
          viewIds: [0],
        };
        batches.push(currentBatch);
        return currentBatch;
      };

      const resolveSlot = (
        view: WebGPUTextureViewLike,
        viewId: number,
        blendKey: PipelineBlendKey,
        filter: TextureFilter2D,
      ): number => {
        if (!currentBatch || currentBatch.blendKey !== blendKey) {
          startBatch(instanceCount, blendKey, filter);
        }
        if (view === pipeline!.solidView) {
          return 0;
        }
        if (!currentBatch!.filterLocked) {
          currentBatch!.filter = filter;
          currentBatch!.filterLocked = true;
        } else if (currentBatch!.filter !== filter) {
          const next = startBatch(instanceCount, blendKey, filter);
          next.filterLocked = true;
        }
        const existing = slotMap.get(view);
        if (existing !== undefined) return existing;
        if (currentBatch!.views.length >= MAX_TEXTURE_SLOTS) {
          const next = startBatch(instanceCount, blendKey, filter);
          next.filterLocked = true;
        }
        const slot = currentBatch!.views.length;
        currentBatch!.views.push(view);
        currentBatch!.viewIds.push(viewId);
        slotMap.set(view, slot);
        return slot;
      };

      const pushInstance = (
        view: WebGPUTextureViewLike,
        viewId: number,
        transform: Matrix2D,
        x: number,
        y: number,
        w: number,
        h: number,
        tint: RGBA,
        uv: RGBA,
        bounds: RGBA,
        circle = false,
        blendKey: PipelineBlendKey = 'normal',
        filter: TextureFilter2D = defaultFilter,
        material: NormalizedSpriteMaterial2D = DEFAULT_SPRITE_MATERIAL_2D,
      ) => {
        const finalTransform = passExtentScale ? multiply(passExtentScale, transform) : transform;
        const slot = resolveSlot(view, viewId, blendKey, filter);
        ensureInstanceCapacity(instanceCount + 1);
        const offset = instanceCount * INSTANCE_FLOATS;
        instanceData[offset] = finalTransform[0];
        instanceData[offset + 1] = finalTransform[2];
        instanceData[offset + 2] = finalTransform[4];
        instanceData[offset + 3] = x;

        instanceData[offset + 4] = finalTransform[1];
        instanceData[offset + 5] = finalTransform[3];
        instanceData[offset + 6] = finalTransform[5];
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

        instanceData[offset + 24] = material.effectId;
        instanceData[offset + 25] = material.intensity;
        instanceData[offset + 26] = material.alphaThreshold;
        instanceData[offset + 27] = material.hasColorAdd ? 1 : 0;

        instanceData[offset + 28] = material.effectColor[0];
        instanceData[offset + 29] = material.effectColor[1];
        instanceData[offset + 30] = material.effectColor[2];
        instanceData[offset + 31] = material.effectColor[3];

        instanceData[offset + 32] = material.colorAdd[0];
        instanceData[offset + 33] = material.colorAdd[1];
        instanceData[offset + 34] = material.colorAdd[2];
        instanceData[offset + 35] = 0;

        instanceCount++;
        currentBatch!.count++;
      };

      if (extraDraw) {
        extraDraw(pushInstance);
        return batches;
      }

      if (!list) return batches;

      const viewMatrix = camera?.matrix;
      const commands = list.commands;

      for (let i = 0; i < commands.length; i++) {
        const cmd: RenderCommand2D = commands[i]!;
        const entity = 'sourceEntity' in cmd ? cmd.sourceEntity : undefined;
        try {
          if (cmd.kind === 'rect') {
            const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
            const color = getCachedColor(cmd.color);
            const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
            const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
            const hasLocalTrs =
              cmd.rotation !== undefined ||
              (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
              (cmd.scaleY !== undefined && cmd.scaleY !== 1);
            let matrix: Matrix2D | undefined = cmd.matrix;
            if (!matrix && (viewMatrix || hasLocalTrs)) {
              matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
            }
            const finalMatrix = matrix
              ? viewMatrix
                ? multiply(viewMatrix, matrix)
                : matrix
              : undefined;
            const x = (finalMatrix ? 0 : cmd.x) - cmd.anchorX * cmd.width;
            const y = (finalMatrix ? 0 : cmd.y) - cmd.anchorY * cmd.height;

            if (
              Number.isFinite(cmd.width) &&
              Number.isFinite(cmd.height) &&
              cmd.width > 0 &&
              cmd.height > 0
            ) {
              if (finalMatrix) {
                if (!isRectVisible(finalMatrix, x, y, cmd.width, cmd.height, viewport)) continue;
              } else if (!isAabbVisible(x, y, x + cmd.width, y + cmd.height, viewport)) {
                continue;
              }
            }

            pushInstance(
              pipeline!.solidView,
              0,
              finalMatrix ?? identity,
              x,
              y,
              cmd.width,
              cmd.height,
              tint,
              fullUV,
              fullUV,
              false,
              material.blend,
              defaultFilter,
              material,
            );
            continue;
          }

          if (cmd.kind === 'circle') {
            const radius = cmd.radius;
            if (!Number.isFinite(radius) || radius === 0) continue;
            if (radius < 0) throw new Error('Circle radius must be nonnegative');
            const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
            const color = getCachedColor(cmd.color);
            const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
            const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
            const diameter = radius * 2;
            const hasLocalTrs =
              cmd.rotation !== undefined ||
              (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
              (cmd.scaleY !== undefined && cmd.scaleY !== 1);
            let matrix: Matrix2D | undefined = cmd.matrix;
            if (!matrix && (viewMatrix || hasLocalTrs)) {
              matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
            }
            const finalMatrix = matrix
              ? viewMatrix
                ? multiply(viewMatrix, matrix)
                : matrix
              : undefined;
            const x = (finalMatrix ? 0 : cmd.x) - radius;
            const y = (finalMatrix ? 0 : cmd.y) - radius;

            if (finalMatrix) {
              if (!isRectVisible(finalMatrix, x, y, diameter, diameter, viewport)) continue;
            } else if (!isAabbVisible(x, y, x + diameter, y + diameter, viewport)) {
              continue;
            }

            pushInstance(
              pipeline!.solidView,
              0,
              finalMatrix ?? identity,
              x,
              y,
              diameter,
              diameter,
              tint,
              fullUV,
              fullUV,
              true,
              material.blend,
              defaultFilter,
              material,
            );
            continue;
          }

          if (cmd.kind === 'line') {
            if (!Number.isFinite(cmd.width) || cmd.width <= 0) continue;
            const color = getCachedColor(cmd.color);
            const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
            const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
            if (tint[3] <= 0) continue;
            const dx = cmd.x2 - cmd.x1;
            const dy = cmd.y2 - cmd.y1;
            const len = Math.hypot(dx, dy);
            const halfW = cmd.width * 0.5;
            if (len <= 1e-6) {
              if (cmd.cap === 'round') {
                const m: Matrix2D = viewMatrix
                  ? multiply(viewMatrix, [1, 0, 0, 1, cmd.x1, cmd.y1])
                  : [1, 0, 0, 1, cmd.x1, cmd.y1];
                pushInstance(
                  pipeline!.solidView,
                  0,
                  m,
                  -halfW,
                  -halfW,
                  cmd.width,
                  cmd.width,
                  tint,
                  fullUV,
                  fullUV,
                  true,
                  cmd.blendMode,
                  defaultFilter,
                  DEFAULT_SPRITE_MATERIAL_2D,
                );
              }
              continue;
            }
            const cos = dx / len;
            const sin = dy / len;
            const localMatrix: Matrix2D = [cos, sin, -sin, cos, cmd.x1, cmd.y1];
            const finalMatrix = viewMatrix ? multiply(viewMatrix, localMatrix) : localMatrix;
            const startX = cmd.cap === 'square' ? -halfW : 0;
            const rectLen = cmd.cap === 'square' ? len + cmd.width : len;
            if (!isRectVisible(finalMatrix, startX, -halfW, rectLen, cmd.width, viewport)) {
              continue;
            }
            pushInstance(
              pipeline!.solidView,
              0,
              finalMatrix,
              startX,
              -halfW,
              rectLen,
              cmd.width,
              tint,
              fullUV,
              fullUV,
              false,
              cmd.blendMode,
              defaultFilter,
              DEFAULT_SPRITE_MATERIAL_2D,
            );
            if (cmd.cap === 'round') {
              pushInstance(
                pipeline!.solidView,
                0,
                finalMatrix,
                -halfW,
                -halfW,
                cmd.width,
                cmd.width,
                tint,
                fullUV,
                fullUV,
                true,
                cmd.blendMode,
                defaultFilter,
                DEFAULT_SPRITE_MATERIAL_2D,
              );
              pushInstance(
                pipeline!.solidView,
                0,
                finalMatrix,
                len - halfW,
                -halfW,
                cmd.width,
                cmd.width,
                tint,
                fullUV,
                fullUV,
                true,
                cmd.blendMode,
                defaultFilter,
                DEFAULT_SPRITE_MATERIAL_2D,
              );
            }
            continue;
          }

          if (cmd.kind === 'ribbon') {
            const segments = buildQuadRibbonSegments(cmd);
            if (segments.length === 0) continue;
            const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
            const sampled =
              cmd.texture !== undefined
                ? resolveSampledTexture(cmd.texture, activeTarget)
                : undefined;
            const texView = sampled ? sampled.view : pipeline!.solidView;
            const texViewId = sampled ? sampled.viewId : 0;
            const texFilter = sampled ? sampled.filter : defaultFilter;
            for (let s = 0; s < segments.length; s++) {
              const seg = segments[s]!;
              const dx = seg.endCenter.x - seg.startCenter.x;
              const dy = seg.endCenter.y - seg.startCenter.y;
              const segLen = Math.hypot(dx, dy);
              if (segLen <= 1e-6) continue;
              const cos = dx / segLen;
              const sin = dy / segLen;
              const localMatrix: Matrix2D = [
                cos,
                sin,
                -sin,
                cos,
                seg.startCenter.x,
                seg.startCenter.y,
              ];
              const finalMatrix = viewMatrix ? multiply(viewMatrix, localMatrix) : localMatrix;
              const steps =
                Math.abs(seg.endWidth - seg.startWidth) > 1 ||
                Math.abs(seg.endColor[3] - seg.startColor[3]) > 0.15
                  ? 4
                  : 1;
              for (let k = 0; k < steps; k++) {
                const t0 = k / steps;
                const t1 = (k + 1) / steps;
                const tm = (t0 + t1) * 0.5;
                const segW = seg.startWidth + (seg.endWidth - seg.startWidth) * tm;
                if (segW <= 0) continue;
                const segTint: RGBA = [
                  seg.startColor[0] + (seg.endColor[0] - seg.startColor[0]) * tm,
                  seg.startColor[1] + (seg.endColor[1] - seg.startColor[1]) * tm,
                  seg.startColor[2] + (seg.endColor[2] - seg.startColor[2]) * tm,
                  seg.startColor[3] + (seg.endColor[3] - seg.startColor[3]) * tm,
                ];
                if (segTint[3] <= 0) continue;
                const u0 = seg.u0 + (seg.u1 - seg.u0) * t0;
                const u1 = seg.u0 + (seg.u1 - seg.u0) * t1;
                pushInstance(
                  texView,
                  texViewId,
                  finalMatrix,
                  segLen * t0,
                  -segW * 0.5,
                  segLen * (t1 - t0),
                  segW,
                  segTint,
                  sampled ? [u0, 0, u1, 1] : fullUV,
                  fullUV,
                  false,
                  material.blend,
                  texFilter,
                  material,
                );
              }
            }
            continue;
          }

          // Sprite command
          if (cmd.width <= 0 || cmd.height <= 0) continue;
          const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
          const baseMatrix =
            cmd.matrix ?? composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
          const finalMatrix = viewMatrix ? multiply(viewMatrix, baseMatrix) : baseMatrix;
          const flipX = cmd.flipX ? -1 : 1;
          const flipY = cmd.flipY ? -1 : 1;
          const localX = -cmd.anchorX * cmd.width * flipX;
          const localY = -cmd.anchorY * cmd.height * flipY;
          const localW = cmd.width * flipX;
          const localH = cmd.height * flipY;
          if (!isRectVisible(finalMatrix, localX, localY, localW, localH, viewport)) continue;

          const sampled = resolveSampledTexture(cmd.texture, activeTarget);
          let uv = fullUV;
          let bounds = fullUV;
          if (cmd.frame) {
            const { x, y, width: w, height: h } = cmd.frame;
            const { width: tw, height: th } = sampled;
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
          const opacity = Math.max(0, Math.min(1, cmd.opacity));
          const alpha = Number.isNaN(opacity) ? 1 : opacity;
          const tintRgba = cmd.tint ? getCachedColor(cmd.tint) : white;
          pushInstance(
            sampled.view,
            sampled.viewId,
            finalMatrix,
            localX,
            localY,
            localW,
            localH,
            [tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3] * alpha],
            uv,
            bounds,
            false,
            material.blend,
            sampled.filter,
            material,
          );
        } catch (cause) {
          if (entity) {
            throw new Error(
              `Cannot draw entity ${entity.index}:${entity.generation} in WebGPU: ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          throw cause;
        }
      }

      return batches;
    };

    return {
      recordPassInstances,
      get totalInstances() {
        return instanceCount;
      },
    };
  };

  const computePassExtentScale = (
    logicalW: number,
    logicalH: number,
  ): Matrix2D | undefined => {
    const screenW = canvas.width / ratio;
    const screenH = canvas.height / ratio;
    if (logicalW === screenW && logicalH === screenH) return undefined;
    return [screenW / logicalW, 0, 0, screenH / logicalH, 0, 0];
  };

  const renderFrame = (draw: (frame: Frame2D) => void) => {
    if (inFrame) {
      throw new Error('Cannot nest renderFrame() calls');
    }
    drawCalls = 0;
    textureUploadMs = 0;
    if (!canDraw() || !pipeline || !canvas.width || !canvas.height) return;

    inFrame = true;
    try {
      const operations = recordFrame2D(isTargetValid, draw);
      // 每个逻辑帧只推进一次纹理 TTL 帧计数，多 Pass 不加速淘汰纹理（H5）。
      frame++;

      const recorder = createPassRecorder();
      const encodedPasses: EncodedRenderPass[] = [];

      for (let i = 0; i < operations.length; i++) {
        const op = operations[i]!;
        if (op.kind === 'pass') {
          const { pass } = op;
          const physical =
            pass.target === 'screen' ? undefined : ensureRenderTarget(pass.target);
          const logicalW = physical ? physical.logicalWidth : width;
          const logicalH = physical ? physical.logicalHeight : height;
          const extentScale = computePassExtentScale(logicalW, logicalH);
          const batches = recorder.recordPassInstances(
            pass.list,
            pass.camera,
            { width: logicalW, height: logicalH },
            pass.target,
            extentScale,
          );
          encodedPasses.push({
            target: pass.target,
            physicalTarget: physical,
            loadOp: pass.loadOp,
            clearRgba: pass.clearRgba,
            batches,
          });
        } else {
          const sourceRt = ensureRenderTarget(op.source);
          const physical =
            op.target === 'screen' ? undefined : ensureRenderTarget(op.target);
          const logicalW = physical ? physical.logicalWidth : width;
          const logicalH = physical ? physical.logicalHeight : height;
          const extentScale = computePassExtentScale(logicalW, logicalH);
          const tintRgba = op.tint ? getCachedColor(op.tint) : white;
          const drawX = op.x ?? 0;
          const drawY = op.y ?? 0;
          const drawW = op.width ?? logicalW;
          const drawH = op.height ?? logicalH;
          const blendKey = compositeModeToPipelineKey(op.mode);
          const material =
            op.mode === 'darkness' ? DARKNESS_MATERIAL : DEFAULT_SPRITE_MATERIAL_2D;

          const batches = recorder.recordPassInstances(
            undefined,
            undefined,
            { width: logicalW, height: logicalH },
            op.target,
            extentScale,
            (push) => {
              push(
                sourceRt.view,
                sourceRt.viewId,
                identity,
                drawX,
                drawY,
                drawW,
                drawH,
                [tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3] * op.opacity],
                fullUV,
                fullUV,
                false,
                blendKey,
                sourceRt.filter,
                material,
              );
            },
          );
          encodedPasses.push({
            target: op.target,
            physicalTarget: physical,
            loadOp: op.loadOp,
            clearRgba: op.clearRgba,
            batches,
          });
        }
      }

      if (encodedPasses.length > 0) {
        executeEncodedPasses(encodedPasses, recorder.totalInstances);
      }
      evictExpiredTextures();
    } finally {
      inFrame = false;
    }
  };

  const drawList = (list: RenderList2D, camera?: Camera2D) => {
    drawCalls = 0;
    textureUploadMs = 0;
    if (!canDraw() || !pipeline || !canvas.width || !canvas.height) return;
    frame++;
    const recorder = createPassRecorder();
    const batches = recorder.recordPassInstances(
      list,
      camera,
      { width, height },
      'screen',
      undefined,
    );
    executeEncodedPasses(
      [
        {
          target: 'screen',
          physicalTarget: undefined,
          loadOp: 'clear',
          clearRgba,
          batches,
        },
      ],
      recorder.totalInstances,
    );
    evictExpiredTextures();
  };

  const drawWorld = (world: World, camera?: Camera2D) => {
    drawCalls = 0;
    textureUploadMs = 0;
    if (!canDraw() || !pipeline || !canvas.width || !canvas.height) return;
    scratchList.clear();
    scratchList.appendWorld(world, { cache });
    try {
      frame++;
      const recorder = createPassRecorder();
      const batches = recorder.recordPassInstances(
        scratchList,
        camera,
        { width, height },
        'screen',
        undefined,
      );
      executeEncodedPasses(
        [
          {
            target: 'screen',
            physicalTarget: undefined,
            loadOp: 'clear',
            clearRgba,
            batches,
          },
        ],
        recorder.totalInstances,
      );
      evictExpiredTextures();
    } finally {
      scratchList.clear();
    }
  };

  const initialPixelRatio =
    pixelRatio === undefined
      ? Math.min(canvas.ownerDocument.defaultView?.devicePixelRatio || 1, 2)
      : pixelRatio;

  try {
    pipeline = createWebGPUPipeline(device, format);
    pipelineLayoutId++;
    uniformGen++;
    instanceBuffer = device.createBuffer({
      size: instanceCapacity * INSTANCE_BYTES,
      usage: WEB_GPU_BUFFER_USAGE.VERTEX | WEB_GPU_BUFFER_USAGE.COPY_DST,
    });
    resize(width, height, initialPixelRatio);
    void device.lost.then((info) => {
      if (disposed) return;
      deviceLost = true;
      deviceGeneration++;
      releaseTextures();
      onDeviceLost?.(info);
    });
  } catch (error) {
    dispose();
    throw error;
  }

  const toPoint = (clientX: number, clientY: number): Point => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, ((clientX - rect.left) * width) / rect.width)),
      y: Math.max(0, Math.min(height, ((clientY - rect.top) * height) / rect.height)),
    };
  };

  return {
    backend: 'webgpu',
    canvas,
    get drawCalls() {
      return drawCalls;
    },
    get textureUploadMs() {
      return textureUploadMs;
    },
    get stats(): WebGPURendererStats {
      return {
        drawCalls,
        textureUploadMs,
        textureCount: textures.size,
        colorCacheSize: colorCache.size,
        bindGroupCacheSize: bindGroupCache.size,
        bindGroupCreates,
        bindGroupReuses,
        bindGroupEvictions,
      };
    },
    get lost() {
      return deviceLost;
    },
    resize,
    toPoint,
    toWorldPoint(clientX, clientY, camera) {
      const screen = toPoint(clientX, clientY);
      return camera ? camera.screenToWorld(screen) : screen;
    },
    clear(color = '#ffffff') {
      if (clearColorKey !== color) {
        clearRgba = getCachedColor(color);
        clearColorKey = color;
      }
    },
    drawWorld,
    drawList,
    renderFrame,
    isTargetValid,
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
  readonly defaultFilter?: TextureFilter2D;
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
          ...(options.defaultFilter !== undefined
            ? { defaultFilter: options.defaultFilter }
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
        return createWebGL2Renderer(canvas, width, height, pixelRatio, {
          textureTtlFrames: ttl,
          ...(options.defaultFilter !== undefined
            ? { defaultFilter: options.defaultFilter }
            : {}),
        });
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
