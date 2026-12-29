/**
 * Minimal structural WebGPU interfaces matching the W3C WebGPU specification.
 * Kept local so `@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu` stays zero-dependency
 * and works cleanly in both browser runtimes and Node unit tests.
 */

export const WEB_GPU_BUFFER_USAGE = {
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  COPY_DST: 0x0008,
} as const;

export const WEB_GPU_TEXTURE_USAGE = {
  COPY_DST: 0x0002,
  TEXTURE_BINDING: 0x0004,
  RENDER_ATTACHMENT: 0x0010,
} as const;

export const WEB_GPU_SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
} as const;

export interface WebGPUDeviceLostInfoLike {
  readonly reason: string;
  readonly message: string;
}

export interface WebGPUBufferLike {
  readonly size: number;
  destroy(): void;
}

export interface WebGPUTextureViewLike {}

export interface WebGPUTextureLike {
  createView(): WebGPUTextureViewLike;
  destroy(): void;
}

export interface WebGPUSamplerLike {}
export interface WebGPUBindGroupLayoutLike {}
export interface WebGPUBindGroupLike {}
export interface WebGPUPipelineLayoutLike {}
export interface WebGPUShaderModuleLike {}
export interface WebGPURenderPipelineLike {}
export interface WebGPUCommandBufferLike {}

export interface WebGPURenderPassEncoderLike {
  setPipeline(pipeline: WebGPURenderPipelineLike): void;
  setBindGroup(index: number, bindGroup: WebGPUBindGroupLike): void;
  setVertexBuffer(slot: number, buffer: WebGPUBufferLike, offset?: number, size?: number): void;
  draw(
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number,
  ): void;
  end(): void;
}

export interface WebGPUCommandEncoderLike {
  beginRenderPass(descriptor: {
    colorAttachments: ReadonlyArray<{
      view: WebGPUTextureViewLike;
      clearValue?: { r: number; g: number; b: number; a: number };
      loadOp: 'clear' | 'load';
      storeOp: 'store' | 'discard';
    }>;
  }): WebGPURenderPassEncoderLike;
  finish(): WebGPUCommandBufferLike;
}

export interface WebGPUQueueLike {
  writeBuffer(
    buffer: WebGPUBufferLike,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ): void;
  writeTexture(
    destination: {
      texture: WebGPUTextureLike;
      origin?: { x: number; y: number; z?: number };
    },
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: { bytesPerRow: number; rowsPerImage?: number },
    size: { width: number; height: number; depthOrArrayLayers?: number },
  ): void;
  copyExternalImageToTexture(
    source: { source: CanvasImageSource },
    destination: { texture: WebGPUTextureLike; premultipliedAlpha?: boolean },
    copySize: { width: number; height: number; depthOrArrayLayers?: number },
  ): void;
  submit(commandBuffers: ReadonlyArray<WebGPUCommandBufferLike>): void;
}

export interface WebGPUDeviceLike {
  readonly queue: WebGPUQueueLike;
  readonly lost: Promise<WebGPUDeviceLostInfoLike>;
  createShaderModule(descriptor: { code: string }): WebGPUShaderModuleLike;
  createBindGroupLayout(descriptor: {
    entries: ReadonlyArray<Record<string, unknown>>;
  }): WebGPUBindGroupLayoutLike;
  createPipelineLayout(descriptor: {
    bindGroupLayouts: ReadonlyArray<WebGPUBindGroupLayoutLike>;
  }): WebGPUPipelineLayoutLike;
  createRenderPipeline(descriptor: Record<string, unknown>): WebGPURenderPipelineLike;
  createBuffer(descriptor: { size: number; usage: number }): WebGPUBufferLike;
  createTexture(descriptor: {
    size: { width: number; height: number; depthOrArrayLayers?: number };
    format: string;
    usage: number;
  }): WebGPUTextureLike;
  createSampler(descriptor?: Record<string, unknown>): WebGPUSamplerLike;
  createBindGroup(descriptor: {
    layout: WebGPUBindGroupLayoutLike;
    entries: ReadonlyArray<{ binding: number; resource: unknown }>;
  }): WebGPUBindGroupLike;
  createCommandEncoder(): WebGPUCommandEncoderLike;
  destroy(): void;
}

export interface WebGPUAdapterLike {
  requestDevice(descriptor?: Record<string, unknown>): Promise<WebGPUDeviceLike | null>;
}

export interface WebGPUProviderLike {
  requestAdapter(options?: {
    powerPreference?: 'low-power' | 'high-performance';
  }): Promise<WebGPUAdapterLike | null>;
  getPreferredCanvasFormat(): string;
}

export interface WebGPUCanvasContextLike {
  configure(configuration: {
    device: WebGPUDeviceLike;
    format: string;
    alphaMode?: 'opaque' | 'premultiplied';
  }): void;
  getCurrentTexture(): WebGPUTextureLike;
  unconfigure?(): void;
}
