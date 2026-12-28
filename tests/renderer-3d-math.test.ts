import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '@xiaobaibaifqy/jingchuanchu-ecs';
import {
  extractFrustum,
  isSphereInFrustum,
  mat4ComposeTRS,
  mat4Identity,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Orthographic,
  mat4Perspective,
  mat4TransformDirection,
  mat4TransformPoint,
  mat4Transpose,
  quatFromAxisAngle,
  quatFromEuler,
  quatIdentity,
  quatMultiply,
  vec3,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type Mat4,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d/math';
import {
  createBoxGeometry,
  createCylinderGeometry,
  createPlaneGeometry,
  createSphereGeometry,
  type MeshGeometry,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d/primitives';
import {
  ActiveCamera3D,
  AmbientLight3D,
  Camera3D,
  DirectionalLight3D,
  Mesh3D,
  Transform3D,
  Transform3DFrameCache,
  createTransform3DResolver,
} from '@xiaobaibaifqy/jingchuanchu-renderer-3d/features';

function assertNear(actual: number, expected: number, eps = 1e-4, label?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label ?? 'value'}: expected ${expected} ± ${eps}, got ${actual}`,
  );
}

function assertMat4Near(actual: Mat4, expected: Mat4, eps = 1e-4): void {
  assert.equal(actual.length, 16);
  for (let i = 0; i < 16; i++) {
    assertNear(actual[i]!, expected[i]!, eps, `m[${i}]`);
  }
}

function assertValidGeometry(geom: MeshGeometry, label: string): void {
  assert.equal(geom.positions.length, geom.vertexCount * 3, `${label} positions length`);
  assert.equal(geom.normals.length, geom.vertexCount * 3, `${label} normals length`);
  assert.equal(geom.uvs.length, geom.vertexCount * 2, `${label} uvs length`);
  assert.equal(geom.indices.length, geom.indexCount, `${label} indices length`);
  assert.equal(geom.indexCount % 3, 0, `${label} triangle index multiple`);

  let maxDist = 0;
  for (let v = 0; v < geom.vertexCount; v++) {
    const px = geom.positions[v * 3]!;
    const py = geom.positions[v * 3 + 1]!;
    const pz = geom.positions[v * 3 + 2]!;
    maxDist = Math.max(maxDist, Math.hypot(px, py, pz));

    const nx = geom.normals[v * 3]!;
    const ny = geom.normals[v * 3 + 1]!;
    const nz = geom.normals[v * 3 + 2]!;
    assertNear(Math.hypot(nx, ny, nz), 1, 1e-5, `${label} normal[${v}] length`);
  }
  assertNear(geom.boundingRadius, maxDist, 1e-4, `${label} boundingRadius`);

  // 验证索引不越界，且每个非退化三角形的 CCW 几何法线与顶点法线同向。
  for (let i = 0; i < geom.indexCount; i += 3) {
    const i0 = geom.indices[i]!;
    const i1 = geom.indices[i + 1]!;
    const i2 = geom.indices[i + 2]!;
    assert.ok(i0 < geom.vertexCount && i1 < geom.vertexCount && i2 < geom.vertexCount);

    const p0 = vec3(geom.positions[i0 * 3]!, geom.positions[i0 * 3 + 1]!, geom.positions[i0 * 3 + 2]!);
    const p1 = vec3(geom.positions[i1 * 3]!, geom.positions[i1 * 3 + 1]!, geom.positions[i1 * 3 + 2]!);
    const p2 = vec3(geom.positions[i2 * 3]!, geom.positions[i2 * 3 + 1]!, geom.positions[i2 * 3 + 2]!);
    const faceN = vec3Cross(vec3Sub(p1, p0), vec3Sub(p2, p0));
    if (vec3Length(faceN) <= 1e-9) continue;

    const avgN = vec3Add(
      vec3Add(
        vec3(geom.normals[i0 * 3]!, geom.normals[i0 * 3 + 1]!, geom.normals[i0 * 3 + 2]!),
        vec3(geom.normals[i1 * 3]!, geom.normals[i1 * 3 + 1]!, geom.normals[i1 * 3 + 2]!),
      ),
      vec3(geom.normals[i2 * 3]!, geom.normals[i2 * 3 + 1]!, geom.normals[i2 * 3 + 2]!),
    );
    assert.ok(vec3Dot(faceN, avgN) > 0, `${label} triangle ${i / 3} should be CCW outward`);
  }
}

test('Mat4 TRS composition, inversion, transpose, and singular handling', () => {
  const pos = vec3(3, -4, 5);
  const rot = quatMultiply(
    quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 3),
    quatFromEuler(0.3, -0.5, 0.25),
  );
  const scale = vec3(2, 0.5, 1.5);

  const trs = mat4ComposeTRS(pos, rot, scale);
  const inv = mat4Invert(trs);
  assert.ok(inv !== null, 'TRS matrix must be invertible');

  assertMat4Near(mat4Multiply(trs, inv), mat4Identity(), 1e-4);
  assertMat4Near(mat4Multiply(inv, trs), mat4Identity(), 1e-4);

  const sample = vec3(1.25, -2.5, 3.75);
  const transformed = mat4TransformPoint(trs, sample);
  const restored = mat4TransformPoint(inv, transformed);
  assertNear(restored.x, sample.x, 1e-4);
  assertNear(restored.y, sample.y, 1e-4);
  assertNear(restored.z, sample.z, 1e-4);

  const dir = mat4TransformDirection(trs, vec3(1, 0, 0));
  assertNear(vec3Length(dir), scale.x, 1e-4, 'scaled X basis direction length');

  // 原地转置与二次转置还原
  const copy = new Float32Array(trs);
  mat4Transpose(copy, copy);
  assertNear(copy[12]!, trs[3]!, 1e-6);
  assertNear(copy[3]!, trs[12]!, 1e-6);
  mat4Transpose(copy, copy);
  assertMat4Near(copy, trs, 1e-6);

  // 奇异矩阵返回 null
  const singular = mat4ComposeTRS(pos, rot, vec3(1, 0, 1));
  assert.equal(mat4Invert(singular), null);

  // 极小缩放（|det| ≈ 1e-12）与超大范围正交矩阵仍应可精确求逆，且原地求逆失败不破坏输入
  const tinyScale = mat4ComposeTRS(vec3(1, -2, 3), quatIdentity(), vec3(0.0001, 0.0001, 0.0001));
  const tinyInv = mat4Invert(tinyScale);
  assert.ok(tinyInv !== null, '0.0001 scale matrix must be invertible');
  assertMat4Near(mat4Multiply(tinyScale, tinyInv), mat4Identity(), 1e-3);

  const largeOrthoCam = new Camera3D({
    projection: 'orthographic',
    x: 0,
    y: 0,
    z: 1000,
    size: 10000,
    near: 0.1,
    far: 50000,
  }).lookAt(0, 0, 0);
  const largeOrthoVP = largeOrthoCam.getViewProjectionMatrix(16 / 9);
  const largeOrthoInv = mat4Invert(largeOrthoVP);
  assert.ok(largeOrthoInv !== null, 'large orthographic VP must be invertible');
  const ray = largeOrthoCam.screenToRay(640, 360, { width: 1280, height: 720 });
  assertNear(ray.direction.x, 0, 1e-5);
  assertNear(ray.direction.y, 0, 1e-5);
  assertNear(ray.direction.z, -1, 1e-5);

  const inPlaceSingular = new Float32Array(singular);
  const beforeSingular = new Float32Array(singular);
  assert.equal(mat4Invert(inPlaceSingular, inPlaceSingular), null);
  assert.deepEqual(inPlaceSingular, beforeSingular);
});

test('WebGPU [0, 1] perspective and orthographic depth mapping', () => {
  const near = 0.5;
  const far = 100;
  const proj = mat4Perspective(Math.PI / 2, 16 / 9, near, far);

  const nearClip = mat4TransformPoint(proj, vec3(0, 0, -near));
  const farClip = mat4TransformPoint(proj, vec3(0, 0, -far));
  const midClip = mat4TransformPoint(proj, vec3(0, 0, -10));

  assertNear(nearClip.z, 0, 1e-5, 'perspective near -> 0');
  assertNear(farClip.z, 1, 1e-5, 'perspective far -> 1');
  assert.ok(midClip.z > 0 && midClip.z < 1, 'perspective mid in (0, 1)');

  const ortho = mat4Orthographic(-10, 10, -5, 5, near, far);
  const orthoNear = mat4TransformPoint(ortho, vec3(0, 0, -near));
  const orthoFar = mat4TransformPoint(ortho, vec3(0, 0, -far));
  const orthoMid = mat4TransformPoint(ortho, vec3(5, -2.5, -(near + far) * 0.5));

  assertNear(orthoNear.z, 0, 1e-5, 'ortho near -> 0');
  assertNear(orthoFar.z, 1, 1e-5, 'ortho far -> 1');
  assertNear(orthoMid.x, 0.5, 1e-5);
  assertNear(orthoMid.y, -0.5, 1e-5);
  assertNear(orthoMid.z, 0.5, 1e-5);
});

test('extractFrustum and isSphereInFrustum with WebGPU [0, 1] Z', () => {
  const view = mat4LookAt(vec3(0, 0, 0), vec3(0, 0, -1), vec3(0, 1, 0));
  const proj = mat4Perspective(Math.PI / 2, 1, 1, 50);
  const frustum = extractFrustum(mat4Multiply(proj, view));

  // 在视锥内部
  assert.equal(isSphereInFrustum(frustum, vec3(0, 0, -10), 1), true);
  // 紧贴近平面外侧但半径相交
  assert.equal(isSphereInFrustum(frustum, vec3(0, 0, -0.5), 0.75), true);
  // 完全位于近平面之后（相机与近平面之间或相机后方）
  assert.equal(isSphereInFrustum(frustum, vec3(0, 0, -0.2), 0.5), false);
  assert.equal(isSphereInFrustum(frustum, vec3(0, 0, 5), 1), false);
  // 超出远平面
  assert.equal(isSphereInFrustum(frustum, vec3(0, 0, -55), 2), false);
  // 超出右平面（fov=90° 且 aspect=1 时，z=-10 处右边界为 x=10）
  assert.equal(isSphereInFrustum(frustum, vec3(15, 0, -10), 1), false);
  assert.equal(isSphereInFrustum(frustum, vec3(10.5, 0, -10), 1), true);
});

test('Camera3D worldToScreen and screenToRay round-trip for perspective and orthographic', () => {
  const viewport = { width: 1280, height: 720 };

  // Perspective
  const persp = new Camera3D({ x: 3, y: 4, z: 10, fov: Math.PI / 3, near: 0.5, far: 200 });
  persp.lookAt(0, 1, 0);

  const centerScreen = persp.worldToScreen(vec3(0, 1, 0), viewport);
  assert.equal(centerScreen.visible, true);
  assertNear(centerScreen.x, viewport.width / 2, 1e-3);
  assertNear(centerScreen.y, viewport.height / 2, 1e-3);
  assert.ok(centerScreen.depth > 0 && centerScreen.depth < 1);

  const targetPoint = vec3(-1.8, 2.2, -3.4);
  const projected = persp.worldToScreen(targetPoint, viewport);
  assert.equal(projected.visible, true);

  const ray = persp.screenToRay(projected.x, projected.y, viewport);
  assertNear(vec3Length(ray.direction), 1, 1e-5, 'ray direction normalized');
  const toPoint = vec3Sub(targetPoint, ray.origin);
  const t = vec3Dot(toPoint, ray.direction);
  assert.ok(t > 0, 'target point must lie ahead of near-plane ray origin');
  const closest = vec3Add(ray.origin, vec3Scale(ray.direction, t));
  assertNear(closest.x, targetPoint.x, 1e-3);
  assertNear(closest.y, targetPoint.y, 1e-3);
  assertNear(closest.z, targetPoint.z, 1e-3);

  // 相机后方的点必须标记为不可见
  const behind = persp.worldToScreen(vec3(6, 7, 20), viewport);
  assert.equal(behind.visible, false);

  // Orthographic
  const ortho = new Camera3D({
    projection: 'orthographic',
    x: 0,
    y: 5,
    z: 10,
    size: 12,
    near: 0.1,
    far: 100,
  }).lookAt(0, 0, 0);
  const orthoPoint = vec3(2.5, -1.5, -2);
  const orthoScreen = ortho.worldToScreen(orthoPoint, viewport);
  assert.equal(orthoScreen.visible, true);
  const orthoRay = ortho.screenToRay(orthoScreen.x, orthoScreen.y, viewport);
  const orthoT = vec3Dot(vec3Sub(orthoPoint, orthoRay.origin), orthoRay.direction);
  const orthoClosest = vec3Add(orthoRay.origin, vec3Scale(orthoRay.direction, orthoT));
  assertNear(orthoClosest.x, orthoPoint.x, 1e-3);
  assertNear(orthoClosest.y, orthoPoint.y, 1e-3);
  assertNear(orthoClosest.z, orthoPoint.z, 1e-3);
});

test('Transform3D parent-child hierarchy, frame cache, cycle rejection, and ECS tokens', () => {
  const world = new World();
  const root = world.create();
  const child = world.create();
  const leaf = world.create();

  // 父节点绕 Y 轴旋转 +90° 后，局部 +X 应映射到世界 -Z
  world.set(root, Transform3D, { x: 10, y: 0, z: 0, ry: Math.PI / 2 });
  world.set(child, Transform3D, { x: 2, y: 0, z: 0, scaleX: 2, scaleY: 2, scaleZ: 2, parent: root });
  world.set(leaf, Transform3D, { x: 1, y: 3, z: 0, parent: child });

  const cache = new Transform3DFrameCache();
  const resolve = createTransform3DResolver(world, cache);
  const leafWorld = resolve(leaf);
  const worldOrigin = mat4TransformPoint(leafWorld, vec3(0, 0, 0));

  // child 在 root 旋转后位于 (10, 0, -2)；leaf 在 child 缩放 2 倍后偏移 (2, 6, 0)，经 root 旋转后偏移 (0, 6, -2) -> (10, 6, -4)
  assertNear(worldOrigin.x, 10, 1e-4);
  assertNear(worldOrigin.y, 6, 1e-4);
  assertNear(worldOrigin.z, -4, 1e-4);
  assert.equal(cache.get(leaf), leafWorld);

  // 清缓存后更新生效
  cache.clear();
  world.require(root, Transform3D).x = 20;
  const updatedOrigin = mat4TransformPoint(createTransform3DResolver(world, cache)(leaf), vec3(0, 0, 0));
  assertNear(updatedOrigin.x, 20, 1e-4);

  // 循环父子关系抛错
  const a = world.create();
  const b = world.create();
  world.set(a, Transform3D, { x: 0, y: 0, z: 0, parent: b });
  world.set(b, Transform3D, { x: 0, y: 0, z: 0, parent: a });
  assert.throws(() => createTransform3DResolver(world)(a), /cycle/i);

  // 自引用抛错
  const self = world.create();
  world.set(self, Transform3D, { x: 0, y: 0, z: 0, parent: self });
  assert.throws(() => createTransform3DResolver(world)(self), /cycle/i);

  // 已销毁父节点抛错，且同一 resolver 在修复层级后可继续复用不被 visiting 污染
  const dead = world.create();
  const orphan = world.create();
  world.set(orphan, Transform3D, { x: 5, y: 0, z: 0, parent: dead });
  world.destroy(dead);
  const sharedResolver = createTransform3DResolver(world);
  assert.throws(() => sharedResolver(orphan), /stale/i);
  delete world.require(orphan, Transform3D).parent;
  const recoveredOrphan = mat4TransformPoint(sharedResolver(orphan), vec3(0, 0, 0));
  assertNear(recoveredOrphan.x, 5, 1e-4);

  // 循环抛错后，同一 resolver 在解环后也可正常解析
  const cyc1 = world.create();
  const cyc2 = world.create();
  world.set(cyc1, Transform3D, { x: 2, y: 0, z: 0, parent: cyc2 });
  world.set(cyc2, Transform3D, { x: 3, y: 0, z: 0, parent: cyc1 });
  const cycleResolver = createTransform3DResolver(world);
  assert.throws(() => cycleResolver(cyc1), /cycle/i);
  delete world.require(cyc2, Transform3D).parent;
  const recoveredCycle = mat4TransformPoint(cycleResolver(cyc1), vec3(0, 0, 0));
  assertNear(recoveredCycle.x, 5, 1e-4);

  // 验证其他 ECS 3D 组件与资源令牌可正常存取
  const camera = new Camera3D();
  world.setResource(ActiveCamera3D, camera);
  assert.equal(world.getResource(ActiveCamera3D), camera);

  const meshEntity = world.create();
  const box = createBoxGeometry();
  world.set(meshEntity, Mesh3D, { geometry: box, material: { color: '#ff8800' }, visible: true });
  world.set(meshEntity, DirectionalLight3D, { dirX: 0, dirY: -1, dirZ: -1, intensity: 1.2 });
  world.set(meshEntity, AmbientLight3D, { color: '#ffffff', intensity: 0.3 });
  assert.equal(world.require(meshEntity, Mesh3D).geometry, box);
  assert.equal(world.require(meshEntity, DirectionalLight3D).intensity, 1.2);
  assert.equal(world.require(meshEntity, AmbientLight3D).intensity, 0.3);

  world.dispose();
});

test('Procedural primitives produce valid counts, unit normals, CCW winding, and reject bad dimensions', () => {
  const box = createBoxGeometry(2, 4, 6);
  assert.equal(box.vertexCount, 24);
  assert.equal(box.indexCount, 36);
  assertNear(box.boundingRadius, Math.hypot(1, 2, 3), 1e-5);
  assertValidGeometry(box, 'box');

  const plane = createPlaneGeometry(4, 6, 3, 2);
  assert.equal(plane.vertexCount, 4 * 3);
  assert.equal(plane.indexCount, 3 * 2 * 6);
  assertNear(plane.boundingRadius, Math.hypot(2, 3), 1e-5);
  assertValidGeometry(plane, 'plane');

  const sphere = createSphereGeometry(1.5, 16, 10);
  assert.equal(sphere.vertexCount, 17 * 11);
  assertNear(sphere.boundingRadius, 1.5, 1e-5);
  assertValidGeometry(sphere, 'sphere');

  const cylinder = createCylinderGeometry(0.5, 1, 2, 12);
  // side: (12+1)*2 = 26; top cap: 12+2 = 14; bottom cap: 12+2 = 14 -> 54
  assert.equal(cylinder.vertexCount, 54);
  // side: 12*6 = 72; top: 12*3 = 36; bottom: 12*3 = 36 -> 144
  assert.equal(cylinder.indexCount, 144);
  assertNear(cylinder.boundingRadius, Math.hypot(1, 1), 1e-5);
  assertValidGeometry(cylinder, 'cylinder');

  assert.throws(() => createBoxGeometry(0, 1, 1));
  assert.throws(() => createBoxGeometry(1, -2, 1));
  assert.throws(() => createPlaneGeometry(1, Number.NaN));
  assert.throws(() => createPlaneGeometry(1, 1, 0, 1));
  assert.throws(() => createSphereGeometry(-0.5));
  assert.throws(() => createSphereGeometry(1, 2, 4));
  assert.throws(() => createCylinderGeometry(0, 0, 1));
  assert.throws(() => createCylinderGeometry(-1, 1, 1));
  assert.throws(() => createCylinderGeometry(1, 1, 0));
});

test('vec3Normalize handles zero vector cleanly', () => {
  assert.deepEqual(vec3Normalize(vec3(0, 0, 0)), { x: 0, y: 0, z: 0 });
});
