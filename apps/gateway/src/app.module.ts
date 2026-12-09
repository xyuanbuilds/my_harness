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
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { AuthGuard } from "./auth.guard";
import type { GatewayConfig } from "./config";
import { openDatabase, type Db } from "./db/database";
import { HealthController } from "./health.controller";
import { ProviderController } from "./provider/provider.controller";
import { ProviderService } from "./provider/provider.service";
import { createSessionRuntime } from "./runtime/default-session-runtime";
import { DockerSandboxBackend } from "./runtime/docker-sandbox-backend";
import { LocalProcessSandboxBackend } from "./runtime/local-process-sandbox-backend";
import type { SandboxBackend } from "./runtime/sandbox-backend";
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

function sandboxBackend(config: GatewayConfig): SandboxBackend {
  if (config.sandboxDriver === "local") {
    const baseDir = resolve(config.localSandboxDir);
    mkdirSync(baseDir, { recursive: true });
    return new LocalProcessSandboxBackend({
      baseDir,
      tunnelCommand: config.localTunnelCommand,
      log: (l) => process.stderr.write(l),
    });
  }
  return new DockerSandboxBackend({ image: config.sandboxImage });
}

@Module({})
export class AppModule {
  static forRoot(config: GatewayConfig): DynamicModule {
    const limited = config.rateLimitPerMin > 0;
    return {
      module: AppModule,
      imports: limited
        ? [ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.rateLimitPerMin }])]
        : [],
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
              sandboxes: sandboxBackend(config),
              launchEnv: async (session) => ({
                ...providers.launchEnv(session.providerId),
                ...(config.agentCmd ? { ACP_AGENT_CMD: config.agentCmd } : {}),
              }),
              idleTimeoutMs: config.idleTimeoutMs,
              log: (l) => process.stderr.write(`[runtime] ${l}\n`),
            }),
        },
        // Guards run in registration order: throttle first so token guessing is rate limited.
        ...(limited ? [{ provide: APP_GUARD, useClass: ThrottlerGuard }] : []),
        { provide: APP_GUARD, useClass: AuthGuard },
        ProviderService,
        SessionService,
        RuntimeShutdown,
      ],
    };
  }
}
