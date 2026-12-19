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

type DrawItem = { entity: Entity; layer: number } & (
  { shape: NonNullable<typeof Shape2D.__type>; position: Point } | { sprite: Sprite }
);

export interface DrawViewport {
  readonly width: number;
  readonly height: number;
}

function isRectVisible(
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
  return maxX >= 0 && minX <= viewport.width && maxY >= 0 && minY <= viewport.height;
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
  // Build the final queue directly: intermediate maps and object spreads used
  // to copy every shape multiple times on every frame. Keep the three passes
  // in this order so stable sorting preserves existing equal-layer behavior.
  const items: DrawItem[] = [];

  // Use bulkQuery for hot-path queries (Position2D + Shape2D)
  const posShapeIterator = world.bulkQuery(Position2D, Shape2D);
  try {
    const { buffer: posShapeBuffer } = posShapeIterator.next().value!;
    for (const entity of posShapeBuffer) {
      const shape = world.require(entity, Shape2D);
      items.push({
        entity,
        shape,
        position: world.require(entity, Position2D),
        layer: shape.layer,
      });
    }
  } finally {
    posShapeIterator.return?.();
  }

  // Use bulkQuery for Transform2D + Shape2D
  const transformShapeIterator = world.bulkQuery(Transform2D, Shape2D);
  try {
    const { buffer: transformShapeBuffer } = transformShapeIterator.next().value!;
    for (const entity of transformShapeBuffer)
      if (!world.has(entity, Position2D)) {
        const shape = world.require(entity, Shape2D);
        items.push({ entity, shape, position: { x: 0, y: 0 }, layer: shape.layer });
      }
  } finally {
    transformShapeIterator.return?.();
  }

  // Use bulkQuery for Sprite2D
  const spriteIterator = world.bulkQuery(Sprite2D);
  try {
    const { buffer: spriteBuffer } = spriteIterator.next().value!;
    for (const entity of spriteBuffer) {
      const sprite = world.require(entity, Sprite2D);
      items.push({ entity, sprite, layer: sprite.layer ?? 0 });
    }
  } finally {
    spriteIterator.return?.();
  }

  items.sort((a, b) => a.layer - b.layer);
  for (const item of items) {
    let matrix: Matrix2D | undefined;
    if (view || world.has(item.entity, Transform2D) || 'sprite' in item) {
      const transform = resolve(item.entity);
      matrix = view ? multiply(view, transform) : transform;
    }
    if (view && viewport && matrix) {
      if ('shape' in item) {
        const { shape } = item;
        const circle = shape.kind === 'circle';
        const r = circle ? shape.width / 2 : 0;
        const w = shape.width;
        const h = circle ? shape.width : shape.height;
        if (
          Number.isFinite(w) &&
          Number.isFinite(h) &&
          w > 0 &&
          h > 0 &&
          !isRectVisible(matrix, -r, -r, w, h, viewport)
        )
          continue;
      } else {
        const { sprite } = item;
        if (sprite.width > 0 && sprite.height > 0) {
          const flipX = sprite.flipX ? -1 : 1;
          const flipY = sprite.flipY ? -1 : 1;
          const x = -(sprite.anchorX ?? 0) * sprite.width * flipX;
          const y = -(sprite.anchorY ?? 0) * sprite.height * flipY;
          if (
            !isRectVisible(matrix, x, y, sprite.width * flipX, sprite.height * flipY, viewport)
          )
            continue;
        }
      }
    }
    visit(item, matrix);
  }
}
