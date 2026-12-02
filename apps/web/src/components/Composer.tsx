import { useState, type KeyboardEvent } from "react";
import type { PlanEntry } from "@agentclientprotocol/sdk";

interface Props {
  running: boolean;
  plan: PlanEntry[] | null;
  onSend: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
}

export function Composer({ running, plan, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async () => {
    const value = text.trim();
    if (!value || running || busy) return;
    setBusy(true);
    try {
      await onSend(value);
      setText("");
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="composer">
      {plan && plan.length > 0 && (
        <ol className="plan">
          {plan.map((p, i) => (
            <li key={i} className={`plan-${p.status}`}>
              {p.content}
            </li>
          ))}
        </ol>
      )}
      <div className="composer-row">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            running
              ? "The agent is working…"
              : "Message the agent (Enter to send, Shift+Enter for a newline)"
          }
          rows={3}
        />
        {running ? (
          <button type="button" className="danger" onClick={() => void onStop()}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!text.trim() || busy}
            onClick={() => void send()}
          >
            Send
          </button>
        )}
      </div>
    </div>
  );
}
