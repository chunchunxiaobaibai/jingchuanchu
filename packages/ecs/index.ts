/** Tokens are unique by identity, even when display names match. */
export interface Token<T> {
  readonly key: symbol;
  readonly name: string;
  readonly __type?: T;
}
export const component = <T>(name: string): Token<T> => Object.freeze({ key: Symbol(name), name });
export const resource = component;
export interface Entity {
  readonly worldId: symbol;
  readonly index: number;
  readonly generation: number;
}

export interface BulkQueryIterator<T = Entity> {
  buffer: Entity[];
  next(): IteratorResult<BulkQueryIterator<T>>;
  return?(): void;
}

export type EntityDestroyListener = (entity: Entity) => void;

/** Compatible with core CancellationSignal and DOM AbortSignal without depending on core. */
export type DeferGuard = { readonly aborted: boolean } | (() => boolean);

export interface DeferOptions {
  /** Skip the deferred command when guard.aborted is true or a guard predicate returns false. */
  readonly guard?: DeferGuard;
}

/** Synchronous guard restricting shared resource writes, flush, or deferred commands during a transaction. */
export interface WorldGuard {
  readonly canMutateResources?: () => boolean;
  readonly canFlush?: () => boolean;
  /** Stage world.defer() commands locally; commit on normal exit and discard on throw/async return. */
  readonly isolateDefer?: boolean;
  readonly resourceError?: (name: string) => string;
  readonly flushError?: () => string;
}

interface WorldGroupAccess {
  readonly isDisposed: () => boolean;
  readonly assertCanDestroy: () => void;
  readonly assertAlive: (entity: Entity) => void;
  readonly registerGroup: (group: EntityGroup) => void;
  readonly unregisterGroup: (group: EntityGroup) => void;
  readonly getOwner: (index: number) => EntityGroup | undefined;
  readonly setOwner: (index: number, group: EntityGroup) => void;
  readonly deleteOwner: (index: number, group: EntityGroup) => void;
}

const worldGroupAccess = new WeakMap<World, WorldGroupAccess>();
const entityGroupClearFromWorld = new WeakMap<EntityGroup, () => void>();
const entityGroupRemoveFromWorld = new WeakMap<EntityGroup, (index: number) => void>();

function isDeferGuardActive(guard: DeferGuard): boolean {
  return typeof guard === 'function' ? guard() : !guard.aborted;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function sameEntity(a: Entity, b: Entity): boolean {
  return a.worldId === b.worldId && a.index === b.index && a.generation === b.generation;
}

/** Lightweight single-owner entity set bound to one World without depending on core Scope. */
export class EntityGroup {
  private readonly entities = new Map<number, Entity>();
  private readonly access: WorldGroupAccess;
  private disposed = false;

  constructor(readonly world: World) {
    const access = worldGroupAccess.get(world);
    if (!access) throw new Error('Invalid World instance');
    if (access.isDisposed()) throw new Error('World is disposed');
    this.access = access;
    entityGroupClearFromWorld.set(this, () => {
      this.entities.clear();
    });
    entityGroupRemoveFromWorld.set(this, (index) => {
      this.entities.delete(index);
    });
    this.access.registerGroup(this);
  }

  get size(): number {
    return this.entities.size;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  create(): Entity {
    this.assertOpen();
    const entity = this.world.create();
    this.entities.set(entity.index, entity);
    this.access.setOwner(entity.index, this);
    return entity;
  }

  adopt(entity: Entity): Entity {
    this.assertOpen();
    this.access.assertAlive(entity);
    const owner = this.access.getOwner(entity.index);
    if (owner === this) return entity;
    if (owner !== undefined) {
      throw new Error('Entity already belongs to another EntityGroup');
    }
    this.entities.set(entity.index, entity);
    this.access.setOwner(entity.index, this);
    return entity;
  }

  has(entity: Entity): boolean {
    if (this.disposed || !this.world.isAlive(entity)) return false;
    const owned = this.entities.get(entity.index);
    return owned !== undefined && sameEntity(owned, entity);
  }

  detach(entity: Entity): boolean {
    if (!this.has(entity)) return false;
    this.entities.delete(entity.index);
    this.access.deleteOwner(entity.index, this);
    return true;
  }

  destroy(entity: Entity): boolean {
    if (!this.has(entity)) return false;
    return this.world.destroy(entity);
  }

  clear(): number {
    this.assertOpen();
    if (this.entities.size === 0) return 0;
    this.access.assertCanDestroy();
    return this.destroySnapshot();
  }

  dispose(): void {
    if (this.disposed) return;
    if (!this.access.isDisposed() && this.entities.size > 0) {
      this.access.assertCanDestroy();
    }
    this.disposed = true;
    this.access.unregisterGroup(this);
    if (this.access.isDisposed() || this.entities.size === 0) {
      this.entities.clear();
      return;
    }
    this.destroySnapshot();
  }

  *[Symbol.iterator](): IterableIterator<Entity> {
    if (this.disposed || this.entities.size === 0) return;
    const snapshot = [...this.entities.values()];
    for (const entity of snapshot) {
      if (this.has(entity)) yield entity;
    }
  }

  private destroySnapshot(): number {
    const snapshot = [...this.entities.values()];
    const errors: unknown[] = [];
    let destroyed = 0;
    for (const entity of snapshot) {
      try {
        if (this.world.destroy(entity)) destroyed++;
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'EntityGroup destroy failed');
    return destroyed;
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error('EntityGroup is disposed');
  }
}

/** Dense iteration and O(1) swap removal; sparse indices are kept in a Map. */
class SparseSet<T> {
  private readonly sparse = new Map<number, number>();
  readonly indices: number[] = [];
  private readonly values: T[] = [];
  has(index: number): boolean {
    return this.sparse.has(index);
  }
  get(index: number): T | undefined {
    const slot = this.sparse.get(index);
    return slot === undefined ? undefined : this.values[slot];
  }
  require(index: number, name: string): T {
    const slot = this.sparse.get(index);
    if (slot === undefined) throw new Error(`Missing component: ${name}`);
    return this.values[slot] as T;
  }
  set(index: number, value: T): void {
    const slot = this.sparse.get(index);
    if (slot !== undefined) {
      this.values[slot] = value;
      return;
    }
    this.sparse.set(index, this.indices.length);
    this.indices.push(index);
    this.values.push(value);
  }
  delete(index: number): void {
    const slot = this.sparse.get(index);
    if (slot === undefined) return;
    const last = this.indices.length - 1;
    if (slot !== last) {
      const moved = this.indices[last]!;
      this.indices[slot] = moved;
      this.values[slot] = this.values[last]!;
      this.sparse.set(moved, slot);
    }
    this.indices.pop();
    this.values.pop();
    this.sparse.delete(index);
  }
}

class BulkQueryIteratorImpl implements BulkQueryIterator {
  buffer: Entity[];
  private done = false;

  constructor(
    buffer: Entity[],
    private readonly onActivate: (iterator: BulkQueryIteratorImpl) => void,
    private readonly onDeactivate: (iterator: BulkQueryIteratorImpl) => void,
  ) {
    this.buffer = buffer;
  }

  next(): IteratorResult<BulkQueryIterator> {
    if (this.done) {
      return { done: true, value: undefined };
    }
    this.onActivate(this);
    return { done: false, value: this };
  }

  return(): void {
    if (this.done) return;
    this.done = true;
    this.onDeactivate(this);
  }
}

export class World {
  private readonly id = Symbol('World');
  private readonly generations: number[] = [];
  private readonly handles: Array<Entity | undefined> = [];
  private readonly alive = new Set<number>();
  private readonly free: number[] = [];
  private readonly stores = new Map<symbol, SparseSet<unknown>>();
  private readonly resources = new Map<symbol, unknown>();
  private commands: Array<(world: World) => void> = [];
  // 事务守卫隔离队列栈：仅在对应 withGuard 正常提交时合入外层队列，异常回滚直接丢弃。
  private readonly deferQueues: Array<Array<(world: World) => void>> = [];
  // 用集合跟踪所有活动批量迭代器，避免嵌套或重复关闭提前解除只读保护。
  private readonly activeBulkIterators = new Set<BulkQueryIteratorImpl>();
  // withBulkQuery 独立的锁计数与复用栈，消除每帧迭代器对象和临时数组分配。
  private bulkQueryLockDepth = 0;
  private bulkQueryScratchDepth = 0;
  private readonly bulkQueryScratchStack: Entity[][] = [];
  private readonly bulkQueryStoreStack: SparseSet<unknown>[][] = [];
  private readonly destroyListeners = new Set<EntityDestroyListener>();
  private readonly entityGroups = new Set<EntityGroup>();
  private readonly entityOwners = new Map<number, EntityGroup>();
  private readonly guards: WorldGuard[] = [];
  private disposed = false;

  constructor() {
    worldGroupAccess.set(this, {
      isDisposed: () => this.disposed,
      assertCanDestroy: () => this.assertCanDestroy(),
      assertAlive: (entity) => this.assertAlive(entity),
      registerGroup: (group) => {
        if (!this.disposed) this.entityGroups.add(group);
      },
      unregisterGroup: (group) => {
        this.entityGroups.delete(group);
      },
      getOwner: (index) => this.entityOwners.get(index),
      setOwner: (index, group) => {
        this.entityOwners.set(index, group);
      },
      deleteOwner: (index, group) => {
        if (this.entityOwners.get(index) === group) this.entityOwners.delete(index);
      },
    });
  }

  get size(): number {
    return this.alive.size;
  }
  createGroup(): EntityGroup {
    this.assertOpen();
    return new EntityGroup(this);
  }
  onDestroy(listener: EntityDestroyListener): () => void {
    this.assertOpen();
    this.destroyListeners.add(listener);
    return () => {
      this.destroyListeners.delete(listener);
    };
  }
  create(): Entity {
    this.assertOpen();
    const index = this.free.pop() ?? this.generations.length;
    this.generations[index] ??= 0;
    this.alive.add(index);
    const entity = Object.freeze({ worldId: this.id, index, generation: this.generations[index]! });
    this.handles[index] = entity;
    return entity;
  }
  isAlive(entity: Entity): boolean {
    return (
      !this.disposed &&
      entity.worldId === this.id &&
      this.alive.has(entity.index) &&
      this.generations[entity.index] === entity.generation
    );
  }
  destroy(entity: Entity): boolean {
    if (!this.isAlive(entity)) return false;
    this.assertCanDestroy();
    for (const store of this.stores.values()) store.delete(entity.index);
    this.alive.delete(entity.index);
    this.handles[entity.index] = undefined;
    this.generations[entity.index]!++;
    this.free.push(entity.index);
    const owner = this.entityOwners.get(entity.index);
    if (owner) {
      this.entityOwners.delete(entity.index);
      entityGroupRemoveFromWorld.get(owner)?.(entity.index);
    }
    if (this.destroyListeners.size > 0) {
      const listeners = [...this.destroyListeners];
      const errors: unknown[] = [];
      for (const listener of listeners) {
        try {
          listener(entity);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'Destroy listener failed');
    }
    return true;
  }
  set<T>(entity: Entity, token: Token<T>, value: NoInfer<T>): void {
    this.assertAlive(entity);
    if (this.isBulkQueryActive()) {
      throw new Error('Cannot modify components during bulkQuery iteration');
    }
    let store = this.stores.get(token.key);
    if (!store) {
      store = new SparseSet();
      this.stores.set(token.key, store);
    }
    store.set(entity.index, value);
  }
  get<T>(entity: Entity, token: Token<T>): T | undefined {
    if (!this.isAlive(entity)) return undefined;
    return this.stores.get(token.key)?.get(entity.index) as T | undefined;
  }
  require<T>(entity: Entity, token: Token<T>): T {
    this.assertAlive(entity);
    const store = this.stores.get(token.key);
    if (!store) throw new Error(`Missing component: ${token.name}`);
    return store.require(entity.index, token.name) as T;
  }
  has<T>(entity: Entity, token: Token<T>): boolean {
    return this.isAlive(entity) && (this.stores.get(token.key)?.has(entity.index) ?? false);
  }
  remove<T>(entity: Entity, token: Token<T>): void {
    this.assertAlive(entity);
    if (this.isBulkQueryActive()) {
      throw new Error('Cannot modify components during bulkQuery iteration');
    }
    this.stores.get(token.key)?.delete(entity.index);
  }
  *query(...tokens: Token<unknown>[]): IterableIterator<Entity> {
    this.assertOpen();
    const stores: SparseSet<unknown>[] = [];
    let smallest: SparseSet<unknown> | undefined;
    for (const token of tokens) {
      const store = this.stores.get(token.key);
      if (!store) return;
      stores.push(store);
      if (!smallest || store.indices.length < smallest.indices.length) smallest = store;
    }
    // Snapshot handles prevent recycled indices from entering an active traversal.
    // Copy straight into that snapshot; an intermediate index copy is unnecessary.
    const indices = smallest?.indices;
    const entities = new Array<Entity>(indices ? indices.length : this.alive.size);
    if (indices) {
      for (let i = 0; i < indices.length; i++) entities[i] = this.handles[indices[i]!]!;
    } else {
      let i = 0;
      for (const index of this.alive) entities[i++] = this.handles[index]!;
    }
    candidates: for (let i = 0; i < entities.length; i++) {
      const entity = entities[i]!;
      if (!this.isAlive(entity)) continue;
      for (let j = 0; j < stores.length; j++)
        if (!stores[j]!.has(entity.index)) continue candidates;
      yield entity;
    }
  }
  /**
   * @deprecated Use withBulkQuery() so the bulk query lock is always released.
   */
  bulkQuery(...tokens: Token<unknown>[]): BulkQueryIterator {
    this.assertOpen();
    const buffer: Entity[] = [];
    this.fillBulkBuffer(tokens, buffer, []);
    return this.createBulkIterator(buffer);
  }
  /** Runs a synchronous callback over a pooled entity snapshot and always releases the bulk lock. */
  withBulkQuery<R>(
    tokens: readonly Token<unknown>[],
    callback: (entities: readonly Entity[]) => R,
  ): R {
    this.assertOpen();
    const depth = this.bulkQueryScratchDepth;
    let buffer = this.bulkQueryScratchStack[depth];
    if (!buffer) {
      buffer = [];
      this.bulkQueryScratchStack[depth] = buffer;
    }
    let stores = this.bulkQueryStoreStack[depth];
    if (!stores) {
      stores = [];
      this.bulkQueryStoreStack[depth] = stores;
    }
    this.bulkQueryScratchDepth = depth + 1;
    this.bulkQueryLockDepth++;
    try {
      this.fillBulkBuffer(tokens, buffer, stores);
      const result = callback(buffer);
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch(() => {});
        throw new Error('withBulkQuery callback must not return a Promise');
      }
      return result;
    } finally {
      buffer.length = 0;
      stores.length = 0;
      // 若回调内已调用 dispose()，锁计数与复用栈已被归零，不能再回写旧深度。
      if (!this.disposed) {
        this.bulkQueryScratchDepth = depth;
        this.bulkQueryLockDepth--;
      }
    }
  }
  /** Run a synchronous callback with temporary guards on shared resource writes, flush(), and defer(). */
  withGuard<T>(guard: WorldGuard, callback: () => T): T {
    this.assertOpen();
    this.guards.push(guard);
    const staged = guard.isolateDefer ? ([] as Array<(world: World) => void>) : undefined;
    if (staged) this.deferQueues.push(staged);
    let committed = false;
    try {
      const result = callback();
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch(() => {});
        throw new Error('World guard callback must be synchronous');
      }
      committed = true;
      return result;
    } finally {
      if (!this.disposed) {
        this.guards.pop();
        if (staged) {
          this.deferQueues.pop();
          if (committed && staged.length > 0) {
            const target = this.deferQueues[this.deferQueues.length - 1] ?? this.commands;
            for (let i = 0; i < staged.length; i++) target.push(staged[i]!);
          }
        }
      }
    }
  }
  setResource<T>(token: Token<T>, value: NoInfer<T>): void {
    this.assertOpen();
    if (this.guards.length) this.assertResourceWritable(token.name);
    this.resources.set(token.key, value);
  }
  getResource<T>(token: Token<T>): T {
    this.assertOpen();
    if (!this.resources.has(token.key)) throw new Error(`Missing resource: ${token.name}`);
    return this.resources.get(token.key) as T;
  }
  hasResource<T>(token: Token<T>): boolean {
    this.assertOpen();
    return this.resources.has(token.key);
  }
  removeResource<T>(token: Token<T>): boolean {
    this.assertOpen();
    if (this.guards.length) this.assertResourceWritable(token.name);
    return this.resources.delete(token.key);
  }
  defer(command: (world: World) => void, options?: DeferOptions): void {
    this.assertOpen();
    const queue = this.deferQueues[this.deferQueues.length - 1] ?? this.commands;
    const guard = options?.guard;
    if (guard !== undefined) {
      if (!isDeferGuardActive(guard)) return;
      queue.push((world) => {
        if (isDeferGuardActive(guard)) command(world);
      });
      return;
    }
    queue.push(command);
  }
  flush(): void {
    this.assertOpen();
    if (this.guards.length) this.assertFlushable();
    const commands = this.commands;
    this.commands = [];
    for (const command of commands) {
      if (this.disposed) break;
      command(this);
    }
  }
  dispose(): void {
    this.disposed = true;
    this.activeBulkIterators.clear();
    this.bulkQueryLockDepth = 0;
    this.bulkQueryScratchDepth = 0;
    this.bulkQueryScratchStack.length = 0;
    this.bulkQueryStoreStack.length = 0;
    this.guards.length = 0;
    this.deferQueues.length = 0;
    this.destroyListeners.clear();
    for (const group of this.entityGroups) {
      entityGroupClearFromWorld.get(group)?.();
    }
    this.entityGroups.clear();
    this.entityOwners.clear();
    this.alive.clear();
    this.handles.length = 0;
    this.stores.clear();
    this.resources.clear();
    this.commands = [];
  }
  private fillBulkBuffer(
    tokens: readonly Token<unknown>[],
    buffer: Entity[],
    stores: SparseSet<unknown>[],
  ): void {
    buffer.length = 0;
    stores.length = 0;
    let smallest: SparseSet<unknown> | undefined;
    for (let i = 0; i < tokens.length; i++) {
      const store = this.stores.get(tokens[i]!.key);
      if (!store) {
        stores.length = 0;
        return;
      }
      stores.push(store);
      if (!smallest || store.indices.length < smallest.indices.length) smallest = store;
    }
    if (smallest) {
      const indices = smallest.indices;
      const storeCount = stores.length;
      candidates: for (let i = 0; i < indices.length; i++) {
        const index = indices[i]!;
        const entity = this.handles[index];
        if (!entity || !this.isAlive(entity)) continue;
        if (storeCount > 1) {
          for (let j = 0; j < storeCount; j++) {
            if (!stores[j]!.has(index)) continue candidates;
          }
        }
        buffer.push(entity);
      }
    } else {
      for (const index of this.alive) {
        const entity = this.handles[index];
        if (entity && this.isAlive(entity)) buffer.push(entity);
      }
    }
    stores.length = 0;
  }
  private isBulkQueryActive(): boolean {
    return this.activeBulkIterators.size > 0 || this.bulkQueryLockDepth > 0;
  }
  private createBulkIterator(buffer: Entity[]): BulkQueryIteratorImpl {
    return new BulkQueryIteratorImpl(
      buffer,
      (iterator) => {
        if (!this.disposed) this.activeBulkIterators.add(iterator);
      },
      (iterator) => {
        this.activeBulkIterators.delete(iterator);
      },
    );
  }
  private assertCanDestroy(): void {
    if (this.isBulkQueryActive()) {
      throw new Error('Cannot destroy entities during bulkQuery iteration');
    }
  }
  private assertOpen(): void {
    if (this.disposed) throw new Error('World is disposed');
  }
  private assertResourceWritable(name: string): void {
    for (let i = 0; i < this.guards.length; i++) {
      const guard = this.guards[i]!;
      if (guard.canMutateResources && !guard.canMutateResources()) {
        throw new Error(
          guard.resourceError?.(name) ?? `Shared World resource mutation blocked: ${name}`,
        );
      }
    }
  }
  private assertFlushable(): void {
    for (let i = 0; i < this.guards.length; i++) {
      const guard = this.guards[i]!;
      if (guard.canFlush && !guard.canFlush()) {
        throw new Error(guard.flushError?.() ?? 'World flush is blocked');
      }
    }
  }
  private assertAlive(entity: Entity): void {
    this.assertOpen();
    if (!this.isAlive(entity)) throw new Error('Stale or destroyed entity');
  }
}
