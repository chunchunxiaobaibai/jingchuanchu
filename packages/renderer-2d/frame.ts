import type { Camera2D } from './features.js';
import {
  createTexture2D,
  type PortableTextureSource,
  type Texture2D,
  type Texture2DOptions,
  type TextureFilter2D,
  type TextureView2D,
} from './texture.js';
import {
  RenderList2D,
  resolveCompositeBlendState2D,
  type CompositeMode2D,
} from './render-list.js';
import { parseColor2D, type ParsedColor2D } from './color.js';

export interface RenderTargetSpec {
  /** Fixed pixel width; must be paired with `height`. */
  readonly width?: number;
  /** Fixed pixel height; must be paired with `width`. */
  readonly height?: number;
  /** Relative scale against the active renderer viewport (e.g. 1 for WorldTarget, 0.5 for LightTarget). */
  readonly scale?: number;
  /** Sampling filter when this target is sampled as a sprite or composited. Defaults to 'linear'. */
  readonly filter?: TextureFilter2D;
  readonly label?: string;
}

export type RenderTargetRef2D = RenderTarget2D | 'screen';

export interface RenderPassOptions {
  readonly target?: RenderTargetRef2D;
  readonly camera?: Camera2D;
  /**
   * Clear color string before rendering this pass, or `false` to preserve previous target contents.
   * Omitting both `clear` and `loadOp` preserves existing target contents (`loadOp: 'load'`).
   */
  readonly clear?: string | false;
  /** Explicit load operation for GPU render passes ('clear' | 'load'). */
  readonly loadOp?: 'clear' | 'load';
}

export interface RenderPass2D {
  readonly target: RenderTargetRef2D;
  readonly camera: Camera2D | undefined;
  readonly loadOp: 'clear' | 'load';
  readonly clearColor: string | undefined;
  readonly clearRgba: ParsedColor2D | undefined;
  readonly list: RenderList2D;
}

export interface CompositeOptions {
  readonly source: RenderTarget2D;
  readonly target?: RenderTargetRef2D;
  readonly mode: CompositeMode2D;
  readonly opacity?: number;
  readonly tint?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly clear?: string | false;
  readonly loadOp?: 'clear' | 'load';
}

export interface CompositeOperation2D {
  readonly kind: 'composite';
  readonly source: RenderTarget2D;
  readonly target: RenderTargetRef2D;
  readonly mode: CompositeMode2D;
  readonly opacity: number;
  readonly tint: string | undefined;
  readonly x: number | undefined;
  readonly y: number | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly loadOp: 'clear' | 'load';
  readonly clearColor: string | undefined;
  readonly clearRgba: ParsedColor2D | undefined;
}

export interface PassOperation2D {
  readonly kind: 'pass';
  readonly pass: RenderPass2D;
}

export type FrameOperation2D = PassOperation2D | CompositeOperation2D;

/** Borrowed frame handle valid only for the duration of a single `renderFrame()` callback (ADR-04). */
export interface Frame2D {
  pass(options: RenderPassOptions, draw: (list: RenderList2D) => void): void;
  composite(options: CompositeOptions): void;
  isValid(target: RenderTarget2D): boolean;
}

/** Scene-scoped logical graphics resource allocator decoupled from physical GPU surfaces (ADR-03/04). */
export interface SceneGraphics2D {
  readonly disposed: boolean;
  readonly textureCount: number;
  readonly targetCount: number;
  createTexture(source: PortableTextureSource, options?: Texture2DOptions): Texture2D;
  createTarget(spec?: RenderTargetSpec): RenderTarget2D;
  dispose(): void;
}

// 使用负数 ID 命名空间与 Texture2D 正数 ID 物理隔离，彻底杜绝缓存键冲突。
let nextRenderTargetId = -1;

function validateTargetFilter(filter: TextureFilter2D | undefined): TextureFilter2D {
  if (filter === undefined) return 'linear';
  if (filter !== 'nearest' && filter !== 'linear') {
    throw new RangeError(
      `Invalid RenderTarget2D filter '${String(filter)}'; expected 'nearest' or 'linear'`,
    );
  }
  return filter;
}

function assertPositiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`Invalid RenderTarget2D ${label}; expected a positive integer`);
  }
  return value;
}

/**
 * Logical 2D offscreen render target decoupled from physical Canvas/WebGL2/WebGPU surfaces (ADR-04).
 * Implements TextureView2D so it can be sampled both by `frame.composite()` and `list.sprite()`.
 */
export class RenderTarget2D implements TextureView2D {
  readonly id: number;
  readonly label: string | undefined;
  readonly filter: TextureFilter2D;
  readonly scale: number | undefined;

  private _fixedWidth: number | undefined;
  private _fixedHeight: number | undefined;
  private _width: number;
  private _height: number;
  private _version = 1;
  private _disposed = false;
  private readonly disposeListeners = new Set<() => void>();

  constructor(spec: RenderTargetSpec = {}) {
    if (!spec || typeof spec !== 'object') {
      throw new TypeError('Invalid RenderTargetSpec');
    }
    const filter = validateTargetFilter(spec.filter);
    const hasWidth = spec.width !== undefined;
    const hasHeight = spec.height !== undefined;
    if (hasWidth !== hasHeight) {
      throw new RangeError('RenderTargetSpec requires both width and height when specifying fixed dimensions');
    }

    let fixedWidth: number | undefined;
    let fixedHeight: number | undefined;
    let scale: number | undefined;

    if (hasWidth && hasHeight) {
      fixedWidth = assertPositiveInteger(spec.width!, 'width');
      fixedHeight = assertPositiveInteger(spec.height!, 'height');
      if (spec.scale !== undefined) {
        if (!Number.isFinite(spec.scale) || spec.scale <= 0) {
          throw new RangeError('Invalid RenderTarget2D scale; expected a positive finite number');
        }
        scale = spec.scale;
      }
    } else {
      const resolvedScale = spec.scale ?? 1;
      if (!Number.isFinite(resolvedScale) || resolvedScale <= 0) {
        throw new RangeError('Invalid RenderTarget2D scale; expected a positive finite number');
      }
      scale = resolvedScale;
    }

    this.id = nextRenderTargetId--;
    this.label = spec.label;
    this.filter = filter;
    this._fixedWidth = fixedWidth;
    this._fixedHeight = fixedHeight;
    this.scale = scale;
    this._width = fixedWidth ?? 0;
    this._height = fixedHeight ?? 0;
  }

  get fixedWidth(): number | undefined {
    return this._fixedWidth;
  }

  get fixedHeight(): number | undefined {
    return this._fixedHeight;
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

  /** Resizes this logical target to fixed pixel dimensions and increments its version. */
  resize(width: number, height: number): void {
    if (this._disposed) {
      throw new Error('Cannot resize a disposed RenderTarget2D');
    }
    const nextWidth = assertPositiveInteger(width, 'width');
    const nextHeight = assertPositiveInteger(height, 'height');
    if (
      this._fixedWidth === nextWidth &&
      this._fixedHeight === nextHeight &&
      this._width === nextWidth &&
      this._height === nextHeight
    ) {
      return;
    }
    this._fixedWidth = nextWidth;
    this._fixedHeight = nextHeight;
    this._width = nextWidth;
    this._height = nextHeight;
    this._version++;
  }

  /**
   * Computes pixel buffer dimensions and logical coordinate extent for a given renderer viewport.
   * Scaled targets (e.g. half-res LightTarget with scale=0.5) keep the screen's logical extent
   * so world/camera coordinates align seamlessly with full-res WorldTarget.
   */
  resolveDimensions(
    logicalViewportWidth: number,
    logicalViewportHeight: number,
    pixelRatio = 1,
  ): {
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    readonly logicalWidth: number;
    readonly logicalHeight: number;
  } {
    if (this._disposed) {
      throw new Error('Cannot resolve dimensions for a disposed RenderTarget2D');
    }
    if (this.fixedWidth !== undefined && this.fixedHeight !== undefined) {
      this._width = this.fixedWidth;
      this._height = this.fixedHeight;
      return {
        pixelWidth: this.fixedWidth,
        pixelHeight: this.fixedHeight,
        logicalWidth: this.fixedWidth,
        logicalHeight: this.fixedHeight,
      };
    }
    const factor = this.scale ?? 1;
    const pixelWidth = Math.max(1, Math.round(logicalViewportWidth * pixelRatio * factor));
    const pixelHeight = Math.max(1, Math.round(logicalViewportHeight * pixelRatio * factor));
    this._width = pixelWidth;
    this._height = pixelHeight;
    return {
      pixelWidth,
      pixelHeight,
      logicalWidth: logicalViewportWidth,
      logicalHeight: logicalViewportHeight,
    };
  }

  /** Marks cached surface contents stale so `frame.isValid(target)` returns false until redrawn. */
  invalidate(): void {
    if (this._disposed) {
      throw new Error('Cannot invalidate a disposed RenderTarget2D');
    }
    this._version++;
  }

  /** Subscribes to disposal so each physical surface can release its backing FBO/GPUTexture/Canvas. */
  onDispose(listener: () => void): () => void {
    if (this._disposed) {
      throw new Error('Cannot subscribe to a disposed RenderTarget2D');
    }
    this.disposeListeners.add(listener);
    return () => {
      this.disposeListeners.delete(listener);
    };
  }

  /** Disposes this logical target and notifies subscribed physical surfaces idempotently. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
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
    if (errors.length > 1) {
      throw new AggregateError(errors, 'RenderTarget2D dispose listeners failed');
    }
  }
}

export function createRenderTarget2D(spec?: RenderTargetSpec): RenderTarget2D {
  return new RenderTarget2D(spec);
}

export function isRenderTarget2D(value: unknown): value is RenderTarget2D {
  return value instanceof RenderTarget2D;
}

export function createSceneGraphics2D(): SceneGraphics2D {
  const textures = new Set<Texture2D>();
  const targets = new Set<RenderTarget2D>();
  let disposed = false;

  const assertOpen = () => {
    if (disposed) {
      throw new Error('Cannot allocate resources on a disposed SceneGraphics2D');
    }
  };

  return {
    get disposed() {
      return disposed;
    },
    get textureCount() {
      return textures.size;
    },
    get targetCount() {
      return targets.size;
    },
    createTexture(source, options) {
      assertOpen();
      const texture = createTexture2D(source, options);
      textures.add(texture);
      texture.onDispose(() => {
        textures.delete(texture);
      });
      return texture;
    },
    createTarget(spec) {
      assertOpen();
      const target = createRenderTarget2D(spec);
      targets.add(target);
      target.onDispose(() => {
        targets.delete(target);
      });
      return target;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors: unknown[] = [];
      for (const texture of Array.from(textures)) {
        try {
          texture.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      textures.clear();
      for (const target of Array.from(targets)) {
        try {
          target.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      targets.clear();
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, 'SceneGraphics2D dispose failed');
      }
    },
  };
}

export function resolveRenderPassLoadOp(
  clear: string | false | undefined,
  loadOp: 'clear' | 'load' | undefined,
): {
  readonly loadOp: 'clear' | 'load';
  readonly clearColor: string | undefined;
  readonly clearRgba: ParsedColor2D | undefined;
} {
  if (loadOp !== undefined && loadOp !== 'clear' && loadOp !== 'load') {
    throw new RangeError(`Invalid render pass loadOp '${String(loadOp)}'; expected 'clear' or 'load'`);
  }
  if (clear === false && loadOp === 'clear') {
    throw new RangeError("RenderPassOptions cannot combine clear: false with loadOp: 'clear'");
  }
  if (typeof clear === 'string' && loadOp === 'load') {
    throw new RangeError("RenderPassOptions cannot combine a clear color with loadOp: 'load'");
  }
  if (typeof clear === 'string') {
    return {
      loadOp: 'clear',
      clearColor: clear,
      clearRgba: parseColor2D(clear),
    };
  }
  if (loadOp === 'clear') {
    return {
      loadOp: 'clear',
      clearColor: 'transparent',
      clearRgba: [0, 0, 0, 0],
    };
  }
  return {
    loadOp: 'load',
    clearColor: undefined,
    clearRgba: undefined,
  };
}

/**
 * Runs a user `renderFrame(frame => ...)` callback under a strict single-frame borrow guard
 * and returns the ordered pass/composite operations to execute on the physical backend.
 */
export function recordFrame2D(
  checkTargetValid: (target: RenderTarget2D) => boolean,
  draw: (frame: Frame2D) => void,
): FrameOperation2D[] {
  const operations: FrameOperation2D[] = [];
  const writtenInFrame = new Set<RenderTarget2D>();
  let active = true;

  const assertActive = () => {
    if (!active) {
      throw new Error('Frame2D cannot be used outside renderFrame()');
    }
  };

  const frame: Frame2D = {
    pass(options: RenderPassOptions, buildList: (list: RenderList2D) => void): void {
      assertActive();
      const target: RenderTargetRef2D = options?.target ?? 'screen';
      if (target !== 'screen') {
        if (!isRenderTarget2D(target)) {
          throw new TypeError("RenderPassOptions.target must be a RenderTarget2D or 'screen'");
        }
        if (target.disposed) {
          throw new Error('Cannot render into a disposed RenderTarget2D');
        }
      }
      const { loadOp, clearColor, clearRgba } = resolveRenderPassLoadOp(
        options?.clear,
        options?.loadOp,
      );
      const list = new RenderList2D();
      buildList(list);
      if (target !== 'screen') {
        writtenInFrame.add(target);
      }
      operations.push({
        kind: 'pass',
        pass: {
          target,
          camera: options?.camera,
          loadOp,
          clearColor,
          clearRgba,
          list,
        },
      });
    },

    composite(options: CompositeOptions): void {
      assertActive();
      if (!options || !isRenderTarget2D(options.source)) {
        throw new TypeError('CompositeOptions.source must be a RenderTarget2D');
      }
      if (options.source.disposed) {
        throw new Error('Cannot composite from a disposed RenderTarget2D');
      }
      const target: RenderTargetRef2D = options.target ?? 'screen';
      if (target !== 'screen') {
        if (!isRenderTarget2D(target)) {
          throw new TypeError("CompositeOptions.target must be a RenderTarget2D or 'screen'");
        }
        if (target.disposed) {
          throw new Error('Cannot composite into a disposed RenderTarget2D');
        }
      }
      if (target === options.source) {
        throw new Error('Cannot composite a RenderTarget2D into itself');
      }
      resolveCompositeBlendState2D(options.mode);
      const rawOpacity = options.opacity ?? 1;
      const opacity = Number.isNaN(rawOpacity) ? 1 : Math.max(0, Math.min(1, rawOpacity));
      const { loadOp, clearColor, clearRgba } = resolveRenderPassLoadOp(
        options.clear,
        options.loadOp,
      );
      if (target !== 'screen') {
        writtenInFrame.add(target);
      }
      operations.push({
        kind: 'composite',
        source: options.source,
        target,
        mode: options.mode,
        opacity,
        tint: options.tint,
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
        loadOp,
        clearColor,
        clearRgba,
      });
    },

    isValid(target: RenderTarget2D): boolean {
      assertActive();
      if (!isRenderTarget2D(target) || target.disposed) return false;
      if (writtenInFrame.has(target)) return true;
      return checkTargetValid(target);
    },
  };

  try {
    draw(frame);
  } finally {
    active = false;
  }
  return operations;
}
