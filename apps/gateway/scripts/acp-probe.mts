// Manual ACP probe against a running sandbox (INIT.md §7 Milestone 2).
//   node scripts/acp-probe.mts [ws://127.0.0.1:3080/acp] [prompt text]
// Env: SANDBOX_TOKEN (default "t"); RESUME_SESSION_ID to call session/resume instead of session/new.
// Without a prompt it only runs initialize + session/new (or resume).
import { client, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { createWebSocketStream } from "@agentclientprotocol/sdk/experimental/ws-client";
import WebSocket from "ws";

const url = process.argv[2] ?? "ws://127.0.0.1:3080/acp";
const promptText = process.argv[3];
const token = process.env.SANDBOX_TOKEN ?? "t";

const log = (label: string, value: unknown) =>
  console.log(`\n=== ${label}\n${JSON.stringify(value, null, 2)}`);

const app = client({ name: "acp-probe" })
  .onNotification(methods.client.session.update, ({ params }) => {
    const u = params.update;
    const text =
      "content" in u && u.content && typeof u.content === "object" && "text" in u.content
        ? u.content.text
        : undefined;
    console.log(
      `[update] ${u.sessionUpdate}${text !== undefined ? ` ${JSON.stringify(text)}` : ""}`,
    );
    if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")
      log(u.sessionUpdate, u);
  })
  .onRequest(methods.client.session.requestPermission, ({ params }) => {
    log("request_permission (auto-allow)", params);
    const allow =
      params.options.find((o) => o.kind === "allow_once") ??
      params.options.find((o) => o.kind === "allow_always");
    return allow
      ? { outcome: { outcome: "selected", optionId: allow.optionId } }
      : { outcome: { outcome: "cancelled" } };
  });

const stream = createWebSocketStream(url, {
  WebSocket: WebSocket as never,
  headers: { Authorization: `Bearer ${token}` },
});

await app.connectWith(stream, async (ctx) => {
  const init = await ctx.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  log("initialize", init);

  const resumeId = process.env.RESUME_SESSION_ID;
  const session = resumeId
    ? {
        sessionId: resumeId,
        ...(await ctx.request(methods.agent.session.resume, {
          sessionId: resumeId,
          cwd: "/workspace",
          mcpServers: [],
        })),
      }
    : await ctx.request(methods.agent.session.new, { cwd: "/workspace", mcpServers: [] });
  log(resumeId ? "session/resume" : "session/new", session);

  if (!promptText) return;
  const t0 = Date.now();
  const result = await ctx.request(methods.agent.session.prompt, {
    sessionId: session.sessionId,
    prompt: [{ type: "text", text: promptText }],
  });
  log(`session/prompt (${Date.now() - t0}ms)`, result);
});
process.exit(0);
