import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import type {
  GatewaySseEvent,
  ProviderView,
  SequencedEvent,
  SessionDetail,
  SessionView,
} from "@repo/shared";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { createApp } from "../src/app";
import type { GatewayConfig } from "../src/config";

const TOKEN = "test-gateway-token";
let app: INestApplication;
let base: string;
let dir: string;
const accessLines: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "gateway-e2e-"));
  const repo = resolve(__dirname, "../../..");
  const config: GatewayConfig = {
    port: 0,
    host: "127.0.0.1",
    gatewayToken: TOKEN,
    encKey: randomBytes(32),
    databasePath: join(dir, "gateway.db"),
    sandboxDriver: "local",
    sandboxImage: "unused",
    localSandboxDir: join(dir, "sandboxes"),
    localTunnelCommand: ["node", join(repo, "packages/acp-tunnel/src/index.ts")],
    agentCmd: `node ${join(__dirname, "fixtures/fake-acp-agent.mts")}`,
    idleTimeoutMs: 60_000,
    corsOrigins: ["http://localhost:5173"],
    rateLimitPerMin: 0,
  };
  app = await createApp(config, { accessLog: (l) => accessLines.push(l) });
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function api<T>(method: string, path: string, body?: unknown, token = TOKEN) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

/** Reads the SSE stream until `until` matches; returns the parsed frames. */
async function readStream(
  sessionId: string,
  until: (e: GatewaySseEvent) => boolean,
  lastEventId?: number,
): Promise<SequencedEvent[]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  const res = await fetch(`${base}/sessions/${sessionId}/stream?token=${TOKEN}`, {
    headers: lastEventId !== undefined ? { "Last-Event-ID": String(lastEventId) } : {},
    signal: ac.signal,
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const out: SequencedEvent[] = [];
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended early");
      buf += value;
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = frame.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue; // comment / heartbeat
        const e = JSON.parse(data.slice(6)) as SequencedEvent;
        const id = frame.split("\n").find((l) => l.startsWith("id: "));
        expect(id).toBe(`id: ${e.seq}`);
        out.push(e);
        if (until(e.event)) return out;
      }
    }
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

const turnEnded = (turnId: string) => (e: GatewaySseEvent) =>
  (e.type === "turn.completed" || e.type === "turn.error") && e.turnId === turnId;

describe("gateway HTTP API", () => {
  let provider: ProviderView;
  let session: SessionView;

  test("health is public; everything else needs the token", async () => {
    expect((await api("GET", "/health", undefined, "")).status).toBe(200);
    expect((await api("GET", "/providers", undefined, "")).status).toBe(401);
    expect((await api("GET", "/providers", undefined, "wrong")).status).toBe(401);
    expect((await api("GET", "/providers")).status).toBe(200);
  });

  test("providers: validation, create with masked key, update keeps the key", async () => {
    const bad = await api("POST", "/providers", {
      name: "x",
      driver: "deepseek",
      baseUrl: "nope",
      models: [],
    });
    expect(bad.status).toBe(400);

    const created = await api<ProviderView>("POST", "/providers", {
      name: "Fake",
      driver: "deepseek",
      baseUrl: "https://api.deepseek.com/",
      apiKey: "sk-0123456789abcdef",
      models: ["fake-small", "fake-large"],
      defaultModel: "fake-small",
    });
    expect(created.status).toBe(201);
    provider = created.body;
    expect(provider).toMatchObject({
      baseUrl: "https://api.deepseek.com",
      apiKeyMasked: "sk-****cdef",
      isDefault: true,
    });
    expect(JSON.stringify(created.body)).not.toContain("0123456789abcdef");

    const updated = await api<ProviderView>("POST", "/providers", {
      ...provider,
      name: "Fake 2",
      apiKey: undefined,
    });
    expect(updated.body).toMatchObject({ name: "Fake 2", apiKeyMasked: "sk-****cdef" });
  });

  test("sessions: create rejects unknown models, defaults to the provider's model", async () => {
    expect(
      (await api("POST", "/sessions", { providerId: provider.id, model: "nope" })).status,
    ).toBe(400);
    const res = await api<SessionView>("POST", "/sessions", { title: "Demo" });
    expect(res.status).toBe(201);
    session = res.body;
    expect(session).toMatchObject({ title: "Demo", model: "fake-small", sandboxStatus: "none" });
  });

  test("prompt streams over SSE; detail replays the stored turn", async () => {
    const res = await api<{ turnId: string }>("POST", `/sessions/${session.id}/prompt`, {
      text: "hello",
    });
    expect(res.status).toBe(202);
    const events = await readStream(session.id, turnEnded(res.body.turnId));
    expect(events.at(-1)!.event).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });

    const detail = await api<SessionDetail>("GET", `/sessions/${session.id}`);
    expect(detail.body.sandboxStatus).toBe("ready");
    expect(detail.body.turns).toHaveLength(1);
    expect(detail.body.turns[0]).toMatchObject({ userPrompt: "hello", status: "completed" });
    expect(detail.body.turns[0]!.assistantText).toContain("echo: hello");
    expect(detail.body.events.map((e) => e.seq)).toEqual(events.map((e) => e.seq));
  });

  test("Last-Event-ID resumes after the given seq", async () => {
    const detail = await api<SessionDetail>("GET", `/sessions/${session.id}`);
    const cut = detail.body.events[3]!.seq;
    const replay = await readStream(session.id, (e) => e.type === "turn.completed", cut);
    expect(replay[0]!.seq).toBe(cut + 1);
    expect(replay.map((e) => e.seq)).toEqual(
      detail.body.events.filter((e) => e.seq > cut).map((e) => e.seq),
    );
  });

  test("409 while a turn runs; cancel ends it", async () => {
    const { body } = await api<{ turnId: string }>("POST", `/sessions/${session.id}/prompt`, {
      text: "slow",
    });
    expect((await api("POST", `/sessions/${session.id}/prompt`, { text: "x" })).status).toBe(409);
    expect((await api("POST", `/sessions/${session.id}/cancel`)).status).toBe(204);
    const detail = await api<SessionDetail>("GET", `/sessions/${session.id}`);
    const events = await readStream(
      session.id,
      turnEnded(body.turnId),
      detail.body.events.at(-1)!.seq - 3,
    );
    expect(events.at(-1)!.event).toMatchObject({ type: "turn.completed", stopReason: "cancelled" });
  });

  test("empty prompt is rejected; unknown session is 404", async () => {
    expect((await api("POST", `/sessions/${session.id}/prompt`, { text: " " })).status).toBe(400);
    expect((await api("POST", `/sessions/nope/prompt`, { text: "x" })).status).toBe(404);
    expect((await api("GET", `/sessions/nope`)).status).toBe(404);
  });

  test("domain errors share the standard error body", async () => {
    const missing = await api<{ statusCode: number; message: string }>(
      "POST",
      "/sessions/nope/prompt",
      { text: "x" },
    );
    expect(missing.body).toMatchObject({
      statusCode: 404,
      message: expect.stringContaining("nope"),
    });
  });

  test("request bodies are validated: every problem is reported, wrong types are 400", async () => {
    const bad = await api<{ statusCode: number; message: string[] }>("POST", "/providers", {
      name: " ",
      driver: "nope",
      baseUrl: "ftp://x",
      models: [],
      defaultModel: "m",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toEqual(
      expect.arrayContaining([
        "name is required",
        'driver must be "deepseek" or "openai-compatible"',
        "baseUrl must be an http(s) URL",
        "models must be non-empty",
      ]),
    );
    const noText = await api("POST", `/sessions/${session.id}/prompt`, { text: 42 });
    expect(noText.status).toBe(400);
    const noBody = await api("POST", `/sessions/${session.id}/prompt`);
    expect(noBody.status).toBe(400);
    expect((await api("POST", "/sessions", { title: 1 })).status).toBe(400);
  });

  test("delete removes the session and its sandbox", async () => {
    expect((await api("DELETE", `/sessions/${session.id}`)).status).toBe(204);
    expect((await api("GET", `/sessions/${session.id}`)).status).toBe(404);
    expect((await api<SessionView[]>("GET", "/sessions")).body).toEqual([]);
  });
});
