import { randomBytes, randomUUID } from "node:crypto";
import { client, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type {
  ClientConnection,
  InitializeResponse,
  NewSessionRequest,
  SessionConfigOption,
  StopReason,
} from "@agentclientprotocol/sdk";
import { createWebSocketStream } from "@agentclientprotocol/sdk/experimental/ws-client";
import type { GatewaySseEvent, SandboxLifecycleStatus, SequencedEvent } from "@repo/shared";
import { eq, inArray } from "drizzle-orm";
import WebSocket from "ws";
import type { Db } from "../db/database";
import { sessions, turns } from "../db/schema";
import { EventLog } from "./event-log";
import type { SandboxBackend } from "./sandbox-backend";
import { TurnInProgressError, type SessionRuntime } from "./session-runtime";

export type SessionRow = typeof sessions.$inferSelect;

export interface SessionRuntimeDeps {
  db: Db;
  sandboxes: SandboxBackend;
  /** Env for a new sandbox: decrypted provider credentials, optional ACP_AGENT_CMD override, ... */
  launchEnv(session: SessionRow): Promise<Record<string, string>>;
  /** Stop an idle sandbox after this long without a turn. Default 15 min. */
  idleTimeoutMs?: number;
  /** Give up if the sandbox is not healthy after this long. Default 60 s. */
  healthTimeoutMs?: number;
  log?: (line: string) => void;
}

export class SessionNotFoundError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session ${sessionId} not found`);
    this.name = "SessionNotFoundError";
  }
}

class TurnFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Turn {
  id: string;
  assistantText: string;
  cancelRequested: boolean;
}

interface Live {
  conn?: ClientConnection;
  acpSessionId?: string;
  booting?: Promise<void>;
  /** Connection opened by boot() that is not yet published as `conn`; destroy/close must be able to abort it. */
  pendingConn?: ClientConnection;
  turn?: Turn;
  /** Settles when the current/last turn has fully finished (runTurn never rejects). */
  turnDone?: Promise<void>;
  /** Set by destroy()/close(): boot() bails out at its next checkpoint and no new turns start. */
  stopping?: boolean;
  idleTimer?: NodeJS.Timeout;
  /** Connections we closed on purpose; their close is not an error. */
  intentionalClose: WeakSet<ClientConnection>;
}

const ACTIVE_STATUSES = ["creating", "booting", "acp_handshaking", "ready"] as const;

/**
 * Creates the runtime and reconciles state left by a previous gateway process (INIT.md §8.5):
 * stops sandboxes this provider still owns, marks active sessions stopped, fails running turns.
 */
export async function createSessionRuntime(deps: SessionRuntimeDeps): Promise<SessionRuntime> {
  const runtime = new DefaultSessionRuntime(deps);
  await runtime.recover();
  return runtime;
}

class DefaultSessionRuntime implements SessionRuntime {
  private readonly log: EventLog;
  private readonly live = new Map<string, Live>();
  private readonly idleTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly diag: (line: string) => void;
  private closed = false;

  constructor(private readonly deps: SessionRuntimeDeps) {
    this.log = new EventLog(deps.db);
    this.idleTimeoutMs = deps.idleTimeoutMs ?? 15 * 60_000;
    this.healthTimeoutMs = deps.healthTimeoutMs ?? 60_000;
    this.diag = deps.log ?? (() => {});
  }

  async recover(): Promise<void> {
    for (const { sandboxId } of await this.deps.sandboxes.listOwned()) {
      await this.deps.sandboxes.stop(sandboxId).catch(() => {});
    }
    const { db } = this.deps;
    db.update(sessions)
      .set({ sandboxStatus: "stopped" })
      .where(inArray(sessions.sandboxStatus, [...ACTIVE_STATUSES]))
      .run();
    const running = db.select().from(turns).where(eq(turns.status, "running")).all();
    for (const t of running) {
      db.update(turns).set({ status: "error" }).where(eq(turns.id, t.id)).run();
      this.log.append({
        type: "turn.error",
        sessionId: t.sessionId,
        turnId: t.id,
        code: "gateway_restart",
        message: "The gateway restarted while this turn was running.",
        timestamp: Date.now(),
      });
    }
  }

  async prompt(sessionId: string, text: string): Promise<{ turnId: string }> {
    this.getSession(sessionId);
    const live = this.liveFor(sessionId);
    if (this.closed || live.stopping) throw new Error(`Session ${sessionId} is shutting down`);
    if (live.turn) throw new TurnInProgressError(sessionId);

    const turn: Turn = { id: randomUUID(), assistantText: "", cancelRequested: false };
    live.turn = turn; // claim synchronously so a concurrent prompt sees it
    clearTimeout(live.idleTimer);
    const now = Date.now();
    this.deps.db
      .insert(turns)
      .values({ id: turn.id, sessionId, userPrompt: text, status: "running", createdAt: now })
      .run();
    this.touch(sessionId);
    this.emit({ type: "turn.started", sessionId, turnId: turn.id, prompt: text, timestamp: now });

    live.turnDone = this.runTurn(sessionId, turn, text);
    return { turnId: turn.id };
  }

  async cancel(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live?.turn) return;
    live.turn.cancelRequested = true;
    if (live.conn && live.acpSessionId && !live.conn.signal.aborted) {
      await live.conn.agent.notify(methods.agent.session.cancel, { sessionId: live.acpSessionId });
    }
  }

  subscribe(
    sessionId: string,
    afterSeq: number,
    signal?: AbortSignal,
  ): AsyncIterable<SequencedEvent> {
    return this.log.subscribe(sessionId, afterSeq, signal);
  }

  async destroy(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (live) {
      live.stopping = true;
      clearTimeout(live.idleTimer);
      this.closeConnection(live); // aborts an in-flight prompt
      await this.settle(live); // a booting sandbox must exist (and be recorded) before we destroy it
      this.live.delete(sessionId);
    }
    const row = this.deps.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (row?.sandboxId) await this.deps.sandboxes.destroy(row.sandboxId);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const live of this.live.values()) live.stopping = true;
    await Promise.all([...this.live.keys()].map((id) => this.stopSandbox(id, "gateway shutdown")));
  }

  /** Waits until boot and the current turn are done. Both bail out quickly once `stopping` is set. */
  private async settle(live: Live): Promise<void> {
    await live.booting?.catch(() => {});
    await live.turnDone;
  }

  /** boot() checkpoint: abandon the boot if the session is being destroyed or the gateway is closing. */
  private checkNotStopping(live: Live): void {
    if (live.stopping) throw new TurnFailure("shutting_down", "Session is shutting down");
  }

  // ---------------------------------------------------------------- turn

  private async runTurn(sessionId: string, turn: Turn, text: string): Promise<void> {
    const live = this.liveFor(sessionId);
    try {
      await this.ensureReady(sessionId);
      let stopReason: StopReason = "cancelled";
      if (!turn.cancelRequested) {
        const conn = live.conn!;
        const res = await conn.agent
          .request(methods.agent.session.prompt, {
            sessionId: live.acpSessionId!,
            prompt: [{ type: "text", text }],
          })
          .catch((err: unknown) => {
            if (conn.signal.aborted) {
              throw new TurnFailure("sandbox_disconnected", "Lost the connection to the sandbox.");
            }
            throw new TurnFailure("agent_error", errorMessage(err));
          });
        stopReason = res.stopReason;
      }
      this.finishTurn(turn, stopReason === "cancelled" ? "cancelled" : "completed", {
        stopReason,
      });
      this.emit({
        type: "turn.completed",
        sessionId,
        turnId: turn.id,
        stopReason,
        timestamp: Date.now(),
      });
    } catch (err) {
      const code = err instanceof TurnFailure ? err.code : "internal_error";
      this.finishTurn(turn, "error", { stopReason: null });
      this.emit({
        type: "turn.error",
        sessionId,
        turnId: turn.id,
        code,
        message: errorMessage(err),
        timestamp: Date.now(),
      });
    } finally {
      if (live.turn === turn) live.turn = undefined;
      this.touch(sessionId);
      this.armIdle(sessionId);
    }
  }

  private finishTurn(
    turn: Turn,
    status: "completed" | "cancelled" | "error",
    extra: { stopReason: string | null },
  ): void {
    this.deps.db
      .update(turns)
      .set({ status, assistantText: turn.assistantText, stopReason: extra.stopReason })
      .where(eq(turns.id, turn.id))
      .run();
  }

  // ---------------------------------------------------------------- sandbox + ACP

  private ensureReady(sessionId: string): Promise<void> {
    const live = this.liveFor(sessionId);
    if (live.conn && !live.conn.signal.aborted) return Promise.resolve();
    live.booting ??= this.boot(sessionId).finally(() => {
      live.booting = undefined;
    });
    return live.booting;
  }

  private async boot(sessionId: string): Promise<void> {
    const live = this.liveFor(sessionId);
    const { db, sandboxes } = this.deps;
    let conn: ClientConnection | undefined;
    try {
      const row = this.getSession(sessionId);
      this.lifecycle(sessionId, "creating");
      const token = row.sandboxToken ?? randomBytes(32).toString("base64url");
      const env = { ...(await this.deps.launchEnv(row)), SANDBOX_TOKEN: token };
      this.checkNotStopping(live);
      const info = await sandboxes.createAndStart({
        sessionId,
        sandboxId: row.sandboxId ?? undefined,
        env,
      });
      db.update(sessions)
        .set({ sandboxId: info.sandboxId, sandboxToken: token })
        .where(eq(sessions.id, sessionId))
        .run();
      // The sandbox now exists and is recorded, so whoever is stopping us can find and remove it.
      this.checkNotStopping(live);

      this.lifecycle(sessionId, "booting");
      await this.waitHealthy(info.sandboxId, live);
      this.checkNotStopping(live);

      this.lifecycle(sessionId, "acp_handshaking");
      conn = this.connectionFor(sessionId).connect(
        createWebSocketStream(info.acpWsUrl, {
          WebSocket: WebSocket as never,
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      live.pendingConn = conn;
      const init = await conn.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const { acpSessionId, configOptions, contextReset } = await this.openAcpSession(
        conn,
        init,
        row.acpSessionId,
      );
      await this.selectModel(conn, acpSessionId, configOptions, row.model);
      this.checkNotStopping(live);

      live.pendingConn = undefined;
      live.conn = conn;
      live.acpSessionId = acpSessionId;
      const opened = conn;
      void opened.closed.then(() => this.onConnectionClosed(sessionId, opened));
      db.update(sessions).set({ acpSessionId }).where(eq(sessions.id, sessionId)).run();
      this.lifecycle(sessionId, "ready", contextReset ? "context_reset" : undefined);
    } catch (err) {
      live.pendingConn = undefined;
      if (conn) {
        live.intentionalClose.add(conn);
        conn.close();
      }
      const shuttingDown = err instanceof TurnFailure && err.code === "shutting_down";
      this.lifecycle(sessionId, shuttingDown ? "stopped" : "error", errorMessage(err));
      throw err instanceof TurnFailure
        ? err
        : new TurnFailure("sandbox_boot_failed", errorMessage(err));
    }
  }

  /** resume > load > new (INIT.md §8.4). */
  private async openAcpSession(
    conn: ClientConnection,
    init: InitializeResponse,
    previous: string | null,
  ): Promise<{
    acpSessionId: string;
    configOptions: SessionConfigOption[];
    contextReset: boolean;
  }> {
    const base: NewSessionRequest = { cwd: "/workspace", mcpServers: [] };
    if (previous && init.agentCapabilities?.sessionCapabilities?.resume) {
      try {
        const res = await conn.agent.request(methods.agent.session.resume, {
          ...base,
          sessionId: previous,
        });
        return {
          acpSessionId: previous,
          configOptions: res.configOptions ?? [],
          contextReset: false,
        };
      } catch (err) {
        this.diag(`session/resume failed, starting a new session: ${errorMessage(err)}`);
      }
    }
    // session/load is not implemented: no engine we target needs it yet (dsh offers resume).
    const res = await conn.agent.request(methods.agent.session.new, base);
    return {
      acpSessionId: res.sessionId,
      configOptions: res.configOptions ?? [],
      contextReset: previous !== null,
    };
  }

  /** Matches the session's model against the agent's model option by display name or raw value. */
  private async selectModel(
    conn: ClientConnection,
    acpSessionId: string,
    configOptions: SessionConfigOption[],
    model: string,
  ): Promise<void> {
    const opt = configOptions.find((o) => o.category === "model" || o.id === "model");
    if (!opt || opt.type !== "select") return;
    const choices = opt.options.flatMap((o) => ("group" in o ? o.options : [o]));
    const match = choices.find((c) => c.name === model || c.value === model);
    if (!match) {
      this.diag(`model "${model}" not offered by the agent; keeping ${String(opt.currentValue)}`);
      return;
    }
    if (match.value === opt.currentValue) return;
    await conn.agent.request(methods.agent.session.setConfigOption, {
      sessionId: acpSessionId,
      configId: opt.id,
      value: match.value,
    });
  }

  private connectionFor(sessionId: string) {
    return client({ name: "cloud-harness-gateway" })
      .onNotification(methods.client.session.update, ({ params }) => {
        const turn = this.live.get(sessionId)?.turn;
        if (!turn) return; // e.g. stray updates outside a turn
        const u = params.update;
        if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
          turn.assistantText += u.content.text;
        }
        this.emit({
          type: "acp.session_update",
          sessionId,
          turnId: turn.id,
          update: u,
          timestamp: Date.now(),
        });
      })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        // MVP: the sandbox is the isolation boundary, so grant once (INIT.md §5.2).
        const allow =
          params.options.find((o) => o.kind === "allow_once") ??
          params.options.find((o) => o.kind === "allow_always");
        return allow
          ? { outcome: { outcome: "selected", optionId: allow.optionId } }
          : { outcome: { outcome: "cancelled" } };
      });
  }

  private async waitHealthy(sandboxId: string, live: Live): Promise<void> {
    const deadline = Date.now() + this.healthTimeoutMs;
    while (Date.now() < deadline) {
      this.checkNotStopping(live);
      if (await this.deps.sandboxes.checkHealth(sandboxId)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new TurnFailure(
      "sandbox_boot_failed",
      `Sandbox not healthy after ${this.healthTimeoutMs}ms`,
    );
  }

  private onConnectionClosed(sessionId: string, conn: ClientConnection): void {
    const live = this.live.get(sessionId);
    if (!live || live.conn !== conn) return;
    live.conn = undefined;
    if (live.intentionalClose.has(conn)) return;
    this.lifecycle(sessionId, "error", "sandbox_disconnected");
  }

  private closeConnection(live: Live): void {
    // A handshake still in flight is aborted too, so a stuck agent cannot block destroy/close.
    if (live.pendingConn) {
      live.intentionalClose.add(live.pendingConn);
      live.pendingConn.close();
    }
    if (!live.conn) return;
    live.intentionalClose.add(live.conn);
    live.conn.close();
    live.conn = undefined;
  }

  // ---------------------------------------------------------------- idle reaping

  private armIdle(sessionId: string): void {
    const live = this.liveFor(sessionId);
    clearTimeout(live.idleTimer);
    if (live.stopping) return;
    live.idleTimer = setTimeout(() => {
      if (live.turn || live.booting || !live.conn) return;
      void this.stopSandbox(sessionId, "idle");
    }, this.idleTimeoutMs);
    live.idleTimer.unref();
  }

  private async stopSandbox(sessionId: string, reason: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) return;
    clearTimeout(live.idleTimer);
    const hadConnection = !!live.conn;
    this.closeConnection(live);
    if (live.stopping) await this.settle(live);
    const row = this.deps.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (row?.sandboxId) await this.deps.sandboxes.stop(row.sandboxId).catch(() => {});
    if (hadConnection) this.lifecycle(sessionId, "stopped", reason);
  }

  // ---------------------------------------------------------------- helpers

  private liveFor(sessionId: string): Live {
    let live = this.live.get(sessionId);
    if (!live) {
      live = { intentionalClose: new WeakSet() };
      this.live.set(sessionId, live);
    }
    return live;
  }

  private getSession(sessionId: string): SessionRow {
    const row = this.deps.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row) throw new SessionNotFoundError(sessionId);
    return row;
  }

  private touch(sessionId: string): void {
    this.deps.db
      .update(sessions)
      .set({ lastActiveAt: Date.now() })
      .where(eq(sessions.id, sessionId))
      .run();
  }

  private lifecycle(sessionId: string, status: SandboxLifecycleStatus, message?: string): void {
    this.deps.db
      .update(sessions)
      .set({ sandboxStatus: status })
      .where(eq(sessions.id, sessionId))
      .run();
    this.emit({
      type: "sandbox.lifecycle",
      sessionId,
      status,
      ...(message ? { message } : {}),
      timestamp: Date.now(),
    });
  }

  private emit(event: GatewaySseEvent): void {
    this.log.append(event);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
