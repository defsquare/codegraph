import { describe, expect, it } from "vitest";
import {
  JoinDocumentError,
  joinOf,
  parseRefusals,
  parseTwin,
  refusalsOfDomain,
  type JoinFinding,
  type JoinInput,
  type ScenariosDocument,
  type Selection,
  type Target,
} from "../src/index.js";
import { behaviourOf, COMPLETE, json, loweredOf, SHIP } from "./fixture.js";

/**
 * THE JOIN on `fixtures/scenarios` (its README says what each refusal of
 * `refusals.json` pins). A refusals document is joined by code through the
 * twin document; the lowered model, built from `readings.json`, by line.
 */

const document = behaviourOf();
const REFUSALS = parseRefusals(json("refusals.json"));
const TWIN = parseTwin(json("twin.json"));
const byCode: JoinInput = { source: "document", refusals: REFUSALS, twin: TWIN };
const byLine: JoinInput = { source: "lowered", refusals: refusalsOfDomain(loweredOf()) };

function join(selection: Partial<Selection> & { entry: string }, input: JoinInput = byCode): ScenariosDocument {
  const result = joinOf(document, { fail: [], pass: [], ...selection }, input);
  if ("error" in result) throw new Error(`expected a document, got ${JSON.stringify(result.error)}`);
  return result.document;
}

const target = (scenarios: ScenariosDocument, rule: number): Target => scenarios.targets.find((candidate) => candidate.rule === rule)!;
const findings = (scenarios: ScenariosDocument, kind: JoinFinding["finding"]): JoinFinding[] => scenarios.join!.findings.filter((item) => item.finding === kind);
const twinWith = (operations: Record<string, unknown>): JoinInput => ({ source: "document", refusals: REFUSALS, twin: parseTwin({ ...(json("twin.json") as object), operations }) });

describe("join by code: an entry bound to a command", () => {
  const scenarios = join({ entry: "complete_order" });

  it("names the command, its handler, and the twin binding that settled them", () => {
    expect(scenarios.join?.source).toBe("document");
    expect(scenarios.join?.command).toEqual({ name: "CompleteOrder", operation: "Order.complete", settled: { by: "twin", operationId: "complete_order" } });
  });

  it("joins each target to the refusals of its command that carry its code, and says by code", () => {
    expect(target(scenarios, 1).joined).toEqual([{ by: "code", kind: "precondition", name: "signedIn", code: "UNAUTHORIZED", text: "Sign in first (UNAUTHORIZED)" }]);
    expect(target(scenarios, 6).joined).toEqual([
      { by: "code", kind: "invariant", name: "notNegative", code: "AMOUNT_NEGATIVE", statedIn: "Money", text: "An amount cannot be negative (AMOUNT_NEGATIVE)" },
    ]);
  });

  it("leaves every other member of a target as targetsOf writes it", () => {
    const plain = joinOf(document, { entry: "complete_order", fail: [], pass: [] }, byCode);
    const bare = (doc: ScenariosDocument): unknown => ({ ...doc, join: undefined, targets: doc.targets.map(({ joined: _joined, ...rest }) => rest) });
    expect("document" in plain && bare(plain.document)).toEqual(bare(scenarios));
  });

  it("a second entry: ship_order's not-found, stated in Order, joins through the handler the twin names", () => {
    const ship = join({ entry: "ship_order" });
    expect(ship.join?.command).toEqual({ name: "ShipOrder", operation: "ship", settled: { by: "twin", operationId: "ship_order", handler: "ship" } });
    expect(target(ship, 10).joined).toEqual([{ by: "code", kind: "not-found", code: "ORDER_NOT_FOUND", statedIn: "Order", text: "No Order with this id" }]);
  });
});

describe("no-command, three ways and two more", () => {
  const noCommand = (scenarios: ScenariosDocument): JoinFinding => {
    expect(scenarios.join?.command).toBeUndefined();
    expect(scenarios.targets.every((item) => item.joined === undefined)).toBe(true);
    expect(scenarios.join?.findings).toHaveLength(1);
    return scenarios.join!.findings[0]!;
  };

  it("bound to a read", () => {
    const finding = noCommand(join({ entry: "complete_order" }, twinWith({ complete_order: { read: "Order", id: "path.id" } })));
    expect(finding).toMatchObject({ finding: "no-command", case: "view" });
    expect(finding.text).toBe('the twin document binds "complete_order" to a read of Order, not to a command');
  });

  it("unbound", () => {
    const finding = noCommand(join({ entry: "ts:app%2Froutes.ts/routes#26:13" }));
    expect(finding).toMatchObject({ finding: "no-command", case: "unbound" });
    expect(finding.text).toContain("cancelling is not in the model yet");
  });

  it("absent from the twin document", () => {
    const finding = noCommand(join({ entry: "complete_order" }, twinWith({ ship_order: { command: "ShipOrder" } })));
    expect(finding).toMatchObject({ finding: "no-command", case: "no-binding" });
    expect(finding.text).toBe('the twin document has no operation "complete_order", the name the entry declares');
  });

  it("a command the refusals document does not hold, and one two handlers share with no handler named", () => {
    expect(noCommand(join({ entry: "complete_order" }, twinWith({ complete_order: { command: "PlaceOrder" } })))).toMatchObject({ case: "not-in-refusals" });
    expect(noCommand(join({ entry: "ship_order" }, twinWith({ ship_order: { command: "ShipOrder" } })))).toMatchObject({ case: "several-operations", operations: ["ship", "shipExpress"] });
  });
});

describe("no-model-rule", () => {
  const scenarios = join({ entry: "complete_order" });

  it("a rule with no code: a refusals document is joined by code alone", () => {
    expect(target(scenarios, 4).joined).toEqual([]);
    expect(findings(scenarios, "no-model-rule").find((item) => "rule" in item && item.rule === 4)).toEqual({
      finding: "no-model-rule",
      rule: 4,
      at: { file: "app/service.ts", line: 16 },
      case: "no-code",
      elsewhere: [],
      text: "rule 4 (NotFound at app/service.ts:16) carries no code, and a refusals document is joined by code alone",
    });
  });

  it("a code no refusal of the command carries; the command that does is named, and is no join", () => {
    expect(target(scenarios, 8).joined).toEqual([]);
    expect(findings(scenarios, "no-model-rule").find((item) => "rule" in item && item.rule === 8)).toMatchObject({
      case: "code-not-carried",
      elsewhere: [{ operation: "Customer.notify", command: "NotifyCustomer" }],
      text: "rule 8 (MAIL_REJECTED at infra/mailer.ts:8): no refusal of CompleteOrder, handled by Order.complete, carries MAIL_REJECTED; NotifyCustomer (handled by Customer.notify) carries it: another command's, not a join",
    });
  });

  it("follows the selection: a target not asked has no finding of its own", () => {
    const one = join({ entry: "complete_order", fail: ["UNAUTHORIZED"] });
    expect(one.targets.map((item) => item.rule)).toEqual([1]);
    expect(findings(one, "no-model-rule")).toEqual([]);
  });
});

describe("a code two commands share joins within its own command only", () => {
  it("ORDER_NOT_FOUND: ship_order joins ShipOrder's not-found, never CompleteOrder's", () => {
    const ship = join({ entry: "ship_order" });
    expect(target(ship, 10).joined).toHaveLength(1);
    expect(target(ship, 10).joined?.[0]?.text).toBe("No Order with this id");
    expect(ship.join?.command?.name).toBe("ShipOrder");
  });

  it("INPUT_INVALID: CancelOrder carries it too; complete_order's rules join CompleteOrder's refusal alone", () => {
    const scenarios = join({ entry: "complete_order" });
    for (const rule of [2, 5]) expect(target(scenarios, rule).joined?.map((item) => item.name)).toEqual(["noteIsShort"]);
  });

  it("a code only another command carries does not join, whatever the twin says of that command", () => {
    const refusals = parseRefusals({
      kind: "codegraph.refusals/1",
      commands: [
        { command: "CompleteOrder", operation: "Order.complete", refusals: [] },
        { command: "CancelOrder", operation: "Order.cancel", refusals: [{ kind: "precondition", name: "idGiven", code: "INPUT_INVALID" }] },
      ],
    });
    const scenarios = join({ entry: "complete_order" }, { source: "document", refusals, twin: TWIN });
    for (const rule of [2, 5]) {
      expect(target(scenarios, rule).joined).toEqual([]);
      expect(findings(scenarios, "no-model-rule").find((item) => "rule" in item && item.rule === rule)).toMatchObject({ case: "code-not-carried", elsewhere: [{ command: "CancelOrder", operation: "Order.cancel" }] });
    }
  });
});

describe("shared-code, model-only, stored-only: the whole entry's", () => {
  const scenarios = join({ entry: "complete_order" });

  it("shared-code: two raise sites with one code, with their places and messages", () => {
    expect(findings(scenarios, "shared-code")).toEqual([
      {
        finding: "shared-code",
        code: "INPUT_INVALID",
        rules: [
          { rule: 2, at: { file: "app/routes.ts", line: 16 }, message: "An order id is required" },
          { rule: 5, at: { file: "app/service.ts", line: 22 }, message: "The note is too long" },
        ],
        text: "2 raise sites of the entry answer INPUT_INVALID (rules 2, 5): the wire tells them apart by their message alone",
      },
    ]);
  });

  it("model-only: a refusal of the command no rule within reach carries", () => {
    expect(findings(scenarios, "model-only")).toEqual([
      {
        finding: "model-only",
        refusal: { kind: "not-found", code: "ORDER_NOT_FOUND", statedIn: "Order", text: "No Order with this id" },
        text: "CompleteOrder's not-found (ORDER_NOT_FOUND), stated in Order, is carried by no rule within the entry's reach",
      },
    ]);
  });

  it("a refusal only a stored rule carries is not model-only: it is said to be the stored rule's", () => {
    expect(findings(scenarios, "stored-only")).toEqual([
      {
        finding: "stored-only",
        refusal: { kind: "invariant", name: "wholeRecord", code: "CORRUPT_ROW", statedIn: "Order", text: "An order is read whole (CORRUPT_ROW)" },
        rules: [9],
        text: "CompleteOrder's invariant wholeRecord (CORRUPT_ROW), stated in Order, is carried by the stored rule 9 alone, which no request triggers (BH-5)",
      },
    ]);
  });

  it("whatever --fail/--pass selected", () => {
    const one = join({ entry: "complete_order", pass: ["7"] });
    expect(findings(one, "shared-code")).toEqual(findings(scenarios, "shared-code"));
    expect(findings(one, "model-only")).toEqual(findings(scenarios, "model-only"));
    expect(findings(one, "stored-only")).toEqual(findings(scenarios, "stored-only"));
  });

  it("orders the findings: no-model-rule in flow order, then shared-code, model-only and stored-only", () => {
    expect(scenarios.join?.findings.map((item) => `${item.finding}${"rule" in item ? ` ${item.rule}` : ""}`)).toEqual([
      "no-model-rule 4",
      "no-model-rule 8",
      "shared-code",
      "model-only",
      "stored-only",
    ]);
  });
});

describe("one code, several refusals", () => {
  it("rule 7 joins both the precondition and the not-in-state refusal that answer ORDER_ALREADY_COMPLETED", () => {
    expect(target(join({ entry: "complete_order" }), 7).joined).toEqual([
      { by: "code", kind: "not-in-state", code: "ORDER_ALREADY_COMPLETED", statedIn: "Order.state", text: "Order is done, not open" },
      { by: "code", kind: "precondition", name: "notCompleted", code: "ORDER_ALREADY_COMPLETED", text: "The order is already completed (ORDER_ALREADY_COMPLETED)" },
    ]);
  });
});

describe("join by line: the lowered model", () => {
  const scenarios = join({ entry: "complete_order" }, byLine);
  const HANDLER = "app/routes.ts.routes#11";

  it("finds the command through the operation lowered from the entry", () => {
    expect(scenarios.join?.source).toBe("lowered");
    expect(scenarios.join?.command).toEqual({ name: "CompleteOrder", operation: HANDLER, settled: { by: "lowered", entity: COMPLETE } });
  });

  it("joins a rule to the precondition whose throw-site line is its place, and says by line", () => {
    expect(target(scenarios, 1).joined).toEqual([{ by: "line", kind: "precondition", name: "signedIn", at: { file: "app/routes.ts", line: 13 }, text: "Sign in first" }]);
  });

  it("carries a precondition with no line, and it never joins: model-only, saying why", () => {
    const handled = byLine.refusals.commands.find((command) => command.operation === HANDLER)!;
    expect(handled.refusals.find((refusal) => refusal.name === "idGiven")).toEqual({ kind: "precondition", name: "idGiven", text: "An order id is required" });
    expect(scenarios.targets.flatMap((item) => item.joined ?? []).some((refusal) => refusal.name === "idGiven")).toBe(false);
    expect(findings(scenarios, "model-only")).toEqual([
      {
        finding: "model-only",
        refusal: { kind: "precondition", name: "idGiven", text: "An order id is required" },
        text: "CompleteOrder's precondition idGiven is carried by no rule within the entry's reach: the model keeps no line for it",
      },
    ]);
  });

  it("joins another operation's precondition on a rule's line, saying where it is stated: a line is the site's own address", () => {
    expect(target(scenarios, 5).joined).toEqual([
      { by: "line", kind: "precondition", name: "noteIsShort", statedIn: "app/service.ts.complete", at: { file: "app/service.ts", line: 22 }, text: "The note is too long" },
    ]);
    expect(target(scenarios, 7).joined).toEqual([
      { by: "line", kind: "precondition", name: "notCompleted", statedIn: "Order.complete", at: { file: "domain/order.ts", line: 14 }, text: "The order is already completed" },
    ]);
    expect(findings(scenarios, "no-model-rule").map((item) => ("rule" in item ? item.rule : -1))).toEqual([2, 4, 6, 8]);
  });

  it("no-model-rule: no precondition of the whole lowered model keeps the line; nothing else to name", () => {
    expect(findings(scenarios, "no-model-rule").find((item) => "rule" in item && item.rule === 2)).toEqual({
      finding: "no-model-rule",
      rule: 2,
      at: { file: "app/routes.ts", line: 16 },
      case: "no-refusal-on-line",
      elsewhere: [],
      text: "rule 2 (INPUT_INVALID at app/routes.ts:16): no precondition of the lowered model keeps its line",
    });
  });

  it("model-only still reads the handler's preconditions alone", () => {
    expect(findings(scenarios, "model-only").map((item) => ("refusal" in item ? item.refusal.name : undefined))).toEqual(["idGiven"]);
  });

  it("an entry no lowered operation handles a command for has no command", () => {
    expect(join({ entry: "ship_order" }, byLine).join?.findings).toEqual([
      { finding: "no-command", case: "no-handler", text: `no operation of the lowered model that handles a command was lowered from the entry ${SHIP}: its reading names no command, or the lowering read it as a query` },
    ]);
  });
});

describe("malformed documents are refused with what is wrong", () => {
  const faultsOf = (parse: () => unknown): readonly string[] => {
    try {
      parse();
    } catch (error) {
      expect(error).toBeInstanceOf(JoinDocumentError);
      return (error as JoinDocumentError).faults;
    }
    throw new Error("expected the document to be refused");
  };

  it("a refusals document: every fault, each with its path", () => {
    expect(faultsOf(() => parseRefusals([]))).toEqual(["$: expected an object"]);
    expect(faultsOf(() => parseRefusals({ kind: "codegraph.refusals/2", commands: {}, model: "x" }))).toEqual([
      '$.kind: expected "codegraph.refusals/1"',
      "$.model: not a field of the document",
      "$.commands: expected an array of commands",
    ]);
    expect(
      faultsOf(() =>
        parseRefusals({
          kind: "codegraph.refusals/1",
          commands: [
            { command: "CompleteOrder", operation: "Order.complete", refusals: [{ kind: "precondition", code: "" }, { name: "x" }, { kind: "invariant", why: "y" }] },
            { command: "CompleteOrder", operation: "Order.complete", refusals: [] },
            { command: "", refusals: "none" },
          ],
        }),
      ),
    ).toEqual([
      "$.commands[0].refusals[0].code: expected a non-empty text, or no key",
      "$.commands[0].refusals[1].kind: expected the kind of rejection, a non-empty text (precondition, not-in-state, not-found, invariant…)",
      "$.commands[0].refusals[2].why: not a field of a refusal",
      "$.commands[1]: CompleteOrder handled by Order.complete is given twice",
      "$.commands[2].command: expected the command's name, a non-empty text",
      "$.commands[2].operation: expected the name of the operation that handles it, a non-empty text",
      "$.commands[2].refusals: expected an array of refusals",
    ]);
  });

  it("a twin document: no operations, a binding stating two kinds or none, a kind that is no text", () => {
    expect(faultsOf(() => parseTwin({ openapi: "x.yaml" }))).toEqual(["$.operations: expected an object keyed by operation id"]);
    expect(
      faultsOf(() =>
        parseTwin({ operations: { a: { command: "A", read: "B" }, b: { arguments: {} }, c: { command: 3 }, d: { command: "D", operation: "" }, e: "command" } }),
      ),
    ).toEqual([
      '$.operations["a"]: states command and read of command, read, list, created, evaluate, unbound: exactly one is expected',
      '$.operations["b"]: states none of command, read, list, created, evaluate, unbound: exactly one is expected',
      '$.operations["c"].command: expected a non-empty text',
      '$.operations["d"].operation: expected the handler\'s name, a non-empty text, or no key',
      '$.operations["e"]: expected an object',
    ]);
  });

  it("tolerates every key of a twin document it does not read", () => {
    expect([...TWIN.entries()]).toEqual([
      ["complete_order", { kind: "command", command: "CompleteOrder" }],
      ["ship_order", { kind: "command", command: "ShipOrder", operation: "ship" }],
      ["cancel_order", { kind: "unbound", why: "cancelling is not in the model yet" }],
      ["get_order", { kind: "view", view: "read", of: "Order" }],
    ]);
  });
});
