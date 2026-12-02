import { randomUUID } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ProviderView, TestProviderResponse, UpsertProviderRequest } from "@repo/shared";
import { asc, eq, ne } from "drizzle-orm";
import type { GatewayConfig } from "../config";
import type { Db } from "../db/database";
import { providers } from "../db/schema";
import { CONFIG, DB } from "../tokens";
import { decryptSecret, encryptSecret, maskSecret } from "./crypto";

type ProviderRow = typeof providers.$inferSelect;

const DEEPSEEK_OFFICIAL_BASE_URL = "https://api.deepseek.com";

@Injectable()
export class ProviderService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: GatewayConfig,
  ) {}

  list(): ProviderView[] {
    return this.db
      .select()
      .from(providers)
      .orderBy(asc(providers.createdAt))
      .all()
      .map((r) => this.toView(r));
  }

  get(id: string): ProviderRow {
    const row = this.db.select().from(providers).where(eq(providers.id, id)).get();
    if (!row) throw new NotFoundException(`Provider ${id} not found`);
    return row;
  }

  /** The default provider, else the oldest one. */
  getDefault(): ProviderRow | undefined {
    const all = this.db.select().from(providers).orderBy(asc(providers.createdAt)).all();
    return all.find((p) => p.isDefault) ?? all[0];
  }

  upsert(req: UpsertProviderRequest): ProviderView {
    validate(req);
    const existing = req.id
      ? this.db.select().from(providers).where(eq(providers.id, req.id)).get()
      : undefined;
    if (!existing && !req.apiKey)
      throw new BadRequestException("apiKey is required for a new provider");

    const id = existing?.id ?? randomUUID();
    const values = {
      name: req.name,
      driver: req.driver,
      baseUrl: req.baseUrl.replace(/\/+$/, ""),
      encryptedApiKey: req.apiKey
        ? encryptSecret(req.apiKey, this.config.encKey)
        : existing!.encryptedApiKey,
      modelsJson: JSON.stringify(req.models),
      defaultModel: req.defaultModel,
      isDefault: req.isDefault ?? existing?.isDefault ?? this.list().length === 0,
    };
    this.db.transaction((tx) => {
      if (values.isDefault) {
        tx.update(providers).set({ isDefault: false }).where(ne(providers.id, id)).run();
      }
      if (existing) tx.update(providers).set(values).where(eq(providers.id, id)).run();
      else
        tx.insert(providers)
          .values({ id, ...values, createdAt: Date.now() })
          .run();
    });
    return this.toView(this.get(id));
  }

  remove(id: string): void {
    this.get(id);
    this.db.delete(providers).where(eq(providers.id, id)).run();
  }

  /** Calls GET {baseUrl}/models with the stored key. */
  async test(id: string): Promise<TestProviderResponse> {
    const row = this.get(id);
    const started = Date.now();
    try {
      const res = await fetch(`${row.baseUrl}/models`, {
        headers: {
          Authorization: `Bearer ${decryptSecret(row.encryptedApiKey, this.config.encKey)}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Sandbox env for a provider (INIT.md §3.5): credentials only via process env, never files.
   * MVP limitation: both drivers go through dsh's DeepSeek route, so "openai-compatible" means an
   * endpoint that speaks the DeepSeek/OpenAI chat API and serves the configured model names.
   */
  launchEnv(providerId: string): Record<string, string> {
    const row = this.get(providerId);
    const env: Record<string, string> = {
      DEEPSEEK_API_KEY: decryptSecret(row.encryptedApiKey, this.config.encKey),
    };
    if (row.baseUrl !== DEEPSEEK_OFFICIAL_BASE_URL) env.DEEPSEEK_BASE_URL = row.baseUrl;
    return env;
  }

  private toView(r: ProviderRow): ProviderView {
    return {
      id: r.id,
      name: r.name,
      driver: r.driver,
      baseUrl: r.baseUrl,
      apiKeyMasked: maskSecret(decryptSecret(r.encryptedApiKey, this.config.encKey)),
      models: JSON.parse(r.modelsJson) as string[],
      defaultModel: r.defaultModel,
      isDefault: r.isDefault,
      createdAt: r.createdAt,
    };
  }
}

function validate(req: UpsertProviderRequest): void {
  const problems: string[] = [];
  if (!req.name?.trim()) problems.push("name is required");
  if (req.driver !== "deepseek" && req.driver !== "openai-compatible") {
    problems.push('driver must be "deepseek" or "openai-compatible"');
  }
  if (!/^https?:\/\//.test(req.baseUrl ?? "")) problems.push("baseUrl must be an http(s) URL");
  if (!Array.isArray(req.models) || req.models.length === 0)
    problems.push("models must be non-empty");
  if (!req.models?.includes(req.defaultModel)) problems.push("defaultModel must be one of models");
  if (problems.length) throw new BadRequestException(problems.join("; "));
}
