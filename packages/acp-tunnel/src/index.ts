#!/usr/bin/env node
import { createTunnelServer } from "./tunnel.ts";

const token = process.env.SANDBOX_TOKEN;
if (!token) {
  process.stderr.write("[acp-tunnel] SANDBOX_TOKEN is required\n");
  process.exit(1);
}

const port = Number(process.env.PORT ?? 3080);
const server = createTunnelServer({
  agentCmd: process.env.ACP_AGENT_CMD ?? "dsh --profile acp",
  cwd: process.env.ACP_CWD ?? process.cwd(),
  token,
});

server.listen(port, "0.0.0.0", () => {
  process.stderr.write(`[acp-tunnel] listening on :${port}\n`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
