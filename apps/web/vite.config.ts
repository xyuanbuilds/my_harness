import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [react()],
  run: {
    tasks: {
      // @repo/shared resolves to its built output, so build workspace dependencies first.
      test: { command: "vp test", dependsOn: [{ task: "build", from: "dependencies" }] },
    },
  },
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
});
