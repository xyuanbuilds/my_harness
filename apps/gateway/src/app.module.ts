import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  Inject,
  Injectable,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./auth.guard";
import type { GatewayConfig } from "./config";
import { openDatabase, type Db } from "./db/database";
import { HealthController } from "./health.controller";
import { ProviderController } from "./provider/provider.controller";
import { ProviderService } from "./provider/provider.service";
import { createSessionRuntime } from "./runtime/default-session-runtime";
import { DockerSandboxProvider } from "./runtime/docker-sandbox-provider";
import { LocalProcessSandboxProvider } from "./runtime/local-process-sandbox-provider";
import type { SandboxProvider } from "./runtime/sandbox-provider";
import type { SessionRuntime } from "./runtime/session-runtime";
import { SessionController } from "./session/session.controller";
import { SessionService } from "./session/session.service";
import { CONFIG, DB, RUNTIME } from "./tokens";

@Injectable()
class RuntimeShutdown implements OnApplicationShutdown {
  constructor(@Inject(RUNTIME) private readonly runtime: SessionRuntime) {}

  async onApplicationShutdown(): Promise<void> {
    await this.runtime.close();
  }
}

function sandboxProvider(config: GatewayConfig): SandboxProvider {
  if (config.sandboxDriver === "local") {
    const baseDir = resolve(config.localSandboxDir);
    mkdirSync(baseDir, { recursive: true });
    return new LocalProcessSandboxProvider({
      baseDir,
      tunnelCommand: config.localTunnelCommand,
      log: (l) => process.stderr.write(l),
    });
  }
  return new DockerSandboxProvider({ image: config.sandboxImage });
}

@Module({})
export class AppModule {
  static forRoot(config: GatewayConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, ProviderController, SessionController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useFactory: () => openDatabase(config.databasePath) },
        {
          provide: RUNTIME,
          inject: [DB, ProviderService],
          useFactory: (db: Db, providers: ProviderService) =>
            createSessionRuntime({
              db,
              sandboxes: sandboxProvider(config),
              launchEnv: async (session) => ({
                ...providers.launchEnv(session.providerId),
                ...(config.agentCmd ? { ACP_AGENT_CMD: config.agentCmd } : {}),
              }),
              idleTimeoutMs: config.idleTimeoutMs,
              log: (l) => process.stderr.write(`[runtime] ${l}\n`),
            }),
        },
        { provide: APP_GUARD, useClass: AuthGuard },
        ProviderService,
        SessionService,
        RuntimeShutdown,
      ],
    };
  }
}
