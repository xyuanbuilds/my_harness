# 空闲时只 Stop 不 Destroy；重新拉起时先 Resume，失败就 Context Reset

Idle Reaping（默认 15 分钟没有 Turn）只 **Stop** Sandbox，不 **Destroy**。dsh 把 Agent Session 保存在 Sandbox 的文件系统里，Stop 后还在。下次 Prompt 拉起 Sandbox 后：

1. 如果 Agent 声明支持 `sessionCapabilities.resume`，就用原来的 Agent Session ID 调用 `session/resume`。
2. 不支持或者调用失败，就调用 `session/new`，也就是 **Context Reset**：通过 `sandbox.lifecycle` 事件（`message: "context_reset"`）通知前端，Workspace 里的文件仍然保留。

只有删除 Session 才会 Destroy。

## Considered Options

- **`session/load` 作为第二选择**：最初的设计里有这一步，但**不实现**。dsh 支持 resume、不支持 load；而 load 会把历史更新重新推送一遍，Gateway 还得识别并丢弃这批重复事件，以免写重。等接入只支持 load 的 Agent 时再加。
- **空闲时直接 Destroy**：更省资源，但每次都要 Context Reset，Workspace 也会丢失。

## Consequences

- Agent 进程崩溃但 Tunnel 还在时，下一次 Prompt 会建立新连接、拉起新的 Agent，再用 Resume 接回原来的 Agent Session。
- 跨 Stop 能恢复上下文，依赖 Agent 把会话写在 Sandbox 的文件系统里。换 Agent 时要重新验证这一点。
