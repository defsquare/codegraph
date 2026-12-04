import { describe, expect, it } from "vitest";
import type { BehaviourDocument } from "@codegraph/behaviour";
import { SCENARIOS_KIND, targetsOf, type ScenariosDocument, type Selection, type TargetsError } from "../src/index.js";
import { behaviourOf, COMPLETE, SERVICE } from "./fixture.js";

/**
 * `targetsOf` on `fixtures/scenarios` (its README draws the flow). The entry
 * `complete_order` reaches eight rules: seven from the request, one
 * (CORRUPT_ROW) only below the repository's read of storage. Its rules are
 * numbered by file and line; the walk meets them in another order.
 */

const document = behaviourOf();

function ok(selection: Partial<Selection> & { entry: string }, source: BehaviourDocument = document): ScenariosDocument {
  const result = targetsOf(source, { fail: [], pass: [], ...selection });
  if ("error" in result) throw new Error(`expected a document, got ${JSON.stringify(result.error)}`);
  return result.document;
}

function refusal(selection: Partial<Selection> & { entry: string }, source: BehaviourDocument = document): TargetsError {
  const result = targetsOf(source, { fail: [], pass: [], ...selection });
  if (!("error" in result)) throw new Error("expected an error");
  return result.error;
}

const codeOf = (rule: number): string => document.rules[rule]!.code ?? document.rules[rule]!.error;

describe("targets: the rules of an entry, on its request path", () => {
  const scenarios = ok({ entry: "complete_order" });
  const target = (code: string, file?: string) => scenarios.targets.find((candidate) => candidate.code === code && (file === undefined || candidate.at.file === file))!;

  it("is a codegraph.scenarios/1 document that names the corpus and the entry", () => {
    expect(scenarios.kind).toBe(SCENARIOS_KIND);
    expect(scenarios.corpus).toEqual(document.corpus);
    expect(scenarios.entry).toEqual({
      id: COMPLETE,
      label: "complete_order",
      verb: "POST",
      route: "/orders/{id}/complete",
      declared: { name: "complete_order", method: "POST", path: "/orders/{id}/complete" },
      at: document.operations[COMPLETE]!.at,
    });
  });

  it("lists the entry's request rules in flow order, not in the order they are numbered", () => {
    expect(scenarios.targets.map((t) => `${t.rule} ${t.code ?? t.error}`)).toEqual([
      "1 UNAUTHORIZED",
      "2 INPUT_INVALID",
      "5 INPUT_INVALID",
      "4 NotFound",
      "7 ORDER_ALREADY_COMPLETED",
      "6 AMOUNT_NEGATIVE",
      "8 MAIL_REJECTED",
    ]);
    const request = document.entries.find((entry) => entry.id === COMPLETE)!.rules.filter((rule) => rule.where === "request").map((rule) => rule.rule);
    expect(scenarios.targets.map((t) => t.rule).sort((a, b) => a - b)).toEqual(request);
  });

  it("asks every request rule both ways when no selector is given", () => {
    for (const t of scenarios.targets) expect(t.asked).toEqual(["fail", "pass"]);
    expect(scenarios.refused).toEqual([]);
  });

  it("holds the rule as the document does: its number, operation, error, code, message and place", () => {
    const rule = document.rules[7]!;
    expect(target("ORDER_ALREADY_COMPLETED")).toMatchObject({ rule: 7, operation: rule.operation, error: rule.error, code: rule.code, message: rule.message, at: rule.at });
    expect(target("MAIL_REJECTED").message).toBe("The order has no address to write to");
  });

  it("gives an entry's own raise an empty path, and its condition as own", () => {
    expect(target("UNAUTHORIZED")).toMatchObject({ path: [], own: { k: "if", source: "context.user === undefined", branch: "then", at: { file: "app/routes.ts", line: 12 } }, outer: [], entered: 0 });
  });

  it("a rule under two constructs: the inner is its own condition, the outer is in outer", () => {
    const t = target("INPUT_INVALID", "app/service.ts");
    expect(t.own).toEqual({ k: "if", source: "input.note.length > 200", branch: "then", at: { file: "app/service.ts", line: 21 } });
    expect(t.outer).toEqual([{ k: "if", source: "input.note !== undefined", branch: "then", at: { file: "app/service.ts", line: 20 } }]);
    expect(t.path).toEqual([{ operation: SERVICE, at: { file: "app/routes.ts", line: 18 } }]);
  });

  it("a call step written under a condition puts it in outer, in the calling operation's file, before the rule's own", () => {
    const completed = target("ORDER_ALREADY_COMPLETED");
    expect(completed.outer).toEqual([{ k: "if", source: "input.force !== true", branch: "then", at: { file: "app/service.ts", line: 29 } }]);
    expect(completed.own).toEqual({ k: "if", source: 'this.state === "done"', branch: "then", at: { file: "domain/order.ts", line: 13 } });
    expect(completed.path.map((step) => step.operation)).toEqual([SERVICE, "ts:domain%2Forder.ts/Order.complete"]);
  });

  it("a site written under nothing has no own condition; the call that reaches it may still have one", () => {
    const missing = scenarios.targets.find((t) => t.error === "NotFound")!;
    expect(missing).not.toHaveProperty("own");
    expect(missing).not.toHaveProperty("code");
    expect(missing.outer).toEqual([{ k: "if", source: "order === undefined", branch: "then", at: { file: "app/service.ts", line: 26 } }]);
    expect(missing.path).toEqual([
      { operation: SERVICE, at: { file: "app/routes.ts", line: 18 } },
      { operation: "ts:app%2Fservice.ts/missing", at: { file: "app/service.ts", line: 27 } },
    ]);
  });

  it("a rule reached below storage AND from the request is a target, with its request path and every way in", () => {
    const amount = target("AMOUNT_NEGATIVE");
    // The walk meets it first under the repository's read (load → hydrate → Money.of): that path is not the target's.
    expect(amount.path).toEqual([
      { operation: SERVICE, at: { file: "app/routes.ts", line: 18 } },
      { operation: "ts:domain%2Fmoney.ts/Money.of", at: { file: "app/service.ts", line: 32 } },
    ]);
    // Two request-side calls (lines 32 and 33); hydrate's call below storage is not one.
    expect(amount.entered).toBe(2);
    expect(target("ORDER_ALREADY_COMPLETED").entered).toBe(1);
  });

  it("marks a target whose path went through a dispatch candidate, and only those", () => {
    const mail = target("MAIL_REJECTED");
    expect(mail.candidate).toBe(true);
    expect(mail.path.at(-1)).toEqual({ operation: "ts:infra%2Fmailer.ts/Mailer.send", at: { file: "app/service.ts", line: 34 }, via: "ts:domain%2Fport.ts/Notifier.send" });
    for (const t of scenarios.targets) expect(t.candidate === true, `rule ${t.rule}`).toBe(t.path.some((step) => step.via !== undefined || step.inferred === true));
  });

  it("without the exclusion, the test double dispatch chose is a target too, and a candidate", () => {
    const all = ok({ entry: "complete_order" }, behaviourOf(undefined, []));
    const fake = all.targets.find((t) => t.code === "FAKE_REFUSAL")!;
    expect(fake.candidate).toBe(true);
    expect(fake.path.at(-1)?.via).toBe("ts:domain%2Fport.ts/Notifier.send");
  });

  it("before: the request rules met earlier in the walk, in flow order", () => {
    expect(scenarios.targets.map((t) => [t.rule, t.before])).toEqual([
      [1, []],
      [2, [1]],
      [5, [1, 2]],
      [4, [1, 2, 5]],
      [7, [1, 2, 5, 4]],
      [6, [1, 2, 5, 4, 7]],
      [8, [1, 2, 5, 4, 7, 6]],
    ]);
  });

  it("counts the stored rules no selector named, and refuses none of them", () => {
    expect(scenarios.stored).toBe(1);
    expect(codeOf(9)).toBe("CORRUPT_ROW");
  });
});

describe("targets: the selection", () => {
  const rules = (scenarios: ScenariosDocument) => scenarios.targets.map((t) => [t.rule, t.asked]);

  it("a code selects every rule of the entry's reach that carries it, in flow order", () => {
    expect(rules(ok({ entry: "complete_order", fail: ["INPUT_INVALID"] }))).toEqual([
      [2, ["fail"]],
      [5, ["fail"]],
    ]);
  });

  it("CODE@file:line selects one site; a number selects one rule", () => {
    expect(rules(ok({ entry: "complete_order", pass: ["INPUT_INVALID@app/service.ts:22"] }))).toEqual([[5, ["pass"]]]);
    expect(rules(ok({ entry: "complete_order", pass: ["7"] }))).toEqual([[7, ["pass"]]]);
  });

  it("a rule named both ways is asked both ways, once, whatever order the selectors came in", () => {
    expect(rules(ok({ entry: "complete_order", pass: ["7", "AMOUNT_NEGATIVE"], fail: ["ORDER_ALREADY_COMPLETED", "1"] }))).toEqual([
      [1, ["fail"]],
      [7, ["fail", "pass"]],
      [6, ["pass"]],
    ]);
  });

  it("before still lists the rules nobody selected", () => {
    expect(ok({ entry: "complete_order", fail: ["7"] }).targets[0]!.before).toEqual([1, 2, 5, 4]);
  });

  it("a stored rule a selector names is refused, not an error; the stored count drops it", () => {
    const scenarios = ok({ entry: "complete_order", fail: ["CORRUPT_ROW"], pass: ["9", "1"] });
    expect(scenarios.refused).toEqual([{ rule: 9, code: "CORRUPT_ROW", at: { file: "infra/mapper.ts", line: 14 }, asked: ["fail", "pass"], reason: "stored" }]);
    expect(rules(scenarios)).toEqual([[1, ["pass"]]]);
    expect(scenarios.stored).toBe(0);
  });

  it("a stored rule nobody named is counted, not listed", () => {
    const scenarios = ok({ entry: "complete_order", fail: ["1"] });
    expect(scenarios.refused).toEqual([]);
    expect(scenarios.stored).toBe(1);
  });

  it.each([["NOPE"], ["0"], ["12"], ["INPUT_INVALID@app/service.ts:99"], ["INPUT_INVALID@app/service.ts"], ["CANCEL_FORBIDDEN"], [""]])(
    "a selector that names no rule within the entry's reach is an error listing its codes: %j",
    (selector) => {
      expect(refusal({ entry: "complete_order", pass: ["1"], fail: [selector] })).toEqual({
        kind: "no-rule",
        selector,
        entry: COMPLETE,
        codes: ["AMOUNT_NEGATIVE", "CORRUPT_ROW", "INPUT_INVALID", "MAIL_REJECTED", "ORDER_ALREADY_COMPLETED", "UNAUTHORIZED"],
      });
    },
  );
});

describe("targets: the entry", () => {
  it("is found by its id, by the name it declares and by its label, exactly", () => {
    expect(ok({ entry: COMPLETE }).entry.id).toBe(COMPLETE);
    expect(ok({ entry: "complete_order" }).entry.id).toBe(COMPLETE);
    const relabelled: BehaviourDocument = {
      ...document,
      entries: document.entries.map((entry) => {
        if (entry.id !== COMPLETE) return entry;
        const { declared: _declared, ...rest } = entry;
        return { ...rest, label: "POST /orders/{id}/complete" };
      }),
    };
    expect(ok({ entry: "POST /orders/{id}/complete" }, relabelled).entry.id).toBe(COMPLETE);
    expect(refusal({ entry: "complete_order" }, relabelled).kind).toBe("no-entry");
    expect(refusal({ entry: "Complete_order" }).kind).toBe("no-entry");
  });

  it("none is an error that lists every entry", () => {
    expect(refusal({ entry: "complete" })).toEqual({
      kind: "no-entry",
      entry: "complete",
      candidates: document.entries.map((entry) => ({ id: entry.id, label: entry.label, ...(entry.declared?.["name"] === undefined ? {} : { name: entry.declared["name"] }) })),
    });
  });

  it("several is an error that lists them", () => {
    expect(refusal({ entry: "cancel_order" })).toEqual({
      kind: "several-entries",
      entry: "cancel_order",
      candidates: [
        { id: "ts:app%2Froutes-v2.ts/routesV2#10:13", label: "cancel_order", name: "cancel_order" },
        { id: "ts:app%2Froutes.ts/routes#26:13", label: "cancel_order", name: "cancel_order" },
      ],
    });
  });

  it("an entry with no rule on its request path has no target", () => {
    const empty: BehaviourDocument = { ...document, entries: document.entries.map((entry) => (entry.id === COMPLETE ? { ...entry, rules: [] } : entry)) };
    expect(ok({ entry: "complete_order" }, { ...empty, operations: { ...empty.operations, [COMPLETE]: { ...empty.operations[COMPLETE]!, steps: [] } } })).toMatchObject({ targets: [], refused: [], stored: 0 });
  });
});
