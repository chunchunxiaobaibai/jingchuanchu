import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  createActions,
  createViewport,
  defineActions,
  ActionError,
} from '@xiaobaibaifqy/jingchuanchu-app/application';

function fixture() {
  const window = new Window(),
    document = window.document as unknown as Document;
  const host = document.createElement('div'),
    canvas = document.createElement('canvas'),
    input = document.createElement('input'),
    button = document.createElement('button'),
    outside = document.createElement('input');
  host.append(canvas, input, button);
  document.body.append(host, outside);
  const captures = new Set<number>();
  let taken = 0;
  canvas.setPointerCapture = (id) => {
    captures.add(id);
    taken++;
  };
  canvas.hasPointerCapture = (id) => captures.has(id);
  canvas.releasePointerCapture = (id) => {
    captures.delete(id);
  };
  const scope = new Scope();
  const viewport = createViewport({
    canvas,
    width: 100,
    height: 50,
    scope,
    driver: {
      measure: () => ({ left: 10, top: 20, width: 200, height: 200, pixelRatio: 1 }),
      observe: () => () => {},
      apply() {},
    },
  });
  const definition = defineActions({
    moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'], preventDefault: true },
    fire: { kind: 'button', keys: ['Space'], pointer: 'primary', preventDefault: true },
  });
  const actions = createActions({ definition, canvas, viewport, scope });
  const key = (
    target: Element,
    type: string,
    code: string,
    extra: Pick<KeyboardEventInit, 'repeat' | 'isComposing' | 'keyCode' | 'ctrlKey'> = {},
  ) => {
    const event = new window.KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      code,
      ...extra,
    });
    target.dispatchEvent(event as unknown as Event);
    return event;
  };
  const pointer = (type: string, x = 110, y = 120, id = 1, primary = true) => {
    const event = new window.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: id,
      isPrimary: primary,
      button: 0,
    });
    canvas.dispatchEvent(event as unknown as Event);
    return event;
  };
  return {
    window,
    document,
    host,
    canvas,
    input,
    button,
    outside,
    scope,
    viewport,
    definition,
    actions,
    captures,
    key,
    pointer,
    taken: () => taken,
  };
}
const neutral = { down: false, pressed: false, released: false };

test('focused host keyboard and HUD virtual sources share snapshots without intercepting forms/shortcuts/IME', () => {
  const f = fixture();
  try {
    f.canvas.focus();
    assert.equal(f.key(f.canvas, 'keydown', 'KeyD').defaultPrevented, true);
    assert.equal(f.actions.read().axes.moveX, 1);
    f.key(f.canvas, 'keydown', 'Space');
    f.key(f.canvas, 'keyup', 'Space');
    assert.deepEqual(f.actions.read().buttons.fire, { down: false, pressed: true, released: true });
    assert.deepEqual(f.actions.read().buttons.fire, neutral);
    f.input.focus();
    assert.equal(f.actions.read().axes.moveX, 0);
    assert.equal(f.key(f.input, 'keydown', 'Space').defaultPrevented, false);
    f.actions.setVirtual('fire', true);
    assert.deepEqual(f.actions.read().buttons.fire, neutral);
    f.canvas.focus();
    f.key(f.canvas, 'keydown', 'Space', { repeat: true });
    assert.deepEqual(f.actions.read().buttons.fire, neutral);
    f.key(f.canvas, 'keydown', 'KeyD');
    f.canvas.dispatchEvent(
      new f.window.Event('compositionstart', { bubbles: true }) as unknown as Event,
    );
    assert.equal(f.actions.read().axes.moveX, 0);
    assert.equal(f.key(f.canvas, 'keydown', 'Space').defaultPrevented, false);
    f.canvas.dispatchEvent(
      new f.window.Event('compositionend', { bubbles: true }) as unknown as Event,
    );
    f.key(f.canvas, 'keydown', 'Space', { isComposing: true });
    f.key(f.canvas, 'keydown', 'Space', { keyCode: 229 });
    assert.deepEqual(f.actions.read().buttons.fire, neutral);
    assert.equal(f.key(f.canvas, 'keydown', 'KeyD', { ctrlKey: true }).defaultPrevented, false);
    f.button.focus();
    assert.equal(f.key(f.button, 'keydown', 'Space').defaultPrevented, false);
    f.actions.setVirtual('fire', true, 'hud');
    assert.equal(f.actions.read().buttons.fire.down, true);
    f.actions.setVirtual('fire', false, 'hud');
    assert.equal(f.actions.read().buttons.fire.released, true);
    f.outside.focus();
    assert.equal(f.key(f.outside, 'keydown', 'KeyD').defaultPrevented, false);
    assert.equal(f.actions.read().axes.moveX, 0);
  } finally {
    f.scope.dispose();
  }
});

test('primary pointer checks contain bounds before capture, maps drag and clears cancellation instead of synthesizing release', () => {
  const f = fixture();
  try {
    assert.equal(f.pointer('pointerdown', 110, 30).defaultPrevented, false);
    f.pointer('pointerdown', 110, 120, 2, false);
    assert.equal(f.taken(), 0);
    f.input.focus();
    assert.equal(f.pointer('pointerdown').defaultPrevented, true);
    assert.equal(f.document.activeElement, f.canvas);
    assert.deepEqual([...f.captures], [1]);
    let state = f.actions.read();
    assert.deepEqual(state.pointer.point, { x: 50, y: 25, inside: true });
    assert.equal(state.buttons.fire.pressed, true);
    f.pointer('pointerdown', 110, 120, 2);
    assert.equal(f.taken(), 1);
    f.pointer('pointermove', 250, 120);
    assert.equal(f.actions.read().pointer.down, true);
    f.pointer('pointerup', 250, 120);
    state = f.actions.read();
    assert.deepEqual(state.pointer.point, { x: 100, y: 25, inside: false });
    assert.equal(state.buttons.fire.released, true);
    assert.equal(f.captures.size, 0);
    for (const reason of ['pointercancel', 'lostpointercapture']) {
      f.pointer('pointerdown');
      f.actions.read();
      if (reason === 'lostpointercapture') f.captures.clear();
      f.pointer(reason);
      f.pointer('pointerup');
      assert.deepEqual(f.actions.read().buttons.fire, neutral);
      assert.equal(f.captures.size, 0);
    }
  } finally {
    f.scope.dispose();
  }
});

test('pause, blur, hidden document, editable focus and owner exit release capture and remove owned listeners/styles', () => {
  const f = fixture();
  let visibility = 'visible';
  Object.defineProperty(f.document, 'visibilityState', { get: () => visibility });
  const reset = () => {
    assert.equal(f.captures.size, 0);
    assert.deepEqual(f.actions.read().buttons.fire, neutral);
  };
  f.pointer('pointerdown');
  f.actions.setActive(false);
  reset();
  f.actions.setVirtual('fire', true);
  f.pointer('pointerdown');
  reset();
  f.actions.setActive(true);
  f.pointer('pointerdown');
  f.window.dispatchEvent(new f.window.Event('blur'));
  reset();
  f.window.dispatchEvent(new f.window.Event('focus'));
  f.pointer('pointerdown');
  visibility = 'hidden';
  f.document.dispatchEvent(new f.window.Event('visibilitychange') as unknown as Event);
  reset();
  visibility = 'visible';
  f.pointer('pointerdown');
  f.input.focus();
  reset();
  f.pointer('pointerdown');
  assert.equal(f.canvas.style.getPropertyValue('touch-action'), 'none');
  f.scope.dispose();
  f.actions.dispose();
  assert.equal(f.actions.disposed, true);
  assert.equal(f.captures.size, 0);
  assert.equal(f.canvas.hasAttribute('tabindex'), false);
  assert.equal(f.canvas.style.getPropertyValue('touch-action'), '');
  const taken = f.taken();
  f.pointer('pointerdown');
  f.key(f.canvas, 'keydown', 'Space');
  assert.equal(f.taken(), taken);
  assert.throws(() => f.actions.read(), ActionError);
  assert.throws(() => f.actions.setVirtual('fire', true), ActionError);
});

test('duplicate ownership and closed scopes reject cleanly; manual disposal permits reuse and preserves external changes', () => {
  const f = fixture();
  try {
    assert.throws(
      () =>
        createActions({
          definition: f.definition,
          canvas: f.canvas,
          viewport: f.viewport,
          scope: new Scope(),
        }),
      ActionError,
    );
    f.canvas.setAttribute('tabindex', '5');
    f.canvas.style.setProperty('touch-action', 'pan-y', 'important');
    f.actions.dispose();
    assert.equal(f.canvas.getAttribute('tabindex'), '5');
    assert.equal(f.canvas.style.getPropertyValue('touch-action'), 'pan-y');
    const closed = new Scope();
    closed.dispose();
    assert.throws(
      () =>
        createActions({
          definition: f.definition,
          canvas: f.canvas,
          viewport: f.viewport,
          scope: closed,
        }),
      ActionError,
    );
    const scope = new Scope();
    const next = createActions({
      definition: f.definition,
      canvas: f.canvas,
      viewport: f.viewport,
      scope,
    });
    scope.dispose();
    assert.equal(next.disposed, true);
    assert.equal(f.canvas.getAttribute('tabindex'), '5');
    assert.equal(f.canvas.style.getPropertyValue('touch-action'), 'pan-y');
    assert.equal(f.canvas.style.getPropertyPriority('touch-action'), 'important');
  } finally {
    f.scope.dispose();
  }
});

function createMockPad(options: {
  index: number;
  id?: string;
  connected?: boolean;
  mapping?: GamepadMappingType;
  axes?: number[];
  buttons?: Record<number, { pressed: boolean; value?: number }>;
}): Gamepad {
  const buttons: GamepadButton[] = [];
  for (let i = 0; i < 16; i++) {
    const raw = options.buttons?.[i];
    const pressed = raw?.pressed ?? false;
    const value = raw?.value ?? (pressed ? 1 : 0);
    buttons.push({ pressed, touched: pressed || value > 0, value });
  }
  return {
    id: options.id ?? `Standard Pad ${options.index}`,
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

test('secondary pointer tracks originating pointerId, clears on cancel/lostpointercapture/blur without clobbering other sources or point on external pointerup', () => {
  const window = new Window(),
    document = window.document as unknown as Document;
  const host = document.createElement('div'),
    canvas = document.createElement('canvas');
  host.append(canvas);
  document.body.append(host);
  const captures = new Set<number>();
  canvas.setPointerCapture = (id) => {
    captures.add(id);
  };
  canvas.hasPointerCapture = (id) => captures.has(id);
  canvas.releasePointerCapture = (id) => {
    captures.delete(id);
  };
  const scope = new Scope();
  const viewport = createViewport({
    canvas,
    width: 100,
    height: 50,
    scope,
    driver: {
      measure: () => ({ left: 10, top: 20, width: 200, height: 200, pixelRatio: 1 }),
      observe: () => () => {},
      apply() {},
    },
  });
  const definition = defineActions({
    moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'] },
    aim: { kind: 'button', keys: ['KeyQ'], pointer: 'secondary', preventDefault: true },
  });
  const actions = createActions({ definition, canvas, viewport, scope });
  const dispatchPtr = (
    target: EventTarget,
    type: string,
    init: { clientX?: number; clientY?: number; pointerId?: number; isPrimary?: boolean; button?: number } = {},
  ) => {
    const event = new window.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: init.clientX ?? 110,
      clientY: init.clientY ?? 120,
      pointerId: init.pointerId ?? 5,
      isPrimary: init.isPrimary ?? true,
      button: init.button ?? 2,
    });
    target.dispatchEvent(event as unknown as Event);
    return event;
  };
  try {
    canvas.focus();
    // 按住键盘移动并按下画布右键
    canvas.dispatchEvent(
      new window.KeyboardEvent('keydown', { bubbles: true, code: 'KeyD' }) as unknown as Event,
    );
    assert.equal(dispatchPtr(canvas, 'pointerdown').defaultPrevented, true);
    assert.deepEqual([...captures], [5]);
    const pressed = actions.read();
    assert.deepEqual(pressed.buttons.aim, { down: true, pressed: true, released: false });
    assert.deepEqual(pressed.pointer.point, { x: 50, y: 25, inside: true });

    // 来自画布外无关 pointerId 的右键抬起不能释放或改写 pointer.point
    dispatchPtr(document.body, 'pointerup', { clientX: 500, clientY: 500, pointerId: 99, button: 2 });
    const afterUnrelatedUp = actions.read();
    assert.equal(afterUnrelatedUp.buttons.aim.down, true);
    assert.deepEqual(afterUnrelatedUp.pointer.point, { x: 50, y: 25, inside: true });

    // pointercancel 仅清除右键来源，保持键盘 moveX 不受影响
    dispatchPtr(canvas, 'pointercancel', { pointerId: 5 });
    assert.equal(captures.size, 0);
    const afterCancel = actions.read();
    assert.deepEqual(afterCancel.buttons.aim, neutral);
    assert.equal(afterCancel.axes.moveX, 1);

    // 清空后，向 document.body 发送右键抬起不得改写 pointer.point
    actions.clear();
    assert.equal(actions.read().pointer.point, null);
    dispatchPtr(document.body, 'pointerup', { clientX: 250, clientY: 110, pointerId: 5, button: 2 });
    assert.equal(actions.read().pointer.point, null);

    // 键盘 KeyQ 与右键同时按下时，lostpointercapture 仅取消右键，保留 KeyQ 按住状态
    canvas.dispatchEvent(
      new window.KeyboardEvent('keydown', { bubbles: true, code: 'KeyQ' }) as unknown as Event,
    );
    dispatchPtr(canvas, 'pointerdown', { pointerId: 7 });
    actions.read();
    captures.clear();
    dispatchPtr(canvas, 'lostpointercapture', { pointerId: 7 });
    assert.equal(actions.read().buttons.aim.down, true);

    // blur 释放右键捕获并清空状态
    dispatchPtr(canvas, 'pointerdown', { pointerId: 8 });
    assert.equal(captures.has(8), true);
    window.dispatchEvent(new window.Event('blur'));
    assert.equal(captures.size, 0);
    assert.deepEqual(actions.read().buttons.aim, neutral);
  } finally {
    scope.dispose();
  }
});

test('gamepad polling respects binding/focus gating, standard-only selection, 0.2 per-axis deadzone, and SecurityError safety', () => {
  const f = fixture();
  let pollCount = 0;
  try {
    // 未声明手柄绑定时不轮询 getGamepads
    const plainScope = new Scope();
    const plainCanvas = f.document.createElement('canvas');
    f.host.append(plainCanvas);
    const plainViewport = createViewport({
      canvas: plainCanvas,
      width: 100,
      height: 50,
      scope: plainScope,
      driver: {
        measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
        observe: () => () => {},
        apply() {},
      },
    });
    const plainActions = createActions({
      definition: f.definition,
      canvas: plainCanvas,
      viewport: plainViewport,
      scope: plainScope,
      getGamepads: () => {
        pollCount++;
        return [];
      },
    });
    plainCanvas.focus();
    plainActions.read();
    assert.equal(pollCount, 0);
    plainScope.dispose();

    // 声明手柄绑定：仅在活动且 Canvas 持有焦点时查询
    const gpScope = new Scope();
    const gpCanvas = f.document.createElement('canvas');
    f.host.append(gpCanvas);
    const gpViewport = createViewport({
      canvas: gpCanvas,
      width: 100,
      height: 50,
      scope: gpScope,
      driver: {
        measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
        observe: () => () => {},
        apply() {},
      },
    });
    let pads: readonly (Gamepad | null)[] | null = [];
    let throwSecurity = false;
    const gpDef = defineActions({
      moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'], gamepad: { axis: 'leftX' } },
      moveY: { kind: 'axis', negative: [], positive: [], gamepad: { axis: 'leftY' } },
      jump: { kind: 'button', keys: ['Space'], gamepad: { button: 'south' } },
      dash: { kind: 'button', gamepad: [1, 2] },
    });
    const gpActions = createActions({
      definition: gpDef,
      canvas: gpCanvas,
      viewport: gpViewport,
      scope: gpScope,
      getGamepads: () => {
        pollCount++;
        if (throwSecurity) throw new DOMException('Blocked by policy', 'SecurityError');
        return pads;
      },
    });

    // 未聚焦 Canvas 时不轮询
    f.button.focus();
    gpActions.read();
    assert.equal(pollCount, 0);

    // 聚焦 Canvas，仅存在非标准设备时忽略并保持中性
    gpCanvas.focus();
    pads = [
      createMockPad({
        index: 0,
        mapping: '',
        axes: [1, 1, 0, 0],
        buttons: { 0: { pressed: true } },
      }),
    ];
    const nonStandard = gpActions.read();
    assert.equal(pollCount, 1);
    assert.equal(nonStandard.axes.moveX, 0);
    assert.deepEqual(nonStandard.buttons.jump, neutral);

    // 稀疏列表中选取索引最低的标准设备（先中性取得设备）
    const pad0Neutral = createMockPad({ index: 0, axes: [0, 0, 0, 0] });
    const pad2 = createMockPad({ index: 2, axes: [-1, 0, 0, 0] });
    pads = [null, pad2, pad0Neutral];
    gpActions.read();

    // 验证每轴 0.2 死区：(0.18, 0.6) -> (0, 0.5)，且锁定在 pad0 不被 pad1 抢占
    const pad0Active = createMockPad({
      index: 0,
      axes: [0.18, 0.6, 0, 0],
      buttons: { 0: { pressed: true }, 2: { pressed: true } },
    });
    const pad1 = createMockPad({ index: 1, axes: [-1, -1, 0, 0] });
    pads = [pad0Active, pad1];
    const active = gpActions.read();
    assert.equal(active.axes.moveX, 0);
    assert.ok(Math.abs(active.axes.moveY - 0.5) < 1e-6);
    assert.deepEqual(active.buttons.jump, { down: true, pressed: true, released: false });
    assert.deepEqual(active.buttons.dash, { down: true, pressed: true, released: false });

    // getGamepads 抛出 SecurityError 时安全降级为中性
    throwSecurity = true;
    const blocked = gpActions.read();
    assert.equal(blocked.axes.moveX, 0);
    assert.equal(blocked.axes.moveY, 0);
    assert.equal(blocked.buttons.jump.down, false);
    assert.equal(blocked.buttons.dash.down, false);
    gpScope.dispose();
  } finally {
    f.scope.dispose();
  }
});

test('gamepad merges with keyboard, keeps keyboard held on disconnect, and requires neutral return after acquisition/pause/blur', () => {
  const f = fixture();
  const gpScope = new Scope();
  const gpCanvas = f.document.createElement('canvas');
  f.host.append(gpCanvas);
  const gpViewport = createViewport({
    canvas: gpCanvas,
    width: 100,
    height: 50,
    scope: gpScope,
    driver: {
      measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
      observe: () => () => {},
      apply() {},
    },
  });
  let pads: readonly (Gamepad | null)[] = [
    createMockPad({ index: 0, axes: [0.8, 0, 0, 0], buttons: { 0: { pressed: true } } }),
  ];
  const gpDef = defineActions({
    moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'], gamepad: { axis: 'leftX' } },
    jump: { kind: 'button', keys: ['Space'], gamepad: { button: 'south' } },
  });
  const gpActions = createActions({
    definition: gpDef,
    canvas: gpCanvas,
    viewport: gpViewport,
    scope: gpScope,
    getGamepads: () => pads,
  });
  try {
    gpCanvas.focus();
    // 初次取得设备时已偏离中性的摇杆与按键必须先回中性
    assert.equal(gpActions.read().axes.moveX, 0);
    assert.deepEqual(gpActions.read().buttons.jump, neutral);

    // 回到中性后再输入才生效
    pads = [createMockPad({ index: 0, axes: [0, 0, 0, 0] })];
    gpActions.read();
    pads = [createMockPad({ index: 0, axes: [-0.6, 0, 0, 0], buttons: { 0: { pressed: true } } })];
    f.key(gpCanvas, 'keydown', 'KeyD');
    f.key(gpCanvas, 'keydown', 'Space');
    const merged = gpActions.read();
    assert.ok(Math.abs(merged.axes.moveX - 0.5) < 1e-6);
    assert.deepEqual(merged.buttons.jump, { down: true, pressed: true, released: false });

    // 拔掉手柄时仅清理手柄来源，键盘按住的 Space 与 KeyD 保持有效
    pads = [null];
    const disconnected = gpActions.read();
    assert.equal(disconnected.axes.moveX, 1);
    assert.deepEqual(disconnected.buttons.jump, { down: true, pressed: false, released: false });

    // 松开键盘，重连中性手柄并按下 jump
    f.key(gpCanvas, 'keyup', 'KeyD');
    f.key(gpCanvas, 'keyup', 'Space');
    gpActions.read();
    pads = [createMockPad({ index: 0, axes: [0, 0, 0, 0] })];
    gpActions.read();
    pads = [createMockPad({ index: 0, axes: [1, 0, 0, 0], buttons: { 0: { pressed: true } } })];
    assert.equal(gpActions.read().buttons.jump.down, true);

    // 暂停后恢复时，持续按住的手柄控件须先回中性再产生新输入
    gpActions.setActive(false);
    assert.deepEqual(gpActions.read().buttons.jump, neutral);
    gpActions.setActive(true);
    const resumed = gpActions.read();
    assert.equal(resumed.axes.moveX, 0);
    assert.deepEqual(resumed.buttons.jump, neutral);
    assert.equal(gpActions.read().buttons.jump.down, false);

    pads = [createMockPad({ index: 0, axes: [0.1, 0, 0, 0] })];
    gpActions.read();
    pads = [createMockPad({ index: 0, axes: [0.6, 0, 0, 0], buttons: { 0: { pressed: true } } })];
    const afterNeutral = gpActions.read();
    assert.ok(Math.abs(afterNeutral.axes.moveX - 0.5) < 1e-6);
    assert.deepEqual(afterNeutral.buttons.jump, { down: true, pressed: true, released: false });

    // 焦点切至 HUD 按钮时清空手柄并保留 HUD 虚拟输入；切回 Canvas 后仍按住的手柄须先回中性
    f.button.focus();
    gpActions.setVirtual('jump', true, 'hud');
    assert.equal(gpActions.read().buttons.jump.down, true);
    gpActions.setVirtual('jump', false, 'hud');
    gpActions.read();
    gpCanvas.focus();
    assert.equal(gpActions.read().axes.moveX, 0);
    assert.deepEqual(gpActions.read().buttons.jump, neutral);
  } finally {
    gpScope.dispose();
    f.scope.dispose();
  }
});
