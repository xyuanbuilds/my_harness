import { z } from "zod";
import type {
  CreateSessionRequest,
  PromptRequest,
  ProviderDriver,
  UpsertProviderRequest,
} from "./dto.ts";

/**
 * Runtime validators for request bodies. Each is checked against its DTO so the type and the
 * schema cannot drift apart.
 */
const providerDriver = z.enum(["deepseek", "openai-compatible"] satisfies ProviderDriver[], {
  error: 'driver must be "deepseek" or "openai-compatible"',
});

export const promptRequestSchema = z.object({
  text: z
    .string({ error: "text is required" })
    .refine((t) => t.trim().length > 0, { error: "text is required" }),
}) satisfies z.ZodType<PromptRequest>;

export const createSessionRequestSchema = z.object({
  title: z.string().optional(),
  providerId: z.string().optional(),
  model: z.string().optional(),
}) satisfies z.ZodType<CreateSessionRequest>;

export const upsertProviderRequestSchema = z
  .object({
    id: z.string().optional(),
    name: z
      .string({ error: "name is required" })
      .refine((n) => n.trim().length > 0, { error: "name is required" }),
    driver: providerDriver,
    baseUrl: z
      .string({ error: "baseUrl must be an http(s) URL" })
      .regex(/^https?:\/\//, { error: "baseUrl must be an http(s) URL" }),
    apiKey: z.string().optional(),
    models: z
      .array(z.string(), { error: "models must be non-empty" })
      .min(1, { error: "models must be non-empty" }),
    defaultModel: z.string({ error: "defaultModel must be one of models" }),
    isDefault: z.boolean().optional(),
  })
  .refine((p) => p.models.includes(p.defaultModel), {
    error: "defaultModel must be one of models",
    path: ["defaultModel"],
  }) satisfies z.ZodType<UpsertProviderRequest>;
