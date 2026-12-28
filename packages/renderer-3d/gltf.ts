/**
 * Zero-dependency glTF 2.0 / GLB binary loader and ECS scene instantiator.
 *
 * Parses GLB 2.0 containers into `MeshGeometry` + `Material3D` scene hierarchies
 * without depending on `renderer-2d` or external libraries.
 */

import type { Entity, World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Mesh3D,
  Transform3D,
  type Material3D,
  type Transform3DData,
} from './features.js';
import { quatIdentity, quatNormalize, type Quat, type Vec3 } from './math.js';
import type { MeshGeometry } from './primitives.js';

export interface GltfPrimitive {
  readonly geometry: MeshGeometry;
  readonly material: Material3D;
}

export interface GltfNode {
  readonly name: string;
  readonly translation: Vec3;
  readonly rotation: Quat;
  readonly scale: Vec3;
  readonly primitives: readonly GltfPrimitive[];
  readonly children: readonly GltfNode[];
}

export interface GltfSceneData {
  readonly name: string;
  readonly roots: readonly GltfNode[];
  readonly meshCount: number;
}

export interface InstantiateGltfOptions {
  readonly parent?: Entity;
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly scale?: number;
}

export interface InstantiatedGltf {
  readonly root: Entity;
  readonly entities: readonly Entity[];
}

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const GLB_HEADER_BYTES = 12;
const GLB_CHUNK_HEADER_BYTES = 8;
const CHUNK_TYPE_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_TYPE_BIN = 0x004e4942; // 'BIN\0'

const COMPONENT_UNSIGNED_BYTE = 5121;
const COMPONENT_UNSIGNED_SHORT = 5123;
const COMPONENT_UNSIGNED_INT = 5125;
const COMPONENT_FLOAT = 5126;

const PRIMITIVE_MODE_TRIANGLES = 4;
const EPSILON = 1e-12;

interface RawGltfAsset {
  readonly version?: unknown;
}

interface RawGltfBuffer {
  readonly byteLength?: unknown;
  readonly uri?: unknown;
}

interface RawGltfBufferView {
  readonly buffer?: unknown;
  readonly byteOffset?: unknown;
  readonly byteLength?: unknown;
  readonly byteStride?: unknown;
}

interface RawGltfAccessor {
  readonly bufferView?: unknown;
  readonly byteOffset?: unknown;
  readonly componentType?: unknown;
  readonly count?: unknown;
  readonly type?: unknown;
  readonly sparse?: unknown;
}

interface RawGltfPrimitive {
  readonly attributes?: unknown;
  readonly indices?: unknown;
  readonly material?: unknown;
  readonly mode?: unknown;
}

interface RawGltfMesh {
  readonly name?: unknown;
  readonly primitives?: unknown;
}

interface RawGltfPbrMetallicRoughness {
  readonly baseColorFactor?: unknown;
}

interface RawGltfMaterial {
  readonly name?: unknown;
  readonly pbrMetallicRoughness?: unknown;
  readonly doubleSided?: unknown;
  readonly alphaMode?: unknown;
  readonly alphaCutoff?: unknown;
  readonly extensions?: unknown;
}

interface RawGltfNode {
  readonly name?: unknown;
  readonly mesh?: unknown;
  readonly children?: unknown;
  readonly translation?: unknown;
  readonly rotation?: unknown;
  readonly scale?: unknown;
  readonly matrix?: unknown;
}

interface RawGltfScene {
  readonly name?: unknown;
  readonly nodes?: unknown;
}

interface RawGltfDocument {
  readonly asset?: RawGltfAsset;
  readonly scene?: unknown;
  readonly scenes?: unknown;
  readonly nodes?: unknown;
  readonly meshes?: unknown;
  readonly materials?: unknown;
  readonly accessors?: unknown;
  readonly bufferViews?: unknown;
  readonly buffers?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid glTF ${label}: expected non-negative integer`);
  }
  return value;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function toUint8Array(buffer: ArrayBuffer | Uint8Array): Uint8Array {
  if (buffer instanceof Uint8Array) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  if (buffer instanceof ArrayBuffer) {
    return new Uint8Array(buffer);
  }
  throw new TypeError('GLB input must be an ArrayBuffer or Uint8Array');
}

function getComponentByteSize(componentType: number): number {
  switch (componentType) {
    case COMPONENT_UNSIGNED_BYTE:
      return 1;
    case COMPONENT_UNSIGNED_SHORT:
      return 2;
    case COMPONENT_UNSIGNED_INT:
    case COMPONENT_FLOAT:
      return 4;
    default:
      throw new Error(`Unsupported glTF accessor componentType: ${componentType}`);
  }
}

function getAccessorTypeCount(type: unknown): number {
  switch (type) {
    case 'SCALAR':
      return 1;
    case 'VEC2':
      return 2;
    case 'VEC3':
      return 3;
    case 'VEC4':
      return 4;
    case 'MAT2':
      return 4;
    case 'MAT3':
      return 9;
    case 'MAT4':
      return 16;
    default:
      throw new Error(`Unsupported glTF accessor type: ${String(type)}`);
  }
}

function decodeDataUri(uri: string): Uint8Array {
  const commaIdx = uri.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Malformed data URI in glTF buffer');
  }
  const meta = uri.slice(0, commaIdx);
  const payload = uri.slice(commaIdx + 1);
  if (meta.includes(';base64')) {
    const binary = atob(payload);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const decoded = decodeURIComponent(payload);
  const out = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) {
    out[i] = decoded.charCodeAt(i) & 0xff;
  }
  return out;
}

function computeVertexNormals(
  positions: Float32Array,
  indices: Uint16Array | Uint32Array,
  vertexCount: number,
): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  const indexCount = indices.length;

  for (let i = 0; i + 2 < indexCount; i += 3) {
    const i0 = indices[i]!;
    const i1 = indices[i + 1]!;
    const i2 = indices[i + 2]!;
    const p0 = i0 * 3;
    const p1 = i1 * 3;
    const p2 = i2 * 3;

    const ax = positions[p0]!;
    const ay = positions[p0 + 1]!;
    const az = positions[p0 + 2]!;

    const e1x = positions[p1]! - ax;
    const e1y = positions[p1 + 1]! - ay;
    const e1z = positions[p1 + 2]! - az;

    const e2x = positions[p2]! - ax;
    const e2y = positions[p2 + 1]! - ay;
    const e2z = positions[p2 + 2]! - az;

    // 累加未归一化的面积加权面法线：共享顶点自然平滑，独立顶点自然保持平面法线。
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[p0] = normals[p0]! + nx;
    normals[p0 + 1] = normals[p0 + 1]! + ny;
    normals[p0 + 2] = normals[p0 + 2]! + nz;

    normals[p1] = normals[p1]! + nx;
    normals[p1 + 1] = normals[p1 + 1]! + ny;
    normals[p1 + 2] = normals[p1 + 2]! + nz;

    normals[p2] = normals[p2]! + nx;
    normals[p2 + 1] = normals[p2 + 1]! + ny;
    normals[p2 + 2] = normals[p2 + 2]! + nz;
  }

  for (let v = 0; v < vertexCount; v++) {
    const o = v * 3;
    const nx = normals[o]!;
    const ny = normals[o + 1]!;
    const nz = normals[o + 2]!;
    const len = Math.hypot(nx, ny, nz);
    if (len > EPSILON) {
      const inv = 1 / len;
      normals[o] = nx * inv;
      normals[o + 1] = ny * inv;
      normals[o + 2] = nz * inv;
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  }

  return normals;
}

function computeBoundingRadius(positions: Float32Array, vertexCount: number): number {
  let maxDistSq = 0;
  for (let v = 0; v < vertexCount; v++) {
    const o = v * 3;
    const x = positions[o]!;
    const y = positions[o + 1]!;
    const z = positions[o + 2]!;
    const dSq = x * x + y * y + z * z;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
    }
  }
  return Math.sqrt(maxDistSq);
}

/** Decomposes a column-major 4x4 TRS matrix into translation, unit quaternion, and scale. */
function decomposeMat4TRS(m: readonly number[]): {
  readonly translation: Vec3;
  readonly rotation: Quat;
  readonly scale: Vec3;
} {
  const m00 = m[0]!;
  const m10 = m[1]!;
  const m20 = m[2]!;
  const m01 = m[4]!;
  const m11 = m[5]!;
  const m21 = m[6]!;
  const m02 = m[8]!;
  const m12 = m[9]!;
  const m22 = m[10]!;

  const translation: Vec3 = { x: m[12]!, y: m[13]!, z: m[14]! };

  let sx = Math.hypot(m00, m10, m20);
  const sy = Math.hypot(m01, m11, m21);
  const sz = Math.hypot(m02, m12, m22);

  // 负行列式表示包含镜像翻转，将负号归入 sx 以确保剩余 3x3 为右手旋转矩阵。
  const det =
    m00 * (m11 * m22 - m21 * m12) -
    m01 * (m10 * m22 - m20 * m12) +
    m02 * (m10 * m21 - m20 * m11);
  if (det < 0) {
    sx = -sx;
  }

  const scale: Vec3 = { x: sx, y: sy, z: sz };
  if (Math.abs(sx) <= EPSILON || Math.abs(sy) <= EPSILON || Math.abs(sz) <= EPSILON) {
    return { translation, rotation: quatIdentity(), scale };
  }

  const r00 = m00 / sx;
  const r10 = m10 / sx;
  const r20 = m20 / sx;
  const r01 = m01 / sy;
  const r11 = m11 / sy;
  const r21 = m21 / sy;
  const r02 = m02 / sz;
  const r12 = m12 / sz;
  const r22 = m22 / sz;

  const trace = r00 + r11 + r22;
  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    qw = 0.25 * s;
    qx = (r21 - r12) / s;
    qy = (r02 - r20) / s;
    qz = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    qw = (r21 - r12) / s;
    qx = 0.25 * s;
    qy = (r01 + r10) / s;
    qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    qw = (r02 - r20) / s;
    qx = (r01 + r10) / s;
    qy = 0.25 * s;
    qz = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    qw = (r10 - r01) / s;
    qx = (r02 + r20) / s;
    qy = (r12 + r21) / s;
    qz = 0.25 * s;
  }

  return {
    translation,
    rotation: quatNormalize({ x: qx, y: qy, z: qz, w: qw }),
    scale,
  };
}

function readFiniteTuple(value: unknown, length: number, label: string): number[] {
  if (!Array.isArray(value) || value.length !== length) {
    throw new Error(`Invalid glTF ${label}: expected array of length ${length}`);
  }
  const out = new Array<number>(length);
  for (let i = 0; i < length; i++) {
    const num = value[i];
    if (typeof num !== 'number' || !Number.isFinite(num)) {
      throw new Error(`Invalid glTF ${label}[${i}]: expected finite number`);
    }
    out[i] = num;
  }
  return out;
}

function parseMaterial(raw: RawGltfMaterial | undefined): Material3D {
  if (!raw) {
    return {
      color: 'rgba(255, 255, 255, 1)',
      opacity: 1,
      doubleSided: false,
    };
  }

  let r = 1;
  let g = 1;
  let b = 1;
  let baseAlpha = 1;

  if (isRecord(raw.pbrMetallicRoughness)) {
    const pbr = raw.pbrMetallicRoughness as RawGltfPbrMetallicRoughness;
    if (pbr.baseColorFactor !== undefined) {
      const factor = readFiniteTuple(pbr.baseColorFactor, 4, 'baseColorFactor');
      r = clamp01(factor[0]!);
      g = clamp01(factor[1]!);
      b = clamp01(factor[2]!);
      baseAlpha = clamp01(factor[3]!);
    }
  }

  const alphaMode = typeof raw.alphaMode === 'string' ? raw.alphaMode : 'OPAQUE';
  let opacity: number;
  if (alphaMode === 'BLEND') {
    opacity = baseAlpha;
  } else if (alphaMode === 'MASK') {
    const cutoff =
      typeof raw.alphaCutoff === 'number' && Number.isFinite(raw.alphaCutoff)
        ? raw.alphaCutoff
        : 0.5;
    opacity = baseAlpha < cutoff ? 0 : 1;
  } else {
    opacity = 1;
  }

  const rByte = Math.round(r * 255);
  const gByte = Math.round(g * 255);
  const bByte = Math.round(b * 255);
  const doubleSided = raw.doubleSided === true;
  const hasUnlitExt = isRecord(raw.extensions) && 'KHR_materials_unlit' in raw.extensions;

  // CSS rgba 通道 alpha 保持为 1，透明度统一由 Material3D.opacity 承载，避免渲染器重复相乘。
  return {
    color: `rgba(${rByte}, ${gByte}, ${bByte}, 1)`,
    opacity,
    doubleSided,
    ...(hasUnlitExt ? { unlit: true } : {}),
  };
}

/**
 * Parses a binary glTF 2.0 (`.glb`) buffer into a structured scene graph of
 * right-handed `MeshGeometry` + `Material3D` primitives.
 */
export function parseGlb(buffer: ArrayBuffer | Uint8Array): GltfSceneData {
  const bytes = toUint8Array(buffer);
  if (bytes.byteLength < GLB_HEADER_BYTES) {
    throw new Error(
      `Invalid GLB: buffer length (${bytes.byteLength}) is smaller than 12-byte header`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)} (expected 0x${GLB_MAGIC.toString(16)})`);
  }

  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new Error(`Unsupported GLB version: ${version} (expected ${GLB_VERSION})`);
  }

  const totalLength = view.getUint32(8, true);
  if (totalLength < GLB_HEADER_BYTES || totalLength > bytes.byteLength || totalLength % 4 !== 0) {
    throw new Error(
      `Invalid GLB length: header declares ${totalLength} bytes (must be 4-byte aligned and <= ${bytes.byteLength})`,
    );
  }

  let jsonBytes: Uint8Array | undefined;
  let binChunk: Uint8Array | undefined;
  let offset = GLB_HEADER_BYTES;
  let chunkIndex = 0;

  while (offset < totalLength) {
    if (offset + GLB_CHUNK_HEADER_BYTES > totalLength) {
      throw new Error(`Truncated GLB chunk header at offset ${offset}`);
    }
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + GLB_CHUNK_HEADER_BYTES;
    const chunkEnd = chunkStart + chunkLength;

    if (chunkEnd > totalLength) {
      throw new Error(
        `Truncated GLB chunk payload at offset ${offset}: needs ${chunkLength} bytes, only ${totalLength - chunkStart} available`,
      );
    }
    if (chunkLength % 4 !== 0) {
      throw new Error(
        `Misaligned GLB chunk length at offset ${offset}: ${chunkLength} is not 4-byte aligned`,
      );
    }

    if (chunkIndex === 0 && chunkType !== CHUNK_TYPE_JSON) {
      throw new Error(
        `Invalid GLB structure: first chunk must be JSON (0x${CHUNK_TYPE_JSON.toString(16)}), got 0x${chunkType.toString(16)}`,
      );
    }

    if (chunkType === CHUNK_TYPE_JSON && !jsonBytes) {
      jsonBytes = bytes.subarray(chunkStart, chunkEnd);
    } else if (chunkType === CHUNK_TYPE_BIN && !binChunk) {
      binChunk = bytes.subarray(chunkStart, chunkEnd);
    }

    offset = chunkEnd;
    chunkIndex++;
  }

  if (!jsonBytes) {
    throw new Error('Invalid GLB: missing JSON chunk');
  }

  let docUnknown: unknown;
  try {
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes);
    docUnknown = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(
      `Failed to decode GLB JSON chunk: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!isRecord(docUnknown)) {
    throw new Error('Invalid glTF JSON: root value must be an object');
  }

  const doc = docUnknown as RawGltfDocument;
  if (doc.asset !== undefined) {
    if (!isRecord(doc.asset) || typeof doc.asset.version !== 'string') {
      throw new Error('Invalid glTF asset metadata');
    }
    const major = doc.asset.version.split('.')[0];
    if (major !== '2') {
      throw new Error(`Unsupported glTF asset version: ${doc.asset.version}`);
    }
  }

  const rawBuffers = Array.isArray(doc.buffers) ? (doc.buffers as RawGltfBuffer[]) : [];
  const rawBufferViews = Array.isArray(doc.bufferViews)
    ? (doc.bufferViews as RawGltfBufferView[])
    : [];
  const rawAccessors = Array.isArray(doc.accessors) ? (doc.accessors as RawGltfAccessor[]) : [];
  const rawMaterials = Array.isArray(doc.materials) ? (doc.materials as RawGltfMaterial[]) : [];
  const rawMeshes = Array.isArray(doc.meshes) ? (doc.meshes as RawGltfMesh[]) : [];
  const rawNodes = Array.isArray(doc.nodes) ? (doc.nodes as RawGltfNode[]) : [];
  const rawScenes = Array.isArray(doc.scenes) ? (doc.scenes as RawGltfScene[]) : [];

  const resolvedBuffers = new Map<number, Uint8Array>();

  const resolveBuffer = (bufferIndex: number): Uint8Array => {
    const cached = resolvedBuffers.get(bufferIndex);
    if (cached) return cached;

    const rawBuffer = rawBuffers[bufferIndex];
    if (!rawBuffer || !isRecord(rawBuffer)) {
      throw new Error(`glTF buffer index out of bounds: ${bufferIndex}`);
    }
    const declaredLength = assertNonNegativeInteger(
      rawBuffer.byteLength,
      `buffers[${bufferIndex}].byteLength`,
    );

    let data: Uint8Array;
    if (rawBuffer.uri === undefined) {
      if (bufferIndex !== 0 || !binChunk) {
        throw new Error(`Missing GLB BIN chunk for buffer ${bufferIndex}`);
      }
      data = binChunk;
    } else if (typeof rawBuffer.uri === 'string' && rawBuffer.uri.startsWith('data:')) {
      data = decodeDataUri(rawBuffer.uri);
    } else {
      throw new Error(`External glTF buffer URIs are not supported in parseGlb: ${String(rawBuffer.uri)}`);
    }

    if (data.byteLength < declaredLength) {
      throw new Error(
        `glTF buffer ${bufferIndex} truncated: declared ${declaredLength} bytes, got ${data.byteLength}`,
      );
    }
    const bounded = data.subarray(0, declaredLength);
    resolvedBuffers.set(bufferIndex, bounded);
    return bounded;
  };

  interface AccessorSlice {
    readonly count: number;
    readonly componentType: number;
    readonly componentCount: number;
    readonly view: DataView | null;
    readonly byteOffset: number;
    readonly byteStride: number;
  }

  const resolveAccessor = (accessorIndex: number): AccessorSlice => {
    const rawAcc = rawAccessors[accessorIndex];
    if (!rawAcc || !isRecord(rawAcc)) {
      throw new Error(`glTF accessor index out of bounds: ${accessorIndex}`);
    }
    if (rawAcc.sparse !== undefined) {
      throw new Error(`Sparse glTF accessors are not supported (accessor ${accessorIndex})`);
    }
    const count = assertNonNegativeInteger(rawAcc.count, `accessors[${accessorIndex}].count`);
    const componentType = assertNonNegativeInteger(
      rawAcc.componentType,
      `accessors[${accessorIndex}].componentType`,
    );
    const componentSize = getComponentByteSize(componentType);
    const componentCount = getAccessorTypeCount(rawAcc.type);
    const elementBytes = componentSize * componentCount;

    if (rawAcc.bufferView === undefined) {
      return {
        count,
        componentType,
        componentCount,
        view: null,
        byteOffset: 0,
        byteStride: elementBytes,
      };
    }

    const bvIndex = assertNonNegativeInteger(
      rawAcc.bufferView,
      `accessors[${accessorIndex}].bufferView`,
    );
    const rawBv = rawBufferViews[bvIndex];
    if (!rawBv || !isRecord(rawBv)) {
      throw new Error(`glTF bufferView index out of bounds: ${bvIndex}`);
    }

    const bufIndex = assertNonNegativeInteger(rawBv.buffer, `bufferViews[${bvIndex}].buffer`);
    const bufBytes = resolveBuffer(bufIndex);
    const bvOffset =
      rawBv.byteOffset === undefined
        ? 0
        : assertNonNegativeInteger(rawBv.byteOffset, `bufferViews[${bvIndex}].byteOffset`);
    const bvLength = assertNonNegativeInteger(
      rawBv.byteLength,
      `bufferViews[${bvIndex}].byteLength`,
    );

    if (bvOffset + bvLength > bufBytes.byteLength) {
      throw new Error(
        `glTF bufferView ${bvIndex} exceeds buffer ${bufIndex} bounds (${bvOffset + bvLength} > ${bufBytes.byteLength})`,
      );
    }

    const accOffset =
      rawAcc.byteOffset === undefined
        ? 0
        : assertNonNegativeInteger(rawAcc.byteOffset, `accessors[${accessorIndex}].byteOffset`);
    const byteStride =
      rawBv.byteStride === undefined
        ? elementBytes
        : assertNonNegativeInteger(rawBv.byteStride, `bufferViews[${bvIndex}].byteStride`);

    if (byteStride < elementBytes) {
      throw new Error(
        `Invalid glTF bufferView ${bvIndex} byteStride (${byteStride}) < element size (${elementBytes})`,
      );
    }

    if (count > 0) {
      const requiredBytes = accOffset + (count - 1) * byteStride + elementBytes;
      if (requiredBytes > bvLength) {
        throw new Error(
          `glTF accessor ${accessorIndex} exceeds bufferView ${bvIndex} bounds (${requiredBytes} > ${bvLength})`,
        );
      }
    }

    const sliceView = new DataView(
      bufBytes.buffer,
      bufBytes.byteOffset + bvOffset,
      bvLength,
    );

    return {
      count,
      componentType,
      componentCount,
      view: sliceView,
      byteOffset: accOffset,
      byteStride,
    };
  };

  const readFloatAttribute = (
    accessorIndex: number,
    expectedType: 'VEC2' | 'VEC3',
    attributeName: string,
  ): Float32Array => {
    const rawAcc = rawAccessors[accessorIndex];
    if (!rawAcc || !isRecord(rawAcc)) {
      throw new Error(`glTF ${attributeName} accessor index out of bounds: ${accessorIndex}`);
    }
    if (rawAcc.type !== expectedType) {
      throw new Error(
        `glTF ${attributeName} accessor ${accessorIndex} must have type ${expectedType}, got ${String(rawAcc.type)}`,
      );
    }
    if (rawAcc.componentType !== COMPONENT_FLOAT) {
      throw new Error(
        `glTF ${attributeName} accessor ${accessorIndex} must use FLOAT (5126), got ${String(rawAcc.componentType)}`,
      );
    }

    const slice = resolveAccessor(accessorIndex);
    const out = new Float32Array(slice.count * slice.componentCount);
    if (!slice.view || slice.count === 0) {
      return out;
    }

    const stride = slice.byteStride;
    const comps = slice.componentCount;
    let outOffset = 0;
    for (let i = 0; i < slice.count; i++) {
      const base = slice.byteOffset + i * stride;
      for (let c = 0; c < comps; c++) {
        out[outOffset++] = slice.view.getFloat32(base + c * 4, true);
      }
    }
    return out;
  };

  const readIndexAccessor = (
    accessorIndex: number,
    vertexCount: number,
  ): Uint16Array | Uint32Array => {
    const rawAcc = rawAccessors[accessorIndex];
    if (!rawAcc || !isRecord(rawAcc)) {
      throw new Error(`glTF indices accessor index out of bounds: ${accessorIndex}`);
    }
    if (rawAcc.type !== 'SCALAR') {
      throw new Error(
        `glTF indices accessor ${accessorIndex} must have type SCALAR, got ${String(rawAcc.type)}`,
      );
    }

    const slice = resolveAccessor(accessorIndex);
    if (
      slice.componentType !== COMPONENT_UNSIGNED_BYTE &&
      slice.componentType !== COMPONENT_UNSIGNED_SHORT &&
      slice.componentType !== COMPONENT_UNSIGNED_INT
    ) {
      throw new Error(
        `Unsupported glTF index componentType: ${slice.componentType} (expected 5121, 5123, or 5125)`,
      );
    }

    const out =
      vertexCount <= 65535 ? new Uint16Array(slice.count) : new Uint32Array(slice.count);
    if (slice.count === 0) {
      return out;
    }
    if (!slice.view) {
      if (vertexCount === 0) {
        throw new Error(
          `glTF index 0 out of vertex bounds (${vertexCount}) in accessor ${accessorIndex}`,
        );
      }
      return out;
    }

    const stride = slice.byteStride;
    for (let i = 0; i < slice.count; i++) {
      const pos = slice.byteOffset + i * stride;
      let idx: number;
      if (slice.componentType === COMPONENT_UNSIGNED_BYTE) {
        idx = slice.view.getUint8(pos);
      } else if (slice.componentType === COMPONENT_UNSIGNED_SHORT) {
        idx = slice.view.getUint16(pos, true);
      } else {
        idx = slice.view.getUint32(pos, true);
      }
      if (idx >= vertexCount) {
        throw new Error(
          `glTF index ${idx} out of vertex bounds (${vertexCount}) in accessor ${accessorIndex}`,
        );
      }
      out[i] = idx;
    }
    return out;
  };

  const parsedMaterials = new Map<number, Material3D>();
  const getMaterial = (materialIndex: number | undefined): Material3D => {
    if (materialIndex === undefined) {
      return parseMaterial(undefined);
    }
    const cached = parsedMaterials.get(materialIndex);
    if (cached) return cached;
    const rawMat = rawMaterials[materialIndex];
    if (!rawMat || !isRecord(rawMat)) {
      throw new Error(`glTF material index out of bounds: ${materialIndex}`);
    }
    const mat = parseMaterial(rawMat);
    parsedMaterials.set(materialIndex, mat);
    return mat;
  };

  const parsedMeshes = new Map<number, readonly GltfPrimitive[]>();
  const parseMesh = (meshIndex: number): readonly GltfPrimitive[] => {
    const cached = parsedMeshes.get(meshIndex);
    if (cached) return cached;

    const rawMesh = rawMeshes[meshIndex];
    if (!rawMesh || !isRecord(rawMesh)) {
      throw new Error(`glTF mesh index out of bounds: ${meshIndex}`);
    }
    if (!Array.isArray(rawMesh.primitives)) {
      throw new Error(`glTF mesh ${meshIndex} missing primitives array`);
    }

    const primitives: GltfPrimitive[] = [];
    for (let pIdx = 0; pIdx < rawMesh.primitives.length; pIdx++) {
      const rawPrim = rawMesh.primitives[pIdx] as RawGltfPrimitive;
      if (!isRecord(rawPrim)) {
        throw new Error(`Invalid glTF primitive at meshes[${meshIndex}].primitives[${pIdx}]`);
      }

      const mode =
        rawPrim.mode === undefined
          ? PRIMITIVE_MODE_TRIANGLES
          : assertNonNegativeInteger(rawPrim.mode, `meshes[${meshIndex}].primitives[${pIdx}].mode`);
      if (mode !== PRIMITIVE_MODE_TRIANGLES) {
        throw new Error(
          `Unsupported glTF primitive mode ${mode} at meshes[${meshIndex}].primitives[${pIdx}]; only TRIANGLES (4) is supported`,
        );
      }

      if (!isRecord(rawPrim.attributes) || rawPrim.attributes.POSITION === undefined) {
        throw new Error(
          `glTF primitive meshes[${meshIndex}].primitives[${pIdx}] missing required POSITION attribute`,
        );
      }

      const posAccessorIdx = assertNonNegativeInteger(
        rawPrim.attributes.POSITION,
        `meshes[${meshIndex}].primitives[${pIdx}].attributes.POSITION`,
      );
      const positions = readFloatAttribute(posAccessorIdx, 'VEC3', 'POSITION');
      const vertexCount = positions.length / 3;

      let indices: Uint16Array | Uint32Array;
      if (rawPrim.indices !== undefined) {
        const idxAccessorIdx = assertNonNegativeInteger(
          rawPrim.indices,
          `meshes[${meshIndex}].primitives[${pIdx}].indices`,
        );
        indices = readIndexAccessor(idxAccessorIdx, vertexCount);
      } else {
        indices = vertexCount <= 65535 ? new Uint16Array(vertexCount) : new Uint32Array(vertexCount);
        for (let i = 0; i < vertexCount; i++) {
          indices[i] = i;
        }
      }

      let normals: Float32Array;
      if (rawPrim.attributes.NORMAL !== undefined) {
        const normAccessorIdx = assertNonNegativeInteger(
          rawPrim.attributes.NORMAL,
          `meshes[${meshIndex}].primitives[${pIdx}].attributes.NORMAL`,
        );
        normals = readFloatAttribute(normAccessorIdx, 'VEC3', 'NORMAL');
        if (normals.length !== vertexCount * 3) {
          throw new Error(
            `glTF NORMAL count (${normals.length / 3}) does not match POSITION count (${vertexCount})`,
          );
        }
      } else {
        normals = computeVertexNormals(positions, indices, vertexCount);
      }

      let uvs: Float32Array;
      if (rawPrim.attributes.TEXCOORD_0 !== undefined) {
        const uvAccessorIdx = assertNonNegativeInteger(
          rawPrim.attributes.TEXCOORD_0,
          `meshes[${meshIndex}].primitives[${pIdx}].attributes.TEXCOORD_0`,
        );
        uvs = readFloatAttribute(uvAccessorIdx, 'VEC2', 'TEXCOORD_0');
        if (uvs.length !== vertexCount * 2) {
          throw new Error(
            `glTF TEXCOORD_0 count (${uvs.length / 2}) does not match POSITION count (${vertexCount})`,
          );
        }
      } else {
        uvs = new Float32Array(vertexCount * 2);
      }

      const geometry: MeshGeometry = {
        positions,
        normals,
        uvs,
        indices,
        vertexCount,
        indexCount: indices.length,
        boundingRadius: computeBoundingRadius(positions, vertexCount),
      };

      const materialIndex =
        rawPrim.material === undefined
          ? undefined
          : assertNonNegativeInteger(
              rawPrim.material,
              `meshes[${meshIndex}].primitives[${pIdx}].material`,
            );
      const material = getMaterial(materialIndex);

      primitives.push({ geometry, material });
    }

    parsedMeshes.set(meshIndex, primitives);
    return primitives;
  };

  let meshCount = 0;
  const visiting = new Set<number>();

  const parseNode = (nodeIndex: number): GltfNode => {
    if (visiting.has(nodeIndex)) {
      throw new Error(`Cyclic glTF node hierarchy detected at node ${nodeIndex}`);
    }
    const rawNode = rawNodes[nodeIndex];
    if (!rawNode || !isRecord(rawNode)) {
      throw new Error(`glTF node index out of bounds: ${nodeIndex}`);
    }

    visiting.add(nodeIndex);
    try {
      let translation: Vec3 = { x: 0, y: 0, z: 0 };
      let rotation: Quat = quatIdentity();
      let scale: Vec3 = { x: 1, y: 1, z: 1 };

      if (rawNode.matrix !== undefined) {
        const matrix = readFiniteTuple(rawNode.matrix, 16, `nodes[${nodeIndex}].matrix`);
        const decomposed = decomposeMat4TRS(matrix);
        translation = decomposed.translation;
        rotation = decomposed.rotation;
        scale = decomposed.scale;
      } else {
        if (rawNode.translation !== undefined) {
          const t = readFiniteTuple(rawNode.translation, 3, `nodes[${nodeIndex}].translation`);
          translation = { x: t[0]!, y: t[1]!, z: t[2]! };
        }
        if (rawNode.rotation !== undefined) {
          const r = readFiniteTuple(rawNode.rotation, 4, `nodes[${nodeIndex}].rotation`);
          rotation = quatNormalize({ x: r[0]!, y: r[1]!, z: r[2]!, w: r[3]! });
        }
        if (rawNode.scale !== undefined) {
          const s = readFiniteTuple(rawNode.scale, 3, `nodes[${nodeIndex}].scale`);
          scale = { x: s[0]!, y: s[1]!, z: s[2]! };
        }
      }

      const primitives =
        rawNode.mesh !== undefined
          ? parseMesh(assertNonNegativeInteger(rawNode.mesh, `nodes[${nodeIndex}].mesh`))
          : [];
      meshCount += primitives.length;

      const children: GltfNode[] = [];
      if (rawNode.children !== undefined) {
        if (!Array.isArray(rawNode.children)) {
          throw new Error(`Invalid glTF nodes[${nodeIndex}].children: expected array`);
        }
        for (let i = 0; i < rawNode.children.length; i++) {
          const childIdx = assertNonNegativeInteger(
            rawNode.children[i],
            `nodes[${nodeIndex}].children[${i}]`,
          );
          children.push(parseNode(childIdx));
        }
      }

      const name = typeof rawNode.name === 'string' ? rawNode.name : `node_${nodeIndex}`;

      return {
        name,
        translation,
        rotation,
        scale,
        primitives,
        children,
      };
    } finally {
      visiting.delete(nodeIndex);
    }
  };

  let sceneName = 'scene';
  let rootIndices: number[] = [];

  if (rawScenes.length > 0) {
    const sceneIdx =
      doc.scene === undefined ? 0 : assertNonNegativeInteger(doc.scene, 'scene');
    const rawScene = rawScenes[sceneIdx];
    if (!rawScene || !isRecord(rawScene)) {
      throw new Error(`glTF scene index out of bounds: ${sceneIdx}`);
    }
    if (typeof rawScene.name === 'string') {
      sceneName = rawScene.name;
    }
    if (rawScene.nodes !== undefined) {
      if (!Array.isArray(rawScene.nodes)) {
        throw new Error(`Invalid glTF scenes[${sceneIdx}].nodes: expected array`);
      }
      rootIndices = rawScene.nodes.map((n, i) =>
        assertNonNegativeInteger(n, `scenes[${sceneIdx}].nodes[${i}]`),
      );
    }
  } else if (rawNodes.length > 0) {
    // 若 GLB 省略 scenes 数组，将所有未被其他节点引用的节点视为根节点；全环场景则回退到全部节点触发环检测。
    const referenced = new Set<number>();
    for (const rawNode of rawNodes) {
      if (isRecord(rawNode) && Array.isArray(rawNode.children)) {
        for (const child of rawNode.children) {
          if (typeof child === 'number' && Number.isInteger(child)) {
            referenced.add(child);
          }
        }
      }
    }
    for (let i = 0; i < rawNodes.length; i++) {
      if (!referenced.has(i)) {
        rootIndices.push(i);
      }
    }
    if (rootIndices.length === 0) {
      for (let i = 0; i < rawNodes.length; i++) {
        rootIndices.push(i);
      }
    }
  }

  const roots = rootIndices.map((idx) => parseNode(idx));

  return {
    name: sceneName,
    roots,
    meshCount,
  };
}

/**
 * Instantiates a parsed `GltfSceneData` hierarchy into an ECS `World` as
 * parent-linked `Transform3D` and `Mesh3D` entities.
 */
export function instantiateGltf(
  world: World,
  scene: GltfSceneData,
  options?: InstantiateGltfOptions,
): InstantiatedGltf {
  const x = options?.x ?? 0;
  const y = options?.y ?? 0;
  const z = options?.z ?? 0;
  const scale = options?.scale ?? 1;

  if (![x, y, z, scale].every(Number.isFinite)) {
    throw new RangeError('instantiateGltf position and scale options must be finite numbers');
  }
  if (options?.parent !== undefined && !world.isAlive(options.parent)) {
    throw new Error('instantiateGltf parent entity is not alive in target world');
  }

  const entities: Entity[] = [];
  const root = world.create();
  entities.push(root);

  const rootTransform: Transform3DData = {
    x,
    y,
    z,
    scaleX: scale,
    scaleY: scale,
    scaleZ: scale,
    ...(options?.parent !== undefined ? { parent: options.parent } : {}),
  };
  world.set(root, Transform3D, rootTransform);

  const spawnNode = (node: GltfNode, parent: Entity): void => {
    const entity = world.create();
    entities.push(entity);

    world.set(entity, Transform3D, {
      x: node.translation.x,
      y: node.translation.y,
      z: node.translation.z,
      rotation: { ...node.rotation },
      scaleX: node.scale.x,
      scaleY: node.scale.y,
      scaleZ: node.scale.z,
      parent,
    });

    if (node.primitives.length === 1) {
      const prim = node.primitives[0]!;
      world.set(entity, Mesh3D, {
        geometry: prim.geometry,
        material: { ...prim.material },
      });
    } else if (node.primitives.length > 1) {
      for (const prim of node.primitives) {
        const primEntity = world.create();
        entities.push(primEntity);
        world.set(primEntity, Transform3D, {
          x: 0,
          y: 0,
          z: 0,
          parent: entity,
        });
        world.set(primEntity, Mesh3D, {
          geometry: prim.geometry,
          material: { ...prim.material },
        });
      }
    }

    for (const child of node.children) {
      spawnNode(child, entity);
    }
  };

  for (const rootNode of scene.roots) {
    spawnNode(rootNode, root);
  }

  return {
    root,
    entities,
  };
}
