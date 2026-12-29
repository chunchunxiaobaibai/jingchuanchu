import { component, resource, type Entity, type World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { EngineModule } from '@xiaobaibaifqy/jingchuanchu-core';
import { Position2D, type Point } from './components.js';
import type { PortableTextureSource, TextureView2D } from './texture.js';
export type Matrix2D = readonly [number, number, number, number, number, number];
export interface Transform {
  x: number;
  y: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  parent?: Entity;
}
export const Transform2D = component<Transform>('Transform2D');
export type OrphanPolicy = 'error' | 'detach';
export interface SetParentOptions {
  /** Preserve the child's current world-space transform when reparenting or detaching. */
  readonly keepWorldTransform?: boolean;
  /** How to handle children linked via setParent when their parent is destroyed. Default: 'detach'. */
  readonly orphanPolicy?: OrphanPolicy;
}
export interface DetachChildrenOptions {
  /** Preserve each child's current world-space transform when detaching from parent. */
  readonly keepWorldTransform?: boolean;
}
export interface TransformResolverOptions {
  /** Optional frame cache storing version-validated world matrices. */
  readonly cache?: TransformFrameCache;
  /** How to handle a destroyed parent reference encountered during resolution. Default: 'error'. */
  readonly orphanPolicy?: OrphanPolicy;
}

interface LocalTransformSnapshot {
  readonly hasTransform: boolean;
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly hasParent: boolean;
  readonly parent: Entity | undefined;
  readonly parentWorldId: symbol | undefined;
  readonly parentIndex: number;
  readonly parentGeneration: number;
}

interface TransformCacheEntry {
  readonly worldId: symbol;
  readonly entityIndex: number;
  readonly entityGeneration: number;
  matrix: Matrix2D;
  hasSnapshot: boolean;
  hasTransform: boolean;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  hasParent: boolean;
  parentWorldId: symbol | undefined;
  parentIndex: number;
  parentGeneration: number;
  orphanDetached: boolean;
  localVersion: number;
  parentWorldVersion: number;
  worldVersion: number;
}

interface TransformCacheInternal {
  getValidEntry(entity: Entity): TransformCacheEntry | undefined;
  storeResolved(
    entity: Entity,
    snapshot: LocalTransformSnapshot,
    matrix: Matrix2D,
    localMatches: boolean,
    parentWorldVersion: number,
    orphanDetached: boolean,
  ): TransformCacheEntry;
}

const transformCacheInternals = new WeakMap<TransformFrameCache, TransformCacheInternal>();

function sameEntity(a: Entity, b: Entity): boolean {
  return a.worldId === b.worldId && a.index === b.index && a.generation === b.generation;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function withoutParent(value: Transform): Transform {
  const next: Transform = { ...value };
  delete next.parent;
  return next;
}

function readLocalSnapshot(world: World, entity: Entity): LocalTransformSnapshot {
  const value = world.get(entity, Transform2D);
  if (value !== undefined) {
    const parent = value.parent;
    return {
      hasTransform: true,
      x: value.x,
      y: value.y,
      rotation: value.rotation ?? 0,
      scaleX: value.scaleX ?? 1,
      scaleY: value.scaleY ?? 1,
      hasParent: parent !== undefined,
      parent,
      parentWorldId: parent?.worldId,
      parentIndex: parent?.index ?? -1,
      parentGeneration: parent?.generation ?? -1,
    };
  }
  const position = world.get(entity, Position2D);
  return {
    hasTransform: false,
    x: position?.x ?? 0,
    y: position?.y ?? 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    hasParent: false,
    parent: undefined,
    parentWorldId: undefined,
    parentIndex: -1,
    parentGeneration: -1,
  };
}

function snapshotMatches(
  entry: Omit<LocalTransformSnapshot, 'parent'>,
  snapshot: LocalTransformSnapshot,
): boolean {
  return (
    entry.hasTransform === snapshot.hasTransform &&
    entry.x === snapshot.x &&
    entry.y === snapshot.y &&
    entry.rotation === snapshot.rotation &&
    entry.scaleX === snapshot.scaleX &&
    entry.scaleY === snapshot.scaleY &&
    entry.hasParent === snapshot.hasParent &&
    entry.parentWorldId === snapshot.parentWorldId &&
    entry.parentIndex === snapshot.parentIndex &&
    entry.parentGeneration === snapshot.parentGeneration
  );
}

/** Frame-level cache for resolved Transform matrices with version-linked incremental invalidation. */
export class TransformFrameCache {
  private readonly worlds = new Map<symbol, Map<number, TransformCacheEntry>>();
  private readonly childrenByParent = new Map<
    symbol,
    Map<number, Map<number, number>>
  >();
  private nextVersion = 0;

  constructor() {
    transformCacheInternals.set(this, {
      getValidEntry: (entity) => this.getValidEntry(entity),
      storeResolved: (entity, snapshot, matrix, localMatches, parentWorldVersion, orphanDetached) =>
        this.storeResolved(
          entity,
          snapshot,
          matrix,
          localMatches,
          parentWorldVersion,
          orphanDetached,
        ),
    });
  }

  get(entity: Entity): Matrix2D | undefined {
    return this.getValidEntry(entity)?.matrix;
  }

  set(entity: Entity, matrix: Matrix2D): void {
    const entries = this.getOrCreateEntries(entity.worldId);
    const existing = entries.get(entity.index);
    if (existing) {
      this.unlinkChildEdge(
        existing.worldId,
        existing.parentIndex,
        existing.entityIndex,
      );
    }
    const version = ++this.nextVersion;
    entries.set(entity.index, {
      worldId: entity.worldId,
      entityIndex: entity.index,
      entityGeneration: entity.generation,
      matrix,
      hasSnapshot: false,
      hasTransform: false,
      x: 0,
      y: 0,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      hasParent: false,
      parentWorldId: undefined,
      parentIndex: -1,
      parentGeneration: -1,
      orphanDetached: false,
      localVersion: version,
      parentWorldVersion: 0,
      worldVersion: version,
    });
  }

  /** Invalidates a single entity's cached matrix; descendants revalidate on next resolve. */
  invalidate(entity: Entity): void {
    const entries = this.worlds.get(entity.worldId);
    if (!entries) return;
    const existing = entries.get(entity.index);
    if (!existing || existing.entityGeneration !== entity.generation) return;
    // 只删除当前实体条目，保留其 children 边以便随后调用 invalidateSubtree 仍能定位后代。
    entries.delete(entity.index);
    if (existing.hasParent && existing.parentWorldId !== undefined) {
      this.unlinkChildEdge(existing.parentWorldId, existing.parentIndex, existing.entityIndex);
    }
    if (entries.size === 0) this.worlds.delete(entity.worldId);
  }

  /** Iteratively invalidates the cached entity and all descendants recorded in this cache. */
  invalidateSubtree(entity: Entity): void {
    const entries = this.worlds.get(entity.worldId);
    const worldChildren = this.childrenByParent.get(entity.worldId);
    const rootExisting = entries?.get(entity.index);
    if (rootExisting && rootExisting.entityGeneration === entity.generation) {
      if (rootExisting.hasParent && rootExisting.parentWorldId !== undefined) {
        this.unlinkChildEdge(
          rootExisting.parentWorldId,
          rootExisting.parentIndex,
          rootExisting.entityIndex,
        );
      }
      entries!.delete(entity.index);
    }
    const stack: Array<{ index: number; generation: number }> = [
      { index: entity.index, generation: entity.generation },
    ];
    const visited = new Set<number>([entity.index]);
    while (stack.length > 0) {
      const current = stack.pop()!;
      const children = worldChildren?.get(current.index);
      if (!children) continue;
      let removedAny = false;
      for (const [childIndex, recordedParentGen] of children) {
        if (recordedParentGen !== current.generation) continue;
        removedAny = true;
        children.delete(childIndex);
        const childEntry = entries?.get(childIndex);
        const matchingChild =
          childEntry !== undefined &&
          childEntry.parentIndex === current.index &&
          childEntry.parentGeneration === current.generation;
        if (matchingChild) {
          entries!.delete(childIndex);
        }
        if (!visited.has(childIndex)) {
          visited.add(childIndex);
          stack.push({
            index: childIndex,
            generation: matchingChild ? childEntry.entityGeneration : -1,
          });
        }
      }
      if (removedAny && children.size === 0) {
        worldChildren!.delete(current.index);
      }
    }
    if (entries && entries.size === 0) this.worlds.delete(entity.worldId);
    if (worldChildren && worldChildren.size === 0) this.childrenByParent.delete(entity.worldId);
  }

  clear(): void {
    this.worlds.clear();
    this.childrenByParent.clear();
  }

  private getValidEntry(entity: Entity): TransformCacheEntry | undefined {
    const entry = this.worlds.get(entity.worldId)?.get(entity.index);
    if (!entry || entry.entityGeneration !== entity.generation) return undefined;
    return entry;
  }

  private getOrCreateEntries(worldId: symbol): Map<number, TransformCacheEntry> {
    let entries = this.worlds.get(worldId);
    if (!entries) {
      entries = new Map();
      this.worlds.set(worldId, entries);
    }
    return entries;
  }

  private linkChildEdge(
    parentWorldId: symbol,
    parentIndex: number,
    parentGeneration: number,
    childIndex: number,
  ): void {
    let worldChildren = this.childrenByParent.get(parentWorldId);
    if (!worldChildren) {
      worldChildren = new Map();
      this.childrenByParent.set(parentWorldId, worldChildren);
    }
    let children = worldChildren.get(parentIndex);
    if (!children) {
      children = new Map();
      worldChildren.set(parentIndex, children);
    }
    children.set(childIndex, parentGeneration);
  }

  private unlinkChildEdge(parentWorldId: symbol, parentIndex: number, childIndex: number): void {
    if (parentIndex < 0) return;
    const worldChildren = this.childrenByParent.get(parentWorldId);
    if (!worldChildren) return;
    const children = worldChildren.get(parentIndex);
    if (!children) return;
    children.delete(childIndex);
    if (children.size === 0) worldChildren.delete(parentIndex);
    if (worldChildren.size === 0) this.childrenByParent.delete(parentWorldId);
  }

  private storeResolved(
    entity: Entity,
    snapshot: LocalTransformSnapshot,
    matrix: Matrix2D,
    localMatches: boolean,
    parentWorldVersion: number,
    orphanDetached: boolean,
  ): TransformCacheEntry {
    const entries = this.getOrCreateEntries(entity.worldId);
    const existing = entries.get(entity.index);
    const sameOccupant = existing !== undefined && existing.entityGeneration === entity.generation;
    const parentChanged =
      existing !== undefined &&
      existing.hasParent &&
      existing.parentWorldId !== undefined &&
      (!snapshot.hasParent ||
        existing.parentWorldId !== snapshot.parentWorldId ||
        existing.parentIndex !== snapshot.parentIndex ||
        existing.parentGeneration !== snapshot.parentGeneration);
    if (parentChanged) {
      this.unlinkChildEdge(existing.parentWorldId!, existing.parentIndex, existing.entityIndex);
    }

    const version = ++this.nextVersion;
    const localVersion = sameOccupant && existing.hasSnapshot && localMatches
      ? existing.localVersion
      : version;
    const nextEntry: TransformCacheEntry = {
      worldId: entity.worldId,
      entityIndex: entity.index,
      entityGeneration: entity.generation,
      matrix,
      hasSnapshot: true,
      hasTransform: snapshot.hasTransform,
      x: snapshot.x,
      y: snapshot.y,
      rotation: snapshot.rotation,
      scaleX: snapshot.scaleX,
      scaleY: snapshot.scaleY,
      hasParent: snapshot.hasParent,
      parentWorldId: snapshot.parentWorldId,
      parentIndex: snapshot.parentIndex,
      parentGeneration: snapshot.parentGeneration,
      orphanDetached,
      localVersion,
      parentWorldVersion,
      worldVersion: version,
    };
    entries.set(entity.index, nextEntry);
    if (snapshot.hasParent && snapshot.parentWorldId !== undefined) {
      this.linkChildEdge(
        snapshot.parentWorldId,
        snapshot.parentIndex,
        snapshot.parentGeneration,
        entity.index,
      );
    }
    return nextEntry;
  }
}

interface ChildLink {
  readonly child: Entity;
  readonly orphanPolicy: OrphanPolicy;
}

interface HierarchyState {
  readonly childrenByParent: Map<number, Map<number, ChildLink>>;
  readonly parentByChild: Map<number, Entity>;
  readonly unsubscribeDestroy: () => void;
}

const hierarchyStates = new WeakMap<World, HierarchyState>();

function cleanupHierarchyIfEmpty(world: World, state: HierarchyState): void {
  if (state.childrenByParent.size === 0 && state.parentByChild.size === 0) {
    state.unsubscribeDestroy();
    hierarchyStates.delete(world);
  }
}

function unlinkFromHierarchyIndex(world: World, childIndex: number): void {
  const state = hierarchyStates.get(world);
  if (!state) return;
  const oldParent = state.parentByChild.get(childIndex);
  if (!oldParent) return;
  state.parentByChild.delete(childIndex);
  const siblings = state.childrenByParent.get(oldParent.index);
  if (siblings) {
    siblings.delete(childIndex);
    if (siblings.size === 0) state.childrenByParent.delete(oldParent.index);
  }
  cleanupHierarchyIfEmpty(world, state);
}

function getOrCreateHierarchyState(world: World): HierarchyState {
  const existing = hierarchyStates.get(world);
  if (existing) return existing;
  const childrenByParent = new Map<number, Map<number, ChildLink>>();
  const parentByChild = new Map<number, Entity>();
  const unsubscribeDestroy = world.onDestroy((entity) => {
    const state = hierarchyStates.get(world);
    if (!state) return;

    const parent = state.parentByChild.get(entity.index);
    if (parent) {
      state.parentByChild.delete(entity.index);
      const siblings = state.childrenByParent.get(parent.index);
      if (siblings) {
        siblings.delete(entity.index);
        if (siblings.size === 0) state.childrenByParent.delete(parent.index);
      }
    }

    const children = state.childrenByParent.get(entity.index);
    if (children) {
      state.childrenByParent.delete(entity.index);
      for (const link of children.values()) {
        const recordedParent = state.parentByChild.get(link.child.index);
        if (recordedParent && sameEntity(recordedParent, entity)) {
          state.parentByChild.delete(link.child.index);
        }
        if (link.orphanPolicy === 'detach' && world.isAlive(link.child)) {
          const transform = world.get(link.child, Transform2D);
          // 仅解除仍指向该已销毁父实体的引用，避免覆盖调用方直接改写后的新父节点。
          if (transform?.parent && sameEntity(transform.parent, entity)) {
            world.set(link.child, Transform2D, withoutParent(transform));
          }
        }
      }
    }

    cleanupHierarchyIfEmpty(world, state);
  });
  const state: HierarchyState = { childrenByParent, parentByChild, unsubscribeDestroy };
  hierarchyStates.set(world, state);
  return state;
}

function decomposeMatrix(matrix: Matrix2D): Omit<Transform, 'parent'> {
  const [a, b, c, d, x, y] = matrix;
  if (![a, b, c, d, x, y].every(Number.isFinite)) throw new Error('Invalid transform');
  const scaleX = Math.hypot(a, b);
  const scaleY = Math.hypot(c, d);
  // 拒绝静默丢弃剪切分量，避免非均匀缩放父节点下旋转子节点的形状被无声扭曲。
  if (scaleX > 1e-12 && scaleY > 1e-12) {
    const cosAngle = Math.abs((a * c + b * d) / (scaleX * scaleY));
    if (cosAngle > 1e-5) {
      throw new Error('Cannot preserve world transform with shear');
    }
  }
  const determinant = a * d - b * c;
  if (scaleX > 1e-12) {
    return {
      x: normalizeZero(x),
      y: normalizeZero(y),
      rotation: normalizeZero(Math.atan2(b, a)),
      scaleX: normalizeZero(scaleX),
      scaleY: normalizeZero(determinant / scaleX),
    };
  }
  return {
    x: normalizeZero(x),
    y: normalizeZero(y),
    rotation: normalizeZero(scaleY > 1e-12 ? Math.atan2(-c, d) : 0),
    scaleX: 0,
    scaleY: normalizeZero(scaleY),
  };
}

/**
 * Sets or clears an entity's transform parent while validating liveness and cycles,
 * maintaining the per-world child index for safe cleanup when the parent is destroyed.
 */
export function setParent(
  world: World,
  child: Entity,
  parent: Entity | null | undefined,
  options: SetParentOptions = {},
): void {
  if (!world.isAlive(child)) throw new Error('Stale or destroyed entity');
  if (parent != null) {
    if (!world.isAlive(parent)) throw new Error('Stale transform parent');
    const visited = new Set<number>([child.index]);
    let cursor: Entity | undefined = parent;
    while (cursor !== undefined) {
      if (!world.isAlive(cursor)) break;
      if (visited.has(cursor.index)) throw new Error('Transform parent cycle');
      visited.add(cursor.index);
      cursor = world.get(cursor, Transform2D)?.parent;
    }
  }

  const keepWorldTransform = options.keepWorldTransform === true;
  const orphanPolicy = options.orphanPolicy ?? 'detach';
  const current = world.get(child, Transform2D);

  if (parent == null) {
    if (current) {
      const next = keepWorldTransform
        ? decomposeMatrix(createTransformResolver(world)(child))
        : withoutParent(current);
      world.set(child, Transform2D, next);
    }
    unlinkFromHierarchyIndex(world, child.index);
    return;
  }

  let next: Transform;
  if (keepWorldTransform) {
    const resolve = createTransformResolver(world);
    const childWorld = resolve(child);
    const parentWorld = resolve(parent);
    next = { ...decomposeMatrix(multiply(inverse(parentWorld), childWorld)), parent };
  } else if (current) {
    next = { ...current, parent };
  } else {
    const position = world.get(child, Position2D);
    next = { x: position?.x ?? 0, y: position?.y ?? 0, parent };
  }

  world.set(child, Transform2D, next);
  const state = getOrCreateHierarchyState(world);
  const oldParent = state.parentByChild.get(child.index);
  if (oldParent && !sameEntity(oldParent, parent)) {
    const siblings = state.childrenByParent.get(oldParent.index);
    if (siblings) {
      siblings.delete(child.index);
      if (siblings.size === 0) state.childrenByParent.delete(oldParent.index);
    }
  }
  state.parentByChild.set(child.index, parent);
  let children = state.childrenByParent.get(parent.index);
  if (!children) {
    children = new Map();
    state.childrenByParent.set(parent.index, children);
  }
  children.set(child.index, { child, orphanPolicy });
}

/**
 * Safely detaches all direct children whose Transform2D.parent points to `parent`.
 * Optionally preserves each child's current world-space transform.
 */
export function detachChildren(
  world: World,
  parent: Entity,
  options: DetachChildrenOptions = {},
): Entity[] {
  const keepWorldTransform = options.keepWorldTransform === true;
  if (keepWorldTransform && !world.isAlive(parent)) {
    throw new Error('Stale transform parent');
  }
  const children: Entity[] = [];
  world.withBulkQuery([Transform2D], (entities) => {
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i]!;
      const transform = world.require(entity, Transform2D);
      if (transform.parent && sameEntity(transform.parent, parent)) {
        children.push(entity);
      }
    }
  });
  if (children.length === 0) return children;

  if (keepWorldTransform) {
    const resolve = createTransformResolver(world);
    resolve(parent);
    const updates = new Array<Transform>(children.length);
    for (let i = 0; i < children.length; i++) {
      updates[i] = decomposeMatrix(resolve(children[i]!));
    }
    for (let i = 0; i < children.length; i++) {
      world.set(children[i]!, Transform2D, updates[i]!);
      unlinkFromHierarchyIndex(world, children[i]!.index);
    }
    return children;
  }

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    const transform = world.get(child, Transform2D);
    if (transform?.parent && sameEntity(transform.parent, parent)) {
      world.set(child, Transform2D, withoutParent(transform));
    }
    unlinkFromHierarchyIndex(world, child.index);
  }
  return children;
}

/**
 * Destroys `root` and all live Transform2D descendants iteratively in post-order
 * (leaves before parents) so deep hierarchies never overflow the call stack.
 */
export function destroyHierarchy(world: World, root: Entity): number {
  if (!world.isAlive(root)) return 0;
  const adjacency = new Map<number, Entity[]>();
  world.withBulkQuery([Transform2D], (entities) => {
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i]!;
      const parent = world.require(entity, Transform2D).parent;
      if (!parent || parent.worldId !== root.worldId || !world.isAlive(parent)) continue;
      let list = adjacency.get(parent.index);
      if (!list) {
        list = [];
        adjacency.set(parent.index, list);
      }
      list.push(entity);
    }
  });

  // 迭代前序展开后再逆序销毁，保证叶子严格先于父节点销毁且绝不递归爆栈。
  const stack: Entity[] = [root];
  const visited = new Set<number>([root.index]);
  const order: Entity[] = [];
  while (stack.length > 0) {
    const current = stack.pop()!;
    order.push(current);
    const children = adjacency.get(current.index);
    if (!children) continue;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      if (!visited.has(child.index) && world.isAlive(child)) {
        visited.add(child.index);
        stack.push(child);
      }
    }
  }

  let destroyed = 0;
  for (let i = order.length - 1; i >= 0; i--) {
    if (world.destroy(order[i]!)) destroyed++;
  }
  return destroyed;
}

export const identity: Matrix2D = [1, 0, 0, 1, 0, 0];
export function multiply(a: Matrix2D, b: Matrix2D): Matrix2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}
export function transformPoint(matrix: Matrix2D, point: Point): Point {
  return {
    x: matrix[0] * point.x + matrix[2] * point.y + matrix[4],
    y: matrix[1] * point.x + matrix[3] * point.y + matrix[5],
  };
}
export function inverse(matrix: Matrix2D): Matrix2D {
  const [a, b, c, d, x, y] = matrix;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12)
    throw new Error('Transform is not invertible');
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * y - d * x) / determinant,
    (b * x - a * y) / determinant,
  ];
}
function local(value: Omit<Transform, 'parent'>): Matrix2D {
  if (
    ![value.x, value.y, value.rotation ?? 0, value.scaleX ?? 1, value.scaleY ?? 1].every(
      Number.isFinite,
    )
  )
    throw new Error('Invalid transform');
  const c = Math.cos(value.rotation ?? 0),
    s = Math.sin(value.rotation ?? 0),
    x = value.scaleX ?? 1,
    y = value.scaleY ?? 1;
  return [c * x, s * x, -s * y, c * y, value.x, value.y];
}
/**
 * Creates a transform resolver bound to a single traversal.
 * When backed by a TransformFrameCache, entries are validated against entity liveness,
 * generation, local transform snapshots, and parent world versions.
 */
export function createTransformResolver(
  world: World,
  cacheOrOptions?: TransformFrameCache | TransformResolverOptions,
): (entity: Entity) => Matrix2D {
  const cache =
    cacheOrOptions instanceof TransformFrameCache ? cacheOrOptions : cacheOrOptions?.cache;
  const orphanPolicy: OrphanPolicy =
    cacheOrOptions instanceof TransformFrameCache
      ? 'error'
      : (cacheOrOptions?.orphanPolicy ?? 'error');
  const cacheInternal = cache ? transformCacheInternals.get(cache) : undefined;
  interface LocalResolverEntry {
    readonly worldId: symbol;
    readonly entityGeneration: number;
    readonly hasTransform: boolean;
    readonly x: number;
    readonly y: number;
    readonly rotation: number;
    readonly scaleX: number;
    readonly scaleY: number;
    readonly hasParent: boolean;
    readonly parentWorldId: symbol | undefined;
    readonly parentIndex: number;
    readonly parentGeneration: number;
    readonly orphanDetached: boolean;
    readonly parentWorldVersion: number;
    readonly worldVersion: number;
    readonly matrix: Matrix2D;
  }
  const localCache = new Map<number, LocalResolverEntry>();
  const visiting = new Set<number>();
  let nextLocalVersion = 0;

  const storeLocal = (
    entity: Entity,
    snapshot: LocalTransformSnapshot,
    matrix: Matrix2D,
    orphanDetached: boolean,
    parentWorldVersion: number,
    worldVersion: number,
  ): LocalResolverEntry => {
    const entry: LocalResolverEntry = {
      worldId: entity.worldId,
      entityGeneration: entity.generation,
      hasTransform: snapshot.hasTransform,
      x: snapshot.x,
      y: snapshot.y,
      rotation: snapshot.rotation,
      scaleX: snapshot.scaleX,
      scaleY: snapshot.scaleY,
      hasParent: snapshot.hasParent,
      parentWorldId: snapshot.parentWorldId,
      parentIndex: snapshot.parentIndex,
      parentGeneration: snapshot.parentGeneration,
      orphanDetached,
      parentWorldVersion,
      worldVersion,
      matrix,
    };
    localCache.set(entity.index, entry);
    return entry;
  };

  const resolveEntry = (
    entity: Entity,
    isParent: boolean,
  ): { readonly matrix: Matrix2D; readonly worldVersion: number } | undefined => {
    if (!world.isAlive(entity)) {
      localCache.delete(entity.index);
      cache?.invalidate(entity);
      if (isParent && orphanPolicy === 'detach') return undefined;
      throw new Error('Stale transform parent');
    }
    if (visiting.has(entity.index)) throw new Error('Transform parent cycle');
    visiting.add(entity.index);
    try {
      const snapshot = readLocalSnapshot(world, entity);
      const localHit = localCache.get(entity.index);
      const localEntryMatches =
        localHit !== undefined &&
        localHit.worldId === entity.worldId &&
        localHit.entityGeneration === entity.generation &&
        snapshotMatches(localHit, snapshot);
      const parentEntry = snapshot.parent ? resolveEntry(snapshot.parent, true) : undefined;
      const orphanDetached = snapshot.hasParent && parentEntry === undefined;
      const parentWorldVersion = parentEntry ? parentEntry.worldVersion : 0;

      if (
        localEntryMatches &&
        localHit.parentWorldVersion === parentWorldVersion &&
        localHit.orphanDetached === orphanDetached
      ) {
        return localHit;
      }

      const cached = cacheInternal?.getValidEntry(entity);
      const localMatches =
        cached !== undefined && cached.hasSnapshot && snapshotMatches(cached, snapshot);
      if (
        cached &&
        localMatches &&
        cached.parentWorldVersion === parentWorldVersion &&
        cached.orphanDetached === orphanDetached
      ) {
        return storeLocal(
          entity,
          snapshot,
          cached.matrix,
          orphanDetached,
          parentWorldVersion,
          cached.worldVersion,
        );
      }

      const localMatrix = local(snapshot);
      const matrix = parentEntry ? multiply(parentEntry.matrix, localMatrix) : localMatrix;
      if (cacheInternal) {
        const stored = cacheInternal.storeResolved(
          entity,
          snapshot,
          matrix,
          localMatches,
          parentWorldVersion,
          orphanDetached,
        );
        return storeLocal(
          entity,
          snapshot,
          stored.matrix,
          orphanDetached,
          parentWorldVersion,
          stored.worldVersion,
        );
      }
      return storeLocal(
        entity,
        snapshot,
        matrix,
        orphanDetached,
        parentWorldVersion,
        ++nextLocalVersion,
      );
    } finally {
      visiting.delete(entity.index);
    }
  };

  return (entity: Entity): Matrix2D => resolveEntry(entity, false)!.matrix;
}
export class Camera2D {
  constructor(
    public x = 0,
    public y = 0,
    public zoom = 1,
    public rotation = 0,
  ) {}
  get matrix(): Matrix2D {
    if (!Number.isFinite(this.zoom) || this.zoom <= 0) throw new Error('Invalid camera zoom');
    return inverse(
      local({
        x: this.x,
        y: this.y,
        rotation: this.rotation,
        scaleX: 1 / this.zoom,
        scaleY: 1 / this.zoom,
      }),
    );
  }
  worldToScreen(point: Point): Point {
    return transformPoint(this.matrix, point);
  }
  screenToWorld(point: Point): Point {
    return transformPoint(inverse(this.matrix), point);
  }
}
/** Optional world resource automatically forwarded to drawWorld by GameCanvas. */
export const ActiveCamera2D = resource<Camera2D>('ActiveCamera2D');
export interface SpriteFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type BlendMode = 'normal' | 'additive';
export interface Sprite {
  image: CanvasImageSource | TextureView2D | PortableTextureSource;
  width: number;
  height: number;
  frame?: SpriteFrame;
  anchorX?: number;
  anchorY?: number;
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  tint?: string;
  blendMode?: BlendMode;
  layer?: number;
}
export const Sprite2D = component<Sprite>('Sprite2D');
export interface Animation {
  frames: readonly SpriteFrame[];
  fps: number;
  loop?: boolean;
  playing?: boolean;
  elapsed?: number;
  frame?: number;
}
export const Animation2D = component<Animation>('Animation2D');
export function animationModule(): EngineModule {
  return {
    id: 'animation-2d',
    setup(engine, scope) {
      engine.addSystem(
        {
          id: 'animation-2d:advance',
          order: -10,
          update({ world, delta }) {
            for (const entity of world.query(Animation2D, Sprite2D)) {
              const animation = world.require(entity, Animation2D);
              if (animation.playing === false) continue;
              if (!Number.isFinite(animation.fps) || animation.fps <= 0 || !animation.frames.length)
                throw new Error('Invalid sprite animation');
              animation.elapsed = (animation.elapsed ?? 0) + delta;
              const total = Math.floor((animation.elapsed + 1e-10) * animation.fps);
              const index =
                animation.loop === false
                  ? Math.min(total, animation.frames.length - 1)
                  : total % animation.frames.length;
              animation.frame = index;
              world.require(entity, Sprite2D).frame = animation.frames[index]!;
              if (animation.loop === false && total >= animation.frames.length)
                animation.playing = false;
            }
          },
        },
        scope,
      );
    },
  };
}
