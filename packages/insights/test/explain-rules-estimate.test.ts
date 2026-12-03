import { describe, expect, it } from "vitest";
import { contextPackFor } from "../src/context.js";
import {
  COMPLETION_TOKENS_PER_BLOCK,
  COMPLETION_TOKENS_PER_RULE,
  EXPLAIN_WALK,
  RULES_PER_UNMEASURED_OPERATION,
  estimateCompletionTokens,
  explainWithRules,
} from "../src/explain-spec.js";
import { planRun, trivialKindOf } from "../src/plan.js";
import { renderPrompts } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import type { WalkRecord } from "../src/schema.js";
import type { WalkSpec } from "../src/spec.js";
import { buildWalk } from "../src/order.js";
import { createSourceReader, mapReader } from "../src/source.js";
import { WALK_OPTIONS, javaWalk } from "./definition-fixture.js";
import { graphOf, method, pkg, prepared, toySpeller, type } from "./fixture.js";

/**
 * M30c (PLAN.md §30.4): WHAT THE RULES COST, BEFORE SPENDING. An operation is
 * expected to answer `cyclomatic − 1` rules where the metrics pass measured it,
 * a flat figure where it did not; the estimate adds a figure per expected
 * rule, the plan says how many operations are asked, how many rules, and how
 * many of those operations hold a record and are asked again. Under
 * `--no-rules` nothing of it exists: the estimate of before.
 */

const { walk, base } = javaWalk();
const rules: WalkSpec = explainWithRules(base.units);
const plan = (spec: WalkSpec, held: ReadonlyMap<string, WalkRecord> = new Map()) => planRun(walk, held, { ...base, spec }, WALK_OPTIONS);
const packOf = (id: string, spec: WalkSpec) => {
  const unit = walk.unitOf.get(id);
  if (unit === undefined) throw new Error(`no unit ${id}`);
  return contextPackFor(unit, { ...base, spec, records: memoryBook([], spec), depth: 1, maxLines: 200, terms: 60 });
};

const ENSURE = "java:com.acme.order/StockGuard.ensure(int)";
const BASKET = "java:com.acme.order/Basket";

/** The asked operations and what each is expected to answer, restated from the facts alone. */
const asked = walk.units.filter((unit) => unit.level === "operation" && trivialKindOf(unit, base.units) === undefined).flatMap((unit) => unit.members);
const cyclomaticOf = (id: string): number | undefined => base.units.operations.get(id)?.fact.metrics?.["cyclomatic"];
const expectedOf = (id: string): number => {
  const cyclomatic = cyclomaticOf(id);
  return cyclomatic === undefined ? RULES_PER_UNMEASURED_OPERATION : Math.max(0, cyclomatic - 1);
};

describe("what an operation is expected to answer", () => {
  it("is its cyclomatic complexity less one where measured, a flat figure where not, and nothing for another level", () => {
    const member = packOf(ENSURE, rules).members[0];
    if (member === undefined) throw new Error("no member");
    expect(member.metrics?.["cyclomatic"]).toBe(3);
    expect(rules.expects?.(member)).toEqual({ rules: 2, measured: true });
    expect(rules.expects?.({ ...member, metrics: { cyclomatic: 1 } })).toEqual({ rules: 0, measured: true });
    expect(rules.expects?.({ ...member, metrics: { sloc: 12 } })).toEqual({ rules: RULES_PER_UNMEASURED_OPERATION, measured: false });
    expect(rules.expects?.({ ...member, metrics: undefined })).toEqual({ rules: RULES_PER_UNMEASURED_OPERATION, measured: false });
    const type = packOf(BASKET, rules).members[0];
    if (type === undefined) throw new Error("no type member");
    expect(rules.expects?.(type)).toBeUndefined();
    expect(EXPLAIN_WALK.expects).toBeUndefined();
  });

  it("is counted on the prompt that asks it, beside its words; a prompt of explain before its rules counts none", () => {
    const [prompt] = renderPrompts(packOf(ENSURE, rules), 12);
    expect(prompt?.asked.rules).toBe(2);
    const [type] = renderPrompts(packOf(BASKET, rules), 12);
    expect(type?.asked.rules).toBe(0);
    const [before] = renderPrompts(packOf(ENSURE, EXPLAIN_WALK), 12);
    expect(before === undefined || "rules" in before.asked).toBe(false);
    expect(before?.asked.words).toBe(prompt?.asked.words);
  });

  it("adds a figure per expected rule to the completion estimate, and nothing when none is counted", () => {
    const words = { words: 3, glossary: 0 };
    expect(estimateCompletionTokens("operation", 1, { ...words, rules: 4 })).toBe(estimateCompletionTokens("operation", 1, words) + 4 * COMPLETION_TOKENS_PER_RULE);
    expect(estimateCompletionTokens("operation", 1, { ...words, rules: 0 })).toBe(estimateCompletionTokens("operation", 1, words));
    expect(estimateCompletionTokens("operation", 1)).toBe(COMPLETION_TOKENS_PER_BLOCK.operation);
  });
});

describe("the plan", () => {
  const before = plan(EXPLAIN_WALK);
  const after = plan(rules);
  const expected = asked.reduce((sum, id) => sum + expectedOf(id), 0);

  it("says how many operations are asked their rules, how many rules, how many measured, and what they cost — inside the totals", () => {
    expect(asked.length).toBeGreaterThan(0);
    expect(expected).toBeGreaterThan(0);
    expect(after.estimates.rules).toEqual({
      operations: asked.length,
      expected,
      measured: asked.filter((id) => cyclomaticOf(id) !== undefined).length,
      completionTokens: expected * COMPLETION_TOKENS_PER_RULE,
      reasked: 0,
    });
    expect(after.estimates.completionTokens - before.estimates.completionTokens).toBe(expected * COMPLETION_TOKENS_PER_RULE);
    expect(after.estimates.byLevel.operation.completionTokens - before.estimates.byLevel.operation.completionTokens).toBe(expected * COMPLETION_TOKENS_PER_RULE);
    expect(after.estimates.byLevel.type).toEqual(before.estimates.byLevel.type);
    expect(after.estimates.promptTokens).toBeGreaterThan(before.estimates.promptTokens);
  });

  it("holds no such figure for explain before its rules: the estimate of before, key for key", () => {
    expect("rules" in before.estimates).toBe(false);
  });

  it("counts, of a store explained before, the operations that hold a record and are asked again; and says nothing once none is to ask", () => {
    const held = (from: ReturnType<typeof plan>): Map<string, WalkRecord> => {
      const records = new Map<string, WalkRecord>();
      for (const step of from.steps) {
        for (const id of step.unit.members) {
          records.set(id, { t: "i", id, level: step.unit.level, kind: "k", origin: step.status === "template" ? "template" : "llm", block: { name: id, description: "Explained." }, fingerprint: step.fingerprint });
        }
      }
      return records;
    };
    const warm = plan(rules, held(before));
    expect(warm.estimates.rules?.operations).toBe(asked.length);
    expect(warm.estimates.rules?.reasked).toBe(asked.length);
    expect(warm.estimates.byStatus.llm).toBe(walk.units.filter((unit) => unit.level === "operation" && trivialKindOf(unit, base.units) === undefined).length);
    // A store explained with its rules owes nothing: no call, so no line.
    const done = plan(rules, held(after));
    expect(done.estimates.calls).toBe(0);
    expect("rules" in done.estimates).toBe(false);
  });

  it("counts only what is sent: an operation cut by the budget is not asked its rules", () => {
    const capped = planRun(walk, new Map(), { ...base, spec: rules }, { ...WALK_OPTIONS, maxCalls: 5 });
    expect(capped.estimates.calls).toBe(5);
    expect(capped.estimates.rules?.operations).toBe(5);
  });
});

describe("a model the metrics pass did not measure", () => {
  it("expects the flat figure of every operation it asks, and the plan says none was measured", () => {
    const graph = graphOf([pkg("java:p"), type("java:p/A", "java:p"), method("java:p/A.decide()", "java:p/A"), method("java:p/A.settle()", "java:p/A")]);
    const { facts, units } = prepared(graph);
    const toy = buildWalk(units, graph);
    const spec = explainWithRules(units);
    const reader = createSourceReader(mapReader(new Map([["T.java", "void decide() {\n  if (x) y();\n}\n"]])));
    const planned = planRun(toy, new Map(), { graph, facts, units, reader, unitOf: toy.unitOf, speller: toySpeller(graph), spec }, WALK_OPTIONS);
    const operations = planned.steps.filter((step) => step.unit.level === "operation" && step.status === "llm").length;
    expect(operations).toBe(2);
    expect(planned.estimates.rules).toEqual({
      operations,
      expected: operations * RULES_PER_UNMEASURED_OPERATION,
      measured: 0,
      completionTokens: operations * RULES_PER_UNMEASURED_OPERATION * COMPLETION_TOKENS_PER_RULE,
      reasked: 0,
    });
  });
});
