import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  bindPointerLock,
  type PointerLockDelta,
} from '../packages/input/pointer-lock.js';

class MockDocument extends EventTarget {
  pointerLockElement: unknown = null;
  hidden = false;
  visibilityState: DocumentVisibilityState = 'visible';
  defaultView = new EventTarget();
  exitCalls = 0;
  exitImpl?: () => unknown;

  exitPointerLock(): unknown {
    this.exitCalls += 1;
    if (this.exitImpl) {
      return this.exitImpl();
    }
    this.pointerLockElement = null;
    this.dispatchEvent(new Event('pointerlockchange'));
    return undefined;
  }
}

class MockCanvas extends EventTarget {
  ownerDocument: MockDocument | null;
  requestCalls = 0;
  wheelListenerOptions: Array<boolean | AddEventListenerOptions | undefined> = [];
  requestImpl?: () => unknown;

  constructor(doc: MockDocument | null = new MockDocument()) {
    super();
    this.ownerDocument = doc;
  }

  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (type === 'wheel') {
      this.wheelListenerOptions.push(options);
    }
    super.addEventListener(type, callback, options);
  }

  requestPointerLock(): unknown {
    this.requestCalls += 1;
    if (this.requestImpl) {
      return this.requestImpl();
    }
    if (this.ownerDocument) {
      this.ownerDocument.pointerLockElement = this;
      this.ownerDocument.dispatchEvent(new Event('pointerlockchange'));
    }
    return undefined;
  }
}

function createMouseMoveEvent(movementX: number, movementY: number): MouseEvent {
  return Object.assign(new Event('mousemove'), {
    movementX,
    movementY,
  }) as unknown as MouseEvent;
}

function createWheelEvent(deltaY: number): WheelEvent {
  return Object.assign(new Event('wheel', { cancelable: true }), {
    deltaY,
  }) as unknown as WheelEvent;
}

test('bindPointerLock handles request/exit, pointerlockchange state, and onLockChange callback', async () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();
  const lockStates: boolean[] = [];

  const controller = bindPointerLock(
    canvas as unknown as HTMLCanvasElement,
    {
      onLockChange: (locked) => lockStates.push(locked),
    },
    scope,
  );

  assert.equal(controller.locked, false);

  // 未锁定时调用 exit() 不应触发 document.exitPointerLock
  controller.exit();
  assert.equal(doc.exitCalls, 0);

  // 其他元素获得 pointerLock 不应误触发本画布的锁定回调
  doc.pointerLockElement = {};
  doc.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(controller.locked, false);
  assert.deepEqual(lockStates, []);

  // 请求锁定（同步 void 返回）
  assert.equal(controller.request(), true);
  assert.equal(canvas.requestCalls, 1);
  assert.equal(controller.locked, true);
  assert.deepEqual(lockStates, [true]);

  // 重复触发相同状态的 pointerlockchange 不重复通知
  doc.dispatchEvent(new Event('pointerlockchange'));
  assert.deepEqual(lockStates, [true]);

  // 退出锁定
  controller.exit();
  assert.equal(doc.exitCalls, 1);
  assert.equal(controller.locked, false);
  assert.deepEqual(lockStates, [true, false]);

  // 异步 Promise 拒绝的 requestPointerLock 不应导致未处理 Promise Rejection
  let unhandledFired = false;
  const onUnhandled = (): void => {
    unhandledFired = true;
  };
  process.once('unhandledRejection', onUnhandled);
  try {
    canvas.requestImpl = () => Promise.reject(new Error('NotAllowedError'));
    assert.equal(controller.request(), true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(unhandledFired, false);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  scope.dispose();
});

test('bindPointerLock accumulates mousemove deltas with sensitivity, maxDelta spike clamping, and ignores unlocked moves', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();
  const moveLog: PointerLockDelta[] = [];

  const controller = bindPointerLock(
    canvas as unknown as HTMLCanvasElement,
    {
      onMove: (delta) => moveLog.push(delta),
    },
    scope,
    { sensitivity: 0.5, maxDelta: 100 },
  );

  // 未锁定时 mousemove 应被完全忽略
  doc.dispatchEvent(createMouseMoveEvent(20, -10));
  assert.deepEqual(moveLog, []);
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });

  // 锁定后正常累计并按 sensitivity 缩放
  controller.request();
  doc.dispatchEvent(createMouseMoveEvent(20, -10));
  doc.dispatchEvent(createMouseMoveEvent(10, 30));

  // 超出 maxDelta=100 的尖峰应被钳制到 ±100 再乘 sensitivity=0.5 -> ±50
  doc.dispatchEvent(createMouseMoveEvent(1200, -900));

  // 非有限值安全归一化为 0
  doc.dispatchEvent(createMouseMoveEvent(Number.NaN, Number.POSITIVE_INFINITY));

  assert.deepEqual(moveLog, [
    { dx: 10, dy: -5 },
    { dx: 5, dy: 15 },
    { dx: 50, dy: -50 },
    { dx: 0, dy: 0 },
  ]);

  assert.deepEqual(controller.consumeDelta(), { dx: 65, dy: -40 });
  // consumeDelta 后应归零
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });

  // 解锁后清除未消费的残留增量，且后续 mousemove 再次被忽略
  doc.dispatchEvent(createMouseMoveEvent(40, 20));
  controller.exit();
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });

  doc.dispatchEvent(createMouseMoveEvent(30, 30));
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(moveLog.length, 5);

  scope.dispose();
});

test('bindPointerLock uses default maxDelta=250 to clamp browser spikes', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();

  const controller = bindPointerLock(canvas as unknown as HTMLCanvasElement, {}, scope);
  controller.request();

  doc.dispatchEvent(createMouseMoveEvent(800, -600));
  assert.deepEqual(controller.consumeDelta(), { dx: 250, dy: -250 });

  scope.dispose();
});

test('bindPointerLock accumulates wheel deltas, respects preventWheelDefault, and resets on consumeWheel', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();
  const wheelLog: number[] = [];

  // 默认 preventWheelDefault = true，监听器 passive 应为 false
  const controller = bindPointerLock(
    canvas as unknown as HTMLCanvasElement,
    {
      onWheel: (deltaY) => wheelLog.push(deltaY),
    },
    scope,
  );

  assert.deepEqual(canvas.wheelListenerOptions[0], { passive: false });

  const w1 = createWheelEvent(120);
  const w2 = createWheelEvent(-45);
  canvas.dispatchEvent(w1);
  canvas.dispatchEvent(w2);

  assert.equal(w1.defaultPrevented, true);
  assert.equal(w2.defaultPrevented, true);
  assert.deepEqual(wheelLog, [120, -45]);
  assert.equal(controller.consumeWheel(), 75);
  assert.equal(controller.consumeWheel(), 0);

  scope.dispose();

  // preventWheelDefault = false 时 passive 应为 true 且不调用 preventDefault
  const canvasPassive = new MockCanvas(doc);
  const scope2 = new Scope();
  const controller2 = bindPointerLock(
    canvasPassive as unknown as HTMLCanvasElement,
    {},
    scope2,
    { preventWheelDefault: false },
  );

  assert.deepEqual(canvasPassive.wheelListenerOptions[0], { passive: true });
  const w3 = createWheelEvent(60);
  canvasPassive.dispatchEvent(w3);
  assert.equal(w3.defaultPrevented, false);
  assert.equal(controller2.consumeWheel(), 60);

  scope2.dispose();
});

test('bindPointerLock clears accumulated deltas on blur, visibilitychange (when hidden), and clear()', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();

  const controller = bindPointerLock(canvas as unknown as HTMLCanvasElement, {}, scope);
  controller.request();

  // window blur 清空鼠标与滚轮累计值
  doc.dispatchEvent(createMouseMoveEvent(15, 25));
  canvas.dispatchEvent(createWheelEvent(100));
  doc.defaultView.dispatchEvent(new Event('blur'));
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);

  // visibilitychange 为 visible 时不应清空
  doc.dispatchEvent(createMouseMoveEvent(12, 18));
  canvas.dispatchEvent(createWheelEvent(80));
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(controller.consumeDelta(), { dx: 12, dy: 18 });
  assert.equal(controller.consumeWheel(), 80);

  // visibilitychange 变为 hidden 时清空累计值
  doc.dispatchEvent(createMouseMoveEvent(12, 18));
  canvas.dispatchEvent(createWheelEvent(80));
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);

  // 手动 clear() 清空累计值
  doc.dispatchEvent(createMouseMoveEvent(5, 6));
  canvas.dispatchEvent(createWheelEvent(30));
  controller.clear();
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);

  scope.dispose();
});

test('bindPointerLock forwards pointerlockerror to onError callback', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();
  const errors: Event[] = [];

  bindPointerLock(
    canvas as unknown as HTMLCanvasElement,
    {
      onError: (event) => errors.push(event),
    },
    scope,
  );

  const errEvent = new Event('pointerlockerror');
  doc.dispatchEvent(errEvent);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], errEvent);

  scope.dispose();
});

test('scope.dispose() removes all listeners, exits active lock, and disables future requests', () => {
  const doc = new MockDocument();
  const canvas = new MockCanvas(doc);
  const scope = new Scope();
  let lockChanges = 0;
  let moves = 0;
  let wheels = 0;
  let errors = 0;

  const controller = bindPointerLock(
    canvas as unknown as HTMLCanvasElement,
    {
      onLockChange: () => lockChanges++,
      onMove: () => moves++,
      onWheel: () => wheels++,
      onError: () => errors++,
    },
    scope,
  );

  controller.request();
  doc.dispatchEvent(createMouseMoveEvent(10, 10));
  canvas.dispatchEvent(createWheelEvent(50));
  assert.equal(controller.locked, true);
  assert.equal(lockChanges, 1);

  scope.dispose();

  // dispose 应退出当前画布的指针锁定并清零状态，且不触发回调
  assert.equal(doc.exitCalls, 1);
  assert.equal(doc.pointerLockElement, null);
  assert.equal(controller.locked, false);
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);

  // dispose 后不再响应任何事件或 request()
  assert.equal(controller.request(), false);
  doc.pointerLockElement = canvas;
  doc.dispatchEvent(new Event('pointerlockchange'));
  doc.dispatchEvent(createMouseMoveEvent(20, 20));
  canvas.dispatchEvent(createWheelEvent(100));
  doc.dispatchEvent(new Event('pointerlockerror'));

  assert.equal(lockChanges, 1);
  assert.equal(moves, 1);
  assert.equal(wheels, 1);
  assert.equal(errors, 0);
  assert.equal(controller.locked, false);
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);
});

test('bindPointerLock degrades safely in Node/SSR environments lacking requestPointerLock and document APIs', () => {
  const bareCanvas = new EventTarget();
  const scope = new Scope();

  const controller = bindPointerLock(
    bareCanvas as unknown as HTMLCanvasElement,
    {},
    scope,
  );

  assert.equal(controller.locked, false);
  assert.equal(controller.request(), false);
  controller.exit();
  assert.deepEqual(controller.consumeDelta(), { dx: 0, dy: 0 });
  assert.equal(controller.consumeWheel(), 0);

  // wheel 仍可在最小化 EventTarget 上工作
  bareCanvas.dispatchEvent(createWheelEvent(40));
  assert.equal(controller.consumeWheel(), 40);

  scope.dispose();
});

test('bindPointerLock cleans up previously attached listeners without exiting pointer lock if setup throws', () => {
  const trackListeners = (target: EventTarget): Set<string> => {
    const active = new Set<string>();
    const origAdd = target.addEventListener.bind(target);
    const origRemove = target.removeEventListener.bind(target);
    target.addEventListener = (type, listener, options) => {
      origAdd(type, listener, options);
      active.add(type);
    };
    target.removeEventListener = (type, listener, options) => {
      origRemove(type, listener, options);
      active.delete(type);
    };
    return active;
  };

  // 场景 1：事件监听注册中途抛错（blur 注册失败）
  const doc1 = new MockDocument();
  const canvas1 = new MockCanvas(doc1);
  doc1.pointerLockElement = canvas1;
  const scope1 = new Scope();

  const activeDoc1 = trackListeners(doc1);
  const activeCanvas1 = trackListeners(canvas1);

  let callbacks = 0;
  doc1.defaultView.addEventListener = () => {
    throw new Error('blur registration failed');
  };

  assert.throws(
    () =>
      bindPointerLock(
        canvas1 as unknown as HTMLCanvasElement,
        {
          onLockChange: () => callbacks++,
          onMove: () => callbacks++,
          onWheel: () => callbacks++,
          onError: () => callbacks++,
        },
        scope1,
      ),
    /blur registration failed/,
  );

  // 已挂载的 document/canvas 监听应全部清理，且不调用 exitPointerLock
  assert.equal(doc1.exitCalls, 0);
  assert.equal(activeDoc1.size, 0);
  assert.equal(activeCanvas1.size, 0);
  doc1.dispatchEvent(createMouseMoveEvent(10, 10));
  doc1.dispatchEvent(new Event('pointerlockerror'));
  canvas1.dispatchEvent(createWheelEvent(60));
  doc1.pointerLockElement = null;
  doc1.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(callbacks, 0);
  scope1.dispose();

  // 场景 2：scope.own 抛错时同样回滚所有监听且不调用 exitPointerLock
  const doc2 = new MockDocument();
  const canvas2 = new MockCanvas(doc2);
  doc2.pointerLockElement = canvas2;
  const activeDoc2 = trackListeners(doc2);
  const activeCanvas2 = trackListeners(canvas2);
  const activeView2 = trackListeners(doc2.defaultView);
  const brokenScope = {
    own(): never {
      throw new Error('scope.own failed');
    },
  } as unknown as Scope;

  let callbacks2 = 0;
  assert.throws(
    () =>
      bindPointerLock(
        canvas2 as unknown as HTMLCanvasElement,
        {
          onLockChange: () => callbacks2++,
          onMove: () => callbacks2++,
          onWheel: () => callbacks2++,
          onError: () => callbacks2++,
        },
        brokenScope,
      ),
    /scope\.own failed/,
  );

  assert.equal(doc2.exitCalls, 0);
  assert.equal(activeDoc2.size, 0);
  assert.equal(activeCanvas2.size, 0);
  assert.equal(activeView2.size, 0);
  doc2.dispatchEvent(createMouseMoveEvent(10, 10));
  doc2.dispatchEvent(new Event('pointerlockerror'));
  canvas2.dispatchEvent(createWheelEvent(60));
  doc2.pointerLockElement = null;
  doc2.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(callbacks2, 0);
});
