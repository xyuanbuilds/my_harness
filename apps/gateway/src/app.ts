import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import helmet from "helmet";
import { AppModule } from "./app.module";
import type { GatewayConfig } from "./config";
import { DomainExceptionFilter } from "./domain-exception.filter";
import { requestLog, type LogLine } from "./request-log.middleware";

export interface CreateAppOptions {
  /** Receives one access-log line per finished request. Defaults to stderr. */
  accessLog?: LogLine;
}

export async function createApp(
  config: GatewayConfig,
  opts: CreateAppOptions = {},
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config), { logger: ["error", "warn"] });
  const accessLog = opts.accessLog ?? ((l) => process.stderr.write(`[http] ${l}\n`));
  // Registered first so even rejected (401/429) requests are logged and carry a request id.
  app.use(requestLog(accessLog));
  app.use(helmet());
  if (config.corsOrigins.length > 0) {
    app.enableCors({
      origin: config.corsOrigins,
      allowedHeaders: ["Authorization", "Content-Type", "Last-Event-ID", "X-Request-Id"],
      exposedHeaders: ["X-Request-Id"],
    });
  }
  app.setGlobalPrefix("api");
  app.useGlobalFilters(new DomainExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
