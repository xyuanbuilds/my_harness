# 只靠 Sandbox 隔离：关闭 dsh 自带的命令沙箱，自动放行权限请求

dsh 默认在 `workspace-write` 模式下执行命令，依赖 bubblewrap 或 Landlock。但这两者在 `CapDrop: ALL` 的容器里起不来，结果每条命令都先失败一次，模型再自己申请更高权限，浪费调用，行为还取决于模型怎么判断。所以镜像里设置 `DSH_PERMISSION_MODE=danger-full-access`，只把容器当作隔离边界：非 root 用户、`no-new-privileges`、2 CPU / 2GB / 256 个 PID。

Gateway 的 ACP Client 自动放行 `session/request_permission`：按选项的 `kind` 选 `allow_once` 或 `allow_always`，不写死选项 ID。dsh 在这种模式下已经不会发权限请求了，保留这段处理是为了兼容其他 Agent。

## Consequences

- Agent 在 Sandbox 里拥有全部权限，所以能访问 Gateway 的人等于能在宿主机的容器里执行任意命令（见 ADR-0011）。
- 以后要做人工审批，需要把 dsh 的审批策略改回 `ask`，并让 Gateway 把权限请求挂起，等前端确认。
