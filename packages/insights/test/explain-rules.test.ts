import { describe, expect, it } from "vitest";
import { EXPLAIN_WALK_DEFINITION, WALK_DEFINITION_KIND, WalkDefinitionError, explainWalkIdentity, parseExplainFile, parseWalkDefinition } from "../src/definition.js";
import { RULE_EFFECT_KINDS, RULE_INPUT_ROLES, RULE_KINDS } from "../src/ddd.js";
import { EXPLAIN_WALK, RULES_ASKED, explainWithRules, systemPrompt } from "../src/explain-spec.js";
import { chainOf, fingerprintOf, type FingerprintInputs } from "../src/fingerprint.js";
import { planRun, trivialKindOf } from "../src/plan.js";
import {
  ANSWER_BLOCKS,
  BLOCKS,
  InsightRecord,
  LEVELS,
  RULES_ANSWER_BLOCKS,
  responseJsonSchema,
  strictJsonSchema,
  type JsonSchema,
  type OperationBlock,
  type Rule,
  type WalkRecord,
} from "../src/schema.js";
import type { WalkSpec } from "../src/spec.js";
import { WALK_OPTIONS, javaWalk, moved } from "./definition-fixture.js";

/**
 * M30a (PLAN.md §30.1, §30.2): THE RULES OF AN OPERATION, IN EXPLAIN. A rule is
 * one conditional construct the operation holds itself: a predicate over
 * inputs and the effects it has. Asked by default of every operation that is
 * asked at all; hashed in the fingerprint and left out of the chain, so a
 * store explained before re-asks its asked operations and nothing above them.
 * `EXPLAIN_WALK` is the question as it was (`--no-rules`): not a byte of it moves.
 */

const RULE: Rule = {
  name: "Loyal customers get a discount",
  kind: "branch",
  when: "the customer has more than ten orders",
  inputs: [{ name: "customer.orders", role: "argumentField" }, { name: "threshold", role: "parameter" }],
  effects: [{ kind: "write", target: "total", value: "total * 0.9", matched: true }, { kind: "call", target: "audit.record", value: null, matched: null }],
  otherwise: [],
  token: "orders",
  at: { file: "src/Order.java", line: 12 },
};

const BEFORE: OperationBlock = {
  name: "Total an order",
  description: "Sums the lines.",
  safe: true,
  idempotent: true,
  handles: null,
  emits: [],
  preconditions: [],
  usesSpi: [],
  words: [],
  confidence: 0.5,
};

const record = (block: OperationBlock): unknown => ({ t: "i", id: "java:p/A.f()", level: "operation", kind: "method", origin: "llm", prompt: "3", block, fingerprint: "0".repeat(64) });

describe("a rule in the record", () => {
  it("round-trips, between what the operation uses and its terms", () => {
    const block: OperationBlock = { ...BEFORE, rules: [RULE] };
    const decoded = InsightRecord.parse(record(block));
    expect(decoded.block).toEqual(block);
    expect(Object.keys(decoded.block)).toEqual(["name", "description", "safe", "idempotent", "handles", "emits", "preconditions", "usesSpi", "rules", "words", "confidence"]);
    expect(Object.keys((decoded.block as OperationBlock).rules?.[0] ?? {})).toEqual(["name", "kind", "when", "inputs", "effects", "otherwise", "token", "at"]);
  });

  it("is absent from a record explained before, which keeps its bytes: absent is not asked, empty is asked and none found", () => {
    const before = InsightRecord.parse(record(BEFORE));
    expect(JSON.stringify(before)).toBe(JSON.stringify(record(BEFORE)));
    expect("rules" in before.block).toBe(false);
    expect((InsightRecord.parse(record({ ...BEFORE, rules: [] })).block as OperationBlock).rules).toEqual([]);
  });

  it("speaks three closed vocabularies", () => {
    expect([...RULE_KINDS]).toEqual(["guard", "branch", "loop"]);
    expect([...RULE_INPUT_ROLES]).toEqual(["parameter", "receiverField", "argumentField", "local", "result", "constant"]);
    expect([...RULE_EFFECT_KINDS]).toEqual(["write", "raise", "return", "call", "emit"]);
    for (const bad of [{ ...RULE, kind: "computation" }, { ...RULE, inputs: [{ name: "x", role: "global" }] }, { ...RULE, effects: [{ kind: "log", target: "x", value: null }] }]) {
      expect(BLOCKS.operation.safeParse({ ...BEFORE, rules: [bad] }).success).toBe(false);
    }
  });

  it("splits prompt 2's `field` role in two, and keeps it on a record of before (PLAN.md §31.3)", () => {
    const field = { ...RULE, inputs: [{ name: "orders", role: "field" }] };
    expect(BLOCKS.operation.safeParse({ ...BEFORE, rules: [field] }).success).toBe(false);
    const v2 = {
      name: "Total", description: "Sums.", safe: true, idempotent: true, owner: "entity", handlesCommand: null, emits: [], preconditions: [],
      postconditions: [], invariantsEnforced: [], usesSpi: [], rules: [field], domainTerms: [], confidence: 0.5,
    };
    const { prompt: _prompt, ...before } = record(BEFORE) as Record<string, unknown>;
    const decoded = InsightRecord.parse({ ...before, block: v2 });
    expect(JSON.stringify(decoded)).toBe(JSON.stringify({ ...before, block: v2 }));
  });
});

describe("the answer", () => {
  it("requires the rules by default, on the wire, strictly", () => {
    expect(RULES_ANSWER_BLOCKS.operation.safeParse({ ...BEFORE }).success).toBe(false);
    expect(RULES_ANSWER_BLOCKS.operation.safeParse({ ...BEFORE, rules: [] }).success).toBe(true);
    expect(RULES_ANSWER_BLOCKS.operation.safeParse({ ...BEFORE, rules: [RULE] }).success).toBe(true);
    const schema = strictJsonSchema(RULES_ANSWER_BLOCKS.operation);
    expect(schema["required"]).toContain("rules");
    const rule = (schema["properties"] as Record<string, { items: JsonSchema }>)["rules"]?.items ?? {};
    expect(rule["additionalProperties"]).toBe(false);
    expect(rule["required"]).toEqual(["name", "kind", "when", "inputs", "effects", "otherwise", "token", "at"]);
    const effect = (rule["properties"] as Record<string, { items: JsonSchema }>)["effects"]?.items ?? {};
    expect(effect["required"]).toEqual(["kind", "target", "value"]);
  });

  it("is the one of before on every other level, and under --no-rules on every level", () => {
    for (const level of LEVELS) if (level !== "operation") expect(RULES_ANSWER_BLOCKS[level]).toBe(ANSWER_BLOCKS[level]);
    const before = responseJsonSchema("operation");
    expect(Object.keys(before["properties"] as object)).not.toContain("rules");
    expect(before["required"]).not.toContain("rules");
  });
});

describe("the fingerprint input a chain leaves out", () => {
  const inputs: FingerprintInputs = {
    level: "operation",
    members: ["java:p/A.f()"],
    model: "m",
    sources: ["int f() { return 1; }"],
    comments: [],
    signatures: ["f()"],
    factsDigest: "d",
    dependencyFingerprints: [],
    missingDependencies: [],
    depth: 1,
    words: [],
  };

  it("moves the fingerprint and never the chain", () => {
    expect(fingerprintOf({ ...inputs, asks: { rules: "1" } })).not.toBe(fingerprintOf(inputs));
    expect(fingerprintOf({ ...inputs, asks: { rules: "1" } })).not.toBe(fingerprintOf({ ...inputs, asks: { rules: "2" } }));
    const { words: _words, ...chained } = inputs;
    // The chain takes no `asks`: a spec's own input that a dependent must see is `walk`.
    expect(chainOf(chained)).toBe(chainOf({ ...chained }));
    expect(Object.keys(chained)).not.toContain("asks");
  });
});

describe("explain with its rules", () => {
  const { walk, base } = javaWalk();
  const rules: WalkSpec = explainWithRules(base.units);
  const plan = (spec: WalkSpec) => planRun(walk, new Map(), { ...base, spec }, WALK_OPTIONS);
  const before = plan(EXPLAIN_WALK);
  const after = plan(rules);
  const asked = new Set(walk.units.filter((unit) => unit.level === "operation" && trivialKindOf(unit, base.units) === undefined).map((unit) => unit.id));

  it("adds a Rules section to the operation's system message and to no other", () => {
    for (const shape of ["block", "scc"] as const) {
      const operation = rules.system("operation", shape);
      expect(operation.startsWith(systemPrompt("operation", shape))).toBe(true);
      expect(operation.slice(systemPrompt("operation", shape).length)).toMatch(/^\n## Rules\n/u);
      for (const kind of RULE_KINDS) expect(operation).toContain(`\`${kind}\``);
      for (const level of LEVELS) if (level !== "operation") expect(rules.system(level, shape)).toBe(systemPrompt(level, shape));
    }
    expect(rules.answer).toBe(RULES_ANSWER_BLOCKS);
  });

  it("moves the fingerprint of every asked operation, and nothing else: no chain, no templated member, no type, no module", () => {
    expect(asked.size).toBeGreaterThan(0);
    expect(walk.units.some((unit) => trivialKindOf(unit, base.units) !== undefined)).toBe(true);
    expect(moved(before, after)).toEqual(asked);
    expect(moved(before, after, "chain")).toEqual(new Set());
    expect(RULES_ASKED).toEqual({ rules: "2" });
  });

  it("re-asks, of a store explained before, its asked operations and nothing above them", () => {
    const held = new Map<string, WalkRecord>();
    for (const step of before.steps) {
      for (const id of step.unit.members) {
        held.set(id, { t: "i", id, level: step.unit.level, kind: "k", origin: step.status === "template" ? "template" : "llm", block: { name: id, description: "Explained before." }, fingerprint: step.fingerprint });
      }
    }
    // The store as it was: under the question of before, nothing is owed.
    const same = planRun(walk, held, { ...base, spec: EXPLAIN_WALK }, WALK_OPTIONS);
    expect(same.estimates.calls).toBe(0);
    const warm = planRun(walk, held, { ...base, spec: rules }, WALK_OPTIONS);
    expect(new Set(warm.steps.filter((step) => step.status === "llm").map((step) => step.unit.id))).toEqual(asked);
    expect(warm.steps.filter((step) => step.unit.level !== "operation" && step.status !== "reuse").map((step) => step.unit.id)).toEqual([]);
  });

  it("templates a trivial member as before: no rules key, it was not asked", () => {
    expect(rules.template).toBe(EXPLAIN_WALK.template);
  });
});

describe("the rules turned off: `answer.rules: false` in a file handed to explain", () => {
  const K = { kind: WALK_DEFINITION_KIND } as const;
  const issuesOf = (parse: () => unknown): readonly { readonly path: string; readonly message: string }[] => {
    try {
      parse();
    } catch (error) {
      expect(error).toBeInstanceOf(WalkDefinitionError);
      return (error as WalkDefinitionError).issues;
    }
    throw new Error("accepted");
  };

  it("is read by explain: off when false, asked when absent or true; the printable definition does not spell it", () => {
    expect(parseExplainFile(K).rules).toBe(true);
    expect(parseExplainFile({ ...K, answer: { rules: true } }).rules).toBe(true);
    expect(parseExplainFile({ ...K, answer: { rules: false } }).rules).toBe(false);
    expect(parseExplainFile(EXPLAIN_WALK_DEFINITION).rules).toBe(true);
    expect(JSON.stringify(EXPLAIN_WALK_DEFINITION)).not.toContain("rules");
    expect(issuesOf(() => parseExplainFile({ ...K, answer: { rules: "no" } })).map((issue) => issue.path)).toEqual(["answer.rules"]);
  });

  it("is refused in a walk of one's own, which declares the fields it asks", () => {
    const issues = issuesOf(() => parseWalkDefinition({ ...K, name: "mine", answer: { rules: false } }));
    expect(issues.map((issue) => issue.path)).toEqual(["answer.rules"]);
    expect(issues[0]?.message).toContain("codegraph explain --walk");
  });

  it("is what the header says of such a run: another digest than a plain explain's, and than any other customization's", () => {
    expect(explainWalkIdentity({})).toBeUndefined();
    const off = explainWalkIdentity({ rules: false });
    expect(off).toMatchObject({ name: "explain", version: "3" });
    const digests = [off, explainWalkIdentity({ directories: false }), explainWalkIdentity({ directories: false, rules: false }), explainWalkIdentity({ instructions: "Be brief." })].map((identity) => identity?.digest);
    expect(new Set(digests).size).toBe(4);
  });
});
