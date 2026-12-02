import { useEffect, useState, type FormEvent } from "react";
import type { ProviderDriver, ProviderView, TestProviderResponse } from "@repo/shared";
import { api } from "../api/client";

interface Draft {
  id?: string;
  name: string;
  driver: ProviderDriver;
  baseUrl: string;
  apiKey: string;
  models: string;
  defaultModel: string;
  isDefault: boolean;
}

const DEEPSEEK_TEMPLATE: Draft = {
  name: "DeepSeek",
  driver: "deepseek",
  baseUrl: "https://api.deepseek.com",
  apiKey: "",
  models: "deepseek-v4-flash",
  defaultModel: "deepseek-v4-flash",
  isDefault: true,
};

const toDraft = (p: ProviderView): Draft => ({
  id: p.id,
  name: p.name,
  driver: p.driver,
  baseUrl: p.baseUrl,
  apiKey: "",
  models: p.models.join(", "),
  defaultModel: p.defaultModel,
  isDefault: p.isDefault,
});

interface Props {
  onClose: () => void;
  onChanged: () => void;
}

export function ProviderSettings({ onClose, onChanged }: Props) {
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestProviderResponse | "testing">>({});

  const reload = async () => {
    const list = await api.listProviders();
    setProviders(list);
    if (list.length === 0) setDraft((d) => d ?? DEEPSEEK_TEMPLATE);
  };
  useEffect(() => {
    void reload();
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    const models = draft.models
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
    try {
      await api.upsertProvider({
        id: draft.id,
        name: draft.name,
        driver: draft.driver,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey || undefined,
        models,
        defaultModel: draft.defaultModel || models[0] || "",
        isDefault: draft.isDefault,
      });
      setDraft(null);
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const test = async (id: string) => {
    setTests((t) => ({ ...t, [id]: "testing" }));
    const result = await api
      .testProvider(id)
      .catch((err: unknown) => ({ ok: false, error: String(err) }));
    setTests((t) => ({ ...t, [id]: result }));
  };

  const remove = async (p: ProviderView) => {
    if (!confirm(`Delete provider "${p.name}"?`)) return;
    await api.deleteProvider(p.id);
    await reload();
    onChanged();
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Providers"
      >
        <header className="pane-header">
          <span>Model providers</span>
          <button type="button" className="icon-button" onClick={onClose}>
            ×
          </button>
        </header>

        <ul className="provider-list">
          {providers.map((p) => {
            const t = tests[p.id];
            return (
              <li key={p.id}>
                <div>
                  <strong>{p.name}</strong> {p.isDefault && <span className="badge">default</span>}
                  <div className="muted small">
                    {p.baseUrl} · {p.apiKeyMasked} · {p.models.join(", ")}
                  </div>
                  {t && t !== "testing" && (
                    <div className={`small ${t.ok ? "ok" : "error"}`}>
                      {t.ok ? `Connected (${t.latencyMs} ms)` : `Failed: ${t.error}`}
                    </div>
                  )}
                </div>
                <div className="row">
                  <button type="button" disabled={t === "testing"} onClick={() => void test(p.id)}>
                    {t === "testing" ? "Testing…" : "Test"}
                  </button>
                  <button type="button" onClick={() => setDraft(toDraft(p))}>
                    Edit
                  </button>
                  <button type="button" className="danger" onClick={() => void remove(p)}>
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        {draft ? (
          <form className="provider-form" onSubmit={(e) => void save(e)}>
            <label>
              Name
              <input value={draft.name} onChange={(e) => set("name", e.target.value)} required />
            </label>
            <label>
              Type
              <select
                value={draft.driver}
                onChange={(e) => set("driver", e.target.value as ProviderDriver)}
              >
                <option value="deepseek">DeepSeek (official)</option>
                <option value="openai-compatible">OpenAI-compatible endpoint</option>
              </select>
            </label>
            <label>
              Base URL
              <input
                value={draft.baseUrl}
                onChange={(e) => set("baseUrl", e.target.value)}
                required
              />
            </label>
            <label>
              API key
              <input
                type="password"
                autoComplete="off"
                value={draft.apiKey}
                placeholder={draft.id ? "Leave empty to keep the stored key" : "sk-…"}
                onChange={(e) => set("apiKey", e.target.value)}
                required={!draft.id}
              />
            </label>
            <label>
              Models (comma-separated)
              <input
                value={draft.models}
                onChange={(e) => set("models", e.target.value)}
                required
              />
            </label>
            <label>
              Default model
              <input
                value={draft.defaultModel}
                onChange={(e) => set("defaultModel", e.target.value)}
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={draft.isDefault}
                onChange={(e) => set("isDefault", e.target.checked)}
              />
              Use for new sessions
            </label>
            {error && <div className="error small">{error}</div>}
            <div className="row">
              <button type="submit" className="primary">
                Save
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="row pad">
            <button type="button" onClick={() => setDraft(DEEPSEEK_TEMPLATE)}>
              Add DeepSeek
            </button>
            <button
              type="button"
              onClick={() =>
                setDraft({
                  ...DEEPSEEK_TEMPLATE,
                  name: "",
                  driver: "openai-compatible",
                  baseUrl: "",
                  models: "",
                  defaultModel: "",
                })
              }
            >
              Add custom endpoint
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
