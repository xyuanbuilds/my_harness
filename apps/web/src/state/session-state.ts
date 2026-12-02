import type { PlanEntry, SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import type { SandboxLifecycleStatus, SequencedEvent } from "@repo/shared";

/**
 * The web client's one deep module: folds the gateway's ordered event log into a view model.
 * Live SSE and history replay both go through `reduceEvents`, so they cannot drift apart.
 * Idempotent per seq: events at or below `lastSeq` are ignored (safe across SSE reconnects).
 */
export interface SessionState {
  lastSeq: number;
  sandbox: { status: SandboxLifecycleStatus | "none"; message?: string };
  turns: TurnView[];
  toolCalls: Record<string, ToolCallView>;
  /** Latest agent plan, if the agent sends one. */
  plan: PlanEntry[] | null;
  usage: { used: number; size: number } | null;
}

export type TurnStatus = "running" | "completed" | "cancelled" | "error";

export interface TurnView {
  id: string;
  prompt: string;
  status: TurnStatus;
  stopReason?: string;
  error?: { code: string; message: string };
  /** Thoughts, message text and tool calls in arrival order; consecutive chunks are merged. */
  items: TurnItem[];
}

export type TurnItem =
  | { kind: "thought"; text: string }
  | { kind: "message"; text: string }
  | { kind: "tool"; toolCallId: string };

export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed";
export type ToolIcon = "terminal" | "read" | "edit" | "search" | "fetch" | "think" | "other";

export interface ToolCallView {
  id: string;
  turnId: string;
  title: string;
  icon: ToolIcon;
  status: ToolCallStatus;
  rawInput: unknown;
  /** How the inspector should render this call. */
  body: ToolBody;
}

export type ToolBody =
  | { kind: "diff"; path: string; oldText: string | null; newText: string; output: string }
  | { kind: "terminal"; command: string | null; output: string }
  | { kind: "text"; output: string };

export const initialSessionState: SessionState = {
  lastSeq: 0,
  sandbox: { status: "none" },
  turns: [],
  toolCalls: {},
  plan: null,
  usage: null,
};

export function reduceEvents(state: SessionState, events: readonly SequencedEvent[]): SessionState {
  let next = state;
  for (const e of events) next = reduceEvent(next, e);
  return next;
}

export function reduceEvent(state: SessionState, { seq, event }: SequencedEvent): SessionState {
  if (seq <= state.lastSeq) return state;
  const s: SessionState = { ...state, lastSeq: seq };

  switch (event.type) {
    case "sandbox.lifecycle":
      return { ...s, sandbox: { status: event.status, message: event.message } };

    case "turn.started":
      return {
        ...s,
        turns: [
          ...s.turns,
          { id: event.turnId, prompt: event.prompt, status: "running", items: [] },
        ],
        plan: null,
      };

    case "turn.completed":
      return updateTurn(s, event.turnId, (t) => ({
        ...t,
        status: event.stopReason === "cancelled" ? "cancelled" : "completed",
        stopReason: event.stopReason,
      }));

    case "turn.error":
      return updateTurn(s, event.turnId, (t) => ({
        ...t,
        status: "error",
        error: { code: event.code, message: event.message },
      }));

    case "acp.session_update":
      return applyUpdate(s, event.turnId, event.update);
  }
}

function applyUpdate(s: SessionState, turnId: string, u: SessionUpdate): SessionState {
  switch (u.sessionUpdate) {
    case "agent_thought_chunk":
    case "agent_message_chunk": {
      if (u.content.type !== "text") return s;
      const kind: "thought" | "message" =
        u.sessionUpdate === "agent_thought_chunk" ? "thought" : "message";
      const text = u.content.text;
      return updateTurn(s, turnId, (t) => {
        const last = t.items.at(-1);
        const items =
          last?.kind === kind
            ? [...t.items.slice(0, -1), { kind, text: last.text + text }]
            : [...t.items, { kind, text }];
        return { ...t, items };
      });
    }

    case "tool_call": {
      const tc: ToolCallView = {
        id: u.toolCallId,
        turnId,
        title: u.title,
        icon: iconFor(u.title, u.kind),
        status: u.status ?? "pending",
        rawInput: u.rawInput,
        body: deriveBody(u.title, u.rawInput, u.content ?? []),
      };
      const withTool = { ...s, toolCalls: { ...s.toolCalls, [tc.id]: tc } };
      return updateTurn(withTool, turnId, (t) => ({
        ...t,
        items: [...t.items, { kind: "tool", toolCallId: tc.id }],
      }));
    }

    case "tool_call_update": {
      const prev = s.toolCalls[u.toolCallId];
      if (!prev) return s;
      const title = u.title ?? prev.title;
      const rawInput = u.rawInput ?? prev.rawInput;
      const tc: ToolCallView = {
        ...prev,
        title,
        rawInput,
        status: u.status ?? prev.status,
        icon: u.title || u.kind ? iconFor(title, u.kind ?? undefined) : prev.icon,
        // ACP: `content` on an update replaces the previous content.
        body: u.content ? deriveBody(title, rawInput, u.content) : prev.body,
      };
      return { ...s, toolCalls: { ...s.toolCalls, [tc.id]: tc } };
    }

    case "plan":
      return { ...s, plan: u.entries };

    case "usage_update":
      return { ...s, usage: { used: u.used, size: u.size } };

    default:
      return s;
  }
}

function updateTurn(s: SessionState, turnId: string, f: (t: TurnView) => TurnView): SessionState {
  const i = s.turns.findIndex((t) => t.id === turnId);
  if (i < 0) return s;
  const turns = s.turns.slice();
  turns[i] = f(turns[i]!);
  return { ...s, turns };
}

// ------------------------------------------------------------------ tool rendering

const TITLE_ICONS: Record<string, ToolIcon> = {
  bash: "terminal",
  shell: "terminal",
  execute: "terminal",
  read: "read",
  view: "read",
  write: "edit",
  edit: "edit",
  str_replace: "edit",
  multiedit: "edit",
  grep: "search",
  glob: "search",
  search: "search",
  ls: "search",
  fetch: "fetch",
  web_fetch: "fetch",
  web_search: "fetch",
  think: "think",
};

const KIND_ICONS: Record<string, ToolIcon> = {
  execute: "terminal",
  read: "read",
  edit: "edit",
  delete: "edit",
  move: "edit",
  search: "search",
  fetch: "fetch",
  think: "think",
};

/** dsh sends kind "other" for everything (INIT.md §8.9), so the tool name in `title` wins. */
export function iconFor(title: string, kind?: string): ToolIcon {
  return TITLE_ICONS[title.toLowerCase()] ?? KIND_ICONS[kind ?? ""] ?? "other";
}

/**
 * Standard ACP `diff` content first; otherwise infer from the tool's `rawInput`
 * (dsh: edit {file_path, old_string, new_string}, write {file_path, content}, bash {command}).
 */
export function deriveBody(title: string, rawInput: unknown, content: ToolCallContent[]): ToolBody {
  const output = content
    .map((c) => (c.type === "content" && c.content.type === "text" ? c.content.text : ""))
    .filter(Boolean)
    .join("\n");

  const diff = content.find(
    (c): c is Extract<ToolCallContent, { type: "diff" }> => c.type === "diff",
  );
  if (diff)
    return {
      kind: "diff",
      path: diff.path,
      oldText: diff.oldText ?? null,
      newText: diff.newText,
      output,
    };

  const input = isRecord(rawInput) ? rawInput : {};
  const path = str(input.file_path) ?? str(input.path);
  const name = title.toLowerCase();

  if (path && (name === "edit" || name === "str_replace")) {
    const oldText = str(input.old_string) ?? str(input.old_str);
    const newText = str(input.new_string) ?? str(input.new_str);
    if (oldText !== undefined && newText !== undefined) {
      return { kind: "diff", path, oldText, newText, output };
    }
  }
  if (path && name === "write") {
    const text = str(input.content);
    if (text !== undefined) return { kind: "diff", path, oldText: null, newText: text, output };
  }
  if (iconFor(title) === "terminal" || content.some((c) => c.type === "terminal")) {
    return { kind: "terminal", command: str(input.command) ?? null, output };
  }
  return { kind: "text", output };
}

/** One-line summary for the chat's tool status bar. */
export function toolSummary(tc: ToolCallView): string {
  const input = isRecord(tc.rawInput) ? tc.rawInput : {};
  const target =
    str(input.command) ??
    str(input.file_path) ??
    str(input.path) ??
    str(input.pattern) ??
    str(input.query) ??
    str(input.url);
  return target ? `${tc.title} ${target}` : tc.title;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
