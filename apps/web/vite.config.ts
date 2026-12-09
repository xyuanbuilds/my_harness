import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [react()],
  run: {
    tasks: {
      // Browser smoke test against a self-started gateway (local sandbox + fake agent): no Docker or
      // API key. Never cached, since a replayed pass would prove nothing.
      e2e: {
        command: "node e2e/ui-smoke.mjs",
        cache: false,
        dependsOn: ["@repo/gateway#build", "@repo/acp-tunnel#build", "@repo/shared#build"],
      },
      // @repo/shared resolves to its built output, so build workspace dependencies first.
      test: { command: "vp test", dependsOn: [{ task: "build", from: "dependencies" }] },
    },
  },
  server: {
    proxy: { "/api": process.env.GATEWAY_URL ?? "http://localhost:3000" },
  },
});
