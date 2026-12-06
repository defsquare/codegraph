import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A MODEL PACKAGE (CLAUDE.md, hard boundaries; PLAN.md §32.9): pure
 * computation over a behaviour document and the domain model it is joined
 * to. It imports the behaviour package, the analyzer, core and, for its
 * TYPES only, the domain package (M32b: the lowered model is handed in, never
 * built here), and nothing else: not insights, not llm, not the command line,
 * no frontend, nothing of Node's — no file, no process, no network. The
 * synthesis and the transport of later steps come through ports.
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../package.json", import.meta.url));
const ALLOWED = ["@codegraph/behaviour", "@codegraph/analyzer", "@codegraph/core"];
/** Imported for its types alone: `import type`, erased from the build. */
const TYPES_ONLY = ["@codegraph/domain"];

function specifiers(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^"'\n]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gmu)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? match[4] ?? "",
  );
}

const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));

describe("the scenarios package's boundary", () => {
  it("has source files to check", () => {
    expect(files).toEqual(expect.arrayContaining(["model.ts", "targets.ts", "join.ts", "documents.ts", "lowered.ts", "index.ts"]));
  });

  it.each(files)("%s imports only behaviour, the analyzer, core, domain's types and its own modules", (file) => {
    const foreign = specifiers(readFileSync(`${SRC}${file}`, "utf8")).filter((specifier) => !specifier.startsWith("./") && !ALLOWED.includes(specifier) && !TYPES_ONLY.includes(specifier));
    expect(foreign).toEqual([]);
  });

  it.each(files)("%s imports domain for types alone", (file) => {
    const text = readFileSync(`${SRC}${file}`, "utf8");
    const values = [...text.matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gmu)].map((match) => match[1]).filter((specifier) => TYPES_ONLY.includes(specifier ?? ""));
    expect(values).toEqual([]);
  });

  it("names none of insights, llm or the command line, even in a type", () => {
    for (const file of files) {
      const text = readFileSync(`${SRC}${file}`, "utf8");
      expect(text, file).not.toMatch(/@codegraph\/(?:insights|llm|cli)\b/u);
    }
  });

  it.each(files)("%s names no global that reaches outside: process, fetch, a timer", (file) => {
    const code = readFileSync(`${SRC}${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
    expect(code).not.toMatch(/\b(?:process|fetch|setTimeout|setInterval|globalThis)\b/u);
  });

  it("depends on behaviour, the analyzer, core and domain alone", () => {
    const manifest = JSON.parse(readFileSync(PACKAGE, "utf8")) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...ALLOWED, ...TYPES_ONLY].sort());
  });
});
