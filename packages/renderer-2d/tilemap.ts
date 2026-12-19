import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Sprite2D, Transform2D, type Sprite, type SpriteFrame } from './features.js';

export interface TilesetConfig {
  readonly image: CanvasImageSource;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly columns: number;
  readonly margin?: number;
  readonly spacing?: number;
  readonly firstGid?: number;
}

export interface TileLayerData {
  readonly name: string;
  readonly data: Uint16Array | Int32Array | number[];
  readonly layer?: number;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly solid?: boolean;
}

export interface TilemapConfig {
  readonly width: number;
  readonly height: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tileset: TilesetConfig;
  readonly layers: readonly TileLayerData[];
  readonly originX?: number;
  readonly originY?: number;
  readonly solidTiles?: ReadonlySet<number>;
}

export interface TileCoord {
  col: number;
  row: number;
}

export interface WorldPoint {
  x: number;
  y: number;
}

export interface TilemapCollisionResult {
  x: number;
  y: number;
  grounded: boolean;
  hitCeiling: boolean;
  hitWallLeft: boolean;
  hitWallRight: boolean;
}

export interface TilemapViewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export class Tilemap2D {
  readonly width: number;
  readonly height: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tileset: TilesetConfig;
  readonly layers: readonly TileLayerData[];
  readonly originX: number;
  readonly originY: number;
  readonly solidTiles: ReadonlySet<number> | undefined;

  private readonly layerMap = new Map<string, TileLayerData>();
  private readonly frameCache = new Map<number, SpriteFrame>();

  constructor(config: TilemapConfig) {
    if (!Number.isInteger(config.width) || config.width < 0)
      throw new Error('Invalid tilemap width');
    if (!Number.isInteger(config.height) || config.height < 0)
      throw new Error('Invalid tilemap height');
    if (!Number.isFinite(config.tileWidth) || config.tileWidth <= 0)
      throw new Error('Invalid tilemap tileWidth');
    if (!Number.isFinite(config.tileHeight) || config.tileHeight <= 0)
      throw new Error('Invalid tilemap tileHeight');
    if (!Number.isInteger(config.tileset.columns) || config.tileset.columns <= 0)
      throw new Error('Invalid tileset columns');
    if (!Number.isFinite(config.tileset.tileWidth) || config.tileset.tileWidth <= 0)
      throw new Error('Invalid tileset tileWidth');
    if (!Number.isFinite(config.tileset.tileHeight) || config.tileset.tileHeight <= 0)
      throw new Error('Invalid tileset tileHeight');

    this.width = config.width;
    this.height = config.height;
    this.tileWidth = config.tileWidth;
    this.tileHeight = config.tileHeight;
    this.tileset = config.tileset;
    this.layers = config.layers;
    this.originX = config.originX ?? 0;
    this.originY = config.originY ?? 0;
    this.solidTiles = config.solidTiles;

    for (const layer of config.layers) {
      this.layerMap.set(layer.name, layer);
    }
  }

  worldToTile(x: number, y: number): TileCoord {
    return {
      col: Math.floor((x - this.originX) / this.tileWidth),
      row: Math.floor((y - this.originY) / this.tileHeight),
    };
  }

  tileToWorld(col: number, row: number): WorldPoint {
    return {
      x: this.originX + col * this.tileWidth,
      y: this.originY + row * this.tileHeight,
    };
  }

  getTile(layerName: string, col: number, row: number): number {
    if (col < 0 || col >= this.width || row < 0 || row >= this.height) return 0;
    const layer = this.layerMap.get(layerName);
    if (!layer) return 0;
    return layer.data[row * this.width + col] ?? 0;
  }

  setTile(layerName: string, col: number, row: number, gid: number): void {
    if (col < 0 || col >= this.width || row < 0 || row >= this.height) return;
    const layer = this.layerMap.get(layerName);
    if (!layer) return;
    const index = row * this.width + col;
    if (index < 0 || index >= layer.data.length) return;
    layer.data[index] = gid;
  }

  getTileFrame(gid: number): SpriteFrame | undefined {
    const firstGid = this.tileset.firstGid ?? 1;
    if (!Number.isFinite(gid) || gid <= 0 || gid < firstGid) return undefined;

    const cached = this.frameCache.get(gid);
    if (cached) return cached;

    const localId = gid - firstGid;
    const col = localId % this.tileset.columns;
    const row = Math.floor(localId / this.tileset.columns);
    const margin = this.tileset.margin ?? 0;
    const spacing = this.tileset.spacing ?? 0;
    const frame: SpriteFrame = {
      x: margin + col * (this.tileset.tileWidth + spacing),
      y: margin + row * (this.tileset.tileHeight + spacing),
      width: this.tileset.tileWidth,
      height: this.tileset.tileHeight,
    };
    this.frameCache.set(gid, frame);
    return frame;
  }

  isSolidTile(col: number, row: number): boolean {
    if (col < 0 || col >= this.width || row < 0 || row >= this.height) return false;
    const index = row * this.width + col;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]!;
      const gid = layer.data[index] ?? 0;
      if (gid === 0) continue;
      if (layer.solid || this.solidTiles?.has(gid)) return true;
    }
    return false;
  }

  resolveRectCollision(
    x: number,
    y: number,
    width: number,
    height: number,
    dx: number,
    dy: number,
  ): TilemapCollisionResult {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dy)
    ) {
      throw new Error('Invalid tilemap collision parameters');
    }
    if (width < 0 || height < 0) {
      throw new Error('Invalid tilemap collision dimensions');
    }

    // Inset slightly on perpendicular axes so flush contact with adjacent tiles does not snag.
    const epsX = Math.min(1e-6, width * 0.25);
    const epsY = Math.min(1e-6, height * 0.25);

    let nextX = x + dx;
    let nextY = y + dy;
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
      throw new Error('Invalid tilemap collision parameters');
    }
    let grounded = false;
    let hitCeiling = false;
    let hitWallLeft = false;
    let hitWallRight = false;

    if (dx !== 0 && width > 0 && height > 0 && this.width > 0 && this.height > 0) {
      const minRow = Math.max(0, Math.floor((y + epsY - this.originY) / this.tileHeight));
      const maxRow = Math.min(
        this.height - 1,
        Math.floor((y + height - epsY - this.originY) / this.tileHeight),
      );

      if (minRow <= maxRow) {
        if (dx > 0) {
          const startCol = Math.max(
            0,
            Math.floor((x + width - epsX - this.originX) / this.tileWidth),
          );
          const endCol = Math.min(
            this.width - 1,
            Math.floor((nextX + width - epsX - this.originX) / this.tileWidth),
          );
          sweepRight: for (let col = startCol; col <= endCol; col++) {
            for (let row = minRow; row <= maxRow; row++) {
              if (this.isSolidTile(col, row)) {
                nextX = this.originX + col * this.tileWidth - width;
                hitWallRight = true;
                break sweepRight;
              }
            }
          }
        } else {
          const startCol = Math.min(
            this.width - 1,
            Math.floor((x + epsX - this.originX) / this.tileWidth),
          );
          const endCol = Math.max(0, Math.floor((nextX + epsX - this.originX) / this.tileWidth));
          sweepLeft: for (let col = startCol; col >= endCol; col--) {
            for (let row = minRow; row <= maxRow; row++) {
              if (this.isSolidTile(col, row)) {
                nextX = this.originX + (col + 1) * this.tileWidth;
                hitWallLeft = true;
                break sweepLeft;
              }
            }
          }
        }
      }
    }

    if (dy !== 0 && width > 0 && height > 0 && this.width > 0 && this.height > 0) {
      const minCol = Math.max(0, Math.floor((nextX + epsX - this.originX) / this.tileWidth));
      const maxCol = Math.min(
        this.width - 1,
        Math.floor((nextX + width - epsX - this.originX) / this.tileWidth),
      );

      if (minCol <= maxCol) {
        if (dy > 0) {
          const startRow = Math.max(
            0,
            Math.floor((y + height - epsY - this.originY) / this.tileHeight),
          );
          const endRow = Math.min(
            this.height - 1,
            Math.floor((nextY + height - epsY - this.originY) / this.tileHeight),
          );
          sweepDown: for (let row = startRow; row <= endRow; row++) {
            for (let col = minCol; col <= maxCol; col++) {
              if (this.isSolidTile(col, row)) {
                nextY = this.originY + row * this.tileHeight - height;
                grounded = true;
                break sweepDown;
              }
            }
          }
        } else {
          const startRow = Math.min(
            this.height - 1,
            Math.floor((y + epsY - this.originY) / this.tileHeight),
          );
          const endRow = Math.max(0, Math.floor((nextY + epsY - this.originY) / this.tileHeight));
          sweepUp: for (let row = startRow; row >= endRow; row--) {
            for (let col = minCol; col <= maxCol; col++) {
              if (this.isSolidTile(col, row)) {
                nextY = this.originY + (row + 1) * this.tileHeight;
                hitCeiling = true;
                break sweepUp;
              }
            }
          }
        }
      }
    }

    return {
      x: nextX,
      y: nextY,
      grounded,
      hitCeiling,
      hitWallLeft,
      hitWallRight,
    };
  }
}

export class TilemapRenderer {
  private readonly pool: Entity[] = [];
  private boundWorld: World | undefined;

  constructor(readonly tilemap: Tilemap2D) {}

  get activeCount(): number {
    return this.pool.length;
  }

  private assertWorld(world: World): void {
    if (this.boundWorld !== undefined && this.boundWorld !== world) {
      throw new Error('TilemapRenderer is already bound to another World; call dispose(world) first');
    }
  }

  sync(world: World, viewport: TilemapViewport): number {
    this.assertWorld(world);
    if (viewport.width <= 0 || viewport.height <= 0) {
      this.dispose(world);
      return 0;
    }

    this.boundWorld = world;

    const { width, height, tileWidth, tileHeight, originX, originY, tileset, layers } =
      this.tilemap;
    const minCol = Math.max(0, Math.floor((viewport.x - originX) / tileWidth));
    const maxCol = Math.min(
      width - 1,
      Math.ceil((viewport.x + viewport.width - originX) / tileWidth) - 1,
    );
    const minRow = Math.max(0, Math.floor((viewport.y - originY) / tileHeight));
    const maxRow = Math.min(
      height - 1,
      Math.ceil((viewport.y + viewport.height - originY) / tileHeight) - 1,
    );

    let active = 0;

    if (minCol <= maxCol && minRow <= maxRow) {
      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l]!;
        if (layer.visible === false) continue;
        const layerOrder = layer.layer ?? 0;
        const layerOpacity = layer.opacity;

        for (let row = minRow; row <= maxRow; row++) {
          const rowOffset = row * width;
          const worldY = originY + row * tileHeight;
          for (let col = minCol; col <= maxCol; col++) {
            const gid = layer.data[rowOffset + col] ?? 0;
            if (gid === 0) continue;
            const frame = this.tilemap.getTileFrame(gid);
            if (!frame) continue;

            let entity = this.pool[active];
            if (!entity || !world.isAlive(entity)) {
              entity = world.create();
              this.pool[active] = entity;
            }

            const worldX = originX + col * tileWidth;
            const transform = world.get(entity, Transform2D);
            if (transform) {
              transform.x = worldX;
              transform.y = worldY;
            } else {
              world.set(entity, Transform2D, { x: worldX, y: worldY });
            }

            const existingSprite = world.get(entity, Sprite2D);
            if (existingSprite) {
              existingSprite.image = tileset.image;
              existingSprite.width = tileWidth;
              existingSprite.height = tileHeight;
              existingSprite.frame = frame;
              existingSprite.anchorX = 0;
              existingSprite.anchorY = 0;
              existingSprite.layer = layerOrder;
              if (layerOpacity !== undefined) {
                existingSprite.opacity = layerOpacity;
              } else {
                delete existingSprite.opacity;
              }
            } else {
              const sprite: Sprite = {
                image: tileset.image,
                width: tileWidth,
                height: tileHeight,
                frame,
                anchorX: 0,
                anchorY: 0,
                layer: layerOrder,
              };
              if (layerOpacity !== undefined) {
                sprite.opacity = layerOpacity;
              }
              world.set(entity, Sprite2D, sprite);
            }

            active++;
          }
        }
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

    return active;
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
