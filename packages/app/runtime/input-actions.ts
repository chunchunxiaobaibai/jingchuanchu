import { snapshot, type ReadonlyData } from '../state.js';
import type { GamePoint } from './viewport.js';

const ACTIONS = Symbol('input actions');

export type InputFocusPolicy = 'canvas' | 'host' | 'active-scene' | 'manual';
export type GamepadAxisName = 'leftX' | 'leftY' | 'rightX' | 'rightY';
export type GamepadButtonName =
  | 'south'
  | 'east'
  | 'west'
  | 'north'
  | 'dpadUp'
  | 'dpadDown'
  | 'dpadLeft'
  | 'dpadRight';
export type GamepadButtonRef = GamepadButtonName | number;
export interface GamepadAxisBinding {
  readonly axis?: GamepadAxisName;
  readonly negativeButton?: GamepadButtonRef;
  readonly positiveButton?: GamepadButtonRef;
  readonly deadzone?: number;
}
export type GamepadButtonBinding =
  | { readonly button: GamepadButtonRef }
  | GamepadButtonRef
  | readonly GamepadButtonRef[];
export const GAMEPAD_AXIS_INDICES: Readonly<Record<GamepadAxisName, number>> = Object.freeze({
  leftX: 0,
  leftY: 1,
  rightX: 2,
  rightY: 3,
});
export const GAMEPAD_BUTTON_INDICES: Readonly<Record<GamepadButtonName, number>> = Object.freeze({
  south: 0,
  east: 1,
  west: 2,
  north: 3,
  dpadUp: 12,
  dpadDown: 13,
  dpadLeft: 14,
  dpadRight: 15,
});
export const DEFAULT_GAMEPAD_DEADZONE = 0.2;
export interface AxisAction {
  readonly kind: 'axis';
  readonly negative: readonly string[];
  readonly positive: readonly string[];
  readonly gamepad?: GamepadAxisBinding;
  readonly preventDefault?: boolean;
}
export interface ButtonAction {
  readonly kind: 'button';
  readonly keys?: readonly string[];
  readonly pointer?: 'primary' | 'secondary';
  readonly gamepad?: GamepadButtonBinding;
  readonly preventDefault?: boolean;
}
export type ActionEntry = AxisAction | ButtonAction;
export type ActionEntries = Readonly<Record<string, ActionEntry>>;
export interface ActionDefinitions<A extends ActionEntries> {
  readonly [ACTIONS]: true;
  readonly entries: ReadonlyData<A>;
}
export interface AxisBindingOverride {
  readonly kind?: 'axis';
  readonly negative?: readonly string[];
  readonly positive?: readonly string[];
  readonly gamepad?: GamepadAxisBinding | null;
  readonly preventDefault?: boolean;
}
export interface ButtonBindingOverride {
  readonly kind?: 'button';
  readonly keys?: readonly string[] | null;
  readonly pointer?: 'primary' | 'secondary' | null;
  readonly gamepad?: GamepadButtonBinding | null;
  readonly preventDefault?: boolean;
}
export type ActionBindingOverride = AxisBindingOverride | ButtonBindingOverride;
export interface BindingProfile {
  readonly version: 1;
  readonly bindings: Readonly<Record<string, ActionBindingOverride>>;
}
export interface ButtonSnapshot {
  readonly down: boolean;
  readonly pressed: boolean;
  readonly released: boolean;
}
export interface ActionSnapshot<A extends ActionEntries> {
  readonly axes: { readonly [K in keyof A as A[K] extends AxisAction ? K : never]: number };
  readonly buttons: {
    readonly [K in keyof A as A[K] extends ButtonAction ? K : never]: ButtonSnapshot;
  };
  readonly pointer: ButtonSnapshot & { readonly point: GamePoint | null };
}
export class ActionError extends Error {
  readonly module = 'viewport-input';
  constructor(
    readonly source: string,
    readonly operation: string,
    cause: unknown,
  ) {
    super(
      `Action ${source}: ${operation} failed${cause instanceof Error ? ': ' + cause.message : ''}`,
      { cause },
    );
    this.name = 'ActionError';
  }
}

function codes(value: unknown): asserts value is readonly string[] {
  if (
    !Array.isArray(value) ||
    !value.every((code) => typeof code === 'string' && code.trim() && !/[\u0000-\u001f]/.test(code))
  )
    throw new Error('Key codes must be a string array');
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}
export function resolveGamepadButtonIndex(ref: unknown): number {
  if (typeof ref === 'number') {
    if (!Number.isInteger(ref) || ref < 0)
      throw new Error('Gamepad button index must be a non-negative integer');
    return ref;
  }
  if (typeof ref === 'string' && Object.hasOwn(GAMEPAD_BUTTON_INDICES, ref)) {
    return GAMEPAD_BUTTON_INDICES[ref as GamepadButtonName];
  }
  throw new Error('Unknown gamepad button binding');
}
export function resolveGamepadButtonIndices(binding: GamepadButtonBinding): number[] {
  if (typeof binding === 'number' || typeof binding === 'string') {
    return [resolveGamepadButtonIndex(binding)];
  }
  if ('button' in binding) {
    return [resolveGamepadButtonIndex(binding.button)];
  }
  return binding.map((item) => resolveGamepadButtonIndex(item));
}
export function applyPerAxisDeadzone(raw: number, deadzone = DEFAULT_GAMEPAD_DEADZONE): number {
  if (!Number.isFinite(raw)) return 0;
  const clamped = Math.max(-1, Math.min(1, raw));
  const mag = Math.abs(clamped);
  if (mag <= deadzone) return 0;
  return Math.sign(clamped) * Math.min(1, (mag - deadzone) / (1 - deadzone));
}
function validateGamepadAxis(value: unknown): void {
  if (!isPlainObject(value)) throw new Error('Gamepad axis binding must be a plain object');
  const allowedKeys = new Set(['axis', 'negativeButton', 'positiveButton', 'deadzone']);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) throw new Error(`Unknown gamepad axis option: ${key}`);
  }
  const { axis, negativeButton, positiveButton, deadzone } = value;
  if (axis === undefined && negativeButton === undefined && positiveButton === undefined) {
    throw new Error('Gamepad axis binding requires axis or negativeButton/positiveButton');
  }
  if (
    axis !== undefined &&
    (typeof axis !== 'string' || !Object.hasOwn(GAMEPAD_AXIS_INDICES, axis))
  ) {
    throw new Error('Unknown gamepad axis binding');
  }
  const negIndex =
    negativeButton !== undefined ? resolveGamepadButtonIndex(negativeButton) : undefined;
  const posIndex =
    positiveButton !== undefined ? resolveGamepadButtonIndex(positiveButton) : undefined;
  if (negIndex !== undefined && posIndex !== undefined && negIndex === posIndex) {
    throw new Error('Gamepad axis button cannot be positive and negative');
  }
  if (
    deadzone !== undefined &&
    (typeof deadzone !== 'number' || !Number.isFinite(deadzone) || deadzone < 0 || deadzone >= 1)
  ) {
    throw new Error('Gamepad deadzone must be in [0, 1)');
  }
}
function validateGamepadButton(value: unknown): void {
  if (typeof value === 'number' || typeof value === 'string') {
    resolveGamepadButtonIndex(value);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) throw new Error('Gamepad button array must not be empty');
    for (const item of value) resolveGamepadButtonIndex(item);
    return;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length !== 1 || !Object.hasOwn(value, 'button')) {
      throw new Error('Gamepad button binding object must specify only button');
    }
    resolveGamepadButtonIndex(value.button);
    return;
  }
  throw new Error('Invalid gamepad button binding');
}

function sameCodes(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameGamepadAxis(
  a: GamepadAxisBinding | undefined,
  b: GamepadAxisBinding | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const negA = a.negativeButton !== undefined ? resolveGamepadButtonIndex(a.negativeButton) : undefined;
  const negB = b.negativeButton !== undefined ? resolveGamepadButtonIndex(b.negativeButton) : undefined;
  const posA = a.positiveButton !== undefined ? resolveGamepadButtonIndex(a.positiveButton) : undefined;
  const posB = b.positiveButton !== undefined ? resolveGamepadButtonIndex(b.positiveButton) : undefined;
  return a.axis === b.axis && negA === negB && posA === posB && a.deadzone === b.deadzone;
}

function sameGamepadButton(
  a: GamepadButtonBinding | undefined,
  b: GamepadButtonBinding | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const idxA = resolveGamepadButtonIndices(a);
  const idxB = resolveGamepadButtonIndices(b);
  if (idxA.length !== idxB.length) return false;
  for (let i = 0; i < idxA.length; i++) {
    if (idxA[i] !== idxB[i]) return false;
  }
  return true;
}

function sameActionEntry(a: ActionEntry, b: ActionEntry): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.preventDefault !== b.preventDefault) return false;
  if (a.kind === 'axis' && b.kind === 'axis') {
    return (
      sameCodes(a.negative, b.negative) &&
      sameCodes(a.positive, b.positive) &&
      sameGamepadAxis(a.gamepad, b.gamepad)
    );
  }
  if (a.kind === 'button' && b.kind === 'button') {
    return (
      sameCodes(a.keys, b.keys) &&
      a.pointer === b.pointer &&
      sameGamepadButton(a.gamepad, b.gamepad)
    );
  }
  return false;
}

function cloneGamepadAxis(binding: GamepadAxisBinding): GamepadAxisBinding {
  const out: {
    axis?: GamepadAxisName;
    negativeButton?: GamepadButtonRef;
    positiveButton?: GamepadButtonRef;
    deadzone?: number;
  } = {};
  if (binding.axis !== undefined) out.axis = binding.axis;
  if (binding.negativeButton !== undefined) out.negativeButton = binding.negativeButton;
  if (binding.positiveButton !== undefined) out.positiveButton = binding.positiveButton;
  if (binding.deadzone !== undefined) out.deadzone = binding.deadzone;
  return Object.freeze(out);
}

function cloneGamepadButton(binding: GamepadButtonBinding): GamepadButtonBinding {
  if (typeof binding === 'number' || typeof binding === 'string') return binding;
  if (Array.isArray(binding)) return Object.freeze([...binding]);
  return Object.freeze({ button: (binding as { readonly button: GamepadButtonRef }).button });
}

function mergeAxisEntry(current: AxisAction, override: Record<string, unknown>): AxisAction {
  const allowedKeys = new Set(['kind', 'negative', 'positive', 'gamepad', 'preventDefault']);
  for (const key of Object.keys(override)) {
    if (!allowedKeys.has(key)) throw new Error(`Unknown axis binding option: ${key}`);
  }
  if (override.kind !== undefined && override.kind !== 'axis') {
    throw new Error('Action kind cannot be changed');
  }
  const negative = Object.hasOwn(override, 'negative') && override.negative !== undefined
    ? override.negative
    : current.negative;
  const positive = Object.hasOwn(override, 'positive') && override.positive !== undefined
    ? override.positive
    : current.positive;
  codes(negative);
  codes(positive);
  if (positive.some((code) => negative.includes(code))) {
    throw new Error('Axis key cannot be positive and negative');
  }
  let gamepad = current.gamepad;
  if (Object.hasOwn(override, 'gamepad')) {
    if (override.gamepad === null) gamepad = undefined;
    else if (override.gamepad !== undefined) {
      validateGamepadAxis(override.gamepad);
      gamepad = cloneGamepadAxis(override.gamepad as GamepadAxisBinding);
    }
  }
  let preventDefault = current.preventDefault;
  if (Object.hasOwn(override, 'preventDefault') && override.preventDefault !== undefined) {
    if (typeof override.preventDefault !== 'boolean') {
      throw new Error('preventDefault must be boolean');
    }
    preventDefault = override.preventDefault;
  }
  const next: {
    kind: 'axis';
    negative: readonly string[];
    positive: readonly string[];
    gamepad?: GamepadAxisBinding;
    preventDefault?: boolean;
  } = {
    kind: 'axis',
    negative: Object.freeze([...negative]),
    positive: Object.freeze([...positive]),
  };
  if (gamepad !== undefined) next.gamepad = cloneGamepadAxis(gamepad);
  if (preventDefault !== undefined) next.preventDefault = preventDefault;
  return Object.freeze(next);
}

function mergeButtonEntry(current: ButtonAction, override: Record<string, unknown>): ButtonAction {
  const allowedKeys = new Set(['kind', 'keys', 'pointer', 'gamepad', 'preventDefault']);
  for (const key of Object.keys(override)) {
    if (!allowedKeys.has(key)) throw new Error(`Unknown button binding option: ${key}`);
  }
  if (override.kind !== undefined && override.kind !== 'button') {
    throw new Error('Action kind cannot be changed');
  }
  let keys = current.keys;
  if (Object.hasOwn(override, 'keys')) {
    if (override.keys === null) keys = undefined;
    else if (override.keys !== undefined) {
      codes(override.keys);
      keys = Object.freeze([...override.keys]);
    }
  }
  let pointer = current.pointer;
  if (Object.hasOwn(override, 'pointer')) {
    if (override.pointer === null) pointer = undefined;
    else if (override.pointer !== undefined) {
      if (override.pointer !== 'primary' && override.pointer !== 'secondary') {
        throw new Error('Only primary or secondary pointer is supported');
      }
      pointer = override.pointer;
    }
  }
  let gamepad = current.gamepad;
  if (Object.hasOwn(override, 'gamepad')) {
    if (override.gamepad === null) gamepad = undefined;
    else if (override.gamepad !== undefined) {
      validateGamepadButton(override.gamepad);
      gamepad = cloneGamepadButton(override.gamepad as GamepadButtonBinding);
    }
  }
  let preventDefault = current.preventDefault;
  if (Object.hasOwn(override, 'preventDefault') && override.preventDefault !== undefined) {
    if (typeof override.preventDefault !== 'boolean') {
      throw new Error('preventDefault must be boolean');
    }
    preventDefault = override.preventDefault;
  }
  const next: {
    kind: 'button';
    keys?: readonly string[];
    pointer?: 'primary' | 'secondary';
    gamepad?: GamepadButtonBinding;
    preventDefault?: boolean;
  } = { kind: 'button' };
  if (keys !== undefined) next.keys = Object.freeze([...keys]);
  if (pointer !== undefined) next.pointer = pointer;
  if (gamepad !== undefined) next.gamepad = cloneGamepadButton(gamepad);
  if (preventDefault !== undefined) next.preventDefault = preventDefault;
  return Object.freeze(next);
}

function mergeActionEntry(action: string, current: ActionEntry, override: unknown): ActionEntry {
  if (!isPlainObject(override)) {
    throw new ActionError(action, 'rebind', new Error('Binding override must be a plain object'));
  }
  try {
    return current.kind === 'axis'
      ? mergeAxisEntry(current, override)
      : mergeButtonEntry(current, override);
  } catch (error) {
    throw new ActionError(action, 'rebind', error);
  }
}

function exportActionOverride(base: ActionEntry, effective: ActionEntry): ActionBindingOverride {
  if (effective.kind === 'axis' && base.kind === 'axis') {
    const out: {
      kind: 'axis';
      negative: readonly string[];
      positive: readonly string[];
      gamepad?: GamepadAxisBinding | null;
      preventDefault?: boolean;
    } = {
      kind: 'axis',
      negative: Object.freeze([...effective.negative]),
      positive: Object.freeze([...effective.positive]),
    };
    if (effective.gamepad !== undefined) out.gamepad = cloneGamepadAxis(effective.gamepad);
    else if (base.gamepad !== undefined) out.gamepad = null;
    if (effective.preventDefault !== undefined) out.preventDefault = effective.preventDefault;
    return Object.freeze(out);
  }
  const buttonBase = base as ButtonAction;
  const buttonEffective = effective as ButtonAction;
  const out: {
    kind: 'button';
    keys?: readonly string[] | null;
    pointer?: 'primary' | 'secondary' | null;
    gamepad?: GamepadButtonBinding | null;
    preventDefault?: boolean;
  } = { kind: 'button' };
  if (buttonEffective.keys !== undefined) out.keys = Object.freeze([...buttonEffective.keys]);
  else if (buttonBase.keys !== undefined) out.keys = null;
  if (buttonEffective.pointer !== undefined) out.pointer = buttonEffective.pointer;
  else if (buttonBase.pointer !== undefined) out.pointer = null;
  if (buttonEffective.gamepad !== undefined) out.gamepad = cloneGamepadButton(buttonEffective.gamepad);
  else if (buttonBase.gamepad !== undefined) out.gamepad = null;
  if (buttonEffective.preventDefault !== undefined) out.preventDefault = buttonEffective.preventDefault;
  return Object.freeze(out);
}

export function defineActions<const A extends ActionEntries>(entries: A): ActionDefinitions<A> {
  if (
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(entries))
  )
    throw new ActionError('<actions>', 'define', new Error('Expected an action record'));
  for (const [key, entry] of Object.entries(entries as ActionEntries)) {
    try {
      if (!key.trim() || /[\u0000-\u001f]/.test(key))
        throw new Error('Action name must be nonempty');
      if (!entry || !['axis', 'button'].includes(entry.kind))
        throw new Error('Unknown action kind');
      if (entry.preventDefault !== undefined && typeof entry.preventDefault !== 'boolean')
        throw new Error('preventDefault must be boolean');
      if (entry.kind === 'axis') {
        codes(entry.negative);
        codes(entry.positive);
        if (entry.positive.some((code) => entry.negative.includes(code)))
          throw new Error('Axis key cannot be positive and negative');
        if (entry.gamepad !== undefined) validateGamepadAxis(entry.gamepad);
      } else {
        if (entry.keys !== undefined) codes(entry.keys);
        if (
          entry.pointer !== undefined &&
          entry.pointer !== 'primary' &&
          entry.pointer !== 'secondary'
        )
          throw new Error('Only primary or secondary pointer is supported');
        if (entry.gamepad !== undefined) validateGamepadButton(entry.gamepad);
      }
    } catch (error) {
      throw new ActionError(key, 'define', error);
    }
  }
  return Object.freeze({ [ACTIONS]: true as const, entries: snapshot(entries) });
}

/** Fixed-step action state shared by the DOM adapter, binding profiles, and injected tests. */
export class ActionSampler<A extends ActionEntries> {
  private readonly keys = new Set<string>();
  private readonly virtual = new Map<string, Map<string, number | boolean>>();
  private readonly gamepadAxes = new Map<string, number>();
  private readonly gamepadButtons = new Map<string, boolean>();
  private readonly gatedKeys = new Map<string, Set<string>>();
  private readonly gatedPointers = new Map<string, Set<'primary' | 'secondary'>>();
  private readonly gatedGamepadAxes = new Set<string>();
  private readonly gatedGamepadButtons = new Set<string>();
  private gateGamepadOnNextUpdate = false;
  private readonly down = new Map<string, boolean>();
  private readonly pressed = new Set<string>();
  private readonly released = new Set<string>();
  private pointerDown = false;
  private secondaryPointerDown = false;
  private pointerPressed = false;
  private pointerReleased = false;
  private point: GamePoint | null = null;
  private active = true;
  private closed = false;
  private readonly baseEntries: ActionEntries;
  private activeEntries: ActionEntries;
  private configuredEntries: ActionEntries;
  private pendingEntries: ActionEntries | null = null;
  private hasPendingBindings = false;
  private orderedEntries: Array<[string, ActionEntry]>;
  private currentTick: number | undefined = undefined;
  private currentSnapshot: ActionSnapshot<A> | null = null;
  private neutralSnapshot: ActionSnapshot<A> | null = null;

  constructor(definition: ActionDefinitions<A>) {
    if (definition[ACTIONS] !== true)
      throw new ActionError('<actions>', 'create', new Error('Expected defineActions(...)'));
    this.baseEntries = definition.entries as ActionEntries;
    this.activeEntries = this.baseEntries;
    this.configuredEntries = this.baseEntries;
    this.orderedEntries = Object.entries(this.activeEntries);
  }
  private isKeyDownForAction(actionKey: string, code: string): boolean {
    if (!this.keys.has(code)) return false;
    return !(this.gatedKeys.get(actionKey)?.has(code) ?? false);
  }
  private isPointerDownForAction(actionKey: string, kind: 'primary' | 'secondary'): boolean {
    if (this.gatedPointers.get(actionKey)?.has(kind)) return false;
    return kind === 'primary' ? this.pointerDown : this.secondaryPointerDown;
  }
  private isButtonDown(key: string, entry: ButtonAction): boolean {
    if (
      (entry.keys?.some((code) => this.isKeyDownForAction(key, code)) ?? false) ||
      (entry.pointer === 'primary' && this.isPointerDownForAction(key, 'primary')) ||
      (entry.pointer === 'secondary' && this.isPointerDownForAction(key, 'secondary')) ||
      this.gamepadButtons.get(key) === true
    )
      return true;
    const sources = this.virtual.get(key);
    if (sources)
      for (const value of sources.values())
        if (value) return true;
    return false;
  }
  private buttons(): void {
    for (const [key, entry] of this.orderedEntries) {
      if (entry.kind !== 'button') continue;
      const current = this.isButtonDown(key, entry);
      const previous = this.down.get(key) ?? false;
      if (current && !previous) this.pressed.add(key);
      if (!current && previous) this.released.add(key);
      this.down.set(key, current);
    }
  }
  private clearPointerGate(kind: 'primary' | 'secondary'): void {
    for (const [actionKey, set] of this.gatedPointers) {
      set.delete(kind);
      if (set.size === 0) this.gatedPointers.delete(actionKey);
    }
  }
  private buildNeutralSnapshot(): ActionSnapshot<A> {
    if (this.neutralSnapshot !== null) return this.neutralSnapshot;
    const axes: Record<string, number> = Object.create(null),
      buttons: Record<string, ButtonSnapshot> = Object.create(null);
    const neutralButton: ButtonSnapshot = Object.freeze({
      down: false,
      pressed: false,
      released: false,
    });
    for (const [key, entry] of this.orderedEntries) {
      if (entry.kind === 'axis') axes[key] = 0;
      else buttons[key] = neutralButton;
    }
    this.neutralSnapshot = Object.freeze({
      axes: Object.freeze({ ...axes }),
      buttons: Object.freeze({ ...buttons }),
      pointer: Object.freeze({
        down: false,
        pressed: false,
        released: false,
        point: null,
      }),
    }) as ActionSnapshot<A>;
    return this.neutralSnapshot;
  }
  getActiveEntries(): ActionEntries {
    return this.activeEntries;
  }
  /** 原子提交待生效的改键变更，并对新绑定且已按下的物理输入建立中性门控。 */
  flushPendingBindings(): readonly string[] {
    if (!this.hasPendingBindings || this.pendingEntries === null) return [];
    const prevEntries = this.activeEntries;
    const nextEntries = this.pendingEntries;
    this.activeEntries = nextEntries;
    this.orderedEntries = Object.entries(nextEntries);
    this.pendingEntries = null;
    this.hasPendingBindings = false;

    const changedKeys: string[] = [];
    for (const [key, nextEntry] of this.orderedEntries) {
      const prevEntry = prevEntries[key];
      if (!prevEntry || sameActionEntry(prevEntry, nextEntry)) continue;
      changedKeys.push(key);

      if (nextEntry.kind === 'axis' && prevEntry.kind === 'axis') {
        const prevPos = new Set(prevEntry.positive);
        const prevNeg = new Set(prevEntry.negative);
        const boundNow = new Set([...nextEntry.positive, ...nextEntry.negative]);
        const nextGated = new Set<string>();
        const existingGated = this.gatedKeys.get(key);
        if (existingGated) {
          for (const code of existingGated) {
            if (boundNow.has(code) && this.keys.has(code)) nextGated.add(code);
          }
        }
        // 仅对本次新进入对应方向的物理按键执行中性门控，避免打断原有保持键
        for (const code of nextEntry.positive) {
          if (!prevPos.has(code) && this.keys.has(code)) nextGated.add(code);
        }
        for (const code of nextEntry.negative) {
          if (!prevNeg.has(code) && this.keys.has(code)) nextGated.add(code);
        }
        if (nextGated.size > 0) this.gatedKeys.set(key, nextGated);
        else this.gatedKeys.delete(key);

        if (nextEntry.gamepad === undefined) {
          this.gamepadAxes.delete(key);
          this.gatedGamepadAxes.delete(key);
        } else if (!sameGamepadAxis(prevEntry.gamepad, nextEntry.gamepad)) {
          if ((this.gamepadAxes.get(key) ?? 0) !== 0) {
            this.gatedGamepadAxes.add(key);
            this.gamepadAxes.delete(key);
          }
        }
      } else if (nextEntry.kind === 'button' && prevEntry.kind === 'button') {
        const prevKeys = new Set(prevEntry.keys ?? []);
        const nextKeys = nextEntry.keys ?? [];
        const nextKeySet = new Set(nextKeys);
        const nextGated = new Set<string>();
        const existingGated = this.gatedKeys.get(key);
        if (existingGated) {
          for (const code of existingGated) {
            if (nextKeySet.has(code) && this.keys.has(code)) nextGated.add(code);
          }
        }
        for (const code of nextKeys) {
          if (!prevKeys.has(code) && this.keys.has(code)) nextGated.add(code);
        }
        if (nextGated.size > 0) this.gatedKeys.set(key, nextGated);
        else this.gatedKeys.delete(key);

        const nextGatedPtr = new Set<'primary' | 'secondary'>();
        const existingPtr = this.gatedPointers.get(key);
        if (nextEntry.pointer !== undefined) {
          const ptrDown =
            nextEntry.pointer === 'primary' ? this.pointerDown : this.secondaryPointerDown;
          if (
            ptrDown &&
            (existingPtr?.has(nextEntry.pointer) || nextEntry.pointer !== prevEntry.pointer)
          ) {
            nextGatedPtr.add(nextEntry.pointer);
          }
        }
        if (nextGatedPtr.size > 0) this.gatedPointers.set(key, nextGatedPtr);
        else this.gatedPointers.delete(key);

        if (nextEntry.gamepad === undefined) {
          this.gamepadButtons.delete(key);
          this.gatedGamepadButtons.delete(key);
        } else if (!sameGamepadButton(prevEntry.gamepad, nextEntry.gamepad)) {
          if (this.gamepadButtons.get(key) === true) {
            this.gatedGamepadButtons.add(key);
            this.gamepadButtons.delete(key);
          }
        }

        // 改键边界直接重算当前按下态并清除待发边沿，杜绝幽灵 pressed/released
        this.down.set(key, this.isButtonDown(key, nextEntry));
        this.pressed.delete(key);
        this.released.delete(key);
      }
    }
    return changedKeys;
  }
  rebind(action: keyof A & string, binding: ActionBindingOverride): void {
    if (this.closed) throw new ActionError(String(action), 'rebind', new Error('Actions are disposed'));
    if (!Object.hasOwn(this.baseEntries, action)) {
      throw new ActionError(String(action), 'rebind', new Error('Unknown action'));
    }
    const current = this.configuredEntries[action]!;
    const merged = mergeActionEntry(action, current, binding);
    const nextRecord: Record<string, ActionEntry> = Object.create(null);
    for (const [key, entry] of Object.entries(this.configuredEntries)) {
      nextRecord[key] = key === action ? merged : entry;
    }
    const nextEntries = Object.freeze({ ...nextRecord });
    this.configuredEntries = nextEntries;
    this.pendingEntries = nextEntries;
    this.hasPendingBindings = true;
  }
  applyProfile(profile: BindingProfile): void {
    if (this.closed) throw new ActionError('<actions>', 'profile', new Error('Actions are disposed'));
    if (!isPlainObject(profile) || profile.version !== 1 || !isPlainObject(profile.bindings)) {
      throw new ActionError('<actions>', 'profile', new Error('Expected BindingProfile version 1'));
    }
    const nextRecord: Record<string, ActionEntry> = Object.create(null);
    for (const [key, entry] of Object.entries(this.baseEntries)) {
      nextRecord[key] = entry;
    }
    // 全部校验通过后再原子写入，避免半截配置污染当前或待生效绑定
    for (const [key, override] of Object.entries(profile.bindings)) {
      if (!Object.hasOwn(this.baseEntries, key)) {
        throw new ActionError(key, 'rebind', new Error('Unknown action'));
      }
      nextRecord[key] = mergeActionEntry(key, this.baseEntries[key]!, override);
    }
    const nextEntries = Object.freeze({ ...nextRecord });
    this.configuredEntries = nextEntries;
    this.pendingEntries = nextEntries;
    this.hasPendingBindings = true;
  }
  exportProfile(): BindingProfile {
    if (this.closed) throw new ActionError('<actions>', 'profile', new Error('Actions are disposed'));
    const bindings: Record<string, ActionBindingOverride> = Object.create(null);
    for (const [key, baseEntry] of Object.entries(this.baseEntries)) {
      bindings[key] = exportActionOverride(baseEntry, this.configuredEntries[key]!);
    }
    return Object.freeze({
      version: 1 as const,
      bindings: Object.freeze({ ...bindings }),
    });
  }
  resetBindings(): void {
    if (this.closed) throw new ActionError('<actions>', 'resetBindings', new Error('Actions are disposed'));
    this.configuredEntries = this.baseEntries;
    this.pendingEntries = this.baseEntries;
    this.hasPendingBindings = true;
  }
  setKey(code: string, down: boolean): void {
    if (this.closed || !this.active) return;
    if (down) {
      this.keys.add(code);
    } else {
      this.keys.delete(code);
      for (const [actionKey, set] of this.gatedKeys) {
        set.delete(code);
        if (set.size === 0) this.gatedKeys.delete(actionKey);
      }
    }
    this.buttons();
  }
  setVirtual<K extends keyof A & string>(
    key: K,
    value: A[K] extends AxisAction ? number : boolean,
    source = 'default',
  ): void {
    if (this.closed || !this.active) return;
    const entry = this.activeEntries[key];
    if (!Object.hasOwn(this.activeEntries, key) || !entry || !source.trim())
      throw new ActionError(key, 'virtual', new Error('Unknown action/source'));
    if (
      entry.kind === 'axis'
        ? typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1
        : typeof value !== 'boolean'
    )
      throw new ActionError(
        key,
        'virtual',
        new Error('Axis requires [-1,1], button requires boolean'),
      );
    const values = this.virtual.get(key) ?? new Map<string, number | boolean>();
    if (value === 0 || value === false) values.delete(source);
    else values.set(source, value);
    if (values.size) this.virtual.set(key, values);
    else this.virtual.delete(key);
    this.buttons();
  }
  setPointer(point: GamePoint, down: boolean): void {
    if (this.closed || !this.active) return;
    if (![point.x, point.y].every(Number.isFinite) || typeof point.inside !== 'boolean')
      throw new ActionError('pointer', 'point', new Error('Invalid game point'));
    // Copy once when pointer state changes, rather than cloning it every fixed
    // step. Only this deeply immutable leaf is shared by later snapshots.
    this.point = snapshot(point);
    const current = down && (this.pointerDown || point.inside);
    if (current && !this.pointerDown) this.pointerPressed = true;
    if (!current && this.pointerDown) this.pointerReleased = true;
    this.pointerDown = current;
    if (!current) this.clearPointerGate('primary');
    this.buttons();
  }
  setSecondaryPointer(point: GamePoint, down: boolean): void {
    if (this.closed || !this.active) return;
    if (![point.x, point.y].every(Number.isFinite) || typeof point.inside !== 'boolean')
      throw new ActionError('pointer', 'point', new Error('Invalid game point'));
    this.point = snapshot(point);
    const current = down && (this.secondaryPointerDown || point.inside);
    this.secondaryPointerDown = current;
    if (!current) this.clearPointerGate('secondary');
    this.buttons();
  }
  cancelSecondaryPointer(): void {
    if (this.closed || !this.secondaryPointerDown) return;
    this.secondaryPointerDown = false;
    this.clearPointerGate('secondary');
    for (const [key, entry] of this.orderedEntries) {
      if (entry.kind !== 'button' || entry.pointer !== 'secondary') continue;
      const current = this.isButtonDown(key, entry);
      this.down.set(key, current);
      if (!current && !this.released.has(key)) this.pressed.delete(key);
    }
  }
  requireGamepadNeutral(): void {
    if (this.closed) return;
    this.gateGamepadOnNextUpdate = true;
  }
  setGamepad(
    state: {
      readonly axes?: Readonly<Record<string, number>>;
      readonly buttons?: Readonly<Record<string, boolean>>;
    },
    options?: { readonly requireNeutral?: boolean },
  ): void {
    if (this.closed || !this.active) return;
    const requireNeutral = this.gateGamepadOnNextUpdate || options?.requireNeutral === true;
    if (requireNeutral) this.gateGamepadOnNextUpdate = false;
    for (const [key, entry] of this.orderedEntries) {
      if (entry.kind === 'axis') {
        const hasValue = state.axes !== undefined && Object.hasOwn(state.axes, key);
        const raw = hasValue ? state.axes[key] : 0;
        if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > 1)
          throw new ActionError(key, 'gamepad', new Error('Axis requires [-1,1]'));
        if (raw === 0) {
          this.gatedGamepadAxes.delete(key);
          this.gamepadAxes.delete(key);
        } else if (requireNeutral || this.gatedGamepadAxes.has(key)) {
          // 恢复或初次取得设备时仍偏离中性的轴需先回零再重新生效
          this.gatedGamepadAxes.add(key);
          this.gamepadAxes.delete(key);
        } else {
          this.gamepadAxes.set(key, raw);
        }
      } else {
        const hasValue = state.buttons !== undefined && Object.hasOwn(state.buttons, key);
        const raw = hasValue ? state.buttons[key] : false;
        if (typeof raw !== 'boolean')
          throw new ActionError(key, 'gamepad', new Error('Button requires boolean'));
        if (!raw) {
          this.gatedGamepadButtons.delete(key);
          this.gamepadButtons.delete(key);
        } else if (requireNeutral || this.gatedGamepadButtons.has(key)) {
          this.gatedGamepadButtons.add(key);
          this.gamepadButtons.delete(key);
        } else {
          this.gamepadButtons.set(key, true);
        }
      }
    }
    this.buttons();
  }
  clearGamepad(options?: {
    readonly suppressRelease?: boolean;
    readonly requireNeutral?: boolean;
  }): void {
    if (this.closed) return;
    const hadGamepad = this.gamepadAxes.size > 0 || this.gamepadButtons.size > 0;
    this.gamepadAxes.clear();
    this.gamepadButtons.clear();
    this.gatedGamepadAxes.clear();
    this.gatedGamepadButtons.clear();
    if (options?.requireNeutral) this.gateGamepadOnNextUpdate = true;
    if (!hadGamepad) return;
    if (options?.suppressRelease) {
      for (const [key, entry] of this.orderedEntries) {
        if (entry.kind !== 'button') continue;
        const current = this.isButtonDown(key, entry);
        this.down.set(key, current);
        if (!current && !this.released.has(key)) this.pressed.delete(key);
      }
    } else {
      this.buttons();
    }
  }
  setHover(point: GamePoint): void {
    if (this.closed || !this.active) return;
    if (![point.x, point.y].every(Number.isFinite) || typeof point.inside !== 'boolean')
      throw new ActionError('pointer', 'point', new Error('Invalid game point'));
    this.point = snapshot(point);
  }
  snapshot(): ActionSnapshot<A> {
    if (this.closed) throw new ActionError('<actions>', 'snapshot', new Error('Actions are disposed'));
    return this.currentSnapshot ?? this.buildNeutralSnapshot();
  }
  sample(tick?: number): ActionSnapshot<A> {
    if (this.closed) throw new ActionError('<actions>', 'read', new Error('Actions are disposed'));
    if (tick !== undefined) {
      if (typeof tick !== 'number' || !Number.isFinite(tick)) {
        throw new ActionError('<actions>', 'sample', new Error('Tick must be a finite number'));
      }
      if (this.currentTick === tick && this.currentSnapshot !== null) {
        return this.currentSnapshot;
      }
    }

    this.flushPendingBindings();

    const axes: Record<string, number> = Object.create(null),
      buttons: Record<string, ButtonSnapshot> = Object.create(null);
    for (const [key, entry] of this.orderedEntries) {
      if (entry.kind === 'axis') {
        const keyboard =
          Number(entry.positive.some((code) => this.isKeyDownForAction(key, code))) -
          Number(entry.negative.some((code) => this.isKeyDownForAction(key, code)));
        let virtual = 0;
        const sources = this.virtual.get(key);
        if (sources) for (const value of sources.values()) virtual += Number(value);
        const gamepad = this.gamepadAxes.get(key) ?? 0;
        axes[key] = Math.max(-1, Math.min(1, keyboard + virtual + gamepad));
      } else
        buttons[key] = Object.freeze({
          down: this.down.get(key) ?? false,
          pressed: this.pressed.has(key),
          released: this.released.has(key),
        });
    }
    // The output schema is fixed and every nested value is built here or is
    // already frozen. Keep ordinary own-property records, including special
    // action names, without a general-purpose structured clone of the tree.
    const value = Object.freeze({
      axes: Object.freeze({ ...axes }),
      buttons: Object.freeze({ ...buttons }),
      pointer: Object.freeze({
        down: this.pointerDown,
        pressed: this.pointerPressed,
        released: this.pointerReleased,
        point: this.point,
      }),
    }) as ActionSnapshot<A>;
    this.currentSnapshot = value;
    this.currentTick = tick;
    this.pressed.clear();
    this.released.clear();
    this.pointerPressed = false;
    this.pointerReleased = false;
    return value;
  }
  read(tick?: number): ActionSnapshot<A> {
    return this.sample(tick);
  }
  clear(): void {
    this.keys.clear();
    this.virtual.clear();
    this.gamepadAxes.clear();
    this.gamepadButtons.clear();
    this.gatedKeys.clear();
    this.gatedPointers.clear();
    this.gatedGamepadAxes.clear();
    this.gatedGamepadButtons.clear();
    this.down.clear();
    this.pressed.clear();
    this.released.clear();
    this.pointerDown = false;
    this.secondaryPointerDown = false;
    this.pointerPressed = false;
    this.pointerReleased = false;
    this.point = null;
    this.currentTick = undefined;
    this.currentSnapshot = null;
  }
  setActive(active: boolean): void {
    if (this.closed) return;
    const wasActive = this.active;
    this.active = active;
    if (!active) this.clear();
    else if (!wasActive) {
      this.gateGamepadOnNextUpdate = true;
      this.currentTick = undefined;
      this.currentSnapshot = null;
    }
  }
  dispose(): void {
    if (this.closed) return;
    this.clear();
    this.closed = true;
  }
}
