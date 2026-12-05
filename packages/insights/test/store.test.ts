import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { loadSqlite, type SqliteDatabase } from "@codegraph/analyzer";
import {
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_KIND_1,
  INSIGHTS_METAMODEL,
  PROMPT_VERSION,
  type FailureRecord,
  type InsightRecord,
  type InsightsEof,
  type InsightsHeader,
  type Prompt2ModuleBlock,
  type Prompt2OperationBlock,
  type Prompt2Rule,
  type Prompt2TypeBlock,
  type WordEntry,
  listLabel,
  listedOf,
} from "../src/schema.js";
import { decodeInsights, encodeInsightsToString } from "../src/sidecar.js";
import { INSIGHTS_APPLICATION_ID, INSIGHTS_DB_READS_FROM, INSIGHTS_DB_VERSION, INSIGHT_ANSWER_KIND, InsightsStoreError, answerInsight, insightsStorePathFor } from "../src/store.js";
import { summaryOf } from "../src/explain-spec.js";
import { memoryBook, storeBook } from "../src/records.js";
import { sqliteInsightsStore } from "../src/store-sqlite.js";
import { EXPLAIN } from "./fixture.js";

const memory = () => sqliteInsightsStore(loadSqlite().open(":memory:"));

const HEADER: InsightsHeader = {
  t: "header",
  kind: INSIGHTS_KIND,
  generatedBy: INSIGHTS_GENERATOR,
  promptVersion: PROMPT_VERSION,
  metamodel: INSIGHTS_METAMODEL,
  models: { leaf: "m", rollup: "m" },
  provider: "openrouter",
  depth: 1,
  source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
};

const OPERATION: Prompt2OperationBlock = {
  name: "f", description: "Does f.", safe: true, idempotent: null, owner: "entity", handlesCommand: null,
  emits: [], preconditions: [], postconditions: [], invariantsEnforced: [], usesSpi: [], domainTerms: [], confidence: 0.5,
};
const TYPE: Prompt2TypeBlock = {
  name: "T", description: "A type.", concept: "aggregate", eventKind: null, interfaceRole: null, aggregateRoot: true,
  containedIn: null, syncPattern: null, identity: "id", fields: [], invariants: [], stateMachine: null, relatesTo: [],
  exposes: [], dependsOn: [], domainTerms: [], confidence: 0.9,
};
const MODULE: Prompt2ModuleBlock = {
  name: "M", description: "A module.", apis: [], spis: [], dependsOn: [], concepts: [], boundedContextHint: null,
  sharedKernelHint: null, ubiquitousLanguage: [], confidence: 0.4,
};

const FP = "a".repeat(64);
const op = (id: string, extra: Partial<InsightRecord> = {}): InsightRecord =>
  ({ t: "i", id, level: "operation", kind: "method", origin: "llm", block: OPERATION, fingerprint: FP, ...extra }) as InsightRecord;
const type = (id: string): InsightRecord => ({ t: "i", id, level: "type", kind: "class", origin: "llm", block: TYPE, fingerprint: FP });

const failure = (id: string, extra: Partial<FailureRecord> = {}): FailureRecord => ({
  t: "f", id, level: "operation", members: [id], model: "m",
  reason: { kind: "provider", message: "no credits", status: 402, retryable: false }, attempts: 1, calls: 1, ...extra,
});

const eof = (records: number, failed = 0): InsightsEof => ({
  t: "eof",
  counts: { records, llm: records, template: 0, reused: 0, failed },
  usage: { promptTokens: 10, completionTokens: 2, cost: 0.001 },
  generatedAt: "2026-09-19T00:00:00.000Z",
});

const exportOf = (store: { export(): Iterable<string> }): string => `${[...store.export()].join("\n")}\n`;

/* ── arbitraries: any side-car the schema admits, ids unique (the store keys on them) ── */

// What a model or a provider worded is JSON text in the store: anything JSON can say survives.
const wild = fc.string({ unit: "binary", maxLength: 12 });
// A COLUMN is UTF-8 read as a C string: no lone surrogate, no U+0000 (refused at write — see below).
// With the `u` flag a PAIRED surrogate is one code point and does not match; a lone one does.
const text = wild.filter((s) => !/\p{Surrogate}/u.test(s) && !s.includes("\u0000"));
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
const usageArb = fc.record(
  { promptTokens: fc.nat(), completionTokens: fc.nat(), cost: fc.double({ noNaN: true, noDefaultInfinity: true, min: 0 }) },
  { requiredKeys: ["promptTokens", "completionTokens"] },
);
const keyArb = fc.record({ lang: text, module: text, symbol: text, disambiguator: text }, { requiredKeys: ["lang", "module", "symbol"] });
const confidence = fc.double({ noNaN: true, noDefaultInfinity: true });
const strip = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const wordArb = fc.record({ word: wild, in: fc.array(wild, { maxLength: 2 }), concern: fc.constantFrom("domain", "technical", "ambiguous"), sense: wild, meaning: wild, confidence });
const glossaryArb = fc.record({
  word: wild, concern: fc.constantFrom("domain", "technical", "ambiguous"), sense: wild, meaning: wild, polysemous: fc.boolean(),
  senses: fc.array(fc.record({ in: wild, sense: wild }), { maxLength: 2 }),
});
// Prompt 2 adds them; a record explained under prompt 1 has neither.
const wordsArb = maybe(fc.array(wordArb, { maxLength: 3 }));
// M30a adds them to an asked operation (PLAN.md §30); a record explained before, or templated, has none.
const effectArb = fc.record({ kind: fc.constantFrom("write", "raise", "return", "call", "emit"), target: wild, value: fc.option(wild, { nil: null }), matched: fc.option(fc.boolean(), { nil: null }) });
const ruleArb = fc.record({
  name: wild, kind: fc.constantFrom("guard", "branch", "loop"), when: wild,
  inputs: fc.array(fc.record({ name: wild, role: fc.constantFrom("parameter", "field", "local", "result", "constant") }), { maxLength: 2 }),
  effects: fc.array(effectArb, { maxLength: 2 }), otherwise: fc.array(effectArb, { maxLength: 2 }), token: wild, at: fc.record({ file: text, line: fc.nat() }),
});
const rulesArb = maybe(fc.array(ruleArb, { maxLength: 2 }));
const blockArb = {
  operation: fc.record({ name: wild, description: wild, confidence, domainTerms: fc.array(wild, { maxLength: 3 }), owner: fc.constantFrom("entity", "aggregate", "unknown"), words: wordsArb, rules: rulesArb }).map((b) => strip({ ...OPERATION, ...b })),
  type: fc.record({ name: text, description: wild, confidence, identity: fc.option(text, { nil: null }), concept: fc.constantFrom("entity", "aggregate", "valueType"), words: wordsArb }).map((b) => strip({ ...TYPE, ...b })),
  module: fc.record({ name: text, description: wild, confidence, sharedKernelHint: fc.option(text, { nil: null }), boundedContextHint: fc.option(fc.record({ name: wild, rationale: wild }), { nil: null }), words: wordsArb, glossary: maybe(fc.array(glossaryArb, { maxLength: 2 })) }).map((b) => strip({ ...MODULE, ...b })),
};

// Prompt 3 (PLAN.md §31.3): the blocks reshaped, references as ids, lines as numbers.
const ref = fc.option(wild, { nil: null });
const line = fc.option(fc.nat(), { nil: null });
const rule3Arb = ruleArb.chain((rule) =>
  fc.array(fc.record({ name: wild, role: fc.constantFrom("parameter", "receiverField", "argumentField", "local", "result", "constant") }), { maxLength: 2 }).map((inputs) => ({ ...rule, inputs })),
);
const module3Arb = fc.record({
  name: wild, description: wild, serviceKind: fc.option(fc.constantFrom("domainService", "applicationService", "infrastructureService", "repository", "notDomain"), { nil: null }),
  boundedContextHint: fc.option(fc.record({ name: wild, rationale: wild }), { nil: null }), sharedKernelHint: fc.option(wild, { nil: null }),
  ubiquitousLanguage: fc.array(fc.record({ term: wild, definition: wild }), { maxLength: 2 }), words: wordsArb, glossary: maybe(fc.array(glossaryArb, { maxLength: 2 })), confidence,
}).map(strip);
const block3Arb = {
  operation: fc.record({
    name: wild, description: wild, safe: fc.boolean(), idempotent: fc.option(fc.boolean(), { nil: null }),
    handles: fc.option(fc.record({ command: ref, name: wild }), { nil: null }),
    emits: fc.array(fc.record({ event: ref, name: wild, kind: fc.constantFrom("internal", "external", "error", "temporal"), at: line }), { maxLength: 2 }),
    preconditions: fc.array(fc.record({ name: wild, predicate: wild, violationReason: wild, at: line }), { maxLength: 2 }),
    usesSpi: fc.array(fc.record({ port: ref, name: wild, capability: wild }), { maxLength: 2 }),
    rules: maybe(fc.array(rule3Arb, { maxLength: 2 })), words: wordsArb, confidence,
  }).map(strip),
  type: fc.record({
    name: wild, description: wild, concept: fc.constantFrom("entity", "aggregate", "repository", "event"), eventKind: fc.option(fc.constantFrom("internal", "error"), { nil: null }),
    interfaceRole: fc.option(fc.constantFrom("API", "SPI"), { nil: null }), syncPattern: fc.option(fc.constantFrom("synchronous-query", "asynchronous-projection"), { nil: null }),
    identity: ref, contains: fc.array(wild, { maxLength: 2 }), repositoryFor: ref, about: ref, sourcedFrom: ref,
    invariants: fc.array(fc.record({ name: wild, predicate: wild, enforcement: fc.constantFrom("rejection", "compensation", "alert"), over: fc.array(wild, { maxLength: 2 }), enforcedBy: fc.array(wild, { maxLength: 2 }) }), { maxLength: 2 }),
    stateMachine: fc.option(fc.record({ field: wild, states: fc.array(wild, { maxLength: 2 }), transitions: fc.array(fc.record({ from: wild, to: wild, operation: wild }), { maxLength: 2 }) }), { nil: null }),
    words: wordsArb, confidence,
  }).map(strip),
  module: module3Arb,
  directory: module3Arb,
};

// Built once, never per draw: a regex arbitrary costs a parse, and drawing a fresh one per record timed this suite out on CI.
const fingerprintArb = fc.stringMatching(/^[0-9a-f]{64}$/u);
const envelopeArb = (block: fc.Arbitrary<unknown>, prompt: "3" | undefined) =>
  fc.record({
    key: maybe(keyArb), kind: text, name: maybe(text), file: maybe(text), scc: maybe(fc.array(text, { maxLength: 3 })),
    origin: fc.constantFrom("llm", "template"), prompt: fc.constant(prompt), block, fingerprint: fingerprintArb,
    model: maybe(text), usage: maybe(usageArb), metadata: maybe(fc.dictionary(text, text, { maxKeys: 3 })),
  });
// A record of before (prompts 1 and 2), or of prompt 3 at any level, a directory's included.
const ENVELOPES = {
  operation: envelopeArb(blockArb.operation, undefined), type: envelopeArb(blockArb.type, undefined), module: envelopeArb(blockArb.module, undefined),
};
const ENVELOPES_3 = {
  operation: envelopeArb(block3Arb.operation, "3"), type: envelopeArb(block3Arb.type, "3"), module: envelopeArb(block3Arb.module, "3"), directory: envelopeArb(block3Arb.directory, "3"),
};
const recordOf = (id: string, level: string, r: object): InsightRecord => strip({ t: "i", id, level, ...r }) as unknown as InsightRecord;
const prompt2RecordArb = (id: string): fc.Arbitrary<InsightRecord> =>
  fc.oneof(...(["operation", "type", "module"] as const).map((level) => ENVELOPES[level].map((r) => recordOf(id, level, r))));
const recordArb = (id: string): fc.Arbitrary<InsightRecord> =>
  fc.oneof(prompt2RecordArb(id), ...(["operation", "type", "module", "directory"] as const).map((level) => ENVELOPES_3[level].map((r) => recordOf(id, level, r))));

const failureArb = (id: string): fc.Arbitrary<FailureRecord> =>
  fc
    .record({
      key: maybe(keyArb), level: fc.constantFrom("operation", "type", "module"), members: fc.array(text.filter((s) => s !== ""), { minLength: 1, maxLength: 3 }),
      model: text,
      reason: fc.record({ kind: fc.constantFrom("provider", "invalid-answer", "error"), message: wild, status: maybe(fc.integer({ min: 100, max: 599 })), retryable: maybe(fc.boolean()) }).map(strip),
      attempts: fc.integer({ min: 1, max: 9 }), calls: fc.nat(9), usage: maybe(usageArb),
    })
    .map((f) => strip({ t: "f", id, ...f }) as unknown as FailureRecord);

const ids = fc.uniqueArray(text.filter((s) => s !== ""), { maxLength: 8 });
// The M31d stamp (PLAN.md §31.6): a header with it and one without, which keeps the bytes of before.
const entriesArb = maybe(fc.record({ count: fc.integer({ min: 1, max: 999 }), digest: fingerprintArb }));
/**
 * Any side-car: of kind 2, holding records of both shapes; or of kind 1, as every file of before, holding no record of
 * prompt 3. Either with the entries stamp or without it.
 */
const fileArb = fc.boolean().chain((before) =>
  fc
    .tuple(ids, ids)
    .chain(([recordIds, failureIds]) => fc.tuple(fc.tuple(...recordIds.map(before ? prompt2RecordArb : recordArb)), fc.tuple(...failureIds.map(failureArb)), usageArb, entriesArb))
    .map(([records, failures, usage, entries]) => {
      const header: InsightsHeader = before ? { ...HEADER, kind: INSIGHTS_KIND_1 } : HEADER;
      return encodeInsightsToString(entries === undefined ? header : { ...header, entries }, records, { ...eof(records.length, failures.length), usage }, failures);
    }),
);

describe("the side-car is the store's export: decode → import → export is the identity", () => {
  it("for any side-car the schema admits, records of both prompts and files of both kinds", () => {
    fc.assert(
      fc.property(fileArb, (sidecar) => {
        const store = memory();
        try {
          store.importFile(decodeInsights(sidecar));
          expect(exportOf(store)).toBe(sidecar);
        } finally {
          store.close();
        }
      }),
      { numRuns: 150 },
    );
  });

  it("for any side-car, a row's label in SQL is `listLabel` of the record held whole, and the records per prompt are counted alike (M31c)", () => {
    fc.assert(
      fc.property(fileArb, (sidecar) => {
        const store = memory();
        try {
          const { records } = decodeInsights(sidecar);
          store.importFile(decodeInsights(sidecar));
          const held = new Map(store.records().map((r) => [r.id, r]));
          for (const row of store.query({})) {
            const record = held.get(row.id)!;
            expect(row.concept, row.id).toBe(listLabel(record.level, listedOf(record.block as Readonly<Record<string, unknown>>)));
          }
          const p3 = records.filter((r) => r.prompt === "3").length;
          expect(store.promptCounts()).toEqual({ "3": p3, before: records.length - p3 });
        } finally {
          store.close();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("sorts ids as the side-car does — UTF-16 code units, not SQLite's UTF-8 bytes", () => {
    // U+FF5E sorts AFTER U+1F600 in UTF-16 units (0xFF5E > 0xD83D) and BEFORE it in code points.
    const sidecar = encodeInsightsToString(HEADER, [op("a/\u{1F600}"), op("a/～")], eof(2));
    const store = memory();
    store.importFile(decodeInsights(sidecar));
    expect(exportOf(store)).toBe(sidecar);
    expect(store.records().map((r) => r.id)).toEqual(["a/\u{1F600}", "a/～"]);
  });

  it("a file cut short (no trailer) exports as one: the store does not invent an end", () => {
    const whole = encodeInsightsToString(HEADER, [op("a")], eof(1));
    const cut = `${whole.split("\n").slice(0, -2).join("\n")}\n`;
    const store = memory();
    store.importFile(decodeInsights(cut));
    expect(exportOf(store)).toBe(cut);
    expect(decodeInsights(exportOf(store)).truncated).toBe(true);
  });

  it("refuses an id the binding would read back cut short, rather than store it", () => {
    const store = memory();
    const sidecar = decodeInsights(encodeInsightsToString(HEADER, [op("o/a\u0000b")], eof(1)));
    expect(() => store.importFile(sidecar)).toThrow(/U\+0000/u);
    expect(store.isEmpty()).toBe(true);
  });

  it("carries the entries stamp last in the header, and a header without one keeps its bytes (M31d)", () => {
    const entries = { count: 2, digest: "c".repeat(64) };
    const stamped = encodeInsightsToString({ ...HEADER, entries }, [op("a")], eof(1));
    expect(stamped.split("\n")[0]).toMatch(/"source":\{.*\},"entries":\{"count":2,"digest":"c{64}"\}\}$/u);
    const plain = encodeInsightsToString(HEADER, [op("a")], eof(1));
    expect(plain.split("\n")[0]).not.toContain("entries");
    for (const sidecar of [stamped, plain]) {
      const store = memory();
      store.importFile(decodeInsights(sidecar));
      expect(exportOf(store)).toBe(sidecar);
      store.close();
    }
  });

  it("an empty store says so, and an imported one does not", () => {
    const store = memory();
    expect(store.isEmpty()).toBe(true);
    expect(store.header()).toBeUndefined();
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [], eof(0))));
    expect(store.isEmpty()).toBe(false);
    expect(store.header()).toEqual(HEADER);
  });
});

describe("reads that do not pay for blocks", () => {
  it("fingerprints() maps every id; get() returns what exists, in side-car order", () => {
    const store = memory();
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [type("t/A"), op("o/b", { fingerprint: "b".repeat(64) }), op("o/a")], eof(3))));
    expect(store.fingerprints()).toEqual(new Map([["o/a", FP], ["o/b", "b".repeat(64)], ["t/A", FP]]));
    expect(store.get(["t/A", "nope", "o/a"]).map((r) => r.id)).toEqual(["o/a", "t/A"]);
    expect(store.get([])).toEqual([]);
  });

  it("get() is not bounded by SQLite's parameter limit", () => {
    const store = memory();
    const many = Array.from({ length: 2500 }, (_, i) => op(`o/${String(i).padStart(4, "0")}`));
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, many, eof(many.length))));
    expect(store.get(many.map((r) => r.id))).toHaveLength(2500);
  });

  it("what a reader will ask for is a column: concept and confidence", () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [type("t/A"), op("o/a")], eof(2))));
    expect(db.prepare("SELECT id, confidence FROM insight WHERE concept = 'aggregate'").all()).toEqual([{ id: "t/A", confidence: 0.9 }]);
  });
});

describe("storeBook (M16b): the walk reads the store, one record at a time", () => {
  const seeded = () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [type("t/A"), op("o/a"), op("o/b", { fingerprint: "b".repeat(64) })], eof(3))));
    return { db, store };
  };

  it("answers fingerprints from one scan and summaries by point lookup; an unknown id is undefined for both", () => {
    const { store } = seeded();
    const book = storeBook(store, EXPLAIN);
    expect(book.size()).toBe(3);
    expect(book.fingerprint("o/b")).toBe("b".repeat(64));
    expect(book.fingerprint("nope")).toBeUndefined();
    expect(book.summary("t/A")).toEqual({ description: "A type.", concept: "aggregate" });
    // An operation is quoted by its description alone since prompt 3, a record of before (an `owner`) included.
    expect(book.summary("o/a")).toEqual({ description: "Does f.", concept: undefined });
    expect(book.summary("nope")).toBeUndefined();
    expect(book.all().map((r) => r.id)).toEqual(["o/a", "o/b", "t/A"]);
  });

  it("a summary is read ONCE however often it is quoted — a popular callee is in thousands of prompts", () => {
    // Spied BEFORE the store exists: it prepares its point lookup once, when it is created.
    const db = loadSqlite().open(":memory:");
    let reads = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes("block -> '$.description'")) return statement;
      const get = statement.get.bind(statement);
      statement.get = (...params) => {
        reads += 1;
        return get(...params);
      };
      return statement;
    };
    const store = sqliteInsightsStore(db);
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a")], eof(1))));
    const book = storeBook(store, EXPLAIN);
    for (let i = 0; i < 1000; i += 1) book.summary("o/a");
    expect(reads).toBe(1);
  });

  it("the store's summary IS the record's: what SQL projects equals what JS would, for any record", () => {
    fc.assert(
      fc.property(fc.uniqueArray(text.filter((s) => s !== ""), { minLength: 1, maxLength: 6 }).chain((ids) => fc.tuple(...ids.map(recordArb))), (records) => {
        const store = memory();
        try {
          store.importFile(decodeInsights(encodeInsightsToString(HEADER, records, eof(records.length))));
          for (const record of records) expect(store.summary(record.id)).toEqual(summaryOf(record));
          expect(store.summary("\u0001 no such id")).toBeUndefined();
        } finally {
          store.close();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("the store's words ARE the record's, projected without the rest of the block; none under prompt 1", () => {
    fc.assert(
      fc.property(fc.uniqueArray(text.filter((s) => s !== ""), { minLength: 1, maxLength: 6 }).chain((ids) => fc.tuple(...ids.map(recordArb))), (records) => {
        const store = memory();
        try {
          // Compared with what the side-car holds: JSON has no -0.
          const file = decodeInsights(encodeInsightsToString(HEADER, records, eof(records.length)));
          store.importFile(file);
          const book = memoryBook(file.records, EXPLAIN);
          for (const record of file.records) {
            expect(store.words(record.id)).toEqual(record.block.words);
            expect(book.words(record.id)).toEqual(record.block.words);
          }
          expect(store.words("\u0001 no such id")).toBeUndefined();
        } finally {
          store.close();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("a book answers a type's words from the store, and keeps a put's words visible", () => {
    const words = [{ word: "order", in: ["Order"], concern: "domain" as const, sense: "a purchase", meaning: "What a customer asks to buy.", confidence: 0.9 }];
    const { store } = seeded();
    const book = storeBook(store, EXPLAIN);
    expect(book.words("t/A")).toBeUndefined();
    expect(book.words("nope")).toBeUndefined();
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    book.begin(run);
    void book.put("t/B", [{ ...type("t/B"), block: { ...TYPE, words } } as InsightRecord]);
    expect(book.words("t/B")).toEqual(words);
  });

  it("put() is the store's commit: refused before a run begins, visible to the very next read after", () => {
    const { store } = seeded();
    const book = storeBook(store, EXPLAIN);
    expect(() => book.put("o/c", [op("o/c")])).toThrow(/no run/u);
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    book.begin(run);
    store.fail(run, failure("o/c"));
    void book.put("o/c", [op("o/c", { fingerprint: "c".repeat(64) })]);
    expect(book.fingerprint("o/c")).toBe("c".repeat(64));
    expect(book.summary("o/c")).toEqual({ description: "Does f.", concept: undefined });
    expect(book.size()).toBe(4);
    expect(store.failures()).toEqual([]);
    // Re-explaining a unit replaces, it does not grow the book.
    void book.put("o/a", [op("o/a", { fingerprint: "d".repeat(64) })]);
    expect(book.size()).toBe(4);
    expect(store.fingerprints().get("o/a")).toBe("d".repeat(64));
  });
});

describe("export streams (M16b): the side-car never has to exist in memory", () => {
  it("yields the same bytes across chunk boundaries, in side-car order, reading a bounded slice at a time", () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    // Ids whose UTF-16 and UTF-8 orders disagree, spread over several chunks of each level.
    const many = [
      ...Array.from({ length: 1300 }, (_, i) => op(`o/${i % 2 === 0 ? "\u{1F600}" : "～"}${String(i).padStart(4, "0")}`)),
      ...Array.from({ length: 700 }, (_, i) => type(`t/${String(i).padStart(4, "0")}`)),
    ];
    const sidecar = encodeInsightsToString(HEADER, many, eof(many.length, 1), [failure("o/x")]);
    store.importFile(decodeInsights(sidecar));

    let widest = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!/SELECT .*\bblock\b.* FROM insight/su.test(sql)) return statement;
      const all = statement.all.bind(statement);
      statement.all = (...params) => {
        const rows = all(...params);
        widest = Math.max(widest, rows.length);
        return rows;
      };
      return statement;
    };
    expect(exportOf(store)).toBe(sidecar);
    expect(widest).toBeGreaterThan(0);
    expect(widest).toBeLessThanOrEqual(500);
  });
});

describe("a reader's questions (M16c): projections, never blocks — and a store opened read-only", () => {
  const module_ = (id: string, context: string | null): InsightRecord => ({
    t: "i", id, level: "module", kind: "package", origin: "llm", fingerprint: FP,
    block: { ...MODULE, boundedContextHint: context === null ? null : { name: context, rationale: "r" } },
  });
  const typed = (id: string, concept: Prompt2TypeBlock["concept"], confidence: number, extra: Partial<InsightRecord> = {}): InsightRecord =>
    ({ ...type(id), block: { ...TYPE, concept, confidence, description: `About ${id}.` }, ...extra }) as InsightRecord;
  const seeded = () => {
    const store = memory();
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [
      op("o/a", { origin: "template" }), op("o/b"),
      typed("t/Order", "aggregate", 0.9, { name: "Order", file: "Order.java", model: "m-served" }), typed("t/Money", "valueType", 0.4), typed("t/Line", "entity", 0.7),
      module_("m/order", "Ordering"),
    ], eof(6, 1), [failure("o/x")])));
    return store;
  };

  it("query() filters on the envelope and the generated columns, in side-car order, without a block in sight", () => {
    const store = seeded();
    expect(store.query({ concept: "aggregate" })).toEqual([
      { id: "t/Order", level: "type", kind: "class", name: "Order", file: "Order.java", origin: "llm", model: "m-served", confidence: 0.9, description: "About t/Order.", concept: "aggregate" },
    ]);
    expect(store.query({ level: "type" }).map((r) => r.id)).toEqual(["t/Line", "t/Money", "t/Order"]);
    expect(store.query({ level: "type", maxConfidence: 0.7 }).map((r) => r.id)).toEqual(["t/Line", "t/Money"]);
    expect(store.query({ minConfidence: 0.7, maxConfidence: 0.9 }).map((r) => r.id)).toEqual(["t/Line", "t/Order"]);
    expect(store.query({ ids: ["t/Money", "nope", "o/a"] }).map((r) => r.id)).toEqual(["o/a", "t/Money"]);
    expect(store.query({ level: "type", limit: 2 }).map((r) => r.id)).toEqual(["t/Line", "t/Money"]);
    expect(store.query({}).length).toBe(6);
  });

  it("a row's label is a list's: a type's and a module's what a prompt quotes; an operation's its owner of before (M31c)", () => {
    const store = seeded();
    const byId = new Map(store.query({}).map((r) => [r.id, r.concept]));
    expect(byId.get("o/b")).toBe("owned by entity");
    expect(byId.get("m/order")).toBe("context: Ordering");
    for (const row of store.query({})) {
      if (row.level !== "operation") expect(row.concept).toBe(store.summary(row.id)?.concept);
      // A prompt no longer quotes an operation's label (`conceptLabel`): a list still shows one.
      else expect(store.summary(row.id)?.concept).toBeUndefined();
    }
  });

  it("stats() counts what was bought: by level, by origin, by type concept, and what is owed", () => {
    expect(seeded().stats()).toEqual({
      records: 6,
      failures: 1,
      byLevel: { operation: 2, type: 3, module: 1 },
      byOrigin: { llm: 5, template: 1 },
      byConcept: { aggregate: 1, entity: 1, valueType: 1 },
      usage: { promptTokens: 0, completionTokens: 0 },
      // A model wrote five of them and none has words: prompt 1's. The template is no model's.
      withoutWords: 5,
    });
    // What the records that exist cost, from their own usage — it survives an import, the ledger does not.
    const paid = memory();
    paid.importFile(decodeInsights(encodeInsightsToString(HEADER, [
      op("o/a", { usage: { promptTokens: 100, completionTokens: 20, cost: 0.001 } }),
      op("o/b", { usage: { promptTokens: 50, completionTokens: 5 } }),
      op("o/c", { origin: "template" }),
    ], eof(3))));
    expect(paid.stats().usage).toEqual({ promptTokens: 150, completionTokens: 25, cost: 0.001 });
  });

  it("runs() is the ledger the side-car never had: every run, oldest first, with what it spent", () => {
    const store = seeded();
    const first = store.beginRun({ header: HEADER, startedAt: "2026-09-19T10:00:00.000Z", pid: 1 });
    store.finishRun(first, { eof: eof(6), failures: [], calls: 12 });
    const second = store.beginRun({ header: { ...HEADER, models: { leaf: "a", rollup: "b" } }, startedAt: "2026-09-20T10:00:00.000Z" });
    store.closeRun(second.id, "interrupted");
    expect(store.runs()).toEqual([
      { id: first.id, startedAt: "2026-09-19T10:00:00.000Z", finishedAt: "2026-09-19T00:00:00.000Z", provider: "openrouter", models: { leaf: "m", rollup: "m" }, depth: 1, counts: { llm: 6, template: 0, reused: 0, failed: 0, calls: 12 }, usage: { promptTokens: 10, completionTokens: 2, cost: 0.001 }, aborted: undefined },
      { id: second.id, startedAt: "2026-09-20T10:00:00.000Z", finishedAt: "2026-09-20T10:00:00.000Z", provider: "openrouter", models: { leaf: "a", rollup: "b" }, depth: 1, counts: undefined, usage: undefined, aborted: "interrupted" },
    ]);
  });

  it("answerInsight(): what a page is told about ONE id — the record, why there is none, or that nobody asked", () => {
    const store = seeded();
    const found = answerInsight(store, "t/Order");
    expect(found).toEqual({ kind: INSIGHT_ANSWER_KIND, id: "t/Order", status: "explained", record: store.get(["t/Order"])[0] });
    // A member of a failed unit is answered with the unit's failure, not with silence.
    const cycle = memory();
    cycle.importFile(decodeInsights(encodeInsightsToString(HEADER, [], eof(0, 1), [failure("o/x", { members: ["o/x", "o/y"] })])));
    expect(answerInsight(cycle, "o/y")).toEqual({ kind: INSIGHT_ANSWER_KIND, id: "o/y", status: "failed", failure: failure("o/x", { members: ["o/x", "o/y"] }) });
    expect(answerInsight(store, "never/asked")).toEqual({ kind: INSIGHT_ANSWER_KIND, id: "never/asked", status: "unknown" });
  });

  describe("read-only", () => {
    let dir: string | undefined;
    afterEach(() => {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    });

    it("reads a store without writing a byte to it, and refuses to write through it", () => {
      dir = mkdtempSync(join(tmpdir(), "insights-ro-"));
      const path = join(dir, "model.insights.db");
      const writer = sqliteInsightsStore(loadSqlite().open(path));
      writer.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a")], eof(1))));
      writer.close();
      const before = readFileSync(path);

      // An ordinary connection that SQLite itself forbids to write (query_only). A read-only FILE handle would
      // do too, but it may not clean up after itself and strands -wal/-shm beside the model.
      const reader = sqliteInsightsStore(loadSqlite().open(path), { readOnly: true });
      expect(reader.query({}).map((r) => r.id)).toEqual(["o/a"]);
      expect(reader.stats().records).toBe(1);
      expect(() => reader.importFile(decodeInsights(encodeInsightsToString(HEADER, [], eof(0))))).toThrow(/readonly/u);
      expect(() => reader.beginRun({ header: HEADER, startedAt: "t" })).toThrow(/readonly/u);
      reader.close();
      expect(readFileSync(path).equals(before)).toBe(true);
      expect(readdirSync(dir)).toEqual(["model.insights.db"]);
    });

    it("an empty or foreign file is refused read-only too — a reader never creates a store", () => {
      dir = mkdtempSync(join(tmpdir(), "insights-ro-"));
      const path = join(dir, "other.db");
      const db = loadSqlite().open(path);
      db.exec("CREATE TABLE entity (id INTEGER PRIMARY KEY)");
      db.close();
      expect(() => sqliteInsightsStore(loadSqlite().open(path, { readOnly: true }), { readOnly: true })).toThrow(/not an insights store/u);
    });
  });
});

describe("a run: one transaction per finished unit, failures when they happen", () => {
  it("putUnit stores every member and clears the unit's failure; the trailer is withdrawn until the run ends", () => {
    const store = memory();
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a")], eof(1, 1), [failure("o/b", { members: ["o/b", "o/c"] })])));
    const run = store.beginRun({ header: HEADER, startedAt: "2026-09-19T10:00:00.000Z", pid: 42 });
    expect(store.eof()).toBeUndefined();
    store.putUnit(run, "o/b", [op("o/b", { scc: ["o/b", "o/c"] }), op("o/c", { scc: ["o/b", "o/c"] })]);
    expect(store.records().map((r) => r.id)).toEqual(["o/a", "o/b", "o/c"]);
    expect(store.failures()).toEqual([]);
    store.finishRun(run, { eof: eof(3), failures: [], calls: 1 });
    expect(store.eof()).toEqual(eof(3));
    expect(store.openRuns()).toEqual([]);
  });

  it("a unit is all or nothing: a record the schema rejects leaves no member behind and the failure standing", () => {
    const store = memory();
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    store.fail(run, failure("o/b"));
    const bad = { ...op("o/c"), fingerprint: "short" } as InsightRecord;
    expect(() => store.putUnit(run, "o/b", [op("o/b"), bad])).toThrow();
    expect(store.records()).toEqual([]);
    expect(store.failures().map((f) => f.id)).toEqual(["o/b"]);
  });

  it("fail() upserts — attempts move on — and finishRun REPLACES the table with what is still owed", () => {
    const store = memory();
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    store.fail(run, failure("o/a"));
    store.fail(run, failure("o/a", { attempts: 2 }));
    store.fail(run, failure("o/gone"));
    expect(store.failures().map((f) => [f.id, f.attempts])).toEqual([["o/a", 2], ["o/gone", 1]]);
    store.finishRun(run, { eof: eof(0, 1), failures: [failure("o/a", { attempts: 2 })] });
    expect(store.failures()).toEqual([failure("o/a", { attempts: 2 })]);
  });

  it("a killed run is an open run with its records AND its failures; closing it names why", () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    const run = store.beginRun({ header: HEADER, startedAt: "2026-09-19T10:00:00.000Z", pid: 4242 });
    store.putUnit(run, "o/a", [op("o/a")]);
    store.fail(run, failure("o/b"));
    // No finishRun: the process died here.
    expect(store.openRuns()).toEqual([{ id: run.id, startedAt: "2026-09-19T10:00:00.000Z", pid: 4242, records: 1 }]);
    expect(store.records().map((r) => r.id)).toEqual(["o/a"]);
    expect(store.failures().map((f) => f.id)).toEqual(["o/b"]);
    store.closeRun(run.id, "interrupted");
    expect(store.openRuns()).toEqual([]);
    expect(db.prepare("SELECT aborted FROM run").all()).toEqual([{ aborted: "interrupted" }]);
  });

  it("the ledger survives an import; the content does not", () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    store.putUnit(run, "o/old", [op("o/old")]);
    store.finishRun(run, { eof: eof(1), failures: [] });
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/new")], eof(1))));
    expect(store.records().map((r) => r.id)).toEqual(["o/new"]);
    expect(db.prepare("SELECT count(*) AS n FROM run").get()).toEqual({ n: 1 });
  });
});

describe("never disposable: a store is migrated or refused, never rebuilt", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const scratch = (): string => (dir = mkdtempSync(join(tmpdir(), "insights-store-")));

  it("reopens what it wrote, and a clean close leaves ONE file beside the model", () => {
    const path = join(scratch(), "model.insights.db");
    const first = sqliteInsightsStore(loadSqlite().open(path));
    first.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a")], eof(1))));
    first.markExported({ path: "model.insights.jsonl", size: 12, mtimeMs: 34.5 });
    first.close();
    expect(readdirSync(dir!)).toEqual(["model.insights.db"]);
    const again = sqliteInsightsStore(loadSqlite().open(path));
    expect(again.records().map((r) => r.id)).toEqual(["o/a"]);
    expect(again.exported()).toEqual({ path: "model.insights.jsonl", size: 12, mtimeMs: 34.5 });
    again.close();
  });

  it("refuses a store written by a newer build — and leaves its bytes alone", () => {
    const path = join(scratch(), "model.insights.db");
    sqliteInsightsStore(loadSqlite().open(path)).close();
    const db = loadSqlite().open(path);
    db.exec(`PRAGMA user_version = ${INSIGHTS_DB_VERSION + 1}`);
    db.close();
    const before = readFileSync(path);
    expect(() => sqliteInsightsStore(loadSqlite().open(path))).toThrow(InsightsStoreError);
    expect(() => sqliteInsightsStore(loadSqlite().open(path))).toThrow(/newer/u);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("refuses a SQLite file that is not an insights store (a model.db handed over by mistake)", () => {
    const path = join(scratch(), "model.db");
    const db = loadSqlite().open(path);
    db.exec("CREATE TABLE entity (id INTEGER PRIMARY KEY)");
    db.close();
    const before = readFileSync(path);
    expect(() => sqliteInsightsStore(loadSqlite().open(path))).toThrow(/not an insights store/u);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("stamps the file as ours", () => {
    const db = loadSqlite().open(":memory:");
    sqliteInsightsStore(db);
    expect(db.prepare("PRAGMA application_id").get()).toEqual({ application_id: INSIGHTS_APPLICATION_ID });
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: INSIGHTS_DB_VERSION });
  });
});

/* ── version 2 (M19c): a record's words, projected into insight_word ── */

/** What `insight_word` holds, per id, in row order: each entry as JSON decodes it. */
function projected(db: SqliteDatabase): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  for (const row of db.prepare("SELECT id, entry FROM insight_word ORDER BY rowid").all()) {
    const id = row["id"] as string;
    out.set(id, [...(out.get(id) ?? []), JSON.parse(row["entry"] as string) as unknown]);
  }
  return out;
}

/** An entry as the projection lists it: its `meaning` stays in the block. */
const listed = ({ meaning: _meaning, ...entry }: WordEntry): Omit<WordEntry, "meaning"> => entry;
/** What it must hold: each record's `words`, in block order; a record without any has no row. */
const wordsOf = (records: readonly InsightRecord[]): Map<string, unknown[]> =>
  new Map(records.filter((r) => (r.block.words ?? []).length > 0).map((r) => [r.id, (r.block.words ?? []).map(listed)]));

const ORDER: WordEntry = { word: "order", in: ["Order"], concern: "domain", sense: "a request", meaning: "What a customer asked for.", confidence: 0.9 };
const LINES: WordEntry = { word: "lines", in: ["lines"], concern: "domain", sense: "its items", meaning: "What the order holds.", confidence: 0.7 };

describe("version 2 (M19c): insight_word, a projection of every record's words", () => {
  it("is every record's words in block order, for any side-car; an import rebuilds it whole", () => {
    fc.assert(
      fc.property(fileArb, fileArb, (first, second) => {
        const db = loadSqlite().open(":memory:");
        const store = sqliteInsightsStore(db);
        // Compared with the DECODED file, as the round trip is: JSON has no -0.
        store.importFile(decodeInsights(first));
        expect(projected(db)).toEqual(wordsOf(decodeInsights(first).records));
        store.importFile(decodeInsights(second));
        expect(projected(db)).toEqual(wordsOf(decodeInsights(second).records));
        store.close();
      }),
      { numRuns: 60 },
    );
  });

  it("a put replaces a record's words with its new ones, in the unit's transaction", () => {
    const db = loadSqlite().open(":memory:");
    const store = sqliteInsightsStore(db);
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    const order = (words?: WordEntry[]): InsightRecord => ({ ...type("t/Order"), block: { ...TYPE, ...(words === undefined ? {} : { words }) } }) as InsightRecord;
    store.putUnit(run, "t/Order", [order([ORDER, LINES])]);
    expect(projected(db)).toEqual(new Map([["t/Order", [listed(ORDER), listed(LINES)]]]));
    store.putUnit(run, "t/Order", [order([LINES])]);
    expect(projected(db)).toEqual(new Map([["t/Order", [listed(LINES)]]]));
    // Explained again without words (a template): no row is left to say otherwise.
    store.putUnit(run, "t/Order", [order()]);
    expect(projected(db)).toEqual(new Map());
    // A unit refused whole writes none of its members' words.
    store.putUnit(run, "t/Order", [order([ORDER])]);
    const bad = { ...op("o/c"), fingerprint: "short" } as InsightRecord;
    expect(() => store.putUnit(run, "t/Basket", [{ ...type("t/Basket"), block: { ...TYPE, words: [LINES] } } as InsightRecord, bad])).toThrow();
    expect(projected(db)).toEqual(new Map([["t/Order", [listed(ORDER)]]]));
    store.close();
  });

  /*
   * THE FIRST RUNG OF THE LADDER TO RUN ON A REAL FILE. fixtures/store-v1.sql is a store the version-1 build
   * wrote (write-store-v1.mjs says what it holds): a side-car imported under prompt 1, then a run of a build
   * that already asked prompt 2's words while its store was still version 1 — so two blocks hold words.
   */
  describe("from version 1", () => {
    const V1_SQL = fileURLToPath(new URL("./fixtures/store-v1.sql", import.meta.url));
    const V1_EXPORT = readFileSync(fileURLToPath(new URL("./fixtures/store-v1.insights.jsonl", import.meta.url)), "utf8");
    let dir: string | undefined;
    afterEach(() => {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    });
    const v1Store = (): string => {
      dir = mkdtempSync(join(tmpdir(), "insights-v1-"));
      const path = join(dir, "model.insights.db");
      const db = loadSqlite().open(path);
      db.exec(readFileSync(V1_SQL, "utf8"));
      db.close();
      return path;
    };
    /** Opens as the CLI does: a refused open closes its connection. */
    const open = (path: string, readOnly = false) => {
      const db = loadSqlite().open(path);
      try {
        return { db, store: sqliteInsightsStore(db, { readOnly }) };
      } catch (error) {
        db.close();
        throw error;
      }
    };

    it("migrates with its records, failures, ledger and stamps intact, and exports the bytes the version-1 build did", () => {
      const path = v1Store();
      const { db, store } = open(path);
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: INSIGHTS_DB_VERSION });
      expect(store.stats()).toMatchObject({ records: 6, failures: 2, byLevel: { operation: 3, type: 2, module: 1 }, byOrigin: { llm: 5, template: 1 } });
      expect(store.runs()).toMatchObject([{ id: 1, startedAt: "2026-10-27T10:00:00.000Z", finishedAt: "2026-10-27T10:05:00.000Z", counts: { llm: 2, calls: 2 } }]);
      expect(store.exported()).toEqual({ path: "model.insights.jsonl", size: 4321, mtimeMs: 1760950800000 });
      expect(exportOf(store)).toBe(V1_EXPORT);
      // The words already in its blocks are projected: a version-1 block CAN hold them.
      expect(projected(db)).toEqual(wordsOf(decodeInsights(V1_EXPORT).records));
      expect(projected(db).size).toBe(2);
      store.close();
      // Migrated once: reopened, it is this build's version and the same store.
      const again = open(path);
      expect(exportOf(again.store)).toBe(V1_EXPORT);
      expect(projected(again.db).size).toBe(2);
      again.store.close();
      expect(readdirSync(dir!)).toEqual(["model.insights.db"]);
    });

    it("a reader refuses it, names the way to migrate without a call, and leaves its bytes alone", () => {
      const path = v1Store();
      const before = readFileSync(path);
      expect(() => open(path, true)).toThrow(/at version 1 and this build reads 2 to 4.*--dry-run/u);
      expect(readFileSync(path).equals(before)).toBe(true);
    });

    it("a migration that fails leaves it at version 1 with every record", () => {
      const path = v1Store();
      // Any failure mid-migration will do: here, the table migration 1 creates is already there.
      const db = loadSqlite().open(path);
      db.exec("CREATE TABLE insight_word (stray INTEGER)");
      db.close();
      expect(() => open(path)).toThrow(/from version 1 failed; it was left at version 1/u);
      const after = loadSqlite().open(path);
      expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
      expect(after.prepare("SELECT count(*) AS n FROM insight").get()).toEqual({ n: 6 });
      after.close();
    });
  });
});

/* ── version 3 (M30): no table moved; the number says what a block may hold ── */

describe("version 3 (M30): an operation's block may hold rules, and a build that reads 2 must not open it", () => {
  /*
   * A build that reads version 2 parses a block with a schema that does not know `rules` and drops the key on
   * read: its export of a store that was PAID for would lose them without a word. Version 3 is the refusal. It
   * changes no table, so a store this build wrote, stamped back to 2, IS a version-2 store.
   */
  const RULE: Prompt2Rule = {
    name: "A negative quantity is refused", kind: "guard", when: "the quantity is negative", inputs: [{ name: "quantity", role: "parameter" }],
    effects: [{ kind: "raise", target: "EmptyBasket", value: null, matched: true }], otherwise: [], token: "quantity", at: { file: "src/Order.java", line: 12 },
  };
  const ruled = { ...op("o/place"), block: { ...OPERATION, rules: [RULE] } } as InsightRecord;
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const v2Store = (): string => {
    dir = mkdtempSync(join(tmpdir(), "insights-v2-"));
    const path = join(dir, "model.insights.db");
    const db = loadSqlite().open(path);
    const store = sqliteInsightsStore(db);
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    store.putUnit(run, "o/place", [ruled]);
    store.putUnit(run, "t/Order", [type("t/Order")]);
    store.close();
    const stamp = loadSqlite().open(path);
    stamp.exec("PRAGMA user_version = 2");
    stamp.close();
    return path;
  };
  const versionOf = (path: string): unknown => {
    const db = loadSqlite().open(path);
    try {
      return db.prepare("PRAGMA user_version").get()?.["user_version"];
    } finally {
      db.close();
    }
  };

  it("a reader reads from 2: version 3 moved no table", () => {
    expect(INSIGHTS_DB_VERSION).toBeGreaterThanOrEqual(3);
    expect(INSIGHTS_DB_READS_FROM).toBe(2);
  });

  it("a reader reads a version-2 store as it is and leaves it at 2", () => {
    const path = v2Store();
    const db = loadSqlite().open(path);
    const store = sqliteInsightsStore(db, { readOnly: true });
    expect(store.records().map((r) => r.id)).toEqual(["o/place", "t/Order"]);
    expect(store.ruleHits()).toEqual([{ id: "o/place", name: undefined, file: undefined, model: undefined, rules: [RULE] }]);
    store.close();
    expect(versionOf(path)).toBe(2);
  });

  it("a writer stamps it this build's version and exports the bytes it held", () => {
    const path = v2Store();
    const reader = sqliteInsightsStore(loadSqlite().open(path), { readOnly: true });
    const before = exportOf(reader);
    reader.close();
    const store = sqliteInsightsStore(loadSqlite().open(path));
    expect(exportOf(store)).toBe(before);
    expect(before).toContain('"rules":[{');
    store.close();
    expect(versionOf(path)).toBe(INSIGHTS_DB_VERSION);
  });
});

/* ── version 4 (M31a): no table moved; a block may be of prompt 3 ── */

describe("version 4 (M31a): a block may be of prompt 3, and a build that reads 3 must not open it", () => {
  /*
   * A build that reads version 3 parses every block with prompt 2's schema: a prompt-3 block would fail on read, or
   * lose its keys. Version 4 is the refusal, as version 3 was for rules (PLAN.md §31.4). No table moves, so a reader
   * still reads from 2, and a store of before (version 3, prompt-2 records) is migrated with every record kept.
   */
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const v3Store = (): string => {
    dir = mkdtempSync(join(tmpdir(), "insights-v3-"));
    const path = join(dir, "model.insights.db");
    const store = sqliteInsightsStore(loadSqlite().open(path));
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    store.putUnit(run, "o/place", [op("o/place")]);
    store.putUnit(run, "t/Order", [type("t/Order")]);
    store.close();
    const stamp = loadSqlite().open(path);
    stamp.exec("PRAGMA user_version = 3");
    stamp.close();
    return path;
  };
  const versionOf = (path: string): unknown => {
    const db = loadSqlite().open(path);
    try {
      return db.prepare("PRAGMA user_version").get()?.["user_version"];
    } finally {
      db.close();
    }
  };

  it("is this build's version, and a reader still reads from 2", () => {
    expect(INSIGHTS_DB_VERSION).toBe(4);
    expect(INSIGHTS_DB_READS_FROM).toBe(2);
  });

  it("a store of before is read as it is by a reader, migrated to 4 by a writer, its records' bytes kept", () => {
    const path = v3Store();
    const reader = sqliteInsightsStore(loadSqlite().open(path), { readOnly: true });
    const before = exportOf(reader);
    reader.close();
    expect(versionOf(path)).toBe(3);
    const store = sqliteInsightsStore(loadSqlite().open(path));
    expect(store.records().map((r) => r.id)).toEqual(["o/place", "t/Order"]);
    expect(exportOf(store)).toBe(before);
    store.close();
    expect(versionOf(path)).toBe(4);
  });

  it("a build that reads up to 3 refuses it, untouched: as this one refuses a store of version 5", () => {
    const path = v3Store();
    const stamp = loadSqlite().open(path);
    stamp.exec(`PRAGMA user_version = ${INSIGHTS_DB_VERSION + 1}`);
    stamp.close();
    const bytes = readFileSync(path);
    expect(() => sqliteInsightsStore(loadSqlite().open(path))).toThrow(new RegExp(`store version ${INSIGHTS_DB_VERSION + 1}, this build reads up to ${INSIGHTS_DB_VERSION}\\); it was left untouched`, "u"));
    expect(() => sqliteInsightsStore(loadSqlite().open(path), { readOnly: true })).toThrow(/newer codegraph/u);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });
});

describe("the word readers' projections (M19c): what the blocks say, never more", () => {
  const hit = (r: InsightRecord, entry: WordEntry) => ({ id: r.id, level: r.level, kind: r.kind, name: r.name, key: r.key, model: r.model, entry: listed(entry) });
  const asSet = <T>(rows: readonly T[]): string[] => rows.map((row) => JSON.stringify(row)).sort();

  it("for any side-car, exact on any string: every entry or one word's, the glossaries, each concern once, the records without words", () => {
    fc.assert(
      fc.property(fileArb, (file) => {
        const store = memory();
        const { records } = decodeInsights(file);
        store.importFile(decodeInsights(file));
        expect(store.wordHits()).toEqual(records.flatMap((r) => (r.block.words ?? []).map((w) => hit(r, w))));
        const spelled = new Set(records.flatMap((r) => (r.block.words ?? []).map((w) => w.word)));
        // Side-car order, then block order. The words are any strings, a lone surrogate (which the index cannot match) included.
        for (const word of [...spelled, "\u{1F4E6}never"]) {
          expect(store.wordHits(word)).toEqual(records.flatMap((r) => (r.block.words ?? []).filter((w) => w.word === word).map((w) => hit(r, w))));
        }
        const glossed = records.flatMap((r) => (r.level === "module" ? (r.block.glossary ?? []).map((entry) => ({ id: r.id, key: r.key, name: r.name, model: r.model, entry })) : []));
        expect(store.glossaryEntries()).toEqual(glossed);
        for (const word of new Set(glossed.map((g) => g.entry.word))) expect(store.glossaryEntries(word)).toEqual(glossed.filter((g) => g.entry.word === word));
        const concerns = records.flatMap((r) => (r.block.words ?? []).map((w) => ({ lang: r.key?.lang, module: r.key?.module, word: w.word, concern: w.concern })));
        expect(asSet(store.concernRows())).toEqual([...new Set(asSet(concerns))]);
        expect(store.withoutWords()).toBe(records.filter((r) => r.origin === "llm" && r.block.words === undefined).length);
        store.close();
      }),
      { numRuns: 60 },
    );
  });

  it("answers in side-car order whatever order a run wrote the records in", () => {
    const store = memory();
    const run = store.beginRun({ header: HEADER, startedAt: "t" });
    const glossary = [{ word: "order", concern: "domain" as const, sense: "a request", meaning: "m", polysemous: false, senses: [] }];
    // A walk writes bottom-up and in its own order: rowids say nothing about the export's.
    store.putUnit(run, "m/b", [{ t: "i", id: "m/b", level: "module", kind: "package", origin: "llm", fingerprint: FP, block: { ...MODULE, words: [ORDER], glossary } }]);
    store.putUnit(run, "t/B", [{ ...type("t/B"), block: { ...TYPE, words: [ORDER] } } as InsightRecord]);
    store.putUnit(run, "m/a", [{ t: "i", id: "m/a", level: "module", kind: "package", origin: "llm", fingerprint: FP, block: { ...MODULE, words: [ORDER], glossary } }]);
    store.putUnit(run, "t/A", [{ ...type("t/A"), block: { ...TYPE, words: [ORDER] } } as InsightRecord]);
    store.putUnit(run, "o/z", [op("o/z", { block: { ...OPERATION, words: [ORDER] } })]);
    expect(store.wordHits("order").map((h) => h.id)).toEqual(["o/z", "t/A", "t/B", "m/a", "m/b"]);
    expect(store.wordHits().map((h) => h.id)).toEqual(["o/z", "t/A", "t/B", "m/a", "m/b"]);
    expect(store.glossaryEntries().map((g) => g.id)).toEqual(["m/a", "m/b"]);
    store.close();
  });

  it("a word no identifier can spell (a lone surrogate) is found exactly, and only it", () => {
    const store = memory();
    const odd = { ...ORDER, word: "\ud800" };
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [{ ...type("t/Order"), block: { ...TYPE, words: [ORDER, LINES, odd] } } as InsightRecord], eof(1))));
    expect(store.wordHits("order").map((h) => h.entry.word)).toEqual(["order"]);
    expect(store.wordHits("\ud800").map((h) => h.entry.word)).toEqual(["\ud800"]);
    expect(store.wordHits("\udc00")).toEqual([]);
    store.close();
  });
});

describe("insightsStorePathFor", () => {
  it("sits beside the side-car it exports", () => {
    expect(insightsStorePathFor("/x/model.insights.jsonl")).toBe("/x/model.insights.db");
    expect(insightsStorePathFor("/x/custom.out")).toBe("/x/custom.out.db");
  });
});

describe("directory records (M27d): the fourth level, stored as index 3", () => {
  const DIRECTORY: Prompt2ModuleBlock = { ...MODULE, name: "Orders", boundedContextHint: { name: "Ordering", rationale: "its own words" }, words: [], glossary: [] };
  const directory = (id: string): InsightRecord => ({ t: "i", id, level: "directory", kind: "directory", name: id, origin: "llm", block: DIRECTORY, fingerprint: FP }) as InsightRecord;
  const moduleRecord = (id: string): InsightRecord => ({ t: "i", id, level: "module", kind: "module", origin: "llm", block: MODULE, fingerprint: FP });

  const withDirectories = fc
    .tuple(ids, ids)
    .chain(([recordIds, directoryIds]) =>
      fc.tuple(
        fc.tuple(...recordIds.map(recordArb)),
        fc.tuple(...directoryIds.filter((id) => !recordIds.includes(id)).map((id) => ENVELOPES.module.map((r) => strip({ t: "i", id, level: "directory", ...r }) as unknown as InsightRecord))),
        fc.tuple(...directoryIds.filter((id) => !recordIds.includes(id)).map((id) => failureArb(`${id}-failed`).map((f) => ({ ...f, level: "directory" }) as FailureRecord))),
      ),
    )
    .map(([records, directories, failures]) => encodeInsightsToString(HEADER, [...records, ...directories], eof(records.length + directories.length, failures.length), failures));

  it("decode → import → export is the identity with directory records and failures among the others", () => {
    fc.assert(
      fc.property(withDirectories, (sidecar) => {
        const store = memory();
        try {
          store.importFile(decodeInsights(sidecar));
          expect(exportOf(store)).toBe(sidecar);
        } finally {
          store.close();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("sorts after every module, in the side-car and in the store", () => {
    const sidecar = encodeInsightsToString(HEADER, [directory("a/dir"), moduleRecord("z/module"), op("z/op")], eof(3));
    expect(decodeInsights(sidecar).records.map((r) => r.level)).toEqual(["operation", "module", "directory"]);
    const store = memory();
    store.importFile(decodeInsights(sidecar));
    expect(store.records().map((r) => r.id)).toEqual(["z/op", "z/module", "a/dir"]);
    expect(exportOf(store)).toBe(sidecar);
    store.close();
  });

  it("a store counts the level only when it holds a directory record; a query reads it, its label a module's", () => {
    const before = memory();
    before.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a"), moduleRecord("m")], eof(2))));
    expect(before.stats().byLevel).toEqual({ operation: 1, type: 0, module: 1 });
    before.close();
    const store = memory();
    store.importFile(decodeInsights(encodeInsightsToString(HEADER, [op("o/a"), moduleRecord("m"), directory("d"), directory("e")], eof(4))));
    expect(store.stats()).toMatchObject({ records: 4, byLevel: { operation: 1, type: 0, module: 1, directory: 2 } });
    expect(store.query({ level: "directory" }).map((r) => [r.id, r.level, r.concept])).toEqual([["d", "directory", "context: Ordering"], ["e", "directory", "context: Ordering"]]);
    expect(store.summary("d")).toEqual({ description: "A module.", concept: "context: Ordering" });
    store.close();
  });
});
