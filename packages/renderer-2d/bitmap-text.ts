import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Sprite2D,
  Transform2D,
  type BlendMode,
  type Sprite,
  type SpriteFrame,
} from './features.js';

export interface BitmapGlyph extends SpriteFrame {
  readonly xAdvance?: number;
  readonly xOffset?: number;
  readonly yOffset?: number;
}

export interface BitmapFont {
  readonly image: CanvasImageSource;
  readonly lineHeight: number;
  readonly defaultAdvance: number;
  readonly glyphs: Readonly<Record<string, BitmapGlyph>>;
}

export interface GridBitmapFontOptions {
  readonly columns?: number;
  readonly letterAdvance?: number;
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
}

export interface MeasureTextOptions {
  readonly scale?: number;
  readonly letterSpacing?: number;
  readonly lineSpacing?: number;
}

export interface TextMetrics {
  width: number;
  height: number;
}

export interface BitmapTextLayoutResult extends TextMetrics {
  glyphCount: number;
}

export function createGridBitmapFont(
  image: CanvasImageSource,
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

  const glyphs: Record<string, BitmapGlyph> = {};
  for (let i = 0; i < charList.length; i++) {
    const ch = charList[i]!;
    const col = i % columns;
    const row = Math.floor(i / columns);
    glyphs[ch] = {
      x: col * cellWidth,
      y: row * cellHeight,
      width: cellWidth,
      height: cellHeight,
      xAdvance: defaultAdvance,
    };
  }

  return {
    image,
    lineHeight: cellHeight,
    defaultAdvance,
    glyphs,
  };
}

function measureLineUnscaled(font: BitmapFont, chars: readonly string[], letterSpacing: number): number {
  let width = 0;
  let visibleCount = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === '\r') continue;
    const glyph = font.glyphs[ch];
    const advance = glyph ? (glyph.xAdvance ?? glyph.width) : font.defaultAdvance;
    if (visibleCount > 0) width += letterSpacing;
    width += advance;
    visibleCount++;
  }
  return width;
}

export function measureText(
  font: BitmapFont,
  text: string,
  options?: MeasureTextOptions,
): TextMetrics {
  if (text.length === 0) return { width: 0, height: 0 };

  const scale = options?.scale ?? 1;
  const letterSpacing = options?.letterSpacing ?? 0;
  const lineSpacing = options?.lineSpacing ?? 0;
  const lines = text.split('\n');

  let maxWidth = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineChars = Array.from(lines[i]!);
    const lineWidth = measureLineUnscaled(font, lineChars, letterSpacing);
    if (lineWidth > maxWidth) maxWidth = lineWidth;
  }

  const totalHeight =
    lines.length * font.lineHeight + Math.max(0, lines.length - 1) * lineSpacing;

  return {
    width: maxWidth * scale,
    height: totalHeight * scale,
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
    const { font, text, x, y } = options;
    if (text.length === 0) {
      this.dispose(world);
      return { width: 0, height: 0, glyphCount: 0 };
    }

    this.boundWorld = world;

    const scale = options.scale ?? 1;
    const align = options.align ?? 'left';
    const layer = options.layer ?? 0;
    const letterSpacing = options.letterSpacing ?? 0;
    const lineSpacing = options.lineSpacing ?? 0;
    const { tint, opacity, blendMode } = options;

    const lines = text.split('\n');
    let maxUnscaledWidth = 0;
    let active = 0;

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineChars = Array.from(lines[lineIdx]!);
      const lineWidth = measureLineUnscaled(font, lineChars, letterSpacing);
      if (lineWidth > maxUnscaledWidth) maxUnscaledWidth = lineWidth;

      let alignOffset = 0;
      if (align === 'center') {
        alignOffset = -(lineWidth * scale) / 2;
      } else if (align === 'right') {
        alignOffset = -(lineWidth * scale);
      }

      let cursorX = x + alignOffset;
      const lineY = y + lineIdx * (font.lineHeight + lineSpacing) * scale;

      for (let i = 0; i < lineChars.length; i++) {
        const ch = lineChars[i]!;
        if (ch === '\r') continue;

        const glyph = font.glyphs[ch];
        const advance = glyph ? (glyph.xAdvance ?? glyph.width) : font.defaultAdvance;

        if (glyph && glyph.width > 0 && glyph.height > 0) {
          let entity = this.pool[active];
          if (!entity || !world.isAlive(entity)) {
            entity = world.create();
            this.pool[active] = entity;
          }

          const glyphX = cursorX + (glyph.xOffset ?? 0) * scale;
          const glyphY = lineY + (glyph.yOffset ?? 0) * scale;
          const glyphWidth = glyph.width * scale;
          const glyphHeight = glyph.height * scale;
          const frame: SpriteFrame = {
            x: glyph.x,
            y: glyph.y,
            width: glyph.width,
            height: glyph.height,
          };

          const transform = world.get(entity, Transform2D);
          if (transform) {
            transform.x = glyphX;
            transform.y = glyphY;
          } else {
            world.set(entity, Transform2D, { x: glyphX, y: glyphY });
          }

          const existingSprite = world.get(entity, Sprite2D);
          if (existingSprite) {
            existingSprite.image = font.image;
            existingSprite.width = glyphWidth;
            existingSprite.height = glyphHeight;
            existingSprite.frame = frame;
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
              width: glyphWidth,
              height: glyphHeight,
              frame,
              anchorX: 0,
              anchorY: 0,
              layer,
            };
            if (tint !== undefined) sprite.tint = tint;
            if (opacity !== undefined) sprite.opacity = opacity;
            if (blendMode !== undefined) sprite.blendMode = blendMode;
            world.set(entity, Sprite2D, sprite);
          }

          active++;
        }

        cursorX += (advance + letterSpacing) * scale;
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

    const totalHeight =
      lines.length * font.lineHeight + Math.max(0, lines.length - 1) * lineSpacing;

    return {
      width: maxUnscaledWidth * scale,
      height: totalHeight * scale,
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
