# Gateway 重启后 Stop 所有 Orphan Sandbox，不重新连接

`DockerSandboxBackend` 创建容器时会打上 `cloud-harness.session=<sessionId>` 标签。Gateway 启动时：

1. 列出所有带该标签的 Sandbox，全部 Stop；
2. 数据库里状态不是 stopped/error 的 Session 改为 Stopped；
3. 还在运行的 Turn 标记为 Failed（`gateway_restart`）。

MVP 不尝试重新连接仍在运行的 Agent。旧连接上正在执行的 RPC 已经丢了，重连后的状态没法和 Event Log 对上。Agent Session 本身不丢，下次 Prompt 时通过 Resume 接回（见 ADR-0008）。
