import { describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { rulesReport } from "../src/rules-report.js";
import { INSIGHTS_GENERATOR, INSIGHTS_KIND, INSIGHTS_METAMODEL, PROMPT_VERSION, type InsightRecord, type InsightsHeader, type Prompt2OperationBlock, type Prompt2Rule, type RuleEffect, type Prompt2TypeBlock } from "../src/schema.js";
import { decodeInsights, encodeInsightsToString } from "../src/sidecar.js";
import { sqliteInsightsStore } from "../src/store-sqlite.js";

/**
 * M30d (PLAN.md §30.5): THE READER OF THE RULES, over a real store. Four
 * operations: two asked that hold rules, one asked that holds none, one
 * explained before rules were asked — and a templated getter and a type, which
 * no rule concerns.
 */

const HEADER: InsightsHeader = {
  t: "header", kind: INSIGHTS_KIND, generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, metamodel: INSIGHTS_METAMODEL,
  models: { leaf: "m", rollup: "m" }, provider: "openrouter", depth: 1,
  source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
};
const OPERATION: Prompt2OperationBlock = {
  name: "f", description: "Does f.", safe: true, idempotent: null, owner: "entity", handlesCommand: null,
  emits: [], preconditions: [], postconditions: [], invariantsEnforced: [], usesSpi: [], domainTerms: [], words: [], confidence: 0.5,
};
const TYPE: Prompt2TypeBlock = {
  name: "T", description: "A type.", concept: "aggregate", eventKind: null, interfaceRole: null, aggregateRoot: true,
  containedIn: null, syncPattern: null, identity: "id", fields: [], invariants: [], stateMachine: null, relatesTo: [],
  exposes: [], dependsOn: [], domainTerms: [], words: [], confidence: 0.9,
};

const effect = (kind: RuleEffect["kind"], target: string, matched: boolean | null, value: string | null = null): RuleEffect => ({ kind, target, value, matched });
const rule = (name: string, kind: Prompt2Rule["kind"], line: number, effects: RuleEffect[], otherwise: RuleEffect[] = []): Prompt2Rule => ({
  name, kind, when: `${name} holds`, inputs: [{ name: "x", role: "parameter" }], effects, otherwise, token: "x", at: { file: "src/Order.java", line },
});

const PLACE = "java:com.acme.order/Order.place()";
const SETTLE = "java:com.acme.order/Order.settle()";
const IDLE = "java:com.acme.order/Order.idle()";
const OLD = "java:com.acme.order/Order.old()";
const GETTER = "java:com.acme.order/Order.getId()";

const GUARD = rule("An empty order is refused", "guard", 12, [effect("raise", "EmptyOrder", true)]);
const DISCOUNT = rule("Loyal customers get a discount", "branch", 20, [effect("write", "total", true, "total * 0.9")], [effect("write", "this.count", false, "0")]);
const EACH = rule("Every line is billed", "loop", 31, [effect("call", "ledger.post", null), effect("return", "result", null, "sum")]);
const PHANTOM = rule("A stale order is purged", "branch", 40, [effect("call", "purge", false)]);

const record = (id: string, block: object, extra: Partial<InsightRecord> = {}): InsightRecord =>
  ({ t: "i", id, level: "operation", kind: "method", name: id.slice(id.lastIndexOf(".") + 1), file: "src/Order.java", origin: "llm", block, fingerprint: "a".repeat(64), model: "m", ...extra }) as InsightRecord;

const RECORDS: InsightRecord[] = [
  record(SETTLE, { ...OPERATION, rules: [EACH, PHANTOM] }),
  record(PLACE, { ...OPERATION, rules: [GUARD, DISCOUNT] }),
  record(IDLE, { ...OPERATION, rules: [] }),
  record(OLD, OPERATION),
  record(GETTER, OPERATION, { origin: "template", model: undefined }),
  record("java:com.acme.order/Order", TYPE, { level: "type", kind: "class" }),
];

const seeded = () => {
  const store = sqliteInsightsStore(loadSqlite().open(":memory:"));
  store.importFile(decodeInsights(encodeInsightsToString(HEADER, RECORDS, {
    t: "eof", counts: { records: RECORDS.length, llm: RECORDS.length - 1, template: 1, reused: 0, failed: 0 }, usage: { promptTokens: 1, completionTokens: 1 }, generatedAt: "2026-12-03T00:00:00.000Z",
  })));
  return store;
};

describe("the store: an operation's rules, read without its block", () => {
  it("lists the operations that hold a rules list, in side-car order, each with what a reader shows of it and its rules as stored", () => {
    const store = seeded();
    const hits = store.ruleHits();
    expect(hits.map((hit) => hit.id)).toEqual([IDLE, PLACE, SETTLE]);
    expect(hits[1]).toEqual({ id: PLACE, name: "place()", file: "src/Order.java", model: "m", rules: [GUARD, DISCOUNT] });
    expect(hits[0]?.rules).toEqual([]);
  });

  it("counts the operations a model explained without their rules; a templated member and a type are owed none", () => {
    const store = seeded();
    expect(store.withoutRules()).toBe(1);
    // The stats a summary prints are what they were: the count is asked on its own.
    expect("withoutRules" in store.stats()).toBe(false);
  });
});

describe("rulesReport", () => {
  it("is every rule of the store, per operation, with its counts by kind and by what the facts said of its effects", () => {
    const report = rulesReport(seeded());
    expect(report.operations.map((operation) => [operation.id, operation.rules.map((r) => r.name)])).toEqual([
      [PLACE, [GUARD.name, DISCOUNT.name]],
      [SETTLE, [EACH.name, PHANTOM.name]],
    ]);
    expect(report.asked).toBe(3);
    expect(report.holding).toBe(2);
    expect(report.withoutRules).toBe(1);
    expect(report.counts).toEqual({
      operations: 2,
      rules: 4,
      byKind: { guard: 1, branch: 2, loop: 1 },
      // The else arm's effects count too.
      effects: { matched: 2, unmatched: 2, unchecked: 2 },
    });
  });

  it("--kind keeps one kind of rule, and drops an operation left with none", () => {
    const report = rulesReport(seeded(), { kind: "guard" });
    expect(report.operations.map((operation) => [operation.id, operation.rules.map((r) => r.name)])).toEqual([[PLACE, [GUARD.name]]]);
    expect(report.counts).toEqual({ operations: 1, rules: 1, byKind: { guard: 1, branch: 0, loop: 0 }, effects: { matched: 1, unmatched: 0, unchecked: 0 } });
    // What the store holds does not depend on the question.
    expect(report.asked).toBe(3);
    expect(report.holding).toBe(2);
    expect(report.withoutRules).toBe(1);
  });

  it("--unmatched keeps the rules one of whose effects, in either arm, the facts could have held and do not", () => {
    const report = rulesReport(seeded(), { unmatched: true });
    expect(report.operations.map((operation) => [operation.id, operation.rules.map((r) => r.name)])).toEqual([
      [PLACE, [DISCOUNT.name]],
      [SETTLE, [PHANTOM.name]],
    ]);
    expect(rulesReport(seeded(), { unmatched: true, kind: "loop" }).operations).toEqual([]);
  });

  it("an empty store holds no rule: none listed, none owed", () => {
    const store = sqliteInsightsStore(loadSqlite().open(":memory:"));
    expect(rulesReport(store)).toEqual({
      operations: [],
      counts: { operations: 0, rules: 0, byKind: { guard: 0, branch: 0, loop: 0 }, effects: { matched: 0, unmatched: 0, unchecked: 0 } },
      asked: 0,
      holding: 0,
      withoutRules: 0,
    });
  });
});
