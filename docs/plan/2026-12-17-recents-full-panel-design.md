# 完整最近使用列表（中央主面板）设计

> 2026-12-17。状态：已实现（用户拍板：入口用展开/全屏图标；工作区行点击直接打开
> 最近会话；完整页按时间分组并带搜索；不加 command palette 入口）。
>
> 2026-12-19 调整：工作区行（含 chevron、名称与路径）点击改为展开/收起会话，
> 不再跳转；跳转只由展开后的会话行触发，`+` 仍直接新建会话。
>
> 2026-12-20 调整：工作区行右侧的单一状态点改为平台 `Tag` 状态 chip
> （待审批 / 待处理 / 运行中 / 出错 / 已完成，仅显示非零项，hover 给出完整
> 计数文案）。

## 1. 目标

侧边栏「最近使用」只展示最近 5 个工作区（另有状态指示的工作区不受预算限制）。
用户需要查看更早的活跃工作区，但不想把完整列表塞进左侧栏：

- 在「最近使用」标题栏加一个「展开全部」图标按钮（列表图标，仅当完整列表比当前显示多时出现）。
- 点击后在 chatbox 所在的中央主区域显示完整列表；左侧栏保持原样。
- 完整列表按与侧边栏完全一致的 recency 排序，额外按本地日历分组
  （今天 / 昨天 / 过去 7 天 / 更早）并提供搜索。
- 不改变当前会话；打开会话后自动回到对话，返回或 Esc 也回到原对话。

## 2. 机制（不修改 DSH）

- DSH 的 `main` 是 keyed slot（中央面板，按 key 选择）；`ctx.layout.selectPanel(key)`
  切换中央面板且不改当前 Session，`selectPanel(null)` 回到 Conversation。
  现有 `plugins` / `schedules` / `jot` 都走这套。
- 插件注册自有 key：`dsh-enhanced-workspace/recents`。
- 打开会话走 `ctx.uiWorkspace.openSession`（内部会 `selectPanel(null)`，自动回到
  对话）；`+` 新建会话走 `startSession`。工作区行点击只切换本页展开状态，不跳转。
- 侧边栏入口只在 `openRecents` 注入可用时显示；`layout` 已加入插件 `inject`。
  `main` 槽位的类型声明在宿主 layout 包里，而该包不是本仓库直接依赖，因此用
  局部最小接口读取 `ctx.get('layout')` / `ctx.slots` 完成注册（运行时契约不变）。

## 3. 数据与状态

- 在 `apply()` 内创建**一个** `createEnhancedWorkspaceStore()`，同时传给
  `sidebar.workspaces` 和 `main` 两处注册（同为 root scope，slot 系统允许共享
  同一 store handle）。面板与侧边栏共享持久化视图状态（`archivedFilter`、
  `recentTouchById`、收藏/TODO、工作区归档等）；面板的搜索词与展开状态是本地
  瞬态，不写盘。
- 完整列表复用 `deriveRecentWorkspaces(activeList, sessions, state.recentTouchById,
  Infinity, view, archivedSessionIds, statuses)`：排序规则（`max(touch, 最新会话
  updatedAt, 工作区 createdAt)` 降序，id 兜底）、归档工作区排除、归档会话可见性
  全部与侧边栏一致。因为 `limit = Infinity`，不需要 retention / 状态保留逻辑。
- 面板渲染自己的展开状态：传入的 `view.groupExpansion` 为每个活跃工作区预置
  `recent:<id> = true`，让每个 leaf 的 `sessions` 一次填满，再由面板决定显示哪些。
- 搜索是本地纯函数：大小写不敏感匹配工作区标题、路径、可见会话标题；工作区命中
  保留全部会话，仅会话命中只保留命中的会话。搜索时命中行自动展开。
- 时间分组/搜索纯函数位于 `src/client/model.ts`：
  `recentsTimeBucket`、`groupRecentWorkspaces`、`searchRecentWorkspaces`。

## 4. 交互

- 侧边栏 header actions 顺序：已阅勾选、展开全部（`IconFlatListOutlineRegular`，
  tooltip `查看全部最近使用（共 N 个）`）、收起全部。按钮带稳定 DOM 标记
  `data-dsh-enhanced-workspace="recents-more"`，供关闭后恢复焦点。
- 中央页：返回对话按钮（Esc 也可关闭）、标题 + 总数、搜索框（打开时自动聚焦）。
- 分组按今天 / 昨天 / 过去 7 天 / 更早；每行显示工作区名、路径、状态 chip、
  TODO 标记、会话数、相对时间（hover 绝对时间）。
- 状态 chip 用平台 `Tag` 按 tone 着色（运行中 info / 待审批与待处理 warning /
  出错 danger / 已完成 success），每项显示短标签 + 计数，按 待审批 > 待处理 >
  运行中 > 出错 > 已完成 排列，只渲染非零项。待审批覆盖
  approval/escalation，待处理覆盖 plan-review/question，运行中/出错/已完成
  沿用 `sessionStatusDot` 的语义（已完成与出错仅计未读完成提醒）。chip 数据由
  `workspaceStatusChips(node.sessions)` 计算，使用面板预填充的可见会话，不随
  搜索过滤变化；无状态工作区不渲染 chip。
- 工作区行整行（chevron、图标、名称、路径与元信息）是一个按钮，点击展开/收起
  该工作区的会话列表，不跳转；chevron 只作展开状态指示。行尾 `+` 新建会话；
  没有可见会话的工作区展开后显示「暂无会话」，不会自动新建会话。
- 工作区行在其会话列表滚动时 sticky 吸顶（面板底色保持不透明），直到下一个
  工作区行把它顶走。
- 展开的会话行显示状态点、标题、TODO/收藏标记、相对时间；归档会话灰显、
  `aria-disabled`，点击不打开。
- 会话打开 → 自动回对话；返回/Esc → `selectPanel(null)` 后尽力把焦点
  还给侧边栏的展开按钮。

## 5. 涉及文件

- `src/client/RecentsPanel.tsx` / `RecentsPanel.module.css`：中央完整列表页。
- `src/client/SessionMarks.tsx`：从 `Browser.tsx` 抽出的收藏心形/TODO 标记，
  侧边栏与完整页共用。
- `src/client/contract.ts`：`RECENTS_PANEL_KEY`、`RECENTS_MORE_*`、
  `RecentsPanelInjected`、`EnhancedWorkspaceInjected.openRecents`。
- `src/client/index.tsx`：共享 store、`layout` 注入、`openRecents`/`closeRecents`、
  `main` 槽位注册。
- `src/client/Browser.tsx`：两套 recents header（内置行与 fileTreeUi 路径）接入入口。
- `src/client/model.ts`：时间分组/搜索纯函数与 `workspaceStatusChips` 状态聚合。
- `src/client/locales.ts`：中英文案。
- `tests/recents-panel.spec.ts`、`tests/recents-panel.client.spec.tsx`、
  `tests/browser.client.spec.tsx`：纯函数、组件行为、侧边栏入口。

## 6. 非目标

- 不把完整列表放进左侧栏，也不使用 `shell.overlay` 模态框。
- 不继承侧边栏的瞬态搜索词 / 标记筛选（它们生效时侧边栏 recents 本来就不渲染）。
- 不新增 command palette 入口；不改变 recents 的排序/时间戳更新语义。
- 不改侧边栏紧凑行的单状态点（仍为单点 + hover 计数），chip 只用于完整页。
