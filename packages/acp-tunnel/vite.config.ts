import { defineConfig } from "vite-plus";

// `ws` is a devDependency on purpose: tsdown bundles devDependencies, so dist/index.mjs
// is self-contained and the sandbox image needs no node_modules (INIT.md §4.2).
export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/tunnel.ts"],
    platform: "node",
    dts: false,
  },
});
