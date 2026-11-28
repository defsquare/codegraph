import fc from "fast-check";
import { readModelFileSync, type Model } from "@codegraph/core";
import { applyBoundaries, buildDomainFacts, buildGraph, identityView, loadModels, parseBoundaries, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { definitionDigest, definitionToJson, definitionUsesBoundaries, compileDefinition, parseExplainFile, parseWalkDefinition, WalkDefinitionError } from "../src/definition.js";
import { buildWalk } from "../src/order.js";
import { boundarySample, sampleOrder } from "../src/sample.js";
import { resolveSelection, UNFILTERED_SELECTION } from "../src/selection.js";
import { collectUnits } from "../src/units.js";
import { EXPLAIN, FIXTURE, javaGraph } from "./fixture.js";
import { boundaryCensus } from "../src/propose.js";

/**
 * THE AUDIT'S SAMPLE (IN-14): N rows per inbound rule, by a hash of the ids.
 * The same on every run and on a shuffled model; a prefix as N grows; and a
 * definition key that, absent, moves no byte of an existing definition.
 */

/** Rules that find rows on the Java fixture: an annotation, and every uncalled operation's name. */
function rulesFor(graph: CodeGraph) {
  const names = boundaryCensus(graph).operations.shown.map((entry) => entry.name);
  return parseBoundaries({
    kind: "codegraph.boundaries/1",
    inbound: { annotations: { Override: "framework callback" }, types: { "*Order": "inbound request" }, operations: Object.fromEntries(names.map((name) => [name, "lifecycle"])) },
  });
}

function shuffled(model: Model, keys: readonly number[]): CodeGraph {
  const order = <T>(items: readonly T[], offset: number): T[] =>
    items.map((item, i) => ({ item, key: keys[(offset + i) % Math.max(1, keys.length)] ?? 0, i })).sort((a, b) => a.key - b.key || a.i - b.i).map(({ item }) => item);
  return buildGraph(loadModels({ ...model, entities: order(model.entities, 0), edges: order(model.edges, 7) }, { sources: ["fixtures/java"] }).union);
}

describe("the sample", () => {
  const graph = javaGraph();
  const boundaries = rulesFor(graph);
  const result = applyBoundaries(graph, boundaries);

  it("takes at most N distinct rows of each inbound rule, every one a row of that rule", () => {
    const sample = boundarySample(result, { perRule: 2 });
    expect(sample.rules.map((rule) => rule.rule)).toEqual(boundaries.rules.map((rule) => rule.name));
    for (const rule of sample.rules) {
      const rows = new Set(result.rowsOf(rule.rule).entries.map((row) => row.entry));
      expect(rule.ids.length).toBe(Math.min(2, rows.size));
      expect(rule.ids).toEqual(sampleOrder(rows).slice(0, 2));
      for (const id of rule.ids) expect(rows.has(id), id).toBe(true);
    }
    expect(sample.ids).toEqual(new Set(sample.rules.flatMap((rule) => rule.ids)));
  });

  it("is the same on two runs and on any permutation of the model's records (property)", () => {
    const reference = boundarySample(result, { perRule: 3 });
    expect(boundarySample(applyBoundaries(javaGraph(), rulesFor(javaGraph())), { perRule: 3 })).toEqual(reference);
    const model = readModelFileSync(FIXTURE);
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 64 }), (keys) => {
        const other = shuffled(model, keys);
        expect(boundarySample(applyBoundaries(other, rulesFor(other)), { perRule: 3 })).toEqual(reference);
      }),
      { numRuns: 10 },
    );
  });

  it("the sample of N is a prefix of the sample of N + 1, and the order a function of the ids alone (property)", () => {
    for (let n = 1; n < 6; n += 1) {
      const [small, large] = [boundarySample(result, { perRule: n }), boundarySample(result, { perRule: n + 1 })];
      small.rules.forEach((rule, i) => expect(large.rules[i]!.ids.slice(0, rule.ids.length)).toEqual(rule.ids));
    }
    fc.assert(
      fc.property(fc.uniqueArray(fc.string(), { maxLength: 20 }), (ids) => {
        expect(sampleOrder([...ids].reverse())).toEqual(sampleOrder(ids));
      }),
    );
  });
});

describe("the sample in a selection", () => {
  const graph = javaGraph();
  const facts = buildDomainFacts(graph);
  const units = collectUnits(graph, facts);
  const walk = buildWalk(units, graph);
  const result = applyBoundaries(graph, rulesFor(graph));
  const env = { graph, view: identityView, units, walk, spec: EXPLAIN, boundaries: result };

  it("asks exactly the units of the sampled entities", () => {
    const resolved = resolveSelection({ ...UNFILTERED_SELECTION, include: [{ type: "entry" }], sample: { perRule: 1 } }, env);
    const asked = walk.units.filter((unit) => resolved.standing(unit) === "selected").flatMap((unit) => unit.members);
    const sampled = boundarySample(result, { perRule: 1 }).ids;
    const members = new Set(walk.units.flatMap((unit) => unit.members));
    // A sampled entity that is no unit (an annotation type) is asked of no one; a lone cycle member brings its cycle.
    const expected = walk.units.filter((unit) => unit.members.some((id) => sampled.has(id))).flatMap((unit) => unit.members);
    expect([...sampled].filter((id) => members.has(id)).length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(expected));
  });

  it("needs a boundaries file", () => {
    const { boundaries: _, ...bare } = env;
    expect(() => resolveSelection({ ...UNFILTERED_SELECTION, sample: { perRule: 1 } }, bare).standing(walk.units[0]!)).toThrow(/boundaries file/u);
  });
});

describe("the definition key", () => {
  const base = { kind: "codegraph.walk/1", name: "audit", select: { entry: {} } };

  it("absent, it emits nothing and moves no digest", () => {
    const without = parseWalkDefinition(base);
    expect(without.sample).toBeUndefined();
    expect(Object.keys(definitionToJson(without))).not.toContain("sample");
    expect(definitionToJson(parseWalkDefinition({ kind: "codegraph.walk/1" }))).not.toHaveProperty("sample");
  });

  it("present, it round-trips, reads the boundaries file and is another walk", () => {
    const withSample = parseWalkDefinition({ ...base, sample: { perRule: 5 } });
    expect(withSample.sample).toEqual({ perRule: 5 });
    expect(parseWalkDefinition(definitionToJson(withSample))).toEqual(withSample);
    expect(definitionUsesBoundaries(withSample)).toBe(true);
    expect(definitionUsesBoundaries(parseWalkDefinition({ kind: "codegraph.walk/1" }))).toBe(false);
    expect(definitionDigest(withSample)).not.toBe(definitionDigest(parseWalkDefinition(base)));
    // The rows sampled are the file's: other rules, another walk, even with no selector reading the file.
    const bare = parseWalkDefinition({ kind: "codegraph.walk/1", sample: { perRule: 5 } });
    const [one, two] = [parseBoundaries({ operations: { main: "lifecycle" } }), parseBoundaries({ operations: { run: "temporal" } })];
    expect(definitionDigest(bare, one)).not.toBe(definitionDigest(bare, two));
    expect(compileDefinition(withSample).selection.sample).toEqual({ perRule: 5 });
    expect(compileDefinition(parseWalkDefinition(base)).selection).not.toHaveProperty("sample");
  });

  it("refuses what is not a positive count, and explain refuses it whole", () => {
    expect(() => parseWalkDefinition({ ...base, sample: { perRule: 0 } })).toThrow(WalkDefinitionError);
    expect(() => parseWalkDefinition({ ...base, sample: { perRule: 2, seed: 1 } })).toThrow(/seed/u);
    expect(() => parseExplainFile({ kind: "codegraph.walk/1", sample: { perRule: 2 } })).toThrow(/sample/u);
  });
});
