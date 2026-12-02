import type { SequencedEvent } from "./acp-events.ts";

export type ProviderDriver = "deepseek" | "openai-compatible";

export interface ProviderView {
  id: string;
  name: string;
  driver: ProviderDriver;
  baseUrl: string;
  /** Masked, e.g. "sk-****abcd". The plaintext key never leaves the gateway. */
  apiKeyMasked: string;
  models: string[];
  defaultModel: string;
  isDefault: boolean;
  createdAt: number;
}

export interface UpsertProviderRequest {
  id?: string;
  name: string;
  driver: ProviderDriver;
  baseUrl: string;
  /** Omit on update to keep the stored key. */
  apiKey?: string;
  models: string[];
  defaultModel: string;
  isDefault?: boolean;
}

export interface TestProviderResponse {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export type SandboxStatus =
  | "none"
  | "creating"
  | "booting"
  | "acp_handshaking"
  | "ready"
  | "stopped"
  | "error";

export interface SessionView {
  id: string;
  title: string;
  providerId: string;
  model: string;
  sandboxStatus: SandboxStatus;
  lastActiveAt: number;
  createdAt: number;
}

export interface CreateSessionRequest {
  title?: string;
  /** Defaults to the default provider. */
  providerId?: string;
  model?: string;
}

export type TurnStatus = "running" | "completed" | "cancelled" | "error";

export interface TurnSummary {
  id: string;
  userPrompt: string;
  assistantText: string;
  stopReason: string | null;
  status: TurnStatus;
  createdAt: number;
}

export interface SessionDetail extends SessionView {
  turns: TurnSummary[];
  /** Full event log for replay; the web client reduces these by seq. */
  events: SequencedEvent[];
}

export interface PromptRequest {
  text: string;
}

export interface PromptResponse {
  turnId: string;
}
