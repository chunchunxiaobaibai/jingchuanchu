import { defineComponent, input, output } from './component.js';
import { getComponentMount } from './component-runtime.js';
import { signal, SIGNAL, type ReadSignal } from './reactivity.js';
import {
  createCanvasRuntime,
  type CanvasBackendKind,
  type CanvasBackendProvider,
  type CanvasBackendTarget,
  type CanvasRendererFactory,
  type CanvasRendererFactoryContext,
  type CanvasRuntimeRenderer,
  type CanvasSurfaceInfo,
  type CanvasSurfaceLossInfo,
  type CanvasSurfaceStateEvent,
  type SurfaceScope,
  type SurfaceState,
  type SwitchRendererOptions,
} from './canvas-runtime.js';
import { CanvasHostError, type HostScope } from './canvas-host.js';
import type { GameSceneDefinition } from './game-scene.js';
import type { ActionEntries, AxisAction } from './input-actions.js';

/** Type erasure is limited to the component's heterogeneous scene input. switchTo/forScene remain generic. */
export type GameCanvasScene = GameSceneDefinition<any, any, any>;
export type GameCanvasStatus = 'idle' | 'preparing' | 'running' | 'paused' | 'stopped' | 'disposed';
export type GameCanvasOptions = Omit<
  Parameters<typeof createCanvasRuntime>[0],
  'canvas' | 'owner' | 'scope' | 'onError'
>;
export interface GameSceneControls<A extends ActionEntries> {
  setVirtual<K extends keyof A & string>(
    action: K,
    value: A[K] extends AxisAction ? number : boolean,
    source?: string,
  ): void;
}
export interface GameCanvasHandle {
  readonly status: ReadSignal<GameCanvasStatus>;
  readonly surfaceState: ReadSignal<SurfaceState>;
  readonly backend: ReadSignal<CanvasBackendKind | undefined>;
  pause(): void;
  resume(): void;
  restart(): Promise<void>;
  switchTo<P, D, A extends ActionEntries>(
    scene: GameSceneDefinition<P, D, A>,
    props: P,
  ): Promise<void>;
  switchRenderer(
    target: CanvasBackendTarget,
    options?: SwitchRendererOptions,
  ): Promise<CanvasSurfaceInfo>;
  forScene<P, D, A extends ActionEntries>(
    scene: GameSceneDefinition<P, D, A>,
  ): GameSceneControls<A>;
}
export type {
  CanvasBackendKind,
  CanvasBackendProvider,
  CanvasBackendTarget,
  CanvasRendererFactory,
  CanvasRendererFactoryContext,
  CanvasRuntimeRenderer,
  CanvasSurfaceInfo,
  CanvasSurfaceLossInfo,
  CanvasSurfaceStateEvent,
  HostScope,
  SurfaceScope,
  SurfaceState,
  SwitchRendererOptions,
};
export { CanvasHostError };

/** Explicitly register before using <game-canvas>. Give the game-canvas host display:block and an explicit CSS size. */
export const GameCanvas = defineComponent({
  selector: 'game-canvas',
  inputs: {
    scene: input<GameCanvasScene>({ required: true, mode: 'reference' }),
    options: input<GameCanvasOptions>({ required: true, mode: 'reference' }),
    props: input<unknown>({ default: () => ({}) }),
  },
  outputs: {
    ready: output<GameCanvasHandle>(),
    error: output<CanvasHostError>(),
    statusChanged: output<GameCanvasStatus>(),
    surfaceStateChanged: output<CanvasSurfaceStateEvent>(),
  },
  $template: '<canvas ref="canvas"></canvas>',
  setup(context) {
    const mount = getComponentMount(context.scope);
    if (!mount) throw new CanvasHostError('mount', new Error('Component owner is unavailable'));
    let runtime: ReturnType<typeof createCanvasRuntime> | undefined;
    let initialCanvas: HTMLCanvasElement | undefined;
    let mountedOptions: GameCanvasOptions | undefined, lastScene: unknown, lastProps: unknown;
    let closed = false,
      pageActive = true,
      request = 0,
      pending = false;
    const state = signal<GameCanvasStatus>('idle');
    const surfaceStateCell = signal<SurfaceState>('probing');
    const backendCell = signal<CanvasBackendKind | undefined>(undefined);
    const status = Object.freeze(
      Object.defineProperty(() => state(), SIGNAL, { value: true }),
    ) as ReadSignal<GameCanvasStatus>;
    const surfaceState = Object.freeze(
      Object.defineProperty(() => surfaceStateCell(), SIGNAL, { value: true }),
    ) as ReadSignal<SurfaceState>;
    const backend = Object.freeze(
      Object.defineProperty(() => backendCell(), SIGNAL, { value: true }),
    ) as ReadSignal<CanvasBackendKind | undefined>;
    const publish = (value: GameCanvasStatus): void => {
      if (state() === value) return;
      state.set(value);
      if (!closed && !mount.owner.disposed) context.emit('statusChanged', value);
    };
    const refresh = (): void => {
      if (closed) {
        publish('disposed');
        return;
      }
      if (pending) {
        publish('preparing');
        return;
      }
      publish(runtime?.controller.engine.status ?? 'idle');
    };
    const reportedErrors = new WeakSet<object>();
    const report = (error: unknown, operation: string): CanvasHostError => {
      const failure =
        error instanceof CanvasHostError ? error : new CanvasHostError(operation, error);
      if (!closed && !mount.owner.disposed && !reportedErrors.has(failure)) {
        reportedErrors.add(failure);
        context.emit('error', failure);
      }
      return failure;
    };
    const requireRuntime = (): NonNullable<typeof runtime> => {
      if (closed || !runtime || runtime.disposed)
        throw new CanvasHostError('handle', new Error('Canvas is not active'));
      return runtime;
    };
    const operate = async (operation: string, work: () => Promise<void>): Promise<void> => {
      const current = requireRuntime();
      const ticket = ++request;
      pending = true;
      refresh();
      try {
        const currentSurface = current.surfaceState();
        if (currentSurface === 'probing' || currentSurface === 'creating') {
          await Promise.all([work(), current.whenSurfaceReady()]);
        } else {
          await work();
        }
        if (!closed && ticket === request) {
          pending = false;
          refresh();
          context.emit('ready', game);
        }
      } catch (error) {
        if (!closed && ticket === request) {
          pending = false;
          refresh();
          throw report(error, operation);
        }
        throw error;
      }
    };
    const game: GameCanvasHandle = Object.freeze({
      status,
      surfaceState,
      backend,
      pause() {
        requireRuntime().controller.pause();
        refresh();
      },
      resume() {
        requireRuntime().controller.resume();
        refresh();
      },
      restart() {
        const current = requireRuntime();
        return operate('restart', () => current.controller.restart());
      },
      switchTo<P, D, A extends ActionEntries>(scene: GameSceneDefinition<P, D, A>, props: P) {
        const current = requireRuntime();
        return operate('switch', () => current.controller.switchTo(scene, props));
      },
      async switchRenderer(
        target: CanvasBackendTarget,
        switchOptions?: SwitchRendererOptions,
      ): Promise<CanvasSurfaceInfo> {
        const current = requireRuntime();
        try {
          return await current.switchRenderer(target, switchOptions);
        } catch (error) {
          if (!closed && !mount.owner.disposed) {
            throw report(error, 'switchRenderer');
          }
          throw error;
        }
      },
      forScene<P, D, A extends ActionEntries>(
        scene: GameSceneDefinition<P, D, A>,
      ): GameSceneControls<A> {
        const active = (): NonNullable<typeof runtime> => {
          const current = requireRuntime();
          if (current.controller.sceneDefinition !== scene)
            throw new CanvasHostError(
              'virtual',
              new Error('Scene is not committed in this Canvas'),
            );
          return current;
        };
        active();
        return Object.freeze({
          setVirtual<K extends keyof A & string>(
            action: K,
            value: A[K] extends AxisAction ? number : boolean,
            source?: string,
          ) {
            const actions = active().actions;
            if (!actions)
              throw new CanvasHostError('virtual', new Error('Canvas surface is not ready'));
            actions.setVirtual(action, value as never, source);
          },
        });
      },
    });
    const update = (): void => {
      if (!runtime || closed) return;
      if (context.inputs.options() !== mountedOptions) {
        report(
          new Error('Canvas options are fixed for this mount; use viewport CSS for resizing'),
          'options',
        );
        return;
      }
      const scene = context.inputs.scene() as GameCanvasScene,
        props = context.inputs.props();
      if (scene === lastScene && props === lastProps) return;
      lastScene = scene;
      lastProps = props;
      void game.switchTo(scene, props).catch(() => {});
    };
    const start = (canvas: HTMLCanvasElement): void => {
      initialCanvas = canvas;
      mountedOptions = context.inputs.options() as GameCanvasOptions;
      const userSurfaceObserver = mountedOptions.onSurfaceStateChange;
      try {
        runtime = createCanvasRuntime({
          ...mountedOptions,
          canvas,
          owner: mount.owner,
          scope: context.scope,
          onSurfaceStateChange(event) {
            surfaceStateCell.set(event.state);
            backendCell.set(event.backend);
            userSurfaceObserver?.(event);
            if (!closed && !mount.owner.disposed) {
              context.emit('surfaceStateChanged', event);
            }
          },
          onError(error) {
            pending = false;
            refresh();
            report(error, 'frame');
          },
        });
        surfaceStateCell.set(runtime.surfaceState());
        backendCell.set(runtime.backend());
        for (const event of ['started', 'paused', 'resumed', 'stopped', 'disposed'] as const)
          runtime.controller.engine.events.on(event, refresh, context.scope);
        runtime.controller.setActive(pageActive);
        update();
      } catch (error) {
        report(error, 'mount');
        throw error;
      }
    };
    return {
      game,
      start,
      update,
      activate() {
        pageActive = true;
        runtime?.controller.setActive(true);
        refresh();
      },
      deactivate() {
        pageActive = false;
        runtime?.controller.setActive(false);
        refresh();
      },
      destroy() {
        if (closed) return;
        closed = true;
        request++;
        pending = false;
        const activeCanvas = runtime?.canvas;
        runtime?.dispose();
        // 若运行期发生过候选 <canvas> 原子替换，卸载时一并移出替换后的 DOM 节点，避免宿主残留子节点。
        if (activeCanvas && activeCanvas !== initialCanvas && activeCanvas.parentNode) {
          activeCanvas.parentNode.removeChild(activeCanvas);
        }
        surfaceStateCell.set('disposed');
        publish('disposed');
      },
    };
  },
  onMount(c) {
    c.exposed.start(c.element<HTMLCanvasElement>('canvas'));
  },
  onInputsChanged(c) {
    c.exposed.update();
  },
  onActivate(c) {
    c.exposed.activate();
  },
  onDeactivate(c) {
    c.exposed.deactivate();
  },
  onDestroy(c) {
    c.exposed.destroy();
  },
});
