import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createInterface } from "node:readline";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

export interface TunnelOptions {
  /** Shell command for the ACP agent, e.g. "dsh --profile acp". Spawned once per WS connection. */
  agentCmd: string;
  /** Working directory of the agent; dsh treats it as the workspace root. */
  cwd: string;
  /** Bearer token the gateway must present on `WS /acp`. */
  token: string;
  /** Extra env for the agent process (merged over process.env). */
  env?: NodeJS.ProcessEnv;
  /** Sink for agent stderr and tunnel diagnostics. Defaults to process.stderr. */
  log?: (line: string) => void;
}

/**
 * HTTP server exposing:
 *   GET /health -> 200 {"ok":true}
 *   WS  /acp    -> one agent process per connection; WS text frame <-> one stdin/stdout NDJSON line.
 *
 * Invariants:
 * - At most one live connection. A second upgrade gets 409 (one agent per sandbox).
 * - WS close kills the agent; agent exit closes the WS with 1011.
 * - The tunnel never parses JSON-RPC: it is engine-agnostic by construction.
 */
export function createTunnelServer(opts: TunnelOptions): Server {
  const log = opts.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  const wss = new WebSocketServer({ noServer: true });
  let active: WebSocket | null = null;

  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    res.writeHead(404).end();
  });

  server.on("upgrade", (req, socket, head) => {
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (new URL(req.url ?? "/", "http://x").pathname !== "/acp") return reject(404, "Not Found");
    if (!isAuthorized(req, opts.token)) return reject(401, "Unauthorized");
    if (active) return reject(409, "Conflict");
    wss.handleUpgrade(req, socket, head, (ws) => {
      active = ws;
      ws.once("close", () => {
        if (active === ws) active = null;
      });
      bridge(ws, opts, log);
    });
  });

  server.on("close", () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });

  return server;
}

function bridge(ws: WebSocket, opts: TunnelOptions, log: (l: string) => void): void {
  // `exec` so the agent replaces the shell and receives our signals directly.
  const child: ChildProcessWithoutNullStreams = spawn("/bin/sh", ["-c", `exec ${opts.agentCmd}`], {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  log(`[acp-tunnel] spawned pid=${child.pid} cmd=${JSON.stringify(opts.agentCmd)}`);

  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    if (line.trim() !== "" && ws.readyState === ws.OPEN) ws.send(line);
  });
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", (line) => {
    log(`[agent] ${line}`);
  });

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    // JSON-RPC messages are single-line JSON; strip any trailing newline the peer added.
    child.stdin.write(`${rawDataToString(data).replace(/\r?\n$/, "")}\n`);
  });

  let exited = false;
  child.on("exit", (code, signal) => {
    exited = true;
    log(`[acp-tunnel] agent exited code=${code} signal=${signal}`);
    if (ws.readyState === ws.OPEN) ws.close(1011, "agent exited");
  });
  child.on("error", (err) => {
    log(`[acp-tunnel] spawn error: ${err.message}`);
    if (ws.readyState === ws.OPEN) ws.close(1011, "agent spawn failed");
  });
  ws.on("close", () => {
    if (exited) return;
    child.stdin.end();
    child.kill("SIGTERM");
    setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, 3000).unref();
  });
}

function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function rawDataToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}
