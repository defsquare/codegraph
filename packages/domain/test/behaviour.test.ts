import { describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import type { ElementDecl, DomainModel, OperationDecl, Reading } from "../src/index.js";
import { agreementViolations, closureViolations, lexicalViolations, realizationViolations } from "../src/properties.js";
import { edge, field, graphOf, javaStubs, lowered, method, moduleReading, named, operationReading, param, pkg, primitive, type, typeReading, readingsOf } from "./toy.js";
import { formatSummary, lower, print } from "../src/index.js";

/**
 * PLAN.md §31.7, the rows that are behaviour (M31f), each on a hand-built graph written to produce it:
 * owners by the five rules, operations, `safe`, preconditions and `raising`, events, commands and queries
 * (from the answers, and from entry points), invariants, state machines, and every finding of the step.
 */

function elements(model: DomainModel): ElementDecl[] {
  return model.contexts.flatMap((context) => context.modules.flatMap((module) => module.elements));
}
function element(model: DomainModel, name: string): ElementDecl {
  const found = elements(model).find((item) => item.name === name);
  if (found === undefined) throw new Error(`no element ${name}`);
  return found;
}
function operation(model: DomainModel, owner: string, name: string): OperationDecl {
  const found = element(model, owner).operations.find((item) => item.name === name);
  if (found === undefined) throw new Error(`no operation ${owner}.${name}`);
  return found;
}
const codes = (node: { findings: readonly { code: string }[] }): string[] => node.findings.map((finding) => finding.code);

// ---------------------------------------------------------------------------
// A Java bank: behaviour written in types (owner rule 1).
// ---------------------------------------------------------------------------
const M = "java:com.acme.bank";
const A = `${M}/Account`;
const S = `${M}/Status`;
const O = `${M}/Overdrawn`;
const OPENED = `${M}/Opened`;
const WC = `${M}/WithdrawCmd`;
const T = `${M}/Teller`;
const G = `${M}/Gauge`;
const W = `${A}.withdraw(long)`;
const D = `${A}.deposit(long)`;
const CLOSE = `${A}.close()`;
const PEEK = `${A}.peek()`;
const GET = `${A}.balanceOf()`;
const MOVE = `${T}.move(com.acme.bank.Account)`;
const SCALE = `${G}.scale(long)`;
const F = "Account.java";

const bank = {
  entities: [
    pkg("java:java.lang", "java.lang", { stub: true }),
    type("java:java.lang/String", "String", "java:java.lang", { stub: true }),
    pkg(M, "com.acme.bank"),
    type(A, "Account", M, { file: F, line: 1 }),
    field(`${A}.id`, "id", A, { typeExpr: named("java:java.lang/String"), file: F, line: 2 }),
    field(`${A}.balance`, "balance", A, { typeExpr: primitive("long"), file: F, line: 3 }),
    field(`${A}.status`, "status", A, { typeExpr: named(S), file: F, line: 4 }),
    method(W, "withdraw", A, { params: [`${W}#amount`], file: F, line: 10, endLine: 14 }),
    param(`${W}#amount`, "amount", W, primitive("long")),
    method(D, "deposit", A, { params: [`${D}#amount`], file: F, line: 15, endLine: 17 }),
    param(`${D}#amount`, "amount", D, primitive("long")),
    method(CLOSE, "close", A, { file: F, line: 18, endLine: 20 }),
    method(PEEK, "peek", A, { typeExpr: primitive("long"), file: F, line: 21, endLine: 23 }),
    method(GET, "balanceOf", A, { typeExpr: primitive("long"), file: F, line: 24, endLine: 25 }),
    type(S, "Status", M, { kind: "enum", file: "Status.java" }),
    field(`${S}.OPEN`, "OPEN", S, { typeExpr: named(S), receiver: false, file: "Status.java", line: 2 }),
    field(`${S}.CLOSED`, "CLOSED", S, { typeExpr: named(S), receiver: false, file: "Status.java", line: 3 }),
    type(O, "Overdrawn", M, { file: "Overdrawn.java" }),
    type(OPENED, "Opened", M, { file: "Opened.java" }),
    type(WC, "WithdrawCmd", M, { file: "WithdrawCmd.java" }),
    type(T, "Teller", M, { file: "Teller.java" }),
    method(MOVE, "move", T, { params: [`${MOVE}#a`], file: "Teller.java", line: 5, endLine: 7 }),
    param(`${MOVE}#a`, "a", MOVE, named(A)),
    type(G, "Gauge", M, { file: "Gauge.java" }),
    field(`${G}.level`, "level", G, { typeExpr: primitive("long"), file: "Gauge.java", line: 2 }),
    method(SCALE, "scale", G, { params: [`${SCALE}#f`], typeExpr: named(G), file: "Gauge.java", line: 4 }),
    param(`${SCALE}#f`, "f", SCALE, primitive("long")),
  ],
  edges: [
    edge("access", W, `${A}.balance`, { isRead: true, isWrite: true, receiver: "self", anchor: { file: F, span: [13, 13] } }),
    edge("throws", W, O, { anchor: { file: F, span: [12, 12] } }),
    edge("access", D, `${A}.balance`, { isRead: true, isWrite: true, receiver: "self", anchor: { file: F, span: [16, 16] } }),
    edge("access", CLOSE, `${A}.status`, { isRead: false, isWrite: true, receiver: "self", anchor: { file: F, span: [19, 19] } }),
    edge("access", MOVE, `${A}.balance`, { isRead: true, isWrite: true, receiver: "other", anchor: { file: "Teller.java", span: [6, 6] } }),
  ],
};

const guard = (line: number, raises: string) => ({
  name: "insufficient",
  kind: "guard" as const,
  when: "the amount exceeds the balance",
  inputs: [{ name: "amount", role: "parameter" as const }, { name: "balance", role: "receiverField" as const }],
  effects: [
    { kind: "raise" as const, target: raises, value: null, matched: true },
    { kind: "emit" as const, target: raises, value: null, matched: null },
  ],
  otherwise: [],
  token: "amount",
  at: { file: F, line },
});

const BANK: Readonly<Record<string, Reading>> = {
  [M]: moduleReading({ description: "Accounts." }),
  [A]: typeReading("entity", {
    identity: "id",
    invariants: [{ name: "positiveBalance", predicate: "the balance is never below zero", enforcement: "rejection", over: ["balance"], enforcedBy: [W] }],
    stateMachine: {
      field: "status",
      states: ["OPEN", "CLOSED", "FROZEN"],
      transitions: [
        { from: "OPEN", to: "CLOSED", operation: CLOSE },
        { from: "CLOSED", to: "OPEN", operation: PEEK },
      ],
    },
  }),
  [W]: operationReading({
    name: "Withdraw",
    safe: false,
    handles: { command: WC, name: "Withdraw" },
    preconditions: [{ name: "enoughFunds", predicate: "the balance covers the amount", violationReason: "insufficient funds", at: 11 }],
    emits: [{ event: O, name: "Overdrawn", kind: "error", at: 12 }],
    rules: [guard(11, "Overdrawn")],
  }),
  [D]: operationReading({
    name: "Deposit",
    safe: false,
    preconditions: [{ name: "positiveAmount", predicate: "the amount is above zero", violationReason: "nothing to deposit", at: null }],
  }),
  [CLOSE]: operationReading({
    name: "Close",
    safe: true,
    rules: [
      {
        name: "closing",
        kind: "branch",
        when: "always",
        inputs: [],
        effects: [{ kind: "write", target: "status", value: "CLOSED", matched: true }],
        otherwise: [],
        token: "status",
        at: { file: F, line: 19 },
      },
    ],
  }),
  [PEEK]: operationReading({ name: "Peek", safe: false }),
  [GET]: operationReading({ name: "balanceOf", origin: "template", confidence: 1 }),
  [O]: typeReading("event", { eventKind: "error" }),
  [OPENED]: typeReading("event", { eventKind: "internal" }),
  [WC]: typeReading("command"),
  [T]: typeReading("domainService"),
  [MOVE]: operationReading({ name: "Move funds", safe: false }),
  [G]: typeReading("valueType"),
  [SCALE]: operationReading({ name: "Scale", safe: true, idempotent: true }),
};

describe("behaviour written in types (owner rule 1)", () => {
  const { model, text } = lowered(bank, BANK);

  it("puts each operation in the element of the type it is written in, its basis declared", () => {
    expect(element(model, "Account").operations.map((op) => [op.name, op.ownerRule, op.evidence.basis])).toEqual([
      ["close", 1, "declared"],
      ["deposit", 1, "declared"],
      ["peek", 1, "declared"],
      ["withdraw", 1, "declared"],
    ]);
    expect(model.summary.owners).toEqual({ "rule 1": 6, "rule 2": 0, "rule 3": 0, "rule 4": 0 });
  });

  it("writes a handled command as `\"Label\" on Command`, and an internal one by its name and types", () => {
    expect(text).toContain('"Withdraw" on WithdrawCmd :: "does something" {');
    expect(text).toContain('peek() : long :: "does something" {');
    // `scale` is a terminal of the grammar (a constraint): quoted.
    expect(text).toContain('@"scale"(f : long) : Gauge :: "does something" {');
  });

  it("keeps templated accessors out, and counts them", () => {
    expect(text).not.toContain("balanceOf");
    expect(model.summary.notLowered["operation: templated accessor"]).toBe(1);
  });

  it("joins a precondition to the guard rule and the throw site, which gives `raising`", () => {
    const withdraw = operation(model, "Account", "withdraw");
    expect(withdraw.preconditions.map((item) => [item.name, item.raising?.name, item.evidence])).toEqual([
      ["enoughFunds", "Overdrawn", { anchor: { file: F, span: [12, 12] }, basis: "claimed" }],
    ]);
    expect(text).toContain('precondition enoughFunds { opaque "the balance covers the amount" } rejects "insufficient funds" raising Overdrawn');
  });

  it("writes `unanchored-precondition` on a precondition with no line, and no `raising`", () => {
    const deposit = operation(model, "Account", "deposit");
    expect(deposit.preconditions.map((item) => [codes(item), item.raising])).toEqual([[["unanchored-precondition"], undefined]]);
  });

  it("writes `emits` for an emitted event that names an event type, anchored on its throw site", () => {
    expect(operation(model, "Account", "withdraw").emits.map((item) => [item.target.name, item.evidence.anchor])).toEqual([
      ["Overdrawn", { file: F, span: [12, 12] }],
    ]);
    expect(text).toMatch(/emits Overdrawn\n\s+\/\/ source: Account\.java:12-12 claimed\n/u);
  });

  it("keeps the condition of an event emitted only under one in a comment: `emits` has no guard", () => {
    expect(operation(model, "Account", "withdraw").emits[0]?.condition).toBe("the amount exceeds the balance");
    expect(text).toMatch(/emits Overdrawn\n\s+\/\/ source: Account\.java:12-12 claimed\n\s+\/\/ when: the amount exceeds the balance\n/u);
  });

  it("writes `unraised-event` on an event type no operation emits", () => {
    expect(codes(element(model, "Opened"))).toEqual(["unraised-event"]);
    expect(codes(element(model, "Overdrawn"))).toEqual([]);
  });

  it("writes `safe-disagrees` both ways: safe answered on a write, unsafe on nothing written and no call out", () => {
    expect(codes(operation(model, "Account", "close"))).toEqual(["safe-disagrees"]);
    expect(codes(operation(model, "Account", "peek"))).toEqual(["safe-disagrees"]);
    expect(codes(operation(model, "Account", "withdraw"))).toEqual([]);
  });

  it("writes `misplaced-behaviour` on a service operation that writes an entity's fields", () => {
    expect(codes(operation(model, "Teller", "move"))).toEqual(["misplaced-behaviour"]);
  });

  it("writes invariants, anchored on the guard rules of the operations that enforce them, and `unguarded-write`", () => {
    const [invariant] = element(model, "Account").invariants;
    expect(invariant?.evidence).toEqual({ anchor: { file: F, span: [11, 11] }, basis: "claimed" });
    expect(invariant?.findings.map((finding) => finding.text)).toEqual([
      "Account.deposit writes balance and is not among the operations that enforce it",
      "Teller.move writes balance and is not among the operations that enforce it",
    ]);
    expect(text).toContain('positiveBalance { opaque "the balance is never below zero" enforcement rejection }');
  });

  it("writes a state machine: `unknown-state` for a state no constant of the enum, `unevidenced-transition` where no rule writes the field", () => {
    const [machine] = element(model, "Account").stateMachines;
    expect(codes(machine!)).toEqual(["unknown-state"]);
    expect(machine?.transitions.map((transition) => [transition.from, transition.to, codes(transition)])).toEqual([
      ["OPEN", "CLOSED", []],
      ["CLOSED", "OPEN", ["unevidenced-transition"]],
    ]);
    expect(text).toContain("OPEN --> CLOSED on close");
  });

  it("holds the properties, property 4 included", () => {
    const graph = graphOf(bank);
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
    expect(agreementViolations(model, lowerDataOp(graph), graph)).toEqual([]);
  });
});

describe("implied-event: an event no type declares, named by an operation's answer", () => {
  const implied: Readonly<Record<string, Reading>> = {
    ...BANK,
    // A name beside a null reference, on the line of a throw site the model holds…
    [W]: operationReading({ name: "Withdraw", safe: false, emits: [{ event: null, name: "WithdrawalRefused", kind: "error", at: 12 }] }),
    // …and one with no line at all (the answer gave none, or the check nulled it); a second operation names it too.
    [D]: operationReading({ name: "Deposit", safe: false, emits: [{ event: null, name: "DepositRefused", kind: "error", at: null }] }),
    [CLOSE]: operationReading({ name: "Close", safe: false, emits: [{ event: null, name: "DepositRefused", kind: "error", at: null }] }),
  };
  const { model, text } = lowered(bank, implied);

  it("evidenced by the throw site on its line: the finding says where", () => {
    const event = element(model, "WithdrawalRefused");
    expect(event.kind).toBe("error event");
    expect(event.evidence).toEqual({ anchor: { file: F, span: [12, 12] }, basis: "claimed" });
    expect(event.findings).toEqual([
      { code: "implied-event", text: "implied by the answer of Account.withdraw: no type declares this event; the throw site at Account.java:12 evidences it" },
    ]);
    expect(text).toContain("// FINDING: implied-event: implied by the answer of Account.withdraw: no type declares this event; the throw site at Account.java:12 evidences it");
  });

  it("with no line: the finding says no line of the code evidences it, once for the element two operations emit", () => {
    const event = element(model, "DepositRefused");
    expect(event.findings).toEqual([
      {
        code: "implied-event",
        text: "implied by the answer of Account.close: no type declares this event, and no line of the code evidences it (the answer gave none, or the check nulled it)",
      },
    ]);
    expect(elements(model).filter((item) => item.name === "DepositRefused")).toHaveLength(1);
    expect(operation(model, "Account", "close").emits.map((item) => item.target.name)).toEqual(["DepositRefused"]);
    expect(operation(model, "Account", "deposit").emits.map((item) => item.target.name)).toEqual(["DepositRefused"]);
  });

  it("is counted in the summary, and the properties still hold", () => {
    expect(model.summary.findings["implied-event"]).toBe(2);
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
  });
});

describe("a reading whose references were nulled prints nothing that depends on them", () => {
  const nulled: Readonly<Record<string, Reading>> = {
    ...BANK,
    [A]: typeReading("entity", { identity: "id", invariants: [], stateMachine: null }),
    [W]: operationReading({
      name: "Withdraw",
      safe: false,
      handles: { command: null, name: "Withdraw" },
      emits: [{ event: null, name: "Overdrawn", kind: "internal", at: null }],
    }),
  };
  const { model, text } = lowered(bank, nulled);

  it("no `\"Label\" on`, no `emits`, no invariant, no state machine", () => {
    expect(text).not.toContain(" on WithdrawCmd");
    expect(text).toContain("withdraw(amount : long)");
    expect(operation(model, "Account", "withdraw").emits).toEqual([]);
    expect(text).not.toContain("invariants {");
    expect(text).not.toContain("states {");
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// A TypeScript module: behaviour written in no type (owner rules 2 to 5), and entry points.
// ---------------------------------------------------------------------------
const MOD = "ts:src%2Fbank.ts";
const UTIL = "ts:src%2Futil.ts";
const ACC = `${MOD}/Account`;
const CREDIT = `${MOD}/credit`;
const OPEN = `${MOD}/open`;
const AUDIT = `${MOD}/audit`;
const ORPHAN = `${MOD}/orphan`;
const NOOP = `${UTIL}/noop`;
const TF = "src/bank.ts";

const functions = {
  lang: "ts",
  schemaVersion: "1.5.0",
  entities: [
    pkg(MOD, "src/bank.ts", { kind: "module" }),
    pkg(UTIL, "src/util.ts", { kind: "module" }),
    type(ACC, "Account", MOD, { file: TF, line: 1 }),
    field(`${ACC}.balance`, "balance", ACC, { kind: "property", typeExpr: primitive("number"), file: TF, line: 2 }),
    method(CREDIT, "credit", MOD, { kind: "function", params: [`${CREDIT}#acc`, `${CREDIT}#n`], typeExpr: primitive("void"), receiver: false, file: TF, line: 5, endLine: 7 }),
    param(`${CREDIT}#acc`, "acc", CREDIT, named(ACC)),
    param(`${CREDIT}#n`, "n", CREDIT, primitive("number")),
    method(OPEN, "open", MOD, { kind: "function", params: [`${OPEN}#acc`], typeExpr: named(ACC), receiver: false, file: TF, line: 8 }),
    param(`${OPEN}#acc`, "acc", OPEN, named(ACC)),
    method(AUDIT, "audit", MOD, { kind: "function", params: [`${AUDIT}#x`], typeExpr: primitive("void"), receiver: false, file: TF, line: 9 }),
    param(`${AUDIT}#x`, "x", AUDIT, primitive("number")),
    method(ORPHAN, "orphan", MOD, { kind: "function", receiver: false, file: TF, line: 10 }),
    method(NOOP, "noop", UTIL, { kind: "function", receiver: false, file: "src/util.ts", line: 1 }),
  ],
  edges: [edge("access", CREDIT, `${ACC}.balance`, { isRead: true, isWrite: true, receiver: "other", anchor: { file: TF, span: [6, 6] } })],
};

const FUNCTIONS: Readonly<Record<string, Reading>> = {
  [MOD]: moduleReading({ serviceKind: "applicationService" }),
  [UTIL]: moduleReading({ serviceKind: null }),
  [ACC]: typeReading("entity"),
  [CREDIT]: operationReading({ name: "Credit", safe: false, handles: { command: null, name: "CreditAccount" } }),
  [OPEN]: operationReading({ name: "Open", safe: true, handles: { command: null, name: "OpenAccount" } }),
  [AUDIT]: operationReading({ name: "Audit", safe: true, handles: { command: null, name: "AuditBank" } }),
  [NOOP]: operationReading({ name: "Nothing", safe: true }),
};

const BOUNDARIES = parseBoundaries({
  kind: "codegraph.boundaries/1",
  lang: "ts",
  inbound: { operations: { audit: "inbound command", credit: "inbound request", open: "inbound request", orphan: "inbound command" } },
});

describe("behaviour written in no type (owner rules 2 to 5)", () => {
  const { model, text } = lowered(functions, FUNCTIONS);

  it("rule 2: the one entity whose fields it writes through a parameter, printed derived", () => {
    expect(operation(model, "Account", "credit")).toMatchObject({ ownerRule: 2, evidence: { basis: "derived" } });
  });

  it("rule 3: the one entity that is both its first parameter's type and its return's, printed derived", () => {
    expect(operation(model, "Account", "open")).toMatchObject({ ownerRule: 3, evidence: { basis: "derived" } });
  });

  it("rule 4: the service its module forms, named after the module", () => {
    const service = element(model, "src/bank.ts");
    expect(service.kind).toBe("application service");
    // `orphan` has no reading: it is not lowered at all.
    expect(service.operations.map((op) => [op.name, op.ownerRule, op.evidence.basis])).toEqual([["audit", 4, "claimed"]]);
    expect(model.summary.notLowered["operation: no reading"]).toBe(1);
    expect(text).toContain('application service @"src/bank.ts" :: "a module" {');
  });

  it("rule 5: no owner: not lowered, counted, and `unowned-operation` on its module", () => {
    const util = model.contexts[0]!.modules.find((module) => module.name === "src/util.ts")!;
    expect(codes(util)).toEqual(["unowned-operation"]);
    expect(model.summary.notLowered["operation: no owner"]).toBe(1);
    expect(model.summary.owners).toEqual({ "rule 1": 0, "rule 2": 1, "rule 3": 1, "rule 4": 1 });
  });

  it("writes no command without a boundaries value: only the types and the answers speak", () => {
    expect(text).not.toContain("command ");
    expect(model.summary.notLowered["handles: a command no type declares, and no entry point implies"]).toBe(3);
  });
});

describe("commands and queries from entry points", () => {
  const graph = graphOf(functions);
  const model = lower(graph, readingsOf(FUNCTIONS), { boundaries: BOUNDARIES });
  const text = print(model);

  it("an inbound command with no command type: a command named by `handles`, its fields the entry's parameters, `implied-command`", () => {
    const command = element(model, "AuditBank");
    expect(command.kind).toBe("command");
    expect(command.fields?.map((item) => item.name)).toEqual(["x"]);
    expect(codes(command)).toEqual(["no-identity", "implied-command"]);
    expect(command.entities).toEqual([AUDIT]);
    expect(text).toContain('"Audit" on AuditBank');
  });

  it("an inbound request is a command when its reach writes, a query when it does not", () => {
    expect(element(model, "CreditAccount").kind).toBe("command");
    expect(codes(element(model, "CreditAccount"))).toEqual(["no-identity", "implied-command"]);
    expect(element(model, "OpenAccount").kind).toBe("query");
    // A query has a code of its own: `implied-command` stays for commands.
    expect(codes(element(model, "OpenAccount"))).toEqual(["implied-query"]);
    expect(text).toContain('"Credit" on CreditAccount');
    expect(model.summary.notLowered["query: reads-from and returns not stated"]).toBe(1);
  });

  it("an entry point with no reading of its own is counted and gives no command", () => {
    expect(model.summary.notLowered["entry point: no reading of its own"]).toBe(1);
    expect(elements(model).map((item) => item.name)).not.toContain("orphan");
  });

  it("holds the properties", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
    expect(agreementViolations(model, lowerDataOp(graph), graph)).toEqual([]);
  });
});

describe("a name that says nothing is no name (`none`, `n/a`…): read as no handles, no event", () => {
  const sayNothing: Readonly<Record<string, Reading>> = {
    ...FUNCTIONS,
    // The answer filled the name where `handles` itself should have been null.
    [OPEN]: operationReading({ name: "Open", safe: true, handles: { command: null, name: " None " } }),
    [CREDIT]: operationReading({ name: "Credit", safe: false, handles: { command: null, name: "N/A" } }),
  };
  const model = lower(graphOf(functions), readingsOf(sayNothing), { boundaries: BOUNDARIES });
  const text = print(model);

  it("takes no element name from it: the entry point's element is named after its operation, as when the reading names none", () => {
    const names = elements(model).map((item) => item.name.trim().toLowerCase());
    for (const word of ["none", "n/a"]) expect(names).not.toContain(word);
    expect(text).not.toMatch(/@"\s*none\s*"|N\/A/iu);
    expect(element(model, "open")).toMatchObject({ kind: "query", evidence: { basis: "derived" } });
    expect(element(model, "credit")).toMatchObject({ kind: "command", evidence: { basis: "derived" } });
    expect(model.summary.notLowered["handles: a command no type declares, and no entry point implies"]).toBeUndefined();
    // The entry point that names a real command still implies it.
    expect(element(model, "AuditBank").kind).toBe("command");
  });

  it("an emitted event whose name says nothing implies no error event, and is counted", () => {
    const nothing: Readonly<Record<string, Reading>> = {
      ...BANK,
      [W]: operationReading({ name: "Withdraw", safe: false, emits: [{ event: null, name: "unknown", kind: "error", at: 12 }] }),
      [D]: operationReading({
        name: "Deposit",
        safe: false,
        emits: [
          { event: null, name: "  ", kind: "error", at: null },
          { event: null, name: "Nothing", kind: "internal", at: null },
        ],
      }),
    };
    const { model: emitted, text: printed } = lowered(bank, nothing);
    expect(elements(emitted).map((item) => item.name.toLowerCase())).not.toContain("unknown");
    expect(operation(emitted, "Account", "withdraw").emits).toEqual([]);
    expect(operation(emitted, "Account", "deposit").emits).toEqual([]);
    expect(emitted.summary.notLowered["emits: no event, and a name that says nothing"]).toBe(3);
    expect(emitted.summary.findings["implied-event"]).toBeUndefined();
    expect(lexicalViolations(printed)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Entry points whose reading names no command or query: named after their operation (the owner's ruling, M31j).
// ---------------------------------------------------------------------------
const WEB = "java:com.acme.web";
const OWN = `${WEB}/Owner`;
const OC = `${WEB}/OwnerController`;
const PC = `${WEB}/PetController`;
const OC_CREATE = `${OC}.processCreationForm(com.acme.web.Owner)`;
const PC_CREATE = `${PC}.processCreationForm(com.acme.web.Owner)`;
const SHOW = `${OC}.showOwner(long)`;
const SEARCH = `${OC}.search(java.lang.String)`;
const PC_LIST = `${PC}.listOwners()`;
const FIND_S = `${OC}.find(java.lang.String)`;
const FIND_L = `${OC}.find(long)`;
const WF = "Web.java";

const web = {
  entities: [
    ...javaStubs(),
    pkg(WEB, "com.acme.web"),
    type(OWN, "Owner", WEB, { file: "Owner.java" }),
    field(`${OWN}.name`, "name", OWN, { typeExpr: named("java:java.lang/String"), file: "Owner.java", line: 2 }),
    type(OC, "OwnerController", WEB, { file: WF, line: 1 }),
    type(PC, "PetController", WEB, { file: "Pet.java", line: 1 }),
    method(OC_CREATE, "processCreationForm", OC, { params: [`${OC_CREATE}#owner`], file: WF, line: 3, endLine: 5 }),
    param(`${OC_CREATE}#owner`, "owner", OC_CREATE, named(OWN)),
    method(PC_CREATE, "processCreationForm", PC, { params: [`${PC_CREATE}#owner`], file: "Pet.java", line: 3, endLine: 5 }),
    param(`${PC_CREATE}#owner`, "owner", PC_CREATE, named(OWN)),
    method(SHOW, "showOwner", OC, { params: [`${SHOW}#id`], file: WF, line: 6 }),
    param(`${SHOW}#id`, "id", SHOW, primitive("long")),
    method(SEARCH, "search", OC, { params: [`${SEARCH}#q`], file: WF, line: 7 }),
    param(`${SEARCH}#q`, "q", SEARCH, named("java:java.lang/String")),
    method(PC_LIST, "listOwners", PC, { file: "Pet.java", line: 6 }),
    method(FIND_S, "find", OC, { params: [`${FIND_S}#q`], file: WF, line: 8 }),
    param(`${FIND_S}#q`, "q", FIND_S, named("java:java.lang/String")),
    method(FIND_L, "find", OC, { params: [`${FIND_L}#id`], file: WF, line: 9 }),
    param(`${FIND_L}#id`, "id", FIND_L, primitive("long")),
  ],
  edges: [
    edge("access", OC_CREATE, `${OWN}.name`, { isRead: false, isWrite: true, receiver: "other", anchor: { file: WF, span: [4, 4] } }),
    edge("access", PC_CREATE, `${OWN}.name`, { isRead: false, isWrite: true, receiver: "other", anchor: { file: "Pet.java", span: [4, 4] } }),
  ],
};

const WEB_READINGS: Readonly<Record<string, Reading>> = {
  [WEB]: moduleReading(),
  [OWN]: typeReading("entity"),
  [OC]: typeReading("applicationService"),
  [PC]: typeReading("applicationService"),
  [OC_CREATE]: operationReading({ name: "Create owner", safe: false }),
  [PC_CREATE]: operationReading({ name: "Create pet", safe: false, handles: { command: null, name: "n/a" } }),
  [SHOW]: operationReading({ name: "Show owner" }),
  // The reading names a query; another entry's code name is that name.
  [SEARCH]: operationReading({ name: "Search owners", handles: { command: null, name: "listOwners" } }),
  [PC_LIST]: operationReading({ name: "List owners" }),
  [FIND_S]: operationReading({ name: "Find by name" }),
  [FIND_L]: operationReading({ name: "Find by id" }),
};

const WEB_BOUNDARIES = parseBoundaries({
  kind: "codegraph.boundaries/1",
  lang: "java",
  inbound: {
    operations: {
      processCreationForm: "inbound request",
      showOwner: "inbound request",
      search: "inbound request",
      listOwners: "inbound request",
      find: "inbound request",
    },
  },
});

describe("an entry point whose reading names no command or query: an element named after its operation", () => {
  const graph = graphOf(web);
  const model = lower(graph, readingsOf(WEB_READINGS), { boundaries: WEB_BOUNDARIES });
  const text = print(model);

  it("implies a query named by the operation's own code name, derived, its fields the entry's parameters, declared", () => {
    const query = element(model, "showOwner");
    expect(query).toMatchObject({ kind: "query", evidence: { basis: "derived" } });
    expect(query.entities).toEqual([SHOW]);
    expect(query.fields?.map((item) => [item.name, item.evidence.basis])).toEqual([["id", "declared"]]);
    expect(codes(query)).toEqual(["implied-query"]);
    expect(query.findings[0]?.text).toContain("its reading names none: the name is the operation's own");
    expect(text).toContain('query @"showOwner" {');
  });

  it("two of one code name are both qualified by their owning type (DM-3), each a command where its reach writes", () => {
    for (const [name, entry] of [["OwnerController.processCreationForm", OC_CREATE], ["PetController.processCreationForm", PC_CREATE]] as const) {
      const command = element(model, name);
      expect(command).toMatchObject({ kind: "command", evidence: { basis: "derived" }, entities: [entry] });
      expect(codes(command)).toEqual(["no-identity", "implied-command"]);
    }
    expect(elements(model).map((item) => item.name)).not.toContain("processCreationForm");
    // The operation handles it in the full form, its label the reading's own name.
    expect(text).toContain('"Create owner" on @"OwnerController.processCreationForm"');
    expect(text).toContain('"Create pet" on @"PetController.processCreationForm"');
  });

  it("where the owner's form has no `on`, the comment that keeps `handles` says the link is derived, not claimed", () => {
    const signature = print(lower(graph, readingsOf({ ...WEB_READINGS, [PC]: typeReading("infrastructureService") }), { boundaries: WEB_BOUNDARIES }));
    expect(signature).toContain("// handles PetController.processCreationForm, derived: a signature operation has no command-triggered form");
  });

  it("a code name another element holds is qualified; the element named by a reading keeps its name and its basis", () => {
    expect(element(model, "listOwners")).toMatchObject({ kind: "query", evidence: { basis: "claimed" }, entities: [SEARCH] });
    expect(element(model, "PetController.listOwners")).toMatchObject({ kind: "query", evidence: { basis: "derived" }, entities: [PC_LIST] });
  });

  it("a name qualification does not resolve (two overloads of one type) is counted as a name taken, both", () => {
    expect(elements(model).filter((item) => item.name.endsWith("find"))).toEqual([]);
    expect(model.summary.notLowered["implied element: its name is taken"]).toBe(2);
  });

  it("the summary tells the two apart: named by the reading, named after the operation", () => {
    expect(model.summary.implied).toMatchObject({ commands: 2, queries: 3, afterOperation: { commands: 2, queries: 2 } });
    expect(formatSummary(model.summary).join("\n")).toContain("implied: 2 commands (0 named by the reading, 2 after their operation), 3 queries (1 named by the reading, 2 after their operation)");
    expect(Object.keys(model.summary.notLowered).filter((reason) => reason.startsWith("entry point"))).toEqual([]);
  });

  it("does not depend on the order the model lists its entities", () => {
    const reversed = { ...web, entities: [...web.entities].reverse(), edges: [...web.edges].reverse() };
    expect(print(lower(graphOf(reversed), readingsOf(WEB_READINGS), { boundaries: WEB_BOUNDARIES }))).toBe(text);
  });

  it("holds the properties", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
  });
});

describe("an Optional<T>: domain.ebnf has no optional TYPE, only the field constraint `optional`", () => {
  // `fieldType` is a primitive, a collection or a type name (domain.ebnf, Fields); `optional` is a `constraint` of a
  // `fieldDecl` alone. So a field prints `T optional`, and a return or a parameter, which hold a bare `fieldType`, stay
  // opaque: printing `T` there would drop the absence the code states.
  const P = "java:com.acme.repo";
  const R = `${P}/Owners`;
  const OWNER = `${P}/Owner`;
  const FIND = `${R}.findById(long)`;
  const OPT = "java:java.util/Optional";
  const repo = {
    entities: [
      pkg(P, "com.acme.repo"),
      ...javaStubs(),
      type(OWNER, "Owner", P, { file: "Owner.java" }),
      field(`${OWNER}.id`, "id", OWNER, { typeExpr: primitive("long"), file: "Owner.java", line: 2 }),
      field(`${OWNER}.nick`, "nick", OWNER, { typeExpr: named(OPT, [named("java:java.lang/String")]), file: "Owner.java", line: 3 }),
      type(R, "Owners", P, { file: "Owners.java", kind: "interface" }),
      method(FIND, "findById", R, { typeExpr: named(OPT, [named(OWNER)]), params: [`${FIND}#id`], file: "Owners.java", line: 4 }),
      param(`${FIND}#id`, "id", FIND, named(OPT, [primitive("long")])),
    ],
  };
  const { text } = lowered(repo, {
    [OWNER]: typeReading("entity", { identity: "id" }),
    [R]: typeReading("repository", { repositoryFor: OWNER }),
    [FIND]: operationReading({ name: "findById", safe: true }),
  });

  it("a field: `T optional`", () => {
    expect(text).toContain("nick : string optional");
  });

  it("a return and a parameter: opaque, as the code writes them", () => {
    expect(text).toContain('findById(id : opaque "java.util.Optional<long>") : opaque "java.util.Optional<com.acme.repo.Owner>"');
  });
});

// ---------------------------------------------------------------------------
// Page entries (BD-14; the owner's reading of 2026-12-06): a handler that answers a person with a page is no query,
// and a command only where its own type or module holds the write.
// ---------------------------------------------------------------------------
const SPRING = "java:org.springframework";
const CONTROLLER = `${SPRING}/Controller`;
const RESPONSE_BODY = `${SPRING}/ResponseBody`;
const SVC = `${WEB}/OwnerService`;
const SVC_RENAME = `${SVC}.rename(com.acme.web.Owner)`;
const OC_RENAME = `${OC}.processRenameForm(com.acme.web.Owner)`;

const pagesWeb = {
  entities: [
    ...web.entities,
    pkg(SPRING, "org.springframework", { stub: true }),
    type(CONTROLLER, "Controller", SPRING, { stub: true, kind: "annotation" }),
    type(RESPONSE_BODY, "ResponseBody", SPRING, { stub: true, kind: "annotation" }),
    type(SVC, "OwnerService", WEB, { file: "Svc.java", line: 1 }),
    method(SVC_RENAME, "rename", SVC, { params: [`${SVC_RENAME}#owner`], file: "Svc.java", line: 3, endLine: 5 }),
    param(`${SVC_RENAME}#owner`, "owner", SVC_RENAME, named(OWN)),
    method(OC_RENAME, "processRenameForm", OC, { params: [`${OC_RENAME}#owner`], file: WF, line: 12, endLine: 14 }),
    param(`${OC_RENAME}#owner`, "owner", OC_RENAME, named(OWN)),
  ],
  edges: [
    ...web.edges,
    edge("annotationUse", OC, CONTROLLER, { anchor: { file: WF, span: [1, 1] } }),
    edge("annotationUse", PC, CONTROLLER, { anchor: { file: "Pet.java", span: [1, 1] } }),
    edge("annotationUse", PC_LIST, RESPONSE_BODY, { anchor: { file: "Pet.java", span: [6, 6] } }),
    edge("invocation", OC_RENAME, SVC_RENAME, { anchor: { file: WF, span: [13, 13] } }),
    edge("access", SVC_RENAME, `${OWN}.name`, { isRead: false, isWrite: true, receiver: "other", anchor: { file: "Svc.java", span: [4, 4] } }),
  ],
};
const PAGES_READINGS: Readonly<Record<string, Reading>> = {
  ...WEB_READINGS,
  [SVC]: typeReading("applicationService"),
  [SVC_RENAME]: operationReading({ name: "Rename owner", safe: false }),
  [OC_RENAME]: operationReading({ name: "Rename form", safe: false }),
};
const withPages = (pages: unknown) =>
  parseBoundaries({
    kind: "codegraph.boundaries/1",
    lang: "java",
    inbound: {
      operations: { processCreationForm: "inbound request", processRenameForm: "inbound request", showOwner: "inbound request", search: "inbound request", listOwners: "inbound request", find: "inbound request" },
      ...(pages === undefined ? {} : { pages }),
    },
  });
const NO_QUERY = "entry point: answers with a page and writes nothing, no query implied";
const NO_OWN_WRITE = "entry point: answers with a page, no write in its own type or module";

describe("page entries: an entry point that answers a person with a page", () => {
  const graph = graphOf(pagesWeb);
  const model = lower(graph, readingsOf(PAGES_READINGS), { boundaries: withPages({ annotations: { Controller: { unless: ["ResponseBody"] } } }) });
  const text = print(model);

  it("never implies a query: counted, whether the reading names one or not", () => {
    const names = elements(model).map((item) => item.name);
    for (const name of ["showOwner", "search", "find", "OwnerController.find"]) expect(names).not.toContain(name);
    expect(model.summary.notLowered[NO_QUERY]).toBe(4);
    expect(model.summary.notLowered["implied element: its name is taken"]).toBeUndefined();
  });

  it("implies a command where its own type holds the write, and the finding says a page handler holds it", () => {
    for (const [name, entry] of [["OwnerController.processCreationForm", OC_CREATE], ["PetController.processCreationForm", PC_CREATE]] as const) {
      const command = element(model, name);
      expect(command).toMatchObject({ kind: "command", entities: [entry] });
      expect(codes(command)).toEqual(["no-identity", "implied-command"]);
      expect(command.findings[1]?.text).toContain("a page handler (@Controller) that holds the write itself");
    }
  });

  it("implies no command where the write is another type's operation, which the model already holds", () => {
    expect(elements(model).map((item) => item.name)).not.toContain("processRenameForm");
    expect(model.summary.notLowered[NO_OWN_WRITE]).toBe(1);
    expect(operation(model, "OwnerService", "rename").ownerRule).toBe(1);
    // The handler stays an operation of its service: only the command is not implied.
    expect(operation(model, "OwnerController", "processRenameForm").name).toBe("processRenameForm");
    expect(text).not.toContain("on processRenameForm");
  });

  it("leaves the entry an `unless` annotation takes back: it answers with data, and implies its query as before", () => {
    expect(element(model, "listOwners")).toMatchObject({ kind: "query", evidence: { basis: "derived" }, entities: [PC_LIST] });
  });

  it("lists every page entry with what recognised it and what became of it, by id", () => {
    expect(model.pages.map((page) => [page.entity, page.outcome])).toEqual([
      [FIND_S, "no query"],
      [FIND_L, "no query"],
      [OC_CREATE, "command"],
      [OC_RENAME, "no write of its own"],
      [SEARCH, "no query"],
      [SHOW, "no query"],
      [PC_CREATE, "command"],
    ]);
    expect(model.pages[0]).toMatchObject({ rule: "inbound.pages.annotations:Controller", evidence: "@Controller", stimulus: "inbound request", anchor: { file: WF, span: [8, 8] } });
    expect(model.pages[0]?.label).toContain("find");
  });

  it("the summary counts them: the commands a page holds, and the line of page entries by outcome", () => {
    expect(model.summary.implied).toMatchObject({ commands: 2, queries: 1, heldByPage: 2 });
    expect(model.summary.pages).toEqual({ command: 2, "no query": 4, "no write of its own": 1 });
    const lines = formatSummary(model.summary).join("\n");
    expect(lines).toContain("page entries: 7 (they answer a person with a page): 2 imply a command they hold themselves, 4 write nothing and imply no query, 1 holds no write in its own type or module and implies no command.");
    expect(lines).toContain(`not lowered — ${NO_QUERY}: 4`);
  });

  it("a file that says nothing of pages changes nothing: every entry implies as before", () => {
    const before = lower(graph, readingsOf(PAGES_READINGS), { boundaries: withPages(undefined) });
    expect(before.pages).toEqual([]);
    expect(before.summary.pages).toEqual({});
    expect(before.summary.implied).toMatchObject({ commands: 3, queries: 3, heldByPage: 0 });
    expect(element(before, "processRenameForm").kind).toBe("command");
    expect(element(before, "processRenameForm").findings[1]?.text).not.toContain("page");
    expect(formatSummary(before.summary).join("\n")).not.toContain("page entries");
  });

  it("lists handlers only: a type an annotation made an entry is counted as before, and is no page", () => {
    const boundaries = parseBoundaries({
      kind: "codegraph.boundaries/1",
      lang: "java",
      inbound: { annotations: { Controller: "inbound request" }, pages: { annotations: { Controller: {} } } },
    });
    const typed = lower(graph, readingsOf(PAGES_READINGS), { boundaries });
    expect(typed.summary.notLowered["entry point: no operation of the model"]).toBe(2);
    expect(typed.pages).toEqual([]);
  });

  it("does not depend on the order the model lists its entities, and holds the properties", () => {
    const reversed = { ...pagesWeb, entities: [...pagesWeb.entities].reverse(), edges: [...pagesWeb.edges].reverse() };
    const again = lower(graphOf(reversed), readingsOf(PAGES_READINGS), { boundaries: withPages({ annotations: { Controller: { unless: ["ResponseBody"] } } }) });
    expect(print(again)).toBe(text);
    expect(again.pages).toEqual(model.pages);
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
  });
});
