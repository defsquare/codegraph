import type { EdgeKind, Entity, EntityId } from "@codegraph/core";
import { entityName, type CodeGraph } from "../graph.js";

/**
 * The three facts of structure the entry layers and the slice both read, as
 * M23c's statements read them (`entry-points.sql`, `reach.sql`): what can be
 * called, how many parameters it takes, and every type above a type. Computed
 * once per graph, never stored.
 */

/** What can be called, whatever its kind is named. */
export function isOperation(entity: Entity | undefined): boolean {
  return entity !== undefined && entity.traits.includes("TInvocable");
}

/** The number of parameters as written; none is 0 (`coalesce(n, 0)`). */
export function arityOf(entity: Entity): number {
  const parameters = (entity as Record<string, unknown>)["parameters"];
  return Array.isArray(parameters) ? parameters.length : 0;
}

/** The edges that put a type below another: any provenance. */
export const SUPERTYPE_EDGES: readonly EdgeKind[] = ["inheritance", "interfaceImplementation", "traitUsage"];

export interface Hierarchy {
  /** Every type above `type`, transitively (it is in its own set only through a cycle). */
  above(type: EntityId): ReadonlySet<EntityId>;
  /** Every type below `type`, transitively. */
  below(type: EntityId): ReadonlySet<EntityId>;
  /** The entities whose name is `name`, stubs included. */
  named(name: string): readonly EntityId[];
}

const EMPTY: ReadonlySet<EntityId> = new Set();
const HIERARCHIES = new WeakMap<CodeGraph, Hierarchy>();

export function hierarchyOf(graph: CodeGraph): Hierarchy {
  const cached = HIERARCHIES.get(graph);
  if (cached !== undefined) return cached;

  const supers = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges) {
    if (!SUPERTYPE_EDGES.includes(edge.edge)) continue;
    const list = supers.get(edge.from);
    if (list === undefined) supers.set(edge.from, [edge.to]);
    else list.push(edge.to);
  }
  const above = new Map<EntityId, ReadonlySet<EntityId>>();
  const below = new Map<EntityId, Set<EntityId>>();
  for (const type of supers.keys()) {
    const seen = new Set<EntityId>();
    const stack = [...(supers.get(type) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop() as EntityId;
      if (seen.has(next)) continue;
      seen.add(next);
      for (const up of supers.get(next) ?? []) stack.push(up);
    }
    above.set(type, seen);
    for (const up of seen) {
      const set = below.get(up);
      if (set === undefined) below.set(up, new Set([type]));
      else set.add(type);
    }
  }

  const byName = new Map<string, EntityId[]>();
  for (const [id, entity] of graph.entities) {
    const name = entityName(entity);
    if (name === undefined) continue;
    const list = byName.get(name);
    if (list === undefined) byName.set(name, [id]);
    else list.push(id);
  }

  const hierarchy: Hierarchy = {
    above: (type) => above.get(type) ?? EMPTY,
    below: (type) => below.get(type) ?? EMPTY,
    named: (name) => byName.get(name) ?? [],
  };
  HIERARCHIES.set(graph, hierarchy);
  return hierarchy;
}
