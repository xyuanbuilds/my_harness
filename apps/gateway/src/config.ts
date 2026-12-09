import { resolve } from "node:path";

export interface GatewayConfig {
  port: number;
  /** Interface to bind. Defaults to loopback; the sandboxes run agents with full access (INIT.md §8.12). */
  host: string;
  /** Single-user auth (INIT.md §8.6). Undefined only when ALLOW_INSECURE_NO_AUTH=1 on a loopback host. */
  gatewayToken: string | undefined;
  /** 32-byte AES-256-GCM key for provider credentials. */
  encKey: Buffer;
  databasePath: string;
  sandboxDriver: "docker" | "local";
  sandboxImage: string;
  /** Root for LocalProcessSandboxBackend sandboxes. */
  localSandboxDir: string;
  /** argv that starts acp-tunnel for the local driver. */
  localTunnelCommand: string[];
  /** Overrides the sandbox's ACP_AGENT_CMD (e.g. a fake agent in tests). */
  agentCmd: string | undefined;
  idleTimeoutMs: number;
  /** Browser origins allowed by CORS. Empty (default) = no CORS headers; the dev proxy is same-origin. */
  corsOrigins: string[];
  /** Per-client request cap per minute (guards token brute-forcing); 0 disables limiting. */
  rateLimitPerMin: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const rawKey = env.PROVIDER_ENC_KEY;
  if (!rawKey) throw new Error("PROVIDER_ENC_KEY is required (32 random bytes, base64)");
  const encKey = Buffer.from(rawKey, "base64");
  if (encKey.length !== 32) throw new Error("PROVIDER_ENC_KEY must decode to exactly 32 bytes");

  const host = env.GATEWAY_HOST || "127.0.0.1";
  const gatewayToken = env.GATEWAY_TOKEN || undefined;
  if (!gatewayToken) {
    // Anyone who can reach this API can make a sandbox run arbitrary commands, so fail closed.
    if (env.ALLOW_INSECURE_NO_AUTH !== "1") {
      throw new Error(
        "GATEWAY_TOKEN is required. For local development only, set ALLOW_INSECURE_NO_AUTH=1 to run unauthenticated.",
      );
    }
    if (!isLoopback(host)) {
      throw new Error(`Refusing to run without GATEWAY_TOKEN on non-loopback host ${host}`);
    }
  }

  const driver = env.SANDBOX_DRIVER ?? "docker";
  if (driver !== "docker" && driver !== "local") {
    throw new Error(`SANDBOX_DRIVER must be "docker" or "local", got "${driver}"`);
  }

  return {
    port: Number(env.PORT ?? 3000),
    host,
    gatewayToken,
    encKey,
    databasePath: env.DATABASE_PATH ?? "./data/gateway.db",
    sandboxDriver: driver,
    sandboxImage: env.SANDBOX_IMAGE ?? "cloud-harness/sandbox:dev",
    localSandboxDir: env.LOCAL_SANDBOX_DIR ?? "./data/sandboxes",
    // Same depth from src/ (tests) and dist/ (runtime).
    localTunnelCommand: ["node", resolve(__dirname, "../../../packages/acp-tunnel/dist/index.mjs")],
    agentCmd: env.ACP_AGENT_CMD || undefined,
    idleTimeoutMs: Number(env.IDLE_TIMEOUT_MS ?? 15 * 60_000),
    corsOrigins: (env.CORS_ORIGINS ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
    rateLimitPerMin: Number(env.RATE_LIMIT_PER_MIN ?? 600),
  };
}

export function isLoopback(host: string): boolean {
  return (
    host === "localhost" || host === "::1" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host)
  );
}
