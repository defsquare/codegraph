import type { EntityId } from "@codegraph/core";
import {
  compileSelector,
  folderFor,
  reach,
  type BoundaryResult,
  type CodeGraph,
  type ReachInference,
  type Selector,
  type SelectorMatcher,
  type View,
} from "@codegraph/analyzer";
import type { Unit, WalkPlan } from "./order.js";

/**
 * REACH AS SELECTION (PLAN.md §25.5, docs/insights.md IN-11): which units lie
 * within N breadth-first steps of the roots. The walk is NOT built from here —
 * `buildWalk` stays filter-blind — this only measures the walk's own units, so
 * a selection can keep the near ones and a budget can spend on them first.
 *
 *   roots     a selector (rule 1: an entity is a root when it, its nearest type
 *             or its nearest module matches), `"entries"` (the `entry` term: the
 *             inventory's classified rows) or `"sources"` (the units no unit OF
 *             THEIR LEVEL depends on: containment edges, which every operation
 *             has towards its type, do not count).
 *   distance  the analyzer's (`reach`, on the stated inference) over ENTITIES,
 *             seeded by every member of a root unit; a unit takes the smallest
 *             distance of its members, so a cycle is one unit at its nearest
 *             member's distance. A type or module is not reached by calls: it is
 *             at a distance only as a root, and comes in through `closure:
 *             "containers"` otherwise.
 *
 * Distances are computed once, unbounded; a bound only says which are within.
 */

/** What a walk walks from: a selector, the classified entry points, or the units nothing of their level depends on. */
export type RootsSpec = Selector | "entries" | "sources";

export const ROOTS_KEYWORDS = ["entries", "sources"] as const;

export interface ReachBound {
  /** Steps from a root at most; undefined: the whole reach. */
  readonly maxDepth: number | undefined;
  readonly via: ReachInference;
}

/** `roots` without `reach`: every reached unit, along facts. */
export const UNBOUNDED_REACH: ReachBound = Object.freeze({ maxDepth: undefined, via: "facts" });

/** What reach is measured on: the walk's graph, view and order, and the applied boundaries the roots may name. */
export interface ReachEnv {
  readonly graph: CodeGraph;
  readonly view: View;
  readonly walk: WalkPlan;
  readonly boundaries?: BoundaryResult;
}

export interface UnitReach {
  readonly roots: RootsSpec;
  readonly bound: ReachBound;
  /** The root units, sorted: what a top-down order starts from. */
  readonly rootUnits: readonly string[];
  /** A unit's breadth-first distance from the nearest root, whatever the bound; undefined: not reached. */
  distance(unitId: string): number | undefined;
  /** Reached, at most `bound.maxDepth` away. */
  within(unitId: string): boolean;
  /** The largest distance any unit is at; -1 when there is no root. */
  readonly deepest: number;
  /** The same distances under another bound. */
  bounded(maxDepth: number | undefined): UnitReach;
}

/** Rule 1 of the selection, for roots: the entity, its nearest type or its nearest module matches. */
function nearestMatch(graph: CodeGraph, matcher: SelectorMatcher): (id: EntityId) => boolean {
  const folder = folderFor(graph);
  return (id) => {
    if (matcher.matches(id)) return true;
    const type = folder.containingType(id);
    if (type !== undefined && type !== id && matcher.matches(type)) return true;
    const module = folder.containingModule(id);
    return module !== undefined && module !== id && matcher.matches(module);
  };
}

/** The units nothing of their own level depends on. */
function sourceUnits(walk: WalkPlan): readonly Unit[] {
  const depended = new Set<string>();
  for (const unit of walk.units) {
    for (const dep of unit.deps) if (walk.unitOf.get(dep)?.level === unit.level) depended.add(dep);
  }
  return walk.units.filter((unit) => !depended.has(unit.id));
}

function rootUnitsOf(env: ReachEnv, roots: RootsSpec): readonly Unit[] {
  if (roots === "sources") return sourceUnits(env.walk);
  const selector: Selector = roots === "entries" ? { type: "entry" } : roots;
  const matcher = compileSelector(selector, env.graph, env.view, env.boundaries === undefined ? {} : { boundaries: env.boundaries });
  const selects = nearestMatch(env.graph, matcher);
  return env.walk.units.filter((unit) => unit.members.some(selects));
}

export function unitReach(env: ReachEnv, roots: RootsSpec, bound: ReachBound = UNBOUNDED_REACH): UnitReach {
  const rootUnits = rootUnitsOf(env, roots);
  const seeds = rootUnits.flatMap((unit) => unit.members);
  const slice = reach(env.graph, seeds, { via: bound.via });
  const distances = new Map<string, number>();
  for (const unit of env.walk.units) {
    let nearest: number | undefined;
    for (const member of unit.members) {
      const d = slice.distance(member);
      if (d !== undefined && (nearest === undefined || d < nearest)) nearest = d;
    }
    if (nearest !== undefined) distances.set(unit.id, nearest);
  }
  let deepest = -1;
  for (const d of distances.values()) if (d > deepest) deepest = d;
  const ids = rootUnits.map((unit) => unit.id).sort();
  const make = (maxDepth: number | undefined): UnitReach => {
    if (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < 0)) throw new RangeError(`maxDepth must be a non-negative integer, got ${maxDepth}`);
    return {
      roots,
      bound: { maxDepth, via: bound.via },
      rootUnits: ids,
      distance: (unitId) => distances.get(unitId),
      within: (unitId) => {
        const d = distances.get(unitId);
        return d !== undefined && (maxDepth === undefined || d <= maxDepth);
      },
      deepest,
      bounded: make,
    };
  };
  return make(bound.maxDepth);
}
