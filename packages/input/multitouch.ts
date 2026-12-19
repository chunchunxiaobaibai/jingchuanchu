import type { Scope } from '@xiaobaibaifqy/jingchuanchu-core';

export type MultiTouchCancelReason = 'pointercancel' | 'lostpointercapture' | 'blur' | 'dispose';

export interface TouchPoint {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly startX: number;
  readonly startY: number;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly isPrimary: boolean;
  readonly pointerType: string;
}

export interface MultiTouchHandlers {
  /** Optional admission check before tracking and capturing a pointer. */
  accept?(event: PointerEvent): boolean;
  down?(point: TouchPoint, event: PointerEvent): void;
  move?(point: TouchPoint, event: PointerEvent): void;
  up?(point: TouchPoint, event: PointerEvent): void;
  cancel?(point: TouchPoint, event: Event, reason: MultiTouchCancelReason): void;
}

export interface MultiTouchController {
  readonly activeCount: number;
  getPoints(): readonly TouchPoint[];
  getPoint(pointerId: number): TouchPoint | undefined;
  clear(): void;
  dispose(): void;
}

export interface VirtualStickState {
  readonly x: number;
  readonly y: number;
  readonly magnitude: number;
  readonly active: boolean;
}

function toCanvasCoords(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  if (typeof canvas.getBoundingClientRect !== 'function') {
    return {
      x: Number.isFinite(clientX) ? clientX : 0,
      y: Number.isFinite(clientY) ? clientY : 0,
    };
  }
  const rect = canvas.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const scaleX =
    typeof canvas.width === 'number' && Number.isFinite(canvas.width) && canvas.width > 0
      ? canvas.width / rect.width
      : 1;
  const scaleY =
    typeof canvas.height === 'number' && Number.isFinite(canvas.height) && canvas.height > 0
      ? canvas.height / rect.height
      : 1;
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

function trySetPointerCapture(canvas: HTMLCanvasElement, pointerId: number): void {
  if (typeof canvas.setPointerCapture !== 'function') return;
  try {
    canvas.setPointerCapture(pointerId);
  } catch {
    // 合成事件或 happy-dom 环境下可能不支持真实指针捕获，忽略异常以保持事件流可用
  }
}

function tryReleasePointerCapture(canvas: HTMLCanvasElement, pointerId: number): void {
  if (
    typeof canvas.hasPointerCapture !== 'function' ||
    typeof canvas.releasePointerCapture !== 'function'
  ) {
    return;
  }
  try {
    if (canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
  } catch {
    // 画布已卸载或处于合成环境时忽略释放错误
  }
}

export function bindMultiTouch(
  canvas: HTMLCanvasElement,
  handlers: MultiTouchHandlers,
  scope: Scope,
): MultiTouchController {
  const points = new Map<number, TouchPoint>();
  let disposed = false;

  const cancelAll = (event: Event, reason: MultiTouchCancelReason): void => {
    if (!points.size) return;
    const active = [...points.values()];
    points.clear();
    const errors: unknown[] = [];
    for (const point of active) {
      try {
        handlers.cancel?.(point, event, reason);
      } catch (error) {
        errors.push(error);
      } finally {
        tryReleasePointerCapture(canvas, point.pointerId);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'MultiTouch cancel failed');
  };

  const onDown = (event: PointerEvent): void => {
    if (disposed) return;
    if (handlers.accept && !handlers.accept(event)) return;
    const { x, y } = toCanvasCoords(canvas, event.clientX ?? 0, event.clientY ?? 0);
    const point: TouchPoint = {
      pointerId: event.pointerId,
      x,
      y,
      startX: x,
      startY: y,
      deltaX: 0,
      deltaY: 0,
      isPrimary: Boolean(event.isPrimary),
      pointerType: event.pointerType || 'touch',
    };
    trySetPointerCapture(canvas, event.pointerId);
    points.set(event.pointerId, point);
    try {
      handlers.down?.(point, event);
    } catch (error) {
      points.delete(event.pointerId);
      tryReleasePointerCapture(canvas, event.pointerId);
      throw error;
    }
  };

  const onMove = (event: PointerEvent): void => {
    if (disposed) return;
    const prev = points.get(event.pointerId);
    if (!prev) return;
    const { x, y } = toCanvasCoords(canvas, event.clientX ?? 0, event.clientY ?? 0);
    const next: TouchPoint = {
      pointerId: event.pointerId,
      x,
      y,
      startX: prev.startX,
      startY: prev.startY,
      deltaX: x - prev.x,
      deltaY: y - prev.y,
      isPrimary: Boolean(event.isPrimary),
      pointerType: event.pointerType || prev.pointerType,
    };
    points.set(event.pointerId, next);
    handlers.move?.(next, event);
  };

  const onUp = (event: PointerEvent): void => {
    if (disposed) return;
    const prev = points.get(event.pointerId);
    if (!prev) return;
    const { x, y } = toCanvasCoords(canvas, event.clientX ?? 0, event.clientY ?? 0);
    const next: TouchPoint = {
      pointerId: event.pointerId,
      x,
      y,
      startX: prev.startX,
      startY: prev.startY,
      deltaX: x - prev.x,
      deltaY: y - prev.y,
      isPrimary: Boolean(event.isPrimary),
      pointerType: event.pointerType || prev.pointerType,
    };
    points.delete(event.pointerId);
    try {
      handlers.up?.(next, event);
    } finally {
      tryReleasePointerCapture(canvas, event.pointerId);
    }
  };

  const onCancel = (event: PointerEvent): void => {
    if (disposed) return;
    const prev = points.get(event.pointerId);
    if (!prev) return;
    points.delete(event.pointerId);
    const reason = event.type as 'pointercancel' | 'lostpointercapture';
    try {
      handlers.cancel?.(prev, event, reason);
    } finally {
      tryReleasePointerCapture(canvas, event.pointerId);
    }
  };

  const onBlur = (event: Event): void => {
    if (disposed) return;
    cancelAll(event, 'blur');
  };

  const listeners = [
    ['pointerdown', onDown],
    ['pointermove', onMove],
    ['pointerup', onUp],
    ['pointercancel', onCancel],
    ['lostpointercapture', onCancel],
  ] as const;

  for (const [name, callback] of listeners) {
    canvas.addEventListener(name, callback as EventListener);
  }
  const view = canvas.ownerDocument?.defaultView;
  view?.addEventListener('blur', onBlur);

  const controller: MultiTouchController = {
    get activeCount(): number {
      return points.size;
    },
    getPoints(): readonly TouchPoint[] {
      return [...points.values()];
    },
    getPoint(pointerId: number): TouchPoint | undefined {
      return points.get(pointerId);
    },
    clear(): void {
      const ids = [...points.keys()];
      points.clear();
      for (const id of ids) {
        tryReleasePointerCapture(canvas, id);
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const [name, callback] of listeners) {
        canvas.removeEventListener(name, callback as EventListener);
      }
      view?.removeEventListener('blur', onBlur);
      cancelAll(new Event('dispose'), 'dispose');
    },
  };

  scope.own(() => controller.dispose());
  return controller;
}

export function computeVirtualStick(
  point: TouchPoint,
  maxRadius: number,
  deadzone = 0.15,
): VirtualStickState {
  if (!Number.isFinite(maxRadius) || maxRadius <= 0) {
    return { x: 0, y: 0, magnitude: 0, active: false };
  }
  const dz = Number.isFinite(deadzone) ? Math.max(0, deadzone) : 0;
  if (dz >= 1) {
    return { x: 0, y: 0, magnitude: 0, active: false };
  }
  const dx = point.x - point.startX;
  const dy = point.y - point.startY;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) {
    return { x: 0, y: 0, magnitude: 0, active: false };
  }
  const rawMagnitude = Math.min(1, dist / maxRadius);
  if (rawMagnitude <= dz) {
    return { x: 0, y: 0, magnitude: 0, active: false };
  }
  const magnitude = Math.min(1, (rawMagnitude - dz) / (1 - dz));
  const nx = dx / dist;
  const ny = dy / dist;
  return {
    x: nx * magnitude,
    y: ny * magnitude,
    magnitude,
    active: true,
  };
}
