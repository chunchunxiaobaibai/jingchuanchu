# 镜川初网页 2D 引擎完善度审查

审查日期 2026-12-20 · 源码版本 0.6.0 · 基线 `0407e15` 加当前工作区 · Windows / Node.js v24.9.0

**可以用现有模板开发轻量网页 2D 游戏。建议先修复下列 5 项 P1，再把平台动作、右键操作和自动选择图形后端作为可靠的通用能力交付。** 默认开发流程有源码、模板和 Node 回归支撑。当前风险集中在暂停恢复、设备失败、输入取消和物理解算。真实设备表现仍待验收。

依据 [SPEC.md](../SPEC.md)、[实施计划](plan.md)、[任务状态](todo.md) 和模块规格。审查覆盖现有源码，也包含未提交的 Batch 3 六个子入口、包清单及测试。下文以 **本地** 标记依赖这批增量的发现。行号对应审查时工作区，路径从仓库根目录起算。未修改引擎、示例、测试和原任务状态。

## 交付判断

| 范围 | 现有证据 | 当前边界 |
| --- | --- | --- |
| 应用、模板与参考游戏 | 项目结构、组件绑定、类型检查通过。参考场景有移动、收集、暂停、重开、主题和存档相关用例 | 参考页面集成用例失败，定位到等待条件。完整游玩和真实音频待验收 |
| 固定步、场景与 ECS | 已有系统排序、作用域、场景准备与提交、批量查询。宿主切换及取消有定向验证 | 帧内暂停、迭代保护和安装回滚存在缺口 |
| 渲染 | 默认 Canvas 2D，可选 WebGL 2 和 WebGPU。已实现相机、图集、批处理和纹理回收 | 探测拒绝时不能降级，默认后端忽略染色。未验证真实 GPU 像素、设备丢失恢复或速度 |
| 碰撞、动画与地图 | 已有碰撞检测与空间查询。本地新增动画、碰撞解算、射线、瓦片地图、位图文字 | 可以验证基本路径。薄墙、包含关系、父子变换和缓存仍能给出错误结果 |
| 输入、资源与时钟 | 键盘、指针、虚拟动作、加载取消与游戏时钟均有实现。本地增加独立多点触控和手柄读取 | 右键取消会卡住。手柄对接动作系统的 GP01–GP03 尚未完成 |
| 文档与发布 | 包清单已有新增入口，模板检查通过 | 手册与公开入口不一致。本次未重新打包或验证独立安装，工作区能力不能据此推定已发布 |

## 修复清单

共 **19 项**，其中 P1 有 5 项，P2 有 10 项，P3 有 4 项。P1 优先处理常见操作下的玩法或启动错误，P2 覆盖局部正确性、集成和交付问题，P3 为边界条件或契约澄清。清单包含规格缺口、示例风险和测试问题，不能将总数当作运行时缺陷数。每项最后一句给出验收条件。

### P1 · 优先修复

- [x] **R01　帧内暂停后，恢复首帧补跑暂停期间的时间**　定位于 [browser/index.ts L32–55](../packages/browser/index.ts#L32) 和 [计时规格](../docs/specs/game-feedback.html#L142)。

  Node 注入帧驱动，设置 `tickRate=10, maxSteps=5`。依次触发 0、100 ms 两帧，在第一个固定步中调 `engine.pause()`，然后恢复并触发 10100 ms 帧。累计固定步从 1 变成 6，渲染收到的 `delta` 为 10 秒。对照组在 100 ms 帧返回后暂停，恢复时累计仍为 1，渲染增量为 0。

  `suspend()` 清空了时间戳，外层 `update()` 在 `advance()` 返回后又写回旧时间。可在推进前记录本帧时间，保证帧内暂停或停止能清空它。验收时两种暂停路径恢复首帧都应为零增量，下一帧正常推进。

- [x] **R02　WebGPU 请求被拒绝时，首选后端工厂直接失败**　定位于 [webgpu.ts L118–122](../packages/renderer-2d/webgpu.ts#L118) 和 [L695–727](../packages/renderer-2d/webgpu.ts#L695)。

  Node 分别注入返回 rejected Promise 的 `requestAdapter()` 和 `requestDevice()`，令 `canUseWebGL2` 返回 true 并计数。两次工厂均抛错，WebGL 2 探测次数均为 0。现有降级分支仅处理探测结果为空的路径。依赖该工厂的示例会进入启动失败处理。

  建议在工厂边界区分可恢复的设备不可用、主动取消和参数错误，保留诊断信息。验收时两种设备请求拒绝均能按可用性选到 WebGL 2 或 Canvas 2D，并保持取消和资源释放语义。

- [x] **R03　本地 · 实体可穿过实心薄墙，碰撞方向也可能颠倒**　定位于 [physics-2d.ts L464–525](../packages/renderer-2d/physics-2d.ts#L464)。

  Node 在原点放 4×4 角色，在 (8, 0) 放 2×20 实心墙，每次从初始状态调用 `moveAndSlide`，只沿 X 轴移动。位移 6 时停在 x=4。位移 9 时停在 x=10 并报告左墙。位移 12 时到达 x=12，未报告任何碰撞。普通实心障碍只检查终点重叠，增加解算迭代次数无法发现已跨过的墙。

  建议按运动方向求首次接触位置，保留切向滑动。验收时上述三种位移均在 x=4 命中右墙，并覆盖反向运动和向下越过薄地板。

- [x] **R04　本地 · 子实体移动时混用局部坐标与世界坐标**　定位于 [physics-2d.ts L427–462](../packages/renderer-2d/physics-2d.ts#L427) 和 [features.ts L86–92](../packages/renderer-2d/features.ts#L86)。

  Node 将父节点设为 `scaleX=2`，子角色位于原点，局部尺寸 2×4，墙与 R03 相同。调用 `moveAndSlide(world, child, 3, 0)` 返回无接触，重新计算的世界包围盒却为 x=6 到 10，仍与墙重叠。当前实现对局部位置和世界包围盒加了同一位移，世界 MTV 也直接写入局部位置。

  明确位移和返回坐标所属空间，按父变换转换位移与修正量，或明确拒绝不支持的层级。验收时以重新计算的世界包围盒核对结果，并覆盖缩放、旋转与不可逆变换。

- [x] **R05　右键取消后动作持续按下，其他区域的抬键可改写瞄准点**　定位于 [browser-actions.ts L244–266](../packages/app/runtime/browser-actions.ts#L244) 和 [input/index.ts L95–121](../packages/input/index.ts#L95)。

  Node + happy-dom 绑定 `aim.pointer='secondary'`，同一指针依次发送右键按下和 `pointercancel`。再次读取仍为 `down=true`。清空后只向画布外的 body 发送右键抬起，原本为空的点被写为 `{x:100,y:20,inside:false}`。主键适配器只接收 button 0，右键分支未记录按下来源，也没有对应的取消处理。

  记录右键的指针 ID 与所属画布，处理取消、捕获丢失和退出，过滤无关抬键。验收时取消后右键来源归零，其他来源保持原有语义，其他画布的操作不会改写当前坐标。

### P2 · 正确性、接入和交付

- [x] **R06　本地 · 矩形完全包含时最小分离向量不足**　[physics-2d.ts L158–185](../packages/renderer-2d/physics-2d.ts#L158)

  Node 先创建位于 (4, 4) 的 2×2 小矩形，再创建原点的 10×10 大矩形。得到 MTV=(0, 2)，应用后仍有 1 对穿透。交集长度为 2，实际移到任一最近外边需 6。建议比较四个有方向的退出距离。验收时一次应用 MTV 后穿透数为 0，并检查交换创建顺序的情况。

- [x] **R07　本地 · 父节点移动后子节点仍读取旧矩阵**　[physics-2d.ts L432–439](../packages/renderer-2d/physics-2d.ts#L432) 与 [L528–531](../packages/renderer-2d/physics-2d.ts#L528)

  Node 给父子节点各加 2×2 碰撞器，父 x=0，子局部 x=10。向 `moveAndSlide` 传入空的 `TransformFrameCache`，父向右移动 3。复用该缓存读取子节点得到世界 x=10，新建解析器得到 13。收集障碍时写入了子矩阵，移动后只更新父条目。建议使受影响的子树失效或清空本轮缓存。验收时同帧缓存查询与无缓存查询一致。

- [x] **R08　嵌套批量查询提前解除只读保护**　[ecs/index.ts L78–92](../packages/ecs/index.ts#L78)、[L126–165](../packages/ecs/index.ts#L126)

  Node 在同一 World 对外层、内层迭代器分别调 `next()`，随后只关闭内层。此时 `world.remove` 成功，外层缓冲中仍包含该实体。单一活动指针被内层覆盖，任意 `return()` 都会清空它。另需明确 `destroy` 在只读期间的约束。建议跟踪实际活动的迭代器，或显式拒绝嵌套。验收时最后一个活动迭代器退出前不能改写组件，重复关闭和异常退出不会误解锁。

- [x] **R09　默认 Canvas 2D 忽略精灵与位图文字染色**　[Canvas2D L125–146](../packages/renderer-2d/index.ts#L125)、[WebGL 2 L309–323](../packages/renderer-2d/webgl2.ts#L309)、[WebGPU L516–530](../packages/renderer-2d/webgpu.ts#L516)

  用 Node 记录模拟 2D 上下文调用。同一精灵把 `tint` 从 `#ff0000` 改为 `#0000ff00`，两次调用及参数完全相同，`globalAlpha` 均为 1。两个 GPU 路径会使用颜色和透明度。位图文字沿用精灵路径，也受影响。建议补齐默认后端的乘色和透明度处理。验收需覆盖透明染色、图集裁切和相邻未染色精灵，真实像素对照留给 GL-H01 / GPU-H01。

- [x] **R10　本地 · 独立手柄读取器与计划中的动作系统仍有差距**　[输入规格 L196–224](../docs/specs/viewport-input.html#L196)、[gamepad.ts L158–245](../packages/input/gamepad.ts#L158)、[设备选择 L268–304](../packages/input/gamepad.ts#L268)、[动作定义](../packages/app/runtime/input-actions.ts#L4)、[宿主接线](../packages/app/runtime/canvas-runtime.ts#L126)

  Node 注入 `getGamepads` 抛出 `SecurityError`，`poll()` 直接抛出。仅存在非标准设备时仍报告已连接。标准设备轴输入 (0.18, 0) 得到约 0.0353，恢复时按住的 A 键仍为 `down=true`。独立接口按径向死区 0.15 和抑制首帧边沿设计，现有测试也明确保留了按住状态。规划中的动作层要求每轴死区 0.2、仅标准设备、恢复先回中性。

  B3-06 可以作为独立接口保留。GP01–GP03 在 [todo](todo.md#L201) 仍未勾选。建议在动作适配层落实设备拒绝时的中性输出、绑定校验、焦点门控和来源合并。验收时键盘与手柄可驱动同一动作，拔掉手柄不会释放键盘仍按住的动作，恢复时先回中性再接受输入。

- [x] **R11　模块安装失败后引擎可能自行恢复运行**　[core/index.ts L253–300](../packages/core/index.ts#L253)、[L302–324](../packages/core/index.ts#L302)

  Node 启动后暂停引擎，安装一个在 `setup` 内调用 `engine.resume()` 后抛错的模块。安装失败，`hasModule` 为 false，状态却变为 running。`start` 有安装期保护，`resume` 缺失。验收时安装中不能启动帧循环，失败后保持暂停，已分配资源仍按逆序释放。

- [x] **R12　示例并发重开可能遗留帧循环和窗口监听**　[示例启动 L124–167](../examples/pvz/src/main.ts#L124)、[清理与入口 L208–257](../examples/pvz/src/main.ts#L208)

  **静态发现，仅涉及示例。** 首次加载未完成时再次选关或重开，两次调用都可能在等待资源前读到空清理函数。各自完成后都会创建游戏并注册监听，后完成者覆盖唯一的 `cleanupSession`。另一路资源加载失败时也可能遗留已取得的设备工厂。

  建议为启动分配递增序号，每次保留请求的关卡号，过期或失败时只释放本次拥有的资源。可用可控 Promise 令两次启动倒序完成，验收只有最近请求可更新界面，且仅保留一套帧驱动和按键监听。尚未实机复现。

- [x] **R13　固定步和本地动画在极短周期下可能不退出**　[core/index.ts L172–176](../packages/core/index.ts#L172)、[L337–358](../packages/core/index.ts#L337)、[animation.ts L164–199](../packages/renderer-2d/animation.ts#L164)

  两处都使用固定的 `1e-10` 秒容差，剩余时间为零时仍可能满足推进条件。Node 受控验证中，`tickRate=1e10, maxSteps=1` 调用 `advance(0)`，直到第 5 步由探针主动停止。单帧循环动画设置帧长和 dt 均为 `1e-10` 秒，累计时间已归零仍回调 5 次，由探针暂停。两例均有保护，避免运行无界循环。

  这是极端配置问题。建议限制容差小于当前周期，检查缩放后时间有限且每次可取得进展，固定步另设显式步数上限。验收时零增量不推进，单帧时长只推进一次，非法配置可定位地失败。

- [x] **R14　当前手册检查失败，存在换行及 API 内容差异**　[检查器](../scripts/docs/check.mjs#L94)、[生成器](../scripts/docs/site.mjs#L153)、[渲染包入口](../packages/renderer-2d/package.json#L49)、[输入包入口](../packages/input/package.json#L25)

  `npm run docs:check` 首次失败在 `guide/build-from-source.html`。用仓库生成器在内存逐页比较 50 个页面，46 个仅换行不同。统一换行后，`api/app.html`、`api/input.html`、`api/renderer-2d.html`、`api/index.html` 仍有差异。按检查器的标题与 URL 规则，搜索索引缺 93 条导出记录，其中 WebGPU 子入口占 28 条。记录数包含不同入口的同名导出。

  建议统一工作树和生成器的换行策略，再运行 `npm run docs:build` 与 `npm run docs:check`。验收时新检出的工作树也应能直接检查通过，并能检索新增入口。本次未重写手册。

- [x] **R15　参考游戏集成测试把两次事件循环让步当作路由准备完成**　[reference-play.test.ts L154–166](../tests/reference-play.test.ts#L154)、[L218–227](../tests/reference-play.test.ts#L218)、[router.ts L206–243](../packages/app/runtime/router/router.ts#L206)

  定向测试及单文件复跑均在第 222 行得到 `restoring=false`。路由先异步加载页面、准备输入并创建候选视图，之后才进入历史恢复。内存诊断副本中，两次 `settle()` 后仍为 false，改为等待 `restore` 入口信号或导航提前结束，首先收到入口信号，后续原断言全部通过。

  建议在历史驱动桩里暴露明确的开始信号，保留现有释放闸门和提交前零帧断言，导航提前失败时给出错误。验收以原文件修复后单跑和组合运行均通过为准。该失败不能证明实际游戏无法进入关卡。

### P3 · 边界条件与契约

- [x] **R16　本地 · 射线忽略了另一个 World 中同编号的实体**　[physics-2d.ts L70–72](../packages/renderer-2d/physics-2d.ts#L70)、[L716–717](../packages/renderer-2d/physics-2d.ts#L716)

  Node 创建两个 World 各自的首个实体。对第一个世界中 (5, 0) 的 4×4 矩形从 (0, 2) 向右投射长度 10 的射线，命中 1 次。把第二个世界的实体传入 `ignore` 后命中变为 0。比较时漏掉了 `worldId`。验收时跨世界句柄不能误滤本世界实体，同世界忽略仍有效。

- [x] **R17　本地 · 瓦片扫掠会遍历地图外的格子，任务表的常数复杂度描述不成立**　[tilemap.ts L158–248](../packages/renderer-2d/tilemap.ts#L158)、[B3-03](todo.md#L279)

  Node 对 1×1 空图、16×16 瓦片和原点 4×4 角色统计 `isSolidTile` 调用。水平位移 16 和 16000 分别调用 2 和 1001 次。单格内还可能遍历多层。该计数只说明访问次数随路径变化，未测量帧耗时。建议先将遍历范围裁到地图内，校验位置和位移有限，区分网格索引与整段扫掠。验收时超出同一地图边界的额外位移不再增加格子访问次数。

- [x] **R18　本地 · 复用同一实体池跨 World 时，旧世界的实体失去管理**　[bitmap-text.ts L192–196](../packages/renderer-2d/bitmap-text.ts#L192)、[tilemap.ts L308–312](../packages/renderer-2d/tilemap.ts#L308)

  Node 用同一池先后在两个存活的世界绘制，再依次释放第二和第一个世界。首次绘制的两个字形或一个瓦片仍留在旧世界。原因是新世界的 `isAlive` 为 false 时直接覆盖池内句柄。建议限定每个池绑定单一 World 并在误用时提示，或分别管理各世界的句柄。验收时跨世界使用不会悄悄丢失清理能力。

- [x] **R19　共享资源排队后，高优先级请求不会提升已有任务**　[asset-loader.ts L111–133](../packages/app/runtime/asset-loader.ts#L111)、[L168–185](../packages/app/runtime/asset-loader.ts#L168)

  Node 设并发为 1，先阻塞 `/hold`，依次请求低优先级 `/wanted`、普通 `/normal`、高优先级同一 `/wanted`，共用相同解析器。解除阻塞后的启动顺序是 `/normal`、`/wanted`。资源去重生效，队列保留首次请求的优先级。当前未明确共享任务的优先级规则。若前台请求应优先于预加载，建议提升未开始的任务，同时保证只加载一次。若保留首次优先级，应在手册写明并验证该顺序。

## 验证记录与后续顺序

| 本次检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run check:templates` | 结构、组件资源、绑定和模板类型检查通过 |
| 第一组 Node 定向检查，21 个测试文件 | 1 项失败，见 R15。单独复跑 `reference-play` 仍失败 |
| 第二组 Node 定向检查，5 个测试文件 | 18 项通过 |
| `npm run docs:check` | 失败，见 R14。额外在内存中对照生成结果 |
| 只读诊断 | 使用注入帧驱动、模拟设备、happy-dom、绘图调用记录和受控计数验证边界。未将临时探针写入测试目录 |

复跑上述两组测试可在仓库根目录使用 PowerShell。修复单项时只需选对应文件。

```powershell
$first = 'architecture ecs-bulk-query core scenes physics-2d tilemap-and-text sprite-animation input-multitouch-gamepad webgpu webgl2 engine-batch1-upgrades engine-batch2-features collision canvas-runtime save-data asset-loading input-actions reference-play reference-progress game-feedback browser-actions'
$second = 'browser modules canvas-host-controller asset-cancellation reference-scene'
foreach ($group in @($first, $second)) {
  $files = $group.Split(' ') | ForEach-Object { "tests/$_.test.ts" }
  node --import tsx --conditions=source --test --test-reporter=spec @files
}
```

建议先用 R01、R05 的驱动和事件序列固定暂停、输入行为，再修 R02 的降级。处理 R03、R04 时一起覆盖 R06、R07 的几何和缓存用例。R15 可独立修复，让后续参考游戏检查给出稳定结果。公开入口确定后再同步 R14 的手册。

**仍待验收**　[H01–H04](todo.md#L161) 覆盖完整游玩、焦点与历史、音频与主题、目标设备性能。[GP-H01 / GL-H01](todo.md#L215) 和 [GPU-H01 / GPU-H02](todo.md#L238) 覆盖实体手柄、画面对照和同设备测量。既有 DX01–DX03 见 [历史记录](todo.md#L89)，本次未重新判定。未启动浏览器、Playwright 或真机，未做全量回归、独立包和分发复验。未逐项审计可选认证、网络服务端及编译器实现。本报告不据此给出完成百分比或性能排名。
