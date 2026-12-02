import type {
  CreateSessionRequest,
  PromptResponse,
  ProviderView,
  SessionView,
  TestProviderResponse,
  UpsertProviderRequest,
} from "@repo/shared";

const TOKEN_KEY = "cloud-harness.token";

export class UnauthorizedError extends Error {}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const auth = {
  get: () => localStorage.getItem(TOKEN_KEY) ?? "",
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth.get()}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) throw new UnauthorizedError("Unauthorized");
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const msg =
      typeof data === "object" && data && "message" in data ? String(data.message) : res.statusText;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const api = {
  /** Probes auth with a cheap authenticated call. */
  checkToken: () => request<ProviderView[]>("GET", "/providers"),

  listProviders: () => request<ProviderView[]>("GET", "/providers"),
  upsertProvider: (req: UpsertProviderRequest) => request<ProviderView>("POST", "/providers", req),
  testProvider: (id: string) => request<TestProviderResponse>("POST", `/providers/${id}/test`),
  deleteProvider: (id: string) => request<void>("DELETE", `/providers/${id}`),

  listSessions: () => request<SessionView[]>("GET", "/sessions"),
  createSession: (req: CreateSessionRequest) => request<SessionView>("POST", "/sessions", req),
  deleteSession: (id: string) => request<void>("DELETE", `/sessions/${id}`),
  prompt: (id: string, text: string) =>
    request<PromptResponse>("POST", `/sessions/${id}/prompt`, { text }),
  cancel: (id: string) => request<void>("POST", `/sessions/${id}/cancel`),

  /** EventSource cannot send headers, so the token rides in the query (INIT.md §8.6). */
  streamUrl: (id: string) =>
    `/api/sessions/${id}/stream?token=${encodeURIComponent(auth.get())}&after=0`,
};
