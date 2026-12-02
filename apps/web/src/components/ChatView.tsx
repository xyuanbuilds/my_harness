import { useEffect, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toolSummary, type SessionState, type TurnView } from "../state/session-state";
import { ToolIcon } from "./ToolIcon";

const SANDBOX_LABELS: Record<string, string> = {
  creating: "Creating sandbox…",
  booting: "Booting sandbox…",
  acp_handshaking: "Connecting to agent…",
};

interface Props {
  state: SessionState;
  selectedToolId: string | null;
  onSelectTool: (id: string) => void;
}

export function ChatView({ state, selectedToolId, onSelectTool }: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [state.lastSeq]);

  if (state.turns.length === 0) {
    return <div className="chat empty">Ask the agent to do something in its sandbox.</div>;
  }

  return (
    <div className="chat">
      {state.turns.map((turn, i) => (
        <Turn
          key={turn.id}
          turn={turn}
          state={state}
          isLast={i === state.turns.length - 1}
          selectedToolId={selectedToolId}
          onSelectTool={onSelectTool}
        />
      ))}
      <div ref={endRef} />
    </div>
  );
}

function Turn({
  turn,
  state,
  isLast,
  selectedToolId,
  onSelectTool,
}: Props & { turn: TurnView; isLast: boolean }) {
  const booting =
    isLast && turn.status === "running" ? SANDBOX_LABELS[state.sandbox.status] : undefined;
  return (
    <section className="turn">
      <div className="bubble user">{turn.prompt}</div>
      {state.sandbox.message === "context_reset" && isLast && (
        <div className="notice">
          The sandbox restarted without its previous context; workspace files were kept.
        </div>
      )}
      {booting && <div className="notice pulse">{booting}</div>}
      {turn.items.map((item, i) => {
        if (item.kind === "thought") {
          return (
            <details key={i} className="thought" open={isLast && turn.status === "running"}>
              <summary>Thinking</summary>
              <p>{item.text}</p>
            </details>
          );
        }
        if (item.kind === "message") {
          return (
            <div key={i} className="bubble agent markdown">
              <Markdown remarkPlugins={[remarkGfm]}>{item.text}</Markdown>
            </div>
          );
        }
        const tc = state.toolCalls[item.toolCallId];
        if (!tc) return null;
        return (
          <button
            key={i}
            type="button"
            className={`tool-bar status-${tc.status}${selectedToolId === tc.id ? " selected" : ""}`}
            onClick={() => onSelectTool(tc.id)}
          >
            <ToolIcon icon={tc.icon} />
            <span className="tool-summary">{toolSummary(tc)}</span>
            <span className="tool-status">{tc.status.replace("_", " ")}</span>
          </button>
        );
      })}
      <TurnFooter turn={turn} />
    </section>
  );
}

function TurnFooter({ turn }: { turn: TurnView }) {
  if (turn.status === "running") {
    return turn.items.length > 0 ? <div className="turn-footer pulse">Working…</div> : null;
  }
  if (turn.status === "cancelled") return <div className="turn-footer">Stopped.</div>;
  if (turn.status === "error") {
    return (
      <div className="turn-footer error">
        {turn.error?.message ?? "The turn failed."} <code>{turn.error?.code}</code>
      </div>
    );
  }
  if (turn.stopReason && turn.stopReason !== "end_turn") {
    return <div className="turn-footer">Stopped: {turn.stopReason}</div>;
  }
  return null;
}
