import { describe, expect, it } from "vitest";
import { lower } from "../src/index.js";
import { edge, field, graphOf, javaStubs, lowered, method, param, pkg, type } from "./toy.js";

/**
 * §26.4, "Clauses", "Entries", "Evidence and findings", "Order": one test per
 * row, on hand-built graphs.
 */

const M = "java:com.acme.order";
const Order = `${M}/Order`;
const Line = `${M}/Line`;
const lineType = { k: "named", type: Line } as const;

const base = [
  pkg(M, "com.acme.order"),
  ...javaStubs(),
  type(Order, "Order", M),
  type(Line, "Line", M),
  field(`${Order}.lines`, "lines", Order, { receiver: true }),
  field(`${Order}.MAX`, "MAX", Order, { value: { k: "number", v: "3" } }),
  field(`${Line}.qty`, "qty", Line, { receiver: true }),
  type(`${M}/Problem`, "Problem", M),
];

describe("errors", () => {
  it("is the throws edges: the operation's own raise sites, named by the exception type", () => {
    const { text } = lowered({
      entities: [
        ...base,
        method(`${Order}.check()`, "check", Order, { receiver: true }),
        type("java:java.lang/IllegalStateException", "IllegalStateException", "java:java.lang", { stub: true }),
      ],
      edges: [edge("throws", `${Order}.check()`, `${M}/Problem`), edge("throws", `${Order}.check()`, "java:java.lang/IllegalStateException")],
    });
    expect(text).toContain("errors { IllegalStateException of java.lang.IllegalStateException, Problem of Problem }");
  });
});

describe("depends on", () => {
  const entities = [
    ...base,
    method(`${Order}.total()`, "total", Order, { receiver: true }),
    method(`${Order}.price()`, "price", Order, { receiver: true }),
    method(`${Line}.render()`, "render", Line, { receiver: true }),
    method(`${Line}.renderHtml()`, "renderHtml", Line, { receiver: true }),
  ];

  it("is an invocation to a corpus invocable", () => {
    const { text } = lowered({ entities, edges: [edge("invocation", `${Order}.total()`, `${Order}.price()`)] });
    expect(text).toContain("depends on { Order.price }");
  });

  it("writes a dynamic-candidate and every candidates entry with `?`", () => {
    const { text } = lowered({
      entities,
      edges: [
        edge("invocation", `${Order}.total()`, `${Line}.render()`, {
          provenance: "dynamic-candidate",
          candidates: [`${Line}.render()`, `${Line}.renderHtml()`],
        }),
      ],
    });
    expect(text).toContain("depends on { Line.render?, Line.renderHtml? }");
  });

  it("keeps a target firm when one edge declares it and another only suggests it", () => {
    const { text } = lowered({
      entities,
      edges: [
        edge("invocation", `${Order}.total()`, `${Line}.render()`, { provenance: "dynamic-candidate" }),
        edge("invocation", `${Order}.total()`, `${Line}.render()`),
      ],
    });
    expect(text).toContain("depends on { Line.render }");
  });
});

describe("uses", () => {
  it("is an invocation to a stub: the external struct, or the external module when the stub is one", () => {
    const { text } = lowered({
      entities: [...base, method(`${Order}.total()`, "total", Order, { receiver: true })],
      edges: [
        edge("invocation", `${Order}.total()`, "java:java.util/List", { member: "size" }),
        edge("invocation", `${Order}.total()`, "java:java.util", { member: "helper" }),
      ],
    });
    expect(text).toContain("uses { java.util, java.util.List }");
    expect(text).toContain("external module java.util\n");
  });
});

describe("reads, writes", () => {
  const total = `${Order}.total(${Line})`;
  const entities = [
    ...base,
    method(total, "total", Order, { receiver: true, params: [`${total}#line`] }),
    param(`${total}#line`, "line", total, { typeExpr: lineType }),
  ];

  it("a global by its path", () => {
    const { text } = lowered({ entities, edges: [edge("access", total, `${Order}.MAX`)] });
    expect(text).toContain("reads { Order.MAX }");
  });

  it("`_.field` for receiver: self, read and written", () => {
    const { text } = lowered({ entities, edges: [edge("access", total, `${Order}.lines`, { isRead: true, isWrite: true, receiver: "self" })] });
    expect(text).toContain("reads { _.lines }");
    expect(text).toContain("writes { _.lines }");
  });

  it("`param.field` in writes for receiver: other when exactly one parameter is typed by the field's owner", () => {
    const { text } = lowered({ entities, edges: [edge("access", total, `${Line}.qty`, { isRead: false, isWrite: true, receiver: "other" })] });
    expect(text).toContain("writes { line.qty }");
  });

  it("a blind-spot finding when no parameter, or several, is typed by the owner", () => {
    const two = `${Order}.merge(${Line},${Line})`;
    const { text } = lowered({
      entities: [
        ...base,
        method(two, "merge", Order, { receiver: true, params: [`${two}#a`, `${two}#b`] }),
        param(`${two}#a`, "a", two, { typeExpr: lineType }),
        param(`${two}#b`, "b", two, { typeExpr: lineType }),
        method(`${Order}.reset()`, "reset", Order, { receiver: true }),
      ],
      edges: [
        edge("access", two, `${Line}.qty`, { isRead: false, isWrite: true, receiver: "other" }),
        edge("access", `${Order}.reset()`, `${Line}.qty`, { isRead: false, isWrite: true, receiver: "other" }),
      ],
    });
    expect(text).toContain("// FINDING: blind-spot: writes Line.qty through another instance: 2 parameters typed by its owner");
    expect(text).toContain("// FINDING: blind-spot: writes Line.qty through another instance: no parameter typed by its owner");
    expect(text).not.toContain("writes {");
  });

  it("a read through other is not declared, and counted", () => {
    const { model, text } = lowered({ entities, edges: [edge("access", total, `${Line}.qty`, { receiver: "other" })] });
    expect(text).not.toContain("reads {");
    expect(model.summary.edgesNotDeclared["read through another instance"]).toBe(1);
  });

  it("without receiver on the edge, a field of the operation's own struct or a flattened supertype reads as self, any other as other", () => {
    const Base = `${M}/Base`;
    const { model, text } = lowered({
      entities: [...entities, type(Base, "Base", M), field(`${Base}.id`, "id", Base, { receiver: true })],
      edges: [
        edge("inheritance", Order, Base),
        edge("access", total, `${Order}.lines`),
        edge("access", total, `${Base}.id`),
        edge("access", total, `${Line}.qty`),
      ],
    });
    expect(text).toContain("reads { _.id, _.lines }");
    expect(model.summary.edgesNotDeclared["read through another instance"]).toBe(1);
  });
});

describe("entries", () => {
  it("marks `entry` on every operation the boundary rules put in the inventory, and none without rules", () => {
    const entities = [...base, method(`${Order}.submit()`, "submit", Order, { receiver: true })];
    expect(lowered({ entities }, { entries: [`${Order}.submit()`] }).text).toContain('      entry operation submit(): opaque "?"\n');
    expect(lowered({ entities }).text).not.toContain("entry operation");
  });

  it("marks `entry?` on an entry the inventory inferred, never `entry`", () => {
    const entities = [...base, method(`${Order}.submit()`, "submit", Order, { receiver: true })];
    const { model, text } = lowered({ entities }, { candidateEntries: [`${Order}.submit()`] });
    expect(text).toContain('      entry? operation submit(): opaque "?"\n');
    expect(model.summary.candidateEntries).toBe(1);
    expect(model.summary.entries).toBe(0);
  });
});

describe("evidence and findings", () => {
  it("writes `// source: file:start-end` on every declaration that has an anchor", () => {
    const { text } = lowered({ entities: [...base, method(`${Order}.total()`, "total", Order, { receiver: true, line: 12, file: "Order.java" })] });
    expect(text).toContain('      operation total(): opaque "?"\n        // source: Order.java:12-12\n');
  });

  it("writes `// FINDING: branching: cyclomatic N` above 1, and nothing at 1", () => {
    const { text } = lowered({
      entities: [
        ...base,
        method(`${Order}.total()`, "total", Order, { receiver: true, cyclomatic: 3 }),
        method(`${Order}.size()`, "size", Order, { receiver: true, cyclomatic: 1 }),
      ],
    });
    expect(text).toContain("// FINDING: branching: cyclomatic 3");
    expect(text).not.toContain("cyclomatic 1");
  });
});

describe("order", () => {
  it("is canonical: two runs print the same bytes, and declarations sort by name", () => {
    const toy = {
      entities: [
        ...base,
        method(`${Order}.zeta()`, "zeta", Order, { receiver: true }),
        method(`${Order}.alpha()`, "alpha", Order, { receiver: true }),
      ],
    };
    const one = lowered(toy).text;
    expect(lowered(toy).text).toBe(one);
    expect(one.indexOf("operation alpha")).toBeLessThan(one.indexOf("operation zeta"));
    expect(one.indexOf("struct Line")).toBeLessThan(one.indexOf("struct Order"));
  });

  it("restricts the modules lowered to --scope; what falls outside becomes external", () => {
    const B = "java:com.acme.billing";
    const graph = graphOf({
      entities: [
        ...base,
        pkg(B, "com.acme.billing"),
        type(`${B}/Invoice`, "Invoice", B),
        method(`${B}/Invoice.issue()`, "issue", `${B}/Invoice`, { receiver: true }),
        method(`${Order}.bill()`, "bill", Order, { receiver: true, typeExpr: { k: "named", type: `${B}/Invoice` } }),
      ],
      edges: [edge("invocation", `${Order}.bill()`, `${B}/Invoice.issue()`)],
    });
    const model = lower(graph, { scope: { matches: (id) => id === M } });
    expect(model.modules.map((module) => module.segments.join("."))).toEqual(["com.acme.order"]);
    const bill = model.modules[0]?.structs.find((struct) => struct.name === "Order")?.operations[0];
    expect(bill?.uses.map((use) => use.ref.name.path.join("."))).toEqual(["Invoice"]);
    expect(model.externals.map((decl) => `${decl.kind} ${[...(decl.name.module ?? []), ...decl.name.path].join(".")}`)).toEqual([
      "external-module com.acme.billing",
      "external-struct com.acme.billing.Invoice",
    ]);
  });
});
