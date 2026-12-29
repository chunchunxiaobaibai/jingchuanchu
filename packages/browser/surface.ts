export const DEFAULT_MAX_PIXEL_RATIO = 2;

export interface RenderResolutionOptions {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly devicePixelRatio?: number;
  /** DPR 上限，默认为 2；业务可按需上调至 3 或其他正有限数。 */
  readonly maxPixelRatio?: number;
  /** 固定像素倍率，提供正有限数时直接覆盖 devicePixelRatio 与默认上限。 */
  readonly pixelRatio?: number;
}

export interface RenderResolution {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly devicePixelRatio: number;
  readonly maxPixelRatio: number;
  readonly pixelRatio: number;
  readonly bufferWidth: number;
  readonly bufferHeight: number;
  readonly active: boolean;
}

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function readDefaultDevicePixelRatio(): number {
  const candidate = (globalThis as { devicePixelRatio?: unknown }).devicePixelRatio;
  return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
    ? candidate
    : 1;
}

/**
 * 统一决议渲染 DPR 与物理缓冲尺寸。
 * CSS 尺寸为零或非有限数时安全归零并标记 active=false，同时保证缓冲尺寸至少为 1x1px。
 */
export function resolveRenderResolution(options: RenderResolutionOptions): RenderResolution {
  const cssWidth = isPositiveFinite(options.cssWidth) ? options.cssWidth : 0;
  const cssHeight = isPositiveFinite(options.cssHeight) ? options.cssHeight : 0;
  const devicePixelRatio = isPositiveFinite(options.devicePixelRatio)
    ? options.devicePixelRatio
    : readDefaultDevicePixelRatio();
  const maxPixelRatio = isPositiveFinite(options.maxPixelRatio)
    ? options.maxPixelRatio
    : DEFAULT_MAX_PIXEL_RATIO;
  const pixelRatio = isPositiveFinite(options.pixelRatio)
    ? options.pixelRatio
    : Math.min(devicePixelRatio, maxPixelRatio);
  const bufferWidth = Math.max(1, Math.round(cssWidth * pixelRatio));
  const bufferHeight = Math.max(1, Math.round(cssHeight * pixelRatio));
  return Object.freeze({
    cssWidth,
    cssHeight,
    devicePixelRatio,
    maxPixelRatio,
    pixelRatio,
    bufferWidth,
    bufferHeight,
    active: cssWidth > 0 && cssHeight > 0,
  });
}
