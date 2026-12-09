import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { createApp } from "../src/app";
import type { GatewayConfig } from "../src/config";
import { redactUrl } from "../src/request-log.middleware";

const TOKEN = "hardening-token";
const LIMIT = 12;
let app: INestApplication;
let base: string;
let dir: string;
const lines: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "gateway-hardening-"));
  const config: GatewayConfig = {
    port: 0,
    host: "127.0.0.1",
    gatewayToken: TOKEN,
    encKey: randomBytes(32),
    databasePath: join(dir, "gateway.db"),
    sandboxDriver: "local",
    sandboxImage: "unused",
    localSandboxDir: join(dir, "sandboxes"),
    localTunnelCommand: ["node", "unused"],
    agentCmd: undefined,
    idleTimeoutMs: 60_000,
    corsOrigins: ["http://allowed.test"],
    rateLimitPerMin: LIMIT,
  };
  app = await createApp(config, { accessLog: (l) => lines.push(l) });
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("redactUrl", () => {
  test("hides token values and keeps the rest", () => {
    expect(redactUrl("/api/s/1/stream?token=secret&after=3")).toBe(
      "/api/s/1/stream?token=[redacted]&after=3",
    );
    expect(redactUrl("/api/s?after=3&token=secret")).toBe("/api/s?after=3&token=[redacted]");
    expect(redactUrl("/api/health")).toBe("/api/health");
  });
});

// Every request counts toward the per-client limit: the first three tests use 6 of LIMIT, the last exhausts it.
describe("HTTP hardening", () => {
  test("responses carry a request id (inbound ids are honoured, junk is replaced)", async () => {
    const generated = await fetch(`${base}/health`);
    expect(generated.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const kept = await fetch(`${base}/health`, { headers: { "X-Request-Id": "trace-1" } });
    expect(kept.headers.get("x-request-id")).toBe("trace-1");
    const junk = await fetch(`${base}/health`, { headers: { "X-Request-Id": "bad id" } });
    expect(junk.headers.get("x-request-id")).not.toContain("bad");
  });

  test("access log has one line per request and never contains the token", async () => {
    lines.length = 0;
    const res = await fetch(`${base}/providers?token=${TOKEN}`);
    expect(res.status).toBe(200);
    await expect.poll(() => lines.length).toBe(1);
    expect(lines[0]).toContain("GET /api/providers?token=[redacted] 200");
    expect(lines[0]).not.toContain(TOKEN);
  });

  test("security headers and CORS: only configured origins are allowed", async () => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: "http://allowed.test" } });
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://allowed.test");
    expect(ok.headers.get("access-control-expose-headers")).toContain("X-Request-Id");
    const other = await fetch(`${base}/health`, { headers: { Origin: "http://evil.test" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("requests over the limit get 429, including wrong-token guesses", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < LIMIT; i++) {
      statuses.push(
        (await fetch(`${base}/providers`, { headers: { Authorization: "Bearer x" } })).status,
      );
    }
    expect(statuses).toContain(429);
    const limited = await fetch(`${base}/providers`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(limited.status).toBe(429);
  });
});
