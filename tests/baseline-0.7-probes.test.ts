import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Engine, Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { SceneManager } from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import { World, component, resource } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  BLEND_EQUATION_2D,
  blendPremultipliedPixel2D,
  createRenderTarget2D,
  Position2D,
  Shape2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  Collider2D,
  collisionModule,
  detectCollisions,
  queryPoint,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import {
  Sprite2D,
  Transform2D,
  TransformFrameCache,
  createTransformResolver,
  setParent,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/features';
import { detectCollisionContacts, raycast2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/physics';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import { createWebGPURenderer, type WebGPUDeviceLike } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { Tilemap2D, TilemapRenderLayer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/tilemap';
import { createGridBitmapFont, layoutBitmapText, measureText } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/bitmap-text';
import { visitWorldDrawItems } from '../packages/renderer-2d/draw-world.js';
import { defineAssetGroup } from '../packages/app/runtime/assets.js';
import { AssetService } from '../packages/app/runtime/asset-service.js';
import { AudioClipCache } from '../packages/app/runtime/audio-clips.js';
import { ComponentOwner } from '../packages/app/runtime/component-owner.js';
import { adaptGameScene, defineGameScene } from '../packages/app/runtime/game-scene.js';
import { ActionSampler, defineActions } from '../packages/app/runtime/input-actions.js';
import { TweenError, TweenQueue } from '../packages/app/runtime/tweens.js';
import { checkApplicationProject, checkWorkspace } from '../packages/tooling/project-check.mjs';
import { loadProjectConfig } from '../packages/tooling/project-config.mjs';
import { ENGINE_RUNTIME_PACKAGES, jingchuanchu } from '../packages/tooling/vite.mjs';
import { mockWebGL2 } from './fixtures/webgl2.js';

/**
 * 0.6.0 baseline defect probes for RFC 0.7.0 (E1~E9, H1~H12).
 * Each test locks the current 0.6.0 behavior so the suite stays green today.
 * Corresponding W1~W7 slices must replace each probe with a positive regression test.
 */

function createWebGL2Fixture() {
  const staging = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
  };
  const canvas = Object.assign(new EventTarget(), {
    width: 300,
    height: 150,
    ownerDocument: { defaultView: null, createElement: () => staging },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 150 }),
  }) as unknown as HTMLCanvasElement;
  const mock = mockWebGL2(canvas);
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: () => mock.gl,
  });
  return { canvas, ...mock };
}

function fakeHtmlImage() {
  return {
    [Symbol.toStringTag]: 'HTMLImageElement',
    naturalWidth: 16,
    naturalHeight: 16,
  } as unknown as HTMLImageElement;
}

test('resolved E1: WebGL2 parses CSS colors, uploads canvas sources, and provides toWorldPoint', () => {
  const fixture = createWebGL2Fixture();
  const renderer = createWebGL2Renderer(fixture.canvas, 300, 150, 1);
  try {
    assert.equal(typeof renderer.toWorldPoint, 'function');
    assert.deepEqual(renderer.toWorldPoint(10, 20), { x: 10, y: 20 });
    assert.doesNotThrow(() => renderer.clear('red'));

    const world = new World();
    const entity = world.create();
    const canvasSource = {
      [Symbol.toStringTag]: 'HTMLCanvasElement',
      width: 16,
      height: 16,
    } as unknown as CanvasImageSource;
    world.set(entity, Sprite2D, { image: canvasSource, width: 16, height: 16 });
    assert.doesNotThrow(() => renderer.drawWorld(world));
    assert.equal(renderer.drawCalls, 1);
    world.dispose();
  } finally {
    renderer.dispose();
  }
});

test('resolved E2: WebGL2 defaults textureTtlFrames to 180 and retains explicit 0 opt-out', () => {
  const fixture = createWebGL2Fixture();
  const renderer = createWebGL2Renderer(fixture.canvas, 300, 150, 1);
  try {
    const world = new World();
    const entity = world.create();
    world.set(entity, Sprite2D, { image: fakeHtmlImage(), width: 16, height: 16 });
    renderer.drawWorld(world);
    assert.equal(fixture.deletedTextures.length, 0);

    world.destroy(entity);
    for (let i = 0; i < 180; i++) renderer.drawWorld(world);
    assert.equal(fixture.deletedTextures.length, 0);
    renderer.drawWorld(world);
    assert.equal(fixture.deletedTextures.length, 1);
    world.dispose();
  } finally {
    renderer.dispose();
  }

  const strictFixture = createWebGL2Fixture();
  const strictRenderer = createWebGL2Renderer(strictFixture.canvas, 300, 150, 1, {
    textureTtlFrames: 0,
  });
  try {
    const world = new World();
    const entity = world.create();
    world.set(entity, Sprite2D, { image: fakeHtmlImage(), width: 16, height: 16 });
    strictRenderer.drawWorld(world);
    world.destroy(entity);
    strictRenderer.drawWorld(world);
    assert.equal(strictFixture.deletedTextures.length, 1);
    world.dispose();
  } finally {
    strictRenderer.dispose();
  }
});

test('resolved E3: setParent detaches orphans on parent destroy and resolver supports orphanPolicy', () => {
  const world = new World();
  const parent = world.create();
  const child = world.create();
  setParent(world, child, parent);
  world.require(child, Transform2D).x = 10;
  world.require(child, Transform2D).y = 20;

  world.destroy(parent);
  assert.equal(world.require(child, Transform2D).parent, undefined);
  const resolved = createTransformResolver(world)(child);
  assert.equal(resolved[4], 10);
  assert.equal(resolved[5], 20);

  // Direct legacy write keeps strict default throw while orphanPolicy:'detach' stays non-throwing.
  const rawParent = world.create();
  const rawChild = world.create();
  world.set(rawChild, Transform2D, { x: 5, y: 6, parent: rawParent });
  world.destroy(rawParent);
  assert.throws(() => createTransformResolver(world)(rawChild), /Stale transform parent/);
  const detached = createTransformResolver(world, { orphanPolicy: 'detach' })(rawChild);
  assert.equal(detached[4], 5);
  assert.equal(detached[5], 6);
  world.dispose();
});

test('resolved E5: rotated 64x8 rect uses exact OBB SAT so empty corner misses and oblique ray hits true face', () => {
  const world = new World();
  const entity = world.create();
  world.set(entity, Transform2D, { x: 0, y: 0, rotation: Math.PI / 4 });
  world.set(entity, Collider2D, { kind: 'rect', width: 64, height: 8, offsetX: -32, offsetY: -4 });

  // World point (15, -15) is outside the 4-unit half-thickness rotated bar.
  assert.deepEqual(queryPoint(world, 15, -15), []);
  // Ray passing exclusively through the empty corner misses completely.
  assert.deepEqual(raycast2D(world, { x: 0, y: -15 }, { x: 1, y: 0 }, 100), []);
  // Ray crossing the rotated bar hits the real slanted edge instead of an inflated AABB wall.
  const hits = raycast2D(world, { x: -40, y: -15 }, { x: 1, y: 0 }, 100);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.entity, entity);
  assert.ok(Math.abs(hits[0]!.distance - (25 - 4 * Math.SQRT2)) < 1e-6);
  assert.ok(Math.abs(hits[0]!.normalX - -Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(hits[0]!.normalY - Math.SQRT1_2) < 1e-6);
  world.dispose();
});

test('resolved E6: default viewport culling clips offscreen entities without camera, and native chunk tilemap + bitmap text avoid per-tile entities', () => {
  const world = new World();
  const offscreen = world.create();
  world.set(offscreen, Position2D, { x: 5000, y: 5000 });
  world.set(offscreen, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#ff0000', layer: 0 });
  const visible = world.create();
  world.set(visible, Position2D, { x: 20, y: 20 });
  world.set(visible, Shape2D, { kind: 'rect', width: 10, height: 10, color: '#00ff00', layer: 0 });

  const visited: unknown[] = [];
  visitWorldDrawItems(world, new TransformFrameCache(), undefined, (item) => visited.push(item), {
    width: 100,
    height: 100,
  });
  assert.equal(visited.length, 1);
  world.dispose();

  // 64x48 map splits into 4x3 = 12 chunks with zero ECS entities.
  const data = new Uint16Array(64 * 48).fill(1);
  const map = new Tilemap2D({
    width: 64,
    height: 48,
    tileWidth: 16,
    tileHeight: 16,
    tileset: { image: fakeHtmlImage(), tileWidth: 16, tileHeight: 16, columns: 4 },
    layers: [{ name: 'ground', data, layer: 0 }],
  });
  const layer = new TilemapRenderLayer(map, { layerIndex: 0 });
  assert.equal(layer.chunkCount, 12);

  // BitmapText shares one layout kernel between measureText and native glyph layout with advances/fallbackChar.
  const font = createGridBitmapFont(fakeHtmlImage(), 'AB?', 8, 8, {
    columns: 3,
    advances: { A: 6, B: 10, '?': 7 },
    fallbackChar: '?',
  });
  const measured = measureText(font, 'AZB');
  const laid = layoutBitmapText(font, 'AZB');
  assert.equal(measured.width, laid.width);
  assert.equal(laid.width, 6 + 7 + 10);
});

test('baseline E7a (legacy compat): collisionModule onExit delivers destroyed entity handle on the next tick', () => {
  const engine = new Engine({ tickRate: 60 });
  const exited: Array<{ aliveA: boolean; aliveB: boolean }> = [];
  engine.install([
    collisionModule({
      onExit: (pair) => {
        exited.push({
          aliveA: engine.world.isAlive(pair.a),
          aliveB: engine.world.isAlive(pair.b),
        });
      },
    }),
  ]);
  const a = engine.world.create();
  const b = engine.world.create();
  engine.world.set(a, Position2D, { x: 0, y: 0 });
  engine.world.set(a, Collider2D, { kind: 'rect', width: 20, height: 20 });
  engine.world.set(b, Position2D, { x: 5, y: 5 });
  engine.world.set(b, Collider2D, { kind: 'rect', width: 20, height: 20 });

  engine.start();
  engine.advance(1 / 60);
  engine.world.destroy(b);
  engine.advance(1 / 60);
  assert.deepEqual(exited, [{ aliveA: true, aliveB: false }]);
  engine.dispose();
});

test('resolved E7a: collisionModule onExitEvent reports aliveA, aliveB, and entity-destroyed reason', () => {
  const engine = new Engine({ tickRate: 60 });
  const exited: Array<{ aliveA: boolean; aliveB: boolean; reason: string }> = [];
  engine.install([
    collisionModule({
      onExitEvent: (event) => {
        exited.push({ aliveA: event.aliveA, aliveB: event.aliveB, reason: event.reason });
      },
    }),
  ]);
  const a = engine.world.create();
  const b = engine.world.create();
  engine.world.set(a, Position2D, { x: 0, y: 0 });
  engine.world.set(a, Collider2D, { kind: 'rect', width: 20, height: 20 });
  engine.world.set(b, Position2D, { x: 5, y: 5 });
  engine.world.set(b, Collider2D, { kind: 'rect', width: 20, height: 20 });

  engine.start();
  engine.advance(1 / 60);
  engine.world.destroy(b);
  engine.advance(1 / 60);
  assert.deepEqual(exited, [{ aliveA: true, aliveB: false, reason: 'entity-destroyed' }]);
  engine.dispose();
});

test('baseline E7b (legacy compat): throwing before bulkQuery.return() leaves World permanently locked', () => {
  const world = new World();
  const Tag = component<number>('Tag');
  const entity = world.create();
  world.set(entity, Tag, 1);

  assert.throws(() => {
    const iterator = world.bulkQuery(Tag);
    iterator.next();
    throw new Error('boom');
  }, /boom/);

  assert.throws(() => world.set(entity, Tag, 2), /Cannot modify components during bulkQuery/);
  assert.throws(() => world.destroy(entity), /Cannot destroy entities during bulkQuery/);
});

test('resolved E7b: withBulkQuery unlocks World automatically when callback throws', () => {
  const world = new World();
  const Tag = component<number>('Tag');
  const entity = world.create();
  world.set(entity, Tag, 1);

  assert.throws(() => {
    world.withBulkQuery([Tag], () => {
      throw new Error('boom');
    });
  }, /boom/);

  world.set(entity, Tag, 2);
  assert.equal(world.get(entity, Tag), 2);
  assert.equal(world.destroy(entity), true);
  world.dispose();
});

test('resolved E8: TweenQueue advances elapsed per task and cancels target-bound tweens on destroy', () => {
  const world = new World();
  const queue = new TweenQueue('probe', { world });
  let firstCalls = 0;
  let secondCalls = 0;
  let secondValue = -1;

  queue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate: () => {
      firstCalls++;
      throw new Error('tween failed');
    },
  });
  queue.tween({
    from: 0,
    to: 100,
    duration: 1,
    onUpdate: (value) => {
      secondCalls++;
      secondValue = value;
    },
  });

  const dispatch = queue.capture(0.4, () => true);
  assert.throws(() => dispatch(), /tween failed/);
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 0);

  // Subsequent 0.1s step produces 10 instead of 50 because elapsed was not mutated ahead of time.
  queue.capture(0.1, () => true)();
  assert.equal(secondCalls, 1);
  assert.ok(Math.abs(secondValue - 10) < 1e-9, `expected 10, got ${secondValue}`);

  const entity = world.create();
  let boundCalls = 0;
  const bound = queue.tween({
    target: entity,
    from: 0,
    to: 10,
    duration: 1,
    onUpdate: () => {
      boundCalls++;
    },
  });
  world.destroy(entity);
  assert.equal(bound.status, 'cancelled');
  queue.capture(0.1, () => true)();
  assert.equal(boundCalls, 0);
  world.dispose();
});

test('resolved E9: SceneContext.install isolates dual-protocol modules across scenes while Engine.install stays unique', async () => {
  const engine = new Engine();
  const manager = new SceneManager(engine);
  const sharedModule = { id: 'shared-mod', setup() {} };
  const collision = collisionModule();

  await manager.switchTo({
    id: 'scene-a',
    setup(context) {
      context.install([collision]);
      engine.install([sharedModule]);
    },
  });
  assert.deepEqual(
    engine.getSystems().map((system) => system.id),
    ['scene:1:1:scene-a:collision-2d:detect'],
  );

  // Switch runs scene-b setup before retiring scene-a, yet per-scene install succeeds cleanly.
  await manager.switchTo({
    id: 'scene-b',
    setup(context) {
      context.install([collision]);
    },
  });
  assert.deepEqual(
    engine.getSystems().map((system) => system.id),
    ['scene:1:2:scene-b:collision-2d:detect'],
  );

  await assert.rejects(
    manager.switchTo({
      id: 'scene-c',
      setup() {
        engine.install([sharedModule]);
      },
    }),
    /Module already installed: shared-mod/,
  );
  engine.dispose();
});

test('resolved H1: Scene transition guard blocks shared World resource mutation and preserves previous scene', async () => {
  const engine = new Engine();
  const manager = new SceneManager(engine);
  const Shared = resource<string>('Shared');
  engine.world.setResource(Shared, 'old-value');

  await manager.switchTo({ id: 'first', setup() {} });
  await assert.rejects(
    manager.switchTo({
      id: 'broken',
      setup() {
        engine.world.setResource(Shared, 'polluted-value');
        throw new Error('setup failed');
      },
    }),
    /Cannot mutate shared World resource during scene transition: Shared/,
  );

  assert.equal(manager.id, 'first');
  assert.equal(engine.transitioning, false);
  assert.equal(engine.world.getResource(Shared), 'old-value');
  engine.dispose();
});

test('resolved H2: two SceneManagers on one Engine isolate system IDs by managerId', async () => {
  const engine = new Engine();
  const first = new SceneManager(engine);
  const second = new SceneManager(engine);
  assert.notEqual(first.managerId, second.managerId);

  await first.switchTo({
    id: 'same',
    setup(context) {
      context.addSystem({ id: 'tick', update() {} });
    },
  });
  await second.switchTo({
    id: 'same',
    setup(context) {
      context.addSystem({ id: 'tick', update() {} });
    },
  });

  assert.deepEqual(
    engine.getSystems().map((system) => system.id),
    [`scene:${first.managerId}:1:same:tick`, `scene:${second.managerId}:1:same:tick`],
  );
  engine.dispose();
});

test('resolved H3: GameScene isolates tween failures by default without stopping Engine and supports strict opt-in', async () => {
  const engine = new Engine({ tickRate: 60 });
  const manager = new SceneManager(engine);
  const errors: unknown[] = [];
  let siblingCalls = 0;
  const definition = defineGameScene({
    id: 'tween-isolate',
    onTaskError(error) {
      errors.push(error);
    },
    setup(context) {
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        onUpdate() {
          throw new Error('visual glitch');
        },
      });
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        onUpdate() {
          siblingCalls++;
        },
      });
    },
  });
  const stubAccess = () => ({
    assets: {
      load: () => {
        throw new Error('unused');
      },
      loadKey: () => {
        throw new Error('unused');
      },
    },
    useStore: () => {
      throw new Error('unused');
    },
    useTheme: () => {
      throw new Error('unused');
    },
    readActions: () => new ActionSampler(defineActions({})).read(),
  });

  await manager.switchTo(adaptGameScene(definition, {}, stubAccess));
  engine.start();
  assert.doesNotThrow(() => engine.advance(1 / 60));
  assert.equal(engine.status, 'running');
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof TweenError);
  assert.equal(siblingCalls, 1);
  engine.dispose();

  // Explicit strict mode retains throwing SystemError and stopping Engine.
  const strictEngine = new Engine({ tickRate: 60 });
  const strictManager = new SceneManager(strictEngine);
  const strictDef = defineGameScene({
    id: 'tween-strict',
    taskErrorPolicy: 'strict',
    setup(context) {
      context.clock.tween({
        from: 0,
        to: 1,
        duration: 0.1,
        onUpdate() {
          throw new Error('strict glitch');
        },
      });
    },
  });
  await strictManager.switchTo(adaptGameScene(strictDef, {}, stubAccess));
  strictEngine.start();
  assert.throws(
    () => strictEngine.advance(1 / 60),
    /System failed: scene:1:1:tween-strict:\$game-clock/,
  );
  assert.equal(strictEngine.status, 'stopped');
  strictEngine.dispose();
});

test('resolved H4: Workspace v3 flags duplicate physical engine copies and Vite plugin injects engine dedupe', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jcc-h4-'));
  try {
    await mkdir(join(root, 'node_modules/@xiaobaibaifqy/jingchuanchu-ecs'), { recursive: true });
    await mkdir(join(root, 'apps/game-a/src/app'), { recursive: true });
    await mkdir(join(root, 'apps/game-a/node_modules/@xiaobaibaifqy/jingchuanchu-ecs'), {
      recursive: true,
    });
    await writeFile(
      join(root, 'jingchuanchu.json'),
      JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: ['apps/game-a'], shared: {} },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'ws-root',
        dependencies: { '@xiaobaibaifqy/jingchuanchu-ecs': '0.6.0' },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json'),
      JSON.stringify({ name: '@xiaobaibaifqy/jingchuanchu-ecs', version: '0.6.0' }),
      'utf8',
    );
    await writeFile(
      join(root, 'apps/game-a/jingchuanchu.json'),
      JSON.stringify({
        schemaVersion: 3,
        profile: 'application',
        preset: 'singleplayer',
        style: 'css',
        workspace: { member: true, root: '../..' },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'apps/game-a/package.json'),
      JSON.stringify({
        name: 'game-a',
        dependencies: { '@xiaobaibaifqy/jingchuanchu-ecs': '0.6.0' },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'apps/game-a/node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json'),
      JSON.stringify({ name: '@xiaobaibaifqy/jingchuanchu-ecs', version: '0.6.0' }),
      'utf8',
    );

    const config = await loadProjectConfig(root);
    const diagnostics = await checkWorkspace(config as Parameters<typeof checkWorkspace>[0]);
    assert.ok(
      diagnostics.some(
        (d) =>
          d.includes('duplicate-engine-package') &&
          d.includes('@xiaobaibaifqy/jingchuanchu-ecs'),
      ),
      `Expected duplicate-engine-package diagnostic, got: ${diagnostics.join('\n')}`,
    );

    const plugin = jingchuanchu();
    const viteConfig: { resolve?: { dedupe?: string[] } } = {};
    const configHook = typeof plugin.config === 'function' ? plugin.config : plugin.config?.handler;
    configHook?.call({} as never, viteConfig as never, { command: 'build', mode: 'production' });
    for (const pkg of ENGINE_RUNTIME_PACKAGES) {
      assert.ok(viteConfig.resolve?.dedupe?.includes(pkg), `Missing dedupe entry for ${pkg}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolved H5: WebGPU renderFrame uses loadOp load for subsequent passes and advances texture TTL once per logical frame', () => {
  const loadOps: string[] = [];
  const destroyedTextures: unknown[] = [];
  let submits = 0;
  let texId = 0;
  const device: WebGPUDeviceLike = {
    lost: new Promise(() => {}),
    queue: {
      writeBuffer() {},
      writeTexture() {},
      copyExternalImageToTexture() {},
      submit() {
        submits++;
      },
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (descriptor) => ({ size: descriptor.size, destroy() {} }),
    createSampler: () => ({}),
    createTexture: (descriptor) => {
      const tex = {
        id: ++texId,
        width: descriptor.size.width,
        height: descriptor.size.height,
        createView: () => ({ id: texId }),
        destroy() {
          destroyedTextures.push(tex);
        },
      };
      return tex;
    },
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass(descriptor) {
        loadOps.push(descriptor.colorAttachments[0]!.loadOp);
        return {
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer() {},
          draw() {},
          end() {},
        };
      },
      finish: () => ({}),
    }),
    destroy() {},
  };
  const canvas = Object.assign(new EventTarget(), {
    width: 100,
    height: 50,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 50 }),
    getContext: () => ({
      configure() {},
      getCurrentTexture: () => ({ createView: () => ({ screen: true }) }),
    }),
  }) as unknown as HTMLCanvasElement;

  const renderer = createWebGPURenderer(canvas, 100, 50, 1, {
    device,
    format: 'bgra8unorm',
    textureTtlFrames: 2,
  });
  const spriteImg = fakeHtmlImage();
  const lightTarget = createRenderTarget2D({ scale: 0.5, label: 'light' });
  try {
    // Logical frame 1: upload sprite texture + multi-pass with loadOp 'clear' then 'load' + half-res composite.
    renderer.renderFrame((frame) => {
      frame.pass({ clear: '#102030' }, (list) => {
        list.sprite(spriteImg, { x: 0, y: 0, width: 16, height: 16 });
      });
      frame.pass({ clear: false }, (list) => {
        list.rect({ x: 10, y: 10, width: 8, height: 8, color: '#ffffff' });
      });
      frame.pass({ target: lightTarget, clear: '#222222' }, (list) => {
        list.circle({ x: 20, y: 20, radius: 10, color: '#ffffff' });
      });
      frame.composite({ source: lightTarget, mode: 'darkness' });
    });
    assert.equal(submits, 1);
    assert.deepEqual(loadOps.slice(0, 2), ['clear', 'load']);

    // Two subsequent logical frames with 4 passes each must NOT accelerate TTL=2 eviction of spriteImg.
    for (let f = 0; f < 2; f++) {
      renderer.renderFrame((frame) => {
        for (let p = 0; p < 4; p++) {
          frame.pass({ clear: p === 0 ? '#000000' : false }, (list) => {
            list.rect({ x: p, y: 0, width: 4, height: 4, color: '#ffffff' });
          });
        }
      });
    }
    assert.equal(destroyedTextures.length, 0);

    // Logical frame 4 exceeds TTL=2 and evicts the unused sprite texture exactly once.
    renderer.renderFrame((frame) => {
      frame.pass({ clear: '#000000' }, () => {});
    });
    assert.equal(destroyedTextures.length, 1);
  } finally {
    lightTarget.dispose();
    renderer.dispose();
  }
});

test('resolved H6: unified premultiplied additive blend preserves destination alpha across protocol and backends', () => {
  assert.deepEqual(BLEND_EQUATION_2D.additive.color, {
    srcFactor: 'one',
    dstFactor: 'one',
    operation: 'add',
  });
  assert.deepEqual(BLEND_EQUATION_2D.additive.alpha, {
    srcFactor: 'zero',
    dstFactor: 'one',
    operation: 'add',
  });
  // Premultiplied additive over a translucent destination (dstA = 0.5) adds RGB without inflating dstA.
  const blended = blendPremultipliedPixel2D([0.3, 0.2, 0.1, 0.8], [0.2, 0.4, 0.0, 0.5], 'additive');
  assert.ok(Math.abs(blended[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(blended[1] - 0.6) < 1e-6);
  assert.ok(Math.abs(blended[2] - 0.1) < 1e-6);
  assert.ok(Math.abs(blended[3] - 0.5) < 1e-6);
});

test('resolved H7: unified narrow-phase ContactMode aligns detectCollisions and detectCollisionContacts', () => {
  const world = new World();
  const a = world.create();
  const b = world.create();
  world.set(a, Position2D, { x: 0, y: 0 });
  world.set(a, Collider2D, { kind: 'rect', width: 10, height: 10 });
  world.set(b, Position2D, { x: 10, y: 0 });
  world.set(b, Collider2D, { kind: 'rect', width: 10, height: 10 });

  // Explicit touching mode yields identical pair and contact results.
  assert.equal(detectCollisions(world, { contactMode: 'touching' }).length, 1);
  const touching = detectCollisionContacts(world, { contactMode: 'touching' });
  assert.equal(touching.length, 1);
  assert.equal(touching[0]!.penetration, 0);

  // Explicit penetrating mode yields identical 0 results for both APIs.
  assert.equal(detectCollisions(world, { contactMode: 'penetrating' }).length, 0);
  assert.equal(detectCollisionContacts(world, { contactMode: 'penetrating' }).length, 0);
  world.dispose();
});

test('resolved H8: populated TransformFrameCache detects destroyed parent without cache.clear()', () => {
  const world = new World();
  const cache = new TransformFrameCache();
  const parent = world.create();
  const child = world.create();
  world.set(child, Transform2D, { x: 5, y: 5, parent });

  const resolve = createTransformResolver(world, cache);
  resolve(child);
  world.destroy(parent);

  // Populated cache immediately surfaces stale parent without requiring cache.clear().
  assert.throws(() => createTransformResolver(world, cache)(child), /Stale transform parent/);
  const detached = createTransformResolver(world, { cache, orphanPolicy: 'detach' })(child);
  assert.equal(detached[4], 5);
  assert.equal(detached[5], 5);
  assert.throws(() => createTransformResolver(world, cache)(child), /Stale transform parent/);
  world.dispose();
});

test('resolved H9: AssetService releases succeeded entries by default on partial failure while retainOnFailure stays opt-in', async () => {
  const group = defineAssetGroup({
    name: 'partial',
    entries: {
      ok: { kind: 'json', url: '/ok.json', parse: (raw) => raw },
      bad: { kind: 'json', url: '/bad.json', parse: (raw) => raw },
    },
  });
  let released = 0;
  const service = new AssetService(
    {
      transport: () => ({
        async load(entry) {
          if (entry.url === '/bad.json') throw new Error('network error');
          return { ok: true };
        },
        release() {
          released++;
        },
      }),
    },
    () => {},
  );
  const owner = new ComponentOwner();
  await assert.rejects(service.forOwner(owner).load(group), /network error/);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(released, 1);

  await assert.rejects(
    service.forOwner(owner).load(group, { retainOnFailure: true }),
    /network error/,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(released, 1);

  owner.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(released, 2);
  service.dispose();
});

test('resolved H10: AssetContext exposes loadKey and AudioClipCache loads only the requested key', async () => {
  const group = defineAssetGroup({
    name: 'sfx',
    entries: {
      hit: { kind: 'audio', url: '/hit.wav' },
      jump: { kind: 'audio', url: '/jump.wav' },
    },
  });
  const loadedUrls: string[] = [];
  const owner = new ComponentOwner();
  const service = new AssetService(
    {
      transport: () => ({
        async load(entry) {
          loadedUrls.push(entry.url);
          return new ArrayBuffer(4);
        },
      }),
    },
    () => {},
  );
  const realAssets = service.forOwner(owner);
  assert.equal(typeof realAssets.loadKey, 'function');

  let wholeGroupLoads = 0;
  let singleKeyLoads = 0;
  const scope = new Scope();
  const cache = new AudioClipCache(
    {
      async unlock() {
        return 'ready' as const;
      },
      async decode() {
        return { tag: 'decoded' };
      },
      start() {
        throw new Error('unused');
      },
      release() {},
      close() {},
    },
    scope,
  );
  const lease = await cache.load(
    {
      load(target, options) {
        wholeGroupLoads++;
        return realAssets.load(target, options);
      },
      loadKey(target, key, options) {
        singleKeyLoads++;
        return realAssets.loadKey(target, key, options);
      },
    },
    group,
    'hit',
    owner.cancellation,
  );
  assert.equal(wholeGroupLoads, 0);
  assert.equal(singleKeyLoads, 1);
  assert.deepEqual(loadedUrls, ['/hit.wav']);
  lease.release();
  scope.dispose();
  owner.dispose();
  service.dispose();
});

test('resolved H11: same-tick ActionSampler read/sample/snapshot share one immutable snapshot', () => {
  const sampler = new ActionSampler(
    defineActions({
      jump: { kind: 'button', keys: ['Space'] },
    }),
  );
  sampler.setKey('Space', true);
  const first = sampler.read(1);
  const second = sampler.sample(1);
  const third = sampler.snapshot();
  assert.equal(first, second);
  assert.equal(second, third);
  assert.equal(first.buttons.jump.pressed, true);
  assert.equal(second.buttons.jump.pressed, true);
  assert.equal(third.buttons.jump.pressed, true);

  const next = sampler.read(2);
  assert.equal(next.buttons.jump.pressed, false);
  assert.equal(next.buttons.jump.down, true);
});

test('resolved H12: checkApplicationProject flags globalThis.AudioContext and browser/audio in src/game', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jcc-h12-'));
  try {
    await mkdir(join(root, 'src/game'), { recursive: true });
    await writeFile(
      join(root, 'src/game/sound.ts'),
      'export const createCtx = () => new globalThis.AudioContext();\n',
      'utf8',
    );
    const diagnostics = await checkApplicationProject({
      profile: 'application',
      root,
      paths: {
        app: 'src/app',
        pages: 'src/pages',
        game: 'src/game',
        components: 'src/components',
        themes: 'src/themes',
        account: 'src/account',
      },
    } as Parameters<typeof checkApplicationProject>[0]);
    assert.ok(
      diagnostics.some(
        (d) => d.includes('src/game/sound.ts:1') && d.includes('[game-audio]') && d.includes('defineAudioSource'),
      ),
      `Expected game-audio diagnostic, got: ${diagnostics.join('\n')}`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
