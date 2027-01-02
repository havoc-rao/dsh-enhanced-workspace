# 加强版工作区（dsh-enhanced-workspace）— 开发状态跟踪

> 本文件是开发进度的唯一权威记录（每轮工作开始先读这里，结束更新这里）。
> 设计与需求定稿见 `docs/plan/2026-09-04-plugin-mode-design.md`。
> （原 Host 方案文档 `enhanced-workspace-plan.md` 已废弃删除，设计文档 §1 保留
> 其转向背景一句话。）

## 大目标

以**独立插件**（不修改 DSH 本体）替换内置 `WorkspaceBrowser`：遮蔽
`sidebar.workspaces`（priority -1），提供 ① 目录树（嵌套 ≤6 层、删除提升、
同级重名、拖拽、深度/环守卫）② 最近使用模块（仅保留最近 **5** 个 dir，
行 = 工作区行形态可展开会话列表但不显示计数、底部 border 分隔，时间戳
**只在发送新 query 时更新**，展开状态与树行**互不联动**）③ 持久化（插件
store 信封经宿主半 `/enhanced-workspace` RPC 通道落盘
`~/.dsh/storages/dsh-enhanced-workspace.json`，localStorage 仅作同源兜底；
另含 Host 平铺顺序最小移动集 reconcile）。仓库形态与门禁参照 DSH-better-sidebar（双通道 client bundle、
purity gate、挂载冒烟、jsdom 组件 spec）。

## 工作区整理工具（2027-01-02，已落地）

设计见 `docs/plan/2027-01-02-workspace-organizer-tools-design.md`。

- **Host 权威排布**：新增 `src/host/layout-service.ts`；浏览器改为
  `layout/load` / `layout/save`（整份信封 + `expectedRevision` CAS）/
  `layout/wait`，旧整份 `save` 拒绝；工具走 `LayoutService.mutate`。
  浏览器侧过期保存回读当前快照，工具修改通过长轮询刷新侧栏。
- **Tool Center 工具组**：单个 `enhanced-workspace`，默认 `on-demand`，7 个工具：
  `workspace_layout_ls` / `workspace_sessions_list` / `workspace_sessions_read` /
  `workspace_layout_edit` / `workspace_create` / `workspace_move_sessions` /
  `workspace_move_code`，全部 `host: 'independent'`。
- **真实写入**：`workspace_create` 只建空工作区；`workspace_move_sessions`
  同时迁移归属与 cwd 到目标工作区主目录（live/冷会话分别走
  `workingDirectory.set` / `sessionPersistence.relocate`，已在目标但 cwd
  仍旧的会话也会修正）；`workspace_move_code` 只移真实目录。三个工具各自经
  `tools/pre-execute` 强制审批（宿主按参数预检生成摘要）、各自进程内回滚；
  没有 plan 工具/planId、没有跨工具事务、没有持久化 journal/崩溃恢复。
  真实写入需配置 `workspaceRoots` 白名单，未配置时只读/虚拟排布可用。
- **验证**：`pnpm test` 916/916 通过（新增 `host-layout-service`、
  `host-layout-rpc`、`host-workspace-tools` 及浏览器 revision 刷新用例）；
  `pnpm typecheck` 的本仓库源码/测试无错误，但当前工作树链接的
  `../dsh-command-palette` 有未提交改动导致 4 个 `exactOptionalPropertyTypes`
  错误；`tsdown` 双通道 bundle 构建通过（`pnpm build` 的 tsc 阶段同样被该
  外部链接包阻断）。

## 当前进度（2026-09-04）

### 已完成（里程碑摘要）

- **P1 脚手架 + 接入**：双通道 bundle（`lib/client.js` + `client-registry.js`）、
  slots 遮蔽注册（priority -1，自持 store/inject/locale/registrant）、
  发布清单市场合规（三字段无 cordis、无生命周期脚本）、挂载手测通过
  （`dsh plugin add link:…` → bundle 协调 + `--dump-config` 可见 insert 行）。
- **P2 数据面**：`model.ts` 纯函数全集（树 CRUD/守卫/提升、`treeOrder` /
  `orderDeltas` reconcile、森林/flat/最近派生、`retainLiveKeys` 清账、
  `restoredState` / `isPersistedViewState` 信封恢复、`relativeTime` 后台记录）；
  动作全部走 model 校验；`tests/harness/runtime-client.ts` 桥接真实 store
  引擎。
- **P2.5 持久化（宿主落盘）**：发现桌面端 webserver 每次启动端口随机
  （`port: 0`），Chromium 按 origin（含端口）分桶 localStorage —— 旧
  persist 方案重启即丢树（leveldb 佐证：55281/59136/59216 三个 origin 各
  一份数据）。改为宿主半 `src/host/storage.ts` 严格校验（双向账目、深度
  ≤6、环守卫、1 MiB 上限）+ 原子写（tmp+rename）入 `<dsh-home>/storages/`，
  `/enhanced-workspace` 通道（loopback 权威）两端共享字面量
  （`src/shared/persistence.ts`）防漂移；浏览器挂载时一次性 restore
  （仅当树仍为初始态，且以 restore 时刻为准——会话已建目录则跳过），
  300ms 防抖写回；localStorage 降级为兜底。
- **P3 交互面**：
  - 区头（视图切换/添加/搜索）+ 目录/工作区行菜单 + 对话框（新建/重命名/
    删除提升/移动到…）；
  - 最近使用需求定稿：上限 5、工作区行形态（可展开/行菜单/新建会话）、
    时间戳仅新 query 更新（`observeSessionActivity` 观测 `updatedAt` 推进，
    点击/打开不再 touch）、UI 不展示计数与相对时间、独立展开键
    `recent:<id>`（前缀键随工作区清账）；
  - 会话排序策略：`orderBy` updated（活动倒序，默认）/ manual（账号顺序）；
  - 拖拽状态机（`drag.ts` 纯函数 + HTML5 DnD 接线：目录行正中 = 移入末尾、
    行上/下边 = 在目录行自己位置插入、行间 = 锚点插入、自拖 noop、环/深度
    守卫非致命）；
  - 圆角同步：行的 current-session wash 与拖拽指示器（dropBefore/After/On）
    统一读取行级 `--dsw-row-radius`（全树统一 8px，folder 行同步为
    workspace·session 常规 hover 的圆角），任何状态不改变行的 fillet
    （Browser.module.css）；
  - 状态复刻（内置 parity）：会话行 `StateDot`（running 像素追逐 loading
    动画 / pending warning / completed done / 空闲与 blank 无点）、dir 级
    loading 同步（`containsCurrent` 的目录/工作区/最近行图标点亮业务蓝，
    无论展开与否——会话被收起时 father dir 链逐层保留标记）。
  - **当前会话高光修复**：`dirActive` 去掉 `expanded` 门——工作区/目录行
    只要含当前会话即带 wash + 点亮图标，收起整条链时标记逐层不熄灭
    （`dirActive` 单参；组件 spec 补「收起链逐层标记」用例）。
  - **Hover 卡片（内置 ui-workspace 复刻）**：复用 `HoverCard` 原语（右侧
    定位/驻留延迟/复制反馈，平台模块表内，purity gate 放行）。工作区行卡片
    = 标题 + 完整路径 + 绝对创建时间 + 点击卡片复制路径（复制标签走字典）；
    会话行卡片 = 标题 + 相对时间 + 实时状态行（pending 明细/子代理计数/
    running/completed/idle）+ 文件域（输入源/输出源，列表 `name | path`
    与目录树双模切换、「其余 {n} 个文件」展开、文件行点击标记观察）。
    纯派生 `recentFileList` / `recentFileTree` 从内置 tree.ts 移植入
    model.ts（8 例单测）；内容组件入 `src/client/HoverCards.tsx`；
    行菜单打开时 disabled 抑制卡片（内置 parity）。组件 spec 4 例 +
    e2e hover 断言（顺手修了 e2e：新版首启欢迎是 Modal mask，老
    onboardingOverlay 选择器已删不掉）。已知差异（README Known
    Limitations 已记）：卡片宽度用原语默认 244px（内置会话卡片 300px 依赖
    ui-primitives 0.1.2 未发布的 `width` prop）；无 host-description 注入，
    路径不做 `~` 缩写。
- **P4 收尾**：组件 spec（jsdom + 真实 store 引擎 + fixture 快照）、
  `scripts/e2e-mount.sh` + `playwright.config.ts` + `tests/e2e/mount.e2e.ts`
  （scratch DSH_HOME + 官方 CLI 挂载 + 无头渲染断言，需本机 `dsh` +
  chromium）、`.agents/notes/enhanced-workspace.md`、README/设计文档同步。
- **交互补充：Cmd/Ctrl+N 新建会话快捷键**：与工作区行内 + 按钮同效——
  命中键（meta/ctrl + N、无修饰键、非自动重复）时，取当前会话所在工作区
  （无则最近工作区，再无可回退内置 New Session 视图），展开该会话组并
  `startSession(workspaceId)`。监听器挂浏览器根组件（`window` keydown，
  ref 持最新闭包、mount 一次注册/卸载清理）；作用域即浏览器区挂载期
  （侧边栏收成 rail 时由 shell 的 rail 新建按钮兜底）。组件 spec 1 例
  覆盖：命中三态目标（当前会话工作区 → 最近工作区 → 无参），噪声键
  （裸 n / Cmd+Shift+N / Cmd+Alt+N / Cmd+J / repeat）不触发。
- **交互补充：浏览器区头「收起全部」**：区头右侧动作组新增 chevron-up
  收起按钮（`collapseEverything` 动作 = `collapseAll` 与 `collapseRecents`
  的并集）——一键折叠下方**两个模块**的全部展开行（最近使用行 + 目录树/
  未分组会话组），两组「显示其余 n 个」溢出随之一并复位；分节各自的收起
  按钮保持原语义。store 单测 1 例 + 组件 spec 1 例。
- **质量门**：`pnpm typecheck` 全绿；`pnpm test` 152/152（model 68 + drag 10 +
  store 10 + browser 38 + host-storage 19 + persistence 7）；`pnpm build`
  双通道通过（purity gate）；`pnpm test:mount` 实测通过（scratch DSH_HOME +
  官方 CLI 挂载 + 无头渲染，含 hover 卡片断言）。

### Git Worktree 模式（M1–M2 已完成，2026-09-10）

> **当前变更（2026-10-19）**：「未注册工作树」分组、计数与一键注册能力已移除，
> 不再作为当前功能或待办。Git 探测、已注册工作区的按仓库分组、hover 卡片
> 同仓库树列表及「在目标树继续…」保留；跨树「n 棵」小标不属于移除范围。
> 下列 M1–M3 记录保留当时的实现与验证事实，其中未注册树集合、分组、计数、
> 注册入口及相关复用说明均为**历史记录，已失效**，不是当前能力承诺。

设计与交互定稿见 `docs/plan/2026-09-10-git-worktree-mode-design.md`（v3：
**树归属 = 会话级**）+ 交互概念稿 `docs/git-worktree-ui-concept.html`。

- **M1 检测面**（`9fa3efd`）：`src/host/git.ts`（`.git` 上行 walk：
  main 目录 / `gitdir:` 文件 → linked / `modules/` → submodule；commondir、
  HEAD（分支/`@短sha` detached）、worktrees 枚举；mtime 签名 + 5s TTL 缓存；
  `parseWorktreePorcelain` exec 兜底）、`src/shared/git.ts`（wire 形状 +
  严格校验）、宿主 `git/probe` RPC（loopback，失败软降级）、
  `src/client/git-model.ts`（会话 cwd → 树绑定、聚合 pill 规则、subworkspace
  分组、未注册树集合、repo 分组派生）。
- **M2 视图层**（`033c42a` / `0531b98` / `2c71f49`）：`groupBy` 扩
  `'workspace' | 'repo' | 'flat'`（双端信封校验同步）；注入面 `probeGit`
  （通道调用）+ `continueInWorkspace`（= `ctx.workspaces.startSession`）；
  Browser 的 gitProbe 派生缓存（挂载 + focus 防抖刷新）；行内聚合 pill
  （单树分支 / 跨树「n 棵」/ 无 git 无 pill）；subworkspace 分组
  （按会话 cwd 树分组，单组自动平铺，`tw:` 键空间）；「按仓库分组」视图
  （repo 组行 + 无 git 工作区平铺 + 未注册工作树组一键注册）；
  工作区 hover 卡片 git 区（分支/角色/同仓库树）；行菜单「在目标树继续…」。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **195/195**（新增
  host-git 12 + git-model 9 + git-browser 6）；`pnpm build:dev` 双通道 +
  纯度门通过。
- **M3 剩余 → 远程镜像 git 标记已实装**（2026-09-10，本任务）：镜像工作区
  （`~/.dsh/remote-workspaces/…`，本地无 `.git`）的行 pill / hover 卡片改为
  联动 dsh-remote 同源端点 `GET /dsh-remote/git-workspace?local=<path>`
  —— 浏览器侧 `createRemoteGitSource`（按路径 memo + 5s TTL +
  `?refresh=1` 硬刷新，500/501 无凭据离线 / marker:null 非镜像 /
  isRepo:false / 畸形体 / 网络错全部静默无标记）；纯函数
  `overlayRemoteMarkers` 把 marker 合成本地 probe 之上的**虚拟 remote 树**
  （`role:'remote'`、root 按属主机器命名空间隔离），镜像根与镜内会话 cwd
  绑定之——行聚合 / subworkspace 分组 / 按仓库分组 / 未注册树 / 搜索全部
  零改动复用；行 pill `⎇ branch`（蓝色 accent，与 dsh-remote chip 一致；
  不显示脏/暂存计数——用户反馈「太占位置」「不需要展示这个数值」，悬停
  标题仅含 ↑↓ 同步）、hover 卡片远端 git 段（分支 / 同步 / 远端机器 / 远端
  路径）。与 dsh-remote 契约逐字段对齐（核实 lib/index.js 路由 + git-parse.js
  buildWorkspaceMarker）。本地非镜像工作区行为不变。改动：shared/git.ts、
  client/remote-git.ts（新）、contract/index、Browser/HoverCards/locales/CSS、
  tests remote-git 16 + remote-git-source 10 + git-browser 组件 4 例。
  验证：`pnpm typecheck` 0 错误、`pnpm test` **225/225**、`pnpm build`
  双通道 + 纯度门通过。
- **M3 剩余 → 分支 tag 撤出行，只留 hover 卡片**（2026-09-10，用户反馈）：
  工作区行右侧的 branch tag 全部移除——单树聚合 pill、远端镜像 `⎇ branch`
  pill（含其 ↑↓ 同步 tooltip）都不再渲染；分支 / 同步 / 机器 / 路径只出现在
  hover 卡片（本地 git 区 + 远端 git 段，原有呈现不动）。保留跨树「n 棵」小
  标（非分支信息）。死代码清理：`remotePillTitle` 与其单测移除、
  `.gitPillRemote` / `.gitRemoteBranch` CSS 类移除（`.gitRemoteGlyph` 保留，
  hover 卡片用）；subworkspace 组头 / 未注册树行的分支 pill 不属于「工作区
  行」，不变。验证：`pnpm typecheck` 0 错误、`pnpm test` 全绿、`pnpm
  build:dev` 双通道 + 纯度门通过。
- **M3 剩余**：`pnpm test:mount` 挂载冒烟复核（git 层）；README 已补 git 双
  条目（工作树层 + 远程镜像标记），en 版双语补全仍挂起；「整理到文件夹…」
  占位实装（M4 采纳动作）。

### 后续任务目标

- **P3 剩余**：会话拖拽（手动顺序编辑入口，`setSessionOrder` /
  `insertSessionBefore` 已就绪未接线）；rail 模式（窄宽度）两图标 +
  expandSidebar 请求。
- **P4 剩余**：逐文件覆盖率门；README 双语补全（en 版目前缺 Hover 卡片条目）。
- **发布准备**：`pnpm pack` + 挂载到现有 profile 手测（遮蔽生效、最近模块
  与目录树交互、拖拽、状态点、Host 顺序 reconcile、搜索/添加流程）。

### 工作区 / 会话统一引用拖动源（2026-10-04）

- 本插件只负责拖动源与侧栏树内移动，version 1 structured payload 保留
  kind/id/label/mention，供 workspace-chain 按 live kind/id 验证。
- 工作区 text/plain 与 workspace-chain workspaceReference(id,label) 逐字节一致：
  UTF-8 JSON `{id,label}` → 无 padding base64url → `@workspace-ref/`。
  空工作区仍可定位；工作区仅是定位 / 任务目标，不自动附带会话历史。
- 会话拖动保留 DSH canonical session mention 与标签转义，显式引用历史背景。
- 移除旧 window capture router、DOM composer 插入、悬浮 pill、专用 stash
  及其过期测试；移除 leaf 的主会话推导。composer 结构化 drop 统一由
  workspace-chain 接管，避免双重插入；侧栏树内排序 / 多选拖动不变。

### 目录/工作区同层穿插排列（unified children 账户）

- **需求**：原 `FolderRecord` 是两个独立有序账户（`folderIds` + `workspaceIds`），
  渲染固定「子目录在前、工作区在后」——目录与工作区无法同层交错（拖拽
  语义被迫「目录行上边 = 落到父级末尾」）。
- **数据面**：`FolderRecord.children: FolderChild[]`（`{kind:'folder'|'workspace',
  id}` 单一有序账户）取代双账户；`createFolderIn` / `deleteFolderIn`（整体
  子账户插回被删槽位）/ `moveFolderIn` / `moveWorkspaceIn`（锚点统一为
  `beforeChild`，可指向任意 kind）/ `adoptWorkspaceIn`（头插）/ `folderOfWorkspace`
  / `treeOrder`（按 child 顺序深度优先）/ `retainLiveKeys`（保位剪枝）全部
  迁移。派生层 `FolderNode.children+workspaceGroups` → 单一 `rows`（可交错），
  `ForestResult.folders+topLevel` → 单一 `topRows`；两条渲染路径（内置
  `FolderRow` 与 fileTreeUi v2 `folderRowModel`）按序渲染混合行。
- **拖拽**：目录行正中（'on'）= 移入该目录末尾；上/下边 = 在该目录行自己
  槽位插入（上 = 锚自己，下 = 锚下一个兄弟）；工作区行与目录行互为锚点
  （目录也可拖到工作区行前/后重排）；原「拖到目录行上边 → 父级末尾」的
  兜底语义删除，append 预览提示只对 'on' 触发。
- **信封兼容**：旧双账户信封仍可读（host `validateEnvelope` 与 client
  `isPersistedViewState` 双形状接受、逐记录互斥校验；父反查按各自形状
  解析），`restoredState` 边界迁移为 `children`（子目录在前、工作区在后，
  与旧渲染序一致，升级不重排）；应用态永远写回统一形状。信封结构改动
  已同步 host/storage.ts 与 client/model.ts 两侧校验（AGENTS.md 硬约束）。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **327/327**（新增
  穿插/迁移/互斥形状用例：deleteFolderIn 混合提升、moveFolderIn/
  moveWorkspaceIn kind 互锚、treeOrder/deriveFolderForest/filterForestByQuery
  交错序、isPersistedViewState/restoredState/host 校验双形状等 18 例）；
  `pnpm build` 双通道 + 纯度门通过。行为变更：目录行下边（原「移入」）与
  上边（原「父级末尾」）现在都是同层穿插。

### Hover 卡片床面跟随主题模块（2026-09-23）

- **问题**：hover 工作区/会话条目时的详情悬浮床使用的是 ui-primitives
  共享 `HoverCard` 原语（非本插件注册的组件），其 compact `.card` 床面
  两主题**都写死暗色** `--dsw-hovercard-bg: #2C2C2E`；而 95707ba 把卡片
  内容改成了宿主 `--dsw-alias-*` token —— 暗色主题恰好同色无感，亮色
  主题即「暗床 + 亮色文字」不可读（内置 ui-workspace 的卡片内容是写死
  亮色、与固定暗床配套，没有此问题）。
- **实装（零 DSH 改动）**：`HoverCards.tsx` 新增 `HoverCardSurfaceSync`
  组件，挂在四个 `HoverCard` 挂点的 `content` 内（工作区行 / 会话行 /
  fileTreeUi v2 label 槽 / folderRowModel label 槽）；内容即卡片直接子
  元素，sync 在 layout effect 里定位 parentElement（真正床面 = 原语
  `position:fixed` 的 `.card`，保守守卫防误伤），行内覆盖
  `--dsw-hovercard-bg` → `var(--dsw-alias-bg-layer-2, #2C2C2E)`（暗色值
  恰为原记录色 → 暗色观感逐像素不变，亮色自动浅色床面）+ 卡片 `color` →
  `var(--dsw-alias-label-primary, #FFFFFF)`（顺带修好复制反馈态：原语
  复制时把内容换成写死 `#FFFFFF` 的标签，亮色床面上原来不可见）。行内
  样式压过原语类声明；var() 间接引用在主题切换时实时重解析，无需监听
  `theme/change`；卡随出口卸载，无清理。无 alias token 的宿主回退原语
  固定色。**跟进（2026-09-23）**：用户反馈「left padding 有些太远」——
  卡内左内边距 16px 收紧到 12px（与上下一致；行内 `paddingLeft` 覆盖原语
  类声明，React 不 diff 持久；卡在行右缘时 16px 读起来像多余空隙），
  spec 断言同步，typecheck 0 错误 / 333 全绿 / 双形态几何 lane 通过。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **330/330**（新增 2 例：
  床面覆盖断言——模拟原语卡片（写死暗色 + position:fixed），断言行内
  token 生效、内容透传；非卡片父元素不误伤——spec 直接挂载内容时无覆盖）；
  `pnpm build` 双通道 + 纯度门通过。README Known Limitations 同步床面
  差异说明。

### Hover 卡片锚点对齐行盒子（2026-09-23）

- **问题**：用户反馈「hover box 没 top 对齐 row、没 right 对齐」。真机
  （provider+consumer 组合挂载）量得：fileTreeUi 行的 `HoverCard` 锚在
  框架 `rowLabel` 片段（flex:1 项，首层缩进实测 x=60..212、y=300），而
  非整行（x=12..268、y=293）：卡片 top 比行顶低 7px、left 比行右缘缩进
  48px。内置 ui-workspace 锚整行，所以无此问题；本地回退行（anchor 即
  行）几何本来正确。
- **实装（零 DSH / 零 provider 改动，纯消费方）**：`HoverCards.tsx` 新增
  `HoverRowAnchorSync`，包在四个 `HoverCard` 挂点的 anchor prop 外：
  - 守卫：root 的父链 `rowLabel → [role="treeitem"]` 才生效（本地回退行
    的父是普通容器，直接 no-op）；
  - 挂载时量 rowLabel 与行盒（getBoundingClientRect，天然适配任意缩进
    深度/行宽），给原语根 span 行内负外边距把锚点扩展到整行（卡片只读
    top/right：top=行顶、right=行右缘），等值 padding 把文字钉回原位；
  - 根 span 转 `pointer-events:none`，wrapper（真实 block 盒，
    `display:contents` 无命中面会让字符串锚点在文字外完全失效——工作区行
    因标题够宽侥幸可开）重新可命中：chevron/leading/trailing/actions 交互
    不受影响，卡片从行内任意位置悬停打开（事件冒泡到根 span 的
    pointer 处理）；
  - resize 时重测（侧边栏展开/收起）；行内样式 React 从不 diff，持久。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **333/333**（新增 3 例：
  负外边距/padding/PE 断言、回退行守卫 no-op、resize 重测；1 例既有
  sessionList 父链断言改 closest 适配新 DOM 层）；真机几何 lane
  `tests/e2e/hover-geometry.e2e.ts`（消费方 lane + provider+consumer 组合
  双形态都跑）：workspace/session 卡片 bed top == 行顶、left == 行右缘+8
  （±1px，内置 parity）。`pnpm build` 双通道 + 纯度门通过；mount lane
  4/4。README Known Limitations 同步锚点说明。

### Hover 卡片锚点动态重测（2026-12-17）

- **问题**：用户反馈工作区 hover 卡片「有时候左右会偏移一些」。对照
  `dsh-inputbar-replacement` 的右侧浮层（每次按 trigger/menu 的
  `getBoundingClientRect` 显式算 fixed left/top，随状态/滚动/resize 重算），
  本插件依赖 `HoverCard` 原语的 compact CSS anchor 定位，锚点是
  `HoverRowAnchorSync` 用负外边距扩出来的根 span。该扩展只在挂载与
  window resize 时量一次；而 fileTreeUi 的 `rowLabel` 是 `flex:1` 槽，
  hover 时框架把静息指示器 `display:none`（槽变宽），尾随 TODO / 收藏 /
  提权徽标、工作区终端 / git pill、行操作区出现或消失也会改变槽宽——锚点
  右缘随之失准，卡片左缘（anchor.right + 8）按差值左右漂移。
- **实装**：`HoverRowAnchorSync` 在行与 label 槽上挂 `ResizeObserver`，
  行上 `pointerover` 捕获阶段同步（先于原语 React 打开卡片，热组即时开卡
  也不使用旧几何），保留 window resize 兜底；其余负外边距 / padding /
  pointer-events 方案不变。新增组件 spec 覆盖槽 resize 与 pointerover 重测。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **804/804**。

### 会话行加载环移至行尾并排优先级（2026-12-19）

- **问题**：用户反馈会话行左侧的加载中 loading 环应改到 item 行右侧，并
  与其他图标整理优先级——loading 显示最高（最右位置）。
- **实装**：内置 `SessionRow` 与 fileTreeUi `sessionRowModel` 两条路径
  一致处理：`ongoing` 加载环不再进行首 16px 状态槽（槽位保留以对齐标题），
  改落行尾图标组最右侧，顺序为 TODO → 收藏 → 提权盾 → loading（最高
  优先级，最右）；hover 才显现的行菜单仍在其后。等待 / 完成 / 失败状态点
  保持行首状态槽不变。`rowBusyState` 补 `flex: none` 防止行尾被压缩。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **805/805**（内置与
  fileTreeUi 两条路径均新增 loading 位置与 TODO/收藏/loading 顺序断言）；
  `pnpm build:dev` 通过。

### 会话行标题与溢出按钮左对齐（2026-12-19）

- **问题**：用户反馈会话行标题比下方「显示其余 N 个」更靠右，要求会话 item
  左移与溢出按钮文字左对齐。
- **实装**：树内会话行左内边距改为溢出按钮文字列减去行内状态槽（16px）
  与 flex gap（6px）并加上按钮自身 8px 左内边距：常规行减 14px、子工作区
  分组行减 6px（该分组溢出按钮多缩进 8px）；内置与 fileTreeUi 两条路径共用
  `sessionRowPaddingLeft`。行首状态槽、引导线列与标题对齐保持不变，平铺
  列表沿用 CSS 回退缩进。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **805/805**（新增内置 /
  fileTreeUi / 子工作区三处 padding 与溢出按钮文字列对齐断言）；
  `pnpm build:dev` 通过。

### 会话行去掉行首状态槽、整体再左移（2026-12-19）

- **问题**：对齐溢出按钮后用户仍觉得会话块整体偏右；根因是行首仍保留
  16px 空状态槽 + 6px gap（22px），即便 loading 已移到行尾也持续占位。
- **实装**：所有会话状态点（等待 / 完成 / 失败 / loading）统一移到行尾
  图标组最右侧（TODO → 收藏 → 提权盾 → 状态点，loading 仍最高最右），
  删除行首 `.sessionStatusSlot` 与 `leading`/`leadingSlotWidth`；会话行
  左内边距改为父行标题列（workspace 标题列 = indent + 16px 图标 + 6px
  gap = +22px；subws 会话沿用 +16px 分组缩进后同样 +22px），溢出按钮
  margin 同步减去自身 8px 左内边距（`overflowButtonMarginLeft`）。标题
  与「显示其余 N 个」文字左对齐，平铺列表回退 32px 也随之更靠左。
  取代前两节的「行首状态槽保留 / 对齐」方案。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **805/805**（更新内置 /
  fileTreeUi / subws 的 padding、无行首槽与右侧状态点断言）；
  `pnpm build:dev` 通过。

### 目录行子工作区状态聚合标记（2026-09-29）

- **问题**：用户反馈「子 workspace 的工作状态没有同步到 father dir」。
  排查结论：**不是回归**——查遍全部历史（含分支/stash/旧备份），目录行的
  状态标记从未实现过：`FolderNode` 历来只有 `containsCurrent`（当前会话
  蓝色图标点亮，两条渲染路径完好且有 spec 锁定）与 `sessionCount`；
  折叠状态点（等待/工作中/完成）只挂在**工作区行**上（`b5d31aa` /
  `fc0f3cc` 的 collapsed-dir marker），目录行收起时其下任何工作状态都
  不可见。
- **实装（设计 = 目录行复刻工作区行的折叠标记，逐层聚合）**：
  - `model.ts`：新增 `mergeWorkspaceStatus`（逐键求和、不改输入）；
    `FolderNode` 增 `status: WorkspaceSessionStatus`；`buildFolder` 递归
    聚合**整棵子树**（子目录节点 + 工作区叶子的计数逐层上卷），collapsed
    目录在每一层 father dir 链都携带下面所有工作状态——与
    `containsCurrent` 链同构；
  - `Browser.tsx` 两条路径同款接线：回退 `FolderRow`（actions 槽位
    either/or：静止显示点、行 hover 让位给操作按钮，`!node.expanded`
    才显示）与服务路径 `folderRowModel`（`restingIndicator` 槽位，框架
    CSS 处理 hover 隐藏）；tooltip/sr-only 复用 `workspaceStatusLabel`
    （「n 个会话正在工作/等待处理/已完成」）；
  - `filterForestByQuery` 的 `...node` 展开自动透传 status，零改动。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **338/338**（新增 5 例：
  `mergeWorkspaceStatus` 单测、`deriveFolderForest` 子树逐层聚合 +
  空闲子树无计数、回退路径目录行标记全流程（聚合点/hover 二选一/状态
  翻转全绿计数）、服务路径 restingIndicator 聚合点）；`pnpm build`
  双通道 + 纯度门通过。README 状态复刻条目同步。

### 视图选项「筛选会话」对齐原生 ArchivedFilter（2026-12-12）

- **问题**：用户对照原生工作区视图选项指出，本插件的过滤区只有「已归档工作区」
  一项，缺少原生「筛选会话」的三态归档筛选（隐藏已归档 / 全部对话（显示已归
  档）/ 仅显示已归档）。插件此前始终隐藏归档会话，归档后既看不到也无法取消
  归档。
- **实装**：
  - `model.ts`：导出 `ArchivedFilter`（`'default' | 'show' | 'only'`）与
    `sessionVisible(session, current, archived, filter)`（原生 switch 语义，
    默认隐藏）；`ForestView.archivedFilter` 贯通 `deriveFolderForest` /
    `buildLeaf` / `deriveRecentWorkspaces`；`deriveFlat` 与
    `filterForestByQuery` 增加尾参；`SessionNode.archived` 标记归档行，归档行
    不产生完成提醒；`workspaceSessionStatus` 同样不计归档成员的完成提醒；
    「仅显示已归档」在森林派生里剪掉无归档会话的工作区与空目录。
  - 持久化：信封可选 `archivedFilter`（旧信封缺省 `'default'`），宿主
    `validateEnvelope` 与客户端 `isPersistedViewState` 同步；旧宿主精确键校验
    拒绝时沿用 `groupExpansion` 保留前缀（`__enhanced_workspace_archived_filter__:`
    + 模式）兼容写盘，读取解码并清理；store 新增 `setArchivedFilter`。
  - `Browser.tsx`：视图选项在「排序」后新增「筛选会话」三项（原生图标
    ArchiveOff / Queue / ArchiveCheck），`data-archived-filter` 供测试与定位；
    `filtering` 状态纳入 archived-only，空态区分工作区归档（没有已归档的
    工作区）与会话归档（暂无已归档会话 + 查看其他会话）；归档行灰显、
    `aria-description` / title 说明、禁止拖拽、点击不打开，行菜单切换
    「取消归档」→ `ctx.workspaces.unarchiveSession`（新增注入动作）；置顶快捷
    与仓库分组（内置 + fileTreeUi 两条路径）同步裁剪成员与工作区行；搜索跟随
    该筛选。
  - hover 卡片：归档行隐藏「空闲」行并追加「已归档」状态行（内置 parity）。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **753/753**（新增：模型三态
  可见性 / only 剪枝 / 搜索跟随 / 归档完成提醒抑制；组件菜单图标、显示归档
  行灰显与取消归档、仅归档空态与返回；store 恢复；宿主校验；旧宿主兼容编码
  往返）；`pnpm build:dev` 双通道通过。

### 会话行右侧图标与 hover 菜单拆分（2026-12-20）

- **问题**：用户反馈会话行右侧的「更多」菜单按钮虽然不可见，却仍在文档流里
  占着 24px + 6px 宽度，把 TODO / 收藏 / 状态点等常态图标挤到按钮左侧；要求
  常态下图标直接贴最右侧，更多按钮只在鼠标 hover 时出现，并按工作区右侧
  按钮的设计拆分。
- **实装**：内置 `SessionRow` 与 fileTreeUi `sessionRowModel` 两条路径都把
  TODO → 收藏 → 提权盾 → 状态点包进 `.sessionMarks` 行尾组（静态时
  `margin-right: 6px` 贴行尾）；会话行 `.rowActions`（含框架 compact 行的
  `rowActions` 槽）改为与工作区行一致的绝对定位悬浮按钮（`right: 6px`、
  `pointer-events: none`，hover / focus-within 才可点并显现），不再占用常态
  布局宽度。hover 时 `.sessionMarks` 让位到 `margin-right: 36px`，图标与菜单
  按钮并排分开、图标保持可见可点；无图标行只在 hover 时给 label 预留
  36px 文本右内边距。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **806/806**（新增内置与
  fileTreeUi 两条路径的行尾组 / 操作槽顺序断言，以及样式契约断言）；
  `pnpm build:dev` 通过。

### 会话行菜单跨分区串开（2026-12-22）

- **问题**：用户反馈点击会话行「更多」按钮时同时弹出两个相同菜单（截图中
  一个在按钮上方、一个在下方）。原因：同一工作区会同时出现在侧栏的多个
  分区（置顶 / 最近使用 / 全部），其会话行被重复渲染；fileTreeUi 服务路径
  把行菜单开关提升到 `ServiceGroupedView` 的 `openMenus`，但会话行键
  `sessionRowModel` 直接用了 `session.id`，同一会话在各分区副本共享同一键，
  点一处即让所有副本的 `RowMenu` 同时 `open`（各自锚定到自己的按钮）。
  工作区行菜单用 `leaf.key`（`pin:` / `recent:` / 裸 id 各自唯一）本就不串，
  仅会话行键漏了分区作用域。
- **实装**：`sessionRowModel` 新增 `menuScope`（所属行键），菜单键改为
  `${menuScope}\u0000${session.id}`；调用方分别传 `leaf.key`（工作区叶子，
  按分区唯一）、`subKey`（子工作区分组）与 `'flat'`（平铺列表）。内置回退
  路径的 `SessionRow` 本来就是每行本地 `useState`，无需改动。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test:local` **816/816**（新增
  fileTreeUi 回归用例：置顶工作区同时展开 pinned / recents 两份副本，点击
  recents 会话菜单只应出现 1 个 `role="menu"` 与 1 组菜单项）；`pnpm build:dev`
  双通道通过。

### 默认工作区兼容（2026-12-22）

- **问题**：DSH 已有首次使用默认工作区设计（启动时经
  `workspaces.initializeDefault` 创建语言中立的 `default-workspace`，展示面用
  `workspaceDisplayTitle` 本地化）；插件遮蔽 `sidebar.workspaces` 后没有接上：
  未分类桶标签硬编码英文 `Ungrouped`、没有新建默认工作区入口、默认工作区
  标题原样显示为 `default-workspace`，重命名对话框/搜索也不识别本地化标签。
- **实装**：
  - `model.ts`：`ForestView` 新增 `defaultWorkspaceLabel` /
    `ungroupedLabel`；`buildLeaf` 经官方 `workspaceDisplayTitle` 折叠默认标题
    （缺省保留存储标题）；`deriveFolderForest` 的未分类桶标签改用注入值
    （缺省仍为 `Ungrouped`）；`filterForestByQuery` 同时匹配存储标题与显示
    标题。最近使用、全部工作区、仓库分组与重命名预填均走同一显示值。
  - `Browser.tsx`：未分类桶行（内置 `LeafRow` 与 fileTreeUi `leafRowModel`
    两条路径）新增仅 ＋ 按钮，调用注入的 `initializeDefault`：成功则
    `adoptWorkspace` + 展开 + `startSession`，并等待 Host 工作区列表基线
    发布后重放 adopt/展开（避免早于基线的 adoption 被 reconcile 剪掉）；
    返回 `undefined`（不符合创建条件）回退区域添加入口；失败仅
    console.warn + 短暂 `Toast`（不伪造成功、不写盘）。`startSessionInDefault`
    带防重与卸载 abort。
  - `index.tsx` / `contract.ts`：新增注入动作 `initializeDefault(signal?)`；
    旧宿主缺少该方法时解析为 `undefined`，走添加入口回退。
  - `locales.ts`：`ungrouped` zh `未分类会话` / en `Uncategorized`；新增
    `defaultWorkspaceName` 与 `defaultWorkspaceFailed`。
  - 重命名冲突检查改为按 Workspace 身份排除目标自身，而非比较显示标题。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **826/826**（新增 model：
  默认标题本地化/缺省回退/搜索双匹配/最近使用标签；组件：默认工作区本地化
  显示与重命名预填、外部创建的工作区自动收编、未分类桶 ＋ 主路径与回退、
  失败提示、fileTreeUi 路径 ＋ 按钮）；`pnpm build:dev` 双通道通过。

### 默认工作区会话分型设计（草案，2026-12-22）

- **需求**：默认工作区里，非工作路径强相关的会话归到同一共享位置；需要
  工作路径（有产物文件等）的会话在默认根下按“日期 + 会话”创建独立目录。
- **已核对约束**：Session cwd 创建后不可变；工作区成员资格按 cwd 精确
  匹配；Host 创建会话时会自动 `mkdir(cwd)`；可预生成 `sessionId`；默认
  工作区 `initializeDefault` 仅首次使用可创建。
- **设计草案**：`docs/plan/2026-12-22-default-session-workspace-design.md`。
  已拍板：方案 A（创建时显式分型：轻会话共享默认工作区，工作会话建
  `<root>/<YYYY-MM-DD>/<sessionId>/`）、工作会话目录登记为工作区、默认根
  用默认工作区目录、树展示用虚拟日期分组；方案 B（预建目录 + 产物触发
  晋升）与方案 C（延迟创建）未采用。
- **后续已落地**：实现采用值见设计文档 §10.2；实现与验证见下一节。

### 默认工作区工作会话（2026-12-22）

- **实现**：
  - Host 新模块 `src/host/work-session.ts` + RPC `work-session/prepare`
    （`src/index.ts`）：校验绝对根与安全 sessionId，在
    `<root>/<Host 本地 YYYY-MM-DD>/<sessionId>/` 建目录，返回 canonical
    root/path、date 与 Host 本地 `HH:mm` 占位标题；共享 wire 形状在
    `src/shared/work-session.ts`。Host 端点只接受已登记工作区路径作为根
    （fallback 目录由客户端先 `workspaces.create` 登记）。
  - Client 注入新增 `prepareWorkSessionDirectory` 与 `createSession`；
    `Browser.tsx` 新增 `createWorkSession`：`workRoot` 为空时走
    `initializeDefault`，不可用时弹目录选择并持久化 fallback 根；预生成
    `session-<uuid>`，Host 准备目录 → `workspaces.create` → rename 占位标题 →
    `sessions.create({ workspaceId, sessionId })` → `open`。失败回滚工作区
    登记并 Toast；工作区列表基线晚到时重放 adopt + 展开。
  - 信封可选字段 `workRoot`（Host `validateEnvelope`、Client
    `isPersistedViewState`/`restoredState`/store、旧 Host
    `groupExpansion` 前缀兼容编码）；`restoredState` 保留 `workarea:` 前缀
    的虚拟文件夹展开键。
  - 模型 `ForestView.workRoot`：`deriveFolderForest` 在「全部」顶部派生
    `workarea:default` 虚拟文件夹，内含默认工作区行（轻会话）与
    `workarea:date:<date>` 日期文件夹（工作会话工作区）；这些工作区从常规
    目录树隐藏。默认工作区行带 `defaultWorkspace`，虚拟区内叶子带
    `locked`，工作会话叶子另带 `workSession`。行菜单与「全部」区头新增
    「新建工作会话」；未分类桶行新增同名菜单；虚拟文件夹行无行操作/不可拖拽，
    工作会话行不可拖出/移动且不渲染新建会话 ＋。
  - 标题：占位 `HH:mm`（或路径 sessionId），会话首个非空标题出现后自动
    rename 一次；用户手动改名后不再覆盖。`locales.ts` 新增
    `newWorkSession` / `workSessionFailed`。
- **验证**：`pnpm typecheck` 0 错误；`pnpm test` **841/841**（新增
  host-work-session 4（含 Host RPC 根校验）、host-storage `workRoot` 校验、model 虚拟分组/搜索/
  restore、browser 创建流程/fallback/虚拟组/标题同步、fileTreeUi 虚拟组、
  persistence 旧 Host 兼容）；`pnpm build:dev` 双通道 + 纯度门通过；
  `pnpm build` 生产构建通过；`pnpm test:mount` 4/4 通过。

## 关键约束备忘

- 不修改 DSH 本体（fork 零写入）；client bundle 不 value-import
  平台表之外的 @deepseek-ai 包（purity gate 硬挡）。
- 遮蔽形态限制（设计文档 §7）：logo 三槽位与 directory-flow 子槽位不可
  渲染（子槽位声明冲突）；目录树跨标签页 last-writer-wins（宿主文件
  同为 last-writer-wins）。
- 每次目录/视图变更后跑 Host 顺序 reconcile（失败仅 console.warn，
  插件树仍是显示权威）。
- 测试姿势：纯函数 node 直接断言；组件 spec 用 jsdom + 真实 store 引擎 +
  fixture 快照 + `[class*="…"]` 选择器（CSS module 哈希类名）；e2e 只经
  `pnpm test:mount` 跑（vitest 不收 `tests/e2e/**`）。
