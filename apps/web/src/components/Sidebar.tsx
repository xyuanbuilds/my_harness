import type { SessionView } from "@repo/shared";

interface Props {
  sessions: SessionView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
}

const RUNNING = new Set(["creating", "booting", "acp_handshaking", "ready"]);

export function Sidebar({
  sessions,
  selectedId,
  onSelect,
  onCreate,
  onDelete,
  onOpenSettings,
}: Props) {
  return (
    <nav className="sidebar">
      <header className="pane-header">
        <span>Sessions</span>
        <button type="button" className="primary small" onClick={onCreate}>
          New
        </button>
      </header>
      <ul className="session-list">
        {sessions.map((s) => (
          <li key={s.id} className={s.id === selectedId ? "selected" : undefined}>
            <button type="button" className="session-item" onClick={() => onSelect(s.id)}>
              <span
                className={`dot ${RUNNING.has(s.sandboxStatus) ? "on" : s.sandboxStatus === "error" ? "err" : "off"}`}
                title={`Sandbox: ${s.sandboxStatus}`}
              />
              <span className="session-title">{s.title}</span>
              <span className="muted small">{s.model}</span>
            </button>
            <button
              type="button"
              className="icon-button"
              title="Delete session and its sandbox"
              onClick={() => {
                if (confirm(`Delete "${s.title}" and destroy its sandbox?`)) onDelete(s.id);
              }}
            >
              ×
            </button>
          </li>
        ))}
        {sessions.length === 0 && <li className="muted pad">No sessions yet.</li>}
      </ul>
      <footer className="sidebar-footer">
        <button type="button" onClick={onOpenSettings}>
          Providers…
        </button>
      </footer>
    </nav>
  );
}
