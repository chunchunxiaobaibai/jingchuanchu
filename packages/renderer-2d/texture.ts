export type TextureFilter2D = 'nearest' | 'linear';

export interface TextureRect2D {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TexturePixelBuffer2D {
  readonly data: Uint8Array | Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export type PortableTextureSource =
  | HTMLImageElement
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas
  | ImageData
  | TexturePixelBuffer2D;

export type TextureSourceKind = 'image' | 'bitmap' | 'canvas' | 'offscreen-canvas' | 'pixels';

export interface TextureSourceInfo {
  readonly kind: TextureSourceKind;
  readonly width: number;
  readonly height: number;
}

export type TextureDirtyUpdate2D = TextureRect2D | 'full';

/**
 * Backend-agnostic logical texture view shared by Texture2D and future RenderTarget2D.
 * Physical GPU handles must never be stored on logical views (ADR-03).
 */
export interface TextureView2D {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly filter: TextureFilter2D;
  readonly version: number;
  readonly disposed: boolean;
}

export interface Texture2DOptions {
  /** Sampling mode for backends. Defaults to 'linear' for 0.6.0 compatibility. */
  readonly filter?: TextureFilter2D;
  readonly label?: string;
}

interface DirtyHistoryEntry {
  readonly version: number;
  readonly rect: TextureDirtyUpdate2D;
}

// 限制有界变更日志长度，既支持多 Surface 独立增量上传又避免无界增长。
const MAX_DIRTY_HISTORY = 16;
let nextTextureId = 1;

function assertPositiveIntegerDimension(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(message);
  }
  return value;
}

function isRgbaByteView(value: unknown): value is Uint8Array | Uint8ClampedArray {
  if (!ArrayBuffer.isView(value)) return false;
  const tag = Object.prototype.toString.call(value);
  return tag === '[object Uint8Array]' || tag === '[object Uint8ClampedArray]';
}

function validatePixelBuffer(record: Record<string, unknown>): TextureSourceInfo {
  const width = assertPositiveIntegerDimension(
    record.width,
    'Texture source is not ready or has no pixels',
  );
  const height = assertPositiveIntegerDimension(
    record.height,
    'Texture source is not ready or has no pixels',
  );
  const requiredBytes = width * height * 4;
  if (!Number.isSafeInteger(requiredBytes)) {
    throw new RangeError('Texture pixel buffer dimensions exceed safe integer range');
  }
  const data = record.data;
  if (!isRgbaByteView(data) || data.byteLength < requiredBytes) {
    throw new RangeError(
      `Texture pixel buffer requires at least ${requiredBytes} RGBA bytes for ${width}x${height}`,
    );
  }
  return { kind: 'pixels', width, height };
}

function validateFilter(filter: TextureFilter2D | undefined): TextureFilter2D {
  if (filter === undefined) return 'linear';
  if (filter !== 'nearest' && filter !== 'linear') {
    throw new RangeError(`Invalid Texture2D filter '${String(filter)}'; expected 'nearest' or 'linear'`);
  }
  return filter;
}

function validateDirtyRect(
  rect: TextureRect2D,
  width: number,
  height: number,
): TextureRect2D {
  if (!rect || typeof rect !== 'object') {
    throw new TypeError('Invalid Texture2D dirtyRect');
  }
  const { x, y, width: rectWidth, height: rectHeight } = rect;
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(rectWidth) ||
    !Number.isInteger(rectHeight)
  ) {
    throw new RangeError('Texture2D dirtyRect coordinates and dimensions must be integers');
  }
  if (x < 0 || y < 0 || rectWidth <= 0 || rectHeight <= 0) {
    throw new RangeError('Texture2D dirtyRect must have non-negative origin and positive size');
  }
  if (x + rectWidth > width || y + rectHeight > height) {
    throw new RangeError(
      `Texture2D dirtyRect (${x}, ${y}, ${rectWidth}x${rectHeight}) exceeds texture bounds (${width}x${height})`,
    );
  }
  return Object.freeze({ x, y, width: rectWidth, height: rectHeight });
}

function unionRect(a: TextureRect2D, b: TextureRect2D): TextureRect2D {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return Object.freeze({ x: minX, y: minY, width: maxX - minX, height: maxY - minY });
}

/**
 * Validates and inspects a portable CPU/DOM texture source without exposing GPU handles.
 * Rejects physical GPU objects (e.g. WebGLTexture, GPUTexture) and unsupported sources.
 */
export function inspectTextureSource(source: PortableTextureSource): TextureSourceInfo {
  if (!source || typeof source !== 'object') {
    throw new TypeError('Unsupported portable texture source');
  }
  const tag = Object.prototype.toString.call(source);
  const record = source as unknown as Record<string, unknown>;
  switch (tag) {
    case '[object HTMLImageElement]': {
      const width = assertPositiveIntegerDimension(
        record.naturalWidth,
        'Texture source is not ready or has no pixels',
      );
      const height = assertPositiveIntegerDimension(
        record.naturalHeight,
        'Texture source is not ready or has no pixels',
      );
      return { kind: 'image', width, height };
    }
    case '[object ImageBitmap]': {
      const width = assertPositiveIntegerDimension(
        record.width,
        'Texture source is not ready or has no pixels',
      );
      const height = assertPositiveIntegerDimension(
        record.height,
        'Texture source is not ready or has no pixels',
      );
      return { kind: 'bitmap', width, height };
    }
    case '[object HTMLCanvasElement]': {
      const width = assertPositiveIntegerDimension(
        record.width,
        'Texture source is not ready or has no pixels',
      );
      const height = assertPositiveIntegerDimension(
        record.height,
        'Texture source is not ready or has no pixels',
      );
      return { kind: 'canvas', width, height };
    }
    case '[object OffscreenCanvas]': {
      const width = assertPositiveIntegerDimension(
        record.width,
        'Texture source is not ready or has no pixels',
      );
      const height = assertPositiveIntegerDimension(
        record.height,
        'Texture source is not ready or has no pixels',
      );
      return { kind: 'offscreen-canvas', width, height };
    }
    case '[object ImageData]':
      return validatePixelBuffer(record);
    default:
      if (isRgbaByteView(record.data)) {
        return validatePixelBuffer(record);
      }
      throw new TypeError('Unsupported portable texture source');
  }
}

/**
 * Logical 2D texture resource decoupled from any physical WebGL/WebGPU/Canvas surface.
 * Backends track their own GPU texture cache keyed by Texture2D id and synced version.
 */
export class Texture2D implements TextureView2D {
  readonly id: number;
  readonly label: string | undefined;
  readonly filter: TextureFilter2D;

  private _source: PortableTextureSource | undefined;
  private _sourceKind: TextureSourceKind;
  private _width: number;
  private _height: number;
  private _version = 1;
  private _disposed = false;
  private readonly dirtyHistory: DirtyHistoryEntry[] = [];
  private readonly disposeListeners = new Set<() => void>();

  constructor(source: PortableTextureSource, options: Texture2DOptions = {}) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('Invalid Texture2D options');
    }
    const info = inspectTextureSource(source);
    const filter = validateFilter(options.filter);
    this.id = nextTextureId++;
    this.label = options.label;
    this.filter = filter;
    this._source = source;
    this._sourceKind = info.kind;
    this._width = info.width;
    this._height = info.height;
  }

  get source(): PortableTextureSource {
    if (this._disposed || this._source === undefined) {
      throw new Error('Cannot access source of a disposed Texture2D');
    }
    return this._source;
  }

  get sourceKind(): TextureSourceKind {
    return this._sourceKind;
  }

  get width(): number {
    return this._width;
  }

  get height(): number {
    return this._height;
  }

  get version(): number {
    return this._version;
  }

  get disposed(): boolean {
    return this._disposed;
  }

  /**
   * Marks the full texture or a validated sub-region dirty and increments version.
   * Full updates also refresh dimensions when backed by a resizable canvas source.
   */
  update(dirtyRect?: TextureRect2D): void {
    if (this._disposed || this._source === undefined) {
      throw new Error('Cannot update a disposed Texture2D');
    }
    const info = inspectTextureSource(this._source);
    let recorded: TextureDirtyUpdate2D = 'full';
    if (dirtyRect !== undefined) {
      if (info.width !== this._width || info.height !== this._height) {
        throw new Error('Texture2D source dimensions changed; call update() without dirtyRect');
      }
      recorded = validateDirtyRect(dirtyRect, this._width, this._height);
    } else {
      this._sourceKind = info.kind;
      this._width = info.width;
      this._height = info.height;
    }

    this._version++;
    if (recorded === 'full') {
      // 全量更新覆盖之前的局部脏区，仅需保留当前全量标记供滞后表面查询。
      this.dirtyHistory.length = 0;
    } else if (this.dirtyHistory.length >= MAX_DIRTY_HISTORY) {
      this.dirtyHistory.shift();
    }
    this.dirtyHistory.push({ version: this._version, rect: recorded });
  }

  /**
   * Returns the merged dirty region needed to bring a surface from syncedVersion to version,
   * `'full'` when a full upload is required, or `undefined` if already up to date.
   */
  getDirtyRectSince(syncedVersion: number): TextureDirtyUpdate2D | undefined {
    if (this._disposed) {
      throw new Error('Cannot inspect a disposed Texture2D');
    }
    if (syncedVersion === this._version) return undefined;
    if (!Number.isInteger(syncedVersion) || syncedVersion <= 0 || syncedVersion > this._version) {
      return 'full';
    }
    const delta = this._version - syncedVersion;
    if (delta > this.dirtyHistory.length) return 'full';
    const startIndex = this.dirtyHistory.length - delta;
    if (this.dirtyHistory[startIndex]?.version !== syncedVersion + 1) return 'full';

    let merged: TextureRect2D | undefined;
    for (let i = startIndex; i < this.dirtyHistory.length; i++) {
      const entry = this.dirtyHistory[i]!;
      if (entry.rect === 'full') return 'full';
      merged = merged ? unionRect(merged, entry.rect) : entry.rect;
    }
    return merged ?? 'full';
  }

  /** Subscribes to disposal so each rendering surface can release its own GPU texture. */
  onDispose(listener: () => void): () => void {
    if (this._disposed) {
      throw new Error('Cannot subscribe to a disposed Texture2D');
    }
    this.disposeListeners.add(listener);
    return () => {
      this.disposeListeners.delete(listener);
    };
  }

  /** Releases the logical texture and notifies subscribed surfaces idempotently. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._source = undefined;
    this.dirtyHistory.length = 0;

    const listeners = Array.from(this.disposeListeners);
    this.disposeListeners.clear();
    const errors: unknown[] = [];
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Texture2D dispose listeners failed');
  }
}

export function createTexture2D(
  source: PortableTextureSource,
  options?: Texture2DOptions,
): Texture2D {
  return new Texture2D(source, options);
}

export function isTexture2D(value: unknown): value is Texture2D {
  return value instanceof Texture2D;
}
