/** Normalized RGBA color tuple with every channel clamped to [0, 1]. */
export type ParsedColor2D = readonly [number, number, number, number];

// Keep only common CSS color names here; browsers lazily resolve other names via a 1x1 Canvas2D.
const COMMON_CSS_COLORS: Readonly<Record<string, ParsedColor2D>> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [1, 1, 1, 1],
  red: [1, 0, 0, 1],
  green: [0, 128 / 255, 0, 1],
  blue: [0, 0, 1, 1],
  yellow: [1, 1, 0, 1],
  cyan: [0, 1, 1, 1],
  magenta: [1, 0, 1, 1],
  gray: [128 / 255, 128 / 255, 128 / 255, 1],
  grey: [128 / 255, 128 / 255, 128 / 255, 1],
  orange: [1, 165 / 255, 0, 1],
  purple: [128 / 255, 0, 128 / 255, 1],
  pink: [1, 192 / 255, 203 / 255, 1],
  brown: [165 / 255, 42 / 255, 42 / 255, 1],
  silver: [192 / 255, 192 / 255, 192 / 255, 1],
  maroon: [128 / 255, 0, 0, 1],
  olive: [128 / 255, 128 / 255, 0, 1],
  lime: [0, 1, 0, 1],
  aqua: [0, 1, 1, 1],
  teal: [0, 128 / 255, 128 / 255, 1],
  navy: [0, 0, 128 / 255, 1],
  fuchsia: [1, 0, 1, 1],
  gold: [1, 215 / 255, 0, 1],
  coral: [1, 127 / 255, 80 / 255, 1],
  crimson: [220 / 255, 20 / 255, 60 / 255, 1],
  indigo: [75 / 255, 0, 130 / 255, 1],
  violet: [238 / 255, 130 / 255, 238 / 255, 1],
  skyblue: [135 / 255, 206 / 255, 235 / 255, 1],
  rebeccapurple: [102 / 255, 51 / 255, 153 / 255, 1],
  cornflowerblue: [100 / 255, 149 / 255, 237 / 255, 1],
};

interface ColorProbeContext {
  fillStyle: unknown;
  globalAlpha: number;
  globalCompositeOperation: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> };
}

let cachedProbeContext: ColorProbeContext | undefined;

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(%)?$/;
const HUE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|grad|rad|turn)?$/i;

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function parseRgbChannel(token: string): number | undefined {
  const trimmed = token.trim();
  const match = NUMBER_RE.exec(trimmed);
  if (!match) return undefined;
  const numeric = Number(match[1] ? trimmed.slice(0, -1) : trimmed);
  if (!Number.isFinite(numeric)) return undefined;
  return match[1] ? clamp01(numeric / 100) : clamp01(numeric / 255);
}

function parsePercentage(token: string): number | undefined {
  const trimmed = token.trim();
  const match = NUMBER_RE.exec(trimmed);
  if (!match || !match[1]) return undefined;
  const numeric = Number(trimmed.slice(0, -1));
  if (!Number.isFinite(numeric)) return undefined;
  return clamp01(numeric / 100);
}

function parseAlpha(token: string): number | undefined {
  const trimmed = token.trim();
  const match = NUMBER_RE.exec(trimmed);
  if (!match) return undefined;
  const numeric = Number(match[1] ? trimmed.slice(0, -1) : trimmed);
  if (!Number.isFinite(numeric)) return undefined;
  return match[1] ? clamp01(numeric / 100) : clamp01(numeric);
}

function parseHueDegrees(token: string): number | undefined {
  const match = HUE_RE.exec(token.trim());
  if (!match) return undefined;
  const raw = Number(match[1]);
  if (!Number.isFinite(raw)) return undefined;
  const unit = match[2]?.toLowerCase() ?? 'deg';
  let deg = raw;
  if (unit === 'grad') deg = raw * 0.9;
  else if (unit === 'rad') deg = (raw * 180) / Math.PI;
  else if (unit === 'turn') deg = raw * 360;
  return ((deg % 360) + 360) % 360;
}

function splitFunctionalArgs(body: string): [string, string, string, string | undefined] | undefined {
  const trimmed = body.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes(',')) {
    if (trimmed.includes('/')) return undefined;
    const parts = trimmed.split(',');
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    return [parts[0]!, parts[1]!, parts[2]!, parts[3]];
  }
  const slashParts = trimmed.split('/');
  if (slashParts.length > 2) return undefined;
  const channels = slashParts[0]!.trim().split(/\s+/);
  if (channels.length !== 3) return undefined;
  return [channels[0]!, channels[1]!, channels[2]!, slashParts[1]];
}

function hslToRgba(hueDeg: number, s: number, l: number, a: number): ParsedColor2D {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = hueDeg / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) {
    r = c;
    g = x;
  } else if (hp < 2) {
    r = x;
    g = c;
  } else if (hp < 3) {
    g = c;
    b = x;
  } else if (hp < 4) {
    g = x;
    b = c;
  } else if (hp < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [clamp01(r + m), clamp01(g + m), clamp01(b + m), a];
}

function isColorProbeContext(ctx: unknown): ctx is ColorProbeContext {
  if (!ctx || typeof ctx !== 'object') return false;
  const candidate = ctx as Record<string, unknown>;
  return (
    typeof candidate.clearRect === 'function' &&
    typeof candidate.fillRect === 'function' &&
    typeof candidate.getImageData === 'function'
  );
}

function getColorProbeContext(): ColorProbeContext | undefined {
  if (cachedProbeContext) return cachedProbeContext;
  const doc = (globalThis as { document?: Document }).document;
  if (doc && typeof doc.createElement === 'function') {
    try {
      const canvas = doc.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      if (isColorProbeContext(ctx)) {
        cachedProbeContext = ctx;
        return ctx;
      }
    } catch {
      // Ignore unavailable DOM canvas and fall through to OffscreenCanvas.
    }
  }
  if (typeof OffscreenCanvas === 'function') {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext('2d');
      if (isColorProbeContext(ctx)) {
        cachedProbeContext = ctx;
        return ctx;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function resolveWithCanvas2D(color: string): ParsedColor2D | undefined {
  const ctx = getColorProbeContext();
  if (!ctx) return undefined;
  // Probe with two sentinels so browsers rejecting invalid CSS color strings stay detectable.
  ctx.fillStyle = '#010203';
  ctx.fillStyle = color;
  const first = String(ctx.fillStyle);
  if (first === '#010203') {
    ctx.fillStyle = '#040506';
    ctx.fillStyle = color;
    if (String(ctx.fillStyle) === '#040506') return undefined;
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  return [
    (data[0] ?? 0) / 255,
    (data[1] ?? 0) / 255,
    (data[2] ?? 0) / 255,
    (data[3] ?? 0) / 255,
  ];
}

/**
 * Parses a CSS color string into normalized RGBA channels in [0, 1].
 * Supports hex (#rgb/#rgba/#rrggbb/#rrggbbaa), rgb()/rgba(), hsl()/hsla(),
 * common CSS named colors, and lazy 1x1 Canvas2D fallback in browser runtimes.
 */
export function parseColor2D(color: string): ParsedColor2D {
  if (typeof color !== 'string') {
    throw new TypeError(`Invalid 2D color '${String(color)}'; expected a color string`);
  }
  const trimmed = color.trim();
  if (!trimmed) {
    throw new Error(
      `Invalid 2D color '${color}'; expected hex, rgb()/rgba(), hsl()/hsla(), or a valid CSS color name`,
    );
  }
  const lower = trimmed.toLowerCase();
  const named = Object.prototype.hasOwnProperty.call(COMMON_CSS_COLORS, lower)
    ? COMMON_CSS_COLORS[lower]
    : undefined;
  if (named) return named;

  const shortHex = /^#([\da-f])([\da-f])([\da-f])([\da-f])?$/i.exec(trimmed);
  if (shortHex) {
    return [
      parseInt(shortHex[1]! + shortHex[1]!, 16) / 255,
      parseInt(shortHex[2]! + shortHex[2]!, 16) / 255,
      parseInt(shortHex[3]! + shortHex[3]!, 16) / 255,
      shortHex[4] ? parseInt(shortHex[4] + shortHex[4], 16) / 255 : 1,
    ];
  }

  const longHex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(trimmed);
  if (longHex) {
    return [
      parseInt(longHex[1]!, 16) / 255,
      parseInt(longHex[2]!, 16) / 255,
      parseInt(longHex[3]!, 16) / 255,
      longHex[4] ? parseInt(longHex[4], 16) / 255 : 1,
    ];
  }

  const rgbMatch = /^rgba?\((.+)\)$/i.exec(trimmed);
  if (rgbMatch) {
    const args = splitFunctionalArgs(rgbMatch[1]!);
    if (args) {
      const r = parseRgbChannel(args[0]);
      const g = parseRgbChannel(args[1]);
      const b = parseRgbChannel(args[2]);
      const a = args[3] !== undefined ? parseAlpha(args[3]) : 1;
      if (r !== undefined && g !== undefined && b !== undefined && a !== undefined) {
        return [r, g, b, a];
      }
    }
  }

  const hslMatch = /^hsla?\((.+)\)$/i.exec(trimmed);
  if (hslMatch) {
    const args = splitFunctionalArgs(hslMatch[1]!);
    if (args) {
      const h = parseHueDegrees(args[0]);
      const s = parsePercentage(args[1]);
      const l = parsePercentage(args[2]);
      const a = args[3] !== undefined ? parseAlpha(args[3]) : 1;
      if (h !== undefined && s !== undefined && l !== undefined && a !== undefined) {
        return hslToRgba(h, s, l, a);
      }
    }
  }

  // Only attempt Canvas2D fallback for valid identifier names; malformed hex/rgb/hsl fail loudly.
  if (/^[a-z]+$/i.test(trimmed)) {
    const fallback = resolveWithCanvas2D(trimmed);
    if (fallback) return fallback;
  }

  throw new Error(
    `Invalid 2D color '${color}'; expected hex, rgb()/rgba(), hsl()/hsla(), or a valid CSS color name`,
  );
}
