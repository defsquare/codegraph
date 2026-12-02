import type { EntityId } from "@codegraph/core";
import { entityName, entityParent, type CodeGraph } from "../graph.js";
import { compareIds } from "../order.js";
import { arityOf, hierarchyOf, isOperation } from "./structure.js";

/**
 * THE FORWARD SLICE (M23c, `reach.sql`): what can run when an entry point
 * fires. Three stated inferences, each one adding to the one before:
 *
 *  - `facts`: invocation and access edges of provenance `declared`, and an
 *    operation written inside a reached one (a lambda, a local function);
 *  - `candidates`: + those edges of every other provenance, + the candidates
 *    an edge lists without choosing one (an Elixir protocol call);
 *  - `dispatch`: + a call to an operation of a type may run the operation of
 *    the same name and number of parameters in any type below it (class
 *    hierarchy analysis: an upper bound).
 *
 * Pure: the graph in, the rows out; nothing is stored.
 */

export const REACH_INFERENCES = ["facts", "candidates", "dispatch"] as const;
export type ReachInference = (typeof REACH_INFERENCES)[number];

export interface ReachOptions {
  /** Default `facts`. */
  readonly via?: ReachInference;
  /** Hops from a seed at most; undefined walks to the end. `reach.sql` stops at 20. */
  readonly maxDepth?: number;
}

export interface ReachRow {
  readonly id: EntityId;
  /** A stub: where the slice leaves the code. */
  readonly external: boolean;
  /** The breadth-first distance from the nearest seed; a seed is 0. */
  readonly depth: number;
}

export interface ReachResult {
  readonly via: ReachInference;
  readonly maxDepth: number | undefined;
  /** The seeds the graph declares, sorted; the others are in `unknown`. */
  readonly seeds: readonly EntityId[];
  readonly unknown: readonly EntityId[];
  /** By depth, then id. */
  readonly rows: readonly ReachRow[];
  /** Each reached id's distance; undefined for what the slice does not reach. */
  distance(id: EntityId): number | undefined;
}

type Steps = ReadonlyMap<EntityId, readonly EntityId[]>;
const STEPS = new WeakMap<CodeGraph, Map<ReachInference, Steps>>();

/** The successor lists of one inference, built once per graph. */
export function reachSteps(graph: CodeGraph, via: ReachInference): Steps {
  let byInference = STEPS.get(graph);
  if (byInference === undefined) STEPS.set(graph, (byInference = new Map()));
  const cached = byInference.get(via);
  if (cached !== undefined) return cached;

  const sets = new Map<EntityId, Set<EntityId>>();
  const add = (from: EntityId, to: EntityId): void => {
    const set = sets.get(from);
    if (set === undefined) sets.set(from, new Set([to]));
    else set.add(to);
  };
  const inferred = via !== "facts";

  for (const edge of graph.edges) {
    if ((edge.edge === "invocation" || edge.edge === "access") && (inferred || edge.provenance === "declared")) add(edge.from, edge.to);
    if (inferred) for (const candidate of edge.candidates ?? []) add(edge.from, candidate);
  }
  for (const [id, entity] of graph.entities) {
    const parent = entityParent(entity);
    if (parent !== undefined && isOperation(entity) && isOperation(graph.entity(parent))) add(parent, id);
  }
  if (via === "dispatch") for (const [from, targets] of dispatchSteps(graph)) for (const to of targets) add(from, to);

  const steps = new Map<EntityId, readonly EntityId[]>();
  for (const [from, set] of sets) steps.set(from, [...set].sort(compareIds));
  byInference.set(via, steps);
  return steps;
}

const DISPATCH = new WeakMap<CodeGraph, Steps>();

/**
 * The dispatch arm alone (BD-7), built once per graph: s → o for every operation s of a type above T and every
 * operation o of T with s's name and arity, sorted. `reachSteps` adds it on `dispatch`; the flow report reads it
 * to say which hop it inferred (BD-12), so there is one dispatch rule.
 */
export function dispatchSteps(graph: CodeGraph): Steps {
  const cached = DISPATCH.get(graph);
  if (cached !== undefined) return cached;
  const sets = new Map<EntityId, Set<EntityId>>();
  addDispatch(graph, (from, to) => {
    const set = sets.get(from);
    if (set === undefined) sets.set(from, new Set([to]));
    else set.add(to);
  });
  const steps = new Map<EntityId, readonly EntityId[]>();
  for (const [from, set] of sets) steps.set(from, [...set].sort(compareIds));
  DISPATCH.set(graph, steps);
  return steps;
}

/** s → o for every operation s of a type above T and every operation o of T with s's name and arity. */
function addDispatch(graph: CodeGraph, add: (from: EntityId, to: EntityId) => void): void {
  const hierarchy = hierarchyOf(graph);
  const operationsOf = (type: EntityId): readonly { id: EntityId; key: string }[] =>
    graph.childrenOf(type).flatMap((id) => {
      const entity = graph.entity(id);
      const name = entity === undefined ? undefined : entityName(entity);
      return entity !== undefined && name !== undefined && isOperation(entity) ? [{ id, key: `${name}\u0000${arityOf(entity)}` }] : [];
    });
  for (const type of graph.ids()) {
    const above = hierarchy.above(type);
    if (above.size === 0) continue;
    const own = new Map<string, EntityId[]>();
    for (const { id, key } of operationsOf(type)) {
      const list = own.get(key);
      if (list === undefined) own.set(key, [id]);
      else list.push(id);
    }
    if (own.size === 0) continue;
    for (const up of above) for (const { id, key } of operationsOf(up)) for (const o of own.get(key) ?? []) add(id, o);
  }
}

/** Breadth-first from every seed at once: a unit's depth is its distance from the NEAREST seed. */
export function reach(graph: CodeGraph, seeds: Iterable<EntityId>, options: ReachOptions = {}): ReachResult {
  const via = options.via ?? "facts";
  const maxDepth = options.maxDepth;
  if (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < 0)) throw new RangeError(`maxDepth must be a non-negative integer, got ${maxDepth}`);
  const steps = reachSteps(graph, via);

  const given = [...new Set(seeds)].sort(compareIds);
  const known = given.filter((id) => graph.has(id));
  const distances = new Map<EntityId, number>();
  let frontier = known;
  for (const id of frontier) distances.set(id, 0);
  for (let depth = 1; frontier.length > 0 && (maxDepth === undefined || depth <= maxDepth); depth++) {
    const next: EntityId[] = [];
    for (const from of frontier) {
      for (const to of steps.get(from) ?? []) {
        if (distances.has(to) || !graph.has(to)) continue;
        distances.set(to, depth);
        next.push(to);
      }
    }
    frontier = next;
  }

  const rows = [...distances]
    .map(([id, depth]) => ({ id, external: graph.isStub(id), depth }))
    .sort((a, b) => a.depth - b.depth || compareIds(a.id, b.id));
  return {
    via,
    maxDepth,
    seeds: known,
    unknown: given.filter((id) => !graph.has(id)),
    rows,
    distance: (id) => distances.get(id),
  };
}
