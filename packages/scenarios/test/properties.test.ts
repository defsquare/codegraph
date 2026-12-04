import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Edge, Entity, Model } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries } from "@codegraph/analyzer";
import { buildBehaviour, crossesStorage, type BehaviourDocument } from "@codegraph/behaviour";
import { targetsOf, type ScenariosDocument } from "../src/index.js";
import { behaviourOf, MODEL } from "./fixture.js";

/**
 * THE CONTRACT WITH BH-5. A target is a rule on the request path, and "request
 * path" is the behaviour builder's reading, never restated here: for every
 * entry of every document, the rules `targetsOf` finds a path for are exactly
 * the entry's rules whose `where` is `request`. Checked on the fixture and on
 * random graphs built through `buildBehaviour`, with what a path must be.
 */

const all = (document: BehaviourDocument, entry: string): ScenariosDocument => {
  const result = targetsOf(document, { entry, fail: [], pass: [] });
  if ("error" in result) throw new Error(JSON.stringify(result.error));
  return result.document;
};

/** Every property of a target set that holds whatever the graph. */
function checkContract(document: BehaviourDocument): void {
  for (const entry of document.entries) {
    const scenarios = all(document, entry.id);
    const request = entry.rules.filter((rule) => rule.where === "request").map((rule) => rule.rule);
    expect(scenarios.targets.map((t) => t.rule).sort((a, b) => a - b), entry.id).toEqual([...request].sort((a, b) => a - b));
    expect(scenarios.stored).toBe(entry.rules.length - request.length);
    scenarios.targets.forEach((target, index) => {
      // before is the flow order up to this target; with nothing selected, every earlier target.
      expect(target.before).toEqual(scenarios.targets.slice(0, index).map((t) => t.rule));
      // The path is a chain of call steps from the entry, none above the holder crossing to storage.
      let from = entry.id;
      for (const step of target.path) {
        const steps = document.operations[from]!.steps;
        expect(crossesStorage(steps), `${from} crosses to storage above rule ${target.rule}`).toBe(false);
        expect(steps.some((s) => s.t === "call" && s.operation === step.operation && s.at.line === step.at.line && s.at.file === step.at.file)).toBe(true);
        from = step.operation;
      }
      expect(document.operations[from]!.steps.some((s) => s.t === "raise" && s.rule === target.rule)).toBe(true);
      expect(target.candidate === true).toBe(target.path.some((step) => step.via !== undefined || step.inferred === true));
    });
  }
}

describe("targets ↔ where", () => {
  it("holds on the fixture, with and without its exclusion", () => {
    checkContract(behaviourOf());
    checkContract(behaviourOf(undefined, []));
  });

  it("holds on random graphs: calls, cycles, raises and storage crossings in any order", () => {
    fc.assert(
      fc.property(arbitraryCorpus, (corpus) => {
        checkContract(documentOf(corpus));
      }),
      { numRuns: 300 },
    );
  });
});

describe("determinism", () => {
  const text = (document: BehaviourDocument): string =>
    document.entries.map((entry) => JSON.stringify(all(document, entry.id))).join("\n");

  it("two runs give the same bytes", () => {
    expect(text(behaviourOf())).toBe(text(behaviourOf()));
  });

  it("the order of the model's records changes no byte", () => {
    const expected = text(behaviourOf());
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: MODEL.entities.length, maxLength: MODEL.entities.length }), fc.array(fc.nat(), { minLength: MODEL.edges.length, maxLength: MODEL.edges.length }), (entityKeys, edgeKeys) => {
        const shuffled: Model = { ...MODEL, entities: shuffle(MODEL.entities, entityKeys), edges: shuffle(MODEL.edges, edgeKeys) };
        expect(text(behaviourOf(shuffled))).toBe(expected);
      }),
      { numRuns: 25 },
    );
  });
});

/** A permutation of `items` by a random key per item (ties keep their order). */
function shuffle<T>(items: readonly T[], keys: readonly number[]): T[] {
  return items.map((item, index) => ({ item, key: keys[index] ?? 0, index })).sort((a, b) => a.key - b.key || a.index - b.index).map(({ item }) => item);
}

// ---------------------------------------------------------------------------
// Random corpora: N operations, each with a sequence of steps.
// ---------------------------------------------------------------------------

type RandomStep = { readonly t: "call"; readonly to: number; readonly guarded: boolean } | { readonly t: "raise"; readonly error: number; readonly guarded: boolean } | { readonly t: "read" };
interface RandomCorpus {
  readonly operations: readonly (readonly RandomStep[])[];
  readonly entries: readonly number[];
}

const arbitraryCorpus: fc.Arbitrary<RandomCorpus> = fc.integer({ min: 2, max: 7 }).chain((n) =>
  fc.record({
    operations: fc.array(
      fc.array(
        fc.oneof(
          fc.record({ t: fc.constant("call" as const), to: fc.integer({ min: 0, max: n - 1 }), guarded: fc.boolean() }),
          fc.record({ t: fc.constant("raise" as const), error: fc.integer({ min: 0, max: 2 }), guarded: fc.boolean() }),
          fc.record({ t: fc.constant("read" as const) }),
        ),
        { maxLength: 5 },
      ),
      { minLength: n, maxLength: n },
    ),
    entries: fc.uniqueArray(fc.integer({ min: 0, max: n - 1 }), { minLength: 1, maxLength: 2 }),
  }),
);

const APP = "java:app";
const DB = "java:db/Db";
const at = (file: string, line: number) => ({ file, span: [line, line] as [number, number] });
const opId = (index: number): string => `${APP}/Op${index}.run`;
const fileOf = (index: number): string => `src/op${index}.java`;

function documentOf(corpus: RandomCorpus): BehaviourDocument {
  const entities: Entity[] = [
    { id: APP, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "app", isStub: false, definedIn: [] },
    { id: "java:db", kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "db", isStub: true, definedIn: [] },
    { id: DB, kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: "Db", parent: "java:db", isStub: true },
  ] as unknown as Entity[];
  for (let error = 0; error < 3; error++) {
    entities.push({ id: `${APP}/E${error}`, kind: "class", traits: ["TNamed", "TType", "TChildOf", "TSourceAnchor"], name: `E${error}`, parent: APP, isStub: false, anchor: at("src/errors.java", 10 * error + 1) } as unknown as Entity);
  }
  const edges: Edge[] = [];
  corpus.operations.forEach((steps, index) => {
    entities.push({ id: `${APP}/Op${index}`, kind: "class", traits: ["TNamed", "TType", "TChildOf", "TSourceAnchor", "TWithChildren"], name: `Op${index}`, parent: APP, isStub: false, anchor: at(fileOf(index), 1) } as unknown as Entity);
    entities.push({
      id: opId(index),
      kind: "method",
      traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"],
      name: "run",
      parent: `${APP}/Op${index}`,
      signature: "run",
      anchor: { file: fileOf(index), span: [2, 100] },
      parameters: [],
    } as unknown as Entity);
    steps.forEach((step, position) => {
      const line = 10 + 2 * position;
      const under = "guarded" in step && step.guarded ? { under: [{ k: "if", branch: "then", anchor: at(fileOf(index), line - 1), source: `guard${position}` }] } : {};
      if (step.t === "call") {
        if (step.to !== index) edges.push({ edge: "invocation", from: opId(index), to: opId(step.to), provenance: "declared", anchor: at(fileOf(index), line), ...under } as unknown as Edge);
      } else if (step.t === "raise") {
        edges.push({ edge: "throws", from: opId(index), to: `${APP}/E${step.error}`, provenance: "declared", anchor: at(fileOf(index), line), ...under } as unknown as Edge);
      } else {
        edges.push({ edge: "invocation", from: opId(index), to: DB, provenance: "declared", anchor: at(fileOf(index), line), member: "select" } as unknown as Edge);
      }
    });
  });
  const graph = buildGraph(loadModels({ schemaVersion: "1.2.0", lang: "java", extractor: { name: "random", version: "0" }, root: "random", entities, edges }, { sources: ["random"] }).union);
  const boundaries = parseBoundaries({
    kind: "codegraph.boundaries/1",
    inbound: { entries: Object.fromEntries(corpus.entries.map((index) => [opId(index), "inbound request"])) },
    outbound: { types: { Db: "database" }, effects: { Db: { "select*": "read" } } },
  });
  return buildBehaviour(graph, applyBoundaries(graph, boundaries), { name: "random", producer: "random 0" });
}
