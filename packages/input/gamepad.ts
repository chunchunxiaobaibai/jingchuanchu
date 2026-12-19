import type { Scope } from '@xiaobaibaifqy/jingchuanchu-core';

export const StandardGamepadButton = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  Select: 8,
  Start: 9,
  L3: 10,
  R3: 11,
  DpadUp: 12,
  DpadDown: 13,
  DpadLeft: 14,
  DpadRight: 15,
} as const;

export type StandardGamepadButtonCode =
  (typeof StandardGamepadButton)[keyof typeof StandardGamepadButton];

export interface GamepadAxisState {
  readonly x: number;
  readonly y: number;
  readonly magnitude: number;
}

export interface GamepadButtonState {
  readonly down: boolean;
  readonly pressed: boolean;
  readonly released: boolean;
  readonly value: number;
}

export interface GamepadSnapshot {
  readonly connected: boolean;
  readonly id: string;
  readonly index: number;
  readonly leftStick: GamepadAxisState;
  readonly rightStick: GamepadAxisState;
  readonly buttons: readonly GamepadButtonState[];
}

export interface GamepadInputOptions {
  readonly deadzone?: number;
  readonly buttonThreshold?: number;
  readonly target?: EventTarget;
  readonly getGamepads?: () => readonly (Gamepad | null)[] | null;
  readonly onConnect?: (info: { index: number; id: string }) => void;
  readonly onDisconnect?: (info: { index: number; id: string }) => void;
}

const STANDARD_BUTTON_COUNT = 16;
const ZERO_AXIS: GamepadAxisState = Object.freeze({ x: 0, y: 0, magnitude: 0 });
const NEUTRAL_BUTTON: GamepadButtonState = Object.freeze({
  down: false,
  pressed: false,
  released: false,
  value: 0,
});

function createNeutralButtons(count = STANDARD_BUTTON_COUNT): readonly GamepadButtonState[] {
  const buttons: GamepadButtonState[] = [];
  for (let i = 0; i < count; i++) buttons.push(NEUTRAL_BUTTON);
  return buttons;
}

function defaultGetGamepads(): readonly (Gamepad | null)[] {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return [];
  }
  try {
    return navigator.getGamepads() ?? [];
  } catch {
    return [];
  }
}

function resolveDefaultTarget(): EventTarget | undefined {
  if (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as unknown as EventTarget).addEventListener === 'function'
  ) {
    return globalThis as unknown as EventTarget;
  }
  return undefined;
}

function applyRadialDeadzone(rawX: number, rawY: number, deadzone: number): GamepadAxisState {
  const x = Number.isFinite(rawX) ? rawX : 0;
  const y = Number.isFinite(rawY) ? rawY : 0;
  const rawMag = Math.hypot(x, y);
  if (rawMag === 0 || rawMag <= deadzone) {
    return ZERO_AXIS;
  }
  const clampedMag = Math.min(1, rawMag);
  const scaledMag = Math.min(1, (clampedMag - deadzone) / (1 - deadzone));
  const nx = x / rawMag;
  const ny = y / rawMag;
  return {
    x: nx * scaledMag,
    y: ny * scaledMag,
    magnitude: scaledMag,
  };
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function isConnectedGamepad(pad: Gamepad | null | undefined): pad is Gamepad {
  return pad != null && pad.connected !== false;
}

export class GamepadInput {
  private readonly deadzone: number;
  private readonly buttonThreshold: number;
  private readonly target: EventTarget | undefined;
  private readonly getGamepads: () => readonly (Gamepad | null)[] | null;
  private readonly onConnectCallback: ((info: { index: number; id: string }) => void) | undefined;
  private readonly onDisconnectCallback:
    | ((info: { index: number; id: string }) => void)
    | undefined;

  private activeIndex: number | null = null;
  private activeId = '';
  private prevDown: boolean[] = [];
  private active = true;
  private suppressEdgesOnNextPoll = false;
  private disposed = false;

  private readonly handleConnected: EventListener = (event) => {
    if (this.disposed) return;
    const pad = (event as GamepadEvent).gamepad;
    if (!pad) return;
    if (this.activeIndex === null) {
      this.activeIndex = pad.index;
      this.activeId = pad.id ?? '';
      this.prevDown = [];
    }
    this.onConnectCallback?.({ index: pad.index, id: pad.id ?? '' });
  };

  private readonly handleDisconnected: EventListener = (event) => {
    if (this.disposed) return;
    const pad = (event as GamepadEvent).gamepad;
    if (!pad) return;
    if (this.activeIndex === pad.index) {
      this.activeIndex = null;
      this.activeId = '';
      this.prevDown = [];
    }
    this.onDisconnectCallback?.({ index: pad.index, id: pad.id ?? '' });
  };

  constructor(options: GamepadInputOptions = {}) {
    const rawDeadzone = options.deadzone ?? 0.15;
    this.deadzone = Number.isFinite(rawDeadzone) ? Math.min(0.99, Math.max(0, rawDeadzone)) : 0.15;
    const rawThreshold = options.buttonThreshold ?? 0.5;
    this.buttonThreshold = Number.isFinite(rawThreshold) ? clampUnit(rawThreshold) : 0.5;
    this.target = options.target ?? resolveDefaultTarget();
    this.getGamepads = options.getGamepads ?? defaultGetGamepads;
    this.onConnectCallback = options.onConnect;
    this.onDisconnectCallback = options.onDisconnect;

    this.target?.addEventListener('gamepadconnected', this.handleConnected);
    this.target?.addEventListener('gamepaddisconnected', this.handleDisconnected);
  }

  setActive(active: boolean): void {
    if (this.disposed || this.active === active) return;
    this.active = active;
    if (!active) {
      this.prevDown = [];
      this.suppressEdgesOnNextPoll = false;
    } else {
      // 恢复激活后的首次轮询同步当前按键状态，避免按住或松开产生幽灵边沿
      this.suppressEdgesOnNextPoll = true;
    }
  }

  poll(): GamepadSnapshot {
    if (this.disposed) {
      return {
        connected: false,
        id: '',
        index: -1,
        leftStick: ZERO_AXIS,
        rightStick: ZERO_AXIS,
        buttons: createNeutralButtons(),
      };
    }

    const pad = this.resolveActivePad();
    if (!pad) {
      this.prevDown = [];
      this.suppressEdgesOnNextPoll = false;
      return {
        connected: false,
        id: '',
        index: -1,
        leftStick: ZERO_AXIS,
        rightStick: ZERO_AXIS,
        buttons: createNeutralButtons(),
      };
    }

    const buttonCount = Math.max(STANDARD_BUTTON_COUNT, pad.buttons?.length ?? 0);
    if (!this.active) {
      this.prevDown = [];
      return {
        connected: true,
        id: pad.id ?? this.activeId,
        index: pad.index,
        leftStick: ZERO_AXIS,
        rightStick: ZERO_AXIS,
        buttons: createNeutralButtons(buttonCount),
      };
    }

    const axes = pad.axes ?? [];
    const leftStick = applyRadialDeadzone(axes[0] ?? 0, axes[1] ?? 0, this.deadzone);
    const rightStick = applyRadialDeadzone(axes[2] ?? 0, axes[3] ?? 0, this.deadzone);

    const buttons: GamepadButtonState[] = [];
    const nextDown: boolean[] = [];
    for (let i = 0; i < buttonCount; i++) {
      const rawButton = pad.buttons?.[i];
      const value = rawButton
        ? clampUnit(
            typeof rawButton.value === 'number' ? rawButton.value : rawButton.pressed ? 1 : 0,
          )
        : 0;
      const down = Boolean(rawButton && (rawButton.pressed || value >= this.buttonThreshold));
      const wasDown = this.suppressEdgesOnNextPoll ? down : (this.prevDown[i] ?? false);
      const pressed = down && !wasDown;
      const released = !down && wasDown;
      nextDown.push(down);
      buttons.push({ down, pressed, released, value });
    }

    this.prevDown = nextDown;
    this.suppressEdgesOnNextPoll = false;

    return {
      connected: true,
      id: pad.id ?? this.activeId,
      index: pad.index,
      leftStick,
      rightStick,
      buttons,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.target?.removeEventListener('gamepadconnected', this.handleConnected);
    this.target?.removeEventListener('gamepaddisconnected', this.handleDisconnected);
    this.activeIndex = null;
    this.activeId = '';
    this.prevDown = [];
    this.suppressEdgesOnNextPoll = false;
  }

  private resolveActivePad(): Gamepad | null {
    let rawList: readonly (Gamepad | null)[] | null;
    try {
      rawList = this.getGamepads();
    } catch {
      this.activeIndex = null;
      this.activeId = '';
      this.prevDown = [];
      return null;
    }
    if (!rawList || rawList.length === 0) {
      this.activeIndex = null;
      this.activeId = '';
      return null;
    }

    if (this.activeIndex !== null) {
      for (let i = 0; i < rawList.length; i++) {
        const candidate = rawList[i];
        if (isConnectedGamepad(candidate) && candidate.index === this.activeIndex) {
          this.activeId = candidate.id ?? this.activeId;
          return candidate;
        }
      }
      this.activeIndex = null;
      this.activeId = '';
      this.prevDown = [];
    }

    let fallback: Gamepad | null = null;
    for (let i = 0; i < rawList.length; i++) {
      const candidate = rawList[i];
      if (!isConnectedGamepad(candidate)) continue;
      if (candidate.mapping === 'standard') {
        this.activeIndex = candidate.index;
        this.activeId = candidate.id ?? '';
        return candidate;
      }
      if (!fallback) fallback = candidate;
    }

    if (fallback) {
      this.activeIndex = fallback.index;
      this.activeId = fallback.id ?? '';
    }
    return fallback;
  }
}

export function createGamepadInput(
  options?: GamepadInputOptions,
  scope?: Scope,
): GamepadInput {
  const input = new GamepadInput(options);
  scope?.own(() => input.dispose());
  return input;
}
