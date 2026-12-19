import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point, Stroke } from './components.js';
import { TransformFrameCache, type Camera2D } from './features.js';
import { visitWorldDrawItems } from './draw-world.js';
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
interface ParsedTint {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly isWhiteRgb: boolean;
  readonly cssRgb: string;
}

interface TintScratch {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

function parseRgbChannel(token: string): number | undefined {
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(%)?$/.exec(token.trim());
  if (!match) return undefined;
  const value = Number(match[1] ? token.trim().slice(0, -1) : token.trim());
  if (!Number.isFinite(value)) return undefined;
  if (match[1]) {
    return Math.round(Math.max(0, Math.min(100, value)) * 2.55);
  }
  return Math.round(Math.max(0, Math.min(255, value)));
}

function parseAlphaChannel(token: string): number | undefined {
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(%)?$/.exec(token.trim());
  if (!match) return undefined;
  const value = Number(match[1] ? token.trim().slice(0, -1) : token.trim());
  if (!Number.isFinite(value)) return undefined;
  return match[1] ? Math.max(0, Math.min(1, value / 100)) : Math.max(0, Math.min(1, value));
}

function makeParsedTint(r: number, g: number, b: number, a: number): ParsedTint {
  return {
    r,
    g,
    b,
    a,
    isWhiteRgb: r === 255 && g === 255 && b === 255,
    cssRgb: `rgb(${r}, ${g}, ${b})`,
  };
}

function parseTintColor(color: string): ParsedTint {
  const trimmed = color.trim();
  const shortHex = /^#([\da-f])([\da-f])([\da-f])([\da-f])?$/i.exec(trimmed);
  if (shortHex) {
    const r = parseInt(shortHex[1]! + shortHex[1]!, 16);
    const g = parseInt(shortHex[2]! + shortHex[2]!, 16);
    const b = parseInt(shortHex[3]! + shortHex[3]!, 16);
    const a = shortHex[4] ? parseInt(shortHex[4] + shortHex[4], 16) / 255 : 1;
    return makeParsedTint(r, g, b, a);
  }

  const longHex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(trimmed);
  if (longHex) {
    const r = parseInt(longHex[1]!, 16);
    const g = parseInt(longHex[2]!, 16);
    const b = parseInt(longHex[3]!, 16);
    const a = longHex[4] ? parseInt(longHex[4], 16) / 255 : 1;
    return makeParsedTint(r, g, b, a);
  }

  const rgbMatch = /^rgba?\((.+)\)$/i.exec(trimmed);
  if (rgbMatch) {
    const body = rgbMatch[1]!.trim();
    let rToken: string | undefined;
    let gToken: string | undefined;
    let bToken: string | undefined;
    let aToken: string | undefined;
    if (body.includes(',')) {
      const parts = body.split(',');
      if (parts.length === 3 || parts.length === 4) {
        [rToken, gToken, bToken, aToken] = parts;
      }
    } else {
      const slashParts = body.split('/');
      if (slashParts.length === 1 || slashParts.length === 2) {
        const rgbParts = slashParts[0]!.trim().split(/\s+/);
        if (rgbParts.length === 3) {
          [rToken, gToken, bToken] = rgbParts;
          aToken = slashParts[1];
        }
      }
    }
    if (rToken !== undefined && gToken !== undefined && bToken !== undefined) {
      const r = parseRgbChannel(rToken);
      const g = parseRgbChannel(gToken);
      const b = parseRgbChannel(bToken);
      const a = aToken !== undefined ? parseAlphaChannel(aToken) : 1;
      if (r !== undefined && g !== undefined && b !== undefined && a !== undefined) {
        return makeParsedTint(r, g, b, a);
      }
    }
  }

  throw new Error(
    `Invalid Canvas 2D tint color '${color}'; expected #RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(), or rgba()`,
  );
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

function isUsableScratchContext(
  ctx: unknown,
): ctx is CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  if (!ctx || typeof ctx !== 'object') return false;
  const candidate = ctx as Record<string, unknown>;
  return (
    typeof candidate.clearRect === 'function' &&
    typeof candidate.drawImage === 'function' &&
    typeof candidate.fillRect === 'function'
  );
}

export class Canvas2D {
  readonly context: CanvasRenderingContext2D;
  private logicalWidth: number;
  private logicalHeight: number;
  private pixelRatio = 1;
  private initialized = false;
  private frameCache = new TransformFrameCache();
  private tintCache = new Map<string, ParsedTint>();
  private tintScratch: TintScratch | undefined;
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
  ) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    this.context = context;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.resize(width, height, pixelRatio);
  }
  resize(
    width = this.width,
    height = this.height,
    pixelRatio = window.devicePixelRatio || 1,
  ): void {
    if (![width, height, pixelRatio].every((value) => Number.isFinite(value) && value > 0))
      throw new Error('Invalid canvas dimensions');
    const ratio = Math.min(pixelRatio, 2);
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
    if (this.canvas.width !== bufferWidth) this.canvas.width = bufferWidth;
    if (this.canvas.height !== bufferHeight) this.canvas.height = bufferHeight;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.initialized = true;
  }
  toWorldPoint(clientX: number, clientY: number, camera: Camera2D): Point {
    return camera.screenToWorld(this.toPoint(clientX, clientY));
  }
  toPoint(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(this.width, ((clientX - rect.left) * this.width) / rect.width)),
      y: Math.max(0, Math.min(this.height, ((clientY - rect.top) * this.height) / rect.height)),
    };
  }
  clear(color = '#ffffff'): void {
    this.context.fillStyle = color;
    this.context.fillRect(0, 0, this.width, this.height);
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
  private getParsedTint(color: string): ParsedTint {
    const cached = this.tintCache.get(color);
    if (cached) return cached;
    const parsed = parseTintColor(color);
    if (this.tintCache.size >= 256) this.tintCache.clear();
    this.tintCache.set(color, parsed);
    return parsed;
  }
  private getTintScratch(width: number, height: number): TintScratch | undefined {
    if (this.tintScratch) {
      if (this.tintScratch.canvas.width < width) this.tintScratch.canvas.width = width;
      if (this.tintScratch.canvas.height < height) this.tintScratch.canvas.height = height;
      return this.tintScratch;
    }

    const tryDocumentCanvas = (doc: Document | null | undefined): TintScratch | undefined => {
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
    if (created) {
      this.tintScratch = created;
    }
    return created;
  }
  drawWorld(world: World, camera?: Camera2D): void {
    visitWorldDrawItems(
      world,
      this.frameCache,
      camera,
      (item, matrix) => {
        const ctx = this.context;
        if (matrix) {
          ctx.save();
          ctx.transform(...matrix);
        }
        const prevAlpha = ctx.globalAlpha;
        const prevComposite = ctx.globalCompositeOperation;
        let stateModified = false;
        try {
          if ('shape' in item) {
            const { shape, position } = item;
            const x = matrix ? 0 : position.x,
              y = matrix ? 0 : position.y;
            ctx.fillStyle = shape.color;
            if (shape.kind === 'rect') ctx.fillRect(x, y, shape.width, shape.height);
            else {
              ctx.beginPath();
              ctx.arc(x, y, shape.width / 2, 0, Math.PI * 2);
              ctx.fill();
            }
          } else {
            const sprite = item.sprite;
            if (sprite.width <= 0 || sprite.height <= 0) return;
            if (sprite.frame && (sprite.frame.width <= 0 || sprite.frame.height <= 0)) return;
            const rawOpacity = sprite.opacity ?? 1;
            const opacity = Number.isNaN(rawOpacity) ? 1 : Math.max(0, Math.min(1, rawOpacity));
            const tint = sprite.tint ? this.getParsedTint(sprite.tint) : undefined;
            const effectiveAlpha = tint ? opacity * tint.a : opacity;
            if (effectiveAlpha <= 0) return;

            ctx.globalAlpha = effectiveAlpha;
            ctx.globalCompositeOperation =
              sprite.blendMode === 'additive' ? 'lighter' : prevComposite;
            stateModified = true;
            ctx.scale(sprite.flipX ? -1 : 1, sprite.flipY ? -1 : 1);
            const x = -(sprite.anchorX ?? 0) * sprite.width,
              y = -(sprite.anchorY ?? 0) * sprite.height;

            if (tint && !tint.isWhiteRgb) {
              const rawW = sprite.frame
                ? sprite.frame.width
                : getImageDimension(sprite.image, 'width', sprite.width);
              const rawH = sprite.frame
                ? sprite.frame.height
                : getImageDimension(sprite.image, 'height', sprite.height);
              const tintW = Math.max(1, Math.ceil(rawW));
              const tintH = Math.max(1, Math.ceil(rawH));
              const scratch = this.getTintScratch(tintW, tintH);
              if (scratch) {
                const { canvas: scratchCanvas, ctx: sctx } = scratch;
                // 离屏乘色再按原图 alpha 裁切，保证图集裁切与相邻未染色精灵互不干扰
                sctx.globalCompositeOperation = 'source-over';
                sctx.globalAlpha = 1;
                sctx.clearRect(0, 0, tintW, tintH);
                if (sprite.frame) {
                  const frame = sprite.frame;
                  sctx.drawImage(
                    sprite.image,
                    frame.x,
                    frame.y,
                    frame.width,
                    frame.height,
                    0,
                    0,
                    tintW,
                    tintH,
                  );
                } else {
                  sctx.drawImage(sprite.image, 0, 0, tintW, tintH);
                }
                sctx.globalCompositeOperation = 'multiply';
                sctx.fillStyle = tint.cssRgb;
                sctx.fillRect(0, 0, tintW, tintH);
                sctx.globalCompositeOperation = 'destination-in';
                if (sprite.frame) {
                  const frame = sprite.frame;
                  sctx.drawImage(
                    sprite.image,
                    frame.x,
                    frame.y,
                    frame.width,
                    frame.height,
                    0,
                    0,
                    tintW,
                    tintH,
                  );
                } else {
                  sctx.drawImage(sprite.image, 0, 0, tintW, tintH);
                }
                sctx.globalCompositeOperation = 'source-over';
                ctx.drawImage(scratchCanvas, 0, 0, tintW, tintH, x, y, sprite.width, sprite.height);
                return;
              }
            }

            if (sprite.frame) {
              const frame = sprite.frame;
              ctx.drawImage(
                sprite.image,
                frame.x,
                frame.y,
                frame.width,
                frame.height,
                x,
                y,
                sprite.width,
                sprite.height,
              );
            } else ctx.drawImage(sprite.image, x, y, sprite.width, sprite.height);
          }
        } finally {
          if (stateModified) {
            ctx.globalAlpha = prevAlpha;
            ctx.globalCompositeOperation = prevComposite;
          }
          if (matrix) ctx.restore();
        }
      },
      { width: this.width, height: this.height },
    );
  }
}
