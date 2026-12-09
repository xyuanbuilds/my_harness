import type { SequencedEvent } from "@repo/shared";

/**
 * The gateway's one deep module (INIT.md §8.1). Controllers depend on this and nothing else
 * for session execution. Behind it: lazy sandbox boot + health polling, ACP handshake,
 * one-turn-per-session mutex, seq allocation + persistence, auto permission grant,
 * idle reaping, and orphan cleanup after gateway restart.
 */
export interface SessionRuntime {
  /**
   * Boots the sandbox and performs the ACP handshake if needed, then starts a turn.
   * Resolves once the turn is accepted (not when it finishes); progress arrives via `subscribe`.
   * @throws TurnInProgressError if the session already has a running turn (HTTP 409).
   */
  prompt(sessionId: string, text: string): Promise<{ turnId: string }>;

  /** Sends ACP `session/cancel`. No-op when no turn is running. */
  cancel(sessionId: string): Promise<void>;

  /**
   * Replays persisted events with seq > afterSeq, then continues with live events, with no gap
   * or duplicate at the handover. Ends when the consumer stops iterating.
   */
  subscribe(
    sessionId: string,
    afterSeq: number,
    signal?: AbortSignal,
  ): AsyncIterable<SequencedEvent>;

  /** Closes the ACP connection and destroys the sandbox. */
  destroy(sessionId: string): Promise<void>;

  /** Gateway shutdown: closes all ACP connections and stops (not destroys) all sandboxes. */
  close(): Promise<void>;
}

export class TurnInProgressError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session ${sessionId} already has a running turn`);
    this.name = "TurnInProgressError";
  }
}
