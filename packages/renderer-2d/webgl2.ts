import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import type { Point } from './components.js';
import {
  TransformFrameCache,
  identity,
  multiply,
  type Camera2D,
  type Matrix2D,
} from './features.js';
import {
  extractRgbaSubRect,
  isAabbVisible,
  isRectVisible,
  resolveTextureInput,
  validateTextureFilter,
  type DrawViewport,
  type ResolvedTextureInput,
} from './draw-world.js';
import { parseColor2D, type ParsedColor2D } from './color.js';
import type { TextureFilter2D, TexturePixelBuffer2D } from './texture.js';
import {
  DARKNESS_COMPOSITE_EFFECT_ID,
  DEFAULT_SPRITE_MATERIAL_2D,
  RenderList2D,
  buildQuadRibbonSegments,
  composeLocalMatrix2D,
  normalizeSpriteMaterial2D,
  resolveCompositeBlendState2D,
  type BlendFactor2D,
  type BlendMode2D,
  type CompositeMode2D,
  type NormalizedSpriteMaterial2D,
  type RenderCommand2D,
  type RenderTextureInput2D,
} from './render-list.js';
import {
  isRenderTarget2D,
  recordFrame2D,
  type Frame2D,
  type RenderTarget2D,
} from './frame.js';
import {
  checkWebGLError,
  createPipeline,
  vertexSize,
  type WebGL2Pipeline,
} from './webgl2-pipeline.js';

type RGBA = ParsedColor2D;
type BlendKey = BlendMode2D | CompositeMode2D;

interface Texture {
  readonly handle: WebGLTexture;
  width: number;
  height: number;
  filter: TextureFilter2D;
  version: number;
  lastFrame: number;
  unsubscribeDispose?: () => void;
}

interface PhysicalRenderTarget {
  readonly framebuffer: WebGLFramebuffer;
  readonly texture: WebGLTexture;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  filter: TextureFilter2D;
  version: number;
  valid: boolean;
  unsubscribeDispose?: () => void;
}

const corners = [0, 1, 2, 2, 1, 3] as const;
const verticesPerQuad = corners.length;
const batchFloats = 1024 * verticesPerQuad * vertexSize;
const white: RGBA = [1, 1, 1, 1];
const fullUV: RGBA = [0, 0, 1, 1];
const flippedUV: RGBA = [0, 1, 1, 0];
const DEFAULT_TEXTURE_TTL_FRAMES = 180;

const DARKNESS_MATERIAL: NormalizedSpriteMaterial2D = Object.freeze({
  ...DEFAULT_SPRITE_MATERIAL_2D,
  effectId: DARKNESS_COMPOSITE_EFFECT_ID,
  isDefault: false,
});

function toGlBlendFactor(gl: WebGL2RenderingContext, factor: BlendFactor2D): number {
  switch (factor) {
    case 'zero':
      return gl.ZERO;
    case 'one':
      return gl.ONE;
    case 'src':
      return gl.SRC_COLOR;
    case 'one-minus-src':
      return gl.ONE_MINUS_SRC_COLOR;
    case 'src-alpha':
      return gl.SRC_ALPHA;
    case 'one-minus-src-alpha':
      return gl.ONE_MINUS_SRC_ALPHA;
    case 'dst':
      return gl.DST_COLOR;
    case 'one-minus-dst':
      return gl.ONE_MINUS_DST_COLOR;
    case 'dst-alpha':
      return gl.DST_ALPHA;
    case 'one-minus-dst-alpha':
      return gl.ONE_MINUS_DST_ALPHA;
  }
}

function applyGlBlendState(gl: WebGL2RenderingContext, mode: BlendKey): void {
  const state = resolveCompositeBlendState2D(mode);
  const cSrc = toGlBlendFactor(gl, state.color.srcFactor);
  const cDst = toGlBlendFactor(gl, state.color.dstFactor);
  const aSrc = toGlBlendFactor(gl, state.alpha.srcFactor);
  const aDst = toGlBlendFactor(gl, state.alpha.dstFactor);
  if (typeof gl.blendFuncSeparate === 'function') {
    gl.blendFuncSeparate(cSrc, cDst, aSrc, aDst);
  } else {
    gl.blendFunc(cSrc, cDst);
  }
}

function sameMaterialState(
  a: NormalizedSpriteMaterial2D,
  b: NormalizedSpriteMaterial2D,
): boolean {
  if (a === b) return true;
  return (
    a.effectId === b.effectId &&
    a.intensity === b.intensity &&
    a.alphaThreshold === b.alphaThreshold &&
    a.hasColorAdd === b.hasColorAdd &&
    a.effectColor[0] === b.effectColor[0] &&
    a.effectColor[1] === b.effectColor[1] &&
    a.effectColor[2] === b.effectColor[2] &&
    a.effectColor[3] === b.effectColor[3] &&
    a.colorAdd[0] === b.colorAdd[0] &&
    a.colorAdd[1] === b.colorAdd[1] &&
    a.colorAdd[2] === b.colorAdd[2]
  );
}

function applyMaterialUniforms(
  gl: WebGL2RenderingContext,
  active: WebGL2Pipeline,
  material: NormalizedSpriteMaterial2D,
): void {
  gl.uniform4f(
    active.effectParams,
    material.effectId,
    material.intensity,
    material.alphaThreshold,
    material.hasColorAdd ? 1 : 0,
  );
  gl.uniform4f(
    active.effectColor,
    material.effectColor[0],
    material.effectColor[1],
    material.effectColor[2],
    material.effectColor[3],
  );
  gl.uniform4f(
    active.colorAdd,
    material.colorAdd[0],
    material.colorAdd[1],
    material.colorAdd[2],
    0,
  );
}

export interface WebGL2RendererStats {
  readonly drawCalls: number;
  readonly textureUploadMs: number;
  readonly textureCount: number;
}

export interface WebGL2Renderer {
  readonly canvas: HTMLCanvasElement;
  /** Number of batches submitted by the most recent drawWorld/drawList/renderFrame call. */
  readonly drawCalls: number;
  /** CPU time spent preparing and submitting new sprite textures in the most recent frame. */
  readonly textureUploadMs: number;
  /** Lightweight frame and cache telemetry. */
  readonly stats: WebGL2RendererStats;
  resize(width?: number, height?: number, pixelRatio?: number): void;
  toPoint(clientX: number, clientY: number): Point;
  toWorldPoint(clientX: number, clientY: number, camera?: Camera2D): Point;
  clear(color?: string): void;
  drawWorld(world: World, camera?: Camera2D): void;
  drawList(list: RenderList2D, camera?: Camera2D): void;
  renderFrame(draw: (frame: Frame2D) => void): void;
  isTargetValid(target: RenderTarget2D): boolean;
  dispose(): void;
}

export interface WebGL2RendererOptions {
  /** Frames an unused texture stays cached before deletion. Defaults to 180; pass 0 to evict immediately. */
  readonly textureTtlFrames?: number;
  /** Default sampling mode for raw sources without a Texture2D wrapper. Defaults to 'linear'. */
  readonly defaultFilter?: TextureFilter2D;
}

/** Creates a WebGL 2 renderer for a canvas. Compatible with GameCanvasOptions.createRenderer. */
export function createWebGL2Renderer(
  canvas: HTMLCanvasElement,
  width = 960,
  height = 600,
  pixelRatio?: number,
  options: WebGL2RendererOptions = {},
): WebGL2Renderer {
  const textureTtlFrames = options.textureTtlFrames ?? DEFAULT_TEXTURE_TTL_FRAMES;
  if (!Number.isFinite(textureTtlFrames) || textureTtlFrames < 0)
    throw new Error('Invalid textureTtlFrames');
  const defaultFilter = validateTextureFilter(options.defaultFilter);
  const gl = canvas.getContext('webgl2', { depth: false });
  if (!gl) throw new Error('WebGL 2 is unavailable on this canvas');

  const vertices = new Float32Array(batchFloats);
  const cache = new TransformFrameCache();
  const scratchList = new RenderList2D();
  const textures = new Map<number | object, Texture>();
  const renderTargets = new Map<number, PhysicalRenderTarget>();
  let pipeline: WebGL2Pipeline | undefined;
  let disposed = false;
  let contextLost = false;
  let inFrame = false;
  let activeFramebuffer: WebGLFramebuffer | null = null;
  let ratio = 1;
  let frame = 0;
  let drawCalls = 0;
  let textureUploadMs = 0;
  let background: { color: string; rgba: RGBA } | undefined;

  const canDraw = () => !disposed && !contextLost && !gl.isContextLost();
  const updateViewport = (active: WebGL2Pipeline) => {
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2f(active.extent, gl.drawingBufferWidth / ratio, gl.drawingBufferHeight / ratio);
  };
  const releaseRenderTargets = (deleteGpuObjects: boolean) => {
    for (const rt of renderTargets.values()) {
      rt.unsubscribeDispose?.();
      if (deleteGpuObjects) {
        gl.deleteFramebuffer(rt.framebuffer);
        gl.deleteTexture(rt.texture);
      }
    }
    renderTargets.clear();
  };
  const resize = (nextWidth = width, nextHeight = height, nextRatio = ratio) => {
    if (disposed) return;
    if (![nextWidth, nextHeight, nextRatio].every((value) => Number.isFinite(value) && value > 0))
      throw new Error('Invalid canvas dimensions');
    const previousRatio = ratio;
    width = nextWidth;
    height = nextHeight;
    ratio = nextRatio;
    const bufferWidth = Math.round(width * ratio);
    const bufferHeight = Math.round(height * ratio);
    const changed =
      canvas.width !== bufferWidth || canvas.height !== bufferHeight || previousRatio !== ratio;
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
    if (changed && pipeline && canDraw()) updateViewport(pipeline);
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    pipeline = undefined;
    activeFramebuffer = null;
    for (const texture of textures.values()) texture.unsubscribeDispose?.();
    textures.clear();
    releaseRenderTargets(false);
  };
  const onRestored = () => {
    contextLost = false;
    // Rebuild on the next render so allocation failures reach the host's frame error handler.
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    for (const texture of textures.values()) {
      texture.unsubscribeDispose?.();
      gl.deleteTexture(texture.handle);
    }
    textures.clear();
    releaseRenderTargets(true);
    activeFramebuffer = null;
    pipeline?.dispose();
    pipeline = undefined;
    cache.clear();
    scratchList.clear();
  };
  const ready = () => {
    if (!canDraw() || !canvas.width || !canvas.height) return;
    if (!pipeline) {
      try {
        pipeline = createPipeline(gl);
        updateViewport(pipeline);
      } catch (cause) {
        if (gl.isContextLost()) return;
        throw new Error('Cannot restore WebGL 2 renderer', { cause });
      }
    }
    return pipeline;
  };

  const applyTextureFilter = (filter: TextureFilter2D) => {
    const glFilter = filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glFilter);
  };

  const isTargetValid = (target: RenderTarget2D): boolean => {
    if (!canDraw() || !isRenderTarget2D(target) || target.disposed) return false;
    const entry = renderTargets.get(target.id);
    if (!entry || !entry.valid) return false;
    const dims = target.resolveDimensions(width, height, ratio);
    return (
      entry.width === dims.pixelWidth &&
      entry.height === dims.pixelHeight &&
      entry.version === target.version
    );
  };

  const ensureRenderTarget = (target: RenderTarget2D): PhysicalRenderTarget => {
    if (target.disposed) {
      throw new Error('Cannot use a disposed RenderTarget2D');
    }
    const dims = target.resolveDimensions(width, height, ratio);
    const existing = renderTargets.get(target.id);
    if (
      existing &&
      existing.width === dims.pixelWidth &&
      existing.height === dims.pixelHeight
    ) {
      if (existing.version !== target.version) {
        existing.version = target.version;
        existing.valid = false;
      }
      existing.logicalWidth = dims.logicalWidth;
      existing.logicalHeight = dims.logicalHeight;
      if (existing.filter !== target.filter) {
        gl.bindTexture(gl.TEXTURE_2D, existing.texture);
        applyTextureFilter(target.filter);
        existing.filter = target.filter;
      }
      return existing;
    }

    if (existing) {
      if (activeFramebuffer === existing.framebuffer) {
        activeFramebuffer = null;
      }
      existing.unsubscribeDispose?.();
      gl.deleteFramebuffer(existing.framebuffer);
      gl.deleteTexture(existing.texture);
      renderTargets.delete(target.id);
    }

    const framebuffer = gl.createFramebuffer();
    const texture = gl.createTexture();
    if (!framebuffer || !texture) {
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (texture) gl.deleteTexture(texture);
      throw new Error('Cannot allocate WebGL 2 render target');
    }

    // 保存进入时的 FBO 绑定，避免在目标 A 的 Pass 内首次分配目标 B 后把后续绘制落回屏幕。
    const previousFramebuffer = activeFramebuffer;
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      applyTextureFilter(target.filter);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        dims.pixelWidth,
        dims.pixelHeight,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (typeof status === 'number' && status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Incomplete WebGL 2 render target framebuffer: 0x${status.toString(16)}`);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      checkWebGLError(gl, 'Cannot allocate WebGL 2 render target');

      const entry: PhysicalRenderTarget = {
        framebuffer,
        texture,
        width: dims.pixelWidth,
        height: dims.pixelHeight,
        logicalWidth: dims.logicalWidth,
        logicalHeight: dims.logicalHeight,
        filter: target.filter,
        version: target.version,
        valid: false,
      };
      const id = target.id;
      entry.unsubscribeDispose = target.onDispose(() => {
        const current = renderTargets.get(id);
        if (current !== entry) return;
        renderTargets.delete(id);
        if (activeFramebuffer === entry.framebuffer) {
          activeFramebuffer = null;
        }
        if (canDraw()) {
          gl.deleteFramebuffer(entry.framebuffer);
          gl.deleteTexture(entry.texture);
        }
      });
      renderTargets.set(id, entry);
      return entry;
    } catch (error) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
      throw error;
    }
  };

  const uploadTextureData = (
    handle: WebGLTexture,
    resolved: ResolvedTextureInput,
    existing: Texture | undefined,
  ) => {
    const started = performance.now();
    let staging: HTMLCanvasElement | OffscreenCanvas | undefined;
    try {
      gl.bindTexture(gl.TEXTURE_2D, handle);
      if (!existing) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        applyTextureFilter(resolved.filter);
      } else if (existing.filter !== resolved.filter) {
        applyTextureFilter(resolved.filter);
      }

      if (resolved.kind === 'pixels') {
        const pixels = resolved.source as ImageData | TexturePixelBuffer2D;
        const canSubUpload =
          existing !== undefined &&
          existing.width === resolved.width &&
          existing.height === resolved.height &&
          typeof gl.texSubImage2D === 'function';
        const dirty = canSubUpload
          ? (resolved.texture?.getDirtyRectSince(existing.version) ?? 'full')
          : 'full';
        if (dirty !== 'full' && dirty !== undefined) {
          const subBytes = extractRgbaSubRect(
            pixels.data,
            resolved.width,
            dirty.x,
            dirty.y,
            dirty.width,
            dirty.height,
          );
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            dirty.x,
            dirty.y,
            dirty.width,
            dirty.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            subBytes,
          );
        } else {
          const bytes = extractRgbaSubRect(
            pixels.data,
            resolved.width,
            0,
            0,
            resolved.width,
            resolved.height,
          );
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            resolved.width,
            resolved.height,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            bytes,
          );
        }
      } else {
        let source = resolved.source as TexImageSource;
        if (resolved.kind === 'bitmap') {
          // WebGL ignores the unpack alpha setting for ImageBitmap. Normalize through drawImage.
          if (typeof canvas.ownerDocument?.createElement === 'function') {
            const docCanvas = canvas.ownerDocument.createElement('canvas');
            docCanvas.width = resolved.width;
            docCanvas.height = resolved.height;
            const context = docCanvas.getContext('2d');
            if (!context) throw new Error('Cannot prepare ImageBitmap for WebGL 2');
            context.drawImage(resolved.source as ImageBitmap, 0, 0);
            staging = docCanvas;
            source = docCanvas;
          } else if (typeof OffscreenCanvas === 'function') {
            const offscreen = new OffscreenCanvas(resolved.width, resolved.height);
            const context = offscreen.getContext('2d');
            if (!context) throw new Error('Cannot prepare ImageBitmap for WebGL 2');
            context.drawImage(resolved.source as ImageBitmap, 0, 0);
            staging = offscreen;
            source = offscreen;
          }
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      checkWebGLError(gl, 'Cannot upload sprite texture');
    } finally {
      if (staging) staging.width = staging.height = 0;
      textureUploadMs += performance.now() - started;
    }
  };

  const getTexture = (input: unknown): Texture => {
    const resolved = resolveTextureInput(input, defaultFilter);
    const cached = textures.get(resolved.cacheKey);
    if (cached) {
      cached.lastFrame = frame;
      if (cached.version !== resolved.version) {
        uploadTextureData(cached.handle, resolved, cached);
        cached.width = resolved.width;
        cached.height = resolved.height;
        cached.filter = resolved.filter;
        cached.version = resolved.version;
      } else if (cached.filter !== resolved.filter) {
        gl.bindTexture(gl.TEXTURE_2D, cached.handle);
        applyTextureFilter(resolved.filter);
        cached.filter = resolved.filter;
      }
      return cached;
    }

    const handle = gl.createTexture();
    if (!handle) throw new Error('Cannot allocate sprite texture');
    try {
      uploadTextureData(handle, resolved, undefined);
      const texture: Texture = {
        handle,
        width: resolved.width,
        height: resolved.height,
        filter: resolved.filter,
        version: resolved.version,
        lastFrame: frame,
      };
      if (resolved.texture) {
        const key = resolved.cacheKey;
        texture.unsubscribeDispose = resolved.texture.onDispose(() => {
          const current = textures.get(key);
          if (current !== texture) return;
          textures.delete(key);
          if (canDraw()) gl.deleteTexture(texture.handle);
        });
      }
      textures.set(resolved.cacheKey, texture);
      return texture;
    } catch (error) {
      gl.deleteTexture(handle);
      throw error;
    }
  };

  const resolveSampledTexture = (
    input: RenderTextureInput2D,
    activeTarget: RenderTarget2D | 'screen',
  ): { readonly handle: WebGLTexture; readonly width: number; readonly height: number; readonly flipV: boolean } => {
    if (isRenderTarget2D(input)) {
      if (input === activeTarget) {
        throw new Error('Cannot sample RenderTarget2D while it is bound as the active render target');
      }
      const rt = ensureRenderTarget(input);
      // WebGL 2 FBO textures store y=0 at the bottom, so sample V flipped to align with screen top-down Y.
      return { handle: rt.texture, width: rt.width, height: rt.height, flipV: true };
    }
    const texture = getTexture(input);
    texture.lastFrame = frame;
    return { handle: texture.handle, width: texture.width, height: texture.height, flipV: false };
  };

  const evictExpiredTextures = () => {
    for (const [source, texture] of textures) {
      if (frame - texture.lastFrame <= textureTtlFrames) continue;
      texture.unsubscribeDispose?.();
      gl.deleteTexture(texture.handle);
      textures.delete(source);
    }
  };

  const createBatchSubmitter = (active: WebGL2Pipeline) => {
    let used = 0;
    let batch = active.solid;
    let batchBlend: BlendKey = 'normal';
    let batchMaterial: NormalizedSpriteMaterial2D = DEFAULT_SPRITE_MATERIAL_2D;
    let appliedBlend: BlendKey = 'normal';
    let appliedMaterial: NormalizedSpriteMaterial2D = DEFAULT_SPRITE_MATERIAL_2D;

    const flush = () => {
      if (!used) return;
      if (appliedBlend !== batchBlend) {
        applyGlBlendState(gl, batchBlend);
        appliedBlend = batchBlend;
      }
      if (!sameMaterialState(appliedMaterial, batchMaterial)) {
        applyMaterialUniforms(gl, active, batchMaterial);
        appliedMaterial = batchMaterial;
      }
      gl.bindTexture(gl.TEXTURE_2D, batch);
      gl.bufferData(gl.ARRAY_BUFFER, vertices.subarray(0, used), gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, used / vertexSize);
      drawCalls++;
      used = 0;
    };

    const prepareBatch = (
      texture: WebGLTexture,
      blendMode: BlendKey,
      material: NormalizedSpriteMaterial2D,
    ) => {
      if (
        batch !== texture ||
        batchBlend !== blendMode ||
        !sameMaterialState(batchMaterial, material) ||
        used === vertices.length
      ) {
        flush();
      }
      batch = texture;
      batchBlend = blendMode;
      batchMaterial = material;
    };

    const quad = (
      texture: WebGLTexture,
      transform: Matrix2D,
      x: number,
      y: number,
      w: number,
      h: number,
      tint: RGBA,
      uv: RGBA,
      bounds: RGBA,
      circle = false,
      blendMode: BlendKey = 'normal',
      material: NormalizedSpriteMaterial2D = DEFAULT_SPRITE_MATERIAL_2D,
    ) => {
      prepareBatch(texture, blendMode, material);
      const [a, b, c, d, tx, ty] = transform;
      for (const corner of corners) {
        const px = corner & 1 ? x + w : x;
        const py = corner & 2 ? y + h : y;
        vertices[used++] = a * px + c * py + tx;
        vertices[used++] = b * px + d * py + ty;
        vertices[used++] = corner & 1 ? uv[2] : uv[0];
        vertices[used++] = corner & 2 ? uv[3] : uv[1];
        vertices.set(tint, used);
        vertices.set(bounds, used + 4);
        vertices[used + 8] = Number(circle);
        used += 9;
      }
    };

    const freeQuad = (
      texture: WebGLTexture,
      view: Matrix2D | undefined,
      p0: Point,
      p1: Point,
      p2: Point,
      p3: Point,
      c0: RGBA,
      c1: RGBA,
      u0: number,
      u1: number,
      blendMode: BlendKey,
      material: NormalizedSpriteMaterial2D,
    ) => {
      prepareBatch(texture, blendMode, material);
      const pts: readonly Point[] = [p0, p1, p2, p3];
      const uvs: readonly [number, number][] = [
        [u0, 0],
        [u0, 1],
        [u1, 0],
        [u1, 1],
      ];
      const cols: readonly RGBA[] = [c0, c0, c1, c1];
      for (const corner of corners) {
        const pt = pts[corner]!;
        const uvPt = uvs[corner]!;
        const col = cols[corner]!;
        if (view) {
          vertices[used++] = view[0] * pt.x + view[2] * pt.y + view[4];
          vertices[used++] = view[1] * pt.x + view[3] * pt.y + view[5];
        } else {
          vertices[used++] = pt.x;
          vertices[used++] = pt.y;
        }
        vertices[used++] = uvPt[0];
        vertices[used++] = uvPt[1];
        vertices.set(col, used);
        vertices.set(fullUV, used + 4);
        vertices[used + 8] = 0;
        used += 9;
      }
    };

    const restoreGlState = () => {
      used = 0;
      if (appliedBlend !== 'normal') {
        applyGlBlendState(gl, 'normal');
        appliedBlend = 'normal';
      }
      if (!sameMaterialState(appliedMaterial, DEFAULT_SPRITE_MATERIAL_2D)) {
        applyMaterialUniforms(gl, active, DEFAULT_SPRITE_MATERIAL_2D);
        appliedMaterial = DEFAULT_SPRITE_MATERIAL_2D;
      }
    };

    const resetState = () => {
      flush();
      restoreGlState();
    };

    return { flush, quad, freeQuad, resetState, restoreGlState };
  };

  const emitCommandList = (
    active: WebGL2Pipeline,
    submitter: ReturnType<typeof createBatchSubmitter>,
    list: RenderList2D,
    camera: Camera2D | undefined,
    viewport: DrawViewport,
    activeTarget: RenderTarget2D | 'screen',
  ) => {
    const view = camera?.matrix;
    const commands = list.commands;

    for (let i = 0; i < commands.length; i++) {
      const cmd: RenderCommand2D = commands[i]!;
      const entity = 'sourceEntity' in cmd ? cmd.sourceEntity : undefined;
      try {
        if (cmd.kind === 'rect') {
          const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
          const color = parseColor2D(cmd.color);
          const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
          const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
          const hasLocalTrs =
            cmd.rotation !== undefined ||
            (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
            (cmd.scaleY !== undefined && cmd.scaleY !== 1);
          let matrix: Matrix2D | undefined = cmd.matrix;
          if (!matrix && (view || hasLocalTrs)) {
            matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
          }
          const finalMatrix = matrix ? (view ? multiply(view, matrix) : matrix) : undefined;
          const x = (finalMatrix ? 0 : cmd.x) - cmd.anchorX * cmd.width;
          const y = (finalMatrix ? 0 : cmd.y) - cmd.anchorY * cmd.height;

          if (
            Number.isFinite(cmd.width) &&
            Number.isFinite(cmd.height) &&
            cmd.width > 0 &&
            cmd.height > 0
          ) {
            if (finalMatrix) {
              if (!isRectVisible(finalMatrix, x, y, cmd.width, cmd.height, viewport)) continue;
            } else if (!isAabbVisible(x, y, x + cmd.width, y + cmd.height, viewport)) {
              continue;
            }
          }

          submitter.quad(
            active.solid,
            finalMatrix ?? identity,
            x,
            y,
            cmd.width,
            cmd.height,
            tint,
            fullUV,
            fullUV,
            false,
            material.blend,
            material,
          );
          continue;
        }

        if (cmd.kind === 'circle') {
          const radius = cmd.radius;
          if (!Number.isFinite(radius) || radius === 0) continue;
          if (radius < 0) throw new Error('Circle radius must be nonnegative');
          const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
          const color = parseColor2D(cmd.color);
          const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
          const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
          const diameter = radius * 2;
          const hasLocalTrs =
            cmd.rotation !== undefined ||
            (cmd.scaleX !== undefined && cmd.scaleX !== 1) ||
            (cmd.scaleY !== undefined && cmd.scaleY !== 1);
          let matrix: Matrix2D | undefined = cmd.matrix;
          if (!matrix && (view || hasLocalTrs)) {
            matrix = composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
          }
          const finalMatrix = matrix ? (view ? multiply(view, matrix) : matrix) : undefined;
          const x = (finalMatrix ? 0 : cmd.x) - radius;
          const y = (finalMatrix ? 0 : cmd.y) - radius;

          if (finalMatrix) {
            if (!isRectVisible(finalMatrix, x, y, diameter, diameter, viewport)) continue;
          } else if (!isAabbVisible(x, y, x + diameter, y + diameter, viewport)) {
            continue;
          }

          submitter.quad(
            active.solid,
            finalMatrix ?? identity,
            x,
            y,
            diameter,
            diameter,
            tint,
            fullUV,
            fullUV,
            true,
            material.blend,
            material,
          );
          continue;
        }

        if (cmd.kind === 'line') {
          if (!Number.isFinite(cmd.width) || cmd.width <= 0) continue;
          const color = parseColor2D(cmd.color);
          const alpha = Number.isNaN(cmd.opacity) ? 1 : Math.max(0, Math.min(1, cmd.opacity));
          const tint: RGBA = [color[0], color[1], color[2], color[3] * alpha];
          if (tint[3] <= 0) continue;
          const dx = cmd.x2 - cmd.x1;
          const dy = cmd.y2 - cmd.y1;
          const len = Math.hypot(dx, dy);
          const halfW = cmd.width * 0.5;
          if (len <= 1e-6) {
            if (cmd.cap === 'round') {
              const m = view ? multiply(view, [1, 0, 0, 1, cmd.x1, cmd.y1]) : [1, 0, 0, 1, cmd.x1, cmd.y1] as const;
              submitter.quad(
                active.solid,
                m,
                -halfW,
                -halfW,
                cmd.width,
                cmd.width,
                tint,
                fullUV,
                fullUV,
                true,
                cmd.blendMode,
                DEFAULT_SPRITE_MATERIAL_2D,
              );
            }
            continue;
          }
          const cos = dx / len;
          const sin = dy / len;
          const localMatrix: Matrix2D = [cos, sin, -sin, cos, cmd.x1, cmd.y1];
          const finalMatrix = view ? multiply(view, localMatrix) : localMatrix;
          const startX = cmd.cap === 'square' ? -halfW : 0;
          const rectLen = cmd.cap === 'square' ? len + cmd.width : len;
          if (!isRectVisible(finalMatrix, startX, -halfW, rectLen, cmd.width, viewport)) {
            continue;
          }
          submitter.quad(
            active.solid,
            finalMatrix,
            startX,
            -halfW,
            rectLen,
            cmd.width,
            tint,
            fullUV,
            fullUV,
            false,
            cmd.blendMode,
            DEFAULT_SPRITE_MATERIAL_2D,
          );
          if (cmd.cap === 'round') {
            submitter.quad(
              active.solid,
              finalMatrix,
              -halfW,
              -halfW,
              cmd.width,
              cmd.width,
              tint,
              fullUV,
              fullUV,
              true,
              cmd.blendMode,
              DEFAULT_SPRITE_MATERIAL_2D,
            );
            submitter.quad(
              active.solid,
              finalMatrix,
              len - halfW,
              -halfW,
              cmd.width,
              cmd.width,
              tint,
              fullUV,
              fullUV,
              true,
              cmd.blendMode,
              DEFAULT_SPRITE_MATERIAL_2D,
            );
          }
          continue;
        }

        if (cmd.kind === 'ribbon') {
          const segments = buildQuadRibbonSegments(cmd);
          if (segments.length === 0) continue;
          const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
          const sampled =
            cmd.texture !== undefined
              ? resolveSampledTexture(cmd.texture, activeTarget)
              : undefined;
          const handle = sampled ? sampled.handle : active.solid;
          for (let s = 0; s < segments.length; s++) {
            const seg = segments[s]!;
            submitter.freeQuad(
              handle,
              view,
              seg.p0,
              seg.p1,
              seg.p2,
              seg.p3,
              seg.startColor,
              seg.endColor,
              seg.u0,
              seg.u1,
              material.blend,
              material,
            );
          }
          continue;
        }

        // Sprite command
        if (cmd.width <= 0 || cmd.height <= 0) continue;
        const material = normalizeSpriteMaterial2D(cmd.material, cmd.blendMode);
        const baseMatrix =
          cmd.matrix ?? composeLocalMatrix2D(cmd.x, cmd.y, cmd.rotation, cmd.scaleX, cmd.scaleY);
        const finalMatrix = view ? multiply(view, baseMatrix) : baseMatrix;
        const flipX = cmd.flipX ? -1 : 1;
        const flipY = cmd.flipY ? -1 : 1;
        const localX = -cmd.anchorX * cmd.width * flipX;
        const localY = -cmd.anchorY * cmd.height * flipY;
        const localW = cmd.width * flipX;
        const localH = cmd.height * flipY;
        if (!isRectVisible(finalMatrix, localX, localY, localW, localH, viewport)) continue;

        const sampled = resolveSampledTexture(cmd.texture, activeTarget);
        let uv = sampled.flipV ? flippedUV : fullUV;
        let bounds = fullUV;
        if (cmd.frame) {
          const { x, y, width: w, height: h } = cmd.frame;
          const { width: tw, height: th } = sampled;
          if (
            ![x, y, w, h].every(Number.isFinite) ||
            x < 0 ||
            y < 0 ||
            w <= 0 ||
            h <= 0 ||
            x + w > tw ||
            y + h > th
          )
            throw new Error('Sprite frame is outside its texture');
          const u0 = x / tw;
          const u1 = (x + w) / tw;
          const v0 = sampled.flipV ? 1 - y / th : y / th;
          const v1 = sampled.flipV ? 1 - (y + h) / th : (y + h) / th;
          uv = [u0, v0, u1, v1];
          const insetX = Math.min(0.5, w / 2);
          const insetY = Math.min(0.5, h / 2);
          const minU = (x + insetX) / tw;
          const maxU = (x + w - insetX) / tw;
          const minV = sampled.flipV ? 1 - (y + h - insetY) / th : (y + insetY) / th;
          const maxV = sampled.flipV ? 1 - (y + insetY) / th : (y + h - insetY) / th;
          bounds = [minU, minV, maxU, maxV];
        }
        const opacity = Math.max(0, Math.min(1, cmd.opacity));
        const alpha = Number.isNaN(opacity) ? 1 : opacity;
        const tintRgba = cmd.tint ? parseColor2D(cmd.tint) : white;
        submitter.quad(
          sampled.handle,
          finalMatrix,
          localX,
          localY,
          localW,
          localH,
          [tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3] * alpha],
          uv,
          bounds,
          false,
          material.blend,
          material,
        );
      } catch (cause) {
        if (entity) {
          throw new Error(
            `Cannot draw entity ${entity.index}:${entity.generation} in WebGL 2: ${cause instanceof Error ? cause.message : String(cause)}`,
            { cause },
          );
        }
        throw cause;
      }
    }
  };

  const renderFrame = (draw: (frame: Frame2D) => void) => {
    if (inFrame) {
      throw new Error('Cannot nest renderFrame() calls');
    }
    drawCalls = 0;
    textureUploadMs = 0;
    const active = ready();
    if (!active) return;

    inFrame = true;
    const operations = (() => {
      try {
        return recordFrame2D(isTargetValid, draw);
      } catch (error) {
        inFrame = false;
        throw error;
      }
    })();

    // 每个逻辑帧只推进一次纹理 TTL 帧计数，多 Pass 不加速淘汰纹理（H5）。
    frame++;
    const submitter = createBatchSubmitter(active);
    let currentBoundTarget: RenderTarget2D | 'screen' = 'screen';
    let touchedOffscreen = false;

    const bindDestination = (
      target: RenderTarget2D | 'screen',
    ): { readonly logicalWidth: number; readonly logicalHeight: number; readonly physical?: PhysicalRenderTarget } => {
      if (target === 'screen') {
        if (currentBoundTarget !== 'screen') {
          submitter.flush();
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          activeFramebuffer = null;
          updateViewport(active);
          currentBoundTarget = 'screen';
        }
        return { logicalWidth: width, logicalHeight: height };
      }
      const rt = ensureRenderTarget(target);
      if (currentBoundTarget !== target) {
        submitter.flush();
        gl.bindFramebuffer(gl.FRAMEBUFFER, rt.framebuffer);
        activeFramebuffer = rt.framebuffer;
        gl.viewport(0, 0, rt.width, rt.height);
        gl.uniform2f(active.extent, rt.logicalWidth, rt.logicalHeight);
        currentBoundTarget = target;
        touchedOffscreen = true;
      }
      return { logicalWidth: rt.logicalWidth, logicalHeight: rt.logicalHeight, physical: rt };
    };

    try {
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i]!;
        if (op.kind === 'pass') {
          const { pass } = op;
          const dest = bindDestination(pass.target);
          if (pass.loadOp === 'clear' && pass.clearRgba) {
            submitter.flush();
            const [r, g, b, a] = pass.clearRgba;
            gl.clearColor(r * a, g * a, b * a, a);
            gl.clear(gl.COLOR_BUFFER_BIT);
          }
          emitCommandList(
            active,
            submitter,
            pass.list,
            pass.camera,
            { width: dest.logicalWidth, height: dest.logicalHeight },
            pass.target,
          );
          submitter.flush();
          if (dest.physical) dest.physical.valid = true;
        } else {
          const sourceRt = ensureRenderTarget(op.source);
          const dest = bindDestination(op.target);
          if (op.loadOp === 'clear' && op.clearRgba) {
            submitter.flush();
            const [r, g, b, a] = op.clearRgba;
            gl.clearColor(r * a, g * a, b * a, a);
            gl.clear(gl.COLOR_BUFFER_BIT);
          }
          const tintRgba = op.tint ? parseColor2D(op.tint) : white;
          const drawX = op.x ?? 0;
          const drawY = op.y ?? 0;
          const drawW = op.width ?? dest.logicalWidth;
          const drawH = op.height ?? dest.logicalHeight;
          const material =
            op.mode === 'darkness' ? DARKNESS_MATERIAL : DEFAULT_SPRITE_MATERIAL_2D;
          submitter.quad(
            sourceRt.texture,
            identity,
            drawX,
            drawY,
            drawW,
            drawH,
            [tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3] * op.opacity],
            flippedUV,
            fullUV,
            false,
            op.mode,
            material,
          );
          submitter.flush();
          if (dest.physical) dest.physical.valid = true;
        }
      }
      submitter.resetState();
      evictExpiredTextures();
    } catch (error) {
      if (!gl.isContextLost()) throw error;
    } finally {
      if (canDraw()) {
        submitter.restoreGlState();
        if (touchedOffscreen) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          activeFramebuffer = null;
          updateViewport(active);
        }
      }
      inFrame = false;
    }
  };

  const drawList = (list: RenderList2D, camera?: Camera2D) => {
    drawCalls = 0;
    textureUploadMs = 0;
    const active = ready();
    if (!active) return;
    frame++;
    const submitter = createBatchSubmitter(active);
    try {
      emitCommandList(active, submitter, list, camera, { width, height }, 'screen');
      submitter.resetState();
      evictExpiredTextures();
    } catch (error) {
      if (!gl.isContextLost()) throw error;
    } finally {
      if (canDraw()) submitter.restoreGlState();
    }
  };

  const drawWorld = (world: World, camera?: Camera2D) => {
    drawCalls = 0;
    textureUploadMs = 0;
    const active = ready();
    if (!active) return;
    scratchList.clear();
    scratchList.appendWorld(world, { cache });
    frame++;
    const submitter = createBatchSubmitter(active);
    try {
      emitCommandList(active, submitter, scratchList, camera, { width, height }, 'screen');
      submitter.resetState();
      evictExpiredTextures();
    } catch (error) {
      if (!gl.isContextLost()) throw error;
    } finally {
      if (canDraw()) submitter.restoreGlState();
      scratchList.clear();
    }
  };

  const initialPixelRatio =
    pixelRatio === undefined
      ? Math.min(canvas.ownerDocument.defaultView?.devicePixelRatio || 1, 2)
      : pixelRatio;

  try {
    resize(width, height, initialPixelRatio);
    pipeline = createPipeline(gl);
    updateViewport(pipeline);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
  } catch (error) {
    dispose();
    throw error;
  }
  const toPoint = (clientX: number, clientY: number): Point => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, ((clientX - rect.left) * width) / rect.width)),
      y: Math.max(0, Math.min(height, ((clientY - rect.top) * height) / rect.height)),
    };
  };
  return {
    canvas,
    get drawCalls() {
      return drawCalls;
    },
    get textureUploadMs() {
      return textureUploadMs;
    },
    get stats(): WebGL2RendererStats {
      return {
        drawCalls,
        textureUploadMs,
        textureCount: textures.size,
      };
    },
    resize,
    toPoint,
    toWorldPoint(clientX, clientY, camera) {
      const screen = toPoint(clientX, clientY);
      return camera ? camera.screenToWorld(screen) : screen;
    },
    clear(color = '#ffffff') {
      if (!ready()) return;
      if (background?.color !== color) background = { color, rgba: parseColor2D(color) };
      const [r, g, b, a] = background.rgba;
      gl.clearColor(r * a, g * a, b * a, a);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    drawWorld,
    drawList,
    renderFrame,
    isTargetValid,
    dispose,
  };
}
