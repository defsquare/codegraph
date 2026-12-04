import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { decodeInsights, encodeInsightsToString } from "../src/sidecar.js";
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
