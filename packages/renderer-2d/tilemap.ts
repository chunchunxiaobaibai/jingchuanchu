import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Sprite2D,
  Transform2D,
  inverse,
  transformPoint,
  type Camera2D,
  type Matrix2D,
  type Sprite,
  type SpriteFrame,
} from './features.js';
import type { PortableTextureSource, TextureView2D } from './texture.js';

export const DEFAULT_TILEMAP_CHUNK_SIZE = 16;

export type TilemapRenderMode = 'entities' | 'native';

export interface TilemapCullViewport {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
}

export interface TilemapRenderOptions {
  readonly camera?: Camera2D;
  readonly viewport?: TilemapCullViewport;
}

export interface TilemapSyncOptions {
  readonly mode?: TilemapRenderMode;
  readonly chunkSize?: number;
  readonly camera?: Camera2D;
  readonly texture?: CanvasImageSource | TextureView2D | PortableTextureSource;
}

export interface TilemapRenderLayerOptions {
  readonly layerIndex?: number;
  readonly layerName?: string;
  readonly chunkSize?: number;
  readonly texture?: CanvasImageSource | TextureView2D | PortableTextureSource;
}

export interface TilemapChunkEntry {
  readonly col: number;
  readonly row: number;
  readonly gid: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
}

export interface TilemapChunk2D {
  readonly cx: number;
  readonly cy: number;
  readonly startCol: number;
  readonly startRow: number;
  readonly endCol: number;
  readonly endRow: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly dirty: boolean;
  readonly version: number;
  readonly entries: readonly TilemapChunkEntry[];
}

export interface TilemapSpriteOptions {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly frame: SpriteFrame;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly layer: number;
  readonly opacity?: number;
}

/** Structural sink compatible with RenderList2D without coupling to render-list.ts. */
export interface TilemapSpriteSink {
  sprite(
    texture: CanvasImageSource | TextureView2D | PortableTextureSource,
    options: TilemapSpriteOptions,
  ): void;
}

export interface TilemapDrawCommand {
  readonly cx: number;
  readonly cy: number;
  readonly layerIndex: number;
  readonly layerName: string;
  readonly layer: number;
  readonly opacity?: number;
  readonly texture: CanvasImageSource | TextureView2D | PortableTextureSource;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly entries: readonly TilemapChunkEntry[];
}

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

interface MutableTilemapChunk {
  readonly cx: number;
  readonly cy: number;
  readonly startCol: number;
  readonly startRow: number;
  readonly endCol: number;
  readonly endRow: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  dirty: boolean;
  version: number;
  entries: TilemapChunkEntry[];
}

function isChunkVisibleInScreen(
  matrix: Matrix2D,
  chunk: MutableTilemapChunk,
  vx: number,
  vy: number,
  vw: number,
  vh: number,
): boolean {
  const [a, b, c, d, tx, ty] = matrix;
  const x0 = a * chunk.minX + c * chunk.minY + tx;
  const y0 = b * chunk.minX + d * chunk.minY + ty;
  const x1 = a * chunk.maxX + c * chunk.minY + tx;
  const y1 = b * chunk.maxX + d * chunk.minY + ty;
  const x2 = a * chunk.minX + c * chunk.maxY + tx;
  const y2 = b * chunk.minX + d * chunk.maxY + ty;
  const x3 = a * chunk.maxX + c * chunk.maxY + tx;
  const y3 = b * chunk.maxX + d * chunk.maxY + ty;
  const minX = Math.min(x0, x1, x2, x3);
  const maxX = Math.max(x0, x1, x2, x3);
  const minY = Math.min(y0, y1, y2, y3);
  const maxY = Math.max(y0, y1, y2, y3);
  return maxX > vx && minX < vx + vw && maxY > vy && minY < vy + vh;
}

/**
 * Native chunked render layer for a single Tilemap2D layer.
 * Partitions tiles into fixed-size chunks (default 16x16) and never creates ECS entities.
 */
export class TilemapRenderLayer {
  readonly layerIndex: number;
  readonly layerName: string;
  readonly chunkSize: number;
  readonly chunksX: number;
  readonly chunksY: number;
  readonly texture: CanvasImageSource | TextureView2D | PortableTextureSource;

  private readonly layerData: TileLayerData;
  private readonly chunks: MutableTilemapChunk[];
  private dirtyCount = 0;

  constructor(
    readonly tilemap: Tilemap2D,
    options?: TilemapRenderLayerOptions,
  ) {
    const chunkSize = options?.chunkSize ?? DEFAULT_TILEMAP_CHUNK_SIZE;
    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new RangeError('Invalid tilemap chunkSize; expected a positive integer');
    }

    let resolvedIndex: number;
    if (options?.layerName !== undefined) {
      resolvedIndex = tilemap.layers.findIndex((layer) => layer.name === options.layerName);
      if (resolvedIndex < 0) {
        throw new Error(`Tilemap layer '${options.layerName}' not found`);
      }
    } else {
      resolvedIndex = options?.layerIndex ?? 0;
      if (
        !Number.isInteger(resolvedIndex) ||
        resolvedIndex < 0 ||
        resolvedIndex >= tilemap.layers.length
      ) {
        throw new RangeError(`Invalid tilemap layerIndex ${String(resolvedIndex)}`);
      }
    }

    const layerData = tilemap.layers[resolvedIndex]!;
    this.layerIndex = resolvedIndex;
    this.layerName = layerData.name;
    this.chunkSize = chunkSize;
    this.layerData = layerData;
    this.texture = options?.texture ?? tilemap.tileset.image;

    this.chunksX = tilemap.width > 0 ? Math.ceil(tilemap.width / chunkSize) : 0;
    this.chunksY = tilemap.height > 0 ? Math.ceil(tilemap.height / chunkSize) : 0;
    this.chunks = new Array<MutableTilemapChunk>(this.chunksX * this.chunksY);

    for (let cy = 0; cy < this.chunksY; cy++) {
      const startRow = cy * chunkSize;
      const endRow = Math.min(tilemap.height, startRow + chunkSize);
      const minY = tilemap.originY + startRow * tilemap.tileHeight;
      const maxY = tilemap.originY + endRow * tilemap.tileHeight;
      for (let cx = 0; cx < this.chunksX; cx++) {
        const startCol = cx * chunkSize;
        const endCol = Math.min(tilemap.width, startCol + chunkSize);
        const minX = tilemap.originX + startCol * tilemap.tileWidth;
        const maxX = tilemap.originX + endCol * tilemap.tileWidth;
        this.chunks[cy * this.chunksX + cx] = {
          cx,
          cy,
          startCol,
          startRow,
          endCol,
          endRow,
          minX,
          minY,
          maxX,
          maxY,
          dirty: true,
          version: 0,
          entries: [],
        };
      }
    }
    this.dirtyCount = this.chunks.length;
    // 构造期完成首次分块构建，保证后续单格写入时 dirtyChunkCount 精确反映增量脏块。
    this.rebuildDirtyChunks();
  }

  get chunkCount(): number {
    return this.chunks.length;
  }

  get dirtyChunkCount(): number {
    return this.dirtyCount;
  }

  get layerOrder(): number {
    return this.layerData.layer ?? 0;
  }

  get visible(): boolean {
    return this.layerData.visible !== false;
  }

  getChunk(cx: number, cy: number): TilemapChunk2D | undefined {
    if (
      !Number.isInteger(cx) ||
      !Number.isInteger(cy) ||
      cx < 0 ||
      cx >= this.chunksX ||
      cy < 0 ||
      cy >= this.chunksY
    ) {
      return undefined;
    }
    return this.chunks[cy * this.chunksX + cx];
  }

  markDirty(col: number, row: number): boolean {
    if (
      !Number.isInteger(col) ||
      !Number.isInteger(row) ||
      col < 0 ||
      col >= this.tilemap.width ||
      row < 0 ||
      row >= this.tilemap.height
    ) {
      return false;
    }
    const cx = Math.floor(col / this.chunkSize);
    const cy = Math.floor(row / this.chunkSize);
    const chunk = this.chunks[cy * this.chunksX + cx];
    if (!chunk) return false;
    if (!chunk.dirty) {
      chunk.dirty = true;
      this.dirtyCount++;
    }
    return true;
  }

  markAllDirty(): void {
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      if (!chunk.dirty) {
        chunk.dirty = true;
        this.dirtyCount++;
      }
    }
  }

  setTile(col: number, row: number, tileId: number): boolean {
    if (
      !Number.isInteger(col) ||
      !Number.isInteger(row) ||
      col < 0 ||
      col >= this.tilemap.width ||
      row < 0 ||
      row >= this.tilemap.height
    ) {
      return false;
    }
    const index = row * this.tilemap.width + col;
    if (index < 0 || index >= this.layerData.data.length) return false;
    const prev = this.layerData.data[index] ?? 0;
    if (prev === tileId) return false;
    this.tilemap.setTile(this.layerName, col, row, tileId);
    return this.markDirty(col, row);
  }

  private rebuildChunk(chunk: MutableTilemapChunk): void {
    const { width, tileWidth, tileHeight, originX, originY } = this.tilemap;
    const data = this.layerData.data;
    const entries: TilemapChunkEntry[] = [];

    for (let row = chunk.startRow; row < chunk.endRow; row++) {
      const rowOffset = row * width;
      const worldY = originY + row * tileHeight;
      for (let col = chunk.startCol; col < chunk.endCol; col++) {
        const gid = data[rowOffset + col] ?? 0;
        if (gid === 0) continue;
        const frame = this.tilemap.getTileFrame(gid);
        if (!frame) continue;
        entries.push({
          col,
          row,
          gid,
          x: originX + col * tileWidth,
          y: worldY,
          width: tileWidth,
          height: tileHeight,
          frame,
        });
      }
    }

    chunk.entries = entries;
    chunk.dirty = false;
    chunk.version++;
    this.dirtyCount--;
  }

  rebuildDirtyChunks(): number {
    if (this.dirtyCount === 0) return 0;
    let rebuilt = 0;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      if (!chunk.dirty) continue;
      this.rebuildChunk(chunk);
      rebuilt++;
    }
    return rebuilt;
  }

  private forEachVisibleChunk(
    options: TilemapRenderOptions | undefined,
    visit: (chunk: MutableTilemapChunk) => void,
  ): void {
    if (this.layerData.visible === false || this.chunks.length === 0) return;

    const camera = options?.camera;
    const viewport = options?.viewport;
    let minCx = 0;
    let maxCx = this.chunksX - 1;
    let minCy = 0;
    let maxCy = this.chunksY - 1;
    let vx = 0;
    let vy = 0;
    let vw = 0;
    let vh = 0;
    let rotatedMatrix: Matrix2D | undefined;

    if (viewport) {
      vx = viewport.x ?? 0;
      vy = viewport.y ?? 0;
      vw = viewport.width;
      vh = viewport.height;
      if (
        !Number.isFinite(vx) ||
        !Number.isFinite(vy) ||
        !Number.isFinite(vw) ||
        !Number.isFinite(vh)
      ) {
        throw new Error('Invalid tilemap viewport');
      }
      if (vw <= 0 || vh <= 0) return;

      let worldMinX = vx;
      let worldMaxX = vx + vw;
      let worldMinY = vy;
      let worldMaxY = vy + vh;

      if (camera) {
        const viewMatrix = camera.matrix;
        const inv = inverse(viewMatrix);
        const p0 = transformPoint(inv, { x: vx, y: vy });
        const p1 = transformPoint(inv, { x: vx + vw, y: vy });
        const p2 = transformPoint(inv, { x: vx, y: vy + vh });
        const p3 = transformPoint(inv, { x: vx + vw, y: vy + vh });
        worldMinX = Math.min(p0.x, p1.x, p2.x, p3.x);
        worldMaxX = Math.max(p0.x, p1.x, p2.x, p3.x);
        worldMinY = Math.min(p0.y, p1.y, p2.y, p3.y);
        worldMaxY = Math.max(p0.y, p1.y, p2.y, p3.y);
        if (camera.rotation !== 0) {
          rotatedMatrix = viewMatrix;
        }
      }

      const chunkWorldW = this.chunkSize * this.tilemap.tileWidth;
      const chunkWorldH = this.chunkSize * this.tilemap.tileHeight;
      minCx = Math.max(0, Math.floor((worldMinX - this.tilemap.originX) / chunkWorldW));
      maxCx = Math.min(
        this.chunksX - 1,
        Math.ceil((worldMaxX - this.tilemap.originX) / chunkWorldW) - 1,
      );
      minCy = Math.max(0, Math.floor((worldMinY - this.tilemap.originY) / chunkWorldH));
      maxCy = Math.min(
        this.chunksY - 1,
        Math.ceil((worldMaxY - this.tilemap.originY) / chunkWorldH) - 1,
      );
      if (minCx > maxCx || minCy > maxCy) return;
    }

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * this.chunksX;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const chunk = this.chunks[rowOffset + cx]!;
        if (rotatedMatrix && !isChunkVisibleInScreen(rotatedMatrix, chunk, vx, vy, vw, vh)) {
          continue;
        }
        // 仅重建当前进入裁剪视野的脏块，屏外脏块延迟到下次进入视野或显式 rebuild 时处理。
        if (chunk.dirty) {
          this.rebuildChunk(chunk);
        }
        if (chunk.entries.length === 0) continue;
        visit(chunk);
      }
    }
  }

  collectDrawCommands(options?: TilemapRenderOptions): TilemapDrawCommand[] {
    const commands: TilemapDrawCommand[] = [];
    const layerOrder = this.layerData.layer ?? 0;
    const opacity = this.layerData.opacity;

    this.forEachVisibleChunk(options, (chunk) => {
      const command: {
        cx: number;
        cy: number;
        layerIndex: number;
        layerName: string;
        layer: number;
        opacity?: number;
        texture: CanvasImageSource | TextureView2D | PortableTextureSource;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        entries: readonly TilemapChunkEntry[];
      } = {
        cx: chunk.cx,
        cy: chunk.cy,
        layerIndex: this.layerIndex,
        layerName: this.layerName,
        layer: layerOrder,
        texture: this.texture,
        minX: chunk.minX,
        minY: chunk.minY,
        maxX: chunk.maxX,
        maxY: chunk.maxY,
        entries: chunk.entries,
      };
      if (opacity !== undefined) command.opacity = opacity;
      commands.push(command);
    });

    return commands;
  }

  renderTo(list: TilemapSpriteSink, options?: TilemapRenderOptions): number {
    const layerOrder = this.layerData.layer ?? 0;
    const opacity = this.layerData.opacity;
    let emitted = 0;

    this.forEachVisibleChunk(options, (chunk) => {
      const entries = chunk.entries;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        const spriteOpts: {
          x: number;
          y: number;
          width: number;
          height: number;
          frame: SpriteFrame;
          anchorX: number;
          anchorY: number;
          layer: number;
          opacity?: number;
        } = {
          x: entry.x,
          y: entry.y,
          width: entry.width,
          height: entry.height,
          frame: entry.frame,
          anchorX: 0,
          anchorY: 0,
          layer: layerOrder,
        };
        if (opacity !== undefined) spriteOpts.opacity = opacity;
        list.sprite(this.texture, spriteOpts);
        emitted++;
      }
    });

    return emitted;
  }
}

export class TilemapRenderer {
  private readonly pool: Entity[] = [];
  private boundWorld: World | undefined;
  private currentMode: TilemapRenderMode = 'entities';
  private nativeLayers: TilemapRenderLayer[] | undefined;
  private nativeChunkSize: number | undefined;
  private nativeTexture: CanvasImageSource | TextureView2D | PortableTextureSource | undefined;
  private lastNativeOptions: TilemapRenderOptions | undefined;

  constructor(readonly tilemap: Tilemap2D) {}

  get activeCount(): number {
    return this.pool.length;
  }

  get mode(): TilemapRenderMode {
    return this.currentMode;
  }

  get renderLayerCount(): number {
    return this.nativeLayers?.length ?? 0;
  }

  getRenderLayer(layerIndex: number): TilemapRenderLayer | undefined {
    return this.nativeLayers?.[layerIndex];
  }

  private assertWorld(world: World): void {
    if (this.boundWorld !== undefined && this.boundWorld !== world) {
      throw new Error('TilemapRenderer is already bound to another World; call dispose(world) first');
    }
  }

  private disposeEntities(world: World): void {
    this.assertWorld(world);
    for (let i = 0; i < this.pool.length; i++) {
      const entity = this.pool[i]!;
      if (world.isAlive(entity)) world.destroy(entity);
    }
    this.pool.length = 0;
    this.boundWorld = undefined;
  }

  private ensureNativeLayers(
    chunkSize: number | undefined,
    texture: CanvasImageSource | TextureView2D | PortableTextureSource | undefined,
  ): TilemapRenderLayer[] {
    const resolvedChunkSize = chunkSize ?? DEFAULT_TILEMAP_CHUNK_SIZE;
    const resolvedTexture = texture ?? this.tilemap.tileset.image;
    if (
      this.nativeLayers &&
      this.nativeLayers.length === this.tilemap.layers.length &&
      this.nativeChunkSize === resolvedChunkSize &&
      this.nativeTexture === resolvedTexture
    ) {
      return this.nativeLayers;
    }

    const layers: TilemapRenderLayer[] = new Array(this.tilemap.layers.length);
    for (let i = 0; i < this.tilemap.layers.length; i++) {
      layers[i] = new TilemapRenderLayer(this.tilemap, {
        layerIndex: i,
        chunkSize: resolvedChunkSize,
        texture: resolvedTexture,
      });
    }
    this.nativeLayers = layers;
    this.nativeChunkSize = resolvedChunkSize;
    this.nativeTexture = resolvedTexture;
    return layers;
  }

  private getSortedNativeLayers(): TilemapRenderLayer[] {
    if (!this.nativeLayers) return [];
    return this.nativeLayers.slice().sort((a, b) => a.layerOrder - b.layerOrder);
  }

  collectDrawCommands(options?: TilemapRenderOptions): TilemapDrawCommand[] {
    if (!this.nativeLayers) return [];
    const resolvedOptions = options ?? this.lastNativeOptions;
    const sortedLayers = this.getSortedNativeLayers();
    const commands: TilemapDrawCommand[] = [];
    for (let i = 0; i < sortedLayers.length; i++) {
      const layerCommands = sortedLayers[i]!.collectDrawCommands(resolvedOptions);
      for (let j = 0; j < layerCommands.length; j++) {
        commands.push(layerCommands[j]!);
      }
    }
    return commands;
  }

  renderTo(list: TilemapSpriteSink, options?: TilemapRenderOptions): number {
    if (!this.nativeLayers) return 0;
    const resolvedOptions = options ?? this.lastNativeOptions;
    const sortedLayers = this.getSortedNativeLayers();
    let emitted = 0;
    for (let i = 0; i < sortedLayers.length; i++) {
      emitted += sortedLayers[i]!.renderTo(list, resolvedOptions);
    }
    return emitted;
  }

  sync(world: World, viewport: TilemapViewport, options?: TilemapSyncOptions): number {
    const mode = options?.mode ?? 'entities';
    if (mode === 'native') {
      if (this.pool.length > 0 || this.boundWorld !== undefined) {
        this.disposeEntities(world);
      }
      this.currentMode = 'native';
      const layers = this.ensureNativeLayers(options?.chunkSize, options?.texture);
      const renderOptions: { viewport: TilemapViewport; camera?: Camera2D } = { viewport };
      if (options?.camera !== undefined) {
        renderOptions.camera = options.camera;
      }
      this.lastNativeOptions = renderOptions;
      if (viewport.width <= 0 || viewport.height <= 0) {
        return 0;
      }
      let visibleTiles = 0;
      for (let i = 0; i < layers.length; i++) {
        const commands = layers[i]!.collectDrawCommands(renderOptions);
        for (let j = 0; j < commands.length; j++) {
          visibleTiles += commands[j]!.entries.length;
        }
      }
      return visibleTiles;
    }

    this.currentMode = 'entities';
    this.nativeLayers = undefined;
    this.nativeChunkSize = undefined;
    this.nativeTexture = undefined;
    this.lastNativeOptions = undefined;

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
    this.disposeEntities(world);
    this.currentMode = 'entities';
    this.nativeLayers = undefined;
    this.nativeChunkSize = undefined;
    this.nativeTexture = undefined;
    this.lastNativeOptions = undefined;
  }
}
