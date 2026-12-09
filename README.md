# Cloud Harness (MVP)

Domain language: [GLOSSARY.md](GLOSSARY.md). Architecture decisions: [docs/adr/](docs/adr/). Original design doc and implementation notes: [INIT.md](INIT.md).

```bash
pnpm --package=vite-plus@1.8.0 dlx vp install   # or install the global `vp` CLI
pnpm exec vp check                              # fmt + lint + typecheck
pnpm exec vp run -r test
pnpm exec vp run -r build
pnpm sandbox:build                              # requires Docker; builds cloud-harness/sandbox:dev
```

Run the gateway (after `vp run -r build` and `pnpm sandbox:build`):

```bash
cd apps/gateway
PROVIDER_ENC_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))") \
GATEWAY_TOKEN=dev node dist/main.js   # token is required; binds 127.0.0.1 only
```

Then start the workbench and open http://localhost:5173 (token: `dev`):

```bash
cd apps/web && pnpm exec vp dev    # proxies /api to the gateway on :3000
```

To try the UI without Docker or an API key, run the gateway with the local driver and the fake agent:
`SANDBOX_DRIVER=local ACP_AGENT_CMD="node $PWD/tests/fixtures/fake-acp-agent.mts"` (from `apps/gateway`, together with the variables above). API list: INIT.md §5.4.

| Path                  | Role                                                                                            |
| :-------------------- | :---------------------------------------------------------------------------------------------- |
| `packages/shared`     | Gateway ↔ Web contract (`SequencedEvent`, DTOs)                                                 |
| `packages/acp-tunnel` | WS ↔ stdio bridge inside the sandbox (implemented, tested)                                      |
| `apps/gateway`        | NestJS control plane: `SessionRuntime`, Docker/local sandbox providers, credentials, REST + SSE |
| `apps/web`            | React workbench: chat, trajectory inspector (diff / terminal), provider settings                |
| `docker/sandbox`      | Sandbox image (Node 24 + dsh 0.2.2-rc.5 + acp-tunnel)                                           |

## License

[MIT](LICENSE)
