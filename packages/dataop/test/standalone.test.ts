import { describe, expect, it } from "vitest";
import { formatSummary, lower, print, type DataOpModel, type LowerOptions, type OperationDecl } from "../src/index.js";
import { agreementViolations, closureViolations, lexicalViolations } from "./properties.js";
import { edge, field, graphOf, lambda, lowered, method, param, pkg, type, type ToyModel } from "./toy.js";

/**
 * A STANDALONE nameless invocable (M26, the shared rule): one that nothing
 * named encloses (S1), or that a boundaries rule names an entry (S2), is an
 * operation of its own, named after the named declarations it is written in
 * and the line it starts on. One written inside it still folds into it.
 */

const MOD = "ts:src%2Fapp.ts";
const A = (symbol: string): string => `${MOD}/${symbol}`;

/** A TypeScript module as the extractor writes it: arrows are children of the variable or function they are written in. */
const app: ToyModel = {
  lang: "typescript",
  entities: [
    pkg(MOD, "src/app.ts", { kind: "module" }),
    // const byStart = (a) => …                       S1, bound to a name
    field(A("byStart"), "byStart", MOD, { kind: "variable", line: 3, file: "src/app.ts" }),
    lambda(A("byStart#3:17"), A("byStart"), { kind: "arrowFunction", line: 3, file: "src/app.ts", params: [A("byStart#3:17#param:a")] }),
    param(A("byStart#3:17#param:a"), "a", A("byStart#3:17")),
    // const sortAll = (xs) => xs.map((x) => byStart(x))   S1, with a nameless one inside it
    field(A("sortAll"), "sortAll", MOD, { kind: "variable", line: 5, file: "src/app.ts" }),
    lambda(A("sortAll#5:17"), A("sortAll"), { kind: "arrowFunction", line: 5, file: "src/app.ts" }),
    lambda(A("sortAll#5:30"), A("sortAll#5:17"), { kind: "arrowFunction", line: 5, file: "src/app.ts" }),
    // function createApp() { app.get("/", (c) => handle(c)); app.post("/", (c) => [c].map((x) => handle(x))); }
    method(A("createApp"), "createApp", MOD, { kind: "function", line: 7, file: "src/app.ts" }),
    lambda(A("createApp#8:20"), A("createApp"), { kind: "arrowFunction", line: 8, file: "src/app.ts" }),
    lambda(A("createApp#9:21"), A("createApp"), { kind: "arrowFunction", line: 9, file: "src/app.ts" }),
    lambda(A("createApp#9:40"), A("createApp#9:21"), { kind: "arrowFunction", line: 9, file: "src/app.ts" }),
    method(A("handle"), "handle", MOD, { kind: "function", line: 12, file: "src/app.ts" }),
  ],
  edges: [
    edge("invocation", A("sortAll#5:30"), A("byStart#3:17")),
    edge("invocation", A("createApp"), A("byStart#3:17")),
    edge("invocation", A("createApp#8:20"), A("handle")),
    edge("invocation", A("createApp#9:40"), A("handle")),
  ],
};

const operations = (model: DataOpModel): OperationDecl[] =>
  model.modules.flatMap((module) => [...module.operations, ...module.structs.flatMap((struct) => struct.operations)]);
const operation = (model: DataOpModel, name: string): OperationDecl => {
  const found = operations(model).find((op) => op.name === name);
  if (found === undefined) throw new Error(`no operation ${name}: ${operations(model).map((op) => op.name).join(", ")}`);
  return found;
};
const dependsOn = (op: OperationDecl): string[] => op.dependsOn.map((item) => item.ref.path.join("."));

function holdsTheProperties(toy: ToyModel, options: LowerOptions = {}): void {
  const graph = graphOf(toy);
  const model = lower(graph, options);
  expect(lexicalViolations(print(model))).toEqual([]);
  expect(closureViolations(model)).toEqual([]);
  expect(agreementViolations(graph, model)).toEqual([]);
}

describe("S1 — a nameless invocable nothing named encloses", () => {
  it("is an operation of its own on its module, named after the declaration it is written in and its first line", () => {
    const { model, text } = lowered(app);
    expect(text).toContain('    operation @"byStart#3"(a: opaque "?"): opaque "?"\n      // source: src/app.ts:3-3\n');
    expect(operation(model, "byStart#3").entity).toBe(A("byStart#3:17"));
    // The variable stays a global: the name the code spells is still printed as it spells it.
    expect(text).toContain("    global byStart: ");
  });

  it("is what a call through the variable reaches: the call is declared, not counted", () => {
    const { model } = lowered(app);
    expect(dependsOn(operation(model, "createApp"))).toContain("byStart#3");
    expect(model.summary.edgesNotDeclared["target is a nameless invocable"]).toBeUndefined();
  });

  it("holds the nameless invocables written inside it: they fold into it", () => {
    const { model } = lowered(app);
    const sortAll = operation(model, "sortAll#5");
    expect(sortAll.sources).toEqual([A("sortAll#5:17"), A("sortAll#5:30")]);
    expect(dependsOn(sortAll)).toEqual(["byStart#3"]);
    expect(operations(model).some((op) => op.entity === A("sortAll#5:30"))).toBe(false);
  });

  it("is not an entry: no rule names it", () => {
    const { model, text } = lowered(app);
    expect(text).not.toMatch(/entry\??\s+operation/u);
    expect(model.summary.entries + model.summary.candidateEntries).toBe(0);
  });

  it("leaves a nameless invocable inside a named operation folded there", () => {
    const { model } = lowered(app);
    const createApp = operation(model, "createApp");
    expect(createApp.sources).toEqual([A("createApp"), A("createApp#8:20"), A("createApp#9:21"), A("createApp#9:40")]);
    expect(dependsOn(createApp)).toEqual(["byStart#3", "handle"]);
  });

  it("is counted apart from what still folds and what still has nothing above it", () => {
    const { model } = lowered(app);
    expect(model.summary.standaloneUnenclosed).toBe(2);
    expect(model.summary.standaloneEntries).toBe(0);
    expect(model.summary.foldedInvocables).toBe(4);
    expect(model.summary.unplacedInvocables).toBe(0);
    expect(model.summary.edgesNotDeclared["no enclosing operation"]).toBeUndefined();
    expect(formatSummary(model.summary)).toContain(
      "invocables: 2 nameless lowered as operations of their own (2 enclosed by no invocable, 0 named entries by a boundaries rule), 4 folded into their operation, 0 with no operation above them.",
    );
  });

  it("is said in the header, which says nothing of it when there is none", () => {
    expect(lowered(app).text).toMatch(/^\/\/ [^\n]*nameless invocable[^\n]*\n/mu);
    const none = lowered({ lang: "typescript", entities: [pkg(MOD, "src/app.ts", { kind: "module" })] }).text;
    expect(none).not.toContain("nameless");
  });

  it("holds the three properties", () => {
    holdsTheProperties(app);
  });
});

describe("S2 — a nameless invocable a boundaries rule names an entry", () => {
  const options = { entries: [A("createApp#8:20")], candidateEntries: [A("createApp#9:21")] };

  it("is an operation of its own, marked entry for a rule read at its declaration, entry? for an inferred one", () => {
    const { text } = lowered(app, options);
    expect(text).toMatch(/\n {4}entry operation @"createApp#8"\(\): opaque "\?"\n {6}\/\/ source: src\/app\.ts:8-8\n {6}depends on \{ handle \}\n/u);
    expect(text).toMatch(/\n {4}entry\? operation @"createApp#9"\(\): opaque "\?"\n/u);
  });

  it("takes its edges, and those of a nameless invocable inside it, away from the function it is written in", () => {
    const { model } = lowered(app, options);
    expect(operation(model, "createApp").sources).toEqual([A("createApp")]);
    expect(dependsOn(operation(model, "createApp"))).toEqual(["byStart#3"]);
    expect(operation(model, "createApp#9").sources).toEqual([A("createApp#9:21"), A("createApp#9:40")]);
    expect(dependsOn(operation(model, "createApp#9"))).toEqual(["handle"]);
  });

  it("is counted as such, the marks with it", () => {
    const { model } = lowered(app, options);
    expect(model.summary.standaloneUnenclosed).toBe(2);
    expect(model.summary.standaloneEntries).toBe(2);
    expect(model.summary.foldedInvocables).toBe(2);
    expect(model.summary.entries).toBe(1);
    expect(model.summary.candidateEntries).toBe(1);
  });

  it("marks an S1 operation a rule names, and counts it under S1", () => {
    const { model, text } = lowered(app, { entries: [A("byStart#3:17")] });
    expect(text).toContain('    entry operation @"byStart#3"(');
    expect(model.summary.standaloneUnenclosed).toBe(2);
    expect(model.summary.standaloneEntries).toBe(0);
  });

  it("explains every entry it was handed and did not mark", () => {
    const { model } = lowered(app, { entries: [A("createApp#8:20"), A("ghost#1:1"), A("byStart")] });
    expect(model.summary.entries).toBe(1);
    expect(model.summary.skipped).toMatchObject({
      "an entry the model does not declare": 1,
      "an entry that is no invocable": 1,
    });
  });

  it("holds the three properties", () => {
    holdsTheProperties(app, options);
  });
});

describe("a nameless invocable written in a type", () => {
  const M = "java:com.acme.order";
  const Order = `${M}/Order`;
  const toy: ToyModel = {
    entities: [
      pkg(M, "com.acme.order"),
      type(Order, "Order", M),
      field(`${Order}.lines`, "lines", Order, { receiver: true }),
      method(`${Order}.price()`, "price", Order, { receiver: true }),
      // an instance field's initializer: runs with the instance
      field(`${Order}.onShip`, "onShip", Order, { receiver: true, line: 4 }),
      lambda(`${Order}.onShip#4:30`, `${Order}.onShip`, { line: 4 }),
      // a static field's initializer: no instance
      field(`${Order}.BY_DATE`, "BY_DATE", Order, { line: 5 }),
      lambda(`${Order}.BY_DATE#5:40`, `${Order}.BY_DATE`, { line: 5 }),
      // the Java extractor writes a field initializer's lambda as a child of the class
      lambda(`${Order}#6:20`, Order, { line: 6 }),
      // two starting on one line
      lambda(`${Order}#8:20`, Order, { line: 8, endLine: 8 }),
      lambda(`${Order}#8:50`, Order, { line: 8, endLine: 10 }),
      // inside a nameless type: still nothing above it
      type(`${Order}#anon`, undefined, Order, { line: 12 }),
      lambda(`${Order}#anon#13:5`, `${Order}#anon`, { line: 13 }),
    ],
    edges: [
      edge("access", `${Order}.onShip#4:30`, `${Order}.lines`, { receiver: "self" }),
      edge("invocation", `${Order}.BY_DATE#5:40`, `${Order}.price()`),
      edge("invocation", `${Order}#6:20`, `${Order}.price()`),
      edge("invocation", `${Order}#8:50`, `${Order}.price()`),
      edge("invocation", `${Order}#anon#13:5`, `${Order}.price()`),
    ],
  };

  it("in an instance field's initializer: written in the struct, attached to it", () => {
    const { text } = lowered(toy);
    expect(text).toMatch(/\n {6}operation @"onShip#4"\(\): opaque "\?"\n {8}\/\/ source: T\.java:4-4\n {8}reads \{ _\.lines \}\n/u);
  });

  it("in a static field's initializer: written in the struct, on module", () => {
    expect(lowered(toy).text).toContain('      operation @"BY_DATE#5"(): opaque "?" on module\n');
  });

  it("directly in the type: attached by the receiver fallback (the profile licenses no receiver on a lambda)", () => {
    expect(lowered(toy).text).toMatch(/\n {6}operation @"#6"\(\): opaque "\?"\n {8}\/\/ source: T\.java:6-6\n {8}depends on \{ Order\.price \}\n/u);
  });

  it("two starting on one line are told apart by a rank, the same on every run whatever the ids", () => {
    const { model, text } = lowered(toy);
    expect(operation(model, "#8.1").entity).toBe(`${Order}#8:20`);
    expect(operation(model, "#8.2").entity).toBe(`${Order}#8:50`);
    const reversed = lowered({ ...toy, entities: [...toy.entities].reverse(), edges: [...(toy.edges ?? [])].reverse() }).text;
    expect(reversed).toBe(text);
  });

  it("inside a nameless type: nothing above it, its edges counted", () => {
    const { model } = lowered(toy);
    expect(model.summary.unplacedInvocables).toBe(1);
    expect(model.summary.edgesNotDeclared["no enclosing operation"]).toBe(1);
  });

  it("holds the three properties", () => {
    holdsTheProperties(toy);
  });
});

describe("--scope", () => {
  it("lowers a standalone operation with the module it is written in; a call into one outside uses that module", () => {
    const OTHER = "ts:src%2Fother.ts";
    const toy: ToyModel = {
      lang: "typescript",
      entities: [
        ...app.entities,
        pkg(OTHER, "src/other.ts", { kind: "module" }),
        field(`${OTHER}/run`, "run", OTHER, { kind: "variable", line: 2, file: "src/other.ts" }),
        lambda(`${OTHER}/run#2:13`, `${OTHER}/run`, { kind: "arrowFunction", line: 2, file: "src/other.ts" }),
      ],
      edges: [...(app.edges ?? []), edge("invocation", `${OTHER}/run#2:13`, A("handle")), edge("invocation", A("handle"), `${OTHER}/run#2:13`)],
    };
    const model = lower(graphOf(toy), { scope: { matches: (id) => id === MOD } });
    expect(model.modules.map((module) => module.segments.join("."))).toEqual(["src/app.ts"]);
    expect(operation(model, "handle").uses.map((use) => `${use.ref.kind} ${use.ref.name.module?.join(".")}`)).toEqual(["external-module src/other.ts"]);
    const inOther = lower(graphOf(toy), { scope: { matches: (id) => id === OTHER } });
    expect(operations(inOther).map((op) => op.name)).toEqual(["run#2"]);
  });
});
