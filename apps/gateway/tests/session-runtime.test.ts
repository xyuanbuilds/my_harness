import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GatewaySseEvent, SequencedEvent } from "@repo/shared";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { openDatabase, type Db } from "../src/db/database";
import { sessions, turns } from "../src/db/schema";
import { createSessionRuntime } from "../src/runtime/default-session-runtime";
import { LocalProcessSandboxProvider } from "../src/runtime/local-process-sandbox-provider";
import { TurnInProgressError, type SessionRuntime } from "../src/runtime/session-runtime";

const repo = resolve(__dirname, "../../..");
const TUNNEL = ["node", join(repo, "packages/acp-tunnel/src/index.ts")];
const AGENT_CMD = `node ${join(__dirname, "fixtures/fake-acp-agent.mts")}`;

let db: Db;
let baseDir: string;
let sandboxes: LocalProcessSandboxProvider;
let runtime: SessionRuntime;

async function setup(opts: { idleTimeoutMs?: number } = {}) {
  runtime = await createSessionRuntime({
    db,
    sandboxes,
    launchEnv: async () => ({ ACP_AGENT_CMD: AGENT_CMD }),
    idleTimeoutMs: opts.idleTimeoutMs,
    healthTimeoutMs: 10_000,
  });
}

function createSession(id = "s1", model = "fake-small") {
  const now = Date.now();
  db.insert(sessions)
    .values({ id, title: "t", providerId: "p", model, lastActiveAt: now, createdAt: now })
    .run();
  return id;
}

/** Collects events after `afterSeq` until `until` matches one (inclusive). */
async function collect(
  sessionId: string,
  until: (e: GatewaySseEvent) => boolean,
  afterSeq = 0,
  timeoutMs = 15_000,
): Promise<SequencedEvent[]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const out: SequencedEvent[] = [];
  try {
    for await (const e of runtime.subscribe(sessionId, afterSeq, ac.signal)) {
      out.push(e);
      if (until(e.event)) return out;
    }
    throw new Error(`timed out; got ${JSON.stringify(out.map(describeEvent))}`);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

const turnEnded = (turnId: string) => (e: GatewaySseEvent) =>
  (e.type === "turn.completed" || e.type === "turn.error") && e.turnId === turnId;

function describeEvent({ event: e }: SequencedEvent): string {
  if (e.type === "sandbox.lifecycle")
    return `lifecycle:${e.status}${e.message ? `(${e.message})` : ""}`;
  if (e.type === "acp.session_update") return `update:${e.update.sessionUpdate}`;
  if (e.type === "turn.completed") return `completed:${e.stopReason}`;
  if (e.type === "turn.error") return `error:${e.code}`;
  return e.type;
}

function messageText(events: SequencedEvent[]): string {
  return events
    .map(({ event: e }) =>
      e.type === "acp.session_update" &&
      e.update.sessionUpdate === "agent_message_chunk" &&
      e.update.content.type === "text"
        ? e.update.content.text
        : "",
    )
    .join("");
}

async function runTurn(sessionId: string, text: string, afterSeq = 0) {
  const { turnId } = await runtime.prompt(sessionId, text);
  const events = await collect(sessionId, turnEnded(turnId), afterSeq);
  return { turnId, events, names: events.map(describeEvent) };
}

beforeEach(() => {
  db = openDatabase(":memory:");
  baseDir = mkdtempSync(join(tmpdir(), "runtime-test-"));
  sandboxes = new LocalProcessSandboxProvider({ baseDir, tunnelCommand: TUNNEL });
});

afterEach(async () => {
  await runtime?.close();
  for (const { sandboxId } of await sandboxes.listOwned()) await sandboxes.destroy(sandboxId);
  rmSync(baseDir, { recursive: true, force: true });
});

describe("SessionRuntime", () => {
  test("first prompt lazily boots the sandbox, then streams the turn", async () => {
    await setup();
    const sid = createSession();
    const { turnId, names, events } = await runTurn(sid, "hello");

    expect(names).toEqual([
      "turn.started",
      "lifecycle:creating",
      "lifecycle:booting",
      "lifecycle:acp_handshaking",
      "lifecycle:ready",
      "update:agent_thought_chunk",
      "update:tool_call",
      "update:tool_call_update",
      "update:agent_message_chunk",
      "update:usage_update",
      "completed:end_turn",
    ]);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(messageText(events)).toContain("echo: hello (turn 1");

    const row = db.select().from(turns).where(eq(turns.id, turnId)).get()!;
    expect(row).toMatchObject({ status: "completed", stopReason: "end_turn", userPrompt: "hello" });
    expect(row.assistantText).toContain("echo: hello");
    expect(db.select().from(sessions).where(eq(sessions.id, sid)).get()!.sandboxStatus).toBe(
      "ready",
    );
  });

  test("later turns reuse the live connection", async () => {
    await setup();
    const sid = createSession();
    const first = await runTurn(sid, "one");
    const second = await runTurn(sid, "two", first.events.at(-1)!.seq);

    expect(second.names.filter((n) => n.startsWith("lifecycle"))).toEqual([]);
    expect(messageText(second.events)).toContain("echo: two (turn 2");
  });

  test("rejects a second prompt while a turn is running", async () => {
    await setup();
    const sid = createSession();
    await runtime.prompt(sid, "slow");
    await expect(runtime.prompt(sid, "again")).rejects.toBeInstanceOf(TurnInProgressError);
    await runtime.cancel(sid);
  });

  test("cancel stops a running turn with stopReason cancelled", async () => {
    await setup();
    const sid = createSession();
    const { turnId } = await runtime.prompt(sid, "slow task");
    await collect(sid, (e) => e.type === "acp.session_update");
    await runtime.cancel(sid);
    const events = await collect(sid, turnEnded(turnId));

    expect(events.map(describeEvent).at(-1)).toBe("completed:cancelled");
    expect(db.select().from(turns).where(eq(turns.id, turnId)).get()!.status).toBe("cancelled");
  });

  test("cancel during boot skips the prompt", async () => {
    await setup();
    const sid = createSession();
    const { turnId } = await runtime.prompt(sid, "hello");
    await runtime.cancel(sid);
    const names = (await collect(sid, turnEnded(turnId))).map(describeEvent);

    expect(names).toContain("lifecycle:ready");
    expect(names).not.toContain("update:agent_thought_chunk");
    expect(names.at(-1)).toBe("completed:cancelled");
  });

  test("subscribe resumes after a given seq without gaps or duplicates", async () => {
    await setup();
    const sid = createSession();
    const { events: all } = await runTurn(sid, "hello");
    const cut = all[4]!.seq;

    const replay = await collect(sid, (e) => e.type === "turn.completed", cut);
    expect(replay.map((e) => e.seq)).toEqual(all.slice(5).map((e) => e.seq));

    // Live tail continues from the same subscription point.
    const { turnId } = await runtime.prompt(sid, "next");
    const live = await collect(sid, turnEnded(turnId), all.at(-1)!.seq);
    expect(live[0]!.seq).toBe(all.at(-1)!.seq + 1);
  });

  test("selects the session's model through session/set_config_option", async () => {
    await setup();
    const sid = createSession("s1", "fake-large");
    const { events } = await runTurn(sid, "hi");
    expect(messageText(events)).toContain('model ["fake","fake-large"]');
  });

  test("auto-grants permission requests", async () => {
    await setup();
    const sid = createSession();
    const { events } = await runTurn(sid, "permission please");
    expect(messageText(events)).toBe("permission: allow-once");
  });

  test("idle sandboxes are stopped and resumed with context on the next prompt", async () => {
    await setup({ idleTimeoutMs: 300 });
    const sid = createSession();
    const first = await runTurn(sid, "one");
    const stopped = await collect(
      sid,
      (e) => e.type === "sandbox.lifecycle" && e.status === "stopped",
      first.events.at(-1)!.seq,
    );
    expect(db.select().from(sessions).where(eq(sessions.id, sid)).get()!.sandboxStatus).toBe(
      "stopped",
    );

    const second = await runTurn(sid, "two", stopped.at(-1)!.seq);
    expect(second.names).toContain("lifecycle:ready");
    expect(second.names).not.toContain("lifecycle:ready(context_reset)");
    expect(messageText(second.events)).toContain("(turn 2"); // agent-side history survived
  });

  test("agent crash fails the turn; the next prompt recovers the session", async () => {
    await setup();
    const sid = createSession();
    const crash = await runTurn(sid, "crash now");
    expect(crash.names.at(-1)).toBe("error:sandbox_disconnected");

    const next = await runTurn(sid, "after", crash.events.at(-1)!.seq);
    expect(next.names.at(-1)).toBe("completed:end_turn");
    expect(messageText(next.events)).toContain("(turn 2");
  });

  test("dispose destroys the sandbox", async () => {
    await setup();
    const sid = createSession();
    await runTurn(sid, "hello");
    const { sandboxId } = db.select().from(sessions).where(eq(sessions.id, sid)).get()!;
    await runtime.dispose(sid);
    expect(await sandboxes.listOwned()).toEqual([]);
    expect(existsSync(join(baseDir, sandboxId!))).toBe(false);
  });

  test("startup reconciles state left by a crashed gateway", async () => {
    const sid = createSession();
    db.update(sessions).set({ sandboxStatus: "ready" }).where(eq(sessions.id, sid)).run();
    db.insert(turns)
      .values({ id: "t1", sessionId: sid, userPrompt: "x", status: "running", createdAt: 1 })
      .run();

    await setup();

    expect(db.select().from(sessions).where(eq(sessions.id, sid)).get()!.sandboxStatus).toBe(
      "stopped",
    );
    expect(db.select().from(turns).where(eq(turns.id, "t1")).get()!.status).toBe("error");
    const [e] = await collect(sid, () => true);
    expect(describeEvent(e!)).toBe("error:gateway_restart");
  });

  test("prompting an unknown session throws", async () => {
    await setup();
    await expect(runtime.prompt("nope", "x")).rejects.toThrow(/not found/);
  });
});
