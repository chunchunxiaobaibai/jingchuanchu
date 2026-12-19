import { Engine, Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { component, type Entity } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Position2D,
  Shape2D,
  Sprite2D,
  Transform2D,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';
import {
  Collider2D,
  detectCollisions,
  queryPoint,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d/collision';
import type { PvzSpriteBank, PvzSpriteKey } from './sprites.js';

export const PVZ_CONFIG = Object.freeze({
  width: 1280,
  height: 720,
  rows: 5,
  cols: 9,
  gridX: 168,
  gridY: 55,
  cellW: 118,
  cellH: 122,
});

export interface PvzLevelDef {
  readonly id: number;
  readonly name: string;
  readonly startingSun: number;
  readonly initialDelay: number;
  readonly waveRestSeconds: number;
  readonly spawnIntervalBase: number;
  readonly spawnIntervalMin: number;
  readonly waves: readonly {
    readonly count: number;
    readonly coneheadChance: number;
  }[];
}

export const PVZ_LEVELS: readonly PvzLevelDef[] = Object.freeze([
  Object.freeze({
    id: 1,
    name: '第 1 关 · 庭院初试',
    startingSun: 150,
    initialDelay: 14,
    waveRestSeconds: 6,
    spawnIntervalBase: 7.5,
    spawnIntervalMin: 5.5,
    waves: Object.freeze([
      Object.freeze({ count: 3, coneheadChance: 0 }),
      Object.freeze({ count: 4, coneheadChance: 0 }),
      Object.freeze({ count: 5, coneheadChance: 0 }),
    ]),
  }),
  Object.freeze({
    id: 2,
    name: '第 2 关 · 寒冰防线',
    startingSun: 175,
    initialDelay: 12,
    waveRestSeconds: 6,
    spawnIntervalBase: 6.5,
    spawnIntervalMin: 4.5,
    waves: Object.freeze([
      Object.freeze({ count: 4, coneheadChance: 0.25 }),
      Object.freeze({ count: 5, coneheadChance: 0.35 }),
      Object.freeze({ count: 6, coneheadChance: 0.45 }),
      Object.freeze({ count: 7, coneheadChance: 0.5 }),
    ]),
  }),
  Object.freeze({
    id: 3,
    name: '第 3 关 · 终极尸潮',
    startingSun: 200,
    initialDelay: 10,
    waveRestSeconds: 5.5,
    spawnIntervalBase: 5.5,
    spawnIntervalMin: 3.4,
    waves: Object.freeze([
      Object.freeze({ count: 5, coneheadChance: 0.3 }),
      Object.freeze({ count: 6, coneheadChance: 0.4 }),
      Object.freeze({ count: 7, coneheadChance: 0.5 }),
      Object.freeze({ count: 8, coneheadChance: 0.55 }),
      Object.freeze({ count: 9, coneheadChance: 0.6 }),
    ]),
  }),
]);

export type PlantKind = 'sunflower' | 'peashooter' | 'snowpea' | 'wallnut';
export type ToolSelection = PlantKind | 'shovel' | null;
export type PvzStatus = 'playing' | 'won' | 'lost';

export interface PlantCardDef {
  readonly kind: PlantKind;
  readonly label: string;
  readonly cost: number;
  readonly cooldown: number;
  readonly hp: number;
  readonly sprite: PvzSpriteKey;
}

export const PLANT_CARDS: readonly PlantCardDef[] = Object.freeze([
  {
    kind: 'sunflower',
    label: '向日葵',
    cost: 50,
    cooldown: 5,
    hp: 100,
    sprite: 'plant.sunflower',
  },
  {
    kind: 'peashooter',
    label: '豌豆射手',
    cost: 100,
    cooldown: 5,
    hp: 120,
    sprite: 'plant.peashooter',
  },
  {
    kind: 'snowpea',
    label: '寒冰射手',
    cost: 175,
    cooldown: 6.5,
    hp: 120,
    sprite: 'plant.snowpea',
  },
  {
    kind: 'wallnut',
    label: '坚果墙',
    cost: 50,
    cooldown: 10,
    hp: 450,
    sprite: 'plant.wallnut',
  },
]);

const CARD_BY_KIND = new Map<PlantKind, PlantCardDef>(PLANT_CARDS.map((c) => [c.kind, c]));

const GROUP_SUN = 1 << 10;
const projectileGroup = (row: number) => 1 << row;
const zombieGroup = (row: number) => 1 << (row + 5);

interface PlantData {
  kind: PlantKind;
  row: number;
  col: number;
  hp: number;
  maxHp: number;
  actionTimer: number;
}

interface ZombieData {
  kind: 'normal' | 'conehead';
  row: number;
  hp: number;
  speed: number;
  damagePerSecond: number;
  flashTimer: number;
  slowTimer: number;
}

interface ProjectileData {
  row: number;
  speed: number;
  damage: number;
  slow: boolean;
}

interface SunOrbData {
  value: number;
  targetY: number;
  fallSpeed: number;
  life: number;
}

export const PlantComp = component<PlantData>('PvzPlant');
export const ZombieComp = component<ZombieData>('PvzZombie');
export const ProjectileComp = component<ProjectileData>('PvzProjectile');
export const SunOrbComp = component<SunOrbData>('PvzSunOrb');

export interface PvzHudSnapshot {
  readonly levelId: number;
  readonly levelName: string;
  readonly totalLevels: number;
  readonly hasNextLevel: boolean;
  readonly sun: number;
  readonly wave: number;
  readonly totalWaves: number;
  readonly remainingZombies: number;
  readonly status: PvzStatus;
  readonly selected: ToolSelection;
  readonly timeScale: number;
  readonly paused: boolean;
  readonly cooldowns: Readonly<Record<PlantKind, number>>;
}

export interface PvzGameController {
  readonly engine: Engine;
  readonly scope: Scope;
  getHud(): PvzHudSnapshot;
  selectTool(tool: ToolSelection): void;
  cancelSelection(): void;
  setHover(x: number, y: number, inside: boolean): void;
  handlePrimaryClick(x: number, y: number): boolean;
  setTimeScale(scale: number): void;
  setPaused(paused: boolean): void;
  step(deltaSeconds: number): void;
  dispose(): void;
}

export function cellCenter(row: number, col: number): { x: number; y: number } {
  return {
    x: PVZ_CONFIG.gridX + col * PVZ_CONFIG.cellW + PVZ_CONFIG.cellW / 2,
    y: PVZ_CONFIG.gridY + row * PVZ_CONFIG.cellH + PVZ_CONFIG.cellH / 2,
  };
}

export function pointToCell(x: number, y: number): { row: number; col: number } | null {
  const col = Math.floor((x - PVZ_CONFIG.gridX) / PVZ_CONFIG.cellW);
  const row = Math.floor((y - PVZ_CONFIG.gridY) / PVZ_CONFIG.cellH);
  if (row < 0 || row >= PVZ_CONFIG.rows || col < 0 || col >= PVZ_CONFIG.cols) return null;
  return { row, col };
}

export function createPvzGame(options: {
  sprites: PvzSpriteBank;
  levelId?: number;
  onHudChange?: (hud: PvzHudSnapshot) => void;
  random?: () => number;
}): PvzGameController {
  const { sprites, onHudChange } = options;
  const level =
    PVZ_LEVELS.find((item) => item.id === (options.levelId ?? 1)) ?? PVZ_LEVELS[0]!;
  const rand = options.random ?? Math.random;
  const engine = new Engine({ tickRate: 60, maxSteps: 5 });
  const scope = new Scope();
  const world = engine.world;

  let sun = level.startingSun;
  let wave = 1;
  let status: PvzStatus = 'playing';
  let selected: ToolSelection = null;
  let timeScale = 1;
  let paused = false;
  let skySunTimer = 4.5;
  let spawnTimer = level.initialDelay;
  let zombiesLeftToSpawn = level.waves[0]!.count;
  let hoverCell: { row: number; col: number } | null = null;
  const cooldowns: Record<PlantKind, number> = {
    sunflower: 0,
    peashooter: 0,
    snowpea: 0,
    wallnut: 0,
  };
  const grid: Array<Array<Entity | null>> = Array.from({ length: PVZ_CONFIG.rows }, () =>
    Array.from({ length: PVZ_CONFIG.cols }, () => null),
  );

  // Lawn background tiles & house safety strip.
  const houseStrip = world.create();
  world.set(houseStrip, Position2D, { x: 0, y: 0 });
  world.set(houseStrip, Shape2D, {
    kind: 'rect',
    width: PVZ_CONFIG.gridX,
    height: PVZ_CONFIG.height,
    color: '#2c1d18',
    layer: 0,
  });

  for (let row = 0; row < PVZ_CONFIG.rows; row++) {
    for (let col = 0; col < PVZ_CONFIG.cols; col++) {
      const tile = world.create();
      world.set(tile, Position2D, {
        x: PVZ_CONFIG.gridX + col * PVZ_CONFIG.cellW,
        y: PVZ_CONFIG.gridY + row * PVZ_CONFIG.cellH,
      });
      world.set(tile, Shape2D, {
        kind: 'rect',
        width: PVZ_CONFIG.cellW - 2,
        height: PVZ_CONFIG.cellH - 2,
        color: (row + col) % 2 === 0 ? '#2f7a3e' : '#378c47',
        layer: 0,
      });
    }
  }

  let previewEntity: Entity | null = null;

  const notifyHud = () => {
    onHudChange?.(getHud());
  };

  const getHud = (): PvzHudSnapshot => {
    let aliveCount = 0;
    for (const _ of world.query(ZombieComp)) aliveCount++;
    return Object.freeze({
      levelId: level.id,
      levelName: level.name,
      totalLevels: PVZ_LEVELS.length,
      hasNextLevel: level.id < PVZ_LEVELS.length,
      sun,
      wave,
      totalWaves: level.waves.length,
      remainingZombies: zombiesLeftToSpawn + aliveCount,
      status,
      selected,
      timeScale,
      paused,
      cooldowns: Object.freeze({ ...cooldowns }),
    });
  };

  const syncHoverPreview = () => {
    if (previewEntity && world.isAlive(previewEntity)) {
      world.destroy(previewEntity);
      previewEntity = null;
    }
    if (!hoverCell || !selected || status !== 'playing') return;
    const { row, col } = hoverCell;
    const occupied = grid[row]![col] !== null;
    const center = cellCenter(row, col);

    if (selected === 'shovel') {
      previewEntity = world.create();
      world.set(previewEntity, Position2D, {
        x: PVZ_CONFIG.gridX + col * PVZ_CONFIG.cellW + 4,
        y: PVZ_CONFIG.gridY + row * PVZ_CONFIG.cellH + 4,
      });
      world.set(previewEntity, Shape2D, {
        kind: 'rect',
        width: PVZ_CONFIG.cellW - 10,
        height: PVZ_CONFIG.cellH - 10,
        color: occupied ? '#ef444466' : '#94a3b844',
        layer: 6,
      });
      return;
    }

    const card = CARD_BY_KIND.get(selected)!;
    const canPlace = !occupied && sun >= card.cost && cooldowns[selected] <= 0;
    const ref = sprites[card.sprite];
    previewEntity = world.create();
    world.set(previewEntity, Transform2D, { x: center.x, y: center.y });
    world.set(previewEntity, Sprite2D, {
      image: ref.image,
      ...(ref.frame ? { frame: ref.frame } : {}),
      width: 96,
      height: 96,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 0.55,
      tint: canPlace ? '#bbf7d0' : '#fca5a5',
      layer: 6,
    });
  };

  const spawnSun = (x: number, startY: number, targetY: number, value = 25) => {
    const ref = sprites['item.sun'];
    const orb = world.create();
    world.set(orb, Transform2D, { x, y: startY });
    world.set(orb, Sprite2D, {
      image: ref.image,
      ...(ref.frame ? { frame: ref.frame } : {}),
      width: 66,
      height: 66,
      anchorX: 0.5,
      anchorY: 0.5,
      blendMode: 'additive',
      layer: 8,
    });
    world.set(orb, Collider2D, {
      kind: 'circle',
      radius: 36,
      group: GROUP_SUN,
      mask: 0,
    });
    world.set(orb, SunOrbComp, {
      value,
      targetY,
      fallSpeed: 76,
      life: 10,
    });
  };

  const spawnZombie = (row: number, kind: 'normal' | 'conehead') => {
    const y = PVZ_CONFIG.gridY + row * PVZ_CONFIG.cellH + PVZ_CONFIG.cellH / 2;
    const ref = sprites[kind === 'conehead' ? 'zombie.conehead' : 'zombie.normal'];
    const z = world.create();
    world.set(z, Transform2D, { x: PVZ_CONFIG.width - 18, y });
    world.set(z, Sprite2D, {
      image: ref.image,
      ...(ref.frame ? { frame: ref.frame } : {}),
      width: 102,
      height: kind === 'conehead' ? 114 : 108,
      anchorX: 0.5,
      anchorY: 0.55,
      flipX: true,
      layer: 3,
    });
    world.set(z, Collider2D, {
      kind: 'rect',
      width: 52,
      height: 84,
      offsetX: -26,
      offsetY: -44,
      group: zombieGroup(row),
      mask: projectileGroup(row),
    });
    world.set(z, ZombieComp, {
      kind,
      row,
      hp: kind === 'conehead' ? 220 : 110,
      speed: kind === 'conehead' ? 16.5 : 20,
      damagePerSecond: 24,
      flashTimer: 0,
      slowTimer: 0,
    });
  };

  const spawnProjectile = (row: number, x: number, y: number, slow: boolean) => {
    const ref = sprites[slow ? 'projectile.snowpea' : 'projectile.pea'];
    const p = world.create();
    world.set(p, Transform2D, { x, y });
    world.set(p, Sprite2D, {
      image: ref.image,
      ...(ref.frame ? { frame: ref.frame } : {}),
      width: 32,
      height: 32,
      anchorX: 0.5,
      anchorY: 0.5,
      layer: 5,
    });
    world.set(p, Collider2D, {
      kind: 'circle',
      radius: 14,
      group: projectileGroup(row),
      mask: zombieGroup(row),
    });
    world.set(p, ProjectileComp, {
      row,
      speed: 380,
      damage: 25,
      slow,
    });
  };

  const placePlant = (kind: PlantKind, row: number, col: number): boolean => {
    const card = CARD_BY_KIND.get(kind)!;
    if (grid[row]![col] !== null || sun < card.cost || cooldowns[kind] > 0) return false;
    sun -= card.cost;
    cooldowns[kind] = card.cooldown;
    const center = cellCenter(row, col);
    const ref = sprites[card.sprite];
    const entity = world.create();
    world.set(entity, Transform2D, { x: center.x, y: center.y });
    world.set(entity, Sprite2D, {
      image: ref.image,
      ...(ref.frame ? { frame: ref.frame } : {}),
      width: 96,
      height: 96,
      anchorX: 0.5,
      anchorY: 0.5,
      layer: 2,
    });
    world.set(entity, PlantComp, {
      kind,
      row,
      col,
      hp: card.hp,
      maxHp: card.hp,
      actionTimer: kind === 'sunflower' ? 3.5 : 0.9,
    });
    grid[row]![col] = entity;
    selected = null;
    syncHoverPreview();
    notifyHud();
    return true;
  };

  engine.addSystem(
    {
      id: 'pvz:rules',
      phase: 'fixed',
      update({ delta }) {
        if (paused || status !== 'playing') return;
        const dt = delta * timeScale;
        if (dt <= 0) return;

        // 1. Card cooldowns & natural sky sun.
        let hudDirty = false;
        for (const card of PLANT_CARDS) {
          if (cooldowns[card.kind] > 0) {
            cooldowns[card.kind] = Math.max(0, cooldowns[card.kind] - dt);
            hudDirty = true;
          }
        }
        skySunTimer -= dt;
        if (skySunTimer <= 0) {
          skySunTimer = 6.0;
          const x = PVZ_CONFIG.gridX + 40 + rand() * (PVZ_CONFIG.cols * PVZ_CONFIG.cellW - 80);
          const targetY =
            PVZ_CONFIG.gridY + 40 + rand() * (PVZ_CONFIG.rows * PVZ_CONFIG.cellH - 80);
          spawnSun(x, 12, targetY, 25);
        }

        // 2. Wave spawner.
        const aliveZombies = [...world.query(ZombieComp)];
        const currentWave = level.waves[wave - 1]!;
        if (zombiesLeftToSpawn > 0) {
          spawnTimer -= dt;
          if (spawnTimer <= 0) {
            const row = Math.min(PVZ_CONFIG.rows - 1, Math.floor(rand() * PVZ_CONFIG.rows));
            spawnZombie(row, rand() < currentWave.coneheadChance ? 'conehead' : 'normal');
            zombiesLeftToSpawn--;
            spawnTimer = Math.max(
              level.spawnIntervalMin,
              level.spawnIntervalBase - (wave - 1) * 0.65,
            );
            hudDirty = true;
          }
        } else if (aliveZombies.length === 0) {
          if (wave < level.waves.length) {
            wave++;
            zombiesLeftToSpawn = level.waves[wave - 1]!.count;
            spawnTimer = level.waveRestSeconds;
            hudDirty = true;
          } else {
            status = 'won';
            selected = null;
            syncHoverPreview();
            notifyHud();
            return;
          }
        }

        // 3. Sun orb falling & expiration.
        for (const entity of world.query(SunOrbComp, Transform2D)) {
          const orb = world.require(entity, SunOrbComp);
          const tf = world.require(entity, Transform2D);
          if (tf.y < orb.targetY) tf.y = Math.min(orb.targetY, tf.y + orb.fallSpeed * dt);
          orb.life -= dt;
          if (orb.life <= 0) world.destroy(entity);
        }

        // Track which rows have zombies ahead of a plant.
        const zombieMaxXByRow = new Array<number>(PVZ_CONFIG.rows).fill(-1);
        for (const zEntity of aliveZombies) {
          const z = world.require(zEntity, ZombieComp);
          const ztf = world.require(zEntity, Transform2D);
          if (ztf.x > zombieMaxXByRow[z.row]!) zombieMaxXByRow[z.row] = ztf.x;
        }

        // 4. Plant actions (sun production / pea shooting).
        for (const pEntity of world.query(PlantComp, Transform2D)) {
          const plant = world.require(pEntity, PlantComp);
          const tf = world.require(pEntity, Transform2D);
          if (plant.kind === 'wallnut') {
            const sprite = world.require(pEntity, Sprite2D);
            if (plant.hp < plant.maxHp * 0.45) sprite.tint = '#b45309';
            else delete sprite.tint;
            continue;
          }
          plant.actionTimer -= dt;
          if (plant.actionTimer > 0) continue;
          if (plant.kind === 'sunflower') {
            plant.actionTimer = 7.0;
            spawnSun(tf.x + (rand() - 0.5) * 26, tf.y - 16, tf.y + 18, 25);
          } else if (zombieMaxXByRow[plant.row]! > tf.x) {
            plant.actionTimer = 1.45;
            spawnProjectile(plant.row, tf.x + 36, tf.y - 10, plant.kind === 'snowpea');
          } else {
            plant.actionTimer = 0.25;
          }
        }

        // 5. Projectile movement.
        for (const bEntity of world.query(ProjectileComp, Transform2D)) {
          const proj = world.require(bEntity, ProjectileComp);
          const tf = world.require(bEntity, Transform2D);
          tf.x += proj.speed * dt;
          if (tf.x > PVZ_CONFIG.width + 20) world.destroy(bEntity);
        }

        // 6. Projectile vs Zombie collisions via engine 2D collision detector.
        const deadProjectiles = new Set<Entity>();
        for (const pair of detectCollisions(world)) {
          const aProj = world.has(pair.a, ProjectileComp);
          const bProj = world.has(pair.b, ProjectileComp);
          if (aProj === bProj) continue;
          const projEntity = aProj ? pair.a : pair.b;
          const zombieEntity = aProj ? pair.b : pair.a;
          if (deadProjectiles.has(projEntity) || !world.isAlive(zombieEntity)) continue;
          const proj = world.require(projEntity, ProjectileComp);
          const zombie = world.require(zombieEntity, ZombieComp);
          deadProjectiles.add(projEntity);
          zombie.hp -= proj.damage;
          zombie.flashTimer = 0.1;
          if (proj.slow) zombie.slowTimer = 3.5;
          if (zombie.hp <= 0) {
            world.destroy(zombieEntity);
            hudDirty = true;
          }
        }
        for (const p of deadProjectiles) world.destroy(p);

        // 7. Zombie movement, eating plants, visual tint feedback & defeat check.
        for (const zEntity of world.query(ZombieComp, Transform2D, Sprite2D)) {
          const zombie = world.require(zEntity, ZombieComp);
          const ztf = world.require(zEntity, Transform2D);
          const sprite = world.require(zEntity, Sprite2D);

          if (zombie.flashTimer > 0) zombie.flashTimer = Math.max(0, zombie.flashTimer - dt);
          if (zombie.slowTimer > 0) zombie.slowTimer = Math.max(0, zombie.slowTimer - dt);
          if (zombie.flashTimer > 0) sprite.tint = '#ffffff';
          else if (zombie.slowTimer > 0) sprite.tint = '#7dd3fc';
          else delete sprite.tint;

          // Check if blocked by a plant in the same row.
          let targetPlant: Entity | null = null;
          for (let col = PVZ_CONFIG.cols - 1; col >= 0; col--) {
            const pEntity = grid[zombie.row]![col];
            if (!pEntity || !world.isAlive(pEntity)) {
              grid[zombie.row]![col] = null;
              continue;
            }
            const ptf = world.require(pEntity, Transform2D);
            if (ztf.x - ptf.x <= 48 && ztf.x - ptf.x >= -18) {
              targetPlant = pEntity;
              break;
            }
          }

          if (targetPlant) {
            const plant = world.require(targetPlant, PlantComp);
            const dps = zombie.slowTimer > 0 ? zombie.damagePerSecond * 0.5 : zombie.damagePerSecond;
            plant.hp -= dps * dt;
            if (plant.hp <= 0) {
              grid[plant.row]![plant.col] = null;
              world.destroy(targetPlant);
              syncHoverPreview();
            }
          } else {
            const moveSpeed = zombie.slowTimer > 0 ? zombie.speed * 0.5 : zombie.speed;
            ztf.x -= moveSpeed * dt;
            if (ztf.x < PVZ_CONFIG.gridX - 18) {
              status = 'lost';
              selected = null;
              syncHoverPreview();
              notifyHud();
              return;
            }
          }
        }

        if (hudDirty) notifyHud();
      },
    },
    scope,
  );

  engine.start();
  notifyHud();

  return {
    engine,
    scope,
    getHud,
    selectTool(tool) {
      if (status !== 'playing') return;
      selected = selected === tool ? null : tool;
      syncHoverPreview();
      notifyHud();
    },
    cancelSelection() {
      if (selected === null) return;
      selected = null;
      syncHoverPreview();
      notifyHud();
    },
    setHover(x, y, inside) {
      const next = inside ? pointToCell(x, y) : null;
      if (hoverCell?.row === next?.row && hoverCell?.col === next?.col) return;
      hoverCell = next;
      syncHoverPreview();
    },
    handlePrimaryClick(x, y) {
      if (status !== 'playing' || paused) return false;
      // 1. Prioritize collecting sun orbs via engine spatial queryPoint().
      const suns = queryPoint(world, x, y, { mask: GROUP_SUN });
      if (suns.length > 0) {
        for (const orbEntity of suns) {
          if (!world.isAlive(orbEntity)) continue;
          const orb = world.require(orbEntity, SunOrbComp);
          sun += orb.value;
          world.destroy(orbEntity);
        }
        syncHoverPreview();
        notifyHud();
        return true;
      }

      // 2. Otherwise plant or shovel on lawn cell.
      const cell = pointToCell(x, y);
      if (!cell || !selected) return false;
      if (selected === 'shovel') {
        const existing = grid[cell.row]![cell.col];
        if (!existing) return false;
        grid[cell.row]![cell.col] = null;
        if (world.isAlive(existing)) world.destroy(existing);
        selected = null;
        syncHoverPreview();
        notifyHud();
        return true;
      }
      return placePlant(selected, cell.row, cell.col);
    },
    setTimeScale(scale) {
      if (!Number.isFinite(scale) || scale <= 0) return;
      timeScale = scale;
      notifyHud();
    },
    setPaused(value) {
      paused = value;
      notifyHud();
    },
    step(deltaSeconds) {
      engine.advance(deltaSeconds);
    },
    dispose() {
      scope.dispose();
      engine.dispose();
    },
  };
}
