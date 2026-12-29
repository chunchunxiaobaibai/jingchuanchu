import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Camera2D, Sprite2D, Transform2D } from '../packages/renderer-2d/features.js';
import {
  DEFAULT_TILEMAP_CHUNK_SIZE,
  Tilemap2D,
  TilemapRenderLayer,
  TilemapRenderer,
  type TilemapSpriteOptions,
  type TilemapSpriteSink,
} from '../packages/renderer-2d/tilemap.js';
import { Canvas2D, createTexture2D } from '../packages/renderer-2d/index.js';
import {
  BitmapTextPool,
  collectBitmapTextDrawCommands,
  createGridBitmapFont,
  layoutBitmapText,
  measureText,
  renderBitmapText,
  type BitmapTextSpriteOptions,
  type BitmapTextSpriteSink,
} from '../packages/renderer-2d/bitmap-text.js';

const mockImage = { width: 256, height: 256 } as unknown as CanvasImageSource;
const mockOverrideTexture = {
  id: 99,
  width: 256,
  height: 256,
  filter: 'nearest' as const,
  version: 1,
  disposed: false,
};

function createRecordingSink<TOpts>() {
  const calls: Array<{ texture: unknown; options: TOpts }> = [];
  const sink = {
    sprite(texture: unknown, options: TOpts) {
      calls.push({ texture, options });
    },
  };
  return { sink, calls };
}

function createFilledMap(width: number, height: number, tileSize = 16) {
  const ground = new Uint16Array(width * height).fill(1);
  const canopy = new Uint16Array(width * height).fill(2);
  return new Tilemap2D({
    width,
    height,
    tileWidth: tileSize,
    tileHeight: tileSize,
    tileset: { image: mockImage, tileWidth: tileSize, tileHeight: tileSize, columns: 4 },
    layers: [
      { name: 'ground', data: ground, layer: 0 },
      { name: 'canopy', data: canopy, layer: 5, opacity: 0.75 },
    ],
  });
}

describe('TilemapRenderLayer (native chunks)', () => {
  it('partitions a 64x48 map into 12 chunks (16x16) per layer with zero ECS entities', () => {
    const world = new World();
    try {
      const map = createFilledMap(64, 48, 16);
      const groundLayer = new TilemapRenderLayer(map, { layerIndex: 0 });
      const canopyLayer = new TilemapRenderLayer(map, { layerName: 'canopy' });

      assert.equal(DEFAULT_TILEMAP_CHUNK_SIZE, 16);
      assert.equal(groundLayer.chunkSize, 16);
      assert.equal(groundLayer.chunksX, 4);
      assert.equal(groundLayer.chunksY, 3);
      assert.equal(groundLayer.chunkCount, 12);
      assert.equal(groundLayer.dirtyChunkCount, 0);
      assert.equal(canopyLayer.chunkCount, 12);
      assert.equal(canopyLayer.dirtyChunkCount, 0);
      assert.equal(world.size, 0);

      const commands = groundLayer.collectDrawCommands();
      assert.equal(commands.length, 12);
      assert.equal(commands[0]!.entries.length, 256);
      assert.equal('opacity' in commands[0]!, false);

      const canopyCommands = canopyLayer.collectDrawCommands();
      assert.equal(canopyCommands.length, 12);
      assert.equal(canopyCommands[0]!.opacity, 0.75);
      assert.equal(canopyCommands[0]!.layer, 5);
      assert.equal(world.size, 0);

      const custom = new TilemapRenderLayer(map, { chunkSize: 32 });
      assert.equal(custom.chunksX, 2);
      assert.equal(custom.chunksY, 2);
      assert.equal(custom.chunkCount, 4);

      assert.throws(() => new TilemapRenderLayer(map, { chunkSize: 0 }), RangeError);
      assert.throws(() => new TilemapRenderLayer(map, { layerIndex: 9 }), RangeError);
      assert.throws(() => new TilemapRenderLayer(map, { layerName: 'missing' }), /not found/);
    } finally {
      world.dispose();
    }
  });

  it('marks and rebuilds only the affected chunk on setTile and markDirty', () => {
    const map = createFilledMap(64, 48, 16);
    const layer = new TilemapRenderLayer(map, { layerIndex: 0 });

    const beforeVersions: number[] = [];
    for (let cy = 0; cy < 3; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        beforeVersions.push(layer.getChunk(cx, cy)!.version);
      }
    }

    // No-op when writing the same gid or out-of-bounds coordinates
    assert.equal(layer.setTile(17, 5, 1), false);
    assert.equal(layer.setTile(-1, 0, 3), false);
    assert.equal(layer.setTile(64, 0, 3), false);
    assert.equal(layer.dirtyChunkCount, 0);

    // Tile (17, 5) belongs to chunk (1, 0)
    assert.equal(layer.setTile(17, 5, 3), true);
    assert.equal(map.getTile('ground', 17, 5), 3);
    assert.equal(layer.dirtyChunkCount, 1);
    assert.equal(layer.getChunk(1, 0)!.dirty, true);
    assert.equal(layer.getChunk(0, 0)!.dirty, false);

    // Multiple writes inside the same chunk keep dirtyChunkCount at 1
    assert.equal(layer.setTile(18, 6, 4), true);
    assert.equal(layer.dirtyChunkCount, 1);

    // Viewport showing only chunk (0, 0) leaves off-screen dirty chunk (1, 0) dirty
    const { sink, calls } = createRecordingSink<TilemapSpriteOptions>();
    const emitted = layer.renderTo(sink as TilemapSpriteSink, {
      viewport: { width: 256, height: 256 },
    });
    assert.equal(emitted, 256);
    assert.equal(calls.length, 256);
    assert.equal(layer.dirtyChunkCount, 1);
    assert.equal(layer.getChunk(1, 0)!.dirty, true);

    // Explicit rebuild only rebuilds chunk (1, 0); the other 11 chunks keep their version
    assert.equal(layer.rebuildDirtyChunks(), 1);
    assert.equal(layer.dirtyChunkCount, 0);
    for (let cy = 0; cy < 3; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        const chunk = layer.getChunk(cx, cy)!;
        const expected =
          beforeVersions[cy * 4 + cx]! + (cx === 1 && cy === 0 ? 1 : 0);
        assert.equal(chunk.dirty, false);
        assert.equal(chunk.version, expected);
      }
    }

    const updated = layer.getChunk(1, 0)!.entries.find((e) => e.col === 17 && e.row === 5);
    assert.equal(updated?.gid, 3);
    assert.deepEqual(updated?.frame, { x: 32, y: 0, width: 16, height: 16 });

    // External Tilemap2D.setTile + markDirty marks only chunk (3, 2)
    map.setTile('ground', 63, 47, 0);
    assert.equal(layer.markDirty(63, 47), true);
    assert.equal(layer.markDirty(100, 100), false);
    assert.equal(layer.dirtyChunkCount, 1);
    assert.equal(layer.getChunk(3, 2)!.dirty, true);
    assert.equal(layer.rebuildDirtyChunks(), 1);
    assert.equal(layer.getChunk(3, 2)!.entries.length, 255);
  });

  it('culls chunks with identity camera fallback, camera transforms, and hidden/empty guards', () => {
    const map = new Tilemap2D({
      width: 64,
      height: 48,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 4 },
      layers: [
        { name: 'sparse', data: new Uint16Array(64 * 48) },
        { name: 'hidden', data: new Uint16Array(64 * 48).fill(1), visible: false },
      ],
    });
    // Place one tile in chunk (0, 0), chunk (1, 0), and chunk (3, 2)
    map.setTile('sparse', 0, 0, 1);
    map.setTile('sparse', 16, 0, 2);
    map.setTile('sparse', 63, 47, 3);

    const sparseLayer = new TilemapRenderLayer(map, {
      layerIndex: 0,
      texture: mockOverrideTexture,
    });
    const hiddenLayer = new TilemapRenderLayer(map, { layerIndex: 1 });

    // Empty chunks are skipped even without culling
    const allCmds = sparseLayer.collectDrawCommands();
    assert.equal(allCmds.length, 3);
    assert.equal(allCmds[0]!.texture, mockOverrideTexture);
    assert.deepEqual(
      allCmds.map((c) => [c.cx, c.cy]),
      [
        [0, 0],
        [1, 0],
        [3, 2],
      ],
    );

    // No camera + viewport defaults to identity camera [0, width] x [0, height] (strict half-open edge)
    const identityCmds = sparseLayer.collectDrawCommands({
      viewport: { width: 256, height: 256 },
    });
    assert.deepEqual(
      identityCmds.map((c) => [c.cx, c.cy]),
      [[0, 0]],
    );

    // Panning camera to chunk (1, 0)
    const panCmds = sparseLayer.collectDrawCommands({
      camera: new Camera2D(256, 0, 1),
      viewport: { width: 256, height: 256 },
    });
    assert.deepEqual(
      panCmds.map((c) => [c.cx, c.cy]),
      [[1, 0]],
    );

    // Zooming out exposes all 3 non-empty chunks
    const zoomCmds = sparseLayer.collectDrawCommands({
      camera: new Camera2D(0, 0, 0.25),
      viewport: { width: 256, height: 192 },
    });
    assert.equal(zoomCmds.length, 3);

    // Zero viewport & hidden layer emit nothing
    assert.equal(sparseLayer.collectDrawCommands({ viewport: { width: 0, height: 100 } }).length, 0);
    assert.equal(hiddenLayer.collectDrawCommands().length, 0);
  });

  it('rejects diagonal false-positive chunks when camera is rotated', () => {
    const map = createFilledMap(64, 48, 16);
    const layer = new TilemapRenderLayer(map, { layerIndex: 0 });
    // Small viewport rotated 45 deg near world (512, 384)
    const camera = new Camera2D(512, 384, 1, Math.PI / 4);
    const viewport = { width: 40, height: 40 };
    const cmds = layer.collectDrawCommands({ camera, viewport });
    assert.ok(cmds.length > 0 && cmds.length < 12);
    // Corner chunk (0, 0) must be culled
    assert.equal(cmds.some((c) => c.cx === 0 && c.cy === 0), false);
    // Far corner chunk (3, 2) must be culled
    assert.equal(cmds.some((c) => c.cx === 3 && c.cy === 2), false);
  });
});

describe('TilemapRenderer native mode compatibility', () => {
  it('keeps default entity mode while supporting { mode: "native" } with 12 chunks/layer and 0 entities', () => {
    const world = new World();
    try {
      const map = createFilledMap(64, 48, 16);
      const renderer = new TilemapRenderer(map);
      const vp = { x: 0, y: 0, width: 256, height: 256 };

      // Native mode creates 0 ECS entities and maintains 12 chunks per layer
      const visibleTiles = renderer.sync(world, vp, { mode: 'native' });
      assert.equal(renderer.mode, 'native');
      assert.equal(world.size, 0);
      assert.equal(renderer.activeCount, 0);
      assert.equal(renderer.renderLayerCount, 2);
      assert.equal(visibleTiles, 512); // 256 tiles in chunk (0,0) * 2 layers

      const layer0 = renderer.getRenderLayer(0)!;
      const layer1 = renderer.getRenderLayer(1)!;
      assert.equal(layer0.chunkCount, 12);
      assert.equal(layer1.chunkCount, 12);

      const cmds = renderer.collectDrawCommands();
      assert.equal(cmds.length, 2);
      assert.equal(cmds[0]!.layerName, 'ground');
      assert.equal(cmds[1]!.layerName, 'canopy');

      const { sink, calls } = createRecordingSink<TilemapSpriteOptions>();
      assert.equal(renderer.renderTo(sink as TilemapSpriteSink), 512);
      assert.equal(calls.length, 512);
      assert.equal(calls[0]!.options.layer, 0);
      assert.equal(calls[511]!.options.layer, 5);
      assert.equal(calls[511]!.options.opacity, 0.75);
      assert.equal(world.size, 0);

      // Switching to default entity mode works cleanly
      const smallVp = { x: 0, y: 0, width: 32, height: 32 };
      const entityCount = renderer.sync(world, smallVp);
      assert.equal(renderer.mode, 'entities');
      assert.equal(entityCount, 8); // 2x2 * 2 layers
      assert.equal(world.size, 8);
      assert.equal(renderer.activeCount, 8);
      assert.equal(renderer.getRenderLayer(0), undefined);

      // Switching back from entity mode to native mode disposes old entities
      renderer.sync(world, vp, { mode: 'native' });
      assert.equal(renderer.mode, 'native');
      assert.equal(world.size, 0);
      assert.equal(renderer.activeCount, 0);

      renderer.dispose(world);
      assert.equal(world.size, 0);
      assert.equal(renderer.renderLayerCount, 0);
    } finally {
      world.dispose();
    }
  });
});

describe('BitmapText native layout kernel', () => {
  const propFont = createGridBitmapFont(mockImage, 'iWAB ?', 8, 10, {
    columns: 3,
    letterAdvance: 7,
    advances: { i: 3, W: 10, ' ': 4 },
    fallbackChar: '?',
  });

  it('supports proportional advances and fallbackChar while keeping space blank', () => {
    assert.equal(propFont.glyphs['i']!.xAdvance, 3);
    assert.equal(propFont.glyphs['W']!.xAdvance, 10);
    assert.equal(propFont.glyphs['A']!.xAdvance, 7);
    assert.equal(propFont.glyphs[' ']?.xAdvance, 4);
    assert.equal(propFont.fallbackChar, '?');

    assert.throws(
      () => createGridBitmapFont(mockImage, 'AB', 8, 8, { advances: { A: -1 } }),
      /advance/i,
    );
    assert.throws(
      () => createGridBitmapFont(mockImage, 'AB', 8, 8, { fallbackChar: 'AB' }),
      /fallbackChar/i,
    );

    // "iWZ" => 'i'(3) + 1 + 'W'(10) + 1 + '?'(7) = 22
    const layout = layoutBitmapText(propFont, 'iWZ', { letterSpacing: 1 });
    assert.equal(layout.width, 22);
    assert.equal(layout.height, 10);
    assert.equal(layout.lineCount, 1);
    assert.equal(layout.glyphs.length, 3);
    assert.deepEqual(
      layout.glyphs.map((g) => g.char),
      ['i', 'W', '?'],
    );
    assert.deepEqual(
      layout.glyphs.map((g) => g.isFallback),
      [false, false, true],
    );
    assert.deepEqual(
      layout.glyphs.map((g) => g.x),
      [0, 4, 15],
    );
    assert.deepEqual(measureText(propFont, 'iWZ', { letterSpacing: 1 }), {
      width: 22,
      height: 10,
    });

    // Missing space must remain whitespace even when fallbackChar is set
    const noSpaceFont = createGridBitmapFont(mockImage, 'AB?', 8, 10, {
      fallbackChar: '?',
    });
    const spaced = layoutBitmapText(noSpaceFont, 'A B@');
    assert.deepEqual(
      spaced.glyphs.map((g) => g.char),
      ['A', 'B', '?'],
    );
    assert.deepEqual(
      spaced.glyphs.map((g) => g.x),
      [0, 16, 24],
    );
    assert.equal(spaced.width, 32);

    // Prototype key safety ("toString") must not leak Object.prototype properties
    const protoLayout = layoutBitmapText(noSpaceFont, 'to');
    assert.deepEqual(
      protoLayout.glyphs.map((g) => g.isFallback),
      [true, true],
    );
  });

  it('wraps text with maxWidth, preserves alignment, and keeps measureText/draw/pool identical', () => {
    const mono = createGridBitmapFont(mockImage, 'ABCDEFG', 8, 12, {
      columns: 4,
      letterAdvance: 8,
    });

    // Word wrap: "AB CD" with maxWidth = 20 -> ["AB", "CD"]
    const wrapped = layoutBitmapText(mono, 'AB CD', {
      x: 50,
      y: 10,
      maxWidth: 20,
      align: 'center',
      lineSpacing: 2,
      scale: 1,
    });
    assert.equal(wrapped.lineCount, 2);
    assert.equal(wrapped.width, 16);
    assert.equal(wrapped.height, 26); // 2 * 12 + 2
    assert.deepEqual(
      wrapped.glyphs.map((g) => ({ c: g.char, x: g.x, y: g.y, line: g.lineIndex })),
      [
        { c: 'A', x: 42, y: 10, line: 0 },
        { c: 'B', x: 50, y: 10, line: 0 },
        { c: 'C', x: 42, y: 24, line: 1 },
        { c: 'D', x: 50, y: 24, line: 1 },
      ],
    );
    assert.deepEqual(measureText(mono, 'AB CD', { maxWidth: 20, lineSpacing: 2 }), {
      width: wrapped.width,
      height: wrapped.height,
    });

    // Long word character wrap: "ABCDE" with maxWidth = 16 -> ["AB", "CD", "E"]
    const charWrapped = layoutBitmapText(mono, 'ABCDE', { maxWidth: 16 });
    assert.equal(charWrapped.lineCount, 3);
    assert.deepEqual(
      charWrapped.glyphs.map((g) => g.lineIndex),
      [0, 0, 1, 1, 2],
    );

    // Single char wider than maxWidth still makes forward progress
    const tinyWrap = layoutBitmapText(mono, 'AB', { maxWidth: 4 });
    assert.equal(tinyWrap.lineCount, 2);
    assert.deepEqual(
      tinyWrap.glyphs.map((g) => g.lineIndex),
      [0, 1],
    );

    // Preserves blank lines on hard breaks
    const blankLines = layoutBitmapText(mono, 'A\n\nB', { maxWidth: 20, lineSpacing: 2 });
    assert.equal(blankLines.lineCount, 3);
    assert.equal(blankLines.height, 40);

    // renderBitmapText emits zero ECS entities and matches collectBitmapTextDrawCommands & BitmapTextPool
    const world = new World();
    const pool = new BitmapTextPool();
    try {
      const renderOpts = {
        font: propFont,
        text: 'iW\nAZ',
        x: 100,
        y: 20,
        scale: 2,
        align: 'right' as const,
        letterSpacing: 1,
        lineSpacing: 3,
        lineHeight: 12,
        tint: '#00ff88',
        opacity: 0.6,
        blendMode: 'additive' as const,
        layer: 9,
      };
      const expected = layoutBitmapText(propFont, renderOpts.text, renderOpts);
      const commands = collectBitmapTextDrawCommands({
        ...renderOpts,
        texture: mockOverrideTexture,
      });
      const { sink, calls } = createRecordingSink<BitmapTextSpriteOptions>();
      const rendered = renderBitmapText(sink as BitmapTextSpriteSink, {
        ...renderOpts,
        texture: mockOverrideTexture,
      });

      assert.equal(world.size, 0);
      assert.equal(rendered.glyphCount, expected.glyphs.length);
      assert.equal(rendered.width, expected.width);
      assert.equal(rendered.height, expected.height);
      assert.deepEqual(measureText(propFont, renderOpts.text, renderOpts), {
        width: rendered.width,
        height: rendered.height,
      });
      assert.equal(commands.length, expected.glyphs.length);
      assert.equal(calls.length, expected.glyphs.length);

      for (let i = 0; i < expected.glyphs.length; i++) {
        const g = expected.glyphs[i]!;
        assert.equal(calls[i]!.texture, mockOverrideTexture);
        assert.equal(calls[i]!.options.x, g.x);
        assert.equal(calls[i]!.options.y, g.y);
        assert.equal(calls[i]!.options.width, g.width);
        assert.equal(calls[i]!.options.height, g.height);
        assert.deepEqual(calls[i]!.options.frame, g.frame);
        assert.equal(calls[i]!.options.tint, '#00ff88');
        assert.equal(calls[i]!.options.opacity, 0.6);
        assert.equal(calls[i]!.options.blendMode, 'additive');
        assert.equal(calls[i]!.options.layer, 9);
        assert.equal(commands[i]!.x, g.x);
        assert.equal(commands[i]!.y, g.y);
      }

      // BitmapTextPool uses the exact same layout kernel
      const pooled = pool.setText(world, renderOpts);
      assert.equal(pooled.width, expected.width);
      assert.equal(pooled.height, expected.height);
      assert.equal(pooled.glyphCount, expected.glyphs.length);
      const entities = Array.from(world.query(Transform2D, Sprite2D));
      for (let i = 0; i < entities.length; i++) {
        const tf = world.require(entities[i]!, Transform2D);
        assert.equal(tf.x, expected.glyphs[i]!.x);
        assert.equal(tf.y, expected.glyphs[i]!.y);
      }
      pool.dispose(world);
    } finally {
      world.dispose();
    }
  });

  it('accepts Texture2D in createGridBitmapFont and applies Canvas2D defaultFilter for raw images', () => {
    const tex = createTexture2D(
      { data: new Uint8Array(16 * 16 * 4).fill(255), width: 16, height: 16 },
      { filter: 'nearest' },
    );
    const font = createGridBitmapFont(tex, 'AB', 8, 8);
    assert.equal(font.image, tex);

    const world = new World();
    const pool = new BitmapTextPool();
    try {
      const res = pool.setText(world, { font, text: 'AB', x: 0, y: 0 });
      assert.equal(res.glyphCount, 2);
      const sprites = Array.from(world.query(Sprite2D)).map((e) => world.require(e, Sprite2D));
      assert.equal(sprites[0]!.image, tex);
      pool.dispose(world);
    } finally {
      world.dispose();
    }
    tex.dispose();

    // Canvas2D defaultFilter: 'nearest' 对未包裹 Texture2D 的普通 CanvasImageSource 关闭平滑采样。
    const smoothingHistory: boolean[] = [];
    let smoothing = true;
    const fakeCtx = {
      get imageSmoothingEnabled() {
        return smoothing;
      },
      set imageSmoothingEnabled(v: boolean) {
        smoothing = v;
        smoothingHistory.push(v);
      },
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000',
      setTransform() {},
      save() {},
      restore() {},
      transform() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
    const fakeCanvas = {
      width: 100,
      height: 100,
      getContext: (id: string) => (id === '2d' ? fakeCtx : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    } as unknown as HTMLCanvasElement;
    const renderer = new Canvas2D(fakeCanvas, 100, 100, 1, { defaultFilter: 'nearest' });
    const drawWorld = new World();
    const entity = drawWorld.create();
    drawWorld.set(entity, Transform2D, { x: 10, y: 10 });
    drawWorld.set(entity, Sprite2D, { image: mockImage, width: 16, height: 16 });
    renderer.drawWorld(drawWorld);
    assert.equal(smoothingHistory[0], false);
    assert.equal(smoothing, true);
    drawWorld.dispose();
    renderer.dispose();
  });
});
