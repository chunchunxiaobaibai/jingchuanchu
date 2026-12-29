import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Sprite2D,
  Transform2D,
  type BlendMode,
  type Sprite,
  type SpriteFrame,
} from './features.js';
import type { PortableTextureSource, TextureView2D } from './texture.js';

export interface BitmapGlyph extends SpriteFrame {
  readonly xAdvance?: number;
  readonly xOffset?: number;
  readonly yOffset?: number;
}

export interface BitmapFont {
  readonly image: CanvasImageSource | TextureView2D | PortableTextureSource;
  readonly lineHeight: number;
  readonly defaultAdvance: number;
  readonly glyphs: Readonly<Record<string, BitmapGlyph>>;
  readonly advances?: Readonly<Record<string, number>>;
  readonly fallbackChar?: string;
}

export interface GridBitmapFontOptions {
  readonly columns?: number;
  readonly letterAdvance?: number;
  readonly advances?: Readonly<Record<string, number>>;
  readonly fallbackChar?: string;
}

export interface BitmapTextLayoutOptions {
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
  readonly align?: 'left' | 'center' | 'right';
  readonly letterSpacing?: number;
  readonly lineSpacing?: number;
  readonly lineHeight?: number;
  readonly maxWidth?: number;
  readonly fallbackChar?: string;
}

export interface BitmapTextGlyphLayout {
  readonly char: string;
  readonly lineIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
  readonly advance: number;
  readonly isFallback: boolean;
}

export interface BitmapTextLayout extends TextMetrics {
  readonly lineCount: number;
  readonly glyphs: readonly BitmapTextGlyphLayout[];
}

export interface BitmapTextOptions {
  readonly font: BitmapFont;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
  readonly align?: 'left' | 'center' | 'right';
  readonly tint?: string;
  readonly opacity?: number;
  readonly blendMode?: BlendMode;
  readonly layer?: number;
  readonly letterSpacing?: number;
  readonly lineSpacing?: number;
  readonly lineHeight?: number;
  readonly maxWidth?: number;
  readonly fallbackChar?: string;
}

export interface BitmapTextSpriteOptions {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly layer: number;
  readonly tint?: string;
  readonly opacity?: number;
  readonly blendMode?: BlendMode;
}

/** Structural sink compatible with RenderList2D without coupling to render-list.ts. */
export interface BitmapTextSpriteSink {
  sprite(
    texture: CanvasImageSource | TextureView2D | PortableTextureSource,
    options: BitmapTextSpriteOptions,
  ): void;
}

export interface BitmapTextRenderOptions extends BitmapTextOptions {
  readonly texture?: CanvasImageSource | TextureView2D | PortableTextureSource;
}

export interface BitmapTextDrawCommand extends BitmapTextSpriteOptions {
  readonly texture: CanvasImageSource | TextureView2D | PortableTextureSource;
  readonly char: string;
  readonly lineIndex: number;
  readonly isFallback: boolean;
}

export interface MeasureTextOptions {
  readonly scale?: number;
  readonly letterSpacing?: number;
  readonly lineSpacing?: number;
  readonly lineHeight?: number;
  readonly maxWidth?: number;
  readonly fallbackChar?: string;
}

export interface TextMetrics {
  width: number;
  height: number;
}

export interface BitmapTextLayoutResult extends TextMetrics {
  glyphCount: number;
}

const hasOwn = Object.prototype.hasOwnProperty;

interface ResolvedGlyph {
  readonly char: string;
  readonly glyph: BitmapGlyph | undefined;
  readonly isFallback: boolean;
}

function resolveGlyph(
  font: BitmapFont,
  ch: string,
  fallbackChar: string | undefined,
): ResolvedGlyph {
  if (hasOwn.call(font.glyphs, ch)) {
    return { char: ch, glyph: font.glyphs[ch], isFallback: false };
  }
  // 缺省空格保持空白留白，避免配置 fallbackChar 时把单词间距渲染成占位符。
  if (ch !== ' ' && fallbackChar !== undefined && hasOwn.call(font.glyphs, fallbackChar)) {
    return { char: fallbackChar, glyph: font.glyphs[fallbackChar], isFallback: true };
  }
  return { char: ch, glyph: undefined, isFallback: false };
}

function getGlyphAdvance(font: BitmapFont, resolved: ResolvedGlyph): number {
  if (font.advances && hasOwn.call(font.advances, resolved.char)) {
    const override = font.advances[resolved.char];
    if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
      return override;
    }
  }
  return resolved.glyph ? (resolved.glyph.xAdvance ?? resolved.glyph.width) : font.defaultAdvance;
}

export function createGridBitmapFont(
  image: CanvasImageSource | TextureView2D | PortableTextureSource,
  chars: string,
  cellWidth: number,
  cellHeight: number,
  options?: GridBitmapFontOptions,
): BitmapFont {
  if (!Number.isFinite(cellWidth) || cellWidth <= 0)
    throw new Error('Invalid bitmap font cellWidth');
  if (!Number.isFinite(cellHeight) || cellHeight <= 0)
    throw new Error('Invalid bitmap font cellHeight');

  const charList = Array.from(chars);
  const columns = options?.columns ?? Math.max(1, charList.length);
  if (!Number.isInteger(columns) || columns <= 0)
    throw new Error('Invalid bitmap font columns');

  const defaultAdvance = options?.letterAdvance ?? cellWidth;
  if (!Number.isFinite(defaultAdvance) || defaultAdvance < 0)
    throw new Error('Invalid bitmap font letterAdvance');

  if (options?.fallbackChar !== undefined && Array.from(options.fallbackChar).length !== 1) {
    throw new Error('Invalid bitmap font fallbackChar');
  }

  const advances = options?.advances;
  const glyphs: Record<string, BitmapGlyph> = {};
  for (let i = 0; i < charList.length; i++) {
    const ch = charList[i]!;
    const col = i % columns;
    const row = Math.floor(i / columns);
    const customAdvance = advances && hasOwn.call(advances, ch) ? advances[ch] : undefined;
    if (customAdvance !== undefined && (!Number.isFinite(customAdvance) || customAdvance < 0)) {
      throw new Error('Invalid bitmap font glyph advance');
    }
    glyphs[ch] = {
      x: col * cellWidth,
      y: row * cellHeight,
      width: cellWidth,
      height: cellHeight,
      xAdvance: customAdvance ?? defaultAdvance,
    };
  }

  const font: BitmapFont = {
    image,
    lineHeight: cellHeight,
    defaultAdvance,
    glyphs,
  };
  if (options?.fallbackChar !== undefined) {
    return { ...font, fallbackChar: options.fallbackChar };
  }
  return font;
}

function measureLineUnscaled(
  font: BitmapFont,
  chars: readonly string[],
  letterSpacing: number,
  fallbackChar: string | undefined,
): number {
  let width = 0;
  let visibleCount = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === '\r') continue;
    const resolved = resolveGlyph(font, ch, fallbackChar);
    const advance = getGlyphAdvance(font, resolved);
    if (visibleCount > 0) width += letterSpacing;
    width += advance;
    visibleCount++;
  }
  return width;
}

interface TextToken {
  readonly isSpace: boolean;
  readonly chars: string[];
  readonly width: number;
}

function tokenizeHardLine(
  font: BitmapFont,
  rawLine: string,
  letterSpacing: number,
  fallbackChar: string | undefined,
): TextToken[] {
  const tokens: TextToken[] = [];
  const rawChars = Array.from(rawLine);
  let i = 0;
  while (i < rawChars.length) {
    const ch = rawChars[i]!;
    if (ch === '\r') {
      i++;
      continue;
    }
    const isSpace = ch === ' ';
    const chars: string[] = [];
    while (i < rawChars.length) {
      const next = rawChars[i]!;
      if (next === '\r') {
        i++;
        continue;
      }
      if ((next === ' ') !== isSpace) break;
      chars.push(next);
      i++;
    }
    tokens.push({
      isSpace,
      chars,
      width: measureLineUnscaled(font, chars, letterSpacing, fallbackChar),
    });
  }
  return tokens;
}

function wrapTextLines(
  font: BitmapFont,
  text: string,
  letterSpacing: number,
  maxUnscaledWidth: number | undefined,
  fallbackChar: string | undefined,
): string[][] {
  const hardLines = text.split('\n');
  if (maxUnscaledWidth === undefined) {
    return hardLines.map((line) => Array.from(line).filter((ch) => ch !== '\r'));
  }

  const wrappedLines: string[][] = [];
  for (let lineIdx = 0; lineIdx < hardLines.length; lineIdx++) {
    const tokens = tokenizeHardLine(font, hardLines[lineIdx]!, letterSpacing, fallbackChar);
    if (tokens.length === 0) {
      wrappedLines.push([]);
      continue;
    }

    let currentLine: string[] = [];
    let currentWidth = 0;
    let pendingSpaces: string[] = [];
    let pendingWidth = 0;
    let wrapped = false;

    const placeWordByChars = (chars: readonly string[]) => {
      for (let c = 0; c < chars.length; c++) {
        const ch = chars[c]!;
        const advance = getGlyphAdvance(font, resolveGlyph(font, ch, fallbackChar));
        const sep = currentLine.length > 0 ? letterSpacing : 0;
        // 确保即使单字宽度大于 maxWidth 也会推进，避免死循环。
        if (currentLine.length > 0 && currentWidth + sep + advance > maxUnscaledWidth) {
          wrappedLines.push(currentLine);
          currentLine = [];
          currentWidth = 0;
          wrapped = true;
        }
        if (currentLine.length > 0) currentWidth += letterSpacing;
        currentLine.push(ch);
        currentWidth += advance;
      }
    };

    for (let t = 0; t < tokens.length; t++) {
      const token = tokens[t]!;
      if (token.isSpace) {
        if (currentLine.length === 0) {
          // 保留硬换行原始行首缩进，丢弃软换行产生的前导空格。
          if (!wrapped) {
            for (let c = 0; c < token.chars.length; c++) {
              const ch = token.chars[c]!;
              const advance = getGlyphAdvance(font, resolveGlyph(font, ch, fallbackChar));
              if (currentLine.length > 0) currentWidth += letterSpacing;
              currentLine.push(ch);
              currentWidth += advance;
            }
          }
        } else {
          pendingSpaces.push(...token.chars);
          pendingWidth = measureLineUnscaled(font, pendingSpaces, letterSpacing, fallbackChar);
        }
        continue;
      }

      if (currentLine.length > 0) {
        const sepBeforeSpace = pendingSpaces.length > 0 ? letterSpacing : 0;
        const sepBeforeWord = letterSpacing;
        const projected =
          currentWidth + sepBeforeSpace + pendingWidth + sepBeforeWord + token.width;
        if (projected <= maxUnscaledWidth) {
          if (pendingSpaces.length > 0) {
            currentLine.push(...pendingSpaces);
            currentWidth += sepBeforeSpace + pendingWidth;
            pendingSpaces = [];
            pendingWidth = 0;
          }
          currentLine.push(...token.chars);
          currentWidth += sepBeforeWord + token.width;
          continue;
        }
        pendingSpaces = [];
        pendingWidth = 0;
        wrappedLines.push(currentLine);
        currentLine = [];
        currentWidth = 0;
        wrapped = true;
      }

      if (token.width <= maxUnscaledWidth) {
        currentLine.push(...token.chars);
        currentWidth = token.width;
      } else {
        placeWordByChars(token.chars);
      }
    }

    if (pendingSpaces.length > 0 && !wrapped) {
      const sep = currentLine.length > 0 ? letterSpacing : 0;
      if (currentWidth + sep + pendingWidth <= maxUnscaledWidth) {
        currentLine.push(...pendingSpaces);
      }
    }
    if (currentLine.length > 0 || !wrapped) {
      wrappedLines.push(currentLine);
    }
  }

  return wrappedLines;
}

/**
 * Shared layout kernel used by measureText, native RenderList2D drawing, and BitmapTextPool
 * so measured dimensions and rendered glyph positions stay strictly identical.
 */
export function layoutBitmapText(
  font: BitmapFont,
  text: string,
  options?: BitmapTextLayoutOptions,
): BitmapTextLayout {
  if (text.length === 0) {
    return { width: 0, height: 0, lineCount: 0, glyphs: [] };
  }

  const originX = options?.x ?? 0;
  const originY = options?.y ?? 0;
  const scale = options?.scale ?? 1;
  const align = options?.align ?? 'left';
  const letterSpacing = options?.letterSpacing ?? 0;
  const lineSpacing = options?.lineSpacing ?? 0;
  const lineHeight = options?.lineHeight ?? font.lineHeight;
  const maxWidth = options?.maxWidth;
  const fallbackChar = options?.fallbackChar ?? font.fallbackChar;

  if (!Number.isFinite(lineHeight) || lineHeight < 0) {
    throw new Error('Invalid bitmap text lineHeight');
  }
  if (maxWidth !== undefined && (!Number.isFinite(maxWidth) || maxWidth < 0)) {
    throw new Error('Invalid bitmap text maxWidth');
  }
  if (fallbackChar !== undefined && Array.from(fallbackChar).length !== 1) {
    throw new Error('Invalid bitmap text fallbackChar');
  }

  const maxUnscaledWidth =
    maxWidth === undefined ? undefined : scale > 0 ? maxWidth / scale : Infinity;
  const lines = wrapTextLines(font, text, letterSpacing, maxUnscaledWidth, fallbackChar);

  let maxUnscaledWidthSeen = 0;
  const glyphs: BitmapTextGlyphLayout[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const lineChars = lines[lineIdx]!;
    const lineWidth = measureLineUnscaled(font, lineChars, letterSpacing, fallbackChar);
    if (lineWidth > maxUnscaledWidthSeen) maxUnscaledWidthSeen = lineWidth;

    let alignOffset = 0;
    if (align === 'center') {
      alignOffset = -(lineWidth * scale) / 2;
    } else if (align === 'right') {
      alignOffset = -(lineWidth * scale);
    }

    let cursorX = originX + alignOffset;
    const lineY = originY + lineIdx * (lineHeight + lineSpacing) * scale;

    for (let i = 0; i < lineChars.length; i++) {
      const ch = lineChars[i]!;
      const resolved = resolveGlyph(font, ch, fallbackChar);
      const advance = getGlyphAdvance(font, resolved);
      const glyph = resolved.glyph;

      if (glyph && glyph.width > 0 && glyph.height > 0) {
        glyphs.push({
          char: resolved.char,
          lineIndex: lineIdx,
          x: cursorX + (glyph.xOffset ?? 0) * scale,
          y: lineY + (glyph.yOffset ?? 0) * scale,
          width: glyph.width * scale,
          height: glyph.height * scale,
          frame: {
            x: glyph.x,
            y: glyph.y,
            width: glyph.width,
            height: glyph.height,
          },
          advance: advance * scale,
          isFallback: resolved.isFallback,
        });
      }

      cursorX += (advance + letterSpacing) * scale;
    }
  }

  const totalHeight = lines.length * lineHeight + Math.max(0, lines.length - 1) * lineSpacing;

  return {
    width: maxUnscaledWidthSeen * scale,
    height: totalHeight * scale,
    lineCount: lines.length,
    glyphs,
  };
}

export function measureText(
  font: BitmapFont,
  text: string,
  options?: MeasureTextOptions,
): TextMetrics {
  const layout = layoutBitmapText(font, text, options);
  return {
    width: layout.width,
    height: layout.height,
  };
}

function buildSpriteOptions(
  glyph: BitmapTextGlyphLayout,
  layer: number,
  tint: string | undefined,
  opacity: number | undefined,
  blendMode: BlendMode | undefined,
): BitmapTextSpriteOptions {
  const opts: {
    x: number;
    y: number;
    width: number;
    height: number;
    frame: SpriteFrame;
    anchorX: number;
    anchorY: number;
    layer: number;
    tint?: string;
    opacity?: number;
    blendMode?: BlendMode;
  } = {
    x: glyph.x,
    y: glyph.y,
    width: glyph.width,
    height: glyph.height,
    frame: glyph.frame,
    anchorX: 0,
    anchorY: 0,
    layer,
  };
  if (tint !== undefined) opts.tint = tint;
  if (opacity !== undefined) opts.opacity = opacity;
  if (blendMode !== undefined) opts.blendMode = blendMode;
  return opts;
}

export function collectBitmapTextDrawCommands(
  options: BitmapTextRenderOptions,
): BitmapTextDrawCommand[] {
  const layout = layoutBitmapText(options.font, options.text, options);
  const texture = options.texture ?? options.font.image;
  const layer = options.layer ?? 0;
  const { tint, opacity, blendMode } = options;
  const commands = new Array<BitmapTextDrawCommand>(layout.glyphs.length);
  for (let i = 0; i < layout.glyphs.length; i++) {
    const glyph = layout.glyphs[i]!;
    commands[i] = {
      texture,
      char: glyph.char,
      lineIndex: glyph.lineIndex,
      isFallback: glyph.isFallback,
      ...buildSpriteOptions(glyph, layer, tint, opacity, blendMode),
    };
  }
  return commands;
}

/**
 * Emits bitmap text glyphs directly into a RenderList2D-compatible sink without creating ECS entities.
 */
export function renderBitmapText(
  list: BitmapTextSpriteSink,
  options: BitmapTextRenderOptions,
): BitmapTextLayoutResult {
  const layout = layoutBitmapText(options.font, options.text, options);
  const texture = options.texture ?? options.font.image;
  const layer = options.layer ?? 0;
  const { tint, opacity, blendMode } = options;
  for (let i = 0; i < layout.glyphs.length; i++) {
    list.sprite(texture, buildSpriteOptions(layout.glyphs[i]!, layer, tint, opacity, blendMode));
  }
  return {
    width: layout.width,
    height: layout.height,
    glyphCount: layout.glyphs.length,
  };
}

export class BitmapTextPool {
  private readonly pool: Entity[] = [];
  private boundWorld: World | undefined;

  get glyphCount(): number {
    return this.pool.length;
  }

  private assertWorld(world: World): void {
    if (this.boundWorld !== undefined && this.boundWorld !== world) {
      throw new Error('BitmapTextPool is already bound to another World; call dispose(world) first');
    }
  }

  setText(world: World, options: BitmapTextOptions): BitmapTextLayoutResult {
    this.assertWorld(world);
    const { font, text } = options;
    if (text.length === 0) {
      this.dispose(world);
      return { width: 0, height: 0, glyphCount: 0 };
    }

    const layout = layoutBitmapText(font, text, options);
    const layer = options.layer ?? 0;
    const { tint, opacity, blendMode } = options;
    const active = layout.glyphs.length;
    if (active > 0) {
      this.boundWorld = world;
    }

    for (let i = 0; i < active; i++) {
      const glyph = layout.glyphs[i]!;
      let entity = this.pool[i];
      if (!entity || !world.isAlive(entity)) {
        entity = world.create();
        this.pool[i] = entity;
      }

      const transform = world.get(entity, Transform2D);
      if (transform) {
        transform.x = glyph.x;
        transform.y = glyph.y;
      } else {
        world.set(entity, Transform2D, { x: glyph.x, y: glyph.y });
      }

      const existingSprite = world.get(entity, Sprite2D);
      if (existingSprite) {
        existingSprite.image = font.image;
        existingSprite.width = glyph.width;
        existingSprite.height = glyph.height;
        existingSprite.frame = glyph.frame;
        existingSprite.anchorX = 0;
        existingSprite.anchorY = 0;
        existingSprite.layer = layer;
        if (tint !== undefined) {
          existingSprite.tint = tint;
        } else {
          delete existingSprite.tint;
        }
        if (opacity !== undefined) {
          existingSprite.opacity = opacity;
        } else {
          delete existingSprite.opacity;
        }
        if (blendMode !== undefined) {
          existingSprite.blendMode = blendMode;
        } else {
          delete existingSprite.blendMode;
        }
      } else {
        const sprite: Sprite = {
          image: font.image,
          width: glyph.width,
          height: glyph.height,
          frame: glyph.frame,
          anchorX: 0,
          anchorY: 0,
          layer,
        };
        if (tint !== undefined) sprite.tint = tint;
        if (opacity !== undefined) sprite.opacity = opacity;
        if (blendMode !== undefined) sprite.blendMode = blendMode;
        world.set(entity, Sprite2D, sprite);
      }
    }

    for (let i = active; i < this.pool.length; i++) {
      const entity = this.pool[i]!;
      if (world.isAlive(entity)) world.destroy(entity);
    }
    this.pool.length = active;
    if (active === 0) {
      this.boundWorld = undefined;
    }

    return {
      width: layout.width,
      height: layout.height,
      glyphCount: active,
    };
  }

  dispose(world: World): void {
    this.assertWorld(world);
    for (let i = 0; i < this.pool.length; i++) {
      const entity = this.pool[i]!;
      if (world.isAlive(entity)) world.destroy(entity);
    }
    this.pool.length = 0;
    this.boundWorld = undefined;
  }
}
