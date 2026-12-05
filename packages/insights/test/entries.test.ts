import { describe, expect, it } from "vitest";
import { digestOf } from "../src/fingerprint.js";
import { entriesChange, entriesStamp, standaloneUnitIds } from "../src/entries.js";
import { InsightsHeader, WalkRecordsHeader, type EntriesStamp } from "../src/schema.js";
import type { UnitSet } from "../src/units.js";

/**
 * M31d (PLAN.md §31.6, docs/insights.md IN-15): a store says which entries stood
 * alone in the last run that wrote, and a run compares its own set with it
 * before any count — equal, different, folded back on purpose, or refused.
 */

const unitsOf = (rules: Readonly<Record<string, "member" | "module" | "standalone">>): Pick<UnitSet, "operations"> => ({
  operations: new Map(Object.entries(rules).map(([id, rule]) => [id, { id, rule }])) as unknown as UnitSet["operations"],
});

const A: EntriesStamp = { count: 2, digest: digestOf(["ts:a/x#1:1", "ts:a/x#2:1"]) };
const B: EntriesStamp = { count: 1, digest: digestOf(["ts:a/x#1:1"]) };

describe("the stamp: how many entries stood alone, and the digest of their ids sorted", () => {
  it("counts the standalone units only: a member or a module's function is a unit with or without the file", () => {
    const units = unitsOf({ "ts:a/x#2:1": "standalone", "ts:a/f": "module", "ts:a/T.m": "member", "ts:a/x#1:1": "standalone" });
    expect(standaloneUnitIds(units)).toEqual(["ts:a/x#1:1", "ts:a/x#2:1"]);
    expect(entriesStamp(standaloneUnitIds(units))).toEqual(A);
  });

  it("is the same whatever order the ids come in", () => {
    expect(entriesStamp(["ts:a/x#2:1", "ts:a/x#1:1"])).toEqual(entriesStamp(["ts:a/x#1:1", "ts:a/x#2:1"]));
  });

  it("is absent when no entry stood alone, so a header of before keeps its bytes", () => {
    expect(entriesStamp([])).toBeUndefined();
    expect(entriesStamp(standaloneUnitIds(unitsOf({ "java:p/A.m": "member" })))).toBeUndefined();
  });

  it("rides on both headers, after everything they held before, and is optional in both", () => {
    const explain = {
      t: "header", kind: "codegraph.insights/1", generatedBy: "g", promptVersion: "2", metamodel: "m",
      models: { leaf: "a", rollup: "b" }, depth: 1, source: { paths: ["m.jsonl"], langs: ["ts"], view: { name: "all", filters: [] } },
    };
    expect(InsightsHeader.parse(explain)).toEqual(explain);
    expect(Object.keys(InsightsHeader.parse({ entries: A, ...explain })).at(-1)).toBe("entries");
    const { metamodel: _metamodel, ...rest } = explain;
    const walk = { ...rest, kind: "codegraph.walkRecords/1", walk: { name: "w", version: "1", digest: "d", answerDigest: "a" } };
    expect(Object.keys(WalkRecordsHeader.parse({ entries: B, ...walk })).at(-1)).toBe("entries");
    expect(() => InsightsHeader.parse({ ...explain, entries: { count: 0, digest: "d" } })).toThrow();
  });
});

describe("entriesChange: the store's stamp against this run's set", () => {
  const stamped = { entries: A };
  const plain = {};

  it("says nothing when they are equal, or neither has one", () => {
    expect(entriesChange(stamped, A, "file")).toBeUndefined();
    expect(entriesChange(plain, undefined, "file")).toBeUndefined();
    expect(entriesChange(plain, undefined, "none")).toBeUndefined();
    expect(entriesChange(undefined, A, "file")).toBeUndefined();
  });

  it("says nothing of a set a store of before never recorded: the M26 notes count what it asks again", () => {
    expect(entriesChange(plain, A, "file")).toBeUndefined();
  });

  it("says a file naming another set, or none, differs", () => {
    expect(entriesChange(stamped, B, "file")).toEqual({ kind: "differs", stored: A, current: B });
    expect(entriesChange(stamped, undefined, "file")).toEqual({ kind: "differs", stored: A, current: undefined });
  });

  it("refuses a run that reads no file on a store that names entries", () => {
    expect(entriesChange(stamped, undefined, "none")).toEqual({ kind: "refused", stored: A });
  });

  it("folds them back when the run declines the file on purpose, and says nothing on a store with no stamp", () => {
    expect(entriesChange(stamped, undefined, "declined")).toEqual({ kind: "folded", stored: A });
    expect(entriesChange(plain, undefined, "declined")).toBeUndefined();
  });
});
