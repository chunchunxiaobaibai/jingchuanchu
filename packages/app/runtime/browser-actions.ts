import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { bindPointer } from '@xiaobaibaifqy/jingchuanchu-input';
import {
  GamepadManager,
  type GamepadManagerOptions,
  type GamepadPovProfile,
  type GamepadSlotSnapshot,
} from '@xiaobaibaifqy/jingchuanchu-input/gamepad';
import {
  ActionError,
  ActionSampler,
  applyPerAxisDeadzone,
  DEFAULT_GAMEPAD_DEADZONE,
  GAMEPAD_AXIS_INDICES,
  resolveGamepadButtonIndex,
  resolveGamepadButtonIndices,
  type ActionBindingOverride,
  type ActionDefinitions,
  type ActionEntries,
  type ActionSnapshot,
  type AxisAction,
  type BindingProfile,
  type InputFocusPolicy,
} from './input-actions.js';
import type { Viewport } from './viewport.js';

export type { InputFocusPolicy };

export interface Actions<A extends ActionEntries> {
  readonly disposed: boolean;
  readonly focusPolicy: InputFocusPolicy;
  sample(tick?: number): ActionSnapshot<A>;
  read(tick?: number): ActionSnapshot<A>;
  snapshot(): ActionSnapshot<A>;
  setVirtual<K extends keyof A & string>(
    key: K,
    value: A[K] extends AxisAction ? number : boolean,
    source?: string,
  ): void;
  rebind(action: keyof A & string, binding: ActionBindingOverride): void;
  applyProfile(profile: BindingProfile): void;
  exportProfile(): BindingProfile;
  resetBindings(): void;
  clear(): void;
  setActive(active: boolean): void;
  dispose(): void;
}

export interface CreateActionsOptions<A extends ActionEntries> {
  definition: ActionDefinitions<A>;
  canvas: HTMLCanvasElement;
  viewport: Viewport;
  scope: Scope;
  host?: HTMLElement;
  focusPolicy?: InputFocusPolicy;
  isSceneActive?: () => boolean;
  gamepadManager?: GamepadManager;
  gamepadSlot?: number;
  pov?: boolean | GamepadPovProfile;
  povProfiles?: readonly GamepadPovProfile[];
  getGamepads?: () => readonly (Gamepad | null)[] | null;
}

const VALID_FOCUS_POLICIES = new Set<InputFocusPolicy>([
  'canvas',
  'host',
  'active-scene',
  'manual',
]);
const owners = new WeakSet<HTMLCanvasElement>();

function element(target: EventTarget | null): Element | null {
  return target && (target as Node).nodeType === 1 ? (target as Element) : null;
}
function editable(target: EventTarget | null): boolean {
  const nearest = element(target)?.closest('input,textarea,select,[contenteditable]');
  return (
    !!nearest &&
    (['INPUT', 'TEXTAREA', 'SELECT'].includes(nearest.tagName) ||
      (nearest.hasAttribute('contenteditable') &&
        nearest.getAttribute('contenteditable') !== 'false'))
  );
}
function interactive(target: EventTarget | null): boolean {
  return editable(target) || !!element(target)?.closest('button,a[href],[role="button"]');
}

interface CompiledGamepadAxis {
  readonly key: string;
  readonly axisIndex: number | undefined;
  readonly negativeButtonIndex: number | undefined;
  readonly positiveButtonIndex: number | undefined;
  readonly deadzone: number;
}
interface CompiledGamepadButton {
  readonly key: string;
  readonly buttonIndices: readonly number[];
}
interface GamepadAxisGate {
  axis: boolean;
  negativeButton: boolean;
  positiveButton: boolean;
}

function isSlotButtonDown(slot: GamepadSlotSnapshot, index: number): boolean {
  return slot.buttons[index]?.down === true;
}

/** Scope-owned DOM adapter. The game loop decides when to consume each snapshot. */
export function createActions<A extends ActionEntries>(
  options: CreateActionsOptions<A>,
): Actions<A> {
  const { canvas, viewport, scope, definition } = options;
  const host = options.host ?? canvas.parentElement ?? canvas;
  const focusPolicy: InputFocusPolicy = options.focusPolicy ?? 'host';
  if (!VALID_FOCUS_POLICIES.has(focusPolicy)) {
    throw new ActionError('<actions>', 'create', new Error(`Unknown focusPolicy: ${focusPolicy}`));
  }
  if (options.isSceneActive !== undefined && typeof options.isSceneActive !== 'function') {
    throw new ActionError('<actions>', 'create', new Error('isSceneActive must be a function'));
  }
  const fixedSlot = options.gamepadSlot;
  if (fixedSlot !== undefined && (!Number.isInteger(fixedSlot) || fixedSlot < 0)) {
    throw new ActionError(
      '<actions>',
      'create',
      new Error('gamepadSlot must be a non-negative integer'),
    );
  }
  if (options.gamepadManager && fixedSlot !== undefined && fixedSlot >= options.gamepadManager.maxSlots) {
    throw new ActionError(
      '<actions>',
      'create',
      new Error(`gamepadSlot ${fixedSlot} exceeds GamepadManager maxSlots`),
    );
  }
  const document = canvas.ownerDocument,
    view = document?.defaultView;
  if (!view || host.ownerDocument !== document || !host.contains(canvas) || viewport.disposed)
    throw new ActionError(
      '<actions>',
      'create',
      new Error('Live viewport and containing host in a window are required'),
    );
  if (options.getGamepads !== undefined && typeof options.getGamepads !== 'function')
    throw new ActionError('<actions>', 'create', new Error('getGamepads must be a function'));
  if (owners.has(canvas))
    throw new ActionError('<actions>', 'create', new Error('Canvas already has actions'));

  const allowNonStandardGamepad =
    (options.pov !== undefined && options.pov !== false) ||
    (options.povProfiles !== undefined && options.povProfiles.length > 0);
  const sampler = new ActionSampler(definition);
  const events = new Scope();
  let pointer: Scope | undefined,
    secondaryPointerId: number | undefined,
    secondaryCaptured = false,
    gamepadManager: GamepadManager | null = options.gamepadManager ?? null,
    ownsGamepadManager = false,
    activeGamepadSlot: number | null = fixedSlot ?? null,
    activeGamepadIndex: number | null = null,
    activeGamepadId: string | null = null,
    enabled = true,
    closed = false,
    composing = false,
    focused = true,
    adopted = false,
    clearing = false,
    lastSampledTick: number | undefined = undefined,
    lastSampledSnapshot: ActionSnapshot<A> | null = null;

  const oldTab = canvas.getAttribute('tabindex');
  const oldTouch = canvas.style.getPropertyValue('touch-action');
  const oldTouchPriority = canvas.style.getPropertyPriority('touch-action');

  const prevent = new Set<string>();
  let gamepadAxes: CompiledGamepadAxis[] = [];
  let gamepadButtons: CompiledGamepadButton[] = [];
  let gamepadAxisMap = new Map<string, CompiledGamepadAxis>();
  let gamepadButtonMap = new Map<string, CompiledGamepadButton>();
  let preventPointer = false;
  let hasSecondaryPointer = false;
  let preventSecondaryPointer = false;
  let hasGamepadBinding = false;

  const pendingAxisChanges = new Map<string, CompiledGamepadAxis | undefined>();
  const pendingButtonChanges = new Map<string, CompiledGamepadButton | undefined>();
  const gatedAxisControls = new Map<string, GamepadAxisGate>();
  const gatedButtonIndices = new Map<string, Set<number>>();

  const compileBindings = (
    entries: ActionEntries,
    changedKeys?: readonly string[],
  ): void => {
    const prevAxisMap = gamepadAxisMap;
    const prevButtonMap = gamepadButtonMap;
    const nextAxisMap = new Map<string, CompiledGamepadAxis>();
    const nextButtonMap = new Map<string, CompiledGamepadButton>();
    const nextGamepadAxes: CompiledGamepadAxis[] = [];
    const nextGamepadButtons: CompiledGamepadButton[] = [];
    prevent.clear();
    preventPointer = false;
    hasSecondaryPointer = false;
    preventSecondaryPointer = false;

    for (const [key, entry] of Object.entries(entries)) {
      if (entry.preventDefault) {
        for (const code of entry.kind === 'axis'
          ? [...entry.negative, ...entry.positive]
          : (entry.keys ?? []))
          prevent.add(code);
      }
      if (entry.kind === 'button' && entry.pointer === 'primary' && entry.preventDefault) {
        preventPointer = true;
      }
      if (entry.kind === 'button' && entry.pointer === 'secondary') {
        hasSecondaryPointer = true;
        if (entry.preventDefault) preventSecondaryPointer = true;
      }
      if (entry.kind === 'axis' && entry.gamepad) {
        const compiled: CompiledGamepadAxis = {
          key,
          axisIndex:
            entry.gamepad.axis !== undefined ? GAMEPAD_AXIS_INDICES[entry.gamepad.axis] : undefined,
          negativeButtonIndex:
            entry.gamepad.negativeButton !== undefined
              ? resolveGamepadButtonIndex(entry.gamepad.negativeButton)
              : undefined,
          positiveButtonIndex:
            entry.gamepad.positiveButton !== undefined
              ? resolveGamepadButtonIndex(entry.gamepad.positiveButton)
              : undefined,
          deadzone: entry.gamepad.deadzone ?? DEFAULT_GAMEPAD_DEADZONE,
        };
        nextGamepadAxes.push(compiled);
        nextAxisMap.set(key, compiled);
      } else if (entry.kind === 'button' && entry.gamepad !== undefined) {
        const compiled: CompiledGamepadButton = {
          key,
          buttonIndices: resolveGamepadButtonIndices(entry.gamepad),
        };
        nextGamepadButtons.push(compiled);
        nextButtonMap.set(key, compiled);
      }
    }

    if (changedKeys && changedKeys.length > 0) {
      for (const key of changedKeys) {
        const entry = entries[key];
        if (!entry) continue;
        if (entry.kind === 'axis') {
          if (!nextAxisMap.has(key)) {
            gatedAxisControls.delete(key);
            pendingAxisChanges.delete(key);
          } else {
            pendingAxisChanges.set(key, prevAxisMap.get(key));
          }
        } else {
          if (!nextButtonMap.has(key)) {
            gatedButtonIndices.delete(key);
            pendingButtonChanges.delete(key);
          } else {
            pendingButtonChanges.set(key, prevButtonMap.get(key));
          }
        }
      }
    }

    const hadGamepad = hasGamepadBinding;
    gamepadAxes = nextGamepadAxes;
    gamepadButtons = nextGamepadButtons;
    gamepadAxisMap = nextAxisMap;
    gamepadButtonMap = nextButtonMap;
    hasGamepadBinding = gamepadAxes.length > 0 || gamepadButtons.length > 0;

    if (hadGamepad && !hasGamepadBinding) {
      activeGamepadIndex = null;
      activeGamepadId = null;
      if (fixedSlot === undefined) activeGamepadSlot = null;
      pendingAxisChanges.clear();
      pendingButtonChanges.clear();
      gatedAxisControls.clear();
      gatedButtonIndices.clear();
      sampler.clearGamepad({ suppressRelease: true });
    }
  };

  compileBindings(sampler.getActiveEntries());

  const ensureGamepadManager = (): GamepadManager => {
    if (gamepadManager) return gamepadManager;
    const managerOptions: GamepadManagerOptions = {
      maxSlots: Math.max(4, (fixedSlot ?? 0) + 1),
      deadzone: 0,
      buttonThreshold: 0.5,
      target: view,
      getGamepads:
        options.getGamepads !== undefined
          ? options.getGamepads
          : () => {
              const nav = view.navigator;
              if (!nav || typeof nav.getGamepads !== 'function') return [];
              return nav.getGamepads();
            },
      ...(options.pov !== undefined ? { pov: options.pov } : {}),
      ...(options.povProfiles !== undefined ? { povProfiles: options.povProfiles } : {}),
      onDisconnect(info) {
        const matchesSlot =
          fixedSlot !== undefined ? info.slot === fixedSlot : activeGamepadSlot === info.slot;
        if (!matchesSlot && (activeGamepadIndex === null || info.index !== activeGamepadIndex)) {
          return;
        }
        activeGamepadIndex = null;
        activeGamepadId = null;
        if (fixedSlot === undefined) activeGamepadSlot = null;
        pendingAxisChanges.clear();
        pendingButtonChanges.clear();
        gatedAxisControls.clear();
        gatedButtonIndices.clear();
        sampler.clearGamepad({ requireNeutral: true });
      },
    };
    gamepadManager = new GamepadManager(managerOptions);
    ownsGamepadManager = true;
    gamepadManager.setActive(enabled);
    return gamepadManager;
  };

  const sceneActive = (): boolean => (options.isSceneActive ? options.isSceneActive() : true);
  const available = (): boolean =>
    !closed &&
    enabled &&
    (focusPolicy === 'manual' || focused) &&
    !composing &&
    document.visibilityState !== 'hidden' &&
    !viewport.disposed;
  const allowed = (): boolean => {
    if (!available()) return false;
    if (focusPolicy === 'manual') return true;
    if (focusPolicy === 'active-scene') {
      return sceneActive() && !editable(document.activeElement);
    }
    return !editable(document.activeElement);
  };
  const gamepadAllowed = (): boolean => {
    if (!hasGamepadBinding || !allowed()) return false;
    if (focusPolicy === 'manual' || focusPolicy === 'active-scene') return true;
    return document.activeElement === canvas;
  };
  const selectGamepadSlot = (slots: readonly GamepadSlotSnapshot[]): GamepadSlotSnapshot | null => {
    const isUsable = (candidate: GamepadSlotSnapshot | undefined): candidate is GamepadSlotSnapshot =>
      !!candidate &&
      candidate.connected &&
      (allowNonStandardGamepad || candidate.mapping === 'standard');

    if (fixedSlot !== undefined) {
      const target = slots[fixedSlot];
      return isUsable(target) ? target : null;
    }
    if (activeGamepadSlot !== null) {
      const current = slots[activeGamepadSlot];
      if (isUsable(current)) return current;
    }
    let best: GamepadSlotSnapshot | null = null;
    for (let i = 0; i < slots.length; i++) {
      const candidate = slots[i];
      if (!isUsable(candidate)) continue;
      if (activeGamepadIndex !== null && candidate.index === activeGamepadIndex) {
        return candidate;
      }
      if (best === null || candidate.index < best.index) {
        best = candidate;
      }
    }
    return best;
  };
  const applyGamepadRebindGates = (slot: GamepadSlotSnapshot): void => {
    if (pendingAxisChanges.size > 0) {
      for (const [key, prev] of pendingAxisChanges) {
        const next = gamepadAxisMap.get(key);
        if (!next) continue;
        const gate: GamepadAxisGate = gatedAxisControls.get(key) ?? {
          axis: false,
          negativeButton: false,
          positiveButton: false,
        };
        if (next.axisIndex !== undefined && next.axisIndex !== prev?.axisIndex) {
          const val = applyPerAxisDeadzone(slot.rawAxes[next.axisIndex] ?? 0, next.deadzone);
          if (val !== 0) gate.axis = true;
        }
        if (
          next.negativeButtonIndex !== undefined &&
          next.negativeButtonIndex !== prev?.negativeButtonIndex &&
          isSlotButtonDown(slot, next.negativeButtonIndex)
        ) {
          gate.negativeButton = true;
        }
        if (
          next.positiveButtonIndex !== undefined &&
          next.positiveButtonIndex !== prev?.positiveButtonIndex &&
          isSlotButtonDown(slot, next.positiveButtonIndex)
        ) {
          gate.positiveButton = true;
        }
        if (gate.axis || gate.negativeButton || gate.positiveButton) {
          gatedAxisControls.set(key, gate);
        } else {
          gatedAxisControls.delete(key);
        }
      }
      pendingAxisChanges.clear();
    }
    if (pendingButtonChanges.size > 0) {
      for (const [key, prev] of pendingButtonChanges) {
        const next = gamepadButtonMap.get(key);
        if (!next) continue;
        const prevSet = new Set(prev?.buttonIndices ?? []);
        const gated = new Set<number>();
        const existing = gatedButtonIndices.get(key);
        for (const index of next.buttonIndices) {
          const down = isSlotButtonDown(slot, index);
          if (down && (existing?.has(index) || !prevSet.has(index))) {
            gated.add(index);
          }
        }
        if (gated.size > 0) gatedButtonIndices.set(key, gated);
        else gatedButtonIndices.delete(key);
      }
      pendingButtonChanges.clear();
    }
  };
  const pollGamepad = (tick?: number): void => {
    if (!hasGamepadBinding || closed) return;
    if (!gamepadAllowed()) {
      if (activeGamepadIndex !== null) {
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
      }
      return;
    }
    const manager = ensureGamepadManager();
    const slot = selectGamepadSlot(manager.poll(tick));
    if (!slot) {
      if (activeGamepadIndex !== null) {
        activeGamepadIndex = null;
        activeGamepadId = null;
        if (fixedSlot === undefined) activeGamepadSlot = null;
        pendingAxisChanges.clear();
        pendingButtonChanges.clear();
        gatedAxisControls.clear();
        gatedButtonIndices.clear();
        sampler.clearGamepad({ requireNeutral: true });
      }
      return;
    }
    const newlyAcquired = activeGamepadIndex !== slot.index || activeGamepadId !== slot.id;
    activeGamepadSlot = slot.slot;
    activeGamepadIndex = slot.index;
    activeGamepadId = slot.id;

    applyGamepadRebindGates(slot);

    const nextAxes: Record<string, number> = Object.create(null);
    for (const binding of gamepadAxes) {
      const gate = gatedAxisControls.get(binding.key);
      let value = 0;
      if (binding.axisIndex !== undefined) {
        const axisValue = applyPerAxisDeadzone(slot.rawAxes[binding.axisIndex] ?? 0, binding.deadzone);
        if (gate?.axis) {
          if (axisValue === 0) gate.axis = false;
        } else {
          value += axisValue;
        }
      }
      if (binding.positiveButtonIndex !== undefined) {
        const posDown = isSlotButtonDown(slot, binding.positiveButtonIndex);
        if (gate?.positiveButton) {
          if (!posDown) gate.positiveButton = false;
        } else if (posDown) {
          value += 1;
        }
      }
      if (binding.negativeButtonIndex !== undefined) {
        const negDown = isSlotButtonDown(slot, binding.negativeButtonIndex);
        if (gate?.negativeButton) {
          if (!negDown) gate.negativeButton = false;
        } else if (negDown) {
          value -= 1;
        }
      }
      if (gate && !gate.axis && !gate.negativeButton && !gate.positiveButton) {
        gatedAxisControls.delete(binding.key);
      }
      nextAxes[binding.key] = Math.max(-1, Math.min(1, value));
    }

    const nextButtons: Record<string, boolean> = Object.create(null);
    for (const binding of gamepadButtons) {
      const gated = gatedButtonIndices.get(binding.key);
      let pressed = false;
      for (const index of binding.buttonIndices) {
        const down = isSlotButtonDown(slot, index);
        if (gated?.has(index)) {
          if (!down) gated.delete(index);
          continue;
        }
        if (down) {
          pressed = true;
        }
      }
      if (gated && gated.size === 0) gatedButtonIndices.delete(binding.key);
      nextButtons[binding.key] = pressed;
    }

    sampler.setGamepad(
      { axes: nextAxes, buttons: nextButtons },
      newlyAcquired ? { requireNeutral: true } : undefined,
    );
  };
  const releaseSecondaryCapture = (): void => {
    if (secondaryPointerId === undefined) return;
    const id = secondaryPointerId;
    const captured = secondaryCaptured;
    secondaryPointerId = undefined;
    secondaryCaptured = false;
    if (captured && typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(id)) {
      try {
        canvas.releasePointerCapture(id);
      } catch {
        // Ignore capture release errors during cancellation or disposal
      }
    }
  };
  const keyboardAllowed = (event: KeyboardEvent): boolean => {
    if (!allowed() || event.isComposing || event.keyCode === 229) return false;
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    if (focusPolicy === 'manual') return true;
    const path = event.composedPath();
    if (path.some(interactive)) return false;
    if (focusPolicy === 'active-scene') return true;
    if (focusPolicy === 'canvas') {
      return document.activeElement === canvas && path.includes(canvas);
    }
    return path.some(
      (target) => target === host || (!!element(target) && host.contains(element(target))),
    );
  };
  const bind = (): void => {
    if (closed || !enabled) return;
    const binding = (pointer = new Scope());
    bindPointer(
      canvas,
      {
        accept(event) {
          if (!available() || event.composedPath().some(interactive)) return false;
          if (!viewport.toGamePoint(event).inside) return false;
          if (focusPolicy !== 'manual') canvas.focus({ preventScroll: true });
          return allowed();
        },
        down(event) {
          if (preventPointer) event.preventDefault();
          sampler.setPointer(viewport.toGamePoint(event), true);
        },
        move(event) {
          if (preventPointer) event.preventDefault();
          sampler.setPointer(viewport.toGamePoint(event), true);
        },
        up(event) {
          if (preventPointer) event.preventDefault();
          sampler.setPointer(viewport.toGamePoint(event), false);
        },
        cancel() {
          clear();
        },
      },
      binding,
    );
  };
  const clear = (): void => {
    if (clearing) return;
    clearing = true;
    lastSampledTick = undefined;
    lastSampledSnapshot = null;
    pendingAxisChanges.clear();
    pendingButtonChanges.clear();
    gatedAxisControls.clear();
    gatedButtonIndices.clear();
    const previous = pointer;
    pointer = undefined;
    releaseSecondaryCapture();
    // Clear state even if capture release fails; keep the adapter recoverable.
    try {
      previous?.dispose();
    } finally {
      sampler.clear();
      if (hasGamepadBinding) sampler.requireGamepadNeutral();
      clearing = false;
      if (!pointer) bind();
    }
  };
  const sampleTick = (tick?: number): ActionSnapshot<A> => {
    if (closed) throw new ActionError('<actions>', 'read', new Error('Actions are disposed'));
    if (tick !== undefined) {
      if (typeof tick !== 'number' || !Number.isFinite(tick)) {
        throw new ActionError('<actions>', 'sample', new Error('Tick must be a finite number'));
      }
      if (lastSampledTick === tick && lastSampledSnapshot !== null) {
        return lastSampledSnapshot;
      }
    }
    if (!allowed()) {
      clear();
      const changed = sampler.flushPendingBindings();
      if (changed.length > 0) {
        compileBindings(sampler.getActiveEntries());
        if (hasGamepadBinding) {
          ensureGamepadManager();
          sampler.requireGamepadNeutral();
        }
      }
    } else {
      const changed = sampler.flushPendingBindings();
      if (changed.length > 0) {
        compileBindings(sampler.getActiveEntries(), changed);
      }
      if (hasGamepadBinding) pollGamepad(tick);
    }
    const value = sampler.sample(tick);
    lastSampledTick = tick;
    lastSampledSnapshot = value;
    return value;
  };
  const dispose = (): void => {
    if (closed) return;
    closed = true;
    activeGamepadIndex = null;
    activeGamepadId = null;
    if (fixedSlot === undefined) activeGamepadSlot = null;
    lastSampledTick = undefined;
    lastSampledSnapshot = null;
    const errors: unknown[] = [];
    for (const cleanup of [
      () => releaseSecondaryCapture(),
      () => pointer?.dispose(),
      () => events.dispose(),
      () => {
        if (ownsGamepadManager) gamepadManager?.dispose();
      },
      () => sampler.dispose(),
    ]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    pointer = undefined;
    gamepadManager = null;
    if (adopted) {
      owners.delete(canvas);
      if (oldTab === null && canvas.getAttribute('tabindex') === '0')
        canvas.removeAttribute('tabindex');
      if (
        canvas.style.getPropertyValue('touch-action') === 'none' &&
        canvas.style.getPropertyPriority('touch-action') === ''
      ) {
        if (oldTouch) canvas.style.setProperty('touch-action', oldTouch, oldTouchPriority);
        else canvas.style.removeProperty('touch-action');
      }
    }
    if (errors.length) throw new ActionError('<actions>', 'dispose', new AggregateError(errors));
  };
  scope.own(dispose);
  if (closed) throw new ActionError('<actions>', 'create', new Error('Scope is disposed'));
  owners.add(canvas);
  adopted = true;
  const on = (target: EventTarget, type: string, callback: EventListener): void => {
    target.addEventListener(type, callback);
    events.own(() => target.removeEventListener(type, callback));
  };
  try {
    if (oldTab === null) canvas.setAttribute('tabindex', '0');
    canvas.style.setProperty('touch-action', 'none');
    if (hasGamepadBinding && !gamepadManager) ensureGamepadManager();

    on(view, 'keydown', (event) => {
      const key = event as KeyboardEvent;
      if (key.isComposing || key.keyCode === 229 || key.ctrlKey || key.metaKey || key.altKey) {
        clear();
        return;
      }
      if (!keyboardAllowed(key)) return;
      // An OS repeat after a clear must not recreate a held key.
      if (key.repeat) {
        if (prevent.has(key.code)) key.preventDefault();
        return;
      }
      sampler.setKey(key.code, true);
      if (prevent.has(key.code)) key.preventDefault();
    });
    on(view, 'keyup', (event) => sampler.setKey((event as KeyboardEvent).code, false));
    on(view, 'blur', () => {
      composing = false;
      if (focusPolicy === 'manual') return;
      focused = false;
      clear();
    });
    on(view, 'focus', () => {
      focused = true;
    });
    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') clear();
    });
    on(document, 'focusin', (event) => {
      if (focusPolicy === 'manual') return;
      if (event.composedPath().some(editable)) {
        clear();
        return;
      }
      if (focusPolicy === 'active-scene') return;
      if (focusPolicy === 'canvas') {
        if (event.target !== canvas) clear();
        return;
      }
      if (!host.contains(element(event.target))) clear();
      else if (hasGamepadBinding && document.activeElement !== canvas)
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
    });
    on(document, 'focusout', (event) => {
      if (focusPolicy === 'manual') return;
      const next = (event as FocusEvent).relatedTarget;
      if (editable(next)) {
        clear();
        return;
      }
      if (focusPolicy === 'active-scene') return;
      if (focusPolicy === 'canvas') {
        if (event.target === canvas && next !== canvas) clear();
        return;
      }
      if (!host.contains(element(next))) clear();
      else if (hasGamepadBinding && event.target === canvas && next !== canvas)
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
    });
    on(document, 'compositionstart', () => {
      composing = true;
      clear();
    });
    on(document, 'compositionend', () => {
      composing = false;
    });
    on(canvas, 'pointermove', (event) => {
      const move = event as PointerEvent;
      if (!move.isPrimary || move.buttons !== 0 || !available()) return;
      const point = viewport.toGamePoint(move);
      if (point.inside) sampler.setHover(point);
    });
    // 常驻注册右键监听并按当前绑定动态判定，保证运行期改键新增 secondary pointer 即刻生效
    on(canvas, 'pointerdown', (event) => {
      if (!hasSecondaryPointer) return;
      const down = event as PointerEvent;
      if (!down.isPrimary || down.button !== 2 || secondaryPointerId !== undefined) return;
      if (!available() || down.composedPath().some(interactive)) return;
      const point = viewport.toGamePoint(down);
      if (!point.inside) return;
      if (focusPolicy !== 'manual') canvas.focus({ preventScroll: true });
      if (!allowed()) return;
      if (preventSecondaryPointer) down.preventDefault();
      secondaryPointerId = down.pointerId;
      if (
        typeof canvas.setPointerCapture === 'function' &&
        (typeof canvas.hasPointerCapture !== 'function' ||
          !canvas.hasPointerCapture(down.pointerId))
      ) {
        try {
          canvas.setPointerCapture(down.pointerId);
          secondaryCaptured = true;
        } catch {
          secondaryCaptured = false;
        }
      }
      sampler.setSecondaryPointer(point, true);
    });
    on(canvas, 'pointermove', (event) => {
      if (secondaryPointerId === undefined) return;
      const move = event as PointerEvent;
      if (move.pointerId !== secondaryPointerId) return;
      if (!available()) return;
      if (preventSecondaryPointer) move.preventDefault();
      sampler.setSecondaryPointer(viewport.toGamePoint(move), true);
    });
    const handleSecondaryUp = (event: Event): void => {
      if (secondaryPointerId === undefined) return;
      const up = event as PointerEvent;
      if (up.pointerId !== secondaryPointerId || up.button !== 2) return;
      releaseSecondaryCapture();
      if (preventSecondaryPointer) up.preventDefault();
      sampler.setSecondaryPointer(viewport.toGamePoint(up), false);
    };
    const handleSecondaryCancel = (event: Event): void => {
      if (secondaryPointerId === undefined) return;
      const cancel = event as PointerEvent;
      if (cancel.pointerId !== secondaryPointerId) return;
      releaseSecondaryCapture();
      sampler.cancelSecondaryPointer();
    };
    on(canvas, 'pointerup', handleSecondaryUp);
    on(view, 'pointerup', handleSecondaryUp);
    on(canvas, 'pointercancel', handleSecondaryCancel);
    on(view, 'pointercancel', handleSecondaryCancel);
    on(canvas, 'lostpointercapture', handleSecondaryCancel);
    on(canvas, 'contextmenu', (event) => {
      if (preventSecondaryPointer && available()) event.preventDefault();
    });
    bind();
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new ActionError('<actions>', 'create', new AggregateError([error, cleanup]));
    }
    throw new ActionError('<actions>', 'create', error);
  }
  return Object.freeze({
    get disposed() {
      return closed;
    },
    get focusPolicy() {
      return focusPolicy;
    },
    sample: sampleTick,
    read: sampleTick,
    snapshot() {
      if (closed) throw new ActionError('<actions>', 'snapshot', new Error('Actions are disposed'));
      return lastSampledSnapshot ?? sampler.snapshot();
    },
    setVirtual<K extends keyof A & string>(
      key: K,
      value: A[K] extends AxisAction ? number : boolean,
      source?: string,
    ) {
      if (closed) throw new ActionError(String(key), 'virtual', new Error('Actions are disposed'));
      if (allowed()) sampler.setVirtual(key, value, source);
    },
    rebind(action: keyof A & string, binding: ActionBindingOverride) {
      if (closed)
        throw new ActionError(String(action), 'rebind', new Error('Actions are disposed'));
      sampler.rebind(action, binding);
    },
    applyProfile(profile: BindingProfile) {
      if (closed) throw new ActionError('<actions>', 'profile', new Error('Actions are disposed'));
      sampler.applyProfile(profile);
    },
    exportProfile() {
      if (closed) throw new ActionError('<actions>', 'profile', new Error('Actions are disposed'));
      return sampler.exportProfile();
    },
    resetBindings() {
      if (closed)
        throw new ActionError('<actions>', 'resetBindings', new Error('Actions are disposed'));
      sampler.resetBindings();
    },
    clear,
    setActive(active: boolean) {
      if (closed) return;
      enabled = active;
      lastSampledTick = undefined;
      lastSampledSnapshot = null;
      sampler.setActive(active);
      if (ownsGamepadManager) gamepadManager?.setActive(active);
      if (!active) clear();
      else if (!pointer) bind();
    },
    dispose,
  });
}
