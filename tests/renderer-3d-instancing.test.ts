import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  ActiveCamera3D,
  Camera3D,
  Mesh3D,
  Transform3D,
  createBoxGeometry,
  createCylinderGeometry,
  createSphereGeometry,
  createWebGPU3DRenderer,
  type GPUDevice3D,
  type GPUDeviceLostInfo3D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';
import {
  INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES,
  INSTANCE_STRIDE_BYTES,
  INSTANCE_STRIDE_FLOATS,
  MESH_3D_INSTANCED_WGSL,
  createInstancedMesh3DPipelineDescriptor,
} from '../packages/renderer-3d/webgpu-pipeline.js';
import { GPU_BUFFER_USAGE } from '../packages/renderer-3d/webgpu-types.js';

function assertNear(actual: number, expected: number, eps = 1e-4, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

function createMockInstancingEnv() {
  const pipelines: Array<Parameters<GPUDevice3D['createRenderPipeline']>[0]> = [];
  const drawCalls: Array<{
    pipelineIndex: number;
    dynamicOffset: number | undefined;
    indexCount: number;
    instanceCount: number | undefined;
    firstIndex: number | undefined;
    baseVertex: number | undefined;
    firstInstance: number | undefined;
  }> = [];
  const createdBuffers: Array<{ id: number; size: number; usage: number }> = [];
  const destroyedBuffers: number[] = [];
  const writtenBuffers: Array<{ bufferId: number; usage: number; data: Float32Array }> = [];
  let resolveLost!: (info: GPUDeviceLostInfo3D) => void;
  const lost = new Promise<GPUDeviceLostInfo3D>((resolve) => {
    resolveLost = resolve;
  });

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
    createShaderModule(desc) {
      return { __code: desc.code };
    },
    createBindGroupLayout(desc) {
      return { __entries: desc.entries };
    },
    createPipelineLayout(desc) {
      return { __layouts: desc.bindGroupLayouts };
    },
    createRenderPipeline(desc) {
      const id = pipelines.length;
      pipelines.push(desc);
      return { __id: id };
    },
    createBuffer(desc) {
      const id = createdBuffers.length + 1;
      createdBuffers.push({ id, size: desc.size, usage: desc.usage });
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
      let currentDynamicOffset: number | undefined;
      return {
        beginRenderPass() {
          return {
            setPipeline(pipeline) {
              currentPipeline = (pipeline as { __id: number }).__id;
            },
            setBindGroup(index, _group, dynamicOffsets) {
              if (index === 1) {
                currentDynamicOffset =
                  dynamicOffsets && dynamicOffsets.length > 0 ? dynamicOffsets[0] : undefined;
              }
            },
            setVertexBuffer() {},
            setIndexBuffer() {},
            draw() {},
            drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance) {
              drawCalls.push({
                pipelineIndex: currentPipeline,
                dynamicOffset: currentDynamicOffset,
                indexCount,
                instanceCount,
                firstIndex,
                baseVertex,
                firstInstance,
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
    createdBuffers,
    destroyedBuffers,
    writtenBuffers,
    triggerLost: (reason = 'destroyed', message = 'simulated loss') =>
      resolveLost({ reason, message }),
  };
}

test('WebGPU 3D instancing pipeline constants, layout, WGSL, and descriptor match ObjectUniforms stride', () => {
  assert.equal(INSTANCE_STRIDE_FLOATS, 40);
  assert.equal(INSTANCE_STRIDE_BYTES, 160);
  assert.equal(INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES.length, 1);
  assert.equal(INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES[0]!.buffer?.type, 'read-only-storage');
  assert.equal(INSTANCED_OBJECT_BIND_GROUP_LAYOUT_ENTRIES[0]!.buffer?.minBindingSize, 160);
  assert.match(MESH_3D_INSTANCED_WGSL, /var<storage,\s*read>\s+instances:\s*array<ObjectUniforms>/);
  assert.match(MESH_3D_INSTANCED_WGSL, /@builtin\(instance_index\)\s+instanceIndex:\s*u32/);

  const desc = createInstancedMesh3DPipelineDescriptor({
    layout: 'auto',
    shaderModule: {},
    format: 'bgra8unorm',
    cullMode: 'back',
  });
  assert.equal(desc.primitive?.cullMode, 'back');
  assert.equal(desc.depthStencil?.depthWriteEnabled, true);
  assert.equal(desc.fragment?.targets[0]?.blend, undefined);
});

test('WebGPU 3D renderer batches 100 opaque cubes sharing one BoxGeometry into a single instanced drawIndexed call', () => {
  const env = createMockInstancingEnv();
  const renderer = createWebGPU3DRenderer(env.canvas, 960, 600, 1, {
    device: env.device,
    format: 'bgra8unorm',
  });

  // Base init creates only the 4 non-instanced pipelines and no STORAGE buffer.
  assert.equal(env.pipelines.length, 4);
  assert.equal(
    env.createdBuffers.some((b) => (b.usage & GPU_BUFFER_USAGE.STORAGE) !== 0),
    false,
  );

  const world = new World();
  world.setResource(
    ActiveCamera3D,
    new Camera3D({ x: 0, y: 12, z: 32, targetX: 0, targetY: 0, targetZ: 0 }),
  );

  const sharedBox = createBoxGeometry(1, 1, 1);
  for (let i = 0; i < 100; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const e = world.create();
    world.set(e, Transform3D, { x: (col - 4.5) * 1.5, y: 0, z: (row - 4.5) * 1.5 });
    world.set(e, Mesh3D, {
      geometry: sharedBox,
      material: {
        color: i === 0 ? '#ff0000' : i === 99 ? '#00ff80' : '#38bdf8',
        unlit: i === 99,
        shininess: 16 + i,
        specularStrength: i === 0 ? 0.8 : 0.25,
      },
    });
  }

  renderer.drawWorld(world);

  // 100 identical cubes collapse into 1 instanced drawIndexed(36, 100, 0, 0, 0).
  assert.equal(renderer.lastDrawCalls, 1);
  assert.equal(renderer.lastCulledCount, 0);
  assert.equal(env.drawCalls.length, 1);
  assert.deepEqual(env.drawCalls[0], {
    pipelineIndex: 4,
    dynamicOffset: undefined,
    indexCount: 36,
    instanceCount: 100,
    firstIndex: 0,
    baseVertex: 0,
    firstInstance: 0,
  });

  // Lazily created exactly 1 instanced pipeline (back-culled) and 1 STORAGE | COPY_DST instanceBuffer.
  assert.equal(env.pipelines.length, 5);
  assert.equal(env.pipelines[4]!.primitive?.cullMode, 'back');
  assert.equal(env.pipelines[4]!.depthStencil?.depthWriteEnabled, true);
  assert.equal(env.pipelines[4]!.fragment?.targets[0]?.blend, undefined);

  const storageBuffers = env.createdBuffers.filter(
    (b) => (b.usage & (GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST)) === (GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST),
  );
  assert.equal(storageBuffers.length, 1);
  assert.ok(storageBuffers[0]!.size >= 100 * INSTANCE_STRIDE_BYTES);

  // Verify per-instance data uploaded in a single writeBuffer call (instance 0 and instance 99).
  const storageWrites = env.writtenBuffers.filter((w) => w.bufferId === storageBuffers[0]!.id);
  assert.equal(storageWrites.length, 1);
  const data = storageWrites[0]!.data;
  assert.equal(data.length, 100 * INSTANCE_STRIDE_FLOATS);

  // Instance 0: translation (-6.75, 0, -6.75), color #ff0000, unlit=0, shininess=16, specular=0.8
  assertNear(data[12]!, -6.75, 1e-4, 'inst0.tx');
  assertNear(data[14]!, -6.75, 1e-4, 'inst0.tz');
  assertNear(data[32]!, 1, 1e-4, 'inst0.r');
  assertNear(data[33]!, 0, 1e-4, 'inst0.g');
  assertNear(data[34]!, 0, 1e-4, 'inst0.b');
  assert.equal(data[37], 0, 'inst0.unlit');
  assert.equal(data[38], 16, 'inst0.shininess');
  assertNear(data[39]!, 0.8, 1e-4, 'inst0.specularStrength');

  // Instance 99: translation (+6.75, 0, +6.75), color #00ff80, unlit=1, shininess=115, specular=0.25
  const off99 = 99 * INSTANCE_STRIDE_FLOATS;
  assertNear(data[off99 + 12]!, 6.75, 1e-4, 'inst99.tx');
  assertNear(data[off99 + 14]!, 6.75, 1e-4, 'inst99.tz');
  assertNear(data[off99 + 32]!, 0, 1e-4, 'inst99.r');
  assertNear(data[off99 + 33]!, 1, 1e-4, 'inst99.g');
  assertNear(data[off99 + 34]!, 0x80 / 255, 1e-2, 'inst99.b');
  assert.equal(data[off99 + 37], 1, 'inst99.unlit');
  assert.equal(data[off99 + 38], 115, 'inst99.shininess');
  assertNear(data[off99 + 39]!, 0.25, 1e-4, 'inst99.specularStrength');

  // Frame 2 reuses instanced pipeline and storage buffer with zero extra allocations.
  const bufferCountAfterFrame1 = env.createdBuffers.length;
  renderer.drawWorld(world);
  assert.equal(renderer.lastDrawCalls, 1);
  assert.equal(env.pipelines.length, 5);
  assert.equal(env.createdBuffers.length, bufferCountAfterFrame1);

  renderer.dispose();
});

test('WebGPU 3D renderer mixes 2 instanced batches (50 boxes + 30 spheres), 1 unique cylinder, and 2 transparent spheres into 5 draw calls', () => {
  const env = createMockInstancingEnv();
  const renderer = createWebGPU3DRenderer(env.canvas, 960, 600, 1, {
    device: env.device,
    format: 'bgra8unorm',
  });

  const world = new World();
  world.setResource(
    ActiveCamera3D,
    new Camera3D({ x: 0, y: 10, z: 36, targetX: 0, targetY: 0, targetZ: 0 }),
  );

  const sharedBox = createBoxGeometry(1, 1, 1);
  const sharedSphere = createSphereGeometry(0.5, 8, 6);
  const uniqueCylinder = createCylinderGeometry(0.5, 0.5, 1.5, 10);

  // 50 opaque back-culled boxes
  for (let i = 0; i < 50; i++) {
    const e = world.create();
    world.set(e, Transform3D, { x: (i % 10) - 4.5, y: 0, z: Math.floor(i / 10) - 5 });
    world.set(e, Mesh3D, { geometry: sharedBox, material: { color: '#60a5fa' } });
  }

  // 30 opaque double-sided spheres
  for (let i = 0; i < 30; i++) {
    const e = world.create();
    world.set(e, Transform3D, { x: (i % 10) - 4.5, y: 2, z: Math.floor(i / 10) - 2 });
    world.set(e, Mesh3D, {
      geometry: sharedSphere,
      material: { color: '#34d399', doubleSided: true },
    });
  }

  // 1 unique opaque cylinder -> must use single-draw uniform path
  const cyl = world.create();
  world.set(cyl, Transform3D, { x: 0, y: 4, z: 0 });
  world.set(cyl, Mesh3D, { geometry: uniqueCylinder, material: { color: '#fbbf24' } });

  // 2 transparent spheres sharing the same geometry -> must stay on back-to-front painter-sorted single-draw path
  const nearGlass = world.create();
  world.set(nearGlass, Transform3D, { x: 0, y: 0, z: 6 });
  world.set(nearGlass, Mesh3D, {
    geometry: sharedSphere,
    material: { color: '#f43f5e', opacity: 0.5 },
  });

  const farGlass = world.create();
  world.set(farGlass, Transform3D, { x: 0, y: 0, z: -6 });
  world.set(farGlass, Mesh3D, {
    geometry: sharedSphere,
    material: { color: '#a855f7', opacity: 0.4, doubleSided: true },
  });

  renderer.drawWorld(world);

  // 2 instanced draws + 1 single opaque draw + 2 transparent draws = 5 draw calls total.
  assert.equal(renderer.lastDrawCalls, 5);
  assert.equal(env.drawCalls.length, 5);

  // Batch 0: 50 boxes (firstInstance = 0, instanced opaque-back pipeline = 4)
  assert.deepEqual(env.drawCalls[0], {
    pipelineIndex: 4,
    dynamicOffset: undefined,
    indexCount: sharedBox.indexCount,
    instanceCount: 50,
    firstIndex: 0,
    baseVertex: 0,
    firstInstance: 0,
  });

  // Batch 1: 30 double-sided spheres (firstInstance = 50, instanced opaque-none pipeline = 5)
  assert.deepEqual(env.drawCalls[1], {
    pipelineIndex: 5,
    dynamicOffset: undefined,
    indexCount: sharedSphere.indexCount,
    instanceCount: 30,
    firstIndex: 0,
    baseVertex: 0,
    firstInstance: 50,
  });
  assert.equal(env.pipelines[5]!.primitive?.cullMode, 'none');

  // Single opaque draw: unique cylinder on base opaque-back pipeline (index 0, dynamicOffset 0)
  assert.equal(env.drawCalls[2]!.pipelineIndex, 0);
  assert.equal(env.drawCalls[2]!.dynamicOffset, 0);
  assert.equal(env.drawCalls[2]!.indexCount, uniqueCylinder.indexCount);
  assert.equal(env.drawCalls[2]!.instanceCount, undefined);

  // Transparent draws sorted back-to-front: farGlass (doubleSided -> pipeline 3, offset 256), nearGlass (back -> pipeline 2, offset 512)
  assert.equal(env.drawCalls[3]!.pipelineIndex, 3);
  assert.equal(env.drawCalls[3]!.dynamicOffset, 256);
  assert.equal(env.drawCalls[3]!.indexCount, sharedSphere.indexCount);
  assert.equal(env.drawCalls[3]!.instanceCount, undefined);

  assert.equal(env.drawCalls[4]!.pipelineIndex, 2);
  assert.equal(env.drawCalls[4]!.dynamicOffset, 512);
  assert.equal(env.drawCalls[4]!.indexCount, sharedSphere.indexCount);
  assert.equal(env.drawCalls[4]!.instanceCount, undefined);

  renderer.dispose();
});

test('WebGPU 3D renderer destroys allocated instanceBuffer cleanly on dispose() and device.lost', async () => {
  // 1. dispose() destroys instanceBuffer exactly once.
  const disposeEnv = createMockInstancingEnv();
  const rendererA = createWebGPU3DRenderer(disposeEnv.canvas, 640, 360, 1, {
    device: disposeEnv.device,
    format: 'bgra8unorm',
  });
  const worldA = new World();
  worldA.setResource(ActiveCamera3D, new Camera3D({ x: 0, y: 2, z: 12 }));
  const boxA = createBoxGeometry(1, 1, 1);
  for (let i = 0; i < 4; i++) {
    const e = worldA.create();
    worldA.set(e, Transform3D, { x: i - 1.5, y: 0, z: 0 });
    worldA.set(e, Mesh3D, { geometry: boxA });
  }
  rendererA.drawWorld(worldA);
  const storageBufA = disposeEnv.createdBuffers.find(
    (b) => (b.usage & GPU_BUFFER_USAGE.STORAGE) !== 0,
  );
  assert.ok(storageBufA, 'instanceBuffer must be allocated for instanced batch');
  assert.equal(disposeEnv.destroyedBuffers.includes(storageBufA.id), false);

  rendererA.dispose();
  assert.equal(
    disposeEnv.destroyedBuffers.filter((id) => id === storageBufA.id).length,
    1,
    'dispose() must destroy instanceBuffer once',
  );

  // 2. device.lost destroys instanceBuffer immediately, and subsequent dispose() does not double-destroy it.
  const lostEnv = createMockInstancingEnv();
  const rendererB = createWebGPU3DRenderer(lostEnv.canvas, 640, 360, 1, {
    device: lostEnv.device,
    format: 'bgra8unorm',
  });
  const worldB = new World();
  worldB.setResource(ActiveCamera3D, new Camera3D({ x: 0, y: 2, z: 12 }));
  const boxB = createBoxGeometry(1, 1, 1);
  for (let i = 0; i < 4; i++) {
    const e = worldB.create();
    worldB.set(e, Transform3D, { x: i - 1.5, y: 0, z: 0 });
    worldB.set(e, Mesh3D, { geometry: boxB });
  }
  rendererB.drawWorld(worldB);
  const storageBufB = lostEnv.createdBuffers.find(
    (b) => (b.usage & GPU_BUFFER_USAGE.STORAGE) !== 0,
  );
  assert.ok(storageBufB, 'instanceBuffer must be allocated before device.lost');

  lostEnv.triggerLost('destroyed', 'gpu lost');
  await Promise.resolve();
  assert.equal(
    lostEnv.destroyedBuffers.filter((id) => id === storageBufB.id).length,
    1,
    'device.lost must destroy instanceBuffer immediately',
  );

  rendererB.dispose();
  assert.equal(
    lostEnv.destroyedBuffers.filter((id) => id === storageBufB.id).length,
    1,
    'dispose() after device.lost must not double-destroy instanceBuffer',
  );
});
