import assert from 'node:assert/strict';
import test from 'node:test';
import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Camera2D,
  Canvas2D,
  Position2D,
  Shape2D,
  Sprite2D,
  Transform2D,
  TransformFrameCache,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  Collider2D,
  queryCircle,
  queryPoint,
  queryRect,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import { createWebGL2Renderer } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgl2';
import { visitWorldDrawItems } from '../packages/renderer-2d/draw-world.js';
import { ActionSampler, defineActions } from '../packages/app/runtime/input-actions.js';
import { createGameClock } from '../packages/app/runtime/game-clock.js';
import { mockWebGL2 } from './fixtures/webgl2.js';

test('visitWorldDrawItems culls off-screen entities when camera and viewport are supplied', () => {
  const world = new World();
  const cache = new TransformFrameCache();
  try {
    const inside = world.create();
    world.set(inside, Transform2D, { x: 50, y: 40 });
    world.set(inside, Shape2D, { kind: 'rect', width: 20, height: 20, color: '#ffffff', layer: 0 });

    const offRight = world.create();
    world.set(offRight, Transform2D, { x: 400, y: 40 });
    world.set(offRight, Shape2D, { kind: 'rect', width: 20, height: 20, color: '#ffffff', layer: 0 });

    const offLeft = world.create();
    world.set(offLeft, Transform2D, { x: -100, y: 40 });
    world.set(offLeft, Shape2D, { kind: 'circle', width: 20, height: 20, color: '#ffffff', layer: 0 });

    const drawn: number[] = [];
    visitWorldDrawItems(
      world,
      cache,
      new Camera2D(0, 0, 1),
      (item) => drawn.push(item.entity.index),
      { width: 200, height: 100 },
    );
    assert.deepEqual(drawn, [inside.index]);
  } finally {
    world.dispose();
  }
});

test('WebGL 2 applies Sprite2D.tint and splits batches on additive blendMode', () => {
  const canvas = Object.assign(new EventTarget(), {
    width: 300,
    height: 150,
    ownerDocument: { defaultView: null, createElement: () => ({ width: 0, height: 0 }) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 150 }),
  }) as unknown as HTMLCanvasElement;
  const mock = mockWebGL2(canvas);
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: () => mock.gl,
  });

  const renderer = createWebGL2Renderer(canvas, 200, 100, 1);
  const world = new World();
  try {
    const img = {
      [Symbol.toStringTag]: 'HTMLImageElement',
      naturalWidth: 16,
      naturalHeight: 16,
    } as unknown as HTMLImageElement;

    const normalSprite = world.create();
    world.set(normalSprite, Transform2D, { x: 10, y: 10 });
    world.set(normalSprite, Sprite2D, {
      image: img,
      width: 16,
      height: 16,
      tint: '#ff0000',
      opacity: 0.5,
      layer: 1,
    });

    const glowSprite = world.create();
    world.set(glowSprite, Transform2D, { x: 40, y: 10 });
    world.set(glowSprite, Sprite2D, {
      image: img,
      width: 16,
      height: 16,
      tint: '#00ff00',
      blendMode: 'additive',
      layer: 1,
    });

    renderer.drawWorld(world);
    assert.equal(renderer.drawCalls, 2);
    // First submission vertex 0 tint RGBA (indices 4..7): red (1, 0, 0, 0.5)
    assert.deepEqual(mock.submissions[0]!.vertices.slice(4, 8), [1, 0, 0, 0.5]);
    // Second submission vertex 0 tint RGBA (indices 4..7): green (0, 1, 0, 1)
    assert.deepEqual(mock.submissions[1]!.vertices.slice(4, 8), [0, 1, 0, 1]);
  } finally {
    world.dispose();
    renderer.dispose();
  }
});

test('2D spatial queries (queryPoint, queryCircle, queryRect) respect geometry and masks', () => {
  const world = new World();
  try {
    const enemy = world.create();
    world.set(enemy, Position2D, { x: 100, y: 100 });
    world.set(enemy, Collider2D, { kind: 'circle', radius: 15, group: 1 });

    const loot = world.create();
    world.set(loot, Position2D, { x: 130, y: 90 });
    world.set(loot, Collider2D, { kind: 'rect', width: 20, height: 20, group: 2 });

    const far = world.create();
    world.set(far, Position2D, { x: 500, y: 500 });
    world.set(far, Collider2D, { kind: 'circle', radius: 10, group: 1 });

    assert.deepEqual(queryPoint(world, 105, 105), [enemy]);
    assert.deepEqual(queryPoint(world, 140, 100, { mask: 2 }), [loot]);
    assert.deepEqual(queryPoint(world, 140, 100, { mask: 1 }), []);

    assert.deepEqual(queryCircle(world, 115, 100, 20), [enemy, loot]);
    assert.deepEqual(queryCircle(world, 115, 100, 20, { mask: 1 }), [enemy]);

    assert.deepEqual(queryRect(world, 80, 80, 80, 40), [enemy, loot]);
    assert.deepEqual(queryRect(world, 495, 495, 20, 20), [far]);
  } finally {
    world.dispose();
  }
});

test('ActionSampler supports secondary pointer buttons and hover coordinates', () => {
  const def = defineActions({
    open: { kind: 'button', pointer: 'primary' },
    flag: { kind: 'button', pointer: 'secondary', preventDefault: true },
  });
  const sampler = new ActionSampler(def);
  try {
    sampler.setHover({ x: 42, y: 84, inside: true });
    let snap = sampler.read();
    assert.deepEqual(snap.pointer.point, { x: 42, y: 84, inside: true });
    assert.equal(snap.pointer.down, false);
    assert.equal(snap.buttons.open.down, false);
    assert.equal(snap.buttons.flag.down, false);

    sampler.setSecondaryPointer({ x: 42, y: 84, inside: true }, true);
    snap = sampler.read();
    assert.equal(snap.buttons.flag.down, true);
    assert.equal(snap.buttons.flag.pressed, true);
    assert.equal(snap.buttons.open.down, false);

    sampler.setSecondaryPointer({ x: 42, y: 84, inside: true }, false);
    snap = sampler.read();
    assert.equal(snap.buttons.flag.down, false);
    assert.equal(snap.buttons.flag.released, true);
  } finally {
    sampler.dispose();
  }
});

test('GameClock.timeScale supports hitstop (0), slow-motion (0.5), and fast-forward (2)', () => {
  const scope = new Scope();
  const clock = createGameClock({ scope });
  try {
    let hits = 0;
    clock.after(1, () => {
      hits++;
    });

    // Hitstop: timeScale = 0 freezes timers completely
    clock.setTimeScale(0);
    assert.equal(clock.timeScale, 0);
    clock.advance(5);
    assert.equal(hits, 0);

    // Slow-motion: 0.5x -> 1s raw delta advances 0.5s game time
    clock.setTimeScale(0.5);
    clock.advance(1);
    assert.equal(hits, 0);

    // Fast-forward: 2x -> 0.25s raw delta advances remaining 0.5s -> triggers timer
    clock.setTimeScale(2);
    clock.advance(0.25);
    assert.equal(hits, 1);

    assert.throws(() => clock.setTimeScale(-1), /finite and nonnegative/);
  } finally {
    scope.dispose();
  }
});

test('Canvas2D applies Sprite2D.tint RGB multiply, alpha channel, atlas framing, and isolates adjacent sprites', () => {
  interface DrawRecord {
    source: unknown;
    args: unknown[];
    globalAlpha: number;
    globalCompositeOperation: string;
  }
  interface ScratchOp {
    op: string;
    composite: string;
    fillStyle?: string;
    args: unknown[];
  }

  const createMockCtx = (drawLog?: DrawRecord[], opLog?: ScratchOp[]) => {
    const state = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000000',
    };
    return {
      get globalAlpha() {
        return state.globalAlpha;
      },
      set globalAlpha(v: number) {
        state.globalAlpha = v;
      },
      get globalCompositeOperation() {
        return state.globalCompositeOperation;
      },
      set globalCompositeOperation(v: string) {
        state.globalCompositeOperation = v;
      },
      get fillStyle() {
        return state.fillStyle;
      },
      set fillStyle(v: string) {
        state.fillStyle = v;
      },
      setTransform() {},
      save() {},
      restore() {},
      transform() {},
      scale() {},
      clearRect(...args: unknown[]) {
        opLog?.push({ op: 'clearRect', composite: state.globalCompositeOperation, args });
      },
      fillRect(...args: unknown[]) {
        opLog?.push({
          op: 'fillRect',
          composite: state.globalCompositeOperation,
          fillStyle: state.fillStyle,
          args,
        });
      },
      drawImage(source: unknown, ...args: unknown[]) {
        drawLog?.push({
          source,
          args,
          globalAlpha: state.globalAlpha,
          globalCompositeOperation: state.globalCompositeOperation,
        });
        opLog?.push({
          op: 'drawImage',
          composite: state.globalCompositeOperation,
          args: [source, ...args],
        });
      },
    } as unknown as CanvasRenderingContext2D;
  };

  // 1. With offscreen scratch canvas support: RGB multiply + destination-in + atlas cropping + adjacent untinted sprite
  const mainDraws: DrawRecord[] = [];
  const scratchOps: ScratchOp[] = [];
  const mainCtx = createMockCtx(mainDraws);
  const scratchCtx = createMockCtx(undefined, scratchOps);
  const scratchCanvas = {
    width: 0,
    height: 0,
    getContext: (kind: string) => (kind === '2d' ? scratchCtx : null),
  } as unknown as HTMLCanvasElement;
  const mainCanvas = {
    width: 200,
    height: 100,
    ownerDocument: {
      createElement: (tag: string) => (tag === 'canvas' ? scratchCanvas : null),
    },
    getContext: (kind: string) => (kind === '2d' ? mainCtx : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
  } as unknown as HTMLCanvasElement;

  const renderer = new Canvas2D(mainCanvas, 200, 100, 1);
  const world = new World();
  const atlas = { naturalWidth: 64, naturalHeight: 64 } as unknown as HTMLImageElement;
  try {
    const tinted = world.create();
    world.set(tinted, Transform2D, { x: 10, y: 20 });
    world.set(tinted, Sprite2D, {
      image: atlas,
      width: 32,
      height: 16,
      frame: { x: 8, y: 12, width: 16, height: 8 },
      tint: 'rgba(255, 0, 0, 0.5)',
      opacity: 0.5,
      blendMode: 'additive',
      layer: 0,
    });

    const invisible = world.create();
    world.set(invisible, Transform2D, { x: 40, y: 20 });
    world.set(invisible, Sprite2D, {
      image: atlas,
      width: 16,
      height: 16,
      tint: '#0000ff00',
      layer: 1,
    });

    const untinted = world.create();
    world.set(untinted, Transform2D, { x: 80, y: 20 });
    world.set(untinted, Sprite2D, {
      image: atlas,
      width: 16,
      height: 16,
      layer: 2,
    });

    renderer.drawWorld(world);

    // Transparent tint (#0000ff00) skips drawing cleanly -> only 2 main draws.
    assert.equal(mainDraws.length, 2);
    // First draw used the offscreen tinted scratch canvas with combined alpha 0.5 * 0.5 = 0.25 and additive blend.
    assert.equal(mainDraws[0]!.source, scratchCanvas);
    assert.equal(mainDraws[0]!.globalAlpha, 0.25);
    assert.equal(mainDraws[0]!.globalCompositeOperation, 'lighter');
    assert.deepEqual(mainDraws[0]!.args, [0, 0, 16, 8, -0, -0, 32, 16]);
    // Scratch compositing cropped the atlas frame, multiplied by rgb(255, 0, 0), and masked with destination-in.
    assert.deepEqual(
      scratchOps.map((o) => `${o.op}:${o.composite}`),
      [
        'clearRect:source-over',
        'drawImage:source-over',
        'fillRect:multiply',
        'drawImage:destination-in',
      ],
    );
    assert.equal(scratchOps[2]!.fillStyle, 'rgb(255, 0, 0)');
    assert.deepEqual(scratchOps[1]!.args, [atlas, 8, 12, 16, 8, 0, 0, 16, 8]);

    // Adjacent untinted sprite draws original image with restored alpha=1 and source-over composite.
    assert.equal(mainDraws[1]!.source, atlas);
    assert.equal(mainDraws[1]!.globalAlpha, 1);
    assert.equal(mainDraws[1]!.globalCompositeOperation, 'source-over');
  } finally {
    world.dispose();
  }

  // 2. Minimal mock context without offscreen canvas support still applies tint alpha and skips #0000ff00 cleanly.
  const fallbackDraws: DrawRecord[] = [];
  const fallbackCtx = createMockCtx(fallbackDraws);
  const minimalCanvas = {
    width: 100,
    height: 100,
    getContext: (kind: string) => (kind === '2d' ? fallbackCtx : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  } as unknown as HTMLCanvasElement;
  const minimalRenderer = new Canvas2D(minimalCanvas, 100, 100, 1);
  const minimalWorld = new World();
  try {
    const half = minimalWorld.create();
    minimalWorld.set(half, Sprite2D, { image: atlas, width: 10, height: 10, tint: '#ff000080', layer: 0 });
    const zero = minimalWorld.create();
    minimalWorld.set(zero, Sprite2D, { image: atlas, width: 10, height: 10, tint: '#0000ff00', layer: 1 });
    const plain = minimalWorld.create();
    minimalWorld.set(plain, Sprite2D, { image: atlas, width: 10, height: 10, layer: 2 });

    minimalRenderer.drawWorld(minimalWorld);
    assert.equal(fallbackDraws.length, 2);
    assert.ok(Math.abs(fallbackDraws[0]!.globalAlpha - 0x80 / 255) < 1e-6);
    assert.equal(fallbackDraws[1]!.globalAlpha, 1);
  } finally {
    minimalWorld.dispose();
  }
});
