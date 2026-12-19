import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  bindMultiTouch,
  computeVirtualStick,
  type MultiTouchCancelReason,
  type TouchPoint,
} from '../packages/input/multitouch.js';
import {
  createGamepadInput,
  GamepadInput,
  StandardGamepadButton,
} from '../packages/input/gamepad.js';

class MockCanvas extends EventTarget {
  width: number;
  height: number;
  rect: { left: number; top: number; width: number; height: number };
  captures = new Set<number>();
  ownerDocument = { defaultView: new EventTarget() };
  throwOnCapture = false;

  constructor(
    rect = { left: 10, top: 20, width: 400, height: 300 },
    width = 400,
    height = 300,
  ) {
    super();
    this.rect = rect;
    this.width = width;
    this.height = height;
  }

  getBoundingClientRect(): DOMRect {
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: () => this.rect,
    } as DOMRect;
  }

  setPointerCapture(id: number): void {
    if (this.throwOnCapture) throw new Error('synthetic capture failed');
    this.captures.add(id);
  }

  hasPointerCapture(id: number): boolean {
    return this.captures.has(id);
  }

  releasePointerCapture(id: number): void {
    this.captures.delete(id);
  }
}

function createPointerEvent(
  type: string,
  init: {
    pointerId: number;
    clientX?: number;
    clientY?: number;
    isPrimary?: boolean;
    pointerType?: string;
  },
): PointerEvent {
  return Object.assign(new Event(type), {
    pointerId: init.pointerId,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    isPrimary: init.isPrimary ?? init.pointerId === 1,
    pointerType: init.pointerType ?? 'touch',
  }) as unknown as PointerEvent;
}

function createMockGamepad(options: {
  index: number;
  id?: string;
  connected?: boolean;
  mapping?: GamepadMappingType;
  axes?: number[];
  buttons?: Array<{ pressed: boolean; value?: number }>;
}): Gamepad {
  const buttons: GamepadButton[] = [];
  for (let i = 0; i < 16; i++) {
    const raw = options.buttons?.[i];
    const pressed = raw?.pressed ?? false;
    const value = raw?.value ?? (pressed ? 1 : 0);
    buttons.push({ pressed, touched: pressed || value > 0, value });
  }
  return {
    id: options.id ?? `Mock Gamepad ${options.index}`,
    index: options.index,
    connected: options.connected ?? true,
    mapping: options.mapping ?? 'standard',
    axes: options.axes ?? [0, 0, 0, 0],
    buttons,
    timestamp: 0,
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

test('bindMultiTouch tracks 2+ simultaneous touches independently with canvas-local coords', () => {
  const canvas = new MockCanvas({ left: 100, top: 50, width: 400, height: 200 }, 800, 400);
  const scope = new Scope();
  const downs: TouchPoint[] = [];
  const moves: TouchPoint[] = [];
  const ups: TouchPoint[] = [];

  const controller = bindMultiTouch(
    canvas as unknown as HTMLCanvasElement,
    {
      accept: (e) => e.pointerId !== 99,
      down: (pt) => downs.push(pt),
      move: (pt) => moves.push(pt),
      up: (pt) => ups.push(pt),
    },
    scope,
  );

  // 被 accept 拒绝的指针不会被追踪
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 99, clientX: 110, clientY: 60 }));
  assert.equal(controller.activeCount, 0);

  // 两根手指同时按下（缩放比例 2x）
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 1, clientX: 150, clientY: 100, isPrimary: true }));
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 2, clientX: 300, clientY: 150, isPrimary: false }));

  assert.equal(controller.activeCount, 2);
  assert.equal(controller.getPoints().length, 2);
  assert.equal(canvas.captures.size, 2);

  const p1 = controller.getPoint(1);
  const p2 = controller.getPoint(2);
  assert.ok(p1 && p2);
  assert.equal(p1.x, 100);
  assert.equal(p1.y, 100);
  assert.equal(p1.startX, 100);
  assert.equal(p1.startY, 100);
  assert.equal(p2.x, 400);
  assert.equal(p2.y, 200);
  assert.equal(p2.isPrimary, false);

  // 各自独立移动
  canvas.dispatchEvent(createPointerEvent('pointermove', { pointerId: 1, clientX: 175, clientY: 110, isPrimary: true }));
  canvas.dispatchEvent(createPointerEvent('pointermove', { pointerId: 2, clientX: 310, clientY: 140, isPrimary: false }));

  const p1Moved = controller.getPoint(1);
  const p2Moved = controller.getPoint(2);
  assert.ok(p1Moved && p2Moved);
  assert.equal(p1Moved.x, 150);
  assert.equal(p1Moved.y, 120);
  assert.equal(p1Moved.deltaX, 50);
  assert.equal(p1Moved.deltaY, 20);
  assert.equal(p1Moved.startX, 100);
  assert.equal(p2Moved.x, 420);
  assert.equal(p2Moved.y, 180);
  assert.equal(p2Moved.deltaX, 20);
  assert.equal(p2Moved.deltaY, -20);

  // 仅抬起第二根手指，第一根手指仍保持活跃
  canvas.dispatchEvent(createPointerEvent('pointerup', { pointerId: 2, clientX: 310, clientY: 140, isPrimary: false }));
  assert.equal(controller.activeCount, 1);
  assert.equal(controller.getPoint(2), undefined);
  assert.ok(controller.getPoint(1));
  assert.equal(canvas.hasPointerCapture(2), false);
  assert.equal(canvas.hasPointerCapture(1), true);

  // 抬起第一根手指
  canvas.dispatchEvent(createPointerEvent('pointerup', { pointerId: 1, clientX: 175, clientY: 110, isPrimary: true }));
  assert.equal(controller.activeCount, 0);
  assert.equal(downs.length, 2);
  assert.equal(moves.length, 2);
  assert.equal(ups.length, 2);
  assert.equal(canvas.captures.size, 0);

  scope.dispose();
});

test('bindMultiTouch falls back to (0,0) on zero-size rect and tolerates setPointerCapture errors', () => {
  const canvas = new MockCanvas({ left: 10, top: 20, width: 0, height: 0 }, 0, 0);
  canvas.throwOnCapture = true;
  const scope = new Scope();
  const controller = bindMultiTouch(canvas as unknown as HTMLCanvasElement, {}, scope);

  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 1, clientX: 99, clientY: 88 }));
  const pt = controller.getPoint(1);
  assert.ok(pt);
  assert.equal(pt.x, 0);
  assert.equal(pt.y, 0);

  controller.clear();
  assert.equal(controller.activeCount, 0);
  scope.dispose();
});

test('bindMultiTouch clears touches on pointercancel, lostpointercapture, blur, and scope.dispose()', () => {
  const canvas = new MockCanvas();
  const scope = new Scope();
  const cancelled: Array<{ id: number; reason: MultiTouchCancelReason }> = [];
  let upCount = 0;

  const controller = bindMultiTouch(
    canvas as unknown as HTMLCanvasElement,
    {
      up: () => {
        upCount++;
      },
      cancel: (point, _event, reason) => {
        cancelled.push({ id: point.pointerId, reason });
      },
    },
    scope,
  );

  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 1, clientX: 20, clientY: 30 }));
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 2, clientX: 40, clientY: 50 }));
  canvas.dispatchEvent(createPointerEvent('pointercancel', { pointerId: 1 }));
  assert.equal(controller.activeCount, 1);
  assert.equal(canvas.hasPointerCapture(1), false);

  canvas.dispatchEvent(createPointerEvent('lostpointercapture', { pointerId: 2 }));
  assert.equal(controller.activeCount, 0);
  assert.equal(canvas.captures.size, 0);

  // blur 清理所有活跃触点
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 3, clientX: 20, clientY: 30 }));
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 4, clientX: 40, clientY: 50 }));
  canvas.ownerDocument.defaultView.dispatchEvent(new Event('blur'));
  assert.equal(controller.activeCount, 0);
  assert.equal(canvas.captures.size, 0);

  // scope.dispose() 清理剩余触点并移除监听
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 5, clientX: 20, clientY: 30 }));
  scope.dispose();
  assert.equal(controller.activeCount, 0);
  assert.equal(canvas.captures.size, 0);

  // dispose 后不再响应新触控
  canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 6, clientX: 20, clientY: 30 }));
  assert.equal(controller.activeCount, 0);

  assert.equal(upCount, 0);
  assert.deepEqual(cancelled, [
    { id: 1, reason: 'pointercancel' },
    { id: 2, reason: 'lostpointercapture' },
    { id: 3, reason: 'blur' },
    { id: 4, reason: 'blur' },
    { id: 5, reason: 'dispose' },
  ]);
});

test('computeVirtualStick applies radial deadzone and clamping', () => {
  const makePoint = (dx: number, dy: number): TouchPoint => ({
    pointerId: 1,
    x: 100 + dx,
    y: 100 + dy,
    startX: 100,
    startY: 100,
    deltaX: dx,
    deltaY: dy,
    isPrimary: true,
    pointerType: 'touch',
  });

  // 死区内返回零向量且 inactive
  const inside = computeVirtualStick(makePoint(10, 5), 100, 0.15);
  assert.deepEqual(inside, { x: 0, y: 0, magnitude: 0, active: false });

  // 超过最大半径时被钳制到单位圆
  const clamped = computeVirtualStick(makePoint(200, 0), 100, 0.15);
  assert.equal(clamped.active, true);
  assert.ok(Math.abs(clamped.x - 1) < 1e-6);
  assert.ok(Math.abs(clamped.y) < 1e-6);
  assert.ok(Math.abs(clamped.magnitude - 1) < 1e-6);

  // 对角线超界按径向归一化，模长为 1
  const diagonal = computeVirtualStick(makePoint(100, 100), 100, 0.15);
  assert.equal(diagonal.active, true);
  assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.y) - 1) < 1e-6);
  assert.ok(Math.abs(diagonal.x - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(diagonal.y - Math.SQRT1_2) < 1e-6);

  // 中间线性重映射：(0.575 - 0.15) / (1 - 0.15) = 0.5
  const mid = computeVirtualStick(makePoint(57.5, 0), 100, 0.15);
  assert.equal(mid.active, true);
  assert.ok(Math.abs(mid.x - 0.5) < 1e-6);
  assert.ok(Math.abs(mid.magnitude - 0.5) < 1e-6);

  // 非法半径安全回退
  assert.deepEqual(computeVirtualStick(makePoint(50, 0), 0), {
    x: 0,
    y: 0,
    magnitude: 0,
    active: false,
  });
});

test('GamepadInput applies radial deadzone and computes button edge transitions', () => {
  let currentPad: Gamepad | null = createMockGamepad({
    index: 0,
    axes: [0.1, 0.05, 1, 1],
    buttons: [],
  });

  const scope = new Scope();
  const target = new EventTarget();
  const gamepad = createGamepadInput(
    {
      deadzone: 0.2,
      buttonThreshold: 0.5,
      target,
      getGamepads: () => [currentPad],
    },
    scope,
  );

  // 第 1 帧：左摇杆在死区内，右摇杆斜向满偏被钳制到单位圆，按钮未按下
  const s1 = gamepad.poll();
  assert.equal(s1.connected, true);
  assert.equal(s1.index, 0);
  assert.deepEqual(s1.leftStick, { x: 0, y: 0, magnitude: 0 });
  assert.ok(Math.abs(s1.rightStick.magnitude - 1) < 1e-6);
  assert.ok(Math.abs(s1.rightStick.x - Math.SQRT1_2) < 1e-6);
  assert.equal(s1.buttons[StandardGamepadButton.A]?.down, false);

  // 第 2 帧：按下 A（数字）与 RT（模拟阈值 0.6 >= 0.5），左摇杆 x=0.6 -> (0.6-0.2)/0.8 = 0.5
  const b2: Array<{ pressed: boolean; value?: number }> = [];
  b2[StandardGamepadButton.A] = { pressed: true, value: 1 };
  b2[StandardGamepadButton.RT] = { pressed: false, value: 0.6 };
  currentPad = createMockGamepad({ index: 0, axes: [0.6, 0, 0, 0], buttons: b2 });

  const s2 = gamepad.poll();
  assert.ok(Math.abs(s2.leftStick.x - 0.5) < 1e-6);
  assert.equal(s2.buttons[StandardGamepadButton.A]?.pressed, true);
  assert.equal(s2.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(s2.buttons[StandardGamepadButton.A]?.released, false);
  assert.equal(s2.buttons[StandardGamepadButton.RT]?.pressed, true);
  assert.equal(s2.buttons[StandardGamepadButton.RT]?.down, true);

  // 第 3 帧：持续按住 A，松开 RT
  const b3: Array<{ pressed: boolean; value?: number }> = [];
  b3[StandardGamepadButton.A] = { pressed: true, value: 1 };
  b3[StandardGamepadButton.RT] = { pressed: false, value: 0.2 };
  currentPad = createMockGamepad({ index: 0, axes: [0, 0, 0, 0], buttons: b3 });

  const s3 = gamepad.poll();
  assert.equal(s3.buttons[StandardGamepadButton.A]?.pressed, false);
  assert.equal(s3.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(s3.buttons[StandardGamepadButton.A]?.released, false);
  assert.equal(s3.buttons[StandardGamepadButton.RT]?.pressed, false);
  assert.equal(s3.buttons[StandardGamepadButton.RT]?.down, false);
  assert.equal(s3.buttons[StandardGamepadButton.RT]?.released, true);

  // 第 4 帧：松开 A
  currentPad = createMockGamepad({ index: 0, axes: [0, 0, 0, 0], buttons: [] });
  const s4 = gamepad.poll();
  assert.equal(s4.buttons[StandardGamepadButton.A]?.pressed, false);
  assert.equal(s4.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(s4.buttons[StandardGamepadButton.A]?.released, true);
  assert.equal(s4.buttons[StandardGamepadButton.RT]?.released, false);

  scope.dispose();
});

test('GamepadInput handles hot-plug connect/disconnect and switches active pad cleanly', () => {
  const target = new EventTarget();
  const connectedEvents: Array<{ index: number; id: string }> = [];
  const disconnectedEvents: Array<{ index: number; id: string }> = [];
  let pads: Array<Gamepad | null> = [];

  const scope = new Scope();
  const gamepad = createGamepadInput(
    {
      target,
      getGamepads: () => pads,
      onConnect: (info) => connectedEvents.push(info),
      onDisconnect: (info) => disconnectedEvents.push(info),
    },
    scope,
  );

  const pad0 = createMockGamepad({ index: 0, id: 'Xbox Pad' });
  const pad1 = createMockGamepad({ index: 1, id: 'DualSense Pad' });

  pads = [pad0];
  target.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad0 }));
  assert.equal(gamepad.poll().index, 0);
  assert.equal(gamepad.poll().id, 'Xbox Pad');

  // 第二个手柄接入，仍锁定主手柄 0
  pads = [pad0, pad1];
  target.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad1 }));
  assert.equal(gamepad.poll().index, 0);

  // 主手柄 0 断开后自动切换到仍在连接的 pad1
  pads = [null, pad1];
  target.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: pad0 }));
  const switched = gamepad.poll();
  assert.equal(switched.connected, true);
  assert.equal(switched.index, 1);
  assert.equal(switched.id, 'DualSense Pad');

  assert.deepEqual(connectedEvents, [
    { index: 0, id: 'Xbox Pad' },
    { index: 1, id: 'DualSense Pad' },
  ]);
  assert.deepEqual(disconnectedEvents, [{ index: 0, id: 'Xbox Pad' }]);

  scope.dispose();
  // dispose 后事件监听已移除
  target.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: pad1 }));
  assert.equal(disconnectedEvents.length, 1);
});

test('GamepadInput setActive(false/true) clears held state and resumes without phantom presses', () => {
  const bPressed: Array<{ pressed: boolean; value?: number }> = [];
  bPressed[StandardGamepadButton.A] = { pressed: true, value: 1 };
  let pad = createMockGamepad({ index: 0, axes: [1, 0, 0, 0], buttons: bPressed });

  const gamepad = new GamepadInput({
    target: new EventTarget(),
    getGamepads: () => [pad],
  });

  // 激活状态按下 A
  const beforePause = gamepad.poll();
  assert.equal(beforePause.buttons[StandardGamepadButton.A]?.pressed, true);
  assert.equal(beforePause.buttons[StandardGamepadButton.A]?.down, true);

  // 暂停/失焦后应清零输入
  gamepad.setActive(false);
  const whilePaused = gamepad.poll();
  assert.equal(whilePaused.leftStick.magnitude, 0);
  assert.equal(whilePaused.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(whilePaused.buttons[StandardGamepadButton.A]?.pressed, false);
  assert.equal(whilePaused.buttons[StandardGamepadButton.A]?.released, false);

  // 恢复激活时 A 仍按住：不应产生幽灵 pressed
  gamepad.setActive(true);
  const afterResumeHeld = gamepad.poll();
  assert.equal(afterResumeHeld.buttons[StandardGamepadButton.A]?.down, true);
  assert.equal(afterResumeHeld.buttons[StandardGamepadButton.A]?.pressed, false);
  assert.equal(afterResumeHeld.buttons[StandardGamepadButton.A]?.released, false);

  // 再次暂停期间松开 A，恢复时也不应产生幽灵 released
  gamepad.setActive(false);
  pad = createMockGamepad({ index: 0, axes: [0, 0, 0, 0], buttons: [] });
  gamepad.setActive(true);
  const afterResumeReleased = gamepad.poll();
  assert.equal(afterResumeReleased.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(afterResumeReleased.buttons[StandardGamepadButton.A]?.pressed, false);
  assert.equal(afterResumeReleased.buttons[StandardGamepadButton.A]?.released, false);

  // 恢复后的新按下正常触发 pressed
  pad = createMockGamepad({ index: 0, axes: [0, 0, 0, 0], buttons: bPressed });
  const freshPress = gamepad.poll();
  assert.equal(freshPress.buttons[StandardGamepadButton.A]?.pressed, true);
  assert.equal(freshPress.buttons[StandardGamepadButton.A]?.down, true);

  gamepad.dispose();
});

test('GamepadInput falls back safely in Node/SSR when navigator.getGamepads is absent', () => {
  const gamepad = new GamepadInput({ target: new EventTarget() });
  const snapshot = gamepad.poll();
  assert.equal(snapshot.connected, false);
  assert.equal(snapshot.index, -1);
  assert.equal(snapshot.id, '');
  assert.deepEqual(snapshot.leftStick, { x: 0, y: 0, magnitude: 0 });
  assert.deepEqual(snapshot.rightStick, { x: 0, y: 0, magnitude: 0 });
  assert.equal(snapshot.buttons.length, 16);
  assert.equal(snapshot.buttons[StandardGamepadButton.A]?.down, false);
  gamepad.dispose();
});

test('GamepadInput degrades to neutral disconnected state when getGamepads throws SecurityError', () => {
  const bPressed: Array<{ pressed: boolean; value?: number }> = [];
  bPressed[StandardGamepadButton.A] = { pressed: true, value: 1 };
  let blocked = false;
  const pad = createMockGamepad({ index: 0, axes: [0.8, 0, 0, 0], buttons: bPressed });

  const gamepad = new GamepadInput({
    target: new EventTarget(),
    getGamepads: () => {
      if (blocked) throw new DOMException('Gamepad access denied', 'SecurityError');
      return [pad];
    },
  });

  const active = gamepad.poll();
  assert.equal(active.connected, true);
  assert.equal(active.buttons[StandardGamepadButton.A]?.down, true);

  blocked = true;
  const degraded = gamepad.poll();
  assert.equal(degraded.connected, false);
  assert.equal(degraded.index, -1);
  assert.equal(degraded.id, '');
  assert.deepEqual(degraded.leftStick, { x: 0, y: 0, magnitude: 0 });
  assert.equal(degraded.buttons[StandardGamepadButton.A]?.down, false);
  assert.equal(degraded.buttons[StandardGamepadButton.A]?.released, false);

  blocked = false;
  const recovered = gamepad.poll();
  assert.equal(recovered.connected, true);
  assert.equal(recovered.buttons[StandardGamepadButton.A]?.down, true);

  gamepad.dispose();
});
