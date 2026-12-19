import assert from 'node:assert/strict';
import test from 'node:test';
import { Sprite2D, Transform2D } from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  cellCenter,
  createPvzGame,
  PlantComp,
  PVZ_LEVELS,
  SunOrbComp,
  ZombieComp,
} from '../examples/pvz/src/pvz-game.js';
import {
  DEFAULT_ATLAS_FRAMES,
  type PvzSpriteBank,
  type PvzSpriteKey,
  type PvzSpriteRef,
} from '../examples/pvz/src/sprites.js';

function fakeSprites(): PvzSpriteBank {
  const keys = Object.keys(DEFAULT_ATLAS_FRAMES) as PvzSpriteKey[];
  const img = {
    [Symbol.toStringTag]: 'HTMLImageElement',
    naturalWidth: 768,
    naturalHeight: 768,
  } as unknown as HTMLImageElement;
  return Object.freeze(
    Object.fromEntries(
      keys.map((k) => [k, { image: img, frame: DEFAULT_ATLAS_FRAMES[k] }]),
    ) as Record<PvzSpriteKey, PvzSpriteRef>,
  );
}

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('PVZ level 1 has relaxed opening grace period, independent card cooldowns, and shovel', () => {
  const game = createPvzGame({ sprites: fakeSprites(), levelId: 1, random: () => 0 });
  try {
    assert.equal(game.getHud().sun, 150);
    assert.equal(game.getHud().totalWaves, 3);

    // Plant sunflower (cost 50 -> sun 100); only sunflower enters cooldown.
    game.selectTool('sunflower');
    const c0 = cellCenter(0, 0);
    assert.equal(game.handlePrimaryClick(c0.x, c0.y), true);
    const hud = game.getHud();
    assert.equal(hud.sun, 100);
    assert.ok(hud.cooldowns.sunflower > 0);
    assert.equal(hud.cooldowns.peashooter, 0);
    assert.equal(hud.cooldowns.wallnut, 0);

    // Right-click cancels selection cleanly.
    game.selectTool('peashooter');
    assert.equal(game.getHud().selected, 'peashooter');
    game.cancelSelection();
    assert.equal(game.getHud().selected, null);

    // After 10 seconds, still within the 14s grace period -> 0 zombies yet.
    for (let i = 0; i < 600; i++) game.step(1 / 60);
    assert.equal([...game.engine.world.query(ZombieComp)].length, 0);

    // Sunflower and sky sun overlapped on this cell; first click collects sun without accidentally shoveling.
    game.selectTool('shovel');
    assert.equal(game.handlePrimaryClick(c0.x, c0.y), true);
    assert.ok(game.getHud().sun >= 125);
    assert.equal([...game.engine.world.query(PlantComp)].length, 1);

    // Second click with shovel removes the planted sunflower.
    assert.equal(game.handlePrimaryClick(c0.x, c0.y), true);
    assert.equal([...game.engine.world.query(PlantComp)].length, 0);
  } finally {
    game.dispose();
  }
});

test('PVZ automated player clears all 3 levels end-to-end with snowpea slow and sun economy', () => {
  const sprites = fakeSprites();
  let observedSnowTint = false;

  for (const level of PVZ_LEVELS) {
    const game = createPvzGame({ sprites, levelId: level.id, random: makeRng(level.id * 97 + 7) });
    try {
      const world = game.engine.world;
      const planted = new Set<string>();
      const tryPlant = (kind: 'sunflower' | 'peashooter' | 'snowpea' | 'wallnut', row: number, col: number) => {
        const key = `${row}:${col}`;
        if (planted.has(key)) return false;
        const hud = game.getHud();
        if (hud.cooldowns[kind] > 0) return false;
        game.selectTool(kind);
        const pt = cellCenter(row, col);
        const ok = game.handlePrimaryClick(pt.x, pt.y);
        if (ok) planted.add(key);
        else game.cancelSelection();
        return ok;
      };

      // Simulate up to 300 in-game seconds (at 1/60s step, 18000 steps max).
      for (let step = 0; step < 18000 && game.getHud().status === 'playing'; step++) {
        game.step(1 / 60);

        // Every 0.25s, collect suns and manage defense.
        if (step % 15 !== 0) continue;

        for (const orb of [...world.query(SunOrbComp, Transform2D)]) {
          if (!world.isAlive(orb)) continue;
          const tf = world.require(orb, Transform2D);
          game.handlePrimaryClick(tf.x, tf.y);
        }

        // Check if any zombie is currently chilled by snowpea.
        for (const z of world.query(ZombieComp, Sprite2D)) {
          if (world.require(z, Sprite2D).tint === '#7dd3fc') observedSnowTint = true;
        }

        // Refresh occupied set (in case a plant was eaten).
        planted.clear();
        for (const p of world.query(PlantComp)) {
          const data = world.require(p, PlantComp);
          planted.add(`${data.row}:${data.col}`);
        }

        // 1. Build sunflower column on col 0 (at least 3 sunflowers early).
        let sunCount = 0;
        for (const p of world.query(PlantComp)) {
          if (world.require(p, PlantComp).kind === 'sunflower') sunCount++;
        }
        if (sunCount < 4) {
          for (let row = 0; row < 5; row++) {
            if (tryPlant('sunflower', row, 0)) break;
          }
        }

        // 2. Defend rows that currently have zombies first.
        for (const z of world.query(ZombieComp)) {
          const row = world.require(z, ZombieComp).row;
          if (!planted.has(`${row}:1`)) {
            if (!tryPlant('snowpea', row, 1)) tryPlant('peashooter', row, 1);
          } else if (!planted.has(`${row}:2`)) {
            if (!tryPlant('snowpea', row, 2)) tryPlant('peashooter', row, 2);
          } else if (!planted.has(`${row}:5`)) {
            tryPlant('wallnut', row, 5);
          }
        }

        // 3. Proactively fortify all 5 lanes with snowpea / peashooter.
        for (let row = 0; row < 5; row++) {
          if (!planted.has(`${row}:1`) && tryPlant('snowpea', row, 1)) break;
          if (!planted.has(`${row}:2`) && tryPlant('peashooter', row, 2)) break;
        }
      }

      assert.equal(
        game.getHud().status,
        'won',
        `Expected level ${level.id} (${level.name}) to be cleared`,
      );
      assert.equal(game.getHud().wave, level.waves.length);
      assert.equal(game.getHud().remainingZombies, 0);
    } finally {
      game.dispose();
    }
  }

  assert.equal(observedSnowTint, true, 'Expected snowpea slow tint (#7dd3fc) to trigger during playthrough');
});

test('PVZ triggers lost state when an undefended zombie breaches the left house line', () => {
  const game = createPvzGame({ sprites: fakeSprites(), levelId: 1, random: () => 0 });
  try {
    // Advance 90 seconds with zero plants -> first zombie spawns at 14s and walks ~56s across lawn.
    for (let i = 0; i < 90 * 60 && game.getHud().status === 'playing'; i++) {
      game.step(1 / 60);
    }
    assert.equal(game.getHud().status, 'lost');
  } finally {
    game.dispose();
  }
});
