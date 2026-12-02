import Docker from "dockerode";
import type {
  SandboxInstanceInfo,
  SandboxLaunchOptions,
  SandboxProvider,
} from "./sandbox-provider";

export const SESSION_LABEL = "cloud-harness.session";
const TUNNEL_PORT = "3080/tcp";

export interface DockerSandboxOptions {
  image: string;
  docker?: Docker;
  memoryMb?: number;
  cpuCores?: number;
}

/**
 * One container per session (INIT.md §5.1). Ports are published on 127.0.0.1 only, with a random
 * host port that changes on every start, so the URL is re-read from `inspect` each time.
 */
export class DockerSandboxProvider implements SandboxProvider {
  private readonly docker: Docker;

  constructor(private readonly opts: DockerSandboxOptions) {
    this.docker = opts.docker ?? new Docker();
  }

  async createAndStart(launch: SandboxLaunchOptions): Promise<SandboxInstanceInfo> {
    if (launch.sandboxId) {
      const existing = this.docker.getContainer(launch.sandboxId);
      const state = await existing.inspect().catch((err: unknown) => {
        if (statusOf(err) === 404) return null;
        throw err;
      });
      if (state) {
        if (!state.State.Running) await existing.start();
        return this.info(launch.sandboxId, "creating");
      }
    }

    const container = await this.docker.createContainer({
      Image: this.opts.image,
      Env: Object.entries(launch.env).map(([k, v]) => `${k}=${v}`),
      Labels: { [SESSION_LABEL]: launch.sessionId },
      ExposedPorts: { [TUNNEL_PORT]: {} },
      HostConfig: {
        PortBindings: { [TUNNEL_PORT]: [{ HostIp: "127.0.0.1", HostPort: "" }] },
        Memory: (launch.memoryMb ?? this.opts.memoryMb ?? 2048) * 1024 * 1024,
        NanoCpus: Math.round((launch.cpuCores ?? this.opts.cpuCores ?? 2) * 1e9),
        PidsLimit: 256,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
      },
    });
    await container.start();
    return this.info(container.id, "creating");
  }

  async stop(sandboxId: string): Promise<void> {
    await this.docker
      .getContainer(sandboxId)
      .stop({ t: 5 })
      .catch((err: unknown) => {
        if (![304, 404].includes(statusOf(err) ?? 0)) throw err; // already stopped / gone
      });
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.docker
      .getContainer(sandboxId)
      .remove({ force: true, v: true })
      .catch((err: unknown) => {
        if (statusOf(err) !== 404) throw err;
      });
  }

  async checkHealth(sandboxId: string): Promise<boolean> {
    try {
      const { healthHttpUrl } = await this.info(sandboxId, "running");
      const res = await fetch(healthHttpUrl, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async listOwned(): Promise<Array<{ sandboxId: string; sessionId: string }>> {
    const list = await this.docker.listContainers({
      filters: { label: [SESSION_LABEL], status: ["running"] },
    });
    return list.map((c) => ({ sandboxId: c.Id, sessionId: c.Labels[SESSION_LABEL] ?? "" }));
  }

  private async info(
    sandboxId: string,
    status: SandboxInstanceInfo["status"],
  ): Promise<SandboxInstanceInfo> {
    // Docker Desktop can report the binding as [] for a moment right after start.
    const deadline = Date.now() + 5000;
    let port: string | undefined;
    for (;;) {
      const state = await this.docker.getContainer(sandboxId).inspect();
      port = state.NetworkSettings.Ports[TUNNEL_PORT]?.[0]?.HostPort;
      if (port) break;
      if (!state.State.Running || Date.now() > deadline) {
        throw new Error(
          `Container ${sandboxId.slice(0, 12)} has no published port ` +
            `(state=${state.State.Status}, exit=${state.State.ExitCode})`,
        );
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return {
      sandboxId,
      acpWsUrl: `ws://127.0.0.1:${port}/acp`,
      healthHttpUrl: `http://127.0.0.1:${port}/health`,
      status,
    };
  }
}

function statusOf(err: unknown): number | undefined {
  return typeof err === "object" && err && "statusCode" in err
    ? (err as { statusCode: number }).statusCode
    : undefined;
}
