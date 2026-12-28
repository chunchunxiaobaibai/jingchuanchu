# 实施任务

依据 [SPEC](../SPEC.md) 与 [plan](plan.md)。勾选只表示已满足本行验收和定向验证，不表示已发布或真实浏览器验收完成。表中测试文件由对应任务创建后再运行。

## 实施与交付状态

- 本次交付：用户授权上传 GitHub 与 0.5.0-rc.1 预发布；T01—T44 自动实现及两项验收缺陷修复已完成。
- H01—H04 浏览器/设备/性能验收仍未执行，预发布说明保留该边界；本次不自动启动浏览器，不发布 npm，不移动旧标签或替换旧附件。
- 发布验证：349 项 Node 用例完成验证（1 项宿主缺 npm 的用例换匹配 Node 后定向重跑通过），类型/模板、10 包构建、CSS/Less/legacy 实际 tgz 消费、独立基础包与 Node 分发/API 名称检查通过；详情见 [验证记录](../docs/engineering/validation.html)。
- DX01—DX03 的类型/引用输入限制仍保留；当前模板使用明确写法，不宣称已消除。
- 以下 T 项的“下一节点/未提交/不发布”等描述为当时实施检查点，不覆盖后来用户对本次发布的明确授权。

## 最近检查点

- 2026-10-28 发布任务：用户明确授权上传 GitHub 与 Release；统一版本为 0.5.0-rc.1，保留 v0.4.0 标签/附件，采用预发布以明确 H01—H04 未验收。版本构建、独立 tgz 消费和 Node 分发验证通过；tar.gz/ZIP 与 SHA-256 随预发布交付，不发布 npm。

- 2026-10-27 使用文档补齐：README/快速入门/构建与分发改以当前 application 为默认，保留历史根入口与旧 profile 导向；新增组件/页面、2D 场景、资源/服务教程及应用 API 索引，更新 app/tooling/input/renderer 包说明和排障。教程抽取的 11 个完整 TS 模块、3 个组件/页面模板及项目依赖边界静态检查通过；60 个 application 运行时导出均有索引，67 份 Markdown 的 205 个本地文件链接通过（分发 README 按套件根解析）。只做文档静态检查，未启动浏览器/服务、未打包或发布；报告在 dist/audit/docs-check。

- 2026-10-27 验收准备审查及修复：见 [验收清单与问题证据](acceptance.md)。A01 已改为弱反向订阅，原复现中 20 个保留对象全部可回收，活动 effect 跨 GC 后仍响应；A02 已在选项更新后同步 select，覆盖单选/多选与异步选项且不触发伪输入事件。新增两项直接回归，响应式/表单 25/25、相关集成 29/29 与根类型检查通过。当前仅修复源码，套件需重建；H01—H04 保持未执行。

- T15 完成：页面/组件/路由经公开 defineApplication/mount/bootstrap 装配；同步 DOM/URL 提交可回滚，嵌套布局/输入/route 快照保留，出口 owner 持有页面。RouterOutlet/RouteLink 显式注册，默认 slot 用 `<template slot="default">`。保留旧根入口，当前新模板还未切换（T37 之后）。
- T16 完成：loader 成功缓存与进行中去重、显式/intent/有限 idle 策略；自动目标受保护链跳过，不执行策略/prepare/页面。真实 Vite 三文件 fixture 产出 2 个 JS chunk，动态页不在入口静态闭包中，Node 验证按需求值；使用 source/外部化引擎，不代表 T36/T44 独立包/默认项目构建。
- T17 完成：资源描述、同步 JSON decoder/深只读数据、实际图片尺寸与图集边界、AssetCache 共享并发池（默认 4）、kind/URL/decoder/帧表解析键及固定条目进度。可选失败明确计数，必需失败拒绝；同步进度回调错误和异步释放错误有来源。app 对 assets 的依赖及锁文件已补齐。
- T18 完成：应用 assets.transport 同步工厂、并发配置、独立资源管理器；context.assets 绑定组件/页面 owner，app.assets 绑定应用 owner。lease.get/release 类型化，owner/显式 signal 退出立即取消等待并释放本次引用，排队项不启动、晚到 raw 回收一次、释放后读取报错。同 owner/同 group 失败重试先为新批次 retain，再释放旧失败批次，成功项不重新传输；独立成功 lease 互不替换。未配置 assets 不创建隐式全局适配器。
- T19 本轮子步骤：defineTheme/extendTheme 已公开，token string/number 类别保留但不锁死默认字面量，资源键窄化；定义拷贝冻结，图集→单图整体替换不带旧 frame，多级派生继承上层选择，defaultAssets 保留最初默认表。运行时无效键/类别/frame 带 ThemeError 来源，类型 fixture 对未知键与缺帧拒绝。
- T19 本轮接线：应用接入有效 theme 定义，挂载前安装根 --jcc-* 变量并按变量恢复原值/priority，保留无关样式变化，不写 documentElement。context.useTheme(defaultTheme)/app.useTheme(defaultTheme) 校验同一默认主题族，返回只读 tokens 与精确资源键 resolve；已选择派生主题的数据由实际 owner 解析，退出后不能再解析。setup 暴露绑定 resolve 后 HTML 也能诊断无效键。
- T19 自动项完成：theme.load(key,{signal}) 复用同 owner assets，返回 kind/asset/image、图集 frame、fallback/diagnostic/release。DOM 语义 URL 与 Canvas source/frame 来自同一映射；图集→单图不保留 frame，实际图集越界参与加载失败回退。覆盖失败仅尝试一次最初默认资源，成功保留诊断并向已配置 onError 报告；两个来源都失败返回聚合 ThemeError，不循环。取消/退出不回退，晚到图像回收一次；资源 getter 释放后报错。未配置 transport 仍可解析 URL，但不能取得资源 lease；无上传/运行时换肤入口。
- T20 本轮子步骤：内部 createViewport 使用必须注入的 measure/observe/apply 驱动，计算居中 contain CSS 矩形与受限 DPR/逻辑缓冲参数，只在布局实际变化时 apply。point 前刷新几何，复用 driver.toPoint 或夹取逻辑坐标；留边/右下边界不算 inside，零尺寸安全暂停。scope/手动退出幂等，构造失败释放驱动/Canvas 占用，布局快照只读。
- T20 自动项完成：createViewport 已公开，默认驱动按专用容器客户区定位 Canvas、观察容器 ResizeObserver、window resize 与重新挂接的 DPR matchMedia。测量/点映射复用宿主几何和实际 Canvas2D.resize/toPoint，CSS 变化不写缓冲，DPR 变化才更新；退出清理观察器、恢复自有样式与原 priority，不覆盖无关样式。可选 bounds 支持实际 Canvas 客户矩形；Canvas2D 新可选第四参数只传显式 DPR，原三参数/resize 行为已回归。app 与锁文件已补 renderer-2d 依赖。
- T21 自动项完成：defineActions/createActions 已公开。键盘、主指针及带 source 虚拟值进入同一固定步采样；按钮多来源合并，快速点按边沿只消费一次，暂停/取消不合成释放命令。键盘仅接收宿主内非交互焦点，保留表单、按钮/链接、快捷键；过滤组合输入与 keyCode 229，清理后 OS repeat 不恢复旧持有。指针在有效区域内检查后才捕获，主动聚焦 Canvas，拖动可到外部；input.bindPointer 新增可选 accept，旧调用行为经回归。
- T21 生命周期：clear/暂停/失焦/隐藏/编辑控件/IME/主指针取消清空持有及捕获，scope/手动退出幂等；Canvas 单控制器所有权、已关闭 scope 拒绝、手动退出后可重新接管。临时 tabindex/touch-action 按自有值恢复，保留外部改动及原 priority。公开 read/setVirtual 退出后报 ActionError，不内部启动循环；虚拟按键由 HUD 调用 setVirtual，允许按钮焦点。
- T22 自动项完成：createGameClock({scope,source?}) 已公开；after/every 返回只读 status/cancel 句柄。advance(delta) 由固定步显式推进，setActive 暂停后不消耗时间；周期每步最多回调一次，跳过多余触发并保留相位。注册顺序快照、新注册下一步计时、遍历取消/退出、正有限周期与非负有限 delta、重入拒绝和幂等清理已验证。错误任务移除并抛 GameClockError，保留 source/operation/taskId/cause，由真实 Engine SystemError 路径停止驱动。仅支持同步回调，返回 Promise 会拒绝并消费其异步拒绝，避免无归属错误。
- T23 自动项完成：clock.tween 已公开，支持 linear/ease-in/ease-out/ease-in-out 数字与同键非空数字对象；端点拷贝、更新值冻结、数值字面量扩大但键保持精确。第一次输出在下个固定步，最终精确 to 一次后完成；更新内取消/退出抑制完成回调。clock 在任何回调前同时捕获计时与缓动集合，计时→缓动顺序稳定，互相创建也延迟到下一步。暂停/恢复沿用 clock，不创建新循环；失败移除任务，TweenError 保留 source/operation/taskId/cause 并经 Engine SystemError 停止。更新/完成均仅同步，Promise 返回拒绝并消费异步拒绝。
- T24 本轮子步骤：defineGameScene({id,actions?,prepare?,setup,onPause?,onResume?}) 已公开，props 快照拷贝冻结、prepared 与动作键推断保留。内部 adaptGameScene 每次重开创建新 Scene，复用原 SceneManager 准备/调度验证/提交/取消/作用域回收；失败保留旧场景、晚到结果不能 setup。context 仅扩展 world/clock/动作/显式 assets/useStore/useTheme，无页面元素。场景所属 `$game-clock` 每固定步先读一次动作再推进 clock，玩法固定系统显式依赖它；暂停/恢复钩子只同步，退出回收 clock，旧 defineScene 未改。
- T24 本轮宿主子步骤：内部 createCanvasHostController 接管独立 Engine/SceneManager，并复用 runBrowser 的帧调度；首次提交前无帧，提交后单帧队列，重开保留已提交 props 快照。手动暂停、页面停用、隐藏和外部 Engine 暂停分别保存；控制器独占可见性策略，重新可见不覆盖其他暂停，外部 stop/帧失败不因可见通知重启。切换失败保留旧 restart 目标，快切/退出取消旧准备；无效参数不破坏既有 pending，提交后旧清理失败仍识别新场景。退出先停输入接口/帧再清理 Engine，外部 Engine.dispose 也立即清掉帧/监听；两个宿主互不影响。
- T24 本轮服务子步骤：内部 createGameSceneAccess 为每次 setup 建立场景所属手动 ComponentOwner，继承应用/页面 Store 与主题 Provider，资产 lease 属于场景。scene Scope/父取消都清理 owner，离场注销父取消监听，不向父 Scope 累积重开闭包；应用 Store 不随场景销毁。真实 AssetService/ThemeService 验证页面 lease 保留、场景资源回收、取消后晚到图片仅回收一次。适配 context.assets 改为延迟 getter，未配置 Provider 的纯逻辑场景可 setup；离场后访问被拒绝。
- T24 本轮 Canvas 子步骤：内部 createCanvasRuntime 组合 Canvas2D/createViewport/createActions、scene access 与帧宿主。默认视口驱动内部可借用同一 Renderer，Node 验证 context/Renderer 仅创建一次；默认使用 Canvas 文档 window 的帧/可见性接口。SceneManager 提交后 onCommit 才替换真实动作绑定，失败保留旧绑定/捕获，成功回收旧输入并支持不同动作表；每固定步采样与 render clear/drawWorld 已接通。父 owner/scope/外部 Engine.dispose 都释放帧/动作/视口/Renderer 并清零缓冲，Canvas 排他、退出可重挂；动作 scope 只保留当前引用，不向父 Scope 累积重开闭包。
- T24 本轮前置修复：组件输入原先一律 snapshot，无法携带含 setup/prepare 函数的 GameSceneDefinition 或宿主 driver。新增显式 input<T>({required:true,mode:'reference'})，内部身份 cell 复用响应式跟踪/回滚但不克隆引用；默认 input/model/signal/computed 保持纯数据。change 字段表冻结、引用值保留身份，setInputs/事务替换/回滚和父模板子组件绑定已验证；对象默认值仍需工厂。reference 不深冻结或追踪内部变化，替换引用才更新，生命周期仍由调用方负责。
- T24 自动项完成：GameCanvas 已从 application 导出，scene/options 显式引用输入、props 数据输入，内嵌 Canvas 模板接已有运行实例。ready/error/statusChanged 与 GameCanvasHandle（只读 status、pause/resume/restart/类型化 switchTo/forScene 虚拟动作）可用；动作控制器仅接受当前已提交定义，页面停用保留手动暂停。实际 mountApplication 模板接 GameCanvas，场景操作共享 Store，退出取消 pending/晚到结果；mountComponent 验证声明式切换/命令式切换/失败保留/重开与清理。options 固定为挂载配置，CSS 缩放走视口；组件 scene/props 异构边界不做跨字段静态关联，handle.switchTo 保留 props 类型。
- T25 本轮子步骤：公开 AudioDriver/AudioVoice/AudioError 及状态/偏好/解锁结果类型，内部 createAudioMixer 合并 unlock、保留真实交互栈内的同步驱动调用，区分 ready/blocked(locked/suspended)/failed/cancelled，允许失败后显式重试。音量偏好深只读，增益 master×分组，静音不覆盖音量；附着 voice 即时/后续应用增益。scope 退出结算忽略取消的 unlock、停止附着 voice，ownsDriver:false 不关闭外部共享驱动；异步关闭错误走实际错误观察路径。这里未启动播放，不能据此报告播放成功。
- T25 本轮解码子步骤：内部 AudioClipCache.load 接真实 AssetContext/AssetGroup/音频键与取消信号，持有 asset lease 并按 ArrayBuffer 身份合并解码。driver 只收到字节副本，不破坏原资产缓存。每次 load 独立 decoded/release，单方取消不终止其他方，最后引用释放两层资源；退出立即结算，忽略取消的晚到结果回收一次，失败后可重新加载/解码。已释放 getter 拒绝读取并清空本句柄数据/记录引用。类型 fixture 拒绝图片键与未知键。
- T25 本轮播放子步骤：内部 AudioService 组合 mixer/AudioClipCache，playMusic/playEffect 返回 played/blocked/failed/cancelled；受阻不加载或排队。music 默认循环，替换失败留旧轨、新轨成功后停旧轨，新音乐请求取消旧待启动请求；effects 默认上限 16，drop-new/drop-oldest 可配，pending 解码/start 也计入上限。自然结束释放 clip/注销混音，不再次 stop；pauseMusic/resumeMusic 保留静音。scope 退出结算等待，晚到 voice stop 一次，未处理 abort 拒绝已加直接检查；播放类型和 AudioKey 已公开，服务仍内部。
- T25 自动项完成：defineApplication.audio 同步 driver 工厂、ownsDriver/maxEffects/effectPolicy 配置已接通，必须配置 assets；非法配置先拒绝，未配置 app.audio=undefined。公开 AudioControls 保留类型化音频键、只读 state/preferences 与 unlock/播放/音乐暂停恢复/分组音量/静音。每 app 一套服务/共享解码/单轨策略，不创建隐式全局 AudioContext；应用取消先 AudioService.dispose，修正为先停 voice，再取消/释放 clip，最后关闭驱动；非法 driver 返回和根组件失败回滚自有资源。T26 owner facade 尚未加入组件/场景。
- T26 本轮 owner 子步骤：共享 AudioService 给每请求附 owner key/取消订阅/真实 owner.assets；完成时注销请求订阅，不向 Scope 累积每次播放的闭包。OwnerAudioContexts WeakMap 缓存每 owner 的 facade，应用 AUDIO_CONTEXT 已安装，context.audio/scene.audio 延迟 getter 接通，app.audio 也归应用 owner。owner Scope/取消停止本方 pending/voice，晚到 voice stop 一次，其他 owner 保留；两个 owner 同资源只加载/解码一次。facade.state 在退出后为 disposed，后续播放 cancelled；音乐暂停/恢复只针对本 owner，全局音量/静音与解码池共享。旧内部无 owner 的 AudioService 调用仍兼容。
- T26 本轮暂停核心：内部 AudioContextProvider.setActive 改 owner 有效态，service 对不活动 owner 取消等待并停止音效，音乐仅 autoPaused；手动 pauseMusic 标记独立，自动恢复不覆盖，暂停时 resumeMusic 也不提前恢复。inactive 的 facade 在 driver ready 时为 suspended，新播放 blocked 且无 I/O。关闭 owner 清理 inactive key，应用仍共享单轨/上限/解码。AudioControls.restorePreferences 全量校验后一次提交偏好并应用增益，坏数据保持原快照、输入复制，不读写存储。
- T26 自动项完成：ComponentOwner 有本地/继承活动态，按需订阅父活动并退出注销；组件 deactivate/activate 接本地活动，manual scene owner 由场景暂停/恢复接独立本地活动。Audio Provider 同时组合 owner 活动与应用 document.visibility，首次隐藏/停用访问也立即 suspended；新有效态不覆盖手动音乐暂停/静音，不补播已取消音效。真实 Node 组件停用、祖先恢复、SceneManager 钩子与可见性事件验证通过；状态只读包装直接追踪数据源，不给每个 owner 额外保留全局 computed 缓存节点。
- T27 自动项完成：defineSave/SaveService/StorageAdapter/惰性 localStorage 包装已公开；select 白名单、同步 parse、只声明旧版本 migrate、业务显式 restore。选中数据复制并校验严格有限 JSON，再写 schemaVersion/data；只有 set 成功返回 saved。load 返回 loaded/empty/corrupt/incompatible/unavailable，迁移后仍走当前 parse，深只读 DTO、不自动调用 restore/改写旧档/删除。SaveError 保留 key/operation/cause/storageKey；默认匿名实际键为 jcc:save:anonymous:encodeURIComponent(key)，测试均注入内存或 Storage mock。
- T28 自动项完成：SaveService.namespace 显式匿名/用户，构造时固定编码前缀，匿名键兼容、用户 A/B 隔离，修改入参不切换既有实例。reset 只删本命名空间指定记录，remove 拒绝返回 unavailable，坏 JSON/envelope/parse 与不兼容版本保留原档、不自动回退/删除/改写内存。真实 StoreTasks.invalidate 用户切换用例确认旧 load 晚到也不能 commit 到新用户业务；恢复仍由调用方显式提交，不伪装 SaveService 自动管理账号。
- T29 本轮恢复子步骤：AuthProvider/AuthIdentity/AuthSession/AuthResult/AuthError 类型已公开，内部 createAuthRestorer 默认 unknown、显式 ensureSession 去重恢复，经同步 decode 取得匿名或只读普通展示身份，失败保持 failed 并允许重试，不当成功/匿名。invalidate/退出递增代次、先清空本地状态再取消旧请求；不响应取消的旧 Promise 不解码/提交，退出等待立即 cancelled。框架状态不保存原始响应，最小 DTO 由业务 decoder 选择。
- T29 本轮清理子步骤：内部 registerCleanup(callback,scope?) 登记同步身份清理，作用域退出注销，失效/退出尝试所有仍有效登记并聚合失败，不因一个错误跳过其他回调。清理期间 ensureSession 不启动新请求。恢复先发布 pending 再调用 Provider，修复同步 invalidate 时旧请求挂住/污染后续恢复；直接回归测试已通过。原有代次、只读 DTO、失败与匿名区分保持。
- T29 本轮登录/登出子步骤：内部会话核心统一执行 restore/login/logout，登录先递增代次和清理，失败不调用 Provider.login，恢复也不能绕过清理失败。登出先本地 anonymous 再请求撤销，等待期间 ensureSession 不恢复旧会话；结果区分 localCleared 与 remoteRevocation confirmed/unconfirmed，远端失败不恢复身份，旧登出响应不会覆盖新登录。登录输入仅交给 Provider，不进入 session；新增 AuthLogoutResult 类型，暂无公开应用 AuthService 实例。
- T29 自动项完成：application 公开 AuthService<L,U>，复用 defineService/provideService/useService 的应用作用域与惰性工厂；无全局会话、无自动恢复请求。公开服务转发已有核心，保留只读 session/代次、清理登记与取消结果。实际 mountApplication 两应用验证隔离、同应用共享、单机/未消费 Provider 零构造零请求；根组件显式登记 userScoped Store.reset，登录/登出只重置本应用；退出注销登记、取消等待，旧结果不复活。规格已补可复制的装配片段与 userScoped 不自动绑定服务的边界。
- T30 本轮判断子步骤：公开 AccessService/AccessPolicy/AccessDecision/AccessError，keys 固定有限权限集合，同步 permissions 从已确认身份选择权限；all 与 any 同时满足，all 空为真、any 空为假，非法策略/未知键在恢复前拒绝。can 不发请求、check 显式等待共享恢复，公共策略不恢复；结果区分匿名、会话失败、取消与权限不足。无权限缓存，身份切换/退出/选择器内同步失效均拒绝旧结果。类型修正使用真实 session reader 返回类型，避免泛型 ReadonlyData 双重映射不兼容；严格类型复验通过。
- T30 本轮守卫子步骤：createRouter 新增通用 guards；defineApplication.router.guards 同步工厂按应用解析服务并提供 scope/signal/own/useService/类型化 resolve，启动失败回收 Router/历史驱动及工厂资源。createAccessGuard 从 matched 每层 meta.access 检查，子 public 不放宽父 required，missing/unknown 拒绝；匿名与 forbidden 可映射业务目标，目标必须可解析、不同于当前目标且整链显式 public/non-redirect。外部地址/缺失目标/受保护跳转拒绝；导航取消仅结束本方等待。全局守卫在离开守卫之后、记录守卫/加载/prepare 前，intent/idle 有全局守卫时保守跳过；未配置 guards 的旧应用保持原预加载行为。
- T30 本轮返回目标子步骤：公开 resolveAccessReturnTarget(value,{resolve,login,fallback})，复用真实路由解析器；只接受已由 query 解码一次的内部路径字符串，保留参数/query/hash，不把数组/对象或编码的开头斜线当路由。外部/畸形/未匹配/登录同路径/redirect 记录回退；login 与 fallback 必须不同且整链显式 public/non-redirect，错误配置抛 AccessError。返回规范 fullPath 后实际导航仍经过原权限守卫，无授权绕过。规格补公开使用片段。
- T30 自动项完成：Router.invalidate 通用同步清理取消当前导航、清空 current/committed 并释放已提交 view，不经过离开守卫否决，不改变 URL/历史驱动/代码缓存；旧准备/模块晚到通过现有事务代次拒绝，后续显式导航仍可用。bindAccessRouter 在根/应用完整 scope 注册 auth 身份清理；current 或 pending 的整条匹配链非全 public 即失效，公共页无受保护 pending 时保留。撤销、切账号/权限更新先退出旧受保护页面，即使新身份最终仍有权限也须显式重新进入。页面 owner 的真实清理/DOM 移除与 load/prepare 取消经 Node 集成验证，无实际 Canvas 画面验收。
- T30 接入边界：需配套 router.guards/createAccessGuard 与根 setup 的 bindAccessRouter；只装守卫不自动驱逐已有页面。401/撤销/权限更新需由业务请求层调用 auth.invalidate，不轮询后端；失效保留应用外壳及原 URL，不在清理过程中自动恢复/登录/跳转，业务完成身份操作后显式 replace 公共或登录页。规格已补完整装配与通用失效协议。
- T31 本轮客户端子步骤：examples/auth-adapter/protocol.ts 定义 LoginInput/展示 User/有限 Permission 与同步白名单 decoder；client.ts 提供按应用创建的同源 createHttpAuthProvider（Cookie same-origin/no-store/redirect:error），session/login/logout/reward 协议。闭包持有 CSRF token，登录输入仅进请求体，session401 仅接受经校验匿名 envelope，503/畸形身份不伪装匿名，logout 非204交给 AuthService 标记撤销未确认。Cancellation→AbortController 订阅保持到响应体消费完成，忽略 abort 的旧响应不写 token。README 记录注入装配、端点、HTTPS Cookie/Origin/CSRF 服务端约定与 401/403 分工；不声称测试后端已经提供。
- T31 自动项完成：examples/auth-adapter/server.ts 提供 createExampleAuthBackend({origin,basePath,authenticate,now?,ttlMs?,beforeRevoke?})，内存会话表/随机会话与 CSRF/白名单冻结身份；实际 Request/Response handler，不监听端口。GET session 建匿名会话，POST 检查同源 Origin/JSON/Cookie/CSRF；登录确认后轮换，reward 只读服务端权限而不采信请求体权限，异步 verifier 返回重查取消/过期代次。撤销故障503保留远端会话、成功204删除并过期Cookie，测试重放旧Cookie被拒绝。README/模块规格已更新装配和非浏览器验证边界，无内置账号数据库或外部服务商。
- T32 本轮配置子步骤：packages/tooling/project-config.mjs/.d.mts 提供只读 loadProjectConfig，缺配置/未声明新版归 legacy-v0.4，schema2 必须 application，未知版本/profile带文件字段错误而非误判legacy；preset/style保留。application paths 默认6业务目录，按键覆盖并规范Windows分隔符，拒绝绝对/盘符相对/dot/非kebab/重叠及 realpath 最近祖先逃逸（junction真实检查通过），不创建可选账号目录或迁移文件。CLI check先校验配置，再扫描src和存在的自定义paths，缺配套资源仍报业务文件，不因可选目录不存在掩盖资源错误。
- T32 自动项完成：tooling/project-check.mjs/.d.mts 按 paths 判断业务层与 kebab-case；TS import/reexport/静态动态 import 用 tsconfig aliases 解析，公共 UI 不依赖页面/游戏/账号内部或 Engine，game 不导入上层或直接访问 DOM（含 globalThis）；内部包路径与未解析依赖指向源文件/行。普通 CSS/Less/共享样式与 game/session 目录可用，不套旧 CSS Module/场景子目录约束。CLI 对 application 调同一检查器后做现有组件资源诊断；tooling/project 子入口供模板脚本统一配置/结构分流，旧分支逻辑保留且5项回归通过。未要求尚未生成的 app-shell 文件或创建空目录；项目完整类型检查仍走 tsc。
- T33 本轮组件子步骤：application-scaffold.mjs 提供 generate component，显式 --shared/--page 二选一，按配置paths生成三文件/默认style可覆盖，私有要求对应 page-page.ts 存在；PascalCase定义用新application.defineComponent，不修改根模板/页面/路由。统一generate先按profile分流，application拒绝legacy view/scene，legacy拒绝新page/shared/route参数，旧四预设及原注册行为回归。assertProjectPath在每次目标/目录写前复查realpath，子目录junction越界真实拒绝；TS/HTML/CSS/Less全部预检后wx写入，句柄打开即登记新文件，异常回收本次文件/新建空目录。未注入磁盘写失败验证回滚，不能声称该故障实测通过。
- T33 本轮页面子步骤：generate page name --route /path 生成 name-page.ts/html/css|less 与 PascalCase NamePage，注册配置 app/app-routes.ts。route-registration.mjs 通过AST识别真实application.defineRoutes导入/别名、唯一顶层const调用与直接/const引用静态数组（as const/satisfies可用），递归累计children路径/参数模式和name冲突；动态/spread/未知元数据/同名非引擎函数拒绝并给文件及手动记录。只插loadPage动态import，保留原注释；生成三文件及对侧样式全量预检，注册表更新前再比对原文。多文件事务在注册表失败时恢复已改原文并回收本次文件/空目录；真实只读注册表写失败定向验证原表不变且新页面/目录消失（未模拟磁盘耗尽部分写入）。
- T33 自动项完成：application-starter.mjs 提供独立最小应用文件计划，singleplayer/client默认schema2/profile:application，AppShell三文件/app-config/app-routes/动态首页/main/全局样式/Vite/TS/命令均生成，支持CSS/Less，不创建旧ui/account/空领域目录。client仅多net依赖，不硬编码自动连接；core/server继续非UI，显式--profile legacy-v0.4保留旧浏览器模型。使用同一新文件事务，tooling为devDependency，bundle复用预先校验字节，不自动安装。源码创建→生成→CLI/TS、Less源码Vite两动态页chunk验证通过；源templates/browser参考游戏尚未切换，留T37之后。
- T33 交付边界：生成配置本身不加source条件；本轮验证临时加source、禁用fixture Vite config并注入源码插件，未跑默认npm安装/打包后消费。当前npm 0.4无application新入口，README已明确配套源码构建套件要求；T36须补独立app子入口/类型/工具分发并更新verify-app-suite中旧消费者为显式legacy选项，再谈独立构建通过。
- T34 自动项完成：domain-scaffold.mjs 提供scene --page（page旁name-scene.ts/defineGameScene，要求页面存在、附GameCanvas引用接入说明、不启动）、store --domain（game域name-store.ts/defineStore+signal、最小count/increment可用）、theme基础/--extends（themes/name/name-theme.ts，要求基础命名导出，拒绝自继承、缺失；不改当前应用主题）。CLI与类型声明补domain/extends，按种类拒绝无关参数，legacy拒绝新选项；所有目标复用路径复查/冲突事务。生成README和规格补命令与显式接入边界；Scene/Store/Theme运行API与源CLI/TS验证通过，无自动页面/应用改写。
- T35 本轮 add 子步骤：install.mjs/.d.mts 提供共享 resolveBundleModules 与 addModules，清单/重复/文件名/摘要/内部固定或^版本/闭包及循环在写前检查；CLI add --modules或--all --bundle，all含server/runtime，tooling只进devDependencies。vendor相对file依赖与jingchuanchu-packages.json版本/文件/摘要记录复用事务；原业务/锁文件保留，已存在同摘要附件重用、冲突拒绝、重复无改动不重写。只读package.json实际故障回收新增vendor/记录；命令不自动安装，仅提示npm install更新锁文件。工具README/规格补新CLI与legacy边界。审查修复共享规划器复用时旧第三参数误作all的问题，并用core create只选core+ecs直接回归；未扩大成全模块。
- T35 自动项完成：tests/install-distribution.test.ts 本地npm pack真实最小ESM tgz六包，含内部依赖/服务端/tooling；add指定及all两模式后在临时项目显式npm install，再只迁移vendor/package.json/package-lock.json，用新空cache离线npm ci成功，Node实际导入内部链/服务端/tooling，lock resolved保持file:vendor相对路径且ci后原文不变。夹具postinstall会主动失败，所有命令ignore-scripts实际未执行；--offline且所有cache均临时目录，无用户工程安装。仅最小夹具，无引擎本体/Vite等外部依赖离线能力结论。工具README/规格已清除“真实tgz待验”陈述并写明范围。
- T36 本轮编译/归档子步骤：tooling/project默认types/default迁入dist并保留source条件，消除分发脚本./dist约束冲突；app现有application入口随实际tsc递归产出JS/声明/运行模块。verify-app-suite旧消费者create参数显式legacy。pack跳过脚本；首轮10包pack成功后修Windows npm.cmd shell弃用/转义路径为Node直启npm-cli，仅tooling复包验证新启动方式（未无关重打全包）。实际tar读取app/tooling导出文件存在且路径dist，Node无source条件导入dist新AuthService/defineApplication、旧defineView及projectChecker成功。未生成Release/归档套件或改版本/标签。
- T36 自动项完成：scripts/verify/application-package.ts 复用已生成实际tgz，在临时bundle根据真实manifest/摘要安装tooling，并用包内CLI生成新应用及全部类型定义；项目未加source条件/仓库绝对路径，真正默认check/TS/build通过，Vite manifest 2动态页面chunk。Node解析新/旧入口落在临时node_modules/app/dist，未知模板字段被实际CLI拒绝并指向hud.html:1，随后恢复；显式legacy浏览器构建也通过，engine lock全部file:vendor且无ws。报告dist/audit/application-package-report.json=passed，临时消费目录已清理。新增npm run test:app:package入口（前置已有build/pack），未重复全包构建/API/pack。README和规格记录实际分发验证范围。
- T36 外部边界：安装全部--ignore-scripts/--prefer-offline，外部TypeScript/Vite/Less等允许缓存或缺失时registry，不声称真实工具链完全离线。没有浏览器、设备、Release创建/上传、npm发布或标签移动。源码README/规格更新不会触发重复打包；完整Release套件文档/参考游戏验收仍T44。
- T37 本轮兼容准备：当前templates/browser完整复制到templates/legacy-browser（SHA-256审计30文件完全一致，包含已有未提交内容）；显式legacy脚手架改从独立starter目录读取，旧场景测试改引legacy源码。build-packages复制browser/legacy-browser两目录，新增完整包名选择构建（无参数仍全量），实际只构建tooling并验证dist createProject读新legacy位置，不重建无关运行包/重打tgz。默认browser内容本轮保持原状，后续可安全切application；T37仍未勾选。
- T37 自动项完成：确认旧browser与legacy保存内容仍逐文件一致后，使用T33最小应用壳作为新参考模板起点；旧src/ui/contracts/game从browser移由legacy保存，browser切schema2/application，AppShell三文件/AppConfig/AppRoutes/main/index/styles/配置就位，首页动态加载占位保证壳可编译。README明确参考游戏实施中、无Canvas/关卡/共享状态，不把临时首页当完成。legacy30文件和生成路径保持，现有scripts/check-project可按profile分流。没有重打套件或改变现有Release/标签。
- T38a 自动项完成：game/session/game-store.ts 提供应用内共享nickname和统一normalizePlayerName（trim、1—16 Unicode码点、拒绝内部控制字符），rename动作返回有效性且不接受无效值。首页draft本地signal、computed预览与确认按钮，model:value双向编辑，确认才更新只读Store reader；不修改框架/创建AppState或提前添加未使用游戏状态。真实Router+Happy DOM验证离页销毁/返回恢复已确认昵称，应用实例隔离，初始未确认草稿不改共享状态；临时Vite库构建只用于把实际三文件编成可挂载组件，不是浏览器验收。fixture先修正Store定义重复打包导致token不一致，再统一导出同一token通过；业务源码未绕过owner协议。
- T38b 自动项完成：game/session/levels.ts 提供只读有限关卡/LevelId与unknown decoder，GameStore selectedLevelId和类型化selectLevel拒绝非法JS值。新增level-select页三文件，首页RouteLink进入/levels，/levels/:levelId命名路由预览目标/时长/收集数；确认按钮才更新选择，不用导航过程副作用改Store；未知ID守卫重定向列表且保留旧选择。页间昵称/已选关卡共享、回首页保留；未提供伪游玩目标或创建Canvas。当前RouteLink使用显式template slot=default；初次漏写被编译器定位后已修并复验。全局链接颜色补可读基础样式，未提前绑定主题资源。
- T39 自动项完成：pages/play/hud/hud.ts/html/css提供GameHud，typed inputs关卡名/score/remainingSeconds，显示向上取整且非负秒数，paused model控制暂停按钮；pause-panel三文件以同一paused模型开合/恢复，restartRequested只发意图，不在异步重开确认前清暂停。复用模板when分支/owner事件回收，旧按钮在关闭或退出后不再回调。未直接访问GameStore/Engine、未擅自加设置/游玩导航、未宣称支持完整模态焦点管理；sourceplay页尚未存在，因此组件不挂载默认应用。实际Vite三文件父fixture与Node DOM通过，无真实Canvas暂停/恢复证据。
- T40 本轮场景子步骤：pages/play/play-scene.ts提供typed props/actions，960×540圆玩家/矩形道具，归一化键盘/虚拟轴移动、点选目标、边界夹取、复用现有碰撞收集；clock.after超时、提前集齐结束，暂停清目标且固定步/clock冻结。GameStore新增phase/score/remaining/sessionLevel/outcome与run代次，旧回写/清理不影响新局；beginRun从首个已提交固定步执行，结束结果离场保留，未结束离场回idle。只用scope释放实体/时钟，不造RAF。初次显式defineGameScene<Props>使actions泛型默认{}，已改prepare参数注解让props和actions同时推断，类型通过。真实Engine规则检查2/2，无Canvas绘制或默认游玩入口。
- T40 自动项完成：play-page三文件按typed LevelId挂GameCanvas，scene/options引用输入、props纯数据，/play/:levelId守卫/prepare与选择确认后的真实开始链接。runId只读状态及previousRun基线隔离重开前旧finished；暂停/完成/忙时统一handle控制，Esc过滤重复/IME/快捷键，虚拟方向按来源合并并在可接受状态后捕获指针；重开确认后才清暂停，失败恢复旧基线。HUD/PausePanel补disabled/busy输入。页面观察current/pending后仅首次提交创建Canvas，已提交实例不因后续pending提前销毁；延迟HistoryDriver恢复时实际零帧/无会话开始证明候选不启动。单队列/位置移动/暂停计时/超时与完成重开/离页停止已通过公共组件+注入驱动检查，无真实光栅画面或设备游玩验收。
- T41 本轮偏好子步骤：game/preferences/preferences-store.ts提供AudioPreferences白名单解析与0..1有限数校验、master/music/effects/静音共享状态，设备/绑定状态为非持久化UI标志。settings三文件与/settings懒路由/首页入口，昵称确认复用GameStore，滑块使用writableModel(number)、静音boolean模型，跨页保留/应用隔离。AppShell提前取偏好Store，main把可选app.audio与根Scope交给bindAudioPreferences；外部restore调用不在响应式writer内，微任务前后校验代次/快照/关闭，断开或回调内停止不回写applied，失败显示failed，状态另读设备state。当前默认无AudioDriver，明确仅偏好、不是实际播放或增益成功；实际设备T43接。
- T41 自动项完成：game/preferences/settings-save.ts 定义仅 nickname/audio 的版本化白名单，恢复前校验全部数据再 batch 写入；settings-storage.ts 定义惰性 SaveService，AppConfig 注册，页面不反向依赖应用装配目录。设置页显式保存/读取，区分空档、损坏、不兼容及存储不可用，不自动删除原记录。异步读取检查页面 signal、请求代次、本地编辑版本和共享快照，离页或读取期间改动不覆盖；保存捕获开始时快照，后续编辑提示未保存。内存 StorageAdapter 集成已通过，真实 localStorage 未验收。下一节点 T42：独立结算页、关卡高分/完成进度白名单与返回/重开流程；不保存活动 Entity 或设备状态。
- T42 自动项完成：game/progress 提供 ProgressStore/ProgressSave，逐关保存 bestScore/completed，有限整数/目标上限/通关分数校验，整份先解析再提交；重玩/旧档恢复按最高分与通关并集合并，不保存活动会话。GameStore.finishRun 在有效结束时记录进度，重复或过期结束不写入。新增 /result 懒页面，显示当前结算与各关历史记录；无当前结果时明确提示且仍可读档。游玩完成区与选关页接真实记录入口，结算提供本关重开/选关/首页；显式保存/读取区分空档/损坏/不兼容/读写失败，离页后不提交晚到读取。真实GameCanvas注入帧验证游玩→结算后清零Canvas/帧，再进本关只有新单帧循环。下一节点T43a先定义两套小型主题和许可明确的DOM/Canvas图标，不扩展玩家上传入口；T43b再接加载/音效。
- T43a 自动项完成：DefaultTheme/DuskTheme 定义 background/surface/text/accent/player token 与 ui.pause/ui.settings/game.collectible 语义键；六份原创几何SVG按MIT提供，public/theme-assets-license.txt随构建复制。DefaultTheme道具为图集区域，DuskTheme整体替换为普通图；AppConfig选择主题，AppShell/HUD/画布背景与暂停/设置图标读取所选映射。themed-play-scene在同一规则场景上挂Sprite2D，显示20×20且不改Collider/计时/输入；两主题碰撞收集与渲染调用参数已检验。无玩家上传/运行时切换入口。
- T43b 当前图片子步骤：惰性createImageTransport封装原生Image，成功使用natural尺寸，错误/取消移除回调并清空src，release释放源；仅支持image/atlas，音频尚未支持。游玩页先theme.load道具，加载中无Canvas/会话，失败明确重试，加载成功且路由提交后才挂Canvas；图片lease属于页面，场景通过引用闭包取图，不进入props或Store。加载中离页晚到raw只回收一次，不创建帧/Canvas。初次将场景放computed触发DataCloneError，已改getScene()引用绑定并通过实际模板/Canvas测试；未改框架语义。下一节点T43b：加入许可明确的小型声音、可取消音频传输与实际AudioDriver，处理解锁/锁定/暂停/退出结果和收集/结算反馈，保持设置偏好诚实显示。
- T43b 音频驱动子步骤完成：app/web-audio-driver.ts 提供符合现有AudioDriver的惰性Web Audio适配，只有unlock构造/同步调用resume以保留交互机会；解码令牌归当前driver，取消/关闭后晚到buffer不登记。每个voice独立GainNode，暂停停止单次source并记偏移，恢复重建source/循环取模，旧onended不结束新source；结束/stop/应用close断开节点，release清decoded引用，close幂等并取消等待解码。app/asset-transport.ts组合已有图片与可取消fetch音频字节，验证HTTP状态，完成后注销订阅。适配器经3项注入测试；AppConfig与试听接线见下个检查点。场景事件和动画反馈尚未接入，T43b继续不勾选。
- T43b 声音资源/试听子步骤完成：scripts/assets/generate-reference-audio.mjs以固定正弦频率/包络生成collect/complete/timeout三份22050Hz单声道16位PCM WAV，含素材说明/MIT许可且确定性重建字节一致；GameSounds声明类型化资源键与Vite URL。AppConfig启用组合transport/WebAudioDriver，构造仍不创建实际AudioContext。游玩按钮在事件调用栈内unlock，ready后才下载/播放试听，未解锁不加载或积压；显示锁定/失败/加载/已启动/静音，离页取消并停止所属试听。发现mixer曾ready后永远跳过driver.unlock会阻止后台挂起后的显式恢复，已移除ready短路，保留pending合并；直接回归验证ready→suspended→ready重新询问驱动，旧根入口未改。下一节点：收集音效用场景owner（暂停停止），完成/超时音效用仍活动的游戏页owner（避免Canvas完成暂停立即取消提示音），处理blocked/failed/取消并提供可见反馈；新增必要clock/tween动画，不能让音频失败阻塞核心玩法。
- T43b 自动项完成：themed-play-scene在collect-rules之后观察所属run的分数和结束状态，一步多收集合并为一次声/脉冲，每局完成仅一次回调。收集声音使用scene owner，暂停/重开/退出停止；通关/超时使用游戏页owner，Canvas完成暂停不误取消提示。playSound统一展示blocked/failed/played/静音，按请求与run代次忽略旧响应并停止晚到voice，重开停止旧页面提示音，音频错误不阻塞收集/时钟。玩家收集脉冲用所属clock.tween，视觉直径1.35→1、0.18秒，不改Collider半径16；暂停冻结、恢复继续，场景退出清理，不创建额外RAF。最终Engine自然收集8个触发一次通关；Node DOM实际Canvas/音频服务验证超时提示音在停帧后启动、重开停止旧声与收集失败后仍运行。下一节点T44：单一参考模板来源、完整新项目create/check/build、打包后独立消费和迁移说明；保留legacy-v0.4分支，浏览器H项单独留待授权，不把自动完成宣称发布就绪。
- T44 模板统一子步骤完成：application-starter.mjs移除独立字符串应用壳，源运行读取templates/browser、built工具读取随包starters/browser；按Buffer收集完整源码/声音/图标/许可后统一事务写入，Less仅转换样式文件名与文本导入，不解码二进制。package/config/项目名仅做版本/预设/样式/本地vendor元数据适配；client仍只加net依赖，不自动连后端。默认模板补直接使用的core/ecs依赖、.gitignore；新check-project只走application，旧规则检查器继续在legacy模板（旧fixture改指该处且6/6）。音效生成配方移到模板scripts/generate-audio.mjs，仓库旧脚本保留为转发入口，生成项目可自行重建声音。生成测试改用bonus/score/custom避开已有play/game/default名称，已有路由冲突保持拒绝；CSS/Less媒体字节与完整页验证通过。下一节点T44：更新verify-application-package的生成名称/完整媒体断言，再重建受影响运行包与tooling并打包，执行仓库外无source条件的CSS/Less完整生成/安装/check/build与旧消费者；新文档独立说明源码/套件创建和显式迁移，旧0.4手册不改成新接口说明。
- T44 自动项完成：verify-application-package使用真实10份tgz，在仓库外安装tooling再生成完整CSS/Less与显式legacy项目；分别安装/生成新业务/check/tsc/Vite build，现代项目各6个懒页面分块、3 WAV、许可复制、模板错误原位置定位，根新/旧入口运行和vendor相对依赖通过，无ws进入单机项目、无source条件。发现npm会丢弃内嵌.gitignore，构建时改存gitignore.txt资源、创建时恢复原名，并在实际tgz消费者验证。隔离套件构建/Node验证通过：补齐starter/network示例内部file依赖闭包，修复Windows tar盘符/CRLF与npm调用；未加载/启动浏览器分支，浏览器脚本更新为新页面入口但未执行。输出仅dist/audit/t44-distribution，不覆盖dist/releases或任何远端附件。新增应用开发手册（本次已归并到 docs/guide/quick-start.html），提供完整创建/开发/主题/声音/保存与显式迁移；旧版手册现已由 HTML 站点统一替换，根SPEC和参考规格清理过时实施状态，test:app:distribution复用实际tgz消费验证，避免两份默认模板/重复验证命令。下一节点仅H01—H04或用户新的明确任务；自动实施停止。
- 输入遗留 DX03（静态审查）：defineApplication.inputs 仍整体按数据 snapshot，不能直接传含函数的引用型根输入；当前可在根 setup 暴露场景/选项给 GameCanvas。后续统一应用根输入与显式 reference input 契约，未声称该入口已兼容引用。
- H01—H04 均未自动执行：不得自动开浏览器/Playwright/截图；不提交、不推送、不发布或移动标签。完成状态不等于已发布或实际游玩通过。
- 类型遗留 DX01：依赖上下文的生命周期钩子写在 setup 前可能把 exposed 推断为 {}；默认 setup 在前，或完整显式泛型。单独 setup 返回类型不能修复；正/负向 fixture 已通过，仍待改善推断。
- 类型体验 DX02：defineApplication 内联 routes 的 guards 返回对象可能推断成 status:string；当前显式 GuardResult 返回类型，或先 defineRoutes。const 名称/参数和 idle 目标 fixture 已通过，未声称消除此限制。
- 本轮实际命令：完整build-packages/pack-packages通过；修正gitignore打包后仅重建/打包tooling。verify-application-package最终CSS/Less/legacy三项目通过（dist/audit/application-package-report.json）；隔离build.ts --output-dir dist/audit/t44-distribution及verify.ts --archive ... --skip-browser通过。根tsc、verify-api 118原公开名、template-game 1/1、模板结构、格式/source/git diff静态检查通过。未运行浏览器/Playwright/截图、未动GitHub Release/标签、未发布npm/提交/推送。

## 任务清单

| 状态 / ID | 最小交付与验收                                         | 预计文件范围                                                                   | 定向验证                                                           |
| --------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [x] T01   | signal/computed：同值跳过、派生缓存及动态依赖（R1/R2） | runtime/reactivity.ts、application.ts、app/package.json、reactivity.test.ts    | reactivity.test.ts；入口类型检查                                   |
| [x] T02   | effect 清理、batch、重入诊断与渲染调度协议（R3/R4）    | reactivity.ts、scheduler.ts、reactivity.test.ts                                | reactivity.test.ts                                                 |
| [x] T03   | 定义 input/output/model 和 setup 的类型契约            | runtime/component-types.ts、component.ts、component-types fixture              | 负向/正向类型 fixture                                              |
| [x] T04   | 实例、owner、生命周期和候选挂载回收（C1）              | component.ts、component-owner.ts、component-runtime.test.ts                    | component-runtime.test.ts                                          |
| [x] T05   | 新三文件关联、CSS/Less 和来源信息                      | tooling/compiler.mjs、vite.mjs、component-template.test.ts、资源 fixture       | component-template.test.ts                                         |
| [x] T06   | 表达式/属性/事件的虚拟 TS 类型诊断（C4）               | tooling/template-check.mjs、template 编译器、runtime/template.ts、类型 fixture | 模板定向测试、类型 fixture                                         |
| [x] T07   | 原生和自定义 model、转换、输入法状态（C2）             | runtime/models.ts、template.ts、template-check.mjs、form-model.test.ts         | form-model.test.ts；只读 model 负向类型                            |
| [x] T08   | when/each/key/slot 与 nextTick（C3）                   | template.ts、component-runtime.ts、模板编译器、component-structure.test.ts     | 实例/分支/重排/slot 定向测试                                       |
| [x] T09   | Store state/getters/actions、按 owner 实例化（S1/S2）  | runtime/store.ts、component-owner.ts、stores.test.ts、类型 fixture             | stores.test.ts；类型检查                                           |
| [x] T10   | Store reset、异步代次和 user-scoped 标记（S3）         | store.ts、stores.test.ts                                                       | stores.test.ts                                                     |
| [x] T11   | 类型化服务定义和父子 owner 解析（A1/A3）               | runtime/services.ts、application-types.ts、services.test.ts                    | services.test.ts                                                   |
| [x] T12   | defineApplication/mount/bootstrap 和失败回收（A2）     | application.ts、application 入口、application-runtime.test.ts                  | application-runtime.test.ts；旧 mountGame fixture                  |
| [x] T13   | 路由 types/matcher/HistoryDriver（P1）                 | runtime/router/types.ts、matcher.ts、history.ts、router.test.ts                | router.test.ts                                                     |
| [x] T14   | 守卫、prepare、提交/取消/回滚（P3）                    | router/router.ts、router.test.ts                                               | router.test.ts                                                     |
| [x] T15   | router-outlet、route-link、嵌套页面 owner              | runtime/router/components.ts、template 接口、router.test.ts                    | Node DOM 导航集成                                                  |
| [x] T16   | loader 去重、preload 策略、拆块验证（P2/P4）           | router/loader.ts、router-loading.test.ts、Vite fixture、构建断言               | router-loading.test.ts；一次拆块构建                               |
| [x] T17   | 资源描述/decoder/并发及条目进度（L1/L3）               | runtime/assets.ts、asset-types.ts、asset-groups.test.ts                        | asset-groups.test.ts                                               |
| [x] T18   | 分组 lease、取消/晚到资源/失败重试（L2）               | assets.ts、asset-groups.test.ts                                                | asset-groups.test.ts                                               |
| [x] T19   | 主题定义、token、整体覆盖与 DOM/Canvas 解析（T1—T3）   | runtime/theme.ts、theme-types.ts、themes.test.ts、主题类型 fixture             | themes.test.ts；类型 fixture                                       |
| [x] T20   | contain 视口、尺寸变化与坐标映射（V1）                 | runtime/viewport.ts、viewport-input.test.ts                                    | 注入几何驱动测试                                                   |
| [x] T21   | 键盘/主指针/虚拟按键动作采样及清理（V2/V3）            | runtime/input-actions.ts、browser-actions.ts、动作/宿主/类型 fixture           | 动作/焦点/暂停定向测试                                             |
| [x] T22   | 游戏 clock 单次/重复/取消（F1）                        | runtime/game-clock.ts、game-feedback.test.ts                                   | 手动 advance 测试                                                  |
| [x] T23   | 数值缓动、完成/取消和错误来源（F2/F3）                 | runtime/tweens.ts、game-feedback.test.ts                                       | game-feedback.test.ts                                              |
| [x] T24   | GameCanvas、defineGameScene、页面所属循环（H1—H3）     | runtime/canvas-host.ts、canvas-host.test.ts、注入驱动 fixture                  | canvas-host.test.ts                                                |
| [x] T25   | AudioDriver、解锁/播放结果及分组音量（U1）             | runtime/audio.ts、audio-driver.ts、audio.test.ts                               | 注入 AudioDriver 测试                                              |
| [x] T26   | 音频 owner 清理、暂停恢复与偏好接口（U2/U3）           | audio.ts、audio.test.ts                                                        | audio.test.ts                                                      |
| [x] T27   | StorageAdapter、版本记录、选择/parse/迁移（D1）        | runtime/save-data.ts、save-data.test.ts                                        | save-data.test.ts                                                  |
| [x] T28   | 坏档、reset 和用户命名空间（D2/D3）                    | save-data.ts、save-data.test.ts                                                | save-data.test.ts                                                  |
| [x] T29   | Provider、会话状态与身份代次（I1/I2）                  | runtime/auth.ts、auth-session.test.ts、Provider fixture                        | auth-session.test.ts                                               |
| [x] T30   | 权限 all/any、公共/受保护策略及守卫（Q1/Q2）           | runtime/access.ts、access-policy.test.ts、Router fixture                       | access-policy.test.ts                                              |
| [x] T31   | 后端适配示例及绕过前端仍拒绝（I3/Q3）                  | examples/auth-adapter/ 的协议/客户端/服务端、集成测试                          | 注入/本地服务端定向检查，不开浏览器                                |
| [x] T32   | schemaVersion/profile/paths 与新旧项目诊断             | tooling/project-config.mjs、check-project、project-structure.test.ts           | project-structure.test.ts                                          |
| [x] T33   | create 与 page/component 生成及安全注册（J1/J2）       | tooling/cli.mjs、scaffold.mjs、project-config.mjs、scaffold.test.ts            | scaffold.test.ts                                                   |
| [x] T34   | scene/store/theme 生成，冲突全量预检（J2）             | scaffold.mjs、生成模板、scaffold.test.ts                                       | scaffold.test.ts                                                   |
| [x] T35   | add 指定/全部包、vendor/开发依赖（J3）                 | tooling/install.mjs、cli.mjs、scaffold.test.ts、安装 fixture                   | 指定/全部包独立安装                                                |
| [x] T36   | application 新入口打包、旧消费者、新模板诊断（J4）     | app exports、构建脚本、verify-app-suite.ts、architecture.test.ts、消费 fixture | typecheck、test:api、一次 tgz 消费                                 |
| [x] T37   | 默认 AppShell 三文件及 app-config/app-routes           | templates/browser/src/app 的 5 个文件                                          | 定向模板编译，不先扩大到分发                                       |
| [x] T38a  | 首页入口与共享 GameStore                               | home 三文件、game-store、路由注册                                              | Store/导航集成，模板检查                                           |
| [x] T38b  | 关卡选择页及带参数导航                                 | level-select 三文件、路由注册、页面集成测试                                    | 参数/选关/共享状态集成                                             |
| [x] T39   | 可复用 HUD 与暂停面板                                  | play 私有组件三文件、组件集成 fixture                                          | model/输出及暂停交互的 Node DOM 检查                               |
| [x] T40   | 游戏页/场景：动作、收集、计时和重开                    | play 三文件、play-scene.ts、玩法测试                                           | 手动 advance 的玩法与清理测试                                      |
| [x] T41   | 设置页：昵称、音量/静音与偏好                          | settings 三文件、偏好 Store、路由注册                                          | 表单/音频/保存适配集成                                             |
| [x] T42   | 结算页、进度保存和返回流程                             | result 三文件、保存定义、路由注册                                              | 进度/重开/返回的自动集成                                           |
| [x] T43a  | 两套主题与资源许可清单                                 | theme 定义、资源声明、许可清单；素材为最小必要资产                             | 主题替换和资源类型检查                                             |
| [x] T43b  | 加载反馈与游玩音效接入                                 | 加载 UI、资源组声明、游戏音频接入、集成测试                                    | 加载/取消/播放结果集成                                             |
| [x] T44   | 默认项目独立构建与文档迁移                             | 模板配置/README、迁移手册、verify-app-suite.ts                                 | check:templates、test:project、dist:release、test:app:distribution |

## 2026-11-02：沿用现有设计的性能迭代

规格：[performance-spec](performance-spec.md)；执行顺序：[plan](plan.md) 的 P01—P06。保留前轮改动与当前工作区内容，不改引擎架构或公开 API。

| 状态 | 任务                 | 结果                                                                                                                                                                          |
| ---- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [x]  | P01 起点与热路径测量 | 已保存 iterations/p01-baseline.json 与 p01-native.json，包含源码 SHA-256；后续测试与测量顺序执行                                                                              |
| [x]  | P02 query 快照与遍历 | 单份预分配句柄快照、索引循环；ECS/renderer/collision 定向 12/12，调整后 ECS 6/6；p02-query-final.json 中 10k 的 0/1/4 组件查询较 P01 降低约 21%/40%/34%；首版 push 方案未采用 |
| [x]  | P03 require 组件定位 | 私有 SparseSet 一次定位 slot；ecs/scenes/renderer/collision 13/13；p03-require.json 中 10k require 较 P02 降低约 15%，undefined/缺失/回收错误保持                             |
| [x]  | P04 动作采样         | 固定条目枚举、冻结结构快照、指针变化时复制；input/browser-actions/GameCanvas 11/11；p04-actions.json 空闲/持有采样较 P03 降低约 78%/80%，保持边沿与深冻结                     |
| [x]  | P05 矩形碰撞分配     | 保留四角算术/扫掠排序，去除点与 map 数组；collision/renderer/reference-scene 9/9；p05-collision.json 较 P04 稀疏/同 X 降低约 58%/14%，平方扫描边界保留                        |
| [x]  | P06 收敛与浏览器复测 | 48/48 组合定向测试、类型与 118 原公开名称/入口检查通过；热路径双次复测、require 同进程专项、native 与生产 Chrome 像素/参考游戏检查通过，完整记录见下方链接                    |

本轮交付记录与原始数据：[iterations/README](../artifacts/performance/iterations/README.md)。P06 的 10k 单/四组件查询较 P01 降低约 45%/35%，输入采样约 74%—80%，稀疏/同 X 碰撞约 73%—74%/40%—42%；这些是累计热路径结果，不代表完整游戏 FPS。require 同进程专项两次确认 10k 访问降低约 13%—15%。native 对照中 10k 引擎移动/绘制较本轮起点降低约 31%/22%，仍慢于原生路径。生产浏览器像素一致、参考游戏 362 帧采样及暂停/恢复通过；不扩展为完整 H01—H04 或设备验收。未推送、发布或执行完整分发回归。

## 人工/浏览器验收（不自动执行）

- [ ] H01 获得明确授权后：实际游玩加载→关卡→暂停→设置→结算→重开，记录浏览器及目标设备。
- [ ] H02 获得明确授权后：输入法、焦点/光标、触控坐标、前进后退及往返缓存恢复。
- [ ] H03 获得明确授权后：首次音频解锁、后台恢复、主题真实画面及重复进出后的资源表现。
- [ ] H04 根据实际性能问题或交付需要测量实体规模、帧耗时/内存与构建体积；未经测量不填结论。

自动项完成而人工项未验收时，在交付记录中明确区分，不用一行“测试通过”合并两者。

## 2026-10-29：仓库目录与独立 HTML 手册

- 已移除 docs 中的旧 Markdown 手册、历史发布/测量内容及旧文档入口；开发内容统一为 docs/index.html 下的 50 页 PC HTML 手册。SPEC 与 tasks 继续承担实施依据和执行记录，不作为对外使用手册。
- 指南、API、工程维护和模块契约统一导航；API 从当前 10 个包的 21 个入口提取，覆盖 326 项公开导出。提供全站搜索、API 过滤、页内目录、代码复制和主题记忆；未增加移动端适配。
- scripts 按 build、verify、benchmarks、assets、docs、distribution 分类，命令与文档引用同步更新；分发说明迁至 scripts/distribution/readme.html，套件使用 README.html 并携带独立文档站。根、包、模板和示例 README 收敛为入口及必要运行说明。
- 实际检查：npm run typecheck；npm run docs:build；npm run docs:check（50 页、3407 个本地链接、605 条搜索记录、326 项 API）；必要文件 Prettier 与 JS 语法检查；CSS 解析/PC 布局静态检查；Node DOM 搜索/过滤/主题检查；本机 HTTP 文档/资源/状态码检查；独立临时复制的手册及分发 README 检查（51 个 HTML、3411 个本地链接）；git diff --check。
- 未执行完整 dist:release、全量测试或真实浏览器/设备/视觉验收；未启动浏览器、Playwright、截图、推送或发布。Node DOM 与 HTTP 检查不代表真实浏览器界面通过。

## 2026-11-07：0.5.0 生产级落地迭代

新增 bulkQuery API、Transform 帧缓存、性能监测面板与跨浏览器测试，作为 0.5.0 正式版交付。保留现有全部公开 API；新增能力通过新入口引入。实测性能数据见 artifacts/performance/final-0.5.0.json；变更详情见 CHANGELOG.md。

| 状态 | 任务 | 结果 |
| ---- | ---- | ---- |
| [x]  | ECS bulkQuery API | `World.bulkQuery()` 新增热路径只读迭代接口，承诺遍历期间不增删；实测 10k 查询相对 P06 改善约 4–8%（迭代器协议有固定开销），含修改检测与 9 个单元测试 |
| [x]  | 渲染管线集成 bulkQuery | `Canvas2D.drawWorld()` 三条热路径替换为 bulkQuery；微基准改善约 5%，真实游戏场景待人工验证 |
| [x]  | Transform 帧缓存 | `TransformFrameCache` 帧内复用已计算矩阵，渲染与碰撞可共享同一缓存；稀疏碰撞相对 P06 改善约 16% |
| [x]  | 运行时性能采集 | `PerformanceMonitor` 帧级采集 FPS/query 数/碰撞对/drawCall/内存；<1ms/帧开销；9 个单元测试通过 |
| [x]  | 调试性能面板 | `createPerfPanel` 悬浮调试 UI；`defineApplication({ debug: { perfPanel: true } })` 启用，生产默认关闭；10 个单元测试通过 |
| [x]  | 桌面浏览器测试矩阵 | Playwright 配置 Chromium/Firefox/WebKit；8 个完整游戏流程场景；GitHub Actions CI 工作流；需手动执行（`npm run test:e2e`） |
| [x]  | Node 端内存耐久测试 | `npm run test:endurance`：100 个引擎生命周期循环，实测堆增长 2.09 MB < 10 MB 阈值 |
| [x]  | ActionSampler 与碰撞微优化 | ActionSampler 按需冻结替代 structuredClone；碰撞检测稀疏分布改善约 16%（含在 Transform 缓存收益内） |

本轮最终全量验证：typecheck 0 errors；384/384 单元测试；耐久测试 2.09 MB；热路径基准见 artifacts/performance/final-0.5.0.json。未执行 H01—H04 或设备验收；浏览器 E2E 测试框架已就绪，待人工授权执行。

## 手柄输入与 WebGL 2 扩展

规格和顺序见 [SPEC](../SPEC.md#能力地图与规格) 与 [扩展计划](plan.md#手柄输入与-webgl-2-扩展)。

| 状态 | 任务 | 完成判据 |
| --- | --- | --- |
| [x] | GP01 设备读取与标准映射 | 可注入设备快照覆盖左摇杆的横轴与纵轴、0.2 死区、按钮位置、稀疏列表、设备选择及接口缺失/拒绝 |
| [x] | GP02 动作绑定与固定步合并 | 可选绑定通过类型和运行时校验；未声明绑定时不轮询；仅有焦点的活动 Canvas 读取；同批更新只产生合并后的边沿，旧键盘/指针/HUD 行为通过定向回归 |
| [ ] | GP03 宿主接线与参考场景 | 同一玩法动作支持键盘和手柄；断连仅清理手柄贡献；暂停、隐藏、失焦、切换成功和退出清理状态，重新激活的持有输入先回中性；场景准备失败保留旧绑定 |
| [x] | GL01 后端创建与宿主接线 | 通过 createRenderer 显式选择；共用视口实例；验证尺寸/DPR、指针点映射、清屏、不可用时的错误和退出清理；缺省 Canvas 2D 通过定向回归 |
| [x] | GL02 世界绘制与语义对照 | 静态精灵、图集帧、矩形与圆形走相同场景数据；定向验证相机、变换、锚点、翻转、透明度和同层顺序；越界能力有可定位错误 |
| [x] | GL03 上下文恢复与公开子入口 | 模拟丢失时跳过绘制，恢复后用最新尺寸重建资源；切场景回收不再引用的纹理；恢复失败可观察，退出释放资源且不会被晚到恢复事件重新激活；独立 ESM 和 TS 消费新子入口 |
| [x] | GL04 批处理与对照夹具 | 只合并相邻兼容绘制项；提交批次可计数，叠放顺序稳定；对照夹具可分别运行 Canvas 2D 与 WebGL 2 的普通及精灵密集负载 |

WebGL 2 实施验证通过 `npm run typecheck`、15 项定向 Node 测试、`npm run test:packages` 和对照夹具的 Vite 静态构建。两个着色器经 Mesa llvmpipe 的 OpenGL ES 3 编译和链接。浏览器画面、实际 GPU 绘制和性能数据见下方待验收项。

圆形适配追加了圆心、直径、变换和矩形混批验证。类型检查、12 项受影响的 Node 测试和对照夹具静态构建通过。Mesa 软件渲染验证了圆心、透明角点和矩形填充像素。

对照夹具位于 `scripts/benchmarks/webgl2/`。获授权后可用 `npx vite scripts/benchmarks/webgl2 --config scripts/benchmarks/webgl2/vite.config.ts` 提供夹具页面，在同一浏览器分别选择两个后端及相同负载，保存页面的 JSON 原始数据。首次纹理上传指标记录 CPU 准备与提交耗时。

### 扩展的人工与浏览器验收

- [ ] GP-H01 在目标浏览器和实体标准手柄上验证首次按键识别、摇杆方向和死区、键盘混用、热插拔、失焦及暂停恢复，记录浏览器、系统、手柄与连接方式。
- [ ] GL-H01 在真实浏览器对照两个后端的画面，覆盖图集、变换、透明重叠、缩放和 DPR。验证上下文恢复，以及用新 Canvas 显式回退到 Canvas 2D。
  - 2026-11-11 部分验收。Chrome 157 无头模式，ANGLE SwiftShader 软件渲染，DPR 2。参考游戏两种后端均进入首关，倒计时从 30 秒推进到 29 秒。圆心、圆外角点和图集精灵中心的 RGBA 一致。WebGL 上下文丢失期间停止提交，恢复后继续绘制。临时构建只在挂载选项注入渲染器工厂。透明重叠、缩放和显式回退仍待单独验收。原始数据位于 `dist/audit/webgl2-browser-game/results.json`。
- [x] GL-H02 在同一设备与浏览器采集两种负载的 p95 帧间隔、WebGL 首次纹理上传与实际批次数，记录运行条件和原始数据。基于测量记录收益、开销和后续范围。
  - 2026-11-11 使用 Windows Chrome 157.0.8103.38 无头模式（`--enable-gpu`），WebGL 2 确认走 RTX 3060 Ti、ANGLE D3D11。逻辑尺寸 960×600，DPR 1 和 2。每组重复 3 次，每次预热 30 帧、采集 120 帧。下列数字取各轮统计量的中位数。
  - 普通单图集场景（160 精灵），两后端均约 60 FPS，p95 帧间隔 16.8–16.9 ms，WebGL 2 每帧 5 批。密集单图集场景（10,000 精灵），Canvas 2D 为 17.1–17.3 FPS、p95 83.3 ms，WebGL 2 为 58.5–59.0 FPS、p95 16.9 ms，每帧 13 批。48×24 图集首次纹理准备与提交为 0.5–0.8 ms（CPU 计时）。两张内容相同的图集在层内交替、DPR 1 时，WebGL 2 增至每帧 10,003 批，p95 66.7 ms，Canvas 2D 为 83.3 ms。
  - 精灵密集场景优先验证图集和层内纹理连续性。后续按真实场景评估不同纹理分布、设备和浏览器，GL-H01 画面与宿主验收继续单独跟踪。原始样本见 [WebGL 2 浏览器性能记录](../artifacts/performance/webgl2-browser-2026-11-11.json)，场景定义见 `scripts/benchmarks/webgl2/workload.ts`。

## WebGPU 首选后端增量扩展

规格与顺序见 [SPEC](../SPEC.md#能力地图与规格) 与 [plan](plan.md#webgpu-首选后端增量扩展)。保持零破坏性变更，默认仍为 Canvas 2D，现有公开 API 与正常逻辑不改动。

| 状态 | 任务 | 完成判据 |
| --- | --- | --- |
| [x] | GPU01 异步探测、降级工厂与宿主契约 | `requestWebGPUDevice`、`createWebGPURenderer` 与 `preparePreferredRendererFactory` 通过 Node 注入测试（含取消与 WebGPU → WebGL 2 → Canvas 2D 回退） |
| [x] | GPU02 WGSL 实例化管线与多纹理槽位合批 | 4 顶点展开 Instancing + 8 纹理槽位合批；静态精灵、图集帧、矩形、圆形语义对齐且双图集交替不拆批 |
| [x] | GPU03 纹理 TTL、`device.lost` 与 `bulkQuery` 修复 | 纹理按帧 TTL 淘汰、`device.lost` 安全停绘、dispose 释放资源、`draw-world.ts` 异常解锁回归及独立子入口打包通过 |
| [x] | GPU04 基准夹具接入 `webgpu` 选项 | `scripts/benchmarks/webgl2/` 支持选择 WebGPU 后端并静态构建通过 |

WebGPU 增量实施实际验证：`npm run typecheck`（0 errors）、19/19 定向 Node 单元测试（`tests/webgpu.test.ts`、`tests/webgl2.test.ts`、`tests/ecs-bulk-query.test.ts`）、`npm run build:packages`（10 包构建通过）、原生 Node 无 `source` 条件导入 `@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu` 导出校验通过，以及 `scripts/benchmarks/webgl2` Vite 静态构建通过。真实浏览器 WebGPU 画面与 GPU 性能测量留待 GPU-H01 / GPU-H02 授权后执行。

### WebGPU 人工与浏览器验收（不自动执行）

- [ ] GPU-H01 获得明确授权后：在支持 WebGPU 的真实桌面/移动浏览器对照 Canvas 2D / WebGL 2 / WebGPU 画面（图集、变换、透明重叠、圆/矩形、DPR 与自动降级）。
  - 2026-12-20 PC 桌面端实测通过（Windows Chrome 152 / `960×600` DPR 1 基准夹具 `http://localhost:5174/` + `1440×900` PVZ 高清示例 `http://localhost:5175/`）：三后端在 `ordinary`（160 精灵）与 `dense`（10,000 精灵）下画面均正常渲染、无空白/错乱、0 控制台报错；PVZ 在 WebGPU 下完成快速切关（R12）、右键取消与重种（R05）、2× 变速回归，0 报错。移动端真机验收留待后续。
- [ ] GPU-H02 获得明确授权后：在同设备运行对照夹具采集 `ordinary`、`dense` 单图集及交替双图集的 p95 帧间隔、`frameCpuMs` 与 `submittedBatches` 原始数据。
  - 2026-12-20 PC 桌面端实测（Windows Chrome 152，逻辑尺寸 `960×600`，DPR 1，预热 30 帧、采集 120 帧）：
    - `ordinary`（160 精灵）：WebGL 2 每帧 5 批、首次纹理上传 1.60 ms；WebGPU 每帧 **1 批**、首次纹理上传 0.80 ms（前 5 组受窗口节流影响 p95 帧间隔约 53.5 ms）。
    - `dense`（10,000 精灵）：WebGL 2 每帧 13 批、首次纹理上传 0.40 ms；WebGPU 每帧 **1 批**、首次纹理上传 0.20 ms、**p95 帧间隔 13.5 ms（~75 FPS）**。
    - 交替双图集与移动端实测留待后续。

## 通用 2D 能力原地兼容升级（Batch 1）

保持公开 API 签名与老项目默认行为不变，原地升级 5 项通用短板：

| 状态 | 任务 | 结果 |
| --- | --- | --- |
| [x] | B1-01 碰撞 2D 空间网格与帧缓存复用 | `detectCollisions` 在 >64 实体时自动切换 2D Spatial Hash（含巨型包围盒分桶与去重），`collisionModule` 复用 `TransformFrameCache` |
| [x] | B1-02 `GameCanvas` 透传可选 `ActiveCamera2D` | `renderer-2d` 导出 `ActiveCamera2D` 资源 token，`canvas-runtime` 通过 `hasResource` 安全读取并透传给 `drawWorld` |
| [x] | B1-03 WebGL 2 可选纹理 TTL 回收 | `createWebGL2Renderer` 新增可选 `{ textureTtlFrames }`（默认 0 保持旧测试契约；`preparePreferredRendererFactory` 降级路径默认 180 帧） |
| [x] | B1-04 图片传输预解码 | `templates/browser/src/app/image-transport.ts` 在 `onload` 后等待 `image.decode()`，避免首帧主线程解码卡顿 |
| [x] | B1-05 `AssetLoader` 分级 $O(1)$ 头指针队列 | `AssetLoadOptions` 支持可选 `priority: 'high' | 'normal' | 'low'`，内部三队列头指针出队替代 `Array.shift()` |

Batch 1 实际验证：`npm run typecheck`（0 errors）、26/26 定向与回归测试通过（`engine-batch1-upgrades`、`webgl2`、`webgpu`、`collision`、`asset-loading`、`asset-service`、`canvas-runtime`）、`npm run build:packages`（10 包全部通过）。未启动真实浏览器或执行设备验收。

## 通用 2D 高频增量能力（Batch 2）

零破坏性增量扩展 5 项跨品类通用 2D 游戏能力：

| 状态 | 任务 | 结果 |
| --- | --- | --- |
| [x] | B2-01 `Sprite2D.tint` 与 `blendMode` | 新增可选 `tint?: string` 与 `blendMode?: 'normal' | 'additive'`，同步接入 WebGPU（双管线切换）、WebGL 2（`blendFunc` 切批）与 Canvas 2D（`lighter`） |
| [x] | B2-02 相机视锥剔除 | `visitWorldDrawItems` 接收可选视口尺寸，存在 `Camera2D` 时按屏幕空间 AABB 跳过完全屏外实体；三后端自动传入逻辑宽高 |
| [x] | B2-03 2D 空间查询 API | `renderer-2d/collision` 增量导出 `queryPoint`、`queryCircle`、`queryRect`（支持 `mask` 过滤与 `TransformFrameCache` 复用） |
| [x] | B2-04 鼠标右键与悬停坐标 | `ButtonAction` 支持可选 `pointer: 'secondary'`（含 `contextmenu` 屏蔽）；`browser-actions` 在未按下移动时更新 `pointer.point` 悬停坐标 |
| [x] | B2-05 `GameClock.timeScale` | 新增 `timeScale` 读取与 `setTimeScale(scale)`，支持顿帧（`0`）、慢动作（`0.5`）与倍速（`2`），同步作用于定时器与缓动 |

Batch 2 实际验证：`npm run typecheck`（0 errors）、32/32 定向与回归测试通过（`engine-batch2-features`、`engine-batch1-upgrades`、`webgpu`、`webgl2`、`collision`、`input-actions`、`game-clock`、`canvas-runtime`）、`npm run build:packages`（10 包全部通过）。未启动真实浏览器或执行设备验收。

## 2D 能力完整补齐（Batch 3，并行子智能体交付）

面向全品类 2D 游戏（平台跳跃、动作格斗、大地图 RPG、移动端触控与手柄），零破坏性新增 6 个子入口模块：

| 状态 | 任务 | 结果 |
| --- | --- | --- |
| [x] | B3-01 精灵帧动画与状态机 | 新增 `@xiaobaibaifqy/jingchuanchu-renderer-2d/animation`（`SpriteAnimator2D`、`createSpriteAnimator`、`playAnimation`、`stepSpriteAnimations`、`spriteAnimationModule`），支持循环/单次播完回调、逐帧时长、倍速、关键帧事件按序触发（含单步跨多帧） |
| [x] | B3-02 2D 碰撞解算与射线检测 | 新增 `@xiaobaibaifqy/jingchuanchu-renderer-2d/physics`（`detectCollisionContacts`、`moveAndSlide`、`raycast2D`），提供 rect/circle 精确 MTV 分离向量、单向平台穿越/站立、贴墙滑动、接地判定及射线-AABB/圆相交与法线计算 |
| [x] | B3-03 瓦片地图与网格碰撞 | 新增 `@xiaobaibaifqy/jingchuanchu-renderer-2d/tilemap`（`Tilemap2D`、`TilemapRenderer`），支持多图层紧凑网格、$O(1)$ 网格索引查询、按地图边界裁剪的 AABB 扫掠碰撞与单 World 绑定的视口裁剪实体池渲染 |
| [x] | B3-04 画布位图文字 | 新增 `@xiaobaibaifqy/jingchuanchu-renderer-2d/bitmap-text`（`createGridBitmapFont`、`measureText`、`BitmapTextPool`），通过复用 `Sprite2D` 实体池兼容 WebGPU / WebGL 2 / Canvas 2D 三后端合批绘制 |
| [x] | B3-05 移动端多点触控 | 新增 `@xiaobaibaifqy/jingchuanchu-input/multitouch`（`bindMultiTouch`、`computeVirtualStick`），支持多指独立跟踪与径向死区虚拟摇杆计算 |
| [x] | B3-06 单玩家标准手柄输入 | 新增 `@xiaobaibaifqy/jingchuanchu-input/gamepad`（`GamepadInput`、`createGamepadInput`、`StandardGamepadButton`），支持标准映射、径向死区、按键边沿、热插拔与暂停恢复 |

Batch 3 实际验证：`npm run typecheck`（0 errors）、`npm run build:packages`（10/10 包构建通过）、47/47 定向与回归测试通过（`sprite-animation`、`physics-2d`、`tilemap-and-text`、`input-multitouch-gamepad`、`collision`、`webgpu`、`webgl2`、`pvz-example`）、原生 Node ESM 消费 6 个新子入口全部通过。未执行真实浏览器、移动端真机触控或实体手柄硬件验收。

## 3D 独立渲染包迭代（M1–M4，WebGPU 主力后端，与 2D 零破坏解耦）

新增与 `renderer-2d` 平级的独立包 `@xiaobaibaifqy/jingchuanchu-renderer-3d` 与 `@xiaobaibaifqy/jingchuanchu-input/pointer-lock`，完成 M1–M4 全周期实现、审查自修复闭环与 PC 浏览器实机验证：

| 状态 | 阶段 | 核心交付与审查闭环结果 |
| --- | --- | --- |
| [x] | M1 核心数学、几何体与 WebGPU 3D 管线 | `math.ts`、`primitives.ts`、`features.ts`、`webgpu-types.ts`、`webgpu-pipeline.ts`、`webgpu.ts`；PC 浏览器实测通过（0 报错）；Neon 审查发现 1 P1 + 5 P2 全部修复并补充 13 条回归测试 |
| [x] | M2 2D/3D 交织、3D 物理与 PointerLock | `billboard.ts`（深度缓冲共享与 `additive` 惰性管线）、`physics-3d.ts`（MTV / 防穿薄墙扫掠 / `raycast3D` 拾取）、`input/pointer-lock.ts`；Neon 审查 0 P1 + 4 P2 全部修复并补充 28 条回归测试 |
| [x] | M3 glTF/GLB 加载器与 GPU 实例化合批 | `gltf.ts`（零依赖 GLB 2.0 解析与 `instantiateGltf`）、`webgpu-pipeline.ts` + `webgpu.ts`（只读 Storage Buffer 自动合批，100 个同几何体仅 1 次 DrawCall）；Neon 审查 0 P1 + 3 P2 全部修复，移除 Node `Buffer` 依赖保证浏览器纯包构建 |
| [x] | M4 全能力 3D+2D 混合可玩示例与全仓验收 | `examples/demo-3d/` 串联 M1–M3 全部能力；PC 桌面浏览器实测 73 个 3D 实体仅 17 DrawCalls、GLB 水晶碑、加色 `Billboard3D`、WASD+Space 移动跳跃、射线点选收集与重置全部通过且 0 报错 |

3D M1–M4 最终全量验证：`npm run typecheck`（0 errors）、`npm run build:packages`（11/11 包全部通过）、51/51 3D 与架构边界单元测试通过、`npm run docs:build` & `npm run docs:check`（51 页 / 38 个包入口 / 617 项公开导出通过）、`examples/demo-3d` Vite 静态构建与 PC 浏览器 WebGPU 实机验证通过。移动端真机测试留待后续。
