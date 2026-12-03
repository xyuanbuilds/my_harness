import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      // @repo/shared resolves to its built output, so build workspace dependencies first.
      test: { command: "vp test", dependsOn: [{ task: "build", from: "dependencies" }] },
    },
  },
});
