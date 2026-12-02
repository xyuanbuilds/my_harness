import { useEffect, useRef } from "react";
import { diffLines } from "diff";
import type { SessionState, ToolBody, ToolCallView } from "../state/session-state";
import { toolSummary } from "../state/session-state";
import { ToolIcon } from "./ToolIcon";

interface Props {
  state: SessionState;
  selectedToolId: string | null;
  onSelectTool: (id: string | null) => void;
}

/** Every tool call of the session in order; the selected one is expanded (INIT.md §5.5). */
export function Inspector({ state, selectedToolId, onSelectTool }: Props) {
  const calls = state.turns.flatMap((t) =>
    t.items.flatMap((i) =>
      i.kind === "tool" && state.toolCalls[i.toolCallId] ? [state.toolCalls[i.toolCallId]!] : [],
    ),
  );
  return (
    <aside className="inspector">
      <header className="pane-header">
        <span>Trajectory</span>
        {state.usage && (
          <span className="muted" title="Context window usage">
            {Math.round((state.usage.used / state.usage.size) * 100)}% context
          </span>
        )}
      </header>
      {calls.length === 0 ? (
        <p className="muted pad">Tool calls appear here.</p>
      ) : (
        <ul className="tool-list">
          {calls.map((tc) => (
            <ToolCard
              key={tc.id}
              tc={tc}
              open={tc.id === selectedToolId}
              onToggle={() => onSelectTool(tc.id === selectedToolId ? null : tc.id)}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

function ToolCard({
  tc,
  open,
  onToggle,
}: {
  tc: ToolCallView;
  open: boolean;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  return (
    <li ref={ref} className={`tool-card status-${tc.status}${open ? " open" : ""}`}>
      <button type="button" className="tool-card-head" onClick={onToggle}>
        <ToolIcon icon={tc.icon} />
        <span className="tool-summary">{toolSummary(tc)}</span>
        <span className="tool-status">{tc.status.replace("_", " ")}</span>
      </button>
      {open && <ToolBodyView body={tc.body} />}
    </li>
  );
}

function ToolBodyView({ body }: { body: ToolBody }) {
  switch (body.kind) {
    case "diff":
      return (
        <div className="tool-body">
          <DiffView path={body.path} oldText={body.oldText} newText={body.newText} />
          {body.output && <pre className="terminal small">{body.output}</pre>}
        </div>
      );
    case "terminal":
      return (
        <div className="tool-body">
          <pre className="terminal">
            {body.command && (
              <span className="prompt">
                $ {body.command}
                {"\n"}
              </span>
            )}
            {body.output || <span className="muted">(no output yet)</span>}
          </pre>
        </div>
      );
    case "text":
      return (
        <div className="tool-body">
          <pre className="terminal">{body.output || "(no output yet)"}</pre>
        </div>
      );
  }
}

export function DiffView({
  path,
  oldText,
  newText,
}: {
  path: string;
  oldText: string | null;
  newText: string;
}) {
  const parts = diffLines(oldText ?? "", newText);
  return (
    <div className="diff">
      <div className="diff-path">
        {path} {oldText === null && <span className="badge">new file</span>}
      </div>
      <pre>
        {parts.flatMap((p, i) =>
          splitLines(p.value).map((line, j) => (
            <div key={`${i}-${j}`} className={p.added ? "add" : p.removed ? "del" : "ctx"}>
              <span className="gutter">{p.added ? "+" : p.removed ? "-" : " "}</span>
              {line}
            </div>
          )),
        )}
      </pre>
    </div>
  );
}

function splitLines(s: string): string[] {
  const lines = s.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
