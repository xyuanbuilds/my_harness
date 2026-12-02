import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { WebSocket } from "ws";
import { createTunnelServer } from "../src/tunnel.ts";

const fixture = fileURLToPath(new URL("./fixtures/echo-agent.mjs", import.meta.url));
const TOKEN = "test-token";

let server: ReturnType<typeof createTunnelServer>;
let base: string;
const logs: string[] = [];

beforeEach(async () => {
  logs.length = 0;
  server = createTunnelServer({
    agentCmd: `node ${fixture}`,
    cwd: tmpdir(),
    token: TOKEN,
    log: (l) => logs.push(l),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

function connect(token = TOKEN): WebSocket {
  return new WebSocket(`ws://${base}/acp`, { headers: { authorization: `Bearer ${token}` } });
}

function nextMessage(ws: WebSocket): Promise<unknown> {
  return once(ws, "message").then(([data]) => JSON.parse(String(data)));
}

describe("acp-tunnel", () => {
  test("GET /health returns ok", async () => {
    const res = await fetch(`http://${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test("bridges WS frames to agent stdin and stdout lines back", async () => {
    const ws = connect();
    await once(ws, "open");
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }));
    expect(await nextMessage(ws)).toEqual({
      echo: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    ws.close();
  });

  test("spawns the agent in the configured cwd", async () => {
    const ws = connect();
    await once(ws, "open");
    ws.send('"cwd"');
    expect(await nextMessage(ws)).toEqual({ cwd: realpathSync(tmpdir()) });
    ws.close();
  });

  test("forwards agent stderr to the log sink", async () => {
    const ws = connect();
    await once(ws, "open");
    ws.send('"cwd"');
    await nextMessage(ws);
    expect(logs).toContain("[agent] echo-agent ready");
    ws.close();
  });

  test("rejects a wrong token with 401", async () => {
    const ws = connect("nope");
    const [, res] = await once(ws, "unexpected-response");
    expect(res.statusCode).toBe(401);
  });

  test("rejects a second concurrent connection with 409", async () => {
    const first = connect();
    await once(first, "open");
    const second = connect();
    const [, res] = await once(second, "unexpected-response");
    expect(res.statusCode).toBe(409);
    first.close();
  });

  test("closes the WS with 1011 when the agent exits", async () => {
    const ws = connect();
    await once(ws, "open");
    ws.send('"exit"');
    const [code] = await once(ws, "close");
    expect(code).toBe(1011);
  });

  test("accepts a new connection after the previous one closed", async () => {
    const first = connect();
    await once(first, "open");
    first.close();
    await once(first, "close");
    await new Promise((r) => setTimeout(r, 50));
    const second = connect();
    await once(second, "open");
    second.send("1");
    expect(await nextMessage(second)).toEqual({ echo: 1 });
    second.close();
  });
});
