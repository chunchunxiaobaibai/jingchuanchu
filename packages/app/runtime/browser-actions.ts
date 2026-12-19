import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { bindPointer } from '@xiaobaibaifqy/jingchuanchu-input';
import {
  ActionError,
  ActionSampler,
  applyPerAxisDeadzone,
  DEFAULT_GAMEPAD_DEADZONE,
  GAMEPAD_AXIS_INDICES,
  resolveGamepadButtonIndex,
  resolveGamepadButtonIndices,
  type ActionDefinitions,
  type ActionEntries,
  type ActionSnapshot,
  type AxisAction,
} from './input-actions.js';
import type { Viewport } from './viewport.js';

export interface Actions<A extends ActionEntries> {
  readonly disposed: boolean;
  read(): ActionSnapshot<A>;
  setVirtual<K extends keyof A & string>(
    key: K,
    value: A[K] extends AxisAction ? number : boolean,
    source?: string,
  ): void;
  clear(): void;
  setActive(active: boolean): void;
  dispose(): void;
}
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
function isGamepadButtonPressed(pad: Gamepad, index: number): boolean {
  const button = pad.buttons?.[index];
  if (!button) return false;
  const value =
    typeof button.value === 'number' && Number.isFinite(button.value)
      ? button.value
      : button.pressed
        ? 1
        : 0;
  return Boolean(button.pressed || value >= 0.5);
}

/** Scope-owned DOM adapter. The game loop decides when to consume each snapshot. */
export function createActions<A extends ActionEntries>(options: {
  definition: ActionDefinitions<A>;
  canvas: HTMLCanvasElement;
  viewport: Viewport;
  scope: Scope;
  host?: HTMLElement;
  getGamepads?: () => readonly (Gamepad | null)[] | null;
}): Actions<A> {
  const { canvas, viewport, scope, definition } = options;
  const host = options.host ?? canvas.parentElement ?? canvas;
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
  const sampler = new ActionSampler(definition);
  const events = new Scope();
  let pointer: Scope | undefined,
    secondaryPointerId: number | undefined,
    secondaryCaptured = false,
    activeGamepadIndex: number | null = null,
    activeGamepadId: string | null = null,
    enabled = true,
    closed = false,
    composing = false,
    focused = true,
    adopted = false,
    clearing = false;
  const oldTab = canvas.getAttribute('tabindex');
  const oldTouch = canvas.style.getPropertyValue('touch-action');
  const oldTouchPriority = canvas.style.getPropertyPriority('touch-action');
  const prevent = new Set<string>();
  const gamepadAxes: CompiledGamepadAxis[] = [];
  const gamepadButtons: CompiledGamepadButton[] = [];
  const preventPointer = Object.values(definition.entries).some(
    (entry) => entry.kind === 'button' && entry.pointer === 'primary' && entry.preventDefault,
  );
  const hasSecondaryPointer = Object.values(definition.entries).some(
    (entry) => entry.kind === 'button' && entry.pointer === 'secondary',
  );
  const preventSecondaryPointer = Object.values(definition.entries).some(
    (entry) => entry.kind === 'button' && entry.pointer === 'secondary' && entry.preventDefault,
  );
  for (const [key, entry] of Object.entries(definition.entries as ActionEntries)) {
    if (entry.preventDefault) {
      for (const code of entry.kind === 'axis'
        ? [...entry.negative, ...entry.positive]
        : (entry.keys ?? []))
        prevent.add(code);
    }
    if (entry.kind === 'axis' && entry.gamepad) {
      gamepadAxes.push({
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
      });
    } else if (entry.kind === 'button' && entry.gamepad !== undefined) {
      gamepadButtons.push({
        key,
        buttonIndices: resolveGamepadButtonIndices(entry.gamepad),
      });
    }
  }
  const hasGamepadBinding = gamepadAxes.length > 0 || gamepadButtons.length > 0;
  const available = (): boolean =>
    !closed &&
    enabled &&
    focused &&
    !composing &&
    document.visibilityState !== 'hidden' &&
    !viewport.disposed;
  const allowed = (): boolean => available() && !editable(document.activeElement);
  const gamepadAllowed = (): boolean =>
    hasGamepadBinding && allowed() && document.activeElement === canvas;
  const readGamepads = (): readonly (Gamepad | null)[] | null => {
    try {
      if (options.getGamepads) return options.getGamepads();
      const nav = view.navigator;
      if (!nav || typeof nav.getGamepads !== 'function') return [];
      return nav.getGamepads();
    } catch {
      return null;
    }
  };
  const selectStandardGamepad = (): Gamepad | null => {
    const list = readGamepads();
    if (!list || list.length === 0) return null;
    let best: Gamepad | null = null;
    for (let i = 0; i < list.length; i++) {
      const candidate = list[i];
      if (
        !candidate ||
        candidate.connected !== true ||
        candidate.mapping !== 'standard' ||
        typeof candidate.index !== 'number' ||
        !Number.isInteger(candidate.index) ||
        candidate.index < 0
      ) {
        continue;
      }
      if (activeGamepadIndex !== null && candidate.index === activeGamepadIndex) {
        return candidate;
      }
      if (best === null || candidate.index < best.index) {
        best = candidate;
      }
    }
    return best;
  };
  const pollGamepad = (): void => {
    if (!hasGamepadBinding || closed) return;
    if (!gamepadAllowed()) {
      if (activeGamepadIndex !== null) {
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
      }
      return;
    }
    const pad = selectStandardGamepad();
    if (!pad) {
      if (activeGamepadIndex !== null) {
        activeGamepadIndex = null;
        activeGamepadId = null;
        sampler.clearGamepad({ requireNeutral: true });
      }
      return;
    }
    const padId = pad.id ?? '';
    const newlyAcquired = activeGamepadIndex !== pad.index || activeGamepadId !== padId;
    activeGamepadIndex = pad.index;
    activeGamepadId = padId;
    const nextAxes: Record<string, number> = Object.create(null);
    for (const binding of gamepadAxes) {
      let value = 0;
      if (binding.axisIndex !== undefined) {
        value += applyPerAxisDeadzone(pad.axes?.[binding.axisIndex] ?? 0, binding.deadzone);
      }
      if (
        binding.positiveButtonIndex !== undefined &&
        isGamepadButtonPressed(pad, binding.positiveButtonIndex)
      ) {
        value += 1;
      }
      if (
        binding.negativeButtonIndex !== undefined &&
        isGamepadButtonPressed(pad, binding.negativeButtonIndex)
      ) {
        value -= 1;
      }
      nextAxes[binding.key] = Math.max(-1, Math.min(1, value));
    }
    const nextButtons: Record<string, boolean> = Object.create(null);
    for (const binding of gamepadButtons) {
      let pressed = false;
      for (const index of binding.buttonIndices) {
        if (isGamepadButtonPressed(pad, index)) {
          pressed = true;
          break;
        }
      }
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
  const keyboardAllowed = (event: KeyboardEvent): boolean =>
    allowed() &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event
      .composedPath()
      .some((target) => target === host || (!!element(target) && host.contains(element(target)))) &&
    !event.composedPath().some(interactive);
  const bind = (): void => {
    if (closed || !enabled) return;
    const binding = (pointer = new Scope());
    bindPointer(
      canvas,
      {
        accept(event) {
          if (!available() || event.composedPath().some(interactive)) return false;
          if (!viewport.toGamePoint(event).inside) return false;
          canvas.focus({ preventScroll: true });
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
  const dispose = (): void => {
    if (closed) return;
    closed = true;
    activeGamepadIndex = null;
    activeGamepadId = null;
    const errors: unknown[] = [];
    for (const cleanup of [
      () => releaseSecondaryCapture(),
      () => pointer?.dispose(),
      () => events.dispose(),
      () => sampler.dispose(),
    ]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    pointer = undefined;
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
      focused = false;
      composing = false;
      clear();
    });
    on(view, 'focus', () => {
      focused = true;
    });
    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') clear();
    });
    on(document, 'focusin', (event) => {
      if (!host.contains(element(event.target)) || event.composedPath().some(editable)) clear();
      else if (hasGamepadBinding && document.activeElement !== canvas)
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
    });
    on(document, 'focusout', (event) => {
      const next = (event as FocusEvent).relatedTarget;
      if (!host.contains(element(next)) || editable(next)) clear();
      else if (hasGamepadBinding && event.target === canvas && next !== canvas)
        sampler.clearGamepad({ suppressRelease: true, requireNeutral: true });
    });
    if (hasGamepadBinding) {
      on(view, 'gamepaddisconnected', (event) => {
        const pad = (event as GamepadEvent).gamepad;
        if (activeGamepadIndex !== null && (!pad || pad.index === activeGamepadIndex)) {
          activeGamepadIndex = null;
          activeGamepadId = null;
          sampler.clearGamepad({ requireNeutral: true });
        }
      });
    }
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
    if (hasSecondaryPointer) {
      on(canvas, 'pointerdown', (event) => {
        const down = event as PointerEvent;
        if (!down.isPrimary || down.button !== 2 || secondaryPointerId !== undefined) return;
        if (!available() || down.composedPath().some(interactive)) return;
        const point = viewport.toGamePoint(down);
        if (!point.inside) return;
        canvas.focus({ preventScroll: true });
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
        const move = event as PointerEvent;
        if (secondaryPointerId === undefined || move.pointerId !== secondaryPointerId) return;
        if (!available()) return;
        if (preventSecondaryPointer) move.preventDefault();
        sampler.setSecondaryPointer(viewport.toGamePoint(move), true);
      });
      const handleSecondaryUp = (event: Event): void => {
        const up = event as PointerEvent;
        if (
          secondaryPointerId === undefined ||
          up.pointerId !== secondaryPointerId ||
          up.button !== 2
        )
          return;
        releaseSecondaryCapture();
        if (preventSecondaryPointer) up.preventDefault();
        sampler.setSecondaryPointer(viewport.toGamePoint(up), false);
      };
      const handleSecondaryCancel = (event: Event): void => {
        const cancel = event as PointerEvent;
        if (secondaryPointerId === undefined || cancel.pointerId !== secondaryPointerId) return;
        releaseSecondaryCapture();
        sampler.cancelSecondaryPointer();
      };
      on(canvas, 'pointerup', handleSecondaryUp);
      on(view, 'pointerup', handleSecondaryUp);
      on(canvas, 'pointercancel', handleSecondaryCancel);
      on(view, 'pointercancel', handleSecondaryCancel);
      on(canvas, 'lostpointercapture', handleSecondaryCancel);
      if (preventSecondaryPointer) {
        on(canvas, 'contextmenu', (event) => {
          if (available()) event.preventDefault();
        });
      }
    }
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
    read() {
      if (!closed) {
        if (!allowed()) clear();
        else if (hasGamepadBinding) pollGamepad();
      }
      return sampler.read();
    },
    setVirtual<K extends keyof A & string>(
      key: K,
      value: A[K] extends AxisAction ? number : boolean,
      source?: string,
    ) {
      if (closed) throw new ActionError(String(key), 'virtual', new Error('Actions are disposed'));
      if (allowed()) sampler.setVirtual(key, value, source);
    },
    clear,
    setActive(active: boolean) {
      if (closed) return;
      enabled = active;
      sampler.setActive(active);
      if (!active) clear();
      else if (!pointer) bind();
    },
    dispose,
  });
}
