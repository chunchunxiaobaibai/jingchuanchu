import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  Camera3D,
  Transform3D,
  Transform3DFrameCache,
  createTransform3DResolver,
} from '../packages/renderer-3d/features.js';
import {
  Collider3D,
  detectCollisionContacts3D,
  moveAndSlide3D,
  raycast3D,
} from '../packages/renderer-3d/physics-3d.js';

function approx(actual: number, expected: number, eps = 1e-5): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

describe('physics-3d: detectCollisionContacts3D (MTV)', () => {
  it('computes box-box MTV along minimum penetration axis and separates a out of b', () => {
    const world = new World();
    // 盒体以 Transform3D 位置为中心：a 为 [-5, 5]^3，b 为 [3, 13] x [-3, 7] x [-4, 6]
    const a = world.create();
    world.set(a, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(a, Collider3D, { kind: 'box', width: 10, height: 10, depth: 10 });

    const b = world.create();
    world.set(b, Transform3D, { x: 8, y: 2, z: 1 });
    world.set(b, Collider3D, { kind: 'box', width: 10, height: 10, depth: 10 });

    const contacts = detectCollisionContacts3D(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, a);
    assert.equal(c.b, b);
    approx(c.normalX, -1);
    approx(c.normalY, 0);
    approx(c.normalZ, 0);
    approx(c.penetration, 2);
    approx(c.mtvX, -2);
    approx(c.mtvY, 0);
    approx(c.mtvZ, 0);

    const tA = world.require(a, Transform3D);
    tA.x += c.mtvX;
    tA.y += c.mtvY;
    tA.z += c.mtvZ;
    assert.equal(detectCollisionContacts3D(world).length, 0);
  });

  it('computes full exit MTV for completely contained 3D boxes in both creation orders (R06)', () => {
    for (const bigFirst of [false, true]) {
      const world = new World();
      const createSmall = () => {
        const e = world.create();
        world.set(e, Transform3D, { x: 0, y: 0, z: 0 });
        world.set(e, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });
        return e;
      };
      const createBig = () => {
        const e = world.create();
        world.set(e, Transform3D, { x: 0, y: 0, z: 0 });
        world.set(e, Collider3D, { kind: 'box', width: 10, height: 10, depth: 10 });
        return e;
      };

      const first = bigFirst ? createBig() : createSmall();
      const second = bigFirst ? createSmall() : createBig();
      const contacts = detectCollisionContacts3D(world);
      assert.equal(contacts.length, 1);
      const c = contacts[0]!;
      assert.equal(c.a, first);
      assert.equal(c.b, second);
      // 中心重合时 6 个方向的退出距离均为 6
      approx(c.penetration, 6);

      const tA = world.require(c.a, Transform3D);
      tA.x += c.mtvX;
      tA.y += c.mtvY;
      tA.z += c.mtvZ;
      assert.equal(detectCollisionContacts3D(world).length, 0);
    }

    // 偏心完全包含：最近出口在 -Z 方向（inner Z 在 [-4, -2]，outer Z 在 [-5, 5]，向 -Z 退出距离为 3）
    const offWorld = new World();
    const inner = offWorld.create();
    offWorld.set(inner, Transform3D, { x: 0, y: 0, z: -3 });
    offWorld.set(inner, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });
    const outer = offWorld.create();
    offWorld.set(outer, Transform3D, { x: 0, y: 0, z: 0 });
    offWorld.set(outer, Collider3D, { kind: 'box', width: 10, height: 10, depth: 10 });

    const offContacts = detectCollisionContacts3D(offWorld);
    assert.equal(offContacts.length, 1);
    approx(offContacts[0]!.normalX, 0);
    approx(offContacts[0]!.normalY, 0);
    approx(offContacts[0]!.normalZ, -1);
    approx(offContacts[0]!.penetration, 3);
    offWorld.require(inner, Transform3D).z += offContacts[0]!.mtvZ;
    assert.equal(detectCollisionContacts3D(offWorld).length, 0);
  });

  it('computes sphere-sphere MTV and handles concentric fallback (1, 0, 0)', () => {
    const world = new World();
    const a = world.create();
    world.set(a, Transform3D, { x: 0, y: 3, z: 4 });
    world.set(a, Collider3D, { kind: 'sphere', radius: 4 });

    const b = world.create();
    world.set(b, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(b, Collider3D, { kind: 'sphere', radius: 3 });

    // 球心距 5，半径和 7 => 穿透 2，法线 (0, 0.6, 0.8)
    const contacts = detectCollisionContacts3D(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, a);
    assert.equal(c.b, b);
    approx(c.normalX, 0);
    approx(c.normalY, 0.6);
    approx(c.normalZ, 0.8);
    approx(c.penetration, 2);
    approx(c.mtvX, 0);
    approx(c.mtvY, 1.2);
    approx(c.mtvZ, 1.6);

    // 同心球回退沿 +X 推出
    const tA = world.require(a, Transform3D);
    tA.x = 0;
    tA.y = 0;
    tA.z = 0;
    const concentric = detectCollisionContacts3D(world);
    assert.equal(concentric.length, 1);
    approx(concentric[0]!.normalX, 1);
    approx(concentric[0]!.normalY, 0);
    approx(concentric[0]!.normalZ, 0);
    approx(concentric[0]!.penetration, 7);
  });

  it('computes box-sphere MTV for exterior overlap and sphere center inside box', () => {
    const world = new World();
    const box = world.create();
    world.set(box, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(box, Collider3D, { kind: 'box', width: 10, height: 10, depth: 10 });

    const sphere = world.create();
    world.set(sphere, Transform3D, { x: 0, y: 0, z: 8 });
    world.set(sphere, Collider3D, { kind: 'sphere', radius: 5 });

    // box 索引更小：a = box, b = sphere；球面在 z = 3，box maxZ = 5 => 穿透 2，法线从 sphere 指向 box (0, 0, -1)
    const contacts = detectCollisionContacts3D(world);
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.a, box);
    assert.equal(c.b, sphere);
    approx(c.normalX, 0);
    approx(c.normalY, 0);
    approx(c.normalZ, -1);
    approx(c.penetration, 2);
    approx(c.mtvZ, -2);

    // 球心位于盒体内部靠近 +Y 面（y = 3, maxY = 5, r = 2）：sphere 推向 +Y => box 推向 -Y (0, -1, 0)，穿透 4
    const tS = world.require(sphere, Transform3D);
    tS.x = 0;
    tS.y = 3;
    tS.z = 0;
    world.set(sphere, Collider3D, { kind: 'sphere', radius: 2 });

    const inside = detectCollisionContacts3D(world);
    assert.equal(inside.length, 1);
    approx(inside[0]!.normalX, 0);
    approx(inside[0]!.normalY, -1);
    approx(inside[0]!.normalZ, 0);
    approx(inside[0]!.penetration, 4);
    approx(inside[0]!.mtvY, -4);

    world.require(box, Transform3D).y += inside[0]!.mtvY;
    assert.equal(detectCollisionContacts3D(world).length, 0);
  });

  it('respects group/mask bitmasks and handles > 64 colliders via 3D spatial hash', () => {
    const world = new World();
    const a = world.create();
    world.set(a, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(a, Collider3D, { kind: 'box', width: 4, height: 4, depth: 4, group: 1, mask: 2 });

    const b = world.create();
    world.set(b, Transform3D, { x: 1, y: 0, z: 0 });
    world.set(b, Collider3D, { kind: 'box', width: 4, height: 4, depth: 4, group: 4, mask: 1 });

    assert.equal(detectCollisionContacts3D(world).length, 0);

    for (let i = 0; i < 70; i++) {
      const e = world.create();
      world.set(e, Transform3D, { x: 50 + i * 10, y: (i % 5) * 10, z: -i * 5 });
      world.set(e, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });
    }
    const overlap = world.create();
    world.set(overlap, Transform3D, { x: 51, y: 0, z: 0 });
    world.set(overlap, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    const contacts = detectCollisionContacts3D(world);
    assert.equal(contacts.length, 1);
    approx(contacts[0]!.penetration, 1);
  });
});

describe('physics-3d: moveAndSlide3D', () => {
  it('lands on floor (grounded: true), hits ceiling, slides along walls, and ignores solid: false triggers', () => {
    const world = new World();
    const player = world.create();
    world.set(player, Transform3D, { x: 0, y: 3, z: 0 });
    world.set(player, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    // 地板顶面在 y = 0（中心 y = -0.5, height = 1）
    const floor = world.create();
    world.set(floor, Transform3D, { x: 0, y: -0.5, z: 0 });
    world.set(floor, Collider3D, { kind: 'box', width: 40, height: 1, depth: 40 });

    // +X 墙内侧面在 x = 4（中心 x = 5, width = 2）
    const wallX = world.create();
    world.set(wallX, Transform3D, { x: 5, y: 5, z: 0 });
    world.set(wallX, Collider3D, { kind: 'box', width: 2, height: 10, depth: 20 });

    // 天花板底面在 y = 6（中心 y = 6.5, height = 1）
    const ceiling = world.create();
    world.set(ceiling, Transform3D, { x: 0, y: 6.5, z: 0 });
    world.set(ceiling, Collider3D, { kind: 'box', width: 40, height: 1, depth: 40 });

    // 非实体触发器位于路径中，不应阻挡 moveAndSlide3D
    const trigger = world.create();
    world.set(trigger, Transform3D, { x: 2, y: 1, z: 2 });
    world.set(trigger, Collider3D, {
      kind: 'box',
      width: 2,
      height: 2,
      depth: 2,
      solid: false,
    });

    // 向 +X、+Z、-Y 移动：撞墙停在 x=3，沿 Z 滑动到 z=2，落地停在 y=1
    const landRes = moveAndSlide3D(world, player, 6, -5, 2);
    approx(landRes.x, 3);
    approx(landRes.y, 1);
    approx(landRes.z, 2);
    assert.equal(landRes.grounded, true);
    assert.equal(landRes.hitWall, true);
    assert.equal(landRes.hitCeiling, false);
    assert.ok(landRes.contacts.length >= 2);

    const t = world.require(player, Transform3D);
    approx(t.x, 3);
    approx(t.y, 1);
    approx(t.z, 2);

    // 触发器仍可被 detectCollisionContacts3D 检测到重叠（player 在 [2,4]x[0,2]x[1,3]，trigger 在 [1,3]x[0,2]x[1,3]）
    const triggerContacts = detectCollisionContacts3D(world).filter(
      (c) => c.a === trigger || c.b === trigger,
    );
    assert.equal(triggerContacts.length, 1);

    // 向上跳跃撞到天花板（顶面停在 y = 6 => 中心 y = 5）
    const ceilRes = moveAndSlide3D(world, player, 0, 10, 0);
    approx(ceilRes.y, 5);
    assert.equal(ceilRes.hitCeiling, true);
    assert.equal(ceilRes.grounded, false);
  });

  it('prevents tunneling through thin walls and thin floors in X/Z/Y and preserves tangential sliding (R03)', () => {
    // 沿 +X 穿过薄墙（厚度 0.2，位于 x = 5 => [4.9, 5.1]）
    for (const dx of [6, 12, 50]) {
      const world = new World();
      const body = world.create();
      world.set(body, Transform3D, { x: 0, y: 1, z: 0 });
      world.set(body, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

      const thinWall = world.create();
      world.set(thinWall, Transform3D, { x: 5, y: 1, z: 0 });
      world.set(thinWall, Collider3D, { kind: 'box', width: 0.2, height: 10, depth: 10 });

      const res = moveAndSlide3D(world, body, dx, 0, 3);
      approx(res.x, 3.9);
      approx(res.y, 1);
      approx(res.z, 3);
      assert.equal(res.hitWall, true);
      assert.equal(res.grounded, false);
    }

    // 沿 -Z 穿过薄墙（厚度 0.2，位于 z = -5 => [-5.1, -4.9]）
    for (const dz of [-6, -15, -40]) {
      const world = new World();
      const body = world.create();
      world.set(body, Transform3D, { x: 0, y: 1, z: 0 });
      world.set(body, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

      const thinWallZ = world.create();
      world.set(thinWallZ, Transform3D, { x: 0, y: 1, z: -5 });
      world.set(thinWallZ, Collider3D, { kind: 'box', width: 10, height: 10, depth: 0.2 });

      const res = moveAndSlide3D(world, body, 2, 0, dz);
      approx(res.x, 2);
      approx(res.z, -3.9);
      assert.equal(res.hitWall, true);
    }

    // 沿 -Y 高速坠落穿过薄地板（厚度 0.1，位于 y = 0 => [-0.05, 0.05]），同时测试盒体与球体
    for (const kind of ['box', 'sphere'] as const) {
      for (const dy of [-8, -25, -100]) {
        const world = new World();
        const body = world.create();
        world.set(body, Transform3D, { x: 0, y: 5, z: 0 });
        world.set(
          body,
          Collider3D,
          kind === 'box'
            ? { kind: 'box', width: 2, height: 2, depth: 2 }
            : { kind: 'sphere', radius: 1 },
        );

        const thinFloor = world.create();
        world.set(thinFloor, Transform3D, { x: 0, y: 0, z: 0 });
        world.set(thinFloor, Collider3D, { kind: 'box', width: 20, height: 0.1, depth: 20 });

        const res = moveAndSlide3D(world, body, 0, dy, 0);
        approx(res.y, 1.05);
        assert.equal(res.grounded, true);
        assert.equal(res.hitCeiling, false);
        assert.equal(detectCollisionContacts3D(world).length, 0);

        // 落地后下一帧继续带重力水平移动，应平滑滑动且保持 grounded: true
        const walkRes = moveAndSlide3D(world, body, 2, -0.5, -1.5);
        approx(walkRes.x, 2);
        approx(walkRes.y, 1.05);
        approx(walkRes.z, -1.5);
        assert.equal(walkRes.grounded, true);
        assert.equal(walkRes.hitWall, false);
        assert.equal(detectCollisionContacts3D(world).length, 0);
      }
    }
  });

  it('converts world-space motion through scaled/rotated parent and rejects non-invertible parent (R04)', () => {
    // 1. 缩放父节点（scaleX = 2, scaleZ = 0.5）：子局部 2x2x2 => 世界 4x2x1
    const scaledWorld = new World();
    const scaledParent = scaledWorld.create();
    scaledWorld.set(scaledParent, Transform3D, { x: 0, y: 0, z: 0, scaleX: 2, scaleY: 1, scaleZ: 0.5 });

    const scaledChild = scaledWorld.create();
    scaledWorld.set(scaledChild, Transform3D, { x: 0, y: 0, z: 0, parent: scaledParent });
    scaledWorld.set(scaledChild, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    // 墙面 minX = 6（中心 x = 7, width = 2）
    const wall = scaledWorld.create();
    scaledWorld.set(wall, Transform3D, { x: 7, y: 0, z: 0 });
    scaledWorld.set(wall, Collider3D, { kind: 'box', width: 2, height: 10, depth: 10 });

    // 世界右移 10，半宽 2 => 世界中心应停在 x = 4，局部 x = 4 / 2 = 2；同时世界 +Z 移动 3 => 局部 z = 6
    const step = moveAndSlide3D(scaledWorld, scaledChild, 10, 0, 3);
    assert.equal(step.hitWall, true);
    approx(step.x, 4);
    approx(step.z, 3);
    const localChild = scaledWorld.require(scaledChild, Transform3D);
    approx(localChild.x, 2);
    approx(localChild.z, 6);
    assert.equal(detectCollisionContacts3D(scaledWorld).length, 0);

    // 2. 旋转父节点（绕 Y 轴 +90°：局部 +X -> 世界 -Z，局部 +Z -> 世界 +X）
    const rotWorld = new World();
    const rotParent = rotWorld.create();
    rotWorld.set(rotParent, Transform3D, { x: 0, y: 0, z: 0, ry: Math.PI / 2 });

    const rotChild = rotWorld.create();
    rotWorld.set(rotChild, Transform3D, { x: 0, y: 0, z: 0, parent: rotParent });
    rotWorld.set(rotChild, Collider3D, { kind: 'box', width: 4, height: 2, depth: 2 });

    // 旋转后局部 4x2x2 在世界空间为 2x2x4（X 半宽 1，Z 半宽 2）；墙 minX = 5
    const rotWall = rotWorld.create();
    rotWorld.set(rotWall, Transform3D, { x: 6, y: 0, z: 0 });
    rotWorld.set(rotWall, Collider3D, { kind: 'box', width: 2, height: 10, depth: 10 });

    const rotRes = moveAndSlide3D(rotWorld, rotChild, 10, 0, 0);
    assert.equal(rotRes.hitWall, true);
    approx(rotRes.x, 4);
    approx(rotRes.y, 0);
    approx(rotRes.z, 0);
    const rotChildT = rotWorld.require(rotChild, Transform3D);
    // 世界 (+4, 0, 0) 映射回局部应为 (0, 0, +4)
    approx(rotChildT.x, 0, 1e-4);
    approx(rotChildT.z, 4, 1e-4);
    assert.equal(detectCollisionContacts3D(rotWorld).length, 0);

    // 3. 奇异父矩阵（scaleX = 0）必须清晰抛错
    const singularWorld = new World();
    const singularParent = singularWorld.create();
    singularWorld.set(singularParent, Transform3D, { x: 0, y: 0, z: 0, scaleX: 0 });
    const singularChild = singularWorld.create();
    singularWorld.set(singularChild, Transform3D, { x: 0, y: 0, z: 0, parent: singularParent });
    singularWorld.set(singularChild, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    assert.throws(() => moveAndSlide3D(singularWorld, singularChild, 1, 0, 0), /not invertible/i);
  });

  it('invalidates cached descendant matrices in Transform3DFrameCache when parent moves (R07)', () => {
    const world = new World();
    const parent = world.create();
    world.set(parent, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(parent, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    const child = world.create();
    world.set(child, Transform3D, { x: 10, y: 0, z: -4, parent });
    world.set(child, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    const cache = new Transform3DFrameCache();
    moveAndSlide3D(world, parent, 3, 2, -1, { cache });

    const cachedChildMatrix = createTransform3DResolver(world, cache)(child);
    const freshChildMatrix = createTransform3DResolver(world)(child);
    approx(cachedChildMatrix[12]!, 13);
    approx(cachedChildMatrix[13]!, 2);
    approx(cachedChildMatrix[14]!, -5);
    assert.deepEqual(cachedChildMatrix, freshChildMatrix);
  });

  it('resolves slight perpendicular pre-overlap without dropping horizontal displacement', () => {
    const world = new World();
    // 地板顶面在 y = 0（中心 y = -0.5, height = 1）
    const floor = world.create();
    world.set(floor, Transform3D, { x: 0, y: -0.5, z: 0 });
    world.set(floor, Collider3D, { kind: 'box', width: 40, height: 1, depth: 40 });

    // 玩家盒体高度 2，中心 y = 0.995 => 底部向下穿透地板 0.005
    const player = world.create();
    world.set(player, Transform3D, { x: 0, y: 0.995, z: 0 });
    world.set(player, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    const res = moveAndSlide3D(world, player, 2, 0, 1.5);
    approx(res.x, 2);
    approx(res.y, 1);
    approx(res.z, 1.5);
    assert.equal(res.grounded, true);
    assert.equal(res.hitWall, false);
    assert.equal(res.hitCeiling, false);
    assert.equal(detectCollisionContacts3D(world).length, 0);
  });

  it('rejects non-finite maxIterations options', () => {
    const world = new World();
    const body = world.create();
    world.set(body, Transform3D, { x: 0, y: 0, z: 0 });
    world.set(body, Collider3D, { kind: 'box', width: 2, height: 2, depth: 2 });

    for (const maxIterations of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      assert.throws(
        () => moveAndSlide3D(world, body, 1, 0, 0, { maxIterations }),
        /Invalid moveAndSlide3D options/,
      );
    }
  });
});

describe('physics-3d: raycast3D', () => {
  it('returns nearest hit, all sorted hits, and respects mask & ignore filtering', () => {
    const world = new World();
    const nearBox = world.create();
    world.set(nearBox, Transform3D, { x: 0, y: 0, z: -10 });
    world.set(nearBox, Collider3D, { kind: 'box', width: 4, height: 4, depth: 4, group: 1 });

    const farBox = world.create();
    world.set(farBox, Transform3D, { x: 0, y: 0, z: -25 });
    world.set(farBox, Collider3D, { kind: 'box', width: 4, height: 4, depth: 4, group: 2 });

    // 零方向或非正 maxDistance 返回空数组
    assert.deepEqual(
      raycast3D(world, { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 0 } }, 100),
      [],
    );
    assert.deepEqual(
      raycast3D(world, { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }, 0),
      [],
    );

    // 最近命中（自动归一化非单位方向）
    const nearest = raycast3D(
      world,
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -5 } },
      100,
    );
    assert.equal(nearest.length, 1);
    assert.equal(nearest[0]!.entity, nearBox);
    approx(nearest[0]!.distance, 8);
    approx(nearest[0]!.point.x, 0);
    approx(nearest[0]!.point.y, 0);
    approx(nearest[0]!.point.z, -8);
    approx(nearest[0]!.normal.x, 0);
    approx(nearest[0]!.normal.y, 0);
    approx(nearest[0]!.normal.z, 1);

    // all: true 按距离升序返回所有命中
    const allHits = raycast3D(
      world,
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } },
      100,
      { all: true },
    );
    assert.equal(allHits.length, 2);
    assert.equal(allHits[0]!.entity, nearBox);
    assert.equal(allHits[1]!.entity, farBox);
    approx(allHits[0]!.distance, 8);
    approx(allHits[1]!.distance, 23);

    // mask 过滤
    const masked = raycast3D(
      world,
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } },
      100,
      { mask: 2 },
    );
    assert.equal(masked.length, 1);
    assert.equal(masked[0]!.entity, farBox);

    // ignore 过滤
    const ignored = raycast3D(
      world,
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } },
      100,
      { ignore: nearBox },
    );
    assert.equal(ignored.length, 1);
    assert.equal(ignored[0]!.entity, farBox);
  });

  it('computes accurate 3D sphere raycast hit point and outward unit normal', () => {
    const world = new World();
    const sphere = world.create();
    world.set(sphere, Transform3D, { x: 10, y: 10, z: 10 });
    world.set(sphere, Collider3D, { kind: 'sphere', radius: 3 });

    const hits = raycast3D(
      world,
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 1, z: 1 } },
      50,
    );
    assert.equal(hits.length, 1);
    const hit = hits[0]!;
    assert.equal(hit.entity, sphere);
    const invSqrt3 = 1 / Math.sqrt(3);
    approx(hit.distance, Math.hypot(10, 10, 10) - 3);
    approx(hit.point.x, 10 - 3 * invSqrt3);
    approx(hit.point.y, 10 - 3 * invSqrt3);
    approx(hit.point.z, 10 - 3 * invSqrt3);
    approx(hit.normal.x, -invSqrt3);
    approx(hit.normal.y, -invSqrt3);
    approx(hit.normal.z, -invSqrt3);
  });

  it('does not ignore an entity from another World that shares index and generation (R16)', () => {
    const world1 = new World();
    const target = world1.create();
    world1.set(target, Transform3D, { x: 5, y: 0, z: 0 });
    world1.set(target, Collider3D, { kind: 'box', width: 4, height: 4, depth: 4 });

    const world2 = new World();
    const foreign = world2.create();
    assert.equal(foreign.index, target.index);
    assert.equal(foreign.generation, target.generation);

    const ray = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
    const hitsWithForeign = raycast3D(world1, ray, 20, { ignore: foreign });
    assert.equal(hitsWithForeign.length, 1);
    assert.equal(hitsWithForeign[0]!.entity, target);

    const hitsWithSelf = raycast3D(world1, ray, 20, { ignore: target });
    assert.equal(hitsWithSelf.length, 0);
  });

  it('supports Camera3D.screenToRay -> raycast3D 3D mouse picking round-trip', () => {
    const world = new World();
    const viewport = { width: 800, height: 600 };

    const boxTarget = world.create();
    world.set(boxTarget, Transform3D, { x: 2.5, y: 0.5, z: -2 });
    world.set(boxTarget, Collider3D, { kind: 'box', width: 1.5, height: 1.5, depth: 1.5 });

    const sphereTarget = world.create();
    world.set(sphereTarget, Transform3D, { x: -2.5, y: -0.5, z: 1 });
    world.set(sphereTarget, Collider3D, { kind: 'sphere', radius: 1 });

    // 透视相机拾取闭环
    const perspCam = new Camera3D({
      projection: 'perspective',
      x: 0,
      y: 3,
      z: 10,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      fov: Math.PI / 3,
      near: 0.1,
      far: 100,
    });

    const boxScreen = perspCam.worldToScreen({ x: 2.5, y: 0.5, z: -2 }, viewport);
    assert.equal(boxScreen.visible, true);
    const boxPick = raycast3D(world, perspCam.screenToRay(boxScreen.x, boxScreen.y, viewport), 100);
    assert.equal(boxPick.length, 1);
    assert.equal(boxPick[0]!.entity, boxTarget);

    const sphereScreen = perspCam.worldToScreen({ x: -2.5, y: -0.5, z: 1 }, viewport);
    assert.equal(sphereScreen.visible, true);
    const spherePick = raycast3D(
      world,
      perspCam.screenToRay(sphereScreen.x, sphereScreen.y, viewport),
      100,
    );
    assert.equal(spherePick.length, 1);
    assert.equal(spherePick[0]!.entity, sphereTarget);
    // 命中点到球心距离应等于球半径 1
    const spHit = spherePick[0]!.point;
    approx(Math.hypot(spHit.x - -2.5, spHit.y - -0.5, spHit.z - 1), 1, 1e-4);

    // 点击空白角落不应命中
    const missPick = raycast3D(world, perspCam.screenToRay(5, 5, viewport), 100);
    assert.equal(missPick.length, 0);

    // 正交相机拾取闭环
    const orthoCam = new Camera3D({
      projection: 'orthographic',
      x: 0,
      y: 0,
      z: 10,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      size: 10,
      near: 0.1,
      far: 100,
    });
    const orthoBoxScreen = orthoCam.worldToScreen({ x: 2.5, y: 0.5, z: -2 }, viewport);
    assert.equal(orthoBoxScreen.visible, true);
    const orthoPick = raycast3D(
      world,
      orthoCam.screenToRay(orthoBoxScreen.x, orthoBoxScreen.y, viewport),
      100,
    );
    assert.equal(orthoPick.length, 1);
    assert.equal(orthoPick[0]!.entity, boxTarget);
  });

  it('returns outward normals for negative-direction rays hitting zero-thickness AABBs on all axes', () => {
    // Y 轴零厚度地板（height: 0）
    const floorWorld = new World();
    const floor = floorWorld.create();
    floorWorld.set(floor, Transform3D, { x: 0, y: 0, z: 0 });
    floorWorld.set(floor, Collider3D, { kind: 'box', width: 20, height: 0, depth: 20 });

    const downHit = raycast3D(
      floorWorld,
      { origin: { x: 0, y: 5, z: 0 }, direction: { x: 0, y: -1, z: 0 } },
      20,
    );
    assert.equal(downHit.length, 1);
    approx(downHit[0]!.distance, 5);
    approx(downHit[0]!.normal.x, 0);
    approx(downHit[0]!.normal.y, 1);
    approx(downHit[0]!.normal.z, 0);

    const upHit = raycast3D(
      floorWorld,
      { origin: { x: 0, y: -5, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
      20,
    );
    assert.equal(upHit.length, 1);
    approx(upHit[0]!.normal.y, -1);

    // X / Z 轴零厚度墙面负向命中同样返回 +1 法线
    const xWallWorld = new World();
    const xWall = xWallWorld.create();
    xWallWorld.set(xWall, Transform3D, { x: 0, y: 0, z: 0 });
    xWallWorld.set(xWall, Collider3D, { kind: 'box', width: 0, height: 10, depth: 10 });
    const negXHit = raycast3D(
      xWallWorld,
      { origin: { x: 4, y: 0, z: 0 }, direction: { x: -1, y: 0, z: 0 } },
      20,
    );
    assert.equal(negXHit.length, 1);
    approx(negXHit[0]!.normal.x, 1);
    approx(negXHit[0]!.normal.y, 0);
    approx(negXHit[0]!.normal.z, 0);

    const zWallWorld = new World();
    const zWall = zWallWorld.create();
    zWallWorld.set(zWall, Transform3D, { x: 0, y: 0, z: 0 });
    zWallWorld.set(zWall, Collider3D, { kind: 'box', width: 10, height: 10, depth: 0 });
    const negZHit = raycast3D(
      zWallWorld,
      { origin: { x: 0, y: 0, z: 4 }, direction: { x: 0, y: 0, z: -1 } },
      20,
    );
    assert.equal(negZHit.length, 1);
    approx(negZHit[0]!.normal.x, 0);
    approx(negZHit[0]!.normal.y, 0);
    approx(negZHit[0]!.normal.z, 1);
  });
});
