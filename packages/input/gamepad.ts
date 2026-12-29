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

export interface GamepadPovDirections {
  readonly up: boolean;
  readonly down: boolean;
  readonly left: boolean;
  readonly right: boolean;
}

export interface GamepadPovState extends GamepadPovDirections {
  readonly active: boolean;
  readonly axisIndex: number;
  readonly value: number | null;
}

export type GamepadPovDecoder = (
  value: number,
  pad: Gamepad,
) => Partial<GamepadPovDirections> | null | undefined;

export interface GamepadPovProfile {
  readonly id?: string;
  /**
   * 非标设备匹配规则；省略时匹配任意 `mapping !== 'standard'` 设备。
   * 对 `mapping === 'standard'` 标准手柄永不生效。
   */
  readonly match?: string | RegExp | ((pad: Gamepad) => boolean);
  /** POV 苦力帽所在轴索引，默认 9。 */
  readonly axisIndex?: number;
  /** 8 向离散值匹配容差，默认 0.1。 */
  readonly tolerance?: number;
  /** 是否将解码后的苦力帽方向合并到标准方向键按钮（DpadUp..DpadRight），默认 true。 */
  readonly mapToDpad?: boolean;
  /** 自定义方向解码函数；省略时采用标准 DirectInput 8 向苦力帽解码。 */
  readonly decode?: GamepadPovDecoder;
}

export interface GamepadSlotSnapshot extends GamepadSnapshot {
  readonly slot: number;
  readonly mapping: GamepadMappingType | '';
  readonly timestamp: number;
  readonly rawAxes: readonly number[];
  readonly rawLeftStick: GamepadAxisState;
  readonly rawRightStick: GamepadAxisState;
  readonly pov: GamepadPovState;
}

export interface GamepadSlotEventInfo {
  readonly slot: number;
  readonly index: number;
  readonly id: string;
  readonly mapping: GamepadMappingType | '';
}

export interface GamepadManagerOptions {
  readonly maxSlots?: number;
  readonly deadzone?: number;
  readonly buttonThreshold?: number;
  readonly target?: EventTarget | null;
  readonly getGamepads?: () => readonly (Gamepad | null)[] | null;
  readonly pov?: boolean | GamepadPovProfile;
  readonly povProfiles?: readonly GamepadPovProfile[];
  readonly onConnect?: (info: GamepadSlotEventInfo) => void;
  readonly onDisconnect?: (info: GamepadSlotEventInfo) => void;
}

export interface GamepadInputOptions {
  readonly deadzone?: number;
  readonly buttonThreshold?: number;
  readonly target?: EventTarget;
  readonly getGamepads?: () => readonly (Gamepad | null)[] | null;
  readonly onConnect?: (info: { index: number; id: string }) => void;
  readonly onDisconnect?: (info: { index: number; id: string }) => void;
}

const DEFAULT_MAX_SLOTS = 4;
const DEFAULT_POV_AXIS_INDEX = 9;
const DEFAULT_POV_TOLERANCE = 0.1;
const STANDARD_BUTTON_COUNT = 16;

const EMPTY_AXES: readonly number[] = Object.freeze([]);
const ZERO_AXIS: GamepadAxisState = Object.freeze({ x: 0, y: 0, magnitude: 0 });
const NEUTRAL_BUTTON: GamepadButtonState = Object.freeze({
  down: false,
  pressed: false,
  released: false,
  value: 0,
});
const NEUTRAL_BUTTONS: readonly GamepadButtonState[] = createNeutralButtons(STANDARD_BUTTON_COUNT);
const NEUTRAL_POV_DIRECTIONS: GamepadPovDirections = Object.freeze({
  up: false,
  down: false,
  left: false,
  right: false,
});
const NEUTRAL_POV: GamepadPovState = Object.freeze({
  active: false,
  axisIndex: -1,
  value: null,
  up: false,
  down: false,
  left: false,
  right: false,
});

// DirectInput 8 向苦力帽在 Chromium/Windows 下按 (2k/7 - 1) 映射到 [-1, 1]，空闲居中为 >1（常见 3.2857）
const DIRECT_INPUT_POV_DIRECTIONS: ReadonlyArray<readonly [number, GamepadPovDirections]> = [
  [-1, { up: true, right: false, down: false, left: false }],
  [-5 / 7, { up: true, right: true, down: false, left: false }],
  [-3 / 7, { up: false, right: true, down: false, left: false }],
  [-1 / 7, { up: false, right: true, down: true, left: false }],
  [1 / 7, { up: false, right: false, down: true, left: false }],
  [3 / 7, { up: false, right: false, down: true, left: true }],
  [5 / 7, { up: false, right: false, down: false, left: true }],
  [1, { up: true, right: false, down: false, left: true }],
];

function createNeutralButtons(count = STANDARD_BUTTON_COUNT): readonly GamepadButtonState[] {
  const buttons: GamepadButtonState[] = [];
  for (let i = 0; i < count; i++) buttons.push(NEUTRAL_BUTTON);
  return Object.freeze(buttons);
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

function sanitizeAxis(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function createRawStick(rawX: number | undefined, rawY: number | undefined): GamepadAxisState {
  const x = sanitizeAxis(rawX);
  const y = sanitizeAxis(rawY);
  if (x === 0 && y === 0) return ZERO_AXIS;
  return Object.freeze({ x, y, magnitude: Math.hypot(x, y) });
}

function applyRadialDeadzone(rawX: number, rawY: number, deadzone: number): GamepadAxisState {
  const x = sanitizeAxis(rawX);
  const y = sanitizeAxis(rawY);
  const rawMag = Math.hypot(x, y);
  if (rawMag === 0 || rawMag <= deadzone) {
    return ZERO_AXIS;
  }
  const clampedMag = Math.min(1, rawMag);
  const scaledMag = Math.min(1, (clampedMag - deadzone) / (1 - deadzone));
  const nx = x / rawMag;
  const ny = y / rawMag;
  return Object.freeze({
    x: nx * scaledMag,
    y: ny * scaledMag,
    magnitude: scaledMag,
  });
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function isConnectedGamepad(pad: Gamepad | null | undefined): pad is Gamepad {
  return (
    pad != null &&
    pad.connected !== false &&
    typeof pad.index === 'number' &&
    Number.isInteger(pad.index) &&
    pad.index >= 0
  );
}

/**
 * 解码标准 DirectInput 8 向苦力帽轴值（`[-1, 1]` 离散方向，超出范围视作居中无方向）。
 */
export function decodeDirectInputPov(
  value: number,
  tolerance = DEFAULT_POV_TOLERANCE,
): GamepadPovDirections {
  if (!Number.isFinite(value)) return NEUTRAL_POV_DIRECTIONS;
  const eps = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : DEFAULT_POV_TOLERANCE;
  if (value < -1 - eps || value > 1 + eps) return NEUTRAL_POV_DIRECTIONS;
  for (let i = 0; i < DIRECT_INPUT_POV_DIRECTIONS.length; i++) {
    const [target, dirs] = DIRECT_INPUT_POV_DIRECTIONS[i]!;
    if (Math.abs(value - target) <= eps) {
      return dirs;
    }
  }
  return NEUTRAL_POV_DIRECTIONS;
}

function matchesPovProfile(pad: Gamepad, profile: GamepadPovProfile): boolean {
  if (profile.match === undefined) return true;
  if (typeof profile.match === 'string') {
    const id = pad.id ?? '';
    return profile.match.length === 0 ? id.length === 0 : id.includes(profile.match);
  }
  if (profile.match instanceof RegExp) {
    return profile.match.test(pad.id ?? '');
  }
  return Boolean(profile.match(pad));
}

function createDisconnectedSlotSnapshot(slot: number): GamepadSlotSnapshot {
  return Object.freeze({
    slot,
    connected: false,
    id: '',
    index: -1,
    mapping: '',
    timestamp: 0,
    rawAxes: EMPTY_AXES,
    rawLeftStick: ZERO_AXIS,
    rawRightStick: ZERO_AXIS,
    leftStick: ZERO_AXIS,
    rightStick: ZERO_AXIS,
    pov: NEUTRAL_POV,
    buttons: NEUTRAL_BUTTONS,
  });
}

function toLegacySnapshot(slotSnapshot: GamepadSlotSnapshot): GamepadSnapshot {
  return {
    connected: slotSnapshot.connected,
    id: slotSnapshot.id,
    index: slotSnapshot.index,
    leftStick: slotSnapshot.leftStick,
    rightStick: slotSnapshot.rightStick,
    buttons: slotSnapshot.buttons,
  };
}

interface SlotState {
  readonly slot: number;
  connected: boolean;
  boundIndex: number | null;
  boundId: string | null;
  boundMapping: GamepadMappingType | '';
  prevDown: boolean[];
  suppressEdgesOnNextPoll: boolean;
  snapshot: GamepadSlotSnapshot;
}

export class GamepadManager {
  readonly maxSlots: number;

  private readonly deadzone: number;
  private readonly buttonThreshold: number;
  private readonly target: EventTarget | undefined;
  private readonly getGamepads: () => readonly (Gamepad | null)[] | null;
  private readonly povProfiles: readonly GamepadPovProfile[];
  private readonly defaultPovProfile: GamepadPovProfile | undefined;
  private readonly onConnectCallback: ((info: GamepadSlotEventInfo) => void) | undefined;
  private readonly onDisconnectCallback: ((info: GamepadSlotEventInfo) => void) | undefined;

  private readonly slots: SlotState[] = [];
  private snapshots: readonly GamepadSlotSnapshot[];
  private activeState = true;
  private disposedState = false;
  private lastTick: number | undefined = undefined;
  private lastTickSnapshots: readonly GamepadSlotSnapshot[] | null = null;

  private readonly handleConnected: EventListener = (event) => {
    if (this.disposedState) return;
    const pad = (event as GamepadEvent).gamepad;
    if (!isConnectedGamepad(pad)) return;

    const padId = pad.id ?? '';
    const existing = this.slots.find(
      (s) => s.connected && s.boundIndex === pad.index && (s.boundId ?? '') === padId,
    );
    if (existing) return;

    const targetSlot = this.allocateSlotForPad(pad);
    if (!targetSlot) return;

    const mapping = pad.mapping ?? '';
    targetSlot.connected = true;
    targetSlot.boundIndex = pad.index;
    targetSlot.boundId = padId;
    targetSlot.boundMapping = mapping;
    targetSlot.prevDown = [];
    targetSlot.suppressEdgesOnNextPoll = false;
    targetSlot.snapshot = Object.freeze({
      slot: targetSlot.slot,
      connected: true,
      id: padId,
      index: pad.index,
      mapping,
      timestamp: typeof pad.timestamp === 'number' && Number.isFinite(pad.timestamp) ? pad.timestamp : 0,
      rawAxes: EMPTY_AXES,
      rawLeftStick: ZERO_AXIS,
      rawRightStick: ZERO_AXIS,
      leftStick: ZERO_AXIS,
      rightStick: ZERO_AXIS,
      pov: NEUTRAL_POV,
      buttons: NEUTRAL_BUTTONS,
    });
    this.snapshots = this.buildSnapshotsArray();
    this.onConnectCallback?.({
      slot: targetSlot.slot,
      index: pad.index,
      id: padId,
      mapping,
    });
  };

  private readonly handleDisconnected: EventListener = (event) => {
    if (this.disposedState) return;
    const pad = (event as GamepadEvent).gamepad;
    if (!pad || typeof pad.index !== 'number') return;

    const targetSlot = this.slots.find((s) => s.connected && s.boundIndex === pad.index);
    if (!targetSlot) return;

    const info: GamepadSlotEventInfo = {
      slot: targetSlot.slot,
      index: targetSlot.boundIndex ?? pad.index,
      id: targetSlot.boundId ?? pad.id ?? '',
      mapping: targetSlot.boundMapping,
    };
    targetSlot.connected = false;
    targetSlot.prevDown = [];
    targetSlot.suppressEdgesOnNextPoll = false;
    targetSlot.snapshot = createDisconnectedSlotSnapshot(targetSlot.slot);
    this.snapshots = this.buildSnapshotsArray();
    this.onDisconnectCallback?.(info);
  };

  constructor(options: GamepadManagerOptions = {}) {
    const rawMaxSlots = options.maxSlots ?? DEFAULT_MAX_SLOTS;
    if (!Number.isInteger(rawMaxSlots) || rawMaxSlots < 1) {
      throw new RangeError('GamepadManager maxSlots must be a positive integer');
    }
    this.maxSlots = rawMaxSlots;

    const rawDeadzone = options.deadzone ?? 0.15;
    this.deadzone = Number.isFinite(rawDeadzone) ? Math.min(0.99, Math.max(0, rawDeadzone)) : 0.15;
    const rawThreshold = options.buttonThreshold ?? 0.5;
    this.buttonThreshold = Number.isFinite(rawThreshold) ? clampUnit(rawThreshold) : 0.5;
    this.target = options.target === null ? undefined : (options.target ?? resolveDefaultTarget());
    this.getGamepads = options.getGamepads ?? defaultGetGamepads;
    this.povProfiles = options.povProfiles ? [...options.povProfiles] : [];
    this.defaultPovProfile =
      options.pov === true
        ? { axisIndex: DEFAULT_POV_AXIS_INDEX, mapToDpad: true }
        : options.pov && typeof options.pov === 'object'
          ? options.pov
          : undefined;
    this.onConnectCallback = options.onConnect;
    this.onDisconnectCallback = options.onDisconnect;

    for (let i = 0; i < this.maxSlots; i++) {
      this.slots.push({
        slot: i,
        connected: false,
        boundIndex: null,
        boundId: null,
        boundMapping: '',
        prevDown: [],
        suppressEdgesOnNextPoll: false,
        snapshot: createDisconnectedSlotSnapshot(i),
      });
    }
    this.snapshots = this.buildSnapshotsArray();

    this.target?.addEventListener('gamepadconnected', this.handleConnected);
    this.target?.addEventListener('gamepaddisconnected', this.handleDisconnected);
  }

  get active(): boolean {
    return this.activeState;
  }

  get disposed(): boolean {
    return this.disposedState;
  }

  get connectedCount(): number {
    let count = 0;
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i]!.connected) count++;
    }
    return count;
  }

  getSlot(slot: number): GamepadSlotSnapshot | undefined {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.maxSlots) return undefined;
    return this.snapshots[slot];
  }

  getSlots(): readonly GamepadSlotSnapshot[] {
    return this.snapshots;
  }

  isConnected(slot?: number): boolean {
    if (slot !== undefined) {
      return this.getSlot(slot)?.connected ?? false;
    }
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i]!.connected) return true;
    }
    return false;
  }

  setActive(active: boolean): void {
    if (this.disposedState || this.activeState === active) return;
    this.activeState = active;
    this.lastTick = undefined;
    this.lastTickSnapshots = null;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!active) {
        slot.prevDown = [];
        slot.suppressEdgesOnNextPoll = false;
      } else {
        // 恢复激活后的首次轮询同步当前按键状态，避免按住或松开产生幽灵边沿
        slot.suppressEdgesOnNextPoll = true;
      }
    }
  }

  poll(tick?: number): readonly GamepadSlotSnapshot[] {
    if (this.disposedState) {
      return this.snapshots;
    }
    const cacheableTick = typeof tick === 'number' && Number.isFinite(tick);
    if (cacheableTick && this.lastTick === tick && this.lastTickSnapshots !== null) {
      return this.lastTickSnapshots;
    }

    const pads = this.readConnectedPads();
    const disconnects: GamepadSlotEventInfo[] = [];
    const connects: GamepadSlotEventInfo[] = [];
    const assigned = this.matchPadsToSlots(pads, disconnects);

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      const pad = assigned[i] ?? null;
      const wasConnected = slot.connected;

      if (!pad) {
        if (wasConnected) {
          disconnects.push({
            slot: slot.slot,
            index: slot.boundIndex ?? -1,
            id: slot.boundId ?? '',
            mapping: slot.boundMapping,
          });
          slot.connected = false;
          slot.prevDown = [];
          slot.suppressEdgesOnNextPoll = false;
        }
        slot.snapshot = createDisconnectedSlotSnapshot(slot.slot);
        continue;
      }

      const padId = pad.id ?? '';
      const mapping = pad.mapping ?? '';
      if (!wasConnected) {
        slot.connected = true;
        slot.boundIndex = pad.index;
        slot.boundId = padId;
        slot.boundMapping = mapping;
        slot.prevDown = [];
        slot.suppressEdgesOnNextPoll = false;
        connects.push({
          slot: slot.slot,
          index: pad.index,
          id: padId,
          mapping,
        });
      } else {
        slot.boundIndex = pad.index;
        slot.boundId = padId;
        slot.boundMapping = mapping;
      }

      slot.snapshot = this.samplePadSnapshot(slot, pad);
    }

    const nextSnapshots = this.buildSnapshotsArray();
    this.snapshots = nextSnapshots;
    if (cacheableTick) {
      this.lastTick = tick;
      this.lastTickSnapshots = nextSnapshots;
    } else {
      this.lastTick = undefined;
      this.lastTickSnapshots = null;
    }

    for (let i = 0; i < disconnects.length; i++) {
      this.onDisconnectCallback?.(disconnects[i]!);
    }
    for (let i = 0; i < connects.length; i++) {
      this.onConnectCallback?.(connects[i]!);
    }

    return nextSnapshots;
  }

  dispose(): void {
    if (this.disposedState) return;
    this.disposedState = true;
    this.target?.removeEventListener('gamepadconnected', this.handleConnected);
    this.target?.removeEventListener('gamepaddisconnected', this.handleDisconnected);
    this.lastTick = undefined;
    this.lastTickSnapshots = null;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      slot.connected = false;
      slot.boundIndex = null;
      slot.boundId = null;
      slot.boundMapping = '';
      slot.prevDown = [];
      slot.suppressEdgesOnNextPoll = false;
      slot.snapshot = createDisconnectedSlotSnapshot(slot.slot);
    }
    this.snapshots = this.buildSnapshotsArray();
  }

  private buildSnapshotsArray(): readonly GamepadSlotSnapshot[] {
    const result: GamepadSlotSnapshot[] = [];
    for (let i = 0; i < this.slots.length; i++) {
      result.push(this.slots[i]!.snapshot);
    }
    return Object.freeze(result);
  }

  private readConnectedPads(): Gamepad[] {
    let rawList: readonly (Gamepad | null)[] | null;
    try {
      rawList = this.getGamepads();
    } catch {
      // 浏览器受限上下文可能抛出 SecurityError 等异常，安全降级为空列表
      return [];
    }
    if (!rawList || rawList.length === 0) return [];
    const seenIndices = new Set<number>();
    const pads: Gamepad[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const pad = rawList[i];
      if (!isConnectedGamepad(pad) || seenIndices.has(pad.index)) continue;
      seenIndices.add(pad.index);
      pads.push(pad);
    }
    return pads;
  }

  private allocateSlotForPad(pad: Gamepad): SlotState | undefined {
    const padId = pad.id ?? '';
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.connected && slot.boundIndex === pad.index && (slot.boundId ?? '') === padId) {
        return slot;
      }
    }
    if (padId.length > 0) {
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i]!;
        if (!slot.connected && slot.boundId === padId) {
          return slot;
        }
      }
    }
    if (pad.index < this.maxSlots) {
      const preferred = this.slots[pad.index]!;
      if (!preferred.connected) return preferred;
    }
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.connected && slot.boundIndex === null) return slot;
    }
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.connected) return slot;
    }
    return undefined;
  }

  private matchPadsToSlots(
    pads: readonly Gamepad[],
    disconnects: GamepadSlotEventInfo[],
  ): Array<Gamepad | null> {
    const assigned = new Array<Gamepad | null>(this.maxSlots).fill(null);
    const claimed = new Set<number>();

    if (pads.length > 0) {
      // 1. 已连接槽位优先保持原索引与标识锁定，防止拔出其他手柄时发生漂移
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i]!;
        if (!slot.connected || slot.boundIndex === null) continue;
        const match = pads.find(
          (pad) =>
            !claimed.has(pad.index) &&
            pad.index === slot.boundIndex &&
            (pad.id ?? '') === (slot.boundId ?? ''),
        );
        if (match) {
          assigned[i] = match;
          claimed.add(match.index);
        }
      }

      // 2a. 已断开的预留槽位按 (index, id) 精确重连
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i]!;
        if (assigned[i] !== null || slot.boundIndex === null) continue;
        const match = pads.find(
          (pad) =>
            !claimed.has(pad.index) &&
            pad.index === slot.boundIndex &&
            (pad.id ?? '') === (slot.boundId ?? ''),
        );
        if (match) {
          assigned[i] = match;
          claimed.add(match.index);
        }
      }

      // 2b. 系统重插后可能改变原始 index，按非空稳定 id 归位原玩家槽位
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i]!;
        if (assigned[i] !== null || !slot.boundId) continue;
        const match = pads.find(
          (pad) => !claimed.has(pad.index) && (pad.id ?? '') === slot.boundId,
        );
        if (match) {
          assigned[i] = match;
          claimed.add(match.index);
        }
      }
    }

    // 2c. 先释放未匹配上的旧连接槽位并重置边沿/门控状态，避免同 index 更换不同 ID 时槽位漂移
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.connected || assigned[i] !== null) continue;
      disconnects.push({
        slot: slot.slot,
        index: slot.boundIndex ?? -1,
        id: slot.boundId ?? '',
        mapping: slot.boundMapping,
      });
      slot.connected = false;
      slot.prevDown = [];
      slot.suppressEdgesOnNextPoll = false;
      slot.snapshot = createDisconnectedSlotSnapshot(slot.slot);
    }

    if (pads.length === 0) return assigned;

    // 3. 新接入设备：先按原始 index 归位（仅连接 P2 时不抢占 P1 槽位），再回退空闲槽位
    const remaining = pads
      .filter((pad) => !claimed.has(pad.index))
      .sort((a, b) => a.index - b.index);
    const stillUnassigned: Gamepad[] = [];
    for (let i = 0; i < remaining.length; i++) {
      const pad = remaining[i]!;
      if (pad.index < this.maxSlots && assigned[pad.index] === null && !this.slots[pad.index]!.connected) {
        assigned[pad.index] = pad;
        claimed.add(pad.index);
      } else {
        stillUnassigned.push(pad);
      }
    }

    for (let i = 0; i < stillUnassigned.length; i++) {
      const pad = stillUnassigned[i]!;
      let targetIndex = -1;
      for (let s = 0; s < this.slots.length; s++) {
        if (assigned[s] === null && !this.slots[s]!.connected && this.slots[s]!.boundIndex === null) {
          targetIndex = s;
          break;
        }
      }
      if (targetIndex === -1) {
        for (let s = 0; s < this.slots.length; s++) {
          if (assigned[s] === null && !this.slots[s]!.connected) {
            targetIndex = s;
            break;
          }
        }
      }
      if (targetIndex !== -1) {
        assigned[targetIndex] = pad;
        claimed.add(pad.index);
      }
    }

    return assigned;
  }

  private resolvePovProfile(pad: Gamepad): GamepadPovProfile | undefined {
    // 严格保护标准手柄：mapping === 'standard' 时绝不误触 axes[9]
    if (pad.mapping === 'standard') return undefined;
    for (let i = 0; i < this.povProfiles.length; i++) {
      const profile = this.povProfiles[i]!;
      if (matchesPovProfile(pad, profile)) {
        return profile;
      }
    }
    if (this.defaultPovProfile && matchesPovProfile(pad, this.defaultPovProfile)) {
      return this.defaultPovProfile;
    }
    return undefined;
  }

  private decodePov(pad: Gamepad): { state: GamepadPovState; mapToDpad: boolean } {
    const profile = this.resolvePovProfile(pad);
    if (!profile) {
      return { state: NEUTRAL_POV, mapToDpad: false };
    }
    const axisIndex =
      typeof profile.axisIndex === 'number' && Number.isInteger(profile.axisIndex) && profile.axisIndex >= 0
        ? profile.axisIndex
        : DEFAULT_POV_AXIS_INDEX;
    const raw = pad.axes?.[axisIndex];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return {
        state: Object.freeze({
          active: true,
          axisIndex,
          value: null,
          up: false,
          down: false,
          left: false,
          right: false,
        }),
        mapToDpad: profile.mapToDpad !== false,
      };
    }

    const decoded = profile.decode
      ? profile.decode(raw, pad)
      : decodeDirectInputPov(raw, profile.tolerance);
    return {
      state: Object.freeze({
        active: true,
        axisIndex,
        value: raw,
        up: Boolean(decoded?.up),
        down: Boolean(decoded?.down),
        left: Boolean(decoded?.left),
        right: Boolean(decoded?.right),
      }),
      mapToDpad: profile.mapToDpad !== false,
    };
  }

  private samplePadSnapshot(slot: SlotState, pad: Gamepad): GamepadSlotSnapshot {
    const buttonCount = Math.max(STANDARD_BUTTON_COUNT, pad.buttons?.length ?? 0);
    const id = pad.id ?? slot.boundId ?? '';
    const mapping = pad.mapping ?? '';
    const timestamp =
      typeof pad.timestamp === 'number' && Number.isFinite(pad.timestamp) ? pad.timestamp : 0;

    if (!this.activeState) {
      slot.prevDown = [];
      return Object.freeze({
        slot: slot.slot,
        connected: true,
        id,
        index: pad.index,
        mapping,
        timestamp,
        rawAxes: EMPTY_AXES,
        rawLeftStick: ZERO_AXIS,
        rawRightStick: ZERO_AXIS,
        leftStick: ZERO_AXIS,
        rightStick: ZERO_AXIS,
        pov: NEUTRAL_POV,
        buttons: createNeutralButtons(buttonCount),
      });
    }

    const sourceAxes = pad.axes ?? [];
    const rawAxes: number[] = [];
    for (let i = 0; i < sourceAxes.length; i++) {
      rawAxes.push(sanitizeAxis(sourceAxes[i]));
    }
    const frozenRawAxes = Object.freeze(rawAxes);
    const rawLeftStick = createRawStick(sourceAxes[0], sourceAxes[1]);
    const rawRightStick = createRawStick(sourceAxes[2], sourceAxes[3]);
    const leftStick = applyRadialDeadzone(sourceAxes[0] ?? 0, sourceAxes[1] ?? 0, this.deadzone);
    const rightStick = applyRadialDeadzone(sourceAxes[2] ?? 0, sourceAxes[3] ?? 0, this.deadzone);

    const { state: pov, mapToDpad } = this.decodePov(pad);

    const buttons: GamepadButtonState[] = [];
    const nextDown: boolean[] = [];
    for (let i = 0; i < buttonCount; i++) {
      const rawButton = pad.buttons?.[i];
      let value = rawButton
        ? clampUnit(
            typeof rawButton.value === 'number' ? rawButton.value : rawButton.pressed ? 1 : 0,
          )
        : 0;
      let down = Boolean(rawButton && (rawButton.pressed || value >= this.buttonThreshold));

      if (mapToDpad) {
        const povPressed =
          (i === StandardGamepadButton.DpadUp && pov.up) ||
          (i === StandardGamepadButton.DpadDown && pov.down) ||
          (i === StandardGamepadButton.DpadLeft && pov.left) ||
          (i === StandardGamepadButton.DpadRight && pov.right);
        if (povPressed) {
          down = true;
          value = Math.max(value, 1);
        }
      }

      const wasDown = slot.suppressEdgesOnNextPoll ? down : (slot.prevDown[i] ?? false);
      const pressed = down && !wasDown;
      const released = !down && wasDown;
      nextDown.push(down);
      buttons.push(Object.freeze({ down, pressed, released, value }));
    }

    slot.prevDown = nextDown;
    slot.suppressEdgesOnNextPoll = false;

    return Object.freeze({
      slot: slot.slot,
      connected: true,
      id,
      index: pad.index,
      mapping,
      timestamp,
      rawAxes: frozenRawAxes,
      rawLeftStick,
      rawRightStick,
      leftStick,
      rightStick,
      pov,
      buttons: Object.freeze(buttons),
    });
  }
}

export function createGamepadManager(
  options?: GamepadManagerOptions,
  scope?: Scope,
): GamepadManager {
  const manager = new GamepadManager(options);
  scope?.own(() => manager.dispose());
  return manager;
}

/**
 * @deprecated 请迁移至多槽位 `GamepadManager` / `createGamepadManager()`。
 */
export class GamepadInput {
  private readonly manager: GamepadManager;
  private activeSlot: number | null = null;

  constructor(options: GamepadInputOptions = {}) {
    const onConnect = options.onConnect;
    const onDisconnect = options.onDisconnect;
    const managerOptions: {
      maxSlots: number;
      deadzone?: number;
      buttonThreshold?: number;
      target?: EventTarget;
      getGamepads?: () => readonly (Gamepad | null)[] | null;
      onConnect: (info: GamepadSlotEventInfo) => void;
      onDisconnect: (info: GamepadSlotEventInfo) => void;
    } = {
      maxSlots: 8,
      onConnect: (info) => {
        if (this.activeSlot === null) {
          this.activeSlot = info.slot;
        }
        onConnect?.({ index: info.index, id: info.id });
      },
      onDisconnect: (info) => {
        if (this.activeSlot === info.slot) {
          this.activeSlot = null;
        }
        onDisconnect?.({ index: info.index, id: info.id });
      },
    };
    if (options.deadzone !== undefined) managerOptions.deadzone = options.deadzone;
    if (options.buttonThreshold !== undefined) managerOptions.buttonThreshold = options.buttonThreshold;
    if (options.target !== undefined) managerOptions.target = options.target;
    if (options.getGamepads !== undefined) managerOptions.getGamepads = options.getGamepads;
    this.manager = new GamepadManager(managerOptions);
  }

  setActive(active: boolean): void {
    this.manager.setActive(active);
  }

  poll(): GamepadSnapshot {
    if (this.manager.disposed) {
      return {
        connected: false,
        id: '',
        index: -1,
        leftStick: ZERO_AXIS,
        rightStick: ZERO_AXIS,
        buttons: createNeutralButtons(),
      };
    }

    const slots = this.manager.poll();
    if (this.activeSlot !== null) {
      const current = slots[this.activeSlot];
      if (current && current.connected) {
        return toLegacySnapshot(current);
      }
      this.activeSlot = null;
    }

    let fallback: GamepadSlotSnapshot | undefined;
    for (let i = 0; i < slots.length; i++) {
      const candidate = slots[i]!;
      if (!candidate.connected) continue;
      if (candidate.mapping === 'standard') {
        this.activeSlot = candidate.slot;
        return toLegacySnapshot(candidate);
      }
      if (!fallback) fallback = candidate;
    }

    if (fallback) {
      this.activeSlot = fallback.slot;
      return toLegacySnapshot(fallback);
    }

    return {
      connected: false,
      id: '',
      index: -1,
      leftStick: ZERO_AXIS,
      rightStick: ZERO_AXIS,
      buttons: createNeutralButtons(),
    };
  }

  dispose(): void {
    this.activeSlot = null;
    this.manager.dispose();
  }
}

/**
 * @deprecated 请迁移至多槽位 `createGamepadManager()`。
 */
export function createGamepadInput(
  options?: GamepadInputOptions,
  scope?: Scope,
): GamepadInput {
  const input = new GamepadInput(options);
  scope?.own(() => input.dispose());
  return input;
}
