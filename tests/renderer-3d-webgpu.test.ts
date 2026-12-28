import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  ActiveCamera3D,
  AmbientLight3D,
  Camera3D,
  DirectionalLight3D,
  Mesh3D,
  Transform3D,
  createBoxGeometry,
  createPlaneGeometry,
  createSphereGeometry,
  createWebGPU3DRenderer,
  requestWebGPU3DDevice,
  type GPU3D,
  type GPUDevice3D,
  type GPUDeviceLostInfo3D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';

function createMockWebGPU3DEnvironment() {
  const pipelines: Array<{
    cullMode?: string;
    depthWrite?: boolean;
    blend: boolean;
  }> = [];
  const drawCalls: Array<{
    pipelineIndex: number;
    dynamicOffset: number;
    indexCount: number;
    indexFormat: string;
  }> = [];
  const destroyedBuffers: number[] = [];
  const createdTextures: Array<{ width: number; height: number; format: string; view: object }> = [];
  const destroyedTextures: Array<{ width: number; height: number; format: string }> = [];
  const writtenBuffers: Array<{ bufferId: number; data: Float32Array }> = [];
  const passDepthViews: object[] = [];
  let createdBuffers = 0;
  let configuredCount = 0;
  let unconfiguredCount = 0;
  let submits = 0;
  let beginPassCount = 0;
  let passEndCount = 0;
  let currentTextureOverride: { width?: number; height?: number } | undefined;
  let hooks: {
    onCreateTexture?: (desc: { size: { width: number; height: number }; format: string }) => void;
    onWriteBuffer?: (bufferId: number, usage: number) => void;
    onCopyExternalImageToTexture?: () => void;
    onDrawIndexed?: () => void;
  } = {};
  let resolveLost!: (info: GPUDeviceLostInfo3D) => void;
  const lost = new Promise<GPUDeviceLostInfo3D>((resolve) => {
    resolveLost = resolve;
  });

  const device: GPUDevice3D = {
    lost,
    limits: { minUniformBufferOffsetAlignment: 256 },
    queue: {
      writeBuffer(buffer, _offset, data) {
        const meta = buffer as unknown as { __id: number; usage?: number };
        hooks.onWriteBuffer?.(meta.__id, meta.usage ?? 0);
        if (data instanceof Float32Array) {
          writtenBuffers.push({ bufferId: meta.__id, data: new Float32Array(data) });
        }
      },
      writeTexture() {},
      copyExternalImageToTexture() {
        hooks.onCopyExternalImageToTexture?.();
      },
      submit() {
        submits++;
      },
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
      const idx = pipelines.length;
      pipelines.push({
        ...(desc.primitive?.cullMode ? { cullMode: desc.primitive.cullMode } : {}),
        ...(desc.depthStencil?.depthWriteEnabled !== undefined
          ? { depthWrite: desc.depthStencil.depthWriteEnabled }
          : {}),
        blend: Boolean(desc.fragment?.targets[0]?.blend),
      });
      return { __id: idx };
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
      hooks.onCreateTexture?.(desc);
      const view = { __texW: desc.size.width, __texH: desc.size.height, __format: desc.format };
      createdTextures.push({
        width: desc.size.width,
        height: desc.size.height,
        format: desc.format,
        view,
      });
      return {
        width: desc.size.width,
        height: desc.size.height,
        createView() {
          return view;
        },
        destroy() {
          destroyedTextures.push({
            width: desc.size.width,
            height: desc.size.height,
            format: desc.format,
          });
        },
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
      let currentIndexFormat = 'uint16';
      return {
        beginRenderPass(desc) {
          beginPassCount++;
          if (desc.depthStencilAttachment?.view) {
            passDepthViews.push(desc.depthStencilAttachment.view);
          }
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
            setIndexBuffer(_buf, format) {
              currentIndexFormat = format;
            },
            draw() {},
            drawIndexed(indexCount) {
              hooks.onDrawIndexed?.();
              drawCalls.push({
                pipelineIndex: currentPipeline,
                dynamicOffset: currentDynamicOffset,
                indexCount,
                indexFormat: currentIndexFormat,
              });
            },
            end() {
              passEndCount++;
            },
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
    configure() {
      configuredCount++;
    },
    getCurrentTexture() {
      return {
        ...(currentTextureOverride?.width !== undefined
          ? { width: currentTextureOverride.width }
          : {}),
        ...(currentTextureOverride?.height !== undefined
          ? { height: currentTextureOverride.height }
          : {}),
        createView() {
          return {};
        },
        destroy() {},
      };
    },
    unconfigure() {
      unconfiguredCount++;
    },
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
    createdTextures,
    destroyedBuffers,
    destroyedTextures,
    writtenBuffers,
    passDepthViews,
    getCreatedBufferCount: () => createdBuffers,
    getConfiguredCount: () => configuredCount,
    getUnconfiguredCount: () => unconfiguredCount,
    getSubmits: () => submits,
    getBeginPassCount: () => beginPassCount,
    getPassEndCount: () => passEndCount,
    setCurrentTextureSize: (width?: number, height?: number) => {
      currentTextureOverride =
        width === undefined && height === undefined
          ? undefined
          : {
              ...(width !== undefined ? { width } : {}),
              ...(height !== undefined ? { height } : {}),
            };
    },
    setHooks: (next: typeof hooks) => {
      hooks = next;
    },
    triggerLost: (reason = 'unknown', message = 'simulated loss') =>
      resolveLost({ reason, message }),
  };
}

test('WebGPU 3D renderer draws opaque/doubleSided/transparent meshes with depth, frustum culling, and ActiveCamera3D', () => {
  const env = createMockWebGPU3DEnvironment();
  const renderer = createWebGPU3DRenderer(env.canvas, 960, 600, 1, {
    device: env.device,
    format: 'bgra8unorm',
  });

  // Should have created 4 pipelines: opaque-back, opaque-none, transparent-back, transparent-none.
  assert.equal(env.pipelines.length, 4);
  assert.equal(env.pipelines[0]!.cullMode, 'back');
  assert.equal(env.pipelines[0]!.blend, false);
  assert.equal(env.pipelines[1]!.cullMode, 'none');
  assert.equal(env.pipelines[1]!.blend, false);
  assert.equal(env.pipelines[2]!.cullMode, 'back');
  assert.equal(env.pipelines[2]!.blend, true);
  assert.equal(env.pipelines[2]!.depthWrite, false);
  assert.equal(env.pipelines[3]!.cullMode, 'none');
  assert.equal(env.pipelines[3]!.blend, true);
  assert.equal(env.pipelines[3]!.depthWrite, false);
  assert.equal(env.getConfiguredCount(), 1);

  const world = new World();
  const camera = new Camera3D({ x: 0, y: 2, z: 8, targetX: 0, targetY: 0, targetZ: 0 });
  world.setResource(ActiveCamera3D, camera);

  // Lights
  const light = world.create();
  world.set(light, DirectionalLight3D, { dirX: 1, dirY: 2, dirZ: 1, color: '#fff8e7', intensity: 1 });
  world.set(light, AmbientLight3D, { color: '#64748b', intensity: 0.4 });

  // Opaque box in view
  const box = world.create();
  world.set(box, Transform3D, { x: 0, y: 0, z: 0 });
  world.set(box, Mesh3D, { geometry: createBoxGeometry(1, 1, 1), material: { color: '#38bdf8' } });

  // Double-sided plane in view
  const floor = world.create();
  world.set(floor, Transform3D, { x: 0, y: -1, z: 0 });
  world.set(floor, Mesh3D, {
    geometry: createPlaneGeometry(10, 10),
    material: { color: '#334155', doubleSided: true },
  });

  // Two transparent spheres at different distances (painter sort back-to-front)
  const nearGlass = world.create();
  world.set(nearGlass, Transform3D, { x: 0, y: 0, z: 3 });
  world.set(nearGlass, Mesh3D, {
    geometry: createSphereGeometry(0.5, 8, 6),
    material: { color: '#f43f5e', opacity: 0.5 },
  });

  const farGlass = world.create();
  world.set(farGlass, Transform3D, { x: 0, y: 0, z: -2 });
  world.set(farGlass, Mesh3D, {
    geometry: createSphereGeometry(0.5, 8, 6),
    material: { color: '#22c55e', opacity: 0.4, doubleSided: true },
  });

  // Off-screen box behind camera -> should be frustum culled
  const behind = world.create();
  world.set(behind, Transform3D, { x: 0, y: 0, z: 50 });
  world.set(behind, Mesh3D, { geometry: createBoxGeometry(1, 1, 1) });

  renderer.clear('#0f172a');
  renderer.drawWorld(world);

  assert.equal(env.getSubmits(), 1);
  assert.equal(renderer.lastDrawCalls, 4);
  assert.equal(renderer.lastCulledCount, 1);
  assert.equal(env.drawCalls.length, 4);
  // Opaque (0, 1), then transparent sorted back-to-front: farGlass (doubleSided -> 3), nearGlass (back -> 2).
  assert.equal(env.drawCalls[0]!.pipelineIndex, 0);
  assert.equal(env.drawCalls[1]!.pipelineIndex, 1);
  assert.equal(env.drawCalls[2]!.pipelineIndex, 3);
  assert.equal(env.drawCalls[3]!.pipelineIndex, 2);
  assert.equal(env.drawCalls[1]!.dynamicOffset, 256);
  assert.equal(env.drawCalls[3]!.dynamicOffset, 768);

  // Resize recreates depth texture cleanly.
  renderer.resize(1280, 720, 1);
  assert.equal(renderer.width, 1280);
  assert.equal(renderer.height, 720);
  assert.ok(env.destroyedTextures.some((t) => t.format === 'depth24plus'));

  renderer.dispose();
  assert.equal(env.getUnconfiguredCount(), 1);
  assert.ok(env.destroyedBuffers.length > 0);
});

test('WebGPU 3D renderer stops drawing after device.lost and requestWebGPU3DDevice honors abort', async () => {
  const env = createMockWebGPU3DEnvironment();
  let lostInfo: GPUDeviceLostInfo3D | undefined;
  const renderer = createWebGPU3DRenderer(env.canvas, 640, 360, 1, {
    device: env.device,
    format: 'bgra8unorm',
    onDeviceLost(info) {
      lostInfo = info;
    },
  });

  env.triggerLost('destroyed', 'gpu reset');
  await Promise.resolve();
  assert.equal(renderer.lost, true);
  assert.equal(lostInfo?.reason, 'destroyed');

  const world = new World();
  renderer.drawWorld(world);
  assert.equal(env.getSubmits(), 0);
  renderer.dispose();

  // Abort handling on requestWebGPU3DDevice
  const controller = new AbortController();
  controller.abort('user cancelled');
  const mockGpu: GPU3D = {
    async requestAdapter() {
      return null;
    },
    getPreferredCanvasFormat() {
      return 'bgra8unorm';
    },
  };
  await assert.rejects(
    () => requestWebGPU3DDevice({ gpu: mockGpu, signal: controller.signal }),
    /user cancelled/,
  );
});

test('WebGPU 3D renderer syncs depthTexture to swapchain size and skips 0x0 frames cleanly', () => {
  const env = createMockWebGPU3DEnvironment();
  const renderer = createWebGPU3DRenderer(env.canvas, 640, 360, 1, {
    device: env.device,
    format: 'bgra8unorm',
  });
  const world = new World();

  // 外部改变 swapchain 纹理尺寸时，drawWorld 应在 beginRenderPass 前自动重建匹配尺寸的 depthTexture。
  env.setCurrentTextureSize(800, 450);
  renderer.drawWorld(world);
  assert.equal(env.getSubmits(), 1);
  const lastDepthView = env.passDepthViews.at(-1) as { __texW: number; __texH: number };
  assert.equal(lastDepthView.__texW, 800);
  assert.equal(lastDepthView.__texH, 450);
  assert.ok(env.destroyedTextures.some((t) => t.format === 'depth24plus' && t.width === 640));

  // 当 swapchain 为 0x0 时应干净跳过 render pass 和 submit。
  env.setCurrentTextureSize(0, 0);
  renderer.drawWorld(world);
  assert.equal(env.getSubmits(), 1);
  assert.equal(env.getBeginPassCount(), 1);

  renderer.dispose();
});

test('WebGPU 3D renderer evicts stale mesh buffers by TTL and cleans up on device.lost', async () => {
  const env = createMockWebGPU3DEnvironment();
  const renderer = createWebGPU3DRenderer(env.canvas, 640, 360, 1, {
    device: env.device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
  });

  const world = new World();
  world.setResource(ActiveCamera3D, new Camera3D({ x: 0, y: 0, z: 5 }));

  const tempMesh = world.create();
  const tempGeom = createBoxGeometry(1, 1, 1);
  world.set(tempMesh, Transform3D, { x: 0, y: 0, z: 0 });
  world.set(tempMesh, Mesh3D, { geometry: tempGeom });

  // Frame 1: 上传顶点与索引缓冲（+2 buffers）
  const beforeMeshBuffers = env.getCreatedBufferCount();
  renderer.drawWorld(world);
  assert.equal(env.getCreatedBufferCount(), beforeMeshBuffers + 2);
  assert.equal(env.destroyedBuffers.length, 0);

  // 移除网格，推进 3 帧（frame 4 - lastUsed 1 = 3 > TTL 2）后应自动销毁顶点与索引缓冲。
  world.destroy(tempMesh);
  renderer.drawWorld(world);
  renderer.drawWorld(world);
  assert.equal(env.destroyedBuffers.length, 0);
  renderer.drawWorld(world);
  assert.equal(env.destroyedBuffers.length, 2);

  // 绘制带纹理网格后触发 device.lost，应立即释放 depthTexture、meshCache 与 textureCache。
  const fakeImage = { width: 16, height: 16 } as unknown as CanvasImageSource;
  const texMesh = world.create();
  world.set(texMesh, Transform3D, { x: 0, y: 0, z: 0 });
  world.set(texMesh, Mesh3D, {
    geometry: createBoxGeometry(1, 1, 1),
    material: { texture: fakeImage },
  });
  renderer.drawWorld(world);
  const destroyedBuffersBeforeLoss = env.destroyedBuffers.length;
  const destroyedTexturesBeforeLoss = env.destroyedTextures.length;

  env.triggerLost('destroyed', 'lost during frame');
  await Promise.resolve();
  assert.equal(env.destroyedBuffers.length, destroyedBuffersBeforeLoss + 2);
  const lostTextures = env.destroyedTextures.slice(destroyedTexturesBeforeLoss);
  assert.ok(lostTextures.some((t) => t.format === 'depth24plus'));
  assert.ok(lostTextures.some((t) => t.format === 'rgba8unorm' && t.width === 16));

  renderer.dispose();
});

test('WebGPU 3D renderer cleans up partial resources on init/upload errors and closes pass on draw error', async () => {
  // 1. 构造阶段（depthTexture 创建）失败时应清理已分配 GPU 资源且不再触发 onDeviceLost。
  const initEnv = createMockWebGPU3DEnvironment();
  let lostCalledAfterFailedInit = false;
  initEnv.setHooks({
    onCreateTexture(desc) {
      if (desc.format === 'depth24plus') throw new Error('depth alloc failed');
    },
  });
  assert.throws(
    () =>
      createWebGPU3DRenderer(initEnv.canvas, 640, 360, 1, {
        device: initEnv.device,
        format: 'bgra8unorm',
        onDeviceLost() {
          lostCalledAfterFailedInit = true;
        },
      }),
    /depth alloc failed/,
  );
  // frameUniformBuffer + objectUniformBuffer 均应被销毁，whiteTexture 被销毁，context 被 unconfigure。
  assert.equal(initEnv.destroyedBuffers.length, initEnv.getCreatedBufferCount());
  assert.ok(initEnv.destroyedTextures.some((t) => t.format === 'rgba8unorm'));
  assert.equal(initEnv.getUnconfiguredCount(), 1);
  initEnv.triggerLost('destroyed', 'after failed init');
  await Promise.resolve();
  assert.equal(lostCalledAfterFailedInit, false);

  // 2. 网格上传中途抛错时应销毁已分配缓冲且不进入 beginRenderPass；纹理上传抛错时应销毁已分配纹理。
  const uploadEnv = createMockWebGPU3DEnvironment();
  const renderer = createWebGPU3DRenderer(uploadEnv.canvas, 640, 360, 1, {
    device: uploadEnv.device,
    format: 'bgra8unorm',
  });
  const world = new World();
  world.setResource(ActiveCamera3D, new Camera3D({ x: 0, y: 0, z: 5 }));
  const e1 = world.create();
  world.set(e1, Transform3D, { x: 0, y: 0, z: 0 });
  world.set(e1, Mesh3D, { geometry: createBoxGeometry(1, 1, 1) });

  let indexWriteCalls = 0;
  uploadEnv.setHooks({
    onWriteBuffer(_id, usage) {
      // GPU_BUFFER_USAGE.INDEX = 0x10
      if ((usage & 0x10) !== 0 && indexWriteCalls++ === 0) {
        throw new Error('index upload failed');
      }
    },
  });
  assert.throws(() => renderer.drawWorld(world), /index upload failed/);
  assert.equal(uploadEnv.getBeginPassCount(), 0);
  assert.equal(uploadEnv.destroyedBuffers.length, 2);

  // 纹理上传抛错
  const fakeTex = { width: 8, height: 8 } as unknown as CanvasImageSource;
  world.set(e1, Mesh3D, { geometry: createBoxGeometry(1, 1, 1), material: { texture: fakeTex } });
  uploadEnv.setHooks({
    onCopyExternalImageToTexture() {
      throw new Error('texture copy failed');
    },
  });
  assert.throws(() => renderer.drawWorld(world), /texture copy failed/);
  assert.equal(uploadEnv.getBeginPassCount(), 0);
  assert.ok(uploadEnv.destroyedTextures.some((t) => t.width === 8 && t.height === 8));

  // 3. render pass 内绘制抛错时，finally 仍必须调用 pass.end()。
  world.set(e1, Mesh3D, { geometry: createBoxGeometry(1, 1, 1) });
  uploadEnv.setHooks({
    onDrawIndexed() {
      throw new Error('draw exploded');
    },
  });
  assert.throws(() => renderer.drawWorld(world), /draw exploded/);
  assert.equal(uploadEnv.getBeginPassCount(), 1);
  assert.equal(uploadEnv.getPassEndCount(), 1);
  assert.equal(uploadEnv.getSubmits(), 0);

  renderer.dispose();
});

test('WebGPU 3D renderer computes normalized cofactor normalMatrix for extreme tiny scales', () => {
  const env = createMockWebGPU3DEnvironment();
  const renderer = createWebGPU3DRenderer(env.canvas, 640, 360, 1, {
    device: env.device,
    format: 'bgra8unorm',
  });
  const world = new World();
  world.setResource(ActiveCamera3D, new Camera3D({ x: 0, y: 0, z: 5 }));

  const tiny = world.create();
  world.set(tiny, Transform3D, {
    x: 0,
    y: 0,
    z: 0,
    scaleX: 0.0001,
    scaleY: 0.0002,
    scaleZ: 0.0001,
  });
  world.set(tiny, Mesh3D, { geometry: createBoxGeometry(1, 1, 1) });

  renderer.drawWorld(world);
  // objectUniformBuffer 是第 2 个创建的 buffer（id === 2）
  const objWrite = env.writtenBuffers.filter((w) => w.bufferId === 2).at(-1);
  assert.ok(objWrite, 'objectUniformBuffer must be written');
  // normalMatrix 位于 offset 16..31：对角非均匀缩放 (1e-4, 2e-4, 1e-4) 的归一化伴随余子式应为 diag(1, 0.5, 1, 1)
  assert.ok(Math.abs(objWrite.data[16]! - 1) < 1e-4);
  assert.ok(Math.abs(objWrite.data[21]! - 0.5) < 1e-4);
  assert.ok(Math.abs(objWrite.data[26]! - 1) < 1e-4);
  assert.equal(objWrite.data[31], 1);

  renderer.dispose();
});
