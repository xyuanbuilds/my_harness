# Provider 凭据通过 Sandbox 环境变量注入

ACP 不负责传递模型厂商的 API Key 和 Base URL。所以 Provider 的凭据在 Gateway 里用 AES-256-GCM 加密保存（主密钥是 `PROVIDER_ENC_KEY`，没有就拒绝启动），拉起 Sandbox 时解密，作为进程环境变量（`DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL`）注入。Model 则通过 ACP 在 Handshake 时选定（见 ADR-0001）。凭据不能写进 `/workspace/.env`，否则恶意仓库可以篡改端点地址、窃取密钥。

## Consequences

- **已知风险**：Sandbox 里的 Agent 能读到 API Key。根本解决办法是由 Gateway 代理模型调用，Sandbox 只拿短期令牌，暂缓到后续版本。
- `openai-compatible` 这种 Provider Driver 同样走 dsh 的 DeepSeek 路由，所以要求端点兼容 OpenAI 的 chat 接口，并提供同名模型。只有 `baseUrl` 不是官方地址时才注入 `DEEPSEEK_BASE_URL`。
- Docker 重启停止的容器时会沿用旧的环境变量。修改 Provider 后，已经 Stop 的 Sandbox 仍然用旧凭据，要等 Destroy 后重建才会更新。
