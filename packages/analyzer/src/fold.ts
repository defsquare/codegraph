import {
  isStubEntity,
  type EdgeKind,
  type Entity,
  type EntityId,
  type Provenance,
  type TraitName,
} from "@codegraph/core";
import { entityName, hasTrait, type CodeGraph } from "./graph.js";
import { compareIds, sortIds } from "./order.js";
import { identityView, includesEdge, type View, type ViewDescriptor } from "./views.js";

/**
 * Stage 4 of the pipeline: FOLDING — the load-bearing primitive under every
 * query, metric and export (METAMODEL.md §9, decisions 1 and 2).
 *
 * Folding walks the CONTAINMENT chain (`parent`, TChildOf) to the nearest
 * ancestor carrying the level's trait. It never parses an id: `java:a.b/C.m()`
 * looks like it names its package, but that is the extractor's private
 * business (CLAUDE.md invariant 7).
 */

export const FOLD_LEVELS = ["type", "module", "directory"] as const;
export type FoldLevel = (typeof FOLD_LEVELS)[number];

/** The levels a TRAIT on the containment chain decides. `directory` is decided over the module's container (PLAN §28.3). */
export type TraitLevel = Exclude<FoldLevel, "directory">;

const LEVEL_TRAIT: Readonly<Record<TraitLevel, TraitName>> = {
  type: "TType",
  module: "TModule",
};

/**
 * M27 (PLAN §28.3): a DIRECTORY MODULE is a module whose `definedIn` names a
 * directory row of the file table, a path ending with `/`. It is where files
 * are written, not code, so it is no module unit, fact or fold node. Never
 * decided by the kind's name, nor by "all its children are modules" (a C#
 * outer namespace is that, and is a unit). SQL twin: `directoryModuleIds`.
 */
export function isDirectoryModule(entity: Entity): boolean {
  if (!hasTrait(entity, "TModule")) return false;
  const definedIn = (entity as { definedIn?: readonly string[] }).definedIn;
  return definedIn !== undefined && definedIn.some((path) => path.endsWith("/"));
}

/** Memoized container lookups for one graph. */
export interface Folder {
  readonly graph: CodeGraph;
  /** Nearest self-or-ancestor with TType, or undefined when there is none. */
  containingType(id: EntityId): EntityId | undefined;
  /** Nearest self-or-ancestor with TModule, or undefined when there is none. */
  containingModule(id: EntityId): EntityId | undefined;
  container(id: EntityId, level: TraitLevel): EntityId | undefined;
  /** The `directory` level's container: see `containingDirectory`. `depth` is checked by the caller. */
  containingDirectory(id: EntityId, depth?: number): EntityId | undefined;
}

/**
 * Memoization is not an optimization here: on a 15 000-entity model an
 * unmemoized walk is quadratic. Every node on a resolved path is cached, so
 * the total work is O(V) per level.
 */
export function createFolder(graph: CodeGraph): Folder {
  const caches: Record<TraitLevel, Map<EntityId, EntityId | null>> = {
    type: new Map(),
    module: new Map(),
  };
  const isLevel: Record<TraitLevel, (entity: Entity) => boolean> = {
    type: (entity) => hasTrait(entity, LEVEL_TRAIT.type),
    module: (entity) => hasTrait(entity, LEVEL_TRAIT.module),
  };

  const container = (id: EntityId, level: TraitLevel): EntityId | undefined =>
    nearest(id, caches[level], isLevel[level]);

  /** Nearest self-or-ancestor satisfying `matches`, memoized in `cache` for every node walked. */
  const nearest = (
    id: EntityId,
    cache: Map<EntityId, EntityId | null>,
    matches: (entity: Entity) => boolean,
  ): EntityId | undefined => {
    const path: EntityId[] = [];
    const seen = new Set<EntityId>();
    let cursor: EntityId | undefined = id;
    let result: EntityId | undefined;

    while (cursor !== undefined) {
      if (cache.has(cursor)) {
        result = cache.get(cursor) ?? undefined;
        break;
      }
      // A malformed parent cycle must not hang the analyzer.
      if (seen.has(cursor)) break;
      seen.add(cursor);

      const entity: Entity | undefined = graph.entity(cursor);
      // A dangling `parent` (reported by load as a closure diagnostic) ends the walk.
      if (entity === undefined) break;
      path.push(cursor);

      if (matches(entity)) {
        result = cursor;
        break;
      }

      const parent: EntityId | undefined = graph.parentOf(cursor);
      if (parent === undefined) {
        // End of the chain with no container found. Leaving `result` undefined
        // is the point: the entity is UNPLACEABLE at this level and is reported
        // as such, never folded onto itself.
        //
        // A stub used to be treated as its own container at every level, on the
        // grounds that its module could not be recovered without parsing its id
        // (forbidden — CLAUDE.md 7). That silently changed the graph's
        // GRANULARITY instead: `java.io/PrintStream`, and even the primitive
        // `int`, became nodes of module dependency graphs, where 88% of the
        // nodes on a real corpus were not modules. The trait check above already
        // folds a stub class onto itself at TYPE level and a stub package at
        // MODULE level, which is every case where self-containment is true; the
        // extractor now supplies `parent` for external types whose package is
        // itself external, so the honest answer is reachable by walking.
        break;
      }
      cursor = parent;
    }

    for (const visited of path) cache.set(visited, result ?? null);
    return result;
  };

  // The directory level (PLAN §28.3), each step memoized so a fold stays O(V).
  const nearestDirectories = new Map<EntityId, EntityId | null>();
  const nearestDirectory = (id: EntityId): EntityId | undefined =>
    nearest(id, nearestDirectories, isDirectoryModule);

  /** The nearest directory STRICTLY above a directory. */
  const directoryAbove = (directory: EntityId): EntityId | undefined => {
    const parent = graph.parentOf(directory);
    return parent === undefined ? undefined : nearestDirectory(parent);
  };

  /**
   * The number of directories on a directory's self-and-ancestor chain, counted
   * on the chain and never read off its path. `null` for a directory on, or
   * below, a malformed parent cycle: it has no top to count from.
   */
  const depths = new Map<EntityId, number | null>();
  const depthOf = (directory: EntityId): number | null => {
    const path: EntityId[] = [];
    const seen = new Set<EntityId>();
    let cursor = directory;
    let base: number | null;
    for (;;) {
      const cached = depths.get(cursor);
      if (cached !== undefined) {
        base = cached;
        break;
      }
      if (seen.has(cursor)) {
        base = null;
        break;
      }
      seen.add(cursor);
      path.push(cursor);
      const above = directoryAbove(cursor);
      if (above === undefined) {
        base = 0;
        break;
      }
      cursor = above;
    }
    path.forEach((visited, index) => depths.set(visited, base === null ? null : base + path.length - index));
    return depths.get(directory) ?? null;
  };

  /** Per depth N: the directory itself when its depth is <= N, else its ancestor at depth N. */
  const targets = new Map<number, Map<EntityId, EntityId | null>>();
  const targetAt = (directory: EntityId, depth: number): EntityId | undefined => {
    let cache = targets.get(depth);
    if (cache === undefined) {
      cache = new Map();
      targets.set(depth, cache);
    }
    const path: EntityId[] = [];
    let cursor: EntityId | undefined = directory;
    let result: EntityId | null = null;
    while (cursor !== undefined) {
      const cached = cache.get(cursor);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      path.push(cursor);
      const own = depthOf(cursor);
      if (own === null) break;
      if (own <= depth) {
        result = cursor;
        break;
      }
      // own > depth >= 1, so a directory above exists: its depth is own - 1.
      cursor = directoryAbove(cursor);
    }
    for (const visited of path) cache.set(visited, result);
    return result ?? undefined;
  };

  const containingDirectory = (id: EntityId, depth?: number): EntityId | undefined => {
    const module = container(id, "module");
    if (module === undefined) return undefined;
    const directory = nearestDirectory(module);
    if (directory === undefined) return module;
    return depth === undefined ? directory : targetAt(directory, depth);
  };

  return {
    graph,
    containingType: (id) => container(id, "type"),
    containingModule: (id) => container(id, "module"),
    container,
    containingDirectory,
  };
}

const FOLDERS = new WeakMap<CodeGraph, Folder>();

/** The folder for a graph, created once and reused — memoization must survive. */
export function folderFor(graph: CodeGraph): Folder {
  const existing = FOLDERS.get(graph);
  if (existing !== undefined) return existing;
  const folder = createFolder(graph);
  FOLDERS.set(graph, folder);
  return folder;
}

export function containingType(graph: CodeGraph, id: EntityId): EntityId | undefined {
  return folderFor(graph).containingType(id);
}

export function containingModule(graph: CodeGraph, id: EntityId): EntityId | undefined {
  return folderFor(graph).containingModule(id);
}

/**
 * The `directory` level's container of `id` (PLAN §28.3). Let M be its nearest
 * self-or-ancestor module (undefined when there is none) and D the nearest
 * self-or-ancestor DIRECTORY module of M. No D: M itself (a file at the root, a
 * stub module, a Java package). Without `depth`: D. With `depth` N: D when D
 * lies at most N directories below the root, else D's ancestor at depth N;
 * undefined when D sits on a malformed parent cycle and has no depth.
 *
 * @throws RangeError when `depth` is not an integer >= 1.
 */
export function containingDirectory(graph: CodeGraph, id: EntityId, depth?: number): EntityId | undefined {
  checkFoldDepth({ level: "directory", depth });
  return folderFor(graph).containingDirectory(id, depth);
}

/**
 * `depth` is an integer >= 1, and only the `directory` level takes one. Checked
 * before any work, in memory and in SQL alike.
 *
 * @throws RangeError naming the offending value.
 */
export function checkFoldDepth(options: { readonly level: FoldLevel; readonly depth?: number | undefined }): void {
  const { level, depth } = options;
  if (depth === undefined) return;
  if (level !== "directory") {
    throw new RangeError(`fold: depth ${String(depth)} is given at level "${level}"; only the "directory" level takes a depth`);
  }
  if (!Number.isInteger(depth) || depth < 1) {
    throw new RangeError(`fold: depth must be an integer >= 1, got ${String(depth)}`);
  }
}

/** The level as a person reads it, the depth included: `module`, `directory (depth 2)`. */
export function foldLevelLabel(folded: { readonly level: FoldLevel; readonly depth?: number | undefined }): string {
  return folded.depth === undefined ? folded.level : `${folded.level} (depth ${folded.depth})`;
}

/**
 * One aggregated edge between two folded nodes. Folding 24 600 base edges to
 * type level produces many parallel edges between the same pair; collapsing
 * them to a bare pair would discard exactly what makes the result auditable,
 * so the weight and what it aggregated are kept (decision 2).
 */
export interface FoldedEdge {
  readonly from: EntityId;
  readonly to: EntityId;
  /** Number of base edges aggregated into this one. */
  readonly count: number;
  readonly kinds: ReadonlySet<EdgeKind>;
  readonly provenances: ReadonlySet<Provenance>;
  /**
   * True when both endpoints folded onto the same node — a method calling a
   * sibling method of its own class. Legitimate at the fold level, and NOT the
   * forbidden `from === to` of the stored model. Kept and flagged; callers that
   * want a strict dependency graph filter on it.
   */
  readonly selfLoop: boolean;
}

export interface FoldedNode {
  readonly id: EntityId;
  readonly kind: string;
  readonly name: string | undefined;
  readonly isStub: boolean;
  /**
   * How many base entities folded into this node (itself included, when it is
   * one). A directory module is never a member, at any level: at `directory`
   * level a directory node counts the files below it and their code, not the
   * directories between.
   */
  readonly members: number;
}

export interface FoldDiagnostics {
  /** Entities with no container at this level, sorted. Excluded from the graph. */
  readonly unfoldableEntities: readonly EntityId[];
  /** Base edges dropped because an endpoint had no container in this view. */
  readonly droppedEdges: number;
  /** Base edges aggregated into `edges`. */
  readonly foldedEdges: number;
}

/** The folded graph: nodes and aggregated edges, both deterministically sorted. */
export interface FoldedGraph {
  readonly level: FoldLevel;
  /** The `directory` level's depth, present only when the fold was asked for one. */
  readonly depth?: number;
  readonly view: ViewDescriptor;
  /** Sorted by id. */
  readonly nodes: readonly FoldedNode[];
  /** Sorted by (from, to). */
  readonly edges: readonly FoldedEdge[];
  readonly diagnostics: FoldDiagnostics;

  node(id: EntityId): FoldedNode | undefined;
  /** Derived in memory, like every inverse index (CLAUDE.md invariant 4). */
  outgoing(id: EntityId): readonly FoldedEdge[];
  incoming(id: EntityId): readonly FoldedEdge[];
}

export interface FoldOptions {
  readonly level: FoldLevel;
  /** Defaults to `identityView`. */
  readonly view?: View;
  /** Restrict to these base edge kinds; defaults to all of them. */
  readonly edgeKinds?: readonly EdgeKind[];
  /** Drop folding-induced self-loops entirely. Defaults to false (keep, flagged). */
  readonly dropSelfLoops?: boolean;
  /**
   * `directory` level only: fold to the directory this many directories below
   * the root (an integer >= 1); a file written higher up folds to its own
   * directory. Absent: each file's own directory. Anything else is a RangeError.
   */
  readonly depth?: number;
}

/**
 * The endpoints are CARRIED here, not recovered by splitting a packed map key:
 * an id is an opaque string that may contain any character (CLAUDE.md invariant
 * 7), so a packed key would make the folded endpoints depend on some separator
 * never occurring inside an id — a silent corruption on the day one does.
 */
interface Accumulator {
  readonly from: EntityId;
  readonly to: EntityId;
  count: number;
  kinds: Set<EdgeKind>;
  provenances: Set<Provenance>;
}

/**
 * Fold the graph to `level` under `view`. Pure: the base model is only read.
 *
 * An entity is foldable only when its container exists AND the view keeps that
 * container — a projection may not contain a node it excludes.
 */
export function foldGraph(graph: CodeGraph, options: FoldOptions): FoldedGraph {
  checkFoldDepth(options);
  const view = options.view ?? identityView;
  const level = options.level;
  const folder = folderFor(graph);
  const kinds = options.edgeKinds === undefined ? undefined : new Set<EdgeKind>(options.edgeKinds);
  const containerAt =
    level === "directory"
      ? (id: EntityId) => folder.containingDirectory(id, options.depth)
      : (id: EntityId) => folder.container(id, level);
  // At `type` and `module` level a directory is no container: the fold is what it was without one (§28.2).
  const directoryIsContainer = level === "directory";

  const containerOf = new Map<EntityId, EntityId>();
  const unfoldable: EntityId[] = [];
  const members = new Map<EntityId, number>();

  for (const id of graph.ids()) {
    const entity = graph.entity(id);
    // A directory is never a member and never unfoldable, at any level.
    if (entity === undefined || !view.entity(entity, graph) || isDirectoryModule(entity)) continue;
    const container = containerAt(id);
    const containerEntity = container === undefined ? undefined : graph.entity(container);
    if (
      container === undefined ||
      containerEntity === undefined ||
      !view.entity(containerEntity, graph) ||
      (!directoryIsContainer && isDirectoryModule(containerEntity))
    ) {
      unfoldable.push(id);
      continue;
    }
    containerOf.set(id, container);
    members.set(container, (members.get(container) ?? 0) + 1);
  }

  // from -> to -> accumulator: nested, so no id is ever packed into a key.
  const aggregated = new Map<EntityId, Map<EntityId, Accumulator>>();
  let droppedEdges = 0;
  let foldedEdges = 0;

  for (const edge of graph.edges) {
    if (kinds !== undefined && !kinds.has(edge.edge)) continue;
    if (!includesEdge(view, graph, edge)) continue;
    const from = containerOf.get(edge.from);
    const to = containerOf.get(edge.to);
    if (from === undefined || to === undefined) {
      droppedEdges += 1;
      continue;
    }
    if (from === to && options.dropSelfLoops === true) continue;

    let byTarget = aggregated.get(from);
    if (byTarget === undefined) {
      byTarget = new Map<EntityId, Accumulator>();
      aggregated.set(from, byTarget);
    }
    const entry = byTarget.get(to);
    if (entry === undefined) {
      byTarget.set(to, {
        from,
        to,
        count: 1,
        kinds: new Set([edge.edge]),
        provenances: new Set([edge.provenance]),
      });
    } else {
      entry.count += 1;
      entry.kinds.add(edge.edge);
      entry.provenances.add(edge.provenance);
    }
    foldedEdges += 1;
  }

  const nodes: FoldedNode[] = sortIds(members.keys()).map((id) => {
    const entity = graph.entity(id);
    return {
      id,
      kind: entity?.kind ?? "unknown",
      name: entity === undefined ? undefined : entityName(entity),
      isStub: entity !== undefined && isStubEntity(entity),
      members: members.get(id) ?? 0,
    };
  });

  const edges: FoldedEdge[] = [];
  for (const byTarget of aggregated.values()) {
    for (const entry of byTarget.values()) {
      edges.push({
        from: entry.from,
        to: entry.to,
        count: entry.count,
        kinds: entry.kinds as ReadonlySet<EdgeKind>,
        provenances: entry.provenances as ReadonlySet<Provenance>,
        selfLoop: entry.from === entry.to,
      });
    }
  }
  return assembleFoldedGraph(
    level,
    view.descriptor,
    nodes,
    edges,
    { unfoldableEntities: unfoldable, droppedEdges, foldedEdges },
    options.depth,
  );
}

const EMPTY_EDGES: readonly FoldedEdge[] = Object.freeze([]);

/**
 * Sort, index and freeze a folded graph.
 *
 * Shared, because there is now a SECOND producer: `foldFromStore` answers the
 * same question in SQL (`store/fold-sql.ts`). Two assemblers would be two
 * chances to sort differently or to index one side and not the other, and the
 * difference would surface as a changed byte in a report rather than as an
 * error — so both hand their nodes, edges and diagnostics here and neither owns
 * the shape.
 *
 * Ordering is imposed here rather than assumed of the caller: canonical order
 * belongs to the model, and a SQL producer's rows arrive in the engine's.
 */
export function assembleFoldedGraph(
  level: FoldLevel,
  view: ViewDescriptor,
  nodes: FoldedNode[],
  edges: FoldedEdge[],
  diagnostics: {
    unfoldableEntities: readonly EntityId[];
    droppedEdges: number;
    foldedEdges: number;
  },
  depth?: number,
): FoldedGraph {
  nodes.sort((a, b) => compareIds(a.id, b.id));
  edges.sort((a, b) => compareIds(a.from, b.from) || compareIds(a.to, b.to));

  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  const outgoing = new Map<EntityId, FoldedEdge[]>();
  const incoming = new Map<EntityId, FoldedEdge[]>();
  for (const edge of edges) {
    const out = outgoing.get(edge.from);
    if (out === undefined) outgoing.set(edge.from, [edge]);
    else out.push(edge);
    const inc = incoming.get(edge.to);
    if (inc === undefined) incoming.set(edge.to, [edge]);
    else inc.push(edge);
  }

  return {
    level,
    // Absent, not `undefined`, at the other levels: nothing they serialize changes.
    ...(depth === undefined ? {} : { depth }),
    view,
    nodes: Object.freeze(nodes),
    edges: Object.freeze(edges),
    diagnostics: {
      unfoldableEntities: Object.freeze(sortIds(diagnostics.unfoldableEntities)),
      droppedEdges: diagnostics.droppedEdges,
      foldedEdges: diagnostics.foldedEdges,
    },
    node: (id) => byId.get(id),
    outgoing: (id) => outgoing.get(id) ?? EMPTY_EDGES,
    incoming: (id) => incoming.get(id) ?? EMPTY_EDGES,
  };
}
