import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getProfile } from "../src/profiles/index.js";

/**
 * A profile's `edgeMultiplicity` is a fact about the extractor that writes it
 * (docs/model-metamodel.md, MM-6, "Who merges edges today"), pinned here to the
 * committed snapshots so the datum cannot drift from what the producer does:
 *
 *   set     equal edges are merged — no two edge lines are byte-identical, and
 *           two lines equal once `member` is removed name different members
 *           (the MM-6 split of what used to be one edge);
 *   repeat  one edge per occurrence — the snapshot holds a byte-identical pair.
 */

const FIXTURES: Readonly<Record<string, string>> = {
  java: "java",
  csharp: "csharp",
  rb: "ruby",
  python: "python",
  ex: "elixir",
  ts: "typescript",
};

function edgeLines(dir: string): string[] {
  const path = fileURLToPath(new URL(`../../../fixtures/${dir}/expected/model.jsonl`, import.meta.url));
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.startsWith('{"t":"x"'));
}

function repeats(lines: readonly string[]): number {
  const seen = new Set<string>();
  let count = 0;
  for (const line of lines) {
    if (seen.has(line)) count += 1;
    else seen.add(line);
  }
  return count;
}

describe("edgeMultiplicity, against each extractor's committed snapshot", () => {
  it("is stated by every profile a shipped extractor writes", () => {
    expect(Object.fromEntries(Object.keys(FIXTURES).map((lang) => [lang, getProfile(lang)?.edgeMultiplicity]))).toEqual({
      java: "set",
      csharp: "set",
      rb: "set",
      python: "set",
      ex: "repeat",
      ts: "repeat",
    });
  });

  it("is absent where no extractor ships: nothing is known about a producer that does not exist", () => {
    for (const lang of ["clj", "go", "js", "php", "rust"]) expect(getProfile(lang)?.edgeMultiplicity, lang).toBeUndefined();
  });

  it.each(Object.entries(FIXTURES))("%s: the snapshot is what the datum says", (lang, dir) => {
    const lines = edgeLines(dir);
    expect(lines.length, dir).toBeGreaterThan(0);
    if (getProfile(lang)?.edgeMultiplicity === "set") {
      expect(repeats(lines), `${dir}: byte-identical edge lines`).toBe(0);
      const byStripped = new Map<string, (string | undefined)[]>();
      for (const line of lines) {
        const record = JSON.parse(line) as Record<string, unknown>;
        const member = record["member"] as string | undefined;
        delete record["member"];
        const key = JSON.stringify(record);
        byStripped.set(key, [...(byStripped.get(key) ?? []), member]);
      }
      for (const [key, members] of byStripped) {
        expect(new Set(members).size, `${dir}: ${key} repeats a member`).toBe(members.length);
      }
    } else {
      expect(repeats(lines), `${dir}: a repeating producer repeats`).toBeGreaterThan(0);
    }
  });
});
