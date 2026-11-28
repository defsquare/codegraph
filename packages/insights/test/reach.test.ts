import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type Edge, type Entity } from "@codegraph/core";
import {
  applyBoundaries,
  buildDomainFacts,
  buildGraph,
  identityView,
  loadModels,
  parseBoundaries,
  type BoundaryResult,
  type CodeGraph,
  type Selector,
} from "@codegraph/analyzer";
import { compileDefinition, parseWalkDefinition, WALK_DEFINITION_KIND } from "../src/definition.js";
import { buildWalk, type Unit, type WalkPlan } from "../src/order.js";
import { planRun, type PlanEnv, type PlanOptions, type RunPlan } from "../src/plan.js";
import { unitReach, type RootsSpec } from "../src/reach.js";
import { UNFILTERED_SELECTION, priceDepths, priceSelection, resolveSelection, type Selection, type SelectionEnv } from "../src/selection.js";
import { createSourceReader, mapReader } from "../src/source.js";
import type { WalkSpec } from "../src/spec.js";
import { collectUnits } from "../src/units.js";
import { EXPLAIN, edge, graphOf, method, pkg, toySpeller, type } from "./fixture.js";

/**
 * REACH AS SELECTION (PLAN.md §25.5, docs/insights.md IN-11): the distance
 * against a naive breadth-first oracle over generated graphs with cycles; the
 * walk filter-blind under roots, depth and a boundaries file; the composition
 * with select, exclude and closure; the price of each depth; the budget that
 * spends nearest first. Fake data only: no model is called.
 */

const OPTIONS: PlanOptions = {
  models: { leaf: "leaf-model", rollup: "rollup-model" },
  depth: 1,
  maxLines: 200,
  maxScc: 1000,
  force: false,
  maxCalls: undefined,
  inScope: undefined,
  terms: 60,
};

interface Env extends SelectionEnv {
  readonly plan: PlanEnv;
}

function envOf(graph: CodeGraph, spec: WalkSpec = EXPLAIN, boundaries?: BoundaryResult): Env {
  const view = identityView;
  const facts = buildDomainFacts(graph, { view });
  const units = collectUnits(graph, facts);
  const walk = buildWalk(units, graph, view);
  const plan: PlanEnv = { graph, facts, units, reader: createSourceReader(mapReader(new Map())), unitOf: walk.unitOf, speller: toySpeller(graph), spec };
  return { graph, view, units, walk, spec, plan, ...(boundaries === undefined ? {} : { boundaries }) };
}

const select = (partial: Partial<Selection>): Selection => ({ ...UNFILTERED_SELECTION, ...partial });
const plan = (env: Env, options: Partial<PlanOptions> = {}): RunPlan => planRun(env.walk, new Map(), env.plan, { ...OPTIONS, ...options });
const statusOf = (p: RunPlan): Map<string, string> => new Map(p.steps.map((step) => [step.unit.id, step.status]));

// ---------------------------------------------------------------------------
// The distance, against an oracle written here
// ---------------------------------------------------------------------------

/** A corpus of `n` methods spread over three classes of one package, with the given calls (`dc`: a dynamic candidate). */
function callGraph(n: number, calls: readonly (readonly [number, number, boolean])[]): CodeGraph {
  const entities: Entity[] = [pkg("java:p")];
  for (let c = 0; c < 3; c += 1) entities.push(type(`java:p/C${c}`, "java:p"));
  for (let i = 0; i < n; i += 1) entities.push(method(`java:p/C${i % 3}.m${i}()`, `java:p/C${i % 3}`));
  const edges: Edge[] = calls
    .filter(([from, to]) => from !== to)
    .map(([from, to, dc]) => edge("invocation", `java:p/C${from % 3}.m${from}()`, `java:p/C${to % 3}.m${to}()`, dc ? "dynamic-candidate" : "declared"));
  return graphOf(entities, edges);
}

/** The oracle: rounds over the edge LIST (no adjacency, no queue) until nothing new is reached; then the minimum per unit. */
function naiveDistances(graph: CodeGraph, walk: WalkPlan, rootIds: readonly string[], via: "facts" | "candidates"): Map<string, number> {
  const rootUnits = walk.units.filter((unit) => unit.members.some((member) => rootIds.includes(member)));
  const reached = new Map<string, number>(rootUnits.flatMap((unit) => unit.members.map((member) => [member, 0] as const)));
  for (let round = 0; ; round += 1) {
    const next: string[] = [];
    for (const e of graph.edges) {
      if (e.edge !== "invocation" && e.edge !== "access") continue;
      if (via === "facts" && e.provenance !== "declared") continue;
      if (reached.get(e.from) === round && !reached.has(e.to) && !next.includes(e.to)) next.push(e.to);
    }
    if (next.length === 0) break;
    for (const id of next) reached.set(id, round + 1);
  }
  const byUnit = new Map<string, number>();
  for (const unit of walk.units) {
    const ds = unit.members.map((member) => reached.get(member)).filter((d): d is number => d !== undefined);
    if (ds.length > 0) byUnit.set(unit.id, Math.min(...ds));
  }
  return byUnit;
}

const corpusArb = fc.integer({ min: 2, max: 14 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    calls: fc.array(fc.tuple(fc.nat(n - 1), fc.nat(n - 1), fc.boolean()), { maxLength: n * 3 }),
    roots: fc.uniqueArray(fc.nat(n - 1), { minLength: 1, maxLength: 3 }),
    maxDepth: fc.option(fc.nat(4), { nil: undefined }),
    via: fc.constantFrom("facts" as const, "candidates" as const),
  }),
);

describe("the distance is breadth-first from the nearest root (property, against a naive oracle)", () => {
  it("every unit's distance, cycles included, and the bound on it", () => {
    fc.assert(
      fc.property(corpusArb, ({ n, calls, roots, maxDepth, via }) => {
        const graph = callGraph(n, calls);
        const env = envOf(graph);
        const rootIds = roots.map((i) => `java:p/C${i % 3}.m${i}()`);
        const selector: Selector = { type: "any", of: rootIds.map((id) => ({ type: "id", id })) };
        const measured = unitReach(env, selector, { maxDepth, via });
        const oracle = naiveDistances(graph, env.walk, rootIds, via);
        for (const unit of env.walk.units) {
          expect(measured.distance(unit.id), unit.id).toBe(oracle.get(unit.id));
          const d = oracle.get(unit.id);
          expect(measured.within(unit.id), unit.id).toBe(d !== undefined && (maxDepth === undefined || d <= maxDepth));
        }
        // A cycle is one unit at its nearest member's distance; root units are at 0.
        for (const id of measured.rootUnits) expect(measured.distance(id)).toBe(0);
        expect(measured.rootUnits).toEqual(env.walk.units.filter((unit) => unit.members.some((m) => rootIds.includes(m))).map((unit) => unit.id).sort());
      }),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------
// A chain to read by hand: r → a → b → c, and a cycle b ⇄ d
// ---------------------------------------------------------------------------

const P = "java:p";
const C = `${P}/C`;
const D = `${P}/D`;
const chain = graphOf(
  [pkg(P), type(C, P), type(D, P), method(`${C}.r()`, C), method(`${C}.a()`, C), method(`${C}.b()`, C), method(`${C}.c()`, C), method(`${D}.d()`, D), method(`${D}.lone()`, D)],
  [
    edge("invocation", `${C}.r()`, `${C}.a()`),
    edge("invocation", `${C}.a()`, `${C}.b()`),
    edge("invocation", `${C}.b()`, `${C}.c()`),
    edge("invocation", `${C}.b()`, `${D}.d()`),
    edge("invocation", `${D}.d()`, `${C}.b()`),
  ],
);
const CHAIN = envOf(chain);
const ROOT: Selector = { type: "id", id: `${C}.r()` };
const BD = CHAIN.walk.unitOf.get(`${C}.b()`)!;

const askedIds = (env: Env, selection: Selection): string[] => env.walk.units.filter(resolveSelection(selection, env).inScope).map((unit) => unit.id).sort();

describe("reach, read by hand", () => {
  it("distances: r 0, a 1, the cycle {b, d} 2, c 3; a type is at no distance; lone is unreached", () => {
    const measured = unitReach(CHAIN, ROOT);
    expect(BD.members).toEqual([`${C}.b()`, `${D}.d()`]);
    expect(CHAIN.walk.units.map((unit) => [unit.id, measured.distance(unit.id) ?? null])).toEqual(
      expect.arrayContaining([
        [`${C}.r()`, 0],
        [`${C}.a()`, 1],
        [BD.id, 2],
        [`${C}.c()`, 3],
        [`${D}.lone()`, null],
        [C, null],
        [P, null],
      ]),
    );
    expect(measured.deepest).toBe(3);
  });

  it("the composition: reach narrows rule 1's selection, exclude still wins, containers adds the type and module above", () => {
    const at = (maxDepth: number | undefined, extra: Partial<Selection> = {}) => askedIds(CHAIN, select({ roots: ROOT, reach: { maxDepth, via: "facts" }, ...extra }));
    expect(at(0)).toEqual([`${C}.r()`]);
    expect(at(1)).toEqual([`${C}.a()`, `${C}.r()`]);
    expect(at(2)).toEqual([`${C}.a()`, BD.id, `${C}.r()`].sort());
    expect(at(undefined)).toEqual([`${C}.a()`, BD.id, `${C}.c()`, `${C}.r()`].sort());
    // select narrows first (rule 1): only C's members may be asked; the cycle has one, so it is one of them.
    expect(at(undefined, { include: [{ type: "id", id: C }] })).toEqual([`${C}.a()`, BD.id, `${C}.c()`, `${C}.r()`].sort());
    // exclude wins over reach: one excluded member bars the cycle.
    expect(at(undefined, { exclude: [{ type: "id", id: `${D}.d()` }] })).toEqual([`${C}.a()`, `${C}.c()`, `${C}.r()`].sort());
    // containers: the types above the reached operations, and the package above them.
    expect(at(1, { closure: "containers" })).toEqual([`${C}.a()`, `${C}.r()`, C, P].sort());
    // dependencies follows every callee of what is asked: the bound with it.
    expect(at(1, { closure: "dependencies" })).toEqual([`${C}.a()`, BD.id, `${C}.c()`, `${C}.r()`].sort());
  });

  it("a unit past the bound is unreached, priced apart, and shown NOT EXPLAINED as skip-scope", () => {
    const resolved = resolveSelection(select({ roots: ROOT, reach: { maxDepth: 1, via: "facts" } }), CHAIN);
    expect(resolved.standing(BD)).toBe("unreached");
    expect(resolved.standing(CHAIN.walk.unitOf.get(`${D}.lone()`)!)).toBe("unreached");
    const price = priceSelection(resolved);
    expect(price.notWalked.unreached).toEqual({ operation: 1, type: 0, module: 0 });
    const statuses = statusOf(plan(CHAIN, { inScope: resolved.inScope }));
    expect(statuses.get(BD.id)).toBe("skip-scope");
    expect(statuses.get(`${C}.a()`)).toBe("llm");
  });

  it("a price without roots keeps its shape: no unreached key", () => {
    expect("unreached" in priceSelection(resolveSelection(select({}), CHAIN)).notWalked).toBe(false);
  });

  it("sources: the units nothing of their level depends on — the uncalled operations, the types and modules no other uses", () => {
    const measured = unitReach(CHAIN, "sources");
    // b ⇄ d makes C and D depend on each other: one type unit, named C.
    expect(CHAIN.walk.unitOf.get(D)?.id).toBe(C);
    expect(measured.rootUnits).toEqual([`${C}.r()`, `${D}.lone()`, C, P].sort());
  });

  it("reach without roots is refused, never ignored", () => {
    expect(() => resolveSelection(select({ reach: { maxDepth: 1, via: "facts" } }), CHAIN)).toThrow(/needs roots/u);
  });

  it("exports the root units and every distance for a top-down order", () => {
    const resolved = resolveSelection(select({ roots: ROOT, reach: { maxDepth: 2, via: "facts" } }), CHAIN);
    expect(resolved.reach?.rootUnits).toEqual([`${C}.r()`]);
    expect(resolved.reach?.distance(`${C}.c()`)).toBe(3);
    expect(resolved.reach?.within(`${C}.c()`)).toBe(false);
  });
});

describe("the price of each depth", () => {
  it("one plan per depth up to the bound, and the whole reach past it", () => {
    const selection = select({ roots: ROOT, reach: { maxDepth: 1, via: "facts" } });
    const rows = priceDepths(selection, CHAIN, (inScope) => plan(CHAIN, { inScope }))!;
    expect(rows.map((row) => [row.maxDepth, row.whole, row.asked, row.calls])).toEqual([
      [0, false, 1, 1],
      [1, false, 2, 2],
      [3, true, 4, 4],
    ]);
    // Each row is what a run at that bound plans: the bound's own plan, priced the same.
    const atOne = plan(CHAIN, { inScope: resolveSelection(selection, CHAIN).inScope });
    expect(rows[1]).toMatchObject({ calls: atOne.estimates.calls, promptTokens: atOne.estimates.promptTokens, completionTokens: atOne.estimates.completionTokens });
    for (let i = 1; i < rows.length; i += 1) expect(rows[i]!.promptTokens).toBeGreaterThanOrEqual(rows[i - 1]!.promptTokens);
  });

  it("unbounded: every depth to the deepest; a bound past the deepest stops there, with no whole-reach row", () => {
    expect(priceDepths(select({ roots: ROOT }), CHAIN, (inScope) => plan(CHAIN, { inScope }))!.map((row) => row.maxDepth)).toEqual([0, 1, 2, 3]);
    expect(priceDepths(select({ roots: ROOT, reach: { maxDepth: 9, via: "facts" } }), CHAIN, (inScope) => plan(CHAIN, { inScope }))!.map((row) => [row.maxDepth, row.whole])).toEqual([
      [0, false],
      [1, false],
      [2, false],
      [3, false],
    ]);
  });

  it("no roots, no table", () => {
    expect(priceDepths(select({}), CHAIN, (inScope) => plan(CHAIN, { inScope }))).toBeUndefined();
  });
});

describe("the budget follows distance", () => {
  const selection = select({ roots: ROOT });
  const resolved = resolveSelection(selection, CHAIN);

  it("with roots, skip-budget falls on the farthest units first", () => {
    const statuses = statusOf(plan(CHAIN, { inScope: resolved.inScope, maxCalls: 2, priority: resolved.priority }));
    expect([statuses.get(`${C}.r()`), statuses.get(`${C}.a()`), statuses.get(BD.id), statuses.get(`${C}.c()`)]).toEqual(["llm", "llm", "skip-budget", "skip-budget"]);
  });

  it("without roots, the budget is spent in walk order, exactly as before: the dependencies first", () => {
    const plain = plan(CHAIN, { inScope: resolveSelection(select({ include: [{ type: "kind", kind: "method" }] }), CHAIN).inScope, maxCalls: 2 });
    const statuses = statusOf(plain);
    expect([statuses.get(`${C}.c()`), statuses.get(`${D}.lone()`)]).toEqual(["llm", "llm"]);
    expect([statuses.get(BD.id), statuses.get(`${C}.a()`), statuses.get(`${C}.r()`)]).toEqual(["skip-budget", "skip-budget", "skip-budget"]);
    expect(resolveSelection(select({}), CHAIN).priority).toBeUndefined();
    // A priority with no budget changes nothing.
    expect(plan(CHAIN, { inScope: resolved.inScope, priority: resolved.priority }).steps).toEqual(plan(CHAIN, { inScope: resolved.inScope }).steps);
  });

  it("ties fall in walk order, and the calls never exceed the budget (property)", () => {
    fc.assert(
      fc.property(corpusArb, fc.nat(8), ({ n, calls, roots, maxDepth, via }, budget) => {
        const env = envOf(callGraph(n, calls));
        const rootIds = roots.map((i) => `java:p/C${i % 3}.m${i}()`);
        const r = resolveSelection(select({ roots: { type: "any", of: rootIds.map((id) => ({ type: "id", id })) }, reach: { maxDepth, via }, closure: "containers" }), env);
        const run = plan(env, { inScope: r.inScope, maxCalls: budget, priority: r.priority });
        expect(run.estimates.calls).toBeLessThanOrEqual(budget);
        const asked = run.steps.filter((step) => step.status === "llm").map((step) => r.priority!(step.unit));
        const skipped = run.steps.filter((step) => step.status === "skip-budget").map((step) => r.priority!(step.unit));
        // Nothing skipped is nearer than something asked.
        if (asked.length > 0 && skipped.length > 0) expect(Math.min(...skipped)).toBeGreaterThanOrEqual(Math.max(...asked));
        expect(plan(env, { inScope: r.inScope, maxCalls: budget, priority: r.priority }).steps).toEqual(run.steps);
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// Filter-blind: the walk does not depend on roots, depth or the boundaries file
// ---------------------------------------------------------------------------

function fixture(lang: string): CodeGraph {
  const path = fileURLToPath(new URL(`../../../fixtures/${lang}/expected/model.jsonl`, import.meta.url));
  return buildGraph(loadModels(readModelFileSync(path), { sources: [`fixtures/${lang}`] }).union);
}
const stack = (name: string) => parseBoundaries(JSON.parse(readFileSync(fileURLToPath(new URL(`../../../plugin/references/stacks/${name}.json`, import.meta.url)), "utf8")));

const CORPORA = (
  [
    ["java", "spring"],
    ["elixir", "phoenix"],
  ] as const
).map(([lang, table]) => {
  const graph = fixture(lang);
  const boundaries = applyBoundaries(graph, stack(table));
  return { lang, boundaries, env: envOf(graph, EXPLAIN, boundaries) };
});

/** The walk's own shape: units, members, dependencies, layers. */
const shapeOf = (p: RunPlan) => p.steps.map((step) => [step.unit.id, step.unit.members, step.unit.deps, step.unit.layer]);

/** Every unit whose dependency cone holds a unit the plan does not ask. */
function touched(walk: WalkPlan, skipped: ReadonlySet<string>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const unit of walk.units) if (unit.deps.some((dep) => skipped.has(dep) || out.has(dep))) out.add(unit.id);
  return out;
}

const rootsArb: fc.Arbitrary<RootsSpec> = fc.constantFrom<RootsSpec>(
  "sources",
  "entries",
  { type: "entry", kind: "unclassified" },
  { type: "kind", kind: "method" },
  { type: "name", glob: "*Order*" },
  { type: "module", glob: "**" },
);

describe.each(CORPORA)("$lang: the walk stays filter-blind (property)", ({ env }) => {
  const unfiltered = plan(env);

  it("units, cycles, layers and fingerprints move only through what a unit's cone leaves unasked", () => {
    fc.assert(
      fc.property(rootsArb, fc.option(fc.nat(5), { nil: undefined }), fc.constantFrom("facts" as const, "candidates" as const, "dispatch" as const), (roots, maxDepth, via) => {
        const resolved = resolveSelection(select({ roots, reach: { maxDepth, via } }), env);
        const bounded = plan(env, { inScope: resolved.inScope });
        expect(shapeOf(bounded)).toEqual(shapeOf(unfiltered));
        const skipped = new Set(bounded.steps.filter((step) => step.status === "skip-scope").map((step) => step.unit.id));
        const moved = touched(env.walk, skipped);
        for (const [i, step] of bounded.steps.entries()) {
          if (!moved.has(step.unit.id)) expect(step.fingerprint, step.unit.id).toBe(unfiltered.steps[i]!.fingerprint);
        }
        // The same asked set without roots: the same plan, byte for byte — reach is only a way to name the set.
        const asked = new Set(env.walk.units.filter(resolved.inScope).map((unit: Unit) => unit.id));
        expect(plan(env, { inScope: (unit) => asked.has(unit.id) }).steps).toEqual(bounded.steps);
      }),
      { numRuns: 25 },
    );
  });

  it("a definition's roots, reach and boundaries file enter no fingerprint", () => {
    const base = { kind: WALK_DEFINITION_KIND, name: "probe", prompt: { task: "Say what it does." } };
    const plain = compileDefinition(parseWalkDefinition(base));
    const reaching = compileDefinition(parseWalkDefinition({ ...base, roots: "entries", reach: { maxDepth: 2, via: "dispatch" } }), { boundaries: env.boundaries!.boundaries });
    const specOf = (compiled: typeof plain) => compiled.spec(env);
    const planOf = (spec: WalkSpec) => planRun(env.walk, new Map(), { ...env.plan, spec }, OPTIONS);
    expect(planOf(specOf(reaching)).steps).toEqual(planOf(specOf(plain)).steps);
    expect(reaching.digest).not.toBe(plain.digest);
  });
});
