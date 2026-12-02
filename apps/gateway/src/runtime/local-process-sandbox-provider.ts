import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type {
  SandboxInstanceInfo,
  SandboxLaunchOptions,
  SandboxProvider,
} from "./sandbox-provider";

export interface LocalProcessSandboxOptions {
  /** Directory holding one subdirectory per sandbox (its /workspace and DSH_HOME equivalents). */
  baseDir: string;
  /** argv that starts acp-tunnel, e.g. ["node", ".../acp-tunnel/dist/index.mjs"]. */
  tunnelCommand: string[];
  log?: (line: string) => void;
}

interface Entry {
  sessionId: string;
  dir: string;
  env: Record<string, string>;
  port: number;
  child: ChildProcess | null;
}

/**
 * Runs acp-tunnel as a host process. No isolation: for tests and local development only.
 * Sandbox ids are only meaningful within this gateway process, so `listOwned` never reports orphans
 * from a previous run (their processes die with the gateway).
 */
export class LocalProcessSandboxProvider implements SandboxProvider {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly opts: LocalProcessSandboxOptions) {}

  async createAndStart(launch: SandboxLaunchOptions): Promise<SandboxInstanceInfo> {
    const existing = launch.sandboxId ? this.entries.get(launch.sandboxId) : undefined;
    const sandboxId = existing ? launch.sandboxId! : randomUUID();
    const entry: Entry = existing ?? {
      sessionId: launch.sessionId,
      dir: join(this.opts.baseDir, sandboxId),
      env: launch.env,
      port: 0,
      child: null,
    };
    if (entry.child) return this.info(sandboxId, entry, "running");

    const workspace = join(entry.dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(join(entry.dir, "home"), { recursive: true });
    entry.port = await freePort();

    const [cmd, ...args] = this.opts.tunnelCommand;
    const child = spawn(cmd!, args, {
      env: {
        ...process.env,
        ...entry.env, // like Docker: a restart reuses the env from creation
        PORT: String(entry.port),
        ACP_CWD: workspace,
        DSH_HOME: join(entry.dir, "home"),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (d: Buffer) =>
      this.opts.log?.(`[sandbox ${sandboxId.slice(0, 8)}] ${d.toString("utf8")}`),
    );
    child.once("exit", () => {
      if (entry.child === child) entry.child = null;
    });
    entry.child = child;
    this.entries.set(sandboxId, entry);
    return this.info(sandboxId, entry, "creating");
  }

  async stop(sandboxId: string): Promise<void> {
    const child = this.entries.get(sandboxId)?.child;
    if (!child || child.exitCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.stop(sandboxId);
    const entry = this.entries.get(sandboxId);
    if (!entry) return;
    rmSync(entry.dir, { recursive: true, force: true });
    this.entries.delete(sandboxId);
  }

  async checkHealth(sandboxId: string): Promise<boolean> {
    const entry = this.entries.get(sandboxId);
    if (!entry?.child) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${entry.port}/health`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listOwned(): Promise<Array<{ sandboxId: string; sessionId: string }>> {
    return [...this.entries]
      .filter(([, e]) => e.child)
      .map(([sandboxId, e]) => ({ sandboxId, sessionId: e.sessionId }));
  }

  private info(
    sandboxId: string,
    e: Entry,
    status: SandboxInstanceInfo["status"],
  ): SandboxInstanceInfo {
    return {
      sandboxId,
      acpWsUrl: `ws://127.0.0.1:${e.port}/acp`,
      healthHttpUrl: `http://127.0.0.1:${e.port}/health`,
      status,
    };
  }
}

async function freePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const { port } = srv.address() as { port: number };
  await new Promise((r) => srv.close(r));
  return port;
}
