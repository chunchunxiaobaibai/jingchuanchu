# @xiaobaibaifqy/jingchuanchu-renderer-3d

镜川初（Jingchuanchu）引擎独立 WebGPU 3D 渲染与玩法包，与 `@xiaobaibaifqy/jingchuanchu-renderer-2d` 平级解耦，共享 `ecs`、`core`、`app`、`input` 生态。

## 公开子入口

- `@xiaobaibaifqy/jingchuanchu-renderer-3d`：聚合导出
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/math`：右手坐标系 `Vec3` / `Quat` / `Mat4`、WebGPU `[0, 1]` 投影与 6 平面视锥裁剪
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/primitives`：`createBoxGeometry`、`createPlaneGeometry`、`createSphereGeometry`、`createCylinderGeometry`
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/features`：`Transform3D`、`Camera3D`（含 `worldToScreen` / `screenToRay`）、`ActiveCamera3D`、`Mesh3D`、`Material3D`、`DirectionalLight3D`、`AmbientLight3D`
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/billboard`：`Billboard3D`（参与真实 3D 深度缓冲遮挡的 2D 精灵与加色辉光）
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/physics`：`Collider3D`、`detectCollisionContacts3D`、`moveAndSlide3D`、`raycast3D`
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/gltf`：零外部依赖 GLB 2.0 解析（`parseGlb`）与 ECS 实例化（`instantiateGltf`）
- `@xiaobaibaifqy/jingchuanchu-renderer-3d/webgpu`：`requestWebGPU3DDevice`、`prepareWebGPU3DRendererFactory`、`createWebGPU3DRenderer`（含深度缓冲、透明排序与 GPU 实例化合批）
