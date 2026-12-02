import type { EntityId, SourceAnchor } from "@codegraph/core";
import { isOperation } from "../boundaries/structure.js";
import { entityName, hasTrait, type CodeGraph } from "../graph.js";

/**
 * How a flow names what it shows, from the model's NAMES only (an id is never parsed, invariant 7): a member is
 * its owner's label and its name (`Session.complete`), a module-level function its name, a nameless invocable
 * the variable it is assigned to, or the constructor of its type, or its parent's label, kind and line
 * (`createAdminApp/arrowFunction@1908`). Display only: the JSON carries ids.
 */
export function flowLabel(graph: CodeGraph, id: EntityId): string {
  return labelOf(graph, id, new Set());
}

function labelOf(graph: CodeGraph, id: EntityId, seen: Set<EntityId>): string {
  const entity = graph.entity(id);
  if (entity === undefined || seen.has(id)) return id;
  seen.add(id);
  const name = entityName(entity);
  const parentId = graph.parentOf(id);
  const parent = parentId === undefined ? undefined : graph.entity(parentId);
  const above = parent === undefined || hasTrait(parent, "TModule") ? undefined : labelOf(graph, parentId as EntityId, seen);
  if (name !== undefined) return above === undefined ? name : `${above}.${name}`;
  if (parent !== undefined && hasTrait(parent, "TType") && above !== undefined) return `${above}.${entity.kind}`;
  if (parent !== undefined && above !== undefined && entityName(parent) !== undefined && !isOperation(parent)) return above;
  const line = (entity as { readonly anchor?: SourceAnchor }).anchor?.span[0];
  const here = line === undefined ? entity.kind : `${entity.kind}@${line}`;
  return above === undefined ? here : `${above}/${here}`;
}

/**
 * The participant of a sequence diagram an entity belongs to: the nearest type at or above it, else its module,
 * else itself. A module-level function's participant is its module, named as the model names it (a path in
 * TypeScript and Python, a package in Java).
 */
export function flowParticipant(graph: CodeGraph, id: EntityId): EntityId {
  let module: EntityId | undefined;
  const seen = new Set<EntityId>();
  for (let cursor: EntityId | undefined = id; cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
    seen.add(cursor);
    const entity = graph.entity(cursor);
    if (entity === undefined) break;
    if (hasTrait(entity, "TType")) return cursor;
    if (module === undefined && hasTrait(entity, "TModule")) module = cursor;
  }
  return module ?? id;
}
