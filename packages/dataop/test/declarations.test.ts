import { describe, expect, it } from "vitest";
import { lower, print, DataOpError } from "../src/index.js";
import { edge, field, graphOf, javaStubs, lambda, lowered, method, param, pkg, type } from "./toy.js";

/**
 * §26.4, "Declarations": one test per row of the table, on hand-built graphs.
 * The models state contract 1.2.0 in Java, so `TWithReceiver` is read as a fact
 * (the fallback has its own tests in hazards.test.ts).
 */

const M = "java:com.acme.order";
const string = { k: "named", type: "java:java.lang/String" } as const;

describe("a non-stub TModule → module", () => {
  it("is named by its name, segment by segment where the profile qualifies with a dot", () => {
    const { text } = lowered({ entities: [pkg(M, "com.acme.order")] });
    expect(text).toContain("  module com.acme.order {\n");
  });

  it("is one quoted segment where the profile qualifies with a slash (a file path)", () => {
    const { text } = lowered({
      lang: "python",
      entities: [pkg("python:src/acme/order.py", "src/acme/order.py", { kind: "module" })],
    });
    expect(text).toContain('  module @"src/acme/order.py" {\n');
  });

  it("refuses a graph with no corpus module: nothing to lower", () => {
    expect(() => lower(graphOf({ entities: [pkg("java:java.util", "java.util", { stub: true })] }))).toThrow(DataOpError);
  });
});

describe("a stub TModule, a stub TType → external module, external struct", () => {
  const entities = [
    pkg(M, "com.acme.order"),
    ...javaStubs(),
    type(`${M}/Order`, "Order", M),
    field(`${M}/Order.meta`, "meta", `${M}/Order`, { receiver: true, typeExpr: { k: "named", type: "java:java.util/Map" } }),
    type("java:<unresolved>/Ghost", "Ghost", undefined, { stub: true }),
    field(`${M}/Order.ghost`, "ghost", `${M}/Order`, { receiver: true, declaredType: "java:<unresolved>/Ghost" }),
  ];

  it("declares only the stubs the text references, at model level, before the modules", () => {
    const { text } = lowered({ entities });
    expect(text).toContain("  external module java.util\n");
    expect(text).toContain("  external struct java.util.Map\n");
    expect(text).not.toContain("java.util.List");
    expect(text).not.toContain("external module java.lang");
    expect(text.indexOf("external struct java.util.Map")).toBeLessThan(text.indexOf("module com.acme.order {"));
  });

  it("declares a parentless stub at model level, unqualified", () => {
    const { text } = lowered({ entities });
    expect(text).toContain("  external struct Ghost\n");
    expect(text).toContain("ghost: Ghost\n");
  });

  it("declares a stub whose parent is a lowered module inside that module", () => {
    const { text } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(`${M}/Invoice`, "Invoice", M, { stub: true }),
        type(`${M}/Order`, "Order", M),
        field(`${M}/Order.invoice`, "invoice", `${M}/Order`, { receiver: true, declaredType: `${M}/Invoice` }),
      ],
    });
    expect(text).toContain("  module com.acme.order {\n    external struct Invoice\n");
  });
});

describe("a named non-stub TType → struct", () => {
  it("is named by its name, with a mandatory schema block", () => {
    const { text } = lowered({ entities: [pkg(M, "com.acme.order"), type(`${M}/Order`, "Order", M, { line: 4 })] });
    expect(text).toContain("    struct Order {\n      // source: T.java:4-4\n      schema {\n      }\n    }\n");
  });

  it("keeps a nested type's path as one quoted name, written at module level", () => {
    const { text } = lowered({
      entities: [pkg(M, "com.acme.order"), type(`${M}/Basket`, "Basket", M), type(`${M}/Basket.Line`, "Line", `${M}/Basket`)],
    });
    expect(text).toContain('    struct @"Basket.Line" {\n');
  });
});

describe("a nameless TType → nothing", () => {
  it("is not declared, and its invocables fold into the nearest named operation", () => {
    const run = `${M}/Batch.run()`;
    const anon = `${M}/Batch#anon`;
    const { model, text } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(`${M}/Batch`, "Batch", M),
        method(run, "run", `${M}/Batch`, { receiver: true }),
        type(anon, undefined, run),
        method(`${anon}.price()`, "price", anon, { receiver: true }),
        method(`${M}/Batch.size()`, "size", `${M}/Batch`, { receiver: true }),
      ],
      edges: [edge("invocation", `${anon}.price()`, `${M}/Batch.size()`)],
    });
    expect(text).not.toContain("price");
    expect(text).toMatch(/operation run\(\)[^]*depends on \{ Batch\.size \}/u);
    const runOp = model.modules[0]?.structs[0]?.operations.find((op) => op.name === "run");
    expect(runOp?.sources).toContain(`${anon}.price()`);
  });
});

describe("a TStructural child of a type", () => {
  const Order = `${M}/Order`;
  const Base = `${M}/AbstractOrder`;
  const entities = [
    pkg(M, "com.acme.order"),
    ...javaStubs(),
    type(Base, "AbstractOrder", M, { file: "AbstractOrder.java" }),
    field(`${Base}.reference`, "reference", Base, { receiver: true, typeExpr: string, file: "AbstractOrder.java", line: 8 }),
    type(Order, "Order", M, { file: "Order.java" }),
    field(`${Order}.channel`, "channel", Order, { receiver: true, typeExpr: string, file: "Order.java", line: 14 }),
    field(`${Order}.MAX_LINES`, "MAX_LINES", Order, {
      typeExpr: { k: "primitive", name: "int" },
      value: { k: "number", v: "100" },
      file: "Order.java",
      line: 9,
    }),
    field(`${Order}.TAG`, "TAG", Order, { typeExpr: string, value: { k: "unevaluated", source: "Tags.of(1)" } }),
    field(`${Order}.CHANNEL`, "CHANNEL", Order, { typeExpr: string, value: { k: "enum", type: Order, name: "WEB" } }),
    field(`${Order}.LOG`, "LOG", Order, { typeExpr: string }),
  ];
  const edges = [edge("inheritance", Order, Base)];

  it("with a receiver: a schema field", () => {
    const { text } = lowered({ entities, edges });
    expect(text).toContain("        channel: string\n          // source: Order.java:14-14\n");
  });

  it("flattens the fields of corpus supertypes, each with its own anchor, and names them in a NOTE", () => {
    const { text } = lowered({ entities, edges });
    expect(text).toContain("        reference: string\n          // source: AbstractOrder.java:8-8\n");
    expect(text).toContain("      // NOTE: the schema flattens the fields of AbstractOrder: Specy has no inheritance\n");
  });

  it("without a receiver: a global in the struct, its initial value JSON, opaque \"…\" or bare opaque", () => {
    const { text } = lowered({ entities, edges });
    expect(text).toContain("      global MAX_LINES: number = 100\n        // source: Order.java:9-9\n");
    expect(text).toContain('      global TAG: string = opaque "Tags.of(1)"\n');
    expect(text).toContain("      global CHANNEL: string = opaque\n");
    expect(text).toContain("      global LOG: string = opaque\n");
    expect(text).not.toMatch(/schema \{[^}]*MAX_LINES/u);
  });
});

describe("a TStructural child of a module → a global at module level", () => {
  it("is a module-level global", () => {
    const { text } = lowered({
      lang: "python",
      entities: [
        pkg("python:src/acme.py", "src/acme.py", { kind: "module" }),
        { ...field("python:src/acme.py/VERSION", "VERSION", "python:src/acme.py", { kind: "variable", value: { k: "string", v: 'a "1"' } }) },
      ],
    });
    expect(text).toContain('    global VERSION: opaque "?" = "a \\"1\\""\n');
  });
});

describe("a named TInvocable → operation", () => {
  const Order = `${M}/Order`;
  const Line = `${M}/Line`;
  const entities = [
    pkg(M, "com.acme.order"),
    type(Order, "Order", M),
    type(Line, "Line", M),
    method(`${Order}.total()`, "total", Order, { receiver: true, typeExpr: { k: "primitive", name: "long" } }),
    method(`${Order}.create()`, "create", Order, { typeExpr: { k: "named", type: Order } }),
    method(`${Order}.render()`, "render", Order, { receiver: true, attachedTo: Line }),
  ];

  it("nested where it is written, attached to its struct with a receiver", () => {
    expect(lowered({ entities }).text).toContain("      operation total(): number\n");
  });

  it("written `on module` without a receiver", () => {
    expect(lowered({ entities }).text).toContain("      operation create(): Order on module\n");
  });

  it("written `on Struct` when attachedTo differs from parent", () => {
    expect(lowered({ entities }).text).toContain("      operation render() on Line\n");
  });

  it("returns nothing when the language writes every return type and none is written", () => {
    expect(lowered({ entities }).text).toMatch(/operation render\(\) on Line\n/u);
  });
});

describe("a constructor → operation new(…): Struct on module", () => {
  const Order = `${M}/Order`;
  const one = `${Order}.<init>(java.lang.String)`;
  const two = `${Order}.<init>(java.lang.String,int)`;
  const entities = [
    pkg(M, "com.acme.order"),
    ...javaStubs(),
    type(Order, "Order", M),
    field(`${Order}.reference`, "reference", Order, { receiver: true, typeExpr: string }),
    method(one, undefined, Order, { receiver: true, params: [`${one}#p`] }),
    param(`${one}#p`, "reference", one, { typeExpr: string }),
    method(two, undefined, Order, { receiver: true, params: [`${two}#p`, `${two}#q`] }),
    param(`${two}#p`, "reference", two, { typeExpr: string }),
    param(`${two}#q`, "lines", two, { typeExpr: { k: "primitive", name: "int" } }),
  ];
  const edges = [edge("invocation", one, two), edge("access", two, `${Order}.reference`, { isRead: false, isWrite: true, receiver: "self" })];

  it("is `new`, typed by its struct, on module", () => {
    const { text } = lowered({ entities, edges });
    expect(text).toContain("      operation new(reference: string): Order on module\n");
    expect(text).toContain("      operation new(reference: string, lines: number): Order on module\n");
  });

  it("is told apart from its overloads by its parameter types where it is referenced", () => {
    expect(lowered({ entities, edges }).text).toContain("depends on { Order.new(string, number) }");
  });

  it("does not declare its writes to the instance it builds, and counts them", () => {
    const { model, text } = lowered({ entities, edges });
    expect(text).not.toContain("writes {");
    expect(text).not.toContain("blind-spot");
    expect(model.summary.edgesNotDeclared["the instance a constructor builds"]).toBe(1);
  });
});

describe("a nameless invocable an operation encloses → nothing of its own", () => {
  it("folds its outgoing edges into the nearest named enclosing operation", () => {
    const Order = `${M}/Order`;
    const { model, text } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(Order, "Order", M),
        method(`${Order}.total()`, "total", Order, { receiver: true }),
        lambda(`${Order}#lambda`, `${Order}.total()`),
        method(`${Order}.price()`, "price", Order, { receiver: true }),
      ],
      edges: [edge("invocation", `${Order}#lambda`, `${Order}.price()`)],
    });
    expect(text).toMatch(/operation total\(\)[^\n]*\n[^]*depends on \{ Order\.price \}/u);
    expect(model.summary.foldedInvocables).toBe(1);
  });

  it("with nothing invocable above it, is an operation of its own (S1, standalone.test.ts), its edges declared", () => {
    const Order = `${M}/Order`;
    const { model, text } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(Order, "Order", M),
        lambda(`${Order}#init`, Order, { line: 3 }),
        method(`${Order}.price()`, "price", Order, { receiver: true }),
      ],
      edges: [edge("invocation", `${Order}#init`, `${Order}.price()`)],
    });
    expect(text).toMatch(/operation @"#3"\(\)[^\n]*\n[^]*depends on \{ Order\.price \}/u);
    expect(model.summary.unplacedInvocables).toBe(0);
    expect(model.summary.edgesNotDeclared["no enclosing operation"]).toBeUndefined();
  });

  it("inside a nameless type with no operation above it, its edges are counted, not declared", () => {
    const Order = `${M}/Order`;
    const { model } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(Order, "Order", M),
        type(`${Order}#anon`, undefined, Order),
        lambda(`${Order}#anon#init`, `${Order}#anon`),
        method(`${Order}.price()`, "price", Order, { receiver: true }),
      ],
      edges: [edge("invocation", `${Order}#anon#init`, `${Order}.price()`)],
    });
    expect(model.summary.unplacedInvocables).toBe(1);
    expect(model.summary.edgesNotDeclared["no enclosing operation"]).toBe(1);
  });

  it("is not mistaken for a constructor when written in a type (a field initializer's lambda)", () => {
    const Order = `${M}/Order`;
    const { text } = lowered({ entities: [pkg(M, "com.acme.order"), type(Order, "Order", M), lambda(`${Order}#init`, Order)] });
    expect(text).not.toContain("operation new");
  });
});

describe("the model header", () => {
  it("names the model from its root, kebab-case, and states the level", () => {
    expect(lowered({ root: "corpora/OrderService", entities: [pkg(M, "com.acme.order")] }).text).toContain("\nmodel order-service observed {\n");
  });

  it("takes a given name, and refuses one the grammar does not accept", () => {
    expect(print(lower(graphOf({ entities: [pkg(M, "com.acme.order")] }), { name: "billing" }))).toContain("model billing observed {");
    expect(() => lower(graphOf({ entities: [pkg(M, "com.acme.order")] }), { name: "Billing" })).toThrow(DataOpError);
  });
});
