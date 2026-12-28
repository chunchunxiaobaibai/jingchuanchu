import { World, type Entity } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  ActiveCamera3D,
  AmbientLight3D,
  Billboard3D,
  Camera3D,
  Collider3D,
  DirectionalLight3D,
  Mesh3D,
  Transform3D,
  createBoxGeometry,
  createCylinderGeometry,
  createPlaneGeometry,
  createSphereGeometry,
  instantiateGltf,
  moveAndSlide3D,
  parseGlb,
  raycast3D,
  type GltfSceneData,
  type Material3D,
  type MeshGeometry,
  type Vec3,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';
import type { SoundEvent } from './audio.js';

// 碰撞分层掩码
export const GROUP_WORLD = 1 << 0;
export const GROUP_PLAYER = 1 << 1;
export const GROUP_CORE = 1 << 2;
export const GROUP_ENEMY = 1 << 3;
export const GROUP_BOSS = 1 << 4;
export const GROUP_GATE = 1 << 5;
export const GROUP_BOUNDARY = 1 << 6;

export type GamePhase = 'menu' | 'playing' | 'paused' | 'level-clear' | 'victory' | 'gameover';

export interface PlayerInput {
  readonly forward?: number;
  readonly right?: number;
  readonly jumpPressed?: boolean;
  readonly dashPressed?: boolean;
  readonly firePressed?: boolean;
  readonly cameraYawDelta?: number;
  readonly cameraPitchDelta?: number;
  readonly cameraZoomDelta?: number;
}

export interface StarlightGameOptions {
  readonly glowImage?: CanvasImageSource;
  readonly onSound?: (event: SoundEvent) => void;
}

export interface FireResult {
  readonly fired: boolean;
  readonly hit: boolean;
  readonly hitKind?: 'drone' | 'boss' | 'world';
  readonly targetId?: number;
  readonly damage?: number;
  readonly crit?: boolean;
  readonly killed?: boolean;
  readonly distance?: number;
  readonly hitPoint?: Vec3;
}

export interface ScreenMarker {
  readonly id: string;
  readonly kind: 'drone' | 'boss' | 'gate';
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly hp?: number;
  readonly maxHp?: number;
  readonly accent?: string;
}

export interface ScreenPopup {
  readonly id: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly alpha: number;
  readonly scale: number;
}

export interface HudState {
  readonly phase: GamePhase;
  readonly levelIndex: number;
  readonly totalLevels: number;
  readonly levelName: string;
  readonly levelSubtitle: string;
  readonly objectiveText: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly score: number;
  readonly highScore: number;
  readonly combo: number;
  readonly comboTimer: number;
  readonly coresCollected: number;
  readonly coresTarget: number;
  readonly dronesDestroyed: number;
  readonly dronesTarget: number;
  readonly gateActive: boolean;
  readonly bossActive: boolean;
  readonly bossHp: number;
  readonly bossMaxHp: number;
  readonly bossPhase: 1 | 2;
  readonly bossName: string;
  readonly dashCooldownRatio: number;
  readonly jumpsRemaining: number;
  readonly invulnerable: boolean;
  readonly elapsedTime: number;
  readonly entityCount: number;
  readonly markers: readonly ScreenMarker[];
  readonly popups: readonly ScreenPopup[];
}

export interface LevelSummary {
  readonly index: number;
  readonly name: string;
  readonly subtitle: string;
  readonly description: string;
}

interface PillarSpec {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly color: string;
}

interface PlatformSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly color: string;
}

interface CoreSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly color: string;
  readonly glow: string;
  readonly kind: 'star' | 'shield';
}

interface DroneSpec {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly anchorZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly speed: number;
  readonly phase: number;
  readonly hp: number;
  readonly fireInterval: number;
}

interface LaserBarrierSpec {
  readonly axis: 'x' | 'z';
  readonly centerX: number;
  readonly centerZ: number;
  readonly length: number;
  readonly sweepRange: number;
  readonly sweepSpeed: number;
  readonly phase: number;
  readonly height: number;
}

interface LevelDefinition {
  readonly index: number;
  readonly name: string;
  readonly subtitle: string;
  readonly description: string;
  readonly arenaHalf: number;
  readonly playerSpawn: Vec3;
  readonly coresTarget: number;
  readonly dronesTarget: number;
  readonly hasWarpGate: boolean;
  readonly warpGatePos: Vec3;
  readonly hasBoss: boolean;
  readonly bossMaxHp: number;
  readonly bossName: string;
  readonly skyColor: string;
  readonly groundColor: string;
  readonly tileColors: readonly [string, string];
  readonly accentColor: string;
  readonly pillars: readonly PillarSpec[];
  readonly platforms: readonly PlatformSpec[];
  readonly cores: readonly CoreSpec[];
  readonly drones: readonly DroneSpec[];
  readonly lasers: readonly LaserBarrierSpec[];
}

interface CoreEntity {
  readonly id: number;
  readonly kind: 'star' | 'shield';
  readonly entity: Entity;
  readonly billboard: Entity;
  readonly baseY: number;
  readonly phase: number;
  readonly color: string;
  readonly glow: string;
  collected: boolean;
  respawnTimer: number;
}

interface DroneEntity {
  readonly id: number;
  readonly entity: Entity;
  readonly visor: Entity;
  readonly wingL: Entity;
  readonly wingR: Entity;
  readonly billboard: Entity;
  readonly material: Material3D;
  readonly baseColor: string;
  readonly spec: DroneSpec;
  hp: number;
  readonly maxHp: number;
  alive: boolean;
  hitFlashTimer: number;
  fireCooldown: number;
  orbitAngle: number;
}

interface LaserBarrierEntity {
  readonly entity: Entity;
  readonly capA: Entity;
  readonly capB: Entity;
  readonly spec: LaserBarrierSpec;
  x: number;
  z: number;
}

interface BossEntity {
  readonly root: Entity;
  readonly glbEntities: readonly Entity[];
  readonly auraDome: Entity;
  readonly glowBillboard: Entity;
  readonly coreMaterial: Material3D | undefined;
  readonly baseColor: string;
  hp: number;
  readonly maxHp: number;
  alive: boolean;
  hitFlashTimer: number;
  fireCooldown: number;
  phase: 1 | 2;
  orbitTime: number;
}

interface WarpGateEntity {
  readonly pedestal: Entity;
  readonly root: Entity;
  readonly glbEntities: readonly Entity[];
  readonly dome: Entity;
  readonly domeMaterial: Material3D;
  readonly glowBillboard: Entity;
  readonly glowComponent: { tint?: string; opacity?: number };
  readonly position: Vec3;
  active: boolean;
}

interface EnemyProjectile {
  readonly entity: Entity;
  readonly billboard: Entity;
  vx: number;
  vy: number;
  vz: number;
  ttl: number;
}

interface TransientFx {
  readonly entity: Entity;
  ttl: number;
  readonly maxTtl: number;
  readonly kind: 'beam' | 'spark';
  readonly expandSpeed: number;
  readonly initialSize: number;
}

interface FloatingPopup {
  readonly id: number;
  readonly text: string;
  readonly color: string;
  x: number;
  y: number;
  z: number;
  age: number;
  readonly duration: number;
}

export const LEVEL_SUMMARIES: readonly LevelSummary[] = [
  {
    index: 0,
    name: '第一关 · 霓虹前哨',
    subtitle: 'NEON OUTPOST',
    description: '收集 5 枚星核并击毁 3 架哨兵无人机，激活 GLB 跃迁门。',
  },
  {
    index: 1,
    name: '第二关 · 量子矩阵',
    subtitle: 'QUANTUM MATRIX',
    description: '闪避扫描激光屏障，收集 6 枚星核并消灭 5 架高速哨兵。',
  },
  {
    index: 2,
    name: '第三关 · 星核终局',
    subtitle: 'STARLIGHT NEXUS',
    description: '击破 3D GLB 守护核心 Boss，同时利用护盾核与双段跳周旋。',
  },
];

const LEVEL_DEFINITIONS: readonly LevelDefinition[] = [
  {
    index: 0,
    name: '第一关 · 霓虹前哨',
    subtitle: 'NEON OUTPOST',
    description: '收集 5 枚星核并击毁 3 架哨兵无人机，进入跃迁门。',
    arenaHalf: 13.0,
    playerSpawn: { x: 0, y: 0.85, z: 9.2 },
    coresTarget: 5,
    dronesTarget: 3,
    hasWarpGate: true,
    warpGatePos: { x: 0, y: 1.9, z: -9.4 },
    hasBoss: false,
    bossMaxHp: 0,
    bossName: '',
    skyColor: '#070d1f',
    groundColor: '#131d36',
    tileColors: ['#1b2d52', '#172544'],
    accentColor: '#38bdf8',
    pillars: [
      { x: -6.0, z: -4.2, height: 3.8, color: '#0ea5e9' },
      { x: 6.0, z: -4.2, height: 3.8, color: '#0ea5e9' },
      { x: -6.0, z: 3.8, height: 3.4, color: '#14b8a6' },
      { x: 6.0, z: 3.8, height: 3.4, color: '#14b8a6' },
    ],
    platforms: [
      { x: 0, y: 0.55, z: 1.8, width: 3.2, depth: 3.2, color: '#6366f1' },
      { x: -7.8, y: 0.85, z: -0.2, width: 2.8, depth: 2.8, color: '#3b82f6' },
      { x: 7.8, y: 0.85, z: -0.2, width: 2.8, depth: 2.8, color: '#3b82f6' },
    ],
    cores: [
      { x: 0, y: 1.65, z: 1.8, color: '#38bdf8', glow: '#7dd3fc', kind: 'star' },
      { x: -7.8, y: 1.95, z: -0.2, color: '#f59e0b', glow: '#fde68a', kind: 'star' },
      { x: 7.8, y: 1.95, z: -0.2, color: '#10b981', glow: '#6ee7b7', kind: 'star' },
      { x: -8.6, y: 1.15, z: -7.4, color: '#a855f7', glow: '#d8b4fe', kind: 'star' },
      { x: 8.6, y: 1.15, z: -7.4, color: '#f43f5e', glow: '#fda4af', kind: 'star' },
    ],
    drones: [
      {
        anchorX: 0,
        anchorY: 2.35,
        anchorZ: -2.6,
        radiusX: 3.2,
        radiusZ: 1.8,
        speed: 0.85,
        phase: 0,
        hp: 50,
        fireInterval: 3.2,
      },
      {
        anchorX: -5.4,
        anchorY: 2.5,
        anchorZ: -5.6,
        radiusX: 2.4,
        radiusZ: 2.2,
        speed: 0.95,
        phase: 2.1,
        hp: 50,
        fireInterval: 3.5,
      },
      {
        anchorX: 5.4,
        anchorY: 2.5,
        anchorZ: -5.6,
        radiusX: 2.4,
        radiusZ: 2.2,
        speed: 0.95,
        phase: 4.2,
        hp: 50,
        fireInterval: 3.5,
      },
    ],
    lasers: [],
  },
  {
    index: 1,
    name: '第二关 · 量子矩阵',
    subtitle: 'QUANTUM MATRIX',
    description: '收集 6 枚星核并消灭 5 架哨兵无人机，注意跳跃躲避扫描激光屏障。',
    arenaHalf: 13.5,
    playerSpawn: { x: 0, y: 0.85, z: 10.2 },
    coresTarget: 6,
    dronesTarget: 5,
    hasWarpGate: true,
    warpGatePos: { x: 0, y: 1.9, z: -10.0 },
    hasBoss: false,
    bossMaxHp: 0,
    bossName: '',
    skyColor: '#0c0820',
    groundColor: '#191433',
    tileColors: ['#2a1f4d', '#221840'],
    accentColor: '#a855f7',
    pillars: [
      { x: -6.8, z: -5.0, height: 4.0, color: '#a855f7' },
      { x: 6.8, z: -5.0, height: 4.0, color: '#a855f7' },
      { x: -6.8, z: 4.6, height: 3.6, color: '#ec4899' },
      { x: 6.8, z: 4.6, height: 3.6, color: '#ec4899' },
      { x: 0, z: -2.0, height: 3.2, color: '#6366f1' },
    ],
    platforms: [
      { x: -4.2, y: 0.75, z: 1.0, width: 2.8, depth: 2.8, color: '#8b5cf6' },
      { x: 4.2, y: 0.75, z: 1.0, width: 2.8, depth: 2.8, color: '#8b5cf6' },
      { x: 0, y: 1.15, z: -5.8, width: 3.0, depth: 3.0, color: '#ec4899' },
    ],
    cores: [
      { x: -4.2, y: 1.85, z: 1.0, color: '#38bdf8', glow: '#7dd3fc', kind: 'star' },
      { x: 4.2, y: 1.85, z: 1.0, color: '#fbbf24', glow: '#fde68a', kind: 'star' },
      { x: 0, y: 2.25, z: -5.8, color: '#f472b6', glow: '#fbcfe8', kind: 'star' },
      { x: -9.6, y: 1.2, z: -2.4, color: '#34d399', glow: '#a7f3d0', kind: 'star' },
      { x: 9.6, y: 1.2, z: -2.4, color: '#c084fc', glow: '#e9d5ff', kind: 'star' },
      { x: 0, y: 1.2, z: 5.8, color: '#fb7185', glow: '#fecdd3', kind: 'star' },
    ],
    drones: [
      {
        anchorX: -4.5,
        anchorY: 2.55,
        anchorZ: -1.8,
        radiusX: 2.5,
        radiusZ: 2.5,
        speed: 1.25,
        phase: 0.2,
        hp: 50,
        fireInterval: 2.6,
      },
      {
        anchorX: 4.5,
        anchorY: 2.55,
        anchorZ: -1.8,
        radiusX: 2.5,
        radiusZ: 2.5,
        speed: 1.25,
        phase: 1.9,
        hp: 50,
        fireInterval: 2.6,
      },
      {
        anchorX: -7.8,
        anchorY: 2.7,
        anchorZ: -7.5,
        radiusX: 2.2,
        radiusZ: 1.8,
        speed: 1.35,
        phase: 3.1,
        hp: 50,
        fireInterval: 2.8,
      },
      {
        anchorX: 7.8,
        anchorY: 2.7,
        anchorZ: -7.5,
        radiusX: 2.2,
        radiusZ: 1.8,
        speed: 1.35,
        phase: 4.6,
        hp: 50,
        fireInterval: 2.8,
      },
      {
        anchorX: 0,
        anchorY: 3.0,
        anchorZ: -6.8,
        radiusX: 3.8,
        radiusZ: 1.6,
        speed: 1.4,
        phase: 5.4,
        hp: 50,
        fireInterval: 2.4,
      },
    ],
    lasers: [
      {
        axis: 'x',
        centerX: 0,
        centerZ: 3.2,
        length: 11.5,
        sweepRange: 3.4,
        sweepSpeed: 1.35,
        phase: 0,
        height: 0.72,
      },
      {
        axis: 'x',
        centerX: 0,
        centerZ: -4.2,
        length: 11.5,
        sweepRange: 3.2,
        sweepSpeed: 1.55,
        phase: Math.PI,
        height: 0.72,
      },
    ],
  },
  {
    index: 2,
    name: '第三关 · 星核终局',
    subtitle: 'STARLIGHT NEXUS',
    description: '击败 GLB 守护核心 Boss！拾取绿色护盾核可恢复生命并获得连击加分。',
    arenaHalf: 14.0,
    playerSpawn: { x: 0, y: 0.85, z: 10.6 },
    coresTarget: 0,
    dronesTarget: 0,
    hasWarpGate: false,
    warpGatePos: { x: 0, y: 1.9, z: -10.0 },
    hasBoss: true,
    bossMaxHp: 200,
    bossName: '星核守护者 · APEX-09',
    skyColor: '#120718',
    groundColor: '#1d1229',
    tileColors: ['#311842', '#261436'],
    accentColor: '#f43f5e',
    pillars: [
      { x: -8.2, z: -6.4, height: 4.2, color: '#f43f5e' },
      { x: 8.2, z: -6.4, height: 4.2, color: '#f43f5e' },
      { x: -8.2, z: 5.4, height: 3.6, color: '#fb923c' },
      { x: 8.2, z: 5.4, height: 3.6, color: '#fb923c' },
    ],
    platforms: [
      { x: -8.6, y: 0.8, z: -0.6, width: 3.0, depth: 3.0, color: '#10b981' },
      { x: 8.6, y: 0.8, z: -0.6, width: 3.0, depth: 3.0, color: '#10b981' },
      { x: 0, y: 0.7, z: 5.0, width: 3.4, depth: 2.6, color: '#f59e0b' },
    ],
    cores: [
      { x: -8.6, y: 1.9, z: -0.6, color: '#10b981', glow: '#6ee7b7', kind: 'shield' },
      { x: 8.6, y: 1.9, z: -0.6, color: '#10b981', glow: '#6ee7b7', kind: 'shield' },
      { x: 0, y: 1.75, z: 5.0, color: '#38bdf8', glow: '#7dd3fc', kind: 'shield' },
    ],
    drones: [
      {
        anchorX: 0,
        anchorY: 2.6,
        anchorZ: -3.2,
        radiusX: 5.8,
        radiusZ: 5.2,
        speed: 0.95,
        phase: 0,
        hp: 50,
        fireInterval: 3.0,
      },
      {
        anchorX: 0,
        anchorY: 2.8,
        anchorZ: -3.2,
        radiusX: 5.8,
        radiusZ: 5.2,
        speed: 0.95,
        phase: (Math.PI * 2) / 3,
        hp: 50,
        fireInterval: 3.2,
      },
      {
        anchorX: 0,
        anchorY: 2.6,
        anchorZ: -3.2,
        radiusX: 5.8,
        radiusZ: 5.2,
        speed: 0.95,
        phase: (Math.PI * 4) / 3,
        hp: 50,
        fireInterval: 3.4,
      },
    ],
    lasers: [],
  },
];

const DEFAULT_CAMERA = { yaw: 0, pitch: 0.34, distance: 10.6 } as const;
const MOVE_SPEED = 7.4;
const JUMP_SPEED = 9.0;
const DOUBLE_JUMP_SPEED = 8.4;
const GRAVITY = 22.0;
const DASH_SPEED = 19.5;
const DASH_DURATION = 0.18;
const DASH_COOLDOWN = 1.1;
const INVULN_DURATION = 0.85;
const FIRE_COOLDOWN = 0.12;
const COMBO_DECAY = 4.6;
const BASE_LASER_DAMAGE = 25;
const CRIT_BONUS_DAMAGE = 10;
const PLAYER_MAX_HP = 5;

/**
 * 构造符合 glTF 2.0 / GLB 规范的内存二进制 3D 模型（双棱晶核心 + 皇冠 + 双翼节点），
 * 供 `parseGlb` + `instantiateGltf` 直接解析与实例化，无需外部模型文件。
 */
export function buildCrystalAssetGlb(variant: 'gate' | 'boss'): Uint8Array {
  const r = variant === 'boss' ? 1.15 : 0.78;
  const h = variant === 'boss' ? 1.65 : 1.38;
  const T = [0, h, 0] as const;
  const B = [0, -h, 0] as const;
  const E0 = [r, 0, 0] as const;
  const E1 = [0, 0, -r] as const;
  const E2 = [-r, 0, 0] as const;
  const E3 = [0, 0, r] as const;

  const faces = [
    [E0, E1, T],
    [E1, E2, T],
    [E2, E3, T],
    [E3, E0, T],
    [E1, E0, B],
    [E2, E1, B],
    [E3, E2, B],
    [E0, E3, B],
  ] as const;

  const vertexCount = faces.length * 3;
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint16Array(vertexCount);
  let pOff = 0;
  for (let f = 0; f < faces.length; f++) {
    const tri = faces[f]!;
    for (let v = 0; v < 3; v++) {
      const pt = tri[v]!;
      positions[pOff++] = pt[0];
      positions[pOff++] = pt[1];
      positions[pOff++] = pt[2];
      indices[f * 3 + v] = f * 3 + v;
    }
  }

  const posBytes = positions.byteLength;
  const idxBytes = indices.byteLength;
  const binRawLength = posBytes + idxBytes;
  const binPaddedLength = Math.ceil(binRawLength / 4) * 4;

  const sinHalf45 = Math.sin(Math.PI / 8);
  const cosHalf45 = Math.cos(Math.PI / 8);
  const wingOffset = variant === 'boss' ? 1.85 : 1.18;

  const primaryColor =
    variant === 'boss' ? [0.96, 0.24, 0.44, 1.0] : [0.22, 0.78, 0.98, 1.0];
  const crownColor =
    variant === 'boss' ? [0.99, 0.76, 0.22, 1.0] : [0.98, 0.82, 0.28, 1.0];
  const wingColor =
    variant === 'boss' ? [0.76, 0.28, 0.98, 1.0] : [0.22, 0.92, 0.68, 1.0];

  const gltfJson = {
    asset: { version: '2.0', generator: 'jingchuanchu-starlight-3d' },
    scene: 0,
    scenes: [{ name: variant === 'boss' ? 'GuardianBoss' : 'WarpGate', nodes: [0] }],
    nodes: [
      {
        name: variant === 'boss' ? 'BossCore' : 'GateCore',
        mesh: 0,
        children: [1, 2, 3],
      },
      {
        name: 'UpperCrown',
        mesh: 1,
        translation: [0, h * 1.18, 0],
        rotation: [0, sinHalf45, 0, cosHalf45],
        scale: [0.42, 0.42, 0.42],
      },
      {
        name: 'LeftPylon',
        mesh: 2,
        translation: [-wingOffset, 0.15, 0],
        scale: [0.36, 0.64, 0.36],
      },
      {
        name: 'RightPylon',
        mesh: 2,
        translation: [wingOffset, 0.15, 0],
        scale: [0.36, 0.64, 0.36],
      },
    ],
    meshes: [
      {
        name: 'PrimaryCrystal',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }],
      },
      {
        name: 'CrownCrystal',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 1, mode: 4 }],
      },
      {
        name: 'WingCrystal',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 2, mode: 4 }],
      },
    ],
    materials: [
      { name: 'PrimaryMat', pbrMetallicRoughness: { baseColorFactor: primaryColor } },
      { name: 'CrownMat', pbrMetallicRoughness: { baseColorFactor: crownColor } },
      { name: 'WingMat', pbrMetallicRoughness: { baseColorFactor: wingColor } },
    ],
    buffers: [{ byteLength: binRawLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes },
      { buffer: 0, byteOffset: posBytes, byteLength: idxBytes },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: vertexCount, type: 'SCALAR' },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltfJson));
  const jsonPaddedLength = Math.ceil(jsonRaw.byteLength / 4) * 4;
  const totalLength = 12 + 8 + jsonPaddedLength + 8 + binPaddedLength;

  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);

  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);

  let offset = 12;
  view.setUint32(offset, jsonPaddedLength, true);
  view.setUint32(offset + 4, 0x4e4f534a, true); // 'JSON'
  offset += 8;
  glb.set(jsonRaw, offset);
  glb.fill(0x20, offset + jsonRaw.byteLength, offset + jsonPaddedLength);
  offset += jsonPaddedLength;

  view.setUint32(offset, binPaddedLength, true);
  view.setUint32(offset + 4, 0x004e4942, true); // 'BIN\0'
  offset += 8;
  glb.set(new Uint8Array(positions.buffer, positions.byteOffset, posBytes), offset);
  glb.set(new Uint8Array(indices.buffer, indices.byteOffset, idxBytes), offset + posBytes);

  return glb;
}

/**
 * 纯逻辑 3D 动作竞技场游戏引擎（无浏览器/DOM 硬依赖，可直接在 Node 单元测试中运行）。
 */
export class StarlightGame {
  private readonly glowImage: CanvasImageSource | undefined;
  private readonly onSound: ((event: SoundEvent) => void) | undefined;

  // 共享基础几何体，使大量相同图元的静态与动态实体自动进入 GPU Instancing 合批
  private readonly unitBox: MeshGeometry = createBoxGeometry(1, 1, 1);
  private readonly playerBodyBox: MeshGeometry = createBoxGeometry(0.84, 1.38, 0.84);
  private readonly unitCylinder: MeshGeometry = createCylinderGeometry(0.5, 0.5, 1, 18);
  private readonly unitSphere: MeshGeometry = createSphereGeometry(0.5, 18, 12);
  private readonly domeSphere: MeshGeometry = createSphereGeometry(1, 22, 16);
  private readonly groundPlane: MeshGeometry = createPlaneGeometry(32, 32, 1, 1);

  private readonly gateGlbScene: GltfSceneData = parseGlb(buildCrystalAssetGlb('gate'));
  private readonly bossGlbScene: GltfSceneData = parseGlb(buildCrystalAssetGlb('boss'));

  private _world: World = new World();
  private _camera: Camera3D = new Camera3D({
    x: 0,
    y: 5.0,
    z: 18.0,
    targetX: 0,
    targetY: 1.5,
    targetZ: 0,
    fov: (54 * Math.PI) / 180,
    near: 0.1,
    far: 220,
  });

  private phase: GamePhase = 'menu';
  private levelIndex = 0;
  private currentLevel: LevelDefinition = LEVEL_DEFINITIONS[0]!;

  // 玩家实体与物理/战斗状态
  private player!: Entity;
  private playerHaloPivot!: Entity;
  private playerShieldDome!: Entity;
  private playerShieldMat!: Material3D;
  private velY = 0;
  private grounded = false;
  private jumpsRemaining = 2;
  private dashTimer = 0;
  private dashCooldown = 0;
  private dashDirX = 0;
  private dashDirZ = -1;
  private lastMoveDirX = 0;
  private lastMoveDirZ = -1;
  private invulnTimer = 0;
  private fireCooldown = 0;

  // 轨道相机状态
  private yaw: number = DEFAULT_CAMERA.yaw;
  private pitch: number = DEFAULT_CAMERA.pitch;
  private distance: number = DEFAULT_CAMERA.distance;
  private menuOrbitAngle = 0.35;

  // 关卡与得分状态
  private hp = PLAYER_MAX_HP;
  private readonly maxHp = PLAYER_MAX_HP;
  private score = 0;
  private highScore = 0;
  private combo = 0;
  private comboTimer = 0;
  private coresCollected = 0;
  private dronesDestroyed = 0;
  private elapsedTime = 0;

  // 动态关卡对象集合
  private cores: CoreEntity[] = [];
  private drones: DroneEntity[] = [];
  private lasers: LaserBarrierEntity[] = [];
  private warpGate: WarpGateEntity | null = null;
  private boss: BossEntity | null = null;
  private enemyProjectiles: EnemyProjectile[] = [];
  private transientFx: TransientFx[] = [];
  private popups: FloatingPopup[] = [];
  private nextPopupId = 1;
  private disposed = false;

  constructor(options: StarlightGameOptions = {}) {
    this.glowImage = options.glowImage;
    this.onSound = options.onSound;
    this.buildLevelScene(0, false);
    this.phase = 'menu';
    this.syncCamera();
  }

  get world(): World {
    return this._world;
  }

  get camera(): Camera3D {
    return this._camera;
  }

  get skyColor(): string {
    return this.currentLevel.skyColor;
  }

  /** 启动指定关卡（0 / 1 / 2）。 */
  startLevel(index: number, options?: { readonly preserveScore?: boolean }): void {
    if (this.disposed) return;
    const clamped = Math.max(0, Math.min(LEVEL_DEFINITIONS.length - 1, Math.floor(index)));
    const preserveScore = options?.preserveScore === true;
    this.buildLevelScene(clamped, preserveScore);
    this.phase = 'playing';
    this.syncCamera();
  }

  /** 通关后进入下一关并保留当前总分。 */
  nextLevel(): void {
    if (this.disposed) return;
    const nextIdx = this.levelIndex + 1;
    if (nextIdx >= LEVEL_DEFINITIONS.length) {
      this.startLevel(0, { preserveScore: false });
      return;
    }
    this.startLevel(nextIdx, { preserveScore: true });
  }

  /** 切换暂停状态（仅在 playing / paused 之间切换）。 */
  togglePause(): void {
    if (this.disposed) return;
    if (this.phase === 'playing') {
      this.phase = 'paused';
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
    }
  }

  /** 重新开始当前关卡（若在通关或失败界面则重开当前或第 1 关）。 */
  restart(): void {
    if (this.disposed) return;
    const targetLevel = this.phase === 'victory' ? 0 : this.levelIndex;
    this.startLevel(targetLevel, { preserveScore: false });
  }

  /** 返回主菜单并恢复实时 3D 预览。 */
  returnToMenu(): void {
    if (this.disposed) return;
    this.buildLevelScene(this.levelIndex, false);
    this.phase = 'menu';
    this.syncCamera();
  }

  /** 推进一帧游戏状态（单位：秒）。 */
  step(rawDt: number, input: PlayerInput = {}): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.0001, rawDt));

    if (this.phase === 'menu') {
      this.elapsedTime += dt;
      this.menuOrbitAngle += dt * 0.24;
      this.animateSceneProps(dt);
      this.syncCamera();
      return;
    }

    if (this.phase !== 'playing') {
      // 暂停 / 过关 / 失败状态仅更新短暂特效与飘字衰减
      this.updatePopups(dt * 0.6);
      return;
    }

    this.elapsedTime += dt;

    // 1. 视角更新
    if (input.cameraYawDelta) {
      this.yaw -= input.cameraYawDelta;
    }
    if (input.cameraPitchDelta) {
      this.pitch = Math.max(0.12, Math.min(1.22, this.pitch + input.cameraPitchDelta));
    }
    if (input.cameraZoomDelta) {
      this.distance = Math.max(5.5, Math.min(18.0, this.distance + input.cameraZoomDelta));
    }

    // 2. 冷却与连击衰减
    if (this.fireCooldown > 0) this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.comboTimer > 0) {
      this.comboTimer = Math.max(0, this.comboTimer - dt);
      if (this.comboTimer === 0) {
        this.combo = 0;
      }
    }

    // 3. 玩家移动、二段跳与冲刺
    const moveForward = Math.max(-1, Math.min(1, input.forward ?? 0));
    const moveRight = Math.max(-1, Math.min(1, input.right ?? 0));
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    let dirX = forwardX * moveForward + rightX * moveRight;
    let dirZ = forwardZ * moveForward + rightZ * moveRight;
    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen > 1e-6) {
      dirX /= dirLen;
      dirZ /= dirLen;
      this.lastMoveDirX = dirX;
      this.lastMoveDirZ = dirZ;
    }

    if (input.dashPressed && this.dashCooldown <= 0 && this.dashTimer <= 0) {
      this.dashTimer = DASH_DURATION;
      this.dashCooldown = DASH_COOLDOWN;
      this.dashDirX = dirLen > 1e-6 ? dirX : this.lastMoveDirX;
      this.dashDirZ = dirLen > 1e-6 ? dirZ : this.lastMoveDirZ;
      this.emitSound('dash');
      const pt = this._world.require(this.player, Transform3D);
      this.spawnSpark({ x: pt.x, y: pt.y + 0.1, z: pt.z }, '#38bdf8', 1.4, 0.22);
    }

    if (input.jumpPressed && this.jumpsRemaining > 0) {
      const isDoubleJump = !this.grounded && this.jumpsRemaining === 1;
      this.velY = isDoubleJump ? DOUBLE_JUMP_SPEED : JUMP_SPEED;
      this.grounded = false;
      this.jumpsRemaining--;
      this.emitSound(isDoubleJump ? 'double-jump' : 'jump');
      const pt = this._world.require(this.player, Transform3D);
      this.spawnSpark(
        { x: pt.x, y: pt.y - 0.55, z: pt.z },
        isDoubleJump ? '#fbbf24' : '#38bdf8',
        isDoubleJump ? 1.55 : 1.15,
        0.2,
      );
    }

    let vx: number;
    let vz: number;
    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
      vx = this.dashDirX * DASH_SPEED;
      vz = this.dashDirZ * DASH_SPEED;
      this.velY = Math.max(this.velY, 0); // 冲刺瞬间短暂滞空
    } else {
      vx = dirX * MOVE_SPEED;
      vz = dirZ * MOVE_SPEED;
      this.velY -= GRAVITY * dt;
    }

    const moveResult = moveAndSlide3D(
      this._world,
      this.player,
      vx * dt,
      this.velY * dt,
      vz * dt,
      { solidMask: GROUP_WORLD | GROUP_BOUNDARY },
    );
    this.grounded = moveResult.grounded;
    if (moveResult.grounded) {
      if (this.velY < 0) this.velY = 0;
      this.jumpsRemaining = 2;
    }
    if (moveResult.hitCeiling && this.velY > 0) {
      this.velY = 0;
    }

    const playerT = this._world.require(this.player, Transform3D);
    if (this.dashTimer > 0) {
      playerT.ry = Math.atan2(this.dashDirX, this.dashDirZ);
    } else if (dirLen > 1e-6) {
      playerT.ry = Math.atan2(dirX, dirZ);
    }

    // 防止极端穿透掉出地面以下
    if (playerT.y < 0.75) {
      playerT.y = 0.75;
      this.velY = 0;
      this.grounded = true;
      this.jumpsRemaining = 2;
    }

    // 4. 同步相机，再处理键盘自动瞄准射击（KeyF），确保射线与当前帧相机一致
    this.syncCamera();
    if (input.firePressed) {
      this.fireAutoAim();
    }

    // 5. 更新场景动画、核心收集、无人机、激光屏障、Boss 与弹幕
    this.animateSceneProps(dt);
    this.updateCores(dt, playerT);
    this.updateDrones(dt, playerT);
    this.updateLasers(dt, playerT);
    this.updateBoss(dt, playerT);
    this.updateEnemyProjectiles(dt, playerT);
    this.updateWarpGate(playerT);
    this.updateTransientFx(dt);
    this.updatePopups(dt);

    // 更新玩家护盾/无敌帧光罩可见性
    const shieldVisible = this.invulnTimer > 0 || this.dashTimer > 0;
    const shieldMesh = this._world.require(this.playerShieldDome, Mesh3D);
    shieldMesh.visible = shieldVisible;
    if (shieldVisible) {
      this.playerShieldMat.color = this.dashTimer > 0 ? '#38bdf8' : '#fbbf24';
      this.playerShieldMat.opacity = this.dashTimer > 0 ? 0.34 : 0.24;
    }
  }

  /**
   * 通过屏幕坐标发射 3D 激光射线（`Camera3D.screenToRay` + `raycast3D`），
   * 命中无人机或 Boss 造成伤害并生成加色 `Billboard3D` 火花与激光束。
   */
  fireAtScreen(
    screenX: number,
    screenY: number,
    viewportWidth: number,
    viewportHeight: number,
  ): FireResult {
    if (this.disposed || this.phase !== 'playing' || this.fireCooldown > 0) {
      return { fired: false, hit: false };
    }
    this.syncCamera();
    const ray = this._camera.screenToRay(screenX, screenY, {
      width: Math.max(1, viewportWidth),
      height: Math.max(1, viewportHeight),
    });
    return this.resolveLaserRay(ray.origin, ray.direction);
  }

  /**
   * 键盘 `KeyF` 自动辅助瞄准射击：优先锁定视野前方最近敌人，否则沿相机前向射击。
   */
  fireAutoAim(): FireResult {
    if (this.disposed || this.phase !== 'playing' || this.fireCooldown > 0) {
      return { fired: false, hit: false };
    }
    this.syncCamera();
    const playerT = this._world.require(this.player, Transform3D);
    const origin: Vec3 = { x: playerT.x, y: playerT.y + 0.45, z: playerT.z };

    let bestTarget: Vec3 | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    const camForwardX = -Math.sin(this.yaw);
    const camForwardZ = -Math.cos(this.yaw);

    if (this.boss && this.boss.alive) {
      const bt = this._world.require(this.boss.root, Transform3D);
      const dist = Math.hypot(bt.x - origin.x, bt.y - origin.y, bt.z - origin.z);
      if (dist <= 36) {
        bestTarget = { x: bt.x, y: bt.y, z: bt.z };
        bestScore = dist * 0.85;
      }
    }

    for (const drone of this.drones) {
      if (!drone.alive || !this._world.isAlive(drone.entity)) continue;
      const dtPos = this._world.require(drone.entity, Transform3D);
      const dx = dtPos.x - origin.x;
      const dy = dtPos.y - origin.y;
      const dz = dtPos.z - origin.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 34 || dist < 1e-4) continue;
      const horizLen = Math.hypot(dx, dz) || 1;
      const align = (dx / horizLen) * camForwardX + (dz / horizLen) * camForwardZ;
      const score = dist * (1.25 - align * 0.35);
      if (score < bestScore) {
        bestScore = score;
        bestTarget = { x: dtPos.x, y: dtPos.y, z: dtPos.z };
      }
    }

    let dirX = camForwardX;
    let dirY = 0.04;
    let dirZ = camForwardZ;
    if (bestTarget) {
      const dx = bestTarget.x - origin.x;
      const dy = bestTarget.y - origin.y;
      const dz = bestTarget.z - origin.z;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-5) {
        dirX = dx / len;
        dirY = dy / len;
        dirZ = dz / len;
      }
    } else {
      const len = Math.hypot(dirX, dirY, dirZ);
      dirX /= len;
      dirY /= len;
      dirZ /= len;
    }

    return this.resolveLaserRay(origin, { x: dirX, y: dirY, z: dirZ });
  }

  /** 对玩家施加伤害（供危险物碰撞与单元测试复用），HP 归零进入 `gameover`。 */
  applyPlayerDamage(amount: number, label = '-1 HP'): void {
    if (this.phase !== 'playing' || amount <= 0) return;
    if (this.invulnTimer > 0 || this.dashTimer > 0) return;

    this.hp = Math.max(0, this.hp - amount);
    this.combo = 0;
    this.comboTimer = 0;
    this.invulnTimer = INVULN_DURATION;

    const pt = this._world.require(this.player, Transform3D);
    this.spawnSpark({ x: pt.x, y: pt.y + 0.35, z: pt.z }, '#f43f5e', 1.9, 0.28);
    this.spawnPopup(label, { x: pt.x, y: pt.y + 1.4, z: pt.z }, '#fda4af');
    this.emitSound('hurt');

    if (this.hp <= 0) {
      this.phase = 'gameover';
      this.emitSound('gameover');
    }
  }

  /** 供 UI 与测试查询实时状态及 `Camera3D.worldToScreen` 2D 投影坐标。 */
  getHudState(viewportWidth = 1280, viewportHeight = 720): HudState {
    const view = { width: Math.max(1, viewportWidth), height: Math.max(1, viewportHeight) };
    const markers: ScreenMarker[] = [];

    for (const drone of this.drones) {
      if (!drone.alive || !this._world.isAlive(drone.entity)) continue;
      const t = this._world.require(drone.entity, Transform3D);
      const projected = this._camera.worldToScreen({ x: t.x, y: t.y + 1.15, z: t.z }, view);
      if (projected.visible) {
        markers.push({
          id: `drone-${drone.id}`,
          kind: 'drone',
          label: `哨兵 #${drone.id}`,
          x: projected.x,
          y: projected.y,
          hp: drone.hp,
          maxHp: drone.maxHp,
          accent: '#f43f5e',
        });
      }
    }

    if (this.boss && this.boss.alive && this._world.isAlive(this.boss.root)) {
      const bt = this._world.require(this.boss.root, Transform3D);
      const projected = this._camera.worldToScreen({ x: bt.x, y: bt.y + 2.85, z: bt.z }, view);
      if (projected.visible) {
        markers.push({
          id: 'boss-core',
          kind: 'boss',
          label:
            this.boss.phase === 2
              ? `${this.currentLevel.bossName} · 过载形态`
              : this.currentLevel.bossName,
          x: projected.x,
          y: projected.y,
          hp: this.boss.hp,
          maxHp: this.boss.maxHp,
          accent: this.boss.phase === 2 ? '#fbbf24' : '#f43f5e',
        });
      }
    }

    if (this.warpGate && this.warpGate.active) {
      const gp = this.warpGate.position;
      const projected = this._camera.worldToScreen({ x: gp.x, y: gp.y + 2.45, z: gp.z }, view);
      if (projected.visible) {
        markers.push({
          id: 'warp-gate',
          kind: 'gate',
          label: 'GLB 跃迁门已激活 · 进入过关',
          x: projected.x,
          y: projected.y,
          accent: '#34d399',
        });
      }
    }

    const screenPopups: ScreenPopup[] = [];
    for (const popup of this.popups) {
      const progress = Math.min(1, popup.age / popup.duration);
      const projected = this._camera.worldToScreen(
        { x: popup.x, y: popup.y + progress * 1.45, z: popup.z },
        view,
      );
      if (projected.visible) {
        screenPopups.push({
          id: popup.id,
          text: popup.text,
          x: projected.x,
          y: projected.y,
          color: popup.color,
          alpha: Math.max(0, 1 - progress * progress),
          scale: 1 + (1 - progress) * 0.16,
        });
      }
    }

    let objectiveText: string;
    if (this.currentLevel.hasBoss) {
      objectiveText =
        this.boss && this.boss.alive
          ? `击破 ${this.currentLevel.bossName} (${this.boss.hp} / ${this.boss.maxHp} HP)`
          : '守护核心已摧毁！';
    } else if (this.warpGate?.active) {
      objectiveText = '跃迁门已激活！前往北侧 GLB 跃迁门完成突围';
    } else {
      objectiveText = `收集星核 ${this.coresCollected}/${this.currentLevel.coresTarget} · 击毁哨兵 ${this.dronesDestroyed}/${this.currentLevel.dronesTarget}`;
    }

    return {
      phase: this.phase,
      levelIndex: this.levelIndex,
      totalLevels: LEVEL_DEFINITIONS.length,
      levelName: this.currentLevel.name,
      levelSubtitle: this.currentLevel.subtitle,
      objectiveText,
      hp: this.hp,
      maxHp: this.maxHp,
      score: this.score,
      highScore: this.highScore,
      combo: this.combo,
      comboTimer: this.comboTimer,
      coresCollected: this.coresCollected,
      coresTarget: this.currentLevel.coresTarget,
      dronesDestroyed: this.dronesDestroyed,
      dronesTarget: this.currentLevel.dronesTarget,
      gateActive: this.warpGate?.active ?? false,
      bossActive: Boolean(this.boss?.alive),
      bossHp: this.boss?.hp ?? 0,
      bossMaxHp: this.boss?.maxHp ?? 0,
      bossPhase: this.boss?.phase ?? 1,
      bossName: this.currentLevel.bossName,
      dashCooldownRatio: this.dashCooldown / DASH_COOLDOWN,
      jumpsRemaining: this.jumpsRemaining,
      invulnerable: this.invulnTimer > 0 || this.dashTimer > 0,
      elapsedTime: this.elapsedTime,
      entityCount: this.countRenderable3DEntities(),
      markers,
      popups: screenPopups,
    };
  }

  // --- 便于精确验证与调试的只读状态查询方法 ---

  getPlayerPosition(): Vec3 {
    const t = this._world.require(this.player, Transform3D);
    return { x: t.x, y: t.y, z: t.z };
  }

  isPlayerGrounded(): boolean {
    return this.grounded;
  }

  getActiveDrones(): ReadonlyArray<{
    readonly id: number;
    readonly hp: number;
    readonly maxHp: number;
    readonly position: Vec3;
  }> {
    return this.drones
      .filter((d) => d.alive && this._world.isAlive(d.entity))
      .map((d) => {
        const t = this._world.require(d.entity, Transform3D);
        return {
          id: d.id,
          hp: d.hp,
          maxHp: d.maxHp,
          position: { x: t.x, y: t.y, z: t.z },
        };
      });
  }

  getActiveCores(): ReadonlyArray<{
    readonly id: number;
    readonly kind: 'star' | 'shield';
    readonly position: Vec3;
  }> {
    return this.cores
      .filter((c) => !c.collected && this._world.isAlive(c.entity))
      .map((c) => {
        const t = this._world.require(c.entity, Transform3D);
        return {
          id: c.id,
          kind: c.kind,
          position: { x: t.x, y: t.y, z: t.z },
        };
      });
  }

  getWarpGatePosition(): Vec3 | null {
    return this.warpGate ? { ...this.warpGate.position } : null;
  }

  getBossState(): {
    readonly hp: number;
    readonly maxHp: number;
    readonly position: Vec3;
    readonly phase: 1 | 2;
  } | null {
    if (!this.boss || !this.boss.alive || !this._world.isAlive(this.boss.root)) {
      return null;
    }
    const t = this._world.require(this.boss.root, Transform3D);
    return {
      hp: this.boss.hp,
      maxHp: this.boss.maxHp,
      position: { x: t.x, y: t.y, z: t.z },
      phase: this.boss.phase,
    };
  }

  /** 允许外部（如测试或重置）调整相机朝向。 */
  setCameraOrbit(yaw: number, pitch = this.pitch, distance = this.distance): void {
    this.yaw = yaw;
    this.pitch = Math.max(0.12, Math.min(1.22, pitch));
    this.distance = Math.max(5.5, Math.min(18.0, distance));
    this.syncCamera();
  }

  dispose(): void {
    this.disposed = true;
    this.cores = [];
    this.drones = [];
    this.lasers = [];
    this.enemyProjectiles = [];
    this.transientFx = [];
    this.popups = [];
    this.warpGate = null;
    this.boss = null;
  }

  // =========================================================================
  // 内部构建与仿真逻辑
  // =========================================================================

  private buildLevelScene(index: number, preserveScore: boolean): void {
    const def = LEVEL_DEFINITIONS[index]!;
    this.levelIndex = index;
    this.currentLevel = def;

    const world = new World();
    this._world = world;
    world.setResource(ActiveCamera3D, this._camera);

    this.cores = [];
    this.drones = [];
    this.lasers = [];
    this.enemyProjectiles = [];
    this.transientFx = [];
    this.popups = [];
    this.warpGate = null;
    this.boss = null;

    this.hp = this.maxHp;
    if (!preserveScore) {
      this.score = 0;
      this.combo = 0;
      this.comboTimer = 0;
    }
    this.coresCollected = 0;
    this.dronesDestroyed = 0;
    this.elapsedTime = 0;
    this.velY = 0;
    this.grounded = false;
    this.jumpsRemaining = 2;
    this.dashTimer = 0;
    this.dashCooldown = 0;
    this.invulnTimer = 0;
    this.fireCooldown = 0;
    this.lastMoveDirX = 0;
    this.lastMoveDirZ = -1;
    this.yaw = DEFAULT_CAMERA.yaw;
    this.pitch = DEFAULT_CAMERA.pitch;
    this.distance = DEFAULT_CAMERA.distance;

    // 1. 光照（方向光 + 环境光）
    const lights = world.create();
    world.set(lights, DirectionalLight3D, {
      dirX: 0.56,
      dirY: 1.0,
      dirZ: 0.44,
      color: '#fff7ed',
      intensity: 1.12,
    });
    world.set(lights, AmbientLight3D, {
      color: '#64748b',
      intensity: 0.58,
    });

    // 2. 地面平面与隐形边界墙碰撞体
    const arenaHalf = def.arenaHalf;
    const ground = world.create();
    world.set(ground, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(ground, Mesh3D, {
      geometry: this.groundPlane,
      material: {
        color: def.groundColor,
        doubleSided: true,
        shininess: 22,
        specularStrength: 0.2,
      },
    });
    world.set(ground, Collider3D, {
      kind: 'box',
      width: arenaHalf * 2 + 4,
      height: 1,
      depth: arenaHalf * 2 + 4,
      offsetY: -0.5,
      group: GROUP_WORLD,
      solid: true,
    });

    const wallOffset = arenaHalf + 0.4;
    const wallSpan = arenaHalf * 2 + 1.6;
    const wallSpecs = [
      { x: 0, z: -wallOffset, w: wallSpan, d: 0.9 },
      { x: 0, z: wallOffset, w: wallSpan, d: 0.9 },
      { x: -wallOffset, z: 0, w: 0.9, d: wallSpan },
      { x: wallOffset, z: 0, w: 0.9, d: wallSpan },
    ] as const;
    for (const wall of wallSpecs) {
      const e = world.create();
      world.set(e, Transform3D, { x: wall.x, y: 3.0, z: wall.z });
      world.set(e, Collider3D, {
        kind: 'box',
        width: wall.w,
        height: 6.0,
        depth: wall.d,
        group: GROUP_BOUNDARY,
        solid: true,
      });
    }

    // 3. GPU Instancing 场景装饰：44 个霓虹围栏柱 + 4 个转角信号塔 + 25 块发光电路地板（共 73 个共享 unitBox 实例 -> 1 次合批 DrawCall）
    const perimeterSteps = 10;
    const stepSize = (arenaHalf * 2) / perimeterSteps;
    let postIndex = 0;
    for (let i = 0; i <= perimeterSteps; i++) {
      const coord = -arenaHalf + i * stepSize;
      const isCorner = i === 0 || i === perimeterSteps;
      const topBottom = [
        { x: coord, z: -arenaHalf },
        { x: coord, z: arenaHalf },
      ];
      for (const pos of topBottom) {
        const h = isCorner ? 3.2 : postIndex % 2 === 0 ? 1.85 : 1.25;
        const w = isCorner ? 0.95 : 0.56;
        const post = world.create();
        world.set(post, Transform3D, {
          x: pos.x,
          y: h * 0.5,
          z: pos.z,
          scaleX: w,
          scaleY: h,
          scaleZ: w,
        });
        world.set(post, Mesh3D, {
          geometry: this.unitBox,
          material: {
            color: isCorner ? def.accentColor : postIndex % 2 === 0 ? '#334155' : '#475569',
            shininess: 40,
            specularStrength: 0.4,
          },
        });
        postIndex++;
      }
    }
    for (let i = 1; i < perimeterSteps; i++) {
      const coord = -arenaHalf + i * stepSize;
      const leftRight = [
        { x: -arenaHalf, z: coord },
        { x: arenaHalf, z: coord },
      ];
      for (const pos of leftRight) {
        const h = postIndex % 2 === 0 ? 1.85 : 1.25;
        const post = world.create();
        world.set(post, Transform3D, {
          x: pos.x,
          y: h * 0.5,
          z: pos.z,
          scaleX: 0.56,
          scaleY: h,
          scaleZ: 0.56,
        });
        world.set(post, Mesh3D, {
          geometry: this.unitBox,
          material: {
            color: postIndex % 2 === 0 ? '#334155' : '#475569',
            shininess: 40,
            specularStrength: 0.4,
          },
        });
        postIndex++;
      }
    }

    // 4 根转角霓虹灯帽
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const beacon = world.create();
        world.set(beacon, Transform3D, {
          x: sx * arenaHalf,
          y: 3.45,
          z: sz * arenaHalf,
          scaleX: 0.72,
          scaleY: 0.36,
          scaleZ: 0.72,
        });
        world.set(beacon, Mesh3D, {
          geometry: this.unitBox,
          material: { color: def.accentColor, unlit: true },
        });
      }
    }

    // 5×5 = 25 块电路地板嵌板
    const tileCoords = [-9.2, -4.6, 0, 4.6, 9.2];
    for (let ix = 0; ix < tileCoords.length; ix++) {
      for (let iz = 0; iz < tileCoords.length; iz++) {
        const tile = world.create();
        world.set(tile, Transform3D, {
          x: tileCoords[ix]!,
          y: 0.03,
          z: tileCoords[iz]!,
          scaleX: 3.4,
          scaleY: 0.06,
          scaleZ: 3.4,
        });
        world.set(tile, Mesh3D, {
          geometry: this.unitBox,
          material: {
            color: (ix + iz) % 2 === 0 ? def.tileColors[0] : def.tileColors[1],
            shininess: 32,
            specularStrength: 0.28,
          },
        });
      }
    }

    // 4. 圆柱掩体（共享 unitCylinder）
    for (const spec of def.pillars) {
      const pillar = world.create();
      world.set(pillar, Transform3D, {
        x: spec.x,
        y: spec.height * 0.5,
        z: spec.z,
        scaleX: 1.32,
        scaleY: spec.height,
        scaleZ: 1.32,
      });
      world.set(pillar, Mesh3D, {
        geometry: this.unitCylinder,
        material: { color: spec.color, shininess: 46, specularStrength: 0.45 },
      });
      // Transform3D 已按 (1.32, height, 1.32) 缩放，Collider3D 使用单位尺寸 1×1×1 避免二次缩放
      world.set(pillar, Collider3D, {
        kind: 'box',
        width: 1,
        height: 1,
        depth: 1,
        group: GROUP_WORLD,
        solid: true,
      });

      // 顶部发光能量环
      const ring = world.create();
      world.set(ring, Transform3D, {
        x: spec.x,
        y: spec.height + 0.12,
        z: spec.z,
        scaleX: 1.48,
        scaleY: 0.22,
        scaleZ: 1.48,
      });
      world.set(ring, Mesh3D, {
        geometry: this.unitCylinder,
        material: { color: '#e0f2fe', unlit: true },
      });
    }

    // 5. 跳跃平台（共享 unitBox）
    for (const spec of def.platforms) {
      const plat = world.create();
      world.set(plat, Transform3D, {
        x: spec.x,
        y: spec.y,
        z: spec.z,
        scaleX: spec.width,
        scaleY: 0.48,
        scaleZ: spec.depth,
      });
      world.set(plat, Mesh3D, {
        geometry: this.unitBox,
        material: { color: spec.color, shininess: 38, specularStrength: 0.35 },
      });
      // Transform3D 已按 (width, 0.48, depth) 缩放，Collider3D 使用单位尺寸 1×1×1 避免二次缩放
      world.set(plat, Collider3D, {
        kind: 'box',
        width: 1,
        height: 1,
        depth: 1,
        group: GROUP_WORLD,
        solid: true,
      });
    }

    // 6. GLB 2.0 跃迁门（Level 1 & Level 2）
    if (def.hasWarpGate) {
      const gp = def.warpGatePos;
      const pedestal = world.create();
      world.set(pedestal, Transform3D, {
        x: gp.x,
        y: 0.25,
        z: gp.z,
        scaleX: 3.4,
        scaleY: 0.5,
        scaleZ: 3.4,
      });
      world.set(pedestal, Mesh3D, {
        geometry: this.unitCylinder,
        material: { color: '#334155', shininess: 48, specularStrength: 0.45 },
      });
      // Transform3D 已按 (3.4, 0.5, 3.4) 缩放，Collider3D 使用单位尺寸 1×1×1 避免二次缩放
      world.set(pedestal, Collider3D, {
        kind: 'box',
        width: 1,
        height: 1,
        depth: 1,
        group: GROUP_WORLD,
        solid: true,
      });

      const instantiated = instantiateGltf(world, this.gateGlbScene, {
        x: gp.x,
        y: gp.y,
        z: gp.z,
      });

      const domeMat: Material3D = {
        color: '#6366f1',
        opacity: 0.16,
        doubleSided: true,
        shininess: 96,
        specularStrength: 0.8,
      };
      const dome = world.create();
      world.set(dome, Transform3D, {
        x: gp.x,
        y: gp.y + 0.15,
        z: gp.z,
        scaleX: 2.35,
        scaleY: 2.35,
        scaleZ: 2.35,
      });
      world.set(dome, Mesh3D, {
        geometry: this.domeSphere,
        material: domeMat,
      });

      const glowComp = {
        ...(this.glowImage ? { image: this.glowImage } : {}),
        width: 3.4,
        height: 3.4,
        tint: '#6366f1',
        opacity: 0.45,
        blendMode: 'additive' as const,
        mode: 'spherical' as const,
      };
      const glowBillboard = world.create();
      world.set(glowBillboard, Transform3D, { x: gp.x, y: gp.y + 0.2, z: gp.z });
      world.set(glowBillboard, Billboard3D, glowComp);

      this.warpGate = {
        pedestal,
        root: instantiated.root,
        glbEntities: instantiated.entities,
        dome,
        domeMaterial: domeMat,
        glowBillboard,
        glowComponent: glowComp,
        position: gp,
        active: false,
      };
    }

    // 7. GLB 2.0 守护核心 Boss（Level 3）
    if (def.hasBoss) {
      const bossPos: Vec3 = { x: 0, y: 3.1, z: -3.2 };
      const instantiated = instantiateGltf(world, this.bossGlbScene, bossPos);
      world.set(instantiated.root, Collider3D, {
        kind: 'sphere',
        radius: 1.95,
        group: GROUP_BOSS,
        solid: false,
      });

      const firstMeshEntity = instantiated.entities.find((e) => world.has(e, Mesh3D));
      const coreMat = firstMeshEntity ? world.require(firstMeshEntity, Mesh3D).material : undefined;

      const auraDome = world.create();
      world.set(auraDome, Transform3D, {
        x: 0,
        y: 0,
        z: 0,
        scaleX: 2.45,
        scaleY: 2.45,
        scaleZ: 2.45,
        parent: instantiated.root,
      });
      world.set(auraDome, Mesh3D, {
        geometry: this.domeSphere,
        material: {
          color: '#f43f5e',
          opacity: 0.2,
          doubleSided: true,
          shininess: 96,
          specularStrength: 0.85,
        },
      });

      const glowBillboard = world.create();
      world.set(glowBillboard, Transform3D, { x: 0, y: 0, z: 0, parent: instantiated.root });
      world.set(glowBillboard, Billboard3D, {
        ...(this.glowImage ? { image: this.glowImage } : {}),
        width: 4.8,
        height: 4.8,
        tint: '#fb7185',
        opacity: 0.72,
        blendMode: 'additive',
        mode: 'spherical',
      });

      this.boss = {
        root: instantiated.root,
        glbEntities: instantiated.entities,
        auraDome,
        glowBillboard,
        coreMaterial: coreMat,
        baseColor: coreMat?.color ?? '#f53d70',
        hp: def.bossMaxHp,
        maxHp: def.bossMaxHp,
        alive: true,
        hitFlashTimer: 0,
        fireCooldown: 2.1,
        phase: 1,
        orbitTime: 0,
      };
    }

    // 8. 玩家角色父子层级（机身 + 面罩 + 双翼 + 环绕卫星 + 护盾罩）
    const player = world.create();
    this.player = player;
    world.set(player, Transform3D, {
      x: def.playerSpawn.x,
      y: def.playerSpawn.y,
      z: def.playerSpawn.z,
      ry: Math.PI,
    });
    // 玩家根节点保持 scale=1 避免子级拉伸，主体使用独立缓存几何体
    world.set(player, Mesh3D, {
      geometry: this.playerBodyBox,
      material: { color: '#38bdf8', shininess: 60, specularStrength: 0.55 },
    });
    world.set(player, Collider3D, {
      kind: 'box',
      width: 0.86,
      height: 1.5,
      depth: 0.86,
      group: GROUP_PLAYER,
      solid: true,
    });

    const visor = world.create();
    world.set(visor, Transform3D, {
      x: 0,
      y: 0.3,
      z: 0.44,
      scaleX: 0.64,
      scaleY: 0.22,
      scaleZ: 0.14,
      parent: player,
    });
    world.set(visor, Mesh3D, {
      geometry: this.unitBox,
      material: { color: '#e0f2fe', unlit: true },
    });

    for (const side of [-1, 1]) {
      const wing = world.create();
      world.set(wing, Transform3D, {
        x: side * 0.54,
        y: 0.08,
        z: -0.16,
        rz: side * -0.26,
        scaleX: 0.26,
        scaleY: 0.62,
        scaleZ: 0.34,
        parent: player,
      });
      world.set(wing, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#0284c7', shininess: 64, specularStrength: 0.5 },
      });
    }

    const haloPivot = world.create();
    this.playerHaloPivot = haloPivot;
    world.set(haloPivot, Transform3D, { x: 0, y: 0.96, z: 0, ry: 0, parent: player });

    const haloOrb = world.create();
    world.set(haloOrb, Transform3D, {
      x: 0.72,
      y: 0,
      z: 0,
      scaleX: 0.3,
      scaleY: 0.3,
      scaleZ: 0.3,
      parent: haloPivot,
    });
    world.set(haloOrb, Mesh3D, {
      geometry: this.unitSphere,
      material: { color: '#fbbf24', shininess: 86, specularStrength: 0.75 },
    });

    this.playerShieldMat = {
      color: '#38bdf8',
      opacity: 0.26,
      doubleSided: true,
      unlit: true,
    };
    const shieldDome = world.create();
    this.playerShieldDome = shieldDome;
    world.set(shieldDome, Transform3D, {
      x: 0,
      y: 0.05,
      z: 0,
      scaleX: 1.15,
      scaleY: 1.15,
      scaleZ: 1.15,
      parent: player,
    });
    world.set(shieldDome, Mesh3D, {
      geometry: this.domeSphere,
      material: this.playerShieldMat,
      visible: false,
    });

    // 9. 星核与护盾核（共享 unitSphere + Billboard3D 加色径向辉光）
    def.cores.forEach((spec, i) => {
      const entity = world.create();
      world.set(entity, Transform3D, {
        x: spec.x,
        y: spec.y,
        z: spec.z,
        scaleX: 0.72,
        scaleY: 0.72,
        scaleZ: 0.72,
      });
      world.set(entity, Mesh3D, {
        geometry: this.unitSphere,
        material: { color: spec.color, shininess: 90, specularStrength: 0.8 },
      });
      world.set(entity, Collider3D, {
        kind: 'sphere',
        radius: 0.65,
        group: GROUP_CORE,
        solid: false,
      });

      const billboard = world.create();
      world.set(billboard, Transform3D, { x: 0, y: 0, z: 0, parent: entity });
      world.set(billboard, Billboard3D, {
        ...(this.glowImage ? { image: this.glowImage } : {}),
        width: 1.9,
        height: 1.9,
        tint: spec.glow,
        opacity: 0.88,
        blendMode: 'additive',
        mode: 'spherical',
      });

      this.cores.push({
        id: i + 1,
        kind: spec.kind,
        entity,
        billboard,
        baseY: spec.y,
        phase: i * 1.12,
        color: spec.color,
        glow: spec.glow,
        collected: false,
        respawnTimer: 0,
      });
    });

    // 10. 哨兵无人机（共享 unitBox + Billboard3D 引擎辉光）
    def.drones.forEach((spec, i) => {
      const startX = spec.anchorX + Math.cos(spec.phase) * spec.radiusX;
      const startZ = spec.anchorZ + Math.sin(spec.phase) * spec.radiusZ;
      const baseColor = i % 2 === 0 ? '#f43f5e' : '#fb7185';
      const bodyMat: Material3D = { color: baseColor, shininess: 72, specularStrength: 0.65 };

      const entity = world.create();
      world.set(entity, Transform3D, { x: startX, y: spec.anchorY, z: startZ });
      world.set(entity, Mesh3D, {
        geometry: this.unitBox,
        material: bodyMat,
      });
      world.set(entity, Collider3D, {
        kind: 'sphere',
        radius: 0.88,
        group: GROUP_ENEMY,
        solid: false,
      });

      const droneVisor = world.create();
      world.set(droneVisor, Transform3D, {
        x: 0,
        y: 0.05,
        z: 0.54,
        scaleX: 0.56,
        scaleY: 0.24,
        scaleZ: 0.14,
        parent: entity,
      });
      world.set(droneVisor, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#fef08a', unlit: true },
      });

      const wingL = world.create();
      world.set(wingL, Transform3D, {
        x: -0.78,
        y: 0,
        z: 0,
        scaleX: 0.44,
        scaleY: 0.16,
        scaleZ: 0.66,
        parent: entity,
      });
      world.set(wingL, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#475569', shininess: 50, specularStrength: 0.4 },
      });

      const wingR = world.create();
      world.set(wingR, Transform3D, {
        x: 0.78,
        y: 0,
        z: 0,
        scaleX: 0.44,
        scaleY: 0.16,
        scaleZ: 0.66,
        parent: entity,
      });
      world.set(wingR, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#475569', shininess: 50, specularStrength: 0.4 },
      });

      const billboard = world.create();
      world.set(billboard, Transform3D, { x: 0, y: 0, z: 0, parent: entity });
      world.set(billboard, Billboard3D, {
        ...(this.glowImage ? { image: this.glowImage } : {}),
        width: 2.1,
        height: 2.1,
        tint: '#fb7185',
        opacity: 0.52,
        blendMode: 'additive',
        mode: 'spherical',
      });

      this.drones.push({
        id: i + 1,
        entity,
        visor: droneVisor,
        wingL,
        wingR,
        billboard,
        material: bodyMat,
        baseColor,
        spec,
        hp: spec.hp,
        maxHp: spec.hp,
        alive: true,
        hitFlashTimer: 0,
        fireCooldown: 1.5 + i * 0.55,
        orbitAngle: spec.phase,
      });
    });

    // 11. Level 2 扫描激光屏障（共享 unitBox）
    for (const spec of def.lasers) {
      const entity = world.create();
      world.set(entity, Transform3D, {
        x: spec.centerX,
        y: spec.height,
        z: spec.centerZ,
        scaleX: spec.axis === 'x' ? spec.length : 0.22,
        scaleY: 0.22,
        scaleZ: spec.axis === 'x' ? 0.22 : spec.length,
      });
      world.set(entity, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#ff2a5f', unlit: true },
      });

      const halfLen = spec.length * 0.5;
      const capA = world.create();
      world.set(capA, Transform3D, {
        x: spec.axis === 'x' ? spec.centerX - halfLen : spec.centerX,
        y: spec.height,
        z: spec.axis === 'x' ? spec.centerZ : spec.centerZ - halfLen,
        scaleX: 0.5,
        scaleY: 0.9,
        scaleZ: 0.5,
      });
      world.set(capA, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#9f1239', shininess: 48, specularStrength: 0.5 },
      });

      const capB = world.create();
      world.set(capB, Transform3D, {
        x: spec.axis === 'x' ? spec.centerX + halfLen : spec.centerX,
        y: spec.height,
        z: spec.axis === 'x' ? spec.centerZ : spec.centerZ + halfLen,
        scaleX: 0.5,
        scaleY: 0.9,
        scaleZ: 0.5,
      });
      world.set(capB, Mesh3D, {
        geometry: this.unitBox,
        material: { color: '#9f1239', shininess: 48, specularStrength: 0.5 },
      });

      this.lasers.push({
        entity,
        capA,
        capB,
        spec,
        x: spec.centerX,
        z: spec.centerZ,
      });
    }
  }

  private resolveLaserRay(origin: Vec3, direction: Vec3): FireResult {
    this.fireCooldown = FIRE_COOLDOWN;
    this.emitSound('laser');

    const hits = raycast3D(this._world, { origin, direction }, 95, {
      ignore: this.player,
      mask: GROUP_WORLD | GROUP_ENEMY | GROUP_BOSS,
    });
    const hit = hits[0];

    const playerT = this._world.require(this.player, Transform3D);
    const muzzle: Vec3 = { x: playerT.x, y: playerT.y + 0.45, z: playerT.z };
    const endPoint: Vec3 = hit
      ? hit.point
      : {
          x: origin.x + direction.x * 48,
          y: origin.y + direction.y * 48,
          z: origin.z + direction.z * 48,
        };

    this.spawnLaserBeam(muzzle, endPoint, hit ? '#38bdf8' : '#7dd3fc');

    if (!hit) {
      return { fired: true, hit: false };
    }

    // 检查是否命中哨兵无人机
    const drone = this.drones.find((d) => d.alive && this.sameEntity(d.entity, hit.entity));
    if (drone) {
      const isCrit = this.combo >= 2 || Math.abs(hit.point.y - this._world.require(drone.entity, Transform3D).y) < 0.25;
      const damage = isCrit ? BASE_LASER_DAMAGE + CRIT_BONUS_DAMAGE : BASE_LASER_DAMAGE;
      drone.hp = Math.max(0, drone.hp - damage);
      drone.hitFlashTimer = 0.14;
      drone.material.color = '#ffffff';

      this.spawnSpark(hit.point, isCrit ? '#fbbf24' : '#38bdf8', isCrit ? 2.1 : 1.5, 0.22);

      if (drone.hp <= 0) {
        this.destroyDrone(drone, hit.point);
        return {
          fired: true,
          hit: true,
          hitKind: 'drone',
          targetId: drone.id,
          damage,
          crit: isCrit,
          killed: true,
          distance: hit.distance,
          hitPoint: hit.point,
        };
      }

      this.emitSound(isCrit ? 'crit' : 'hit');
      this.spawnPopup(
        isCrit ? `CRIT! -${damage}` : `-${damage}`,
        { x: hit.point.x, y: hit.point.y + 0.5, z: hit.point.z },
        isCrit ? '#fde047' : '#bae6fd',
      );
      return {
        fired: true,
        hit: true,
        hitKind: 'drone',
        targetId: drone.id,
        damage,
        crit: isCrit,
        killed: false,
        distance: hit.distance,
        hitPoint: hit.point,
      };
    }

    // 检查是否命中 Boss
    if (this.boss && this.boss.alive && this.sameEntity(this.boss.root, hit.entity)) {
      const isCrit = this.combo >= 2;
      const damage = isCrit ? BASE_LASER_DAMAGE + CRIT_BONUS_DAMAGE : BASE_LASER_DAMAGE;
      this.boss.hp = Math.max(0, this.boss.hp - damage);
      this.boss.hitFlashTimer = 0.14;
      if (this.boss.coreMaterial) {
        this.boss.coreMaterial.color = '#ffffff';
      }

      this.addScore(30, false);
      this.spawnSpark(hit.point, isCrit ? '#fde047' : '#f472b6', isCrit ? 2.4 : 1.8, 0.24);

      if (this.boss.hp > 0 && this.boss.hp <= this.boss.maxHp * 0.5 && this.boss.phase === 1) {
        this.boss.phase = 2;
        this.spawnPopup(
          'BOSS 过载形态！',
          { x: hit.point.x, y: hit.point.y + 1.4, z: hit.point.z },
          '#fbbf24',
        );
      }

      if (this.boss.hp <= 0) {
        this.defeatBoss(hit.point);
        return {
          fired: true,
          hit: true,
          hitKind: 'boss',
          targetId: 0,
          damage,
          crit: isCrit,
          killed: true,
          distance: hit.distance,
          hitPoint: hit.point,
        };
      }

      this.emitSound(isCrit ? 'crit' : 'hit');
      this.spawnPopup(
        isCrit ? `CRIT! -${damage}` : `-${damage}`,
        { x: hit.point.x, y: hit.point.y + 0.65, z: hit.point.z },
        isCrit ? '#fde047' : '#f9a8d4',
      );
      return {
        fired: true,
        hit: true,
        hitKind: 'boss',
        targetId: 0,
        damage,
        crit: isCrit,
        killed: false,
        distance: hit.distance,
        hitPoint: hit.point,
      };
    }

    // 命中墙壁/地形
    this.spawnSpark(hit.point, '#94a3b8', 0.95, 0.15);
    return {
      fired: true,
      hit: true,
      hitKind: 'world',
      distance: hit.distance,
      hitPoint: hit.point,
    };
  }

  private destroyDrone(drone: DroneEntity, hitPoint: Vec3): void {
    drone.alive = false;
    this.dronesDestroyed++;
    this.incrementCombo();
    const earned = this.addScore(200, true);

    for (const e of [drone.billboard, drone.visor, drone.wingL, drone.wingR, drone.entity]) {
      if (this._world.isAlive(e)) this._world.destroy(e);
    }

    this.spawnSpark(hitPoint, '#fb923c', 3.2, 0.34);
    this.spawnSpark(
      { x: hitPoint.x + 0.35, y: hitPoint.y + 0.25, z: hitPoint.z },
      '#fef08a',
      2.2,
      0.26,
    );
    this.spawnPopup(`+${earned}`, { x: hitPoint.x, y: hitPoint.y + 0.6, z: hitPoint.z }, '#fde047');
    this.emitSound('explode');
    this.checkWarpGateActivation();
  }

  private defeatBoss(hitPoint: Vec3): void {
    if (!this.boss) return;
    this.boss.alive = false;
    this.incrementCombo();
    const earned = this.addScore(1500, false);

    // 摧毁 Boss GLB 层级与剩余无人机
    const toDestroy = [
      this.boss.glowBillboard,
      this.boss.auraDome,
      ...this.boss.glbEntities,
      this.boss.root,
    ];
    for (const e of toDestroy) {
      if (this._world.isAlive(e)) this._world.destroy(e);
    }
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      drone.alive = false;
      for (const e of [drone.billboard, drone.visor, drone.wingL, drone.wingR, drone.entity]) {
        if (this._world.isAlive(e)) this._world.destroy(e);
      }
    }

    this.spawnSpark(hitPoint, '#fbbf24', 5.2, 0.55);
    this.spawnPopup(
      `BOSS 击破 +${earned}`,
      { x: hitPoint.x, y: hitPoint.y + 1.0, z: hitPoint.z },
      '#fde047',
    );
    this.emitSound('explode');
    this.emitSound('victory');
    this.phase = 'victory';
  }

  private animateSceneProps(dt: number): void {
    const haloT = this._world.require(this.playerHaloPivot, Transform3D);
    haloT.ry = (haloT.ry ?? 0) + dt * 2.6;

    if (this.warpGate && this._world.isAlive(this.warpGate.root)) {
      const gateT = this._world.require(this.warpGate.root, Transform3D);
      gateT.ry = (gateT.ry ?? 0) + dt * (this.warpGate.active ? 1.85 : 0.65);
      gateT.y = this.warpGate.position.y + Math.sin(this.elapsedTime * 2.6) * 0.16;

      const domeT = this._world.require(this.warpGate.dome, Transform3D);
      domeT.ry = (domeT.ry ?? 0) - dt * 0.45;
    }

    for (const core of this.cores) {
      if (core.collected || !this._world.isAlive(core.entity)) continue;
      const t = this._world.require(core.entity, Transform3D);
      t.y = core.baseY + Math.sin(this.elapsedTime * 3.1 + core.phase) * 0.18;
      t.ry = (t.ry ?? 0) + dt * 1.6;
    }
  }

  private updateCores(dt: number, playerT: { x: number; y: number; z: number }): void {
    for (const core of this.cores) {
      if (core.collected) {
        // Level 3 护盾核定期刷新
        if (core.kind === 'shield' && core.respawnTimer > 0) {
          core.respawnTimer -= dt;
          if (core.respawnTimer <= 0) {
            core.collected = false;
            this._world.require(core.entity, Mesh3D).visible = true;
            this._world.require(core.billboard, Billboard3D).visible = true;
          }
        }
        continue;
      }
      if (!this._world.isAlive(core.entity)) continue;

      const ct = this._world.require(core.entity, Transform3D);
      const dist = Math.hypot(ct.x - playerT.x, ct.y - playerT.y, ct.z - playerT.z);
      if (dist <= 1.45) {
        core.collected = true;
        this.incrementCombo();
        if (core.kind === 'shield') {
          const healed = this.hp < this.maxHp;
          if (healed) this.hp = Math.min(this.maxHp, this.hp + 1);
          const earned = this.addScore(150, true);
          this._world.require(core.entity, Mesh3D).visible = false;
          this._world.require(core.billboard, Billboard3D).visible = false;
          core.respawnTimer = 10.0;
          this.emitSound('shield');
          this.spawnSpark({ x: ct.x, y: ct.y, z: ct.z }, '#34d399', 2.0, 0.26);
          this.spawnPopup(
            healed ? `SHIELD +1 · +${earned}` : `OVERCHARGE +${earned}`,
            { x: ct.x, y: ct.y + 0.65, z: ct.z },
            '#6ee7b7',
          );
        } else {
          this.coresCollected++;
          const earned = this.addScore(100, true);
          if (this._world.isAlive(core.billboard)) this._world.destroy(core.billboard);
          if (this._world.isAlive(core.entity)) this._world.destroy(core.entity);
          this.emitSound('collect');
          this.spawnSpark({ x: ct.x, y: ct.y, z: ct.z }, core.glow, 1.9, 0.25);
          this.spawnPopup(`+${earned}`, { x: ct.x, y: ct.y + 0.65, z: ct.z }, '#7dd3fc');
          this.checkWarpGateActivation();
        }
      }
    }
  }

  private updateDrones(dt: number, playerT: { x: number; y: number; z: number }): void {
    const boltSpeed = this.levelIndex === 0 ? 9.5 : this.levelIndex === 1 ? 11.4 : 12.2;
    for (const drone of this.drones) {
      if (!drone.alive || !this._world.isAlive(drone.entity)) continue;

      drone.orbitAngle += dt * drone.spec.speed;
      const t = this._world.require(drone.entity, Transform3D);
      t.x = drone.spec.anchorX + Math.cos(drone.orbitAngle) * drone.spec.radiusX;
      t.z = drone.spec.anchorZ + Math.sin(drone.orbitAngle) * drone.spec.radiusZ;
      t.y = drone.spec.anchorY + Math.sin(drone.orbitAngle * 2.0) * 0.25;
      t.ry = Math.atan2(playerT.x - t.x, playerT.z - t.z);

      if (drone.hitFlashTimer > 0) {
        drone.hitFlashTimer -= dt;
        if (drone.hitFlashTimer <= 0) {
          drone.material.color = drone.baseColor;
        }
      }

      // 近身接触伤害
      const dist = Math.hypot(t.x - playerT.x, t.y - playerT.y, t.z - playerT.z);
      if (dist <= 1.45) {
        this.applyPlayerDamage(1, '-1 HP 撞击');
      }

      // 周期发射等离子弹
      drone.fireCooldown -= dt;
      if (drone.fireCooldown <= 0 && dist <= 24) {
        drone.fireCooldown = drone.spec.fireInterval;
        this.spawnEnemyProjectile(
          { x: t.x, y: t.y - 0.1, z: t.z },
          { x: playerT.x, y: playerT.y + 0.25, z: playerT.z },
          boltSpeed,
          '#f43f5e',
        );
      }
    }
  }

  private updateLasers(dt: number, playerT: { x: number; y: number; z: number }): void {
    for (const laser of this.lasers) {
      const offset =
        Math.sin(this.elapsedTime * laser.spec.sweepSpeed + laser.spec.phase) *
        laser.spec.sweepRange;
      const x = laser.spec.axis === 'x' ? laser.spec.centerX : laser.spec.centerX + offset;
      const z = laser.spec.axis === 'x' ? laser.spec.centerZ + offset : laser.spec.centerZ;
      laser.x = x;
      laser.z = z;

      const lt = this._world.require(laser.entity, Transform3D);
      lt.x = x;
      lt.z = z;

      const halfLen = laser.spec.length * 0.5;
      const capAT = this._world.require(laser.capA, Transform3D);
      const capBT = this._world.require(laser.capB, Transform3D);
      if (laser.spec.axis === 'x') {
        capAT.x = x - halfLen;
        capAT.z = z;
        capBT.x = x + halfLen;
        capBT.z = z;
      } else {
        capAT.x = x;
        capAT.z = z - halfLen;
        capBT.x = x;
        capBT.z = z + halfLen;
      }

      // 玩家跨越激光高度（跳跃 > 1.38m）即可无伤跳过
      const withinLength =
        laser.spec.axis === 'x'
          ? Math.abs(playerT.x - x) <= halfLen + 0.35
          : Math.abs(playerT.z - z) <= halfLen + 0.35;
      const crossDist =
        laser.spec.axis === 'x' ? Math.abs(playerT.z - z) : Math.abs(playerT.x - x);
      const playerBottomY = playerT.y - 0.72;
      if (withinLength && crossDist <= 0.62 && playerBottomY < laser.spec.height + 0.28) {
        this.applyPlayerDamage(1, '-1 HP 激光屏障');
      }
    }
  }

  private updateBoss(dt: number, playerT: { x: number; y: number; z: number }): void {
    if (!this.boss || !this.boss.alive || !this._world.isAlive(this.boss.root)) return;

    const speedMult = this.boss.phase === 2 ? 1.55 : 1.0;
    this.boss.orbitTime += dt * speedMult;

    const bt = this._world.require(this.boss.root, Transform3D);
    bt.x = Math.sin(this.boss.orbitTime * 0.65) * 4.2;
    bt.y = 3.1 + Math.sin(this.boss.orbitTime * 1.6) * 0.35;
    bt.z = -3.4 + Math.cos(this.boss.orbitTime * 0.45) * 1.6;
    bt.ry = (bt.ry ?? 0) + dt * (this.boss.phase === 2 ? 1.8 : 0.95);

    if (this.boss.hitFlashTimer > 0) {
      this.boss.hitFlashTimer -= dt;
      if (this.boss.hitFlashTimer <= 0 && this.boss.coreMaterial) {
        this.boss.coreMaterial.color = this.boss.phase === 2 ? '#fb7185' : this.boss.baseColor;
      }
    }

    const dist = Math.hypot(bt.x - playerT.x, bt.y - playerT.y, bt.z - playerT.z);
    if (dist <= 2.35) {
      this.applyPlayerDamage(1, '-1 HP 核心冲击');
    }

    this.boss.fireCooldown -= dt;
    if (this.boss.fireCooldown <= 0) {
      this.boss.fireCooldown = this.boss.phase === 2 ? 1.9 : 2.55;
      const fanCount = this.boss.phase === 2 ? 5 : 3;
      const baseAngle = Math.atan2(playerT.x - bt.x, playerT.z - bt.z);
      const spread = 0.26;
      const speed = this.boss.phase === 2 ? 13.0 : 10.8;
      for (let i = 0; i < fanCount; i++) {
        const offsetAngle = (i - (fanCount - 1) * 0.5) * spread;
        const angle = baseAngle + offsetAngle;
        const target: Vec3 = {
          x: bt.x + Math.sin(angle) * 14,
          y: playerT.y + 0.25,
          z: bt.z + Math.cos(angle) * 14,
        };
        this.spawnEnemyProjectile(
          { x: bt.x, y: bt.y - 0.3, z: bt.z },
          target,
          speed,
          this.boss.phase === 2 ? '#fbbf24' : '#e879f9',
        );
      }
    }
  }

  private spawnEnemyProjectile(origin: Vec3, target: Vec3, speed: number, color: string): void {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;

    const entity = this._world.create();
    this._world.set(entity, Transform3D, {
      x: origin.x,
      y: origin.y,
      z: origin.z,
      scaleX: 0.44,
      scaleY: 0.44,
      scaleZ: 0.44,
    });
    this._world.set(entity, Mesh3D, {
      geometry: this.unitSphere,
      material: { color, unlit: true },
    });

    const billboard = this._world.create();
    this._world.set(billboard, Transform3D, { x: 0, y: 0, z: 0, parent: entity });
    this._world.set(billboard, Billboard3D, {
      ...(this.glowImage ? { image: this.glowImage } : {}),
      width: 1.25,
      height: 1.25,
      tint: color,
      opacity: 0.85,
      blendMode: 'additive',
      mode: 'spherical',
    });

    this.enemyProjectiles.push({
      entity,
      billboard,
      vx: (dx / len) * speed,
      vy: (dy / len) * speed,
      vz: (dz / len) * speed,
      ttl: 3.4,
    });
  }

  private updateEnemyProjectiles(dt: number, playerT: { x: number; y: number; z: number }): void {
    const limit = this.currentLevel.arenaHalf + 1.0;
    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
      const proj = this.enemyProjectiles[i]!;
      proj.ttl -= dt;
      if (!this._world.isAlive(proj.entity) || proj.ttl <= 0) {
        this.destroyProjectileAt(i);
        continue;
      }

      const pt = this._world.require(proj.entity, Transform3D);
      pt.x += proj.vx * dt;
      pt.y += proj.vy * dt;
      pt.z += proj.vz * dt;

      if (Math.abs(pt.x) > limit || Math.abs(pt.z) > limit || pt.y < 0.1) {
        this.destroyProjectileAt(i);
        continue;
      }

      const dist = Math.hypot(pt.x - playerT.x, pt.y - (playerT.y + 0.1), pt.z - playerT.z);
      if (dist <= 0.92) {
        this.destroyProjectileAt(i);
        this.applyPlayerDamage(1, '-1 HP 能量弹');
      }
    }
  }

  private destroyProjectileAt(index: number): void {
    const proj = this.enemyProjectiles[index]!;
    if (this._world.isAlive(proj.billboard)) this._world.destroy(proj.billboard);
    if (this._world.isAlive(proj.entity)) this._world.destroy(proj.entity);
    this.enemyProjectiles.splice(index, 1);
  }

  private checkWarpGateActivation(): void {
    if (!this.warpGate || this.warpGate.active) return;
    if (
      this.coresCollected >= this.currentLevel.coresTarget &&
      this.dronesDestroyed >= this.currentLevel.dronesTarget
    ) {
      this.warpGate.active = true;
      this.warpGate.domeMaterial.color = '#34d399';
      this.warpGate.domeMaterial.opacity = 0.34;
      this.warpGate.glowComponent.tint = '#6ee7b7';
      this.warpGate.glowComponent.opacity = 0.95;

      const gp = this.warpGate.position;
      this.spawnSpark({ x: gp.x, y: gp.y + 0.3, z: gp.z }, '#34d399', 4.0, 0.45);
      this.spawnPopup('跃迁门已激活！', { x: gp.x, y: gp.y + 1.8, z: gp.z }, '#6ee7b7');
      this.emitSound('gate-ready');
    }
  }

  private updateWarpGate(playerT: { x: number; y: number; z: number }): void {
    if (!this.warpGate || !this.warpGate.active) return;
    const gp = this.warpGate.position;
    const dist = Math.hypot(playerT.x - gp.x, playerT.z - gp.z);
    if (dist <= 2.85 && Math.abs(playerT.y - gp.y) <= 2.4) {
      this.addScore(500, false);
      this.emitSound('level-clear');
      this.phase = this.levelIndex + 1 >= LEVEL_DEFINITIONS.length ? 'victory' : 'level-clear';
    }
  }

  private spawnLaserBeam(start: Vec3, end: Vec3, color: string): void {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.05) return;

    const ry = Math.atan2(dx, dz);
    const rx = Math.atan2(-dy, Math.hypot(dx, dz));
    const entity = this._world.create();
    this._world.set(entity, Transform3D, {
      x: (start.x + end.x) * 0.5,
      y: (start.y + end.y) * 0.5,
      z: (start.z + end.z) * 0.5,
      rx,
      ry,
      rz: 0,
      scaleX: 0.085,
      scaleY: 0.085,
      scaleZ: len,
    });
    this._world.set(entity, Mesh3D, {
      geometry: this.unitBox,
      material: { color, unlit: true },
    });

    this.transientFx.push({
      entity,
      ttl: 0.1,
      maxTtl: 0.1,
      kind: 'beam',
      expandSpeed: 0,
      initialSize: 0.085,
    });
  }

  private spawnSpark(pos: Vec3, tint: string, size: number, duration: number): void {
    const entity = this._world.create();
    this._world.set(entity, Transform3D, { x: pos.x, y: pos.y, z: pos.z });
    this._world.set(entity, Billboard3D, {
      ...(this.glowImage ? { image: this.glowImage } : {}),
      width: size,
      height: size,
      tint,
      opacity: 0.96,
      blendMode: 'additive',
      mode: 'spherical',
    });

    this.transientFx.push({
      entity,
      ttl: duration,
      maxTtl: duration,
      kind: 'spark',
      expandSpeed: 2.2,
      initialSize: size,
    });
  }

  private updateTransientFx(dt: number): void {
    for (let i = this.transientFx.length - 1; i >= 0; i--) {
      const fx = this.transientFx[i]!;
      fx.ttl -= dt;
      if (fx.ttl <= 0 || !this._world.isAlive(fx.entity)) {
        if (this._world.isAlive(fx.entity)) this._world.destroy(fx.entity);
        this.transientFx.splice(i, 1);
        continue;
      }

      const ratio = fx.ttl / fx.maxTtl;
      if (fx.kind === 'spark') {
        const bb = this._world.require(fx.entity, Billboard3D);
        const grown = fx.initialSize * (1 + (1 - ratio) * fx.expandSpeed * 0.45);
        bb.width = grown;
        bb.height = grown;
        bb.opacity = ratio;
      } else {
        const t = this._world.require(fx.entity, Transform3D);
        const thickness = Math.max(0.015, fx.initialSize * ratio);
        t.scaleX = thickness;
        t.scaleY = thickness;
      }
    }
  }

  private spawnPopup(text: string, pos: Vec3, color: string): void {
    this.popups.push({
      id: this.nextPopupId++,
      text,
      color,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      age: 0,
      duration: 1.05,
    });
    if (this.popups.length > 16) {
      this.popups.shift();
    }
  }

  private updatePopups(dt: number): void {
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i]!;
      p.age += dt;
      if (p.age >= p.duration) {
        this.popups.splice(i, 1);
      }
    }
  }

  private syncCamera(): void {
    if (this.phase === 'menu') {
      const radius = 16.5;
      this._camera.x = Math.sin(this.menuOrbitAngle) * radius;
      this._camera.y = 7.4;
      this._camera.z = Math.cos(this.menuOrbitAngle) * radius;
      this._camera.lookAt(0, 1.5, -1.5);
      return;
    }

    const pt = this._world.require(this.player, Transform3D);
    const targetX = pt.x;
    const targetY = pt.y + 1.0;
    const targetZ = pt.z;
    this._camera.x = targetX + Math.sin(this.yaw) * Math.cos(this.pitch) * this.distance;
    this._camera.y = Math.max(0.65, targetY + Math.sin(this.pitch) * this.distance);
    this._camera.z = targetZ + Math.cos(this.yaw) * Math.cos(this.pitch) * this.distance;
    this._camera.lookAt(targetX, targetY, targetZ);
  }

  private incrementCombo(): void {
    this.combo = Math.min(9, this.combo + 1);
    this.comboTimer = COMBO_DECAY;
  }

  private addScore(basePoints: number, applyCombo: boolean): number {
    const mult = applyCombo && this.combo > 1 ? 1 + (this.combo - 1) * 0.25 : 1;
    const earned = Math.round(basePoints * mult);
    this.score += earned;
    if (this.score > this.highScore) {
      this.highScore = this.score;
    }
    return earned;
  }

  private countRenderable3DEntities(): number {
    let count = 0;
    for (const entity of this._world.query(Mesh3D)) {
      if (this._world.require(entity, Mesh3D).visible !== false) count++;
    }
    for (const entity of this._world.query(Billboard3D)) {
      if (this._world.require(entity, Billboard3D).visible !== false) count++;
    }
    return count;
  }

  private sameEntity(a: Entity, b: Entity): boolean {
    return (
      a === b ||
      (a.worldId === b.worldId && a.index === b.index && a.generation === b.generation)
    );
  }

  private emitSound(event: SoundEvent): void {
    this.onSound?.(event);
  }
}
