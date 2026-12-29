import { Cancellation, Scope, type CancellationSignal, type Engine, type System } from './index.js';
import type { Entity, EntityGroup, Token } from '@xiaobaibaifqy/jingchuanchu-ecs';

const sceneResourcesJournalControl = new WeakMap<
  SceneResources,
  (journal: Array<() => void> | undefined) => void
>();

/** Per-scene resource store isolated from shared World resources and cleared on rollback or disposal. */
export class SceneResources {
  private readonly values = new Map<symbol, unknown>();
  private journal: Array<() => void> | undefined;
  constructor(private readonly assertActive?: () => void) {
    sceneResourcesJournalControl.set(this, (journal) => {
      this.journal = journal;
    });
  }
  set<T>(token: Token<T>, value: NoInfer<T>): void {
    this.assertActive?.();
    if (this.journal) {
      const had = this.values.has(token.key);
      const previous = this.values.get(token.key);
      this.journal.push(() => {
        if (had) this.values.set(token.key, previous);
        else this.values.delete(token.key);
      });
    }
    this.values.set(token.key, value);
  }
  get<T>(token: Token<T>): T {
    this.assertActive?.();
    if (!this.values.has(token.key)) throw new Error(`Missing scene resource: ${token.name}`);
    return this.values.get(token.key) as T;
  }
  has<T>(token: Token<T>): boolean {
    this.assertActive?.();
    return this.values.has(token.key);
  }
  remove<T>(token: Token<T>): boolean {
    this.assertActive?.();
    if (this.journal && this.values.has(token.key)) {
      const previous = this.values.get(token.key);
      this.journal.push(() => {
        this.values.set(token.key, previous);
      });
    }
    return this.values.delete(token.key);
  }
  clear(): void {
    if (this.journal && this.values.size > 0) {
      const snapshot = [...this.values.entries()];
      this.journal.push(() => {
        for (const [key, value] of snapshot) this.values.set(key, value);
      });
    }
    this.values.clear();
  }
}

export interface SceneModule {
  readonly id: string;
  readonly dependencies?: readonly string[];
  setupScene(context: SceneContext): void;
}
export interface SceneContext {
  readonly engine: Engine;
  readonly scope: Scope;
  readonly signal: CancellationSignal;
  readonly resources: SceneResources;
  create(): Entity;
  adopt(entity: Entity): Entity;
  addSystem(system: System): void;
  install(modules: readonly SceneModule[]): void;
  setResource<T>(token: Token<T>, value: NoInfer<T>): void;
  getResource<T>(token: Token<T>): T;
  hasResource<T>(token: Token<T>): boolean;
  removeResource<T>(token: Token<T>): boolean;
  onCommit(callback: () => void): void;
}
interface SceneInstallBatch {
  cancelled: boolean;
}
interface SceneInstallState {
  readonly installed: Set<string>;
  readonly resources: SceneResources;
  installing: boolean;
  committed: boolean;
  readonly getScope: () => Scope;
  readonly setScope: (scope: Scope) => void;
  readonly getEntities: () => EntityGroup;
  readonly setEntities: (entities: EntityGroup) => void;
  readonly setBatch: (batch: SceneInstallBatch | undefined) => void;
}
const sceneInstallStates = new WeakMap<CancellationSignal, SceneInstallState>();
function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}
function withModuleScope(context: SceneContext, scope: Scope): SceneContext {
  // 复制属性描述符而非展开对象，避免提前触发 GameSceneContext 上的懒加载 getter（如 audio）。
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(context);
  descriptors.scope = {
    value: scope,
    enumerable: true,
    writable: false,
    configurable: false,
  };
  return Object.freeze(Object.defineProperties({}, descriptors)) as SceneContext;
}
/**
 * Install scene-scoped modules against the caller's SceneContext wrapper so system
 * registration preserves wrapper decorators (such as GameSceneContext's $game-clock ordering).
 */
export function installSceneModules(
  context: SceneContext,
  modules: readonly SceneModule[],
): void {
  context.signal.throwIfAborted();
  const state = sceneInstallStates.get(context.signal);
  if (!state) throw new Error('Scene module installation requires an active SceneContext');
  if (state.committed)
    throw new Error('Cannot install scene modules after scene transition has committed');
  if (state.installing) throw new Error('Scene module installation is already in progress');
  const byId = new Map<string, SceneModule>();
  for (const module of modules) {
    if (!module || typeof module.id !== 'string' || !module.id.trim())
      throw new Error('Scene module requires a non-empty id');
    if (typeof module.setupScene !== 'function')
      throw new Error(`Scene module requires setupScene(): ${module.id}`);
    if (byId.has(module.id)) throw new Error(`Duplicate module ID: ${module.id}`);
    if (state.installed.has(module.id))
      throw new Error(`Scene module already installed: ${module.id}`);
    byId.set(module.id, module);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: SceneModule[] = [];
  const visit = (id: string): void => {
    if (visited.has(id) || state.installed.has(id)) return;
    if (visiting.has(id)) throw new Error(`Module dependency cycle: ${id}`);
    const module = byId.get(id);
    if (!module) {
      if (context.engine.hasModule(id)) return;
      throw new Error(`Missing module: ${id}`);
    }
    visiting.add(id);
    for (const dependency of module.dependencies ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
    ordered.push(module);
  };
  for (const module of modules) visit(module.id);

  const previousScope = state.getScope();
  const previousEntities = state.getEntities();
  const batch: SceneInstallBatch = { cancelled: false };
  const scopes: Scope[] = [];
  const resourceUndoLog: Array<() => void> = [];
  const setResourceJournal = sceneResourcesJournalControl.get(state.resources);
  state.installing = true;
  state.setBatch(batch);
  setResourceJournal?.(resourceUndoLog);
  try {
    context.engine.world.withGuard({ isolateDefer: true }, () => {
      try {
        for (const module of ordered) {
          context.signal.throwIfAborted();
          const moduleScope = new Scope();
          const moduleEntities = context.engine.world.createGroup();
          moduleScope.own(() => moduleEntities.dispose());
          scopes.push(moduleScope);
          state.setScope(moduleScope);
          state.setEntities(moduleEntities);
          const result: unknown = module.setupScene(withModuleScope(context, moduleScope));
          if (isPromiseLike(result)) {
            void Promise.resolve(result).catch(() => {});
            throw new Error(`Scene module setup must be synchronous: ${module.id}`);
          }
          context.signal.throwIfAborted();
        }
      } catch (error) {
        batch.cancelled = true;
        const errors: unknown[] = [error];
        for (const scope of scopes.reverse())
          try {
            scope.dispose();
          } catch (cleanupError) {
            errors.push(cleanupError);
          }
        // 在失败模块清理全部完成后再关闭并回滚日志，防止清理回调绕过日志写入幽灵资源。
        setResourceJournal?.(undefined);
        for (let i = resourceUndoLog.length - 1; i >= 0; i--) resourceUndoLog[i]!();
        throw errors.length === 1
          ? error
          : new AggregateError(errors, 'Scene module setup failed');
      }
    });
  } finally {
    setResourceJournal?.(undefined);
    state.setScope(previousScope);
    state.setEntities(previousEntities);
    state.setBatch(undefined);
    state.installing = false;
  }
  for (const scope of scopes) previousScope.own(() => scope.dispose());
  for (const module of ordered) state.installed.add(module.id);
}
export interface Scene {
  id: string;
  prepare?(signal: CancellationSignal): Promise<void>;
  setup(context: SceneContext): void;
  onPause?(): void;
  onResume?(): void;
}
interface ActiveScene {
  scene: Scene;
  scope: Scope;
  cancellation: Cancellation;
  paused: boolean;
}
/** Game scenes own entities/systems/resources; shared Engine services remain owned by the application. */
export class SceneManager {
  readonly managerId: number;
  private current: ActiveScene | undefined;
  private pending: ActiveScene | undefined;
  private generation = 0;
  private closed = false;
  constructor(readonly engine: Engine) {
    this.managerId = engine.allocateSceneManagerId();
    engine.scope.own(() => this.dispose());
  }
  get id(): string | undefined {
    return this.current?.scene.id;
  }
  get paused(): boolean {
    return this.current?.paused ?? false;
  }
  async switchTo(scene: Scene): Promise<void> {
    if (this.closed || this.engine.status === 'disposed')
      throw new Error('Scene manager is disposed');
    // 在取消 pending 之前拦截同步重入，避免嵌套调用破坏正在提交的场景。
    if (this.engine.transitioning)
      throw new Error('Cannot switch scenes during a scene transition');
    this.pending?.cancellation.cancel();
    const candidate: ActiveScene = {
      scene,
      scope: new Scope(),
      cancellation: new Cancellation(),
      paused: false,
    };
    candidate.scope.own(() => candidate.cancellation.cancel());
    this.pending = candidate;
    const prefix = `scene:${this.managerId}:${++this.generation}:${scene.id}:`;
    const resources = new SceneResources(() => candidate.cancellation.throwIfAborted());
    const commitCallbacks: Array<() => void> = [];
    let committed = false;
    let candidateDisposed = false;
    let activeScope = candidate.scope;
    let activeEntities: EntityGroup | undefined;
    let activeBatch: SceneInstallBatch | undefined;
    const installState: SceneInstallState = {
      installed: new Set<string>(),
      resources,
      installing: false,
      committed: false,
      getScope: () => activeScope,
      setScope: (scope) => {
        activeScope = scope;
      },
      getEntities: () => activeEntities!,
      setEntities: (entities) => {
        activeEntities = entities;
      },
      setBatch: (batch) => {
        activeBatch = batch;
      },
    };
    sceneInstallStates.set(candidate.cancellation, installState);
    candidate.scope.own(() => {
      resources.clear();
      commitCallbacks.length = 0;
      installState.installed.clear();
      sceneInstallStates.delete(candidate.cancellation);
    });
    try {
      const preparation = scene.prepare?.(candidate.cancellation);
      let unsubscribe = () => {};
      try {
        // End the transition even if the loader never observes cancellation.
        await Promise.race([
          preparation,
          new Promise<never>((_, reject) => {
            unsubscribe = candidate.cancellation.subscribe(() => {
              reject(candidate.cancellation.reason);
            });
          }),
        ]);
      } finally {
        unsubscribe();
      }
      candidate.cancellation.throwIfAborted();
      if (this.pending !== candidate || this.closed) throw new Error('Scene transition superseded');
      if (this.engine.transitioning)
        throw new Error('Cannot switch scenes during a scene transition');
      let previousDisposeError: unknown;
      let hasPreviousDisposeError = false;
      this.engine.runTransition(() => {
        try {
          const sceneEntities = this.engine.world.createGroup();
          activeEntities = sceneEntities;
          candidate.scope.own(() => sceneEntities.dispose());
          const sceneContext: SceneContext = {
            engine: this.engine,
            scope: candidate.scope,
            signal: candidate.cancellation,
            resources,
            create: () => {
              candidate.cancellation.throwIfAborted();
              return activeEntities!.create();
            },
            adopt: (entity) => {
              candidate.cancellation.throwIfAborted();
              return activeEntities!.adopt(entity);
            },
            addSystem: (system) => {
              candidate.cancellation.throwIfAborted();
              this.engine.addSystem(
                {
                  ...system,
                  id: prefix + system.id,
                  ...(system.before ? { before: system.before.map((id) => prefix + id) } : {}),
                  ...(system.after ? { after: system.after.map((id) => prefix + id) } : {}),
                  update: (context) => {
                    if (this.current === candidate && !candidate.paused) system.update(context);
                  },
                },
                activeScope,
              );
            },
            install: (modules) => installSceneModules(sceneContext, modules),
            setResource: <T>(token: Token<T>, value: NoInfer<T>) => resources.set(token, value),
            getResource: <T>(token: Token<T>): T => resources.get(token),
            hasResource: <T>(token: Token<T>): boolean => resources.has(token),
            removeResource: <T>(token: Token<T>): boolean => resources.remove(token),
            onCommit: (callback) => {
              candidate.cancellation.throwIfAborted();
              if (typeof callback !== 'function')
                throw new Error('onCommit callback must be a function');
              if (committed) {
                throw new Error(
                  'Cannot register onCommit callback after scene transition has committed',
                );
              }
              const batch = activeBatch;
              commitCallbacks.push(() => {
                if (!batch?.cancelled) callback();
              });
            },
          };
          const setupResult: unknown = scene.setup(sceneContext);
          if (isPromiseLike(setupResult)) {
            void Promise.resolve(setupResult).catch(() => {});
            throw new Error('Scene setup must be synchronous');
          }
          // Validate candidate scheduling before retiring the previous scene.
          this.engine.getSystems();
          candidate.cancellation.throwIfAborted();
          const previous = this.current;
          this.current = candidate;
          this.pending = undefined;
          committed = true;
          installState.committed = true;
          try {
            // 在保持 transitioning 防重入的同时，允许旧场景退出清理移除其持有的共享 World 资源（如 ActiveCamera2D）。
            this.engine.runManagedResourceCleanup(() => previous?.scope.dispose());
          } catch (error) {
            hasPreviousDisposeError = true;
            previousDisposeError = error;
          }
        } catch (error) {
          if (this.pending === candidate) this.pending = undefined;
          if (this.current === candidate) throw error;
          // 在事务守卫内执行失败候选场景清理，使清理回调中的 world.defer() 随事务一并丢弃。
          candidateDisposed = true;
          try {
            candidate.scope.dispose();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], 'Scene transition failed');
          }
          throw error;
        }
      });
      // onCommit 副作用在退出事务守卫后执行，允许安全写入共享资源或发布控制器。
      const postErrors: unknown[] = [];
      if (hasPreviousDisposeError) postErrors.push(previousDisposeError);
      const pendingCommits = commitCallbacks.splice(0);
      for (const callback of pendingCommits) {
        if (this.current !== candidate || candidate.cancellation.aborted) break;
        try {
          callback();
        } catch (error) {
          postErrors.push(error);
        }
      }
      if (postErrors.length === 1) throw postErrors[0];
      if (postErrors.length > 1) throw new AggregateError(postErrors, 'Scene commit failed');
    } catch (error) {
      if (this.pending === candidate) this.pending = undefined;
      if (this.current === candidate || candidateDisposed) throw error;
      try {
        candidate.scope.dispose();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Scene transition failed');
      }
      throw error;
    }
  }
  pause(): void {
    if (this.current && !this.current.paused) {
      this.current.paused = true;
      this.current.scene.onPause?.();
    }
  }
  resume(): void {
    if (this.current?.paused) {
      this.current.paused = false;
      this.current.scene.onResume?.();
    }
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    const records = [this.pending, this.current];
    this.pending = undefined;
    this.current = undefined;
    const errors: unknown[] = [];
    for (const record of records)
      try {
        record?.scope.dispose();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length) throw new AggregateError(errors, 'Scene cleanup failed');
  }
}
