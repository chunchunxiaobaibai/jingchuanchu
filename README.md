# 镜川初 · Jingchuanchu Engine

面向网页 2D 与增量 3D 游戏的 TypeScript 引擎，当前版本 0.6.0，MIT 授权。

完整手册集中在 [HTML 文档站](docs/index.html)：[快速上手](docs/guide/quick-start.html)、[渲染与引擎能力](docs/guide/rendering.html)、[场景与玩法输入](docs/guide/gameplay.html)、[架构与能力地图](docs/engineering/architecture.html)、[API](docs/api/index.html) 与 [目录与文件归属](docs/engineering/project-structure.html)。

```bash
npm ci
npm run docs:dev
```

手动访问终端显示的本机地址，或直接打开 `docs/index.html`。文档以 HTML 编写，独立于引擎和游戏运行时。

## 核心渲染与模块能力

- **2D WebGPU / WebGL 2 / Canvas 2D**：`@xiaobaibaifqy/jingchuanchu-renderer-2d` 默认保留 Canvas 2D 零破坏兼容，提供可选 WebGL 2（`./webgl2`）与 WebGPU 首选后端自动降级（`./webgpu`，按 `WebGPU → WebGL 2 → Canvas 2D` 探测），并包含精灵状态机动画（`./animation`）、2D 碰撞解算与射线（`./physics`）、瓦片地图（`./tilemap`）及画布位图文字（`./bitmap-text`）。详见 [2D 渲染指南](docs/guide/rendering.html#webgl2) 与 [2D 渲染器 API](docs/api/renderer-2d.html)。
- **独立 3D WebGPU 渲染包**：`@xiaobaibaifqy/jingchuanchu-renderer-3d` 与 `renderer-2d` 平级解耦、零互相依赖，共享 `ecs`、`core`、`app` 与 `input` 生态，提供 3D 数学与内置几何体、方向光/环境光、GPU 实例化合批、参与深度遮挡的 `Billboard3D`、3D 碰撞与射线拾取（`./physics`）以及零外部依赖的 GLB 2.0 加载器（`./gltf`）。详见 [3D 渲染器 API](docs/api/renderer-3d.html)。
- **跨端输入扩展**：`@xiaobaibaifqy/jingchuanchu-input` 新增移动端多点触控与虚拟摇杆（`./multitouch`）、单玩家标准手柄（`./gamepad`）与 3D 视角指针锁定（`./pointer-lock`）。详见 [输入 API](docs/api/input.html)。

## 目录与可运行示例

`packages/` 存放 11 个引擎包；`templates/` 存放项目模板；`examples/` 存放接入示例；`scripts/` 存放构建验证工具；`tests/` 存放行为测试。实施依据见 [SPEC.md](SPEC.md)、[tasks/plan.md](tasks/plan.md) 与 [CHANGELOG.md](CHANGELOG.md)。

代表性可运行示例：

- `examples/pvz`：完整 2D 塔防可玩示例，演示多状态精灵、资源管理与 2D 渲染管线。
- `examples/demo-3d`：3D+2D 混合能力验证示例，演示 WebGPU 3D 实例化合批、GLB 模型加载、加色 `Billboard3D`、3D 移动跳跃与射线拾取。
- `examples/starlight-3d`：完整 3D 星光冒险演示项目，展示独立 3D 渲染包与应用层 HUD、输入控制及玩法闭环的结合。
