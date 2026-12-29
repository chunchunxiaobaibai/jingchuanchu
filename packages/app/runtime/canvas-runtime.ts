import {
  Cancellation,
  Scope,
  type CancellationSignal,
  type Cleanup,
  type UpdateContext,
} from '@xiaobaibaifqy/jingchuanchu-core';
import type { SceneContext } from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import type { BrowserDriver } from '@xiaobaibaifqy/jingchuanchu-browser';
import { toAbortSignal } from '@xiaobaibaifqy/jingchuanchu-browser/cancellation';
import {
  DEFAULT_MAX_PIXEL_RATIO,
  resolveRenderResolution,
} from '@xiaobaibaifqy/jingchuanchu-browser/surface';
import {
  ActiveCamera2D,
  Canvas2D,
  composeLocalMatrix2D,
  createRenderList2D,
  isTexture2D,
  RenderList2D,
  RenderTarget2D,
  type AppendWorldOptions,
  type Camera2D,
  type CompositeMode2D,
  type CompositeOptions,
  type Frame2D,
  type RenderPassOptions,
  type RenderTextureInput2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  createWebGL2Renderer,
  type WebGL2RendererOptions,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import {
  createWebGPURenderer,
  requestWebGPUDevice,
  type RequestWebGPUDeviceOptions,
  type WebGPURendererOptions,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { signal, SIGNAL, type ReadSignal } from './reactivity.js';
import { createViewport, type Viewport, type ViewportLayout } from './viewport.js';
import { createBrowserViewportDriver } from './browser-viewport.js';
import { createActions, type Actions } from './browser-actions.js';
import {
  defineActions,
  type ActionEntries,
  type ActionSnapshot,
  type InputFocusPolicy,
} from './input-actions.js';
import {
  createCanvasHostController,
  CanvasHostError,
  type HostScope,
} from './canvas-host.js';
import { createGameSceneAccess } from './game-scene-access.js';
import {
  type CanvasBackendKind,
  type CanvasRuntimeRenderer,
  type CanvasSurfaceLossInfo,
  type GameSceneDefinition,
  type SceneScope,
} from './game-scene.js';
import type { ComponentOwner } from './component-owner.js';

export type { CanvasBackendKind, CanvasRuntimeRenderer, CanvasSurfaceLossInfo };

export type SurfaceState =
  | 'probing'
  | 'creating'
  | 'ready'
  | 'switching'
  | 'lost'
  | 'recovering'
  | 'next-backend'
  | 'failed'
  | 'disposed';

export interface CanvasSurfaceStateEvent {
  readonly previous: SurfaceState;
  readonly state: SurfaceState;
  readonly backend: CanvasBackendKind | undefined;
  readonly generation: number;
  readonly error?: unknown;
}

export interface CanvasSurfaceInfo {
  readonly backend: CanvasBackendKind;
  readonly canvas: HTMLCanvasElement;
  readonly generation: number;
  readonly state: SurfaceState;
}

export interface CanvasRendererFactoryContext {
  readonly backend: CanvasBackendKind;
  readonly signal: CancellationSignal;
  readonly maxPixelRatio: number;
  readonly pixelRatio: number | undefined;
  readonly onDeviceLost: (info?: CanvasSurfaceLossInfo) => void;
}

export type CanvasRendererFactory = (
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  pixelRatio: number,
) => CanvasRuntimeRenderer | Promise<CanvasRuntimeRenderer>;

export interface CanvasBackendProvider {
  readonly backend: CanvasBackendKind;
  createRenderer(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    pixelRatio: number,
    context: CanvasRendererFactoryContext,
  ): CanvasRuntimeRenderer | Promise<CanvasRuntimeRenderer>;
  dispose?(): void;
}

export type BuiltinCanvasBackend = Exclude<CanvasBackendKind, 'custom'>;

export type CanvasBackendTarget =
  | BuiltinCanvasBackend
  | CanvasRendererFactory
  | CanvasBackendProvider;

export interface SwitchRendererOptions {
  /** Fallback backends to try via next-backend if the primary target fails. */
  readonly fallback?: readonly CanvasBackendTarget[];
  /** Keep the existing healthy surface active if all switch candidates fail. Defaults to true. */
  readonly keepPreviousOnFailure?: boolean;
  /** Run a first-frame trial draw before atomic DOM replacement. Defaults to true. */
  readonly trialDraw?: boolean;
}

/** Active SurfaceScope holding the physical DOM canvas, physical renderer, Viewport, and DOM input binding. */
export interface SurfaceScope {
  readonly generation: number;
  readonly backend: CanvasBackendKind;
  readonly canvas: HTMLCanvasElement;
  readonly renderer: CanvasRuntimeRenderer;
  readonly viewport: Viewport;
  readonly actions: Actions<ActionEntries> | undefined;
  readonly disposed: boolean;
  dispose(): void;
}

export interface CanvasRuntimeOptions {
  readonly canvas: HTMLCanvasElement;
  readonly owner: ComponentOwner;
  readonly scope: Scope;
  readonly width: number;
  readonly height: number;
  readonly maxPixelRatio?: number;
  readonly pixelRatio?: number;
  readonly background?: string;
  readonly clock?: Parameters<typeof createCanvasHostController>[0]['clock'];
  readonly driver?: BrowserDriver;
  readonly createRenderer?: CanvasRendererFactory;
  readonly backend?: 'auto' | BuiltinCanvasBackend;
  readonly backends?: readonly CanvasBackendTarget[];
  readonly fallbackBackends?: readonly CanvasBackendTarget[];
  readonly backendProviders?: Partial<
    Record<BuiltinCanvasBackend, CanvasRendererFactory | CanvasBackendProvider>
  >;
  readonly webgpu?: RequestWebGPUDeviceOptions &
    Pick<WebGPURendererOptions, 'textureTtlFrames' | 'defaultFilter' | 'initialInstances'>;
  readonly webgl2?: WebGL2RendererOptions;
  readonly maxRecoveryRetries?: number;
  readonly autoRecover?: boolean;
  readonly trialDraw?: boolean;
  readonly focusPolicy?: InputFocusPolicy;
  readonly onSurfaceStateChange?: (event: CanvasSurfaceStateEvent) => void;
  onError(error: CanvasHostError): void;
}

export interface CanvasRuntime {
  readonly controller: HostScope;
  readonly hostScope: HostScope;
  readonly sceneScope: SceneScope | undefined;
  readonly surfaceScope: SurfaceScope | undefined;
  readonly canvas: HTMLCanvasElement;
  readonly viewport: Viewport;
  readonly renderer: CanvasRuntimeRenderer;
  readonly actions: Actions<ActionEntries> | undefined;
  readonly surfaceState: ReadSignal<SurfaceState>;
  readonly backend: ReadSignal<CanvasBackendKind | undefined>;
  readonly surfaceGeneration: number;
  readonly disposed: boolean;
  switchRenderer(
    target: CanvasBackendTarget,
    options?: SwitchRendererOptions,
  ): Promise<CanvasSurfaceInfo>;
  whenSurfaceReady(): Promise<CanvasSurfaceInfo>;
  notifyDeviceLost(info?: CanvasSurfaceLossInfo): void;
  dispose(): void;
}

interface SurfaceTargetEntry {
  readonly target: RenderTarget2D;
  width: number;
  height: number;
  version: number;
  rendered: boolean;
  canvas: HTMLCanvasElement | undefined;
  ctx: CanvasRenderingContext2D | undefined;
  canvasRenderer: Canvas2D | undefined;
  unsubscribeDispose: Cleanup;
}

interface SurfaceTargetStore {
  readonly generation: number;
  isValid(target: RenderTarget2D): boolean;
  ensure(target: RenderTarget2D): SurfaceTargetEntry;
  get(target: RenderTarget2D): SurfaceTargetEntry | undefined;
  dispose(): void;
}

interface InternalSurfaceScope {
  readonly generation: number;
  readonly backend: CanvasBackendKind;
  readonly provider: CanvasBackendProvider;
  readonly canvas: HTMLCanvasElement;
  readonly renderer: CanvasRuntimeRenderer;
  readonly viewport: Viewport;
  readonly targets: SurfaceTargetStore;
  readonly life: Scope;
  actionScope: Scope | undefined;
  actions: Actions<ActionEntries> | undefined;
  lost: boolean;
  disposed: boolean;
  readonly publicView: SurfaceScope;
  detachViewportAndInput(): void;
  dispose(): void;
}

const canvases = new WeakSet<HTMLCanvasElement>();

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

function makeReadSignal<T>(source: { (): T }): ReadSignal<T> {
  return Object.freeze(
    Object.defineProperty(() => source(), SIGNAL, { value: true }),
  ) as ReadSignal<T>;
}

function frameDriver(canvas: HTMLCanvasElement): BrowserDriver {
  const document = canvas.ownerDocument,
    view = document.defaultView;
  if (!view) throw new Error('Canvas requires a document window');
  return {
    requestFrame: (callback) => view.requestAnimationFrame(callback),
    cancelFrame: (id) => view.cancelAnimationFrame(id),
    isHidden: () => document.visibilityState === 'hidden',
    subscribeVisibility(callback) {
      document.addEventListener('visibilitychange', callback);
      return () => document.removeEventListener('visibilitychange', callback);
    },
  };
}

function inferRendererBackend(
  renderer: CanvasRuntimeRenderer,
  fallback: CanvasBackendKind,
): CanvasBackendKind {
  if (renderer.backend) return renderer.backend;
  if (renderer instanceof Canvas2D) return 'canvas2d';
  return fallback;
}

function zeroCanvasBuffer(canvas: HTMLCanvasElement): void {
  try {
    if (canvas.width !== 0) canvas.width = 0;
    if (canvas.height !== 0) canvas.height = 0;
  } catch {
    // Ignore detached/mocked canvas buffer errors during cleanup.
  }
}

function createSurfaceTargetStore(
  generation: number,
  ownerDocument: Document,
  logicalWidth: number,
  logicalHeight: number,
): SurfaceTargetStore {
  const entries = new Map<number, SurfaceTargetEntry>();
  let disposed = false;

  const releaseEntry = (entry: SurfaceTargetEntry): void => {
    entry.unsubscribeDispose();
    entry.canvasRenderer = undefined;
    entry.ctx = undefined;
    if (entry.canvas) {
      zeroCanvasBuffer(entry.canvas);
      entry.canvas = undefined;
    }
  };

  const resolveSize = (target: RenderTarget2D): { width: number; height: number } => {
    if (target.scale !== undefined) {
      return {
        width: Math.max(1, Math.round(logicalWidth * target.scale)),
        height: Math.max(1, Math.round(logicalHeight * target.scale)),
      };
    }
    return { width: target.width, height: target.height };
  };

  const ensureCanvas = (entry: SurfaceTargetEntry): void => {
    if (entry.canvas) {
      if (entry.canvas.width !== entry.width) entry.canvas.width = entry.width;
      if (entry.canvas.height !== entry.height) entry.canvas.height = entry.height;
      return;
    }
    if (typeof ownerDocument.createElement !== 'function') return;
    try {
      const scratch = ownerDocument.createElement('canvas');
      scratch.width = entry.width;
      scratch.height = entry.height;
      const ctx = scratch.getContext('2d');
      if (ctx) {
        entry.canvas = scratch;
        entry.ctx = ctx;
      } else {
        zeroCanvasBuffer(scratch);
      }
    } catch {
      // Headless mocks without 2D offscreen context still track logical target validity.
    }
  };

  return {
    generation,
    isValid(target: RenderTarget2D): boolean {
      if (disposed || target.disposed) return false;
      const entry = entries.get(target.id);
      if (!entry || !entry.rendered) return false;
      const expected = resolveSize(target);
      return (
        entry.version === target.version &&
        entry.width === expected.width &&
        entry.height === expected.height
      );
    },
    get(target: RenderTarget2D): SurfaceTargetEntry | undefined {
      return disposed || target.disposed ? undefined : entries.get(target.id);
    },
    ensure(target: RenderTarget2D): SurfaceTargetEntry {
      if (disposed) throw new Error('Surface target store is disposed');
      if (target.disposed) throw new Error('Cannot render to a disposed RenderTarget2D');
      const expected = resolveSize(target);
      const existing = entries.get(target.id);
      if (existing) {
        if (
          existing.version !== target.version ||
          existing.width !== expected.width ||
          existing.height !== expected.height
        ) {
          existing.width = expected.width;
          existing.height = expected.height;
          existing.version = target.version;
          existing.rendered = false;
          existing.canvasRenderer = undefined;
          ensureCanvas(existing);
        }
        return existing;
      }
      const entry: SurfaceTargetEntry = {
        target,
        width: expected.width,
        height: expected.height,
        version: target.version,
        rendered: false,
        canvas: undefined,
        ctx: undefined,
        canvasRenderer: undefined,
        unsubscribeDispose: () => {},
      };
      entry.unsubscribeDispose = target.onDispose(() => {
        const current = entries.get(target.id);
        if (current !== entry) return;
        entries.delete(target.id);
        releaseEntry(entry);
      });
      ensureCanvas(entry);
      entries.set(target.id, entry);
      return entry;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const entry of entries.values()) {
        releaseEntry(entry);
      }
      entries.clear();
    },
  };
}

function get2DContext(renderer: CanvasRuntimeRenderer): CanvasRenderingContext2D | undefined {
  const candidate = (renderer as { context?: unknown }).context;
  if (!candidate || typeof candidate !== 'object') return undefined;
  return candidate as CanvasRenderingContext2D;
}

function mapCompositeOperation(mode: CompositeMode2D | undefined): GlobalCompositeOperation {
  switch (mode) {
    case 'darkness':
    case 'multiply':
      return 'multiply';
    case 'additive':
      return 'lighter';
    case 'normal':
    default:
      return 'source-over';
  }
}

function resolveDrawableSource(
  input: RenderTextureInput2D,
  targets: SurfaceTargetStore,
): { source: CanvasImageSource | undefined; filter?: 'nearest' | 'linear' } {
  if (input instanceof RenderTarget2D) {
    const entry = targets.get(input);
    return { source: entry?.canvas, filter: input.filter };
  }
  if (isTexture2D(input)) {
    const raw = input.source;
    if (
      raw &&
      typeof raw === 'object' &&
      !('data' in raw && ArrayBuffer.isView((raw as { data: unknown }).data))
    ) {
      return { source: raw as CanvasImageSource, filter: input.filter };
    }
    return { source: undefined, filter: input.filter };
  }
  if (
    input &&
    typeof input === 'object' &&
    !('data' in input && ArrayBuffer.isView((input as { data: unknown }).data))
  ) {
    return { source: input as CanvasImageSource };
  }
  return { source: undefined };
}

function createDefaultRenderList(
  renderer: CanvasRuntimeRenderer,
  targets: SurfaceTargetStore,
  targetEntry: SurfaceTargetEntry | undefined,
  passCamera: Camera2D | undefined,
  sceneScope: SceneScope | undefined,
): { list: RenderList2D; flush(): void } {
  const ctx = targetEntry ? targetEntry.ctx : get2DContext(renderer);
  const worldDraws: Array<{
    world: Parameters<RenderList2D['appendWorld']>[0];
    camera: Camera2D | undefined;
  }> = [];

  const resolveActiveCamera = (
    world: Parameters<RenderList2D['appendWorld']>[0],
    camera?: Camera2D,
  ): Camera2D | undefined => {
    if (camera) return camera;
    if (passCamera) return passCamera;
    if (sceneScope && !sceneScope.disposed && sceneScope.resources.has(ActiveCamera2D)) {
      return sceneScope.resources.get(ActiveCamera2D);
    }
    return world.hasResource(ActiveCamera2D) ? world.getResource(ActiveCamera2D) : undefined;
  };

  const list = createRenderList2D();
  const baseAppendWorld = list.appendWorld.bind(list);
  list.appendWorld = (world, options?: AppendWorldOptions): RenderList2D => {
    const resolvedCamera = resolveActiveCamera(world, options?.camera);
    if (typeof renderer.drawList === 'function' && !targetEntry) {
      return baseAppendWorld(
        world,
        resolvedCamera ? { ...options, camera: resolvedCamera } : options,
      );
    }
    worldDraws.push({ world, camera: resolvedCamera });
    return list;
  };

  const flush = (): void => {
    if (typeof renderer.drawList === 'function' && !targetEntry) {
      renderer.drawList(list, passCamera);
      return;
    }
    for (const command of list.commands) {
      if (!ctx) continue;
      const hasSave = typeof ctx.save === 'function' && typeof ctx.restore === 'function';
      if (hasSave) ctx.save();
      try {
        const opacity = command.opacity;
        if (opacity !== undefined) ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
        if (command.kind === 'sprite' && typeof ctx.drawImage === 'function') {
          const { source, filter } = resolveDrawableSource(command.texture, targets);
          if (!source) continue;
          if (filter !== undefined) ctx.imageSmoothingEnabled = filter !== 'nearest';
          if (command.blendMode === 'additive' || command.material?.blend === 'additive') {
            ctx.globalCompositeOperation = 'lighter';
          }
          const m =
            command.matrix ??
            composeLocalMatrix2D(
              command.x,
              command.y,
              command.rotation ?? 0,
              (command.scaleX ?? 1) * (command.flipX ? -1 : 1),
              (command.scaleY ?? 1) * (command.flipY ? -1 : 1),
            );
          if (typeof ctx.transform === 'function') {
            ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          }
          const dx = -command.anchorX * command.width;
          const dy = -command.anchorY * command.height;
          if (command.frame) {
            const f = command.frame;
            ctx.drawImage(source, f.x, f.y, f.width, f.height, dx, dy, command.width, command.height);
          } else {
            ctx.drawImage(source, dx, dy, command.width, command.height);
          }
        } else if (command.kind === 'rect' && typeof ctx.fillRect === 'function') {
          if (command.blendMode === 'additive' || command.material?.blend === 'additive') {
            ctx.globalCompositeOperation = 'lighter';
          }
          ctx.fillStyle = command.color;
          const m =
            command.matrix ??
            composeLocalMatrix2D(
              command.x,
              command.y,
              command.rotation ?? 0,
              command.scaleX ?? 1,
              command.scaleY ?? 1,
            );
          if (typeof ctx.transform === 'function') {
            ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          }
          ctx.fillRect(-command.anchorX * command.width, -command.anchorY * command.height, command.width, command.height);
        } else if (
          command.kind === 'circle' &&
          typeof ctx.beginPath === 'function' &&
          typeof ctx.arc === 'function' &&
          typeof ctx.fill === 'function'
        ) {
          if (command.blendMode === 'additive' || command.material?.blend === 'additive') {
            ctx.globalCompositeOperation = 'lighter';
          }
          ctx.fillStyle = command.color;
          ctx.beginPath();
          ctx.arc(command.x, command.y, command.radius, 0, Math.PI * 2);
          ctx.fill();
        } else if (
          command.kind === 'line' &&
          typeof ctx.beginPath === 'function' &&
          typeof ctx.moveTo === 'function' &&
          typeof ctx.lineTo === 'function' &&
          typeof ctx.stroke === 'function'
        ) {
          if (command.blendMode === 'additive') ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = command.color;
          ctx.lineWidth = command.width;
          ctx.beginPath();
          ctx.moveTo(command.x1, command.y1);
          ctx.lineTo(command.x2, command.y2);
          ctx.stroke();
        }
      } finally {
        if (hasSave) ctx.restore();
      }
    }
    for (const { world, camera } of worldDraws) {
      if (!targetEntry) {
        renderer.drawWorld(world, camera);
        continue;
      }
      if (!targetEntry.canvas) continue;
      if (!targetEntry.canvasRenderer) {
        try {
          targetEntry.canvasRenderer = new Canvas2D(
            targetEntry.canvas,
            targetEntry.width,
            targetEntry.height,
            1,
          );
        } catch {
          continue;
        }
      }
      targetEntry.canvasRenderer.drawWorld(world, camera);
    }
  };

  return { list, flush };
}

function resolveDefaultPassLoadOp(
  clear: string | false | undefined,
  loadOp: 'clear' | 'load' | undefined,
): {
  readonly loadOp: 'clear' | 'load';
  readonly clearColor: string | undefined;
} {
  if (loadOp !== undefined && loadOp !== 'clear' && loadOp !== 'load') {
    throw new RangeError(
      `Invalid render pass loadOp '${String(loadOp)}'; expected 'clear' or 'load'`,
    );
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
    };
  }
  if (loadOp === 'clear') {
    return {
      loadOp: 'clear',
      clearColor: 'transparent',
    };
  }
  return {
    loadOp: 'load',
    clearColor: undefined,
  };
}

function isTransparentClearColor(color: string | undefined): boolean {
  if (!color) return true;
  return color.trim().toLowerCase() === 'transparent';
}

function clearTarget2D(
  ctx: CanvasRenderingContext2D | undefined,
  width: number,
  height: number,
  clearColor: string | undefined,
  canvas?: HTMLCanvasElement,
): void {
  if (!ctx) return;
  const hasSave = typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  const hasSetTransform = typeof ctx.setTransform === 'function';
  const clearWidth = hasSetTransform && canvas && canvas.width > 0 ? canvas.width : width;
  const clearHeight = hasSetTransform && canvas && canvas.height > 0 ? canvas.height : height;
  if (hasSave) ctx.save();
  try {
    if (hasSetTransform) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, clearWidth, clearHeight);
    }
    if (!isTransparentClearColor(clearColor) && typeof ctx.fillRect === 'function') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = clearColor!;
      ctx.fillRect(0, 0, clearWidth, clearHeight);
    }
  } finally {
    if (hasSave) ctx.restore();
  }
}

function runWithDefaultFrame2D(
  renderer: CanvasRuntimeRenderer,
  targets: SurfaceTargetStore,
  logicalWidth: number,
  logicalHeight: number,
  sceneScope: SceneScope | undefined,
  callback: (frame: Frame2D) => void,
): void {
  let active = true;
  const assertActive = (operation: string): void => {
    if (!active) {
      throw new Error(`Frame2D.${operation} cannot be called after the frame has ended`);
    }
  };
  const frame: Frame2D = Object.freeze({
    pass(options: RenderPassOptions, draw: (list: RenderList2D) => void): void {
      assertActive('pass');
      const { loadOp, clearColor } = resolveDefaultPassLoadOp(options.clear, options.loadOp);
      const target = options.target ?? 'screen';
      let targetEntry: SurfaceTargetEntry | undefined;
      if (target === 'screen') {
        if (loadOp === 'clear') {
          renderer.clear(clearColor);
          const screenCtx = get2DContext(renderer);
          if (screenCtx && isTransparentClearColor(clearColor)) {
            clearTarget2D(screenCtx, logicalWidth, logicalHeight, clearColor, renderer.canvas);
          }
        }
      } else {
        targetEntry = targets.ensure(target);
        if (loadOp === 'clear') {
          clearTarget2D(
            targetEntry.ctx,
            targetEntry.width,
            targetEntry.height,
            clearColor,
            targetEntry.canvas,
          );
        }
      }
      const passAdapter = createDefaultRenderList(
        renderer,
        targets,
        targetEntry,
        options.camera,
        sceneScope,
      );
      const result: unknown = draw(passAdapter.list);
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch(() => {});
        throw new Error('Frame2D.pass draw callback must be synchronous');
      }
      passAdapter.flush();
      if (targetEntry) {
        targetEntry.rendered = true;
      }
    },
    composite(options: CompositeOptions): void {
      assertActive('composite');
      const { loadOp, clearColor } = resolveDefaultPassLoadOp(options.clear, options.loadOp);
      const destination = options.target ?? 'screen';
      let destEntry: SurfaceTargetEntry | undefined;
      if (destination === 'screen') {
        if (loadOp === 'clear') {
          renderer.clear(clearColor);
          const screenCtx = get2DContext(renderer);
          if (screenCtx && isTransparentClearColor(clearColor)) {
            clearTarget2D(screenCtx, logicalWidth, logicalHeight, clearColor, renderer.canvas);
          }
        }
      } else {
        destEntry = targets.ensure(destination);
        if (loadOp === 'clear') {
          clearTarget2D(
            destEntry.ctx,
            destEntry.width,
            destEntry.height,
            clearColor,
            destEntry.canvas,
          );
        }
      }
      const destCtx = destEntry ? destEntry.ctx : get2DContext(renderer);
      const { source, filter } = resolveDrawableSource(options.source, targets);
      if (destCtx && source && typeof destCtx.drawImage === 'function') {
        const hasSave =
          typeof destCtx.save === 'function' && typeof destCtx.restore === 'function';
        if (hasSave) destCtx.save();
        try {
          if (filter !== undefined) destCtx.imageSmoothingEnabled = filter !== 'nearest';
          destCtx.globalCompositeOperation = mapCompositeOperation(options.mode);
          if (options.opacity !== undefined) {
            destCtx.globalAlpha = Math.max(0, Math.min(1, options.opacity));
          }
          const destW = options.width ?? (destEntry ? destEntry.width : logicalWidth);
          const destH = options.height ?? (destEntry ? destEntry.height : logicalHeight);
          destCtx.drawImage(source, options.x ?? 0, options.y ?? 0, destW, destH);
        } finally {
          if (hasSave) destCtx.restore();
        }
      }
      if (destEntry) {
        destEntry.rendered = true;
      }
    },
    isValid(target: RenderTarget2D): boolean {
      return targets.isValid(target);
    },
  });
  try {
    callback(frame);
  } finally {
    active = false;
  }
}

function createTrialViewport(
  width: number,
  height: number,
  pixelRatio: number,
  bufferWidth: number,
  bufferHeight: number,
  liveLayout?: ViewportLayout,
): Viewport {
  const layoutValue: ViewportLayout = Object.freeze({
    width,
    height,
    cssWidth: liveLayout?.cssWidth ?? width,
    cssHeight: liveLayout?.cssHeight ?? height,
    offsetX: liveLayout?.offsetX ?? 0,
    offsetY: liveLayout?.offsetY ?? 0,
    left: liveLayout?.left ?? 0,
    top: liveLayout?.top ?? 0,
    pixelRatio,
    bufferWidth,
    bufferHeight,
    active: true,
  });
  const layout = makeReadSignal(() => layoutValue);
  return Object.freeze({
    layout,
    disposed: false,
    toGamePoint(event: { readonly clientX: number; readonly clientY: number }) {
      const w = layoutValue.cssWidth || width;
      const h = layoutValue.cssHeight || height;
      const x = Math.max(0, Math.min(width, ((event.clientX - layoutValue.left) * width) / w));
      const y = Math.max(0, Math.min(height, ((event.clientY - layoutValue.top) * height) / h));
      return Object.freeze({
        x,
        y,
        inside:
          event.clientX >= layoutValue.left &&
          event.clientX < layoutValue.left + w &&
          event.clientY >= layoutValue.top &&
          event.clientY < layoutValue.top + h,
      });
    },
    dispose() {},
  });
}

function normalizeBackendProvider(
  target: CanvasBackendTarget,
  options: CanvasRuntimeOptions,
): CanvasBackendProvider {
  if (typeof target === 'function') {
    const inferred: CanvasBackendKind =
      target === createWebGL2Renderer ? 'webgl2' : 'custom';
    return {
      backend: inferred,
      createRenderer(canvas, width, height, pixelRatio) {
        // Plain 4-arg factories (including createWebGL2Renderer) must never receive a 5th argument.
        return target(canvas, width, height, pixelRatio);
      },
    };
  }
  if (typeof target === 'object' && target !== null) {
    return target;
  }
  const override = options.backendProviders?.[target];
  if (override) {
    if (typeof override === 'function') {
      return {
        backend: target,
        createRenderer(canvas, width, height, pixelRatio) {
          return override(canvas, width, height, pixelRatio);
        },
      };
    }
    return override;
  }
  if (target === 'canvas2d') {
    return {
      backend: 'canvas2d',
      createRenderer(canvas, width, height, pixelRatio) {
        return new Canvas2D(canvas, width, height, pixelRatio);
      },
    };
  }
  if (target === 'webgl2') {
    return {
      backend: 'webgl2',
      createRenderer(canvas, width, height, pixelRatio) {
        return createWebGL2Renderer(canvas, width, height, pixelRatio, options.webgl2);
      },
    };
  }
  if (target === 'webgpu') {
    return {
      backend: 'webgpu',
      async createRenderer(canvas, width, height, pixelRatio, context) {
        const bridge = toAbortSignal(context.signal);
        try {
          const bundle = await requestWebGPUDevice({
            ...(options.webgpu?.gpu !== undefined ? { gpu: options.webgpu.gpu } : {}),
            ...(options.webgpu?.powerPreference !== undefined
              ? { powerPreference: options.webgpu.powerPreference }
              : {}),
            signal: bridge.signal,
          });
          if (!bundle) {
            throw new Error('WebGPU is unavailable');
          }
          if (context.signal.aborted) {
            bundle.device.destroy();
            throw context.signal.reason;
          }
          return createWebGPURenderer(canvas, width, height, pixelRatio, {
            device: bundle.device,
            format: bundle.format,
            ownsDevice: true,
            ...(options.webgpu?.textureTtlFrames !== undefined
              ? { textureTtlFrames: options.webgpu.textureTtlFrames }
              : {}),
            ...(options.webgpu?.defaultFilter !== undefined
              ? { defaultFilter: options.webgpu.defaultFilter }
              : {}),
            ...(options.webgpu?.initialInstances !== undefined
              ? { initialInstances: options.webgpu.initialInstances }
              : {}),
            onDeviceLost(info) {
              context.onDeviceLost({ reason: info.reason, message: info.message });
            },
          });
        } finally {
          bridge.dispose();
        }
      },
    };
  }
  throw new Error(`Unsupported renderer backend: ${String(target)}`);
}

/** Internal Canvas assembly (HostScope / SceneScope / SurfaceScope). Never opens a browser. */
export function createCanvasRuntime(options: CanvasRuntimeOptions): CanvasRuntime {
  const { canvas: initialCanvas, width, height, owner, scope } = options;
  const maxPixelRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO;
  const fixedPixelRatio = options.pixelRatio;
  const maxRecoveryRetries = options.maxRecoveryRetries ?? 1;
  const autoRecover = options.autoRecover ?? true;
  const defaultBackground = options.background ?? '#ffffff';

  owner.assertOpen();
  if (canvases.has(initialCanvas))
    throw new CanvasHostError('create', new Error('Canvas already has a runtime'));
  if (
    ![width, height, maxPixelRatio].every((value) => Number.isFinite(value) && value > 0) ||
    (fixedPixelRatio !== undefined &&
      (!Number.isFinite(fixedPixelRatio) || fixedPixelRatio <= 0)) ||
    !Number.isInteger(maxRecoveryRetries) ||
    maxRecoveryRetries < 0
  )
    throw new CanvasHostError(
      'create',
      new Error('Positive dimensions, positive pixel ratio, and non-negative recovery retries are required'),
    );

  const ownerDocument = initialCanvas.ownerDocument;
  const ownerView = ownerDocument.defaultView;
  const hostContainer = initialCanvas.parentElement;

  const life = new Scope();
  const stateCell = signal<SurfaceState>('probing');
  const backendCell = signal<CanvasBackendKind | undefined>(undefined);
  const surfaceState = makeReadSignal(stateCell);
  const backend = makeReadSignal(backendCell);

  let closed = false;
  let adopted = false;
  let offOwner: Cleanup | undefined;
  let activeSurface: InternalSurfaceScope | undefined;
  let currentDomCanvas: HTMLCanvasElement = initialCanvas;
  let surfaceGeneration = 0;
  let surfaceEpoch = 0;
  let pendingCancellation: Cancellation | undefined;
  let cancelScheduledRecovery: Cleanup | undefined;
  let inputActive = false;
  let committedDefinition: GameSceneDefinition<any, any, any> | undefined;
  let initialSurfaceReady = false;
  const surfaceReadyListeners = new Set<() => void>();

  const markInitialSurfaceReady = (): void => {
    if (initialSurfaceReady || closed) return;
    initialSurfaceReady = true;
    for (const listener of [...surfaceReadyListeners]) {
      listener();
    }
  };

  const readyWaiters = new Set<{
    resolve: (info: CanvasSurfaceInfo) => void;
    reject: (error: unknown) => void;
  }>();

  const resolveReadyWaiters = (info: CanvasSurfaceInfo): void => {
    for (const waiter of [...readyWaiters]) {
      readyWaiters.delete(waiter);
      waiter.resolve(info);
    }
  };

  const rejectReadyWaiters = (error: unknown): void => {
    for (const waiter of [...readyWaiters]) {
      readyWaiters.delete(waiter);
      waiter.reject(error);
    }
  };

  const reusableProviders = new WeakSet<object>();
  if (options.backendProviders) {
    for (const entry of Object.values(options.backendProviders)) {
      if (entry && typeof entry === 'object') reusableProviders.add(entry);
    }
  }
  const disposeProviderIfOwned = (provider: CanvasBackendProvider): void => {
    if (reusableProviders.has(provider)) return;
    if (activeSurface && !activeSurface.disposed && activeSurface.provider === provider) return;
    provider.dispose?.();
  };
  const currentSurfaceInfo = (): CanvasSurfaceInfo | undefined => {
    if (!activeSurface || activeSurface.disposed) return undefined;
    return Object.freeze({
      backend: activeSurface.backend,
      canvas: activeSurface.canvas,
      generation: activeSurface.generation,
      state: stateCell(),
    });
  };

  const transitionState = (
    next: SurfaceState,
    error?: unknown,
    nextBackend?: CanvasBackendKind | undefined,
  ): void => {
    const previous = stateCell();
    if (previous === 'disposed') return;
    if (nextBackend !== undefined) {
      backendCell.set(nextBackend);
    }
    if (previous === next && error === undefined) return;
    stateCell.set(next);
    const event: CanvasSurfaceStateEvent = Object.freeze({
      previous,
      state: next,
      backend: backendCell(),
      generation: surfaceGeneration,
      ...(error !== undefined ? { error } : {}),
    });
    try {
      options.onSurfaceStateChange?.(event);
    } catch {
      // State observers must not break surface transitions or cleanup.
    }
    if (next === 'ready') {
      const info = currentSurfaceInfo();
      if (info) resolveReadyWaiters(info);
    } else if (next === 'failed' || next === 'disposed') {
      rejectReadyWaiters(
        error instanceof CanvasHostError
          ? error
          : new CanvasHostError(
              next === 'disposed' ? 'dispose' : 'surface',
              error ?? new Error(`Surface entered ${next} state`),
            ),
      );
    }
  };

  const resolveCurrentResolution = () =>
    resolveRenderResolution({
      cssWidth: width,
      cssHeight: height,
      devicePixelRatio: ownerView?.devicePixelRatio || 1,
      maxPixelRatio,
      ...(fixedPixelRatio !== undefined ? { pixelRatio: fixedPixelRatio } : {}),
    });

  const bindSceneActions = (
    surface: InternalSurfaceScope,
    definition: GameSceneDefinition<any, any, any> | undefined,
    savedProfile?: ReturnType<Actions<ActionEntries>['exportProfile']>,
  ): void => {
    surface.actionScope?.dispose();
    surface.actionScope = undefined;
    surface.actions = undefined;
    if (!definition || surface.disposed) return;
    const actionScope = new Scope();
    try {
      const actions = createActions({
        canvas: surface.canvas,
        viewport: surface.viewport,
        scope: actionScope,
        definition: definition.actions ?? defineActions({}),
        ...(options.focusPolicy ? { focusPolicy: options.focusPolicy } : {}),
      });
      if (savedProfile) actions.applyProfile(savedProfile);
      actions.setActive(inputActive);
      surface.actionScope = actionScope;
      surface.actions = actions;
    } catch (error) {
      actionScope.dispose();
      throw error;
    }
  };

  const renderWithSurface = (
    renderer: CanvasRuntimeRenderer,
    targets: SurfaceTargetStore,
    viewport: Viewport,
    sceneScope: SceneScope | undefined,
    frameContext: UpdateContext,
  ): void => {
    if (sceneScope && !sceneScope.disposed && sceneScope.hasCustomRender) {
      const invoke = (frame: Frame2D): void => {
        sceneScope.render({
          world: frameContext.world,
          renderer,
          viewport,
          frame,
          delta: frameContext.delta,
          tick: frameContext.tick,
          alpha: frameContext.alpha,
        });
      };
      if (typeof renderer.renderFrame === 'function') {
        renderer.renderFrame(invoke);
      } else {
        runWithDefaultFrame2D(
          renderer,
          targets,
          width,
          height,
          sceneScope,
          invoke,
        );
      }
      return;
    }
    renderer.clear(defaultBackground);
    const camera =
      sceneScope && !sceneScope.disposed && sceneScope.resources.has(ActiveCamera2D)
        ? sceneScope.resources.get(ActiveCamera2D)
        : frameContext.world.hasResource(ActiveCamera2D)
          ? frameContext.world.getResource(ActiveCamera2D)
          : undefined;
    renderer.drawWorld(frameContext.world, camera);
  };

  const dispose = (): void => {
    if (closed) return;
    closed = true;
    surfaceEpoch++;
    cancelScheduledRecovery?.();
    cancelScheduledRecovery = undefined;
    pendingCancellation?.cancel(new Error('Canvas runtime disposed'));
    pendingCancellation = undefined;
    offOwner?.();
    offOwner = undefined;
    try {
      life.dispose();
    } finally {
      if (adopted) {
        canvases.delete(initialCanvas);
        canvases.delete(currentDomCanvas);
      }
      transitionState('disposed');
    }
  };

  scope.own(dispose);
  if (closed) throw new CanvasHostError('create', new Error('Scope is disposed'));
  canvases.add(initialCanvas);
  adopted = true;

  // Register a single surface teardown hook on HostScope so N backend switches keep O(1) cleanups.
  life.own(() => {
    const surface = activeSurface;
    activeSurface = undefined;
    surface?.dispose();
  });

  let controller!: HostScope;
  try {
    offOwner = owner.cancellation.subscribe(dispose);

    controller = createCanvasHostController({
      scope: life,
      driver: options.driver ?? frameDriver(initialCanvas),
      ...(options.clock ? { clock: options.clock } : {}),
      getViewportSize: () => ({ width, height }),
      onError: options.onError,
      isSurfaceReady: () => initialSurfaceReady,
      subscribeSurfaceReady(listener) {
        surfaceReadyListeners.add(listener);
        return () => {
          surfaceReadyListeners.delete(listener);
        };
      },
      input: {
        setActive(active) {
          inputActive = active;
          activeSurface?.actions?.setActive(active);
        },
        clear() {
          activeSurface?.actions?.clear();
        },
      },
      onCommit(definition) {
        committedDefinition = definition;
        if (activeSurface && !activeSurface.disposed) {
          bindSceneActions(activeSurface, definition);
        }
      },
      services<P, D, A extends ActionEntries>(
        _definition: GameSceneDefinition<P, D, A>,
        core: SceneContext,
      ) {
        const access = createGameSceneAccess(owner, core.scope);
        return {
          get audio() {
            return access.audio;
          },
          get assets() {
            return access.assets;
          },
          setActive: access.setActive,
          useStore: access.useStore,
          useTheme: access.useTheme,
          readActions(tick?: number) {
            const currentActions = activeSurface?.actions;
            if (!currentActions)
              throw new CanvasHostError('input', new Error('No committed action binding'));
            return currentActions.read(tick) as ActionSnapshot<A>;
          },
        };
      },
    });
    controller.engine.events.on('disposed', dispose, life);
    controller.engine.addSystem({
      id: 'canvas-renderer',
      phase: 'render',
      order: 1000,
      update(frameContext) {
        const surface = activeSurface;
        if (!surface || surface.disposed) return;
        const currentState = stateCell();
        if (currentState !== 'ready' && currentState !== 'switching') return;
        if (!surface.viewport.layout().active) return;
        renderWithSurface(
          surface.renderer,
          surface.targets,
          surface.viewport,
          controller.sceneScope,
          frameContext,
        );
      },
    });
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new CanvasHostError('create', new AggregateError([error, cleanup]));
    }
    throw new CanvasHostError('create', error);
  }

  const resolveRecoveryFallbacks = (lostSurface: InternalSurfaceScope): CanvasBackendProvider[] => {
    if (options.fallbackBackends !== undefined) {
      return options.fallbackBackends.map((target) => normalizeBackendProvider(target, options));
    }
    if (options.backends !== undefined) {
      const normalized = options.backends.map((target) => normalizeBackendProvider(target, options));
      const currentIndex = normalized.findIndex((item) => item.backend === lostSurface.backend);
      if (currentIndex >= 0) {
        return normalized.slice(currentIndex + 1);
      }
      return normalized.filter((item) => item.backend !== lostSurface.backend);
    }
    if (lostSurface.backend === 'webgpu') {
      return [
        normalizeBackendProvider('webgl2', options),
        normalizeBackendProvider('canvas2d', options),
      ];
    }
    if (lostSurface.backend === 'webgl2') {
      return [normalizeBackendProvider('canvas2d', options)];
    }
    return [];
  };

  const runTrialDraw = (
    renderer: CanvasRuntimeRenderer,
    targets: SurfaceTargetStore,
    resolution: ReturnType<typeof resolveCurrentResolution>,
  ): void => {
    const trialViewport = createTrialViewport(
      width,
      height,
      resolution.pixelRatio,
      resolution.bufferWidth,
      resolution.bufferHeight,
      activeSurface && !activeSurface.disposed ? activeSurface.viewport.layout() : undefined,
    );
    renderWithSurface(renderer, targets, trialViewport, controller.sceneScope, {
      world: controller.engine.world,
      delta: 0,
      tick: 0,
      alpha: 0,
    });
  };

  const attachSurfaceLossListeners = (
    surface: InternalSurfaceScope,
    onLostSignal: (info?: CanvasSurfaceLossInfo) => void,
  ): void => {
    const onContextLost = (event: Event): void => {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      handleSurfaceLost(surface, { reason: 'webglcontextlost' });
    };
    const onContextRestored = (): void => {
      if (closed || surface.disposed || activeSurface !== surface) return;
      if (stateCell() !== 'lost') return;
      // 浏览器在异步重建启动前就原生恢复上下文时，取消替换并回到 ready 保持 0.6.0 恢复行为。
      cancelScheduledRecovery?.();
      cancelScheduledRecovery = undefined;
      surface.lost = false;
      transitionState('ready', undefined, surface.backend);
    };
    surface.canvas.addEventListener('webglcontextlost', onContextLost);
    surface.canvas.addEventListener('webglcontextrestored', onContextRestored);
    surface.life.own(() => {
      surface.canvas.removeEventListener('webglcontextlost', onContextLost);
      surface.canvas.removeEventListener('webglcontextrestored', onContextRestored);
    });

    if (typeof surface.renderer.onDeviceLost === 'function') {
      const off = surface.renderer.onDeviceLost((info) => onLostSignal(info));
      if (typeof off === 'function') {
        surface.life.own(off);
      }
    }
    if (surface.renderer.deviceLost) {
      void Promise.resolve(surface.renderer.deviceLost).then(
        (info) => onLostSignal(info),
        () => {},
      );
    }
  };

  const ensureContainerRelative = (surface: InternalSurfaceScope): void => {
    const container = surface.canvas.parentElement;
    if (!container || !ownerView) return;
    if (!['', 'static'].includes(ownerView.getComputedStyle(container).position)) return;
    const style = container.style;
    const hadStyleAttr = container.hasAttribute('style');
    const hadPosition = Array.from({ length: style.length }, (_, i) => style.item(i)).includes(
      'position',
    );
    const prevValue = style.getPropertyValue('position');
    const prevPriority = style.getPropertyPriority('position');
    style.position = 'relative';
    surface.life.own(() => {
      if (hadPosition) style.setProperty('position', prevValue, prevPriority);
      else style.removeProperty('position');
      if (!hadStyleAttr && style.length === 0) container.removeAttribute('style');
    });
  };

  interface PreparedCandidate {
    readonly canvas: HTMLCanvasElement;
    readonly renderer: CanvasRuntimeRenderer;
    readonly provider: CanvasBackendProvider;
    readonly targets: SurfaceTargetStore;
    readonly generation: number;
    readonly setLossForwarder: (handler: (info?: CanvasSurfaceLossInfo) => void) => void;
    readonly getDeviceLost: () => CanvasSurfaceLossInfo | undefined;
    dispose(): void;
  }

  const commitSurface = (
    prepared: PreparedCandidate,
    replaceDom: boolean,
    isStillValid: () => boolean = () => !closed,
  ): InternalSurfaceScope => {
    const { canvas, renderer, provider, targets, generation, setLossForwarder, getDeviceLost } =
      prepared;
    const previous = activeSurface;
    const oldCanvas = previous?.canvas ?? currentDomCanvas;
    const wasFocused = replaceDom && ownerDocument.activeElement === oldCanvas;
    const savedProfile = previous?.actions?.exportProfile();
    const surfaceLife = new Scope();
    const actualBackend = inferRendererBackend(renderer, provider.backend);

    if (replaceDom && oldCanvas && oldCanvas !== canvas) {
      const refAttr = oldCanvas.getAttribute('ref');
      if (refAttr !== null) canvas.setAttribute('ref', refAttr);
    }

    let domSwapMode: 'none' | 'replaced' | 'appended' = 'none';
    let committedSurface: InternalSurfaceScope | undefined;
    let committed = false;
    let preCommitLoss: CanvasSurfaceLossInfo | undefined;

    const assertStillValid = (): void => {
      if (!isStillValid()) {
        throw new Error(closed ? 'Canvas is disposed' : 'Surface commit superseded');
      }
    };

    const rollbackCandidate = (): void => {
      try {
        committedSurface?.actionScope?.dispose();
        if (committedSurface) {
          committedSurface.disposed = true;
          committedSurface.actionScope = undefined;
          committedSurface.actions = undefined;
        }
      } catch {
        // Ignore rollback action cleanup errors.
      }
      try {
        surfaceLife.dispose();
      } catch {
        // Ignore rollback viewport/listener cleanup errors.
      }
      if (domSwapMode === 'replaced' && oldCanvas && canvas.parentNode) {
        try {
          canvas.parentNode.replaceChild(oldCanvas, canvas);
        } catch {
          // Ignore DOM rollback errors.
        }
      } else if (domSwapMode === 'appended' && canvas.parentNode) {
        try {
          canvas.parentNode.removeChild(canvas);
        } catch {
          // Ignore DOM rollback errors.
        }
      }
      try {
        prepared.dispose();
      } catch {
        // Ignore candidate disposal errors during rollback.
      }
    };

    try {
      assertStillValid();
      // 保留旧 Surface 的 viewport 与 input 完整可用，直到新候选全部建立成功后再替换并释放旧 Surface。
      if (replaceDom && oldCanvas && oldCanvas !== canvas) {
        if (oldCanvas.parentNode) {
          oldCanvas.parentNode.replaceChild(canvas, oldCanvas);
          domSwapMode = 'replaced';
        } else if (hostContainer) {
          hostContainer.appendChild(canvas);
          domSwapMode = 'appended';
        }
        assertStillValid();
      }
      const viewport = createViewport({
        canvas,
        width,
        height,
        maxPixelRatio,
        ...(fixedPixelRatio !== undefined ? { pixelRatio: fixedPixelRatio } : {}),
        scope: surfaceLife,
        driver: createBrowserViewportDriver(
          canvas,
          width,
          height,
          maxPixelRatio,
          renderer,
          fixedPixelRatio,
        ),
      });
      // createViewport 会同步触发驱动测量及 renderer.resize 回调，必须在继续前复核 Host 与 epoch 有效性。
      assertStillValid();

      const surface: InternalSurfaceScope = {
        generation,
        backend: actualBackend,
        provider,
        canvas,
        renderer,
        viewport,
        targets,
        life: surfaceLife,
        actionScope: undefined,
        actions: undefined,
        lost: false,
        disposed: false,
        publicView: undefined as unknown as SurfaceScope,
        detachViewportAndInput() {
          surface.actionScope?.dispose();
          surface.actionScope = undefined;
          surface.actions = undefined;
          surface.viewport.dispose();
        },
        dispose() {
          if (surface.disposed) return;
          surface.disposed = true;
          const errors: unknown[] = [];
          for (const cleanup of [
            () => {
              surface.actionScope?.dispose();
              surface.actionScope = undefined;
              surface.actions = undefined;
            },
            () => surface.life.dispose(),
            () => surface.targets.dispose(),
            () => surface.renderer.dispose?.(),
            () => disposeProviderIfOwned(surface.provider),
          ]) {
            try {
              cleanup();
            } catch (error) {
              errors.push(error);
            }
          }
          zeroCanvasBuffer(surface.canvas);
          canvases.delete(surface.canvas);
          if (errors.length === 1) throw errors[0];
          if (errors.length > 1) {
            throw new AggregateError(errors, 'SurfaceScope cleanup failed');
          }
        },
      };
      (surface as { publicView: SurfaceScope }).publicView = Object.freeze({
        generation: surface.generation,
        backend: surface.backend,
        canvas: surface.canvas,
        renderer: surface.renderer,
        viewport: surface.viewport,
        get actions() {
          return surface.actions;
        },
        get disposed() {
          return surface.disposed;
        },
        dispose: () => surface.dispose(),
      });
      committedSurface = surface;

      if (committedDefinition) {
        bindSceneActions(surface, committedDefinition, savedProfile);
        assertStillValid();
      }

      const onLostSignal = (info?: CanvasSurfaceLossInfo): void => {
        if (!committed) {
          preCommitLoss = info ?? { reason: 'device_lost' };
          return;
        }
        handleSurfaceLost(surface, info ?? { reason: 'device_lost' });
      };
      attachSurfaceLossListeners(surface, onLostSignal);
      assertStillValid();

      if (wasFocused && typeof canvas.focus === 'function') {
        canvas.focus({ preventScroll: true });
        assertStillValid();
      }

      const pendingLoss = preCommitLoss ?? getDeviceLost();
      if (pendingLoss) {
        throw new Error(pendingLoss.message ?? 'Candidate renderer lost device before commit');
      }
      assertStillValid();

      committed = true;
      activeSurface = surface;
      currentDomCanvas = canvas;
      surfaceGeneration = generation;
      canvases.add(canvas);
      setLossForwarder(onLostSignal);

      if (previous && previous !== surface) {
        try {
          previous.dispose();
        } catch {
          // Old surface teardown must not undo the newly committed surface.
        }
        // 旧 viewport 卸载可能还原容器的 position: static，这里确保新画布容器维持相对定位并在卸载时干净还原。
        ensureContainerRelative(surface);
      } else if (domSwapMode !== 'none' && oldCanvas && oldCanvas !== canvas) {
        zeroCanvasBuffer(oldCanvas);
        canvases.delete(oldCanvas);
      }
      return surface;
    } catch (error) {
      rollbackCandidate();
      throw error;
    }
  };

  const prepareCandidateAsync = async (
    provider: CanvasBackendProvider,
    epoch: number,
    opCancellation: Cancellation,
    shouldTrialDraw: boolean,
  ): Promise<PreparedCandidate | undefined> => {
    const candidateGeneration = surfaceGeneration + 1;
    const candidateCanvas = ownerDocument.createElement('canvas');
    const candidateTargets = createSurfaceTargetStore(
      candidateGeneration,
      ownerDocument,
      width,
      height,
    );
    const resolution = resolveCurrentResolution();
    let lossForwarder: ((info?: CanvasSurfaceLossInfo) => void) | undefined;
    let deferredLoss: CanvasSurfaceLossInfo | undefined;
    const getDeferredLoss = (): CanvasSurfaceLossInfo | undefined => deferredLoss;
    let renderer: CanvasRuntimeRenderer | undefined;
    let disposedCandidate = false;

    const disposeCandidate = (): void => {
      if (disposedCandidate) return;
      disposedCandidate = true;
      lossForwarder = undefined;
      try {
        candidateTargets.dispose();
      } catch {
        // Ignore candidate target cleanup error.
      }
      try {
        renderer?.dispose?.();
      } catch {
        // Ignore candidate renderer cleanup error.
      }
      try {
        disposeProviderIfOwned(provider);
      } catch {
        // Ignore candidate provider cleanup error.
      }
      zeroCanvasBuffer(candidateCanvas);
    };

    const isStale = (): boolean => closed || epoch !== surfaceEpoch || opCancellation.aborted;

    try {
      if (isStale()) {
        disposeCandidate();
        return undefined;
      }
      const factoryContext: CanvasRendererFactoryContext = Object.freeze({
        backend: provider.backend,
        signal: opCancellation,
        maxPixelRatio,
        pixelRatio: fixedPixelRatio,
        onDeviceLost(info?: CanvasSurfaceLossInfo) {
          if (disposedCandidate || closed) return;
          if (lossForwarder) lossForwarder(info);
          else deferredLoss = info ?? { reason: 'device_lost' };
        },
      });
      const maybeRenderer = provider.createRenderer(
        candidateCanvas,
        width,
        height,
        resolution.pixelRatio,
        factoryContext,
      );
      if (isPromiseLike(maybeRenderer)) {
        // 竞争取消信号，避免异步 createRenderer 挂起导致 HostScope.dispose / switchRenderer 死锁；
        // 同时挂载晚到清理，确保取消后才 resolve 的渲染器立即释放。
        let unsubscribeCancel: Cleanup | undefined;
        const cancelPromise = new Promise<never>((_, reject) => {
          if (opCancellation.aborted) {
            reject(opCancellation.reason ?? new Error('Candidate creation cancelled'));
            return;
          }
          unsubscribeCancel = opCancellation.subscribe(() => {
            reject(opCancellation.reason ?? new Error('Candidate creation cancelled'));
          });
        });
        const settledRenderer = Promise.resolve(maybeRenderer).then(
          (late) => {
            if (disposedCandidate || isStale()) {
              try {
                late?.dispose?.();
              } catch {
                // Ignore late cleanup errors.
              }
            }
            return late;
          },
          (error) => {
            if (disposedCandidate || isStale()) return undefined as never;
            throw error;
          },
        );
        try {
          renderer = await Promise.race([settledRenderer, cancelPromise]);
        } finally {
          unsubscribeCancel?.();
        }
      } else {
        renderer = maybeRenderer;
      }
      if (isStale()) {
        disposeCandidate();
        return undefined;
      }
      if (!renderer || renderer.canvas !== candidateCanvas) {
        throw new Error('Renderer belongs to another canvas');
      }
      if (renderer.lost || deferredLoss) {
        throw new Error(deferredLoss?.message ?? 'Candidate renderer lost device during creation');
      }
      renderer.resize(width, height, resolution.pixelRatio);
      if (shouldTrialDraw) {
        runTrialDraw(renderer, candidateTargets, resolution);
      }
      const trialLoss = getDeferredLoss();
      if (renderer.lost || trialLoss) {
        throw new Error(trialLoss?.message ?? 'Candidate renderer lost device during trial draw');
      }
      if (isStale()) {
        disposeCandidate();
        return undefined;
      }
      const readyRenderer = renderer;
      return {
        canvas: candidateCanvas,
        renderer: readyRenderer,
        provider,
        targets: candidateTargets,
        generation: candidateGeneration,
        setLossForwarder(handler) {
          lossForwarder = handler;
          if (deferredLoss) {
            const info = deferredLoss;
            deferredLoss = undefined;
            handler(info);
          }
        },
        getDeviceLost() {
          if (deferredLoss) return deferredLoss;
          if (readyRenderer.lost) return { reason: 'device_lost', message: 'Renderer lost device' };
          return undefined;
        },
        dispose: disposeCandidate,
      };
    } catch (error) {
      disposeCandidate();
      throw error;
    }
  };

  const prepareCandidateSync = (
    provider: CanvasBackendProvider,
    canvas: HTMLCanvasElement,
    shouldTrialDraw: boolean,
  ): PreparedCandidate => {
    const candidateGeneration = surfaceGeneration + 1;
    const candidateTargets = createSurfaceTargetStore(
      candidateGeneration,
      ownerDocument,
      width,
      height,
    );
    const resolution = resolveCurrentResolution();
    const localCancel = new Cancellation();
    let lossForwarder: ((info?: CanvasSurfaceLossInfo) => void) | undefined;
    let deferredLoss: CanvasSurfaceLossInfo | undefined;
    const getDeferredLoss = (): CanvasSurfaceLossInfo | undefined => deferredLoss;
    let renderer: CanvasRuntimeRenderer | undefined;
    let disposedCandidate = false;

    const disposeCandidate = (): void => {
      if (disposedCandidate) return;
      disposedCandidate = true;
      localCancel.cancel();
      lossForwarder = undefined;
      try {
        candidateTargets.dispose();
      } catch {
        // Ignore cleanup errors.
      }
      try {
        renderer?.dispose?.();
      } catch {
        // Ignore cleanup errors.
      }
      try {
        disposeProviderIfOwned(provider);
      } catch {
        // Ignore cleanup errors.
      }
      zeroCanvasBuffer(canvas);
    };

    try {
      const factoryContext: CanvasRendererFactoryContext = Object.freeze({
        backend: provider.backend,
        signal: localCancel,
        maxPixelRatio,
        pixelRatio: fixedPixelRatio,
        onDeviceLost(info?: CanvasSurfaceLossInfo) {
          if (disposedCandidate || closed) return;
          if (lossForwarder) lossForwarder(info);
          else deferredLoss = info ?? { reason: 'device_lost' };
        },
      });
      const maybeRenderer = provider.createRenderer(
        canvas,
        width,
        height,
        resolution.pixelRatio,
        factoryContext,
      );
      if (isPromiseLike(maybeRenderer)) {
        void Promise.resolve(maybeRenderer).then(
          (late) => {
            try {
              late?.dispose?.();
            } catch {
              // Ignore late cleanup errors.
            }
          },
          () => {},
        );
        throw new Error('Async createRenderer requires backends/backend or switchRenderer()');
      }
      renderer = maybeRenderer;
      if (!renderer || renderer.canvas !== canvas) {
        throw new Error('Renderer belongs to another canvas');
      }
      if (renderer.lost || deferredLoss) {
        throw new Error(deferredLoss?.message ?? 'Renderer lost device during creation');
      }
      if (shouldTrialDraw) {
        renderer.resize(width, height, resolution.pixelRatio);
        runTrialDraw(renderer, candidateTargets, resolution);
      }
      const trialLoss = getDeferredLoss();
      if (renderer.lost || trialLoss) {
        throw new Error(trialLoss?.message ?? 'Renderer lost device during trial draw');
      }
      const readyRenderer = renderer;
      return {
        canvas,
        renderer: readyRenderer,
        provider,
        targets: candidateTargets,
        generation: candidateGeneration,
        setLossForwarder(handler) {
          lossForwarder = handler;
          if (deferredLoss) {
            const info = deferredLoss;
            deferredLoss = undefined;
            handler(info);
          }
        },
        getDeviceLost() {
          if (deferredLoss) return deferredLoss;
          if (readyRenderer.lost) return { reason: 'device_lost', message: 'Renderer lost device' };
          return undefined;
        },
        dispose: disposeCandidate,
      };
    } catch (error) {
      disposeCandidate();
      throw error;
    }
  };

  const runRecovery = async (
    lostSurface: InternalSurfaceScope,
    epoch: number,
    lossInfo: CanvasSurfaceLossInfo,
  ): Promise<void> => {
    const opCancellation = new Cancellation();
    pendingCancellation?.cancel(new Error('Superseded by device recovery'));
    pendingCancellation = opCancellation;

    const isStale = (): boolean =>
      closed || epoch !== surfaceEpoch || activeSurface !== lostSurface || !lostSurface.lost;

    if (isStale()) return;

    transitionState('recovering', lossInfo);
    let lastError: unknown = new Error(lossInfo.message ?? lossInfo.reason);

    // 1. 先在同后端重试，通过全新候选 <canvas> 完成上下文与首帧试绘校验。
    for (let attempt = 0; attempt < maxRecoveryRetries; attempt++) {
      if (isStale()) return;
      try {
        const prepared = await prepareCandidateAsync(
          lostSurface.provider,
          epoch,
          opCancellation,
          options.trialDraw !== false,
        );
        if (!prepared || isStale()) {
          prepared?.dispose();
          return;
        }
        const committed = commitSurface(prepared, true, () => !isStale());
        if (pendingCancellation === opCancellation) pendingCancellation = undefined;
        // 旧 Surface 的 dispose() 可能同步触发新的 switchRenderer 或 Host 销毁；被取代则停止发布 ready。
        if (closed || epoch !== surfaceEpoch || opCancellation.aborted || activeSurface !== committed) {
          return;
        }
        if (!committed.lost) {
          transitionState('ready', undefined, committed.backend);
        }
        markInitialSurfaceReady();
        return;
      } catch (error) {
        lastError = error;
      }
    }

    if (isStale()) return;

    // 2. 同后端重试失败 -> 自动通过 next-backend 降级到下一级可用后端。
    const fallbacks = resolveRecoveryFallbacks(lostSurface);
    transitionState('next-backend', lastError);

    for (let index = 0; index < fallbacks.length; index++) {
      if (isStale()) return;
      if (index > 0) {
        transitionState('next-backend', lastError);
      }
      const fallbackProvider = fallbacks[index]!;
      transitionState('creating', undefined, fallbackProvider.backend);
      try {
        const prepared = await prepareCandidateAsync(
          fallbackProvider,
          epoch,
          opCancellation,
          options.trialDraw !== false,
        );
        if (!prepared || isStale()) {
          prepared?.dispose();
          return;
        }
        const committed = commitSurface(prepared, true, () => !isStale());
        if (pendingCancellation === opCancellation) pendingCancellation = undefined;
        // 旧 Surface 的 dispose() 可能同步触发新的 switchRenderer 或 Host 销毁；被取代则停止发布 ready。
        if (closed || epoch !== surfaceEpoch || opCancellation.aborted || activeSurface !== committed) {
          return;
        }
        if (!committed.lost) {
          transitionState('ready', undefined, committed.backend);
        }
        markInitialSurfaceReady();
        return;
      } catch (error) {
        lastError = error;
      }
    }

    if (isStale()) return;
    if (fallbacks.length > 0) {
      transitionState('next-backend', lastError);
    }
    if (pendingCancellation === opCancellation) pendingCancellation = undefined;
    const failure = new CanvasHostError('recover', lastError);
    transitionState('failed', failure);
    options.onError(failure);
  };

  function handleSurfaceLost(surface: InternalSurfaceScope, info: CanvasSurfaceLossInfo): void {
    if (closed || surface.disposed || activeSurface !== surface) return;
    if (surface.lost) return;
    surface.lost = true;

    // 若当前已有 switchRenderer 在进行，不打断切换，只标记旧表面不可回滚。
    if (stateCell() === 'switching') return;

    const epoch = ++surfaceEpoch;
    cancelScheduledRecovery?.();
    cancelScheduledRecovery = undefined;
    transitionState('lost', info);

    if (!autoRecover) return;

    let cancelled = false;
    cancelScheduledRecovery = () => {
      cancelled = true;
    };
    queueMicrotask(() => {
      if (cancelled || closed || epoch !== surfaceEpoch || activeSurface !== surface) return;
      cancelScheduledRecovery = undefined;
      void runRecovery(surface, epoch, info);
    });
  }

  const runInitialProbeAsync = async (
    providers: readonly CanvasBackendProvider[],
    epoch: number,
    opCancellation: Cancellation,
  ): Promise<void> => {
    const isStale = (): boolean => closed || epoch !== surfaceEpoch || opCancellation.aborted;
    let lastError: unknown = new Error('No renderer backend available');

    for (let index = 0; index < providers.length; index++) {
      if (isStale()) return;
      if (index > 0) {
        transitionState('next-backend', lastError);
      }
      const provider = providers[index]!;
      transitionState('creating', undefined, provider.backend);
      try {
        const prepared = await prepareCandidateAsync(
          provider,
          epoch,
          opCancellation,
          options.trialDraw !== false,
        );
        if (!prepared || isStale()) {
          prepared?.dispose();
          return;
        }
        const committed = commitSurface(prepared, true, () => !isStale());
        if (pendingCancellation === opCancellation) pendingCancellation = undefined;
        // 旧 Surface 的 dispose() 可能同步触发新的 switchRenderer 或 Host 销毁；被取代则停止发布 ready。
        if (closed || epoch !== surfaceEpoch || opCancellation.aborted || activeSurface !== committed) {
          return;
        }
        if (!committed.lost) {
          transitionState('ready', undefined, committed.backend);
        }
        markInitialSurfaceReady();
        return;
      } catch (error) {
        lastError = error;
      }
    }

    if (isStale()) return;
    transitionState('next-backend', lastError);
    if (pendingCancellation === opCancellation) pendingCancellation = undefined;
    const failure = new CanvasHostError('surface', lastError);
    transitionState('failed', failure);
    options.onError(failure);
  };

  const switchRenderer = async (
    target: CanvasBackendTarget,
    switchOptions: SwitchRendererOptions = {},
  ): Promise<CanvasSurfaceInfo> => {
    if (closed) {
      throw new CanvasHostError('switchRenderer', new Error('Canvas is not active'));
    }
    const epoch = ++surfaceEpoch;
    cancelScheduledRecovery?.();
    cancelScheduledRecovery = undefined;
    pendingCancellation?.cancel(new Error('Renderer switch superseded'));
    const opCancellation = new Cancellation();
    pendingCancellation = opCancellation;

    const previousSurface = activeSurface;
    const keepPreviousOnFailure = switchOptions.keepPreviousOnFailure ?? true;
    const shouldTrialDraw = switchOptions.trialDraw ?? options.trialDraw ?? true;
    const candidates = [
      normalizeBackendProvider(target, options),
      ...(switchOptions.fallback ?? []).map((item) => normalizeBackendProvider(item, options)),
    ];

    const isStale = (): boolean => closed || epoch !== surfaceEpoch || opCancellation.aborted;

    transitionState('switching');
    let lastError: unknown = new Error('Renderer switch failed');

    for (let index = 0; index < candidates.length; index++) {
      if (isStale()) {
        throw new CanvasHostError('switchRenderer', new Error('Renderer switch superseded'));
      }
      if (index > 0) {
        transitionState('next-backend', lastError);
      }
      const provider = candidates[index]!;
      transitionState('creating', undefined, provider.backend);
      try {
        const prepared = await prepareCandidateAsync(
          provider,
          epoch,
          opCancellation,
          shouldTrialDraw,
        );
        if (!prepared || isStale()) {
          prepared?.dispose();
          throw new CanvasHostError('switchRenderer', new Error('Renderer switch superseded'));
        }
        const committed = commitSurface(prepared, true, () => !isStale());
        if (pendingCancellation === opCancellation) pendingCancellation = undefined;
        if (isStale()) {
          throw new CanvasHostError('switchRenderer', new Error('Renderer switch superseded'));
        }
        if (!committed.lost) {
          transitionState('ready', undefined, committed.backend);
        }
        markInitialSurfaceReady();
        return Object.freeze({
          backend: committed.backend,
          canvas: committed.canvas,
          generation: committed.generation,
          state: stateCell(),
        });
      } catch (error) {
        if (isStale()) {
          throw new CanvasHostError('switchRenderer', new Error('Renderer switch superseded'));
        }
        lastError = error;
      }
    }

    if (isStale()) {
      throw new CanvasHostError('switchRenderer', new Error('Renderer switch superseded'));
    }
    if (pendingCancellation === opCancellation) pendingCancellation = undefined;
    const failure = new CanvasHostError('switchRenderer', lastError);

    if (
      keepPreviousOnFailure &&
      previousSurface &&
      !previousSurface.disposed &&
      !previousSurface.lost &&
      activeSurface === previousSurface
    ) {
      // 候选创建/试绘全部失败但旧画布健康：销毁候选画布并保持旧画布继续渲染。
      transitionState('ready', failure, previousSurface.backend);
      throw failure;
    }

    transitionState('next-backend', failure);
    transitionState('failed', failure);
    options.onError(failure);
    throw failure;
  };

  const whenSurfaceReady = (): Promise<CanvasSurfaceInfo> => {
    if (closed) {
      return Promise.reject(new CanvasHostError('surface', new Error('Canvas is disposed')));
    }
    const current = stateCell();
    if (current === 'ready') {
      const info = currentSurfaceInfo();
      if (info) return Promise.resolve(info);
    }
    if (current === 'failed') {
      return Promise.reject(
        new CanvasHostError('surface', new Error('Canvas surface is in failed state')),
      );
    }
    return new Promise<CanvasSurfaceInfo>((resolve, reject) => {
      readyWaiters.add({ resolve, reject });
    });
  };

  // --- Initial SurfaceScope bootstrap ---
  const isMultiBackendMode =
    options.backends !== undefined ||
    options.backend !== undefined ||
    options.fallbackBackends !== undefined;

  if (!isMultiBackendMode) {
    // 0.6.0 同步单后端模式：直接初始化给定 canvas，保持 100% 同步语义与单次上下文创建。
    const provider = normalizeBackendProvider(options.createRenderer ?? 'canvas2d', options);
    try {
      transitionState('creating', undefined, provider.backend);
      const prepared = prepareCandidateSync(
        provider,
        initialCanvas,
        options.trialDraw === true,
      );
      const committed = commitSurface(prepared, false, () => !closed);
      if (!committed.lost) {
        transitionState('ready', undefined, committed.backend);
      }
      markInitialSurfaceReady();
    } catch (error) {
      transitionState('failed', error);
      try {
        dispose();
      } catch (cleanup) {
        throw new CanvasHostError('create', new AggregateError([error, cleanup]));
      }
      throw new CanvasHostError('create', error);
    }
  } else {
    // 0.7.0 多后端探测与自动降级模式：全程走候选 <canvas> + 首帧试绘 + 原子替换。
    const targets: CanvasBackendTarget[] = options.backends
      ? [...options.backends]
      : options.backend === 'auto'
        ? ['webgpu', 'webgl2', 'canvas2d']
        : options.backend !== undefined
          ? [options.backend, ...(options.fallbackBackends ?? [])]
          : [options.createRenderer ?? 'canvas2d', ...(options.fallbackBackends ?? [])];
    const providers = targets.map((target) => normalizeBackendProvider(target, options));
    const epoch = ++surfaceEpoch;
    const opCancellation = new Cancellation();
    pendingCancellation = opCancellation;
    void runInitialProbeAsync(providers, epoch, opCancellation);
  }

  return Object.freeze({
    controller,
    hostScope: controller,
    get sceneScope() {
      return controller.sceneScope;
    },
    get surfaceScope() {
      return activeSurface?.publicView;
    },
    get canvas() {
      return currentDomCanvas;
    },
    get viewport() {
      if (!activeSurface) {
        throw new CanvasHostError('surface', new Error('Canvas surface is not ready'));
      }
      return activeSurface.viewport;
    },
    get renderer() {
      if (!activeSurface) {
        throw new CanvasHostError('surface', new Error('Canvas surface is not ready'));
      }
      return activeSurface.renderer;
    },
    get actions() {
      return activeSurface?.actions;
    },
    surfaceState,
    backend,
    get surfaceGeneration() {
      return surfaceGeneration;
    },
    get disposed() {
      return closed;
    },
    switchRenderer,
    whenSurfaceReady,
    notifyDeviceLost(info?: CanvasSurfaceLossInfo) {
      if (!activeSurface || activeSurface.disposed) return;
      handleSurfaceLost(activeSurface, info ?? { reason: 'device_lost' });
    },
    dispose,
  });
}
