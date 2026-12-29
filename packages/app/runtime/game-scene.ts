import type {
  CancellationSignal,
  Cleanup,
  Scope,
  System,
} from '@xiaobaibaifqy/jingchuanchu-core';
import {
  installSceneModules,
  type Scene,
  type SceneContext,
  type SceneModule,
  type SceneResources,
} from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import type { Token, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  createSceneGraphics2D,
  createRenderList2D,
  createRenderTarget2D,
  RenderList2D,
  RenderTarget2D,
  type BitmapTextDraw,
  type Camera2D,
  type Canvas2D,
  type CircleDraw,
  type CompositeMode2D,
  type CompositeOptions,
  type Frame2D,
  type LineDraw,
  type PortableTextureSource,
  type QuadRibbonDraw,
  type RectDraw,
  type RenderPassOptions,
  type RenderTargetSpec,
  type SceneGraphics2D,
  type SpriteDraw,
  type Texture2D,
  type Texture2DOptions,
  type TilemapDraw,
  type TrailDraw,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
export {
  createRenderList2D,
  createRenderTarget2D,
  createSceneGraphics2D,
  RenderList2D,
  RenderTarget2D,
};
export type {
  BitmapTextDraw,
  CircleDraw,
  CompositeMode2D,
  CompositeOptions,
  Frame2D,
  LineDraw,
  QuadRibbonDraw,
  RectDraw,
  RenderList2D as RenderList2DType,
  RenderPassOptions,
  RenderTargetSpec,
  SceneGraphics2D,
  SpriteDraw,
  TilemapDraw,
  TrailDraw,
};
import { snapshot, type ReadonlyData } from '../state.js';
import type { AudioControls } from './application-audio.js';
import type { ComponentContext } from './component-types.js';
import {
  defineActions,
  ActionSampler,
  type ActionEntries,
  type ActionDefinitions,
  type ActionSnapshot,
} from './input-actions.js';
import {
  createGameClock,
  type GameClock,
  type GameClockTaskError,
  type TaskErrorPolicy,
} from './game-clock.js';
import type { Viewport } from './viewport.js';

const GAME_SCENE = Symbol('game scene');
const CLOCK = '$game-clock';
type NoActions = {};

export type CanvasBackendKind = 'webgpu' | 'webgl2' | 'canvas2d' | 'custom';

export interface CanvasSurfaceLossInfo {
  readonly reason: string;
  readonly message?: string;
  readonly cause?: unknown;
}

export function createSceneGraphics(
  scope: Scope,
  getDefaultSize?: () => { readonly width: number; readonly height: number },
): SceneGraphics2D {
  const inner = createSceneGraphics2D();
  scope.own(() => {
    inner.dispose();
  });

  return Object.freeze({
    get disposed() {
      return inner.disposed;
    },
    get textureCount() {
      return inner.textureCount;
    },
    get targetCount() {
      return inner.targetCount;
    },
    createTexture(source: PortableTextureSource, options?: Texture2DOptions): Texture2D {
      return inner.createTexture(source, options);
    },
    createTarget(spec?: RenderTargetSpec): RenderTarget2D {
      const target = inner.createTarget(spec);
      if (spec?.width === undefined && spec?.height === undefined) {
        const defaultSize = getDefaultSize?.();
        if (
          defaultSize &&
          Number.isFinite(defaultSize.width) &&
          defaultSize.width > 0 &&
          Number.isFinite(defaultSize.height) &&
          defaultSize.height > 0
        ) {
          target.resolveDimensions(defaultSize.width, defaultSize.height, 1);
        }
      }
      return target;
    },
    dispose(): void {
      inner.dispose();
    },
  });
}

export type CanvasRuntimeRenderer = Pick<
  Canvas2D,
  'canvas' | 'resize' | 'toPoint' | 'clear' | 'drawWorld'
> & {
  readonly backend?: CanvasBackendKind;
  readonly lost?: boolean;
  /** Optional native RenderList2D draw path provided by 0.7.0 renderers. */
  drawList?(list: RenderList2D, camera?: Camera2D): void;
  /** Optional native multi-pass Frame2D entry point provided by 0.7.0 renderers. */
  renderFrame?(draw: (frame: Frame2D) => void): void;
  /** Optional logical render target validity query provided by 0.7.0 renderers. */
  isTargetValid?(target: RenderTarget2D): boolean;
  /** Optional device-loss subscription hook for custom/GPU renderers. */
  onDeviceLost?(listener: (info: CanvasSurfaceLossInfo) => void): Cleanup | void;
  /** Optional Promise-like device-loss signal (e.g. WebGPU device.lost). */
  readonly deviceLost?: PromiseLike<CanvasSurfaceLossInfo>;
  dispose?(): void;
};

export type GameSceneAccess = Pick<
  ComponentContext<{}, {}, {}>,
  'assets' | 'useStore' | 'useTheme'
> & { readonly audio?: AudioControls | undefined };

export interface GameSceneContext<P, D, A extends ActionEntries>
  extends SceneContext, GameSceneAccess {
  readonly world: World;
  readonly audio: AudioControls;
  readonly props: ReadonlyData<P>;
  readonly prepared: D;
  readonly clock: GameClock;
  readonly actions: ActionSnapshot<A>;
  readonly graphics: SceneGraphics2D;
}

export interface GameSceneRenderContext<P, D, A extends ActionEntries> {
  readonly world: World;
  readonly props: ReadonlyData<P>;
  readonly prepared: D;
  readonly actions: ActionSnapshot<A>;
  readonly renderer: CanvasRuntimeRenderer;
  readonly viewport: Viewport;
  readonly graphics: SceneGraphics2D;
  readonly frame: Frame2D;
  readonly resources: SceneResources;
  readonly delta: number;
  readonly tick: number;
  readonly alpha: number;
  getResource<T>(token: Token<T>): T;
  hasResource<T>(token: Token<T>): boolean;
}

export interface SceneRenderInvocation {
  readonly world: World;
  readonly renderer: CanvasRuntimeRenderer;
  readonly viewport: Viewport;
  readonly frame: Frame2D;
  readonly delta: number;
  readonly tick: number;
  readonly alpha: number;
}

/** Committed SceneScope holding logical world state, SceneResources, GameClock, and SceneGraphics2D. */
export interface SceneScope {
  readonly id: string;
  readonly definition: GameSceneDefinition<any, any, any>;
  readonly scope: Scope;
  readonly signal: CancellationSignal;
  readonly resources: SceneResources;
  readonly clock: GameClock;
  readonly graphics: SceneGraphics2D;
  readonly hasCustomRender: boolean;
  readonly disposed: boolean;
  render(invocation: SceneRenderInvocation): void;
}

export interface GameSceneOptions<P, D, A extends ActionEntries> {
  readonly id: string;
  readonly actions?: ActionDefinitions<A>;
  readonly taskErrorPolicy?: TaskErrorPolicy;
  readonly onTaskError?: (error: GameClockTaskError, context: GameSceneContext<P, D, A>) => void;
  readonly prepare?: (signal: CancellationSignal, props: ReadonlyData<P>) => D | PromiseLike<D>;
  readonly setup: (context: GameSceneContext<P, D, A>) => void;
  readonly render?: (context: GameSceneRenderContext<P, D, A>) => void;
  readonly onPause?: (context: GameSceneContext<P, D, A>) => void;
  readonly onResume?: (context: GameSceneContext<P, D, A>) => void;
}

export interface GameSceneDefinition<P, D, A extends ActionEntries> extends GameSceneOptions<
  P,
  D,
  A
> {
  readonly [GAME_SCENE]: true;
}

export class GameSceneError extends Error {
  readonly module = 'canvas-host';
  constructor(
    readonly source: string,
    readonly operation: string,
    cause: unknown,
  ) {
    super(
      `Game scene ${source}: ${operation} failed${cause instanceof Error ? ': ' + cause.message : ''}`,
      { cause },
    );
    this.name = 'GameSceneError';
  }
}

export function defineGameScene<
  P = Record<string, never>,
  D = void,
  A extends ActionEntries = NoActions,
>(options: GameSceneOptions<P, D, A>): GameSceneDefinition<P, D, A> {
  if (
    !options ||
    typeof options.id !== 'string' ||
    !options.id.trim() ||
    typeof options.setup !== 'function' ||
    [options.prepare, options.render, options.onPause, options.onResume, options.onTaskError].some(
      (hook) => hook !== undefined && typeof hook !== 'function',
    ) ||
    (options.taskErrorPolicy !== undefined &&
      options.taskErrorPolicy !== 'strict' &&
      options.taskErrorPolicy !== 'report-and-continue')
  )
    throw new GameSceneError(
      options?.id ?? '<scene>',
      'define',
      new Error('An id and valid lifecycle functions are required'),
    );
  if (options.actions) new ActionSampler(options.actions);
  return Object.freeze({ ...options, [GAME_SCENE]: true as const });
}

function synchronous(callback: () => void): void {
  const result: unknown = callback();
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as PromiseLike<unknown>).then === 'function'
  ) {
    void Promise.resolve(result).catch(() => {});
    throw new Error('Scene setup/render/pause/resume hooks must be synchronous');
  }
}

export interface AdaptGameSceneOptions {
  readonly onSceneScope?: (sceneScope: SceneScope) => void;
  readonly getViewportSize?: () => { readonly width: number; readonly height: number };
}

/** Internal adapter. Each transition/restart creates a fresh core Scene and SceneScope. */
export function adaptGameScene<P, D, A extends ActionEntries>(
  definition: GameSceneDefinition<P, D, A>,
  props: P,
  services: (
    context: SceneContext,
  ) => GameSceneAccess & {
    readActions(tick?: number): ActionSnapshot<A>;
    setActive?(active: boolean): void;
  },
  options?: AdaptGameSceneOptions,
): Scene {
  if (definition[GAME_SCENE] !== true)
    throw new GameSceneError('<scene>', 'adapt', new Error('Expected defineGameScene(...)'));
  const fail = (operation: string, error: unknown) =>
    new GameSceneError(definition.id, operation, error);
  let inputs: ReadonlyData<P>;
  try {
    inputs = snapshot(props);
  } catch (error) {
    throw fail('props', error);
  }
  let prepared: D,
    context: GameSceneContext<P, D, A> | undefined,
    used = false;
  const neutral = new ActionSampler(
    definition.actions ?? (defineActions({}) as ActionDefinitions<A>),
  ).read();
  let actions = neutral;
  let setActivity: ((active: boolean) => void) | undefined;
  const hook = (operation: 'onPause' | 'onResume'): void => {
    if (!context || context.signal.aborted) return;
    try {
      actions = neutral;
      context.clock.setActive(operation === 'onResume');
      setActivity?.(operation === 'onResume');
      const callback = definition[operation];
      if (callback) synchronous(() => callback(context!));
    } catch (error) {
      throw fail(operation, error);
    }
  };
  return {
    id: definition.id,
    async prepare(signal) {
      if (used)
        throw fail(
          'prepare',
          new Error('A scene instance cannot be reused; adapt the definition again'),
        );
      used = true;
      try {
        signal.throwIfAborted();
        prepared = definition.prepare ? await definition.prepare(signal, inputs) : (undefined as D);
        signal.throwIfAborted();
      } catch (error) {
        throw fail('prepare', error);
      }
    },
    setup(core) {
      try {
        core.signal.throwIfAborted();
        const access = services(core);
        setActivity = access.setActive;
        const graphics = createSceneGraphics(core.scope, options?.getViewportSize);
        // 场景内表现任务默认隔离异常，避免单次 timer/tween 报错触发 Engine.stop() 停机。
        const clock = createGameClock({
          scope: core.scope,
          source: definition.id,
          world: core.engine.world,
          taskErrorPolicy: definition.taskErrorPolicy ?? 'report-and-continue',
          ...(definition.onTaskError
            ? {
                onTaskError: (error) => {
                  if (context) definition.onTaskError!(error, context);
                },
              }
            : {}),
        });
        let scopeDisposed = false;
        const sceneScope: SceneScope = Object.freeze({
          id: definition.id,
          definition,
          scope: core.scope,
          signal: core.signal,
          resources: core.resources,
          clock,
          graphics,
          hasCustomRender: typeof definition.render === 'function',
          get disposed() {
            return scopeDisposed || core.signal.aborted;
          },
          render(invocation: SceneRenderInvocation): void {
            if (!definition.render || scopeDisposed || core.signal.aborted) return;
            const renderContext: GameSceneRenderContext<P, D, A> = Object.freeze({
              world: invocation.world,
              props: inputs,
              prepared,
              get actions() {
                return actions;
              },
              renderer: invocation.renderer,
              viewport: invocation.viewport,
              graphics,
              frame: invocation.frame,
              resources: core.resources,
              delta: invocation.delta,
              tick: invocation.tick,
              alpha: invocation.alpha,
              getResource: core.getResource,
              hasResource: core.hasResource,
            });
            try {
              synchronous(() => definition.render!(renderContext));
            } catch (error) {
              throw fail('render', error);
            }
          },
        });
        options?.onSceneScope?.(sceneScope);

        context = Object.freeze({
          ...core,
          world: core.engine.world,
          props: inputs,
          prepared,
          clock,
          graphics,
          get actions() {
            return actions;
          },
          get audio() {
            const audio = access.audio;
            if (!audio) throw fail('audio', new Error('Scene audio is not configured'));
            return audio;
          },
          get assets() {
            return access.assets;
          },
          useStore: access.useStore.bind(access),
          useTheme: access.useTheme.bind(access),
          addSystem(system: System) {
            if (system.id === CLOCK) throw fail('addSystem', new Error('Reserved clock system id'));
            core.addSystem({
              ...system,
              ...((system.phase ?? 'fixed') === 'fixed'
                ? { after: [...(system.after ?? []), CLOCK] }
                : {}),
            });
          },
          install(modules: readonly SceneModule[]) {
            installSceneModules(context!, modules);
          },
        });
        core.scope.own(() => {
          scopeDisposed = true;
          actions = neutral;
        });
        core.addSystem({
          id: CLOCK,
          update({ delta, tick }) {
            actions = access.readActions(tick);
            clock.advance(delta);
          },
        });
        synchronous(() => definition.setup(context!));
        core.signal.throwIfAborted();
      } catch (error) {
        throw fail('setup', error);
      }
    },
    onPause: () => hook('onPause'),
    onResume: () => hook('onResume'),
  };
}
