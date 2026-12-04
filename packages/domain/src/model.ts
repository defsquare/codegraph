import type { EntityId, SourceAnchor } from "@codegraph/core";

/**
 * THE VALUE BETWEEN `lower` AND `print` (PLAN.md §31.7): a Specy domain model
 * as data, at the `observed` level. Every name is held RAW and quoted by the
 * printer alone. Every element and every clause is {@link Grounded}: the code
 * entities it was lowered from, its evidence anchor, its basis, its findings.
 * The properties of §31.11 read this value, not the text.
 */

/**
 * How the lowering knows what it writes (§31.7, "The basis"). A clause rests on
 * the weakest of what it was made from: anything that needed an answer is
 * `claimed`, however many facts it also read.
 */
export const BASES = ["declared", "derived", "claimed", "said"] as const;
export type Basis = (typeof BASES)[number];

/** The closed list of §31.7. M31e writes the first two; M31f the others. */
export const FINDING_CODES = [
  "candidate-concept",
  "no-identity",
  "unowned-operation",
  "misplaced-behaviour",
  "safe-disagrees",
  "implied-command",
  "unraised-event",
  "unanchored-precondition",
  "unguarded-write",
  "unevidenced-transition",
  "unknown-state",
  "unqualified-dependency",
  "mutual-dependency",
] as const;
export type FindingCode = (typeof FINDING_CODES)[number];

export interface Finding {
  readonly code: FindingCode;
  readonly text: string;
}

export interface Evidence {
  /** Absent where the model anchors nothing (a Java package): the basis is printed alone. */
  readonly anchor: SourceAnchor | undefined;
  readonly basis: Basis;
}

/** What every element and clause carries: never one without a code entity (§31.11, property 3). */
export interface Grounded {
  /** The code entities it was lowered from, first the one it stands for. Never empty. */
  readonly entities: readonly EntityId[];
  readonly evidence: Evidence;
  readonly findings: readonly Finding[];
}

/** A name the text declares: an element (by its struct) or a module. */
export interface NameRef {
  readonly name: string;
  readonly entity: EntityId;
}

/** `primitiveType` of `domain.ebnf`, less `void` (no field holds nothing). */
export const PRIMITIVES = ["string", "int", "integer", "long", "decimal", "boolean", "date", "datetime", "time", "duration", "uuid"] as const;
export type Primitive = (typeof PRIMITIVES)[number];

/** `fieldType` of `domain.ebnf`, plus `opaque "…"` for what its type language cannot hold (§31.9, addition 2). */
export type DomainType =
  | { readonly k: "primitive"; readonly name: Primitive }
  | { readonly k: "collection"; readonly kind: "list" | "set" | "map"; readonly of: readonly DomainType[] }
  | { readonly k: "ref"; readonly ref: NameRef }
  | { readonly k: "opaque"; readonly text: string };

export interface FieldDecl extends Grounded {
  readonly name: string;
  readonly type: DomainType;
  /** The type expression says it may be absent (`T?`, an optional): the `optional` constraint. */
  readonly optional: boolean;
}

export interface Cardinality {
  readonly min: 0 | 1;
  readonly max: 1 | "n";
}

export interface ReferenceDecl extends Grounded {
  readonly name: string;
  readonly target: NameRef;
  readonly cardinality: Cardinality;
}

export interface IdentityDecl extends Grounded {
  readonly name: string;
  readonly type: DomainType;
  /** `answer`: the reading named it; `annotation`: an identity annotation marks it. */
  readonly from: "answer" | "annotation";
}

/** One item of an aggregate's `entities { … }`. */
export interface ContainedDecl extends Grounded {
  readonly target: NameRef;
  /** The aggregate's field whose type holds the contained entity: the composition's evidence. */
  readonly compositionField: string | undefined;
}

/** A clause naming one other element: a repository's `for`, an event's `about`. */
export interface RefClause extends Grounded {
  readonly target: NameRef;
}

export interface TextClause extends Grounded {
  readonly text: string;
}

export interface EnumValueDecl extends Grounded {
  readonly name: string;
  /** `= literal`, when the model holds the constant's value as one. */
  readonly value: string | undefined;
}

/** The keyword a struct is printed under (§31.7, "What becomes what"). */
export const ELEMENT_KINDS = [
  "enum",
  "value",
  "entity",
  "aggregate",
  "read-only entity",
  "command",
  "query",
  "event",
  "error event",
  "external event",
  "temporal event",
  "domain service",
  "application service",
  "infrastructure service",
  "repository",
  "read-only repository",
  "api interface",
  "spi interface",
] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

/** The kinds whose grammar has a `fields { … }` block. */
export const KINDS_WITH_FIELDS: ReadonlySet<ElementKind> = new Set<ElementKind>([
  "value",
  "entity",
  "aggregate",
  "read-only entity",
  "command",
  "query",
  "event",
  "error event",
  "external event",
  "temporal event",
]);
/** The kinds whose grammar has `references { … }`. */
export const KINDS_WITH_REFERENCES: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "read-only entity"]);
/** The kinds whose grammar requires `identity`: its absence is `no-identity` under `observed`. */
export const KINDS_WITH_IDENTITY: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "read-only entity", "command"]);
/** The kinds whose grammar requires an `operations { … }` block (empty until M31f fills it). */
export const KINDS_WITH_OPERATIONS: ReadonlySet<ElementKind> = new Set<ElementKind>([
  "domain service",
  "application service",
  "infrastructure service",
]);
/** The kinds that may say what they are `about`. */
export const KINDS_WITH_ABOUT: ReadonlySet<ElementKind> = new Set<ElementKind>(["event", "error event", "external event", "temporal event"]);

export interface ElementDecl extends Grounded {
  readonly kind: ElementKind;
  /** The printed name: the struct's path below its module, qualified by the module when two elements share it. */
  readonly name: string;
  /** The answer's description; its basis is `claimed` whatever the element's. */
  readonly description: string | undefined;
  readonly identity: IdentityDecl | undefined;
  /** Absent for a kind with no `fields` block. */
  readonly fields: readonly FieldDecl[] | undefined;
  readonly references: readonly ReferenceDecl[] | undefined;
  /** An aggregate's `entities { … }`. */
  readonly contains: readonly ContainedDecl[];
  readonly repositoryFor: RefClause | undefined;
  readonly about: RefClause | undefined;
  readonly sourcedFrom: TextClause | undefined;
  /** An enum's values, in declaration order. */
  readonly values: readonly EnumValueDecl[];
}

export interface DependencyDecl extends Grounded {
  readonly target: NameRef;
}

export interface ModuleDecl extends Grounded {
  readonly name: string;
  readonly description: string | undefined;
  readonly dependsOn: readonly DependencyDecl[];
  readonly elements: readonly ElementDecl[];
}

export type Level = "observed";

export interface ContextDecl extends Grounded {
  readonly name: string;
  readonly level: Level;
  readonly modules: readonly ModuleDecl[];
}

/** Why something the inputs hold was not lowered: the closed list the summary counts. */
export const NOT_LOWERED_REASONS = [
  "type answered notDomain",
  "type answered unknown",
  "type with no reading",
  "type answered a concept no struct lowers to",
  "type answered interface with no role",
  "type answered enum, no enum in the code",
  "module with no domain element",
  "operation: behaviour, lowered in M31f",
  "operation: templated accessor",
  "a static member (a global)",
  "a field of a kind with no fields block",
  "reading of an id the model does not hold",
  "reading of an entity no struct or module lowers from",
  "reading of a level the lowering does not read",
  "identity: not a field of the type",
  "contains: not an entity the text declares",
  "repositoryFor: not an entity the text declares",
  "about: not an entity the text declares",
  "import: to a module the text does not declare",
] as const;
export type NotLoweredReason = (typeof NOT_LOWERED_REASONS)[number];

export interface DomainSummary {
  readonly contexts: number;
  readonly modules: number;
  readonly elements: Readonly<Partial<Record<ElementKind, number>>>;
  readonly fields: number;
  readonly references: number;
  readonly identities: { readonly answered: number; readonly annotated: number };
  readonly contained: number;
  readonly enumValues: number;
  readonly dependencies: number;
  readonly opaqueTypes: number;
  readonly findings: Readonly<Partial<Record<FindingCode, number>>>;
  readonly notLowered: Readonly<Partial<Record<NotLoweredReason, number>>>;
  /** Element names two structs share, printed qualified by their module. */
  readonly qualifiedNames: number;
}

export interface DomainModel {
  /** The model's name (kebab-case), from which the default context takes its own. */
  readonly name: string;
  readonly contexts: readonly ContextDecl[];
  /** True when no contexts file was given: one context, named after the model, holds every module (§31.8). */
  readonly defaultContext: boolean;
  readonly minConfidence: number;
  readonly summary: DomainSummary;
}
