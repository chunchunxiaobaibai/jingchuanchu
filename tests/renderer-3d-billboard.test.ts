import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  ActiveCamera3D,
  Camera3D,
  Mesh3D,
  Transform3D,
  createBoxGeometry,
  createSphereGeometry,
  createWebGPU3DRenderer,
  mat4TransformDirection,
  mat4TransformPoint,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  type GPUDevice3D,
  type GPUDeviceLostInfo3D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';
import {
  Billboard3D,
  computeBillboardMatrix,
  createBillboardQuadGeometry,
} from '../packages/renderer-3d/billboard.js';

function assertNear(actual: number, expected: number, eps = 1e-5, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

function createMockWebGPU3DEnv() {
  const pipelines: Array<Parameters<GPUDevice3D['createRenderPipeline']>[0]> = [];
  const drawCalls: Array<{
    pipelineIndex: number;
    dynamicOffset: number;
    indexCount: number;
  }> = [];
  const writtenBuffers: Array<{ bufferId: number; usage: number; data: Float32Array }> = [];
  const destroyedBuffers: number[] = [];
  let createdBuffers = 0;

  const lost = new Promise<GPUDeviceLostInfo3D>(() => {});
  const device: GPUDevice3D = {
    lost,
    limits: { minUniformBufferOffsetAlignment: 256 },
    queue: {
      writeBuffer(buffer, _offset, data) {
        const meta = buffer as unknown as { __id: number; usage: number };
        if (data instanceof Float32Array) {
          writtenBuffers.push({
            bufferId: meta.__id,
            usage: meta.usage,
            data: new Float32Array(data),
          });
        }
      },
      writeTexture() {},
      copyExternalImageToTexture() {},
      submit() {},
    },
    createShaderModule() {
      return {};
    },
    createBindGroupLayout() {
      return {};
    },
    createPipelineLayout() {
      return {};
    },
    createRenderPipeline(desc) {
      const id = pipelines.length;
      pipelines.push(desc);
      return { __id: id };
    },
    createBuffer(desc) {
      const id = ++createdBuffers;
      return {
        __id: id,
        size: desc.size,
        usage: desc.usage,
        destroy() {
          destroyedBuffers.push(id);
        },
      } as unknown as ReturnType<GPUDevice3D['createBuffer']>;
    },
    createTexture(desc) {
      return {
        width: desc.size.width,
        height: desc.size.height,
        createView() {
          return {};
        },
        destroy() {},
      };
    },
    createSampler() {
      return {};
    },
    createBindGroup() {
      return {};
    },
    createCommandEncoder() {
      let currentPipeline = -1;
      let currentDynamicOffset = 0;
      return {
        beginRenderPass() {
          return {
            setPipeline(pipeline) {
              currentPipeline = (pipeline as { __id: number }).__id;
            },
            setBindGroup(index, _group, dynamicOffsets) {
              if (index === 1 && dynamicOffsets && dynamicOffsets.length > 0) {
                currentDynamicOffset = dynamicOffsets[0]!;
              }
            },
            setVertexBuffer() {},
            setIndexBuffer() {},
            draw() {},
            drawIndexed(indexCount) {
              drawCalls.push({
                pipelineIndex: currentPipeline,
                dynamicOffset: currentDynamicOffset,
                indexCount,
              });
            },
            end() {},
          };
        },
        finish() {
          return {};
        },
      };
    },
    destroy() {},
  };

  const context = {
    configure() {},
    getCurrentTexture() {
      return {
        width: 960,
        height: 600,
        createView() {
          return {};
        },
        destroy() {},
      };
    },
    unconfigure() {},
  };

  const canvas = {
    width: 0,
    height: 0,
    getContext(kind: string) {
      return kind === 'webgpu' ? context : null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 960, height: 600 };
    },
  } as unknown as HTMLCanvasElement;

  return {
    device,
    canvas,
    pipelines,
    drawCalls,
    writtenBuffers,
    destroyedBuffers,
    getCreatedBufferCount: () => createdBuffers,
  };
}

test('createBillboardQuadGeometry builds unit XY quad facing +Z with configurable UV rect', () => {
  const quad = createBillboardQuadGeometry(0.25, 0.5, 0.75, 1.0);
  assert.equal(quad.vertexCount, 4);
  assert.equal(quad.indexCount, 6);
  assertNear(quad.boundingRadius, Math.SQRT1_2, 1e-6, 'boundingRadius');
  assert.deepEqual(Array.from(quad.indices), [0, 1, 2, 0, 2, 3]);

  // All 4 vertices face +Z
  for (let i = 0; i < 4; i++) {
    assert.equal(quad.normals[i * 3], 0);
    assert.equal(quad.normals[i * 3 + 1], 0);
    assert.equal(quad.normals[i * 3 + 2], 1);
  }
  // Bottom-left (u0, v1), bottom-right (u1, v1), top-right (u1, v0), top-left (u0, v0)
  assert.deepEqual(Array.from(quad.uvs), [0.25, 1.0, 0.75, 1.0, 0.75, 0.5, 0.25, 0.5]);
});

test('computeBillboardMatrix aligns axes accurately in spherical and cylindrical modes with anchor offsets', () => {
  const worldPos = { x: 1, y: 2, z: -3 };
  const cameraPos = { x: 6, y: 5, z: -3 }; // +5 in X, +3 in Y from billboard
  const cameraUp = { x: 0, y: 1, z: 0 };

  // 1. Spherical mode: +Z faces camera exactly, right/up/forward form a right-handed orthonormal basis.
  const sph = computeBillboardMatrix(worldPos, cameraPos, cameraUp, 2, 4, 'spherical');
  const sphRightScaled = mat4TransformDirection(sph, { x: 1, y: 0, z: 0 });
  const sphUpScaled = mat4TransformDirection(sph, { x: 0, y: 1, z: 0 });
  const sphForward = mat4TransformDirection(sph, { x: 0, y: 0, z: 1 });

  assertNear(vec3Length(sphRightScaled), 2, 1e-5, 'spherical width');
  assertNear(vec3Length(sphUpScaled), 4, 1e-5, 'spherical height');
  assertNear(vec3Length(sphForward), 1, 1e-5, 'spherical forward length');

  const expectedFwd = vec3Normalize({ x: 5, y: 3, z: 0 });
  assertNear(sphForward.x, expectedFwd.x, 1e-5, 'sphForward.x');
  assertNear(sphForward.y, expectedFwd.y, 1e-5, 'sphForward.y');
  assertNear(sphForward.z, expectedFwd.z, 1e-5, 'sphForward.z');

  const sphRight = vec3Normalize(sphRightScaled);
  const sphUp = vec3Normalize(sphUpScaled);
  assertNear(vec3Dot(sphRight, sphUp), 0, 1e-5, 'right ⊥ up');
  assertNear(vec3Dot(sphRight, sphForward), 0, 1e-5, 'right ⊥ forward');
  assertNear(vec3Dot(sphUp, sphForward), 0, 1e-5, 'up ⊥ forward');
  // Right-handed: cross(right, up) === forward
  const sphCross = vec3Cross(sphRight, sphUp);
  assertNear(sphCross.x, sphForward.x, 1e-5, 'handedness.x');
  assertNear(sphCross.y, sphForward.y, 1e-5, 'handedness.y');
  assertNear(sphCross.z, sphForward.z, 1e-5, 'handedness.z');
  // Default anchor (0.5, 0.5) places quad center at worldPos
  const sphCenter = mat4TransformPoint(sph, { x: 0, y: 0, z: 0 });
  assertNear(sphCenter.x, worldPos.x, 1e-5, 'center.x');
  assertNear(sphCenter.y, worldPos.y, 1e-5, 'center.y');
  assertNear(sphCenter.z, worldPos.z, 1e-5, 'center.z');

  // 2. Cylindrical mode: locks up axis to world +Y, rotates only around Y toward camera XZ.
  const cyl = computeBillboardMatrix(worldPos, cameraPos, cameraUp, 2, 3, 'cylindrical', 0.5, 0);
  const cylRight = vec3Normalize(mat4TransformDirection(cyl, { x: 1, y: 0, z: 0 }));
  const cylUp = vec3Normalize(mat4TransformDirection(cyl, { x: 0, y: 1, z: 0 }));
  const cylForward = mat4TransformDirection(cyl, { x: 0, y: 0, z: 1 });

  assertNear(cylUp.x, 0, 1e-5, 'cylUp.x');
  assertNear(cylUp.y, 1, 1e-5, 'cylUp.y');
  assertNear(cylUp.z, 0, 1e-5, 'cylUp.z');
  assertNear(cylForward.x, 1, 1e-5, 'cylForward.x');
  assertNear(cylForward.y, 0, 1e-5, 'cylForward.y');
  assertNear(cylForward.z, 0, 1e-5, 'cylForward.z');
  assertNear(cylRight.x, 0, 1e-5, 'cylRight.x');
  assertNear(cylRight.y, 0, 1e-5, 'cylRight.y');
  assertNear(cylRight.z, -1, 1e-5, 'cylRight.z');

  // anchorY = 0 puts bottom-center (0, -0.5, 0) at worldPos and top-center (0, 0.5, 0) at worldPos.y + height
  const bottomCenter = mat4TransformPoint(cyl, { x: 0, y: -0.5, z: 0 });
  const topCenter = mat4TransformPoint(cyl, { x: 0, y: 0.5, z: 0 });
  assertNear(bottomCenter.x, worldPos.x, 1e-5, 'bottomCenter.x');
  assertNear(bottomCenter.y, worldPos.y, 1e-5, 'bottomCenter.y');
  assertNear(bottomCenter.z, worldPos.z, 1e-5, 'bottomCenter.z');
  assertNear(topCenter.y, worldPos.y + 3, 1e-5, 'topCenter.y');

  // anchorX = 0, anchorY = 1 puts top-left (-0.5, 0.5, 0) at worldPos
  const topLeftMat = computeBillboardMatrix(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 5 },
    cameraUp,
    4,
    2,
    'spherical',
    0,
    1,
  );
  const topLeftCorner = mat4TransformPoint(topLeftMat, { x: -0.5, y: 0.5, z: 0 });
  const bottomRightCorner = mat4TransformPoint(topLeftMat, { x: 0.5, y: -0.5, z: 0 });
  assertNear(topLeftCorner.x, 0, 1e-5, 'topLeft.x');
  assertNear(topLeftCorner.y, 0, 1e-5, 'topLeft.y');
  assertNear(bottomRightCorner.x, 4, 1e-5, 'bottomRight.x');
  assertNear(bottomRightCorner.y, -2, 1e-5, 'bottomRight.y');

  // 3. Degenerate cases: camera on target & camera directly overhead produce finite orthonormal matrices.
  const onTargetSph = computeBillboardMatrix(worldPos, worldPos, cameraUp, 1, 1, 'spherical');
  const overheadSph = computeBillboardMatrix(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 10, z: 0 },
    cameraUp,
    1,
    1,
    'spherical',
  );
  const overheadCyl = computeBillboardMatrix(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 10, z: 0 },
    cameraUp,
    1,
    1,
    'cylindrical',
  );
  for (const mat of [onTargetSph, overheadSph, overheadCyl]) {
    assert.ok(Array.from(mat).every(Number.isFinite), 'degenerate matrix must be finite');
    const r = mat4TransformDirection(mat, { x: 1, y: 0, z: 0 });
    const u = mat4TransformDirection(mat, { x: 0, y: 1, z: 0 });
    const f = mat4TransformDirection(mat, { x: 0, y: 0, z: 1 });
    assertNear(vec3Length(r), 1, 1e-5);
    assertNear(vec3Length(u), 1, 1e-5);
    assertNear(vec3Length(f), 1, 1e-5);
    assertNear(vec3Dot(r, u), 0, 1e-5);
    assertNear(vec3Dot(r, f), 0, 1e-5);
    assertNear(vec3Dot(u, f), 0, 1e-5);
  }
});

test('WebGPU 3D renderer draws Billboard3D with atlas frame UVs, tint/opacity, lazy additive pipeline, frustum culling, and transparent sorting', () => {
  const env = createMockWebGPU3DEnv();
  const renderer = createWebGPU3DRenderer(env.canvas, 960, 600, 1, {
    device: env.device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
  });

  // Pure initialization keeps exact 4 base pipelines (additive pipeline is lazily created).
  assert.equal(env.pipelines.length, 4);

  const world = new World();
  const camera = new Camera3D({ x: 0, y: 0, z: 10, targetX: 0, targetY: 0, targetZ: 0 });
  world.setResource(ActiveCamera3D, camera);

  const atlas = { width: 128, height: 64 } as unknown as CanvasImageSource;

  // 1. Opaque mesh at z = -4 (drawn first, pipeline 0)
  const opaqueBox = world.create();
  world.set(opaqueBox, Transform3D, { x: 0, y: 0, z: -4 });
  world.set(opaqueBox, Mesh3D, { geometry: createBoxGeometry(1, 1, 1), material: { color: '#334155' } });

  // 2. Far normal textured billboard with atlas frame cropping at z = -2 (distance 12)
  const farSprite = world.create();
  world.set(farSprite, Transform3D, { x: 0, y: 0, z: -2 });
  world.set(farSprite, Billboard3D, {
    image: atlas,
    width: 2,
    height: 2,
    frame: { x: 32, y: 16, width: 64, height: 32 },
    tint: '#ff8040',
    opacity: 0.75,
    mode: 'cylindrical',
  });

  // 3. Middle transparent mesh at z = 0 (distance 10)
  const midGlass = world.create();
  world.set(midGlass, Transform3D, { x: 0, y: 0, z: 0 });
  world.set(midGlass, Mesh3D, {
    geometry: createSphereGeometry(0.5, 8, 6),
    material: { color: '#22c55e', opacity: 0.5 },
  });

  // 4. Near additive billboard at z = 3 (distance 7)
  const nearGlow = world.create();
  world.set(nearGlow, Transform3D, { x: 0, y: 0, z: 3 });
  world.set(nearGlow, Billboard3D, {
    image: atlas,
    width: 1.5,
    height: 1.5,
    tint: '#00ffff',
    opacity: 0.6,
    blendMode: 'additive',
  });

  // 5. Off-screen billboard behind camera -> frustum culled
  const behindCamera = world.create();
  world.set(behindCamera, Transform3D, { x: 0, y: 0, z: 40 });
  world.set(behindCamera, Billboard3D, { width: 2, height: 2, tint: '#ffffff' });

  // 6. Hidden billboard (visible: false) -> skipped, not counted as culled
  const hidden = world.create();
  world.set(hidden, Transform3D, { x: 0, y: 0, z: 1 });
  world.set(hidden, Billboard3D, { width: 2, height: 2, visible: false });

  renderer.drawWorld(world);

  // Additive pipeline lazily created as pipeline index 4 with src-alpha + one blend & depthWrite false.
  assert.equal(env.pipelines.length, 5);
  const additiveDesc = env.pipelines[4]!;
  assert.equal(additiveDesc.primitive?.cullMode, 'none');
  assert.equal(additiveDesc.depthStencil?.depthWriteEnabled, false);
  assert.equal(additiveDesc.depthStencil?.depthCompare, 'less');
  assert.equal(additiveDesc.fragment?.targets[0]?.blend?.color.srcFactor, 'src-alpha');
  assert.equal(additiveDesc.fragment?.targets[0]?.blend?.color.dstFactor, 'one');
  assert.equal(additiveDesc.fragment?.targets[0]?.blend?.color.operation, 'add');

  assert.equal(renderer.lastDrawCalls, 4);
  assert.equal(renderer.lastCulledCount, 1);
  assert.equal(env.drawCalls.length, 4);

  // Order: opaqueBox (0) -> farSprite (transparentNone=3) -> midGlass (transparentBack=2) -> nearGlow (additive=4)
  assert.equal(env.drawCalls[0]!.pipelineIndex, 0);
  assert.equal(env.drawCalls[1]!.pipelineIndex, 3);
  assert.equal(env.drawCalls[2]!.pipelineIndex, 2);
  assert.equal(env.drawCalls[3]!.pipelineIndex, 4);
  assert.equal(env.drawCalls[1]!.indexCount, 6);
  assert.equal(env.drawCalls[3]!.indexCount, 6);

  // Verify object uniform buffer contents for farSprite (slot 1, offset 64 floats) and nearGlow (slot 3, offset 192 floats).
  // objectUniformBuffer is buffer id 2 (frameUniformBuffer is id 1).
  const objWrite = env.writtenBuffers.filter((w) => w.bufferId === 2).at(-1);
  assert.ok(objWrite, 'objectUniformBuffer must be written');

  const slot1 = 64; // 256 bytes / 4
  assertNear(objWrite.data[slot1 + 32]!, 1, 1e-2, 'farSprite r');
  assertNear(objWrite.data[slot1 + 33]!, 0x80 / 255, 1e-2, 'farSprite g');
  assertNear(objWrite.data[slot1 + 34]!, 0x40 / 255, 1e-2, 'farSprite b');
  assertNear(objWrite.data[slot1 + 35]!, 0.75, 1e-4, 'farSprite alpha');
  assert.equal(objWrite.data[slot1 + 36], 1, 'farSprite hasTexture');
  assert.equal(objWrite.data[slot1 + 37], 1, 'farSprite unlit');

  const slot3 = 192; // 3 * 64 floats
  assertNear(objWrite.data[slot3 + 32]!, 0, 1e-4, 'nearGlow r');
  assertNear(objWrite.data[slot3 + 33]!, 1, 1e-4, 'nearGlow g');
  assertNear(objWrite.data[slot3 + 34]!, 1, 1e-4, 'nearGlow b');
  assertNear(objWrite.data[slot3 + 35]!, 0.6, 1e-4, 'nearGlow alpha');
  assert.equal(objWrite.data[slot3 + 36], 1, 'nearGlow hasTexture');
  assert.equal(objWrite.data[slot3 + 37], 1, 'nearGlow unlit');

  // Verify atlas frame UVs uploaded in vertex buffer for farSprite:
  // frame { x:32, y:16, w:64, h:32 } on 128x64 -> u0=0.25, v0=0.25, u1=0.75, v1=0.75
  // Interleaved stride = 8 floats: [px, py, pz, nx, ny, nz, u, v]
  const vertexUploads = env.writtenBuffers.filter((w) => (w.usage & 0x20) !== 0);
  const croppedUpload = vertexUploads.find(
    (w) =>
      w.data.length === 32 &&
      Math.abs(w.data[6]! - 0.25) < 1e-5 &&
      Math.abs(w.data[7]! - 0.75) < 1e-5 &&
      Math.abs(w.data[14]! - 0.75) < 1e-5 &&
      Math.abs(w.data[23]! - 0.25) < 1e-5,
  );
  assert.ok(croppedUpload, 'cropped billboard quad vertex buffer must carry normalized atlas UVs');

  // Second frame reuses cached billboard geometries and additive pipeline without creating new GPU buffers/pipelines.
  const buffersAfterFrame1 = env.getCreatedBufferCount();
  renderer.drawWorld(world);
  assert.equal(env.pipelines.length, 5);
  assert.equal(env.getCreatedBufferCount(), buffersAfterFrame1);

  // Removing farSprite and advancing > TTL (2) frames evicts its cached cropped quad GPU buffers.
  world.destroy(farSprite);
  renderer.drawWorld(world);
  renderer.drawWorld(world);
  renderer.drawWorld(world);
  assert.ok(env.destroyedBuffers.length >= 2, 'stale cropped billboard buffers should be evicted');

  renderer.dispose();
});
