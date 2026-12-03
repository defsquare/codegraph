import type { Key } from "./keys.js";

/**
 * The extractor's in-memory model: what `schemas/` describes, with natural
 * keys where the wire has surrogates. No metamodel intelligence lives here —
 * the vocabularies below are restated from `schemas/*.schema.json`, and
 * `core`'s profile decides in its own tests whether the compositions this
 * extractor emits are licensed.
 */

export type Kind =
  | "module"
  | "directory"
  | "namespace"
  | "class"
  | "abstractClass"
  | "interface"
  | "typeAlias"
  | "enum"
  | "function"
  | "method"
  | "constructor"
  | "arrowFunction"
  | "variable"
  | "parameter"
  | "property";

export type Trait =
  | "TNamed"
  | "TSourceAnchor"
  | "TComment"
  | "TWithChildren"
  | "TChildOf"
  | "TAttachedTo"
  | "TModule"
  | "TType"
  | "TWithInheritances"
  | "TWithImplements"
  | "TTypedEntity"
  | "TInvocable"
  | "TWithParameters"
  | "TWithLocalVariables"
  | "TWithInvocations"
  | "TStructural"
  | "TWithAccesses"
  | "TMetrics"
  | "TWithValue";

export type EdgeKind =
  | "import"
  | "inheritance"
  | "interfaceImplementation"
  | "invocation"
  | "access"
  | "reference"
  | "annotationUse"
  | "throws";

export type Provenance = "declared" | "derived" | "dynamic-candidate" | "generated";

export type Space = "type" | "value";

/** `[startLine, endLine]`, 1-based, inclusive; `file` root-relative with `/`. */
export interface Anchor {
  readonly file: string;
  readonly span: readonly [number, number];
}

/** A written value (METAMODEL.md §1.6), with keys where the wire has surrogates. */
export type Literal =
  | { readonly k: "string"; readonly v: string }
  | { readonly k: "number"; readonly v: string }
  | { readonly k: "boolean"; readonly v: boolean }
  | { readonly k: "null" }
  | { readonly k: "enum"; readonly type: Key; readonly name: string }
  | { readonly k: "type"; readonly type: Key }
  | { readonly k: "array"; readonly items: readonly Literal[] }
  | { readonly k: "annotation"; readonly type: Key; readonly arguments: readonly NamedArgument[] }
  | { readonly k: "unevaluated"; readonly source: string }
  /** MM-9: a corpus invocable written (or named) as a value. */
  | { readonly k: "invocable"; readonly id: Key }
  /** MM-9: a written object literal, entries in written order. */
  | { readonly k: "object"; readonly entries: readonly NamedArgument[] };

export interface NamedArgument {
  readonly name: string;
  readonly value: Literal;
}

/**
 * MM-9: a control construct a call or throw site is written inside, within its
 * own invocable (schemas/README.md, `$defs/ControlConstruct`).
 */
export type ControlConstruct =
  | { readonly k: "if" | "conditional"; readonly branch: "then" | "else"; readonly anchor: Anchor; readonly source: string }
  | { readonly k: "and" | "or" | "nullish" | "forOf" | "forIn" | "while" | "doWhile"; readonly anchor: Anchor; readonly source: string }
  | { readonly k: "switch"; readonly anchor: Anchor; readonly source: string; readonly case?: string }
  | { readonly k: "for" | "catch"; readonly anchor: Anchor; readonly source?: string }
  | { readonly k: "try" | "finally"; readonly anchor: Anchor };

export interface Entity {
  readonly key: Key;
  readonly kind: Kind;
  readonly traits: readonly Trait[];
  name?: string;
  anchor?: Anchor;
  comments?: string[];
  parent?: Key;
  attachedTo?: Key;
  /**
   * TModule: exactly one path for a corpus file; several for a merged ambient
   * module; none for a stub; for a directory its path ending in `/`.
   */
  definedIn?: string[];
  isStub?: boolean;
  declaredType?: Key;
  /** MM-7: the type as WRITTEN (never inferred), beside its erased head `declaredType`. */
  typeExpr?: TypeExpr;
  signature?: string;
  parameters?: Key[];
  localVariables?: Key[];
  metrics?: Record<string, number>;
  value?: Literal;
  space?: Space[];
}

export interface Edge {
  readonly kind: EdgeKind;
  readonly from: Key;
  readonly to: Key;
  readonly provenance: Provenance;
  readonly anchor: Anchor;
  /**
   * MM-6: on an `invocation`, `access` or `reference` to a STUB, the member
   * the site reaches, as its declaration writes it — never on an edge to a
   * corpus entity (that edge already points at the member).
   */
  readonly member?: string;
  readonly candidates?: readonly Key[];
  /**
   * `annotationUse`: always (empty omitted on the wire). MM-9: on an
   * `invocation` or `throws`, what the site writes, positional names `"0"`….
   */
  readonly arguments?: readonly NamedArgument[];
  /** MM-9: on an `invocation` or `throws`, the constructs the site sits under, outermost first; never empty. */
  readonly under?: readonly ControlConstruct[];
  readonly isRead?: boolean;
  readonly isWrite?: boolean;
  readonly sourceFile?: string;
}

export interface Repository {
  readonly remote: string;
  readonly commit: string;
  readonly root: string;
  readonly provider?: "github" | "gitlab";
}

export interface ExtractorInfo {
  readonly name: string;
  readonly version: string;
  /** Loose on purpose (the header schema is): the compiler version rides here. */
  readonly [extra: string]: unknown;
}

export interface Model {
  readonly lang: string;
  readonly extractor: ExtractorInfo;
  readonly root: string;
  readonly repository?: Repository;
  readonly entities: readonly Entity[];
  readonly edges: readonly Edge[];
}

/** The scalar values a literal TYPE may hold (MM-11): core's `ScalarLiteral`. */
export type ScalarLiteral = Extract<Literal, { k: "string" | "number" | "boolean" }>;

/** METAMODEL.md §1.7 (MM-7, MM-11): the closed forms of a written type, keys in memory. */
export type TypeExpr =
  | { k: "named"; type: Key; args?: TypeExpr[] }
  | { k: "primitive"; name: string }
  | { k: "array"; of: TypeExpr }
  | { k: "nullable"; of: TypeExpr }
  | { k: "function"; params: TypeExpr[]; returns?: TypeExpr }
  | { k: "union"; of: TypeExpr[] }
  | { k: "variable"; name: string }
  | { k: "literal"; value: ScalarLiteral }
  | { k: "unevaluated"; source: string };
