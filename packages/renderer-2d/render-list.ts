import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point } from './components.js';
import {
  TransformFrameCache,
  type Camera2D,
  type Matrix2D,
  type Sprite,
  type SpriteFrame,
} from './features.js';
import { parseColor2D, type ParsedColor2D } from './color.js';
import { visitWorldDrawItems, type DrawViewport } from './draw-world.js';
import { layoutBitmapText, type BitmapFont, type BitmapGlyph } from './bitmap-text.js';
import type { PortableTextureSource, TextureView2D } from './texture.js';

export type BlendMode2D = 'normal' | 'additive';
export type CompositeMode2D = 'normal' | 'darkness' | 'multiply' | 'additive';

export type SpriteEffect2D =
  | 'none'
  | 'flash'
  | 'colorize'
  | 'grayscale'
  | 'brightness'
  | 'silhouette';

export type BlendFactor2D =
  | 'zero'
  | 'one'
  | 'src'
  | 'one-minus-src'
  | 'src-alpha'
  | 'one-minus-src-alpha'
  | 'dst'
  | 'one-minus-dst'
  | 'dst-alpha'
  | 'one-minus-dst-alpha';

export interface BlendChannelState2D {
  readonly srcFactor: BlendFactor2D;
  readonly dstFactor: BlendFactor2D;
  readonly operation: 'add';
}

export interface BlendState2D {
  readonly premultipliedAlpha: true;
  readonly color: BlendChannelState2D;
  readonly alpha: BlendChannelState2D;
  readonly canvasComposite: GlobalCompositeOperation;
}

/**
 * Unified premultiplied-alpha blend protocol shared by Canvas2D, WebGL2, and WebGPU (H6).
 * - 'normal': RGB (ONE, ONE_MINUS_SRC_ALPHA), Alpha (ONE, ONE_MINUS_SRC_ALPHA)
 * - 'additive': RGB (ONE, ONE), Alpha (ZERO, ONE) — preserves destination alpha on translucent targets.
 */
export const BLEND_EQUATION_2D: Readonly<Record<BlendMode2D, BlendState2D>> = Object.freeze({
  normal: Object.freeze({
    premultipliedAlpha: true,
    color: Object.freeze({
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    }),
    alpha: Object.freeze({
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    }),
    canvasComposite: 'source-over',
  }),
  additive: Object.freeze({
    premultipliedAlpha: true,
    color: Object.freeze({
      srcFactor: 'one',
      dstFactor: 'one',
      operation: 'add',
    }),
    alpha: Object.freeze({
      srcFactor: 'zero',
      dstFactor: 'one',
      operation: 'add',
    }),
    canvasComposite: 'lighter',
  }),
});

export const COMPOSITE_BLEND_EQUATION_2D: Readonly<Record<CompositeMode2D, BlendState2D>> =
  Object.freeze({
    normal: BLEND_EQUATION_2D.normal,
    additive: BLEND_EQUATION_2D.additive,
    multiply: Object.freeze({
      premultipliedAlpha: true,
      color: Object.freeze({
        srcFactor: 'dst',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      }),
      alpha: Object.freeze({
        srcFactor: 'zero',
        dstFactor: 'one',
        operation: 'add',
      }),
      canvasComposite: 'multiply',
    }),
    darkness: Object.freeze({
      premultipliedAlpha: true,
      color: Object.freeze({
        srcFactor: 'dst',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      }),
      alpha: Object.freeze({
        srcFactor: 'zero',
        dstFactor: 'one',
        operation: 'add',
      }),
      canvasComposite: 'multiply',
    }),
  });

export function resolveBlendState2D(blend: BlendMode2D = 'normal'): BlendState2D {
  if (blend === 'normal') return BLEND_EQUATION_2D.normal;
  if (blend === 'additive') return BLEND_EQUATION_2D.additive;
  throw new RangeError(`Invalid BlendMode2D '${String(blend)}'; expected 'normal' or 'additive'`);
}

export function resolveCompositeBlendState2D(mode: CompositeMode2D): BlendState2D {
  if (mode === 'normal') return COMPOSITE_BLEND_EQUATION_2D.normal;
  if (mode === 'additive') return COMPOSITE_BLEND_EQUATION_2D.additive;
  if (mode === 'multiply') return COMPOSITE_BLEND_EQUATION_2D.multiply;
  if (mode === 'darkness') return COMPOSITE_BLEND_EQUATION_2D.darkness;
  throw new RangeError(
    `Invalid CompositeMode2D '${String(mode)}'; expected 'normal', 'darkness', 'multiply', or 'additive'`,
  );
}

/**
 * Standard built-in sprite material (ADR-05).
 * - 'flash': mixes RGB toward effectColor by clamp(intensity, 0, 1) (default 1)
 * - 'colorize': replaces hue with luma * effectColor where texel.a >= alphaThreshold (default intensity 1)
 * - 'grayscale': mixes RGB toward Rec.601 luminance by clamp(intensity, 0, 1) (default 1)
 * - 'brightness': multiplies RGB by max(intensity, 0) (default 1; e.g. 0.5 darker, 1.5 brighter)
 * - 'silhouette': replaces pixels with texel.a >= alphaThreshold by effectColor and drops pixels below threshold
 */
export interface SpriteMaterial2D {
  readonly effect?: SpriteEffect2D;
  readonly intensity?: number;
  readonly effectColor?: string;
  readonly alphaThreshold?: number;
  readonly colorAdd?: string | readonly [number, number, number];
  readonly blend?: BlendMode2D;
}

export const SPRITE_EFFECT_ID_2D: Readonly<Record<SpriteEffect2D, number>> = Object.freeze({
  none: 0,
  flash: 1,
  colorize: 2,
  grayscale: 3,
  brightness: 4,
  silhouette: 5,
});

/** Internal shader effect code used by WebGL2/WebGPU for darkness lightmap compositing. */
export const DARKNESS_COMPOSITE_EFFECT_ID = 6;

export interface NormalizedSpriteMaterial2D {
  readonly effect: SpriteEffect2D;
  readonly effectId: number;
  readonly intensity: number;
  readonly effectColor: ParsedColor2D;
  readonly alphaThreshold: number;
  readonly colorAdd: readonly [number, number, number];
  readonly hasColorAdd: boolean;
  readonly blend: BlendMode2D;
  readonly isDefault: boolean;
}

const WHITE_RGBA: ParsedColor2D = Object.freeze([1, 1, 1, 1]);
const ZERO_RGB: readonly [number, number, number] = Object.freeze([0, 0, 0]);

export const DEFAULT_SPRITE_MATERIAL_2D: NormalizedSpriteMaterial2D = Object.freeze({
  effect: 'none',
  effectId: 0,
  intensity: 0,
  effectColor: WHITE_RGBA,
  alphaThreshold: 0,
  colorAdd: ZERO_RGB,
  hasColorAdd: false,
  blend: 'normal',
  isDefault: true,
});

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function parseColorAdd(
  colorAdd: string | readonly [number, number, number] | undefined,
): readonly [number, number, number] {
  if (colorAdd === undefined) return ZERO_RGB;
  if (typeof colorAdd === 'string') {
    const [r, g, b, a] = parseColor2D(colorAdd);
    return [clamp01(r * a), clamp01(g * a), clamp01(b * a)];
  }
  if (Array.isArray(colorAdd) && colorAdd.length === 3) {
    const r = colorAdd[0];
    const g = colorAdd[1];
    const b = colorAdd[2];
    if (
      typeof r === 'number' &&
      typeof g === 'number' &&
      typeof b === 'number' &&
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b)
    ) {
      return [clamp01(r), clamp01(g), clamp01(b)];
    }
  }
  throw new TypeError('Invalid SpriteMaterial2D colorAdd; expected CSS color string or [r, g, b]');
}

export function normalizeSpriteMaterial2D(
  material: SpriteMaterial2D | undefined,
  fallbackBlend: BlendMode2D = 'normal',
): NormalizedSpriteMaterial2D {
  if (material === undefined) {
    if (fallbackBlend === 'normal') return DEFAULT_SPRITE_MATERIAL_2D;
    resolveBlendState2D(fallbackBlend);
    return {
      ...DEFAULT_SPRITE_MATERIAL_2D,
      blend: fallbackBlend,
    };
  }
  const effect: SpriteEffect2D = material.effect ?? 'none';
  if (!Object.prototype.hasOwnProperty.call(SPRITE_EFFECT_ID_2D, effect)) {
    throw new RangeError(`Invalid SpriteEffect2D '${String(effect)}'`);
  }
  const effectId = SPRITE_EFFECT_ID_2D[effect];
  const blend = material.blend ?? fallbackBlend;
  resolveBlendState2D(blend);

  const rawIntensity = material.intensity;
  let intensity: number;
  if (rawIntensity === undefined) {
    intensity = effect === 'none' ? 0 : 1;
  } else {
    if (!Number.isFinite(rawIntensity)) {
      throw new RangeError('SpriteMaterial2D intensity must be finite');
    }
    intensity = effect === 'brightness' ? Math.max(0, rawIntensity) : clamp01(rawIntensity);
  }

  const rawThreshold = material.alphaThreshold ?? 0;
  if (!Number.isFinite(rawThreshold)) {
    throw new RangeError('SpriteMaterial2D alphaThreshold must be finite');
  }
  const alphaThreshold = clamp01(rawThreshold);

  const effectColor =
    material.effectColor !== undefined ? parseColor2D(material.effectColor) : WHITE_RGBA;
  const colorAdd = parseColorAdd(material.colorAdd);
  const hasColorAdd = colorAdd[0] > 0 || colorAdd[1] > 0 || colorAdd[2] > 0;
  const isDefault = effectId === 0 && !hasColorAdd;

  return {
    effect,
    effectId,
    intensity,
    effectColor,
    alphaThreshold,
    colorAdd,
    hasColorAdd,
    blend,
    isDefault,
  };
}

/**
 * Exact premultiplied-alpha material evaluation matching the WebGL2 GLSL and WebGPU WGSL shaders.
 * Input texel RGBA is premultiplied in [0, 1]; tint is straight RGB + effective opacity in [0, 1].
 * Returns premultiplied RGBA in [0, 1].
 */
export function evaluateSpriteMaterialPixel2D(
  texelPremulR: number,
  texelPremulG: number,
  texelPremulB: number,
  texelA: number,
  tint: ParsedColor2D,
  material: NormalizedSpriteMaterial2D,
  coverage = 1,
): readonly [number, number, number, number] {
  const [tr, tg, tb, ta] = tint;
  if (material.effectId > 5.5) {
    const a = ta;
    return [clamp01(texelPremulR * tr * a), clamp01(texelPremulG * tg * a), clamp01(texelPremulB * tb * a), clamp01(a)];
  }
  if (material.isDefault) {
    const factor = ta * coverage;
    return [
      clamp01(texelPremulR * tr * factor),
      clamp01(texelPremulG * tg * factor),
      clamp01(texelPremulB * tb * factor),
      clamp01(texelA * factor),
    ];
  }

  let r = texelA > 0.0001 ? (texelPremulR / texelA) * tr : 0;
  let g = texelA > 0.0001 ? (texelPremulG / texelA) * tg : 0;
  let b = texelA > 0.0001 ? (texelPremulB / texelA) * tb : 0;
  let alpha = texelA * ta * coverage;

  const id = material.effectId;
  const [er, eg, eb, ea] = material.effectColor;

  if (id === 1) {
    const k = clamp01(material.intensity);
    r = r + (er - r) * k;
    g = g + (eg - g) * k;
    b = b + (eb - b) * k;
  } else if (id === 2) {
    if (texelA >= material.alphaThreshold) {
      const luma = r * 0.299 + g * 0.587 + b * 0.114;
      const k = clamp01(material.intensity);
      r = r + (luma * er - r) * k;
      g = g + (luma * eg - g) * k;
      b = b + (luma * eb - b) * k;
    }
  } else if (id === 3) {
    const luma = r * 0.299 + g * 0.587 + b * 0.114;
    const k = clamp01(material.intensity);
    r = r + (luma - r) * k;
    g = g + (luma - g) * k;
    b = b + (luma - b) * k;
  } else if (id === 4) {
    const gain = Math.max(0, material.intensity);
    r = clamp01(r * gain);
    g = clamp01(g * gain);
    b = clamp01(b * gain);
  } else if (id === 5) {
    if (texelA < material.alphaThreshold) {
      alpha = 0;
    } else {
      const k = clamp01(material.intensity);
      r = r + (er - r) * k;
      g = g + (eg - g) * k;
      b = b + (eb - b) * k;
      alpha = alpha * (1 + (ea - 1) * k);
    }
  }

  if (material.hasColorAdd) {
    r = clamp01(r + material.colorAdd[0]);
    g = clamp01(g + material.colorAdd[1]);
    b = clamp01(b + material.colorAdd[2]);
  }

  alpha = clamp01(alpha);
  return [clamp01(r * alpha), clamp01(g * alpha), clamp01(b * alpha), alpha];
}

function evalBlendFactor(
  factor: BlendFactor2D,
  srcVal: number,
  dstVal: number,
  srcA: number,
  dstA: number,
): number {
  switch (factor) {
    case 'zero':
      return 0;
    case 'one':
      return 1;
    case 'src':
      return srcVal;
    case 'one-minus-src':
      return 1 - srcVal;
    case 'src-alpha':
      return srcA;
    case 'one-minus-src-alpha':
      return 1 - srcA;
    case 'dst':
      return dstVal;
    case 'one-minus-dst':
      return 1 - dstVal;
    case 'dst-alpha':
      return dstA;
    case 'one-minus-dst-alpha':
      return 1 - dstA;
  }
}

/**
 * Reference premultiplied-alpha blend evaluation using the unified BlendState2D protocol.
 * Both `src` and `dst` are premultiplied RGBA tuples in [0, 1].
 */
export function blendPremultipliedPixel2D(
  src: ParsedColor2D,
  dst: ParsedColor2D,
  blend: BlendMode2D | CompositeMode2D = 'normal',
): readonly [number, number, number, number] {
  const state = resolveCompositeBlendState2D(blend);
  const [sr, sg, sb, sa] = src;
  const [dr, dg, db, da] = dst;
  const cSrcR = evalBlendFactor(state.color.srcFactor, sr, dr, sa, da);
  const cDstR = evalBlendFactor(state.color.dstFactor, sr, dr, sa, da);
  const cSrcG = evalBlendFactor(state.color.srcFactor, sg, dg, sa, da);
  const cDstG = evalBlendFactor(state.color.dstFactor, sg, dg, sa, da);
  const cSrcB = evalBlendFactor(state.color.srcFactor, sb, db, sa, da);
  const cDstB = evalBlendFactor(state.color.dstFactor, sb, db, sa, da);
  const aSrc = evalBlendFactor(state.alpha.srcFactor, sa, da, sa, da);
  const aDst = evalBlendFactor(state.alpha.dstFactor, sa, da, sa, da);
  return [
    clamp01(sr * cSrcR + dr * cDstR),
    clamp01(sg * cSrcG + dg * cDstG),
    clamp01(sb * cSrcB + db * cDstB),
    clamp01(sa * aSrc + da * aDst),
  ];
}

export type RenderTextureInput2D = TextureView2D | PortableTextureSource | CanvasImageSource;

export interface SpriteDraw {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly matrix?: Matrix2D;
  readonly frame?: SpriteFrame;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly flipX?: boolean;
  readonly flipY?: boolean;
  readonly opacity?: number;
  readonly tint?: string;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface RectDraw {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly matrix?: Matrix2D;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly opacity?: number;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface CircleDraw {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly color: string;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly matrix?: Matrix2D;
  readonly opacity?: number;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface LineDraw {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly color: string;
  readonly width?: number;
  readonly cap?: 'butt' | 'round' | 'square';
  readonly opacity?: number;
  readonly blendMode?: BlendMode2D;
  readonly layer?: number;
}

export interface QuadRibbonPoint2D {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly color?: string;
  readonly opacity?: number;
}

export interface QuadRibbonDraw {
  readonly points: readonly QuadRibbonPoint2D[];
  readonly width?: number;
  readonly endWidth?: number;
  readonly color?: string;
  readonly endColor?: string;
  readonly opacity?: number;
  readonly endOpacity?: number;
  readonly texture?: RenderTextureInput2D;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface TrailSample2D {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly frame?: SpriteFrame;
  readonly flipX?: boolean;
  readonly flipY?: boolean;
  readonly opacity?: number;
  readonly tint?: string;
  readonly material?: SpriteMaterial2D;
}

export interface TrailDraw {
  readonly samples: readonly TrailSample2D[];
  readonly width?: number;
  readonly height?: number;
  readonly frame?: SpriteFrame;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly flipX?: boolean;
  readonly flipY?: boolean;
  readonly startOpacity?: number;
  readonly endOpacity?: number;
  readonly tint?: string;
  readonly endTint?: string;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface BitmapGlyphLike extends SpriteFrame {
  readonly xAdvance?: number;
  readonly xOffset?: number;
  readonly yOffset?: number;
}

export interface BitmapFontLike {
  readonly image: RenderTextureInput2D;
  readonly lineHeight: number;
  readonly defaultAdvance: number;
  readonly glyphs: Readonly<Record<string, BitmapGlyphLike>>;
  readonly advances?: Readonly<Record<string, number>>;
  readonly fallbackChar?: string;
}

export interface BitmapTextGlyphDraw {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
}

export interface BitmapTextDraw {
  readonly font?: BitmapFontLike;
  readonly texture?: RenderTextureInput2D;
  readonly text?: string;
  readonly glyphs?: readonly BitmapTextGlyphDraw[];
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
  readonly align?: 'left' | 'center' | 'right';
  readonly tint?: string;
  readonly opacity?: number;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
  readonly letterSpacing?: number;
  readonly lineSpacing?: number;
}

export interface TilemapViewportLike {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TileLayerLike {
  readonly name: string;
  readonly data: ArrayLike<number>;
  readonly layer?: number;
  readonly opacity?: number;
  readonly visible?: boolean;
}

export interface TilesetLike {
  readonly image: RenderTextureInput2D;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly columns: number;
  readonly margin?: number;
  readonly spacing?: number;
  readonly firstGid?: number;
}

export interface TilemapLike {
  readonly width: number;
  readonly height: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tileset: TilesetLike;
  readonly layers: readonly TileLayerLike[];
  readonly originX?: number;
  readonly originY?: number;
  getTileFrame?(gid: number): SpriteFrame | undefined;
}

export interface TileDrawQuad {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
  readonly opacity?: number;
  readonly layer?: number;
}

export interface TilemapDrawCommandLike {
  readonly texture: RenderTextureInput2D;
  readonly layer?: number;
  readonly opacity?: number;
  readonly entries: readonly TileDrawQuad[];
}

export interface TilemapDraw {
  readonly tilemap?: TilemapLike;
  readonly viewport?: TilemapViewportLike;
  readonly layerNames?: readonly string[];
  readonly texture?: RenderTextureInput2D;
  readonly tiles?: readonly TileDrawQuad[];
  readonly commands?: readonly TilemapDrawCommandLike[];
  readonly x?: number;
  readonly y?: number;
  readonly opacity?: number;
  readonly tint?: string;
  readonly blendMode?: BlendMode2D;
  readonly material?: SpriteMaterial2D;
  readonly layer?: number;
}

export interface AppendWorldOptions {
  readonly camera?: Camera2D;
  readonly viewport?: DrawViewport;
  readonly cache?: TransformFrameCache;
  readonly layerOffset?: number;
}

export interface SpriteRenderCommand2D {
  readonly kind: 'sprite';
  readonly layer: number;
  readonly order: number;
  readonly texture: RenderTextureInput2D;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number | undefined;
  readonly scaleX: number | undefined;
  readonly scaleY: number | undefined;
  readonly matrix: Matrix2D | undefined;
  readonly frame: SpriteFrame | undefined;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly flipX: boolean;
  readonly flipY: boolean;
  readonly opacity: number;
  readonly tint: string | undefined;
  readonly blendMode: BlendMode2D;
  readonly material: SpriteMaterial2D | undefined;
  readonly sourceEntity: Entity | undefined;
}

export interface RectRenderCommand2D {
  readonly kind: 'rect';
  readonly layer: number;
  readonly order: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
  readonly rotation: number | undefined;
  readonly scaleX: number | undefined;
  readonly scaleY: number | undefined;
  readonly matrix: Matrix2D | undefined;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly opacity: number;
  readonly blendMode: BlendMode2D;
  readonly material: SpriteMaterial2D | undefined;
  readonly sourceEntity: Entity | undefined;
}

export interface CircleRenderCommand2D {
  readonly kind: 'circle';
  readonly layer: number;
  readonly order: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly color: string;
  readonly rotation: number | undefined;
  readonly scaleX: number | undefined;
  readonly scaleY: number | undefined;
  readonly matrix: Matrix2D | undefined;
  readonly opacity: number;
  readonly blendMode: BlendMode2D;
  readonly material: SpriteMaterial2D | undefined;
  readonly sourceEntity: Entity | undefined;
}

export interface LineRenderCommand2D {
  readonly kind: 'line';
  readonly layer: number;
  readonly order: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly width: number;
  readonly color: string;
  readonly cap: 'butt' | 'round' | 'square';
  readonly opacity: number;
  readonly blendMode: BlendMode2D;
}

export interface RibbonRenderCommand2D {
  readonly kind: 'ribbon';
  readonly layer: number;
  readonly order: number;
  readonly points: readonly QuadRibbonPoint2D[];
  readonly width: number;
  readonly endWidth: number;
  readonly color: string;
  readonly endColor: string | undefined;
  readonly opacity: number;
  readonly endOpacity: number;
  readonly texture: RenderTextureInput2D | undefined;
  readonly blendMode: BlendMode2D;
  readonly material: SpriteMaterial2D | undefined;
}

export type RenderCommand2D =
  | SpriteRenderCommand2D
  | RectRenderCommand2D
  | CircleRenderCommand2D
  | LineRenderCommand2D
  | RibbonRenderCommand2D;

export interface RibbonSegment2D {
  readonly p0: Point;
  readonly p1: Point;
  readonly p2: Point;
  readonly p3: Point;
  readonly u0: number;
  readonly u1: number;
  readonly startColor: ParsedColor2D;
  readonly endColor: ParsedColor2D;
  readonly midColor: ParsedColor2D;
  readonly startCenter: Point;
  readonly endCenter: Point;
  readonly startWidth: number;
  readonly endWidth: number;
}

export function composeLocalMatrix2D(
  x: number,
  y: number,
  rotation = 0,
  scaleX = 1,
  scaleY = 1,
): Matrix2D {
  if (![x, y, rotation, scaleX, scaleY].every(Number.isFinite)) {
    throw new Error('Invalid transform');
  }
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  return [c * scaleX, s * scaleX, -s * scaleY, c * scaleY, x, y];
}

function lerpColor(a: ParsedColor2D, b: ParsedColor2D, t: number): ParsedColor2D {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  ];
}

function rgbaToCss(rgba: ParsedColor2D): string {
  const r = Math.round(clamp01(rgba[0]) * 255);
  const g = Math.round(clamp01(rgba[1]) * 255);
  const b = Math.round(clamp01(rgba[2]) * 255);
  const a = clamp01(rgba[3]);
  return a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Expands a QuadRibbon command into mitered quad segments with per-endpoint width and RGBA fade.
 */
export function buildQuadRibbonSegments(command: RibbonRenderCommand2D): RibbonSegment2D[] {
  const pts = command.points;
  const count = pts.length;
  if (count < 2) return [];

  const baseStartColor = parseColor2D(command.color);
  const baseEndColor =
    command.endColor !== undefined ? parseColor2D(command.endColor) : baseStartColor;

  const left: Point[] = new Array(count);
  const right: Point[] = new Array(count);
  const colors: ParsedColor2D[] = new Array(count);
  const widths: number[] = new Array(count);
  const uCoords: number[] = new Array(count);

  let totalLength = 0;
  const cumulative = new Float64Array(count);
  for (let i = 1; i < count; i++) {
    const dx = pts[i]!.x - pts[i - 1]!.x;
    const dy = pts[i]!.y - pts[i - 1]!.y;
    totalLength += Math.hypot(dx, dy);
    cumulative[i] = totalLength;
  }

  for (let i = 0; i < count; i++) {
    const pt = pts[i]!;
    const t = totalLength > 1e-6 ? cumulative[i]! / totalLength : i / (count - 1);
    uCoords[i] = t;

    const w = Math.max(
      0,
      pt.width ?? command.width + (command.endWidth - command.width) * t,
    );
    widths[i] = w;

    const baseOpacity = pt.opacity ?? command.opacity + (command.endOpacity - command.opacity) * t;
    const rawColor =
      pt.color !== undefined ? parseColor2D(pt.color) : lerpColor(baseStartColor, baseEndColor, t);
    colors[i] = [rawColor[0], rawColor[1], rawColor[2], rawColor[3] * clamp01(baseOpacity)];

    // Compute smooth perpendicular normal from adjacent segments (clamped miter to avoid corner spikes).
    let nx = 0;
    let ny = 0;
    if (i > 0) {
      const dx = pt.x - pts[i - 1]!.x;
      const dy = pt.y - pts[i - 1]!.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        nx += -dy / len;
        ny += dx / len;
      }
    }
    if (i < count - 1) {
      const dx = pts[i + 1]!.x - pt.x;
      const dy = pts[i + 1]!.y - pt.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        nx += -dy / len;
        ny += dx / len;
      }
    }
    const nLen = Math.hypot(nx, ny);
    if (nLen > 1e-6) {
      nx /= nLen;
      ny /= nLen;
    } else {
      nx = 0;
      ny = 1;
    }

    const halfW = w * 0.5;
    left[i] = { x: pt.x - nx * halfW, y: pt.y - ny * halfW };
    right[i] = { x: pt.x + nx * halfW, y: pt.y + ny * halfW };
  }

  const segments: RibbonSegment2D[] = [];
  for (let i = 0; i < count - 1; i++) {
    const c0 = colors[i]!;
    const c1 = colors[i + 1]!;
    if (c0[3] <= 0 && c1[3] <= 0) continue;
    if (widths[i]! <= 0 && widths[i + 1]! <= 0) continue;
    segments.push({
      p0: left[i]!,
      p1: right[i]!,
      p2: left[i + 1]!,
      p3: right[i + 1]!,
      u0: uCoords[i]!,
      u1: uCoords[i + 1]!,
      startColor: c0,
      endColor: c1,
      midColor: lerpColor(c0, c1, 0.5),
      startCenter: { x: pts[i]!.x, y: pts[i]!.y },
      endCenter: { x: pts[i + 1]!.x, y: pts[i + 1]!.y },
      startWidth: widths[i]!,
      endWidth: widths[i + 1]!,
    });
  }
  return segments;
}

function toLayoutBitmapFont(font: BitmapFontLike): BitmapFont {
  return font as unknown as BitmapFont;
}

function computeTilesetFrame(tileset: TilesetLike, gid: number): SpriteFrame | undefined {
  const firstGid = tileset.firstGid ?? 1;
  if (!Number.isFinite(gid) || gid <= 0 || gid < firstGid) return undefined;
  const localId = gid - firstGid;
  const col = localId % tileset.columns;
  const row = Math.floor(localId / tileset.columns);
  const margin = tileset.margin ?? 0;
  const spacing = tileset.spacing ?? 0;
  return {
    x: margin + col * (tileset.tileWidth + spacing),
    y: margin + row * (tileset.tileHeight + spacing),
    width: tileset.tileWidth,
    height: tileset.tileHeight,
  };
}

/**
 * Backend-agnostic intermediate 2D draw list (ADR-02).
 * Supports direct primitive submission, ribbon/trail effects, native tilemap & bitmap text
 * output without ECS entities, and ECS adaptation via appendWorld().
 */
export class RenderList2D {
  private readonly items: RenderCommand2D[] = [];
  private nextOrder = 0;
  private lastLayer = Number.NEGATIVE_INFINITY;
  private dirtySort = false;
  private fallbackCache: TransformFrameCache | undefined;

  get length(): number {
    return this.items.length;
  }

  /** Commands in deterministic layer-ascending, submission-order-stable sequence. */
  get commands(): readonly RenderCommand2D[] {
    if (this.dirtySort) {
      this.items.sort((a, b) => a.layer - b.layer || a.order - b.order);
      this.dirtySort = false;
    }
    return this.items;
  }

  clear(): this {
    this.items.length = 0;
    this.nextOrder = 0;
    this.lastLayer = Number.NEGATIVE_INFINITY;
    this.dirtySort = false;
    return this;
  }

  private pushCommand(command: RenderCommand2D): void {
    if (command.layer < this.lastLayer) {
      this.dirtySort = true;
    } else {
      this.lastLayer = command.layer;
    }
    this.items.push(command);
  }

  sprite(texture: RenderTextureInput2D, options: SpriteDraw): this {
    const layer = options.layer ?? 0;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';
    this.pushCommand({
      kind: 'sprite',
      layer,
      order: this.nextOrder++,
      texture,
      x: options.x,
      y: options.y,
      width: options.width,
      height: options.height,
      rotation: options.rotation,
      scaleX: options.scaleX,
      scaleY: options.scaleY,
      matrix: options.matrix,
      frame: options.frame,
      anchorX: options.anchorX ?? 0,
      anchorY: options.anchorY ?? 0,
      flipX: options.flipX ?? false,
      flipY: options.flipY ?? false,
      opacity: options.opacity ?? 1,
      tint: options.tint,
      blendMode,
      material: options.material,
      sourceEntity: undefined,
    });
    return this;
  }

  rect(options: RectDraw): this {
    const layer = options.layer ?? 0;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';
    this.pushCommand({
      kind: 'rect',
      layer,
      order: this.nextOrder++,
      x: options.x,
      y: options.y,
      width: options.width,
      height: options.height,
      color: options.color,
      rotation: options.rotation,
      scaleX: options.scaleX,
      scaleY: options.scaleY,
      matrix: options.matrix,
      anchorX: options.anchorX ?? 0,
      anchorY: options.anchorY ?? 0,
      opacity: options.opacity ?? 1,
      blendMode,
      material: options.material,
      sourceEntity: undefined,
    });
    return this;
  }

  circle(options: CircleDraw): this {
    const layer = options.layer ?? 0;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';
    this.pushCommand({
      kind: 'circle',
      layer,
      order: this.nextOrder++,
      x: options.x,
      y: options.y,
      radius: options.radius,
      color: options.color,
      rotation: options.rotation,
      scaleX: options.scaleX,
      scaleY: options.scaleY,
      matrix: options.matrix,
      opacity: options.opacity ?? 1,
      blendMode,
      material: options.material,
      sourceEntity: undefined,
    });
    return this;
  }

  line(options: LineDraw): this {
    const layer = options.layer ?? 0;
    this.pushCommand({
      kind: 'line',
      layer,
      order: this.nextOrder++,
      x1: options.x1,
      y1: options.y1,
      x2: options.x2,
      y2: options.y2,
      width: options.width ?? 1,
      color: options.color,
      cap: options.cap ?? 'butt',
      opacity: options.opacity ?? 1,
      blendMode: options.blendMode ?? 'normal',
    });
    return this;
  }

  ribbon(options: QuadRibbonDraw): this {
    if (options.points.length < 2) return this;
    const width = options.width ?? 4;
    const endWidth = options.endWidth ?? width;
    const opacity = options.opacity ?? 1;
    const endOpacity = options.endOpacity ?? opacity;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';
    this.pushCommand({
      kind: 'ribbon',
      layer: options.layer ?? 0,
      order: this.nextOrder++,
      points: options.points.map((pt) => ({ ...pt })),
      width,
      endWidth,
      color: options.color ?? '#ffffff',
      endColor: options.endColor,
      opacity,
      endOpacity,
      texture: options.texture,
      blendMode,
      material: options.material,
    });
    return this;
  }

  trail(texture: RenderTextureInput2D, options: TrailDraw): this {
    const samples = options.samples;
    const count = samples.length;
    if (count === 0) return this;

    const startOpacity = options.startOpacity ?? 0.6;
    const endOpacity = options.endOpacity ?? 0.05;
    const startTint = options.tint !== undefined ? parseColor2D(options.tint) : undefined;
    const endTint =
      options.endTint !== undefined ? parseColor2D(options.endTint) : startTint;
    const layer = options.layer ?? 0;

    for (let i = 0; i < count; i++) {
      const sample = samples[i]!;
      const t = count === 1 ? 0 : i / (count - 1);
      const width = sample.width ?? options.width ?? sample.frame?.width ?? options.frame?.width ?? 0;
      const height =
        sample.height ?? options.height ?? sample.frame?.height ?? options.frame?.height ?? 0;
      if (width <= 0 || height <= 0) continue;

      const opacity = sample.opacity ?? startOpacity + (endOpacity - startOpacity) * t;
      if (opacity <= 0) continue;

      let tint: string | undefined = sample.tint;
      if (tint === undefined && startTint) {
        tint = endTint && endTint !== startTint ? rgbaToCss(lerpColor(startTint, endTint, t)) : options.tint;
      }

      const material = sample.material ?? options.material;
      const blendMode = material?.blend ?? options.blendMode ?? 'normal';

      this.pushCommand({
        kind: 'sprite',
        layer,
        order: this.nextOrder++,
        texture,
        x: sample.x,
        y: sample.y,
        width,
        height,
        rotation: sample.rotation,
        scaleX: sample.scaleX,
        scaleY: sample.scaleY,
        matrix: undefined,
        frame: sample.frame ?? options.frame,
        anchorX: options.anchorX ?? 0,
        anchorY: options.anchorY ?? 0,
        flipX: sample.flipX ?? options.flipX ?? false,
        flipY: sample.flipY ?? options.flipY ?? false,
        opacity,
        tint,
        blendMode,
        material,
        sourceEntity: undefined,
      });
    }
    return this;
  }

  bitmapText(options: BitmapTextDraw): this {
    const layer = options.layer ?? 0;
    const opacity = options.opacity ?? 1;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';

    if (options.glyphs) {
      const texture = options.texture ?? options.font?.image;
      if (!texture) {
        throw new Error('BitmapTextDraw with glyphs requires a texture or font');
      }
      for (let i = 0; i < options.glyphs.length; i++) {
        const glyph = options.glyphs[i]!;
        if (glyph.width <= 0 || glyph.height <= 0) continue;
        this.pushCommand({
          kind: 'sprite',
          layer,
          order: this.nextOrder++,
          texture,
          x: options.x + glyph.x,
          y: options.y + glyph.y,
          width: glyph.width,
          height: glyph.height,
          rotation: undefined,
          scaleX: undefined,
          scaleY: undefined,
          matrix: undefined,
          frame: glyph.frame,
          anchorX: 0,
          anchorY: 0,
          flipX: false,
          flipY: false,
          opacity,
          tint: options.tint,
          blendMode,
          material: options.material,
          sourceEntity: undefined,
        });
      }
      return this;
    }

    const font = options.font;
    const text = options.text ?? '';
    if (!font || text.length === 0) return this;

    // 委托共享的 layoutBitmapText() 排版内核，保证与 measureText() 及 BitmapTextPool 逐像素一致。
    const layoutOptions: {
      x: number;
      y: number;
      scale?: number;
      align?: 'left' | 'center' | 'right';
      letterSpacing?: number;
      lineSpacing?: number;
    } = {
      x: options.x,
      y: options.y,
    };
    if (options.scale !== undefined) layoutOptions.scale = options.scale;
    if (options.align !== undefined) layoutOptions.align = options.align;
    if (options.letterSpacing !== undefined) layoutOptions.letterSpacing = options.letterSpacing;
    if (options.lineSpacing !== undefined) layoutOptions.lineSpacing = options.lineSpacing;
    const layout = layoutBitmapText(toLayoutBitmapFont(font), text, layoutOptions);
    const texture = options.texture ?? font.image;
    for (let i = 0; i < layout.glyphs.length; i++) {
      const glyph = layout.glyphs[i]!;
      this.pushCommand({
        kind: 'sprite',
        layer,
        order: this.nextOrder++,
        texture,
        x: glyph.x,
        y: glyph.y,
        width: glyph.width,
        height: glyph.height,
        rotation: undefined,
        scaleX: undefined,
        scaleY: undefined,
        matrix: undefined,
        frame: glyph.frame,
        anchorX: 0,
        anchorY: 0,
        flipX: false,
        flipY: false,
        opacity,
        tint: options.tint,
        blendMode,
        material: options.material,
        sourceEntity: undefined,
      });
    }
    return this;
  }

  tilemap(options: TilemapDraw): this {
    const offsetX = options.x ?? 0;
    const offsetY = options.y ?? 0;
    const baseOpacity = options.opacity ?? 1;
    const blendMode = options.material?.blend ?? options.blendMode ?? 'normal';

    if (options.commands) {
      for (let c = 0; c < options.commands.length; c++) {
        const chunk = options.commands[c]!;
        const chunkLayer = options.layer ?? chunk.layer ?? 0;
        const chunkOpacity = (chunk.opacity ?? 1) * baseOpacity;
        if (chunkOpacity <= 0) continue;
        for (let i = 0; i < chunk.entries.length; i++) {
          const tile = chunk.entries[i]!;
          if (tile.width <= 0 || tile.height <= 0) continue;
          this.pushCommand({
            kind: 'sprite',
            layer: tile.layer ?? chunkLayer,
            order: this.nextOrder++,
            texture: options.texture ?? chunk.texture,
            x: offsetX + tile.x,
            y: offsetY + tile.y,
            width: tile.width,
            height: tile.height,
            rotation: undefined,
            scaleX: undefined,
            scaleY: undefined,
            matrix: undefined,
            frame: tile.frame,
            anchorX: 0,
            anchorY: 0,
            flipX: false,
            flipY: false,
            opacity: (tile.opacity ?? 1) * chunkOpacity,
            tint: options.tint,
            blendMode,
            material: options.material,
            sourceEntity: undefined,
          });
        }
      }
      return this;
    }

    if (options.tiles) {
      const texture = options.texture ?? options.tilemap?.tileset.image;
      if (!texture) {
        throw new Error('TilemapDraw with tiles requires a texture or tilemap');
      }
      const defaultLayer = options.layer ?? 0;
      for (let i = 0; i < options.tiles.length; i++) {
        const tile = options.tiles[i]!;
        if (tile.width <= 0 || tile.height <= 0) continue;
        this.pushCommand({
          kind: 'sprite',
          layer: tile.layer ?? defaultLayer,
          order: this.nextOrder++,
          texture,
          x: offsetX + tile.x,
          y: offsetY + tile.y,
          width: tile.width,
          height: tile.height,
          rotation: undefined,
          scaleX: undefined,
          scaleY: undefined,
          matrix: undefined,
          frame: tile.frame,
          anchorX: 0,
          anchorY: 0,
          flipX: false,
          flipY: false,
          opacity: (tile.opacity ?? 1) * baseOpacity,
          tint: options.tint,
          blendMode,
          material: options.material,
          sourceEntity: undefined,
        });
      }
      return this;
    }

    const tilemap = options.tilemap;
    if (!tilemap || tilemap.width <= 0 || tilemap.height <= 0) return this;

    const originX = (tilemap.originX ?? 0) + offsetX;
    const originY = (tilemap.originY ?? 0) + offsetY;
    const { width, height, tileWidth, tileHeight, tileset, layers } = tilemap;
    const viewport = options.viewport;
    if (viewport && (viewport.width <= 0 || viewport.height <= 0)) return this;

    const minCol = viewport
      ? Math.max(0, Math.floor((viewport.x - originX) / tileWidth))
      : 0;
    const maxCol = viewport
      ? Math.min(width - 1, Math.ceil((viewport.x + viewport.width - originX) / tileWidth) - 1)
      : width - 1;
    const minRow = viewport
      ? Math.max(0, Math.floor((viewport.y - originY) / tileHeight))
      : 0;
    const maxRow = viewport
      ? Math.min(height - 1, Math.ceil((viewport.y + viewport.height - originY) / tileHeight) - 1)
      : height - 1;

    if (minCol > maxCol || minRow > maxRow) return this;

    const layerFilter = options.layerNames ? new Set(options.layerNames) : undefined;
    const texture = options.texture ?? tileset.image;

    for (let l = 0; l < layers.length; l++) {
      const tileLayer = layers[l]!;
      if (tileLayer.visible === false) continue;
      if (layerFilter && !layerFilter.has(tileLayer.name)) continue;

      const layerOrder = options.layer ?? tileLayer.layer ?? 0;
      const layerOpacity = (tileLayer.opacity ?? 1) * baseOpacity;
      if (layerOpacity <= 0) continue;

      for (let row = minRow; row <= maxRow; row++) {
        const rowOffset = row * width;
        const worldY = originY + row * tileHeight;
        for (let col = minCol; col <= maxCol; col++) {
          const gid = tileLayer.data[rowOffset + col] ?? 0;
          if (gid === 0) continue;
          const frame = tilemap.getTileFrame
            ? tilemap.getTileFrame(gid)
            : computeTilesetFrame(tileset, gid);
          if (!frame) continue;

          this.pushCommand({
            kind: 'sprite',
            layer: layerOrder,
            order: this.nextOrder++,
            texture,
            x: originX + col * tileWidth,
            y: worldY,
            width: tileWidth,
            height: tileHeight,
            rotation: undefined,
            scaleX: undefined,
            scaleY: undefined,
            matrix: undefined,
            frame,
            anchorX: 0,
            anchorY: 0,
            flipX: false,
            flipY: false,
            opacity: layerOpacity,
            tint: options.tint,
            blendMode,
            material: options.material,
            sourceEntity: undefined,
          });
        }
      }
    }
    return this;
  }

  /**
   * Adapts ECS Shape2D / Sprite2D entities into this RenderList2D (ADR-02).
   * Keeps 0.6.0 drawWorld ordering, transform resolution, and entity error attribution intact.
   */
  appendWorld(world: World, options: AppendWorldOptions = {}): this {
    const cache = options.cache ?? (this.fallbackCache ??= new TransformFrameCache());
    const layerOffset = options.layerOffset ?? 0;

    visitWorldDrawItems(
      world,
      cache,
      options.camera,
      (item, matrix) => {
        const layer = item.layer + layerOffset;
        if ('shape' in item) {
          const { shape, position } = item;
          if (shape.kind === 'circle') {
            this.pushCommand({
              kind: 'circle',
              layer,
              order: this.nextOrder++,
              x: matrix ? 0 : position.x,
              y: matrix ? 0 : position.y,
              radius: shape.width / 2,
              color: shape.color,
              rotation: undefined,
              scaleX: undefined,
              scaleY: undefined,
              matrix,
              opacity: 1,
              blendMode: 'normal',
              material: undefined,
              sourceEntity: item.entity,
            });
          } else if (shape.kind === 'rect') {
            this.pushCommand({
              kind: 'rect',
              layer,
              order: this.nextOrder++,
              x: matrix ? 0 : position.x,
              y: matrix ? 0 : position.y,
              width: shape.width,
              height: shape.height,
              color: shape.color,
              rotation: undefined,
              scaleX: undefined,
              scaleY: undefined,
              matrix,
              anchorX: 0,
              anchorY: 0,
              opacity: 1,
              blendMode: 'normal',
              material: undefined,
              sourceEntity: item.entity,
            });
          } else {
            throw new Error(
              `Cannot draw entity ${item.entity.index}:${item.entity.generation}: Unsupported shape '${String(shape.kind)}'`,
            );
          }
          return;
        }

        const sprite = item.sprite as Sprite & { readonly material?: SpriteMaterial2D };
        const blendMode = sprite.material?.blend ?? sprite.blendMode ?? 'normal';
        this.pushCommand({
          kind: 'sprite',
          layer,
          order: this.nextOrder++,
          texture: sprite.image,
          x: 0,
          y: 0,
          width: sprite.width,
          height: sprite.height,
          rotation: undefined,
          scaleX: undefined,
          scaleY: undefined,
          matrix,
          frame: sprite.frame,
          anchorX: sprite.anchorX ?? 0,
          anchorY: sprite.anchorY ?? 0,
          flipX: sprite.flipX ?? false,
          flipY: sprite.flipY ?? false,
          opacity: sprite.opacity ?? 1,
          tint: sprite.tint,
          blendMode,
          material: sprite.material,
          sourceEntity: item.entity,
        });
      },
      options.viewport,
    );
    return this;
  }

  appendList(other: RenderList2D, layerOffset = 0): this {
    const cmds = other.commands;
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i]!;
      this.pushCommand({
        ...cmd,
        layer: cmd.layer + layerOffset,
        order: this.nextOrder++,
      });
    }
    return this;
  }
}

export function createRenderList2D(): RenderList2D {
  return new RenderList2D();
}
