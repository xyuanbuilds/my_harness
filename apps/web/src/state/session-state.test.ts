import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { GatewaySseEvent, SequencedEvent } from "@repo/shared";
import { describe, expect, test } from "vite-plus/test";
import { deriveBody, initialSessionState, reduceEvents, toolSummary } from "./session-state";

const S = "s1";
const T = "t1";
let seq = 0;
const ev = (event: GatewaySseEvent): SequencedEvent => ({ seq: ++seq, event });
const upd = (update: SessionUpdate, turnId = T) =>
  ev({ type: "acp.session_update", sessionId: S, turnId, update, timestamp: 0 });

/** The event shapes dsh 0.2.2-rc.5 actually emitted for "write fib.py, run it, then edit it" (INIT.md §8.9). */
function dshTurn(): SequencedEvent[] {
  seq = 0;
  return [
    ev({ type: "turn.started", sessionId: S, turnId: T, prompt: "write fib.py", timestamp: 0 }),
    ev({ type: "sandbox.lifecycle", sessionId: S, status: "creating", timestamp: 0 }),
    ev({ type: "sandbox.lifecycle", sessionId: S, status: "ready", timestamp: 0 }),
    upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Simple task. " } }),
    upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Use write." } }),
    upd({ sessionUpdate: "usage_update", used: 1200, size: 128000 }),
    upd({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "write",
      kind: "other",
      status: "in_progress",
      rawInput: { file_path: "/workspace/fib.py", content: "print(1)\n" },
    }),
    upd({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Created file" } }],
    }),
    upd({
      sessionUpdate: "tool_call",
      toolCallId: "c2",
      title: "bash",
      kind: "other",
      status: "in_progress",
      rawInput: { command: "python3 /workspace/fib.py" },
    }),
    upd({
      sessionUpdate: "tool_call_update",
      toolCallId: "c2",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "1\n" } }],
    }),
    upd({
      sessionUpdate: "tool_call",
      toolCallId: "c3",
      title: "edit",
      kind: "other",
      status: "in_progress",
      rawInput: { file_path: "/workspace/fib.py", old_string: "print(1)", new_string: "print(2)" },
    }),
    upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done: " } }),
    upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "**1**" } }),
    ev({ type: "turn.completed", sessionId: S, turnId: T, stopReason: "end_turn", timestamp: 0 }),
  ];
}

describe("reduceEvents", () => {
  test("folds a real dsh turn into ordered, merged items", () => {
    const s = reduceEvents(initialSessionState, dshTurn());
    expect(s.lastSeq).toBe(14);
    expect(s.sandbox.status).toBe("ready");
    expect(s.usage).toEqual({ used: 1200, size: 128000 });
    expect(s.turns).toHaveLength(1);
    const turn = s.turns[0]!;
    expect(turn).toMatchObject({
      prompt: "write fib.py",
      status: "completed",
      stopReason: "end_turn",
    });
    expect(turn.items).toEqual([
      { kind: "thought", text: "Simple task. Use write." },
      { kind: "tool", toolCallId: "c1" },
      { kind: "tool", toolCallId: "c2" },
      { kind: "tool", toolCallId: "c3" },
      { kind: "message", text: "Done: **1**" },
    ]);
  });

  test("derives icons and renderers from title + rawInput when kind is 'other'", () => {
    const { toolCalls } = reduceEvents(initialSessionState, dshTurn());
    expect(toolCalls.c1).toMatchObject({
      icon: "edit",
      status: "completed",
      body: {
        kind: "diff",
        path: "/workspace/fib.py",
        oldText: null,
        newText: "print(1)\n",
        output: "Created file",
      },
    });
    expect(toolCalls.c2).toMatchObject({
      icon: "terminal",
      body: { kind: "terminal", command: "python3 /workspace/fib.py", output: "1\n" },
    });
    expect(toolCalls.c3).toMatchObject({
      icon: "edit",
      status: "in_progress",
      body: { kind: "diff", oldText: "print(1)", newText: "print(2)" },
    });
    expect(toolSummary(toolCalls.c2!)).toBe("bash python3 /workspace/fib.py");
  });

  test("is idempotent per seq, so replay + live overlap after reconnect is harmless", () => {
    const events = dshTurn();
    const once = reduceEvents(initialSessionState, events);
    const overlapped = reduceEvents(
      reduceEvents(initialSessionState, events.slice(0, 9)),
      events.slice(5),
    );
    expect(overlapped).toEqual(once);
    expect(reduceEvents(once, events)).toBe(once);
  });

  test("records cancellation and errors on the turn", () => {
    seq = 0;
    const s = reduceEvents(initialSessionState, [
      ev({ type: "turn.started", sessionId: S, turnId: "a", prompt: "x", timestamp: 0 }),
      ev({
        type: "turn.completed",
        sessionId: S,
        turnId: "a",
        stopReason: "cancelled",
        timestamp: 0,
      }),
      ev({ type: "turn.started", sessionId: S, turnId: "b", prompt: "y", timestamp: 0 }),
      ev({
        type: "turn.error",
        sessionId: S,
        turnId: "b",
        code: "sandbox_disconnected",
        message: "Lost the connection to the sandbox.",
        timestamp: 0,
      }),
    ]);
    expect(s.turns.map((t) => t.status)).toEqual(["cancelled", "error"]);
    expect(s.turns[1]!.error?.code).toBe("sandbox_disconnected");
  });

  test("keeps the latest plan and clears it when a new turn starts", () => {
    seq = 0;
    const entries = [{ content: "step 1", priority: "high" as const, status: "pending" as const }];
    const withPlan = reduceEvents(initialSessionState, [
      ev({ type: "turn.started", sessionId: S, turnId: T, prompt: "x", timestamp: 0 }),
      upd({ sessionUpdate: "plan", entries }),
    ]);
    expect(withPlan.plan).toEqual(entries);
    const next = reduceEvents(withPlan, [
      ev({ type: "turn.started", sessionId: S, turnId: "t2", prompt: "y", timestamp: 0 }),
    ]);
    expect(next.plan).toBeNull();
  });

  test("ignores updates for unknown turns or tool calls", () => {
    seq = 0;
    const s = reduceEvents(initialSessionState, [
      upd(
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "orphan" } },
        "nope",
      ),
      upd({ sessionUpdate: "tool_call_update", toolCallId: "missing", status: "completed" }),
    ]);
    expect(s.turns).toEqual([]);
    expect(s.toolCalls).toEqual({});
    expect(s.lastSeq).toBe(2);
  });
});

describe("deriveBody", () => {
  test("prefers standard ACP diff content over rawInput inference", () => {
    const body = deriveBody("edit", { file_path: "/a", old_string: "x", new_string: "y" }, [
      { type: "diff", path: "/b", oldText: "1", newText: "2" },
    ]);
    expect(body).toMatchObject({ kind: "diff", path: "/b", oldText: "1", newText: "2" });
  });

  test("falls back to text for unknown tools", () => {
    expect(
      deriveBody("todo", { items: [] }, [
        { type: "content", content: { type: "text", text: "ok" } },
      ]),
    ).toEqual({ kind: "text", output: "ok" });
  });
});
