import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildDomainFacts, identityView, type CodeGraph, type Selector } from "@codegraph/analyzer";
import type { Edge, Entity } from "@codegraph/core";
import { buildDownWalk, buildWalk, downCone, type DownReach, type Layering, type WalkPlan } from "../src/order.js";
import { unitReach } from "../src/reach.js";
import { collectUnits } from "../src/units.js";
import { edge, graphOf, method, pkg, type } from "./fixture.js";

/**
 * THE ORDER TURNED OVER (PLAN.md §25.6): a second builder over the same units,
 * where a unit's `deps` are the units that REACH it — what it waits for and
 * quotes — so plan.ts and run.ts schedule layers as they always did. Hand
 * examples for both layerings and the hub rule, then the schedule property
 * over generated graphs with cycles.
 */

function upOf(graph: CodeGraph): WalkPlan {
  const facts = buildDomainFacts(graph, { view: identityView });
  return buildWalk(collectUnits(graph, facts), graph, identityView);
}

function reachOf(graph: CodeGraph, up: WalkPlan, roots: readonly string[], maxDepth?: number): DownReach {
  const selector: Selector = { type: "any", of: roots.map((id) => ({ type: "id", id })) };
  return unitReach({ graph, view: identityView, walk: up }, selector, { maxDepth, via: "facts" });
}

// r → a → b ⇄ d, b → c, r → e → b, r → x, c → x: x is called by a root and by the deepest unit.
const P = "java:p";
const C = `${P}/C`;
const D = `${P}/D`;
const id = (name: string): string => (name === "d" ? `${D}.d()` : `${C}.${name}()`);
const calls: readonly (readonly [string, string])[] = [
  ["r", "a"],
  ["a", "b"],
  ["b", "c"],
  ["b", "d"],
  ["d", "b"],
  ["r", "e"],
  ["e", "b"],
  ["r", "x"],
  ["c", "x"],
];
const handGraph = graphOf(
  [pkg(P), type(C, P), type(D, P), ...["r", "a", "b", "c", "e", "x"].map((n) => method(id(n), C)), method(id("d"), D)],
  calls.map(([from, to]) => edge("invocation", id(from), id(to))),
);
const B = id("b"); // the cycle {b, d} is one unit, its first member's id

describe("the down builder on a hand example", () => {
  const up = upOf(handGraph);
  const reach = reachOf(handGraph, up, [id("r")]);

  it("keeps the units and their members; only deps and layers change", () => {
    const down = buildDownWalk(up, { reach, layering: "nearest", maxDependents: undefined });
    expect(down.units.map((u) => [u.id, u.members]).sort()).toEqual(up.units.map((u) => [u.id, u.members]).sort());
    for (const [member, unit] of up.unitOf) expect(down.unitOf.get(member)?.id).toBe(unit.id);
    expect(down.down?.up).toBe(up);
    expect(down.down?.roots).toEqual([id("r")]);
  });

  it('"nearest": a unit\'s layer is its distance; it quotes the dependents nearer the root, and lists the others', () => {
    const down = buildDownWalk(up, { reach, layering: "nearest", maxDependents: undefined });
    const unit = (name: string) => down.unitOf.get(id(name))!;
    const info = (name: string) => down.down!.units.get(unit(name).id)!;
    expect(["r", "a", "e", "b", "c", "x"].map((n) => unit(n).layer)).toEqual([0, 1, 1, 2, 3, 1]);
    expect(unit("r").deps).toEqual([]);
    expect(unit("a").deps).toEqual([id("r")]);
    expect(unit("b").deps).toEqual([id("a"), id("e")]);
    expect(unit("c").deps).toEqual([B]);
    // x: r is nearer (quoted), c is deeper (also reached from, by signature).
    expect(unit("x").deps).toEqual([id("r")]);
    expect(info("x").also).toEqual([id("c")]);
    expect(info("x").dependents).toEqual([id("c"), id("r")]);
    // The chain to the nearest root, nearest first, through the quoted dependents.
    expect(info("c").chain).toEqual([B, id("a"), id("r")]);
    expect(info("r").chain).toEqual([]);
    // Not an operation, or not reached: waits for nothing, after every reached unit.
    const typeUnit = down.unitOf.get(C)!;
    expect(typeUnit.deps).toEqual([]);
    expect(typeUnit.layer).toBe(4);
    expect(down.down!.units.get(typeUnit.id)!.inReach).toBe(false);
  });

  it('"all-callers": every dependent in reach is asked first and quoted (Kahn on the reversed condensation)', () => {
    const down = buildDownWalk(up, { reach, layering: "all-callers", maxDependents: undefined });
    const unit = (name: string) => down.unitOf.get(id(name))!;
    expect(["r", "a", "e", "b", "c", "x"].map((n) => unit(n).layer)).toEqual([0, 1, 1, 2, 3, 4]);
    expect(unit("x").deps).toEqual([id("c"), id("r")]);
    expect(down.down!.units.get(unit("x").id)!.also).toEqual([]);
  });

  it("a bound keeps the units past it out of reach: nobody waits for them", () => {
    const down = buildDownWalk(up, { reach: reachOf(handGraph, up, [id("r")], 2), layering: "nearest", maxDependents: undefined });
    const info = (name: string) => down.down!.units.get(down.unitOf.get(id(name))!.id)!;
    expect(info("c").inReach).toBe(false);
    expect(down.unitOf.get(id("c"))!.deps).toEqual([]);
    // c no longer counts among x's dependents: it is past the bound.
    expect(info("x").dependents).toEqual([id("r")]);
    expect(info("x").also).toEqual([]);
  });

  it("a hub — more dependents in reach than maxDependents — quotes none and lists none", () => {
    const down = buildDownWalk(up, { reach, layering: "nearest", maxDependents: 1 });
    const hub = down.down!.units.get(B)!;
    expect(hub.hub).toBe(true);
    expect(hub.dependents).toEqual([id("a"), id("e")]);
    expect(down.unitOf.get(B)!.deps).toEqual([]);
    expect(hub.also).toEqual([]);
    expect(hub.chain).toEqual([]);
    // Reached from 2 operations, under 1 root: what its prompt says instead.
    expect(hub.entries).toBe(1);
    // x has two dependents too (r, c): a hub as well.
    expect(down.down!.units.get(id("x"))!.hub).toBe(true);
    // c quotes the hub; its chain stops there.
    expect(down.unitOf.get(id("c"))!.deps).toEqual([B]);
    expect(down.down!.units.get(id("c"))!.chain).toEqual([B]);
  });

  it("the cone of an edit: the unit and every unit that quotes it, transitively; a hub stops it", () => {
    const nearest = buildDownWalk(up, { reach, layering: "nearest", maxDependents: undefined });
    expect(downCone(nearest, id("r"))).toEqual([B, id("a"), id("c"), id("e"), id("r"), id("x")].sort());
    expect(downCone(nearest, id("c"))).toEqual([id("c")]);
    const hubbed = buildDownWalk(up, { reach, layering: "nearest", maxDependents: 1 });
    // b is a hub: it quotes nobody, so r's edit stops above it — but c quotes b, so c follows b, never r.
    expect(downCone(hubbed, id("r"))).toEqual([id("a"), id("e"), id("r")].sort());
    expect(downCone(hubbed, B)).toEqual([B, id("c")].sort());
  });
});

// ---------------------------------------------------------------------------
// The schedule property, on generated graphs with cycles
// ---------------------------------------------------------------------------

function callGraph(n: number, edges: readonly (readonly [number, number])[]): CodeGraph {
  const entities: Entity[] = [pkg(P)];
  for (let c = 0; c < 3; c += 1) entities.push(type(`${P}/K${c}`, P));
  for (let i = 0; i < n; i += 1) entities.push(method(`${P}/K${i % 3}.m${i}()`, `${P}/K${i % 3}`));
  const list: Edge[] = edges.filter(([from, to]) => from !== to).map(([from, to]) => edge("invocation", `${P}/K${from % 3}.m${from}()`, `${P}/K${to % 3}.m${to}()`));
  return graphOf(entities, list);
}

const corpusArb = fc.integer({ min: 2, max: 14 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    edges: fc.array(fc.tuple(fc.nat(n - 1), fc.nat(n - 1)), { maxLength: n * 3 }),
    roots: fc.uniqueArray(fc.nat(n - 1), { minLength: 1, maxLength: 3 }),
    maxDepth: fc.option(fc.nat(4), { nil: undefined }),
    layering: fc.constantFrom<Layering>("nearest", "all-callers"),
    maxDependents: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
  }),
);

describe("every quoted dependent precedes its unit in the schedule (property)", () => {
  it("under both layerings, with cycles, bounds and hubs", () => {
    fc.assert(
      fc.property(corpusArb, ({ n, edges, roots, maxDepth, layering, maxDependents }) => {
        const graph = callGraph(n, edges);
        const up = upOf(graph);
        const reach = reachOf(graph, up, roots.map((i) => `${P}/K${i % 3}.m${i}()`), maxDepth);
        const down = buildDownWalk(up, { reach, layering, maxDependents });
        const at = new Map(down.units.map((unit, i) => [unit.id, i]));
        const callers = new Map<string, Set<string>>();
        for (const unit of up.units) for (const dep of unit.deps) callers.set(dep, (callers.get(dep) ?? new Set()).add(unit.id));
        const inReach = (unitId: string): boolean => up.unitOf.get(unitId)?.level === "operation" && reach.within(unitId);
        expect(down.units.length).toBe(up.units.length);
        for (const unit of down.units) {
          const info = down.down!.units.get(unit.id)!;
          for (const dep of unit.deps) {
            // Asked first: earlier in the walk order, in a strictly lower layer.
            expect(at.get(dep)!).toBeLessThan(at.get(unit.id)!);
            expect(down.unitOf.get(dep)!.layer).toBeLessThan(unit.layer);
          }
          const dependents = [...(callers.get(unit.id) ?? [])].filter(inReach).sort();
          expect(info.inReach).toBe(inReach(unit.id));
          expect(info.dependents).toEqual(info.inReach ? dependents : []);
          expect(info.hub).toBe(info.inReach && maxDependents !== undefined && dependents.length > maxDependents);
          if (!info.inReach || info.hub) {
            expect(unit.deps).toEqual([]);
            expect(info.also).toEqual([]);
            continue;
          }
          if (layering === "all-callers") {
            expect(unit.deps).toEqual(dependents);
            expect(info.also).toEqual([]);
          } else {
            const d = reach.distance(unit.id)!;
            expect(unit.layer).toBe(d);
            expect(unit.deps).toEqual(dependents.filter((dep) => reach.distance(dep)! < d));
            expect(info.also).toEqual(dependents.filter((dep) => reach.distance(dep)! >= d));
          }
          // The chain walks quoted dependents, strictly nearer each step.
          let previous = unit.id;
          for (const next of info.chain) {
            expect(down.unitOf.get(previous)!.deps).toContain(next);
            expect(reach.distance(next)!).toBeLessThan(reach.distance(previous)!);
            previous = next;
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
