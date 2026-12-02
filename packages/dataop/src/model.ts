import type { Edge, EntityId, SourceAnchor } from "@codegraph/core";

/**
 * THE VALUE BETWEEN `lower` AND `print` (PLAN.md §26.4): a Data & Operation
 * model as data. Every name is held RAW — as the code spells it — and quoted
 * by the printer alone; every reference is a {@link QName}, never a string an
 * id was cut into. Each declaration keeps the entity it came from and its
 * anchor, so the three properties of §26.6 read this value, not the text.
 */

/**
 * A reference as the model writes it: the module's segments (null for a
 * declaration at model level), then the path below the module. Printed
 * relative to the module it is written in — the module is dropped inside it.
 */
export interface QName {
  readonly module: readonly string[] | null;
  readonly path: readonly string[];
}

/** What a reference points at, for closure (Specy's rule 9). */
export type RefKind = "struct" | "external-struct" | "external-module" | "operation" | "global";

export interface Ref {
  readonly kind: RefKind;
  readonly name: QName;
}

/** The seven constructors of `.dataop`'s type language (no map: the lowering writes none). */
export type DataOpType =
  | { readonly k: "scalar"; readonly name: "string" | "number" | "boolean" }
  | { readonly k: "array"; readonly of: DataOpType }
  | { readonly k: "nullable"; readonly of: DataOpType }
  | { readonly k: "ref"; readonly ref: Ref }
  | { readonly k: "function"; readonly params: readonly DataOpType[]; readonly returns: DataOpType | undefined }
  | { readonly k: "opaque"; readonly text: string };

/** A global's initial value: JSON text, `opaque "…"`, or bare `opaque`. */
export type InitialValue =
  | { readonly k: "json"; readonly text: string }
  | { readonly k: "opaque"; readonly text: string | undefined };

/** The two testimonies of rule 29 the lowering writes; recomputable findings are a validator's. */
export type FindingCode = "branching" | "blind-spot";

export interface Finding {
  readonly code: FindingCode;
  readonly text: string;
}

export interface ExternalDecl {
  readonly kind: "external-struct" | "external-module";
  readonly name: QName;
  /** The entity it stands for: a stub, or a corpus declaration outside `--scope`. */
  readonly entity: EntityId;
}

export interface FieldDecl {
  readonly name: string;
  readonly type: DataOpType;
  readonly entity: EntityId;
  readonly anchor: SourceAnchor | undefined;
  /** The corpus supertype it is flattened from; absent for the struct's own field. */
  readonly inheritedFrom: QName | undefined;
}

export interface GlobalDecl {
  readonly name: string;
  readonly type: DataOpType;
  readonly value: InitialValue;
  readonly entity: EntityId;
  readonly anchor: SourceAnchor | undefined;
}

export interface Param {
  /** Absent when the model names no parameter (a pattern); printed by position. */
  readonly name: string;
  readonly type: DataOpType;
  readonly entity: EntityId;
}

export interface DependencyItem {
  readonly ref: QName;
  /** The parameter types written after the name: present when the target is overloaded. */
  readonly disambiguator: readonly DataOpType[] | undefined;
  readonly candidate: boolean;
  readonly target: EntityId;
}

export interface UseItem {
  readonly ref: Ref;
  readonly candidate: boolean;
}

export interface ErrorItem {
  /** The error's name: the exception type's own name (one segment). */
  readonly name: string;
  /** The payload, `of` the exception type. */
  readonly payload: Ref;
}

export type AccessItem =
  | { readonly k: "global"; readonly ref: QName; readonly target: EntityId }
  | { readonly k: "self"; readonly field: string; readonly target: EntityId }
  | { readonly k: "param"; readonly param: string; readonly field: string; readonly target: EntityId };

export interface OperationDecl {
  readonly name: string;
  readonly params: readonly Param[];
  /** Absent: the operation returns nothing (only where the model says so). */
  readonly returns: DataOpType | undefined;
  /** `on module`, `on Struct`, or nothing (attached to the enclosing struct, or at module level). */
  readonly on: "module" | QName | undefined;
  /** `entry` (firm: a rule at the declaration), `entry?` (a candidate: an inference), or none. */
  readonly entry: "firm" | "candidate" | undefined;
  /** True for `new`, the lowering of a constructor. */
  readonly constructor: boolean;
  /**
   * A nameless invocable lowered as an operation of its own (docs/dataop.md §2.1): `unenclosed` when nothing
   * invocable encloses it (S1), `entry` when only a boundaries rule makes it one (S2); absent for the rest.
   */
  readonly standalone?: "unenclosed" | "entry" | undefined;
  readonly entity: EntityId;
  /** The operation, then every nameless invocable folded into it, sorted. */
  readonly sources: readonly EntityId[];
  readonly anchor: SourceAnchor | undefined;
  readonly errors: readonly ErrorItem[];
  readonly dependsOn: readonly DependencyItem[];
  readonly uses: readonly UseItem[];
  readonly reads: readonly AccessItem[];
  readonly writes: readonly AccessItem[];
  readonly findings: readonly Finding[];
  /** True when another operation of its container shares its name: references carry the parameter types. */
  readonly overloaded: boolean;
}

export interface StructDecl {
  /** The type's path below its module, one segment (`Basket.Line`). */
  readonly name: string;
  readonly entity: EntityId;
  readonly anchor: SourceAnchor | undefined;
  readonly fields: readonly FieldDecl[];
  /** Corpus supertypes whose fields are flattened in, for the `// NOTE:`. */
  readonly flattened: readonly QName[];
  /** Supertypes outside the model: their fields are not known. */
  readonly externalSupertypes: readonly QName[];
  readonly globals: readonly GlobalDecl[];
  readonly operations: readonly OperationDecl[];
}

export interface ModuleDecl {
  readonly segments: readonly string[];
  readonly entity: EntityId;
  readonly anchor: SourceAnchor | undefined;
  /** Stubs whose parent is this module. */
  readonly externals: readonly ExternalDecl[];
  readonly structs: readonly StructDecl[];
  readonly globals: readonly GlobalDecl[];
  readonly operations: readonly OperationDecl[];
}

/** Where an `invocation`, `access` or `throws` edge went: a clause, or a reason it did not. */
export type EdgeClause = "errors" | "depends on" | "uses" | "reads" | "writes";

/** Why an edge is not declared — the closed list the summary counts. */
export const NOT_DECLARED_REASONS = [
  "no enclosing operation",
  "source outside every module",
  "target unknown",
  "target is not an operation",
  "target is a nameless invocable",
  "target is not a type",
  "target is a local or a parameter",
  "target is not a value holder",
  "target is external",
  "target outside the scope",
  "read through another instance",
  "self access outside the receiver's schema",
  "the instance a constructor builds",
  "candidate access",
  "write not attributable",
] as const;
export type NotDeclaredReason = (typeof NOT_DECLARED_REASONS)[number];

/**
 * One edge the clauses are made of, and what became of it. The agreement
 * property (§26.6) reads this: every edge of the three kinds leaving a lowered
 * declaration has exactly one entry, declared or counted.
 */
export interface LedgerEntry {
  readonly edge: Edge;
  /** The operation it was charged to; absent when there was none. */
  readonly operation: EntityId | undefined;
  /** What it declared, or why it declared nothing. One edge may declare two items (a read and a write). */
  readonly outcome:
    | { readonly declared: readonly EdgeClause[] }
    | { readonly notDeclared: NotDeclaredReason; readonly clause: EdgeClause | undefined };
}

/** Per language: what the output's header says about receivers and types. */
export interface LanguageNote {
  readonly lang: string;
  readonly schemaVersion: string;
  /** Kinds whose `TWithReceiver` is read as a fact; every other kind takes the fallback. */
  readonly receiverKinds: readonly string[];
  /** Why the fallback applies, when it does on some kind. */
  readonly fallback: "contract" | "licence" | undefined;
  readonly emptyTypeTable: boolean;
  /** The model carries `typeExpr`: an absent one means an unwritten type. */
  readonly writesTypeExprs: boolean;
}

export interface LoweringSummary {
  readonly modules: number;
  readonly structs: number;
  readonly fields: number;
  readonly flattenedFields: number;
  readonly shadowedFields: number;
  readonly globals: number;
  readonly operations: number;
  readonly constructors: number;
  readonly entries: number;
  readonly candidateEntries: number;
  readonly externalModules: number;
  readonly externalStructs: number;
  /** `opaque` types printed (each occurrence), of which `opaque "?"`. */
  readonly opaqueTypes: number;
  readonly unknownTypes: number;
  readonly opaqueValues: number;
  /** Nameless invocables lowered as operations of their own: nothing invocable encloses them (S1). */
  readonly standaloneUnenclosed: number;
  /** Nameless invocables lowered as operations of their own because a boundaries rule names them entries (S2). */
  readonly standaloneEntries: number;
  readonly foldedInvocables: number;
  /** Nameless invocables with no operation above them: their edges are counted, not declared. */
  readonly unplacedInvocables: number;
  /** Declarations not lowered, by why (a field of a nameless type, a delegate…). */
  readonly skipped: Readonly<Record<string, number>>;
  readonly edgesDeclared: number;
  readonly edgesNotDeclared: Readonly<Partial<Record<NotDeclaredReason, number>>>;
  readonly blindSpots: number;
  readonly branching: number;
  /** Overloads whose parameter types print the same: their references cannot be told apart. */
  readonly ambiguousOverloads: number;
}

export interface DataOpModel {
  readonly name: string;
  readonly languages: readonly LanguageNote[];
  /** Model-level externals: stub modules, their types, parentless stubs, out-of-scope corpus. */
  readonly externals: readonly ExternalDecl[];
  readonly modules: readonly ModuleDecl[];
  readonly ledger: readonly LedgerEntry[];
  readonly summary: LoweringSummary;
}
