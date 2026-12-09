# Gateway 与 Agent 之间只说 ACP v1 稳定版

Gateway 和 Agent 之间统一使用 ACP（Agent Client Protocol）v1 稳定版，不写 dsh 专用的插件，也不读取它的内部事件流。主流 Agent（dsh、Goose、Claude Code、Codex CLI、Gemini CLI）都支持 ACP，所以以后换 Agent 只需改沙箱镜像和 `ACP_AGENT_CMD`，Gateway 和前端不用动。

## Consequences

- 全仓锁定 `@agentclientprotocol/sdk` 的默认入口（`PROTOCOL_VERSION = 1`）。业务代码不得从 `/unstable` 或 `/experimental/*` 导入协议类型，唯一例外是传输层用的 `experimental/ws-client`。SDK 包本身的版本（2.x）和协议版本（v1）是两回事。
- ACP v1 没有 `session/set_model`。切换模型要从 `configOptions` 中找模型类选项，再调用 `session/set_config_option`，并原样回传选项的 `value`（dsh 的值是 JSON 编码的 `[routeId, modelId]`）。
- 前端渲染不能依赖某个 Agent 的具体输出。dsh 的 `tool_call.kind` 一律是 `"other"`，也不发 `diff` 内容。前端优先使用 ACP 标准内容，没有时再按 `title` + `rawInput` 推导。
