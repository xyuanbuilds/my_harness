import { createApp } from "./app";
import { loadConfig } from "./config";

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  if (!config.gatewayToken) {
    process.stderr.write(
      "[gateway] WARNING: running WITHOUT authentication (ALLOW_INSECURE_NO_AUTH=1)\n",
    );
  }
  if (config.sandboxDriver === "local") {
    process.stderr.write(
      "[gateway] WARNING: the local sandbox driver has no isolation; dev/test only\n",
    );
  }
  const app = await createApp(config);
  await app.listen(config.port, config.host);
  process.stderr.write(
    `[gateway] listening on ${config.host}:${config.port} (sandbox driver: ${config.sandboxDriver})\n`,
  );
}

void bootstrap();
