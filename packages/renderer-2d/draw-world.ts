import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Position2D, Shape2D, type Point } from './components.js';
import {
  Transform2D,
  Sprite2D,
  createTransformResolver,
  multiply,
  type Camera2D,
  type Matrix2D,
  type Sprite,
  type TransformFrameCache,
} from './features.js';
import {
  inspectTextureSource,
  isTexture2D,
  type PortableTextureSource,
  type Texture2D,
  type TextureFilter2D,
  type TexturePixelBuffer2D,
  type TextureSourceKind,
  type TextureView2D,
} from './texture.js';

export interface ResolvedTextureInput {
  readonly cacheKey: number | object;
  readonly source: PortableTextureSource;
  readonly kind: TextureSourceKind;
  readonly width: number;
  readonly height: number;
  readonly filter: TextureFilter2D;
  readonly version: number;
  readonly texture?: Texture2D;
  readonly isLogicalView: boolean;
}

export function isTextureViewLike(
  value: unknown,
): value is TextureView2D & { readonly source?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'number' &&
    typeof record.width === 'number' &&
    typeof record.height === 'number' &&
    typeof record.version === 'number' &&
    typeof record.disposed === 'boolean' &&
    (record.filter === 'nearest' || record.filter === 'linear')
  );
}

export function isPixelLikeTextureSource(
  value: unknown,
): value is ImageData | TexturePixelBuffer2D {
  if (!value || typeof value !== 'object') return false;
  if (Object.prototype.toString.call(value) === '[object ImageData]') return true;
  const data = (value as Record<string, unknown>).data;
  if (!data || !ArrayBuffer.isView(data)) return false;
  const tag = Object.prototype.toString.call(data);
  return tag === '[object Uint8Array]' || tag === '[object Uint8ClampedArray]';
}

export function resolveTextureInput(
  input: unknown,
  defaultFilter: TextureFilter2D = 'linear',
): ResolvedTextureInput {
  if (isTexture2D(input)) {
    if (input.disposed) {
      throw new Error('Cannot draw a disposed Texture2D');
    }
    const source = input.source;
    const info = inspectTextureSource(source);
    return {
      cacheKey: input.id,
      source,
      kind: info.kind,
      width: info.width,
      height: info.height,
      filter: input.filter,
      version: input.version,
      texture: input,
      isLogicalView: true,
    };
  }
  if (isTextureViewLike(input)) {
    if (input.disposed) {
      throw new Error('Cannot draw a disposed TextureView2D');
    }
    if (!('source' in input) || input.source === undefined) {
      throw new Error(
        'TextureView2D has no readable source for upload; pass a Texture2D or a registered surface texture',
      );
    }
    const source = input.source as PortableTextureSource;
    const info = inspectTextureSource(source);
    return {
      cacheKey: input.id,
      source,
      kind: info.kind,
      width: info.width,
      height: info.height,
      filter: input.filter,
      version: input.version,
      isLogicalView: true,
    };
  }
  const source = input as PortableTextureSource;
  const info = inspectTextureSource(source);
  return {
    cacheKey: input as object,
    source,
    kind: info.kind,
    width: info.width,
    height: info.height,
    filter: defaultFilter,
    version: 1,
    isLogicalView: false,
  };
}

export function extractRgbaSubRect(
  source: Uint8Array | Uint8ClampedArray,
  sourceWidth: number,
  x: number,
  y: number,
  width: number,
  height: number,
): Uint8Array {
  const required = width * height * 4;
  if (x === 0 && y === 0 && width === sourceWidth) {
    if (source instanceof Uint8Array && source.byteLength === required) return source;
    if (source instanceof Uint8Array) return source.subarray(0, required);
    return new Uint8Array(source.buffer, source.byteOffset, required);
  }
  const out = new Uint8Array(required);
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * sourceWidth + x) * 4;
    out.set(source.subarray(start, start + width * 4), row * width * 4);
  }
  return out;
}

export function validateTextureFilter(filter: TextureFilter2D | undefined): TextureFilter2D {
  if (filter === undefined) return 'linear';
  if (filter !== 'nearest' && filter !== 'linear') {
    throw new RangeError(
      `Invalid defaultFilter '${String(filter)}'; expected 'nearest' or 'linear'`,
    );
  }
  return filter;
}

export type DrawItem = { entity: Entity; layer: number } & (
  { shape: NonNullable<typeof Shape2D.__type>; position: Point } | { sprite: Sprite }
);

export interface DrawViewport {
  readonly width: number;
  readonly height: number;
}

export function isValidViewport(viewport: DrawViewport | undefined): viewport is DrawViewport {
  return (
    viewport !== undefined &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  );
}

export function isAabbVisible(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  viewport: DrawViewport,
): boolean {
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return true;
  }
  return maxX >= 0 && minX <= viewport.width && maxY >= 0 && minY <= viewport.height;
}

export function isRectVisible(
  matrix: Matrix2D,
  x: number,
  y: number,
  w: number,
  h: number,
  viewport: DrawViewport,
): boolean {
  const [a, b, c, d, tx, ty] = matrix;
  const x0 = a * x + c * y + tx;
  const y0 = b * x + d * y + ty;
  const x1 = a * (x + w) + c * y + tx;
  const y1 = b * (x + w) + d * y + ty;
  const x2 = a * x + c * (y + h) + tx;
  const y2 = b * x + d * (y + h) + ty;
  const x3 = a * (x + w) + c * (y + h) + tx;
  const y3 = b * (x + w) + d * (y + h) + ty;
  const minX = Math.min(x0, x1, x2, x3);
  const maxX = Math.max(x0, x1, x2, x3);
  const minY = Math.min(y0, y1, y2, y3);
  const maxY = Math.max(y0, y1, y2, y3);
  return isAabbVisible(minX, minY, maxX, maxY, viewport);
}

export function visitWorldDrawItems(
  world: World,
  cache: TransformFrameCache,
  camera: Camera2D | undefined,
  visit: (item: DrawItem, matrix: Matrix2D | undefined) => void,
  viewport?: DrawViewport,
): void {
  cache.clear();
  const resolve = createTransformResolver(world, cache);
  const view = camera?.matrix;
  const cullViewport = isValidViewport(viewport) ? viewport : undefined;
  // Build the final queue directly: intermediate maps and object spreads used
  // to copy every shape multiple times on every frame. Keep the three passes
  // in this order so stable sorting preserves existing equal-layer behavior.
  const items: DrawItem[] = [];

  world.withBulkQuery([Position2D, Shape2D], (entities) => {
    for (const entity of entities) {
      const shape = world.require(entity, Shape2D);
      items.push({
        entity,
        shape,
        position: world.require(entity, Position2D),
        layer: shape.layer,
      });
    }
  });

  world.withBulkQuery([Transform2D, Shape2D], (entities) => {
    for (const entity of entities) {
      if (!world.has(entity, Position2D)) {
        const shape = world.require(entity, Shape2D);
        items.push({ entity, shape, position: { x: 0, y: 0 }, layer: shape.layer });
      }
    }
  });

  world.withBulkQuery([Sprite2D], (entities) => {
    for (const entity of entities) {
      const sprite = world.require(entity, Sprite2D);
      items.push({ entity, sprite, layer: sprite.layer ?? 0 });
    }
  });

  items.sort((a, b) => a.layer - b.layer);
  for (const item of items) {
    let matrix: Matrix2D | undefined;
    if (view || world.has(item.entity, Transform2D) || 'sprite' in item) {
      const transform = resolve(item.entity);
      matrix = view ? multiply(view, transform) : transform;
    }
    // 未传 camera 但提供有效 viewport 时，按单位相机 [0, width] x [0, height] 执行默认视口裁剪（E6）。
    if (cullViewport) {
      if ('shape' in item) {
        const { shape, position } = item;
        const circle = shape.kind === 'circle';
        const r = circle ? shape.width / 2 : 0;
        const w = shape.width;
        const h = circle ? shape.width : shape.height;
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          if (matrix) {
            if (!isRectVisible(matrix, -r, -r, w, h, cullViewport)) continue;
          } else if (
            !isAabbVisible(
              position.x - r,
              position.y - r,
              position.x - r + w,
              position.y - r + h,
              cullViewport,
            )
          ) {
            continue;
          }
        }
      } else {
        const { sprite } = item;
        if (
          Number.isFinite(sprite.width) &&
          Number.isFinite(sprite.height) &&
          sprite.width > 0 &&
          sprite.height > 0 &&
          matrix
        ) {
          const flipX = sprite.flipX ? -1 : 1;
          const flipY = sprite.flipY ? -1 : 1;
          const x = -(sprite.anchorX ?? 0) * sprite.width * flipX;
          const y = -(sprite.anchorY ?? 0) * sprite.height * flipY;
          if (
            !isRectVisible(matrix, x, y, sprite.width * flipX, sprite.height * flipY, cullViewport)
          )
            continue;
        }
      }
    }
    visit(item, matrix);
  }
}
