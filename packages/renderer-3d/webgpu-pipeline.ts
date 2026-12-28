import {
  GPU_SHADER_STAGE,
  type GPUBindGroupLayoutEntry3D,
  type GPUColorTargetState3D,
  type GPUPipelineLayout3D,
  type GPURenderPipelineDescriptor3D,
  type GPUShaderModule3D,
  type GPUVertexBufferLayout3D,
} from './webgpu-types.js';

/**
 * Per-frame uniform block (32 floats = 128 bytes, 16-byte aligned):
 * - [0..15]  viewProjection: mat4x4<f32>
 * - [16..19] cameraPosition: vec4<f32> (xyz + pad)
 * - [20..23] lightDirection: vec4<f32> (xyz normalized direction toward light + intensity in w)
 * - [24..27] lightColor: vec4<f32> (rgb + pad)
 * - [28..31] ambientColor: vec4<f32> (rgb + intensity in w)
 */
export const FRAME_UNIFORM_FLOATS = 32;
export const FRAME_UNIFORM_BYTES = 128;

/**
 * Per-object uniform block (40 floats = 160 bytes) packed into 256-byte
 * dynamic-offset slots matching WebGPU's minimum uniform buffer offset alignment:
 * - [0..15]  model: mat4x4<f32>
 * - [16..31] normalMatrix: mat4x4<f32> (upper 3x3 inverse-transpose of model)
 * - [32..35] baseColor: vec4<f32> (rgba)
 * - [36..39] materialParams: vec4<f32> (hasTexture, unlit, shininess, specularStrength)
 */
export const OBJECT_UNIFORM_FLOATS = 40;
export const OBJECT_UNIFORM_BYTES = 160;
export const OBJECT_UNIFORM_STRIDE = 256;

/** Per-instance storage block stride (40 floats = 160 bytes, tightly packed `ObjectUniforms`). */
export const INSTANCE_STRIDE_FLOATS = OBJECT_UNIFORM_FLOATS;
export const INSTANCE_STRIDE_BYTES = OBJECT_UNIFORM_BYTES;

/** Interleaved mesh vertex layout: pos.xyz (3) + normal.xyz (3) + uv.xy (2) = 8 floats (32 bytes). */
export const MESH_3D_VERTEX_FLOATS = 8;
export const MESH_3D_VERTEX_STRIDE = 32;

export const MESH_3D_VERTEX_BUFFER_LAYOUT: GPUVertexBufferLayout3D = {
  arrayStride: MESH_3D_VERTEX_STRIDE,
  stepMode: 'vertex',
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
  ],
};

export const FRAME_BIND_GROUP_LAYOUT_ENTRIES: ReadonlyArray<GPUBindGroupLayoutEntry3D> = [
  {
    binding: 0,
    visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT,
    buffer: {
      type: 'uniform',
      minBindingSize: FRAME_UNIFORM_BYTES,
    },
  },
];

export const OBJECT_BIND_GROUP_LAYOUT_ENTRIES: ReadonlyArray<GPUBindGroupLayoutEntry3D> = [
  {
    binding: 0,
    visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT,
    buffer: {
      type: 'uniform',
      hasDynamicOffset: true,
      minBindingSize: OBJECT_UNIFORM_BYTES,
    },
  },
];

export const INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES: ReadonlyArray<GPUBindGroupLayoutEntry3D> =
  [
    {
      binding: 0,
      visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT,
      buffer: {
        type: 'read-only-storage',
        minBindingSize: INSTANCE_STRIDE_BYTES,
      },
    },
  ];

export const MATERIAL_BIND_GROUP_LAYOUT_ENTRIES: ReadonlyArray<GPUBindGroupLayoutEntry3D> = [
  {
    binding: 0,
    visibility: GPU_SHADER_STAGE.FRAGMENT,
    sampler: { type: 'filtering' },
  },
  {
    binding: 1,
    visibility: GPU_SHADER_STAGE.FRAGMENT,
    texture: { sampleType: 'float', viewDimension: '2d' },
  },
];

export const MESH_3D_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  cameraPosition: vec4<f32>,
  lightDirection: vec4<f32>,
  lightColor: vec4<f32>,
  ambientColor: vec4<f32>,
};

struct ObjectUniforms {
  model: mat4x4<f32>,
  normalMatrix: mat4x4<f32>,
  baseColor: vec4<f32>,
  materialParams: vec4<f32>, // x = hasTexture, y = unlit, z = shininess, w = specularStrength
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> obj: ObjectUniforms;
@group(2) @binding(0) var matSampler: sampler;
@group(2) @binding(1) var matTexture: texture_2d<f32>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  let worldPosition = obj.model * vec4<f32>(in.position, 1.0);
  let transformedNormal = (obj.normalMatrix * vec4<f32>(in.normal, 0.0)).xyz;

  var out: VertexOutput;
  out.clipPosition = frame.viewProjection * worldPosition;
  out.worldPos = worldPosition.xyz;
  out.worldNormal = transformedNormal;
  out.uv = in.uv;
  return out;
}

@fragment
fn fs_main(
  in: VertexOutput,
  @builtin(front_facing) frontFacing: bool,
) -> @location(0) vec4<f32> {
  // Always sample in uniform control flow before any material or lighting branches.
  let sampled = textureSample(matTexture, matSampler, in.uv);
  let texColor = mix(vec4<f32>(1.0, 1.0, 1.0, 1.0), sampled, clamp(obj.materialParams.x, 0.0, 1.0));
  let albedo = texColor * obj.baseColor;

  if (obj.materialParams.y > 0.5) {
    return albedo;
  }

  let normalLen = length(in.worldNormal);
  let unitNormal = select(
    vec3<f32>(0.0, 1.0, 0.0),
    in.worldNormal / max(normalLen, 1e-5),
    normalLen > 1e-5,
  );
  // Flip normal on back faces so double-sided meshes light accurately on both sides.
  let n = select(-unitNormal, unitNormal, frontFacing);

  let lightLen = length(frame.lightDirection.xyz);
  let l = select(
    vec3<f32>(0.0, 1.0, 0.0),
    frame.lightDirection.xyz / max(lightLen, 1e-5),
    lightLen > 1e-5,
  );
  let lightIntensity = max(frame.lightDirection.w, 0.0);

  let ambient = frame.ambientColor.rgb * max(frame.ambientColor.w, 0.0);
  let nDotL = max(dot(n, l), 0.0);
  let diffuse = frame.lightColor.rgb * (nDotL * lightIntensity);

  let toCamera = frame.cameraPosition.xyz - in.worldPos;
  let viewLen = length(toCamera);
  let v = select(
    vec3<f32>(0.0, 0.0, 1.0),
    toCamera / max(viewLen, 1e-5),
    viewLen > 1e-5,
  );
  let halfVec = l + v;
  let halfLen = length(halfVec);
  let h = select(n, halfVec / max(halfLen, 1e-5), halfLen > 1e-5);

  let shininess = max(obj.materialParams.z, 1.0);
  let specularStrength = max(obj.materialParams.w, 0.0);
  let specFactor = select(0.0, pow(max(dot(n, h), 0.0), shininess), nDotL > 0.0);
  let specular = frame.lightColor.rgb * (specFactor * specularStrength * lightIntensity);

  let litRgb = albedo.rgb * (ambient + diffuse) + specular;
  return vec4<f32>(litRgb, albedo.a);
}
`;

export const MESH_3D_INSTANCED_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  cameraPosition: vec4<f32>,
  lightDirection: vec4<f32>,
  lightColor: vec4<f32>,
  ambientColor: vec4<f32>,
};

struct ObjectUniforms {
  model: mat4x4<f32>,
  normalMatrix: mat4x4<f32>,
  baseColor: vec4<f32>,
  materialParams: vec4<f32>, // x = hasTexture, y = unlit, z = shininess, w = specularStrength
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<ObjectUniforms>;
@group(2) @binding(0) var matSampler: sampler;
@group(2) @binding(1) var matTexture: texture_2d<f32>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) baseColor: vec4<f32>,
  @location(4) @interpolate(flat) materialParams: vec4<f32>,
};

@vertex
fn vs_main(
  in: VertexInput,
  @builtin(instance_index) instanceIndex: u32,
) -> VertexOutput {
  let obj = instances[instanceIndex];
  let worldPosition = obj.model * vec4<f32>(in.position, 1.0);
  let transformedNormal = (obj.normalMatrix * vec4<f32>(in.normal, 0.0)).xyz;

  var out: VertexOutput;
  out.clipPosition = frame.viewProjection * worldPosition;
  out.worldPos = worldPosition.xyz;
  out.worldNormal = transformedNormal;
  out.uv = in.uv;
  out.baseColor = obj.baseColor;
  out.materialParams = obj.materialParams;
  return out;
}

@fragment
fn fs_main(
  in: VertexOutput,
  @builtin(front_facing) frontFacing: bool,
) -> @location(0) vec4<f32> {
  // Always sample in uniform control flow before any material or lighting branches.
  let sampled = textureSample(matTexture, matSampler, in.uv);
  let texColor = mix(vec4<f32>(1.0, 1.0, 1.0, 1.0), sampled, clamp(in.materialParams.x, 0.0, 1.0));
  let albedo = texColor * in.baseColor;

  if (in.materialParams.y > 0.5) {
    return albedo;
  }

  let normalLen = length(in.worldNormal);
  let unitNormal = select(
    vec3<f32>(0.0, 1.0, 0.0),
    in.worldNormal / max(normalLen, 1e-5),
    normalLen > 1e-5,
  );
  // Flip normal on back faces so double-sided meshes light accurately on both sides.
  let n = select(-unitNormal, unitNormal, frontFacing);

  let lightLen = length(frame.lightDirection.xyz);
  let l = select(
    vec3<f32>(0.0, 1.0, 0.0),
    frame.lightDirection.xyz / max(lightLen, 1e-5),
    lightLen > 1e-5,
  );
  let lightIntensity = max(frame.lightDirection.w, 0.0);

  let ambient = frame.ambientColor.rgb * max(frame.ambientColor.w, 0.0);
  let nDotL = max(dot(n, l), 0.0);
  let diffuse = frame.lightColor.rgb * (nDotL * lightIntensity);

  let toCamera = frame.cameraPosition.xyz - in.worldPos;
  let viewLen = length(toCamera);
  let v = select(
    vec3<f32>(0.0, 0.0, 1.0),
    toCamera / max(viewLen, 1e-5),
    viewLen > 1e-5,
  );
  let halfVec = l + v;
  let halfLen = length(halfVec);
  let h = select(n, halfVec / max(halfLen, 1e-5), halfLen > 1e-5);

  let shininess = max(in.materialParams.z, 1.0);
  let specularStrength = max(in.materialParams.w, 0.0);
  let specFactor = select(0.0, pow(max(dot(n, h), 0.0), shininess), nDotL > 0.0);
  let specular = frame.lightColor.rgb * (specFactor * specularStrength * lightIntensity);

  let litRgb = albedo.rgb * (ambient + diffuse) + specular;
  return vec4<f32>(litRgb, albedo.a);
}
`;

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

const FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function parseFiniteToken(rawNum: string, rawColor: string): number {
  if (!FINITE_NUMBER_RE.test(rawNum)) {
    throw new Error(`Invalid WebGPU 3D color '${rawColor}'`);
  }
  const value = Number(rawNum);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid WebGPU 3D color '${rawColor}'`);
  }
  return value;
}

function parseRgbChannel(token: string, rawColor: string): number {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = parseFiniteToken(trimmed.slice(0, -1), rawColor);
    return clamp01(pct / 100);
  }
  const value = parseFiniteToken(trimmed, rawColor);
  return clamp01(value / 255);
}

function parseAlphaChannel(token: string, rawColor: string): number {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = parseFiniteToken(trimmed.slice(0, -1), rawColor);
    return clamp01(pct / 100);
  }
  const value = parseFiniteToken(trimmed, rawColor);
  return clamp01(value);
}

/**
 * Parses CSS hex (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`) or `rgb(...)` / `rgba(...)`
 * color strings into normalized `[0..1]` RGBA floats.
 */
export function parseColorRGBA3D(color: string): readonly [number, number, number, number] {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (/^[\da-f]{3}$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 1), 16) / 15;
      const g = parseInt(hex.slice(1, 2), 16) / 15;
      const b = parseInt(hex.slice(2, 3), 16) / 15;
      return [r, g, b, 1];
    }
    if (/^[\da-f]{4}$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 1), 16) / 15;
      const g = parseInt(hex.slice(1, 2), 16) / 15;
      const b = parseInt(hex.slice(2, 3), 16) / 15;
      const a = parseInt(hex.slice(3, 4), 16) / 15;
      return [r, g, b, a];
    }
    if (/^[\da-f]{6}$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      return [r, g, b, 1];
    }
    if (/^[\da-f]{8}$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = parseInt(hex.slice(6, 8), 16) / 255;
      return [r, g, b, a];
    }
    throw new Error(
      `Invalid WebGPU 3D color '${color}'; expected #RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(...), or rgba(...)`,
    );
  }

  const funcMatch = /^(rgba?)\(\s*([^)]+?)\s*\)$/i.exec(trimmed);
  if (funcMatch) {
    const fnName = funcMatch[1]?.toLowerCase();
    const body = funcMatch[2] ?? '';
    let rgbParts: string[];
    let alphaToken: string | undefined;

    if (body.includes(',')) {
      const parts = body.split(',').map((part) => part.trim());
      if (fnName === 'rgb' && parts.length === 3) {
        rgbParts = parts;
      } else if (fnName === 'rgba' && parts.length === 4) {
        rgbParts = parts.slice(0, 3);
        alphaToken = parts[3];
      } else if (fnName === 'rgb' && parts.length === 4) {
        rgbParts = parts.slice(0, 3);
        alphaToken = parts[3];
      } else {
        throw new Error(
          `Invalid WebGPU 3D color '${color}'; expected 3 channels for rgb() or 4 channels for rgba()`,
        );
      }
    } else {
      const slashParts = body.split('/');
      if (slashParts.length > 2) {
        throw new Error(`Invalid WebGPU 3D color '${color}'`);
      }
      const left = (slashParts[0] ?? '').trim().split(/\s+/).filter(Boolean);
      if (left.length !== 3) {
        throw new Error(`Invalid WebGPU 3D color '${color}'`);
      }
      rgbParts = left;
      if (slashParts.length === 2) {
        alphaToken = (slashParts[1] ?? '').trim();
        if (!alphaToken) {
          throw new Error(`Invalid WebGPU 3D color '${color}'`);
        }
      }
    }

    const rTok = rgbParts[0];
    const gTok = rgbParts[1];
    const bTok = rgbParts[2];
    if (rTok === undefined || gTok === undefined || bTok === undefined) {
      throw new Error(`Invalid WebGPU 3D color '${color}'`);
    }
    const r = parseRgbChannel(rTok, color);
    const g = parseRgbChannel(gTok, color);
    const b = parseRgbChannel(bTok, color);
    const a = alphaToken !== undefined ? parseAlphaChannel(alphaToken, color) : 1;
    return [r, g, b, a];
  }

  throw new Error(
    `Invalid WebGPU 3D color '${color}'; expected #RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(...), or rgba(...)`,
  );
}

/**
 * Packs separate position (xyz), normal (xyz), and uv (xy) attribute arrays into
 * an interleaved Float32Array of 8 floats per vertex (`MESH_3D_VERTEX_STRIDE` bytes).
 */
export function interleaveGeometry(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
): Float32Array {
  if (positions.length % 3 !== 0) {
    throw new Error(`positions length (${positions.length}) must be a multiple of 3`);
  }
  const vertexCount = positions.length / 3;
  if (normals.length !== vertexCount * 3) {
    throw new Error(
      `normals length (${normals.length}) does not match vertex count (${vertexCount} * 3)`,
    );
  }
  if (uvs.length !== vertexCount * 2) {
    throw new Error(`uvs length (${uvs.length}) does not match vertex count (${vertexCount} * 2)`);
  }

  const out = new Float32Array(vertexCount * MESH_3D_VERTEX_FLOATS);
  for (let i = 0; i < vertexCount; i++) {
    const p = i * 3;
    const t = i * 2;
    const o = i * MESH_3D_VERTEX_FLOATS;
    out[o] = positions[p] ?? 0;
    out[o + 1] = positions[p + 1] ?? 0;
    out[o + 2] = positions[p + 2] ?? 0;
    out[o + 3] = normals[p] ?? 0;
    out[o + 4] = normals[p + 1] ?? 0;
    out[o + 5] = normals[p + 2] ?? 0;
    out[o + 6] = uvs[t] ?? 0;
    out[o + 7] = uvs[t + 1] ?? 0;
  }
  return out;
}

export interface Mesh3DPipelineDescriptorOptions {
  readonly layout: GPUPipelineLayout3D | 'auto';
  readonly shaderModule: GPUShaderModule3D;
  readonly format: string;
  readonly cullMode: 'back' | 'none';
  readonly transparent: boolean;
  readonly frontFace?: 'ccw' | 'cw';
}

/**
 * Creates a render pipeline descriptor for opaque-culled, opaque-doubleSided,
 * or alpha-blended transparent 3D mesh passes.
 */
export function createMesh3DPipelineDescriptor(
  options: Mesh3DPipelineDescriptorOptions,
): GPURenderPipelineDescriptor3D {
  const colorTarget: GPUColorTargetState3D = options.transparent
    ? {
        format: options.format,
        blend: {
          color: {
            srcFactor: 'src-alpha',
            dstFactor: 'one-minus-src-alpha',
            operation: 'add',
          },
          alpha: {
            srcFactor: 'one',
            dstFactor: 'one-minus-src-alpha',
            operation: 'add',
          },
        },
      }
    : {
        format: options.format,
      };

  return {
    layout: options.layout,
    vertex: {
      module: options.shaderModule,
      entryPoint: 'vs_main',
      buffers: [MESH_3D_VERTEX_BUFFER_LAYOUT],
    },
    fragment: {
      module: options.shaderModule,
      entryPoint: 'fs_main',
      targets: [colorTarget],
    },
    primitive: {
      topology: 'triangle-list',
      frontFace: options.frontFace ?? 'ccw',
      cullMode: options.cullMode,
    },
    depthStencil: {
      format: 'depth24plus',
      depthWriteEnabled: !options.transparent,
      depthCompare: 'less',
    },
  };
}

export interface InstancedMesh3DPipelineDescriptorOptions {
  readonly layout: GPUPipelineLayout3D | 'auto';
  readonly shaderModule: GPUShaderModule3D;
  readonly format: string;
  readonly cullMode: 'back' | 'none';
  readonly frontFace?: 'ccw' | 'cw';
}

/**
 * Creates an opaque instanced render pipeline descriptor backed by a
 * read-only storage buffer of per-instance `ObjectUniforms`.
 */
export function createInstancedMesh3DPipelineDescriptor(
  options: InstancedMesh3DPipelineDescriptorOptions,
): GPURenderPipelineDescriptor3D {
  return createMesh3DPipelineDescriptor({
    layout: options.layout,
    shaderModule: options.shaderModule,
    format: options.format,
    cullMode: options.cullMode,
    transparent: false,
    ...(options.frontFace !== undefined ? { frontFace: options.frontFace } : {}),
  });
}
