/**
 * Minimal structural W3C WebGPU interfaces for 3D rendering.
 * Kept local and zero-dependency so `@xiaobaibaifqy/jingchuanchu-renderer-3d`
 * works cleanly in both browser runtimes and Node unit tests.
 */

export const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;

export const GPU_TEXTURE_USAGE = {
  COPY_SRC: 0x0001,
  COPY_DST: 0x0002,
  TEXTURE_BINDING: 0x0004,
  STORAGE_BINDING: 0x0008,
  RENDER_ATTACHMENT: 0x0010,
} as const;

export const GPU_SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4,
} as const;

export type GPUIndexFormat3D = 'uint16' | 'uint32';
export type GPUVertexFormat3D = 'float32' | 'float32x2' | 'float32x3' | 'float32x4';
export type GPUCullMode3D = 'none' | 'front' | 'back';
export type GPUFrontFace3D = 'ccw' | 'cw';
export type GPUCompareFunction3D =
  | 'never'
  | 'less'
  | 'equal'
  | 'less-equal'
  | 'greater'
  | 'not-equal'
  | 'greater-equal'
  | 'always';
export type GPUBlendFactor3D =
  | 'zero'
  | 'one'
  | 'src'
  | 'one-minus-src'
  | 'src-alpha'
  | 'one-minus-src-alpha'
  | 'dst'
  | 'one-minus-dst'
  | 'dst-alpha'
  | 'one-minus-dst-alpha';
export type GPUBlendOperation3D = 'add' | 'subtract' | 'reverse-subtract' | 'min' | 'max';

export interface GPUDeviceLostInfo3D {
  readonly reason: string;
  readonly message: string;
}

export interface GPUBuffer3D {
  readonly size: number;
  readonly usage?: number;
  destroy(): void;
}

export interface GPUTextureView3D {}

export interface GPUTexture3D {
  readonly width?: number;
  readonly height?: number;
  createView(): GPUTextureView3D;
  destroy(): void;
}

export interface GPUSampler3D {}
export interface GPUBindGroupLayout3D {}
export interface GPUBindGroup3D {}
export interface GPUPipelineLayout3D {}
export interface GPUShaderModule3D {}
export interface GPURenderPipeline3D {}
export interface GPUCommandBuffer3D {}

export interface GPUColor3D {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface GPURenderPassColorAttachment3D {
  readonly view: GPUTextureView3D;
  readonly clearValue?: GPUColor3D;
  readonly loadOp: 'clear' | 'load';
  readonly storeOp: 'store' | 'discard';
}

export interface GPURenderPassDepthStencilAttachment3D {
  readonly view: GPUTextureView3D;
  readonly depthClearValue?: number;
  readonly depthLoadOp?: 'clear' | 'load';
  readonly depthStoreOp?: 'store' | 'discard';
  readonly depthReadOnly?: boolean;
}

export interface GPURenderPassDescriptor3D {
  readonly colorAttachments: ReadonlyArray<GPURenderPassColorAttachment3D>;
  readonly depthStencilAttachment?: GPURenderPassDepthStencilAttachment3D;
}

export interface GPUVertexAttribute3D {
  readonly shaderLocation: number;
  readonly offset: number;
  readonly format: GPUVertexFormat3D;
}

export interface GPUVertexBufferLayout3D {
  readonly arrayStride: number;
  readonly stepMode?: 'vertex' | 'instance';
  readonly attributes: ReadonlyArray<GPUVertexAttribute3D>;
}

export interface GPUBlendComponent3D {
  readonly srcFactor?: GPUBlendFactor3D;
  readonly dstFactor?: GPUBlendFactor3D;
  readonly operation?: GPUBlendOperation3D;
}

export interface GPUBlendState3D {
  readonly color: GPUBlendComponent3D;
  readonly alpha: GPUBlendComponent3D;
}

export interface GPUColorTargetState3D {
  readonly format: string;
  readonly blend?: GPUBlendState3D;
  readonly writeMask?: number;
}

export interface GPUPrimitiveState3D {
  readonly topology?: 'point-list' | 'line-list' | 'line-strip' | 'triangle-list' | 'triangle-strip';
  readonly frontFace?: GPUFrontFace3D;
  readonly cullMode?: GPUCullMode3D;
}

export interface GPUDepthStencilState3D {
  readonly format: 'depth24plus';
  readonly depthWriteEnabled: boolean;
  readonly depthCompare: GPUCompareFunction3D;
}

export interface GPURenderPipelineDescriptor3D {
  readonly layout: GPUPipelineLayout3D | 'auto';
  readonly vertex: {
    readonly module: GPUShaderModule3D;
    readonly entryPoint: string;
    readonly buffers?: ReadonlyArray<GPUVertexBufferLayout3D>;
  };
  readonly fragment?: {
    readonly module: GPUShaderModule3D;
    readonly entryPoint: string;
    readonly targets: ReadonlyArray<GPUColorTargetState3D>;
  };
  readonly primitive?: GPUPrimitiveState3D;
  readonly depthStencil?: GPUDepthStencilState3D;
}

export interface GPUBindGroupLayoutEntry3D {
  readonly binding: number;
  readonly visibility: number;
  readonly buffer?: {
    readonly type?: 'uniform' | 'storage' | 'read-only-storage';
    readonly hasDynamicOffset?: boolean;
    readonly minBindingSize?: number;
  };
  readonly sampler?: {
    readonly type?: 'filtering' | 'non-filtering' | 'comparison';
  };
  readonly texture?: {
    readonly sampleType?: 'float' | 'unfilterable-float' | 'depth' | 'sint' | 'uint';
    readonly viewDimension?: '1d' | '2d' | '2d-array' | 'cube' | 'cube-array' | '3d';
    readonly multisampled?: boolean;
  };
}

export interface GPUBufferBinding3D {
  readonly buffer: GPUBuffer3D;
  readonly offset?: number;
  readonly size?: number;
}

export interface GPUBindGroupEntry3D {
  readonly binding: number;
  readonly resource: GPUBufferBinding3D | GPUSampler3D | GPUTextureView3D;
}

export interface GPUBufferDescriptor3D {
  readonly size: number;
  readonly usage: number;
  readonly mappedAtCreation?: boolean;
}

export interface GPUTextureDescriptor3D {
  readonly size: {
    readonly width: number;
    readonly height: number;
    readonly depthOrArrayLayers?: number;
  };
  readonly format: 'depth24plus' | 'rgba8unorm';
  readonly usage: number;
}

export interface GPUSamplerDescriptor3D {
  readonly addressModeU?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  readonly addressModeV?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  readonly addressModeW?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  readonly magFilter?: 'nearest' | 'linear';
  readonly minFilter?: 'nearest' | 'linear';
  readonly mipmapFilter?: 'nearest' | 'linear';
}

export interface GPURenderPassEncoder3D {
  setPipeline(pipeline: GPURenderPipeline3D): void;
  setBindGroup(
    index: number,
    bindGroup: GPUBindGroup3D,
    dynamicOffsets?: ReadonlyArray<number>,
  ): void;
  setVertexBuffer(slot: number, buffer: GPUBuffer3D, offset?: number, size?: number): void;
  setIndexBuffer(
    buffer: GPUBuffer3D,
    indexFormat: GPUIndexFormat3D,
    offset?: number,
    size?: number,
  ): void;
  setViewport?(
    x: number,
    y: number,
    width: number,
    height: number,
    minDepth: number,
    maxDepth: number,
  ): void;
  setScissorRect?(x: number, y: number, width: number, height: number): void;
  draw(
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number,
  ): void;
  drawIndexed(
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ): void;
  end(): void;
}

export interface GPUCommandEncoder3D {
  beginRenderPass(descriptor: GPURenderPassDescriptor3D): GPURenderPassEncoder3D;
  finish(): GPUCommandBuffer3D;
}

export interface GPUQueue3D {
  writeBuffer(
    buffer: GPUBuffer3D,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ): void;
  writeTexture(
    destination: { readonly texture: GPUTexture3D },
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: { readonly bytesPerRow: number; readonly rowsPerImage?: number },
    size: {
      readonly width: number;
      readonly height: number;
      readonly depthOrArrayLayers?: number;
    },
  ): void;
  copyExternalImageToTexture(
    source: { readonly source: CanvasImageSource; readonly flipY?: boolean },
    destination: { readonly texture: GPUTexture3D; readonly premultipliedAlpha?: boolean },
    copySize: {
      readonly width: number;
      readonly height: number;
      readonly depthOrArrayLayers?: number;
    },
  ): void;
  submit(commandBuffers: ReadonlyArray<GPUCommandBuffer3D>): void;
}

export interface GPUDevice3D {
  readonly queue: GPUQueue3D;
  readonly lost: Promise<GPUDeviceLostInfo3D>;
  readonly limits?: {
    readonly minUniformBufferOffsetAlignment?: number;
    readonly maxBufferSize?: number;
  };
  createShaderModule(descriptor: { readonly code: string }): GPUShaderModule3D;
  createBindGroupLayout(descriptor: {
    readonly entries: ReadonlyArray<GPUBindGroupLayoutEntry3D>;
  }): GPUBindGroupLayout3D;
  createPipelineLayout(descriptor: {
    readonly bindGroupLayouts: ReadonlyArray<GPUBindGroupLayout3D>;
  }): GPUPipelineLayout3D;
  createRenderPipeline(descriptor: GPURenderPipelineDescriptor3D): GPURenderPipeline3D;
  createBuffer(descriptor: GPUBufferDescriptor3D): GPUBuffer3D;
  createTexture(descriptor: GPUTextureDescriptor3D): GPUTexture3D;
  createSampler(descriptor?: GPUSamplerDescriptor3D): GPUSampler3D;
  createBindGroup(descriptor: {
    readonly layout: GPUBindGroupLayout3D;
    readonly entries: ReadonlyArray<GPUBindGroupEntry3D>;
  }): GPUBindGroup3D;
  createCommandEncoder(): GPUCommandEncoder3D;
  destroy(): void;
}

export interface GPUAdapter3D {
  requestDevice(descriptor?: Record<string, unknown>): Promise<GPUDevice3D | null>;
}

export interface GPU3D {
  requestAdapter(options?: {
    readonly powerPreference?: 'low-power' | 'high-performance';
  }): Promise<GPUAdapter3D | null>;
  getPreferredCanvasFormat(): string;
}

export interface GPUCanvasContext3D {
  configure(configuration: {
    readonly device: GPUDevice3D;
    readonly format: string;
    readonly alphaMode?: 'opaque' | 'premultiplied';
  }): void;
  getCurrentTexture(): GPUTexture3D;
  unconfigure?(): void;
}
