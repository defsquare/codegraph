import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A MODEL PACKAGE (CLAUDE.md, hard boundaries; PLAN.md §31.7): pure
 * computation over the analyzer's graph and the readings it is handed. It
 * imports core, the analyzer and dataop alone: no frontend, no provider, not
 * `@codegraph/insights` (the readings are declared here), and nothing of Node's
 * that does I/O.
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../package.json", import.meta.url));
const ALLOWED = ["@codegraph/core", "@codegraph/analyzer", "@codegraph/dataop"];

function specifiers(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^"'\n]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gmu)].map((match) => match[1] ?? match[2] ?? "");
}

const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));

describe("the domain package's boundary", () => {
  it("has source files to check", () => {
    expect(files).toEqual(expect.arrayContaining(["model.ts", "lower.ts", "print.ts", "readings.ts", "index.ts"]));
  });

  it.each(files)("%s imports only core, the analyzer, dataop and its own modules", (file) => {
    const foreign = specifiers(readFileSync(`${SRC}${file}`, "utf8")).filter((specifier) => !specifier.startsWith("./") && !ALLOWED.includes(specifier));
    expect(foreign).toEqual([]);
  });

  it("depends on core, the analyzer and dataop alone", () => {
    const manifest = JSON.parse(readFileSync(PACKAGE, "utf8")) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...ALLOWED].sort());
  });
});
