import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Mesh3D,
  Transform3D,
  createTransform3DResolver,
  mat4ComposeTRS,
  mat4TransformPoint,
  quatFromAxisAngle,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';
import { instantiateGltf, parseGlb } from '../packages/renderer-3d/gltf.js';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function assertNear(actual: number, expected: number, eps = 1e-5, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

function align4(length: number): number {
  return (length + 3) & ~3;
}

/** Concatenates binary typed-array chunks into a single 4-byte-aligned BIN payload. */
class BinBuilder {
  private readonly chunks: Uint8Array[] = [];
  private offset = 0;

  append(view: ArrayBufferView): { readonly byteOffset: number; readonly byteLength: number } {
    const pad = align4(this.offset) - this.offset;
    if (pad > 0) {
      this.chunks.push(new Uint8Array(pad));
      this.offset += pad;
    }
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const byteOffset = this.offset;
    this.chunks.push(copy);
    this.offset += copy.byteLength;
    return { byteOffset, byteLength: copy.byteLength };
  }

  finish(): Uint8Array {
    const total = align4(this.offset);
    const out = new Uint8Array(total);
    let cursor = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    return out;
  }
}

/** Builds a spec-compliant GLB 2.0 binary container from a JSON document and optional BIN buffer. */
function buildGlb(json: Record<string, unknown>, binData?: Uint8Array): ArrayBuffer {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(json));
  const jsonPaddedLen = align4(jsonRaw.byteLength);
  const jsonChunk = new Uint8Array(jsonPaddedLen);
  jsonChunk.set(jsonRaw);
  jsonChunk.fill(0x20, jsonRaw.byteLength); // GLB 2.0 JSON padding uses ASCII space (0x20)

  let binChunk: Uint8Array | undefined;
  if (binData && binData.byteLength > 0) {
    const binPaddedLen = align4(binData.byteLength);
    binChunk = new Uint8Array(binPaddedLen);
    binChunk.set(binData);
  }

  const totalLength = 12 + 8 + jsonChunk.byteLength + (binChunk ? 8 + binChunk.byteLength : 0);
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // Header
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);

  // JSON chunk
  let cursor = 12;
  view.setUint32(cursor, jsonChunk.byteLength, true);
  view.setUint32(cursor + 4, CHUNK_JSON, true);
  bytes.set(jsonChunk, cursor + 8);
  cursor += 8 + jsonChunk.byteLength;

  // Optional BIN chunk
  if (binChunk) {
    view.setUint32(cursor, binChunk.byteLength, true);
    view.setUint32(cursor + 4, CHUNK_BIN, true);
    bytes.set(binChunk, cursor + 8);
  }

  return buffer;
}

function createHierarchyGlb(): ArrayBuffer {
  const bin = new BinBuilder();
  const positions = new Float32Array([
    0, 0, 0,
    2, 0, 0,
    0, 3, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2]);

  const posSlice = bin.append(positions);
  const normSlice = bin.append(normals);
  const uvSlice = bin.append(uvs);
  const idxSlice = bin.append(indices);
  const binBytes = bin.finish();

  const rotY90 = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);

  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ name: 'MainScene', nodes: [0] }],
    nodes: [
      {
        name: 'RigParent',
        translation: [1, 2, 3],
        rotation: [rotY90.x, rotY90.y, rotY90.z, rotY90.w],
        children: [1],
      },
      {
        name: 'GlassTri',
        translation: [4, 0, 0],
        scale: [1, 2, 1],
        mesh: 0,
      },
    ],
    materials: [
      {
        name: 'TranslucentOrange',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 0.5, 0.25, 0.4],
        },
        alphaMode: 'BLEND',
        doubleSided: true,
      },
    ],
    meshes: [
      {
        name: 'TriMesh',
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
            },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: binBytes.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength },
      { buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength },
      { buffer: 0, byteOffset: uvSlice.byteOffset, byteLength: uvSlice.byteLength },
      { buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };

  return buildGlb(gltf, binBytes);
}

test('parseGlb parses parent-child hierarchy, geometry attributes, UINT16 indices, and BLEND/doubleSided material', () => {
  const glb = createHierarchyGlb();
  const parsed = parseGlb(glb);

  assert.equal(parsed.name, 'MainScene');
  assert.equal(parsed.meshCount, 1);
  assert.equal(parsed.roots.length, 1);

  const parent = parsed.roots[0]!;
  assert.equal(parent.name, 'RigParent');
  assert.deepEqual(parent.translation, { x: 1, y: 2, z: 3 });
  assertNear(parent.rotation.y, Math.SQRT1_2, 1e-5, 'parent.rotation.y');
  assertNear(parent.rotation.w, Math.SQRT1_2, 1e-5, 'parent.rotation.w');
  assert.deepEqual(parent.scale, { x: 1, y: 1, z: 1 });
  assert.equal(parent.primitives.length, 0);
  assert.equal(parent.children.length, 1);

  const child = parent.children[0]!;
  assert.equal(child.name, 'GlassTri');
  assert.deepEqual(child.translation, { x: 4, y: 0, z: 0 });
  assert.deepEqual(child.scale, { x: 1, y: 2, z: 1 });
  assert.equal(child.primitives.length, 1);

  const prim = child.primitives[0]!;
  assert.equal(prim.geometry.vertexCount, 3);
  assert.equal(prim.geometry.indexCount, 3);
  assert.deepEqual(Array.from(prim.geometry.positions), [0, 0, 0, 2, 0, 0, 0, 3, 0]);
  assert.deepEqual(Array.from(prim.geometry.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(Array.from(prim.geometry.uvs), [0, 0, 1, 0, 0, 1]);
  assert.ok(prim.geometry.indices instanceof Uint16Array);
  assert.deepEqual(Array.from(prim.geometry.indices), [0, 1, 2]);
  assertNear(prim.geometry.boundingRadius, 3, 1e-5, 'boundingRadius');

  assert.equal(prim.material.color, 'rgba(255, 128, 64, 1)');
  assertNear(prim.material.opacity ?? -1, 0.4, 1e-6, 'material.opacity');
  assert.equal(prim.material.doubleSided, true);

  // Verify Uint8Array subarray with non-zero byteOffset works identically.
  const padded = new Uint8Array(glb.byteLength + 16);
  padded.set(new Uint8Array(glb), 7);
  const sub = padded.subarray(7, 7 + glb.byteLength);
  const reparsed = parseGlb(sub);
  assert.equal(reparsed.meshCount, 1);
  assert.equal(reparsed.roots[0]?.children[0]?.primitives[0]?.geometry.vertexCount, 3);
});

test('parseGlb auto-computes unit normals, sequential indices, zero UVs, and OPAQUE alphaMode', () => {
  const bin = new BinBuilder();
  // CCW triangle on XZ plane: (0,0,0), (0,0,1), (1,0,0) -> normal should point +Y (0, 1, 0)
  const positions = new Float32Array([
    0, 0, 0,
    0, 0, 1,
    1, 0, 0,
  ]);
  const posSlice = bin.append(positions);
  const binBytes = bin.finish();

  const glb = buildGlb(
    {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'AutoMeshNode', mesh: 0 }],
      materials: [
        {
          pbrMetallicRoughness: {
            baseColorFactor: [0.2, 0.4, 0.8, 0.25],
          },
          alphaMode: 'OPAQUE',
        },
      ],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              material: 0,
            },
          ],
        },
      ],
      buffers: [{ byteLength: binBytes.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength },
      ],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    },
    binBytes,
  );

  const parsed = parseGlb(glb);
  assert.equal(parsed.meshCount, 1);
  const prim = parsed.roots[0]!.primitives[0]!;
  assert.equal(prim.geometry.vertexCount, 3);
  assert.equal(prim.geometry.indexCount, 3);
  assert.deepEqual(Array.from(prim.geometry.indices), [0, 1, 2]);
  assert.deepEqual(Array.from(prim.geometry.uvs), [0, 0, 0, 0, 0, 0]);
  assertNear(prim.geometry.boundingRadius, 1, 1e-5, 'boundingRadius');

  for (let v = 0; v < 3; v++) {
    assertNear(prim.geometry.normals[v * 3]!, 0, 1e-5, `normal[${v}].x`);
    assertNear(prim.geometry.normals[v * 3 + 1]!, 1, 1e-5, `normal[${v}].y`);
    assertNear(prim.geometry.normals[v * 3 + 2]!, 0, 1e-5, `normal[${v}].z`);
  }

  // OPAQUE ignores baseColorFactor alpha and outputs opacity = 1.
  assert.equal(prim.material.color, 'rgba(51, 102, 204, 1)');
  assert.equal(prim.material.opacity, 1);
  assert.equal(prim.material.doubleSided, false);
});

test('parseGlb supports interleaved byteStride, byteOffset, UINT8/UINT32 indices, and node matrix decomposition', () => {
  const bin = new BinBuilder();
  // Interleaved vertex layout: pos(3f) + uv(2f) = 20 bytes stride, with 4 bytes leading accessor offset
  const interleaved = new Float32Array([
    999, // leading padding float (4 bytes)
    0, 0, 0, 0.1, 0.2,
    1, 0, 0, 0.8, 0.2,
    0, 1, 0, 0.1, 0.9,
  ]);
  const uint8Indices = new Uint8Array([0, 1, 2]);
  const uint32Indices = new Uint32Array([0, 1, 2]);

  const vertSlice = bin.append(interleaved);
  const idx8Slice = bin.append(uint8Indices);
  const idx32Slice = bin.append(uint32Indices);
  const binBytes = bin.finish();

  const expectedPos = { x: 5, y: -2, z: 7 };
  const expectedRot = quatFromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 4);
  const expectedScale = { x: 2, y: 3, z: 4 };
  const matrix = Array.from(mat4ComposeTRS(expectedPos, expectedRot, expectedScale));

  const glb = buildGlb(
    {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [
        {
          name: 'MatrixNode',
          matrix,
          mesh: 0,
        },
      ],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 },
            { attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 3 },
          ],
        },
      ],
      buffers: [{ byteLength: binBytes.byteLength }],
      bufferViews: [
        {
          buffer: 0,
          byteOffset: vertSlice.byteOffset,
          byteLength: vertSlice.byteLength,
          byteStride: 20,
        },
        { buffer: 0, byteOffset: idx8Slice.byteOffset, byteLength: idx8Slice.byteLength },
        { buffer: 0, byteOffset: idx32Slice.byteOffset, byteLength: idx32Slice.byteLength },
      ],
      accessors: [
        { bufferView: 0, byteOffset: 4, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 0, byteOffset: 16, componentType: 5126, count: 3, type: 'VEC2' },
        { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' },
        { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' },
      ],
    },
    binBytes,
  );

  const parsed = parseGlb(glb);
  assert.equal(parsed.meshCount, 2);
  const node = parsed.roots[0]!;
  assertNear(node.translation.x, expectedPos.x, 1e-5, 'matrix tx');
  assertNear(node.translation.y, expectedPos.y, 1e-5, 'matrix ty');
  assertNear(node.translation.z, expectedPos.z, 1e-5, 'matrix tz');
  assertNear(node.scale.x, expectedScale.x, 1e-5, 'matrix sx');
  assertNear(node.scale.y, expectedScale.y, 1e-5, 'matrix sy');
  assertNear(node.scale.z, expectedScale.z, 1e-5, 'matrix sz');

  const recomposed = mat4ComposeTRS(node.translation, node.rotation, node.scale);
  for (let i = 0; i < 16; i++) {
    assertNear(recomposed[i]!, matrix[i]!, 1e-4, `recomposed[${i}]`);
  }

  assert.equal(node.primitives.length, 2);
  assertNear(node.primitives[0]!.geometry.uvs[2]!, 0.8, 1e-5, 'interleaved uv[1].u');
  assert.deepEqual(Array.from(node.primitives[0]!.geometry.indices), [0, 1, 2]);
  assert.deepEqual(Array.from(node.primitives[1]!.geometry.indices), [0, 1, 2]);
});

test('parseGlb rejects invalid magic, unsupported version, truncated chunks, and cyclic node hierarchies', () => {
  const valid = buildGlb({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] });

  // Invalid magic
  const badMagic = valid.slice(0);
  new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
  assert.throws(() => parseGlb(badMagic), /Invalid GLB magic/i);

  // Unsupported version
  const badVersion = valid.slice(0);
  new DataView(badVersion).setUint32(4, 1, true);
  assert.throws(() => parseGlb(badVersion), /Unsupported GLB version/i);

  // Buffer shorter than 12-byte header
  assert.throws(() => parseGlb(new ArrayBuffer(8)), /header/i);

  // Header totalLength exceeds actual buffer size
  const truncatedTotal = valid.slice(0, valid.byteLength - 4);
  assert.throws(() => parseGlb(truncatedTotal), /Invalid GLB length/i);

  // Truncated chunk payload (chunk claims more bytes than totalLength)
  const truncatedChunk = valid.slice(0);
  new DataView(truncatedChunk).setUint32(12, 9999, true);
  assert.throws(() => parseGlb(truncatedChunk), /Truncated GLB chunk/i);

  // Cyclic node hierarchy (0 -> 1 -> 0)
  const cyclic = buildGlb({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'A', children: [1] },
      { name: 'B', children: [0] },
    ],
  });
  assert.throws(() => parseGlb(cyclic), /Cyclic glTF node hierarchy/i);
});

test('instantiateGltf spawns Transform3D parent-child hierarchy and Mesh3D components in ECS World', () => {
  const parsed = parseGlb(createHierarchyGlb());
  const world = new World();
  const outerParent = world.create();
  world.set(outerParent, Transform3D, { x: 10, y: 0, z: 0 });

  const inst = instantiateGltf(world, parsed, {
    parent: outerParent,
    x: 2,
    y: 1,
    z: -3,
    scale: 1,
  });

  // Entities: root + RigParent + GlassTri
  assert.equal(inst.entities.length, 3);
  assert.equal(inst.entities[0], inst.root);

  const rootTf = world.require(inst.root, Transform3D);
  assert.equal(rootTf.parent, outerParent);
  assert.equal(rootTf.x, 2);
  assert.equal(rootTf.y, 1);
  assert.equal(rootTf.z, -3);
  assert.equal(world.has(inst.root, Mesh3D), false);

  const rigEntity = inst.entities[1]!;
  const rigTf = world.require(rigEntity, Transform3D);
  assert.equal(rigTf.parent, inst.root);
  assert.equal(rigTf.x, 1);
  assert.equal(rigTf.y, 2);
  assert.equal(rigTf.z, 3);
  assert.equal(world.has(rigEntity, Mesh3D), false);

  const meshEntity = inst.entities[2]!;
  const meshTf = world.require(meshEntity, Transform3D);
  assert.equal(meshTf.parent, rigEntity);
  assert.equal(meshTf.x, 4);
  assert.equal(meshTf.scaleY, 2);

  const meshComp = world.require(meshEntity, Mesh3D);
  assert.equal(meshComp.geometry.vertexCount, 3);
  assert.equal(meshComp.material?.color, 'rgba(255, 128, 64, 1)');
  assertNear(meshComp.material?.opacity ?? -1, 0.4, 1e-6, 'meshComp opacity');
  assert.equal(meshComp.material?.doubleSided, true);

  // Verify world transform resolution across outerParent -> root -> RigParent (rotY +90deg) -> GlassTri (+4,0,0)
  // Local (4, 0, 0) rotated +90deg around Y becomes (0, 0, -4).
  // Total world pos = (10,0,0) + (2,1,-3) + (1,2,3) + (0,0,-4) = (13, 3, -4).
  const resolve = createTransform3DResolver(world);
  const meshWorldMat = resolve(meshEntity);
  const originInWorld = mat4TransformPoint(meshWorldMat, { x: 0, y: 0, z: 0 });
  assertNear(originInWorld.x, 13, 1e-4, 'world.x');
  assertNear(originInWorld.y, 3, 1e-4, 'world.y');
  assertNear(originInWorld.z, -4, 1e-4, 'world.z');

  // Verify default options without outer parent
  const inst2 = instantiateGltf(world, parsed, { x: 2, y: 1, z: -3 });
  const rootTf2 = world.require(inst2.root, Transform3D);
  assert.equal(rootTf2.parent, undefined);
  assert.equal(rootTf2.x, 2);
  assert.equal(rootTf2.y, 1);
  assert.equal(rootTf2.z, -3);
});
