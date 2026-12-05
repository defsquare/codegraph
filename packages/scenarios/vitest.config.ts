import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests run against core's, the analyzer's and behaviour's SOURCE, so this
 * package's suite never reads a stale `dist/`. Consumers still resolve the
 * three through their package `exports` maps; `pnpm -r build` keeps that honest.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@codegraph/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      "@codegraph/analyzer": fileURLToPath(new URL("../analyzer/src/index.ts", import.meta.url)),
      "@codegraph/behaviour": fileURLToPath(new URL("../behaviour/src/index.ts", import.meta.url)),
    },
  },
});
