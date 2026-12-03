import { getProfile, type EdgeMultiplicity, type EntityId } from "@codegraph/core";
import {
  directoryDepth,
  directoryImportGraph,
  entityName,
  hasTrait,
  identityView,
  isDirectoryModule,
  type BoundaryResult,
  type CodeGraph,
  type DomainFacts,
  type FoldedGraph,
  type ModuleFact,
  type ModuleImportFact,
  type OperationFact,
  type TypeDossier,
  type View,
} from "@codegraph/analyzer";
import { sortIds } from "@codegraph/analyzer";
import { BASE_LEVELS, LEVELS, type Level } from "./schema.js";

/**
 * WHAT GETS EXPLAINED. A unit is one thing the walk asks the model about:
 *
 *   operation  a method or constructor that is a DIRECT member of a type
 *              (`member`); since M26 also every invocable that stands in a
 *              MODULE — no type and no other invocable above it: a function,
 *              one bound to a variable, a nameless one handed to a framework
 *              at the top level (`module`) — and every invocable the walk's
 *              boundaries file names as an entry, wherever it is written
 *              (`standalone`, docs/insights.md IN-15). Anything else written
 *              inside an operation unit (a lambda, a local function) is never
 *              a unit: its calls roll up to the nearest unit around it in the
 *              domain-facts dossier, and its source sits inside that span.
 *   type       every non-stub corpus type the dossier covers.
 *   module     every non-stub corpus module the dossier covers.
 *   directory  (M27d, only when the walk names the level) every directory
 *              module with a module or directory unit below it: a directory is
 *              never a module unit, and is one of its own only when asked.
 *
 * All three come from the domain-facts artifact, so "kept by the view" and
 * "internal vs external" are decided once, there, and never re-derived here.
 * A nameless invocable whose nearest container is a TYPE (a field's lambda)
 * stays what it was — no unit — unless the boundaries file names it.
 */

/** Why an operation is a unit: a type's direct member (the rule before M26), a module's own, or an entry standing alone. */
export type OperationRule = "member" | "module" | "standalone";

export interface OperationUnit {
  readonly id: EntityId;
  /** The dossier type above it: the one that declares it, or holds what it is written in; undefined when none does (M26). */
  readonly typeId: EntityId | undefined;
  readonly rule: OperationRule;
  /**
   * The unit whose prompt shows it among its parts and which is asked after
   * it: its type, else its module. Never the operation a `standalone` one is
   * written in: a handler calls the helpers its registering function declares
   * (they roll up to that function), so holding it there would close a cycle.
   */
  readonly container: EntityId;
  /**
   * How a person reads a unit that is no type's member: its name, or for a
   * nameless one `<nearest named ancestor> › <kind> (line N)`. Undefined for a
   * `member`, which keeps the name it always had.
   */
  readonly label: string | undefined;
  readonly fact: OperationFact;
  /** Set when the heuristics below say no model call is needed. */
  readonly template: TemplateKind | undefined;
}

/** A directory module asked as a unit (M27d): what is written directly in it, and what it imports. */
export interface DirectoryUnit {
  readonly id: EntityId;
  readonly kind: string;
  readonly name: string | undefined;
  /** The directory units whose `parent` it is, sorted. */
  readonly directories: readonly EntityId[];
  /** The module units whose `parent` it is, sorted. */
  readonly modules: readonly EntityId[];
  /** The directory with its whole subtree against its peers: its node's edges in the import layer folded at its own depth. */
  readonly imports: readonly ModuleImportFact[];
}

export interface UnitSet {
  /** Sorted by id. */
  readonly operations: ReadonlyMap<EntityId, OperationUnit>;
  readonly types: ReadonlyMap<EntityId, TypeDossier>;
  readonly modules: ReadonlyMap<EntityId, ModuleFact>;
  /** Sorted by id; empty unless collected with `directories`. */
  readonly directories: ReadonlyMap<EntityId, DirectoryUnit>;
  /** The levels this set was collected for: `BASE_LEVELS`, and `directory` when asked — what every per-level count is keyed by. */
  readonly levels: readonly Level[];
  levelOf(id: EntityId): Level | undefined;
  /**
   * The operation units a type or module holds beyond a type's own members
   * (M26), sorted: a module's functions and nameless operations, the entries
   * written inside its members. Empty for every unit of a corpus whose
   * invocables all sit in types.
   */
  heldBy(id: EntityId): readonly EntityId[];
  /**
   * The operation unit an entity's facts belong to: itself, or the nearest
   * ancestor operation below the enclosing type or module. Undefined for
   * anything that is not inside an operation unit (a type, a field, a stub).
   */
  enclosingOperation(id: EntityId): EntityId | undefined;
}

export const TEMPLATE_KINDS = ["getter", "setter", "objectContract", "trivialConstructor"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

const OBJECT_CONTRACT = new Set(["equals", "hashCode", "toString", "compareTo"]);

/** Statement lines: the extractor's `sloc` when measured, else the gross span. Absent = unknown = large. */
function linesOf(op: OperationFact): number {
  return op.metrics?.["sloc"] ?? op.loc ?? Number.POSITIVE_INFINITY;
}

function complexityOf(op: OperationFact): number {
  return op.metrics?.["cyclomatic"] ?? Number.POSITIVE_INFINITY;
}

/**
 * THE TRIVIAL-MEMBER RULE — every input is a fact the model carries, never a
 * guess about the source text. A member is templated only when it does nothing
 * a domain reader needs explained: no branch, no throw, no call into the
 * corpus, and at most one field touched. Anything with a `throws` fact or a
 * corpus call is never trivial, however short.
 */
export function classifyTemplate(op: OperationFact, type: TypeDossier): TemplateKind | undefined {
  if (op.throws.length > 0) return undefined;
  if (op.invocations.some((call) => !call.external)) return undefined;
  if (complexityOf(op) > 1) return undefined;
  const lines = linesOf(op);
  const reads = op.accesses.filter((a) => a.isRead && !a.isWrite).length;
  const writes = op.accesses.filter((a) => a.isWrite).length;
  const name = op.name ?? "";

  if (op.kind === "constructor") {
    // Field-assigning constructor: only writes, at most one per line of body.
    return reads === 0 && lines <= writes + 2 ? "trivialConstructor" : undefined;
  }
  if (OBJECT_CONTRACT.has(name)) return lines <= 6 ? "objectContract" : undefined;
  if (lines > 3) return undefined;
  const fieldNames = new Set(type.fields.map((f) => f.name));
  if (/^set[A-Z]/u.test(name) && writes <= 1 && reads === 0) return "setter";
  if ((/^(?:get|is|has)[A-Z]/u.test(name) || fieldNames.has(name)) && writes === 0 && reads <= 1) return "getter";
  return undefined;
}

/**
 * MM-6 FOLD. The facts the walk sees are the multiset the producer emitted
 * before it named members, so a store is not re-asked after a mere extractor
 * upgrade: the rendered lines, the facts digest, the fingerprint and the token
 * estimate all see what they saw before. The member is dropped from every fact,
 * unless a walk definition opts in (`context.members`, `collectUnits`'s
 * `members`): then every fact keeps it and nothing is folded.
 *
 * How many facts that is depends on the PRODUCER, as its profile states
 * (`edgeMultiplicity`):
 *  - `set` (Java…): the extractor merged equal edges, so naming members split
 *    one edge into one per member (`v.isEmpty() ? null : v.get(0)`). Among
 *    facts equal on everything but `member`, those naming the first member seen
 *    are kept, the others folded: the one edge is one again;
 *  - `repeat` (Elixir, TypeScript), or no value: the extractor wrote one edge
 *    per occurrence and still does, so N facts stay N, member dropped.
 * Facts that differ by anchor, flags or provenance are never touched.
 */
export function foldMembers<F extends { readonly member?: string }>(
  facts: readonly F[],
  multiplicity: EdgeMultiplicity | undefined,
): Omit<F, "member">[] {
  const first = new Map<string, string | undefined>();
  const kept: Omit<F, "member">[] = [];
  for (const fact of facts) {
    const { member, ...rest } = fact;
    if (multiplicity === "set") {
      const key = JSON.stringify(rest);
      if (!first.has(key)) first.set(key, member);
      else if (first.get(key) !== member) continue;
    }
    kept.push(rest);
  }
  return kept;
}

function foldedFact(fact: OperationFact, multiplicity: EdgeMultiplicity | undefined): OperationFact {
  if (!fact.invocations.some((c) => c.member !== undefined) && !fact.accesses.some((a) => a.member !== undefined)) {
    return fact;
  }
  return {
    ...fact,
    invocations: foldMembers(fact.invocations, multiplicity),
    accesses: foldMembers(fact.accesses, multiplicity),
  };
}

/** Each entity's producer multiplicity, read from its model's header `lang` and that profile. */
function multiplicityOf(graph: CodeGraph): (id: EntityId) => EdgeMultiplicity | undefined {
  const byId = new Map<EntityId, EdgeMultiplicity | undefined>();
  for (const model of graph.union.models) {
    const multiplicity = getProfile(model.lang)?.edgeMultiplicity;
    for (const entity of model.entities) if (!byId.has(entity.id)) byId.set(entity.id, multiplicity);
  }
  return (id) => byId.get(id);
}

export interface CollectOptions {
  /** Keep each fact's MM-6 member, a set producer's split facts unfolded (a definition's `context.members`). */
  readonly members?: boolean;
  /**
   * The invocables that stand on their own (M26 S2: `standaloneEntries`), the
   * set `buildDomainFacts` was given: a type's direct lambda among them is a
   * unit too. Absent: none.
   */
  readonly standalone?: ReadonlySet<EntityId>;
  /** The walk names the level `directory` (M27d): collect its units. Absent: none, and nothing else differs. */
  readonly directories?: boolean;
  /** The view the facts were built under: what a directory's imports are folded through. Absent: `identityView`. */
  readonly view?: View;
}

/**
 * M26 S2: the invocables a boundaries file names as entries — the ids an
 * inbound rule CLASSIFIED (a `no caller` row is not one), that the model
 * declares as invocables. What `buildDomainFacts` and `collectUnits` stand
 * apart. A named one is already a unit wherever it is a member; the rule is
 * for the nameless handlers (and nested functions) a framework is handed.
 */
export function standaloneEntries(graph: CodeGraph, boundaries: BoundaryResult): ReadonlySet<EntityId> {
  const ids = new Set<EntityId>();
  for (const row of boundaries.entries) {
    if (row.rule === null) continue;
    const entity = graph.entity(row.entry);
    if (entity === undefined || graph.isStub(row.entry) || !hasTrait(entity, "TInvocable") || hasTrait(entity, "TType") || hasTrait(entity, "TModule")) continue;
    ids.add(row.entry);
  }
  return ids;
}

/** `<nearest named ancestor> › <kind> (line N)`: what a person reads for a nameless unit. */
function namelessLabel(graph: CodeGraph, fact: OperationFact): string {
  let ancestor: string | undefined;
  for (let id = graph.parentOf(fact.id); id !== undefined && ancestor === undefined; id = graph.parentOf(id)) {
    const entity = graph.entity(id);
    if (entity === undefined) break;
    ancestor = entityName(entity);
  }
  const line = fact.anchor === undefined ? "" : ` (line ${fact.anchor.span[0]})`;
  return `${ancestor ?? fact.id} › ${fact.kind}${line}`;
}

export function collectUnits(graph: CodeGraph, facts: DomainFacts, options: CollectOptions = {}): UnitSet {
  const multiplicity = multiplicityOf(graph);
  const standalone = options.standalone ?? new Set<EntityId>();
  const operations = new Map<EntityId, OperationUnit>();
  const types = new Map<EntityId, TypeDossier>();
  const modules = new Map<EntityId, ModuleFact>();
  const factOf = (raw: OperationFact): OperationFact => (options.members === true ? raw : foldedFact(raw, multiplicity(raw.id)));
  const held: { readonly raw: OperationFact; readonly typeId: EntityId | undefined; readonly rule: OperationRule; readonly container: EntityId }[] = [];

  for (const dossier of facts.types) {
    types.set(dossier.id, dossier);
    for (const raw of dossier.operations) {
      if (raw.kind === "lambda") {
        if (standalone.has(raw.id)) held.push({ raw, typeId: dossier.id, rule: "standalone", container: dossier.id });
        continue;
      }
      const folded = foldedFact(raw, multiplicity(raw.id));
      operations.set(raw.id, {
        id: raw.id,
        typeId: dossier.id,
        rule: "member",
        container: dossier.id,
        label: undefined,
        fact: options.members === true ? raw : folded,
        // On the folded facts either way: the opt-in names members, it moves no template.
        template: classifyTemplate(folded, dossier),
      });
    }
    for (const raw of dossier.standalone ?? []) held.push({ raw, typeId: dossier.id, rule: "standalone", container: dossier.id });
  }
  for (const module of facts.modules) {
    modules.set(module.id, module);
    for (const raw of module.operations ?? []) held.push({ raw, typeId: undefined, rule: "module", container: module.id });
    for (const raw of module.standalone ?? []) held.push({ raw, typeId: undefined, rule: "standalone", container: module.id });
  }
  const heldBy = new Map<EntityId, EntityId[]>();
  for (const { raw, typeId, rule, container } of held) {
    const bucket = heldBy.get(container);
    if (bucket === undefined) heldBy.set(container, [raw.id]);
    else bucket.push(raw.id);
    operations.set(raw.id, {
      id: raw.id,
      typeId,
      rule,
      container,
      label: raw.name ?? namelessLabel(graph, raw),
      fact: factOf(raw),
      template: undefined,
    });
  }
  for (const [id, bucket] of heldBy) heldBy.set(id, sortIds(bucket));

  const sortedOperations = new Map(sortIds([...operations.keys()]).map((id) => [id, operations.get(id)!]));
  const sortedTypes = new Map(sortIds([...types.keys()]).map((id) => [id, types.get(id)!]));
  const sortedModules = new Map(sortIds([...modules.keys()]).map((id) => [id, modules.get(id)!]));

  const enclosing = new Map<EntityId, EntityId | undefined>();
  const enclosingOperation = (id: EntityId): EntityId | undefined => {
    if (enclosing.has(id)) return enclosing.get(id);
    let current: EntityId | undefined = id;
    let found: EntityId | undefined;
    const path: EntityId[] = [];
    while (current !== undefined) {
      if (sortedOperations.has(current)) {
        found = current;
        break;
      }
      const entity = graph.entity(current);
      if (entity === undefined || hasTrait(entity, "TType") || hasTrait(entity, "TModule")) break;
      path.push(current);
      current = graph.parentOf(current);
    }
    for (const visited of path) enclosing.set(visited, found);
    enclosing.set(id, found);
    return found;
  };

  const directories = options.directories === true ? collectDirectories(graph, sortedModules, options.view ?? identityView) : new Map<EntityId, DirectoryUnit>();

  return {
    operations: sortedOperations,
    types: sortedTypes,
    modules: sortedModules,
    directories,
    levels: options.directories === true ? LEVELS : BASE_LEVELS,
    heldBy: (id) => heldBy.get(id) ?? [],
    levelOf: (id) =>
      sortedOperations.has(id)
        ? "operation"
        : sortedTypes.has(id)
          ? "type"
          : sortedModules.has(id)
            ? "module"
            : directories.has(id)
              ? "directory"
              : undefined,
    enclosingOperation,
  };
}

/**
 * The directory units, bottom-up: a directory module the view keeps is one when a module unit or a directory unit
 * stands directly below it (its `parent`). Told by `isDirectoryModule` alone, never by a kind or a path.
 */
function collectDirectories(graph: CodeGraph, modules: ReadonlyMap<EntityId, ModuleFact>, view: View): ReadonlyMap<EntityId, DirectoryUnit> {
  const below = new Map<EntityId, { directories: EntityId[]; modules: EntityId[] }>();
  const isDirectory = (id: EntityId): boolean => {
    const entity = graph.entity(id);
    return entity !== undefined && isDirectoryModule(entity) && view.entity(entity, graph);
  };
  // Memoized, cycle-guarded: a directory on a malformed parent cycle holds what its children hold, once.
  const holds = new Map<EntityId, boolean>();
  const visit = (id: EntityId): boolean => {
    const known = holds.get(id);
    if (known !== undefined) return known;
    holds.set(id, false);
    const found = { directories: [] as EntityId[], modules: [] as EntityId[] };
    for (const child of graph.childrenOf(id)) {
      if (modules.has(child)) found.modules.push(child);
      else if (isDirectory(child) && visit(child)) found.directories.push(child);
    }
    const unit = found.modules.length > 0 || found.directories.length > 0;
    holds.set(id, unit);
    if (unit) below.set(id, { directories: sortIds(found.directories), modules: sortIds(found.modules) });
    return unit;
  };
  for (const id of graph.ids()) if (isDirectory(id)) visit(id);

  const folds = new Map<number, FoldedGraph>();
  const importsOf = (id: EntityId): ModuleImportFact[] => {
    const depth = directoryDepth(graph, id);
    if (depth === undefined) return [];
    let folded = folds.get(depth);
    if (folded === undefined) folds.set(depth, (folded = directoryImportGraph(graph, view, depth)));
    const imports = folded;
    // A self-loop is an import between two files of its subtree: written in it, not a dependency of it.
    return imports.outgoing(id).flatMap((edge) => {
      if (edge.selfLoop) return [];
      const target = imports.node(edge.to);
      return [{ to: edge.to, ...(target?.name === undefined ? {} : { name: target.name }), count: edge.count, external: target?.isStub ?? true }];
    });
  };

  const out = new Map<EntityId, DirectoryUnit>();
  for (const id of sortIds([...below.keys()])) {
    const entity = graph.entity(id)!;
    const { directories, modules: files } = below.get(id)!;
    out.set(id, { id, kind: entity.kind, name: entityName(entity), directories, modules: files, imports: importsOf(id) });
  }
  return out;
}
