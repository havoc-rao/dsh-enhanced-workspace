# dsh-enhanced-workspace 插件仓库约束

> 面向本仓库的开发与发布约定。实现参照 `DSH-better-sidebar` 的仓库惯例。

## 0. 硬约束（所有本仓库插件必须遵守）

- **禁止修改 DeepSeek Harness (DSH) 源码**：对官方源码 checkout
  （`~/.dsh/source/current` 或本地 fork）零写入——不得改 harness 包、
  不得把 harness 改动提交到它的分支。需要 harness 没有的能力时，用 DSH
  现成的只读/公开 API（如 `ctx.workspaces` / `ctx.sessions` / slots 注入）
  或插件自有实现；确实做不到就先向用户说明取舍，而不是直接改 DSH。
- **代码改动不强制走 PR**：功能 / 修复 / 测试等改动直接提交 / 推送 main；
  仅当 user 明确要求 PR（或要求 review）时，才在分支上开发并用
  `gh pr create` 发起。文档类改动（README / AGENTS.md / docs/ 等）一直
  允许直接推送到 main。
- **挂载只走 `cordis.patch.yml` + profile 机制**（`~/.dsh/profiles/<profile>/`），
  插件永远作为独立包被 profile 引用，不反向侵入 DSH。
- **DSH 市场受管安装兼容约束**：发布清单的 `dependencies` /
  `peerDependencies` / `optionalDependencies` 三字段一律不得出现 `cordis`
  （市场预览按名硬拒，optional 无效），且 `scripts` 不得含 `preinstall` /
  `install` / `postinstall` / `prepare`。
- **客户端 bundle 纯度门**：client bundle 禁止 value-import 平台模块表
  （`CLIENT_EXTERNALS`）之外的 `@deepseek-ai/*` 包（tsdown 的
  `purityGatePlugin` 会挡）；`import type` 会被擦除不触发门禁——类型可自由
  共享，运行时符号不行，所有跨插件协作走 cordis 服务方法调用。

## 1. 仓库布局

```
docs/plan/    设计文档（当前：2026-09-04-plugin-mode-design.md）
src/index.ts        宿主 half（空壳，pure client 插件的挂载载体）
src/client/         客户端 half（遮蔽 sidebar.workspaces 的全部实现）
tests/              纯函数单测 + 组件 spec（*.client.spec.tsx）
scripts/            e2e-mount.sh 挂载冒烟
```

- client bundle 双通道：`lib/client.js`（官方 profile 通道，以包名注册）与
  `lib/client-registry.js`（插件注册表通道，以 manifest id 注册），同源码
  两次编译，唯一差异是注册 id 与输出文件名。
- 客户端消费的 DSH 包必须是平台模块表条目（react / ui-slots /
  ui-primitives / runtime/client）或 inline-safe wire 层，其余
  `@deepseek-ai/*` 值导入会被构建期拒绝。

## 2. 常用命令

```sh
pnpm install
pnpm test                # vitest（纯函数 + 组件 spec）
pnpm typecheck           # tsc --noEmit
pnpm build               # tsc 声明 + tsdown 双通道 bundle
pnpm pack                # 发布产物（与 CI 挂载冒烟一致）
pnpm test:mount          # 挂载冒烟：真实 DSH 无头渲染（需 PATH 上有 dsh）
```

- **开发模式的构建节奏**：本地开发联调时，每**完全完成一个功能点**后，就用
  `pnpm build:dev` 构建一次，再继续下一个功能点——不攒功能点、不跳过构建。
  dev 构建由 `DSH_ENHANCED_WORKSPACE_DEV=1` 显式开启（见 `tsdown.config.ts`
  的 `DEV_BUILD`），使 `src/client/index.tsx` 中 dev-only 的 code-finder
  定位块（Opt+Shift 悬停显示组件源码位置）随包生效，方便在真实 DSH 里对照
  源码核对当前功能点；**不要**用全局 `NODE_ENV=development` 环境变量代替
  （mise/dotfiles 常全局注入它，会让 `pnpm build` 无声变成 dev 构建——
  code-finder 的 `data-locatorjs` 会注入每个元素并改写 dev-only 定位块为
  无条件执行，导致 production 插件出现 React 警告风暴、对话框确认按钮失效；
  详见 2026-09 删除回归）。对外发布一律走 `pnpm build`（production，
  脚本内显式 `DSH_ENHANCED_WORKSPACE_DEV=0` 防环境泄漏）。

## 3. 测试姿势

- 纯函数（model/store）在 node 环境直接断言行为；组件 spec
  （`*.client.spec.tsx`）用 jsdom + `@testing-library/react`，真实 props +
  `vi.fn()` 动作 + fixture 数据 hook（`useStore` 用真实 store 引擎实例），
  断言用户可见行为——沿用 ui-workspace 组件 spec 的姿势（不渲染真实 DSH
  壳，不依赖 fixture runtime 之外的宿主）。

## 4. 已知限制（维护时同步更新）

- 会话历史导航（`session.prev` / `session.next`）由插件自己维护主视图会话
  的访问栈：每页面瞬态、不持久化，刷新或插件重载即重置；Desktop 默认
  Cmd/Ctrl+[ / ]，Web 因浏览器保留该组合改用 Cmd/Ctrl+Alt+[ / ]，
  `web:linux` 不分配默认键。注册走本体 `ctx.shortcuts`，不要另加 DOM 键监听
  或顺序和弦。
- 可改键命令统一归入插件自有快捷键分区：id 固定为包名
  `dsh-enhanced-workspace`，标题走 locale `shortcutGroup`。`registerGroup`
  是较新宿主 API，`src/client/shortcut-group.ts` 的注册器在运行时检测并按
  服务实例共享一次注册；旧宿主（发布版 0.3.0-alpha.1/rc.1 的类型尚无此 API）
  自动省略 `group` 字段、回落到应用分区，命令仍可注册。
- 遮蔽形态下内置条目的子槽位不可由插件声明或渲染（单声明者 + 声明 = 渲染
  授权 + 遮蔽 ≠ 卸载）：logo 三槽位（`sidebar.workspaces.workspaceIcon/Menu/
  HoverIcon`）与官方 `sidebar.workspaces.directoryFlow` 均不可用，冲突即抛
  错。添加工作区走插件自有 hole `enhanced-workspace.workspace.directoryFlow`
  （`src/client/contract.ts` 的 `DIRECTORY_FLOW_SLOT`，字符串协议与
  dsh-remote 等 picker 包共享；组合 profile 由 picker 包构建期 ENV
  `DSH_REMOTE_DIRECTORY_FLOW_SLOT` 指向它，默认官方 key），hole 未占用时
  回退 `ctx.workspaces.pickDirectory()`。见
  `docs/plan/2026-09-04-plugin-mode-design.md` §7。
- 工作区目录右下角 badge 走插件自有 `enhanced-workspace.workspace.iconBadge`
  （single/root，owner 为 workspaceId/path/expanded/size）。内置与 fileTreeUi
  行共用目录组件；remote 唯一 occupant 按每行路径识别，DevTunnel 图标由
  可选 `devtunnelWorkspaceIcon` v1 客户端服务提供，服务不可用回退 server。
  不占官方 workspaceIcon，不给虚拟分组标记，不以连接状态/Git 猜身份。
  契约见 `docs/workspace-icon-badge.md`。
- 目录树由宿主 `LayoutService` 权威持有：浏览器通过 `layout/save` 带
  `expectedRevision` 做整份 CAS 保存，过期回读当前快照；工具走同一服务的
  `mutate`。Host 平铺顺序 reconcile（`ctx.workspaces.insertBefore`）失败仅
  console.warn。
- 多选（⌘/Ctrl+点击）+ 整组拖拽：选中态是瞬态视图状态（不持久化），
  目录收起时自动修剪不可见行；组解析在 `drag.ts` 纯函数层
  （`resolveGroupDrop` 逐源解析 + 自锚/环/深度预跳过，组内违规成员单独
  跳过不整组作废）。内置行（FolderRow/LeafRow 自绘选中态）与 fileTreeUi
  组合 profile 的框架行（走 provider 一等契约 `selected` +
  `onSelectToggle`，⌘/Ctrl+点击由框架路由、选中 wash/aria-selected 由
  框架渲染；契约自 dsh-file-tree-ui `9cace1e` 起，两者需同版本装载）
  双双支持；repo 组头行仍是单行拖拽。
- 顶置区内部拖放只重排 `pinnedWorkspaceIds`，不移动目录树或会话。目标工作区行的
  上半 / 下半对应插到该行前 / 后；从顶置开始的多选拖拽只带走可见的顶置行，组内
  相对顺序不变。跨区仍是拖入顶置、拖出取消；顶置列表变化立即发起保存。
- Git 工作树层已移除「未注册工作树」分组、计数与一键注册入口；维护时不要
  恢复这些 UI 或注册专用派生。Git 探测、按仓库分组的已注册工作区、hover
  卡片的同仓库树列表及「在目标树继续…」仍保留，不应随该入口移除。
- 每个目录层只有一个统一子条目账户 `FolderRecord.children: FolderChild[]`
  （`{kind:'folder'|'workspace', id}`）——目录与工作区同层自由穿插，不再有
  「子目录在前」的固定次序。信封仍是 legacy 双账户形（`workspaceIds` +
  `folderIds`）时**可读不可写**：两侧校验器都接受任一形状（逐记录二选一、
  目录反查按父记录形状解析），`restoredState` 在边界迁移为 `children`
  （子目录在前、工作区在后，等价旧渲染序）；应用层写盘永远是统一形状。
  锚点（拖拽/移动到）一律是 `FolderChild`，指向任意 kind 的兄弟。
- 持久化不走 localStorage（桌面端 webserver 每次启动端口随机，Chromium 按
  origin 含端口分桶，重启即丢）：信封经宿主半 `/enhanced-workspace` RPC
  通道（loopback 权威）原子写入 `~/.dsh/storages/dsh-enhanced-workspace.json`，
  localStorage 仅作同源兜底。宿主与客户端共用 `src/shared/persistence.ts`
  的通道字面量防漂移；改信封结构需同步 `src/host/storage.ts` 的
  `validateEnvelope` 与 `src/client/model.ts` 的 `isPersistedViewState`。
- Session 收藏由信封的可选 `favoriteSessionIds: string[]` 保存（旧信封缺省为空）；
  session 菜单切换收藏，行右侧显示红色爱心，内置与 fileTreeUi、分组与平铺
  共用收藏状态。不按 workspace 基线修剪 session id，避免尚未载入或归档的会话
  丢失收藏；不改变原有排序或把会话移出所属工作区。客户端热更新而宿主尚未
  重启时，若旧宿主精确键校验拒绝收藏字段，RPC 层回退到既有 groupExpansion
  的保留前缀编码，仍写 DSH 文件，读取时解码并清理；宿主支持新字段后自动
  回归标准形状。真实写盘失败必须 reject 并在界面提示，禁止伪装成 localStorage
  保存成功（Host 优先读会使该兜底刷新即丢）。收藏操作立即发起保存。
- Session TODO 由可选 `todoSessionIds: string[]` 保存（旧信封缺省为空），与收藏
  独立且可共存；菜单「TODO」后行右侧显示黄色 2×2 几何 TODO lettermark，菜单「已阅」
  或双击行内图标仅移除 TODO（图标单击不打开会话；键盘 Enter/Space 也可已阅）。
  打开会话不自动清除，不与运行完成的已阅状态混用，不改变排序。
  内置 / fileTreeUi、分组 / 平铺共用状态；不按 workspace 基线修剪，操作立即
  保存。旧 Host 拒绝新增字段时沿用保留前缀兼容写盘，读取后解码清理。
- Session 置顶直接使用宿主 `ctx.workspaces.pinnedSessionIds` 与
  `pinSession` / `unpinSession`，不进入插件持久化信封；`useWorkspaces` 快照变化
  即刷新。会话菜单「置顶会话 / 取消置顶」排在重命名之后，归档会话不显示该入口。
  置顶行在所属工作区、未分类桶、仓库分组、平铺与 fileTreeUi 中前置，行尾显示
  中性 pin 标记；工作区行显示 `pinnedCount` 计数（内置、fileTreeUi 与完整最近
  面板同源），折叠后仍保留。默认额度仍是普通树 5 条、最近 / 顶置工作区块 3 条
  （compact 区块的状态行照旧额外保留）：pinned 行不占这 X 个普通名额，先保留
  全部 pinned 行，再照常保留 limit 条普通行；因此 2 置顶 + 3 最近 = 5。
  `SessionNode.pinned` / `WorkspaceLeaf.pinnedCount`
  是派生字段；归档、blank 行永不计作置顶，「显示其余」按 total − visible 计算。
  置顶行与普通行之间有可点击的分隔条，点击可临时折叠 / 展开该工作区的置顶行
  （普通最近名额与「显示其余」计数不变）；折叠状态是浏览器瞬态，不写持久化
  信封，分区 / 全部收起时清理。宿主缺 pin 方法时动作 reject 并 console.warn，
  不伪装成功。
- 顶部「视图选项」集成标记筛选：全部 / TODO / 收藏。按工作区内有效顶层
  会话的标记筛 workspace，排除归档、blank、subagent；保留目录祖先和原顺序，
  不改变展开状态，命中工作区仍展示其全部会话。与搜索叠加，置顶、仓库分组、
  平铺及 fileTreeUi 同步过滤；筛选是本次会话的瞬态视图状态（经
  `src/client/view-state.ts` 与完整列表页共享），不写持久化信封。
- 视图选项的「筛选会话」对齐原生 `ArchivedFilter` 三项：隐藏已归档（默认）/
  全部对话（显示已归档）/ 仅显示已归档。会话级归档筛选是**持久化视图状态**
  （信封可选 `archivedFilter`，旧信封缺省 `'default'`；旧宿主经
  `groupExpansion` 的保留前缀编码，读取后解码清理）；「仅显示已归档」下无归档
  会话的工作区（含目录）不渲染，空态提供「查看其他会话」回到默认；搜索与
  标记筛选跟随该筛选。归档行灰显、不可拖拽、点击不打开（`aria-description` +
  title 说明），行菜单改为「取消归档」并走 `ctx.workspaces.unarchiveSession`；
  归档会话不参与组状态聚合的完成提醒。仓库分组视图（内置与 fileTreeUi）同样
  按该筛选裁成员与工作区行。不要把它和「已归档工作区」的工作区归档视图混用：
  两者是不同账户，可叠加。
- DSH 0.3 起 Client 包的包根只留宿主空 `apply`：React 原子与槽引擎在
  `/client` 子路径（模块表把 `<pkg>/client` 解析到 `<pkg>`）。插件内一律值
  import `@deepseek-ai/dsh-client-ui-primitives/client` 与
  `@deepseek-ai/dsh-client-ui-slots/client`，`declare module` 的合并目标也必须
  带 `/client`；`tsdown.config.ts` 的 `CLIENT_EXTERNALS` 同时登记两种拼写。
  单测用 vitest alias 把两者指向包内 `src/client/index.ts`（与
  dsh-file-tree-ui 的姿势一致）。会话状态表随 0.3 迁到
  `@deepseek-ai/dsh-client-ui-session-status`（`useSessionStatus` 是全局标准
  道具，`SessionStatus`/`SessionStatusSnapshot` 从该包导入），React 19 的
  无参 `useRef<T>()` 不再合法。
- 恢复时序：Host load 成功且 `baselinesReady` 后才用最新工作区基线恢复；
  此前禁止 adopt / prune、Host 顺序同步和 save。load 失败（含损坏信封）
  禁止本次挂载写盘；只有明确无文件才视为空存储。localStorage 仅在 Host
  确认无信封时参与迁移，不能用来掩盖 Host 读取失败。
- 工作区可用性：`missingWorkspaceIds` 是运行时账户、不写信封（目录消失即归档
  该行，目录恢复后下一次探针自动解除）；持久化信封 hydration 不得覆盖该账户
  （`restoreEnvelope` 保留运行时值，legacy 信封值只取并集），恢复完成后自增
  `availabilityTick` 再探一次以刷新陈旧判定。因此冷加载首帧仍会列出已消失的工作区，
  后台探测（终端摘要 watch、git 探测）在首次 availability 探针 settle 之前不启动
  （`Browser.tsx` 的 `watchedList`）；探针失败/拒绝也照样开闸，避免一个卡住的
  探针冻住其它工作区的终端与 git。非鉴权的「工作区不可用」
  （`WORKSPACE_TERMINAL_UNAVAILABLE` 或 `status: 400`）是静默态且**不**计入
  policy 阻塞（否则目录恢复后永不重订阅）；401/403 仍按 policy error 告警。
- 工作区迁移（行菜单「迁移工作区」）：单窗 `RelocateDialog`
  （`src/client/RelocateDialog.tsx`）按方案 A 步骤式推进——目标路径 → 处理会话 →
  迁移中 → 完成/失败，始终同一个 Modal。标题固定取路径最后一段
  （`src/client/workspace-relocate.ts` 的 `workspaceNameFromPath`），经
  `relocateWorkspace` 调用新宿主的 `ctx.workspaces.relocate`；旧宿主没有该
  方法时抛 `WorkspaceRelocateUnavailableError` 并提示升级。目标路径/同名冲突
  在客户端先校验，宿主拒绝码（活动会话、路径已存在、跨卷等）映射为本地文案。
  宿主以 `workspace/relocation-active`（details 含 sessionId / live / activity）
  拒绝时，同一窗口切到强提醒步骤（列出会话与运行/打开状态，红色 destructive
  按钮）；确认后经插件 Host 端点 `workspace/kill-sessions`
  （`src/host/session-kill.ts`）先派发 `workspace/session-stop` 停止
  turn/subagent/job/schedule，再经公开的临时 AgentFactory + `switchAgentFactory`
  释放 live Agent（switch 先 dispose 旧 Agent，临时工厂返回同一句柄而不创建新
  Agent；处置发生在 switch 内，抑制 `api-session/removed`，保留客户端会话行），
  随后重试 `relocate`。迁移中显示分阶段进度条与阶段清单；`relocate` 是单个
  RPC，进度按阶段动画推进（停止会话是真实 kill RPC，目录移动与会话迁移共享
  relocate 调用），完成前保留 350ms 的 100% 状态。仍有会话残留时回到强提醒步骤
  并列出剩余会话；终止失败或迁移失败进入错误步骤，提供重试或返回修改路径；
  完成步骤可关闭或展开并定位工作区。DSH 没有公开的关闭会话 RPC，该端点只用
  公开服务与事件，不改 DSH 源码；旧宿主缺 switch API 时返回 unsupported 并提示
  升级。实际目录 mv + DSH session 迁移、活动会话拒绝与回滚由宿主
  `workspaceRegistry.relocate` 完成；外部 agy 等第三方会话不迁移。
- 完整最近使用列表：recents 标题栏的展开全部按钮（`IconFlatListOutlineRegular` 列表图标）
  （`data-dsh-enhanced-workspace="recents-more"`，仅在活跃工作区数大于侧栏显示
  行数时出现）通过 `ctx.layout.selectPanel('dsh-enhanced-workspace/recents')`
  打开插件自有 `main` 面板（不占左侧、不改当前会话）。面板与
  `sidebar.workspaces` 共享 `apply()` 内创建的同一个
  `createEnhancedWorkspaceStore()` 实例（两处同 root scope 注册），排序/归档
  可见性沿用 `deriveRecentWorkspaces(..., Infinity, ...)`；面板额外按本地日历
  分组并提供本地搜索（不继承侧栏瞬态 query；markFilter 见下）。面板工作区行整行点击
  只展开/收起会话（不跳转），点会话走 `uiWorkspace.openSession` 自动
  `selectPanel(null)` 回到对话，行尾 `+` 走 `startSession` 新建会话；返回按钮 /
  Esc 也 `selectPanel(null)` 并尽力把焦点还给触发按钮。展开后滚动会话列表时
  工作区行 sticky 吸顶（不透明底色），下一个工作区行顶走它。
  工作区行右侧用平台 `Tag` 渲染非零状态 chip（待审批 / 待处理 / 运行中 /
  出错 / 已完成，按优先级排列）：待审批覆盖 approval/escalation、待处理覆盖
  plan-review/question，已完成/出错沿用未读完成提醒语义；数据由
  `workspaceStatusChips(node.sessions)` 从面板预填充的可见会话计算，无状态
  工作区不渲染 chip。侧边栏紧凑行仍保留单状态点，不改成 chip。
  面板标题栏有与侧栏同款的视图选项按钮（`ViewOptionsMenu` 共用组件）：标记
  筛选走 `createSharedViewState()` 与侧栏双向同步，分组/排序/归档会话筛选走
  共享 store；最近使用模式隐藏分组/排序（`showLayout=false`），只显示筛选，
  全部工作区模式显示完整菜单；激活的标记/归档筛选显示为可清除 chip。标题栏还有「最近使用 /
  全部工作区」视图切换（`panelView` 存在共享瞬态状态里，重开面板保留）：
  「全部工作区」用 `AllWorkspacesView` 复用侧栏的文件夹树 / 仓库分组（git
  探针 + 远端标记）/ 平铺列表，展开状态是面板本地瞬态（与侧栏互不影响，重开
  面板重置；搜索时自动展开可逐行收起），搜索沿用面板输入框；该视图只做
  浏览/展开/打开/新建，不含拖拽、行菜单、hover 卡片、终端/git badge 与多选。
  面板搜索词仍是本地瞬态，不继承侧栏搜索。
  `layout` 已加入插件 `inject`；`main` 槽位注册通过局部最小接口读取
  `ctx.get('layout')` / `ctx.slots`（layout 包不是本仓库直接依赖）。不要改成
  `shell.overlay` 或修改 DSH 源码。设计见
  `docs/plan/2026-12-17-recents-full-panel-design.md`。
- Cmd 工作区选择器的使用历史：按 Workspace ID 记录成功操作（进入文件浏览、新建/打开会话、插入工作区或路径引用、复制路径；文件浏览面板内的插入/复制按其所属工作区计数），不记录搜索、移动选中、视图开关、失败或取消。历史存于 Host 的
  `~/.dsh/storages/dsh-enhanced-workspace-palette-usage.json`，经插件 RPC
  `palette-usage/load` / `palette-usage/record` 读写；30 天窗口、7 天半衰期、最多 200 条，旧 Host 缺端点时只在内存降级，不写 localStorage。空查询与有查询词时都先列最近使用（最多 5 条，`PickerItem.section` 分组）：空查询组内按最近时间倒序，搜索时只保留命中项、组内按匹配分再按最近时间；其余结果空查询保持当前工作区优先与宿主顺序，搜索时按匹配分排序并用历史打破同分。搜索匹配对标题、显示名与 basename 允许有序子序列，完整路径只允许精确/前缀/子串，避免跨父目录的子序列误命中。面板打开期间的历史更新延迟到关闭后提交，避免 `stay` 动作（如复制路径）让列表跳动；`load` 完成或面板关闭时提交。旧版 CMD 不支持 `section` 时仍按排序生效但不显示分组。
- 默认工作区兼容：`ForestView.defaultWorkspaceLabel` 走官方
  `workspaceDisplayTitle` 折叠（树行 / 最近使用 / 全部工作区 / 仓库分组 /
  搜索 / 重命名预填）；未分类桶标签由 `ForestView.ungroupedLabel` 注入（zh
  `未分类会话`、en `Uncategorized`）。未分类桶行的 ＋ 优先复用共享根，否则调用
  `initializeDefault`（`ctx.workspaces.initializeDefault`，旧宿主缺方法解析
  undefined 走添加入口），成功后 adopt + 展开 + `startSession`，并在 Host
  工作区列表基线出现该 id 后重放 adopt/展开（防早到 adoption 被 reconcile
  剪掉）；失败只 console.warn + 短暂 Toast。重命名冲突按 Workspace 身份排除
  目标自身，不比较显示标题。设计见
  `docs/plan/2026-09-28-ungrouped-default-workspace-design.md`。
- 默认工作区会话分型：侧栏标题「工作区 / 对话」瞬态切换，分别保留搜索词和滚动位置。
  `deriveChatScope` 识别默认根与日期下的工作会话。项目侧栏与完整面板在计算最近使用
  名额前排除它们；树派生保留完整成员关系再过滤，不把对话漏进未分类桶，也不传
  `ForestView.workRoot` 生成旧虚拟目录。归档工作区视图仍可恢复已归档的根。
  对话按最后更新时间分日平铺；新建对话与此视图的 Cmd/Ctrl+N 走共享根。
  工作会话从「对话」或未分类桶菜单创建；流程为 Host RPC `work-session/prepare`
  （`src/host/work-session.ts`，Host 本地日期/`HH:mm`，目录
  `<root>/<date>/<sessionId>`）→ 客户端 `workspaces.create({path})` →
  `sessions.create({workspaceId, sessionId})`（`sessionId` 由客户端预生成）。
  `workRoot` 是信封可选字段（Host/Client 校验、旧 Host 用
  `groupExpansion` 的 `__enhanced_workspace_work_root__:` 前缀兼容编码）。
  Host RPC 只接受已登记工作区路径作为 `root`（fallback 目录先经
  `workspaces.create` 登记），避免把任意绝对路径变成 mkdir 目标。
  失败回滚已登记工作区并 Toast；标题占位 `HH:mm`（或路径 sessionId），会话
  首个非空标题出现后自动 rename 一次，用户改名后不再覆盖。设计见
  `docs/plan/2026-12-22-default-session-workspace-design.md`。
- 跨 Tab 任务状态：侧栏标题的两个 Tab 都显示各自的任务状态点
  （待处理 / 运行中 / 出错 / 已完成），当前 Tab 也持续显示状态汇总；
  悬停或聚焦任一 Tab 显示状态明细浮层，点击 Tab 仍只切换视图。统计由
  `deriveTabSessionStatus` 分别按两个 Tab 的任务范围聚合：对话 =
  `deriveChatScope` 的会话，工作区 = 其余顶层会话（含未分类）；排除归档会话、
  归档/缺失工作区、空白与子代理来源行；子代理运行提升父会话为运行中；
  搜索、标记筛选与归档会话可见性不改变计数。空闲时无额外 UI，不写持久化。
  `TabStatusHint` 的浮层为 `aria-hidden`，Tab 的 `aria-label` 携带完整状态
  摘要；`data-dsh-enhanced-workspace="tab-status"` / `"tab-status-popover"`
  是稳定测试标记。
- 工作区整理工具（Tool Center）：宿主 `LayoutService` 是排布信封唯一写入者，
  浏览器用 `layout/load` / `layout/save`（整份信封 + `expectedRevision` CAS）/
  `layout/wait`，旧 `save` 拒绝；工具通过 `LayoutService.mutate` 改同一信封。
  单个工具组 id `enhanced-workspace`（默认 `on-demand`），工具名
  `workspace_layout_ls` / `workspace_sessions_list` / `workspace_sessions_read` /
  `workspace_layout_edit` / `workspace_create` / `workspace_move_sessions` /
  `workspace_move_code`，全部 `host: 'independent'`、默认 `on-demand`。
  真实写入需配置 `workspaceRoots`（默认空即禁用）；`workspace_create` 只建
  空工作区；move 两个工具可目标已有工作区；`workspace_move_sessions` 同时迁移
  归属与 `cwd`（live `workingDirectory.set` / 冷 `sessionPersistence.relocate`，
  已在目标工作区但 cwd 仍旧的会话也会修正；目标主目录必须可用）；三个真实写入工具各自审批、各自进程内回滚，没有跨工具事务、
  没有 plan 工具/planId、没有持久化 write journal/崩溃恢复。工具定义按宿主
  ToolDefinition 结构直接注册，不引入 `@deepseek-ai/dsh-tools` 类型，避免其
  ambient session 声明与客户端 `Context.sessions` 合并冲突。宿主半仍
  `inject` `connection` + `tools`，无连接服务的 headless 宿主不加载本插件。
  客户端读取会话目录一律走 `sessionWorkingDirectory`：优先
  `projectionValues.workingDirectory`（live 会话迁移只追加
  `workspace-root/change`，header `cwd` 保持原项目不变），缺失时回退
  header `cwd`（冷会话 `relocate` 改写 header）；子工作区分组、仓库分组、
  搜索与 probe 范围都不得直接读 `summary.cwd`。
  DSH-better-terminal 已适配 live `workspace-root/change`：重新解析工作区并
  清理/重建旧 PTY 绑定；本插件不直接改终端插件状态，只通过 cwd 迁移事件联动。
  设计见
  `docs/plan/2027-01-02-workspace-organizer-tools-design.md`。
