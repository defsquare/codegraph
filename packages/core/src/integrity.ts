import type { TraitName } from "./names.js";
import type { Entity } from "./entity.js";
import { MEMBER_EDGE_KINDS, RECEIVER_EDGE_KINDS, type Edge } from "./edges.js";
import { argumentReferences, literalReferences, type Literal, type LiteralReference, type NamedArgument } from "./literal.js";
import { typeExprReferences, type TypeExpr } from "./type-expr.js";
import { ARGUMENT_EDGE_KINDS, UNDER_EDGE_KINDS } from "./site.js";
import type { Model } from "./model.js";

/**
 * Graph-level integrity (CLAUDE.md invariants 4 and 10). These are helpers, not
 * a stage of the pipeline: they are profile-independent and structural, so they
 * live in core, and the analyzer (M3) calls them over the union of models
 * rather than reimplementing them.
 *
 * Deliberately NOT part of `parseModel`/`validateModel`: closure only holds
 * over a whole corpus, and a single model.json may legitimately reference ids
 * declared by another model in the union.
 */

/**
 * The trait keys whose values are EntityIds — the outgoing references an entity
 * can make (METAMODEL.md §3). Pinned by a test against the §3 tables so a new
 * referencing trait cannot be added without teaching closure about it.
 *
 * Note what is absent: there is no `callers`, `subtypes`, `importers` — nor
 * `children`, the inverse of `parent` (MM-2). All inverse views are derived in
 * memory by the analyzer and never serialized (CLAUDE.md invariant 4), so
 * closure never has to walk one.
 */
export const ENTITY_REFERENCE_KEYS = {
  TChildOf: { key: "parent", many: false },
  TAttachedTo: { key: "attachedTo", many: false },
  TTypedEntity: { key: "declaredType", many: false },
  TWithParameters: { key: "parameters", many: true },
  TWithLocalVariables: { key: "localVariables", many: true },
} as const satisfies Partial<Record<TraitName, { key: string; many: boolean }>>;

/** One dangling reference: where it was written and which id failed to resolve. */
export interface UnknownReference {
  readonly path: string;
  readonly id: string;
}

/**
 * `TWithValue` is deliberately NOT in the table above: its references are a
 * TREE (an array of annotations, each with arguments, each possibly a class
 * literal — §1.6), not a key holding an id. Closure still reaches every one of
 * them, through `literalReferences`, which is why this is stated here rather
 * than left to a reader to notice.
 */
function valueReferences(entity: Entity, index: number): UnknownReference[] {
  if (!entity.traits.includes("TWithValue")) return [];
  const value = (entity as unknown as Record<string, unknown>)["value"];
  if (value === undefined) return [];
  return literalReferences(value as Literal, `entities[${index}].value`);
}

/**
 * `TTypedEntity.typeExpr` (MM-7) is a tree for the same reason, and is walked
 * the same way: its `declaredType` sibling stays in the table above.
 */
function typeExprRefs(entity: Entity, index: number): UnknownReference[] {
  if (!entity.traits.includes("TTypedEntity")) return [];
  const expr = (entity as unknown as Record<string, unknown>)["typeExpr"];
  if (expr === undefined) return [];
  return typeExprReferences(expr as TypeExpr, `entities[${index}].typeExpr`);
}

function entityReferences(entity: Entity, index: number): UnknownReference[] {
  const out: UnknownReference[] = [];
  const bag = entity as unknown as Record<string, unknown>;
  const declared = new Set<string>(entity.traits);

  for (const [trait, spec] of Object.entries(ENTITY_REFERENCE_KEYS)) {
    if (!declared.has(trait)) continue;
    const value = bag[spec.key];
    if (spec.many) {
      if (!Array.isArray(value)) continue;
      value.forEach((id, i) => {
        if (typeof id === "string") out.push({ path: `entities[${index}].${spec.key}[${i}]`, id });
      });
    } else if (typeof value === "string") {
      out.push({ path: `entities[${index}].${spec.key}`, id: value });
    }
  }

  return out;
}

function edgeReferences(edge: Edge, index: number): UnknownReference[] {
  const out: UnknownReference[] = [
    { path: `edges[${index}].from`, id: edge.from },
    { path: `edges[${index}].to`, id: edge.to },
  ];
  edge.candidates?.forEach((id, i) => out.push({ path: `edges[${index}].candidates[${i}]`, id }));
  // Arguments carry ids too (§1.6): a class literal, an enum constant's type,
  // a nested annotation's type — and at a call or throw site (MM-9) the
  // corpus invocable passed as a value.
  const args = (edge as { arguments?: readonly NamedArgument[] }).arguments;
  if (args !== undefined) out.push(...argumentReferences(args, `edges[${index}].arguments`));
  return out;
}

/**
 * Every id a model points at: edge endpoints and candidates, plus the
 * containment, attachment and type references entities declare.
 */
export function references(model: Model): UnknownReference[] {
  const out: UnknownReference[] = [];
  model.entities.forEach((entity, i) => {
    out.push(...entityReferences(entity, i));
    out.push(...valueReferences(entity, i));
    out.push(...typeExprRefs(entity, i));
  });
  model.edges.forEach((edge, i) => out.push(...edgeReferences(edge, i)));
  return out;
}

/**
 * Graph closure (CLAUDE.md invariant 10): every reference must resolve to a
 * declared entity. Stubs count as known — they ARE declared entities, merely
 * degraded ones (METAMODEL.md §6). `known` supplies ids declared by sibling
 * models when checking one model of a multi-language union.
 */
export function unknownReferences(
  model: Model,
  known: Iterable<string> = [],
): UnknownReference[] {
  const declared = new Set<string>(known);
  for (const entity of model.entities) declared.add(entity.id);
  return references(model).filter((ref) => !declared.has(ref.id));
}

/** Why an edge may not carry its `member` (MM-6). */
export type MemberViolationReason = "kind" | "target-not-stub";

export interface MemberViolation {
  readonly path: string;
  readonly edge: Edge;
  readonly reason: MemberViolationReason;
}

/**
 * MM-6's rule: `member` present ⇒ the kind is one of `MEMBER_EDGE_KINDS` AND
 * the target is a stub. A member of a corpus type is an entity, and the edge
 * already points at it. A target this model does not declare is closure's
 * finding, not this one's, so it is not reported twice.
 */
export function memberViolations(model: Model): MemberViolation[] {
  const stub = new Map<string, boolean>();
  for (const entity of model.entities) {
    stub.set(entity.id, (entity as unknown as Record<string, unknown>)["isStub"] === true);
  }
  const out: MemberViolation[] = [];
  model.edges.forEach((edge, index) => {
    if (edge.member === undefined) return;
    const path = `edges[${index}]`;
    if (!(MEMBER_EDGE_KINDS as readonly string[]).includes(edge.edge)) out.push({ path, edge, reason: "kind" });
    else if (stub.get(edge.to) === false) out.push({ path, edge, reason: "target-not-stub" });
  });
  return out;
}

/** Why an edge may not carry its `receiver` (MM-8). */
export type ReceiverViolationReason = "kind" | "target-stub";

export interface ReceiverViolation {
  readonly path: string;
  readonly edge: Edge;
  readonly reason: ReceiverViolationReason;
}

/**
 * MM-8's rule: `receiver` present ⇒ the kind is `access` AND the target is not
 * a stub. A stub has no members (METAMODEL.md §6), so nothing the model holds
 * says the field reached needs an instance. A target this model does not
 * declare is closure's finding, not this one's, so it is not reported twice.
 */
export function receiverViolations(model: Model): ReceiverViolation[] {
  const stub = new Map<string, boolean>();
  for (const entity of model.entities) {
    stub.set(entity.id, (entity as unknown as Record<string, unknown>)["isStub"] === true);
  }
  const out: ReceiverViolation[] = [];
  model.edges.forEach((edge, index) => {
    if (edge.receiver === undefined) return;
    const path = `edges[${index}]`;
    if (!(RECEIVER_EDGE_KINDS as readonly string[]).includes(edge.edge)) out.push({ path, edge, reason: "kind" });
    else if (stub.get(edge.to) === true) out.push({ path, edge, reason: "target-stub" });
  });
  return out;
}

/** Why an edge may not carry what it says a site writes (MM-9). */
export type SiteViolationReason = "arguments-kind" | "under-kind" | "not-invocable";

export interface SiteViolation {
  readonly path: string;
  readonly edge: Edge;
  readonly reason: SiteViolationReason;
  /** `not-invocable`: the entity the value names. */
  readonly id?: string;
}

/**
 * MM-9's rules: `arguments` only on `ARGUMENT_EDGE_KINDS`, `under` only on
 * `UNDER_EDGE_KINDS`, and an `invocable` value, anywhere inside the
 * arguments, names an entity carrying `TInvocable` — a corpus function,
 * method or nameless invocable; a type, a variable or a stub (a type or a
 * module, never a member) is none. An id this model does not declare is
 * closure's finding, not this one's, so it is not reported twice.
 */
export function siteViolations(model: Model): SiteViolation[] {
  const invocable = new Map<string, boolean>();
  for (const entity of model.entities) invocable.set(entity.id, entity.traits.includes("TInvocable"));
  const out: SiteViolation[] = [];
  model.edges.forEach((edge, index) => {
    const bag = edge as { arguments?: readonly NamedArgument[]; under?: unknown };
    const path = `edges[${index}]`;
    if (bag.under !== undefined && !(UNDER_EDGE_KINDS as readonly string[]).includes(edge.edge)) {
      out.push({ path: `${path}.under`, edge, reason: "under-kind" });
    }
    if (bag.arguments === undefined) return;
    if (!(ARGUMENT_EDGE_KINDS as readonly string[]).includes(edge.edge)) {
      out.push({ path: `${path}.arguments`, edge, reason: "arguments-kind" });
      return;
    }
    for (const { path: at, id } of invocableValues(bag.arguments, `${path}.arguments`)) {
      if (invocable.get(id) === false) out.push({ path: at, edge, reason: "not-invocable", id });
    }
  });
  return out;
}

function invocableValues(args: readonly NamedArgument[], prefix: string): LiteralReference[] {
  const out: LiteralReference[] = [];
  const walk = (value: Literal, path: string): void => {
    if (value.k === "invocable") out.push({ path: `${path}.id`, id: value.id });
    else if (value.k === "array") value.items.forEach((item, i) => walk(item, `${path}.items[${i}]`));
    else if (value.k === "object") value.entries.forEach((entry, i) => walk(entry.value, `${path}.entries[${i}].value`));
    else if (value.k === "annotation") value.arguments.forEach((arg, i) => walk(arg.value, `${path}.arguments[${i}].value`));
  };
  args.forEach((argument, i) => walk(argument.value, `${prefix}[${i}].value`));
  return out;
}

/** Edges whose `from` equals its `to` — forbidden by METAMODEL.md §4. */
export function selfReferences(model: Model): { readonly path: string; readonly edge: Edge }[] {
  const out: { path: string; edge: Edge }[] = [];
  model.edges.forEach((edge, index) => {
    if (edge.from === edge.to) out.push({ path: `edges[${index}]`, edge });
  });
  return out;
}
