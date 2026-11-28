import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildDomainFacts, identityView, type CodeGraph } from "@codegraph/analyzer";
import type { Edge, Entity } from "@codegraph/core";
import type { QuotedWalk } from "../src/context.js";
import { compileDefinition, parseWalkDefinition, WALK_DEFINITION_KIND, type WalkDefinitionJson } from "../src/definition.js";
import { buildDownWalk, buildWalk, downCone, type WalkPlan } from "../src/order.js";
import { planRun, type PlanEnv, type PlanOptions, type RunPlan } from "../src/plan.js";
import { REACHING_HEADING } from "../src/prompt.js";
import { memoryBook, type RecordSource } from "../src/records.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import type { WalkRecord } from "../src/schema.js";
import { resolveSelection } from "../src/selection.js";
import { createSourceReader, mapReader } from "../src/source.js";
import { collectUnits, type UnitSet } from "../src/units.js";
import { edge, graphOf, method, pkg, toySpeller, type } from "./fixture.js";

/**
 * A DOWN WALK THROUGH THE ENGINE (PLAN.md §25.6): plan.ts and run.ts schedule
 * the turned-over order as they schedule any; a unit's prompt shows what reaches
 * it; its fingerprint hashes the dependents it quotes, so an edit moves exactly
 * the cone below it, a hub stops the cascade, and a quoted walk's record moves
 * the quoting unit. A generic walk and a fake completer: no model is called.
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
const K = { kind: WALK_DEFINITION_KIND };
const P = "java:p";

/** A method whose source is a file of its own, so an edit of one moves one source. */
const own = (id: string, parent: string): Entity => method(id, parent, { anchor: { file: `${id.replace(/[^A-Za-z0-9]/gu, "_")}.java`, span: [1, 1] } });
const fileOf = (id: string): string => `${id.replace(/[^A-Za-z0-9]/gu, "_")}.java`;

interface Down {
  readonly graph: CodeGraph;
  readonly units: UnitSet;
  readonly up: WalkPlan;
  readonly walk: WalkPlan;
  readonly env: PlanEnv;
  readonly options: PlanOptions;
}

function downOf(graph: CodeGraph, definition: WalkDefinitionJson, files: ReadonlyMap<string, string>, quotes?: QuotedWalk): Down {
  const facts = buildDomainFacts(graph, { view: identityView });
  const units = collectUnits(graph, facts);
  const up = buildWalk(units, graph, identityView);
  const compiled = compileDefinition(parseWalkDefinition(definition));
  const spec = compiled.spec({ graph, view: identityView, units, walk: up });
  const selected = resolveSelection(compiled.selection, { graph, view: identityView, units, walk: up, spec });
  const down = compiled.down!;
  const walk = buildDownWalk(up, { reach: selected.reach!, layering: down.layering, maxDependents: down.maxDependents });
  const env: PlanEnv = {
    graph,
    facts,
    units,
    reader: createSourceReader(mapReader(files)),
    unitOf: walk.unitOf,
    speller: toySpeller(graph),
    spec,
    down: walk.down!,
    ...(quotes === undefined ? {} : { quotes }),
  };
  return { graph, units, up, walk, env, options: { ...OPTIONS, depth: compiled.context.depth, inScope: selected.inScope } };
}

const plan = (d: Down, records: RecordSource | ReadonlyMap<string, WalkRecord> = new Map()): RunPlan => planRun(d.walk, records, d.env, d.options);
const fingerprints = (p: RunPlan): Map<string, string> => new Map(p.steps.map((step) => [step.unit.id, step.fingerprint]));
const moved = (a: RunPlan, b: RunPlan): string[] => {
  const before = fingerprints(a);
  return [...fingerprints(b)].filter(([id, fp]) => before.get(id) !== fp).map(([id]) => id).sort();
};

// The hand example of down-order.test.ts: r → a → b ⇄ d, b → c, r → e → b, r → x, c → x.
const C = `${P}/C`;
const D = `${P}/D`;
const id = (name: string): string => (name === "d" ? `${D}.d()` : `${C}.${name}()`);
const NAMES = ["r", "a", "b", "c", "e", "x", "d"];
const hand = graphOf(
  [pkg(P), type(C, P), type(D, P), ...NAMES.map((n) => own(id(n), n === "d" ? D : C))],
  [["r", "a"], ["a", "b"], ["b", "c"], ["b", "d"], ["d", "b"], ["r", "e"], ["e", "b"], ["r", "x"], ["c", "x"]].map(([from, to]) => edge("invocation", id(from!), id(to!))),
);
const B = id("b");
const FILES = new Map(NAMES.map((n) => [fileOf(id(n)), `void ${n}() { /* ${n} */ }`]));
const edited = (name: string): Map<string, string> => new Map([...FILES, [fileOf(id(name)), `void ${name}() { /* edited */ }`]]);
const DOWN: WalkDefinitionJson = { ...K, name: "purpose", direction: "down", levels: ["operation"], roots: { id: id("r") } };

/** Answers every prompt with the unit's id in its description; records the prompts. */
function fake(walk: WalkPlan): Completer & { requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  const unitIdOf = (request: CompletionRequest): string => (request.user.split("\n")[0] ?? "").replace(/^# Unit: \w+ /u, "").replace(/ \(a cycle of .*$/u, "");
  const complete = (async (request: CompletionRequest) => {
    requests.push(request);
    const unitId = unitIdOf(request);
    const block = (member: string) => ({ answer: `Answer for ${member}.`, description: `Serves ${member}.`, confidence: 0.5 });
    const members = walk.unitOf.get(unitId)?.members ?? [unitId];
    const json = request.schemaName.endsWith("_cycle") ? { members: members.map((m) => ({ id: m, block: block(m) })) } : block(unitId);
    return { json, model: request.model };
  }) as Completer & { requests: CompletionRequest[] };
  complete.requests = requests;
  return complete;
}

const RUN = { maxScc: 1000, depth: 1, maxLines: 200, terms: 60 };

describe("a down walk runs through the engine, surface first", () => {
  it("asks every unit in reach after the dependents it quotes, whose descriptions its prompt shows; a second plan reuses all", async () => {
    const d = downOf(hand, { ...DOWN, context: { depth: 2 } }, FILES);
    const first = plan(d);
    expect(first.steps.filter((s) => s.status === "llm").map((s) => s.unit.id).sort()).toEqual([B, id("a"), id("c"), id("e"), id("r"), id("x")].sort());
    const complete = fake(d.walk);
    const result = await executeRun<WalkRecord>(first, d.env, new Map(), complete, { ...RUN, depth: 2 }, { concurrency: 2 });
    expect(result.failures).toEqual([]);
    const asked = complete.requests.map((r) => (r.user.split("\n")[0] ?? "").replace(/^# Unit: operation /u, "").replace(/ \(a cycle.*$/u, ""));
    // Every quoted dependent was asked before its unit.
    for (const unit of d.walk.units) for (const dep of unit.deps) expect(asked.indexOf(dep), `${dep} before ${unit.id}`).toBeLessThan(asked.indexOf(unit.id));
    const prompt = (unitId: string): string => complete.requests[asked.indexOf(unitId)]!.user;
    // c, at depth 2: b ⇄ d quoted, then the chain a, r farther up, root first.
    const c = prompt(id("c"));
    expect(c).toContain(`${REACHING_HEADING}\n- b [operation] (${B}): Serves ${B}.\n- d [operation] (${id("d")}): Serves ${id("d")}.\nFarther up, on the way from the nearest root (root first):\n- r [operation] (${id("r")}): Serves ${id("r")}.\n- a [operation] (${id("a")}): Serves ${id("a")}.`);
    // Its callee is shown by its facts and NOT EXPLAINED: this walk asks it later, and no walk is quoted.
    expect(c).toContain(`## What the dependencies do\n- x [operation] (${id("x")}): NOT EXPLAINED`);
    // x: r quoted, c listed by signature.
    const x = prompt(id("x"));
    expect(x).toContain(`- r [operation] (${id("r")}): Serves ${id("r")}.\nAlso reached from (not answered before this unit; by signature):\n- c [operation] (${id("c")}): \`\`\`\`\nc()\n\`\`\`\``);
    expect(prompt(id("r"))).toContain(`${REACHING_HEADING}\n(a root of this walk: no operation in reach calls it)`);
    // The system message turns the rules over.
    expect(complete.requests[0]!.system).toContain("What reaches this");
    const again = plan(d, new Map(result.records.map((r) => [r.id, r])));
    expect(again.estimates.calls).toBe(0);
  });
});

describe("the fingerprint, turned over", () => {
  it("a leaf edit moves one fingerprint; a root edit moves its cone", () => {
    const d = downOf(hand, DOWN, FILES);
    const base = plan(d);
    expect(moved(base, plan(downOf(hand, DOWN, edited("c"))))).toEqual([id("c")]);
    expect(moved(base, plan(downOf(hand, DOWN, edited("x"))))).toEqual([id("x")]);
    expect(moved(base, plan(downOf(hand, DOWN, edited("r"))))).toEqual(downCone(d.walk, id("r")));
    expect(downCone(d.walk, id("r"))).toEqual([B, id("a"), id("c"), id("e"), id("r"), id("x")].sort());
  });

  it("down to the bound: past it, nothing quotes and nothing moves", () => {
    const bounded: WalkDefinitionJson = { ...DOWN, reach: { maxDepth: 1 } };
    const base = plan(downOf(hand, bounded, FILES));
    expect(moved(base, plan(downOf(hand, bounded, edited("r"))))).toEqual([id("a"), id("e"), id("r"), id("x")].sort());
  });

  it("a hub's fingerprint moves with none of its callers, and its prompt counts them instead", async () => {
    const hubbed: WalkDefinitionJson = { ...DOWN, context: { maxDependents: 1 } };
    const d = downOf(hand, hubbed, FILES);
    const base = plan(d);
    // b ⇄ d is reached from a and e: a hub; x from r and c: a hub too.
    expect(moved(base, plan(downOf(hand, hubbed, edited("a"))))).toEqual([id("a")]);
    expect(moved(base, plan(downOf(hand, hubbed, edited("e"))))).toEqual([id("e")]);
    expect(moved(base, plan(downOf(hand, hubbed, edited("r"))))).toEqual([id("a"), id("e"), id("r")].sort());
    // Under b, c still quotes the hub: b's edit moves c.
    expect(moved(base, plan(downOf(hand, hubbed, edited("b"))))).toEqual([B, id("c")].sort());
    const complete = fake(d.walk);
    await executeRun<WalkRecord>(base, d.env, new Map(), complete, RUN, { concurrency: 1 });
    const prompt = complete.requests.find((r) => r.user.startsWith(`# Unit: operation ${B} `))!.user;
    expect(prompt).toContain(`${REACHING_HEADING}\nReached from 2 operations, under 1 entry: more than this walk quotes (1), so none is shown.`);
    expect(prompt).not.toContain("Serves");
  });

  it("an edit to a dependent listed by signature moves nothing unless the signature moves", () => {
    const base = plan(downOf(hand, DOWN, FILES));
    // c is listed under x by signature; c's body edit moves c alone (above), and a new signature moves x too.
    const renamed = graphOf(
      hand.union.models[0]!.entities.map((e) => (e.id === id("c") ? ({ ...e, signature: "c(int)" } as Entity) : e)),
      hand.union.models[0]!.edges,
    );
    expect(moved(base, plan(downOf(renamed, DOWN, FILES)))).toEqual([id("c"), id("x")].sort());
  });
});

// ---------------------------------------------------------------------------
// The cone against a naive oracle, on generated graphs with cycles
// ---------------------------------------------------------------------------

function callGraph(n: number, calls: readonly (readonly [number, number])[]): CodeGraph {
  const entities: Entity[] = [pkg(P)];
  for (let c = 0; c < 3; c += 1) entities.push(type(`${P}/K${c}`, P));
  for (let i = 0; i < n; i += 1) entities.push(own(`${P}/K${i % 3}.m${i}()`, `${P}/K${i % 3}`));
  const list: Edge[] = calls.filter(([from, to]) => from !== to).map(([from, to]) => edge("invocation", `${P}/K${from % 3}.m${from}()`, `${P}/K${to % 3}.m${to}()`));
  return graphOf(entities, list);
}
const mid = (i: number): string => `${P}/K${i % 3}.m${i}()`;

/**
 * Rounds over the EDGE LIST: a unit joins once a unit already in calls it, both in reach, the callee no hub — and,
 * under `nearest`, the caller strictly nearer a root. What an edit of `start` must move.
 */
function naiveCone(d: Down, start: string, layering: "nearest" | "all-callers", maxDependents: number): string[] {
  const unitOf = (entity: string): string | undefined => d.up.unitOf.get(entity)?.id;
  const info = (unitId: string) => d.walk.down!.units.get(unitId)!;
  const callers = new Map<string, Set<string>>();
  for (const e of d.graph.edges) {
    const from = unitOf(e.from);
    const to = unitOf(e.to);
    if (e.edge !== "invocation" || from === undefined || to === undefined || from === to) continue;
    if (!info(from).inReach || !info(to).inReach) continue;
    callers.set(to, (callers.get(to) ?? new Set()).add(from));
  }
  const cone = new Set([start]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of d.graph.edges) {
      const from = unitOf(e.from);
      const to = unitOf(e.to);
      if (from === undefined || to === undefined || !cone.has(from) || cone.has(to)) continue;
      if (!(callers.get(to)?.has(from) ?? false) || (callers.get(to)?.size ?? 0) > maxDependents) continue;
      if (layering === "nearest" && !(info(from).distance! < info(to).distance!)) continue;
      cone.add(to);
      grew = true;
    }
  }
  return [...cone].sort();
}

describe("an edit moves exactly its cone (property, against a naive oracle)", () => {
  it("under both layerings, bounds and hubs, on generated graphs with cycles", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 10 }).chain((n) =>
          fc.record({
            n: fc.constant(n),
            calls: fc.array(fc.tuple(fc.nat(n - 1), fc.nat(n - 1)), { maxLength: n * 3 }),
            roots: fc.uniqueArray(fc.nat(n - 1), { minLength: 1, maxLength: 2 }),
            maxDepth: fc.option(fc.nat(3), { nil: null }),
            layering: fc.constantFrom("nearest" as const, "all-callers" as const),
            maxDependents: fc.integer({ min: 1, max: 4 }),
            edit: fc.nat(n - 1),
          }),
        ),
        ({ n, calls, roots, maxDepth, layering, maxDependents, edit }) => {
          const graph = callGraph(n, calls);
          const files = new Map(Array.from({ length: n }, (_, i) => [fileOf(mid(i)), `void m${i}() {}`]));
          const definition: WalkDefinitionJson = {
            ...K,
            direction: "down",
            levels: ["operation"],
            trivial: "ask",
            layering,
            context: { maxDependents },
            roots: { any: roots.map((i) => ({ id: mid(i) })) },
            reach: { maxDepth },
          };
          const d = downOf(graph, definition, files);
          const after = plan(downOf(graph, definition, new Map([...files, [fileOf(mid(edit)), "void edited() {}"]])));
          const start = d.up.unitOf.get(mid(edit))!.id;
          expect(moved(plan(d), after)).toEqual(naiveCone(d, start, layering, maxDependents));
          expect(downCone(d.walk, start)).toEqual(naiveCone(d, start, layering, maxDependents));
        },
      ),
      { numRuns: 150 },
    );
  });
});

// ---------------------------------------------------------------------------
// context.quotes: another walk's answers, read only, hashed
// ---------------------------------------------------------------------------

const recordOf = (entity: string, fingerprint: string, description: string): WalkRecord =>
  ({ t: "i", id: entity, level: "operation", kind: "method", origin: "llm", block: { answer: description, description, confidence: 1 }, fingerprint }) as WalkRecord;

function quoted(records: readonly WalkRecord[]): QuotedWalk {
  const quoting = { quote: (r: { block: Record<string, unknown> }) => ({ description: String(r.block["description"] ?? ""), concept: undefined }) };
  return { walk: "explain", records: memoryBook(records, quoting) };
}

describe("context.quotes", () => {
  const QUOTING: WalkDefinitionJson = { ...DOWN, context: { quotes: "explain" } };
  const explained = [recordOf(id("x"), "fx", "Formats the receipt."), recordOf(id("c"), "fc", "Charges the card."), recordOf(id("a"), "fa", "Adds a line.")];

  it("the quoted walk's description of the unit and of its callees is in the prompt", async () => {
    const d = downOf(hand, QUOTING, FILES, quoted(explained));
    const complete = fake(d.walk);
    await executeRun<WalkRecord>(plan(d), d.env, new Map(), complete, RUN, { concurrency: 1 });
    const c = complete.requests.find((r) => r.user.startsWith(`# Unit: operation ${id("c")}`))!;
    expect(c.user).toContain(`## What the dependencies do\n- x [operation] (${id("x")}): Formats the receipt.`);
    expect(c.user).toContain(`## What the walk \`explain\` says\n- c [operation] (${id("c")}): Charges the card.`);
    expect(c.system).toContain("What the walk `explain` says");
    // A unit the quoted walk never answered is shown so.
    const r = complete.requests.find((q) => q.user.startsWith(`# Unit: operation ${id("r")}`))!;
    expect(r.user).toContain(`## What the walk \`explain\` says\n- r [operation] (${id("r")}): NOT EXPLAINED`);
  });

  it("the quoting unit's fingerprint moves when the quoted record's does — its own, or a callee's — and with nothing else", () => {
    const base = plan(downOf(hand, QUOTING, FILES, quoted(explained)));
    const swap = (entity: string, fingerprint: string) => explained.map((r) => (r.id === entity ? { ...r, fingerprint } : r));
    // c's own record: c moves, and b ⇄ d, which calls c and shows it — then c again, which quotes b.
    expect(moved(base, plan(downOf(hand, QUOTING, FILES, quoted(swap(id("c"), "fc2")))))).toEqual([B, id("c")].sort());
    // a's: a, and what quotes a (b ⇄ d, then c); r calls a and shows it, so r and its cone move too.
    expect(moved(base, plan(downOf(hand, QUOTING, FILES, quoted(swap(id("a"), "fa2")))))).toEqual(downCone(downOf(hand, QUOTING, FILES).walk, id("r")));
    // x is c's callee and r's: both quote it; and everything below r moves with r.
    expect(moved(base, plan(downOf(hand, QUOTING, FILES, quoted(swap(id("x"), "fx2")))))).toEqual(downCone(downOf(hand, QUOTING, FILES).walk, id("r")));
    // A new record where there was none moves too; the same fingerprint under other words moves nothing.
    expect(moved(base, plan(downOf(hand, QUOTING, FILES, quoted([...explained, recordOf(id("e"), "fe", "Enters.")]))))).toEqual(downCone(downOf(hand, QUOTING, FILES).walk, id("r")));
    expect(moved(base, plan(downOf(hand, QUOTING, FILES, quoted(explained.map((r) => ({ ...r, block: { ...r.block, description: "Other words." } }))))))).toEqual([]);
  });

  it("an up walk may quote another walk too: the unit and its callees, hashed alike", async () => {
    const UP: WalkDefinitionJson = { ...K, name: "review", levels: ["operation"], context: { quotes: "explain" } };
    const facts = buildDomainFacts(hand, { view: identityView });
    const units = collectUnits(hand, facts);
    const walk = buildWalk(units, hand, identityView);
    const compiled = compileDefinition(parseWalkDefinition(UP));
    const spec = compiled.spec({ graph: hand, view: identityView, units, walk });
    const envOf = (q: QuotedWalk): PlanEnv => ({ graph: hand, facts, units, reader: createSourceReader(mapReader(FILES)), unitOf: walk.unitOf, speller: toySpeller(hand), spec, quotes: q });
    const options = { ...OPTIONS, inScope: resolveSelection(compiled.selection, { graph: hand, view: identityView, units, walk, spec }).inScope };
    const base = planRun(walk, new Map(), envOf(quoted(explained)), options);
    const complete = fake(walk);
    await executeRun<WalkRecord>(base, envOf(quoted(explained)), new Map(), complete, RUN, { concurrency: 1 });
    const c = complete.requests.find((r) => r.user.startsWith(`# Unit: operation ${id("c")}`))!;
    expect(c.user).toContain(`## What the walk \`explain\` says\n- c [operation] (${id("c")}): Charges the card.\n- x [operation] (${id("x")}): Formats the receipt.`);
    const swapped = planRun(walk, new Map(), envOf(quoted(explained.map((r) => (r.id === id("x") ? { ...r, fingerprint: "fx2" } : r)))), options);
    // x itself, and its direct callers through their quote; then, up the walk, whatever depends on those.
    const movedIds = moved(base, swapped);
    expect(movedIds).toContain(id("x"));
    expect(movedIds).toContain(id("c"));
    expect(movedIds).toContain(id("r"));
  });
});
