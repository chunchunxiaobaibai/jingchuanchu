import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  createGamepadManager,
  decodeDirectInputPov,
  GamepadManager,
  StandardGamepadButton,
  type GamepadSlotEventInfo,
} from '../packages/input/gamepad.js';

function createMockGamepad(options: {
  index: number;
  id?: string;
  connected?: boolean;
  mapping?: GamepadMappingType | '';
  axes?: number[];
  buttons?: Array<{ pressed: boolean; value?: number }>;
  timestamp?: number;
}): Gamepad {
  const buttonCount = Math.max(16, options.buttons?.length ?? 0);
  const buttons: GamepadButton[] = [];
  for (let i = 0; i < buttonCount; i++) {
    const raw = options.buttons?.[i];
    const pressed = raw?.pressed ?? false;
    const value = raw?.value ?? (pressed ? 1 : 0);
    buttons.push({ pressed, touched: pressed || value > 0, value });
  }
  return {
    id: options.id ?? `Mock Pad ${options.index}`,
    index: options.index,
    connected: options.connected ?? true,
    mapping: (options.mapping ?? 'standard') as GamepadMappingType,
    axes: options.axes ?? [0, 0, 0, 0],
    buttons,
    timestamp: options.timestamp ?? 0,
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

test('GamepadManager validates maxSlots, initializes 4 disconnected slots, and queries connection status', () => {
  assert.throws(() => new GamepadManager({ maxSlots: 0 }), RangeError);
  assert.throws(() => new GamepadManager({ maxSlots: -2 }), RangeError);
  assert.throws(() => new GamepadManager({ maxSlots: 2.5 }), RangeError);
  assert.throws(() => new GamepadManager({ maxSlots: Number.NaN }), RangeError);

  const manager = new GamepadManager({ target: null, getGamepads: () => [] });
  assert.equal(manager.maxSlots, 4);
  assert.equal(manager.getSlots().length, 4);
  assert.equal(manager.isConnected(), false);
  assert.equal(manager.connectedCount, 0);
  assert.equal(manager.getSlot(-1), undefined);
  assert.equal(manager.getSlot(4), undefined);
  assert.equal(manager.getSlot(1.5), undefined);

  for (let i = 0; i < 4; i++) {
    const slot = manager.getSlot(i);
    assert.ok(slot);
    assert.equal(slot.slot, i);
    assert.equal(slot.connected, false);
    assert.equal(slot.index, -1);
    assert.equal(slot.id, '');
    assert.deepEqual(slot.rawAxes, []);
    assert.deepEqual(slot.rawLeftStick, { x: 0, y: 0, magnitude: 0 });
    assert.deepEqual(slot.leftStick, { x: 0, y: 0, magnitude: 0 });
    assert.equal(slot.pov.active, false);
    assert.equal(manager.isConnected(i), false);
  }
  manager.dispose();
});

test('GamepadManager locks player slots: unplugging/replugging P1 or connecting only P2 never shifts or preempts P2', () => {
  const pad1 = createMockGamepad({ index: 0, id: 'VendorA P1' });
  const pad2 = createMockGamepad({ index: 1, id: 'VendorB P2' });
  let pads: Array<Gamepad | null> = [null, pad2];

  const connects: GamepadSlotEventInfo[] = [];
  const disconnects: GamepadSlotEventInfo[] = [];
  const scope = new Scope();
  const manager = createGamepadManager(
    {
      target: null,
      getGamepads: () => pads,
      onConnect: (info) => connects.push(info),
      onDisconnect: (info) => disconnects.push(info),
    },
    scope,
  );

  // 仅连接 P2（raw index 1）时，占槽位 1，绝不漂移到槽位 0
  manager.poll(1);
  assert.equal(manager.isConnected(0), false);
  assert.equal(manager.isConnected(1), true);
  assert.equal(manager.connectedCount, 1);
  assert.equal(manager.getSlot(1)?.id, 'VendorB P2');
  assert.equal(manager.getSlot(1)?.index, 1);

  // 随后接入 P1（raw index 0），占槽位 0，不抢占 P2 的槽位 1
  pads = [pad1, pad2];
  manager.poll(2);
  assert.equal(manager.connectedCount, 2);
  assert.equal(manager.getSlot(0)?.id, 'VendorA P1');
  assert.equal(manager.getSlot(1)?.id, 'VendorB P2');

  // 拔出 P1 后，P2 仍锁定在槽位 1，槽位 0 断开
  pads = [null, pad2];
  manager.poll(3);
  assert.equal(manager.isConnected(0), false);
  assert.equal(manager.isConnected(1), true);
  assert.equal(manager.getSlot(1)?.id, 'VendorB P2');

  // P1 重新插入且系统分配了新的原始索引 index=2，仍按稳定 id 归位原槽位 0，不抢占槽位 1
  const pad1Replugged = createMockGamepad({ index: 2, id: 'VendorA P1' });
  pads = [null, pad2, pad1Replugged];
  manager.poll(4);
  assert.equal(manager.connectedCount, 2);
  assert.equal(manager.getSlot(0)?.connected, true);
  assert.equal(manager.getSlot(0)?.id, 'VendorA P1');
  assert.equal(manager.getSlot(0)?.index, 2);
  assert.equal(manager.getSlot(1)?.id, 'VendorB P2');
  assert.equal(manager.getSlot(2)?.connected, false);

  // 超出 maxSlots 的原始索引（如 index 5）回退到空闲槽位 2，不抢占槽位 0/1
  const pad3 = createMockGamepad({ index: 5, id: 'VendorC P3' });
  pads = [null, pad2, pad1Replugged, null, null, pad3];
  manager.poll(5);
  assert.equal(manager.getSlot(2)?.connected, true);
  assert.equal(manager.getSlot(2)?.id, 'VendorC P3');
  assert.equal(manager.getSlot(2)?.index, 5);
  assert.equal(manager.getSlot(0)?.id, 'VendorA P1');
  assert.equal(manager.getSlot(1)?.id, 'VendorB P2');

  assert.deepEqual(
    connects.map((e) => [e.slot, e.id]),
    [
      [1, 'VendorB P2'],
      [0, 'VendorA P1'],
      [0, 'VendorA P1'],
      [2, 'VendorC P3'],
    ],
  );
  assert.deepEqual(
    disconnects.map((e) => [e.slot, e.id]),
    [[0, 'VendorA P1']],
  );

  scope.dispose();
  assert.equal(manager.disposed, true);
  assert.equal(manager.connectedCount, 0);
});

test('GamepadManager polls getGamepads at most once per tick, caches tick snapshots, and handles SecurityError', () => {
  let pollCalls = 0;
  let throwSecurityError = false;
  let pressedA = true;

  const manager = new GamepadManager({
    target: null,
    getGamepads: () => {
      pollCalls++;
      if (throwSecurityError) {
        throw new DOMException('Blocked by Permissions-Policy', 'SecurityError');
      }
      const buttons: Array<{ pressed: boolean; value?: number }> = [];
      if (pressedA) buttons[StandardGamepadButton.A] = { pressed: true, value: 1 };
      return [createMockGamepad({ index: 0, axes: [0.5, 0, 0, 0], buttons })];
    },
  });

  // tick=0 多次调用 poll(0) 只触发一次 getGamepads，且复用相同边沿状态
  const t0a = manager.poll(0);
  const t0b = manager.poll(0);
  assert.equal(pollCalls, 1);
  assert.strictEqual(t0a, t0b);
  assert.equal(t0a[0]?.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(t0a[0]?.buttons[StandardGamepadButton.A]?.pressed, true);
  assert.equal(t0b[0]?.buttons[StandardGamepadButton.A]?.pressed, true);

  // 推进到 tick=1：只再调用一次 getGamepads，pressed 变为 false
  const t1 = manager.poll(1);
  assert.equal(pollCalls, 2);
  assert.equal(t1[0]?.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(t1[0]?.buttons[StandardGamepadButton.A]?.pressed, false);

  // SecurityError 安全兜底为断开且不抛异常
  throwSecurityError = true;
  const degraded = manager.poll(2);
  assert.equal(pollCalls, 3);
  assert.equal(degraded[0]?.connected, false);
  assert.equal(degraded[0]?.index, -1);
  assert.equal(degraded[0]?.buttons[StandardGamepadButton.A]?.down, false);

  // 恢复后正常读取
  throwSecurityError = false;
  pressedA = false;
  const recovered = manager.poll(3);
  assert.equal(pollCalls, 4);
  assert.equal(recovered[0]?.connected, true);
  assert.equal(recovered[0]?.buttons[StandardGamepadButton.A]?.down, false);

  // dispose 后即使传入相同 tick=3 也不再返回旧的已连接缓存
  manager.dispose();
  const afterDispose = manager.poll(3);
  assert.equal(pollCalls, 4);
  assert.equal(afterDispose[0]?.connected, false);
});

test('GamepadManager exposes rawAxes, rawLeftStick, and deadzone-remapped leftStick simultaneously', () => {
  let pad = createMockGamepad({
    index: 0,
    axes: [0.1, -0.05, 0.2, 0, 0, 0, 0, 0, 0, -1],
  });

  const manager = new GamepadManager({
    deadzone: 0.2,
    target: null,
    getGamepads: () => [pad],
  });

  // 死区内：rawAxes 与 rawLeftStick 保留原始数值，leftStick 归零
  const s1 = manager.poll(1);
  const slot0 = s1[0]!;
  assert.deepEqual(slot0.rawAxes, [0.1, -0.05, 0.2, 0, 0, 0, 0, 0, 0, -1]);
  assert.equal(Object.isFrozen(slot0.rawAxes), true);
  assert.ok(Math.abs(slot0.rawLeftStick.x - 0.1) < 1e-6);
  assert.ok(Math.abs(slot0.rawLeftStick.y - -0.05) < 1e-6);
  assert.ok(Math.abs(slot0.rawLeftStick.magnitude - Math.hypot(0.1, -0.05)) < 1e-6);
  assert.deepEqual(slot0.leftStick, { x: 0, y: 0, magnitude: 0 });

  // 超出死区：x=0.6 -> (0.6-0.2)/0.8 = 0.5，同时 rawLeftStick 仍为 0.6
  pad = createMockGamepad({ index: 0, axes: [0.6, 0, 0, 0] });
  const s2 = manager.poll(2)[0]!;
  assert.ok(Math.abs(s2.rawLeftStick.x - 0.6) < 1e-6);
  assert.ok(Math.abs(s2.leftStick.x - 0.5) < 1e-6);
  assert.ok(Math.abs(s2.leftStick.magnitude - 0.5) < 1e-6);

  manager.dispose();
});

test('GamepadManager decodes DirectInput POV profiles on non-standard pads without touching standard axes[9]', () => {
  // 校验标准 8 向苦力帽表
  assert.deepEqual(decodeDirectInputPov(-1), { up: true, down: false, left: false, right: false });
  assert.deepEqual(decodeDirectInputPov(-5 / 7), { up: true, down: false, left: false, right: true });
  assert.deepEqual(decodeDirectInputPov(-3 / 7), { up: false, down: false, left: false, right: true });
  assert.deepEqual(decodeDirectInputPov(-1 / 7), { up: false, down: true, left: false, right: true });
  assert.deepEqual(decodeDirectInputPov(1 / 7), { up: false, down: true, left: false, right: false });
  assert.deepEqual(decodeDirectInputPov(3 / 7), { up: false, down: true, left: true, right: false });
  assert.deepEqual(decodeDirectInputPov(5 / 7), { up: false, down: false, left: true, right: false });
  assert.deepEqual(decodeDirectInputPov(1), { up: true, down: false, left: true, right: false });
  assert.deepEqual(decodeDirectInputPov(3.285714), { up: false, down: false, left: false, right: false });
  assert.deepEqual(decodeDirectInputPov(0), { up: false, down: false, left: false, right: false });

  // 1. 标准手柄即使 axes[9] = -1 且配置了 pov: true，也绝不误触 POV 或 DpadUp
  const standardPad = createMockGamepad({
    index: 0,
    id: 'Xbox Standard Pad',
    mapping: 'standard',
    axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, -1],
  });
  let nonStandardAxes = [0, 0, 0, 0, 0, 0, 0, 0, 0, -5 / 7];
  const getNonStandardPad = () =>
    createMockGamepad({
      index: 1,
      id: 'DirectInput Arcade Stick',
      mapping: '',
      axes: nonStandardAxes,
    });
  let customAxisVal = 2;
  const customPad = () =>
    createMockGamepad({
      index: 2,
      id: 'Custom Hat Pad',
      mapping: '',
      axes: [0, 0, 0, 0, 0, 0, 0, customAxisVal],
    });

  // 未显式配置 pov/povProfiles 时，非标准设备也不启用 POV 解码
  const noPovManager = new GamepadManager({
    target: null,
    getGamepads: () => [getNonStandardPad()],
  });
  const noPovSlot = noPovManager.poll(1)[1]!;
  assert.equal(noPovSlot.pov.active, false);
  assert.equal(noPovSlot.buttons[StandardGamepadButton.DpadUp]?.down, false);
  noPovManager.dispose();

  // 显式配置 pov + povProfiles
  const manager = new GamepadManager({
    target: null,
    pov: true,
    povProfiles: [
      {
        id: 'custom-axis7',
        match: 'Custom Hat',
        axisIndex: 7,
        decode: (value) => ({
          up: value === 1,
          down: value === 2,
          left: value === 3,
          right: value === 4,
        }),
      },
    ],
    getGamepads: () => [standardPad, getNonStandardPad(), customPad()],
  });

  const frame1 = manager.poll(1);
  // 槽位 0：标准手柄 axes[9] 绝对不被解码
  assert.equal(frame1[0]?.pov.active, false);
  assert.equal(frame1[0]?.buttons[StandardGamepadButton.DpadUp]?.down, false);

  // 槽位 1：DirectInput axes[9] = -5/7 -> Up + Right，并触发边沿 pressed
  const slot1f1 = frame1[1]!;
  assert.equal(slot1f1.pov.active, true);
  assert.equal(slot1f1.pov.axisIndex, 9);
  assert.equal(slot1f1.pov.up, true);
  assert.equal(slot1f1.pov.right, true);
  assert.equal(slot1f1.pov.down, false);
  assert.equal(slot1f1.pov.left, false);
  assert.equal(slot1f1.buttons[StandardGamepadButton.DpadUp]?.down, true);
  assert.equal(slot1f1.buttons[StandardGamepadButton.DpadUp]?.pressed, true);
  assert.equal(slot1f1.buttons[StandardGamepadButton.DpadRight]?.down, true);
  assert.equal(slot1f1.buttons[StandardGamepadButton.DpadRight]?.pressed, true);

  // 槽位 2：自定义 Profile axisIndex=7, value=2 -> Down
  const slot2f1 = frame1[2]!;
  assert.equal(slot2f1.pov.active, true);
  assert.equal(slot2f1.pov.axisIndex, 7);
  assert.equal(slot2f1.pov.down, true);
  assert.equal(slot2f1.buttons[StandardGamepadButton.DpadDown]?.down, true);
  assert.equal(slot2f1.buttons[StandardGamepadButton.DpadDown]?.pressed, true);

  // 第 2 帧：DirectInput POV 回到居中 (3.285714) -> 触发 released 边沿
  nonStandardAxes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 3.285714];
  customAxisVal = 0;
  const frame2 = manager.poll(2);
  const slot1f2 = frame2[1]!;
  assert.equal(slot1f2.pov.up, false);
  assert.equal(slot1f2.pov.right, false);
  assert.equal(slot1f2.buttons[StandardGamepadButton.DpadUp]?.down, false);
  assert.equal(slot1f2.buttons[StandardGamepadButton.DpadUp]?.released, true);
  assert.equal(slot1f2.buttons[StandardGamepadButton.DpadRight]?.released, true);

  manager.dispose();
});

test('GamepadManager setActive(false/true) suppresses phantom button edges across slots', () => {
  const pressedButtons: Array<{ pressed: boolean; value?: number }> = [];
  pressedButtons[StandardGamepadButton.A] = { pressed: true, value: 1 };
  let pads = [createMockGamepad({ index: 0, buttons: pressedButtons })];

  const manager = new GamepadManager({
    target: null,
    getGamepads: () => pads,
  });

  const f1 = manager.poll(1)[0]!;
  assert.equal(f1.buttons[StandardGamepadButton.A]?.pressed, true);

  manager.setActive(false);
  const paused = manager.poll(2)[0]!;
  assert.equal(paused.connected, true);
  assert.equal(paused.buttons[StandardGamepadButton.A]?.down, false);
  assert.deepEqual(paused.rawAxes, []);

  // 恢复时仍按住 A：不应触发幽灵 pressed
  manager.setActive(true);
  const resumed = manager.poll(3)[0]!;
  assert.equal(resumed.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(resumed.buttons[StandardGamepadButton.A]?.pressed, false);

  // 暂停期间松开 A，恢复时不应触发幽灵 released
  manager.setActive(false);
  pads = [createMockGamepad({ index: 0, buttons: [] })];
  manager.setActive(true);
  const resumedReleased = manager.poll(4)[0]!;
  assert.equal(resumedReleased.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(resumedReleased.buttons[StandardGamepadButton.A]?.released, false);

  manager.dispose();
});

test('GamepadManager replaces same-index pad with different ID in place without slot drift or phantom edges', () => {
  const events: Array<{ type: 'connect' | 'disconnect'; slot: number; index: number; id: string }> =
    [];
  const heldA: Array<{ pressed: boolean; value?: number }> = [];
  heldA[StandardGamepadButton.A] = { pressed: true, value: 1 };
  let pads: Array<Gamepad | null> = [
    createMockGamepad({ index: 0, id: 'old', buttons: heldA }),
  ];

  const manager = new GamepadManager({
    target: null,
    getGamepads: () => pads,
    onConnect: (info) =>
      events.push({ type: 'connect', slot: info.slot, index: info.index, id: info.id }),
    onDisconnect: (info) =>
      events.push({ type: 'disconnect', slot: info.slot, index: info.index, id: info.id }),
  });

  const frame1 = manager.poll(1);
  assert.deepEqual(
    frame1.map((s) => s.id),
    ['old', '', '', ''],
  );
  assert.equal(frame1[0]?.buttons[StandardGamepadButton.A]?.pressed, true);

  // 两次 poll 之间 index 0 更换为不同 ID，且旧手柄按住的 A 在新手柄上是松开的
  pads = [createMockGamepad({ index: 0, id: 'new', buttons: [] })];
  const frame2 = manager.poll(2);
  assert.deepEqual(
    frame2.map((s) => s.id),
    ['new', '', '', ''],
  );
  assert.equal(manager.connectedCount, 1);
  assert.equal(frame2[0]?.connected, true);
  assert.equal(frame2[0]?.index, 0);
  assert.equal(frame2[1]?.connected, false);
  assert.equal(frame2[0]?.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(frame2[0]?.buttons[StandardGamepadButton.A]?.released, false);

  // 存在 P2 时再次替换 index 0，P2 槽位保持不变且新手柄复用槽位 0
  const pad2 = createMockGamepad({ index: 1, id: 'p2' });
  pads = [frame2[0] ? createMockGamepad({ index: 0, id: 'new', buttons: heldA }) : null, pad2];
  manager.poll(3);

  // 暂停/恢复后立刻更换为新设备并按住 B：不应继承旧槽位的边沿抑制标记
  const heldB: Array<{ pressed: boolean; value?: number }> = [];
  heldB[StandardGamepadButton.B] = { pressed: true, value: 1 };
  manager.setActive(false);
  pads = [createMockGamepad({ index: 0, id: 'newest', buttons: heldB }), pad2];
  manager.setActive(true);
  const frame4 = manager.poll(4);
  assert.deepEqual(
    frame4.map((s) => s.id),
    ['newest', 'p2', '', ''],
  );
  assert.equal(frame4[0]?.buttons[StandardGamepadButton.A]?.released, false);
  assert.equal(frame4[0]?.buttons[StandardGamepadButton.B]?.down, true);
  assert.equal(frame4[0]?.buttons[StandardGamepadButton.B]?.pressed, true);

  assert.deepEqual(events, [
    { type: 'connect', slot: 0, index: 0, id: 'old' },
    { type: 'disconnect', slot: 0, index: 0, id: 'old' },
    { type: 'connect', slot: 0, index: 0, id: 'new' },
    { type: 'connect', slot: 1, index: 1, id: 'p2' },
    { type: 'disconnect', slot: 0, index: 0, id: 'new' },
    { type: 'connect', slot: 0, index: 0, id: 'newest' },
  ]);

  manager.dispose();
});
