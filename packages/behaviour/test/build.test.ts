import type { Edge, Entity } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, parseTerm, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { BEHAVIOUR_KIND, buildBehaviour, reachOf, type BehaviourDocument, type BehaviourStep } from "../src/index.js";

/**
 * `buildBehaviour`: the flows behind every classified entry point, turned
 * into one document — each operation's OWN steps once, the raise sites as
 * rules, an entry's rules sorted by whether storage stands between it and
 * them. A hand-built corpus, written as an extractor would write it:
 *
 *   Routes.complete (entry) → Service.complete
 *     → Port.load (a declaration; Adapter.load and the test double Fake.load implement it)
 *         Adapter.load: two reads of the database, then Mapper.hydrate, which raises Corrupt
 *     → raises NotFound
 *     → Helper.noop (calls nothing, decides nothing)
 *     → Order.complete: raises Refused("ORDER_ALREADY_COMPLETED", "…") under `if (this.state === 'done')`
 */

const APP = "java:app";
const at = (file: string, start: number, end = start) => ({ file, span: [start, end] as [number, number] });
const named = (id: string): string => id.split("/").pop()!.split(".").pop()!;

const module = (id: string, isStub = false): Entity =>
  ({ id, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: id.slice("java:".length), isStub, definedIn: [] }) as unknown as Entity;
const type = (id: string, parent: string, file: string, line: number): Entity =>
  ({ id, kind: "class", traits: ["TNamed", "TType", "TChildOf", "TSourceAnchor", "TWithChildren"], name: named(id), parent, isStub: false, anchor: at(file, line, line + 20) }) as unknown as Entity;
const stubType = (id: string, parent: string): Entity => ({ id, kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: named(id), parent, isStub: true }) as unknown as Entity;
const operation = (id: string, parent: string, anchor: ReturnType<typeof at>, extra: Record<string, unknown> = {}): Entity =>
  ({ id, kind: "method", traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters", "TMetrics"], name: named(id), parent, signature: named(id), anchor, parameters: [], metrics: { cyclomatic: 1 }, ...extra }) as unknown as Entity;
const field = (id: string, parent: string, declaredType: string): Entity =>
  ({ id, kind: "field", traits: ["TNamed", "TChildOf", "TStructural", "TTypedEntity"], name: named(id), parent, declaredType }) as unknown as Entity;
const parameter = (id: string, parent: string, declaredType: string): Entity =>
  ({ id, kind: "parameter", traits: ["TNamed", "TChildOf", "TTypedEntity"], name: named(id), parent, declaredType }) as unknown as Entity;
const call = (from: string, to: string, anchor: ReturnType<typeof at>, extra: Record<string, unknown> = {}): Edge => ({ edge: "invocation", from, to, provenance: "declared", anchor, ...extra }) as unknown as Edge;
const raise = (from: string, to: string, anchor: ReturnType<typeof at>, extra: Record<string, unknown> = {}): Edge => ({ edge: "throws", from, to, provenance: "declared", anchor, ...extra }) as unknown as Edge;
const implement = (from: string, to: string): Edge => ({ edge: "interfaceImplementation", from, to, provenance: "declared", anchor: at("src/x.ts", 1) }) as unknown as Edge;

const T = (name: string): string => `${APP}/${name}`;
const ROUTE = `${T("Routes")}.complete`;
const SERVICE = `${T("Service")}.complete`;
const DB = "java:db/Db";

const graph: CodeGraph = buildGraph(
  loadModels(
    {
      schemaVersion: "1.2.0",
      lang: "java",
      extractor: { name: "toy", version: "0.0.0" },
      root: "toy/orders",
      entities: [
        module(APP),
        module("java:db", true),
        stubType(DB, "java:db"),
        module("java:lang", true),
        stubType("java:lang/String", "java:lang"),
        type(T("Routes"), APP, "src/web/routes.ts", 1),
        type(T("Service"), APP, "src/app/service.ts", 1),
        type(T("Port"), APP, "src/domain/port.ts", 1),
        type(T("Adapter"), APP, "src/infra/adapter.ts", 1),
        type(T("Fake"), APP, "test/fake.ts", 1),
        type(T("Mapper"), APP, "src/infra/mapper.ts", 1),
        type(T("Helper"), APP, "src/app/helper.ts", 1),
        type(T("Order"), APP, "src/domain/order.ts", 1),
        type(T("Command"), APP, "src/domain/command.ts", 1),
        type(T("NotFound"), APP, "src/domain/errors.ts", 1),
        type(T("Refused"), APP, "src/domain/errors.ts", 30),
        type(T("Corrupt"), APP, "src/domain/errors.ts", 60),
        field(`${T("Command")}.id`, T("Command"), "java:lang/String"),
        field(`${T("Order")}.state`, T("Order"), "java:lang/String"),
        operation(ROUTE, T("Routes"), at("src/web/routes.ts", 10, 14), { parameters: [`${ROUTE}.command`], comments: ["Completes an order."] }),
        parameter(`${ROUTE}.command`, ROUTE, T("Command")),
        operation(SERVICE, T("Service"), at("src/app/service.ts", 20, 30), { metrics: { cyclomatic: 2 } }),
        operation(`${T("Port")}.load`, T("Port"), at("src/domain/port.ts", 3)),
        operation(`${T("Adapter")}.load`, T("Adapter"), at("src/infra/adapter.ts", 5, 12)),
        operation(`${T("Fake")}.load`, T("Fake"), at("test/fake.ts", 3, 5)),
        operation(`${T("Mapper")}.hydrate`, T("Mapper"), at("src/infra/mapper.ts", 4, 9), { metrics: { cyclomatic: 2 } }),
        operation(`${T("Helper")}.noop`, T("Helper"), at("src/app/helper.ts", 2)),
        operation(`${T("Order")}.complete`, T("Order"), at("src/domain/order.ts", 40, 46), { metrics: { cyclomatic: 2 } }),
      ],
      edges: [
        call(ROUTE, SERVICE, at("src/web/routes.ts", 12)),
        call(SERVICE, `${T("Port")}.load`, at("src/app/service.ts", 21)),
        raise(SERVICE, T("NotFound"), at("src/app/service.ts", 23)),
        call(SERVICE, `${T("Helper")}.noop`, at("src/app/service.ts", 24)),
        call(SERVICE, `${T("Order")}.complete`, at("src/app/service.ts", 25)),
        call(`${T("Adapter")}.load`, DB, at("src/infra/adapter.ts", 6), { member: "select" }),
        call(`${T("Adapter")}.load`, DB, at("src/infra/adapter.ts", 7), { member: "select" }),
        call(`${T("Adapter")}.load`, `${T("Mapper")}.hydrate`, at("src/infra/adapter.ts", 9)),
        call(`${T("Fake")}.load`, `${T("Mapper")}.hydrate`, at("test/fake.ts", 4)),
        raise(`${T("Mapper")}.hydrate`, T("Corrupt"), at("src/infra/mapper.ts", 6)),
        raise(`${T("Order")}.complete`, T("Refused"), at("src/domain/order.ts", 42), {
          arguments: [
            { name: "0", value: { k: "string", v: "ORDER_ALREADY_COMPLETED" } },
            { name: "1", value: { k: "string", v: "Order is already completed" } },
            { name: "2", value: { k: "unevaluated", source: "this.id" } },
          ],
          under: [{ k: "if", branch: "then", anchor: at("src/domain/order.ts", 41), source: "this.state === 'done'" }],
        }),
        implement(T("Adapter"), T("Port")),
        implement(T("Fake"), T("Port")),
      ],
    },
    { sources: ["toy"] },
  ).union,
);

const boundaries = applyBoundaries(
  graph,
  parseBoundaries({
    kind: "codegraph.boundaries/1",
    inbound: { entries: { [ROUTE]: "inbound request" } },
    outbound: { types: { Db: "database" }, effects: { Db: { "select*": "read" } } },
  }),
);

const build = (exclude: readonly string[] = ["file:test/**"]): BehaviourDocument =>
  buildBehaviour(graph, boundaries, { name: "toy/orders", producer: "toy 0.0.0", exclude: exclude.map((text) => ({ text, selector: parseTerm(text) })) });

const short = (id: string): string => id.replace(`${APP}/`, "");
const line = (document: BehaviourDocument, step: BehaviourStep): string =>
  step.t === "call"
    ? `call ${short(step.operation)}${step.via === undefined ? "" : ` via ${short(step.via)}`}`
    : step.t === "raise"
      ? `raise ${document.rules[step.rule]!.error}`
      : `exit ${step.system} ${step.effects.join("+")} ${step.members.join(",")} x${step.sites}`;
const stepsOf = (document: BehaviourDocument, id: string): string[] => document.operations[id]!.steps.map((step) => line(document, step));

describe("buildBehaviour", () => {
  const document = build();

  it("is a codegraph.behaviour/1 document that says what it was built from", () => {
    expect(document.kind).toBe(BEHAVIOUR_KIND);
    expect(document.corpus).toEqual({ name: "toy/orders", producer: "toy 0.0.0", excluded: ["file:test/**"] });
  });

  it("holds each operation's own steps once, in source order: a candidate for a declaration, consecutive crossings as one exit", () => {
    expect(stepsOf(document, ROUTE)).toEqual(["call Service.complete"]);
    expect(stepsOf(document, SERVICE)).toEqual(["call Adapter.load via Port.load", "raise NotFound", "call Order.complete"]);
    expect(stepsOf(document, `${T("Adapter")}.load`)).toEqual(["exit database read Db.select x2", "call Mapper.hydrate"]);
    expect(stepsOf(document, `${T("Order")}.complete`)).toEqual(["raise Refused"]);
  });

  it("leaves out an operation that calls nothing, raises nothing and does not branch, and counts the call", () => {
    expect(Object.keys(document.operations).sort()).toEqual([`${T("Adapter")}.load`, `${T("Mapper")}.hydrate`, `${T("Order")}.complete`, ROUTE, SERVICE].sort());
    expect(document.operations[SERVICE]!.elided).toBe(1);
    expect(document.operations[ROUTE]!.elided).toBe(0);
  });

  it("names an operation by its owner, groups it by its directory, and keeps what the model measured and wrote", () => {
    expect(document.operations[SERVICE]).toMatchObject({ name: "complete", owner: "Service", kind: "method", group: "src/app", cyclomatic: 2, at: { file: "src/app/service.ts", line: 20, endLine: 30 } });
    expect(document.operations[ROUTE]).toMatchObject({ comment: "Completes an order.", parameters: [{ name: "command", type: "Command" }] });
  });

  it("makes a rule of every raise site: the error, what the site writes, what it is written under", () => {
    expect(document.rules.map((rule) => [rule.id, rule.error, short(rule.operation), `${rule.at.file}:${rule.at.line}`, rule.group, rule.entries])).toEqual([
      [0, "NotFound", "Service.complete", "src/app/service.ts:23", "src/app", 1],
      [1, "Refused", "Order.complete", "src/domain/order.ts:42", "src/domain", 1],
      [2, "Corrupt", "Mapper.hydrate", "src/infra/mapper.ts:6", "src/infra", 1],
    ]);
    expect(document.rules[1]).toMatchObject({
      code: "ORDER_ALREADY_COMPLETED",
      message: "Order is already completed",
      arguments: ["ORDER_ALREADY_COMPLETED", "Order is already completed", "this.id"],
      under: [{ k: "if", branch: "then", source: "this.state === 'done'", line: 41 }],
    });
    expect(document.rules[0]).toMatchObject({ arguments: [], under: [] });
    expect(document.rules[0]).not.toHaveProperty("code");
  });

  it("describes the entry: its label and group, the rule that classified it, its rules by where they stand, its exits, its structures", () => {
    expect(document.entries).toHaveLength(1);
    const entry = document.entries[0]!;
    expect(entry).toMatchObject({ id: ROUTE, label: "Routes.complete", group: "src/web/routes", stimulus: "inbound request", rule: `inbound.entries:${ROUTE}`, comment: "Completes an order.", reach: 5 });
    expect(entry.rules).toEqual([
      { rule: 0, where: "request" },
      { rule: 1, where: "request" },
      { rule: 2, where: "stored" },
    ]);
    expect(entry.exits).toEqual([{ system: "database", effects: ["read"], operations: 1, members: ["Db.select"] }]);
    // Not Routes (nothing names the type the entry is written in), not Adapter and Mapper (the storage side).
    expect(entry.structures.map(short)).toEqual(["Command", "Helper", "Order", "Port", "Service"]);
  });

  it("describes the structures an entry names, with the fields the model holds", () => {
    expect(document.structures[T("Order")]).toEqual({ id: T("Order"), name: "Order", kind: "class", at: { file: "src/domain/order.ts", line: 1, endLine: 21 }, fields: [{ name: "state", type: "String" }] });
    expect(Object.keys(document.structures).map(short).sort()).toEqual(["Command", "Helper", "Order", "Port", "Service"]);
  });

  it("without the exclusion, shows the test double as a second candidate — and says nothing was left out", () => {
    const all = build([]);
    expect(all.corpus.excluded).toEqual([]);
    expect(stepsOf(all, SERVICE)).toEqual(["call Adapter.load via Port.load", "call Fake.load via Port.load", "raise NotFound", "call Order.complete"]);
  });

  it("lists the raise sites no entry reaches", () => {
    const orphan = buildGraph(
      loadModels(
        {
          schemaVersion: "1.2.0",
          lang: "java",
          extractor: { name: "toy", version: "0.0.0" },
          root: "toy",
          entities: [module(APP), type(T("Lonely"), APP, "src/lonely.ts", 1), type(T("Oops"), APP, "src/lonely.ts", 30), operation(`${T("Lonely")}.run`, T("Lonely"), at("src/lonely.ts", 4, 8))],
          edges: [raise(`${T("Lonely")}.run`, T("Oops"), at("src/lonely.ts", 6))],
        },
        { sources: ["toy"] },
      ).union,
    );
    const empty = buildBehaviour(orphan, applyBoundaries(orphan, parseBoundaries({ kind: "codegraph.boundaries/1" })), { name: "toy", producer: "toy 0.0.0" });
    expect(empty.entries).toEqual([]);
    expect(empty.rules).toEqual([]);
    expect(empty.unreached).toEqual([{ file: "src/lonely.ts", line: 6 }]);
  });

  it("reads `where` with the walk it exports: over the document's operations, reachOf gives each entry's rules back", () => {
    for (const all of [document, build([])]) {
      for (const entry of all.entries) {
        const reach = reachOf(entry.id, (id) => all.operations[id]?.steps);
        expect([...reach.rules].map(([rule, stored]) => ({ rule, where: stored ? "stored" : "request" })).sort((a, b) => a.rule - b.rule)).toEqual([...entry.rules].sort((a, b) => a.rule - b.rule));
        expect(reach.operations.size).toBe(entry.reach);
      }
    }
  });

  it("gives the same document whatever order the model lists its entities and edges in", () => {
    const union = loadModels(
      { schemaVersion: "1.2.0", lang: "java", extractor: { name: "toy", version: "0.0.0" }, root: "toy/orders", entities: [...graph.entities.values()].reverse(), edges: [...graph.edges].reverse() },
      { sources: ["toy"] },
    ).union;
    const reversed = buildGraph(union);
    const again = buildBehaviour(reversed, applyBoundaries(reversed, boundaries.boundaries), { name: "toy/orders", producer: "toy 0.0.0", exclude: [{ text: "file:test/**", selector: parseTerm("file:test/**") }] });
    expect(again).toEqual(document);
  });
});
