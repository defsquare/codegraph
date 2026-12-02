import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Edge, type Entity, type Model } from "@codegraph/core";

import { buildGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { buildDomainFacts, domainFactsToJsonString, type ModuleFact } from "../src/index.js";

/**
 * M26: the invocables that stand in a MODULE — a function written at its top
 * level, one bound to a variable or a namespace member, a nameless one no
 * other invocable encloses — get a fact of their own, as a type's members do.
 * And the `standalone` option (the entries a boundaries file names) stands an
 * invocable apart from the one it is written in: its facts leave that one's.
 *
 *   module a.ts
 *     function f              calls C.m; writes C.p
 *       arrow f#2:10          calls C.m          (an entry, under the option)
 *         arrow f#3:12        calls g
 *       function helper       calls g            (named, nested: rolls into f)
 *     function g
 *     variable op
 *       arrow op#8:5          calls f
 *     arrow a.ts#10:1         calls g            (top-level, nameless)
 *     namespace NS
 *       function h
 *     class C
 *       method m              calls g
 *         arrow C.m#14:3      calls f            (an entry, under the option)
 *       property p
 *         arrow C.p#16:5      calls g            (a field's value: stays out)
 */

const MOD = "ts:a.ts";
const F = `${MOD}/f`;
const F_ARROW = `${MOD}/f#2:10`;
const F_INNER = `${MOD}/f#3:12`;
const HELPER = `${MOD}/f#fn:helper`;
const G = `${MOD}/g`;
const OP = `${MOD}/op`;
const OP_ARROW = `${MOD}/op#8:5`;
const TOP_ARROW = `${MOD}#10:1`;
const NS = `${MOD}/NS`;
const H = `${MOD}/NS.h`;
const C = `${MOD}/C`;
const M = `${MOD}/C.m`;
const M_ARROW = `${MOD}/C.m#14:3`;
const P = `${MOD}/C.p`;
const P_ARROW = `${MOD}/C.p#16:5`;

const INVOCABLE = ["TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];

function invocable(id: string, kind: string, parent: string, line: number, name?: string): Entity {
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
    anchor: { file: "a.ts", span: [line, line + 1] },
  } as unknown as Entity;
}

function holder(id: string, kind: string, parent: string, name: string, line: number): Entity {
  return {
    id,
    kind,
    traits: kind === "namespace" ? ["TNamed", "TWithChildren", "TChildOf", "TSourceAnchor"] : ["TNamed", "TStructural", "TTypedEntity", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name,
    parent,
    anchor: { file: "a.ts", span: [line, line] },
  } as unknown as Entity;
}

function call(from: string, to: string, line: number): Edge {
  return { edge: "invocation", from, to, provenance: "declared", anchor: { file: "a.ts", span: [line, line] } } as unknown as Edge;
}

function model(): Model {
  return {
    schemaVersion: "1.1.0",
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [
      { id: MOD, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "a.ts", definedIn: ["a.ts"], isStub: false },
      invocable(F, "function", MOD, 1, "f"),
      invocable(F_ARROW, "arrowFunction", F, 2),
      invocable(F_INNER, "arrowFunction", F_ARROW, 3),
      invocable(HELPER, "function", F, 5, "helper"),
      invocable(G, "function", MOD, 6, "g"),
      holder(OP, "variable", MOD, "op", 8),
      invocable(OP_ARROW, "arrowFunction", OP, 8),
      invocable(TOP_ARROW, "arrowFunction", MOD, 10),
      holder(NS, "namespace", MOD, "NS", 11),
      invocable(H, "function", NS, 11, "h"),
      {
        id: C,
        kind: "class",
        traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
        name: "C",
        isStub: false,
        parent: MOD,
        anchor: { file: "a.ts", span: [12, 18] },
      } as unknown as Entity,
      invocable(M, "method", C, 13, "m"),
      invocable(M_ARROW, "arrowFunction", M, 14),
      holder(P, "property", C, "p", 16),
      invocable(P_ARROW, "arrowFunction", P, 16),
    ],
    edges: [
      call(F, M, 1),
      call(F_ARROW, M, 2),
      call(F_INNER, G, 3),
      call(HELPER, G, 5),
      call(OP_ARROW, F, 8),
      call(TOP_ARROW, G, 10),
      call(M, G, 13),
      call(M_ARROW, F, 14),
      call(P_ARROW, G, 16),
    ],
  } as unknown as Model;
}

function graph(): ReturnType<typeof buildGraph> {
  return buildGraph(loadModels(model(), { sources: ["demo"] }).union);
}

function moduleOf(facts: { modules: readonly ModuleFact[] }): ModuleFact {
  const found = facts.modules.find((m) => m.id === MOD);
  if (found === undefined) throw new Error("no module fact");
  return found;
}

const calls = (fact: { invocations: readonly { to: string }[] } | undefined): string[] => (fact?.invocations ?? []).map((c) => c.to);

describe("buildDomainFacts: the operations that stand in a module (M26)", () => {
  const facts = buildDomainFacts(graph());
  const mod = moduleOf(facts);

  it("lists the invocables no type and no other invocable encloses, named or not, sorted by id", () => {
    expect(mod.operations?.map((op) => op.id)).toEqual([TOP_ARROW, H, F, G, OP_ARROW].sort());
  });

  it("rolls every nameless or nested invocable written inside one into its facts, in source order", () => {
    const f = mod.operations?.find((op) => op.id === F);
    expect(calls(f)).toEqual([M, M, G, G]);
    expect(f?.kind).toBe("function");
    expect(f?.name).toBe("f");
    expect(mod.operations?.find((op) => op.id === OP_ARROW)?.name).toBeUndefined();
  });

  it("leaves a type's dossier as it was: its direct members only, a field's value outside", () => {
    const c = facts.types.find((t) => t.id === C);
    expect(c?.operations.map((op) => op.id)).toEqual([M]);
    expect(calls(c?.operations[0])).toEqual([G, F]);
    expect(c !== undefined && "standalone" in c).toBe(false);
    expect("standalone" in mod).toBe(false);
  });

  it("counts them among the operations", () => {
    expect(facts.diagnostics.operations).toBe(6);
  });
});

describe("buildDomainFacts: an invocable the `standalone` option names stands apart (M26 S2)", () => {
  const facts = buildDomainFacts(graph(), { standalone: new Set([F_ARROW, M_ARROW, OP_ARROW, G, "ts:nowhere#1:1", OP]) });
  const mod = moduleOf(facts);

  it("takes its facts, and what is written inside it, out of the invocable around it", () => {
    expect(calls(mod.operations?.find((op) => op.id === F))).toEqual([M, G]);
    expect(calls(facts.types.find((t) => t.id === C)?.operations[0])).toEqual([G]);
  });

  it("lists it under its nearest container, sorted by id, with its own facts", () => {
    expect(mod.standalone?.map((op) => op.id)).toEqual([F_ARROW]);
    expect(calls(mod.standalone?.[0])).toEqual([M, G]);
    const c = facts.types.find((t) => t.id === C);
    expect(c?.standalone?.map((op) => op.id)).toEqual([M_ARROW]);
    expect(calls(c?.standalone?.[0])).toEqual([F]);
  });

  it("does not list twice what already stands, and ignores an id that is no invocable of the corpus", () => {
    expect(mod.operations?.map((op) => op.id)).toEqual([TOP_ARROW, H, F, G, OP_ARROW].sort());
    expect(facts.diagnostics.operations).toBe(8);
  });

  it("changes nothing when the option is empty", () => {
    expect(domainFactsToJsonString(buildDomainFacts(graph(), { standalone: new Set() }))).toBe(domainFactsToJsonString(buildDomainFacts(graph())));
  });
});

describe("buildDomainFacts: corpora with no invocable outside a type", () => {
  // Java packages hold types only; an Elixir `defmodule` is a module AND a type, its functions the type's members.
  it.each(["java", "elixir", "csharp"])("the %s fixture's facts carry no module operations and no standalone key", (lang) => {
    const path = fileURLToPath(new URL(`../../../fixtures/${lang}/expected/model.jsonl`, import.meta.url));
    const facts = buildDomainFacts(buildGraph(loadModels(readModelFileSync(path), { sources: [lang] }).union));
    const text = domainFactsToJsonString(facts);
    expect(facts.modules.some((mod) => mod.operations !== undefined)).toBe(false);
    expect(text.includes('"standalone"')).toBe(false);
  });
});
