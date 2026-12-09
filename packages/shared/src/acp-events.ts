import type { SessionUpdate, StopReason } from "@agentclientprotocol/sdk";

export type SandboxLifecycleStatus =
  | "creating"
  | "booting"
  | "acp_handshaking"
  | "ready"
  | "stopped"
  | "error";

/** Payload of one gateway -> web event. ACP `SessionUpdate` is passed through untouched. */
export type GatewaySseEvent =
  | {
      type: "sandbox.lifecycle";
      sessionId: string;
      status: SandboxLifecycleStatus;
      /** e.g. "context_reset" when the restarted agent could not `session/resume` (docs/adr/0008). */
      message?: string;
      timestamp: number;
    }
  | {
      /** Carries the user's prompt so the event log alone can replay a whole conversation. */
      type: "turn.started";
      sessionId: string;
      turnId: string;
      prompt: string;
      timestamp: number;
    }
  | {
      type: "acp.session_update";
      sessionId: string;
      turnId: string;
      update: SessionUpdate;
      timestamp: number;
    }
  | {
      type: "turn.completed";
      sessionId: string;
      turnId: string;
      stopReason: StopReason;
      timestamp: number;
    }
  | {
      type: "turn.error";
      sessionId: string;
      turnId: string;
      code: string;
      message: string;
      timestamp: number;
    };

/**
 * What actually travels over SSE and what history replay returns.
 * `seq` is monotonically increasing per session and doubles as the SSE `id:`,
 * so a reconnecting browser resumes with `Last-Event-ID`.
 */
export interface SequencedEvent {
  seq: number;
  event: GatewaySseEvent;
}

export const SSE_EVENT_NAME = "gateway";

/** Serialize one event as an SSE frame. */
export function toSseFrame(e: SequencedEvent): string {
  return `id: ${e.seq}\nevent: ${SSE_EVENT_NAME}\ndata: ${JSON.stringify(e)}\n\n`;
}

/**
 * Parse the `Last-Event-ID` header (or `?after=` query) into the seq to resume after.
 * Missing or malformed values mean "from the beginning".
 */
export function parseResumeSeq(raw: string | null | undefined): number {
  if (raw == null || raw === "") return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}
