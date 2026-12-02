import { describe, expect, it } from "vitest";
import type { Edge, Entity } from "@codegraph/core";
import { applyBoundaries, buildDomainFacts, identityView, parseBoundaries } from "@codegraph/analyzer";
import { contextPackFor } from "../src/context.js";
import { buildWalk } from "../src/order.js";
import { heldUnitsChange, planRun } from "../src/plan.js";
import { renderPrompts } from "../src/prompt.js";
import { unitReach } from "../src/reach.js";
import { collectUnits, standaloneEntries } from "../src/units.js";
import { createSourceReader } from "../src/source.js";
import { EXPLAIN, graphOf, javaGraph, prepared } from "./fixture.js";

/**
 * M26: a functional codebase's operations are module-level functions and the
 * nameless handlers handed to a framework. The walk sees both:
 *
 *   module app.ts
 *     function createApp      registers two handlers
 *       arrow createApp#2:15  a local helper              (rolls into createApp)
 *       arrow createApp#3:20  calls completeSession, the helper  (an entry, by the boundaries file)
 *         arrow #4:9          calls Session.complete      (written inside the entry: rolls into it)
 *       arrow createApp#7:20  calls helper                (not an entry: rolls into createApp)
 *     function completeSession  calls Session.complete
 *     function helper
 *     variable completeOp
 *       arrow completeOp#12:30  calls completeSession     (nothing named encloses it: stands alone)
 *     class Session
 *       method complete       calls helper
 */

const MOD = "ts:app.ts";
const CREATE = `${MOD}/createApp`;
const RENDER = `${MOD}/createApp#2:15`;
const ENTRY = `${MOD}/createApp#3:20`;
const INNER = `${MOD}/createApp#4:9`;
const OTHER = `${MOD}/createApp#7:20`;
const USE_CASE = `${MOD}/completeSession`;
const HELPER = `${MOD}/helper`;
const OP_VAR = `${MOD}/completeOp`;
const OP = `${MOD}/completeOp#12:30`;
const SESSION = `${MOD}/Session`;
const COMPLETE = `${MOD}/Session.complete`;

const INVOCABLE = ["TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];

function fn(id: string, kind: string, parent: string, line: number, name?: string): Entity {
  return {
    id,
    kind,
    traits: name === undefined ? INVOCABLE : ["TNamed", ...INVOCABLE],
    ...(name === undefined ? {} : { name }),
    signature: `${name ?? ""}()`,
    isStub: false,
    parent,
    parameters: [],
    localVariables: [],
    anchor: { file: "app.ts", span: [line, line + 1] },
  } as unknown as Entity;
}

function call(from: string, to: string, line: number): Edge {
  return { edge: "invocation", from, to, provenance: "declared", anchor: { file: "app.ts", span: [line, line] } } as unknown as Edge;
}

function corpus() {
  return graphOf(
    [
      { id: MOD, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "app.ts", definedIn: ["app.ts"], isStub: false } as unknown as Entity,
      fn(CREATE, "function", MOD, 1, "createApp"),
      fn(RENDER, "arrowFunction", CREATE, 2),
      fn(ENTRY, "arrowFunction", CREATE, 3),
      fn(INNER, "arrowFunction", ENTRY, 4),
      fn(OTHER, "arrowFunction", CREATE, 7),
      fn(USE_CASE, "function", MOD, 9, "completeSession"),
      fn(HELPER, "function", MOD, 10, "helper"),
      { id: OP_VAR, kind: "variable", traits: ["TNamed", "TStructural", "TTypedEntity", "TWithChildren", "TChildOf", "TSourceAnchor"], name: "completeOp", parent: MOD, anchor: { file: "app.ts", span: [12, 12] } } as unknown as Entity,
      fn(OP, "arrowFunction", OP_VAR, 12),
      {
        id: SESSION,
        kind: "class",
        traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
        name: "Session",
        isStub: false,
        parent: MOD,
        anchor: { file: "app.ts", span: [14, 18] },
      } as unknown as Entity,
      fn(COMPLETE, "method", SESSION, 15, "complete"),
    ],
    [
      call(INNER, COMPLETE, 4),
      call(ENTRY, USE_CASE, 3),
      call(ENTRY, RENDER, 5),
      call(OTHER, HELPER, 7),
      call(USE_CASE, COMPLETE, 9),
      call(OP, USE_CASE, 12),
      call(COMPLETE, HELPER, 15),
    ],
    "ts",
  );
}

const BOUNDARIES = parseBoundaries({
  kind: "codegraph.boundaries/1",
  name: "toy",
  lang: "ts",
  inbound: { entries: { [ENTRY]: "inbound request", [OP]: "inbound request" } },
});

/** The walk's inputs as the CLI builds them: the file applied first, its entries standing on their own. */
function built(withBoundaries: boolean) {
  const graph = corpus();
  const boundaries = withBoundaries ? applyBoundaries(graph, BOUNDARIES) : undefined;
  const standalone = boundaries === undefined ? undefined : standaloneEntries(graph, boundaries);
  const facts = buildDomainFacts(graph, standalone === undefined ? {} : { standalone });
  const units = collectUnits(graph, facts, standalone === undefined ? {} : { standalone });
  const walk = buildWalk(units, graph);
  return { graph, facts, units, walk, boundaries, standalone };
}

describe("collectUnits: what stands in a module is an operation unit (M26)", () => {
  const { units } = built(false);

  it("makes every module-level function and every nameless invocable nothing named encloses a unit", () => {
    expect([...units.operations.keys()]).toEqual([OP, CREATE, HELPER, COMPLETE, USE_CASE].sort());
    expect(units.operations.get(USE_CASE)?.typeId).toBeUndefined();
    expect(units.operations.get(USE_CASE)?.container).toBe(MOD);
    expect(units.operations.get(COMPLETE)?.typeId).toBe(SESSION);
    expect(units.operations.get(COMPLETE)?.container).toBe(SESSION);
    expect(units.heldBy(MOD)).toEqual([OP, CREATE, HELPER, USE_CASE].sort());
    expect(units.heldBy(SESSION)).toEqual([]);
  });

  it("rolls a nameless invocable written inside a named one into it", () => {
    expect(units.enclosingOperation(ENTRY)).toBe(CREATE);
    expect(units.enclosingOperation(INNER)).toBe(CREATE);
    expect(units.operations.get(CREATE)?.fact.invocations.map((c) => c.to)).toEqual([USE_CASE, COMPLETE, RENDER, HELPER]);
  });

  it("names a nameless unit after its nearest named ancestor, its kind and its line; a named one after itself", () => {
    expect(units.operations.get(OP)?.label).toBe("completeOp › arrowFunction (line 12)");
    expect(units.operations.get(USE_CASE)?.label).toBe("completeSession");
    expect(units.operations.get(COMPLETE)?.label).toBeUndefined();
  });

  it("never templates a function that no type holds", () => {
    expect(units.operations.get(HELPER)?.template).toBeUndefined();
  });
});

describe("collectUnits: an entry the boundaries file names stands on its own (M26 S2)", () => {
  const { units, standalone } = built(true);

  it("reads the entries a rule classified, keeping the invocables only", () => {
    expect([...(standalone ?? [])].sort()).toEqual([OP, ENTRY].sort());
  });

  it("makes it a unit of its module, out of the operation it is written in, with what is written inside it", () => {
    expect(units.operations.get(ENTRY)?.container).toBe(MOD);
    expect(units.heldBy(CREATE)).toEqual([]);
    expect(units.heldBy(MOD)).toEqual([OP, CREATE, ENTRY, HELPER, USE_CASE].sort());
    expect(units.enclosingOperation(INNER)).toBe(ENTRY);
    expect(units.operations.get(ENTRY)?.fact.invocations.map((c) => c.to)).toEqual([USE_CASE, COMPLETE, RENDER]);
    expect(units.operations.get(CREATE)?.fact.invocations.map((c) => c.to)).toEqual([HELPER]);
    expect(units.operations.get(ENTRY)?.label).toBe("createApp › arrowFunction (line 3)");
  });
});

describe("the walk over module operations", () => {
  it("orders a use case before its callers and a function or an entry before its module, an entry apart from the function it is written in", () => {
    const { walk } = built(true);
    const at = new Map(walk.units.map((u, i) => [u.id, i]));
    const before = (a: string, b: string): void => expect(at.get(a) ?? Infinity).toBeLessThan(at.get(b) ?? -Infinity);
    before(HELPER, COMPLETE);
    before(COMPLETE, USE_CASE);
    before(USE_CASE, ENTRY);
    // The entry calls a helper its registering function declares: it is asked after that function, in no cycle with it.
    before(CREATE, ENTRY);
    before(ENTRY, MOD);
    before(CREATE, MOD);
    before(SESSION, MOD);
    expect(walk.unitOf.get(MOD)?.deps).toEqual([OP, CREATE, ENTRY, HELPER, SESSION, USE_CASE].sort());
    expect(walk.unitOf.get(CREATE)?.deps).toEqual([HELPER]);
    expect(walk.unitOf.get(ENTRY)?.members).toEqual([ENTRY]);
  });

  it("shows a module its functions and its entries as parts; no type for a function", () => {
    const { graph, facts, units, walk } = built(true);
    const reader = createSourceReader(() => undefined);
    const env = { graph, facts, units, reader, unitOf: walk.unitOf, speller: { words: () => [], ranked: () => [] }, spec: EXPLAIN };
    const plan = planRun(walk, new Map(), env, { models: { leaf: "m", rollup: "m" }, depth: 1, maxLines: 50, maxScc: 8, force: false, maxCalls: undefined, inScope: undefined, terms: 20 });
    const packOf = (id: string) => contextPackFor(walk.unitOf.get(id)!, { ...env, records: { fingerprint: () => undefined, summary: () => undefined, words: () => undefined, size: () => 0 }, depth: 1, maxLines: 50, terms: 20 });
    expect(packOf(MOD).members[0]?.parts.map((p) => p.id)).toEqual([SESSION, ...[OP, CREATE, ENTRY, HELPER, USE_CASE].sort()]);
    expect(packOf(CREATE).members[0]?.parts).toEqual([]);
    expect(packOf(CREATE).dependencies.map((d) => d.id)).toEqual([HELPER]);
    expect(packOf(ENTRY).dependencies.map((d) => d.id)).toEqual([COMPLETE, CREATE, USE_CASE].sort());
    const user = renderPrompts(packOf(ENTRY), 8)[0]?.user ?? "";
    expect(user).toContain("### arrowFunction `createApp › arrowFunction (line 3)` (ts:app.ts/createApp#3:20) — in module app.ts");
    expect(renderPrompts(packOf(MOD), 8)[0]?.user ?? "").toContain("Types and functions in this module, as already explained:");
    expect(plan.steps.find((s) => s.unit.id === USE_CASE)?.status).toBe("llm");
  });

  it("roots a walk at the entries and reaches the use case and the domain method from them", () => {
    const { graph, units, walk, boundaries } = built(true);
    const reach = unitReach({ graph, view: identityView, walk, ...(boundaries === undefined ? {} : { boundaries }) }, "entries");
    expect(reach.rootUnits).toEqual([OP, ENTRY].sort());
    expect(reach.distance(USE_CASE)).toBe(1);
    expect(reach.distance(COMPLETE)).toBe(2);
    expect(reach.distance(CREATE)).toBeUndefined();
    expect(units.operations.has(INNER)).toBe(false);
  });
});

describe("compatibility: a corpus with no invocable outside a type", () => {
  it("plans the Java fixture's units exactly as before: every one a type's direct member, nothing held", () => {
    const { facts, units } = prepared(javaGraph());
    for (const unit of units.operations.values()) {
      expect(unit.typeId).toBe(unit.container);
      expect(unit.label).toBeUndefined();
    }
    for (const id of [...units.types.keys(), ...units.modules.keys()]) expect(units.heldBy(id)).toEqual([]);
    expect(units.operations.size).toBe(facts.types.flatMap((t) => t.operations.filter((o) => o.kind !== "lambda")).length);
  });
});

describe("heldUnitsChange: what the M26 units change for a store written before them", () => {
  const plan = (built: ReturnType<typeof builtWith>, records: ReadonlyMap<string, string>) =>
    planRun(built.walk, { fingerprint: (id) => records.get(id), summary: () => undefined, words: () => undefined, size: () => records.size }, built.env, { models: { leaf: "m", rollup: "m" }, depth: 1, maxLines: 50, maxScc: 8, force: false, maxCalls: undefined, inScope: undefined, terms: 20 });
  const builtWith = (withBoundaries: boolean) => {
    const b = built(withBoundaries);
    return { ...b, env: { graph: b.graph, facts: b.facts, units: b.units, reader: createSourceReader(() => undefined), unitOf: b.walk.unitOf, speller: { words: () => [], ranked: () => [] }, spec: EXPLAIN } };
  };

  it("counts the units that are no type's member, the entries among them, and the records it replaces", () => {
    const with2 = builtWith(true);
    // A store from before M26: a record, under another fingerprint, for each type member, type and module.
    const old = new Map<string, string>([[COMPLETE, "old"], [SESSION, "old"], [MOD, "old"]]);
    const change = heldUnitsChange(plan(with2, old), with2.units, { fingerprint: (id) => old.get(id) });
    expect(change).toEqual({ added: 5, standalone: 1, fresh: 5, replaced: 3 });
  });

  it("replaces nothing on their account once a run has recorded the new units", () => {
    const with2 = builtWith(true);
    const after = new Map<string, string>([[COMPLETE, "edited since"], [SESSION, "old"], [MOD, "old"], ...[OP, CREATE, ENTRY, HELPER, USE_CASE].map((id) => [id, "m26"] as const)]);
    expect(heldUnitsChange(plan(with2, after), with2.units, { fingerprint: (id) => after.get(id) })).toEqual({ added: 5, standalone: 1, fresh: 0, replaced: 0 });
  });

  it("is nothing on the Java fixture, whatever the store holds", () => {
    const java = prepared(javaGraph());
    const walk = buildWalk(java.units, java.graph);
    const env = { graph: java.graph, facts: java.facts, units: java.units, reader: createSourceReader(() => undefined), unitOf: walk.unitOf, speller: { words: () => [], ranked: () => [] }, spec: EXPLAIN };
    const javaPlan = planRun(walk, new Map(), env, { models: { leaf: "m", rollup: "m" }, depth: 1, maxLines: 50, maxScc: 8, force: false, maxCalls: undefined, inScope: undefined, terms: 20 });
    expect(heldUnitsChange(javaPlan, java.units, { fingerprint: () => "x" })).toEqual({ added: 0, standalone: 0, fresh: 0, replaced: 0 });
  });
});
