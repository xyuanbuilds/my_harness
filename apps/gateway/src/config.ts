import { resolve } from "node:path";

export interface GatewayConfig {
  port: number;
  /** Single-user auth (INIT.md §8.6). Unset disables auth — local development only. */
  gatewayToken: string | undefined;
  /** 32-byte AES-256-GCM key for provider credentials. */
  encKey: Buffer;
  databasePath: string;
  sandboxDriver: "docker" | "local";
  sandboxImage: string;
  /** Root for LocalProcessSandboxProvider sandboxes. */
  localSandboxDir: string;
  /** argv that starts acp-tunnel for the local driver. */
  localTunnelCommand: string[];
  /** Overrides the sandbox's ACP_AGENT_CMD (e.g. a fake agent in tests). */
  agentCmd: string | undefined;
  idleTimeoutMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const rawKey = env.PROVIDER_ENC_KEY;
  if (!rawKey) throw new Error("PROVIDER_ENC_KEY is required (32 random bytes, base64)");
  const encKey = Buffer.from(rawKey, "base64");
  if (encKey.length !== 32) throw new Error("PROVIDER_ENC_KEY must decode to exactly 32 bytes");

  const driver = env.SANDBOX_DRIVER ?? "docker";
  if (driver !== "docker" && driver !== "local") {
    throw new Error(`SANDBOX_DRIVER must be "docker" or "local", got "${driver}"`);
  }

  return {
    port: Number(env.PORT ?? 3000),
    gatewayToken: env.GATEWAY_TOKEN || undefined,
    encKey,
    databasePath: env.DATABASE_PATH ?? "./data/gateway.db",
    sandboxDriver: driver,
    sandboxImage: env.SANDBOX_IMAGE ?? "cloud-harness/sandbox:dev",
    localSandboxDir: env.LOCAL_SANDBOX_DIR ?? "./data/sandboxes",
    // Same depth from src/ (tests) and dist/ (runtime).
    localTunnelCommand: ["node", resolve(__dirname, "../../../packages/acp-tunnel/dist/index.mjs")],
    agentCmd: env.ACP_AGENT_CMD || undefined,
    idleTimeoutMs: Number(env.IDLE_TIMEOUT_MS ?? 15 * 60_000),
  };
}
