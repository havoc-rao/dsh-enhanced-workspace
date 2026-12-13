# 外部触发搜索契约（dsh-enhanced-workspace → 外部插件）

> 面向外部快捷键 / 命令插件（如 dsh-hotkey）。目标：让外部插件
> **驱动真实的搜索状态**（聚焦搜索框、写入/清空 query、拿到真实 input），
> 而不是猜 DOM 或模拟按键。
>
> 本仓库自己的 `focus.workspaceSearch` 已注册到 DSH 本体 `ctx.shortcuts`
> （默认未绑定；见 `src/client/search-hotkey.ts`），键帽提示也由浏览器从
> `ctx.shortcuts.catalog` 直接渲染（宿主 `ShortcutKeys` 原语），不再有
> `.hotkeyHint` slot，也不再依赖 dsh-hotkey。本文保留给第三方触发器：它们
> 仍可通过下面的镜像 / DOM 兜底驱动搜索。
>
> 实现位置：`src/client/contract.ts`（契约与句柄）、`src/client/index.tsx`
> （命令注册与 catalog 注入）、`src/client/Browser.tsx`（组件接入、镜像与
> 键帽提示）。
> 本文与代码同级维护；改契约先改这里。

## 0. TL;DR

| 路径 | 发现方式 | 取得的东西 | 适用 |
| --- | --- | --- | --- |
| **① window 镜像（首选）** | `window.__DSH_ENHANCED_WORKSPACE__` | `focusSearch()` / `setSearchQuery(q)` / `searchInput()` / `searchAvailable()` / `querySelector` / `railButtonSelector` | 无 React 访问的热键 action / 常驻集成 |
| **② DOM 兜底** | `[data-dsh-enhanced-workspace="search"]`（输入框）、`[data-dsh-enhanced-workspace="search-button"]`（折叠态 rail 按钮） | 原生 DOM 事件 | 极端兜底 / 镜像未安装前 |

推荐姿势：**① 优先，② 兜底**。
两条路径指向同一份 React 状态：`focus()` 与 rail 搜索按钮跑**同一段手势**
（`searchOnExpand` + `expandSidebar()`），折叠态下会自动先展开再落焦。

## 1. 快捷键提示（DSH 本体 catalog）

搜索框右缘的键帽提示不再由外部插件经 slot 渲染：

- 命令注册在 DSH 本体 `ctx.shortcuts`（`focus.workspaceSearch`，默认
  `defaults: {}` 即未绑定）；
- `index.tsx` 通过 `ctx.inject(['shortcuts'])` 把 `ctx.shortcuts.catalog`
  （`ObservableSnapshot<readonly ShortcutCatalogEntry[]>`）注入浏览器；
- `Browser.tsx` 用 `useShortcuts` 选中该命令的 catalog 行，行内 `keys` 交给
  宿主 `ShortcutKeys` 原语渲染；**命令未绑定（`keys` 为空）或服务缺席时
  不渲染任何元素**；
- 行内 `aria` 同时写到搜索输入框的 `aria-keyshortcuts`，随绑定变化刷新；
- 提示的显隐仍由搜索 owner 控制：有 query 或输入框获得焦点时隐藏。

外部插件若也需要展示该命令的键帽，应读取同一个
`ctx.shortcuts.catalog`（按 `id` 取行），不要依赖本插件的 slot；本插件不再
声明 `enhanced-workspace.workspace.search.hotkeyHint`。

## 2. 全局镜像

`Browser.tsx` 在挂载期间把搜索句柄镜像到：

```ts
window.__DSH_ENHANCED_WORKSPACE__ = {
  focusSearch(): void
  setSearchQuery(query: string): void
  searchInput(): HTMLInputElement | null
  searchAvailable(): boolean
  querySelector: '[data-dsh-enhanced-workspace="search"]'
  railButtonSelector: '[data-dsh-enhanced-workspace="search-button"]'
}
```

- 区域挂载时安装、卸载时**自动撤回**（StrictMode 重放安全；不会留下死句柄）。
- 常量：`SEARCH_GLOBAL_KEY = '__DSH_ENHANCED_WORKSPACE__'`、
  `SEARCH_INPUT_SELECTOR`、`SEARCH_RAIL_BUTTON_SELECTOR`、`SEARCH_ATTR` 等
  均在 `contract.ts` 导出，外部包同步字面量即可（跨 bundle 无共享类型）。

### 外部快捷键 action 示例（伪代码）

```js
// 第三方快捷键插件侧（本仓库不改第三方插件，仅示例其 run 的写法）
const SEARCH_GLOBAL_KEY = "__DSH_ENHANCED_WORKSPACE__";
const SEARCH_INPUT = '[data-dsh-enhanced-workspace="search"]';
const SEARCH_RAIL_BUTTON = '[data-dsh-enhanced-workspace="search-button"]';

function actFocusEnhancedSearch() {
  // 1) 镜像优先。
  const api = window[SEARCH_GLOBAL_KEY];
  if (api && typeof api.focusSearch === "function" && api.searchAvailable()) {
    api.focusSearch();          // 折叠态自动先展开，展开后落焦
    return true;
  }
  // 2) DOM 兜底：折叠态没有 input → 点 rail 搜索按钮（它跑同一手势），
  //    然后有界重试等待折叠动画结束、input 出现后聚焦。
  if (!document.querySelector(SEARCH_INPUT)) {
    const rail = document.querySelector(SEARCH_RAIL_BUTTON);
    if (rail instanceof HTMLElement) rail.click();
  }
  return waitForSearchInputAndFocus(); // 例如 100ms × 6 次的有界重试
}

function waitForSearchInputAndFocus() { /* ... */ }

// 可选：带预填查询版本
function actSearchEnhancedWorkspace(query) {
  const api = window[SEARCH_GLOBAL_KEY];
  if (api && api.searchAvailable()) { api.setSearchQuery(query); api.focusSearch(); return true; }
  if (!api && !document.querySelector(SEARCH_INPUT)) {
    document.querySelector(SEARCH_RAIL_BUTTON)?.click();
  }
  // DOM 提交：原型 value setter + input 事件（React 受控输入标准写法），
  // contract.ts 的 commitSearchQueryFromDom() 就是这段的参考实现。
  return waitForSearchInput().then((input) => {
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
    return true;
  });
}
```

## 3. DOM 兜底契约

| 元素 | 属性 | 说明 |
| --- | --- | --- |
| 宽态搜索输入框 | `data-dsh-enhanced-workspace="search"` + `aria-label={t('searchAria')}`（zh「搜索会话」/ en「Search sessions」） | `type="search"`；`aria-label` 随 locale 变，DOM 选择器用它之外的 data 属性 |
| 折叠态 rail 搜索按钮 | `data-dsh-enhanced-workspace="search-button"` + `aria-label={t('searchAria')}` | 点击 = 展开 + 落焦（与外部句柄同一手势） |

`type="search"` 不等于 `.searchInput`（CSS Modules 类名按构建哈希，**不可依赖**）。

## 4. 语义与不变量（外部可依赖）

- `focus()` / `focusSearch()`：折叠态 → 先 `expandSidebar()`，等滑入动画
  （`EXPAND_SLIDE_MS = 300ms`）后落焦；宽态 → 同样走该手势（`expandSidebar`
  对已展开是 no-op，300ms 后落焦——与 rail 按钮完全一致）。**没有**第二条
  聚焦路径，句柄与 rail 按钮不会漂移。
- `setQuery(q)`：只改 query（受控 state），聚焦与否由调用方决定；折叠态
  写入的值在展开后仍在。传 `''` 清空过滤。
- 未挂载 / 折叠：`available === false`，`input() === null`，
  `focus()` / `setQuery()` 是 **no-op**（不抛错）。
- 幂等 & 安全：句柄可跨折叠/展开持有；StrictMode 重放、区域重挂载后仍指向
  当前实例。
- 既有行为不回归：`DIRECTORY_FLOW_SLOT` 目录 flow、`searchOnExpand` 折叠手势、
  搜索过滤/空态、rail 两按钮行为均保持原样（组件 spec 覆盖）。

## 5. 验证

自动化（jsdom，`pnpm test`）：

- `tests/search-contract.spec.ts`（契约层）：key / DOM 常量字面量；未挂载
  句柄惰性（no-op / null / `available=false`）；DOM 兜底提交路径。
- `tests/search-hotkey.spec.ts`：核心命令形状（id / `defaults: {}` /
  regions / resolve）、`ctx.inject(['shortcuts'])` 的晚到/替换/HMR 生命周期、
  catalog source 的 attach/detach/通知与 `focus.workspaceSearch` 行选择。
- `tests/browser.client.spec.tsx` → `describe('external search trigger surface
  (owner handle + global mirror + DOM fallback)')`：宽态句柄 seed+focus 落到
  真实 input 与过滤；全局镜像与选择器常量；折叠态句柄触发 expandSidebar +
  折叠后落焦；DOM 提交 + rail 按钮展开；已绑定命令在输入框内渲染宿主
  `ShortcutKeys` 键帽并写 `aria-keyshortcuts`、未绑定不渲染空 seat、query /
  焦点隐藏；卸载撤回句柄 / 镜像。

手动（真实 DSH）：

1. `pnpm build && pnpm pack`，按仓库方式挂载进 profile，打开 web GUI。
2. 打开「设置 → 快捷键」，给「聚焦工作区搜索」分配一个组合，确认搜索框右缘
   出现对应键帽；清除绑定后键帽消失。
3. DevTools Console 执行：
   - `window.__DSH_ENHANCED_WORKSPACE__.focusSearch()` → 折叠态应先展开并聚焦输入框；
   - `window.__DSH_ENHANCED_WORKSPACE__.setSearchQuery('绘画')` → 树即时过滤；
   - `document.querySelector('[data-dsh-enhanced-workspace="search"]')` → 命中输入框。
4. 折叠态执行 `focusSearch()`，观察 rail → 宽态滑入 + 落焦。
