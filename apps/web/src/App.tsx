import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SessionView } from "@repo/shared";
import { api, auth, UnauthorizedError } from "./api/client";
import { ProviderSettings } from "./components/ProviderSettings";
import { SessionPane } from "./components/SessionPane";
import { Sidebar } from "./components/Sidebar";

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    api
      .checkToken()
      .then(() => setAuthed(true))
      .catch((err: unknown) => setAuthed(err instanceof UnauthorizedError ? false : true));
  }, []);

  if (authed === null) return null;
  if (!authed) return <TokenGate onAuthed={() => setAuthed(true)} />;
  return <Workbench onUnauthorized={() => setAuthed(false)} />;
}

function TokenGate({ onAuthed }: { onAuthed: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    auth.set(token);
    try {
      await api.checkToken();
      onAuthed();
    } catch {
      auth.clear();
      setError(true);
    }
  };
  return (
    <form className="token-gate" onSubmit={(e) => void submit(e)}>
      <h1>Cloud Harness</h1>
      <label>
        Gateway token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
      </label>
      {error && <div className="error small">That token was rejected.</div>}
      <button type="submit" className="primary">
        Continue
      </button>
    </form>
  );
}

function Workbench({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guard = useCallback(
    async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
      try {
        setError(null);
        return await f();
      } catch (err) {
        if (err instanceof UnauthorizedError) onUnauthorized();
        else setError(err instanceof Error ? err.message : String(err));
        return undefined;
      }
    },
    [onUnauthorized],
  );

  const refresh = useCallback(async () => {
    const list = await guard(() => api.listSessions());
    if (list) setSessions(list);
  }, [guard]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!selectedId && sessions[0]) setSelectedId(sessions[0].id);
  }, [sessions, selectedId]);

  const create = async () => {
    const providers = await guard(() => api.listProviders());
    if (!providers) return;
    if (providers.length === 0) {
      setShowSettings(true);
      return;
    }
    const s = await guard(() => api.createSession({ title: `Session ${sessions.length + 1}` }));
    if (s) {
      setSessions((list) => [s, ...list]);
      setSelectedId(s.id);
    }
  };

  const remove = async (id: string) => {
    await guard(() => api.deleteSession(id));
    if (selectedId === id) setSelectedId(null);
    await refresh();
  };

  const selected = sessions.find((s) => s.id === selectedId);

  return (
    <div className="workbench">
      <Sidebar
        sessions={sessions}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onCreate={() => void create()}
        onDelete={(id) => void remove(id)}
        onOpenSettings={() => setShowSettings(true)}
      />
      {selected ? (
        <SessionPane key={selected.id} session={selected} onSandboxChange={refresh} />
      ) : (
        <main className="main empty">
          <p>Create a session to start. You will need a model provider first.</p>
        </main>
      )}
      {error && (
        <div className="toast error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      {showSettings && (
        <ProviderSettings onClose={() => setShowSettings(false)} onChanged={() => void refresh()} />
      )}
    </div>
  );
}
