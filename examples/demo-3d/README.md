# 镜川初 3D WebGPU · M4 全能力演示

完整可玩的 3D + 2D 混合探索收集演示，集中展示 `@xiaobaibaifqy/jingchuanchu-renderer-3d` 与 `@xiaobaibaifqy/jingchuanchu-input/pointer-lock` 的 M1、M2、M3 全部核心能力：

- **M1 WebGPU 3D 核心**：方向光 + 环境光（Blinn-Phong）、深度缓冲、背面剔除、半透明能量罩透明排序、`Transform3D` 多级父子层级（玩家主体 + 前向面罩 + 公转光环卫星）
- **M2 3D 物理与角色移动**：`moveAndSlide3D` 驱动 WASD / 方向键相对相机朝向移动、空格跳跃与重力 `grounded` 判定，与圆柱障碍物、可跳跃平台及竞技场边界顺滑碰撞
- **M2 3D 鼠标射线拾取**：`Camera3D.screenToRay` + `raycast3D` 点击场景物体高亮并显示名称与距离；点击射程内晶核或直接走近触碰即可收集计分
- **M2 `Billboard3D` 与 2D HUD 交织**：程序化径向辉光贴图挂载至球面加色 `Billboard3D` 参与真实 3D 深度遮挡；`Camera3D.worldToScreen` 将玩家与 GLB 水晶碑实时投影到 2D DOM 悬浮标签
- **M2 `bindPointerLock`**：接入 `@xiaobaibaifqy/jingchuanchu-input/pointer-lock` 与 `Scope` 支持点击锁定视角 + 滚轮缩放，同时保留非锁定态拖拽轨道旋转
- **M3 GPU Instancing**：48 个围栏柱与地面装饰块共享同一 `BoxGeometry` 自动合批为单次实例化绘制，在 60+ 3D 实体下保持低 `DrawCalls`
- **M3 `parseGlb` + `instantiateGltf`**：零外部文件依赖，在内存中构造标准 GLB 2.0 双节点双材质水晶碑并通过 `parseGlb` + `instantiateGltf` 直接实例化到场景

## 操作说明

- `W / A / S / D` 或 `方向键`：相对镜头方向移动
- `Space`：跳跃（可跃上跃升台与观景台）
- `拖拽画布` 或点击 **锁定视角**：旋转第三人称视角（`ESC` 退出锁定）
- `鼠标滚轮`：缩放镜距
- `左键点击`：3D 射线拾取场景物体或收集附近晶核
- 点击 **重置位置**：将玩家与镜头恢复至初始出生点

## 启动与构建命令

```bash
# 本地开发预览
npx vite --config examples/demo-3d/vite.config.ts --port 5176

# 生产构建校验
npx vite build --config examples/demo-3d/vite.config.ts
```
