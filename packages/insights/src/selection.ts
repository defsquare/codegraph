import type { EntityId } from "@codegraph/core";
import { compileSelector, folderFor, type BoundaryResult, type CodeGraph, type Selector, type SelectorMatcher, type View } from "@codegraph/analyzer";
import type { Unit, WalkPlan } from "./order.js";
import { trivialKindOf, type RunPlan } from "./plan.js";
import { UNBOUNDED_REACH, unitReach, type ReachBound, type RootsSpec, type UnitReach } from "./reach.js";
import { boundarySample, type SampleSpec } from "./sample.js";
import { LEVELS, type ByLevel, type Level } from "./schema.js";
import type { WalkSpec } from "./spec.js";
import type { UnitSet } from "./units.js";

/**
 * THE SELECTION (PLAN.md §22.3): which units a walk ASKS. The walk itself is
 * filter-blind — units, order and fingerprints are built over the whole model
 * (`buildWalk`, `collectUnits` know nothing of this file) — and a selection
 * resolves to the `inScope` predicate `planRun` has always taken. What it
 * leaves out is `skip-scope`, the existing status with its existing meaning.
 *
 *   1. An ENTITY is selected when it, its NEAREST containing type or its
 *      nearest containing module matches an include (none = everything) and
 *      none of the three matches an exclude. Nearest, not transitive: a
 *      sub-package and a nested type are their own nearest containers.
 *   2. A UNIT is asked only if its level is in `levels`.
 *   3. A cycle is one unit. Include and exclude are both existential over its
 *      members — one selected member selects it (as `--scope` always did), one
 *      excluded member bars it — and exclude wins: asking the cycle would ask
 *      the excluded member, and half a cycle is never asked.
 *   4. Closure adds, to the selected units, the LEAST set that makes its
 *      property hold: `dependencies` — every dependency of an asked unit that
 *      may be asked is asked; `containers` — every type, module and directory
 *      unit above an asked unit that may be asked is asked; `all` — both, a
 *      fixed point.
 *      "May be asked" is never overridden: closure adds no unit outside
 *      `levels`, none with an excluded member, no trivial member under
 *      `trivial: "skip"`, and walks no dependency edge THROUGH such a unit
 *      (its dependents see it NOT EXPLAINED, so nothing asked would quote what
 *      lies behind it). Containers are reached directly, not stepwise: the
 *      module above an operation is added even when the type between is not.
 *   5. Not asked = `skip-scope`, decided by `planRun`, unchanged.
 *
 * `trivial`: a trivial member (units.ts) is not asked under `"skip"`. A spec
 * that TEMPLATES trivial members takes them out of the filter's reach: they
 * are never `skip-scope`, so they are counted apart and never "added".
 *
 * REACH (PLAN.md §25.5, IN-11) narrows rule 1's selection before closure: a
 * unit selected by rules 1–3 that is farther than `reach.maxDepth` from the
 * `roots` (reach.ts) — or not reached at all — is `unreached`. Unreached is
 * not barred: closure may add it back (`containers` brings the type and module
 * above a reached operation; `dependencies` every callee, the bound with it).
 * The order is: include/exclude per entity (1), levels (2), cycles (3),
 * `trivial`, reach, then closure (4); exclude wins over all of them.
 */

export const CLOSURES = ["none", "dependencies", "containers", "all"] as const;
export type Closure = (typeof CLOSURES)[number];

export const TRIVIAL_POLICIES = ["skip", "ask"] as const;
export type TrivialPolicy = (typeof TRIVIAL_POLICIES)[number];

export interface Selection {
  /** Selectors an entity must match (rule 1); several are ANY of them; empty = everything. */
  readonly include: readonly Selector[];
  /** Selectors no entity may match (rule 1); several are ANY of them. Exclude always wins. */
  readonly exclude: readonly Selector[];
  readonly levels: readonly Level[];
  readonly closure: Closure;
  readonly trivial: TrivialPolicy;
  /** Where breadth-first distance is measured from; undefined: no reach, every selected unit stays selected. */
  readonly roots?: RootsSpec;
  /** The bound on that distance; undefined with `roots`: the whole reach, along facts. Never without `roots`. */
  readonly reach?: ReachBound;
  /** IN-14: only the entities of N sampled rows per inbound rule may be selected (sample.ts); undefined: no sample. Needs the boundaries. */
  readonly sample?: SampleSpec;
}

/** Everything, every level (a directory unit exists only when the walk names it), no closure, trivial members asked: `planRun` with this plans as with no predicate. */
export const UNFILTERED_SELECTION: Selection = Object.freeze({
  include: Object.freeze([]),
  exclude: Object.freeze([]),
  levels: LEVELS,
  closure: "none",
  trivial: "ask",
});

/** What a selection is resolved against — the walk's own graph, units and order. */
export interface SelectionEnv {
  readonly graph: CodeGraph;
  /** The view the selectors are compiled under: the walk's, so an edge term sees the edges the walk sees. */
  readonly view: View;
  readonly units: UnitSet;
  readonly walk: WalkPlan;
  /** Only whether it templates trivial members is read. */
  readonly spec: WalkSpec;
  /** `applyBoundaries` of the walk's graph: what the `entry`, `outbound` and `rule` terms read (absent: they are an error). */
  readonly boundaries?: BoundaryResult;
}

/** Why a unit is or is not selected before closure; the first that holds, in this order. */
export const UNIT_STANDINGS = ["outside-levels", "excluded", "trivial", "unselected", "unreached", "selected"] as const;
export type UnitStanding = (typeof UNIT_STANDINGS)[number];

/** May closure add it? Not when it is outside `levels`, excluded, or a skipped trivial member. */
const BARRED: ReadonlySet<UnitStanding> = new Set(["outside-levels", "excluded", "trivial"]);

export interface ResolvedSelection {
  readonly selection: Selection;
  readonly walk: WalkPlan;
  /** Rule 1 on any entity: it, its nearest type or module matches an include, and none of them an exclude. */
  selects(id: EntityId): boolean;
  /** Rule 1's exclude half: it, its nearest type or its nearest module matches an exclude. */
  excludes(id: EntityId): boolean;
  /** Rules 1–3, levels and `trivial`, before closure. */
  standing(unit: Unit): UnitStanding;
  /** The spec templates it: no call, never `skip-scope`, outside every count of the price. */
  templated(unit: Unit): boolean;
  /** The type, module and directory units above it — its operations' type, the types it is nested in, their modules, the directories those are written in; never a parent package. */
  containersOf(unit: Unit): readonly string[];
  /** The levels the walk holds units of (`UnitSet.levels`): what every count of the price is keyed by. */
  readonly levels: readonly Level[];
  /** The unit ids walked under a closure mode: the selected ones and what the mode adds (templated units it reaches included). */
  walked(closure: Closure): ReadonlySet<string>;
  /** `PlanOptions.inScope`: walked under the selection's own closure. */
  readonly inScope: (unit: Unit) => boolean;
  /** The roots, every unit's distance and the bound; undefined without `roots`. What a top-down order starts from. */
  readonly reach: UnitReach | undefined;
  /**
   * `PlanOptions.priority` with roots: an asked unit's distance — a unit closure added takes the smallest of the asked
   * units that brought it in — so a budget is spent nearest first. Undefined without roots: the budget keeps walk order.
   */
  readonly priority: ((unit: Unit) => number) | undefined;
}

/** One compiled matcher for a list (ANY of it), or none for an empty list. */
function matcherOf(selectors: readonly Selector[], graph: CodeGraph, view: View, boundaries: BoundaryResult | undefined): SelectorMatcher | undefined {
  if (selectors.length === 0) return undefined;
  return compileSelector(selectors.length === 1 ? (selectors[0] as Selector) : { type: "any", of: selectors }, graph, view, boundaries === undefined ? {} : { boundaries });
}

function sampleOf(selection: Selection, env: SelectionEnv): ReadonlySet<EntityId> | undefined {
  if (selection.sample === undefined) return undefined;
  if (env.boundaries === undefined) throw new RangeError("a sample draws rows of a boundaries file's rules, and no boundaries file is applied");
  return boundarySample(env.boundaries, selection.sample).ids;
}

/** `reach` without `roots` means nothing to resolve; said, never ignored. */
function checkReach(selection: Selection): void {
  if (selection.reach !== undefined && selection.roots === undefined) throw new RangeError("a selection's reach needs roots: the distance is measured from them");
}

export function resolveSelection(selection: Selection, env: SelectionEnv): ResolvedSelection {
  checkReach(selection);
  const reached = selection.roots === undefined ? undefined : unitReach(env, selection.roots, selection.reach ?? UNBOUNDED_REACH);
  return resolveWith(selection, env, reached);
}

function resolveWith(selection: Selection, env: SelectionEnv, reached: UnitReach | undefined): ResolvedSelection {
  const { graph, view, units, walk, spec } = env;
  const folder = folderFor(graph);
  const include = matcherOf(selection.include, graph, view, env.boundaries);
  const exclude = matcherOf(selection.exclude, graph, view, env.boundaries);
  const levels = new Set<Level>(selection.levels);

  // The entity, its nearest type, its nearest module: the three rule 1 asks of a matcher.
  const nearest = (matcher: SelectorMatcher, id: EntityId): boolean => {
    if (matcher.matches(id)) return true;
    const type = folder.containingType(id);
    if (type !== undefined && type !== id && matcher.matches(type)) return true;
    const module = folder.containingModule(id);
    return module !== undefined && module !== id && matcher.matches(module);
  };
  const memo = (test: (id: EntityId) => boolean): ((id: EntityId) => boolean) => {
    const cache = new Map<EntityId, boolean>();
    return (id) => {
      let hit = cache.get(id);
      if (hit === undefined) cache.set(id, (hit = test(id)));
      return hit;
    };
  };
  const excludes = memo((id) => exclude !== undefined && nearest(exclude, id));
  const sampled = sampleOf(selection, env);
  // A sample narrows rule 1 to the sampled entities themselves, never to what they contain.
  const includes = memo((id) => (include === undefined || nearest(include, id)) && (sampled === undefined || sampled.has(id)));
  const selects = (id: EntityId): boolean => includes(id) && !excludes(id);

  const standings = new Map<string, UnitStanding>();
  const standing = (unit: Unit): UnitStanding => {
    let found = standings.get(unit.id);
    if (found !== undefined) return found;
    if (!levels.has(unit.level)) found = "outside-levels";
    else if (unit.members.some(excludes)) found = "excluded";
    else if (selection.trivial === "skip" && trivialKindOf(unit, units) !== undefined) found = "trivial";
    else if (!unit.members.some(includes)) found = "unselected";
    else found = reached === undefined || reached.within(unit.id) ? "selected" : "unreached";
    standings.set(unit.id, found);
    return found;
  };
  const templated = (unit: Unit): boolean => spec.template !== undefined && trivialKindOf(unit, units) !== undefined;
  const containersOf = containersIndex(graph, units, walk);

  const closures = new Map<Closure, ReadonlySet<string>>();
  const walked = (closure: Closure): ReadonlySet<string> => {
    let set = closures.get(closure);
    if (set === undefined) closures.set(closure, (set = closeOver(walk, standing, containersOf, closure)));
    return set;
  };
  const own = walked(selection.closure);
  let ranks: ReadonlyMap<string, number> | undefined;
  return {
    selection,
    walk,
    selects,
    excludes,
    standing,
    templated,
    containersOf,
    walked,
    inScope: (unit) => own.has(unit.id),
    levels: units.levels,
    reach: reached,
    priority:
      reached === undefined
        ? undefined
        : (unit) => (ranks ??= rankOver(walk, own, standing, containersOf, selection.closure, reached)).get(unit.id) ?? reached.deepest + 1,
  };
}

/**
 * Each walked unit's distance for the budget: a selected unit its own; a unit
 * closure added, the smallest distance of a selected unit it was added from —
 * the closure's own breadth walk, run one distance at a time from the nearest,
 * so each unit takes the first (smallest) distance that reaches it.
 */
function rankOver(
  walk: WalkPlan,
  own: ReadonlySet<string>,
  standing: (unit: Unit) => UnitStanding,
  containersOf: (unit: Unit) => readonly string[],
  closure: Closure,
  reached: UnitReach,
): ReadonlyMap<string, number> {
  const dependencies = closure === "dependencies" || closure === "all";
  const containers = closure === "containers" || closure === "all";
  const byDistance = new Map<number, Unit[]>();
  for (const unit of walk.units) {
    if (!own.has(unit.id) || standing(unit) !== "selected") continue;
    const distance = reached.distance(unit.id) ?? 0;
    const bucket = byDistance.get(distance);
    if (bucket === undefined) byDistance.set(distance, [unit]);
    else bucket.push(unit);
  }
  const ranks = new Map<string, number>();
  for (const distance of [...byDistance.keys()].sort((a, b) => a - b)) {
    const queue = (byDistance.get(distance) ?? []).filter((unit) => !ranks.has(unit.id));
    for (const unit of queue) ranks.set(unit.id, distance);
    for (let at = 0; at < queue.length; at += 1) {
      const next = queue[at] as Unit;
      for (const id of [...(dependencies ? next.deps : []), ...(containers ? containersOf(next) : [])]) {
        const unit = walk.unitOf.get(id);
        if (unit === undefined || ranks.has(id) || !own.has(id)) continue;
        ranks.set(id, distance);
        queue.push(unit);
      }
    }
  }
  return ranks;
}

/**
 * The least superset of the selected units closed under the mode: a breadth
 * walk from them along dependencies and/or up to containers, adding (and
 * walking on from) only units that may be asked.
 */
function closeOver(
  walk: WalkPlan,
  standing: (unit: Unit) => UnitStanding,
  containersOf: (unit: Unit) => readonly string[],
  closure: Closure,
): ReadonlySet<string> {
  const set = new Set<string>();
  const queue: Unit[] = [];
  for (const unit of walk.units) {
    if (standing(unit) !== "selected") continue;
    set.add(unit.id);
    queue.push(unit);
  }
  const dependencies = closure === "dependencies" || closure === "all";
  const containers = closure === "containers" || closure === "all";
  if (!dependencies && !containers) return set;
  for (let at = 0; at < queue.length; at += 1) {
    const next = queue[at] as Unit;
    const reached = [...(dependencies ? next.deps : []), ...(containers ? containersOf(next) : [])];
    for (const id of reached) {
      if (set.has(id)) continue;
      const unit = walk.unitOf.get(id);
      if (unit === undefined || BARRED.has(standing(unit))) continue;
      set.add(id);
      queue.push(unit);
    }
  }
  return set;
}

/**
 * Containment as the walk orders by it (order.ts): a type above its
 * operations and the types nested in it, a module above every type it holds
 * and every operation no type holds (M26), a directory unit above the module
 * and directory units written directly in it (M27d).
 * A parent PACKAGE is above nothing — module containment is a namespace, not
 * a dependency. Transitive, so a nested type's operation reaches the outer
 * type and the module directly; a unit's own id is never its container.
 */
function containersIndex(graph: CodeGraph, units: UnitSet, walk: WalkPlan): (unit: Unit) => readonly string[] {
  const above = new Map<EntityId, EntityId[]>();
  const link = (child: EntityId, parent: EntityId): void => {
    const bucket = above.get(child);
    if (bucket === undefined) above.set(child, [parent]);
    else bucket.push(parent);
  };
  // An operation's container is its type, else its module (M26): the closure adds types and modules, never the operation holding it.
  const folder = folderFor(graph);
  for (const op of units.operations.values()) {
    const above = op.typeId ?? folder.containingModule(op.id);
    if (above !== undefined) link(op.id, above);
  }
  for (const typeId of units.types.keys()) {
    for (const child of graph.childrenOf(typeId)) if (units.types.has(child)) link(child, typeId);
  }
  for (const module of units.modules.values()) for (const typeId of module.types) if (units.types.has(typeId)) link(typeId, module.id);
  for (const directory of units.directories.values()) for (const below of [...directory.modules, ...directory.directories]) link(below, directory.id);

  const cache = new Map<string, readonly string[]>();
  return (unit) => {
    const cached = cache.get(unit.id);
    if (cached !== undefined) return cached;
    const seen = new Set<EntityId>(unit.members);
    const stack = unit.members.flatMap((member) => above.get(member) ?? []);
    const found = new Set<string>();
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const container = walk.unitOf.get(id);
      if (container !== undefined && container.id !== unit.id) found.add(container.id);
      stack.push(...(above.get(id) ?? []));
    }
    const result = [...found].sort();
    cache.set(unit.id, result);
    return result;
  };
}

// ---------------------------------------------------------------------------
// The price of the alternative
// ---------------------------------------------------------------------------

/** `directory` present exactly when the walk walks the level. */
export type LevelCounts = ByLevel<number>;

/**
 * What a caller prints about a selection — "N dependencies of the selection
 * are not walked; `--closure dependencies` adds M units" — as counts by
 * level, on a COLD plan (a warm store reuses some of these units instead).
 * Templated units are outside every count but `templated`.
 */
export interface SelectionPrice {
  /** The selection's own closure. */
  readonly closure: Closure;
  /** Selected before closure: rules 1–3, levels, `trivial`. */
  readonly selected: LevelCounts;
  /** What each closure mode adds to `selected` — a cold plan's `skip-scope` count falls by exactly this. */
  readonly added: Readonly<Record<Closure, LevelCounts>>;
  /** Under the selection's own closure: what is asked (`selected` + `added[closure]`) and what is left `skip-scope`. */
  readonly asked: LevelCounts;
  readonly leftOut: LevelCounts;
  /**
   * The units an asked unit depends on DIRECTLY that are not asked — its prompt
   * shows them NOT EXPLAINED — each counted once, by its standing.
   * `unselected` is what `dependencies` closure would reach first.
   */
  readonly notWalked: {
    readonly unselected: LevelCounts;
    /** Past the reach bound, or not reached from the roots. Present exactly with roots: a price without them keeps its shape. */
    readonly unreached?: LevelCounts;
    readonly excluded: LevelCounts;
    readonly outsideLevels: LevelCounts;
    readonly trivial: LevelCounts;
  };
  readonly templated: LevelCounts;
}

/** A count of zero per level the walk holds. */
const zero = (levels: readonly Level[]): Partial<Record<Level, number>> => Object.fromEntries(levels.map((level) => [level, 0]));

function increment(counts: Partial<Record<Level, number>>, level: Level): void {
  counts[level] = (counts[level] ?? 0) + 1;
}

export function priceSelection(resolved: ResolvedSelection): SelectionPrice {
  const { walk } = resolved;
  const filtered = walk.units.filter((unit) => !resolved.templated(unit));
  const count = (keep: (unit: Unit) => boolean): LevelCounts => {
    const counts = zero(resolved.levels);
    for (const unit of filtered) if (keep(unit)) increment(counts, unit.level);
    return counts as LevelCounts;
  };
  const none = resolved.walked("none");
  const own = resolved.walked(resolved.selection.closure);
  const added = Object.fromEntries(
    CLOSURES.map((closure) => {
      const set = resolved.walked(closure);
      return [closure, count((unit) => set.has(unit.id) && !none.has(unit.id))];
    }),
  ) as Record<Closure, LevelCounts>;

  const shownMissing = new Set<string>();
  for (const unit of filtered) {
    if (!own.has(unit.id)) continue;
    for (const dep of unit.deps) {
      const target = walk.unitOf.get(dep);
      if (target !== undefined && !own.has(dep) && !resolved.templated(target)) shownMissing.add(dep);
    }
  }
  const missing = (standing: UnitStanding): LevelCounts => count((unit) => shownMissing.has(unit.id) && resolved.standing(unit) === standing);

  return {
    closure: resolved.selection.closure,
    selected: count((unit) => none.has(unit.id)),
    added,
    asked: count((unit) => own.has(unit.id)),
    leftOut: count((unit) => !own.has(unit.id)),
    notWalked: {
      unselected: missing("unselected"),
      ...(resolved.reach === undefined ? {} : { unreached: missing("unreached") }),
      excluded: missing("excluded"),
      outsideLevels: missing("outside-levels"),
      trivial: missing("trivial"),
    },
    templated: templatedCounts(walk, resolved),
  };
}

function templatedCounts(walk: WalkPlan, resolved: ResolvedSelection): LevelCounts {
  const counts = zero(resolved.levels);
  for (const unit of walk.units) if (resolved.templated(unit)) increment(counts, unit.level);
  return counts as LevelCounts;
}

// ---------------------------------------------------------------------------
// The price of each depth (PLAN.md §25.5)
// ---------------------------------------------------------------------------

/** What a run under one bound would do, from a plan made under it: choosing a depth is choosing this. */
export interface DepthPrice {
  /** The bound priced: units at most this far from a root (closure applied as the selection says). */
  readonly maxDepth: number;
  /** The row past the selection's own bound: the whole reach, what lifting the bound would cost. */
  readonly whole: boolean;
  /** Units the plan asks (`llm`), and those it reuses. */
  readonly asked: number;
  readonly reused: number;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/**
 * One row per depth 0, ≤ 1, … up to the selection's bound (or to the deepest
 * reached unit when unbounded, or when the reach ends sooner), plus, under a
 * bound the reach goes past, a row for the whole reach. Each row is a plan of
 * its own (`plan`, handed the bound's `inScope`, with no budget), so a warm
 * store's reuse is priced as it would run. Undefined without roots.
 */
export function priceDepths(selection: Selection, env: SelectionEnv, plan: (inScope: (unit: Unit) => boolean) => RunPlan): readonly DepthPrice[] | undefined {
  checkReach(selection);
  if (selection.roots === undefined) return undefined;
  const bound = selection.reach ?? UNBOUNDED_REACH;
  const reached = unitReach(env, selection.roots, bound);
  const deepest = Math.max(0, reached.deepest);
  const last = bound.maxDepth === undefined ? deepest : Math.min(bound.maxDepth, deepest);
  const depths: { maxDepth: number; whole: boolean }[] = [];
  for (let depth = 0; depth <= last; depth += 1) depths.push({ maxDepth: depth, whole: false });
  if (bound.maxDepth !== undefined && reached.deepest > bound.maxDepth) depths.push({ maxDepth: reached.deepest, whole: true });
  return depths.map(({ maxDepth, whole }) => {
    const resolved = resolveWith({ ...selection, reach: { ...bound, maxDepth } }, env, reached.bounded(maxDepth));
    const { steps, estimates } = plan(resolved.inScope);
    return {
      maxDepth,
      whole,
      asked: steps.filter((step) => step.status === "llm").length,
      reused: steps.filter((step) => step.status === "reuse").length,
      calls: estimates.calls,
      promptTokens: estimates.promptTokens,
      completionTokens: estimates.completionTokens,
    };
  });
}
