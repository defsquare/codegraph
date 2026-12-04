import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A MODEL PACKAGE (CLAUDE.md, hard boundaries; PLAN.md §32.9): pure
 * computation over a behaviour document. It imports the behaviour package,
 * the analyzer and core, and nothing else: no frontend, no provider, nothing
 * of Node's — no file, no process, no network. The synthesis and the
 * transport of later steps come through ports, never from here.
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../package.json", import.meta.url));
const ALLOWED = ["@codegraph/behaviour", "@codegraph/analyzer", "@codegraph/core"];

function specifiers(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^"'\n]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gmu)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? match[4] ?? "",
  );
}

const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));

describe("the scenarios package's boundary", () => {
  it("has source files to check", () => {
    expect(files).toEqual(expect.arrayContaining(["model.ts", "targets.ts", "index.ts"]));
  });

  it.each(files)("%s imports only behaviour, the analyzer, core and its own modules", (file) => {
    const foreign = specifiers(readFileSync(`${SRC}${file}`, "utf8")).filter((specifier) => !specifier.startsWith("./") && !ALLOWED.includes(specifier));
    expect(foreign).toEqual([]);
  });

  it.each(files)("%s names no global that reaches outside: process, fetch, a timer", (file) => {
    const code = readFileSync(`${SRC}${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
    expect(code).not.toMatch(/\b(?:process|fetch|setTimeout|setInterval|globalThis)\b/u);
  });

  it("depends on behaviour, the analyzer and core alone", () => {
    const manifest = JSON.parse(readFileSync(PACKAGE, "utf8")) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...ALLOWED].sort());
  });
});
