/**
 * Seam between SessionRuntime and wherever sandboxes physically run (INIT.md §3.4, §8.1).
 * Adapters: DockerSandboxProvider (production/local Docker) and LocalProcessSandboxProvider
 * (spawns acp-tunnel on the host; used by integration tests, no Docker required).
 *
 * Contract: the gateway talks to a sandbox only via `healthHttpUrl` and `acpWsUrl`.
 * No volume binds, no `docker exec`.
 */
export interface SandboxLaunchOptions {
  sessionId: string;
  /** Restart this previously stopped sandbox (keeping its filesystem) instead of creating a new one. */
  sandboxId?: string;
  /** Provider credentials, SANDBOX_TOKEN, ACP_AGENT_CMD, ... */
  env: Record<string, string>;
  memoryMb?: number;
  cpuCores?: number;
}

export interface SandboxInstanceInfo {
  sandboxId: string;
  /** e.g. ws://127.0.0.1:49152/acp locally, wss://<id>.sandbox.vendor.com/acp in the cloud. */
  acpWsUrl: string;
  healthHttpUrl: string;
  status: "creating" | "running" | "stopped" | "error";
}

export interface SandboxProvider {
  /**
   * Creates a sandbox, or restarts `opts.sandboxId` if it still exists. Resolves once the process is
   * started, not healthy. On restart the provider may ignore `opts.env` (Docker keeps the original env).
   */
  createAndStart(opts: SandboxLaunchOptions): Promise<SandboxInstanceInfo>;
  /** Stops but keeps the filesystem (/workspace, DSH_HOME) so the session can be resumed. */
  stop(sandboxId: string): Promise<void>;
  /** Removes the sandbox and its filesystem. */
  destroy(sandboxId: string): Promise<void>;
  checkHealth(sandboxId: string): Promise<boolean>;
  /** Sandboxes this provider created that are still alive; used for orphan cleanup on gateway start. */
  listOwned(): Promise<Array<{ sandboxId: string; sessionId: string }>>;
}
