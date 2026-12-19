import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { Sprite2D, Transform2D } from '../packages/renderer-2d/features.js';
import { Tilemap2D, TilemapRenderer } from '../packages/renderer-2d/tilemap.js';
import {
  BitmapTextPool,
  createGridBitmapFont,
  measureText,
} from '../packages/renderer-2d/bitmap-text.js';

const mockImage = { width: 256, height: 256 } as unknown as CanvasImageSource;

describe('Tilemap2D', () => {
  it('converts between world coordinates and tile coordinates with origin offset', () => {
    const map = new Tilemap2D({
      width: 10,
      height: 10,
      tileWidth: 32,
      tileHeight: 16,
      originX: 100,
      originY: -40,
      tileset: { image: mockImage, tileWidth: 32, tileHeight: 16, columns: 4 },
      layers: [{ name: 'ground', data: new Uint16Array(100) }],
    });

    assert.deepEqual(map.tileToWorld(0, 0), { x: 100, y: -40 });
    assert.deepEqual(map.tileToWorld(3, 2), { x: 196, y: -8 });
    assert.deepEqual(map.worldToTile(100, -40), { col: 0, row: 0 });
    assert.deepEqual(map.worldToTile(131.9, -24.1), { col: 0, row: 0 });
    assert.deepEqual(map.worldToTile(132, -24), { col: 1, row: 1 });
    assert.deepEqual(map.worldToTile(99, -41), { col: -1, row: -1 });
  });

  it('reads and writes tiles safely with out-of-bounds guards', () => {
    const data = new Uint16Array(4 * 3);
    const map = new Tilemap2D({
      width: 4,
      height: 3,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 4 },
      layers: [{ name: 'main', data }],
    });

    map.setTile('main', 2, 1, 7);
    assert.equal(map.getTile('main', 2, 1), 7);
    assert.equal(map.getTile('main', -1, 0), 0);
    assert.equal(map.getTile('main', 4, 0), 0);
    assert.equal(map.getTile('main', 0, 3), 0);
    assert.equal(map.getTile('missing', 0, 0), 0);

    // Out-of-bounds and unknown-layer writes should be safe no-ops.
    map.setTile('main', -1, 0, 9);
    map.setTile('main', 4, 1, 9);
    map.setTile('missing', 1, 1, 9);
    assert.equal(map.getTile('main', 2, 1), 7);
  });

  it('computes SpriteFrame UVs with firstGid, margin, and spacing', () => {
    const map = new Tilemap2D({
      width: 2,
      height: 2,
      tileWidth: 16,
      tileHeight: 16,
      tileset: {
        image: mockImage,
        tileWidth: 16,
        tileHeight: 16,
        columns: 4,
        margin: 2,
        spacing: 1,
        firstGid: 1,
      },
      layers: [{ name: 'main', data: [0, 0, 0, 0] }],
    });

    assert.equal(map.getTileFrame(0), undefined);
    assert.deepEqual(map.getTileFrame(1), { x: 2, y: 2, width: 16, height: 16 });
    assert.deepEqual(map.getTileFrame(2), { x: 19, y: 2, width: 16, height: 16 });
    assert.deepEqual(map.getTileFrame(5), { x: 2, y: 19, width: 16, height: 16 });
    assert.deepEqual(map.getTileFrame(6), { x: 19, y: 19, width: 16, height: 16 });
  });

  it('resolves AABB grid collisions for floor landing, walls, and ceiling', () => {
    // 6x6 map, 16px tiles:
    // Row 0: ceiling across all cols
    // Row 5: floor across all cols
    // Col 0 & Col 5: left & right walls
    const width = 6;
    const height = 6;
    const data = new Uint16Array(width * height);
    for (let col = 0; col < width; col++) {
      data[0 * width + col] = 1;
      data[5 * width + col] = 1;
    }
    for (let row = 0; row < height; row++) {
      data[row * width + 0] = 1;
      data[row * width + 5] = 1;
    }

    const map = new Tilemap2D({
      width,
      height,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 4 },
      layers: [{ name: 'solid', data, solid: true }],
    });

    // Gravity landing on row 5 (y = 80)
    const land = map.resolveRectCollision(32, 60, 12, 14, 0, 12);
    assert.equal(land.x, 32);
    assert.equal(land.y, 80 - 14);
    assert.equal(land.grounded, true);
    assert.equal(land.hitCeiling, false);
    assert.equal(land.hitWallLeft, false);
    assert.equal(land.hitWallRight, false);

    // Hit right wall at col 5 (x = 80)
    const rightHit = map.resolveRectCollision(60, 40, 12, 14, 20, 0);
    assert.equal(rightHit.x, 80 - 12);
    assert.equal(rightHit.y, 40);
    assert.equal(rightHit.hitWallRight, true);
    assert.equal(rightHit.hitWallLeft, false);

    // Hit left wall at col 0 (right edge x = 16)
    const leftHit = map.resolveRectCollision(20, 40, 12, 14, -15, 0);
    assert.equal(leftHit.x, 16);
    assert.equal(leftHit.y, 40);
    assert.equal(leftHit.hitWallLeft, true);
    assert.equal(leftHit.hitWallRight, false);

    // Jump into ceiling at row 0 (bottom edge y = 16)
    const ceilHit = map.resolveRectCollision(32, 20, 12, 14, 0, -10);
    assert.equal(ceilHit.x, 32);
    assert.equal(ceilHit.y, 16);
    assert.equal(ceilHit.hitCeiling, true);
    assert.equal(ceilHit.grounded, false);
  });

  it('supports solidTiles set on non-solid layers', () => {
    const map = new Tilemap2D({
      width: 3,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 4 },
      layers: [{ name: 'deco', data: [1, 2, 0] }],
      solidTiles: new Set([2]),
    });

    assert.equal(map.isSolidTile(0, 0), false);
    assert.equal(map.isSolidTile(1, 0), true);
    assert.equal(map.isSolidTile(2, 0), false);
  });

  it('clamps tile sweeps to map bounds and rejects non-finite collision inputs (R17)', () => {
    const map = new Tilemap2D({
      width: 1,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 1 },
      layers: [{ name: 'empty', data: new Uint16Array(1), solid: true }],
    });

    let calls = 0;
    const origIsSolid = map.isSolidTile.bind(map);
    map.isSolidTile = (col: number, row: number): boolean => {
      calls++;
      return origIsSolid(col, row);
    };

    calls = 0;
    const shortRes = map.resolveRectCollision(0, 0, 4, 4, 16, 0);
    const shortCalls = calls;
    assert.equal(shortRes.x, 16);

    calls = 0;
    const longRes = map.resolveRectCollision(0, 0, 4, 4, 16000, 0);
    const longCalls = calls;
    assert.equal(longRes.x, 16000);
    assert.equal(shortCalls, 1);
    assert.equal(longCalls, shortCalls);

    // Completely outside map bounds performs zero tile lookups
    calls = 0;
    map.resolveRectCollision(100, 0, 4, 4, 5000, 5000);
    assert.equal(calls, 0);

    // Rejects non-finite parameters
    assert.throws(() => map.resolveRectCollision(0, 0, 4, 4, Infinity, 0));
    assert.throws(() => map.resolveRectCollision(NaN, 0, 4, 4, 1, 0));
  });
});

describe('TilemapRenderer', () => {
  it('culls to viewport on a 100x100 map, reuses entities on pan, and disposes cleanly', () => {
    const width = 100;
    const height = 100;
    const data = new Uint16Array(width * height);
    data.fill(1);
    // Carve an empty patch in cols 10..11, rows 10..11 so panning shrinks active count
    data[10 * width + 10] = 0;
    data[10 * width + 11] = 0;

    const map = new Tilemap2D({
      width,
      height,
      tileWidth: 32,
      tileHeight: 32,
      tileset: { image: mockImage, tileWidth: 32, tileHeight: 32, columns: 4 },
      layers: [
        { name: 'ground', data, layer: 2, opacity: 0.9 },
        { name: 'hidden', data: new Uint16Array(width * height).fill(2), visible: false },
      ],
    });

    const world = new World();
    const renderer = new TilemapRenderer(map);

    // Viewport covers exactly 3x2 tiles (cols 0..2, rows 0..1) = 6 tiles out of 10,000
    const count1 = renderer.sync(world, { x: 0, y: 0, width: 96, height: 64 });
    assert.equal(count1, 6);
    assert.equal(world.size, 6);

    const firstEntities = Array.from(world.query(Transform2D, Sprite2D));
    assert.equal(firstEntities.length, 6);
    const firstSprite = world.require(firstEntities[0]!, Sprite2D);
    assert.equal(firstSprite.layer, 2);
    assert.equal(firstSprite.opacity, 0.9);

    // Pan camera to cover cols 10..12, rows 10..11 (6 cells minus 2 empty = 4 tiles)
    const count2 = renderer.sync(world, { x: 320, y: 320, width: 96, height: 64 });
    assert.equal(count2, 4);
    assert.equal(world.size, 4);

    // First 4 entities should be reused (same generation/identity), excess 2 destroyed
    for (let i = 0; i < 4; i++) {
      assert.equal(world.isAlive(firstEntities[i]!), true);
    }
    for (let i = 4; i < 6; i++) {
      assert.equal(world.isAlive(firstEntities[i]!), false);
    }

    // Dispose cleans up every remaining entity
    renderer.dispose(world);
    assert.equal(world.size, 0);
    assert.equal(renderer.activeCount, 0);
  });

  it('throws on cross-world reuse before dispose and preserves cleanup on the bound world (R18)', () => {
    const map = new Tilemap2D({
      width: 2,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      tileset: { image: mockImage, tileWidth: 16, tileHeight: 16, columns: 2 },
      layers: [{ name: 'ground', data: [1, 2] }],
    });

    const world1 = new World();
    const world2 = new World();
    const renderer = new TilemapRenderer(map);
    const vp = { x: 0, y: 0, width: 32, height: 16 };

    assert.equal(renderer.sync(world1, vp), 2);
    assert.equal(world1.size, 2);

    assert.throws(() => renderer.sync(world2, vp), /another World/i);
    assert.throws(() => renderer.dispose(world2), /another World/i);
    assert.equal(world1.size, 2);
    assert.equal(world2.size, 0);

    renderer.dispose(world1);
    assert.equal(world1.size, 0);

    // Reusable on world2 after disposing from world1
    assert.equal(renderer.sync(world2, vp), 2);
    assert.equal(world2.size, 2);
    renderer.dispose(world2);
    assert.equal(world2.size, 0);
  });
});

describe('BitmapFont & BitmapTextPool', () => {
  const font = createGridBitmapFont(mockImage, 'ABCDEFGH', 8, 12, {
    columns: 4,
    letterAdvance: 7,
  });

  it('creates grid bitmap font UVs and measures single/multi-line text', () => {
    assert.deepEqual(font.glyphs['A'], { x: 0, y: 0, width: 8, height: 12, xAdvance: 7 });
    assert.deepEqual(font.glyphs['E'], { x: 0, y: 12, width: 8, height: 12, xAdvance: 7 });
    assert.deepEqual(font.glyphs['H'], { x: 24, y: 12, width: 8, height: 12, xAdvance: 7 });

    assert.deepEqual(measureText(font, ''), { width: 0, height: 0 });
    // "ABC" => 3 * 7 = 21; with letterSpacing 1 => 21 + 2 = 23; scale 2 => 46
    assert.deepEqual(measureText(font, 'ABC', { scale: 2, letterSpacing: 1 }), {
      width: 46,
      height: 24,
    });
    // Multi-line: "AB\nCDEF" => max line 4 * 7 = 28; height = 2 * 12 + 4 = 28
    assert.deepEqual(measureText(font, 'AB\nCDEF', { lineSpacing: 4 }), {
      width: 28,
      height: 28,
    });
  });

  it('lays out aligned multi-line text, forwards style props, reuses entities, and disposes', () => {
    const world = new World();
    const pool = new BitmapTextPool();

    // Left align, multi-line, scale 2, tint & blendMode
    const res1 = pool.setText(world, {
      font,
      text: 'AB\nCDE',
      x: 100,
      y: 50,
      scale: 2,
      align: 'left',
      tint: '#ff0000',
      opacity: 0.75,
      blendMode: 'additive',
      layer: 10,
      lineSpacing: 2,
    });
    assert.equal(res1.glyphCount, 5);
    assert.equal(res1.width, 42); // 3 * 7 * 2
    assert.equal(res1.height, 52); // (2 * 12 + 2) * 2
    assert.equal(world.size, 5);

    const entities1 = Array.from(world.query(Transform2D, Sprite2D));
    assert.equal(entities1.length, 5);

    // Check positions: line 0 at y=50 (x=100, 114), line 1 at y=50+(12+2)*2=78 (x=100, 114, 128)
    assert.deepEqual(world.require(entities1[0]!, Transform2D), { x: 100, y: 50 });
    assert.deepEqual(world.require(entities1[1]!, Transform2D), { x: 114, y: 50 });
    assert.deepEqual(world.require(entities1[2]!, Transform2D), { x: 100, y: 78 });

    const sprite0 = world.require(entities1[0]!, Sprite2D);
    assert.equal(sprite0.tint, '#ff0000');
    assert.equal(sprite0.opacity, 0.75);
    assert.equal(sprite0.blendMode, 'additive');
    assert.equal(sprite0.layer, 10);
    assert.equal(sprite0.width, 16);
    assert.equal(sprite0.height, 24);

    // Center align on "AB" (width = 14) at x = 100 => starts at 93, 100
    // Also omit tint/opacity/blendMode to verify exactOptionalPropertyTypes cleanup
    const res2 = pool.setText(world, {
      font,
      text: 'AB',
      x: 100,
      y: 20,
      align: 'center',
    });
    assert.equal(res2.glyphCount, 2);
    assert.equal(world.size, 2);

    // First 2 entities reused, remaining 3 destroyed
    assert.equal(world.isAlive(entities1[0]!), true);
    assert.equal(world.isAlive(entities1[1]!), true);
    assert.equal(world.isAlive(entities1[2]!), false);
    assert.equal(world.isAlive(entities1[3]!), false);
    assert.equal(world.isAlive(entities1[4]!), false);

    assert.deepEqual(world.require(entities1[0]!, Transform2D), { x: 93, y: 20 });
    assert.deepEqual(world.require(entities1[1]!, Transform2D), { x: 100, y: 20 });
    const updatedSprite0 = world.require(entities1[0]!, Sprite2D);
    assert.equal('tint' in updatedSprite0, false);
    assert.equal('opacity' in updatedSprite0, false);
    assert.equal('blendMode' in updatedSprite0, false);

    // Right align on "AB" (width = 14) at x = 100 => starts at 86, 93
    pool.setText(world, {
      font,
      text: 'AB',
      x: 100,
      y: 20,
      align: 'right',
    });
    assert.deepEqual(world.require(entities1[0]!, Transform2D), { x: 86, y: 20 });
    assert.deepEqual(world.require(entities1[1]!, Transform2D), { x: 93, y: 20 });

    // Dispose removes all glyph entities
    pool.dispose(world);
    assert.equal(world.size, 0);
    assert.equal(pool.glyphCount, 0);
  });

  it('throws on cross-world reuse before dispose and prevents stranded glyph entities (R18)', () => {
    const world1 = new World();
    const world2 = new World();
    const pool = new BitmapTextPool();

    const r1 = pool.setText(world1, { font, text: 'AB', x: 0, y: 0 });
    assert.equal(r1.glyphCount, 2);
    assert.equal(world1.size, 2);

    assert.throws(() => pool.setText(world2, { font, text: 'CD', x: 0, y: 0 }), /another World/i);
    assert.throws(() => pool.dispose(world2), /another World/i);
    assert.equal(world1.size, 2);
    assert.equal(world2.size, 0);

    pool.dispose(world1);
    assert.equal(world1.size, 0);

    // Reusable on world2 after disposing from world1
    const r2 = pool.setText(world2, { font, text: 'CD', x: 0, y: 0 });
    assert.equal(r2.glyphCount, 2);
    assert.equal(world2.size, 2);
    pool.dispose(world2);
    assert.equal(world2.size, 0);
  });
});
