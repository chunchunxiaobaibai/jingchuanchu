import type { CancellationSignal } from '@xiaobaibaifqy/jingchuanchu-core';
import { toAbortSignal } from './cancellation.js';

export type BrowserAssetKind = 'image' | 'atlas' | 'audio' | 'binary' | 'text' | 'json';

export interface BrowserAssetEntry {
  readonly kind: BrowserAssetKind;
  readonly url: string;
  readonly optional?: boolean;
}

export interface BrowserAssetImage<Source = object> {
  readonly source: Source;
  readonly width: number;
  readonly height: number;
}

export interface BrowserImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface BrowserImageElementLike {
  src: string;
  onload: ((event: Event) => unknown) | null;
  onerror: ((event: Event | string) => unknown) | null;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly width?: number;
  readonly height?: number;
}

export interface BrowserUrlApiLike {
  createObjectURL(object: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface BrowserAssetTransportOptions {
  readonly fetch?: typeof globalThis.fetch;
  /** 传 null 可显式禁用 createImageBitmap 并直接回退到 Image。 */
  readonly createImageBitmap?: ((blob: Blob) => Promise<BrowserImageBitmapLike>) | null;
  /** 传 null 可显式禁用 Image 回退。 */
  readonly createImage?: (() => BrowserImageElementLike) | null;
  readonly URL?: BrowserUrlApiLike;
}

/** 结构兼容 app 包 AssetTransport，避免 browser 反向依赖 app。 */
export interface BrowserAssetTransport {
  load(entry: BrowserAssetEntry, signal: CancellationSignal): Promise<unknown>;
  release(entry: BrowserAssetEntry, raw: unknown): void;
}

function isValidImageDimensions(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
}

function safeCloseBitmap(bitmap: BrowserImageBitmapLike): void {
  try {
    bitmap.close();
  } catch {
    // 取消或重复释放路径以主错误为准，忽略底层已关闭位图的清理异常。
  }
}

function resolveFetch(options: BrowserAssetTransportOptions): typeof globalThis.fetch {
  if (options.fetch) return options.fetch;
  if (typeof globalThis.fetch === 'function') {
    return (input, init) => globalThis.fetch(input, init);
  }
  throw new Error('fetch is not available in this environment');
}

function resolveCreateImageBitmap(
  options: BrowserAssetTransportOptions,
): ((blob: Blob) => Promise<BrowserImageBitmapLike>) | undefined {
  if (options.createImageBitmap === null) return undefined;
  if (options.createImageBitmap) return options.createImageBitmap;
  if (typeof globalThis.createImageBitmap === 'function') {
    return (blob) => globalThis.createImageBitmap(blob);
  }
  return undefined;
}

function resolveCreateImage(
  options: BrowserAssetTransportOptions,
): (() => BrowserImageElementLike) | undefined {
  if (options.createImage === null) return undefined;
  if (options.createImage) return options.createImage;
  if (typeof Image === 'function') {
    return () => new Image();
  }
  return undefined;
}

function resolveUrlApi(options: BrowserAssetTransportOptions): BrowserUrlApiLike | undefined {
  if (options.URL) return options.URL;
  if (
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    return URL;
  }
  return undefined;
}

async function fetchOk(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  abortSignal: AbortSignal,
  signal: CancellationSignal,
): Promise<Response> {
  const response = await fetchImpl(url, { signal: abortSignal });
  signal.throwIfAborted();
  if (!response.ok) {
    throw new Error(`Failed to fetch asset "${url}": HTTP ${response.status}`);
  }
  return response;
}

function loadImageWithElement(
  blob: Blob,
  url: string,
  signal: CancellationSignal,
  createImage: () => BrowserImageElementLike,
  urlApi: BrowserUrlApiLike,
): Promise<BrowserAssetImage<BrowserImageElementLike>> {
  signal.throwIfAborted();
  const objectUrl = urlApi.createObjectURL(blob);
  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    urlApi.revokeObjectURL(objectUrl);
  };
  let image: BrowserImageElementLike;
  try {
    image = createImage();
  } catch (error) {
    revoke();
    return Promise.reject(error);
  }
  return new Promise<BrowserAssetImage<BrowserImageElementLike>>((resolve, reject) => {
    let settled = false;
    let offAbort = (): void => {};
    const cleanup = (): void => {
      offAbort();
      image.onload = null;
      image.onerror = null;
      revoke();
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    offAbort = signal.subscribe(() => {
      if (settled) return;
      image.src = '';
      fail(signal.reason);
    });
    if (settled) return;
    image.onload = () => {
      if (settled) return;
      if (signal.aborted) {
        fail(signal.reason);
        return;
      }
      const width = image.naturalWidth || image.width || 0;
      const height = image.naturalHeight || image.height || 0;
      if (!isValidImageDimensions(width, height)) {
        fail(new Error(`Decoded image "${url}" has invalid dimensions: ${width}x${height}`));
        return;
      }
      settled = true;
      cleanup();
      resolve(Object.freeze({ source: image, width, height }));
    };
    image.onerror = (event) => {
      fail(
        event instanceof Error
          ? event
          : new Error(`Failed to decode image "${url}"`, event !== undefined ? { cause: event } : undefined),
      );
    };
    try {
      image.src = objectUrl;
    } catch (error) {
      fail(error);
    }
  });
}

/**
 * 创建开箱即用的浏览器资源传输层，支持 image/atlas/audio/binary/text/json。
 * 图片优先走 createImageBitmap 并可回退 Image，取消与释放时自动回收 bitmap 与 object URL。
 */
export function createBrowserAssetTransport(
  options: BrowserAssetTransportOptions = {},
): BrowserAssetTransport {
  const createdBitmaps = new WeakSet<BrowserImageBitmapLike>();
  const decodeImage = async (
    blob: Blob,
    url: string,
    signal: CancellationSignal,
  ): Promise<BrowserAssetImage<object>> => {
    const createBitmap = resolveCreateImageBitmap(options);
    const createImage = resolveCreateImage(options);
    const urlApi = resolveUrlApi(options);
    let bitmapError: unknown;
    let hasBitmapError = false;
    if (createBitmap) {
      try {
        const bitmap = await createBitmap(blob);
        if (signal.aborted) {
          safeCloseBitmap(bitmap);
          signal.throwIfAborted();
        }
        if (!isValidImageDimensions(bitmap.width, bitmap.height)) {
          safeCloseBitmap(bitmap);
          throw new Error(
            `Decoded image bitmap "${url}" has invalid dimensions: ${bitmap.width}x${bitmap.height}`,
          );
        }
        createdBitmaps.add(bitmap);
        return Object.freeze({ source: bitmap, width: bitmap.width, height: bitmap.height });
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        bitmapError = error;
        hasBitmapError = true;
      }
    }
    if (createImage && urlApi) {
      return loadImageWithElement(blob, url, signal, createImage, urlApi);
    }
    if (hasBitmapError) throw bitmapError;
    throw new Error('Neither createImageBitmap nor Image + URL.createObjectURL is available');
  };

  return Object.freeze({
    async load(entry: BrowserAssetEntry, signal: CancellationSignal): Promise<unknown> {
      signal.throwIfAborted();
      const fetchImpl = resolveFetch(options);
      const bridge = toAbortSignal(signal);
      try {
        const response = await fetchOk(fetchImpl, entry.url, bridge.signal, signal);
        switch (entry.kind) {
          case 'image':
          case 'atlas': {
            const blob = await response.blob();
            signal.throwIfAborted();
            return await decodeImage(blob, entry.url, signal);
          }
          case 'audio':
          case 'binary': {
            const buffer = await response.arrayBuffer();
            signal.throwIfAborted();
            return buffer;
          }
          case 'text': {
            const text = await response.text();
            signal.throwIfAborted();
            return text;
          }
          case 'json': {
            const json = await response.json();
            signal.throwIfAborted();
            return json;
          }
          default: {
            const kind: never = entry.kind;
            throw new TypeError(`Unsupported asset kind: ${String(kind)}`);
          }
        }
      } finally {
        // 确保响应体读取完毕或抛出后才释放 AbortSignal 监听。
        bridge.dispose();
      }
    },
    release(entry: BrowserAssetEntry, raw: unknown): void {
      if (entry.kind !== 'image' && entry.kind !== 'atlas') return;
      if (!raw || typeof raw !== 'object') return;
      const source = (raw as { readonly source?: unknown }).source;
      if (!source || typeof source !== 'object') return;
      const bitmap = source as BrowserImageBitmapLike;
      if (createdBitmaps.has(bitmap)) {
        createdBitmaps.delete(bitmap);
        bitmap.close();
      }
    },
  });
}
