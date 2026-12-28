import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { World, type Entity } from '@xiaobaibaifqy/jingchuanchu-ecs';
import { bindPointerLock } from '@xiaobaibaifqy/jingchuanchu-input/pointer-lock';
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
  prepareWebGPU3DRendererFactory,
  raycast3D,
  type Material3D,
  type Transform3DData,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d';

const LOGICAL_WIDTH = 1200;
const LOGICAL_HEIGHT = 675;

// 碰撞分层掩码：静态场景、玩家、可收集晶核、GLB 水晶碑
const GROUP_WORLD = 1 << 0;
const GROUP_PLAYER = 1 << 1;
const GROUP_COLLECTIBLE = 1 << 2;
const GROUP_MONUMENT = 1 << 3;

const PLAYER_SPAWN = { x: 0, y: 0.85, z: 7.4 } as const;
const DEFAULT_CAMERA = { yaw: 0.24, pitch: 0.34, distance: 9.6 } as const;
const MOVE_SPEED = 6.4;
const JUMP_SPEED = 8.6;
const GRAVITY = 21.0;
const PICK_COLLECT_RANGE = 8.5;
const TOUCH_COLLECT_RANGE = 1.35;

interface CollectibleOrb {
  readonly id: number;
  readonly name: string;
  readonly entity: Entity;
  readonly billboard: Entity;
  readonly baseY: number;
  readonly phase: number;
  collected: boolean;
}

interface PickableTarget {
  readonly name: string;
  readonly material?: Material3D;
  readonly baseColor?: string;
  readonly collectible?: CollectibleOrb;
}

/**
 * 构造一个符合 glTF 2.0 / GLB 规范的内存二进制菱晶碑模型（含父子双节点与双材质），
 * 供 `parseGlb` + `instantiateGltf` 直接解析实例化，无需外部资产文件。
 */
function buildCrystalMonumentGlb(): Uint8Array {
  const r = 0.72;
  const h = 1.25;
  const T = [0, h, 0] as const;
  const B = [0, -h, 0] as const;
  const E0 = [r, 0, 0] as const;
  const E1 = [0, 0, -r] as const;
  const E2 = [-r, 0, 0] as const;
  const E3 = [0, 0, r] as const;

  // 每个三角面使用独立顶点，便于 parseGlb 自动生成锐利的平面法线（CCW 外向绕序）。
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

  const posBytes = positions.byteLength; // 24 * 12 = 288
  const idxBytes = indices.byteLength; // 24 * 2 = 48
  const binRawLength = posBytes + idxBytes; // 336 (已满足 4 字节对齐)
  const binPaddedLength = Math.ceil(binRawLength / 4) * 4;

  const sinHalf45 = Math.sin(Math.PI / 8);
  const cosHalf45 = Math.cos(Math.PI / 8);

  const gltfJson = {
    asset: { version: '2.0', generator: 'jingchuanchu-demo-3d-m4' },
    scene: 0,
    scenes: [{ name: 'CrystalMonument', nodes: [0] }],
    nodes: [
      {
        name: 'CrystalCore',
        mesh: 0,
        children: [1],
      },
      {
        name: 'CrystalCrown',
        mesh: 1,
        translation: [0, 1.48, 0],
        rotation: [0, sinHalf45, 0, cosHalf45],
        scale: [0.38, 0.38, 0.38],
      },
    ],
    meshes: [
      {
        name: 'SapphireDiamond',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }],
      },
      {
        name: 'GoldenCrownDiamond',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 1, mode: 4 }],
      },
    ],
    materials: [
      {
        name: 'SapphireCrystal',
        pbrMetallicRoughness: { baseColorFactor: [0.22, 0.78, 0.98, 1.0] },
      },
      {
        name: 'SolarGoldCrystal',
        pbrMetallicRoughness: { baseColorFactor: [0.98, 0.76, 0.22, 1.0] },
      },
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

  // 12-byte GLB 2.0 Header
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);

  // Chunk 0: JSON (以 ASCII 空格 0x20 补齐 4 字节)
  let offset = 12;
  view.setUint32(offset, jsonPaddedLength, true);
  view.setUint32(offset + 4, 0x4e4f534a, true); // 'JSON'
  offset += 8;
  glb.set(jsonRaw, offset);
  glb.fill(0x20, offset + jsonRaw.byteLength, offset + jsonPaddedLength);
  offset += jsonPaddedLength;

  // Chunk 1: BIN (以 0x00 补齐 4 字节)
  view.setUint32(offset, binPaddedLength, true);
  view.setUint32(offset + 4, 0x004e4942, true); // 'BIN\0'
  offset += 8;
  glb.set(new Uint8Array(positions.buffer, positions.byteOffset, posBytes), offset);
  glb.set(new Uint8Array(indices.buffer, indices.byteOffset, idxBytes), offset + posBytes);

  return glb;
}

/** 生成离屏径向辉光贴图，供 `Billboard3D`（加色混合）共享使用。 */
function createRadialGlowTexture(): HTMLCanvasElement {
  const size = 128;
  const texCanvas = document.createElement('canvas');
  texCanvas.width = size;
  texCanvas.height = size;
  const ctx = texCanvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.72)');
    grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.22)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return texCanvas;
}

function countRenderable3DEntities(world: World): number {
  let count = 0;
  for (const entity of world.query(Mesh3D)) {
    if (world.require(entity, Mesh3D).visible !== false) count++;
  }
  for (const entity of world.query(Billboard3D)) {
    if (world.require(entity, Billboard3D).visible !== false) count++;
  }
  return count;
}

async function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const overlay = document.getElementById('overlay') as HTMLDivElement;
  const crosshair = document.getElementById('crosshair') as HTMLDivElement;
  const statsEl = document.getElementById('stats') as HTMLDivElement;
  const scoreEl = document.getElementById('score') as HTMLSpanElement;
  const pickInfoEl = document.getElementById('pick-info') as HTMLSpanElement;
  const lockBtn = document.getElementById('lock-btn') as HTMLButtonElement;
  const resetBtn = document.getElementById('reset-btn') as HTMLButtonElement;

  let factory;
  try {
    factory = await prepareWebGPU3DRendererFactory({ powerPreference: 'high-performance' });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    statsEl.textContent = `WebGPU 3D 不可用：${msg}`;
    const errEl = document.createElement('div');
    errEl.className = 'error';
    errEl.textContent = `当前环境不支持 WebGPU 3D：${msg}`;
    overlay.appendChild(errEl);
    return;
  }

  const renderer = factory.create(canvas, LOGICAL_WIDTH, LOGICAL_HEIGHT, window.devicePixelRatio || 1);
  const world = new World();
  const scope = new Scope();

  const camera = new Camera3D({
    x: 0,
    y: 4.5,
    z: 15.5,
    targetX: 0,
    targetY: 1.5,
    targetZ: 0,
    fov: (52 * Math.PI) / 180,
    near: 0.1,
    far: 200,
  });
  world.setResource(ActiveCamera3D, camera);

  // 1. M1 光照（方向光 + 环境光）
  const lights = world.create();
  world.set(lights, DirectionalLight3D, {
    dirX: 0.62,
    dirY: 1.0,
    dirZ: 0.48,
    color: '#fff7ed',
    intensity: 1.08,
  });
  world.set(lights, AmbientLight3D, {
    color: '#64748b',
    intensity: 0.56,
  });

  const pickables = new Map<Entity, PickableTarget>();

  // 2. 地面平面 + 物理地面碰撞体 + 四周不可见竞技场边界墙
  const ground = world.create();
  world.set(ground, Transform3D, { x: 0, y: 0, z: 0 });
  const groundMaterial: Material3D = {
    color: '#1e293b',
    doubleSided: true,
    shininess: 18,
    specularStrength: 0.16,
  };
  world.set(ground, Mesh3D, {
    geometry: createPlaneGeometry(24, 24, 1, 1),
    material: groundMaterial,
  });
  // 地面碰撞体向下偏移 0.5，确保上表面精确落在 y = 0。
  world.set(ground, Collider3D, {
    kind: 'box',
    width: 24,
    height: 1,
    depth: 24,
    offsetY: -0.5,
    group: GROUP_WORLD,
    solid: true,
  });
  pickables.set(ground, { name: '竞技场地面', material: groundMaterial, baseColor: '#1e293b' });

  const wallSpecs = [
    { x: 0, z: -10.8, w: 22.4, d: 0.8 },
    { x: 0, z: 10.8, w: 22.4, d: 0.8 },
    { x: -10.8, z: 0, w: 0.8, d: 22.4 },
    { x: 10.8, z: 0, w: 0.8, d: 22.4 },
  ] as const;
  for (const wall of wallSpecs) {
    const e = world.create();
    world.set(e, Transform3D, { x: wall.x, y: 2.5, z: wall.z });
    world.set(e, Collider3D, {
      kind: 'box',
      width: wall.w,
      height: 5,
      depth: wall.d,
      group: GROUP_WORLD,
      solid: true,
    });
  }

  // 3. M3 GPU Instancing：48 个共享同一 BoxGeometry 的围栏柱与地面装饰块（合批为 1 次 DrawCall）
  const instancedBoxGeometry = createBoxGeometry(1, 1, 1);
  const borderSteps = [-10.8, -8.1, -5.4, -2.7, 0, 2.7, 5.4, 8.1, 10.8];
  const borderCoords: Array<{ x: number; z: number; corner: boolean; index: number }> = [];
  let borderIdx = 0;
  for (const x of borderSteps) {
    borderCoords.push({ x, z: -10.8, corner: Math.abs(x) === 10.8, index: borderIdx++ });
    borderCoords.push({ x, z: 10.8, corner: Math.abs(x) === 10.8, index: borderIdx++ });
  }
  for (const z of borderSteps.slice(1, -1)) {
    borderCoords.push({ x: -10.8, z, corner: false, index: borderIdx++ });
    borderCoords.push({ x: 10.8, z, corner: false, index: borderIdx++ });
  }
  for (const post of borderCoords) {
    const h = post.corner ? 2.6 : post.index % 2 === 0 ? 1.85 : 1.35;
    const w = post.corner ? 0.92 : 0.62;
    const entity = world.create();
    world.set(entity, Transform3D, {
      x: post.x,
      y: h * 0.5,
      z: post.z,
      scaleX: w,
      scaleY: h,
      scaleZ: w,
    });
    world.set(entity, Mesh3D, {
      geometry: instancedBoxGeometry,
      material: {
        color: post.corner ? '#38bdf8' : post.index % 2 === 0 ? '#334155' : '#475569',
        shininess: 36,
        specularStrength: 0.35,
      },
    });
  }

  // 16 块共享 instancedBoxGeometry 的地面装饰嵌板（32 + 16 = 48 个实例化网格）
  const tileCoords = [-6.6, -2.2, 2.2, 6.6];
  for (let ix = 0; ix < tileCoords.length; ix++) {
    for (let iz = 0; iz < tileCoords.length; iz++) {
      const entity = world.create();
      world.set(entity, Transform3D, {
        x: tileCoords[ix]!,
        y: 0.025,
        z: tileCoords[iz]!,
        scaleX: 1.65,
        scaleY: 0.05,
        scaleZ: 1.65,
      });
      world.set(entity, Mesh3D, {
        geometry: instancedBoxGeometry,
        material: {
          color: (ix + iz) % 2 === 0 ? '#1e3a5f' : '#253549',
          shininess: 28,
          specularStrength: 0.25,
        },
      });
    }
  }

  // 4. 实体圆柱障碍物（参与 moveAndSlide3D 碰撞、raycast3D 拾取与 Billboard3D 深度遮挡）
  const pillarGeometry = createCylinderGeometry(0.62, 0.72, 3.6, 20);
  const pillarSpecs = [
    { name: '北西能量柱', x: -5.2, z: -4.4, color: '#10b981' },
    { name: '北东能量柱', x: 5.2, z: -4.4, color: '#10b981' },
    { name: '南西能量柱', x: -5.2, z: 3.2, color: '#0ea5e9' },
    { name: '南东能量柱', x: 5.2, z: 3.2, color: '#0ea5e9' },
  ] as const;
  for (const spec of pillarSpecs) {
    const entity = world.create();
    const mat: Material3D = { color: spec.color, shininess: 40, specularStrength: 0.4 };
    world.set(entity, Transform3D, { x: spec.x, y: 1.8, z: spec.z });
    world.set(entity, Mesh3D, { geometry: pillarGeometry, material: mat });
    world.set(entity, Collider3D, {
      kind: 'box',
      width: 1.36,
      height: 3.6,
      depth: 1.36,
      group: GROUP_WORLD,
      solid: true,
    });
    pickables.set(entity, { name: spec.name, material: mat, baseColor: spec.color });
  }

  // 5. 可跳跃平台（验证 3D 跳跃 + grounded 着陆判定）
  const platformGeometry = createBoxGeometry(2.8, 0.5, 2.8);
  const platformSpecs = [
    { name: '西侧跃升台', x: -6.2, y: 0.75, z: -0.6, color: '#6366f1' },
    { name: '东侧跃升台', x: 6.2, y: 0.75, z: -0.6, color: '#6366f1' },
    { name: '中央观景台', x: 0, y: 0.65, z: 1.4, color: '#8b5cf6' },
  ] as const;
  for (const spec of platformSpecs) {
    const entity = world.create();
    const mat: Material3D = { color: spec.color, shininess: 32, specularStrength: 0.35 };
    world.set(entity, Transform3D, { x: spec.x, y: spec.y, z: spec.z });
    world.set(entity, Mesh3D, { geometry: platformGeometry, material: mat });
    world.set(entity, Collider3D, {
      kind: 'box',
      width: 2.8,
      height: 0.5,
      depth: 2.8,
      group: GROUP_WORLD,
      solid: true,
    });
    pickables.set(entity, { name: spec.name, material: mat, baseColor: spec.color });
  }

  // 6. 中央祭坛基座 + M3 GLB 水晶碑 + M1 半透明能量罩
  const pedestal = world.create();
  const pedestalMat: Material3D = { color: '#475569', shininess: 48, specularStrength: 0.45 };
  world.set(pedestal, Transform3D, { x: 0, y: 0.45, z: -4 });
  world.set(pedestal, Mesh3D, {
    geometry: createBoxGeometry(2.8, 0.9, 2.8),
    material: pedestalMat,
  });
  world.set(pedestal, Collider3D, {
    kind: 'box',
    width: 2.8,
    height: 0.9,
    depth: 2.8,
    group: GROUP_WORLD,
    solid: true,
  });
  pickables.set(pedestal, { name: '水晶碑基座', material: pedestalMat, baseColor: '#475569' });

  const glbScene = parseGlb(buildCrystalMonumentGlb());
  const monument = instantiateGltf(world, glbScene, { x: 0, y: 2.2, z: -4 });
  // 为 GLB 根节点挂接非实体射线碰撞体，支持鼠标点击拾取水晶碑
  world.set(monument.root, Collider3D, {
    kind: 'box',
    width: 1.55,
    height: 2.9,
    depth: 1.55,
    group: GROUP_MONUMENT,
    solid: false,
  });
  const monumentCoreMesh = monument.entities.find((e) => world.has(e, Mesh3D));
  const monumentMat = monumentCoreMesh ? world.require(monumentCoreMesh, Mesh3D).material : undefined;
  pickables.set(monument.root, {
    name: `GLB 水晶碑 (${glbScene.meshCount} 网格)`,
    ...(monumentMat ? { material: monumentMat } : {}),
    ...(monumentMat?.color ? { baseColor: monumentMat.color } : {}),
  });

  // 半透明能量罩（M1 透明排序与深度测试展示）
  const energyDome = world.create();
  world.set(energyDome, Transform3D, { x: 0, y: 2.15, z: -4 });
  world.set(energyDome, Mesh3D, {
    geometry: createSphereGeometry(2.45, 28, 18),
    material: {
      color: '#38bdf8',
      opacity: 0.24,
      doubleSided: true,
      shininess: 96,
      specularStrength: 0.78,
    },
  });

  // 7. M1 父子层级玩家角色（主体 + 前向面罩 + 环绕光环卫星）
  const player = world.create();
  world.set(player, Transform3D, {
    x: PLAYER_SPAWN.x,
    y: PLAYER_SPAWN.y,
    z: PLAYER_SPAWN.z,
    ry: Math.PI,
  });
  world.set(player, Mesh3D, {
    geometry: createBoxGeometry(0.84, 1.36, 0.84),
    material: { color: '#38bdf8', shininess: 56, specularStrength: 0.5 },
  });
  world.set(player, Collider3D, {
    kind: 'box',
    width: 0.86,
    height: 1.5,
    depth: 0.86,
    group: GROUP_PLAYER,
    solid: true,
  });

  const playerVisor = world.create();
  world.set(playerVisor, Transform3D, { x: 0, y: 0.28, z: 0.43, parent: player });
  world.set(playerVisor, Mesh3D, {
    geometry: createBoxGeometry(0.62, 0.22, 0.14),
    material: { color: '#e0f2fe', unlit: true },
  });

  const playerHaloPivot = world.create();
  world.set(playerHaloPivot, Transform3D, { x: 0, y: 0.92, z: 0, ry: 0, parent: player });

  const playerHaloOrb = world.create();
  world.set(playerHaloOrb, Transform3D, { x: 0.72, y: 0, z: 0, parent: playerHaloPivot });
  world.set(playerHaloOrb, Mesh3D, {
    geometry: createSphereGeometry(0.16, 14, 10),
    material: { color: '#fbbf24', shininess: 80, specularStrength: 0.7 },
  });

  // 8. 5 枚可收集能量晶核 + M2 `Billboard3D` 加色径向辉光（参与真实 3D 深度遮挡）
  const orbGeometry = createSphereGeometry(0.36, 20, 14);
  const glowTexture = createRadialGlowTexture();
  const orbSpecs = [
    { name: '苍穹晶核 #1', x: 0, y: 1.62, z: 1.4, color: '#38bdf8', glow: '#7dd3fc' },
    { name: '琥珀晶核 #2', x: -6.2, y: 1.72, z: -0.6, color: '#f59e0b', glow: '#fde68a' },
    { name: '翡翠晶核 #3', x: 6.2, y: 1.72, z: -0.6, color: '#10b981', glow: '#6ee7b7' },
    { name: '紫晶晶核 #4', x: -7.5, y: 1.15, z: -6.3, color: '#a855f7', glow: '#d8b4fe' },
    { name: '绯红晶核 #5', x: 7.5, y: 1.15, z: -6.3, color: '#f43f5e', glow: '#fda4af' },
  ] as const;

  const collectibles: CollectibleOrb[] = orbSpecs.map((spec, index) => {
    const entity = world.create();
    const mat: Material3D = { color: spec.color, shininess: 88, specularStrength: 0.75 };
    world.set(entity, Transform3D, { x: spec.x, y: spec.y, z: spec.z });
    world.set(entity, Mesh3D, { geometry: orbGeometry, material: mat });
    world.set(entity, Collider3D, {
      kind: 'sphere',
      radius: 0.62,
      group: GROUP_COLLECTIBLE,
      solid: false,
    });

    const billboard = world.create();
    world.set(billboard, Transform3D, { x: 0, y: 0, z: 0, parent: entity });
    world.set(billboard, Billboard3D, {
      image: glowTexture,
      width: 1.85,
      height: 1.85,
      tint: spec.glow,
      opacity: 0.92,
      blendMode: 'additive',
      mode: 'spherical',
    });

    const orb: CollectibleOrb = {
      id: index + 1,
      name: spec.name,
      entity,
      billboard,
      baseY: spec.y,
      phase: index * 1.15,
      collected: false,
    };
    pickables.set(entity, {
      name: spec.name,
      material: mat,
      baseColor: spec.color,
      collectible: orb,
    });
    return orb;
  });

  // 9. M2 2D DOM 悬浮标签（Camera3D.worldToScreen 投影至玩家与 GLB 水晶碑上方）
  const pins = [
    {
      label: '探索者 (Player)',
      className: 'pin',
      offsetY: 1.48,
      getPos: () => world.require(player, Transform3D),
    },
    {
      label: 'GLB 水晶碑 (glTF 2.0)',
      className: 'pin monument',
      offsetY: 2.25,
      getPos: () => world.require(monument.root, Transform3D),
    },
  ].map((item) => {
    const el = document.createElement('div');
    el.className = item.className;
    el.textContent = item.label;
    overlay.appendChild(el);
    return { ...item, el };
  });

  // 游戏与交互状态
  let score = 0;
  const totalOrbs = collectibles.length;
  let velY = 0;
  let grounded = false;
  let yaw: number = DEFAULT_CAMERA.yaw;
  let pitch: number = DEFAULT_CAMERA.pitch;
  let distance: number = DEFAULT_CAMERA.distance;

  let highlightedTarget: PickableTarget | undefined;
  let highlightTimer = 0;

  const restoreHighlight = (): void => {
    if (highlightedTarget?.material && highlightedTarget.baseColor) {
      highlightedTarget.material.color = highlightedTarget.baseColor;
    }
    highlightedTarget = undefined;
    highlightTimer = 0;
  };

  const applyHighlight = (target: PickableTarget): void => {
    restoreHighlight();
    if (target.material) {
      target.material.color = '#f8fafc';
      highlightedTarget = target;
      highlightTimer = 0.65;
    }
  };

  const updateScoreUI = (): void => {
    if (score >= totalOrbs) {
      scoreEl.textContent = `收集：${score} / ${totalOrbs} · 全部完成！`;
      scoreEl.classList.add('complete');
    } else {
      scoreEl.textContent = `收集：${score} / ${totalOrbs}`;
      scoreEl.classList.remove('complete');
    }
  };

  const collectOrb = (orb: CollectibleOrb, sourceLabel: string): void => {
    if (orb.collected) return;
    orb.collected = true;
    score++;
    if (highlightedTarget?.collectible === orb) {
      highlightedTarget = undefined;
      highlightTimer = 0;
    }
    pickables.delete(orb.entity);
    if (world.isAlive(orb.billboard)) world.destroy(orb.billboard);
    if (world.isAlive(orb.entity)) world.destroy(orb.entity);
    updateScoreUI();
    pickInfoEl.textContent = `射线拾取：${sourceLabel} ${orb.name}（+1）`;
  };

  // 10. M2 `bindPointerLock` + 非锁定拖拽轨道控制共存
  const updateLockUI = (locked: boolean): void => {
    lockBtn.textContent = locked ? '退出锁定 (ESC)' : '锁定视角';
    lockBtn.classList.toggle('active', locked);
    canvas.classList.toggle('locked', locked);
    crosshair.classList.toggle('active', locked);
  };

  let dragging = false;
  let pointerId = -1;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragMoved = 0;

  const pointerLock = bindPointerLock(
    canvas,
    {
      onLockChange(locked) {
        if (locked) dragging = false;
        updateLockUI(locked);
      },
      onWheel(deltaY) {
        distance = Math.max(4.2, Math.min(18, distance + deltaY * 0.009));
      },
      onError() {
        pickInfoEl.textContent = '射线拾取：当前浏览器拒绝指针锁定，已保持拖拽模式';
      },
    },
    scope,
    { sensitivity: 0.0042, preventWheelDefault: true },
  );
  updateLockUI(pointerLock.locked);

  // 11. M2 3D 鼠标射线拾取（Camera3D.screenToRay + raycast3D）
  const pickAtLogicalPoint = (screenX: number, screenY: number): void => {
    const ray = camera.screenToRay(screenX, screenY, {
      width: LOGICAL_WIDTH,
      height: LOGICAL_HEIGHT,
    });
    const hits = raycast3D(world, ray, 80, {
      ignore: player,
      mask: GROUP_WORLD | GROUP_COLLECTIBLE | GROUP_MONUMENT,
    });
    const hit = hits[0];
    if (!hit) {
      restoreHighlight();
      pickInfoEl.textContent = '射线拾取：未命中物体';
      return;
    }

    const target = pickables.get(hit.entity);
    const label = target?.name ?? `实体 #${hit.entity.index}`;
    const distText = `${hit.distance.toFixed(1)}m`;

    if (target?.collectible && !target.collectible.collected) {
      const p = world.require(player, Transform3D);
      const o = world.require(target.collectible.entity, Transform3D);
      const playerDist = Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z);
      if (playerDist <= PICK_COLLECT_RANGE) {
        collectOrb(target.collectible, `点击收集 (${distText})`);
      } else {
        applyHighlight(target);
        pickInfoEl.textContent = `射线拾取：${label} (${distText} · 距玩家 ${playerDist.toFixed(1)}m，请靠近收集)`;
      }
      return;
    }

    if (target) applyHighlight(target);
    pickInfoEl.textContent = `射线拾取：${label} (${distText})`;
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    if (pointerLock.locked) {
      pickAtLogicalPoint(LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.5);
      return;
    }
    dragging = true;
    pointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    dragMoved = 0;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // 忽略不支持指针捕获的合成事件环境
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging || pointerLock.locked || e.pointerId !== pointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    dragMoved = Math.max(dragMoved, Math.hypot(e.clientX - downX, e.clientY - downY));
    yaw -= dx * 0.0075;
    pitch = Math.max(0.1, Math.min(1.25, pitch + dy * 0.0075));
    lastX = e.clientX;
    lastY = e.clientY;
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!dragging || e.pointerId !== pointerId) return;
    dragging = false;
    if (dragMoved < 6 && !pointerLock.locked) {
      const pt = renderer.toPoint(e.clientX, e.clientY);
      pickAtLogicalPoint(pt.x, pt.y);
    }
  };

  const onPointerCancel = (): void => {
    dragging = false;
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  scope.own(() => {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
  });

  // 键盘移动与跳跃控制（WASD / 方向键 + Space）
  const keys = new Set<string>();
  let jumpQueued = false;

  const onKeyDown = (e: KeyboardEvent): void => {
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (e.code === 'Space' && !e.repeat) {
      jumpQueued = true;
    }
    keys.add(e.code);
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    keys.delete(e.code);
  };

  const onWindowBlur = (): void => {
    keys.clear();
    jumpQueued = false;
    dragging = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  scope.own(() => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
  });

  // HUD 按钮交互
  const onLockClick = (): void => {
    if (pointerLock.locked) {
      pointerLock.exit();
    } else {
      const requested = pointerLock.request();
      if (!requested) {
        pickInfoEl.textContent = '射线拾取：当前环境不支持 Pointer Lock';
      }
    }
  };

  const onResetClick = (): void => {
    const p = world.require(player, Transform3D);
    p.x = PLAYER_SPAWN.x;
    p.y = PLAYER_SPAWN.y;
    p.z = PLAYER_SPAWN.z;
    p.ry = Math.PI;
    velY = 0;
    grounded = false;
    yaw = DEFAULT_CAMERA.yaw;
    pitch = DEFAULT_CAMERA.pitch;
    distance = DEFAULT_CAMERA.distance;
    restoreHighlight();
    pickInfoEl.textContent = '射线拾取：已重置玩家位置与镜头';
  };

  lockBtn.addEventListener('click', onLockClick);
  resetBtn.addEventListener('click', onResetClick);
  scope.own(() => {
    lockBtn.removeEventListener('click', onLockClick);
    resetBtn.removeEventListener('click', onResetClick);
  });

  // 主循环
  let rafId = 0;
  let prevTime = performance.now();
  const loop = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
    prevTime = now;

    // 指针锁定视角增量
    if (pointerLock.locked) {
      const delta = pointerLock.consumeDelta();
      yaw -= delta.dx;
      pitch = Math.max(0.08, Math.min(1.28, pitch + delta.dy));
    }

    // 相对相机朝向的水平移动向量（右手 +Y 向上坐标系）
    const moveForward =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const moveRight =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);

    const forwardX = -Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    let dirX = forwardX * moveForward + rightX * moveRight;
    let dirZ = forwardZ * moveForward + rightZ * moveRight;
    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen > 1e-6) {
      dirX /= dirLen;
      dirZ /= dirLen;
    }

    if (jumpQueued && grounded) {
      velY = JUMP_SPEED;
      grounded = false;
    }
    jumpQueued = false;

    velY -= GRAVITY * dt;

    // M2 3D 滑行碰撞与重力着陆（moveAndSlide3D）
    const moveResult = moveAndSlide3D(
      world,
      player,
      dirX * MOVE_SPEED * dt,
      velY * dt,
      dirZ * MOVE_SPEED * dt,
      { solidMask: GROUP_WORLD },
    );
    grounded = moveResult.grounded;
    if (moveResult.grounded && velY < 0) velY = 0;
    if (moveResult.hitCeiling && velY > 0) velY = 0;

    // 玩家朝向同步与环绕光环动画
    const playerT = world.require(player, Transform3D);
    if (dirLen > 1e-6) {
      playerT.ry = Math.atan2(dirX, dirZ);
    }
    const haloPivotT = world.require(playerHaloPivot, Transform3D);
    haloPivotT.ry = (haloPivotT.ry ?? 0) + dt * 2.4;

    // GLB 水晶碑悬浮自转与半透明能量罩脉动
    const monumentT = world.require(monument.root, Transform3D);
    monumentT.ry = (monumentT.ry ?? 0) + dt * 0.72;
    monumentT.y = 2.2 + Math.sin(now * 0.0022) * 0.16;

    const domeT = world.require(energyDome, Transform3D);
    domeT.ry = (domeT.ry ?? 0) - dt * 0.25;

    // 晶核上下浮动与近身触碰自动收集
    for (const orb of collectibles) {
      if (orb.collected || !world.isAlive(orb.entity)) continue;
      const orbT = world.require(orb.entity, Transform3D);
      orbT.y = orb.baseY + Math.sin(now * 0.0032 + orb.phase) * 0.18;
      orbT.ry = (orbT.ry ?? 0) + dt * 1.4;

      const dist = Math.hypot(orbT.x - playerT.x, orbT.y - playerT.y, orbT.z - playerT.z);
      if (dist <= TOUCH_COLLECT_RANGE) {
        collectOrb(orb, '触碰收集');
      }
    }

    // 高亮闪烁衰减
    if (highlightTimer > 0) {
      highlightTimer -= dt;
      if (highlightTimer <= 0) {
        restoreHighlight();
      }
    }

    // 第三人称轨道跟随相机
    const targetX = playerT.x;
    const targetY = playerT.y + 0.95;
    const targetZ = playerT.z;
    camera.x = targetX + Math.sin(yaw) * Math.cos(pitch) * distance;
    camera.y = Math.max(0.45, targetY + Math.sin(pitch) * distance);
    camera.z = targetZ + Math.cos(yaw) * Math.cos(pitch) * distance;
    camera.lookAt(targetX, targetY, targetZ);

    // WebGPU 3D 渲染
    renderer.clear('#0b1120');
    renderer.drawWorld(world);

    // 同步 3D→2D 屏幕投影 DOM 标签
    const rect = canvas.getBoundingClientRect();
    const viewW = rect.width || LOGICAL_WIDTH;
    const viewH = rect.height || LOGICAL_HEIGHT;
    for (const pin of pins) {
      const p: Transform3DData = pin.getPos();
      const projected = camera.worldToScreen(
        { x: p.x, y: p.y + pin.offsetY, z: p.z },
        { width: viewW, height: viewH },
      );
      if (projected.visible) {
        pin.el.style.display = 'block';
        pin.el.style.left = `${projected.x.toFixed(1)}px`;
        pin.el.style.top = `${projected.y.toFixed(1)}px`;
      } else {
        pin.el.style.display = 'none';
      }
    }

    const entityCount = countRenderable3DEntities(world);
    statsEl.textContent =
      `DrawCalls: ${renderer.lastDrawCalls} · 3D 实体数: ${entityCount} · 视锥剔除: ${renderer.lastCulledCount}`;

    rafId = requestAnimationFrame(loop);
  };

  rafId = requestAnimationFrame(loop);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    scope.dispose();
    renderer.dispose();
    factory.dispose();
  });
}

void main();
