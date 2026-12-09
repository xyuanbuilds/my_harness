# ACP 连接由 Gateway 持有，浏览器只用 SSE

浏览器不直接通过 WebSocket 和 Sandbox 跑 ACP。Gateway 作为有状态的 ACP Client 持有连接，再通过 SSE 把事件推给浏览器。原因有三：

- ACP 是双向 RPC，Agent 会反向请求权限。如果连接绑在浏览器上，刷新页面或网络抖动都会让 RPC 挂起。
- Sandbox Token、Sandbox 的内网地址和 Provider 凭据都只留在 Gateway。
- SSE 的负载直接沿用 ACP 的 `SessionUpdate` 类型，不需要再定义一套。

## Considered Options

- 浏览器直接通过 WS 跑 ACP：被否决，原因见上。
- Gateway 和浏览器之间用 WebSocket：只有 Prompt 和 Cancel 需要从浏览器发往服务端，用 REST 就够了。SSE 的 `Last-Event-ID` 自带断线续传（见 ADR-0006）。

## Consequences

`EventSource` 不能设置请求头，所以 SSE 改用 `?token=` 传递 Gateway Token。部署到公网时必须放在 TLS 反向代理之后（见 ADR-0011）。
