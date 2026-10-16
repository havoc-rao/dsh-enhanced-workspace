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

## 生命周期与失败

- 关闭侧栏、页面隐藏和卸载均释放订阅/轮询；恢复可见后重新订阅。
- 服务替换和工作区 session/cwd 改绑均隔离消费端旧代际，迟到结果不能恢复旧徽标。旧式 getter 在 provider registry 描述符身份改变时也隔离旧代际；推送模式由服务提供方隔离 provider 代际，消费端保留 listener，不在 registry 通知后重复拆建刚开始握手的 WebSocket。
- 错误清除旧摘要并显示未知/读取失败，不伪造零终端。无会话工作区不请求。
- 明确 `code: DISCONNECTED` 且非 policy 拒绝的错误作为预期未连接状态：不打印 warning，按钮和悬浮卡显示“远程终端未连接 / 状态未知”，仍可显式打开终端面板。仅凭错误文案、镜像路径或通用 `UNAVAILABLE`/503 不作此推断；真实故障继续告警，诊断上下文显式包含 code/status/retryable。
- 未连接不阻止后续成功回调；旧服务继续原有读取节奏，推送服务仍由生产方重试，不新增轮询或自动连接。生产方重试耗尽（`RETRIES_EXHAUSTED`）仍是可诊断失败，不伪装为正常未连接；恢复受生产方生命周期约束，不承诺无限自动恢复。
- `status/statusCode` 为 401/403、`code` 为 FORBIDDEN/UNAUTHORIZED/PERMISSION_DENIED/ACCESS_DENIED/AUTH_REQUIRED 或 `retryable:false`，属于 policy 拒绝。旧服务该 scope 暂停周期请求，隐藏恢复也不清除暂停。
- `ctx` 的 `internal/service` 仅用于重新核对服务身份，不能当终端状态推送。可选服务 `subscribe` 的通知也不意味着实际 provider registry 变化：通过 `getTerminalProviders()` 返回的描述符身份列表比较后才清除 policy 暂停；无关 store 通知不重试。真正更换服务或 provider registry 后允许恢复。
- 新订阅服务收到 policy 错误后，由提供方管理权限门与当前观察者的恢复；消费端不设置额外永久 block、不周期重订阅、不降级成 getter 轮询，接受提供方经权限与代际校验后推送的恢复摘要。服务替换、改绑或关闭后旧 listener 的回调仍被消费端丢弃。

定向回归覆盖推送无 getter、双能力门、隐藏释放与恢复、权限暂停、无关 registry 通知、实际 registry 更换、服务替换、改绑以及晚到回调；原有多远程工作区 session/cwd 测试保持原样。
