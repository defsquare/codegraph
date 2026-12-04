import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests run against the SOURCE of core, analyzer and the model packages, so
 * `pnpm --filter @codegraph/cli test` needs no prior `pnpm -r build`. Real
 * consumers resolve both through their package `exports` maps to dist; CI's
 * `pnpm -r build` plus the built-binary check keep that path honest.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@codegraph/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      "@codegraph/analyzer": fileURLToPath(new URL("../analyzer/src/index.ts", import.meta.url)),
      "@codegraph/city": fileURLToPath(new URL("../city/src/index.ts", import.meta.url)),
      "@codegraph/dataop": fileURLToPath(new URL("../dataop/src/index.ts", import.meta.url)),
      // The subpath first: an alias matches a prefix, and `@codegraph/domain` would swallow it.
      "@codegraph/domain/properties": fileURLToPath(new URL("../domain/src/properties.ts", import.meta.url)),
      "@codegraph/domain": fileURLToPath(new URL("../domain/src/index.ts", import.meta.url)),
      "@codegraph/insights": fileURLToPath(new URL("../insights/src/index.ts", import.meta.url)),
      "@codegraph/llm": fileURLToPath(new URL("../llm/src/index.ts", import.meta.url)),
      "@codegraph/navigator": fileURLToPath(new URL("../navigator/src/index.ts", import.meta.url)),
      "@codegraph/behaviour": fileURLToPath(new URL("../behaviour/src/index.ts", import.meta.url)),
      "@codegraph/scenarios": fileURLToPath(new URL("../scenarios/src/index.ts", import.meta.url)),
      "@codegraph/scm": fileURLToPath(new URL("../scm/src/index.ts", import.meta.url)),
      "@codegraph/vocabulary": fileURLToPath(new URL("../vocabulary/src/index.ts", import.meta.url)),
    },
  },
});
