import { describe, expect, it } from "vitest";
import type { Entity, Edge, TypeExpr } from "@codegraph/core";
import { formatSummary, type ElementDecl, type Reading, type TypeReading } from "../src/index.js";
import { closureViolations, lexicalViolations, realizationViolations } from "../src/properties.js";
import { edge, field, javaStubs, lowered, method, moduleReading, named, operationReading, param, pkg, primitive, type, typeReading } from "./toy.js";

/**
 * PLAN.md §31.7, the rows that are structure, each on a hand-built graph:
 * what becomes what, the basis, the findings, and what is not lowered.
 */

const M = "java:com.acme.order";
const O = `${M}/Order`;
const L = `${M}/Order.Line`;
const C = `${M}/Customer`;
const MONEY = `${M}/Money`;
const S = `${M}/Status`;
const R = `${M}/OrderRepository`;
const E = `${M}/OrderPlaced`;
const H = `${M}/Helper`;
const X = `${M}/Mystery`;

function corpus(extra: { entities?: Entity[]; edges?: Edge[] } = {}): { entities: Entity[]; edges: Edge[] } {
  return {
    entities: [
      ...javaStubs(),
      pkg(M, "com.acme.order"),
      type(O, "Order", M, { file: "Order.java", line: 3 }),
      field(`${O}.id`, "id", O, { typeExpr: named("java:java.util/UUID"), file: "Order.java", line: 4 }),
      field(`${O}.reference`, "reference", O, { typeExpr: named("java:java.lang/String"), file: "Order.java", line: 5 }),
      field(`${O}.lines`, "lines", O, { typeExpr: named("java:java.util/List", [named(L)]), file: "Order.java", line: 6 }),
      field(`${O}.customer`, "customer", O, { typeExpr: named(C), file: "Order.java", line: 7 }),
      field(`${O}.note`, "note", O, { typeExpr: named("java:java.util/Optional", [named("java:java.lang/String")]), file: "Order.java", line: 8 }),
      field(`${O}.status`, "status", O, { typeExpr: named(S), file: "Order.java", line: 9 }),
      field(`${O}.price`, "price", O, { typeExpr: named(MONEY), file: "Order.java", line: 10 }),
      field(`${O}.trail`, "trail", O, { typeExpr: named("java:java.lang/StringBuilder"), file: "Order.java", line: 11 }),
      field(`${O}.MAX`, "MAX", O, { typeExpr: primitive("int"), receiver: false, value: { k: "number", v: "4" }, file: "Order.java", line: 12 }),
      type(L, "Line", O, { file: "Order.java", line: 20 }),
      field(`${L}.amount`, "amount", L, { typeExpr: primitive("long"), file: "Order.java", line: 21 }),
      type(C, "Customer", M, { file: "Customer.java" }),
      field(`${C}.name`, "name", C, { typeExpr: named("java:java.lang/String"), file: "Customer.java", line: 2 }),
      type(MONEY, "Money", M, { kind: "record", file: "Money.java" }),
      field(`${MONEY}.cents`, "cents", MONEY, { typeExpr: primitive("long"), file: "Money.java" }),
      type(S, "Status", M, { kind: "enum", file: "Status.java", line: 1 }),
      field(`${S}.OPEN`, "OPEN", S, { typeExpr: named(S), receiver: false, file: "Status.java", line: 2 }),
      field(`${S}.CLOSED`, "CLOSED", S, { typeExpr: named(S), receiver: false, file: "Status.java", line: 3 }),
      type(R, "OrderRepository", M, { kind: "interface", file: "OrderRepository.java" }),
      type(E, "OrderPlaced", M, { file: "OrderPlaced.java" }),
      field(`${E}.orderId`, "orderId", E, { typeExpr: named("java:java.util/UUID"), file: "OrderPlaced.java", line: 2 }),
      type(H, "Helper", M, { file: "Helper.java" }),
      type(X, "Mystery", M, { file: "Mystery.java" }),
      ...(extra.entities ?? []),
    ],
    edges: [...(extra.edges ?? [])],
  };
}

const READINGS: Readonly<Record<string, Reading>> = {
  [M]: moduleReading({ description: "Taking orders." }),
  [O]: typeReading("aggregate", { description: "A customer order.", identity: "reference", contains: [L] }),
  [L]: typeReading("entity", { description: "One line of an order." }),
  [C]: typeReading("entity", { description: "Who orders." }),
  [MONEY]: typeReading("valueType", { description: "An amount." }),
  [R]: typeReading("repository", { description: "Where orders are kept.", repositoryFor: O }),
  [E]: typeReading("event", { description: "An order was placed.", eventKind: "internal", about: O }),
  [H]: typeReading("notDomain"),
};

function element(model: { contexts: readonly { modules: readonly { elements: readonly ElementDecl[] }[] }[] }, name: string): ElementDecl {
  const found = model.contexts.flatMap((context) => context.modules.flatMap((module) => module.elements)).find((item) => item.name === name);
  if (found === undefined) throw new Error(`no element ${name}`);
  return found;
}

describe("what becomes what", () => {
  const { model, text } = lowered(corpus(), READINGS);

  it("prints one context named after the model, at the observed level, holding the module", () => {
    expect(text).toContain("context OrderService observed {");
    expect(text).toContain('module @"com.acme.order" :: "Taking orders." {');
    expect(model.defaultContext).toBe(true);
  });

  it("prints each answered concept under its keyword, with the answer's description", () => {
    expect(text).toContain('aggregate Order :: "A customer order." {');
    expect(text).toContain('entity @"Order.Line" :: "One line of an order." {');
    expect(text).toContain('entity Customer :: "Who orders." {');
    expect(text).toContain('value Money :: "An amount." {');
    expect(text).toContain('repository OrderRepository for Order :: "Where orders are kept." {');
    expect(text).toContain('event OrderPlaced :: "An order was placed." {');
  });

  it("prints an enum with no answer, its values the constants the model holds, in declaration order", () => {
    expect(text).toMatch(/enum Status \{\n\s+\/\/ source: Status\.java:1-1 declared\n\s+OPEN\n\s+\/\/ source: Status\.java:2-2 declared\n\s+CLOSED\n/u);
  });

  it("types fields through the language's table; an optional is the `optional` constraint; what the language cannot say is opaque", () => {
    expect(text).toContain("amount : long\n");
    expect(text).toContain("name : string\n");
    expect(text).toContain("note : string optional\n");
    expect(text).toContain("status : Status\n");
    expect(text).toContain("price : Money\n");
    expect(text).toContain('trail : opaque "java.lang.StringBuilder"\n');
    expect(text).toContain("id : uuid\n");
  });

  it("makes a field typed by an entity a reference, its cardinality from the type expression", () => {
    const order = element(model, "Order");
    expect(order.references?.map((ref) => [ref.name, ref.target.name, ref.cardinality])).toEqual([
      ["customer", "Customer", { min: 1, max: 1 }],
      ["lines", "Order.Line", { min: 0, max: "n" }],
    ]);
    expect(order.fields?.map((item) => item.name)).not.toContain("lines");
    expect(text).toContain('lines : @"Order.Line" 0..n\n');
    expect(text).toContain("customer : Customer 1..1\n");
  });

  it("takes the answered identity out of the fields, typed, its basis claimed", () => {
    const order = element(model, "Order");
    expect(order.identity).toMatchObject({ name: "reference", from: "answer", evidence: { basis: "claimed" } });
    expect(order.fields?.map((item) => item.name)).not.toContain("reference");
    // `reference` is a terminal of the grammar (a relative temporal event's): quoted.
    expect(text).toContain('identity @"reference" : string\n');
  });

  it("keeps a contained entity with its composition field as evidence", () => {
    const order = element(model, "Order");
    expect(order.contains.map((item) => [item.target.name, item.compositionField, item.evidence])).toEqual([
      ["Order.Line", "lines", { anchor: { file: "Order.java", span: [6, 6] }, basis: "claimed" }],
    ]);
    expect(text).toMatch(/entities \{\n\s+@"Order\.Line"\n\s+\/\/ source: Order\.java:6-6 claimed\n/u);
  });

  it("does not lower a static member, nor a type answered notDomain, nor one with no reading, and counts each", () => {
    expect(text).not.toContain("MAX");
    expect(text).not.toContain("Helper");
    expect(text).not.toContain("Mystery");
    expect(model.summary.notLowered).toMatchObject({
      "a static member (a global)": 1,
      "type answered notDomain": 1,
      "type with no reading": 1,
    });
  });

  it("holds the three properties and gives every element and clause a basis and a code entity", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
  });
});

describe("identity", () => {
  it("is the field an identity annotation marks when none was answered; basis derived", () => {
    const toy = corpus({ edges: [edge("annotationUse", `${O}.id`, "java:jakarta.persistence/Id")] });
    const { model, text } = lowered(toy, { ...READINGS, [O]: typeReading("entity", { identity: null }) });
    expect(element(model, "Order").identity).toMatchObject({ name: "id", from: "annotation", evidence: { basis: "derived" } });
    expect(text).toContain("identity id : uuid\n");
  });

  it("is the finding no-identity, and nothing printed, when neither says one", () => {
    const { model, text } = lowered(corpus(), READINGS);
    const customer = element(model, "Customer");
    expect(customer.identity).toBeUndefined();
    expect(customer.findings.map((finding) => finding.code)).toEqual(["no-identity"]);
    expect(text).toMatch(/entity Customer :: "Who orders\." \{\n\s+\/\/ source: Customer\.java:1-1 claimed\n\s+\/\/ FINDING: no-identity: /u);
  });

  it("ignores an answered identity that is not a field of the type, and counts it", () => {
    const { model } = lowered(corpus(), { ...READINGS, [C]: typeReading("entity", { identity: "nope" }) });
    expect(element(model, "Customer").identity).toBeUndefined();
    expect(model.summary.notLowered["identity: not a field of the type"]).toBe(1);
  });
});

describe("candidate-concept", () => {
  it("is written on a concept answered below the confidence floor, which is still lowered", () => {
    const { model, text } = lowered(corpus(), { ...READINGS, [MONEY]: typeReading("valueType", { confidence: 0.3 }) }, { minConfidence: 0.5 });
    expect(element(model, "Money").findings.map((finding) => finding.code)).toEqual(["candidate-concept"]);
    expect(text).toContain("// FINDING: candidate-concept: answered valueType with confidence 0.3, below 0.5");
  });

  it("is written on a value whose field an identity annotation marks: an answer against a fact", () => {
    const toy = corpus({ edges: [edge("annotationUse", `${MONEY}.cents`, "java:jakarta.persistence/Id")] });
    const { model } = lowered(toy, READINGS);
    expect(element(model, "Money").findings.map((finding) => finding.text)).toEqual([
      "answered valueType, but an identity annotation marks its field cents",
    ]);
  });

  it("is written on a contained entity no field of the aggregate holds", () => {
    const { model } = lowered(corpus(), { ...READINGS, [O]: typeReading("aggregate", { identity: "reference", contains: [L, C, E] }) });
    const order = element(model, "Order");
    // C is held by `customer`; E is an event, not an entity: dropped.
    expect(order.contains.map((item) => [item.target.name, item.compositionField])).toEqual([
      ["Customer", "customer"],
      ["Order.Line", "lines"],
    ]);
    const { model: alone } = lowered(
      corpus({ entities: [type(`${M}/Note`, "Note", M, { file: "Note.java" })] }),
      { ...READINGS, [`${M}/Note`]: typeReading("entity"), [O]: typeReading("aggregate", { contains: [`${M}/Note`] }) },
    );
    const item = element(alone, "Order").contains[0];
    expect(item?.compositionField).toBeUndefined();
    expect(item?.findings.map((finding) => finding.code)).toEqual(["candidate-concept"]);
  });
});

describe("a reading whose reference was nulled prints nothing that depends on it", () => {
  const nulled: Readonly<Record<string, Reading>> = {
    ...READINGS,
    [O]: typeReading("aggregate", { identity: null, contains: [] }),
    [R]: typeReading("repository", { repositoryFor: null }),
    [E]: typeReading("event", { eventKind: "internal", about: null }),
  };
  const { model, text } = lowered(corpus(), nulled);

  it("no entities block, no `for`, no `about`, no identity", () => {
    expect(text).not.toContain("entities {");
    expect(text).toMatch(/repository OrderRepository :: "a repository" \{/u);
    expect(text).not.toContain(" for ");
    expect(text).not.toContain("about ");
    expect(element(model, "Order").identity).toBeUndefined();
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });

  it("drops a reference to a type that is not lowered as an entity, and counts it", () => {
    const { model: other } = lowered(corpus(), { ...READINGS, [R]: typeReading("repository", { repositoryFor: H }), [E]: typeReading("event", { about: "java:gone/Gone" }) });
    expect(element(other, "OrderRepository").repositoryFor).toBeUndefined();
    expect(element(other, "OrderPlaced").about).toBeUndefined();
    expect(other.summary.notLowered).toMatchObject({
      "repositoryFor: not an entity the text declares": 1,
      "about: not an entity the text declares": 1,
    });
  });
});

describe("the concepts' keywords", () => {
  const cases: [TypeReading, string][] = [
    [typeReading("readOnlyEntity", { sourcedFrom: "the CRM" }), 'read-only entity Customer :: "a readOnlyEntity" {'],
    [typeReading("command"), "command Customer"],
    [typeReading("query"), "query Customer"],
    [typeReading("event", { eventKind: "error" }), "error event Customer"],
    [typeReading("event", { eventKind: "external" }), "external event Customer"],
    [typeReading("event", { eventKind: "temporal" }), "temporal event Customer"],
    [typeReading("domainService"), "domain service Customer"],
    [typeReading("applicationService"), "application service Customer"],
    [typeReading("infrastructureService"), "infrastructure service Customer"],
    [typeReading("interface", { interfaceRole: "API" }), "api interface Customer"],
    [typeReading("interface", { interfaceRole: "SPI" }), "spi interface Customer"],
  ];
  it.each(cases)("%#: %s", (reading, expected) => {
    const { text } = lowered(corpus(), { ...READINGS, [C]: reading });
    expect(text).toContain(expected);
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });

  it("writes the source of a read-only entity, claimed", () => {
    const { text } = lowered(corpus(), { ...READINGS, [C]: typeReading("readOnlyEntity", { sourcedFrom: "the CRM" }) });
    expect(text).toMatch(/sourced-from "the CRM"\n\s+\/\/ source: Customer\.java:1-1 claimed\n/u);
  });

  it("a repository for a read-only entity is read-only", () => {
    const { text } = lowered(corpus(), { ...READINGS, [C]: typeReading("readOnlyEntity"), [R]: typeReading("repository", { repositoryFor: C }) });
    expect(text).toContain("read-only repository OrderRepository for Customer");
  });

  it("an interface with no role is not lowered, and counted", () => {
    const { model, text } = lowered(corpus(), { ...READINGS, [C]: typeReading("interface") });
    expect(text).not.toMatch(/^\s*\S.* Customer( ::| \{)/mu);
    // What no longer names an element is written as the code writes it.
    expect(text).toContain('customer : opaque "com.acme.order.Customer"');
    expect(model.summary.notLowered["type answered interface with no role"]).toBe(1);
  });

  it("an enum of the code answered another concept stays an enum, with candidate-concept", () => {
    const { model } = lowered(corpus(), { ...READINGS, [S]: typeReading("valueType") });
    const status = element(model, "Status");
    expect(status.kind).toBe("enum");
    expect(status.findings.map((finding) => finding.text)).toEqual(["answered valueType, but the code declares an enum"]);
  });
});

describe("modules", () => {
  const OTHER = "java:com.acme.billing";
  const INV = `${OTHER}/Invoice`;
  const UTIL = "java:com.acme.util";
  const toy = corpus({
    entities: [pkg(OTHER, "com.acme.billing"), type(INV, "Invoice", OTHER, { file: "Invoice.java" }), pkg(UTIL, "com.acme.util"), type(`${UTIL}/Strings`, "Strings", UTIL)],
    edges: [
      edge("import", OTHER, M, { anchor: { file: "Invoice.java", span: [3, 3] } }),
      edge("import", OTHER, UTIL),
      edge("import", OTHER, "java:java.util"),
    ],
  });
  const { model, text } = lowered(toy, { ...READINGS, [INV]: typeReading("entity"), [`${UTIL}/Strings`]: typeReading("notDomain") });

  it("depends on the modules it imports that the text declares, declared, with the import as evidence", () => {
    expect(text).toMatch(/module @"com\.acme\.billing" \{\n\s+\/\/ basis: declared\n\s+depends on \{\n\s+@"com\.acme\.order"\n\s+\/\/ source: Invoice\.java:3-3 declared\n\s+\}/u);
    expect(model.summary.notLowered["import: to a module the text does not declare"]).toBe(2);
  });

  it("does not print a module with no domain element", () => {
    expect(text).not.toContain("com.acme.util");
    expect(model.summary.notLowered["module with no domain element"]).toBe(1);
  });

  it("orders modules and elements by name, never by id", () => {
    const names = model.contexts[0]?.modules.map((module) => module.name);
    expect(names).toEqual(["com.acme.billing", "com.acme.order"]);
  });
});

describe("realization and the basis bite", () => {
  it("finds an element with no code entity and a clause with no basis", () => {
    const { model } = lowered(corpus(), READINGS);
    const context = model.contexts[0];
    const module = context?.modules[0];
    const first = module?.elements[0];
    if (context === undefined || module === undefined || first === undefined) throw new Error("nothing lowered");
    const withElement = (element: ElementDecl): typeof model => ({
      ...model,
      contexts: [{ ...context, modules: [{ ...module, elements: [element, ...module.elements.slice(1)] }] }],
    });
    expect(realizationViolations(withElement({ ...first, entities: [] }))).toEqual([`module com.acme.order enum Status: no code entity`]);
    const field = first.values[0];
    if (field === undefined) throw new Error("no enum value");
    const unbased = { ...field, evidence: { anchor: field.evidence.anchor, basis: "guessed" as never } };
    expect(realizationViolations(withElement({ ...first, values: [unbased] }))).toEqual([`module com.acme.order enum Status value OPEN: no basis`]);
  });
});

describe("options", () => {
  it("names the context after the model name given", () => {
    const { text } = lowered(corpus(), READINGS, { name: "order-taking" });
    expect(text).toContain("context OrderTaking observed {");
  });

  it("says in its header the conformance level it is written at, as Specy ruled it, and nothing still to rule", () => {
    const { text } = lowered(corpus(), READINGS);
    expect(text).toContain("\n// written at Specy's observed conformance level, which adds: ");
    expect(text).not.toMatch(/until Specy rules|beyond domain\.ebnf/u);
  });

  it("counts readings it cannot place", () => {
    const { model } = lowered(corpus(), { ...READINGS, "java:gone/Gone": typeReading("entity") });
    expect(model.summary.notLowered["reading of an id the model does not hold"]).toBe(1);
  });
});

describe("a TypeScript Promise<T> is printed as T: asynchrony is no domain fact (the owner's ruling, M31j)", () => {
  // The row is data in the domain's TypeScript table (`<lib>` Promise, `async`); `.dataop` has no such row.
  const TM = "ts:src%2Forders.ts";
  const LIB = "ts:%3Clib%3E";
  const PROMISE = `${LIB}/Promise`;
  const BLUEBIRD = "ts:bluebird/Promise";
  const ORD = `${TM}/Order`;
  const SVC = `${TM}/OrderService`;
  const at = (name: string): string => `${SVC}.${name}`;
  const promise = (of: TypeExpr): TypeExpr => named(PROMISE, [of]);
  const toy = {
    lang: "ts",
    schemaVersion: "1.5.0",
    entities: [
      pkg(LIB, "<lib>", { stub: true, kind: "module" }),
      type(PROMISE, "Promise", LIB, { stub: true }),
      pkg("ts:bluebird", "bluebird", { stub: true, kind: "module" }),
      type(BLUEBIRD, "Promise", "ts:bluebird", { stub: true }),
      pkg(TM, "src/orders.ts", { kind: "module" }),
      type(ORD, "Order", TM, { file: "src/orders.ts", line: 1 }),
      field(`${ORD}.id`, "id", ORD, { kind: "property", typeExpr: primitive("string"), file: "src/orders.ts", line: 2 }),
      field(`${ORD}.total`, "total", ORD, { kind: "property", typeExpr: promise(primitive("number")), file: "src/orders.ts", line: 3 }),
      type(SVC, "OrderService", TM, { file: "src/orders.ts", line: 5 }),
      method(at("get"), "get", SVC, { typeExpr: promise(named(ORD)), file: "src/orders.ts", line: 6 }),
      method(at("find"), "find", SVC, { params: [`${at("find")}#id`], typeExpr: promise({ k: "nullable", of: named(ORD) }), file: "src/orders.ts", line: 7 }),
      param(`${at("find")}#id`, "id", at("find"), primitive("string")),
      method(at("save"), "save", SVC, { params: [`${at("save")}#order`], typeExpr: promise(primitive("void")), file: "src/orders.ts", line: 8 }),
      param(`${at("save")}#order`, "order", at("save"), named(ORD)),
      method(at("wait"), "wait", SVC, { params: [`${at("wait")}#p`], typeExpr: primitive("void"), file: "src/orders.ts", line: 9 }),
      param(`${at("wait")}#p`, "p", at("wait"), promise(primitive("string"))),
      method(at("legacy"), "legacy", SVC, { typeExpr: named(BLUEBIRD, [named(ORD)]), file: "src/orders.ts", line: 10 }),
    ],
  };
  const readings: Readonly<Record<string, Reading>> = {
    [TM]: moduleReading(),
    [ORD]: typeReading("entity", { identity: "id" }),
    [SVC]: typeReading("applicationService"),
    ...Object.fromEntries(["get", "find", "save", "wait", "legacy"].map((name) => [at(name), operationReading({ name })])),
  };
  const { model, text } = lowered(toy, readings);

  it("a return, a parameter and a field: T; Promise<T | null> and Promise<void> as T | null and void are", () => {
    expect(text).toContain("total : decimal\n");
    expect(text).toContain("get() : Order :: ");
    expect(text).toContain('find(id : string) : opaque "Order?" :: ');
    expect(text).toContain("save(order : Order) :: ");
    expect(text).toContain("wait(p : string) :: ");
  });

  it("only the table's Promise: a library's own class of that name stays as the code writes it", () => {
    expect(text).toContain('legacy() : opaque "Promise<Order>" :: ');
  });

  it("drops nothing silently: the summary counts the types printed without their wrapper", () => {
    expect(model.summary.unwrapped).toEqual({ Promise: 5 });
    expect(formatSummary(model.summary)).toContain("printed without their asynchronous wrapper, asynchrony being no domain fact: 5 Promise.");
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });
});
