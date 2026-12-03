import type { EntityId } from "@codegraph/core";
import {
  condense,
  hasTrait,
  identityView,
  importGraph,
  sortIds,
  typeDependencyGraph,
  type CodeGraph,
  type View,
} from "@codegraph/analyzer";
import type { Level } from "./schema.js";
import type { UnitSet } from "./units.js";

/**
 * THE WALK ORDER. Every unit is explained after everything it depends on, so
 * its prompt can carry their explanations instead of their source:
 *
 *   operation → the operation units it calls (corpus calls only; a field
 *               access is context, never an ordering edge — fields are not units)
 *   type      → the types it depends on (the analyzer's type dependency graph),
 *               its operation units, and the types nested inside it
 *   module    → the modules it imports (the analyzer's import graph), its
 *               types, and the operation units it holds (M26: its functions, and
 *               the entries written inside them — never ordered under the
 *               function they are written in, whose local helpers they call). A parent PACKAGE is not a dependency of its children nor
 *               they of it: containment between modules is a namespace fact,
 *               not a "depends on" relation, so it never orders or merges.
 *   directory → (M27d, when the walk names the level) the module and directory
 *               units directly below it. Nothing else orders a directory and
 *               nothing depends on one, so it is never in a cycle and naming
 *               the level moves no other unit.
 *
 * ONE RULE AT EVERY LEVEL: a strongly connected group is ONE unit — mutually
 * recursive methods, a type cycle, mutually dependent packages — explained
 * together, its members listed on every record. Cross-level edges only point
 * downward (type → operation, module → type), so a unit never mixes levels.
 *
 * The condensation is acyclic; Kahn layering over it (dependencies first, ties
 * by component order) makes the sequence deterministic and lets a scheduler run
 * one layer's units concurrently.
 */

export interface Unit {
  /** The first member's id — unique, because an entity belongs to exactly one unit. */
  readonly id: string;
  readonly level: Level;
  /** Sorted; length ≥ 2 means a dependency cycle. */
  readonly members: readonly EntityId[];
  /** Unit ids this unit depends on, sorted. */
  readonly deps: readonly string[];
  /** 0 for a unit with no dependencies; 1 + max over deps otherwise. */
  readonly layer: number;
}

export interface WalkPlan {
  /** Dependencies first: `units[i].deps` all appear before index i. */
  readonly units: readonly Unit[];
  readonly layers: readonly (readonly Unit[])[];
  /** Entity id → the unit that carries it. */
  readonly unitOf: ReadonlyMap<EntityId, Unit>;
  /** Set on a walk turned over (`buildDownWalk`): its units' `deps` are what reaches them. Absent on the bottom-up walk. */
  readonly down?: DownOrder;
}

/** The dependency edges the walk orders by, per entity — exported so tests can inspect the raw graph. */
export function dependencyEdges(
  units: UnitSet,
  graph: CodeGraph,
  view: View = identityView,
): ReadonlyMap<EntityId, readonly EntityId[]> {
  const out = new Map<EntityId, Set<EntityId>>();
  const add = (from: EntityId, to: EntityId): void => {
    if (from === to) return;
    const bucket = out.get(from);
    if (bucket === undefined) out.set(from, new Set([to]));
    else bucket.add(to);
  };
  for (const id of units.operations.keys()) out.set(id, new Set());
  for (const id of units.types.keys()) out.set(id, new Set());
  for (const id of units.modules.keys()) out.set(id, new Set());
  for (const id of units.directories.keys()) out.set(id, new Set());

  for (const unit of units.operations.values()) {
    for (const call of unit.fact.invocations) {
      if (call.external) continue;
      const target = units.enclosingOperation(call.to);
      if (target !== undefined) add(unit.id, target);
    }
    // Containment, as a type holds its members: its type or module is asked after it (M26).
    if (unit.rule !== "member") add(unit.container, unit.id);
  }

  const typeDeps = typeDependencyGraph(graph, view);
  for (const [id, dossier] of units.types) {
    for (const edge of typeDeps.outgoing(id)) {
      if (!edge.selfLoop && units.types.has(edge.to)) add(id, edge.to);
    }
    for (const op of dossier.operations) if (units.operations.get(op.id)?.rule === "member") add(id, op.id);
    for (const child of graph.childrenOf(id)) {
      const entity = graph.entity(child);
      if (entity !== undefined && hasTrait(entity, "TType") && units.types.has(child)) add(id, child);
    }
  }

  const imports = importGraph(graph, view);
  for (const [id, module] of units.modules) {
    for (const edge of imports.outgoing(id)) {
      if (!edge.selfLoop && units.modules.has(edge.to)) add(id, edge.to);
    }
    for (const type of module.types) if (units.types.has(type)) add(id, type);
  }

  for (const [id, directory] of units.directories) for (const below of [...directory.modules, ...directory.directories]) add(id, below);

  return new Map([...out].map(([id, set]) => [id, sortIds([...set])]));
}

/** A binary min-heap of component indexes — Kahn's ready set with a deterministic pop. */
class MinHeap {
  readonly #items: number[] = [];
  get size(): number {
    return this.#items.length;
  }
  push(value: number): void {
    const items = this.#items;
    items.push(value);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((items[parent] ?? 0) <= (items[i] ?? 0)) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }
  pop(): number {
    const items = this.#items;
    const top = items[0] ?? 0;
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < items.length && (items[l] ?? 0) < (items[m] ?? 0)) m = l;
        if (r < items.length && (items[r] ?? 0) < (items[m] ?? 0)) m = r;
        if (m === i) break;
        [items[m], items[i]] = [items[i]!, items[m]!];
        i = m;
      }
    }
    return top;
  }
}

export function buildWalk(units: UnitSet, graph: CodeGraph, view: View = identityView): WalkPlan {
  const edges = dependencyEdges(units, graph, view);
  const nodes = sortIds([...edges.keys()]);
  const condensation = condense(nodes, (id) => edges.get(id) ?? []);
  const { components, successors } = condensation;

  // Kahn on the REVERSED condensation: a component is ready once every
  // component it depends on has been emitted.
  const pending = successors.map((s) => s.length);
  const dependents: number[][] = components.map(() => []);
  successors.forEach((succ, from) => {
    for (const to of succ) dependents[to]?.push(from);
  });
  const layerOf: number[] = components.map(() => 0);
  const ready = new MinHeap();
  pending.forEach((count, index) => {
    if (count === 0) ready.push(index);
  });
  const order: number[] = [];
  while (ready.size > 0) {
    const index = ready.pop();
    order.push(index);
    for (const dependent of dependents[index] ?? []) {
      layerOf[dependent] = Math.max(layerOf[dependent] ?? 0, (layerOf[index] ?? 0) + 1);
      pending[dependent] = (pending[dependent] ?? 0) - 1;
      if (pending[dependent] === 0) ready.push(dependent);
    }
  }
  if (order.length !== components.length) {
    throw new Error("insights: the condensation is not acyclic — this is a bug in the SCC step");
  }

  const unitIdOf = (index: number): string => components[index]?.[0] ?? "";
  const built: Unit[] = components.map((members, index) => {
    const first = members[0] ?? "";
    const level = units.levelOf(first);
    if (level === undefined) throw new Error(`insights: ${first} belongs to no unit level`);
    return {
      id: first,
      level,
      members,
      deps: sortIds((successors[index] ?? []).map(unitIdOf)),
      layer: layerOf[index] ?? 0,
    };
  });

  // Walk order: by layer, then by component order (= first member id).
  const ordered = order.map((index) => built[index]!);
  ordered.sort((a, b) => a.layer - b.layer || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const layers: Unit[][] = [];
  const unitOf = new Map<EntityId, Unit>();
  for (const unit of ordered) {
    (layers[unit.layer] ??= []).push(unit);
    for (const member of unit.members) unitOf.set(member, unit);
  }
  return { units: ordered, layers, unitOf };
}

// ---------------------------------------------------------------------------
// The order turned over (PLAN.md §25.6)
// ---------------------------------------------------------------------------

/**
 * How a down walk layers its units. `nearest`: a unit's layer is its distance
 * from a root, and it quotes the dependents nearer than itself; `all-callers`:
 * Kahn on the reversed condensation, every dependent in reach asked first.
 */
export const LAYERINGS = ["nearest", "all-callers"] as const;
export type Layering = (typeof LAYERINGS)[number];

/** What a down walk is laid out from: the root units and each unit's breadth-first distance (reach.ts measures them). */
export interface DownReach {
  /** The root unit ids. */
  readonly rootUnits: readonly string[];
  /** A unit's distance from the nearest root; undefined: not reached. */
  distance(unitId: string): number | undefined;
  /** Reached, and within the walk's bound. */
  within(unitId: string): boolean;
}

export interface DownInputs {
  readonly reach: DownReach;
  readonly layering: Layering;
  /** A unit with more dependents in reach than this is a hub and quotes none; undefined: no unit is a hub. */
  readonly maxDependents: number | undefined;
}

/** What the down order knows of one unit, beyond the `deps` it waits for and quotes. */
export interface DownUnit {
  /** An operation unit within the bound: only those wait, quote and are quoted. */
  readonly inReach: boolean;
  readonly distance: number | undefined;
  /** Its direct dependents in reach — the operations that call it — sorted. Empty out of reach. */
  readonly dependents: readonly string[];
  /** The dependents in reach it does not quote (`nearest`: as near the root as itself or farther), listed by signature. */
  readonly also: readonly string[];
  /** More dependents than `maxDependents`: it quotes none, lists none, and its fingerprint depends on none. */
  readonly hub: boolean;
  /** How many root units reach it through units in reach; counted for a hub only (its prompt says it), 0 otherwise. */
  readonly entries: number;
  /** The quoted units towards the nearest root, nearest first, each strictly nearer than the one before; stops at a hub. */
  readonly chain: readonly string[];
}

export interface DownOrder {
  readonly layering: Layering;
  readonly maxDependents: number | undefined;
  /** The root unit ids, sorted. */
  readonly roots: readonly string[];
  /** The bottom-up walk it was turned from: what a unit CALLS is read there. */
  readonly up: WalkPlan;
  readonly units: ReadonlyMap<string, DownUnit>;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The walk turned over: the same units and members as `up`, but a unit waits
 * for — and its `deps` name — the operations in reach that call it, so a layer
 * scheduler asks the surface first. Only operation units in reach take part;
 * every other unit waits for nothing and comes after them, as a filter-blind
 * plan still needs its hashes. It reads the reach it is handed and no selection.
 */
export function buildDownWalk(up: WalkPlan, inputs: DownInputs): WalkPlan {
  const { reach, layering, maxDependents } = inputs;
  const inReach = (unitId: string): boolean => up.unitOf.get(unitId)?.level === "operation" && reach.within(unitId);
  const callers = new Map<string, string[]>();
  for (const unit of up.units) {
    if (!inReach(unit.id)) continue;
    for (const dep of unit.deps) if (inReach(dep)) (callers.get(dep) ?? callers.set(dep, []).get(dep)!).push(unit.id);
  }
  const dependentsOf = (unitId: string): string[] => [...(callers.get(unitId) ?? [])].sort(byId);
  const distanceOf = (unitId: string): number => reach.distance(unitId) ?? Number.POSITIVE_INFINITY;
  const isHub = (unitId: string): boolean => maxDependents !== undefined && (callers.get(unitId)?.length ?? 0) > maxDependents;

  const quoted = new Map<string, string[]>();
  const layerOf = new Map<string, number>();
  if (layering === "nearest") {
    for (const unit of up.units) {
      if (!inReach(unit.id)) continue;
      const d = distanceOf(unit.id);
      quoted.set(unit.id, isHub(unit.id) ? [] : dependentsOf(unit.id).filter((dep) => distanceOf(dep) < d));
      layerOf.set(unit.id, d);
    }
  } else {
    // Reversed walk order: every caller of a unit comes after it bottom-up, so before it here.
    for (const unit of [...up.units].reverse()) {
      if (!inReach(unit.id)) continue;
      const deps = isHub(unit.id) ? [] : dependentsOf(unit.id);
      quoted.set(unit.id, deps);
      layerOf.set(unit.id, deps.reduce((layer, dep) => Math.max(layer, (layerOf.get(dep) ?? 0) + 1), 0));
    }
  }
  const after = 1 + Math.max(-1, ...layerOf.values());

  const chains = new Map<string, readonly string[]>();
  const chainOf = (unitId: string): readonly string[] => {
    const known = chains.get(unitId);
    if (known !== undefined) return known;
    const d = distanceOf(unitId);
    let next: string | undefined;
    for (const dep of quoted.get(unitId) ?? []) {
      const dd = distanceOf(dep);
      if (dd < d && (next === undefined || dd < distanceOf(next) || (dd === distanceOf(next) && dep < next))) next = dep;
    }
    const chain = next === undefined ? [] : [next, ...chainOf(next)];
    chains.set(unitId, chain);
    return chain;
  };
  const entriesOf = (unitId: string): number => {
    const roots = new Set(reach.rootUnits);
    const seen = new Set([unitId]);
    const queue = [unitId];
    let count = 0;
    for (let at = 0; at < queue.length; at += 1) {
      const next = queue[at] as string;
      if (roots.has(next)) count += 1;
      for (const caller of callers.get(next) ?? []) if (!seen.has(caller)) queue.push((seen.add(caller), caller));
    }
    return count;
  };

  const info = new Map<string, DownUnit>();
  const built = up.units.map((unit): Unit => {
    const within = inReach(unit.id);
    const deps = quoted.get(unit.id) ?? [];
    const hub = within && isHub(unit.id);
    const dependents = within ? dependentsOf(unit.id) : [];
    info.set(unit.id, {
      inReach: within,
      distance: reach.distance(unit.id),
      dependents,
      also: hub ? [] : dependents.filter((dep) => !deps.includes(dep)),
      hub,
      entries: hub ? entriesOf(unit.id) : 0,
      chain: within ? chainOf(unit.id) : [],
    });
    return { id: unit.id, level: unit.level, members: unit.members, deps, layer: layerOf.get(unit.id) ?? after };
  });
  built.sort((a, b) => a.layer - b.layer || byId(a.id, b.id));

  const layers: Unit[][] = [];
  const unitOf = new Map<EntityId, Unit>();
  for (const unit of built) {
    (layers[unit.layer] ??= []).push(unit);
    for (const member of unit.members) unitOf.set(member, unit);
  }
  const down: DownOrder = { layering, maxDependents, roots: [...reach.rootUnits].sort(byId), up, units: info };
  return { units: built, layers, unitOf, down };
}

/**
 * What an edit of one unit re-asks in a down walk: the unit and every unit
 * that quotes it, transitively — a quoted unit's fingerprint enters its
 * quoter's. A hub quotes nobody, so a cone that reaches one stops above it.
 * Sorted; just the unit on a bottom-up walk's plan, which this does not read.
 */
export function downCone(walk: WalkPlan, unitId: string): readonly string[] {
  const quoters = new Map<string, string[]>();
  for (const unit of walk.units) for (const dep of unit.deps) (quoters.get(dep) ?? quoters.set(dep, []).get(dep)!).push(unit.id);
  const seen = new Set([unitId]);
  const queue = [unitId];
  for (let at = 0; at < queue.length && walk.down !== undefined; at += 1) {
    for (const quoter of quoters.get(queue[at] as string) ?? []) if (!seen.has(quoter)) queue.push((seen.add(quoter), quoter));
  }
  return [...seen].sort(byId);
}
