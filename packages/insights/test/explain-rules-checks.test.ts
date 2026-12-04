import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildGraph, loadModels } from "@codegraph/analyzer";
import { readModelFileSync } from "@codegraph/core";
import { CHECKS_METADATA } from "../src/checks.js";
import { contextPackFor, type MemberPack } from "../src/context.js";
import { EXPLAIN_WALK, explainWithRules } from "../src/explain-spec.js";
import { buildWalk } from "../src/order.js";
import { planRun } from "../src/plan.js";
import { renderPrompts, shownBy } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { RULES_METADATA } from "../src/rules.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import { BLOCKS, RULES_ANSWER_BLOCKS, strictJsonSchema, type JsonSchema, type OperationBlock, type Rule, type RuleEffect, type WalkRecord } from "../src/schema.js";
import { createSourceReader } from "../src/source.js";
import { RUN_OPTIONS, WALK_OPTIONS, javaWalk, schemaCompleter } from "./definition-fixture.js";
import { prepared, toySpeller } from "./fixture.js";

/**
 * M30b (PLAN.md §30.3): WHAT IS KEPT OF A RULE. The line it cites must be one
 * its own member's source showed and must hold its token, or the rule is
 * dropped and counted; each effect is marked against the member's facts
 * (`matched`: true, false, or null when no fact could say), never dropped;
 * and where the model writes `under`, the rules that sit on a construct's line
 * are counted. A check proves the line and the name, never the meaning.
 */

const { walk, base } = javaWalk();
const spec = explainWithRules(base.units);
const env = { ...base, spec, records: memoryBook([], spec), depth: 1, maxLines: 200, terms: 60 };

const ENSURE = "java:com.acme.order/StockGuard.ensure(int)";
const CHECK = "java:com.acme.order/StockGuard.check(int)";
const ADD = "java:com.acme.order/Basket.add(com.acme.order.Basket.Line)";
const GUARD_FILE = "com/acme/order/StockGuard.java";
const BASKET_FILE = "com/acme/order/Basket.java";

const BLOCK = {
  name: "An operation",
  description: "What it does.",
  safe: false,
  idempotent: null,
  handles: null,
  emits: [],
  preconditions: [],
  usesSpi: [],
  words: [],
  confidence: 0.5,
};

type Answered = Omit<RuleEffect, "matched">;
const rule = (file: string, line: number, token: string, effects: readonly Answered[] = [], otherwise: readonly Answered[] = []) => ({
  name: `A rule at ${line}`,
  kind: "branch",
  when: "a condition holds",
  inputs: [{ name: token, role: "parameter" }],
  effects,
  otherwise,
  token,
  at: { file, line },
});

function packOf(id: string) {
  const unit = walk.unitOf.get(id);
  if (unit === undefined) throw new Error(`no unit ${id}`);
  const pack = contextPackFor(unit, env);
  const prompt = renderPrompts(pack, 12)[0];
  if (prompt === undefined) throw new Error(`no prompt for ${id}`);
  const member = pack.members.find((m) => m.id === id);
  if (member === undefined) throw new Error(`no member ${id}`);
  return { pack, member, shown: shownBy(pack, prompt) };
}

function keep(id: string, rules: readonly unknown[], patch: (member: MemberPack) => MemberPack = (member) => member) {
  const { member, shown } = packOf(id);
  const kept = spec.keep({ ...BLOCK, rules }, patch(member), shown);
  return { rules: (kept.block as unknown as OperationBlock).rules ?? [], metadata: kept.metadata ?? {} };
}

const marks = (effects: readonly RuleEffect[]): (boolean | null)[] => effects.map((effect) => effect.matched);

describe("the line: a rule cites a line of its own member's source that holds its token", () => {
  it("keeps the rule whose line was shown and holds the token; drops an unshown line, another file, a token the line does not hold, an empty token", () => {
    const good = rule(GUARD_FILE, 12, "quantity");
    const { rules, metadata } = keep(ENSURE, [
      good,
      rule(GUARD_FILE, 22, "quantity"),
      rule(BASKET_FILE, 12, "quantity"),
      rule(GUARD_FILE, 12, "basket"),
      rule(GUARD_FILE, 12, "  "),
      rule(GUARD_FILE, 1200, "quantity"),
    ]);
    expect(rules.map((r) => r.name)).toEqual([good.name]);
    expect(metadata[CHECKS_METADATA.dropped]).toBe("5");
    expect(metadata[CHECKS_METADATA.nulled]).toBe("0");
    expect(metadata[CHECKS_METADATA.field("rules")]).toBe("anchor");
    expect(metadata[CHECKS_METADATA.lost("rules")]).toBe("5");
  });

  it("drops a rule on a line of ANOTHER member the same prompt showed: the check reads the member's slice, not the prompt's", () => {
    const ensure = packOf(ENSURE);
    const check = packOf(CHECK);
    expect(check.member.source?.shown).toEqual([[22, 23]]);
    // A cycle's prompt shows every member's source: both slices were shown.
    const shown = { ...ensure.shown, slices: [...ensure.shown.slices, ...check.shown.slices] };
    const kept = spec.keep({ ...BLOCK, rules: [rule(GUARD_FILE, 22, "quantity"), rule(GUARD_FILE, 12, "quantity")] }, ensure.member, shown);
    expect(((kept.block as unknown as OperationBlock).rules ?? []).map((r) => r.at.line)).toEqual([12]);
    expect(kept.metadata?.[CHECKS_METADATA.lost("rules")]).toBe("1");
  });

  it("drops every rule of a member the prompt did not show in full, and of one whose source is missing", () => {
    const { member, shown } = packOf(ENSURE);
    const rules = [rule(GUARD_FILE, 12, "quantity")];
    const unseen = spec.keep({ ...BLOCK, rules }, undefined, shown);
    expect((unseen.block as unknown as OperationBlock).rules).toEqual([]);
    expect(unseen.metadata?.[CHECKS_METADATA.dropped]).toBe("1");
    const missing = spec.keep({ ...BLOCK, rules }, { ...member, source: { ...member.source!, missing: true, text: "", shown: [] } }, shown);
    expect((missing.block as unknown as OperationBlock).rules).toEqual([]);
  });

  it("counts nothing lost on an answer with no rule, and says the field was checked", () => {
    const { rules, metadata } = keep(ENSURE, []);
    expect(rules).toEqual([]);
    expect(metadata).toEqual({ [CHECKS_METADATA.dropped]: "0", [CHECKS_METADATA.field("rules")]: "anchor", [CHECKS_METADATA.lost("rules")]: "0", [CHECKS_METADATA.nulled]: "0" });
  });

  it("keeps the rest of the block as explain keeps it: confidence brought into range, the words restated", () => {
    const { member, shown } = packOf(ENSURE);
    const kept = spec.keep({ ...BLOCK, confidence: 7, rules: [] }, member, shown);
    expect(kept.block["confidence"]).toBe(1);
    expect(Object.keys(kept.block)).toEqual(Object.keys({ ...BLOCK, rules: [] }));
  });
});

describe("the facts: `matched` restated on every effect, never asked, nothing dropped", () => {
  it("a write: true on a field the operation writes, false on a field it only reads or names as its own, null on a name no fact knows", () => {
    const { rules, metadata } = keep(ADD, [
      rule(BASKET_FILE, 15, "total", [
        { kind: "write", target: "total", value: "total + line.amount()" },
        { kind: "write", target: "this.total", value: "0" },
        { kind: "write", target: "lines", value: "null" },
        { kind: "write", target: "this.count", value: "1" },
        { kind: "write", target: "sum", value: "0" },
        { kind: "write", target: "totals[i]", value: "0" },
      ]),
    ]);
    expect(metadata[CHECKS_METADATA.dropped]).toBe("0");
    expect(marks(rules[0]?.effects ?? [])).toEqual([true, true, false, false, null, null]);
    expect(Object.keys(rules[0]?.effects[0] ?? {})).toEqual(["kind", "target", "value", "matched"]);
  });

  it("a call: true on a callee it invokes, by name or by the type it constructs; null when a call into a stub names no member; false otherwise", () => {
    const add = keep(ADD, [
      rule(BASKET_FILE, 14, "lines", [
        { kind: "call", target: "line.amount()", value: null },
        { kind: "call", target: "lines.add", value: null },
      ]),
    ]);
    // `lines.add` goes to a stub (java.util.List): the model holds the call, not the member's name.
    expect(marks(add.rules[0]?.effects ?? [])).toEqual([true, null]);
    const ensure = keep(ENSURE, [
      rule(GUARD_FILE, 12, "quantity", [
        { kind: "call", target: "check(quantity)", value: null },
        { kind: "call", target: "new EmptyBasketException(\"negative quantity\")", value: null },
        { kind: "call", target: "audit.record", value: null },
      ]),
    ]);
    expect(marks(ensure.rules[0]?.effects ?? [])).toEqual([true, true, false]);
  });

  it("a raise: true on a type it throws, false on another; a return and an emit are null; the else arm is marked the same way", () => {
    const { rules } = keep(ENSURE, [
      rule(
        GUARD_FILE,
        12,
        "quantity",
        [
          { kind: "raise", target: "EmptyBasketException", value: "\"negative quantity\"" },
          { kind: "raise", target: "new IllegalStateException(\"x\")", value: null },
          { kind: "return", target: "result", value: "0" },
          { kind: "emit", target: "OrderRejected", value: null },
        ],
        [{ kind: "raise", target: "com.acme.order.EmptyBasketException", value: null }, { kind: "write", target: "quantity", value: "0" }],
      ),
    ]);
    expect(marks(rules[0]?.effects ?? [])).toEqual([true, false, null, null]);
    expect(marks(rules[0]?.otherwise ?? [])).toEqual([true, null]);
  });

  it("says false only where the language writes such a site: a profile without `throws`, or no known language, leaves an unmatched raise null", () => {
    const raise = [rule(GUARD_FILE, 12, "quantity", [{ kind: "raise", target: "Oops", value: null }, { kind: "call", target: "nowhere()", value: null }, { kind: "write", target: "this.x", value: "1" }])];
    expect(marks(keep(ENSURE, raise).rules[0]?.effects ?? [])).toEqual([false, false, false]);
    // JavaScript's profile licenses invocation and access, not throws.
    expect(marks(keep(ENSURE, raise, (member) => ({ ...member, lang: "js" })).rules[0]?.effects ?? [])).toEqual([null, false, false]);
    expect(marks(keep(ENSURE, raise, (member) => ({ ...member, lang: undefined })).rules[0]?.effects ?? [])).toEqual([null, null, null]);
  });

  it("is the record's, not the answer's: the model is not asked for it", () => {
    const effect = (schema: JsonSchema): JsonSchema => {
      const rules = (schema["properties"] as Record<string, { items: JsonSchema }>)["rules"]?.items ?? {};
      return (rules["properties"] as Record<string, { items: JsonSchema }>)["effects"]?.items ?? {};
    };
    expect(effect(strictJsonSchema(RULES_ANSWER_BLOCKS.operation))["required"]).toEqual(["kind", "target", "value"]);
    expect(effect(strictJsonSchema(BLOCKS.operation))["required"]).toEqual(["kind", "target", "value", "matched"]);
    const stored: Rule = { ...rule(GUARD_FILE, 12, "quantity"), kind: "guard", inputs: [], otherwise: [], effects: [{ kind: "raise", target: "E", value: null, matched: true }] };
    expect(BLOCKS.operation.safeParse({ ...BLOCK, rules: [stored] }).success).toBe(true);
    expect(BLOCKS.operation.safeParse({ ...BLOCK, rules: [{ ...stored, effects: [{ kind: "raise", target: "E", value: null }] }] }).success).toBe(false);
  });
});

describe("the count: rules that sit on a construct some site is written under (MM-9)", () => {
  it("says nothing where the model writes no `under` (Java)", () => {
    const { member } = packOf(ENSURE);
    expect(member.constructs).toEqual([]);
    const { metadata } = keep(ENSURE, [rule(GUARD_FILE, 12, "quantity")]);
    expect(Object.keys(metadata).filter((key) => key.startsWith("rules."))).toEqual([]);
  });

  it("counts the constructs and the kept rules on one of their lines; a construct that spans lines matches any of them", () => {
    const constructs = [
      { file: GUARD_FILE, span: [12, 12] as [number, number] },
      { file: GUARD_FILE, span: [15, 17] as [number, number] },
    ];
    const { rules, metadata } = keep(ENSURE, [rule(GUARD_FILE, 12, "quantity"), rule(GUARD_FILE, 16, "quantity"), rule(GUARD_FILE, 13, "negative"), rule(GUARD_FILE, 99, "x")], (member) => ({ ...member, constructs }));
    expect(rules.map((r) => r.at.line)).toEqual([12, 16, 13]);
    expect(metadata[RULES_METADATA.constructs]).toBe("2");
    expect(metadata[RULES_METADATA.under]).toBe("2");
  });

  it("reads the constructs from the model: the conditions and loops the sites of fixtures/typescript's `settle` are under, never a try or a catch", () => {
    const root = fileURLToPath(new URL("../../../fixtures/typescript", import.meta.url));
    const graph = buildGraph(loadModels(readModelFileSync(join(root, "expected/model.jsonl")), { sources: ["fixtures/typescript"] }).union);
    const { facts, units } = prepared(graph);
    const ts = buildWalk(units, graph);
    const reader = createSourceReader((relative) => {
      try {
        return readFileSync(join(root, "src", relative), "utf8");
      } catch {
        return undefined;
      }
    });
    const rules = explainWithRules(units);
    const tsEnv = { graph, facts, units, reader, unitOf: ts.unitOf, speller: toySpeller(graph), spec: rules, records: memoryBook([], rules), depth: 1, maxLines: 200, terms: 60 };
    const constructsOf = (name: string) => {
      const unit = ts.units.find((u) => u.level === "operation" && u.members.some((id) => id.endsWith(name)));
      if (unit === undefined) throw new Error(`no operation ${name}`);
      const pack = contextPackFor(unit, tsEnv);
      return { member: pack.members[0], constructs: pack.members[0]?.constructs ?? [] };
    };
    const settle = constructsOf("routes.ts/settle");
    expect(settle.member?.source?.missing).toBe(false);
    // routes.ts: `for (const order of orders)` 31, `if (order.reference === "")` 32, `else if (mode === "strict")` 34, `case 1:` 36, `default:` 38.
    expect(settle.constructs.map((c) => c.span[0])).toEqual([31, 32, 34, 36, 38]);
    expect(new Set(settle.constructs.map((c) => c.file)).size).toBe(1);
    // The early exit of line 29 holds no site: the model says nothing of it, and a rule there is kept, uncounted.
    const file = settle.constructs[0]?.file ?? "";
    const kept = rules.keep({ ...BLOCK, rules: [rule(file, 29, "orders"), rule(file, 32, "order"), rule(file, 31, "orders")] }, settle.member, { level: "operation", slices: [], ids: new Set() });
    expect(((kept.block as unknown as OperationBlock).rules ?? []).map((r) => r.at.line)).toEqual([29, 32, 31]);
    expect(kept.metadata?.[RULES_METADATA.constructs]).toBe("5");
    expect(kept.metadata?.[RULES_METADATA.under]).toBe("2");
    // A site under a try and a catch only: no conditional construct.
    const total = ts.units.filter((u) => u.level === "operation").map((u) => contextPackFor(u, tsEnv).members[0]);
    expect(total.some((m) => (m?.constructs ?? []).length === 0)).toBe(true);
  });
});

describe("a run: what the store holds of a fabricating model", () => {
  /** One true rule on the first shown line and one on a line never shown, for every operation asked. */
  function fabricating(): Completer & { readonly asked: Set<string> } {
    const inner = schemaCompleter(walk);
    const asked = new Set<string>();
    const complete = (async (request: CompletionRequest) => {
      const completion = await inner(request);
      if (request.schemaName !== "codegraph_operation") return completion;
      const source = /^Source \((.+):(\d+)-(\d+)\):\n````\w*\n([^\n]*)\n/mu.exec(request.user);
      if (source === null) return completion;
      const [, file = "", first = "0", last = "0", line = ""] = source;
      const token = /[A-Za-z_]\w*/u.exec(line.replace(/^\s*\d+ \| /u, ""))?.[0] ?? "";
      asked.add(/^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? "");
      const effects: Answered[] = [{ kind: "return", target: "result", value: null }];
      return { ...completion, json: { ...(completion.json as object), rules: [{ ...rule(file, Number(first), token, effects) }, { ...rule(file, Number(last) + 1000, token, effects) }] } };
    }) as Completer & { asked: Set<string> };
    complete.asked = asked;
    return complete;
  }

  it("keeps the true rule and drops the fabricated one on every asked operation; a templated member and every other level carry no rule and no check", { timeout: 60_000 }, async () => {
    const plan = planRun(walk, new Map(), { ...base, spec }, WALK_OPTIONS);
    const completer = fabricating();
    const result = await executeRun(plan, { ...base, spec }, new Map(), completer, RUN_OPTIONS, { concurrency: 1 });
    expect(result.failures).toEqual([]);
    const records = result.records as unknown as WalkRecord[];
    const checked = records.filter((record) => completer.asked.has(record.id));
    expect(checked.length).toBeGreaterThan(10);
    for (const record of checked) {
      const rules = (record.block as unknown as OperationBlock).rules ?? [];
      expect(rules, record.id).toHaveLength(1);
      expect(rules[0]?.effects).toEqual([{ kind: "return", target: "result", value: null, matched: null }]);
      expect(record.metadata?.[CHECKS_METADATA.lost("rules")], record.id).toBe("1");
    }
    const others = records.filter((record) => record.level !== "operation" || record.origin === "template");
    expect(others.length).toBeGreaterThan(0);
    for (const record of others) {
      expect("rules" in record.block, record.id).toBe(false);
      // No rule, no rule check; a type's references are checked on their own (M31b), so its metadata may count those.
      expect(Object.keys(record.metadata ?? {}).filter((key) => key.includes("rules")), record.id).toEqual([]);
      if (record.origin === "template") expect(record.metadata, record.id).toBeUndefined();
    }
  });

  it("explain before its rules keeps as it kept: no metadata, no rules key", () => {
    const { member, shown } = packOf(ENSURE);
    const kept = EXPLAIN_WALK.keep({ ...BLOCK }, member, shown);
    expect(kept.metadata).toBeUndefined();
    expect("rules" in kept.block).toBe(false);
  });
});
