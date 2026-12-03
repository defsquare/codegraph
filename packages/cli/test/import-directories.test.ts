import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import type { ImportOptions } from "../src/args.js";
import { importCommand } from "../src/commands/import.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";

/**
 * M27 (PLAN §28.1, §28.3): a file-table row whose path ends with `/` is a
 * DIRECTORY, not a file. `import` counts the two apart, and says nothing of
 * directories where the model has none, so a model without them prints what
 * it printed before.
 *
 * fixtures/typescript/src, counted by hand (`find src -type f -name '*.ts*'`):
 * 24 source files (`.ts`, `.d.ts`, `.tsx`; the two `package.json` and the
 * `tsconfig.json` are no source), in 8 directories below the root `src`:
 * legacy, packages, packages/order, packages/order/src, packages/order/src/legacy,
 * packages/order/src/ui, packages/pricing, packages/pricing/src.
 */

const fixture = (lang: string): string =>
  fileURLToPath(new URL(`../../../fixtures/${lang}/expected/model.jsonl`, import.meta.url));

const scratch = mkdtempSync(join(tmpdir(), "codegraph-cli-import-directories-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function importOf(lang: string, json: boolean): string {
  const options: ImportOptions = { models: [fixture(lang)], out: join(scratch, `${lang}-${json}.db`), at: undefined, time: undefined, json };
  const io = captureIo();
  expect(importCommand(options, io)).toBe(EXIT.OK);
  return io.stdout();
}

interface Counts {
  readonly entities: number;
  readonly stubs: number;
  readonly edges: number;
  readonly files: number;
  readonly directories?: number;
}
const countsOf = (lang: string): Counts => (JSON.parse(importOf(lang, true)) as { stores: { counts: Counts }[] }).stores[0]!.counts;

describe("import counts a directory apart from a file", () => {
  it("typescript: 24 files and 8 directories, in the text", () => {
    expect(importOf("typescript", false)).toContain("  225 entities (17 stubs), 159 edges, 24 files, 8 directories, lang ts\n");
  });

  it("typescript: 24 files and 8 directories, in the JSON", () => {
    expect(countsOf("typescript")).toEqual({ entities: 225, stubs: 17, edges: 159, files: 24, directories: 8 });
  });

  it("java: no directory, so no word of one and no key — the output of a model without directories does not move", () => {
    // The first line names the paths, and this worktree's own path may hold the word.
    const text = importOf("java", false).split("\n").slice(1).join("\n");
    expect(text).not.toMatch(/director/);
    expect(text).toMatch(/^ {2}\d+ entities \(\d+ stubs\), \d+ edges, \d+ files, lang java$/m);
    expect(Object.keys(countsOf("java"))).toEqual(["entities", "stubs", "edges", "files"]);
  });
});
