import type { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  extractFrustum,
  isSphereInFrustum,
  mat4Identity,
  vec3Normalize,
  type Mat4,
} from './math.js';
import {
  ActiveCamera3D,
  AmbientLight3D,
  Camera3D,
  DirectionalLight3D,
  Mesh3D,
  Transform3D,
  Transform3DFrameCache,
  createTransform3DResolver,
} from './features.js';
import {
  Billboard3D,
  computeBillboardMatrix,
  createBillboardQuadGeometry,
} from './billboard.js';
import type { MeshGeometry } from './primitives.js';
import {
  FRAME_BIND_GROUP_LAYOUT_ENTRIES,
  FRAME_UNIFORM_BYTES,
  FRAME_UNIFORM_FLOATS,
  INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES,
  INSTANCE_STRIDE_BYTES,
  INSTANCE_STRIDE_FLOATS,
  MATERIAL_BIND_GROUP_LAYOUT_ENTRIES,
  MESH_3D_INSTANCED_WGSL,
  MESH_3D_WGSL,
  OBJECT_BIND_GROUP_LAYOUT_ENTRIES,
  OBJECT_UNIFORM_BYTES,
  OBJECT_UNIFORM_FLOATS,
  OBJECT_UNIFORM_STRIDE,
  createInstancedMesh3DPipelineDescriptor,
  createMesh3DPipelineDescriptor,
  interleaveGeometry,
  parseColorRGBA3D,
} from './webgpu-pipeline.js';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type GPU3D,
  type GPUBindGroup3D,
  type GPUBindGroupLayout3D,
  type GPUBuffer3D,
  type GPUCanvasContext3D,
  type GPUDevice3D,
  type GPUDeviceLostInfo3D,
  type GPUIndexFormat3D,
  type GPUPipelineLayout3D,
  type GPURenderPipeline3D,
  type GPUSampler3D,
  type GPUShaderModule3D,
  type GPUTexture3D,
  type GPUTextureView3D,
} from './webgpu-types.js';

export interface WebGPU3DDeviceBundle {
  readonly device: GPUDevice3D;
  readonly format: string;
}

export interface RequestWebGPU3DDeviceOptions {
  readonly powerPreference?: 'low-power' | 'high-performance';
  readonly signal?: AbortSignal;
  readonly gpu?: GPU3D;
}

export interface WebGPU3DRendererOptions {
  readonly device: GPUDevice3D;
  readonly format: string;
  readonly textureTtlFrames?: number;
  readonly initialObjects?: number;
  readonly onDeviceLost?: (info: GPUDeviceLostInfo3D) => void;
}

export interface WebGPU3DRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly lastDrawCalls: number;
  readonly lastCulledCount: number;
  readonly lost: boolean;
  resize(width?: number, height?: number, pixelRatio?: number): void;
  toPoint(clientX: number, clientY: number): { readonly x: number; readonly y: number };
  clear(color?: string): void;
  drawWorld(world: World, camera?: Camera3D): void;
  dispose(): void;
}

export interface WebGPU3DRendererFactory {
  readonly backend: 'webgpu-3d';
  create(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    pixelRatio: number,
  ): WebGPU3DRenderer;
  dispose(): void;
}

interface GpuMeshEntry {
  readonly vertexBuffer: GPUBuffer3D;
  readonly indexBuffer: GPUBuffer3D;
  readonly indexCount: number;
  readonly indexFormat: GPUIndexFormat3D;
  lastUsedFrame: number;
}

interface GpuTextureEntry {
  readonly texture: GPUTexture3D;
  readonly bindGroup: GPUBindGroup3D;
  lastUsedFrame: number;
}

interface RenderItem {
  readonly geometry: MeshGeometry;
  readonly model: Mat4;
  readonly normalMatrix: Mat4;
  readonly color: readonly [number, number, number, number];
  readonly texture: CanvasImageSource | undefined;
  readonly doubleSided: boolean;
  readonly transparent: boolean;
  readonly additive: boolean;
  readonly unlit: boolean;
  readonly shininess: number;
  readonly specularStrength: number;
  readonly distanceSq: number;
}

interface OpaqueBatchGroup {
  readonly geometry: MeshGeometry;
  readonly texture: CanvasImageSource | undefined;
  readonly doubleSided: boolean;
  readonly items: RenderItem[];
}

function writeObjectUniformBlock(target: Float32Array, base: number, item: RenderItem): void {
  target.set(item.model, base);
  target.set(item.normalMatrix, base + 16);
  target[base + 32] = item.color[0];
  target[base + 33] = item.color[1];
  target[base + 34] = item.color[2];
  target[base + 35] = item.color[3];
  target[base + 36] = item.texture ? 1 : 0;
  target[base + 37] = item.unlit ? 1 : 0;
  target[base + 38] = item.shininess;
  target[base + 39] = item.specularStrength;
}

function getDefaultGPU(): GPU3D | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & { gpu?: GPU3D }).gpu;
}

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === 'string' && reason ? reason : 'WebGPU 3D request aborted');
}

function getSourceDimensions(source: CanvasImageSource): { width: number; height: number } {
  const candidate = source as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  const width = candidate.naturalWidth || candidate.videoWidth || candidate.width || 0;
  const height = candidate.naturalHeight || candidate.videoHeight || candidate.height || 0;
  return { width, height };
}

function rasterizeImageElement(
  source: CanvasImageSource,
  width: number,
  height: number,
): CanvasImageSource {
  // HTMLImageElement (especially SVG) can fail direct copyExternalImageToTexture in some browsers;
  // rasterizing onto an offscreen 2D canvas guarantees a clean bitmap upload source.
  if (typeof HTMLImageElement === 'undefined' || !(source instanceof HTMLImageElement)) {
    return source;
  }
  if (typeof document === 'undefined') return source;
  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) return source;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return offscreen;
}

function computeNormalMatrix(model: Mat4): Mat4 {
  const m00 = model[0] ?? 0;
  const m10 = model[1] ?? 0;
  const m20 = model[2] ?? 0;
  const m01 = model[4] ?? 0;
  const m11 = model[5] ?? 0;
  const m21 = model[6] ?? 0;
  const m02 = model[8] ?? 0;
  const m12 = model[9] ?? 0;
  const m22 = model[10] ?? 0;

  // 直接计算上 3x3 伴随余子式矩阵（cofactor）并按最大绝对值归一化，避免极小缩放下除以行列式导致精度崩溃。
  const c00 = m11 * m22 - m12 * m21;
  const c10 = m02 * m21 - m01 * m22;
  const c20 = m01 * m12 - m02 * m11;

  const c01 = m12 * m20 - m10 * m22;
  const c11 = m00 * m22 - m02 * m20;
  const c21 = m02 * m10 - m00 * m12;

  const c02 = m10 * m21 - m11 * m20;
  const c12 = m01 * m20 - m00 * m21;
  const c22 = m00 * m11 - m01 * m10;

  const maxAbs = Math.max(
    Math.abs(c00),
    Math.abs(c10),
    Math.abs(c20),
    Math.abs(c01),
    Math.abs(c11),
    Math.abs(c21),
    Math.abs(c02),
    Math.abs(c12),
    Math.abs(c22),
  );
  if (!Number.isFinite(maxAbs) || maxAbs === 0) {
    return mat4Identity();
  }

  const invScale = 1 / maxAbs;
  if (!Number.isFinite(invScale)) {
    return mat4Identity();
  }

  const out = new Float32Array(16);
  out[0] = c00 * invScale;
  out[1] = c10 * invScale;
  out[2] = c20 * invScale;
  out[4] = c01 * invScale;
  out[5] = c11 * invScale;
  out[6] = c21 * invScale;
  out[8] = c02 * invScale;
  out[9] = c12 * invScale;
  out[10] = c22 * invScale;
  out[15] = 1;
  return out;
}

function maxScaleOf(model: Mat4): number {
  const sx = Math.hypot(model[0] ?? 0, model[1] ?? 0, model[2] ?? 0);
  const sy = Math.hypot(model[4] ?? 0, model[5] ?? 0, model[6] ?? 0);
  const sz = Math.hypot(model[8] ?? 0, model[9] ?? 0, model[10] ?? 0);
  return Math.max(sx, sy, sz);
}

/**
 * Requests a WebGPU device for 3D rendering, returning `null` if unavailable.
 * Respects `AbortSignal` and destroys acquired devices if aborted mid-flight.
 */
export async function requestWebGPU3DDevice(
  options: RequestWebGPU3DDeviceOptions = {},
): Promise<WebGPU3DDeviceBundle | null> {
  if (options.signal?.aborted) throw createAbortError(options.signal);
  const gpu = options.gpu ?? getDefaultGPU();
  if (!gpu || typeof gpu.requestAdapter !== 'function') return null;

  const adapter = await gpu.requestAdapter(
    options.powerPreference ? { powerPreference: options.powerPreference } : undefined,
  );
  if (options.signal?.aborted) throw createAbortError(options.signal);
  if (!adapter || typeof adapter.requestDevice !== 'function') return null;

  const device = await adapter.requestDevice();
  if (options.signal?.aborted) {
    device?.destroy();
    throw createAbortError(options.signal);
  }
  if (!device) return null;

  try {
    const format = gpu.getPreferredCanvasFormat();
    return { device, format };
  } catch (error) {
    device.destroy();
    throw error;
  }
}

/**
 * Prepares a synchronous `GameCanvas`-compatible 3D WebGPU renderer factory.
 * Throws a clear error if WebGPU is unavailable on the current platform.
 */
export async function prepareWebGPU3DRendererFactory(
  options: RequestWebGPU3DDeviceOptions & {
    readonly textureTtlFrames?: number;
    readonly initialObjects?: number;
    readonly onDeviceLost?: (info: GPUDeviceLostInfo3D) => void;
  } = {},
): Promise<WebGPU3DRendererFactory> {
  const bundle = await requestWebGPU3DDevice(options);
  if (!bundle) {
    throw new Error('WebGPU 3D renderer is unavailable in this environment');
  }
  let disposed = false;
  return {
    backend: 'webgpu-3d',
    create(canvas, width, height, pixelRatio) {
      if (disposed) throw new Error('WebGPU 3D renderer factory is disposed');
      const rendererOptions: WebGPU3DRendererOptions = {
        device: bundle.device,
        format: bundle.format,
        ...(options.textureTtlFrames !== undefined
          ? { textureTtlFrames: options.textureTtlFrames }
          : {}),
        ...(options.initialObjects !== undefined ? { initialObjects: options.initialObjects } : {}),
        ...(options.onDeviceLost ? { onDeviceLost: options.onDeviceLost } : {}),
      };
      return createWebGPU3DRenderer(canvas, width, height, pixelRatio, rendererOptions);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      bundle.device.destroy();
    },
  };
}

/**
 * Creates a WebGPU 3D renderer implementing the same structural contract as
 * `CanvasRuntimeRenderer` (`canvas`, `resize`, `toPoint`, `clear`, `drawWorld`, `dispose`),
 * allowing seamless integration with `GameCanvas` and HTML HUD layers.
 */
export function createWebGPU3DRenderer(
  canvas: HTMLCanvasElement,
  width = 960,
  height = 600,
  pixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  options: WebGPU3DRendererOptions,
): WebGPU3DRenderer {
  if (!options?.device || !options.format) {
    throw new Error('WebGPU 3D renderer requires a valid GPUDevice and canvas format');
  }
  const { device, format } = options;
  const textureTtlFrames = options.textureTtlFrames ?? 180;
  if (!Number.isFinite(textureTtlFrames) || textureTtlFrames < 0) {
    throw new Error('textureTtlFrames must be a finite nonnegative number');
  }

  const meshTtlFrames = textureTtlFrames;

  const context = canvas.getContext('webgpu') as unknown as GPUCanvasContext3D | null;
  if (!context || typeof context.configure !== 'function') {
    throw new Error('WebGPU canvas context is unavailable');
  }

  const alignStride = Math.max(
    OBJECT_UNIFORM_STRIDE,
    device.limits?.minUniformBufferOffsetAlignment ?? OBJECT_UNIFORM_STRIDE,
  );
  const objectStrideFloats = alignStride / 4;

  const meshCache = new Map<MeshGeometry, GpuMeshEntry>();
  const defaultBillboardQuad = createBillboardQuadGeometry(0, 0, 1, 1);
  const billboardQuadCache = new Map<
    string,
    { readonly geometry: MeshGeometry; lastUsedFrame: number }
  >();
  const textureCache = new Map<CanvasImageSource, GpuTextureEntry>();
  const frameCache = new Transform3DFrameCache();
  const frameUniformData = new Float32Array(FRAME_UNIFORM_FLOATS);
  const defaultCamera = new Camera3D({ x: 0, y: 3, z: 6, targetX: 0, targetY: 0, targetZ: 0 });

  let objectCapacity = Math.max(16, Math.floor(options.initialObjects ?? 64));
  let objectUniformData = new Float32Array(objectCapacity * objectStrideFloats);

  let logicalWidth = width;
  let logicalHeight = height;
  let currentRatio = 1;
  let bufferWidth = 1;
  let bufferHeight = 1;
  let initialized = false;
  let contextConfigured = false;
  let clearColor: readonly [number, number, number, number] = [0.06, 0.09, 0.14, 1];
  let frameIndex = 0;
  let lastDrawCalls = 0;
  let lastCulledCount = 0;
  let deviceLost = false;
  let disposed = false;

  let shaderModule!: GPUShaderModule3D;
  let frameLayout!: GPUBindGroupLayout3D;
  let pipelineLayout!: GPUPipelineLayout3D;
  let opaqueBackPipeline!: GPURenderPipeline3D;
  let opaqueNonePipeline!: GPURenderPipeline3D;
  let transparentBackPipeline!: GPURenderPipeline3D;
  let transparentNonePipeline!: GPURenderPipeline3D;
  let additivePipeline: GPURenderPipeline3D | undefined;
  let instancedShaderModule: GPUShaderModule3D | undefined;
  let instancedObjectLayout: GPUBindGroupLayout3D | undefined;
  let instancedPipelineLayout: GPUPipelineLayout3D | undefined;
  let instancedOpaqueBackPipeline: GPURenderPipeline3D | undefined;
  let instancedOpaqueNonePipeline: GPURenderPipeline3D | undefined;
  let instanceCapacity = 0;
  let instanceData = new Float32Array(0);
  let instanceBuffer: GPUBuffer3D | undefined;
  let instanceBindGroup: GPUBindGroup3D | undefined;
  let objectLayout!: GPUBindGroupLayout3D;
  let materialLayout!: GPUBindGroupLayout3D;
  let sampler!: GPUSampler3D;
  let frameUniformBuffer: GPUBuffer3D | undefined;
  let frameBindGroup!: GPUBindGroup3D;
  let objectUniformBuffer: GPUBuffer3D | undefined;
  let objectBindGroup!: GPUBindGroup3D;
  let whiteTexture: GPUTexture3D | undefined;
  let defaultMaterialBindGroup!: GPUBindGroup3D;
  let depthTexture: GPUTexture3D | undefined;
  let depthTextureView: GPUTextureView3D | undefined;

  const releaseDynamicResources = (): void => {
    depthTexture?.destroy();
    depthTexture = undefined;
    depthTextureView = undefined;
    instanceBuffer?.destroy();
    instanceBuffer = undefined;
    instanceBindGroup = undefined;
    instanceCapacity = 0;
    for (const entry of meshCache.values()) {
      entry.vertexBuffer.destroy();
      entry.indexBuffer.destroy();
    }
    meshCache.clear();
    billboardQuadCache.clear();
    for (const entry of textureCache.values()) {
      entry.texture.destroy();
    }
    textureCache.clear();
    frameCache.clear();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    releaseDynamicResources();
    frameUniformBuffer?.destroy();
    frameUniformBuffer = undefined;
    objectUniformBuffer?.destroy();
    objectUniformBuffer = undefined;
    whiteTexture?.destroy();
    whiteTexture = undefined;
    if (contextConfigured) {
      contextConfigured = false;
      context.unconfigure?.();
    }
  };

  const recreateDepthTexture = (w: number, h: number): GPUTextureView3D => {
    const nextTexture = device.createTexture({
      size: { width: Math.max(1, w), height: Math.max(1, h) },
      format: 'depth24plus',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    let nextView: GPUTextureView3D;
    try {
      nextView = nextTexture.createView();
    } catch (error) {
      nextTexture.destroy();
      throw error;
    }
    depthTexture?.destroy();
    depthTexture = nextTexture;
    depthTextureView = nextView;
    return nextView;
  };

  const ensureObjectCapacity = (count: number): void => {
    if (count <= objectCapacity) return;
    let next = objectCapacity;
    while (next < count) next *= 2;
    const nextBuffer = device.createBuffer({
      size: next * alignStride,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    let nextBindGroup: GPUBindGroup3D;
    try {
      nextBindGroup = device.createBindGroup({
        layout: objectLayout,
        entries: [
          {
            binding: 0,
            resource: { buffer: nextBuffer, offset: 0, size: OBJECT_UNIFORM_BYTES },
          },
        ],
      });
    } catch (error) {
      nextBuffer.destroy();
      throw error;
    }
    objectUniformBuffer?.destroy();
    objectCapacity = next;
    objectUniformData = new Float32Array(objectCapacity * objectStrideFloats);
    objectUniformBuffer = nextBuffer;
    objectBindGroup = nextBindGroup;
  };

  const ensureInstancedLayout = (): {
    readonly shaderModule: GPUShaderModule3D;
    readonly objectLayout: GPUBindGroupLayout3D;
    readonly pipelineLayout: GPUPipelineLayout3D;
  } => {
    // 懒创建实例化着色器与布局，避免仅渲染单实例网格时额外分配 GPU 资源。
    if (!instancedShaderModule) {
      instancedShaderModule = device.createShaderModule({ code: MESH_3D_INSTANCED_WGSL });
    }
    if (!instancedObjectLayout) {
      instancedObjectLayout = device.createBindGroupLayout({
        entries: INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES,
      });
    }
    if (!instancedPipelineLayout) {
      instancedPipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [frameLayout, instancedObjectLayout, materialLayout],
      });
    }
    return {
      shaderModule: instancedShaderModule,
      objectLayout: instancedObjectLayout,
      pipelineLayout: instancedPipelineLayout,
    };
  };

  const getInstancedOpaquePipeline = (doubleSided: boolean): GPURenderPipeline3D => {
    if (doubleSided) {
      if (!instancedOpaqueNonePipeline) {
        const { shaderModule: mod, pipelineLayout: layout } = ensureInstancedLayout();
        instancedOpaqueNonePipeline = device.createRenderPipeline(
          createInstancedMesh3DPipelineDescriptor({
            layout,
            shaderModule: mod,
            format,
            cullMode: 'none',
          }),
        );
      }
      return instancedOpaqueNonePipeline;
    }
    if (!instancedOpaqueBackPipeline) {
      const { shaderModule: mod, pipelineLayout: layout } = ensureInstancedLayout();
      instancedOpaqueBackPipeline = device.createRenderPipeline(
        createInstancedMesh3DPipelineDescriptor({
          layout,
          shaderModule: mod,
          format,
          cullMode: 'back',
        }),
      );
    }
    return instancedOpaqueBackPipeline;
  };

  const ensureInstanceCapacity = (count: number): void => {
    if (count <= instanceCapacity && instanceBuffer && instanceBindGroup) return;
    const { objectLayout: layout } = ensureInstancedLayout();
    let next = Math.max(64, instanceCapacity || 64);
    while (next < count) next *= 2;
    const nextBuffer = device.createBuffer({
      size: next * INSTANCE_STRIDE_BYTES,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
    });
    let nextBindGroup: GPUBindGroup3D;
    try {
      nextBindGroup = device.createBindGroup({
        layout,
        entries: [
          {
            binding: 0,
            resource: { buffer: nextBuffer, offset: 0, size: next * INSTANCE_STRIDE_BYTES },
          },
        ],
      });
    } catch (error) {
      nextBuffer.destroy();
      throw error;
    }
    instanceBuffer?.destroy();
    instanceCapacity = next;
    instanceData = new Float32Array(instanceCapacity * INSTANCE_STRIDE_FLOATS);
    instanceBuffer = nextBuffer;
    instanceBindGroup = nextBindGroup;
  };

  const getGpuMesh = (geometry: MeshGeometry): GpuMeshEntry => {
    const cached = meshCache.get(geometry);
    if (cached) {
      cached.lastUsedFrame = frameIndex;
      return cached;
    }

    const interleaved = interleaveGeometry(geometry.positions, geometry.normals, geometry.uvs);
    const vertexBytes = Math.ceil(interleaved.byteLength / 4) * 4;
    let vertexBuffer: GPUBuffer3D | undefined;
    let indexBuffer: GPUBuffer3D | undefined;
    try {
      vertexBuffer = device.createBuffer({
        size: Math.max(4, vertexBytes),
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, interleaved);

      const indexFormat: GPUIndexFormat3D =
        geometry.indices instanceof Uint32Array ? 'uint32' : 'uint16';
      const indexBytes = Math.ceil(geometry.indices.byteLength / 4) * 4;
      indexBuffer = device.createBuffer({
        size: Math.max(4, indexBytes),
        usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      if (geometry.indices.byteLength % 4 === 0) {
        device.queue.writeBuffer(indexBuffer, 0, geometry.indices);
      } else {
        // WebGPU writeBuffer requires 4-byte aligned size for Uint16Array with odd index counts.
        const padded = new Uint8Array(indexBytes);
        padded.set(
          new Uint8Array(
            geometry.indices.buffer,
            geometry.indices.byteOffset,
            geometry.indices.byteLength,
          ),
        );
        device.queue.writeBuffer(indexBuffer, 0, padded);
      }

      const entry: GpuMeshEntry = {
        vertexBuffer,
        indexBuffer,
        indexCount: geometry.indexCount,
        indexFormat,
        lastUsedFrame: frameIndex,
      };
      meshCache.set(geometry, entry);
      return entry;
    } catch (error) {
      vertexBuffer?.destroy();
      indexBuffer?.destroy();
      throw error;
    }
  };

  const getMaterialBindGroup = (source: CanvasImageSource | undefined): GPUBindGroup3D => {
    if (!source) return defaultMaterialBindGroup;
    const cached = textureCache.get(source);
    if (cached) {
      cached.lastUsedFrame = frameIndex;
      return cached.bindGroup;
    }
    const { width: texW, height: texH } = getSourceDimensions(source);
    if (texW <= 0 || texH <= 0) return defaultMaterialBindGroup;
    const uploadSource = rasterizeImageElement(source, texW, texH);
    const texture = device.createTexture({
      size: { width: texW, height: texH },
      format: 'rgba8unorm',
      usage:
        GPU_TEXTURE_USAGE.TEXTURE_BINDING |
        GPU_TEXTURE_USAGE.COPY_DST |
        GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    try {
      device.queue.copyExternalImageToTexture(
        { source: uploadSource },
        { texture },
        { width: texW, height: texH },
      );
      const bindGroup = device.createBindGroup({
        layout: materialLayout,
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: texture.createView() },
        ],
      });
      textureCache.set(source, { texture, bindGroup, lastUsedFrame: frameIndex });
      return bindGroup;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  };

  const evictStaleTextures = (): void => {
    if (textureTtlFrames <= 0 || textureCache.size === 0) return;
    for (const [source, entry] of textureCache) {
      if (frameIndex - entry.lastUsedFrame > textureTtlFrames) {
        entry.texture.destroy();
        textureCache.delete(source);
      }
    }
  };

  const evictStaleMeshes = (): void => {
    if (meshTtlFrames <= 0) return;
    if (meshCache.size > 0) {
      for (const [geometry, entry] of meshCache) {
        if (frameIndex - entry.lastUsedFrame > meshTtlFrames) {
          entry.vertexBuffer.destroy();
          entry.indexBuffer.destroy();
          meshCache.delete(geometry);
        }
      }
    }
    if (billboardQuadCache.size > 0) {
      for (const [key, entry] of billboardQuadCache) {
        if (frameIndex - entry.lastUsedFrame > meshTtlFrames) {
          billboardQuadCache.delete(key);
        }
      }
    }
  };

  const getBillboardQuadGeometry = (
    u0: number,
    v0: number,
    u1: number,
    v1: number,
  ): MeshGeometry => {
    if (u0 === 0 && v0 === 0 && u1 === 1 && v1 === 1) {
      return defaultBillboardQuad;
    }
    const key = `${u0},${v0},${u1},${v1}`;
    const cached = billboardQuadCache.get(key);
    if (cached) {
      cached.lastUsedFrame = frameIndex;
      return cached.geometry;
    }
    const geometry = createBillboardQuadGeometry(u0, v0, u1, v1);
    billboardQuadCache.set(key, { geometry, lastUsedFrame: frameIndex });
    return geometry;
  };

  const getAdditivePipeline = (): GPURenderPipeline3D => {
    if (!additivePipeline) {
      const base = createMesh3DPipelineDescriptor({
        layout: pipelineLayout,
        shaderModule,
        format,
        cullMode: 'none',
        transparent: true,
      });
      // 懒创建加色混合管线，避免纯网格场景多出未使用的管线对象。
      additivePipeline = device.createRenderPipeline({
        ...base,
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [
            {
              format,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
              },
            },
          ],
        },
      });
    }
    return additivePipeline;
  };

  const resize = (
    nextWidth = logicalWidth,
    nextHeight = logicalHeight,
    nextRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  ): void => {
    if (disposed || deviceLost) return;
    if (![nextWidth, nextHeight, nextRatio].every((v) => Number.isFinite(v) && v > 0)) {
      throw new Error('Invalid WebGPU 3D canvas dimensions');
    }
    const ratio = Math.min(nextRatio, 2);
    const nextBufW = Math.max(1, Math.round(nextWidth * ratio));
    const nextBufH = Math.max(1, Math.round(nextHeight * ratio));
    const changed =
      !initialized ||
      logicalWidth !== nextWidth ||
      logicalHeight !== nextHeight ||
      currentRatio !== ratio ||
      canvas.width !== nextBufW ||
      canvas.height !== nextBufH;
    if (!changed) return;

    logicalWidth = nextWidth;
    logicalHeight = nextHeight;
    currentRatio = ratio;
    bufferWidth = nextBufW;
    bufferHeight = nextBufH;
    if (canvas.width !== nextBufW) canvas.width = nextBufW;
    if (canvas.height !== nextBufH) canvas.height = nextBufH;
    context.configure({ device, format, alphaMode: 'opaque' });
    contextConfigured = true;
    recreateDepthTexture(bufferWidth, bufferHeight);
    initialized = true;
  };

  try {
    shaderModule = device.createShaderModule({ code: MESH_3D_WGSL });
    frameLayout = device.createBindGroupLayout({ entries: FRAME_BIND_GROUP_LAYOUT_ENTRIES });
    objectLayout = device.createBindGroupLayout({ entries: OBJECT_BIND_GROUP_LAYOUT_ENTRIES });
    materialLayout = device.createBindGroupLayout({
      entries: MATERIAL_BIND_GROUP_LAYOUT_ENTRIES,
    });
    pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [frameLayout, objectLayout, materialLayout],
    });

    opaqueBackPipeline = device.createRenderPipeline(
      createMesh3DPipelineDescriptor({
        layout: pipelineLayout,
        shaderModule,
        format,
        cullMode: 'back',
        transparent: false,
      }),
    );
    opaqueNonePipeline = device.createRenderPipeline(
      createMesh3DPipelineDescriptor({
        layout: pipelineLayout,
        shaderModule,
        format,
        cullMode: 'none',
        transparent: false,
      }),
    );
    transparentBackPipeline = device.createRenderPipeline(
      createMesh3DPipelineDescriptor({
        layout: pipelineLayout,
        shaderModule,
        format,
        cullMode: 'back',
        transparent: true,
      }),
    );
    transparentNonePipeline = device.createRenderPipeline(
      createMesh3DPipelineDescriptor({
        layout: pipelineLayout,
        shaderModule,
        format,
        cullMode: 'none',
        transparent: true,
      }),
    );

    frameUniformBuffer = device.createBuffer({
      size: FRAME_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    frameBindGroup = device.createBindGroup({
      layout: frameLayout,
      entries: [
        {
          binding: 0,
          resource: { buffer: frameUniformBuffer, offset: 0, size: FRAME_UNIFORM_BYTES },
        },
      ],
    });

    objectUniformBuffer = device.createBuffer({
      size: objectCapacity * alignStride,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    objectBindGroup = device.createBindGroup({
      layout: objectLayout,
      entries: [
        {
          binding: 0,
          resource: { buffer: objectUniformBuffer, offset: 0, size: OBJECT_UNIFORM_BYTES },
        },
      ],
    });

    sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    whiteTexture = device.createTexture({
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: whiteTexture },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1 },
    );
    defaultMaterialBindGroup = device.createBindGroup({
      layout: materialLayout,
      entries: [
        { binding: 0, resource: sampler },
        { binding: 1, resource: whiteTexture.createView() },
      ],
    });

    resize(width, height, pixelRatio);
  } catch (error) {
    dispose();
    throw error;
  }

  // 初始化全部成功后再监听 device.lost，避免构造失败后仍触发外部回调。
  void device.lost.then((info) => {
    if (disposed) return;
    deviceLost = true;
    releaseDynamicResources();
    options.onDeviceLost?.(info);
  });

  const renderer: WebGPU3DRenderer = {
    canvas,
    get width() {
      return logicalWidth;
    },
    get height() {
      return logicalHeight;
    },
    get lastDrawCalls() {
      return lastDrawCalls;
    },
    get lastCulledCount() {
      return lastCulledCount;
    },
    get lost() {
      return deviceLost;
    },
    resize,
    toPoint(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
      return {
        x: Math.max(0, Math.min(logicalWidth, ((clientX - rect.left) * logicalWidth) / rect.width)),
        y: Math.max(
          0,
          Math.min(logicalHeight, ((clientY - rect.top) * logicalHeight) / rect.height),
        ),
      };
    },
    clear(color = '#0f172a') {
      clearColor = parseColorRGBA3D(color);
    },
    drawWorld(world: World, camera?: Camera3D) {
      if (disposed || deviceLost || !frameUniformBuffer || !objectUniformBuffer) return;

      const currentTexture = context.getCurrentTexture();
      const texW = currentTexture.width ?? canvas.width;
      const texH = currentTexture.height ?? canvas.height;
      if (!Number.isFinite(texW) || !Number.isFinite(texH) || texW <= 0 || texH <= 0) {
        return;
      }
      if (texW !== bufferWidth || texH !== bufferHeight || !depthTextureView) {
        recreateDepthTexture(texW, texH);
        bufferWidth = texW;
        bufferHeight = texH;
      }
      const activeDepthView = depthTextureView;
      if (!activeDepthView) return;

      frameIndex++;
      frameCache.clear();

      // When called by GameCanvas without a Camera3D argument, resolve ActiveCamera3D resource automatically.
      const activeCamera =
        camera instanceof Camera3D
          ? camera
          : world.hasResource(ActiveCamera3D)
            ? world.getResource(ActiveCamera3D)
            : defaultCamera;

      const aspect = logicalWidth / Math.max(1, logicalHeight);
      const viewProjection = activeCamera.getViewProjectionMatrix(aspect);
      const frustum = extractFrustum(viewProjection);

      // Collect first DirectionalLight3D and AmbientLight3D from world (with sensible daylight defaults).
      let lightDir = vec3Normalize({ x: 0.55, y: 0.85, z: 0.45 });
      let lightIntensity = 1.0;
      let lightRgb: readonly [number, number, number, number] = [1, 0.98, 0.94, 1];
      let ambientRgb: readonly [number, number, number, number] = [0.42, 0.48, 0.62, 1];
      let ambientIntensity = 0.5;

      const dirIter = world.bulkQuery(DirectionalLight3D);
      try {
        const { buffer } = dirIter.next().value!;
        if (buffer.length > 0) {
          const light = world.require(buffer[0]!, DirectionalLight3D);
          const norm = vec3Normalize({ x: light.dirX, y: light.dirY, z: light.dirZ });
          if (norm.x !== 0 || norm.y !== 0 || norm.z !== 0) lightDir = norm;
          if (light.intensity !== undefined) lightIntensity = light.intensity;
          if (light.color) lightRgb = parseColorRGBA3D(light.color);
        }
      } finally {
        dirIter.return?.();
      }

      const ambIter = world.bulkQuery(AmbientLight3D);
      try {
        const { buffer } = ambIter.next().value!;
        if (buffer.length > 0) {
          const amb = world.require(buffer[0]!, AmbientLight3D);
          if (amb.intensity !== undefined) ambientIntensity = amb.intensity;
          if (amb.color) ambientRgb = parseColorRGBA3D(amb.color);
        }
      } finally {
        ambIter.return?.();
      }

      frameUniformData.set(viewProjection, 0);
      frameUniformData[16] = activeCamera.x;
      frameUniformData[17] = activeCamera.y;
      frameUniformData[18] = activeCamera.z;
      frameUniformData[19] = 0;
      frameUniformData[20] = lightDir.x;
      frameUniformData[21] = lightDir.y;
      frameUniformData[22] = lightDir.z;
      frameUniformData[23] = lightIntensity;
      frameUniformData[24] = lightRgb[0];
      frameUniformData[25] = lightRgb[1];
      frameUniformData[26] = lightRgb[2];
      frameUniformData[27] = 0;
      frameUniformData[28] = ambientRgb[0];
      frameUniformData[29] = ambientRgb[1];
      frameUniformData[30] = ambientRgb[2];
      frameUniformData[31] = ambientIntensity;
      device.queue.writeBuffer(frameUniformBuffer, 0, frameUniformData);

      const resolveTransform = createTransform3DResolver(world, frameCache);
      const opaqueMeshGroups: OpaqueBatchGroup[] = [];
      const opaqueGroupIndex = new Map<
        MeshGeometry,
        Map<CanvasImageSource | undefined, [OpaqueBatchGroup | undefined, OpaqueBatchGroup | undefined]>
      >();
      const opaqueBillboardItems: RenderItem[] = [];
      const transparentItems: RenderItem[] = [];
      let culled = 0;

      const meshIter = world.bulkQuery(Mesh3D);
      try {
        const { buffer } = meshIter.next().value!;
        for (const entity of buffer) {
          const mesh = world.require(entity, Mesh3D);
          if (mesh.visible === false || mesh.geometry.indexCount === 0) continue;

          const model = world.has(entity, Transform3D) ? resolveTransform(entity) : mat4Identity();
          const worldX = model[12] ?? 0;
          const worldY = model[13] ?? 0;
          const worldZ = model[14] ?? 0;
          const worldRadius = mesh.geometry.boundingRadius * maxScaleOf(model);
          if (!isSphereInFrustum(frustum, { x: worldX, y: worldY, z: worldZ }, worldRadius)) {
            culled++;
            continue;
          }

          const mat = mesh.material;
          const parsedColor = mat?.color ? parseColorRGBA3D(mat.color) : ([1, 1, 1, 1] as const);
          const alpha = parsedColor[3] * (mat?.opacity ?? 1);
          if (alpha <= 0) continue;

          const dx = worldX - activeCamera.x;
          const dy = worldY - activeCamera.y;
          const dz = worldZ - activeCamera.z;
          const item: RenderItem = {
            geometry: mesh.geometry,
            model,
            normalMatrix: computeNormalMatrix(model),
            color: [parsedColor[0], parsedColor[1], parsedColor[2], alpha],
            texture: mat?.texture,
            doubleSided: mat?.doubleSided === true,
            transparent: alpha < 0.999,
            additive: false,
            unlit: mat?.unlit === true,
            shininess: mat?.shininess ?? 32,
            specularStrength: mat?.specularStrength ?? 0.28,
            distanceSq: dx * dx + dy * dy + dz * dz,
          };
          if (item.transparent) {
            transparentItems.push(item);
          } else {
            // 按 (geometry, texture, doubleSided) 归组并保持首次出现顺序，满足 >= 2 个同组实例自动合批。
            let byTexture = opaqueGroupIndex.get(item.geometry);
            if (!byTexture) {
              byTexture = new Map();
              opaqueGroupIndex.set(item.geometry, byTexture);
            }
            let sidePair = byTexture.get(item.texture);
            if (!sidePair) {
              sidePair = [undefined, undefined];
              byTexture.set(item.texture, sidePair);
            }
            const sideIdx = item.doubleSided ? 1 : 0;
            let group = sidePair[sideIdx];
            if (!group) {
              group = {
                geometry: item.geometry,
                texture: item.texture,
                doubleSided: item.doubleSided,
                items: [],
              };
              sidePair[sideIdx] = group;
              opaqueMeshGroups.push(group);
            }
            group.items.push(item);
          }
        }
      } finally {
        meshIter.return?.();
      }

      const cameraPos = { x: activeCamera.x, y: activeCamera.y, z: activeCamera.z };
      const cameraUp = { x: activeCamera.upX, y: activeCamera.upY, z: activeCamera.upZ };
      const billboardIter = world.bulkQuery(Billboard3D);
      try {
        const { buffer } = billboardIter.next().value!;
        for (const entity of buffer) {
          const billboard = world.require(entity, Billboard3D);
          if (
            billboard.visible === false ||
            !Number.isFinite(billboard.width) ||
            !Number.isFinite(billboard.height) ||
            billboard.width <= 0 ||
            billboard.height <= 0
          ) {
            continue;
          }

          const transform = world.has(entity, Transform3D) ? resolveTransform(entity) : undefined;
          const worldPos = transform
            ? { x: transform[12] ?? 0, y: transform[13] ?? 0, z: transform[14] ?? 0 }
            : { x: 0, y: 0, z: 0 };

          const model = computeBillboardMatrix(
            worldPos,
            cameraPos,
            cameraUp,
            billboard.width,
            billboard.height,
            billboard.mode ?? 'spherical',
            billboard.anchorX,
            billboard.anchorY,
          );
          const centerX = model[12] ?? worldPos.x;
          const centerY = model[13] ?? worldPos.y;
          const centerZ = model[14] ?? worldPos.z;
          const boundingRadius = 0.5 * Math.hypot(billboard.width, billboard.height);
          if (!isSphereInFrustum(frustum, { x: centerX, y: centerY, z: centerZ }, boundingRadius)) {
            culled++;
            continue;
          }

          const parsedColor = billboard.tint
            ? parseColorRGBA3D(billboard.tint)
            : ([1, 1, 1, 1] as const);
          const alpha = parsedColor[3] * (billboard.opacity ?? 1);
          if (alpha <= 0) continue;

          let geometry = defaultBillboardQuad;
          if (billboard.frame && billboard.image) {
            const { width: texW, height: texH } = getSourceDimensions(billboard.image);
            if (texW > 0 && texH > 0) {
              const u0 = billboard.frame.x / texW;
              const v0 = billboard.frame.y / texH;
              const u1 = (billboard.frame.x + billboard.frame.width) / texW;
              const v1 = (billboard.frame.y + billboard.frame.height) / texH;
              if (
                Number.isFinite(u0) &&
                Number.isFinite(v0) &&
                Number.isFinite(u1) &&
                Number.isFinite(v1)
              ) {
                geometry = getBillboardQuadGeometry(u0, v0, u1, v1);
              }
            }
          }

          const additive = billboard.blendMode === 'additive';
          // 带纹理的 2D 精灵默认含透明像素通道，需走透明排序与 alpha 混合以保证边缘正确融合。
          const transparent = additive || alpha < 0.999 || billboard.image !== undefined;
          const dx = centerX - activeCamera.x;
          const dy = centerY - activeCamera.y;
          const dz = centerZ - activeCamera.z;
          const item: RenderItem = {
            geometry,
            model,
            normalMatrix: computeNormalMatrix(model),
            color: [parsedColor[0], parsedColor[1], parsedColor[2], alpha],
            texture: billboard.image,
            doubleSided: true,
            transparent,
            additive,
            unlit: true,
            shininess: 1,
            specularStrength: 0,
            distanceSq: dx * dx + dy * dy + dz * dz,
          };
          if (item.transparent) transparentItems.push(item);
          else opaqueBillboardItems.push(item);
        }
      } finally {
        billboardIter.return?.();
      }

      const instancedBatches: Array<{
        readonly group: OpaqueBatchGroup;
        readonly firstInstance: number;
        readonly instanceCount: number;
      }> = [];
      const singleOpaqueItems: RenderItem[] = [];
      let totalInstances = 0;

      for (let i = 0; i < opaqueMeshGroups.length; i++) {
        const group = opaqueMeshGroups[i]!;
        if (group.items.length >= 2) {
          instancedBatches.push({
            group,
            firstInstance: totalInstances,
            instanceCount: group.items.length,
          });
          totalInstances += group.items.length;
        } else {
          singleOpaqueItems.push(group.items[0]!);
        }
      }
      for (let i = 0; i < opaqueBillboardItems.length; i++) {
        singleOpaqueItems.push(opaqueBillboardItems[i]!);
      }

      if (totalInstances > 0) {
        ensureInstanceCapacity(totalInstances);
        for (let b = 0; b < instancedBatches.length; b++) {
          const batch = instancedBatches[b]!;
          const items = batch.group.items;
          for (let j = 0; j < items.length; j++) {
            writeObjectUniformBlock(
              instanceData,
              (batch.firstInstance + j) * INSTANCE_STRIDE_FLOATS,
              items[j]!,
            );
          }
        }
        if (instanceBuffer) {
          device.queue.writeBuffer(
            instanceBuffer,
            0,
            instanceData.subarray(0, totalInstances * INSTANCE_STRIDE_FLOATS),
          );
        }
      }

      // Painter's sort back-to-front for alpha-blended meshes.
      transparentItems.sort((a, b) => b.distanceSq - a.distanceSq);
      const singleItems =
        transparentItems.length === 0
          ? singleOpaqueItems
          : [...singleOpaqueItems, ...transparentItems];
      ensureObjectCapacity(singleItems.length);

      for (let i = 0; i < singleItems.length; i++) {
        writeObjectUniformBlock(objectUniformData, i * objectStrideFloats, singleItems[i]!);
      }
      if (singleItems.length > 0 && objectUniformBuffer) {
        device.queue.writeBuffer(
          objectUniformBuffer,
          0,
          objectUniformData.subarray(
            0,
            (singleItems.length - 1) * objectStrideFloats + OBJECT_UNIFORM_FLOATS,
          ),
        );
      }

      // 在 beginRenderPass 前预上传全部网格与材质，避免上传抛错导致未闭合的 render pass 或资源泄漏。
      const resolvedInstancedBatches: Array<{
        readonly gpuMesh: GpuMeshEntry;
        readonly materialBindGroup: GPUBindGroup3D;
        readonly pipeline: GPURenderPipeline3D;
        readonly firstInstance: number;
        readonly instanceCount: number;
      }> = [];
      for (let i = 0; i < instancedBatches.length; i++) {
        const batch = instancedBatches[i]!;
        resolvedInstancedBatches.push({
          gpuMesh: getGpuMesh(batch.group.geometry),
          materialBindGroup: getMaterialBindGroup(batch.group.texture),
          pipeline: getInstancedOpaquePipeline(batch.group.doubleSided),
          firstInstance: batch.firstInstance,
          instanceCount: batch.instanceCount,
        });
      }

      const resolvedSingleItems: Array<{
        readonly item: RenderItem;
        readonly gpuMesh: GpuMeshEntry;
        readonly materialBindGroup: GPUBindGroup3D;
        readonly pipeline: GPURenderPipeline3D;
      }> = [];
      for (let i = 0; i < singleItems.length; i++) {
        const item = singleItems[i]!;
        const pipeline = item.additive
          ? getAdditivePipeline()
          : item.transparent
            ? item.doubleSided
              ? transparentNonePipeline
              : transparentBackPipeline
            : item.doubleSided
              ? opaqueNonePipeline
              : opaqueBackPipeline;
        resolvedSingleItems.push({
          item,
          gpuMesh: getGpuMesh(item.geometry),
          materialBindGroup: getMaterialBindGroup(item.texture),
          pipeline,
        });
      }

      const colorView = currentTexture.createView();
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            clearValue: {
              r: clearColor[0],
              g: clearColor[1],
              b: clearColor[2],
              a: clearColor[3],
            },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: activeDepthView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });

      try {
        pass.setBindGroup(0, frameBindGroup);
        let activePipeline: GPURenderPipeline3D | undefined;

        if (resolvedInstancedBatches.length > 0 && instanceBindGroup) {
          pass.setBindGroup(1, instanceBindGroup);
          for (let i = 0; i < resolvedInstancedBatches.length; i++) {
            const batch = resolvedInstancedBatches[i]!;
            if (batch.pipeline !== activePipeline) {
              pass.setPipeline(batch.pipeline);
              activePipeline = batch.pipeline;
            }
            pass.setBindGroup(2, batch.materialBindGroup);
            pass.setVertexBuffer(0, batch.gpuMesh.vertexBuffer);
            pass.setIndexBuffer(batch.gpuMesh.indexBuffer, batch.gpuMesh.indexFormat);
            pass.drawIndexed(
              batch.gpuMesh.indexCount,
              batch.instanceCount,
              0,
              0,
              batch.firstInstance,
            );
          }
        }

        for (let i = 0; i < resolvedSingleItems.length; i++) {
          const { gpuMesh, materialBindGroup, pipeline } = resolvedSingleItems[i]!;
          if (pipeline !== activePipeline) {
            pass.setPipeline(pipeline);
            activePipeline = pipeline;
          }
          pass.setBindGroup(1, objectBindGroup, [i * alignStride]);
          pass.setBindGroup(2, materialBindGroup);
          pass.setVertexBuffer(0, gpuMesh.vertexBuffer);
          pass.setIndexBuffer(gpuMesh.indexBuffer, gpuMesh.indexFormat);
          pass.drawIndexed(gpuMesh.indexCount);
        }
      } finally {
        pass.end();
      }

      device.queue.submit([encoder.finish()]);
      lastDrawCalls = resolvedInstancedBatches.length + resolvedSingleItems.length;
      lastCulledCount = culled;
      evictStaleTextures();
      evictStaleMeshes();
    },
    dispose,
  };

  return renderer;
}
