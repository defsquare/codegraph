import type { EntityId } from "@codegraph/core";

import { folderFor, foldGraph, isDirectoryModule, type FoldedGraph } from "./fold.js";
import { hasTrait, type CodeGraph } from "./graph.js";
import { coupling, type CouplingRow } from "./metrics/coupling.js";
import { identityView, type View } from "./views.js";

/**
 * What the VIEWS read of a directory module (PLAN §28.4, M27c). The definition
 * itself, and the fold level, live in `fold.ts`; this file holds what a tree
 * row and a district need beyond them, so the navigator and the city say the
 * same thing.
 */

const definedInOf = (graph: CodeGraph, id: EntityId): readonly string[] =>
  (graph.entity(id) as { definedIn?: readonly string[] } | undefined)?.definedIn ?? [];

/**
 * The label of a module written under a directory: its path RELATIVE to the
 * nearest directory above it (`order.ts` for `packages/order/src/order.ts`,
 * `src` for the directory `packages/order/src`). Read off the file table's
 * paths (`definedIn`), which are paths and may be cut; never off an id or a
 * name (CLAUDE.md invariant 7).
 *
 * Undefined when `id` is no module, stands under no directory, is written in
 * more than one file, or its path does not extend the directory's.
 */
export function labelUnderDirectory(graph: CodeGraph, id: EntityId): string | undefined {
  const entity = graph.entity(id);
  if (entity === undefined || !hasTrait(entity, "TModule")) return undefined;
  const own = definedInOf(graph, id);
  if (own.length !== 1) return undefined;
  const path = own[0] as string;

  // The nearest directory STRICTLY above; a malformed parent cycle ends the walk.
  const seen = new Set<EntityId>([id]);
  let cursor = graph.parentOf(id);
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    const above = graph.entity(cursor);
    if (above === undefined) return undefined;
    if (isDirectoryModule(above)) {
      const directory = definedInOf(graph, cursor).find((candidate) => candidate.endsWith("/"));
      if (directory === undefined || !path.startsWith(directory)) return undefined;
      const rest = path.slice(directory.length);
      const label = rest.endsWith("/") ? rest.slice(0, -1) : rest;
      return label === "" ? undefined : label;
    }
    cursor = graph.parentOf(cursor);
  }
  return undefined;
}

/**
 * The directory modules at or above the module of `id`, nearest first: the
 * directory scopes an entity counts under. Empty for an entity in no module,
 * and for a module under no directory. A malformed parent cycle ends the walk.
 */
export function directoriesAbove(graph: CodeGraph, id: EntityId): readonly EntityId[] {
  const chain: EntityId[] = [];
  const seen = new Set<EntityId>();
  let cursor = folderFor(graph).containingModule(id);
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    const entity = graph.entity(cursor);
    if (entity !== undefined && isDirectoryModule(entity)) chain.push(cursor);
    cursor = graph.parentOf(cursor);
  }
  return chain;
}

/**
 * A directory's depth: the number of directories on its self-and-ancestor
 * chain, as the `directory` fold counts it (the smallest `depth` at which the
 * directory is its own container). Undefined for anything that is no directory,
 * and for a directory on a malformed parent cycle, which has no depth.
 */
export function directoryDepth(graph: CodeGraph, id: EntityId): number | undefined {
  const entity = graph.entity(id);
  if (entity === undefined || !isDirectoryModule(entity)) return undefined;
  const folder = folderFor(graph);
  // Below its own depth the fold answers an ancestor; on a cycle, nothing. The
  // folder memoizes every probe, so this is O(depth) and never re-walks a chain.
  for (let depth = 1; ; depth += 1) {
    const container = folder.containingDirectory(id, depth);
    if (container === id) return depth;
    if (container === undefined) return undefined;
  }
}

/** The import layer folded to the `directory` level, at `depth` or at each file's own directory. */
export function directoryImportGraph(graph: CodeGraph, view?: View, depth?: number): FoldedGraph {
  return foldGraph(graph, {
    level: "directory",
    edgeKinds: ["import"],
    view: view ?? identityView,
    ...(depth === undefined ? {} : { depth }),
  });
}

/**
 * Each directory's coupling row, measured WITH ITS WHOLE SUBTREE against its
 * peers: read off `directoryImportGraph` at the directory's own depth, where
 * everything below it is one node and the others are the directories at that
 * depth or shallower and the modules outside every directory. A directory
 * nothing folds into under the view has no row. One fold per depth from 1 to
 * the deepest; none at all on a model without a directory.
 */
export function directoryCoupling(graph: CodeGraph, view?: View): ReadonlyMap<EntityId, CouplingRow> {
  const byDepth = new Map<number, EntityId[]>();
  for (const id of graph.ids()) {
    const depth = directoryDepth(graph, id);
    if (depth === undefined) continue;
    const bucket = byDepth.get(depth);
    if (bucket === undefined) byDepth.set(depth, [id]);
    else bucket.push(id);
  }

  const rows = new Map<EntityId, CouplingRow>();
  for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
    const table = coupling(directoryImportGraph(graph, view, depth));
    const wanted = new Set(byDepth.get(depth));
    for (const row of table.rows) if (wanted.has(row.id)) rows.set(row.id, row);
  }
  return rows;
}
