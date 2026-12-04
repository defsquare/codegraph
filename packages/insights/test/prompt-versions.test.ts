import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { INSIGHTS_KIND, INSIGHTS_KIND_1, InsightRecord, isInsightsKind } from "../src/schema.js";
import { InsightsFileError, decodeInsights, encodeInsightsToString } from "../src/sidecar.js";
import { sqliteInsightsStore } from "../src/store-sqlite.js";

/**
 * EVERY SIDE-CAR A BUILD EVER WROTE KEEPS ITS BYTES (PLAN.md §31.4). The store is not a cache: a record of an earlier
 * prompt is kept until its unit is asked again, so decode → import → export must give back each committed side-car of
 * before byte for byte, whatever the current prompt asks.
 *
 *   store-v1.insights.jsonl      prompt 1 and 2, the export of a version-1 store (write-store-v1.mjs)
 *   prompt2.insights.jsonl       prompt 2, the Java golden's side-car as `--no-rules` wrote it before prompt 3
 *   prompt2-rules.insights.jsonl prompt 2 with rules, the Java golden's default run before prompt 3; one rule written
 *                                in by hand (Basket.add) so a rule's bytes, its `field` role and its marks are pinned
 */
const SIDECARS = ["store-v1.insights.jsonl", "prompt2.insights.jsonl", "prompt2-rules.insights.jsonl"] as const;

const read = (name: string): string => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");

describe("the side-car's kind (PLAN.md §31.4)", () => {
  const v2 = read("prompt2.insights.jsonl");
  const [headerLine = "", ...body] = v2.split("\n");
  const file = decodeInsights(v2);
  const p3 = { ...file.records[0]!, prompt: "3", block: { name: "f", description: "Does f.", safe: true, idempotent: null, handles: null, emits: [], preconditions: [], usesSpi: [], confidence: 0.5 } } as InsightRecord;
  const p3Line = JSON.stringify(InsightRecord.parse(p3));

  it("a file of before is of kind 1, and keeps it", () => {
    expect(file.header.kind).toBe(INSIGHTS_KIND_1);
    expect(encodeInsightsToString(file.header, file.records, file.eof!, file.failures).split("\n")[0]).toBe(headerLine);
  });

  it("kind 2 holds both shapes", () => {
    const text = encodeInsightsToString({ ...file.header, kind: INSIGHTS_KIND }, [...file.records.slice(1), p3], file.eof!, file.failures);
    const decoded = decodeInsights(text);
    expect(decoded.records.filter((r) => r.prompt === "3")).toHaveLength(1);
    expect(decoded.records.filter((r) => r.prompt === undefined)).toHaveLength(file.records.length - 1);
  });

  it("a kind-1 file holding a prompt-3 record is refused both ways: an older build reads kind 1", () => {
    const misfiled = [headerLine, p3Line, ...body.slice(1)].join("\n");
    expect(() => decodeInsights(misfiled)).toThrow(/line 2: is of prompt 3, which a codegraph\.insights\/1 file never holds/u);
    expect(() => encodeInsightsToString(file.header, [p3], file.eof!)).toThrow(InsightsFileError);
  });

  it("a kind this build does not know is refused at line 1, as an older build refuses kind 2", () => {
    const later = v2.replace('"kind":"codegraph.insights/1"', '"kind":"codegraph.insights/3"');
    expect(() => decodeInsights(later)).toThrow(/line 1 is not a codegraph\.insights\/2 header/u);
    // What a build that reads kind 1 alone did with a kind-2 file: its header schema held the one literal.
    const older = z.object({ t: z.literal("header"), kind: z.literal(INSIGHTS_KIND_1) });
    expect(older.safeParse(JSON.parse(headerLine.replace(INSIGHTS_KIND_1, INSIGHTS_KIND))).success).toBe(false);
  });

  it("a store whose header names a kind this build does not know is refused, untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "insights-kind-"));
    try {
      const path = join(dir, "model.insights.db");
      const store = sqliteInsightsStore(loadSqlite().open(path));
      store.importFile(file);
      store.close();
      const edit = loadSqlite().open(path);
      edit.exec(`UPDATE meta SET value = replace(value, '${INSIGHTS_KIND_1}', 'codegraph.insights/3') WHERE key = 'header'`);
      edit.close();
      const bytes = readFileSync(path);
      expect(() => sqliteInsightsStore(loadSqlite().open(path))).toThrow(/header is of kind "codegraph\.insights\/3", which this build does not read; it was left untouched/u);
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(isInsightsKind(INSIGHTS_KIND_1) && isInsightsKind(INSIGHTS_KIND)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.each(SIDECARS)("the side-car %s", (name) => {
  const text = read(name);

  it("decodes and re-encodes to its bytes", () => {
    const file = decodeInsights(text);
    expect(file.records.length).toBeGreaterThan(0);
    expect(encodeInsightsToString(file.header, file.records, file.eof!, file.failures)).toBe(text);
  });

  it("decodes, imports into a store and exports to its bytes", () => {
    const store = sqliteInsightsStore(loadSqlite().open(":memory:"));
    store.importFile(decodeInsights(text));
    expect(`${[...store.export()].join("\n")}\n`).toBe(text);
    store.close();
  });
});
