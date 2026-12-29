import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { GamepadManager } from '@xiaobaibaifqy/jingchuanchu-input/gamepad';
import {
  ActionError,
  ActionSampler,
  defineActions,
  type BindingProfile,
} from '../packages/app/runtime/input-actions.js';
import { createActions } from '../packages/app/runtime/browser-actions.js';
import { createViewport } from '../packages/app/runtime/viewport.js';

const neutral = { down: false, pressed: false, released: false };

function createDomFixture() {
  const window = new Window();
  const document = window.document as unknown as Document;
  const host = document.createElement('div');
  const canvas = document.createElement('canvas');
  const button = document.createElement('button');
  const input = document.createElement('input');
  const outside = document.createElement('input');
  host.append(canvas, button, input);
  document.body.append(host, outside);
  const scope = new Scope();
  const viewport = createViewport({
    canvas,
    width: 100,
    height: 50,
    scope,
    driver: {
      measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
      observe: () => () => {},
      apply() {},
    },
  });
  const key = (target: EventTarget, type: string, code: string) => {
    const event = new window.KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      code,
    });
    target.dispatchEvent(event as unknown as Event);
    return event;
  };
  return { window, document, host, canvas, button, input, outside, scope, viewport, key };
}

function createMockPad(options: {
  index: number;
  id?: string;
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
    id: options.id ?? `Pad-${options.index}`,
    index: options.index,
    connected: true,
    mapping: options.mapping ?? 'standard',
    axes: options.axes ?? [0, 0, 0, 0],
    buttons,
    timestamp: 0,
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

test('H11: ActionSampler.sample(tick)/read(tick) shares one frozen snapshot per tick and snapshot() never clears edges', () => {
  const sampler = new ActionSampler(
    defineActions({
      moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'] },
      jump: { kind: 'button', keys: ['Space'] },
    }),
  );

  // 首次采样前调用 snapshot() 返回中性快照且不吞掉待消费边沿
  sampler.setKey('Space', true);
  assert.deepEqual(sampler.snapshot().buttons.jump, neutral);

  const tick1A = sampler.sample(1);
  const tick1B = sampler.read(1);
  const tick1C = sampler.snapshot();
  assert.equal(tick1A, tick1B);
  assert.equal(tick1A, tick1C);
  assert.deepEqual(tick1A.buttons.jump, { down: true, pressed: true, released: false });
  assert.ok(Object.isFrozen(tick1A));
  assert.ok(Object.isFrozen(tick1A.buttons.jump));

  // 同 tick 内新到达的输入不会污染当前 tick 快照，会在下一 tick 生效
  sampler.setKey('KeyD', true);
  sampler.setKey('Space', false);
  assert.equal(sampler.read(1), tick1A);
  assert.deepEqual(sampler.snapshot().buttons.jump, { down: true, pressed: true, released: false });
  assert.equal(sampler.snapshot().axes.moveX, 0);

  const tick2 = sampler.sample(2);
  assert.notEqual(tick2, tick1A);
  assert.equal(tick2.axes.moveX, 1);
  assert.deepEqual(tick2.buttons.jump, { down: false, pressed: false, released: true });

  // 不传 tick 保持旧消费语义，并同步更新 snapshot()
  sampler.setKey('Space', true);
  const legacyFirst = sampler.read();
  assert.equal(legacyFirst.buttons.jump.pressed, true);
  assert.equal(sampler.snapshot(), legacyFirst);
  const legacySecond = sampler.read();
  assert.equal(legacySecond.buttons.jump.pressed, false);

  assert.throws(() => sampler.sample(Number.NaN), ActionError);
  sampler.dispose();
});

test('H11: createActions polls GamepadManager once per tick and supports isolated multi-slot sharing + POV', () => {
  const f = createDomFixture();
  const canvas2 = f.document.createElement('canvas');
  f.host.append(canvas2);
  const viewport2 = createViewport({
    canvas: canvas2,
    width: 100,
    height: 50,
    scope: f.scope,
    driver: {
      measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
      observe: () => () => {},
      apply() {},
    },
  });

  let pollCount = 0;
  let pads: readonly (Gamepad | null)[] = [
    createMockPad({ index: 0, id: 'P1' }),
    createMockPad({ index: 1, id: 'P2' }),
  ];
  const manager = new GamepadManager({
    maxSlots: 4,
    deadzone: 0,
    buttonThreshold: 0.5,
    target: null,
    getGamepads: () => {
      pollCount++;
      return pads;
    },
  });

  const def = defineActions({
    jump: { kind: 'button', gamepad: 'south' },
  });
  const p1 = createActions({
    definition: def,
    canvas: f.canvas,
    viewport: f.viewport,
    scope: f.scope,
    focusPolicy: 'active-scene',
    gamepadManager: manager,
    gamepadSlot: 0,
  });
  const p2 = createActions({
    definition: def,
    canvas: canvas2,
    viewport: viewport2,
    scope: f.scope,
    focusPolicy: 'active-scene',
    gamepadManager: manager,
    gamepadSlot: 1,
  });

  try {
    // 初始中性接入
    p1.read(1);
    p2.read(1);
    assert.equal(pollCount, 1);

    // 同一 tick 多玩家 + 多消费者仅调用一次 getGamepads，边沿完全一致
    pads = [
      createMockPad({ index: 0, id: 'P1', buttons: { 0: { pressed: true } } }),
      createMockPad({ index: 1, id: 'P2', buttons: { 0: { pressed: true } } }),
    ];
    const p1Tick2A = p1.read(2);
    const p1Tick2B = p1.sample(2);
    const p1Tick2C = p1.snapshot();
    const p2Tick2 = p2.read(2);
    assert.equal(pollCount, 2);
    assert.equal(p1Tick2A, p1Tick2B);
    assert.equal(p1Tick2A, p1Tick2C);
    assert.deepEqual(p1Tick2A.buttons.jump, { down: true, pressed: true, released: false });
    assert.deepEqual(p2Tick2.buttons.jump, { down: true, pressed: true, released: false });

    // 拔掉 P1 不影响 P2 槽位绑定
    pads = [null, createMockPad({ index: 1, id: 'P2', buttons: { 0: { pressed: true } } })];
    assert.deepEqual(p1.read(3).buttons.jump, { down: false, pressed: false, released: true });
    assert.deepEqual(p2.read(3).buttons.jump, { down: true, pressed: false, released: false });
    assert.equal(pollCount, 3);

    // POV 非标手柄配置通过 GamepadManager 映射至 Dpad
    const povCanvas = f.document.createElement('canvas');
    f.host.append(povCanvas);
    const povViewport = createViewport({
      canvas: povCanvas,
      width: 100,
      height: 50,
      scope: f.scope,
      driver: {
        measure: () => ({ left: 0, top: 0, width: 100, height: 50, pixelRatio: 1 }),
        observe: () => () => {},
        apply() {},
      },
    });
    let povPads: readonly (Gamepad | null)[] = [
      createMockPad({
        index: 0,
        id: 'DirectInput Arcade',
        mapping: '',
        axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 3.2857],
      }),
    ];
    const povActions = createActions({
      definition: defineActions({
        up: { kind: 'button', gamepad: 'dpadUp' },
      }),
      canvas: povCanvas,
      viewport: povViewport,
      scope: f.scope,
      focusPolicy: 'active-scene',
      pov: true,
      getGamepads: () => povPads,
    });
    povActions.read(1);
    povPads = [
      createMockPad({
        index: 0,
        id: 'DirectInput Arcade',
        mapping: '',
        axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, -1],
      }),
    ];
    assert.deepEqual(povActions.read(2).buttons.up, { down: true, pressed: true, released: false });
  } finally {
    manager.dispose();
    f.scope.dispose();
  }
});

test('ADR-11: rebind applies atomically on next fixed tick with keyboard/axis neutral gate and no ghost edges', () => {
  const def = defineActions({
    moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'] },
    jump: { kind: 'button', keys: ['Space'], pointer: 'primary' },
  });
  const sampler = new ActionSampler(def);

  // 第 1 步按住 Space 与未绑定的 KeyK
  sampler.setKey('Space', true);
  sampler.setKey('KeyK', true);
  const t1 = sampler.sample(1);
  assert.deepEqual(t1.buttons.jump, { down: true, pressed: true, released: false });

  // tick 1 内改键：不污染当前 tick 1 快照，静态定义保持深冻结不变
  sampler.rebind('jump', { keys: ['KeyK'] });
  assert.equal(sampler.read(1), t1);
  assert.deepEqual(def.entries.jump.keys, ['Space']);
  assert.ok(Object.isFrozen(def.entries.jump));

  // tick 2 边界生效：旧 Space 松开不产生幽灵 released；已按下的新 KeyK 被中性门控拦截
  const t2 = sampler.sample(2);
  assert.deepEqual(t2.buttons.jump, neutral);

  // 松开 KeyK 解除门控，不产生幽灵 released
  sampler.setKey('KeyK', false);
  assert.deepEqual(sampler.sample(3).buttons.jump, neutral);

  // 再次按下 KeyK 正常触发 pressed
  sampler.setKey('KeyK', true);
  assert.deepEqual(sampler.sample(4).buttons.jump, { down: true, pressed: true, released: false });

  // 保留已按住的 KeyK 同时追加已按住的 KeyL：KeyK 不断开，KeyL 被门控
  sampler.setKey('KeyL', true);
  sampler.rebind('jump', { keys: ['KeyK', 'KeyL'] });
  assert.deepEqual(sampler.sample(5).buttons.jump, { down: true, pressed: false, released: false });
  sampler.setKey('KeyK', false);
  assert.deepEqual(sampler.sample(6).buttons.jump, { down: false, pressed: false, released: true });
  sampler.setKey('KeyL', false);
  assert.deepEqual(sampler.sample(7).buttons.jump, neutral);
  sampler.setKey('KeyL', true);
  assert.deepEqual(sampler.sample(8).buttons.jump, { down: true, pressed: true, released: false });

  // 轴动作改键中性门控
  sampler.setKey('KeyO', true);
  sampler.rebind('moveX', { positive: ['KeyO'] });
  assert.equal(sampler.sample(9).axes.moveX, 0);
  sampler.setKey('KeyO', false);
  assert.equal(sampler.sample(10).axes.moveX, 0);
  sampler.setKey('KeyO', true);
  assert.equal(sampler.sample(11).axes.moveX, 1);

  // resetBindings 在下一 tick 边界恢复静态定义
  sampler.resetBindings();
  assert.equal(sampler.read(11).axes.moveX, 1);
  assert.equal(sampler.sample(12).axes.moveX, 0);
  sampler.dispose();
});

test('ADR-11: applyProfile validates atomically, exportProfile round-trips JSON safely, and preserves special names', () => {
  const def = defineActions({
    ['__proto__']: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'] },
    constructor: { kind: 'button', keys: ['Space'], gamepad: 'south' },
  });
  const sampler = new ActionSampler(def);
  sampler.rebind('constructor', { keys: ['KeyZ'], gamepad: null });
  const exported = sampler.exportProfile();
  assert.equal(exported.version, 1);
  assert.ok(Object.isFrozen(exported));
  assert.ok(Object.isFrozen(exported.bindings));

  const parsed = JSON.parse(JSON.stringify(exported)) as BindingProfile;
  assert.equal(parsed.bindings['constructor']?.kind, 'button');
  assert.equal((parsed.bindings['constructor'] as { gamepad?: unknown }).gamepad, null);

  // 无效配置整体拒绝，不污染既有绑定
  assert.throws(
    () =>
      sampler.applyProfile({
        version: 1,
        bindings: {
          constructor: { keys: ['KeyX'] },
          missing: { keys: ['KeyY'] },
        },
      }),
    ActionError,
  );
  assert.deepEqual(
    (sampler.exportProfile().bindings['constructor'] as { keys?: readonly string[] }).keys,
    ['KeyZ'],
  );
  assert.throws(
    () => sampler.rebind('constructor', { negative: ['KeyA'] } as never),
    ActionError,
  );

  // 回放 JSON 导出的配置至新实例，验证 null 清除语义不复活默认值
  const restored = new ActionSampler(def);
  restored.applyProfile(parsed);
  restored.sample(1);
  restored.setKey('Space', true);
  assert.deepEqual(restored.sample(2).buttons.constructor, neutral);
  restored.setKey('KeyZ', true);
  assert.deepEqual(restored.sample(3).buttons.constructor, {
    down: true,
    pressed: true,
    released: false,
  });
  assert.equal(
    (restored.exportProfile().bindings['constructor'] as { gamepad?: unknown }).gamepad,
    null,
  );
  sampler.dispose();
  restored.dispose();
});

test('ADR-11: createActions gamepad rebind applies neutral gate per physical control and updates preventDefault', () => {
  const f = createDomFixture();
  let pads: readonly (Gamepad | null)[] = [createMockPad({ index: 0 })];
  const actions = createActions({
    definition: defineActions({
      moveX: { kind: 'axis', negative: ['KeyA'], positive: ['KeyD'], gamepad: { axis: 'leftX' } },
      jump: { kind: 'button', keys: ['Space'], gamepad: 'south' },
    }),
    canvas: f.canvas,
    viewport: f.viewport,
    scope: f.scope,
    getGamepads: () => pads,
  });

  try {
    f.canvas.focus();
    actions.read(1);

    // 按住未绑定的 east(1) 与 rightX(2)，再将动作改绑过去
    pads = [
      createMockPad({
        index: 0,
        axes: [0, 0, 0.8, 0],
        buttons: { 1: { pressed: true } },
      }),
    ];
    actions.read(2);
    actions.rebind('jump', { keys: ['KeyJ'], gamepad: 'east', preventDefault: true });
    actions.rebind('moveX', { gamepad: { axis: 'rightX' } });

    // tick 3 边界切换并门控已按住的 east 与 rightX
    const t3 = actions.read(3);
    assert.equal(t3.axes.moveX, 0);
    assert.deepEqual(t3.buttons.jump, neutral);

    // 新绑定的 preventDefault 在生效后拦截 KeyJ
    assert.equal(f.key(f.canvas, 'keydown', 'KeyJ').defaultPrevented, true);
    assert.deepEqual(actions.read(4).buttons.jump, { down: true, pressed: true, released: false });
    f.key(f.canvas, 'keyup', 'KeyJ');
    assert.deepEqual(actions.read(5).buttons.jump, { down: false, pressed: false, released: true });

    // 手柄回到中性解除门控，不产生幽灵 released
    pads = [createMockPad({ index: 0, axes: [0, 0, 0, 0] })];
    const t6 = actions.read(6);
    assert.equal(t6.axes.moveX, 0);
    assert.deepEqual(t6.buttons.jump, neutral);

    // 再次按下 east 与推动 rightX 正常生效
    pads = [
      createMockPad({
        index: 0,
        axes: [0, 0, 0.6, 0],
        buttons: { 1: { pressed: true } },
      }),
    ];
    const t7 = actions.read(7);
    assert.ok(Math.abs(t7.axes.moveX - 0.5) < 1e-6);
    assert.deepEqual(t7.buttons.jump, { down: true, pressed: true, released: false });

    // 改绑至未按住的 west(2) 时下一次按下立即可用，不误吞
    actions.rebind('jump', { gamepad: 'west' });
    assert.deepEqual(actions.read(8).buttons.jump, neutral);
    pads = [createMockPad({ index: 0, buttons: { 2: { pressed: true } } })];
    assert.deepEqual(actions.read(9).buttons.jump, { down: true, pressed: true, released: false });
  } finally {
    f.scope.dispose();
  }
});

test('InputFocusPolicy supports canvas, active-scene, manual and rejects invalid values', () => {
  const f = createDomFixture();
  const def = defineActions({
    jump: { kind: 'button', keys: ['Space'], gamepad: 'south' },
  });
  let pollCount = 0;
  let pads: readonly (Gamepad | null)[] = [createMockPad({ index: 0 })];

  try {
    assert.throws(
      () =>
        createActions({
          definition: def,
          canvas: f.canvas,
          viewport: f.viewport,
          scope: new Scope(),
          focusPolicy: 'invalid' as never,
        }),
      ActionError,
    );

    // 1. canvas 策略：焦点离开 canvas 到 host 内 button 时清空输入并拦截键盘
    const canvasScope = new Scope();
    const canvasActions = createActions({
      definition: def,
      canvas: f.canvas,
      viewport: f.viewport,
      scope: canvasScope,
      focusPolicy: 'canvas',
    });
    assert.equal(canvasActions.focusPolicy, 'canvas');
    f.canvas.focus();
    f.key(f.canvas, 'keydown', 'Space');
    assert.equal(canvasActions.read(1).buttons.jump.down, true);
    f.button.focus();
    assert.equal(canvasActions.read(2).buttons.jump.down, false);
    f.key(f.canvas, 'keydown', 'Space');
    assert.equal(canvasActions.read(3).buttons.jump.down, false);
    canvasScope.dispose();

    // 2. active-scene 策略：焦点在 button 时仍允许键盘与手柄；isSceneActive=false 或进入 input 时拦截
    const sceneScope = new Scope();
    let active = true;
    const sceneActions = createActions({
      definition: def,
      canvas: f.canvas,
      viewport: f.viewport,
      scope: sceneScope,
      focusPolicy: 'active-scene',
      isSceneActive: () => active,
      getGamepads: () => {
        pollCount++;
        return pads;
      },
    });
    assert.equal(sceneActions.focusPolicy, 'active-scene');
    f.button.focus();
    sceneActions.read(1);
    assert.equal(pollCount, 1);
    pads = [createMockPad({ index: 0, buttons: { 0: { pressed: true } } })];
    assert.equal(sceneActions.read(2).buttons.jump.down, true);
    f.input.focus();
    assert.equal(sceneActions.read(3).buttons.jump.down, false);
    f.button.focus();
    active = false;
    f.key(f.document.body, 'keydown', 'Space');
    assert.equal(sceneActions.read(4).buttons.jump.down, false);
    sceneScope.dispose();

    // 3. manual 策略：忽略 blur 与外部 input 焦点，仅由 setActive 控制
    const manualScope = new Scope();
    const manualActions = createActions({
      definition: def,
      canvas: f.canvas,
      viewport: f.viewport,
      scope: manualScope,
      focusPolicy: 'manual',
    });
    assert.equal(manualActions.focusPolicy, 'manual');
    f.outside.focus();
    f.window.dispatchEvent(new f.window.Event('blur'));
    f.key(f.outside, 'keydown', 'Space');
    assert.equal(manualActions.read(1).buttons.jump.down, true);
    manualActions.setActive(false);
    assert.equal(manualActions.read(2).buttons.jump.down, false);
    manualScope.dispose();
  } finally {
    f.scope.dispose();
  }
});
