import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { readModelFileSync, type Model } from "@codegraph/core";
import { buildGraph, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { CENSUS_BOUNDS, boundaryCensus, censusMaterial } from "../src/propose.js";
import { javaGraph } from "./fixture.js";

/**
 * THE CENSUSES (PLAN.md §25.3, BD-10): what `boundaries propose` shows a model
 * instead of code. Pure functions of the graph, each bounded (top N, the rest
 * counted as omitted) and ordered by count then name, so the same model gives
 * the same census whatever order its records come in.
 */

const ELIXIR = fileURLToPath(new URL("../../../fixtures/elixir/expected/model.jsonl", import.meta.url));

function elixirGraph(): CodeGraph {
  return buildGraph(loadModels(readModelFileSync(ELIXIR), { sources: ["fixtures/elixir"] }).union);
}

const names = (shown: readonly { name: string; count: number }[]): string[] => shown.map((entry) => `${entry.name} ${entry.count}`);

describe("the censuses on the Java fixture", () => {
  const census = boundaryCensus(javaGraph());

  it("annotations by use, supertypes by the uncalled operations below them, stubs by the edges that reach them", () => {
    expect(census.lang).toBe("java");
    expect(names(census.annotations.shown)).toEqual(["Override 7", "Audited 2", "Retention 1"]);
    expect(census.supertypes.shown.every((entry) => entry.count > 0)).toBe(true);
    const ledger = census.stubs.shown.find((stub) => stub.name === "LedgerClient");
    // 5 since the ancestor rule: LedgerAdapter's `super.post` is an edge to the stub.
    expect(ledger).toMatchObject({ count: 5, modules: ["com.megacorp.ledger"] });
    expect(names(ledger!.members.shown)).toEqual(["archive 2", "post 2", "AUDIT_TAG 1"]);
    expect(census.modules.shown.map((entry) => entry.name)).toContain("java.util");
  });

  it("uncalled operations by name, the types that hold them and their suffixes, each counting the operations a rule would take", () => {
    expect(census.uncalled).toBeGreaterThan(0);
    const total = (shown: readonly { count: number }[]): number => shown.reduce((sum, entry) => sum + entry.count, 0);
    expect(total(census.operations.shown) + census.operations.omittedCount).toBe(census.uncalled);
    expect(total(census.types.shown) + census.types.omittedCount).toBeLessThanOrEqual(census.uncalled);
    expect(census.suffixes.shown.every((entry) => entry.name.startsWith("*"))).toBe(true);
  });

  it("orders by count, then by name, and states what each bound left out", () => {
    for (const list of [census.annotations, census.supertypes, census.operations, census.types, census.suffixes, census.modules]) {
      const shown = list.shown;
      for (let i = 1; i < shown.length; i += 1) {
        const [a, b] = [shown[i - 1]!, shown[i]!];
        expect(a.count > b.count || (a.count === b.count && a.name < b.name), `${a.name} before ${b.name}`).toBe(true);
      }
    }
    const tight = boundaryCensus(javaGraph(), { ...CENSUS_BOUNDS, annotations: 1, members: 1 });
    expect(names(tight.annotations.shown)).toEqual(["Override 7"]);
    expect(tight.annotations.omitted).toBe(2);
    expect(tight.stubs.shown.find((stub) => stub.name === "LedgerClient")!.members).toMatchObject({ omitted: 2 });
  });
});

describe("the censuses on the Elixir fixture", () => {
  const census = boundaryCensus(elixirGraph());

  it("stubs carry their members as written (name/arity), and the wiring files are listed", () => {
    expect(census.lang).toBe("ex");
    const ets = census.stubs.shown.find((stub) => stub.name === "ets");
    expect(ets?.members.shown.map((member) => member.name).sort()).toEqual(["delete/2", "lookup/2", "new/2", "update_counter/4"]);
    expect(census.wiring.shown).toContain("lib/acme_order/application.ex");
    expect(census.annotations.shown).toEqual([]);
  });
});

describe("a census is a function of the model, not of its order", () => {
  it("the same census, and the same material, on any permutation of the entities and edges (property)", () => {
    const model = readModelFileSync(ELIXIR);
    const reference = boundaryCensus(elixirGraph());
    const material = censusMaterial(reference);
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: model.entities.length + model.edges.length, maxLength: model.entities.length + model.edges.length }), (keys) => {
        const shuffle = <T>(items: readonly T[], offset: number): T[] =>
          items
            .map((item, i) => ({ item, key: keys[offset + i] ?? 0, i }))
            .sort((a, b) => a.key - b.key || a.i - b.i)
            .map(({ item }) => item);
        const shuffled: Model = { ...model, entities: shuffle(model.entities, 0), edges: shuffle(model.edges, model.entities.length) };
        const census = boundaryCensus(buildGraph(loadModels(shuffled, { sources: ["fixtures/elixir"] }).union));
        expect(census).toEqual(reference);
        expect(censusMaterial(census)).toBe(material);
      }),
      { numRuns: 15 },
    );
  });

  it("refuses a union of several languages: a boundaries file has one", () => {
    const java = readModelFileSync(fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url)));
    const both = buildGraph(loadModels([java, readModelFileSync(ELIXIR)], { sources: ["java", "elixir"] }).union);
    expect(() => boundaryCensus(both)).toThrow(/one language/u);
  });
});
