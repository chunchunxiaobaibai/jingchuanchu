# 星轨突围 · Starlight Dash 3D

基于 **镜川初（Jingchuanchu）** 3D WebGPU 引擎（`@xiaobaibaifqy/jingchuanchu-renderer-3d`、`@xiaobaibaifqy/jingchuanchu-ecs`、`@xiaobaibaifqy/jingchuanchu-input/pointer-lock`、`@xiaobaibaifqy/jingchuanchu-core`）构建的霓虹科幻第三人称 3D 动作竞技场游戏。

## 关卡介绍

1. **第一关 · 霓虹前哨（Neon Outpost）**：收集 5 枚星核并击毁 3 架哨兵无人机，激活北侧 GLB 2.0 跃迁门完成突围。
2. **第二关 · 量子矩阵（Quantum Matrix）**：面对高速巡逻哨兵与双道扫描激光屏障，善用空格二段跳与 Shift 冲刺收集 6 枚星核并清剿 5 架哨兵。
3. **第三关 · 星核终局（Starlight Nexus）**：迎战多节点 3D GLB 守护核心 Boss（二阶段过载弹幕），利用外围刷新的绿色护盾核续航并击破 Boss。

## 操作方式

- `WASD` / `方向键`：相对相机朝向移动
- `Space`：跳跃与二段跳
- `Shift`：高速冲刺（含短暂无敌帧与冷却）
- `鼠标左键`：通过 `Camera3D.screenToRay` + `raycast3D` 发射 3D 激光射线
- `F`：自动辅助瞄准射击最近敌人
- `鼠标拖拽` / `锁定视角`：旋转第三人称轨道相机；`滚轮` 缩放视距
- `P`：暂停 / 恢复游戏

## 演示引擎能力

- **纯解耦逻辑层（`src/game.ts`）**：无 DOM/WebGPU 硬依赖，可直接在 Node 测试中驱动完整 3D 物理碰撞、射线射击、关卡流转与 Boss 战。
- **GPU Instancing 合批**：70+ 共享几何体围栏柱、电路地板与动态实体自动合批，场景超过 100 个 3D 实体时仍保持极低 DrawCall。
- **内存 GLB 2.0 资产加载**：`parseGlb` + `instantiateGltf` 实时构建并实例化跃迁门与 Boss 多节点模型。
- **2D/3D 互通**：`Camera3D.worldToScreen` 实时投影敌人/Boss 血条、激活跃迁门信标与暴击/得分飘字。
- **零资产 WebAudio 合成器（`src/audio.ts`）**：全程序化生成跳跃、冲刺、激光、暴击、爆炸、护盾与通关音效。

## 运行与验证

在仓库根目录执行：

```bash
# 本地开发预览
npx vite --config examples/starlight-3d/vite.config.ts

# 生产构建
npx vite build --config examples/starlight-3d/vite.config.ts

# Node 单元测试（无需浏览器）
node --import tsx --conditions=source --test tests/starlight-3d.test.ts
```
