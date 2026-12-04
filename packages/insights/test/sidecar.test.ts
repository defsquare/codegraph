import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_METAMODEL,
  PROMPT_VERSION,
  type FailureRecord,
  type InsightRecord,
  type InsightsEof,
  type InsightsHeader,
  type Prompt2OperationBlock,
} from "../src/schema.js";
import {
  decodeInsights,
  decodeJournal,
  encodeInsightsToString,
  encodeJournalLine,
  mergeRecords,
  sortRecords,
} from "../src/sidecar.js";

const HEADER: InsightsHeader = {
  t: "header",
  kind: INSIGHTS_KIND,
  generatedBy: INSIGHTS_GENERATOR,
  promptVersion: PROMPT_VERSION,
  metamodel: INSIGHTS_METAMODEL,
  models: { leaf: "m", rollup: "m" },
  depth: 1,
  source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
};

const BLOCK: Prompt2OperationBlock = {
  name: "f",
  description: "Does f.",
  safe: true,
  idempotent: true,
  owner: "entity",
  handlesCommand: null,
  emits: [],
  preconditions: [],
  postconditions: [],
  invariantsEnforced: [],
  usesSpi: [],
  domainTerms: [],
  confidence: 0.5,
};

function op(id: string, fingerprint = "0".repeat(64)): InsightRecord {
  return { t: "i", id, level: "operation", kind: "method", origin: "llm", fingerprint, block: BLOCK };
}

function eof(records: number): InsightsEof {
  return {
    t: "eof",
    counts: { records, llm: records, template: 0, reused: 0, failed: 0 },
    usage: { promptTokens: 1, completionTokens: 1 },
    generatedAt: "2026-09-02T00:00:00.000Z",
  };
}

const arbId = fc.stringMatching(/^java:[a-z]{1,4}\/[A-Z][a-z]{0,3}\.[a-z]{1,3}\(\)$/);

describe("the side-car round-trips and stays sorted", () => {
  it("encode → decode is the identity on sorted records, and the body is deterministic", () => {
    fc.assert(
      fc.property(fc.uniqueArray(arbId, { maxLength: 8 }), (ids) => {
        const records = ids.map((id) => op(id));
        const text = encodeInsightsToString(HEADER, records, eof(records.length));
        const again = encodeInsightsToString(HEADER, [...records].reverse(), eof(records.length));
        expect(again).toBe(text);
        const file = decodeInsights(text);
        expect(file.header).toEqual(HEADER);
        expect(file.records).toEqual(sortRecords(records));
        expect(file.truncated).toBe(false);
        expect(text.endsWith("\n")).toBe(true);
      }),
    );
  });

  it("reports a file with no eof, or with counts that disagree, as truncated", () => {
    const text = encodeInsightsToString(HEADER, [op("java:p/A.f()")], eof(1));
    const cut = text.split("\n").slice(0, 2).join("\n");
    expect(decodeInsights(cut).truncated).toBe(true);
    const lying = encodeInsightsToString(HEADER, [op("java:p/A.f()")], eof(7));
    expect(decodeInsights(lying).truncated).toBe(true);
  });

  it("rejects a foreign header and a malformed record", () => {
    expect(() => decodeInsights('{"t":"header","kind":"codegraph.navigator/1"}\n')).toThrow(/header/);
    expect(() => decodeInsights(`${JSON.stringify(HEADER)}\n{"t":"i","id":"x"}\n`)).toThrow(/invalid insight record/);
    expect(() => decodeInsights("")).toThrow(/empty/);
  });

  it("merges a journal over a base, journal winning, output sorted", () => {
    const base = [op("java:p/B.g()", "1".repeat(64)), op("java:p/A.f()", "1".repeat(64))];
    const journal = [op("java:p/A.f()", "2".repeat(64)), op("java:p/C.h()", "2".repeat(64))];
    const merged = mergeRecords(base, journal);
    expect(merged.map((r) => [r.id, r.fingerprint[0]])).toEqual([
      ["java:p/A.f()", "2"],
      ["java:p/B.g()", "1"],
      ["java:p/C.h()", "2"],
    ]);
  });

  it("reads a journal leniently, dropping a cut last line", () => {
    const text = encodeJournalLine(op("java:p/A.f()")) + encodeJournalLine(op("java:p/B.g()")).slice(0, 30);
    const { records, dropped } = decodeJournal(text);
    expect(records.map((r) => r.id)).toEqual(["java:p/A.f()"]);
    expect(dropped).toBe(1);
  });

  it("orders operations before types before modules, then by id", () => {
    const type: InsightRecord = {
      ...op("java:p/A"),
      level: "type",
      block: {
        name: "A",
        description: "",
        concept: "entity",
        eventKind: null,
        interfaceRole: null,
        aggregateRoot: null,
        containedIn: null,
        syncPattern: null,
        identity: null,
        fields: [],
        invariants: [],
        stateMachine: null,
        relatesTo: [],
        exposes: [],
        dependsOn: [],
        domainTerms: [],
        confidence: 1,
      },
    } as InsightRecord;
    const sorted = sortRecords([type, op("java:p/Z.z()"), op("java:p/A.f()")]);
    expect(sorted.map((r) => r.id)).toEqual(["java:p/A.f()", "java:p/Z.z()", "java:p/A"]);
  });

  it("failures sit between the records and the eof, sorted, and round-trip", () => {
    const failure = (id: string, level: FailureRecord["level"]): FailureRecord => ({
      t: "f",
      id,
      level,
      members: [id],
      model: "m",
      reason: { kind: "provider", message: "This request requires more credits", status: 402, retryable: false },
      attempts: 1,
      calls: 0,
    });
    const failures = [failure("java:p", "module"), failure("java:p/Z.z()", "operation"), failure("java:p/B.b()", "operation")];
    const text = encodeInsightsToString(HEADER, [op("java:p/A.f()")], eof(1), failures);
    expect(encodeInsightsToString(HEADER, [op("java:p/A.f()")], eof(1), [...failures].reverse())).toBe(text);
    const tags = text.trim().split("\n").map((line) => (JSON.parse(line) as { t: string }).t);
    expect(tags).toEqual(["header", "i", "f", "f", "f", "eof"]);
    const file = decodeInsights(text);
    expect(file.failures.map((f) => f.id)).toEqual(["java:p/B.b()", "java:p/Z.z()", "java:p"]);
    expect(file.failures[0]).toEqual(failures[2]);
    // Failures are not records: the truncation check still counts records alone.
    expect(file.truncated).toBe(false);
    expect(decodeInsights(encodeInsightsToString(HEADER, [], eof(0))).failures).toEqual([]);
    expect(() => decodeInsights(`${JSON.stringify(HEADER)}\n{"t":"f","id":"x"}\n`)).toThrow(/invalid failure record/);
  });
});

describe("a directory record (M27d)", () => {
  const DIRECTORY = {
    name: "Orders", description: "The order package.", apis: [], spis: [], dependsOn: [], concepts: [], boundedContextHint: null,
    sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5,
  };
  const directory = (id: string): InsightRecord => ({ t: "i", id, level: "directory", kind: "directory", name: id, origin: "llm", fingerprint: "1".repeat(64), block: DIRECTORY });

  it("is decoded and encoded to its bytes, after every other level, with no file", () => {
    const text = encodeInsightsToString(HEADER, [directory("ts:src#dir"), op("z")], eof(2), [{ t: "f", id: "ts:lib#dir", level: "directory", members: ["ts:lib#dir"], model: "m", reason: { kind: "error", message: "x" }, attempts: 1, calls: 1 }]);
    const decoded = decodeInsights(text);
    expect(decoded.records.map((r) => [r.level, r.id])).toEqual([["operation", "z"], ["directory", "ts:src#dir"]]);
    expect(decoded.records[1]).toEqual(directory("ts:src#dir"));
    expect(decoded.failures.map((f) => f.level)).toEqual(["directory"]);
    expect(encodeInsightsToString(decoded.header, decoded.records, decoded.eof!, decoded.failures)).toBe(text);
    expect(sortRecords([directory("a"), op("b")]).map((r) => r.level)).toEqual(["operation", "directory"]);
  });

  it("a block that is no module block is refused", () => {
    const text = encodeInsightsToString(HEADER, [op("z")], eof(1)).replace('"level":"operation"', '"level":"directory"');
    expect(() => decodeInsights(text)).toThrow(/line 2: invalid insight record/u);
  });
});
