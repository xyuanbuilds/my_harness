import { EventEmitter } from "node:events";
import { and, asc, eq, gt, max } from "drizzle-orm";
import type { GatewaySseEvent, SequencedEvent } from "@repo/shared";
import type { Db } from "../db/database";
import { sessionEvents } from "../db/schema";

/**
 * Internal to SessionRuntime. Append-only per-session log with live fan-out.
 * Writes are synchronous (better-sqlite3), so seq allocation is race-free on one event loop.
 */
export class EventLog {
  private readonly nextSeq = new Map<string, number>();
  private readonly emitter = new EventEmitter().setMaxListeners(0);

  constructor(private readonly db: Db) {}

  append(event: GatewaySseEvent): SequencedEvent {
    const seq = this.allocate(event.sessionId);
    this.db
      .insert(sessionEvents)
      .values({
        sessionId: event.sessionId,
        seq,
        turnId: "turnId" in event ? event.turnId : null,
        type: event.type,
        payloadJson: JSON.stringify(event),
        createdAt: event.timestamp,
      })
      .run();
    const sequenced = { seq, event };
    this.emitter.emit(event.sessionId, sequenced);
    return sequenced;
  }

  read(sessionId: string, afterSeq: number): SequencedEvent[] {
    return this.db
      .select({ seq: sessionEvents.seq, payloadJson: sessionEvents.payloadJson })
      .from(sessionEvents)
      .where(and(eq(sessionEvents.sessionId, sessionId), gt(sessionEvents.seq, afterSeq)))
      .orderBy(asc(sessionEvents.seq))
      .all()
      .map((r) => ({ seq: r.seq, event: JSON.parse(r.payloadJson) as GatewaySseEvent }));
  }

  /** Replay seq > afterSeq, then live events, without gaps or duplicates at the handover. */
  async *subscribe(
    sessionId: string,
    afterSeq: number,
    signal?: AbortSignal,
  ): AsyncGenerator<SequencedEvent> {
    const queue: SequencedEvent[] = [];
    let wake: (() => void) | null = null;
    const onEvent = (e: SequencedEvent) => {
      queue.push(e);
      wake?.();
    };
    const onAbort = () => wake?.();
    // Listen before reading so nothing appended during the read is missed.
    this.emitter.on(sessionId, onEvent);
    signal?.addEventListener("abort", onAbort);
    try {
      let last = afterSeq;
      for (const e of this.read(sessionId, afterSeq)) {
        last = e.seq;
        yield e;
      }
      while (!signal?.aborted) {
        const e = queue.shift();
        if (e) {
          if (e.seq > last) {
            last = e.seq;
            yield e;
          }
          continue;
        }
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    } finally {
      this.emitter.off(sessionId, onEvent);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private allocate(sessionId: string): number {
    let next = this.nextSeq.get(sessionId);
    if (next === undefined) {
      const row = this.db
        .select({ m: max(sessionEvents.seq) })
        .from(sessionEvents)
        .where(eq(sessionEvents.sessionId, sessionId))
        .get();
      next = (row?.m ?? 0) + 1;
    }
    this.nextSeq.set(sessionId, next + 1);
    return next;
  }
}
