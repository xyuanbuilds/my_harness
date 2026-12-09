# Gateway 只通过网络访问 Sandbox，并经由通用 Tunnel

大多数 ACP Agent 只会用 stdio 通信，而云沙箱只能对外开放网络端口。因此我们在 Sandbox 里放了一个与 Agent 无关的 Tunnel（`packages/acp-tunnel`）：它提供 `GET /health` 和 `WS /acp`，校验 Sandbox Token 后拉起 Agent 子进程，把 WebSocket 消息逐行转给子进程的 stdin/stdout。

Gateway 与 Sandbox 之间只有这两个端点，再加上启动时注入的环境变量。**不允许**挂载宿主机目录，也不允许用 `docker exec` 下发指令。这样同一个镜像不用改就能换到任何 Sandbox Backend（Docker、E2B、Daytona、K8s），只需要为新平台实现一个 `SandboxBackend`。

## Consequences

- 用 `vp pack` 把 Tunnel 打包成单个文件，镜像里不需要整个 monorepo 的 `node_modules`。
- 停止后重新启动的 Docker 容器会沿用最初的环境变量，所以 Sandbox Token 必须存进数据库（`sessions.sandbox_token`），否则 Gateway 重启后就连不上这些容器。MVP 阶段明文存储，因为它只在本机内网使用。
