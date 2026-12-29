import {
  Cancellation,
  type CancellationSignal,
  type Scope,
} from '@xiaobaibaifqy/jingchuanchu-core';

export interface AbortSignalBridge {
  readonly signal: AbortSignal;
  dispose(): void;
}

export interface CancellationSignalBridge {
  readonly signal: CancellationSignal;
  dispose(): void;
}

function cancelWithReason(cancellation: Cancellation, reason: unknown): void {
  if (reason === undefined) cancellation.cancel();
  else cancellation.cancel(reason);
}

/**
 * 将引擎 CancellationSignal 桥接为原生 AbortSignal。
 * 返回显式 dispose()，以便在完整响应体读取完成后再解绑监听，避免过早释放或监听泄漏。
 */
export function toAbortSignal(signal: CancellationSignal): AbortSignalBridge {
  const controller = new AbortController();
  const abort = (): void => {
    if (!controller.signal.aborted) {
      if (signal.reason === undefined) controller.abort();
      else controller.abort(signal.reason);
    }
  };
  if (signal.aborted) {
    abort();
    return Object.freeze({
      signal: controller.signal,
      dispose() {},
    });
  }
  let disposed = false;
  const off = signal.subscribe(abort);
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    off();
  };
  return Object.freeze({
    signal: controller.signal,
    dispose,
  });
}

/**
 * 将原生 AbortSignal 桥接为引擎 CancellationSignal。
 * 传入 scope 时会自动随 Scope 释放解绑 abort 事件监听。
 */
export function fromAbortSignal(
  abortSignal: AbortSignal,
  scope?: Scope,
): CancellationSignalBridge {
  const cancellation = new Cancellation();
  let disposed = false;
  let listening = false;
  const onAbort = (): void => {
    listening = false;
    cancelWithReason(cancellation, abortSignal.reason);
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (listening) {
      listening = false;
      abortSignal.removeEventListener('abort', onAbort);
    }
  };
  if (abortSignal.aborted) {
    cancelWithReason(cancellation, abortSignal.reason);
  } else {
    scope?.own(dispose);
    // Scope 若已处于 disposed 状态，dispose() 会立即执行，此时跳过注册监听。
    if (!disposed) {
      listening = true;
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  }
  return Object.freeze({
    signal: cancellation,
    dispose,
  });
}
