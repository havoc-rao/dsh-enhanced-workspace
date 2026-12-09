# 工作区终端摘要消费协议

增强工作区只消费可选 `betterSidebar` 服务，不运行时导入其他插件，也不创建会话、连接远程机器或枚举终端。每个 scope 来自权威工作区 `sessionIds[0]` 与 `path`；历史冷会话和多个远程工作区保持各自 session/cwd，不替换成活动会话。

## 能力检测

基础协议要求 `features`（或 `getSnapshot().features`）包含 `workspaceTerminalSummary`，并同时存在 `getWorkspaceTerminalSummary` 与 `openTab`。

当还包含 `workspaceTerminalSummarySubscription` 且存在以下方法时，优先使用推送：

```ts
subscribeWorkspaceTerminalSummary(
  scope: { sessionId: string; cwd?: string },
  onSummary: (summary: WorkspaceTerminalSummary) => void,
  onError?: (error: unknown) => void,
): () => void
```

推送模式不调用一次性 getter，也不启动周期 getter/list。传输共享、后端订阅与重试由服务提供方管理。`getWorkspaceTerminalSummary` 公共接口仍保留，旧服务按 10 秒间隔兼容读取，同 scope 有在途请求时去重。

远程 provider 的 `list` / `subscribe` 必须是被动观察：只读本地已知受管终端状态，不获取 SSH pool、不租借 carrier、不创建 devtunnel。工作区存在、侧栏可见或悬停均不代表连接授权；显式创建/附着终端等主动操作才可按需连接。摘要与主动 PTY 不能共享重连预算，闲置观察不能触发远端重连。独立启动的共享隧道不因单个工作区闲置而被停止。

## 生命周期与失败

- 关闭侧栏、页面隐藏和卸载均释放订阅/轮询；恢复可见后重新订阅。
- 工作区列表增删或重排按 workspaceId/sessionId/cwd 增量协调：保留未改绑 scope 的订阅和摘要，只释放删除/改绑条目。每个 scope 独立令牌隔离迟到回调和在途 getter，避免新增会话改变列表时取消所有远程握手。
- 服务替换和工作区 session/cwd 改绑均隔离消费端旧代际，迟到结果不能恢复旧徽标。旧式 getter 在 provider registry 描述符身份改变时也隔离旧代际；推送模式由服务提供方隔离 provider 代际，消费端保留 listener，不在 registry 通知后重复拆建刚开始握手的 WebSocket。
- 错误清除旧摘要并显示未知/读取失败，不伪造零终端。无会话工作区不请求。
- 明确传输断开 `code` 且非 policy 拒绝的错误作为预期未连接状态：不打印 warning，按钮和悬浮卡显示“远程终端未连接 / 状态未知”，仍可显式打开终端面板。生产方 betterSidebar 的工作区目录 WebSocket 观察器对一切会重连的关闭都发 `TERMINAL_SUBSCRIPTION_DISCONNECTED`（`retryable:true`，附 `closeCode`：休眠/唤醒的 1006、宿主重启、背压 1013），消费端同时接受历史别名 `DISCONNECTED`；`TERMINAL_SUBSCRIPTION_ERROR`、`CLOSED`、通用 `UNAVAILABLE`/503 与仅含文案的错误不作此推断，真实故障继续告警，诊断上下文显式包含 code/status/retryable。
- 未连接不阻止后续成功回调；旧服务继续原有读取节奏，推送服务仍由生产方重试，不新增轮询或自动连接。生产方重试耗尽（`RETRIES_EXHAUSTED`）单独显示“终端状态暂不可用，自动重连已达上限”，保留面板入口，不推断 SSH 断开或进程退出。显式 401/403 优先按权限失败处理；仅 `retryable:false` 不将重连耗尽误判为权限错误文案，旧式 getter 仍遵守其停止重试要求。
- 侧栏摘要是被动观察，不代表连接意图。闲置工作区允许长期离线，`RETRIES_EXHAUSTED` 与预期未连接一样安静降级，不聚合或周期输出 warning；未知错误、权限失败、无效摘要仍保留诊断。主动打开终端后的操作失败由终端 UI 单独报告，不在此吞掉。恢复受生产方生命周期约束，不承诺无限自动恢复。
- `status/statusCode` 为 401/403、`code` 为 FORBIDDEN/UNAUTHORIZED/PERMISSION_DENIED/ACCESS_DENIED/AUTH_REQUIRED 或 `retryable:false`，属于 policy 拒绝。旧服务该 scope 暂停周期请求，隐藏恢复也不清除暂停。
- `ctx` 的 `internal/service` 仅用于重新核对服务身份，不能当终端状态推送。可选服务 `subscribe` 的通知也不意味着实际 provider registry 变化：通过 `getTerminalProviders()` 返回的描述符身份列表比较后才清除 policy 暂停；无关 store 通知不重试。真正更换服务或 provider registry 后允许恢复。
- 新订阅服务收到 policy 错误后，由提供方管理权限门与当前观察者的恢复；消费端不设置额外永久 block、不周期重订阅、不降级成 getter 轮询，接受提供方经权限与代际校验后推送的恢复摘要。服务替换、改绑或关闭后旧 listener 的回调仍被消费端丢弃。

定向回归覆盖推送无 getter、双能力门、隐藏释放与恢复、权限暂停、无关 registry 通知、实际 registry 更换、服务替换、改绑、两种断开 code（含 policy 优先）以及晚到回调；原有多远程工作区 session/cwd 测试保持原样。
