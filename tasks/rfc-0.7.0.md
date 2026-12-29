# Jingchuanchu Engine 0.7.0 完整架构与升级解决方案（RFC 定稿）

> **归档说明**：本文档自 `fcgames` 游戏侧交接归档至 `tasks/rfc-0.7.0.md`（规避 `docs/` 目录下 `npm run docs:check` 的 HTML 手册约束）。原件基线对应提交 `9c15b7e915f0cda8d12f4e307f729ba1f0863bed`；最初归档时引擎工作区处于 `feat/3d-webgpu-renderer`（`2287170bbe14af87b16480a1d35e5b1dac4bf3c6`，含独立 `renderer-3d`）。现已切回基于 `dev`（`9c15b7e`）新建的纯 2D 分支 `feat/0.7.0-2d-upgrade`（当前共 10 个工作区包：核心 8 包 + 待移除的 `packages/net` 与 `packages/net-server`，无 `renderer-3d`）。归档时将第 5 节指向外部仓库的 `file://` 链接改写为行内代码路径以兼容 `scripts/docs/check.mjs` 的本地链接校验，其余正文与主 RFC 源件同步。
>
> **2026-12-28 正式决议同步（ADR-13）**：用户已正式批准方案 A（`fcgames` 对话 `conversation://450f7740-e361-4c24-922e-3583fd9b7502`），明确不采用 Node.js 作为游戏后端，在 `0.7.0` 同时移除 `@xiaobaibaifqy/jingchuanchu-net`、`@xiaobaibaifqy/jingchuanchu-net-server` 及 `tooling` 对应 preset 与模板。本次仅同步 RFC 与 [tasks/0.7.0-progress.md](0.7.0-progress.md)，具体源码与文档清理已纳入 `W1` 必做切片。
>
> **配套交接源件**：
> - 主 RFC 原件：`C:\Users\fqy\.gemini\antigravity\brain\450f7740-e361-4c24-922e-3583fd9b7502\jingchuanchu-0.7.0-architecture-rfc.md`
> - Codex 第 1 轮核验与 `H1~H12` 报告：`C:\Users\fqy\.gemini\antigravity\brain\450f7740-e361-4c24-922e-3583fd9b7502\scratch\codex-collab-jcc-070\round-1\last_message.md`
> - Codex 第 2 轮架构裁决纪要（`RFC-0.7.0-R2`）：`C:\Users\fqy\.gemini\antigravity\brain\450f7740-e361-4c24-922e-3583fd9b7502\scratch\codex-collab-jcc-070\round-2\last_message.md`
> - 游戏侧专项实测审计报告（`E1~E9`）：`E:\GeminiProjects\fcgames\docs\zhenxieren-engine-audit.md`

> **共创方式**：Antigravity（主控架构） ↔ Codex CLI（只读源码核验与独立评审，共 2 轮，Session `01a2bb3a-0fcf-7610-8aa9-009f387ecc89`）  
> **基线版本**：`Jingchuanchu Engine 0.6.0`（`9c15b7e915f0cda8d12f4e307f729ba1f0863bed`）  
> **覆盖项目**：`fcgames` 大厅、`apps/pgame-smb`、`apps/game-kof97`、`apps/pgame-zhenxieren`（及《火柴人联盟》2D 动作渲染对照）  
> **核心原则**：**聚焦纯浏览器端、后端语言无关的游戏引擎**——保留核心 8 包依赖 DAG（不新增第 9 个运行时包），在 `0.7.0` **正式移除 `@xiaobaibaifqy/jingchuanchu-net` 与 `@xiaobaibaifqy/jingchuanchu-net-server`**（ADR-13），一次性根治 `E1~E9` 与本轮联合新发现的 `H1~H12` 共 **21 项问题**，同时通过精准瘦身控制复杂度，将工期收敛在 **8~10 周（27~34 人周）**。

---

## 1. 全量问题基线（E1~E9 + 新发现 H1~H12）

> [!IMPORTANT]
> 本轮与 Codex 交叉核验并跑通 0.6.0 内存探针后，在原有 `E1~E9` 基础上额外锁定了 **12 项隐藏缺陷（H1~H12）**。其中 `H1~H4` 属于 P0 阻塞项——若不随 0.7.0 同步修复，即使表面补丁打完，后续游戏与共享层仍会反复踩雷。

| 编号 | 级别 | 所属模块 | 实测根因与源码定位 | 0.7.0 解决机制 |
|---|---|---|---|---|
| **E1** | P0 | `renderer-2d` | Canvas2D 宽松颜色/Canvas 纹理 vs WebGL2/WebGPU 严格校验且硬编码 `LINEAR` 采样、缺 `toWorldPoint` | 统一 `parseColor2D`、`Texture2D`（支持 Canvas/Bitmap + `nearest`/`linear`）、三端统一坐标转换 |
| **E2** | P0 | `renderer-2d` | WebGL2 直建默认 `textureTtlFrames=0`；WebGPU `colorCache` 无上限且每帧每批次重建 `GPUBindGroup` | 统一默认 `TTL=180`、ColorCache 1024 LRU、BindGroup 512 LRU 复用 |
| **E3** | P0 | `renderer-2d` / `ecs` | 销毁父实体后 `createTransformResolver` 抛 `Stale transform parent` | `setParent` / `destroyHierarchy`（后序迭代）+ `OrphanPolicy` |
| **E4** | P1 | `renderer-2d/collision` & `physics` | 64 实体临界跳变（+29.5%~+103%）、`queryCircle`/`moveAndSlide` 线性全扫、400 实体×30 怪耗时 `4.84ms`、零位移仍清空共享缓存 | 共享 `SpatialIndex2D`（静态网格 + 动态两级网格 + SAP 滞回）+ `TransformFrameCache` 增量失效 |
| **E5** | P1 | `renderer-2d/collision` & `physics` | `64×8` 矩形旋转 45° 转 AABB 面积膨胀 `5.06×`，空角误判 + 射线空气墙 | 精确 OBB/凸四边形 SAT 查询 + `moveAndSlide` 支持 AABB/Circle 对抗旋转障碍物 |
| **E6** | P2 | `renderer-2d/tilemap` & `bitmap-text` | `TilemapRenderer` / `BitmapTextPool` 一格/一字一 ECS 实体；无 `camera` 时 `drawWorld` 跳过裁剪 | Chunk 原生 Tilemap 绘制、原生 BitmapText 排版（含 `advances`/`fallbackChar`）、默认视口裁剪 |
| **E7** | P0 | `renderer-2d/collision` & `ecs` | 销毁实体下一帧仍在 `onExit` 收到死句柄；`bulkQuery` 漏 `return()` 永久锁死 `World` | 新增 `onExitEvent`（含 `aliveA/aliveB/reason`）；新增 `world.withBulkQuery` 自动释放锁 |
| **E8** | P0 | `app/tweens` & `game-clock` | `TweenQueue.capture` 提前推进全批 `elapsed`，单任务异常导致后续任务丢帧且时间偷跑 | 逐任务推进时间 + 实体绑定（`target: Entity`）+ 异常隔离 |
| **E9** | P0 | `core/scenes` | `SceneManager.switchTo`/`restart` 先 `setup` 后 `dispose`，导致内置模块固定系统 ID 撞车 | 保留双阶段事务，新增 `SceneModule` 与 `SceneContext.install()` 代际隔离 |
| **H1** | **P0** | `core/scenes` | 新场景 `setup()` 写共享 `World` 资源（如 `ActiveCamera2D`）后抛错无法回滚，污染旧场景 | 独立 `SceneResources` 映射 + 同步事务守卫 + `onCommit()` 延迟副作用 |
| **H2** | **P0** | `core/scenes` | 同 `Engine` 创建两个 `SceneManager` 时局部 `generation` 均从 `1` 起算导致系统 ID 冲突 | 系统全名升级为 `scene:{managerId}:{generation}:{sceneId}:{localId}` |
| **H3** | **P0** | `app/game-scene` & `core` | `Tween` 在 `$game-clock` 中抛错会沿 `SystemError` 传播并直接调用 `Engine.stop()` 停机 | 表现类任务默认 `report-and-continue` 非致命错误通道（保留严格模式选项） |
| **H4** | **P0** | `ecs` / `tooling` | 多应用不同 `node_modules` 加载同版本引擎产生两份 `Symbol`，导致 `ActiveCamera2D`/`Sprite2D` 身份分裂 | Workspace 单实例解析 + Vite `dedupe` + CLI 依赖图物理路径重复检查 |
| **H5** | P1 | `renderer-2d/webgpu` | WebGPU 每次 `drawWorld` 新建 `loadOp: 'clear'` Pass，多 Pass 会覆盖前层且加速 TTL 淘汰 | 统一 `Frame2D` / `RenderPass2D` 帧周期，每逻辑帧只推进一次纹理帧计数 |
| **H6** | P1 | `renderer-2d` | WebGL2 additive 用 `(ONE, ONE)`、WebGPU Alpha 用 `one-minus-src-alpha`、Canvas2D 用 `lighter`，半透明合成不一致 | 统一预乘 Alpha 与独立 RGB/Alpha 混合语义 + 透明合成金图测试 |
| **H7** | P1 | `renderer-2d/collision` & `physics` | 两套重复 Bounds/宽相代码，且贴边时 `detectCollisions` 返回 1 对而 `detectCollisionContacts` 返回 0 | 合并单一 Bounds/NarrowPhase，显式声明 `ContactMode: 'touching' \| 'penetrating'` |
| **H8** | P1 | `renderer-2d/features` | 复用已填充的 `TransformFrameCache` 会掩盖父节点已销毁，清缓存才抛错 | 缓存项携带 `entityGeneration` / `parentWorldVersion` / `localVersion` 并联动失效 |
| **H9** | P1 | `app/assets` | `AssetGroup` 部分条目失败后已成功条目长期滞留引用直至 Owner 释放 | 默认失败自动释放本次新增引用（可选有预算的重试保留） |
| **H10** | P1 | `app/audio` & `assets` | 播单个音效会 `assets.load(group)` 等待整组加载（尽管底层 `AssetLoader.retain` 已支持单 key） | `AssetContext` 暴露 `loadKey(group, key, options)`，音频按 key 获取 |
| **H11** | P1 | `app/input-actions` | `ActionSampler.read()` 同时轮询手柄并清空边沿，多消费者存在竞态 | 每个 fixed tick 生成一次不可变 `ActionSnapshot`，同 tick 只读共享 |
| **H12** | P1 | `tooling` | `project-check` 未拦住游戏领域层通过 `globalThis` 直接访问 `AudioContext` | 引入无 DOM 的 `defineAudioSource` 令牌协议，`project-check` 增加 WebAudio 边界检查 |

---

## 2. 冻结的 13 项架构决议（ADR-01 ~ ADR-13）

| ADR | 最终冻结决策 | 明确裁剪（不纳入 0.7.0） |
|---|---|---|
| **ADR-01** | 保持现有 **8 包依赖 DAG**，`physics-2d` 保留在 `renderer-2d/physics` 子路径 | 不拆第 9 个运行时包 |
| **ADR-02** | `RenderList2D` 作为统一绘制中间层，ECS `drawWorld` 降级为其适配器 | 不强制非 ECS 游戏建影子 World |
| **ADR-03** | `Texture2D` 为逻辑资源（含 `filter`、`version`、`update(dirtyRect?)`），物理 GPU 纹理按 Surface 代际独立缓存 | 禁止业务跨设备直接持有物理 GPU Handle |
| **ADR-04** | 显式 `Frame2D` / `RenderPass2D` / `RenderTarget2D`（支持 `WorldTarget` + 半分辨率 `LightTarget` + 屏幕合成） | 不做通用 RenderGraph 自动拓扑/内存别名 |
| **ADR-05** | 内置标准 6 种 Uber-Shader 效果 + `colorAdd` + `list.trail()` 残影工具，三端严格一致 | **0.7.0 不公开用户自定义 WGSL/GLSL Shader 注入 ABI** |
| **ADR-06** | `GameCanvas` 拆为 `HostScope` / `SceneScope` / `SurfaceScope`，通过声明式 `defineGameScene({ render })` 接入 | 不提供第二个命令式 `setRenderPipeline` 入口 |
| **ADR-07** | 保留双阶段同步场景事务 + `EntityGroup` + `SceneResources` + `SceneModule` + 事务守卫 | **不做 `World.query` 热路径每实体可见性过滤**与通用 Scene Query View |
| **ADR-08** | 共享 `SpatialIndex2D` = **静态网格（64px）+ 动态两级网格（32px / 128px）+ 滞回 SAP（48/96）** | 不做通用 4 级自适应分层网格 |
| **ADR-09** | 全面支持 OBB / 剪切凸四边形查询与射线；`moveAndSlide` 支持 AABB/Circle 运动体对抗旋转障碍物 | 不做旋转 OBB 自身运动体连续扫掠及旋转刚体动力学 |
| **ADR-10** | `AudioDriver` 协议下沉 `core/audio`；`createWebAudioDriver` 归 `browser/audio`；`AudioBank`（Locked 延迟解码）与策略归 `app/audio`；程序化音源走 `defineAudioSource` | 不建立无上限永久 PCM 缓存 |
| **ADR-11** | 下沉 `AssetScheduler` 至 `assets`，暴露 `loadKey` 与 `binary`/`text`；统一 `GamepadManager`（多槽位+原始轴+DirectInput POV）与运行期 `BindingProfile` 改键 | 引擎不内置格斗游戏的特定防误跳阈值（如 `-0.56` 留给业务） |
| **ADR-12** | `jingchuanchu.json` 引入 `schemaVersion: 3` Workspace 与分级 `shared` 层，强制引擎单实例解析与 Vite `dedupe` | 不允许任意 `../../` 跨目录绕过，不用全局 `Symbol.for` 破坏 Token 隔离 |
| **ADR-13** | **0.7.0 同时移除 `@xiaobaibaifqy/jingchuanchu-net` 与 `@xiaobaibaifqy/jingchuanchu-net-server`**，清理 `tooling` 的 `server`/`client` preset、legacy 联网模板及 `ws` 依赖，引擎彻底保持纯浏览器端、后端语言无关 | 不在引擎内保留 Node.js 服务端壳子或纯 JSON 限制型薄封装；未来若多款联机游戏出现共性前端同步需求，再按跨后端语言（Binary + WS/WebRTC）独立设计 |

---

## 3. 核心架构与逐包详细方案（8 包 DAG）

```mermaid
flowchart TD
  ecs["jingchuanchu-ecs (EntityGroup / withBulkQuery / onDestroy)"]
  core["jingchuanchu-core (SceneModule / TransitionGuard / core/audio)"]
  browser["jingchuanchu-browser (WebAudioDriver / BrowserTransport / toAbortSignal)"]
  assets["jingchuanchu-assets (AssetScheduler / priority promote)"]
  input["jingchuanchu-input (GamepadManager multi-slot / rawAxes / POV)"]
  r2d["jingchuanchu-renderer-2d (RenderList2D / Texture2D / Frame2D / SpatialIndex2D / OBB / ChunkTilemap)"]
  app["jingchuanchu-app (GameCanvas 3-Scope / Scene.render / AudioBank / Rebind / Tween隔离)"]
  tooling["jingchuanchu-tooling (Workspace v3 / shared分层 / 引擎单实例检查)"]

  ecs --> core
  core --> browser
  core --> assets
  ecs --> assets
  core --> input
  ecs --> input
  core --> r2d
  ecs --> r2d
  browser --> app
  assets --> app
  input --> app
  r2d --> app
  core --> app
  ecs --> app
```

### 3.1 `jingchuanchu-ecs`：所有权、安全批量查询与销毁通知
- **轻量实体组（`EntityGroup`）**：不反向依赖 `Scope`，单实体唯一所有者，`world.destroy(e)` 自动从组摘除。`SceneContext.create()` 内部委托 `group.create()`，`context.adopt(e)` 接管第三方工厂实体。
- **自动解锁批量查询（`world.withBulkQuery`）**：内部 `try ... finally { iter.return?.() }` 强制解锁，禁止回调返回 Promise（防跨 `await` 持锁），并改用可复用的内部 scratch buffer 栈消除反复数组分配。引擎内部全面迁移，旧 `bulkQuery()` 保留兼容。
- **销毁监听与守卫延迟队列**：提供 `world.onDestroy(cb)`（服务于 `Transform` 索引与 `Tween` 绑定）与 `world.defer(cmd, { guard })`（场景取消后自动跳过旧延迟命令）。

### 3.2 `jingchuanchu-core`：同步双阶段场景事务与 `SceneModule`
- **事务守卫与 5 条冻结规则**：保留 `prepare(异步) -> setup(同步) -> validate -> commit -> dispose(旧)` 模型，新增 `Engine` 级 `transitioning` 守卫：
  1. `setup`、模块安装、提交与旧场景清理必须完全同步；
  2. 事务期间禁止重入 `engine.advance()`、`world.flush()` 或嵌套 `switchTo()`；
  3. `setup()` 仅修改本代实体与 `SceneResources`，不直接写全局 `World` 共享资源（消除 `H1`）；
  4. 全场碰撞/空间索引收集推迟至提交后的首个 `fixed tick`（不依赖 `World.query` 加每实体过滤，保持热路径零开销）；
  5. 不可回滚的外部副作用（发布 Controller、切 BGM）统一放进 `context.onCommit(cb)`。
- **代际系统 ID（消除 `E9` 与 `H2`）**：由 `Engine` 分配唯一 `managerId`，完整 ID 为 `scene:{managerId}:{generation}:{sceneId}:{localId}`。内置模块返回 `EngineModule & SceneModule` 双协议，通过 `context.install([...])` 走与 `context.addSystem` 相同的装饰管道（确保 `$game-clock` 依赖顺序一致）。
- **最小音频驱动协议下沉（`core/audio`）**：将无 DOM 的 `AudioDriver` / `AudioVoice` / `DecodedAudio` / `AudioSourceToken` 接口下沉至 `core/audio`（`app` 保持原入口 re-export），彻底解除 `browser <-> app` 循环依赖。

### 3.3 `jingchuanchu-browser`：开箱即用浏览器适配层
新增 4 个公开子路径，消灭 4 个子应用合计 ~3,200 行的重复基础适配：
- `browser/audio`：内置 `createWebAudioDriver()`，支持同步 `unlock`、`playbackRate` 精确位置结算（`offset += (now - began) * prevRate`）、`startNow()` 同步起音、页面隐藏自动 `suspend/resume` 以及受管程序化音源端口 `registerSource(token, factory)`。
- `browser/assets`：内置 `createBrowserAssetTransport()`（支持 `image`/`atlas`/`audio`/`binary`/`text`/`json`，`ImageBitmap` 优先并妥善处理取消期 `bitmap.close()` 与 `URL.revokeObjectURL`）。
- `browser/cancellation`：提供 `toAbortSignal(signal)`（返回 `{ signal, dispose() }` 覆盖完整响应体读取周期）与 `fromAbortSignal(abortSignal, scope)`。
- `browser/surface`：封装统一 DPR 决议 `resolveRenderResolution()`（贯穿 `canvas-runtime`、`viewport`、`Canvas2D`、`WebGL2`、`WebGPU` 五处限幅点，默认 `maxPixelRatio = 2`，允许业务上调至 `3` 或固定像素倍率）。

### 3.4 `jingchuanchu-assets`：统一优先级并发调度与新资源类型
- **下沉 `AssetScheduler`**：将现有 `app/runtime/asset-loader.ts` 中成熟的三级优先级队列、并发上限与 `promote()` 提权逻辑抽离下沉至 `jingchuanchu-assets`（补齐防低优先级饥饿 `agingMs`），避免 KOF97 等业务层手写 `PriorityLoadQueue` 或出现“调度器套调度器”。
- **补齐资源类型与单键加载（解决 `H9` / `H10`）**：`app` 扩展 `BinaryAssetEntry`（`ArrayBuffer`）与 `TextAssetEntry`；`AssetContext` 暴露 `loadKey(group, key, options)` 直接复用底层 `AssetLoader.retain()`；`AssetGroup` 加载失败时默认立即释放本次新增的成功条目引用。

### 3.5 `jingchuanchu-input`：多槽位手柄与运行期动态改键
- **统一 `GamepadManager`**：取代 `browser-actions` 中分裂的手柄轮询逻辑，旧 `createGamepadInput()` 降级为单槽位包装：
  - 支持 `slots: 0..3` 固定玩家槽位（拔出 P1 绝不抢占 P2）；
  - 每次 `poll(tick)` 全局只调用一次 `navigator.getGamepads()`（含 `SecurityError` 安全兜底）；
  - 同时暴露 `rawAxes` / `rawLeftStick` / `leftStick`（死区重映射后）与可配置非标 DirectInput 苦力帽 `pov` Profile（绝不误触标准手柄 `axes[9]`）。
- **不可变动作定义 + 可变运行期绑定（`BindingProfile`）**：保持 `defineActions(...)` 静态冻结，新增运行期 `rebind(action, binding)` / `applyProfile(profile)` / `exportProfile()`（在下个 fixed tick 边界切换并对已按下新键执行 neutral gate，不产生幽灵边沿）。
- **聚焦策略与单次采样（解决 `H11`）**：增加 `InputFocusPolicy: 'canvas' | 'host' | 'active-scene' | 'manual'`；每个 fixed tick 在输入阶段只生成一次不可变 `ActionSnapshot` 供全场系统只读共享。

### 3.6 `jingchuanchu-renderer-2d`：统一渲染管线、物理与原生 Tilemap/Text

#### A. 统一逻辑资源与多 Pass 渲染
```ts
// 逻辑资源（绑定 SceneScope，Surface 重建时自动延迟重建物理 GPU 对象）
export interface SceneGraphics2D {
  createTexture(source: PortableTextureSource, options?: Texture2DOptions): Texture2D;
  createTarget(spec: RenderTargetSpec): RenderTarget2D;
}

// 帧内借用对象（严禁跨帧持有）
export interface Frame2D {
  pass(options: RenderPassOptions, draw: (list: RenderList2D) => void): void;
  composite(options: CompositeOptions): void; // mode: 'normal' | 'darkness' | 'multiply' | 'additive'
  isValid(target: RenderTarget2D): boolean;  // 供小地图等缓存型 Target 判定是否因设备重建失效
}

export interface RenderList2D {
  sprite(texture: TextureView2D | PortableTextureSource, options: SpriteDraw): void;
  rect(options: RectDraw): void;
  circle(options: CircleDraw): void;
  line(options: LineDraw): void;
  ribbon(options: QuadRibbonDraw): void;     // 闪电链、剑气拖尾
  trail(texture: TextureView2D, options: TrailDraw): void; // 多帧残影展开
  bitmapText(options: BitmapTextDraw): void;
  tilemap(options: TilemapDraw): void;
  appendWorld(world: World): void;
}
```
- **材质与三端一致（ADR-05 + H6）**：`SpriteMaterial2D` 内置 6 种标准效果（`none | flash | colorize(含 alphaThreshold) | grayscale | brightness | silhouette`）+ 独立 `colorAdd` + `blend: 'normal' | 'additive'`，全面覆盖四款游戏及《火柴人联盟》9 类受击/霸体/残影视觉诉求；三端统一预乘 Alpha 与独立 RGB/Alpha 混合规则。
- **GPU 缓存治理（E2 + H5）**：WebGL2/WebGPU 纹理 TTL 统一默认 `180`（按逻辑帧计数而非 Pass 次数）；ColorCache `1024` 条 LRU；WebGPU BindGroup `512` 条 LRU（Key 含 `deviceGeneration + pipelineLayoutId + uniformGen + samplerId + orderedTextureViewIds[]`）；补齐 `toWorldPoint` 与完整 `RendererStats`。
- **镇邪人单 Canvas 替代路径**：`WorldTarget(1.0×)` + 半分辨率 `LightTarget(0.5×，缓存径向/扇形光贴图)` → `composite('darkness')` 合成至屏幕 → 叠加 `QuadRibbon`/贴图法阵与屏幕空间 HUD/小地图，**彻底移除第 2 块 DOM `<canvas>`**。

#### B. 共享空间索引、增量 Transform 与精确 OBB（E3/E4/E5/H7/H8）
- **合并窄相与边界构建**：统一 `collision.ts` 与 `physics-2d.ts` 的 `WorldColliderShape`，显式区分 `ContactMode: 'touching' | 'penetrating'`。
- **静态 + 动态两级 `SpatialIndex2D`**：`StaticGrid(64px)` + `DynamicFine(32px)` + `DynamicCoarse(128px)` + `ExceptionalBounds`，叠加小规模滞回 SAP（`enter <= 48, exit >= 96`）；静态超长墙体一次性建索引、超大范围查询自动回退全扫、优先按 `group/mask` 过滤同阵营弹幕避免无效配对。
- **OBB / 剪切四边形 SAT**：所有查询（`detectCollisions`/`detectCollisionContacts`/`queryPoint/Circle/Rect`/`raycast2D`）全面支持旋转矩形与非均匀缩放剪切四边形；`moveAndSlide` 支持 AABB/Circle 运动体对抗旋转 OBB 静态/动态障碍物，且**仅在实际最终位移非零时**增量失效对应实体的 `TransformFrameCache` 与空间索引条目。
- **`Transform` 层级治理**：提供 `setParent`、`detachChildren` 与迭代后序 `destroyHierarchy(world, root)`；`TransformFrameCache` 条目携带 `entityGeneration + localVersion + parentWorldVersion`，杜绝掩盖祖先已销毁。

#### C. 原生 Tilemap Chunk 与 BitmapText（E6）
- `TilemapRenderLayer`（默认 `16×16` Chunk）：镇邪人 `64×48` 地图从 3,297 个 ECS 实体降至每层 **12 个 Chunk**；`setTile` 标脏对应 Chunk；未传 `camera` 且存在 `viewport` 时默认按单位相机执行视锥裁剪。旧 `TilemapRenderer.sync` 默认保持实体模式兼容，提供 `{ mode: 'native' }` 启用新管线。
- `BitmapText` 原生入列 `RenderList2D` 不建业务实体；`createGridBitmapFont` 新增 `advances` 字距表与 `fallbackChar`，`measureText` 与绘制共享同一排版内核。

### 3.7 `jingchuanchu-app`：三层生命周期 `GameCanvas`、`AudioBank` 与 `Tween` 隔离

#### A. `GameCanvas` 三层作用域与自动设备恢复状态机
```mermaid
stateDiagram-v2
  [*] --> Probing
  Probing --> Creating
  Creating --> Ready : "首帧试绘成功 -> 原子替换DOM Canvas"
  Creating --> NextBackend : "上下文/管线失败 -> 销毁候选Canvas"
  NextBackend --> Creating : "尝试下一级后端"
  NextBackend --> Failed : "全部后端不可用"
  Ready --> Switching : "调用 switchRenderer()"
  Switching --> Creating : "新建候选Canvas(不中断Scene)"
  Ready --> Lost : "device_lost / webglcontextlost"
  Lost --> Recovering
  Recovering --> Ready : "同后端重试成功"
  Recovering --> NextBackend : "重试失败自动降级"
  Ready --> Disposed : "Host销毁"
```
- **三层解耦**：`HostScope`（Engine/SceneManager/RAF）× `SceneScope`（SceneResources/EntityGroup/GameClock/逻辑 Texture2D & RenderTarget2D）× `SurfaceScope`（DOM `<canvas>`/物理 Renderer/Viewport/DOM 输入绑定）。
- **核心保障**：切换后端或设备丢失恢复时**只替换 `SurfaceScope`**——用全新候选 `<canvas>` 完成上下文建立与首帧校验后再原子替换 DOM、迁移焦点与输入绑定，**绝不重跑 `scene.setup()`，不丢失分数/关卡/对战帧号/随机数状态**。
- **声明式渲染入口**：`defineGameScene({ render(ctx) { ... } })` 接管 `Frame2D`；未提供 `render` 时自动走 0.6.0 默认 `clear + drawWorld`。

#### B. `AudioBank` 与自动播放锁解耦（消除启动死锁与重复解码）
- **`audio.prepare(lease, options?)` 同步返回 `AudioBank`**（严禁等待用户点击才 resolve 导致标题页死锁）：
  - `AudioContext` 处于 `locked` 时登记为 `waiting-unlock` 并借用 `AssetGroupLease` 锁住原始 `ArrayBuffer`；
  - 用户点击触发同步 `audio.unlock()` 后，后台 `DecodeQueue`（默认并发 2）自动批量预解码进入 `ready`；
  - `AudioClipCache` 采用 `pins + voices + pending` 三计数器：只要 Bank 仍持有 `pins > 0`，短音效播放完毕绝不 `release(decoded)`；`lease.release()` 时才解除常驻并等待正在播放的 Voice 自然结束回收。
- **统一播放策略**：`bank.playNow(key, opts)` 在当前调用栈同步起音（不隐式排队）；`bank.play(key, opts)` 对 `ready` 条目走同步快路径，对解码中条目按 `maxDelayMs` 有限等待；原生支持 `playbackRate`（及运行期 `playback.setPlaybackRate()`）、`dedupKey`/`dedupWindowMs`、`exclusiveKey`（角色语音抢占）、`overflow` 策略与 `defineAudioSource` 程序化音源接入 `AudioMixer`。

#### C. `TweenQueue` 与 `GameClock` 异常隔离（E8 + H3）
- `context.clock.tween({ target: entity, ... })` 支持绑定实体与 `CancellationSignal`，实体销毁即自动取消。
- 改为**逐任务推进 `elapsed` 并在回调完成后提交**；`GameCanvas` 下表现类 Timer/Tween 默认采用 `taskErrorPolicy: 'report-and-continue'`，单任务失败只标记该任务 `failed` 并上报错误，**不中断同批后续任务，更不触发 `Engine.stop()`**。

### 3.8 `jingchuanchu-tooling`：Workspace v3 与引擎单实例解析（H4 + H12）
- `jingchuanchu.json` 新增 `schemaVersion: 3`（兼容 1/2），根工作区声明 `workspace.applications` 与分级 `workspace.shared`（`contracts` / `runtime` / `ui` / `assets`），子应用仅声明 `"workspace": { "member": true }`。
- `vite.mjs` 自动注入引擎运行包 `resolve.dedupe` 与共享目录编译/HMR；`cli.mjs` 新增 `jingchuanchu check --workspace` 并校验依赖图中引擎包的**物理文件路径唯一性**，从根本上杜绝 `H4` Token 身份分裂。
- `project-check.mjs` 补齐游戏领域层禁访 `browser/audio` 与 WebAudio 全局能力的边界规则（解决 `H12`）。
- **移除 `net` / `net-server` 脚手架耦合（ADR-13）**：清理 `scaffold.mjs`、`application-starter.mjs`、`application-scaffold.mjs`、`project-config.mjs`（含 `.d.mts`）与 `cli.mjs` 中的 `presets.server`、`presets.client` 注入 `@xiaobaibaifqy/jingchuanchu-net` 逻辑及 Node `WebSocketHost` 模板（保留 `vite.mjs` 中 Vite HMR 自身的 `context.server.ws`）；从引擎仓（`packages/net`、`packages/net-server`、根 `package.json` 及 `@types/ws`、`ws` 依赖与锁文件）、离线 bundle/验证脚本（`scripts/distribution/install.ts`、`scripts/distribution/verify.ts`、`scripts/verify/packages.ts`、`scripts/verify/2d.ts`）、文档与生成脚本（`scripts/docs/api.mjs`、`scripts/docs/pages.json`、`docs/api/net*.html`、`docs/guide/networking.html` 及导航/搜索索引/公共导出统计）与对应测试中彻底移除。

---

## 4. 向后兼容与受控变更矩阵

| 类别 | 变更项 | 0.7.0 兼容与迁移策略 |
|---|---|---|
| **100% 兼容** | 8 包名及全部既有导出路径、`Entity`、`Engine.install/provide`、同步 `createRenderer`、`drawWorld`、`defineActions`、`AssetCache.get/retain`、旧 `AudioDriver`、旧 `TilemapRenderer.sync` | 零改动即可运行 |
| **受控行为修正** | WebGL2 默认 `textureTtlFrames: 0 -> 180`；无 `camera` 时默认视口裁剪；`GameCanvas` 表现类 Tween 异常默认改为 `report-and-continue`；`AssetGroup` 失败默认释放本次新增引用 | 均提供显式开关可切回严格/旧行为 |
| **弃用过渡** | `collisionModule({ onExit })`、`world.bulkQuery()`、`createGamepadInput()`、`TilemapRenderer` 实体池 | 0.7.0 保留并标记 `@deprecated`，推荐迁至 `onExitEvent` / `withBulkQuery` / `GamepadManager` / `mode: 'native'` |
| **主动移除（ADR-13）** | `@xiaobaibaifqy/jingchuanchu-net`、`@xiaobaibaifqy/jingchuanchu-net-server` 及 `tooling` 的 `client`/`server` preset | 0.7.0 正式移除（核心运行时零依赖、现有 4 个业务应用零引用）；普通 HTTP 统一走 `browser/assets` 与业务层自定义客户端，联机后端不绑定 Node.js |
| **类型扩展** | `AssetEntry` 联合类型新增 `binary` / `text` | 自定义 `AssetTransport` 需在 `switch (entry.kind)` 补分支（推荐使用内置 `createBrowserAssetTransport` 直接替代） |

---

## 5. `fcgames` 四应用迁移后的冗余代码清理清单

升级至 0.7.0 后，当前工作区可直接消除 **~3,500+ 行**重复或变通代码：

- **可整文件删除（8 个文件，~2,850+ 行）**：
  - 4 份通用音频驱动：`e:/GeminiProjects/fcgames/src/app/web-audio-driver.ts`、`e:/GeminiProjects/fcgames/apps/pgame-smb/src/app/web-audio-driver.ts`、`e:/GeminiProjects/fcgames/apps/game-kof97/src/app/web-audio-driver.ts`、`e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/app/web-audio-driver.ts`
  - 3 份后端探测与 Blit 适配器：`e:/GeminiProjects/fcgames/apps/pgame-smb/src/pages/play/render-backend.ts`、`e:/GeminiProjects/fcgames/apps/game-kof97/src/pages/play/render-backend.ts`、`e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/pages/play/render-backend.ts`
  - 全局音乐倍速旁路：`e:/GeminiProjects/fcgames/apps/pgame-smb/src/games/smb/music-rate.ts`
- **提取少量业务后可删除（3 个文件）**：
  - `e:/GeminiProjects/fcgames/apps/pgame-smb/src/pages/play/smb/smb-draw-list.ts`（仅保留 `subtractRect` 遮挡几何工具，删影子 ECS）
  - `e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/pages/play/zhenxieren/zhenxieren-renderer.ts`（清屏色与统计配置迁入 Scene/Page）
  - `e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/pages/play/zhenxieren/zhenxieren-overlay-canvas.ts`（将纯业务特效/小地图绘制拆入 `RenderList2D` 辅助模块后，删除第 2 块 DOM Canvas 与坐标/雾层管理）
- **大幅瘦身的文件**：
  - 4 份 `app-config.ts`（删除 90 行 `decodeImageBlob`/`fetch` 传输样板）
  - 3 份 `*-page.html` / `*-page.ts`（删除 `canvasBackends`/`canvasMountKeys` 伪数组重挂、SMB `heldKeys`、KOF/镇邪人手动设备恢复）
  - `e:/GeminiProjects/fcgames/apps/pgame-smb/src/pages/play/smb/smb-renderer.ts` & `e:/GeminiProjects/fcgames/apps/pgame-smb/src/pages/play/smb/smb-render-art.ts`（删除 WebGPU/WebGL2 点采样猴子补丁与 `toDataURL` 重解码）
  - `e:/GeminiProjects/fcgames/apps/game-kof97/src/pages/play/kof/kof-gamepad.ts` / `e:/GeminiProjects/fcgames/apps/game-kof97/src/pages/play/kof/kof-asset-loader.ts` / `e:/GeminiProjects/fcgames/apps/game-kof97/src/games/kof/kof-audio.ts`（保留格斗业务规则如 `-0.56` 防误跳、角色包解析与音效清单，删底层队列/槽位/AudioContext 基础设施）
  - `e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/games/zhenxieren/zhenxieren-scene.ts` & `e:/GeminiProjects/fcgames/apps/pgame-zhenxieren/src/games/zhenxieren/ecs/components.ts`（删除 `ownedEntities`、`safeDestroyWithChildren` 全表扫描与自写碰撞替代系统）

---

## 6. 实施排期与 0.7.0 发布门禁（8~10 周 / 27~34 人周）

| 里程碑 | 周期 | 负责包 / 工作内容 | 核心验收产物 |
|---|---|---|---|
| **API Freeze** | W1 | 冻结核心 8 包接口声明、移除 `net`/`net-server` 包及 `tooling` 对应 preset（ADR-13）、建立 0.6 基线与故障注入探针、落地 `ecs` 所有权与 `withBulkQuery` | 接口声明 + 无网包构建通过 + E7 契约通过 |
| **Alpha 1** | W2 | `core` 双阶段事务守卫 + `SceneModule` + `core/audio`；`assets` 下沉 `AssetScheduler`；`Texture2D` 基础 | E9 / H1 / H2 / H9 通过 |
| **Alpha 2** | W3~W4 | `RenderList2D` + 三端缓存治理；`browser`（WebAudio/Transport/Abort）；`input` `GamepadManager`；`Transform` 增量缓存；`tooling` Workspace v3 | E1 / E2 / E3 / H4 / H8 / H12 通过 |
| **Alpha 3** | W5~W6 | `Frame2D` / `RenderTarget2D` + 6 种标准效果；两级 `SpatialIndex2D` + OBB SAT；`AudioBank`（Locked 延迟解码） | E4 / E5 / H5 / H6 / H7 / H10 通过 |
| **Feature Complete** | W7 | `GameCanvas` 三层作用域与自动设备恢复、`Scene.render`、`Tilemap` Chunk、`BitmapText` 原生绘制、`Tween` 异常隔离、`rebind()` | E6 / E8 / H3 / H11 通过 |
| **Beta** | W8~W9 | `fcgames` 大厅、SMB、KOF97、镇邪人全量迁移并清理冗余文件、迁移对应回归测试 | 四应用功能回归与视觉一致 |
| **RC / Release** | W10 | 真实 WebGPU/WebGL2/Canvas2D 视觉金图、2,000 实体压测、100 次连续重启与后端切换压测、生成 `vendor/jingchuanchu-0.7.0/` | 10 项发布门禁全绿 |

### 10 项硬性发布验收门禁
1. `E1~E9` 与 `H1~H12` 全部存在**正向自动化回归测试**（镇邪人保留 0.6 基线探针并新增 0.7 正向断言）。
2. 三款游戏完全移除 `render-backend.ts`，四个应用完全移除通用 `web-audio-driver.ts` 与 `app-config.ts` 手写传输层。
3. SMB 零 GPU 猴子补丁、零 `toDataURL` 重解码、零影子 ECS、零 `music-rate.ts` 全局总线；像素风三端锐利一致。
4. KOF97 主体进入 `RenderList2D`，音频预解码同步起音，保留 480×270 舞台与原版帧数/判定/回滚全量测试通过。
5. 镇邪人仅保留**一个可见 `<canvas>`**，动态迷雾/光照/法阵/HUD 共用 `Frame2D` 调度。
6. 运行时 `device_lost` / `switchRenderer` 切换后端**不重启 Scene、不丢状态**，逻辑 `Texture2D`/`RenderTarget2D` 自动重建。
7. 性能校准达标：400 实体 `detectCollisions` P50 `<= 0.30ms`、`queryCircle` P50 `<= 0.03ms`、`moveAndSlide × 30` P50 `<= 1.5ms`、消除 64→65 突变；稳态 WebGPU BindGroup 创建趋近于 `0`；常驻音效触发 1,000 次仅解码 1 次。
8. 同 Engine 连续重启 100 次、后端切换 100 次，实体/系统/监听器/GPU 纹理/租约计数回到基线无泄漏。
9. `jingchuanchu check --workspace` 通过，单应用运行时零引擎 Token 身份分裂。
10. 根工程及 `pgame-smb`、`game-kof97`、`pgame-zhenxieren` 四个应用分别独立通过 `npm run build` 与 `npm test`。
