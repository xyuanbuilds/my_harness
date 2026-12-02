import { useEffect, useReducer, useState } from "react";
import { SSE_EVENT_NAME, type SequencedEvent } from "@repo/shared";
import { api } from "./client";
import { initialSessionState, reduceEvents, type SessionState } from "../state/session-state";

export type StreamStatus = "connecting" | "open" | "reconnecting" | "closed";

const reducer = (s: SessionState, events: SequencedEvent[]) => reduceEvents(s, events);

/**
 * Replays the session's full event log, then follows it live. Mount with `key={sessionId}` so a
 * different session starts from a fresh state. Reconnects are handled by EventSource itself, which
 * resends `Last-Event-ID`; the reducer drops anything already applied.
 */
export function useSessionStream(sessionId: string): { state: SessionState; status: StreamStatus } {
  const [state, dispatch] = useReducer(reducer, initialSessionState);
  const [status, setStatus] = useState<StreamStatus>("connecting");

  useEffect(() => {
    const es = new EventSource(api.streamUrl(sessionId));
    // Batch frames per animation frame: replay of a long session arrives as a burst.
    let pending: SequencedEvent[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const batch = pending;
      pending = [];
      dispatch(batch);
    };
    es.addEventListener(SSE_EVENT_NAME, (m) => {
      pending.push(JSON.parse((m as MessageEvent<string>).data) as SequencedEvent);
      raf ||= requestAnimationFrame(flush);
    });
    es.onopen = () => setStatus("open");
    es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
    return () => {
      es.close();
      cancelAnimationFrame(raf);
    };
  }, [sessionId]);

  return { state, status };
}
