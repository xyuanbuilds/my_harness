// Scripted ACP agent for tests (INIT.md §8.1). Mirrors the event shapes dsh actually emits (§8.9):
// kind "other", tool name in `title`, args in `rawInput`, whole-block chunks, usage_update.
//
// The prompt text selects the script:
//   "slow ..."        thought, then wait until session/cancel -> stopReason "cancelled"
//   "permission ..."  ask session/request_permission, report the chosen optionId
//   "crash ..."       exit the process mid-turn
//   anything else     thought -> write tool call -> message "echo: <text> (turn N)" -> usage
// Sessions persist under <cwd>/.fake-agent so session/resume works across process restarts.
// FAKE_AGENT_RESUME=0 hides the resume capability; =fail advertises it but rejects every resume.
// Either forces a context reset on restart.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { AgentContext, SessionUpdate } from "@agentclientprotocol/sdk";

const stateDir = join(process.cwd(), ".fake-agent");
const stateFile = join(stateDir, "sessions.json");
mkdirSync(stateDir, { recursive: true });

type State = Record<string, { turns: number }>;
const load = (): State => {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8")) as State;
  } catch {
    return {};
  }
};
const save = (s: State) => writeFileSync(stateFile, JSON.stringify(s));

const cancelled = new Map<string, () => void>();
const modelOption = (current: string) => ({
  id: "model",
  name: "Model",
  category: "model" as const,
  type: "select" as const,
  currentValue: current,
  options: [
    { value: '["fake","fake-small"]', name: "fake-small" },
    { value: '["fake","fake-large"]', name: "fake-large" },
  ],
});
let currentModel = '["fake","fake-small"]';

async function send(client: AgentContext, sessionId: string, update: SessionUpdate) {
  await client.notify(methods.client.session.update, { sessionId, update });
}

const app = agent({ name: "fake-acp-agent" })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: "fake-acp-agent", version: "0.0.0" },
    agentCapabilities: {
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
      sessionCapabilities: process.env.FAKE_AGENT_RESUME === "0" ? {} : { resume: {} },
    },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, () => {
    const sessionId = randomUUID();
    const s = load();
    s[sessionId] = { turns: 0 };
    save(s);
    return { sessionId, configOptions: [modelOption(currentModel)] };
  })
  .onRequest(methods.agent.session.resume, ({ params }) => {
    if (process.env.FAKE_AGENT_RESUME === "fail" || !load()[params.sessionId])
      throw new Error(`unknown session ${params.sessionId}`);
    return { configOptions: [modelOption(currentModel)] };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    if (params.configId === "model" && typeof params.value === "string")
      currentModel = params.value;
    return { configOptions: [modelOption(currentModel)] };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    cancelled.get(params.sessionId)?.();
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const { sessionId } = params;
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const s = load();
    const entry = (s[sessionId] ??= { turns: 0 });
    entry.turns += 1;
    save(s);

    await send(client, sessionId, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: `thinking about: ${text}` },
    });

    if (text.startsWith("crash")) process.exit(1);

    if (text.startsWith("slow")) {
      await new Promise<void>((resolve) => {
        cancelled.set(sessionId, resolve);
        setTimeout(resolve, 30_000).unref();
      });
      cancelled.delete(sessionId);
      return { stopReason: "cancelled" };
    }

    let reply = `echo: ${text} (turn ${entry.turns}, model ${currentModel})`;
    if (text.startsWith("permission")) {
      const res = await client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { toolCallId: "perm-1" },
        options: [
          { optionId: "allow-once", name: "Allow", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      });
      reply = `permission: ${res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled"}`;
    }

    const toolCallId = `call-${entry.turns}`;
    await send(client, sessionId, {
      sessionUpdate: "tool_call",
      toolCallId,
      title: "write",
      kind: "other",
      status: "in_progress",
      rawInput: { file_path: "/workspace/out.txt", content: text },
    });
    await send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Created file" } }],
    });
    await send(client, sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: reply },
    });
    await send(client, sessionId, {
      sessionUpdate: "usage_update",
      used: 100 * entry.turns,
      size: 1000,
    });
    return { stopReason: "end_turn" };
  });

const stream = ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);
const conn = app.connect(stream);
process.stderr.write("fake-acp-agent ready\n");
await conn.closed;
process.exit(0);
