import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests run against core's, the analyzer's, behaviour's, dataop's and
 * domain's SOURCE, so this package's suite never reads a stale `dist/`.
 * Consumers still resolve them through their package `exports` maps;
 * `pnpm -r build` keeps that honest.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@codegraph/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      "@codegraph/analyzer": fileURLToPath(new URL("../analyzer/src/index.ts", import.meta.url)),
      "@codegraph/behaviour": fileURLToPath(new URL("../behaviour/src/index.ts", import.meta.url)),
      "@codegraph/dataop": fileURLToPath(new URL("../dataop/src/index.ts", import.meta.url)),
      "@codegraph/domain": fileURLToPath(new URL("../domain/src/index.ts", import.meta.url)),
    },
  },
});
