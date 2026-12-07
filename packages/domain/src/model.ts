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
  "implied-query",
  "implied-event",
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

/** The command an operation handles, and how the link is known: `claimed` when an answer names it, `derived` when it is named after the operation (M31j). */
export interface HandledRef extends NameRef {
  readonly basis: Basis;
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

/**
 * How an owner's grammar writes its operations: `operation` (entity, aggregate, domain and application
 * services: the full body), `value` (a value's: a return is required), `safe` (a read-only entity's: safe
 * clauses only), `signature` (infrastructure services, repositories, interfaces: no body but conditions).
 */
export type OperationForm = "operation" | "value" | "safe" | "signature";

/** §31.7, "The owner of an operation": the rule that settled it. Rule 5 lowers nothing. */
export type OwnerRule = 1 | 2 | 3 | 4;

export interface ParamDecl {
  readonly name: string;
  readonly type: DomainType;
}

export interface SafetyDecl extends Grounded {
  readonly safe: boolean;
  readonly idempotent: boolean;
}

export interface PreconditionDecl extends Grounded {
  readonly name: string;
  /** The predicate as the answer words it: printed `opaque "…"`, always `claimed`. */
  readonly predicate: string;
  readonly reason: string;
  /** The error event the throw site on its line raises; absent when none does. */
  readonly raising: NameRef | undefined;
}

export interface EmitDecl extends Grounded {
  readonly target: NameRef;
  /** The `when` of the rule that emits it only under a condition: the grammar has no guard on `emits`. */
  readonly condition: string | undefined;
}

export interface OperationDecl extends Grounded {
  /** The code's name: an internal operation's identifier. */
  readonly name: string;
  /** The answer's name: the label of a command-triggered operation. */
  readonly label: string;
  readonly description: string | undefined;
  readonly form: OperationForm;
  readonly ownerRule: OwnerRule;
  /** The command it handles: printed `"Label" on Command` where the form allows. */
  readonly handles: HandledRef | undefined;
  readonly params: readonly ParamDecl[];
  /** Absent: it returns nothing. */
  readonly returns: DomainType | undefined;
  readonly safety: SafetyDecl;
  readonly preconditions: readonly PreconditionDecl[];
  readonly emits: readonly EmitDecl[];
}

export interface InvariantDecl extends Grounded {
  readonly name: string;
  readonly predicate: string;
  readonly enforcement: "rejection" | "compensation" | "alert";
}

export interface StateDecl extends Grounded {
  readonly name: string;
}

export interface TransitionDecl extends Grounded {
  readonly from: string;
  readonly to: string;
  /** How `on` names the operation: its label when it is command-triggered, else its name. */
  readonly operation: { readonly name: string; readonly label: string | undefined };
}

export interface StateMachineDecl extends Grounded {
  /** Named after the field that holds the state. */
  readonly name: string;
  readonly field: string;
  readonly states: readonly StateDecl[];
  readonly transitions: readonly TransitionDecl[];
}

/** The kinds whose grammar has an `invariants { … }` block. */
export const KINDS_WITH_INVARIANTS: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "value", "read-only entity"]);
/** The kinds whose grammar has a `states { … }` block. */
export const KINDS_WITH_STATES: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate"]);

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
  readonly operations: readonly OperationDecl[];
  readonly invariants: readonly InvariantDecl[];
  readonly stateMachines: readonly StateMachineDecl[];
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

/** `domain.ebnf`'s context-map patterns, by the position each states: `upstreamPattern`, `downstreamPattern`, `symmetricPattern`. */
export const UPSTREAM_PATTERNS = ["OHS"] as const;
export const DOWNSTREAM_PATTERNS = ["CS", "Conformist", "ACL"] as const;
export const SYMMETRIC_PATTERNS = ["SharedKernel", "PublishedLanguage", "Partnership", "SeparateWays"] as const;
export const MAP_PATTERNS = [...UPSTREAM_PATTERNS, ...DOWNSTREAM_PATTERNS, ...SYMMETRIC_PATTERNS] as const;
export type MapPattern = (typeof MAP_PATTERNS)[number];
export type MapPosition = "upstream" | "downstream" | "symmetric";

/** The position a pattern is stated from: `upstream Y : OHS`, `downstream Y : ACL`, `symmetric Y : SharedKernel`. */
export function positionOfPattern(pattern: MapPattern): MapPosition {
  if ((UPSTREAM_PATTERNS as readonly string[]).includes(pattern)) return "upstream";
  return (DOWNSTREAM_PATTERNS as readonly string[]).includes(pattern) ? "downstream" : "symmetric";
}

/** `subdomainClassification` of `domain.ebnf`. */
export const CLASSIFICATIONS = ["core", "supporting", "generic"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

/**
 * One entry of a context's `map`, stated from the context that declares it. The pattern is the file's (`said`); the
 * position is the import graph's (DM-25): its evidence is the first import that makes it, `said` when none tells it.
 */
export interface RelationDecl extends Grounded {
  readonly position: MapPosition;
  /** The other context's name. */
  readonly other: string;
  readonly pattern: MapPattern;
  /** What the folded import graph holds between the two: one way, both ways, or nothing. */
  readonly dependency: "one way" | "mutual" | "none";
}

export interface ContextDecl extends Grounded {
  readonly name: string;
  /** `context Name (SHORT)`: a contexts file's, never invented. */
  readonly shortname: string | undefined;
  readonly level: Level;
  /** The subdomains this context models (`models A, B`), from the contexts file. */
  readonly models: readonly string[];
  readonly map: readonly RelationDecl[];
  readonly modules: readonly ModuleDecl[];
}

export interface SubdomainDecl extends Grounded {
  readonly name: string;
  readonly classification: Classification;
}

/** `organization Name { subdomain … context … }`: printed only when a contexts file names one. */
export interface OrganizationDecl extends Grounded {
  readonly name: string;
  readonly subdomains: readonly SubdomainDecl[];
}

/** What a contexts file left unsaid or unmatched, for the summary (DM-24, DM-25). */
export interface ContextsReport {
  /** Printed modules no context of the file names, by name; they are in {@link ContextsReport.remainder}. */
  readonly unnamed: readonly string[];
  /** The context, named after the model, that holds the unnamed modules; absent when every module is named. */
  readonly remainder: string | undefined;
  /** Contexts whose patterns match no module the lowering reads: printed, empty. */
  readonly emptyContexts: readonly string[];
  /** Patterns that match no module the lowering reads, with their context. */
  readonly emptyPatterns: readonly { readonly context: string; readonly pattern: string }[];
  /** Contexts that model no subdomain where the organization declares some (Specy's rule 13 reports them). */
  readonly unmodelled: readonly string[];
  /** The file's map entries, by what tells their position. */
  readonly map: { readonly entries: number; readonly declared: number; readonly derived: number; readonly said: number; readonly noDependency: number; readonly mutual: number };
  /** Dependencies between two contexts the file states no pattern for (`unqualified-dependency`). */
  readonly unqualified: number;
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
  "folded module: its directory has no reading",
  "operation: templated accessor",
  "operation: no reading",
  "operation: a local function, counted for the operation that encloses it",
  "operation: written in a type not lowered",
  "operation: its owner holds no operations",
  "operation: in a module answered notDomain",
  "operation: no owner",
  "handles: a command no type declares, and no entry point implies",
  "emits: an event no type declares",
  "emits: no event, and a name that says nothing",
  "precondition: the throw site raises no error event",
  "invariant: on a kind with no invariants block",
  "invariant: enforcedBy names no operation the model holds",
  "state machine: on a kind with no states block",
  "state machine: its field is not a field of the type",
  "transition: its operation is not lowered",
  "query: reads-from and returns not stated",
  "entry point: no reading of its own",
  "entry point: no operation of the model",
  "entry point: answers with a page and writes nothing, no query implied",
  "entry point: answers with a page, no write in its own type or module",
  "implied element: its name is taken",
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
  /** Operations lowered, by the rule of §31.7 that gave each its owner. */
  readonly owners: Readonly<Record<`rule ${OwnerRule}`, number>>;
  readonly operations: number;
  readonly preconditions: number;
  readonly emits: number;
  readonly invariants: number;
  readonly stateMachines: number;
  /**
   * Elements the readings and the entry points imply, with no type of their own. `commands` and `queries` count every
   * one; `afterOperation` those an entry point implies whose reading names none, named after its operation (M31j), and
   * how many of them are printed qualified by their type or module.
   */
  readonly implied: {
    readonly commands: number;
    readonly queries: number;
    readonly errorEvents: number;
    readonly services: number;
    readonly afterOperation: { readonly commands: number; readonly queries: number; readonly qualified: number };
    /** The commands a page entry implies: its own type or module holds the write (DM-27). */
    readonly heldByPage: number;
  };
  /** The page entries, by what became of each; empty without a boundaries value that names pages. */
  readonly pages: Readonly<Partial<Record<PageOutcome, number>>>;
  /**
   * Printed types that dropped an `async` wrapper of the type table (TypeScript's `Promise<T>` printed `T`, M31j), by
   * the wrapper's name: one per position printed (a field, an identity, a parameter, a return).
   */
  readonly unwrapped: Readonly<Record<string, number>>;
  /** Set when a contexts file was given. */
  readonly contextsFile: ContextsReport | undefined;
}

/**
 * What became of an entry point that answers a person with a page (BD-14, DM-27). `command`: implied, its own type
 * or module holds the write. `no query`: it writes nothing. `no write of its own`: what it writes, if anything, is
 * written elsewhere. `declared command`: it handles a command a type declares. The others imply nothing for a reason
 * every entry shares.
 */
export const PAGE_OUTCOMES = ["command", "no query", "no write of its own", "declared command", "name taken", "no reading", "no operation"] as const;
export type PageOutcome = (typeof PAGE_OUTCOMES)[number];

/** An entry point that answers a person with a page: no domain operation by itself, and where a model of the interface starts. */
export interface PageEntry {
  readonly entity: EntityId;
  /** The operation as the findings name it. */
  readonly label: string;
  readonly anchor: SourceAnchor | undefined;
  readonly stimulus: string;
  /** The rule of `inbound.pages` that recognised it, and what the code writes there (`Context.html`, `@Controller`). */
  readonly rule: string;
  readonly evidence: string;
  readonly outcome: PageOutcome;
}

export interface DomainModel {
  /** The model's name (kebab-case), from which the default context takes its own. */
  readonly name: string;
  readonly contexts: readonly ContextDecl[];
  /** True when no contexts file was given: one context, named after the model, holds every module (§31.8). */
  readonly defaultContext: boolean;
  /** A contexts file's organization, its subdomains included; absent without a file or when the file names none. */
  readonly organization: OrganizationDecl | undefined;
  /** Set when a printed module is a directory (`level: "directory"`, PLAN §28.3); absent when every one is a code module. */
  readonly fold: { readonly level: "directory"; readonly depth: number | undefined } | undefined;
  readonly minConfidence: number;
  /** By entity id; empty without a boundaries value that names pages. Never printed: the text holds the domain alone. */
  readonly pages: readonly PageEntry[];
  readonly summary: DomainSummary;
}
