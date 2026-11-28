import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { WALK_DEFINITION_KIND, compileDefinition, parseWalkDefinition, type CompiledWalk, type WalkDefinitionJson } from "../src/definition.js";
import { answerDigestOf, walkReader, walkRecords } from "../src/format.js";
import { INSIGHTS_GENERATOR, PROMPT_VERSION, WALK_RECORDS_KIND, type InsightsEof, type WalkRecord, type WalkRecordsHeader } from "../src/schema.js";
import { decodeRecords, encodeRecordsToString } from "../src/sidecar.js";
import { WalkMismatchError } from "../src/store.js";
import { sqliteInsightsStore } from "../src/store-sqlite.js";

/**
 * A DOWN WALK IS ANOTHER WALK (PLAN.md §25.6): `direction` is in its definition
 * digest and in its side-car header, and a store or side-car written walking
 * the other way is refused like another walk's, bytes untouched — the blocks
 * have the same shape, but every unit would be asked again under another order.
 * A reader holding no definition reads either.
 */

const UP: WalkDefinitionJson = { kind: WALK_DEFINITION_KIND, name: "purpose", levels: ["operation"], roots: "sources" };
const DOWN: WalkDefinitionJson = { ...UP, direction: "down" };
const compiledOf = (json: WalkDefinitionJson): CompiledWalk => compileDefinition(parseWalkDefinition(json));

function headerOf(compiled: CompiledWalk): WalkRecordsHeader {
  return {
    t: "header",
    kind: WALK_RECORDS_KIND,
    walk: { ...walkRecords(compiled).walk!, answerDigest: answerDigestOf(compiled.answer) },
    generatedBy: INSIGHTS_GENERATOR,
    promptVersion: PROMPT_VERSION,
    models: { leaf: "m", rollup: "m" },
    depth: 1,
    source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
  };
}
const eof: InsightsEof = { t: "eof", counts: { records: 1, llm: 1, template: 0, reused: 0, failed: 0 }, usage: { promptTokens: 1, completionTokens: 1 }, generatedAt: "2026-11-28T00:00:00.000Z" };
const record: WalkRecord = { t: "i", id: "o/a", level: "operation", kind: "method", origin: "llm", fingerprint: "a".repeat(64), block: { answer: "A.", description: "A.", confidence: 0.5 } };

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("direction in the header", () => {
  it("a down walk's format and header say down; an up walk's say nothing, as before", () => {
    const up = compiledOf(UP);
    const down = compiledOf(DOWN);
    expect(walkRecords(down).walk).toMatchObject({ name: "purpose", direction: "down" });
    expect(walkRecords(up).walk).not.toHaveProperty("direction");
    expect(answerDigestOf(down.answer)).toBe(answerDigestOf(up.answer));
    expect(down.digest).not.toBe(up.digest);
    const text = encodeRecordsToString(walkRecords(down), headerOf(down), [record], eof);
    expect(JSON.parse(text.split("\n")[0] ?? "")).toMatchObject({ walk: { direction: "down" } });
    expect(decodeRecords(walkRecords(down), text).records).toHaveLength(1);
  });

  it.each([
    ["up", UP, DOWN],
    ["down", DOWN, UP],
  ] as const)("a store written walking %s is refused by the same name walking the other way, bytes untouched; a reader reads it", (_way, wrote, opens) => {
    dir = mkdtempSync(join(tmpdir(), "down-store-"));
    const path = join(dir, "model.purpose.walk.db");
    const writer = compiledOf(wrote);
    const text = encodeRecordsToString(walkRecords(writer), headerOf(writer), [record], eof);
    const store = sqliteInsightsStore(loadSqlite().open(path), { format: walkRecords(writer) });
    store.importFile(decodeRecords(walkRecords(writer), text));
    store.close();
    const before = sha256(path);
    const other = compiledOf(opens);
    for (const readOnly of [false, true]) {
      const db = loadSqlite().open(path);
      try {
        expect(() => sqliteInsightsStore(db, { readOnly, format: walkRecords(other) })).toThrow(WalkMismatchError);
        expect(() => sqliteInsightsStore(db, { readOnly, format: walkRecords(other) })).toThrow(/walking (up|down).*another walk — under another name it keeps its own store/u);
      } finally {
        db.close();
      }
    }
    expect(sha256(path)).toBe(before);
    expect(() => decodeRecords(walkRecords(other), text)).toThrow(/^line 1 is the header of the walk "purpose" .* walking /u);
    const reader = sqliteInsightsStore(loadSqlite().open(path), { readOnly: true, format: walkReader("purpose") });
    try {
      expect(reader.get(["o/a"])).toHaveLength(1);
    } finally {
      reader.close();
    }
  });
});
