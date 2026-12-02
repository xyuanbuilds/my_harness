import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { AppModule } from "./app.module";
import type { GatewayConfig } from "./config";

export async function createApp(config: GatewayConfig): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config), { logger: ["error", "warn"] });
  app.setGlobalPrefix("api");
  app.enableShutdownHooks();
  return app;
}
