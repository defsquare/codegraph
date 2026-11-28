import type { EntityId } from "@codegraph/core";
import {
  hasTrait,
  type CodeGraph,
  type DomainFacts,
  type ModuleFact,
  type OperationFact,
  type TypeDossier,
} from "@codegraph/analyzer";
import { sortIds } from "@codegraph/analyzer";
import type { Level } from "./schema.js";

/**
 * WHAT GETS EXPLAINED. A unit is one thing the walk asks the model about:
 *
 *   operation  a method or constructor that is a DIRECT member of a type. A
 *              lambda or local block is never a unit: its calls already roll up
 *              to the enclosing operation in the domain-facts dossier, and its
 *              source sits inside the operation's span.
 *   type       every non-stub corpus type the dossier covers.
 *   module     every non-stub corpus module the dossier covers.
 *
 * All three come from the domain-facts artifact, so "kept by the view" and
 * "internal vs external" are decided once, there, and never re-derived here.
 */

export interface OperationUnit {
  readonly id: EntityId;
  /** The dossier type that declares it. */
  readonly typeId: EntityId;
  readonly fact: OperationFact;
  /** Set when the heuristics below say no model call is needed. */
  readonly template: TemplateKind | undefined;
}

export interface UnitSet {
  /** Sorted by id. */
  readonly operations: ReadonlyMap<EntityId, OperationUnit>;
  readonly types: ReadonlyMap<EntityId, TypeDossier>;
  readonly modules: ReadonlyMap<EntityId, ModuleFact>;
  levelOf(id: EntityId): Level | undefined;
  /**
   * The operation unit an entity's facts belong to: itself, or the nearest
   * ancestor operation below the enclosing type. Undefined for anything that
   * is not inside an operation unit (a type, a field, a stub).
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
 * MM-6 FOLD. An extractor that names members splits one site into one edge per
 * member it reaches (`v.isEmpty() ? null : v.get(0)`: `isEmpty` and `get` on the
 * `List` stub), where its own set used to merge them. A prompt never shows the
 * member, so facts equal on everything but `member` count as ONE here — the
 * rendered lines, the facts digest, the fingerprint and the token estimate all
 * see what they saw before the extractor named members, and a store is not
 * re-asked after a mere extractor upgrade. The member is dropped from what the
 * walk sees (a walk definition may later opt in to it: here is where it would
 * be kept). The fold is on `member` alone: among facts equal on everything
 * else, those naming the first member seen are kept, so two byte-identical
 * facts (a non-merging extractor's repeat) stay two, and facts that differ by
 * anchor, flags or provenance are untouched.
 */
export function foldMembers<F extends { readonly member?: string }>(facts: readonly F[]): Omit<F, "member">[] {
  const first = new Map<string, string | undefined>();
  const kept: Omit<F, "member">[] = [];
  for (const fact of facts) {
    const { member, ...rest } = fact;
    const key = JSON.stringify(rest);
    if (!first.has(key)) first.set(key, member);
    else if (first.get(key) !== member) continue;
    kept.push(rest);
  }
  return kept;
}

function foldedFact(fact: OperationFact): OperationFact {
  if (!fact.invocations.some((c) => c.member !== undefined) && !fact.accesses.some((a) => a.member !== undefined)) {
    return fact;
  }
  return { ...fact, invocations: foldMembers(fact.invocations), accesses: foldMembers(fact.accesses) };
}

export function collectUnits(graph: CodeGraph, facts: DomainFacts): UnitSet {
  const operations = new Map<EntityId, OperationUnit>();
  const types = new Map<EntityId, TypeDossier>();
  const modules = new Map<EntityId, ModuleFact>();

  for (const dossier of facts.types) {
    types.set(dossier.id, dossier);
    for (const raw of dossier.operations) {
      if (raw.kind === "lambda") continue;
      const fact = foldedFact(raw);
      operations.set(fact.id, {
        id: fact.id,
        typeId: dossier.id,
        fact,
        template: classifyTemplate(fact, dossier),
      });
    }
  }
  for (const module of facts.modules) modules.set(module.id, module);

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

  return {
    operations: sortedOperations,
    types: sortedTypes,
    modules: sortedModules,
    levelOf: (id) =>
      sortedOperations.has(id) ? "operation" : sortedTypes.has(id) ? "type" : sortedModules.has(id) ? "module" : undefined,
    enclosingOperation,
  };
}
