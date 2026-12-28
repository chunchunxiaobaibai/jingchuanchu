import type { Scope } from '@xiaobaibaifqy/jingchuanchu-core';

export interface PointerLockDelta {
  readonly dx: number;
  readonly dy: number;
}

export interface PointerLockHandlers {
  onLockChange?(locked: boolean): void;
  onMove?(delta: PointerLockDelta, event: MouseEvent): void;
  onWheel?(deltaY: number, event: WheelEvent): void;
  onError?(event: Event): void;
}

export interface PointerLockOptions {
  readonly sensitivity?: number;
  readonly preventWheelDefault?: boolean;
  readonly maxDelta?: number;
}

export interface PointerLockController {
  readonly locked: boolean;
  request(): boolean;
  exit(): void;
  consumeDelta(): PointerLockDelta;
  consumeWheel(): number;
  clear(): void;
  dispose(): void;
}

const DEFAULT_SENSITIVITY = 1;
const DEFAULT_MAX_DELTA = 250;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function clampFinite(value: unknown, maxAbs: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value > maxAbs) return maxAbs;
  if (value < -maxAbs) return -maxAbs;
  return normalizeZero(value);
}

function suppressRejection(value: unknown): void {
  if (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  ) {
    // 现代浏览器的 Pointer Lock API 可能返回 Promise，吸收拒绝避免未处理异常；错误由 pointerlockerror 通知
    void (value as PromiseLike<unknown>).then(undefined, () => {});
  }
}

function canListen(target: unknown): target is EventTarget {
  return (
    target !== null &&
    target !== undefined &&
    typeof (target as EventTarget).addEventListener === 'function' &&
    typeof (target as EventTarget).removeEventListener === 'function'
  );
}

export function bindPointerLock(
  canvas: HTMLCanvasElement,
  handlers: PointerLockHandlers,
  scope: Scope,
  options?: PointerLockOptions,
): PointerLockController {
  const sensitivity =
    typeof options?.sensitivity === 'number' && Number.isFinite(options.sensitivity)
      ? options.sensitivity
      : DEFAULT_SENSITIVITY;
  const maxDelta =
    typeof options?.maxDelta === 'number' &&
    Number.isFinite(options.maxDelta) &&
    options.maxDelta > 0
      ? options.maxDelta
      : DEFAULT_MAX_DELTA;
  const preventWheelDefault = options?.preventWheelDefault ?? true;

  const doc = canvas.ownerDocument ?? null;
  const docTarget = canListen(doc) ? doc : null;
  const view = doc?.defaultView ?? null;
  const viewTarget = canListen(view) ? view : null;
  const canvasTarget = canListen(canvas) ? canvas : null;

  let disposed = false;
  let accumDx = 0;
  let accumDy = 0;
  let accumWheel = 0;
  let listeningMove = false;

  const isCanvasLocked = (): boolean => {
    if (!doc) return false;
    return doc.pointerLockElement === canvas;
  };

  let locked = isCanvasLocked();

  const clearDeltas = (): void => {
    accumDx = 0;
    accumDy = 0;
    accumWheel = 0;
  };

  const tryExitPointerLock = (): void => {
    if (!doc || !isCanvasLocked() || typeof doc.exitPointerLock !== 'function') return;
    try {
      const result: unknown = doc.exitPointerLock();
      suppressRejection(result);
    } catch {
      // 合成环境或文档脱离时忽略退出异常
    }
  };

  const onMouseMove = (event: Event): void => {
    if (disposed || !locked || !isCanvasLocked()) return;
    const mouse = event as MouseEvent;
    // 先对浏览器偶发的 movementX/Y 尖峰做钳制，再乘以灵敏度，避免低灵敏度场景下尖峰穿透
    const rawX = clampFinite(mouse.movementX, maxDelta);
    const rawY = clampFinite(mouse.movementY, maxDelta);
    const scaledX = rawX * sensitivity;
    const scaledY = rawY * sensitivity;
    const dx = Number.isFinite(scaledX) ? normalizeZero(scaledX) : 0;
    const dy = Number.isFinite(scaledY) ? normalizeZero(scaledY) : 0;
    accumDx = normalizeZero(accumDx + dx);
    accumDy = normalizeZero(accumDy + dy);
    handlers.onMove?.({ dx, dy }, mouse);
  };

  const attachMoveListener = (): void => {
    if (listeningMove || !docTarget) return;
    docTarget.addEventListener('mousemove', onMouseMove);
    listeningMove = true;
  };

  const detachMoveListener = (): void => {
    if (!listeningMove || !docTarget) return;
    docTarget.removeEventListener('mousemove', onMouseMove);
    listeningMove = false;
  };

  const onLockChange = (): void => {
    if (disposed) return;
    const nextLocked = isCanvasLocked();
    if (nextLocked === locked) return;
    locked = nextLocked;
    if (locked) {
      attachMoveListener();
    } else {
      detachMoveListener();
      clearDeltas();
    }
    handlers.onLockChange?.(locked);
  };

  const onLockError = (event: Event): void => {
    if (disposed) return;
    handlers.onError?.(event);
  };

  const onWheel = (event: Event): void => {
    if (disposed) return;
    const wheel = event as WheelEvent;
    if (preventWheelDefault && typeof wheel.preventDefault === 'function') {
      wheel.preventDefault();
    }
    const deltaY =
      typeof wheel.deltaY === 'number' && Number.isFinite(wheel.deltaY)
        ? normalizeZero(wheel.deltaY)
        : 0;
    accumWheel = normalizeZero(accumWheel + deltaY);
    handlers.onWheel?.(deltaY, wheel);
  };

  const onBlur = (): void => {
    if (disposed) return;
    clearDeltas();
  };

  const onVisibilityChange = (): void => {
    if (disposed || !doc) return;
    if (doc.hidden === true || doc.visibilityState === 'hidden') {
      clearDeltas();
    }
  };

  const removeListeners = (): void => {
    detachMoveListener();
    if (docTarget) {
      docTarget.removeEventListener('pointerlockchange', onLockChange);
      docTarget.removeEventListener('pointerlockerror', onLockError);
      docTarget.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (canvasTarget) {
      canvasTarget.removeEventListener('wheel', onWheel);
    }
    if (viewTarget) {
      viewTarget.removeEventListener('blur', onBlur);
    }
  };

  const controller: PointerLockController = {
    get locked(): boolean {
      return disposed ? false : locked;
    },
    request(): boolean {
      if (disposed || typeof canvas.requestPointerLock !== 'function') return false;
      try {
        const result: unknown = canvas.requestPointerLock();
        suppressRejection(result);
        return true;
      } catch {
        return false;
      }
    },
    exit(): void {
      if (disposed) return;
      tryExitPointerLock();
    },
    consumeDelta(): PointerLockDelta {
      const delta: PointerLockDelta = { dx: accumDx, dy: accumDy };
      accumDx = 0;
      accumDy = 0;
      return delta;
    },
    consumeWheel(): number {
      const wheel = accumWheel;
      accumWheel = 0;
      return wheel;
    },
    clear(): void {
      clearDeltas();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      locked = false;
      removeListeners();
      clearDeltas();
      tryExitPointerLock();
    },
  };

  // 初始化注册或 scope 托管中途抛错时回滚已挂载监听，且不主动退出外部既有 pointerLock
  try {
    if (docTarget) {
      docTarget.addEventListener('pointerlockchange', onLockChange);
      docTarget.addEventListener('pointerlockerror', onLockError);
      docTarget.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (locked) {
      attachMoveListener();
    }
    if (canvasTarget) {
      canvasTarget.addEventListener('wheel', onWheel, { passive: !preventWheelDefault });
    }
    if (viewTarget) {
      viewTarget.addEventListener('blur', onBlur);
    }
    scope.own(() => controller.dispose());
  } catch (error) {
    disposed = true;
    locked = false;
    removeListeners();
    throw error;
  }

  return controller;
}
