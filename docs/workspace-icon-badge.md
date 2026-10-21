# 工作区目录图标 badge

增强侧栏声明 `enhanced-workspace.workspace.iconBadge`（`single` / `root`）。
这是插件自有 hole，不重声明被遮蔽的官方 workspaceIcon 槽位。

## Owner props

```ts
{
  workspaceId: WorkspaceId
  path: string
  expanded: boolean
  size: number // 当前为 10 CSS px
}
```

- `path` 是当前行工作区的实际目录，不是当前会话 cwd 或全局选中机器。
- 内置工作区行、最近工作区行和 fileTreeUi 框架工作区行共用同一组件。
- 虚拟分组目录、仓库组头和无工作区账户的 bucket 不提供 badge。
- 本插件保留 16px 原目录图标，badge 定位右下角，向右/下各延伸 3px。
  容器不接受指针事件，不改变行布局与展开、拖拽、多选行为。
- 无 occupant 或 occupant 返回 null 时只显示原图标，不保留额外布局空间。

## 协作

`dsh-remote` 是该 single hole 唯一 occupant，负责只读解析每行路径的稳定
remote binding：普通远程渲染 server 图标，本地/无法确认不渲染。
识别不应建立 SSH、启动隧道或触发 Git 探测。

Dev Tunnel 特化由 `dsh-devtunnel-ssh` 的可选 Cordis 客户端服务提供：

```ts
// ctx.get('devtunnelWorkspaceIcon')
{
  protocolVersion: 1,
  renderIcon({ size }: { size: number }): ReactNode
}
```

remote 在已确认 carrierKind=devtunnel 时调用服务；服务缺失、不兼容或卸载
回退普通 server 图标。DevTunnel 插件复用已有 currentColor tunnel SVG，
不另占同一 badge hole。插件间不做客户端 runtime value import。
