# 植物大战僵尸（PVZ）复刻示例

基于镜川初引擎 0.6.0（含 WebGPU 首选后端与 Batch 1/2 通用 2D 能力）构建的独立玩法示例，集中验证以下引擎特性：

- **渲染自动降级**：`preparePreferredRendererFactory()` 按 `WebGPU → WebGL 2 → Canvas 2D` 自动选择后端。
- **输入交互**：左键选卡种植与拾取阳光、**鼠标右键取消选中**、**未按下悬停草坪网格预览**。
- **视觉表现**：`Sprite2D.tint`（僵尸受击闪白、寒冰减速变蓝）、`blendMode: 'additive'`（阳光光晕）。
- **碰撞与空间查询**：5 行道 `Collider2D` 掩码隔离、`queryPoint` 精准点击拾取阳光。
- **时间倍率**：`GameClock.timeScale` 实现一键 `1× / 2×` 倍速切换与暂停。

## 开源图集与素材替换

默认使用打包自 **Kenney CC0 1.0（Public Domain）** 开源资产的单张 `384×384` PNG 图集（`public/assets/kenney-pvz-atlas.png`，许可说明见 `public/assets/KENNEY-CC0-LICENSE.txt`），通过引擎 `Sprite2D.frame` 裁剪渲染，全场景植物/僵尸/子弹/阳光共享单张显存纹理。

若需替换为其他图集或单图，只需在 `loadPvzSprites(overrides, atlasUrl)` 传入覆盖表即可，玩法代码无需改动：

```ts
const sprites = await loadPvzSprites({
  'plant.peashooter': './sprites/peashooter.png',
  'plant.sunflower': './sprites/sunflower.png',
  'zombie.normal': './sprites/zombie.png',
});
```

## 运行与静态构建

```bash
npx vite examples/pvz --config examples/pvz/vite.config.ts
npx vite build examples/pvz --config examples/pvz/vite.config.ts
```
