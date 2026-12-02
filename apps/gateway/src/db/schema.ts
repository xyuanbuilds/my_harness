import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const providers = sqliteTable("providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  driver: text("driver", { enum: ["deepseek", "openai-compatible"] }).notNull(),
  baseUrl: text("base_url").notNull(),
  /** AES-256-GCM: base64(iv | tag | ciphertext). */
  encryptedApiKey: text("encrypted_api_key").notNull(),
  modelsJson: text("models_json").notNull(),
  defaultModel: text("default_model").notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  providerId: text("provider_id").notNull(),
  model: text("model").notNull(),
  acpSessionId: text("acp_session_id"),
  sandboxId: text("sandbox_id"),
  /**
   * Bearer token baked into the sandbox env at creation. Persisted because restarting a
   * stopped container reuses its original env (INIT.md §8.6).
   */
  sandboxToken: text("sandbox_token"),
  sandboxStatus: text("sandbox_status", {
    enum: ["none", "creating", "booting", "acp_handshaking", "ready", "stopped", "error"],
  })
    .notNull()
    .default("none"),
  lastActiveAt: integer("last_active_at").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const turns = sqliteTable(
  "turns",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    userPrompt: text("user_prompt").notNull(),
    assistantText: text("assistant_text").notNull().default(""),
    stopReason: text("stop_reason"),
    status: text("status", { enum: ["running", "completed", "cancelled", "error"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("turns_session_idx").on(t.sessionId, t.createdAt)],
);

/** Append-only event log; single source for SSE, reconnect replay and history (INIT.md §8.2). */
export const sessionEvents = sqliteTable(
  "session_events",
  {
    sessionId: text("session_id").notNull(),
    seq: integer("seq").notNull(),
    turnId: text("turn_id"),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.seq] })],
);
