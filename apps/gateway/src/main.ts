import { createApp } from "./app";
import { loadConfig } from "./config";

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  if (!config.gatewayToken) {
    process.stderr.write("[gateway] WARNING: GATEWAY_TOKEN is unset; the API is unauthenticated\n");
  }
  const app = await createApp(config);
  await app.listen(config.port);
  process.stderr.write(
    `[gateway] listening on :${config.port} (sandbox driver: ${config.sandboxDriver})\n`,
  );
}

void bootstrap();
