import {
  BLEND_EQUATION_2D,
  COMPOSITE_BLEND_EQUATION_2D,
  type BlendState2D,
} from './render-list.js';
import {
  WEB_GPU_BUFFER_USAGE,
  WEB_GPU_SHADER_STAGE,
  WEB_GPU_TEXTURE_USAGE,
  type WebGPUBindGroupLayoutLike,
  type WebGPUBufferLike,
  type WebGPUDeviceLike,
  type WebGPURenderPipelineLike,
  type WebGPUSamplerLike,
  type WebGPUTextureLike,
  type WebGPUTextureViewLike,
} from './webgpu-types.js';

/** 1 solid texture slot (0) + 7 sprite texture slots (1..7) per render batch. */
export const MAX_TEXTURE_SLOTS = 8;
/** 9 vec4<f32> attributes per sprite/shape instance (144 bytes). */
export const INSTANCE_FLOATS = 36;
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;

export const shaderSource = /* wgsl */ `
struct Uniforms {
  extent: vec2<f32>,
  _pad: vec2<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var texSampler: sampler;
@group(0) @binding(2) var tex0: texture_2d<f32>;
@group(0) @binding(3) var tex1: texture_2d<f32>;
@group(0) @binding(4) var tex2: texture_2d<f32>;
@group(0) @binding(5) var tex3: texture_2d<f32>;
@group(0) @binding(6) var tex4: texture_2d<f32>;
@group(0) @binding(7) var tex5: texture_2d<f32>;
@group(0) @binding(8) var tex6: texture_2d<f32>;
@group(0) @binding(9) var tex7: texture_2d<f32>;

struct InstanceInput {
  @location(0) matRow0: vec4<f32>,      // (a, c, tx, x0)
  @location(1) matRow1: vec4<f32>,      // (b, d, ty, y0)
  @location(2) sizeFlags: vec4<f32>,    // (w, h, circleMask, textureSlot)
  @location(3) uvRect: vec4<f32>,       // (u0, v0, u1, v1)
  @location(4) uvBounds: vec4<f32>,     // (minU, minV, maxU, maxV)
  @location(5) tint: vec4<f32>,         // (r, g, b, a)
  @location(6) effectParams: vec4<f32>, // (effectId, intensity, alphaThreshold, hasColorAdd)
  @location(7) effectColor: vec4<f32>,  // (r, g, b, a)
  @location(8) colorAdd: vec4<f32>,     // (r, g, b, 0)
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) tint: vec4<f32>,
  @location(2) @interpolate(flat) bounds: vec4<f32>,
  @location(3) @interpolate(flat) circleMask: f32,
  @location(4) @interpolate(flat) textureSlot: u32,
  @location(5) @interpolate(flat) effectParams: vec4<f32>,
  @location(6) @interpolate(flat) effectColor: vec4<f32>,
  @location(7) @interpolate(flat) colorAdd: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, inst: InstanceInput) -> VertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vid];
  let px = inst.matRow0.w + corner.x * inst.sizeFlags.x;
  let py = inst.matRow1.w + corner.y * inst.sizeFlags.y;
  let wx = inst.matRow0.x * px + inst.matRow0.y * py + inst.matRow0.z;
  let wy = inst.matRow1.x * px + inst.matRow1.y * py + inst.matRow1.z;
  let ndc = vec2<f32>(
    wx / uniforms.extent.x * 2.0 - 1.0,
    1.0 - wy / uniforms.extent.y * 2.0,
  );

  var out: VertexOutput;
  out.position = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = mix(inst.uvRect.xy, inst.uvRect.zw, corner);
  out.tint = inst.tint;
  out.bounds = inst.uvBounds;
  out.circleMask = inst.sizeFlags.z;
  out.textureSlot = u32(inst.sizeFlags.w + 0.5);
  out.effectParams = inst.effectParams;
  out.effectColor = inst.effectColor;
  out.colorAdd = inst.colorAdd;
  return out;
}

fn sampleSlot(slot: u32, uv: vec2<f32>) -> vec4<f32> {
  // Use textureSampleLevel at LOD 0 so dynamic slot branching stays valid in WGSL.
  switch (slot) {
    case 1u: { return textureSampleLevel(tex1, texSampler, uv, 0.0); }
    case 2u: { return textureSampleLevel(tex2, texSampler, uv, 0.0); }
    case 3u: { return textureSampleLevel(tex3, texSampler, uv, 0.0); }
    case 4u: { return textureSampleLevel(tex4, texSampler, uv, 0.0); }
    case 5u: { return textureSampleLevel(tex5, texSampler, uv, 0.0); }
    case 6u: { return textureSampleLevel(tex6, texSampler, uv, 0.0); }
    case 7u: { return textureSampleLevel(tex7, texSampler, uv, 0.0); }
    default: { return textureSampleLevel(tex0, texSampler, uv, 0.0); }
  }
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let clampedUv = clamp(in.uv, in.bounds.xy, in.bounds.zw);
  let texel = sampleSlot(in.textureSlot, clampedUv);
  // Compute fwidth in uniform control flow before any branches.
  let distanceToEdge = length(in.uv * 2.0 - 1.0) - 1.0;
  let edgeWidth = max(fwidth(distanceToEdge), 0.0001);
  let circleCoverage = clamp(0.5 - distanceToEdge / edgeWidth, 0.0, 1.0);
  let coverage = select(1.0, circleCoverage, in.circleMask > 0.5);

  let effectId = in.effectParams.x;
  let hasColorAdd = in.effectParams.w;

  // Internal darkness lightmap composite: treat premultiplied texel RGB as light intensity.
  if (effectId > 5.5) {
    let alpha = in.tint.a;
    return vec4<f32>(texel.rgb * in.tint.rgb * alpha, alpha);
  }

  if (effectId < 0.5 && hasColorAdd < 0.5) {
    return vec4<f32>(texel.rgb * in.tint.rgb, texel.a) * (in.tint.a * coverage);
  }

  let baseAlpha = texel.a;
  var alpha = baseAlpha * in.tint.a * coverage;
  let straight = select(vec3<f32>(0.0), texel.rgb / max(baseAlpha, 0.0001), baseAlpha > 0.0001);
  var rgb = straight * in.tint.rgb;

  if (effectId > 0.5 && effectId < 1.5) {
    // 1: flash
    rgb = mix(rgb, in.effectColor.rgb, clamp(in.effectParams.y, 0.0, 1.0));
  } else if (effectId >= 1.5 && effectId < 2.5) {
    // 2: colorize (with alphaThreshold)
    if (baseAlpha >= in.effectParams.z) {
      let luma = dot(rgb, vec3<f32>(0.299, 0.587, 0.114));
      rgb = mix(rgb, vec3<f32>(luma) * in.effectColor.rgb, clamp(in.effectParams.y, 0.0, 1.0));
    }
  } else if (effectId >= 2.5 && effectId < 3.5) {
    // 3: grayscale
    let luma = dot(rgb, vec3<f32>(0.299, 0.587, 0.114));
    rgb = mix(rgb, vec3<f32>(luma), clamp(in.effectParams.y, 0.0, 1.0));
  } else if (effectId >= 3.5 && effectId < 4.5) {
    // 4: brightness
    rgb = clamp(rgb * max(in.effectParams.y, 0.0), vec3<f32>(0.0), vec3<f32>(1.0));
  } else if (effectId >= 4.5 && effectId < 5.5) {
    // 5: silhouette (with alphaThreshold)
    if (baseAlpha < in.effectParams.z) {
      alpha = 0.0;
    } else {
      let k = clamp(in.effectParams.y, 0.0, 1.0);
      rgb = mix(rgb, in.effectColor.rgb, k);
      alpha = alpha * mix(1.0, in.effectColor.a, k);
    }
  }

  if (hasColorAdd > 0.5) {
    rgb = clamp(rgb + in.colorAdd.rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  alpha = clamp(alpha, 0.0, 1.0);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

export interface WebGPUPipeline {
  readonly renderPipeline: WebGPURenderPipelineLike;
  readonly additivePipeline: WebGPURenderPipelineLike;
  readonly multiplyPipeline: WebGPURenderPipelineLike;
  readonly bindGroupLayout: WebGPUBindGroupLayoutLike;
  readonly uniformBuffer: WebGPUBufferLike;
  readonly sampler: WebGPUSamplerLike;
  readonly linearSampler: WebGPUSamplerLike;
  readonly nearestSampler: WebGPUSamplerLike;
  readonly solidTexture: WebGPUTextureLike;
  readonly solidView: WebGPUTextureViewLike;
  dispose(): void;
}

export function createWebGPUPipeline(device: WebGPUDeviceLike, format: string): WebGPUPipeline {
  const module = device.createShaderModule({ code: shaderSource });
  const entries: Array<Record<string, unknown>> = [
    {
      binding: 0,
      visibility: WEB_GPU_SHADER_STAGE.VERTEX,
      buffer: { type: 'uniform' },
    },
    {
      binding: 1,
      visibility: WEB_GPU_SHADER_STAGE.FRAGMENT,
      sampler: { type: 'filtering' },
    },
  ];
  for (let slot = 0; slot < MAX_TEXTURE_SLOTS; slot++) {
    entries.push({
      binding: 2 + slot,
      visibility: WEB_GPU_SHADER_STAGE.FRAGMENT,
      texture: { sampleType: 'float' },
    });
  }

  const bindGroupLayout = device.createBindGroupLayout({ entries });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
  const makePipeline = (blendState: BlendState2D) =>
    device.createRenderPipeline({
      layout,
      vertex: {
        module,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: INSTANCE_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'float32x4' },
              { shaderLocation: 3, offset: 48, format: 'float32x4' },
              { shaderLocation: 4, offset: 64, format: 'float32x4' },
              { shaderLocation: 5, offset: 80, format: 'float32x4' },
              { shaderLocation: 6, offset: 96, format: 'float32x4' },
              { shaderLocation: 7, offset: 112, format: 'float32x4' },
              { shaderLocation: 8, offset: 128, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [
          {
            format,
            blend: {
              color: {
                srcFactor: blendState.color.srcFactor,
                dstFactor: blendState.color.dstFactor,
                operation: blendState.color.operation,
              },
              alpha: {
                srcFactor: blendState.alpha.srcFactor,
                dstFactor: blendState.alpha.dstFactor,
                operation: blendState.alpha.operation,
              },
            },
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

  const renderPipeline = makePipeline(BLEND_EQUATION_2D.normal);
  const additivePipeline = makePipeline(BLEND_EQUATION_2D.additive);
  const multiplyPipeline = makePipeline(COMPOSITE_BLEND_EQUATION_2D.multiply);

  const uniformBuffer = device.createBuffer({
    size: 16,
    usage: WEB_GPU_BUFFER_USAGE.UNIFORM | WEB_GPU_BUFFER_USAGE.COPY_DST,
  });
  const linearSampler = device.createSampler({
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });
  const nearestSampler = device.createSampler({
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'nearest',
    minFilter: 'nearest',
  });
  const solidTexture = device.createTexture({
    size: { width: 1, height: 1, depthOrArrayLayers: 1 },
    format: 'rgba8unorm',
    usage: WEB_GPU_TEXTURE_USAGE.TEXTURE_BINDING | WEB_GPU_TEXTURE_USAGE.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: solidTexture },
    new Uint8Array([255, 255, 255, 255]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    { width: 1, height: 1, depthOrArrayLayers: 1 },
  );
  const solidView = solidTexture.createView();

  return {
    renderPipeline,
    additivePipeline,
    multiplyPipeline,
    bindGroupLayout,
    uniformBuffer,
    sampler: linearSampler,
    linearSampler,
    nearestSampler,
    solidTexture,
    solidView,
    dispose() {
      uniformBuffer.destroy();
      solidTexture.destroy();
    },
  };
}
