# Gateway 运行时只有一个模块：SessionRuntime

最初的设计把 Gateway 分成 `acp`、`session`、`stream`、`sandbox` 四个模块。但其中 `StreamHub` 只是转发一下，没有自己的逻辑；而 ACP 客户端和会话模块共用同一组状态（Sandbox 是否就绪、有没有正在运行的 Turn、当前的 Agent Session），拆开后双方都得了解对方的规则。

最后合并成一个模块：`SessionRuntime`（`prompt / cancel / subscribe / destroy / close`），Controller 只依赖它。Lazy Boot、Handshake、单 Turn 互斥、Seq 分配与持久化、权限自动放行、Idle Reaping、Orphan Sandbox 清理，都藏在这个接口后面。

只留两个可替换的接口，并且各自都有两种真实实现：

| 接口             | 生产实现               | 测试/本地实现                                                 |
| :--------------- | :--------------------- | :------------------------------------------------------------ |
| `SandboxBackend` | `DockerSandboxBackend` | `LocalProcessSandboxBackend`（直接在宿主机起 Tunnel，无隔离） |
| `ACP_AGENT_CMD`  | `dsh --profile acp`    | `fake-acp-agent`（按剧本输出，不消耗模型额度）                |

`ProviderModule` 和运行时没有共享状态，单独保留。

## Consequences

测试只通过 `SessionRuntime` 的接口进行，组合本机进程 Sandbox 和假 Agent，不 mock ACP SDK 的内部。
