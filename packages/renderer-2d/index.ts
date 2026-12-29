import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point, Stroke } from './components.js';
import { TransformFrameCache, multiply, type Camera2D, type Matrix2D } from './features.js';
import {
  isAabbVisible,
  isPixelLikeTextureSource,
  isRectVisible,
  isTextureViewLike,
  resolveTextureInput,
  validateTextureFilter,
  type DrawViewport,
} from './draw-world.js';
import type { TextureFilter2D } from './texture.js';
import { parseColor2D, type ParsedColor2D } from './color.js';
import {
  RenderList2D,
  blendPremultipliedPixel2D,
  buildQuadRibbonSegments,
  composeLocalMatrix2D,
  evaluateSpriteMaterialPixel2D,
  normalizeSpriteMaterial2D,
  resolveBlendState2D,
  type BlendMode2D,
  type CompositeMode2D,
  type NormalizedSpriteMaterial2D,
  type RenderCommand2D,
  type RenderTextureInput2D,
  type SpriteRenderCommand2D,
} from './render-list.js';
import {
  isRenderTarget2D,
  recordFrame2D,
  type CompositeOperation2D,
  type Frame2D,
  type RenderTarget2D,
} from './frame.js';

export { parseColor2D, type ParsedColor2D } from './color.js';
export { Position2D, Shape2D, type Point, type Stroke } from './components.js';
export {
  Transform2D,
  Sprite2D,
  Camera2D,
  ActiveCamera2D,
  TransformFrameCache,
  type BlendMode,
  type Sprite,
} from './features.js';
export {
  Texture2D,
  createTexture2D,
  inspectTextureSource,
  isTexture2D,
  type PortableTextureSource,
  type Texture2DOptions,
  type TextureDirtyUpdate2D,
  type TextureFilter2D,
  type TexturePixelBuffer2D,
  type TextureRect2D,
  type TextureSourceInfo,
  type TextureSourceKind,
  type TextureView2D,
} from './texture.js';
export {
  BLEND_EQUATION_2D,
  COMPOSITE_BLEND_EQUATION_2D,
  DEFAULT_SPRITE_MATERIAL_2D,
  RenderList2D,
  SPRITE_EFFECT_ID_2D,
  blendPremultipliedPixel2D,
  buildQuadRibbonSegments,
  composeLocalMatrix2D,
  createRenderList2D,
  evaluateSpriteMaterialPixel2D,
  normalizeSpriteMaterial2D,
  resolveBlendState2D,
  resolveCompositeBlendState2D,
  type AppendWorldOptions,
  type BitmapFontLike,
  type BitmapGlyphLike,
  type BitmapTextDraw,
  type BitmapTextGlyphDraw,
  type BlendChannelState2D,
  type BlendFactor2D,
  type BlendMode2D,
  type BlendState2D,
  type CircleDraw,
  type CircleRenderCommand2D,
  type CompositeMode2D,
  type LineDraw,
  type LineRenderCommand2D,
  type NormalizedSpriteMaterial2D,
  type QuadRibbonDraw,
  type QuadRibbonPoint2D,
  type RectDraw,
  type RectRenderCommand2D,
  type RenderCommand2D,
  type RenderTextureInput2D,
  type RibbonRenderCommand2D,
  type RibbonSegment2D,
  type SpriteDraw,
  type SpriteEffect2D,
  type SpriteMaterial2D,
  type SpriteRenderCommand2D,
  type TileDrawQuad,
  type TileLayerLike,
  type TilemapDraw,
  type TilemapDrawCommandLike,
  type TilemapLike,
  type TilemapViewportLike,
  type TilesetLike,
  type TrailDraw,
  type TrailSample2D,
} from './render-list.js';
export {
  RenderTarget2D,
  createRenderTarget2D,
  createSceneGraphics2D,
  isRenderTarget2D,
  type CompositeOptions,
  type Frame2D,
  type RenderPass2D,
  type RenderPassOptions,
  type RenderTargetRef2D,
  type RenderTargetSpec,
  type SceneGraphics2D,
} from './frame.js';

type CanvasContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface ParsedTint {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly isWhiteRgb: boolean;
  readonly cssRgb: string;
  readonly rgba: ParsedColor2D;
}

interface ScratchSurface {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: CanvasContext2D;
}

interface PhysicalCanvasTarget {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: CanvasContext2D;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  opaque: boolean;
  version: number;
  valid: boolean;
  // 惰性分配的浮点预乘缓冲，仅在透明目标执行 additive 等会产生 RGB > Alpha 的混合时初始化。
  premultipliedBuffer?: Float32Array | undefined;
  unsubscribeDispose?: () => void;
}

interface CanvasBlendSurface {
  readonly ctx: CanvasContext2D;
  readonly width: number;
  readonly height: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly opaque: boolean;
  getPremultipliedBuffer(): Float32Array | undefined;
  setPremultipliedBuffer(buffer: Float32Array | undefined): void;
}

function ensurePremultipliedBuffer(
  surface: CanvasBlendSurface,
  dstData: ImageData,
): Float32Array {
  const expectedLength = surface.width * surface.height * 4;
  const existing = surface.getPremultipliedBuffer();
  if (existing && existing.length === expectedLength) {
    return existing;
  }
  const buf = new Float32Array(expectedLength);
  const dst = dstData.data;
  for (let i = 0; i < expectedLength; i += 4) {
    const a = (dst[i + 3] ?? 0) / 255;
    buf[i] = ((dst[i] ?? 0) / 255) * a;
    buf[i + 1] = ((dst[i + 1] ?? 0) / 255) * a;
    buf[i + 2] = ((dst[i + 2] ?? 0) / 255) * a;
    buf[i + 3] = a;
  }
  surface.setPremultipliedBuffer(buf);
  return buf;
}

function writePremultipliedPreviewPixel(
  dst: Uint8ClampedArray,
  offset: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  if (a <= 1e-5) {
    dst[offset] = Math.min(255, Math.round(Math.max(0, r) * 255));
    dst[offset + 1] = Math.min(255, Math.round(Math.max(0, g) * 255));
    dst[offset + 2] = Math.min(255, Math.round(Math.max(0, b) * 255));
    dst[offset + 3] = 0;
  } else {
    dst[offset] = Math.min(255, Math.round(Math.min(1, Math.max(0, r / a)) * 255));
    dst[offset + 1] = Math.min(255, Math.round(Math.min(1, Math.max(0, g / a)) * 255));
    dst[offset + 2] = Math.min(255, Math.round(Math.min(1, Math.max(0, b / a)) * 255));
    dst[offset + 3] = Math.min(255, Math.round(Math.min(1, Math.max(0, a)) * 255));
  }
}

function samplePremultipliedBuffer(
  buf: Float32Array,
  width: number,
  height: number,
  sampleX: number,
  sampleY: number,
  linear: boolean,
): readonly [number, number, number, number] {
  if (!linear) {
    const sx = Math.max(0, Math.min(width - 1, Math.floor(sampleX)));
    const sy = Math.max(0, Math.min(height - 1, Math.floor(sampleY)));
    const idx = (sy * width + sx) * 4;
    return [buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0, buf[idx + 3] ?? 0];
  }
  const fx = sampleX - 0.5;
  const fy = sampleY - 0.5;
  const ix0 = Math.floor(fx);
  const iy0 = Math.floor(fy);
  const x0 = Math.max(0, Math.min(width - 1, ix0));
  const y0 = Math.max(0, Math.min(height - 1, iy0));
  const x1 = Math.max(0, Math.min(width - 1, ix0 + 1));
  const y1 = Math.max(0, Math.min(height - 1, iy0 + 1));
  const tx = fx - ix0;
  const ty = fy - iy0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  return [
    (buf[i00] ?? 0) * w00 + (buf[i10] ?? 0) * w10 + (buf[i01] ?? 0) * w01 + (buf[i11] ?? 0) * w11,
    (buf[i00 + 1] ?? 0) * w00 +
      (buf[i10 + 1] ?? 0) * w10 +
      (buf[i01 + 1] ?? 0) * w01 +
      (buf[i11 + 1] ?? 0) * w11,
    (buf[i00 + 2] ?? 0) * w00 +
      (buf[i10 + 2] ?? 0) * w10 +
      (buf[i01 + 2] ?? 0) * w01 +
      (buf[i11 + 2] ?? 0) * w11,
    (buf[i00 + 3] ?? 0) * w00 +
      (buf[i10 + 3] ?? 0) * w10 +
      (buf[i01 + 3] ?? 0) * w01 +
      (buf[i11 + 3] ?? 0) * w11,
  ];
}

function makeParsedTint(rgba: ParsedColor2D): ParsedTint {
  const r = Math.round(rgba[0] * 255);
  const g = Math.round(rgba[1] * 255);
  const b = Math.round(rgba[2] * 255);
  return {
    r,
    g,
    b,
    a: rgba[3],
    isWhiteRgb: r === 255 && g === 255 && b === 255,
    cssRgb: `rgb(${r}, ${g}, ${b})`,
    rgba,
  };
}

function parseTintColor(color: string): ParsedTint {
  return makeParsedTint(parseColor2D(color));
}

function getImageDimension(
  image: CanvasImageSource,
  axis: 'width' | 'height',
  fallback: number,
): number {
  const record = image as unknown as Record<string, unknown>;
  const naturalKey = axis === 'width' ? 'naturalWidth' : 'naturalHeight';
  const natural = record[naturalKey];
  if (typeof natural === 'number' && Number.isFinite(natural) && natural > 0) return natural;
  const direct = record[axis];
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;
  return fallback;
}

function isUsableScratchContext(ctx: unknown): ctx is CanvasContext2D {
  if (!ctx || typeof ctx !== 'object') return false;
  const candidate = ctx as Record<string, unknown>;
  return (
    typeof candidate.clearRect === 'function' &&
    typeof candidate.drawImage === 'function' &&
    typeof candidate.fillRect === 'function'
  );
}

function hasPixelReadWrite(ctx: CanvasContext2D): boolean {
  const record = ctx as unknown as Record<string, unknown>;
  return typeof record.getImageData === 'function' && typeof record.putImageData === 'function';
}

function rgbaToCssColor(rgba: ParsedColor2D): string {
  const r = Math.round(rgba[0] * 255);
  const g = Math.round(rgba[1] * 255);
  const b = Math.round(rgba[2] * 255);
  return rgba[3] >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${rgba[3]})`;
}

export interface Canvas2DOptions {
  /** Default sampling mode for raw sources without a Texture2D wrapper. Defaults to 'linear'. */
  readonly defaultFilter?: TextureFilter2D;
}

export class Canvas2D {
  readonly context: CanvasRenderingContext2D;
  private logicalWidth: number;
  private logicalHeight: number;
  private pixelRatio = 1;
  private readonly defaultFilter: TextureFilter2D;
  private readonly hasExplicitDefaultFilter: boolean;
  private initialized = false;
  private disposed = false;
  private inFrame = false;
  private screenOpaque = false;
  private screenPremultipliedBuffer: Float32Array | undefined;
  private frameCache = new TransformFrameCache();
  private scratchList = new RenderList2D();
  private tintCache = new Map<string, ParsedTint>();
  private tintScratch: ScratchSurface | undefined;
  private pixelScratch: ScratchSurface | undefined;
  private compositeScratch: ScratchSurface | undefined;
  private additiveScratch: ScratchSurface | undefined;
  private renderTargets = new Map<number, PhysicalCanvasTarget>();

  get width(): number {
    return this.logicalWidth;
  }
  get height(): number {
    return this.logicalHeight;
  }

  constructor(
    readonly canvas: HTMLCanvasElement,
    width = 960,
    height = 600,
    pixelRatio?: number,
    options: Canvas2DOptions = {},
  ) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    this.defaultFilter = validateTextureFilter(options.defaultFilter);
    this.hasExplicitDefaultFilter = options.defaultFilter !== undefined;
    this.context = context;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.resize(width, height, pixelRatio);
  }

  resize(
    width = this.width,
    height = this.height,
    pixelRatio?: number,
  ): void {
    const ratio =
      pixelRatio === undefined ? Math.min(window.devicePixelRatio || 1, 2) : pixelRatio;
    if (![width, height, ratio].every((value) => Number.isFinite(value) && value > 0))
      throw new Error('Invalid canvas dimensions');
    const bufferWidth = Math.round(width * ratio);
    const bufferHeight = Math.round(height * ratio);
    const changed =
      !this.initialized ||
      this.logicalWidth !== width ||
      this.logicalHeight !== height ||
      this.pixelRatio !== ratio ||
      this.canvas.width !== bufferWidth ||
      this.canvas.height !== bufferHeight;
    if (!changed) return;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.pixelRatio = ratio;
    // Assigning even the same width/height clears the buffer and resets context state.
    if (this.canvas.width !== bufferWidth) {
      this.canvas.width = bufferWidth;
      this.screenOpaque = false;
      this.screenPremultipliedBuffer = undefined;
    }
    if (this.canvas.height !== bufferHeight) {
      this.canvas.height = bufferHeight;
      this.screenOpaque = false;
      this.screenPremultipliedBuffer = undefined;
    }
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.initialized = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const rt of this.renderTargets.values()) {
      rt.unsubscribeDispose?.();
      rt.premultipliedBuffer = undefined;
      rt.canvas.width = 0;
      rt.canvas.height = 0;
    }
    this.renderTargets.clear();
    this.screenPremultipliedBuffer = undefined;
    const scratches = [
      this.tintScratch,
      this.pixelScratch,
      this.compositeScratch,
      this.additiveScratch,
    ];
    for (let i = 0; i < scratches.length; i++) {
      const scratch = scratches[i];
      if (!scratch) continue;
      scratch.canvas.width = 0;
      scratch.canvas.height = 0;
    }
    this.tintScratch = undefined;
    this.pixelScratch = undefined;
    this.compositeScratch = undefined;
    this.additiveScratch = undefined;
    this.frameCache.clear();
    this.scratchList.clear();
    this.tintCache.clear();
  }

  toWorldPoint(clientX: number, clientY: number, camera?: Camera2D): Point {
    const screen = this.toPoint(clientX, clientY);
    return camera ? camera.screenToWorld(screen) : screen;
  }

  toPoint(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(this.width, ((clientX - rect.left) * this.width) / rect.width)),
      y: Math.max(0, Math.min(this.height, ((clientY - rect.top) * this.height) / rect.height)),
    };
  }

  clear(color = '#ffffff'): void {
    let clearAlpha = 1;
    let parsedOk = true;
    try {
      clearAlpha = parseColor2D(color)[3];
    } catch {
      parsedOk = false;
      clearAlpha = 0;
    }
    if (clearAlpha < 1 && typeof this.context.clearRect === 'function') {
      this.context.clearRect(0, 0, this.width, this.height);
    }
    if (!parsedOk || clearAlpha > 0) {
      this.context.fillStyle = color;
      this.context.fillRect(0, 0, this.width, this.height);
    }
    this.screenOpaque = parsedOk && clearAlpha >= 1;
    this.screenPremultipliedBuffer = undefined;
  }

  stroke(stroke: Stroke): void {
    const first = stroke.points[0];
    if (!first) return;
    const ctx = this.context;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (stroke.points.length === 1) {
      ctx.beginPath();
      ctx.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.stroke();
  }

  isTargetValid(target: RenderTarget2D): boolean {
    if (this.disposed || !isRenderTarget2D(target) || target.disposed) return false;
    const entry = this.renderTargets.get(target.id);
    if (!entry || !entry.valid) return false;
    const dims = target.resolveDimensions(this.width, this.height, this.pixelRatio);
    return (
      entry.width === dims.pixelWidth &&
      entry.height === dims.pixelHeight &&
      entry.version === target.version
    );
  }

  private getParsedTint(color: string): ParsedTint {
    const cached = this.tintCache.get(color);
    if (cached) return cached;
    const parsed = parseTintColor(color);
    if (this.tintCache.size >= 256) this.tintCache.clear();
    this.tintCache.set(color, parsed);
    return parsed;
  }

  private createScratchCanvas(width: number, height: number): ScratchSurface | undefined {
    const tryDocumentCanvas = (doc: Document | null | undefined): ScratchSurface | undefined => {
      if (!doc || typeof doc.createElement !== 'function') return undefined;
      const scratch = doc.createElement('canvas');
      if (!scratch || typeof scratch.getContext !== 'function') return undefined;
      scratch.width = width;
      scratch.height = height;
      const ctx = scratch.getContext('2d');
      if (!isUsableScratchContext(ctx)) return undefined;
      return { canvas: scratch, ctx };
    };

    let created = tryDocumentCanvas(this.canvas.ownerDocument);
    if (!created && typeof OffscreenCanvas === 'function') {
      try {
        const scratch = new OffscreenCanvas(width, height);
        const ctx = scratch.getContext('2d');
        if (isUsableScratchContext(ctx)) {
          created = { canvas: scratch, ctx };
        }
      } catch {
        created = undefined;
      }
    }
    if (!created) {
      created = tryDocumentCanvas((globalThis as { document?: Document }).document);
    }
    return created;
  }

  private getTintScratch(width: number, height: number): ScratchSurface | undefined {
    if (this.tintScratch) {
      if (this.tintScratch.canvas.width < width) this.tintScratch.canvas.width = width;
      if (this.tintScratch.canvas.height < height) this.tintScratch.canvas.height = height;
      return this.tintScratch;
    }
    const created = this.createScratchCanvas(width, height);
    if (created) this.tintScratch = created;
    return created;
  }

  private getCompositeScratch(width: number, height: number): ScratchSurface | undefined {
    if (this.compositeScratch) {
      if (this.compositeScratch.canvas.width !== width) this.compositeScratch.canvas.width = width;
      if (this.compositeScratch.canvas.height !== height)
        this.compositeScratch.canvas.height = height;
      return this.compositeScratch;
    }
    const created = this.createScratchCanvas(width, height);
    if (created) this.compositeScratch = created;
    return created;
  }

  private getAdditiveScratch(width: number, height: number): ScratchSurface | undefined {
    if (this.additiveScratch) {
      if (this.additiveScratch.canvas.width !== width) this.additiveScratch.canvas.width = width;
      if (this.additiveScratch.canvas.height !== height)
        this.additiveScratch.canvas.height = height;
      return this.additiveScratch;
    }
    const created = this.createScratchCanvas(width, height);
    if (created) this.additiveScratch = created;
    return created;
  }

  private ensureRenderTarget(target: RenderTarget2D): PhysicalCanvasTarget {
    if (target.disposed) {
      throw new Error('Cannot use a disposed RenderTarget2D');
    }
    const dims = target.resolveDimensions(this.width, this.height, this.pixelRatio);
    const existing = this.renderTargets.get(target.id);
    if (
      existing &&
      existing.width === dims.pixelWidth &&
      existing.height === dims.pixelHeight
    ) {
      if (existing.version !== target.version) {
        existing.version = target.version;
        existing.valid = false;
        existing.premultipliedBuffer = undefined;
      }
      existing.logicalWidth = dims.logicalWidth;
      existing.logicalHeight = dims.logicalHeight;
      return existing;
    }

    if (existing) {
      existing.unsubscribeDispose?.();
      existing.premultipliedBuffer = undefined;
      existing.canvas.width = 0;
      existing.canvas.height = 0;
      this.renderTargets.delete(target.id);
    }

    const surface = this.createScratchCanvas(dims.pixelWidth, dims.pixelHeight);
    if (!surface) {
      throw new Error('Cannot allocate offscreen Canvas 2D render target');
    }
    if (typeof surface.ctx.setTransform === 'function') {
      surface.ctx.setTransform(
        dims.pixelWidth / dims.logicalWidth,
        0,
        0,
        dims.pixelHeight / dims.logicalHeight,
        0,
        0,
      );
    }
    const entry: PhysicalCanvasTarget = {
      canvas: surface.canvas,
      ctx: surface.ctx,
      width: dims.pixelWidth,
      height: dims.pixelHeight,
      logicalWidth: dims.logicalWidth,
      logicalHeight: dims.logicalHeight,
      opaque: false,
      version: target.version,
      valid: false,
    };
    const id = target.id;
    entry.unsubscribeDispose = target.onDispose(() => {
      const current = this.renderTargets.get(id);
      if (current !== entry) return;
      this.renderTargets.delete(id);
      entry.premultipliedBuffer = undefined;
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    });
    this.renderTargets.set(id, entry);
    return entry;
  }

  private rasterizePixels(
    source:
      | ImageData
      | { readonly data: Uint8Array | Uint8ClampedArray; readonly width: number; readonly height: number },
    width: number,
    height: number,
  ): CanvasImageSource {
    if (!this.pixelScratch) {
      this.pixelScratch = this.createScratchCanvas(width, height);
    }
    const scratch = this.pixelScratch;
    if (!scratch || typeof scratch.ctx.putImageData !== 'function') {
      throw new Error('Cannot draw pixel buffer texture without a scratch Canvas 2D context');
    }
    if (scratch.canvas.width !== width) scratch.canvas.width = width;
    if (scratch.canvas.height !== height) scratch.canvas.height = height;
    const required = width * height * 4;
    let clamped: Uint8ClampedArray<ArrayBuffer>;
    if (
      source.data instanceof Uint8ClampedArray &&
      source.data.buffer instanceof ArrayBuffer &&
      source.data.byteLength === required
    ) {
      clamped = source.data as Uint8ClampedArray<ArrayBuffer>;
    } else {
      clamped = new Uint8ClampedArray(required);
      clamped.set(new Uint8Array(source.data.buffer, source.data.byteOffset, required));
    }
    const imageData =
      typeof ImageData === 'function'
        ? new ImageData(clamped, width, height)
        : ({ data: clamped, width, height } as ImageData);
    scratch.ctx.putImageData(imageData, 0, 0);
    return scratch.canvas as CanvasImageSource;
  }

  private resolveCanvasTexture(
    rawInput: RenderTextureInput2D,
    activeTarget: RenderTarget2D | 'screen',
  ): {
    readonly source: CanvasImageSource;
    readonly width: number;
    readonly height: number;
    readonly setSmoothing: boolean;
    readonly smoothing: boolean;
  } {
    if (isRenderTarget2D(rawInput)) {
      if (rawInput === activeTarget) {
        throw new Error('Cannot sample RenderTarget2D while it is bound as the active render target');
      }
      const rt = this.ensureRenderTarget(rawInput);
      return {
        source: rt.canvas as CanvasImageSource,
        width: rt.width,
        height: rt.height,
        setSmoothing: true,
        smoothing: rawInput.filter !== 'nearest',
      };
    }

    if (isTextureViewLike(rawInput) || isPixelLikeTextureSource(rawInput)) {
      const resolved = resolveTextureInput(rawInput, this.defaultFilter);
      const source =
        resolved.kind === 'pixels'
          ? this.rasterizePixels(
              resolved.source as
                | ImageData
                | { data: Uint8Array | Uint8ClampedArray; width: number; height: number },
              resolved.width,
              resolved.height,
            )
          : (resolved.source as CanvasImageSource);
      return {
        source,
        width: resolved.width,
        height: resolved.height,
        setSmoothing: resolved.isLogicalView || this.hasExplicitDefaultFilter,
        smoothing: resolved.filter !== 'nearest',
      };
    }

    return {
      source: rawInput as CanvasImageSource,
      width: 0,
      height: 0,
      setSmoothing: this.hasExplicitDefaultFilter,
      smoothing: this.defaultFilter !== 'nearest',
    };
  }

  private applyMaterialToScratch(
    scratch: ScratchSurface,
    width: number,
    height: number,
    tintRgba: ParsedColor2D,
    material: NormalizedSpriteMaterial2D,
  ): void {
    const sctx = scratch.ctx;
    if (hasPixelReadWrite(sctx)) {
      const imgData = sctx.getImageData(0, 0, width, height);
      const data = imgData.data;
      const straightTint: ParsedColor2D = [tintRgba[0], tintRgba[1], tintRgba[2], 1];
      for (let i = 0; i < data.length; i += 4) {
        const a = (data[i + 3] ?? 0) / 255;
        if (a <= 0) continue;
        const sr = (data[i] ?? 0) / 255;
        const sg = (data[i + 1] ?? 0) / 255;
        const sb = (data[i + 2] ?? 0) / 255;
        const [pr, pg, pb, oa] = evaluateSpriteMaterialPixel2D(
          sr * a,
          sg * a,
          sb * a,
          a,
          straightTint,
          material,
          1,
        );
        if (oa <= 1e-5) {
          data[i] = 0;
          data[i + 1] = 0;
          data[i + 2] = 0;
          data[i + 3] = 0;
        } else {
          data[i] = Math.min(255, Math.round((pr / oa) * 255));
          data[i + 1] = Math.min(255, Math.round((pg / oa) * 255));
          data[i + 2] = Math.min(255, Math.round((pb / oa) * 255));
          data[i + 3] = Math.min(255, Math.round(oa * 255));
        }
      }
      sctx.putImageData(imgData, 0, 0);
      return;
    }

    // Minimal mock fallback when getImageData/putImageData are unavailable.
    if (material.effect === 'flash' || material.effect === 'silhouette' || material.effect === 'colorize') {
      sctx.globalCompositeOperation = 'source-atop';
      sctx.globalAlpha = Math.max(0, Math.min(1, material.intensity));
      sctx.fillStyle = rgbaToCssColor(material.effectColor);
      sctx.fillRect(0, 0, width, height);
      sctx.globalAlpha = 1;
      sctx.globalCompositeOperation = 'source-over';
    }
  }

  private getBlendSurface(
    ctx: CanvasContext2D,
    logicalWidth: number,
    logicalHeight: number,
    physicalTarget: PhysicalCanvasTarget | undefined,
  ): CanvasBlendSurface | undefined {
    if (physicalTarget) {
      return {
        ctx: physicalTarget.ctx,
        width: physicalTarget.width,
        height: physicalTarget.height,
        logicalWidth: physicalTarget.logicalWidth,
        logicalHeight: physicalTarget.logicalHeight,
        opaque: physicalTarget.opaque,
        getPremultipliedBuffer: () => physicalTarget.premultipliedBuffer,
        setPremultipliedBuffer: (buf) => {
          physicalTarget.premultipliedBuffer = buf;
        },
      };
    }
    if (this.canvas.width <= 0 || this.canvas.height <= 0) return undefined;
    return {
      ctx,
      width: this.canvas.width,
      height: this.canvas.height,
      logicalWidth,
      logicalHeight,
      opaque: this.screenOpaque,
      getPremultipliedBuffer: () => this.screenPremultipliedBuffer,
      setPremultipliedBuffer: (buf) => {
        this.screenPremultipliedBuffer = buf;
      },
    };
  }

  /**
   * Preserves destination alpha and RGB > Alpha premultiplied color values when blending onto a
   * translucent Canvas2D surface (offscreen or screen), aligning mathematically with GPU premultiplied rules.
   */
  private drawWithPreservedTargetAlpha(
    target: CanvasBlendSurface,
    mode: CompositeMode2D,
    drawOverlay: (overlayCtx: CanvasContext2D) => void,
  ): boolean {
    if (
      (target.opaque && target.getPremultipliedBuffer() === undefined) ||
      target.width <= 0 ||
      target.height <= 0 ||
      !hasPixelReadWrite(target.ctx)
    ) {
      return false;
    }
    const overlay = this.getAdditiveScratch(target.width, target.height);
    if (!overlay || !hasPixelReadWrite(overlay.ctx)) return false;

    const octx = overlay.ctx;
    if (typeof octx.setTransform === 'function') {
      octx.setTransform(1, 0, 0, 1, 0, 0);
    }
    octx.globalCompositeOperation = 'source-over';
    octx.globalAlpha = 1;
    octx.clearRect(0, 0, target.width, target.height);
    if (typeof octx.setTransform === 'function') {
      octx.setTransform(
        target.width / target.logicalWidth,
        0,
        0,
        target.height / target.logicalHeight,
        0,
        0,
      );
    }
    drawOverlay(octx);

    const dstData = target.ctx.getImageData(0, 0, target.width, target.height);
    const srcData = octx.getImageData(0, 0, target.width, target.height);
    const dst = dstData.data;
    const src = srcData.data;
    const buf = ensurePremultipliedBuffer(target, dstData);
    for (let i = 0; i < dst.length; i += 4) {
      const sa = (src[i + 3] ?? 0) / 255;
      if (sa <= 0) continue;
      const sr = ((src[i] ?? 0) / 255) * sa;
      const sg = ((src[i + 1] ?? 0) / 255) * sa;
      const sb = ((src[i + 2] ?? 0) / 255) * sa;
      const [or, og, ob, oa] = blendPremultipliedPixel2D(
        [sr, sg, sb, sa],
        [buf[i] ?? 0, buf[i + 1] ?? 0, buf[i + 2] ?? 0, buf[i + 3] ?? 0],
        mode,
      );
      buf[i] = or;
      buf[i + 1] = og;
      buf[i + 2] = ob;
      buf[i + 3] = oa;
      writePremultipliedPreviewPixel(dst, i, or, og, ob, oa);
    }
    target.ctx.putImageData(dstData, 0, 0);
    return true;
  }

  /**
   * Composites an offscreen RenderTarget2D that carries an authoritative floating-point
   * premultipliedBuffer directly onto `dest` so RGB > Alpha values survive Canvas2D ImageData clamping.
   */
  private compositePremultipliedSource(
    dest: CanvasBlendSurface,
    sourceRt: PhysicalCanvasTarget,
    op: CompositeOperation2D,
    tint: ParsedTint | undefined,
    effectiveAlpha: number,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number,
  ): boolean {
    const srcBuf = sourceRt.premultipliedBuffer;
    if (!srcBuf || dest.width <= 0 || dest.height <= 0 || !hasPixelReadWrite(dest.ctx)) {
      return false;
    }
    const scaleX = dest.width / dest.logicalWidth;
    const scaleY = dest.height / dest.logicalHeight;
    const dstX0 = drawX * scaleX;
    const dstY0 = drawY * scaleY;
    const dstW = drawW * scaleX;
    const dstH = drawH * scaleY;
    if (dstW <= 0 || dstH <= 0) return true;

    const minX = Math.max(0, Math.floor(dstX0));
    const maxX = Math.min(dest.width, Math.ceil(dstX0 + dstW));
    const minY = Math.max(0, Math.floor(dstY0));
    const maxY = Math.min(dest.height, Math.ceil(dstY0 + dstH));
    if (minX >= maxX || minY >= maxY) return true;

    const dstData = dest.ctx.getImageData(0, 0, dest.width, dest.height);
    const dst = dstData.data;
    const trackDestBuf = !dest.opaque || dest.getPremultipliedBuffer() !== undefined;
    const destBuf = trackDestBuf ? ensurePremultipliedBuffer(dest, dstData) : undefined;

    const tr = tint ? tint.rgba[0] : 1;
    const tg = tint ? tint.rgba[1] : 1;
    const tb = tint ? tint.rgba[2] : 1;
    const isExactAligned =
      sourceRt.width === dstW &&
      sourceRt.height === dstH &&
      dstX0 === Math.floor(dstX0) &&
      dstY0 === Math.floor(dstY0);
    const linear = op.source.filter !== 'nearest' && !isExactAligned;

    for (let py = minY; py < maxY; py++) {
      const v = (py + 0.5 - dstY0) / dstH;
      if (v < 0 || v >= 1) continue;
      const sampleY = v * sourceRt.height;
      for (let px = minX; px < maxX; px++) {
        const u = (px + 0.5 - dstX0) / dstW;
        if (u < 0 || u >= 1) continue;
        const [rawR, rawG, rawB, rawA] = samplePremultipliedBuffer(
          srcBuf,
          sourceRt.width,
          sourceRt.height,
          u * sourceRt.width,
          sampleY,
          linear,
        );
        const sr = rawR * tr * effectiveAlpha;
        const sg = rawG * tg * effectiveAlpha;
        const sb = rawB * tb * effectiveAlpha;
        const sa = op.mode === 'darkness' ? effectiveAlpha : rawA * effectiveAlpha;

        const idx = (py * dest.width + px) * 4;
        let dr: number;
        let dg: number;
        let db: number;
        let da: number;
        if (destBuf) {
          dr = destBuf[idx] ?? 0;
          dg = destBuf[idx + 1] ?? 0;
          db = destBuf[idx + 2] ?? 0;
          da = destBuf[idx + 3] ?? 0;
        } else {
          da = (dst[idx + 3] ?? 0) / 255;
          dr = ((dst[idx] ?? 0) / 255) * da;
          dg = ((dst[idx + 1] ?? 0) / 255) * da;
          db = ((dst[idx + 2] ?? 0) / 255) * da;
        }
        const [or, og, ob, oa] = blendPremultipliedPixel2D([sr, sg, sb, sa], [dr, dg, db, da], op.mode);
        if (destBuf) {
          destBuf[idx] = or;
          destBuf[idx + 1] = og;
          destBuf[idx + 2] = ob;
          destBuf[idx + 3] = oa;
        }
        writePremultipliedPreviewPixel(dst, idx, or, og, ob, oa);
      }
    }

    dest.ctx.putImageData(dstData, 0, 0);
    return true;
  }

  /**
   * Draws a sprite whose texture is an offscreen RenderTarget2D with an active premultipliedBuffer.
   */
  private drawPremultipliedSprite(
    dest: CanvasBlendSurface,
    sourceRt: PhysicalCanvasTarget,
    cmd: SpriteRenderCommand2D,
    view: Matrix2D | undefined,
    viewport: DrawViewport,
  ): boolean {
    const srcBuf = sourceRt.premultipliedBuffer;
    if (!srcBuf || dest.width <= 0 || dest.height <= 0 || !hasPixelReadWrite(dest.ctx)) {
      return false;
    }
    if (cmd.width <= 0 || cmd.height <= 0) return true;
    if (cmd.frame && (cmd.frame.width <= 0 || cmd.frame.height <= 0)) return true;

    const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
    const baseMatrix =
      cmd.matrix ?? composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
    const finalMatrix = view ? multiply(view, baseMatrix) : baseMatrix;
    const flipX = cmd.flipX ? -1 : 1;
    const flipY = cmd.flipY ? -1 : 1;
    const cullX = -cmd.anchorX * cmd.width * flipX;
    const cullY = -cmd.anchorY * cmd.height * flipY;
    if (!isRectVisible(finalMatrix, cullX, cullY, cmd.width * flipX, cmd.height * flipY, viewport)) {
      return true;
    }

    const rawOpacity = cmd.opacity;
    const opacity = Number.isNaN(rawOpacity) ? 1 : Math.max(0, Math.min(1, rawOpacity));
    const tint = cmd.tint ? this.getParsedTint(cmd.tint) : undefined;
    const effectiveAlpha = tint ? opacity * tint.a : opacity;
    if (effectiveAlpha <= 0) return true;

    const scaleX = dest.width / dest.logicalWidth;
    const scaleY = dest.height / dest.logicalHeight;
    const m0 = finalMatrix[0] * flipX * scaleX;
    const m1 = finalMatrix[1] * flipX * scaleY;
    const m2 = finalMatrix[2] * flipY * scaleX;
    const m3 = finalMatrix[3] * flipY * scaleY;
    const m4 = finalMatrix[4] * scaleX;
    const m5 = finalMatrix[5] * scaleY;
    const det = m0 * m3 - m1 * m2;
    if (Math.abs(det) < 1e-8) return true;
    const invDet = 1 / det;

    const lx0 = -cmd.anchorX * cmd.width;
    const ly0 = -cmd.anchorY * cmd.height;
    const lx1 = lx0 + cmd.width;
    const ly1 = ly0 + cmd.height;
    const c0x = m0 * lx0 + m2 * ly0 + m4;
    const c0y = m1 * lx0 + m3 * ly0 + m5;
    const c1x = m0 * lx1 + m2 * ly0 + m4;
    const c1y = m1 * lx1 + m3 * ly0 + m5;
    const c2x = m0 * lx0 + m2 * ly1 + m4;
    const c2y = m1 * lx0 + m3 * ly1 + m5;
    const c3x = m0 * lx1 + m2 * ly1 + m4;
    const c3y = m1 * lx1 + m3 * ly1 + m5;

    const minX = Math.max(0, Math.floor(Math.min(c0x, c1x, c2x, c3x)));
    const maxX = Math.min(dest.width, Math.ceil(Math.max(c0x, c1x, c2x, c3x)));
    const minY = Math.max(0, Math.floor(Math.min(c0y, c1y, c2y, c3y)));
    const maxY = Math.min(dest.height, Math.ceil(Math.max(c0y, c1y, c2y, c3y)));
    if (minX >= maxX || minY >= maxY) return true;

    const dstData = dest.ctx.getImageData(0, 0, dest.width, dest.height);
    const dst = dstData.data;
    const trackDestBuf = !dest.opaque || dest.getPremultipliedBuffer() !== undefined;
    const destBuf = trackDestBuf ? ensurePremultipliedBuffer(dest, dstData) : undefined;

    const srcX = cmd.frame ? cmd.frame.x : 0;
    const srcY = cmd.frame ? cmd.frame.y : 0;
    const srcW = cmd.frame ? cmd.frame.width : sourceRt.width;
    const srcH = cmd.frame ? cmd.frame.height : sourceRt.height;
    const linear = (cmd.texture as RenderTarget2D).filter !== 'nearest';
    const tintRgba: ParsedColor2D = tint
      ? [tint.rgba[0], tint.rgba[1], tint.rgba[2], effectiveAlpha]
      : [1, 1, 1, effectiveAlpha];

    for (let py = minY; py < maxY; py++) {
      const dy = py + 0.5 - m5;
      for (let px = minX; px < maxX; px++) {
        const dx = px + 0.5 - m4;
        const lx = (m3 * dx - m2 * dy) * invDet;
        const ly = (-m1 * dx + m0 * dy) * invDet;
        const u = (lx - lx0) / cmd.width;
        const v = (ly - ly0) / cmd.height;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;

        const [rawR, rawG, rawB, rawA] = samplePremultipliedBuffer(
          srcBuf,
          sourceRt.width,
          sourceRt.height,
          srcX + u * srcW,
          srcY + v * srcH,
          linear,
        );
        const evaluated = evaluateSpriteMaterialPixel2D(
          rawR,
          rawG,
          rawB,
          rawA,
          tintRgba,
          material,
          1,
        );

        const idx = (py * dest.width + px) * 4;
        let dr: number;
        let dg: number;
        let db: number;
        let da: number;
        if (destBuf) {
          dr = destBuf[idx] ?? 0;
          dg = destBuf[idx + 1] ?? 0;
          db = destBuf[idx + 2] ?? 0;
          da = destBuf[idx + 3] ?? 0;
        } else {
          da = (dst[idx + 3] ?? 0) / 255;
          dr = ((dst[idx] ?? 0) / 255) * da;
          dg = ((dst[idx + 1] ?? 0) / 255) * da;
          db = ((dst[idx + 2] ?? 0) / 255) * da;
        }
        const [or, og, ob, oa] = blendPremultipliedPixel2D(
          evaluated,
          [dr, dg, db, da],
          material.blend,
        );
        if (destBuf) {
          destBuf[idx] = or;
          destBuf[idx + 1] = og;
          destBuf[idx + 2] = ob;
          destBuf[idx + 3] = oa;
        }
        writePremultipliedPreviewPixel(dst, idx, or, og, ob, oa);
      }
    }

    dest.ctx.putImageData(dstData, 0, 0);
    return true;
  }

  private renderCommandList(
    ctx: CanvasContext2D,
    list: RenderList2D,
    camera: Camera2D | undefined,
    viewport: DrawViewport,
    activeTarget: RenderTarget2D | 'screen',
    physicalTarget: PhysicalCanvasTarget | undefined,
  ): void {
    const view = camera?.matrix;
    const commands = list.commands;

    const drawSingleCommand = (
      drawCtx: CanvasContext2D,
      cmd: RenderCommand2D,
      compositeOverride?: GlobalCompositeOperation,
    ) => {
      if (cmd.kind === 'rect') {
        const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
        const hasLocalTrs =
          cmd.rotation !== undefined ||
          (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
          (cmd.scaleY !== undefined && cmd.scaleY !== 1);
        let matrix: Matrix2D | undefined = cmd.matrix;
        if (!matrix && (view || hasLocalTrs)) {
          matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
        }
        const finalMatrix = matrix ? (view ? multiply(view, matrix) : matrix) : undefined;
        const x = (finalMatrix ? 0 : cmd.x) - cmd.anchorX * cmd.width;
        const y = (finalMatrix ? 0 : cmd.y) - cmd.anchorY * cmd.height;

        if (
          Number.isFinite(cmd.width) &&
          Number.isFinite(cmd.height) &&
          cmd.width > 0 &&
          cmd.height > 0
        ) {
          if (finalMatrix) {
            if (!isRectVisible(finalMatrix, x, y, cmd.width, cmd.height, viewport)) return;
          } else if (!isAabbVisible(x, y, x + cmd.width, y + cmd.height, viewport)) {
            return;
          }
        }

        const prevAlpha = drawCtx.globalAlpha;
        const prevComposite = drawCtx.globalCompositeOperation;
        let stateModified = false;
        if (finalMatrix) {
          drawCtx.save();
          drawCtx.transform(...finalMatrix);
        }
        try {
          const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
          if (alpha !== 1 || material.blend !== 'normal' || compositeOverride !== undefined) {
            drawCtx.globalAlpha = alpha;
            drawCtx.globalCompositeOperation =
              compositeOverride ??
              (material.blend === 'additive'
                ? resolveBlendState2D('additive').canvasComposite
                : prevComposite);
            stateModified = true;
          }
          if (!material.isDefault) {
            const parsed = parseColor2D(cmd.color);
            const [pr, pg, pb, oa] = evaluateSpriteMaterialPixel2D(
              parsed[0] * parsed[3],
              parsed[1] * parsed[3],
              parsed[2] * parsed[3],
              parsed[3],
              [1, 1, 1, 1],
              material,
              1,
            );
            drawCtx.fillStyle =
              oa <= 1e-5
                ? 'rgba(0, 0, 0, 0)'
                : rgbaToCssColor([pr / oa, pg / oa, pb / oa, oa]);
          } else {
            drawCtx.fillStyle = cmd.color;
          }
          drawCtx.fillRect(x, y, cmd.width, cmd.height);
        } finally {
          if (stateModified) {
            drawCtx.globalAlpha = prevAlpha;
            drawCtx.globalCompositeOperation = prevComposite;
          }
          if (finalMatrix) drawCtx.restore();
        }
        return;
      }

      if (cmd.kind === 'circle') {
        const radius = cmd.radius;
        if (!Number.isFinite(radius) || radius <= 0) return;
        const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
        const diameter = radius * 2;
        const hasLocalTrs =
          cmd.rotation !== undefined ||
          (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
          (cmd.scaleY !== undefined && cmd.scaleY !== 1);
        let matrix: Matrix2D | undefined = cmd.matrix;
        if (!matrix && (view || hasLocalTrs)) {
          matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
        }
        const finalMatrix = matrix ? (view ? multiply(view, matrix) : matrix) : undefined;
        const cx = finalMatrix ? 0 : cmd.x;
        const cy = finalMatrix ? 0 : cmd.y;

        if (finalMatrix) {
          if (!isRectVisible(finalMatrix, -radius, -radius, diameter, diameter, viewport)) return;
        } else if (!isAabbVisible(cx - radius, cy - radius, cx + radius, cy + radius, viewport)) {
          return;
        }

        const prevAlpha = drawCtx.globalAlpha;
        const prevComposite = drawCtx.globalCompositeOperation;
        let stateModified = false;
        if (finalMatrix) {
          drawCtx.save();
          drawCtx.transform(...finalMatrix);
        }
        try {
          const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
          if (alpha !== 1 || material.blend !== 'normal' || compositeOverride !== undefined) {
            drawCtx.globalAlpha = alpha;
            drawCtx.globalCompositeOperation =
              compositeOverride ??
              (material.blend === 'additive'
                ? resolveBlendState2D('additive').canvasComposite
                : prevComposite);
            stateModified = true;
          }
          if (!material.isDefault) {
            const parsed = parseColor2D(cmd.color);
            const [pr, pg, pb, oa] = evaluateSpriteMaterialPixel2D(
              parsed[0] * parsed[3],
              parsed[1] * parsed[3],
              parsed[2] * parsed[3],
              parsed[3],
              [1, 1, 1, 1],
              material,
              1,
            );
            drawCtx.fillStyle =
              oa <= 1e-5
                ? 'rgba(0, 0, 0, 0)'
                : rgbaToCssColor([pr / oa, pg / oa, pb / oa, oa]);
          } else {
            drawCtx.fillStyle = cmd.color;
          }
          drawCtx.beginPath();
          drawCtx.arc(cx, cy, radius, 0, Math.PI * 2);
          drawCtx.fill();
        } finally {
          if (stateModified) {
            drawCtx.globalAlpha = prevAlpha;
            drawCtx.globalCompositeOperation = prevComposite;
          }
          if (finalMatrix) drawCtx.restore();
        }
        return;
      }

      if (cmd.kind === 'line') {
        if (!Number.isFinite(cmd.width) || cmd.width <= 0) return;
        const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
        if (alpha <= 0) return;
        const prevAlpha = drawCtx.globalAlpha;
        const prevComposite = drawCtx.globalCompositeOperation;
        if (view) {
          drawCtx.save();
          drawCtx.transform(...view);
        }
        try {
          drawCtx.globalAlpha = alpha;
          drawCtx.globalCompositeOperation =
            compositeOverride ??
            (cmd.blendMode === 'additive'
              ? resolveBlendState2D('additive').canvasComposite
              : prevComposite);
          drawCtx.strokeStyle = cmd.color;
          drawCtx.lineWidth = cmd.width;
          drawCtx.lineCap = cmd.cap;
          drawCtx.beginPath();
          drawCtx.moveTo(cmd.x1, cmd.y1);
          drawCtx.lineTo(cmd.x2, cmd.y2);
          drawCtx.stroke();
        } finally {
          drawCtx.globalAlpha = prevAlpha;
          drawCtx.globalCompositeOperation = prevComposite;
          if (view) drawCtx.restore();
        }
        return;
      }

      if (cmd.kind === 'ribbon') {
        const segments = buildQuadRibbonSegments(cmd);
        if (segments.length === 0) return;
        const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
        const prevAlpha = drawCtx.globalAlpha;
        const prevComposite = drawCtx.globalCompositeOperation;
        if (view) {
          drawCtx.save();
          drawCtx.transform(...view);
        }
        try {
          drawCtx.globalAlpha = 1;
          drawCtx.globalCompositeOperation =
            compositeOverride ??
            (material.blend === 'additive'
              ? resolveBlendState2D('additive').canvasComposite
              : prevComposite);
          for (let s = 0; s < segments.length; s++) {
            const seg = segments[s]!;
            if (!material.isDefault) {
              const [r, g, b, a] = seg.midColor;
              const [pr, pg, pb, oa] = evaluateSpriteMaterialPixel2D(
                r * a,
                g * a,
                b * a,
                a,
                [1, 1, 1, 1],
                material,
                1,
              );
              drawCtx.fillStyle =
                oa <= 1e-5
                  ? 'rgba(0, 0, 0, 0)'
                  : rgbaToCssColor([pr / oa, pg / oa, pb / oa, oa]);
            } else {
              drawCtx.fillStyle = rgbaToCssColor(seg.midColor);
            }
            drawCtx.beginPath();
            drawCtx.moveTo(seg.p0.x, seg.p0.y);
            drawCtx.lineTo(seg.p1.x, seg.p1.y);
            drawCtx.lineTo(seg.p3.x, seg.p3.y);
            drawCtx.lineTo(seg.p2.x, seg.p2.y);
            drawCtx.closePath();
            drawCtx.fill();
          }
        } finally {
          drawCtx.globalAlpha = prevAlpha;
          drawCtx.globalCompositeOperation = prevComposite;
          if (view) drawCtx.restore();
        }
        return;
      }

      // Sprite command
      if (cmd.width <= 0 || cmd.height <= 0) return;
      if (cmd.frame && (cmd.frame.width <= 0 || cmd.frame.height <= 0)) return;
      const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
      const baseMatrix =
        cmd.matrix ?? composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
      const finalMatrix = view ? multiply(view, baseMatrix) : baseMatrix;
      const flipX = cmd.flipX ? -1 : 1;
      const flipY = cmd.flipY ? -1 : 1;
      const cullX = -cmd.anchorX * cmd.width * flipX;
      const cullY = -cmd.anchorY * cmd.height * flipY;
      if (!isRectVisible(finalMatrix, cullX, cullY, cmd.width * flipX, cmd.height * flipY, viewport)) {
        return;
      }

      const rawOpacity = cmd.opacity;
      const opacity = Number.isNaN(rawOpacity) ? 1 : Math.max(0, Math.min(1, rawOpacity));
      const tint = cmd.tint ? this.getParsedTint(cmd.tint) : undefined;
      const effectiveAlpha = tint ? opacity * tint.a : opacity;
      if (effectiveAlpha <= 0) return;

      const prevAlpha = drawCtx.globalAlpha;
      const prevComposite = drawCtx.globalCompositeOperation;
      const prevSmoothing = drawCtx.imageSmoothingEnabled;
      let stateModified = false;
      let smoothingModified = false;

      drawCtx.save();
      drawCtx.transform(...finalMatrix);
      try {
        const resolved = this.resolveCanvasTexture(cmd.texture, activeTarget);
        if (resolved.setSmoothing) {
          drawCtx.imageSmoothingEnabled = resolved.smoothing;
          smoothingModified = true;
        }
        const drawSource = resolved.source;

        drawCtx.globalAlpha = effectiveAlpha;
        drawCtx.globalCompositeOperation =
          compositeOverride ??
          (material.blend === 'additive'
            ? resolveBlendState2D('additive').canvasComposite
            : prevComposite);
        stateModified = true;
        drawCtx.scale(flipX, flipY);
        const x = -cmd.anchorX * cmd.width;
        const y = -cmd.anchorY * cmd.height;

        const needsMaterialPass = !material.isDefault;
        const needsTintPass = tint !== undefined && !tint.isWhiteRgb;

        if (needsMaterialPass || needsTintPass) {
          const rawW = cmd.frame
            ? cmd.frame.width
            : resolved.width || getImageDimension(drawSource, 'width', cmd.width);
          const rawH = cmd.frame
            ? cmd.frame.height
            : resolved.height || getImageDimension(drawSource, 'height', cmd.height);
          const tintW = Math.max(1, Math.ceil(rawW));
          const tintH = Math.max(1, Math.ceil(rawH));
          const scratch = this.getTintScratch(tintW, tintH);
          if (scratch) {
            const { canvas: scratchCanvas, ctx: sctx } = scratch;
            sctx.globalCompositeOperation = 'source-over';
            sctx.globalAlpha = 1;
            sctx.clearRect(0, 0, tintW, tintH);
            if (cmd.frame) {
              sctx.drawImage(
                drawSource,
                cmd.frame.x,
                cmd.frame.y,
                cmd.frame.width,
                cmd.frame.height,
                0,
                0,
                tintW,
                tintH,
              );
            } else {
              sctx.drawImage(drawSource, 0, 0, tintW, tintH);
            }

            if (needsMaterialPass) {
              this.applyMaterialToScratch(
                scratch,
                tintW,
                tintH,
                tint ? tint.rgba : [1, 1, 1, 1],
                material,
              );
            } else if (tint) {
              // 离屏乘色再按原图 alpha 裁切，保证图集裁切与相邻未染色精灵互不干扰。
              sctx.globalCompositeOperation = 'multiply';
              sctx.fillStyle = tint.cssRgb;
              sctx.fillRect(0, 0, tintW, tintH);
              sctx.globalCompositeOperation = 'destination-in';
              if (cmd.frame) {
                sctx.drawImage(
                  drawSource,
                  cmd.frame.x,
                  cmd.frame.y,
                  cmd.frame.width,
                  cmd.frame.height,
                  0,
                  0,
                  tintW,
                  tintH,
                );
              } else {
                sctx.drawImage(drawSource, 0, 0, tintW, tintH);
              }
              sctx.globalCompositeOperation = 'source-over';
            }

            drawCtx.drawImage(scratchCanvas, 0, 0, tintW, tintH, x, y, cmd.width, cmd.height);
            return;
          }
        }

        if (cmd.frame) {
          drawCtx.drawImage(
            drawSource,
            cmd.frame.x,
            cmd.frame.y,
            cmd.frame.width,
            cmd.frame.height,
            x,
            y,
            cmd.width,
            cmd.height,
          );
        } else {
          drawCtx.drawImage(drawSource, x, y, cmd.width, cmd.height);
        }
      } finally {
        if (smoothingModified) drawCtx.imageSmoothingEnabled = prevSmoothing;
        if (stateModified) {
          drawCtx.globalAlpha = prevAlpha;
          drawCtx.globalCompositeOperation = prevComposite;
        }
        drawCtx.restore();
      }
    };

    const blendSurface = this.getBlendSurface(ctx, viewport.width, viewport.height, physicalTarget);

    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i]!;
      if (cmd.kind === 'sprite' && isRenderTarget2D(cmd.texture)) {
        if (cmd.texture === activeTarget) {
          throw new Error(
            'Cannot sample RenderTarget2D while it is bound as the active render target',
          );
        }
        const sourceRt = this.ensureRenderTarget(cmd.texture);
        if (
          sourceRt.premultipliedBuffer &&
          blendSurface &&
          hasPixelReadWrite(blendSurface.ctx) &&
          this.drawPremultipliedSprite(blendSurface, sourceRt, cmd, view, viewport)
        ) {
          continue;
        }
      }
      const cmdBlend: BlendMode2D =
        ('material' in cmd && cmd.material?.blend) || cmd.blendMode;
      if (
        blendSurface &&
        hasPixelReadWrite(blendSurface.ctx) &&
        (blendSurface.getPremultipliedBuffer() !== undefined ||
          (!blendSurface.opaque && cmdBlend === 'additive'))
      ) {
        const handled = this.drawWithPreservedTargetAlpha(blendSurface, cmdBlend, (overlayCtx) => {
          drawSingleCommand(overlayCtx, cmd, 'source-over');
        });
        if (handled) continue;
      }
      drawSingleCommand(ctx, cmd);
    }
  }

  private executeComposite(
    destCtx: CanvasContext2D,
    destLogicalW: number,
    destLogicalH: number,
    destPhysical: PhysicalCanvasTarget | undefined,
    op: CompositeOperation2D,
  ): void {
    const sourceRt = this.ensureRenderTarget(op.source);
    if (op.loadOp === 'clear' && op.clearRgba) {
      if (typeof destCtx.clearRect === 'function') {
        destCtx.clearRect(0, 0, destLogicalW, destLogicalH);
      }
      if (op.clearRgba[3] > 0) {
        destCtx.fillStyle = op.clearColor ?? rgbaToCssColor(op.clearRgba);
        destCtx.fillRect(0, 0, destLogicalW, destLogicalH);
      }
      if (destPhysical) {
        destPhysical.opaque = op.clearRgba[3] >= 1;
        destPhysical.premultipliedBuffer = undefined;
      } else {
        this.screenOpaque = op.clearRgba[3] >= 1;
        this.screenPremultipliedBuffer = undefined;
      }
    }

    const tint = op.tint ? this.getParsedTint(op.tint) : undefined;
    const effectiveAlpha = tint ? op.opacity * tint.a : op.opacity;
    if (effectiveAlpha <= 0) return;

    const drawX = op.x ?? 0;
    const drawY = op.y ?? 0;
    const drawW = op.width ?? destLogicalW;
    const drawH = op.height ?? destLogicalH;

    const blendSurface = this.getBlendSurface(destCtx, destLogicalW, destLogicalH, destPhysical);
    if (
      sourceRt.premultipliedBuffer &&
      blendSurface &&
      hasPixelReadWrite(blendSurface.ctx) &&
      this.compositePremultipliedSource(
        blendSurface,
        sourceRt,
        op,
        tint,
        effectiveAlpha,
        drawX,
        drawY,
        drawW,
        drawH,
      )
    ) {
      return;
    }

    let drawSource: CanvasImageSource = sourceRt.canvas as CanvasImageSource;
    const needsDarknessBase = op.mode === 'darkness' && (!sourceRt.opaque || (tint !== undefined && !tint.isWhiteRgb));
    const needsTint = tint !== undefined && !tint.isWhiteRgb;

    if (needsDarknessBase || needsTint) {
      const scratch = this.getCompositeScratch(sourceRt.width, sourceRt.height);
      if (scratch) {
        const sctx = scratch.ctx;
        if (typeof sctx.setTransform === 'function') sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.globalCompositeOperation = 'source-over';
        sctx.globalAlpha = 1;
        sctx.clearRect(0, 0, sourceRt.width, sourceRt.height);
        if (op.mode === 'darkness') {
          // 在不透明黑底上绘制预乘光图，使未照亮透明区域在 multiply 时输出 0（暗）。
          sctx.fillStyle = '#000000';
          sctx.fillRect(0, 0, sourceRt.width, sourceRt.height);
        }
        sctx.drawImage(sourceRt.canvas as CanvasImageSource, 0, 0, sourceRt.width, sourceRt.height);
        if (tint && !tint.isWhiteRgb) {
          sctx.globalCompositeOperation = 'multiply';
          sctx.fillStyle = tint.cssRgb;
          sctx.fillRect(0, 0, sourceRt.width, sourceRt.height);
          if (op.mode !== 'darkness') {
            sctx.globalCompositeOperation = 'destination-in';
            sctx.drawImage(
              sourceRt.canvas as CanvasImageSource,
              0,
              0,
              sourceRt.width,
              sourceRt.height,
            );
          }
          sctx.globalCompositeOperation = 'source-over';
        }
        drawSource = scratch.canvas as CanvasImageSource;
      }
    }

    if (
      blendSurface &&
      hasPixelReadWrite(blendSurface.ctx) &&
      (blendSurface.getPremultipliedBuffer() !== undefined ||
        (!blendSurface.opaque &&
          (op.mode === 'additive' || op.mode === 'multiply' || op.mode === 'darkness')))
    ) {
      const handled = this.drawWithPreservedTargetAlpha(blendSurface, op.mode, (overlayCtx) => {
        overlayCtx.imageSmoothingEnabled = op.source.filter !== 'nearest';
        overlayCtx.globalAlpha = effectiveAlpha;
        overlayCtx.globalCompositeOperation = 'source-over';
        overlayCtx.drawImage(
          drawSource,
          0,
          0,
          sourceRt.width,
          sourceRt.height,
          drawX,
          drawY,
          drawW,
          drawH,
        );
      });
      if (handled) return;
    }

    const prevAlpha = destCtx.globalAlpha;
    const prevComposite = destCtx.globalCompositeOperation;
    const prevSmoothing = destCtx.imageSmoothingEnabled;
    try {
      destCtx.imageSmoothingEnabled = op.source.filter !== 'nearest';
      destCtx.globalAlpha = effectiveAlpha;
      destCtx.globalCompositeOperation =
        op.mode === 'additive'
          ? 'lighter'
          : op.mode === 'multiply' || op.mode === 'darkness'
            ? 'multiply'
            : 'source-over';
      destCtx.drawImage(
        drawSource,
        0,
        0,
        sourceRt.width,
        sourceRt.height,
        drawX,
        drawY,
        drawW,
        drawH,
      );
    } finally {
      destCtx.imageSmoothingEnabled = prevSmoothing;
      destCtx.globalAlpha = prevAlpha;
      destCtx.globalCompositeOperation = prevComposite;
    }
  }

  renderFrame(draw: (frame: Frame2D) => void): void {
    if (this.inFrame) {
      throw new Error('Cannot nest renderFrame() calls');
    }
    if (this.disposed) return;
    this.inFrame = true;
    try {
      const operations = recordFrame2D((target) => this.isTargetValid(target), draw);
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i]!;
        if (op.kind === 'pass') {
          const { pass } = op;
          if (pass.target === 'screen') {
            if (pass.loadOp === 'clear' && pass.clearRgba) {
              if (typeof this.context.clearRect === 'function') {
                this.context.clearRect(0, 0, this.width, this.height);
              }
              if (pass.clearRgba[3] > 0) {
                this.context.fillStyle = pass.clearColor ?? rgbaToCssColor(pass.clearRgba);
                this.context.fillRect(0, 0, this.width, this.height);
              }
              this.screenOpaque = pass.clearRgba[3] >= 1;
              this.screenPremultipliedBuffer = undefined;
            }
            this.renderCommandList(
              this.context,
              pass.list,
              pass.camera,
              { width: this.width, height: this.height },
              'screen',
              undefined,
            );
          } else {
            const rt = this.ensureRenderTarget(pass.target);
            if (typeof rt.ctx.setTransform === 'function') {
              rt.ctx.setTransform(
                rt.width / rt.logicalWidth,
                0,
                0,
                rt.height / rt.logicalHeight,
                0,
                0,
              );
            }
            if (pass.loadOp === 'clear' && pass.clearRgba) {
              rt.ctx.clearRect(0, 0, rt.logicalWidth, rt.logicalHeight);
              if (pass.clearRgba[3] > 0) {
                rt.ctx.fillStyle = pass.clearColor ?? rgbaToCssColor(pass.clearRgba);
                rt.ctx.fillRect(0, 0, rt.logicalWidth, rt.logicalHeight);
              }
              rt.opaque = pass.clearRgba[3] >= 1;
              rt.premultipliedBuffer = undefined;
            }
            this.renderCommandList(
              rt.ctx,
              pass.list,
              pass.camera,
              { width: rt.logicalWidth, height: rt.logicalHeight },
              pass.target,
              rt,
            );
            rt.valid = true;
          }
        } else {
          if (op.target === 'screen') {
            this.executeComposite(this.context, this.width, this.height, undefined, op);
          } else {
            const rt = this.ensureRenderTarget(op.target);
            if (typeof rt.ctx.setTransform === 'function') {
              rt.ctx.setTransform(
                rt.width / rt.logicalWidth,
                0,
                0,
                rt.height / rt.logicalHeight,
                0,
                0,
              );
            }
            this.executeComposite(rt.ctx, rt.logicalWidth, rt.logicalHeight, rt, op);
            rt.valid = true;
          }
        }
      }
    } finally {
      this.inFrame = false;
    }
  }

  drawList(list: RenderList2D, camera?: Camera2D): void {
    if (this.disposed) return;
    this.renderCommandList(
      this.context,
      list,
      camera,
      { width: this.width, height: this.height },
      'screen',
      undefined,
    );
  }

  drawWorld(world: World, camera?: Camera2D): void {
    if (this.disposed) return;
    this.scratchList.clear();
    this.scratchList.appendWorld(world, { cache: this.frameCache });
    try {
      this.renderCommandList(
        this.context,
        this.scratchList,
        camera,
        { width: this.width, height: this.height },
        'screen',
        undefined,
      );
    } finally {
      this.scratchList.clear();
    }
  }
}
