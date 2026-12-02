import { useEffect, useState } from "react";
import type { SessionView } from "@repo/shared";
import { api } from "../api/client";
import { useSessionStream } from "../api/use-session-stream";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { Inspector } from "./Inspector";

interface Props {
  session: SessionView;
  /** Called when the sandbox status changes, so the sidebar can refresh its indicators. */
  onSandboxChange: () => void;
}

/** Mount with key={session.id}: the stream state belongs to exactly one session. */
export function SessionPane({ session, onSandboxChange }: Props) {
  const { state, status } = useSessionStream(session.id);
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = state.turns.at(-1)?.status === "running";

  useEffect(() => {
    onSandboxChange();
  }, [state.sandbox.status, onSandboxChange]);

  const send = async (text: string) => {
    setError(null);
    try {
      await api.prompt(session.id, text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  return (
    <>
      <main className="main">
        <header className="pane-header">
          <span>{session.title}</span>
          <span className="muted small">
            {session.model} · sandbox {state.sandbox.status}
            {status !== "open" && ` · stream ${status}`}
          </span>
        </header>
        <ChatView state={state} selectedToolId={selectedToolId} onSelectTool={setSelectedToolId} />
        {error && <div className="error pad small">{error}</div>}
        <Composer
          running={running}
          plan={state.plan}
          onSend={send}
          onStop={() => api.cancel(session.id)}
        />
      </main>
      <Inspector state={state} selectedToolId={selectedToolId} onSelectTool={setSelectedToolId} />
    </>
  );
}
