import { randomUUID } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type {
  CreateSessionRequest,
  GatewaySseEvent,
  SessionDetail,
  SessionView,
} from "@repo/shared";
import { asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/database";
import { sessionEvents, sessions, turns } from "../db/schema";
import { ProviderService } from "../provider/provider.service";
import type { SessionRuntime } from "../runtime/session-runtime";
import { DB, RUNTIME } from "../tokens";

type SessionRow = typeof sessions.$inferSelect;

/** Session records (CRUD). Execution lives behind SessionRuntime. */
@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RUNTIME) private readonly runtime: SessionRuntime,
    @Inject(ProviderService) private readonly providers: ProviderService,
  ) {}

  create(req: CreateSessionRequest): SessionView {
    const provider = req.providerId
      ? this.providers.get(req.providerId)
      : this.providers.getDefault();
    if (!provider) throw new BadRequestException("Configure a provider first");
    const models = JSON.parse(provider.modelsJson) as string[];
    const model = req.model ?? provider.defaultModel;
    if (!models.includes(model)) {
      throw new BadRequestException(`Model ${model} is not offered by provider ${provider.name}`);
    }
    const now = Date.now();
    const id = randomUUID();
    this.db
      .insert(sessions)
      .values({
        id,
        title: req.title?.trim() || "New session",
        providerId: provider.id,
        model,
        lastActiveAt: now,
        createdAt: now,
      })
      .run();
    return toView(this.getRow(id));
  }

  list(): SessionView[] {
    return this.db.select().from(sessions).orderBy(desc(sessions.lastActiveAt)).all().map(toView);
  }

  detail(id: string): SessionDetail {
    const row = this.getRow(id);
    const turnRows = this.db
      .select()
      .from(turns)
      .where(eq(turns.sessionId, id))
      .orderBy(asc(turns.createdAt))
      .all();
    const events = this.db
      .select({ seq: sessionEvents.seq, payloadJson: sessionEvents.payloadJson })
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, id))
      .orderBy(asc(sessionEvents.seq))
      .all()
      .map((e) => ({ seq: e.seq, event: JSON.parse(e.payloadJson) as GatewaySseEvent }));
    return {
      ...toView(row),
      turns: turnRows.map((t) => ({
        id: t.id,
        userPrompt: t.userPrompt,
        assistantText: t.assistantText,
        stopReason: t.stopReason,
        status: t.status,
        createdAt: t.createdAt,
      })),
      events,
    };
  }

  async remove(id: string): Promise<void> {
    this.getRow(id);
    await this.runtime.dispose(id);
    this.db.transaction((tx) => {
      tx.delete(sessionEvents).where(eq(sessionEvents.sessionId, id)).run();
      tx.delete(turns).where(eq(turns.sessionId, id)).run();
      tx.delete(sessions).where(eq(sessions.id, id)).run();
    });
  }

  assertExists(id: string): void {
    this.getRow(id);
  }

  private getRow(id: string): SessionRow {
    const row = this.db.select().from(sessions).where(eq(sessions.id, id)).get();
    if (!row) throw new NotFoundException(`Session ${id} not found`);
    return row;
  }
}

function toView(r: SessionRow): SessionView {
  return {
    id: r.id,
    title: r.title,
    providerId: r.providerId,
    model: r.model,
    sandboxStatus: r.sandboxStatus,
    lastActiveAt: r.lastActiveAt,
    createdAt: r.createdAt,
  };
}
