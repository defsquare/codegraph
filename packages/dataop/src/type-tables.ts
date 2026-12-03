/**
 * THE TYPE TABLES (PLAN.md §26.4, "Types"): per language, which written types
 * the closed type language of `.dataop` can say exactly. Data, not code: a
 * language gains a row here, never a branch in the lowering.
 *
 * A library type is matched on the stub's `name` plus its parent module's
 * `name` — what the model holds — and never on an id.
 */

export type Scalar = "string" | "number" | "boolean";

/** What a matched library type lowers to. */
export type StubMeaning = Scalar | "sequence" | "optional";

export interface StubRow {
  /** The parent module's `name`, as the model writes it. */
  readonly module: string;
  /** The stub type's own `name`. */
  readonly name: string;
  /** `sequence` and `optional` apply to a written use with exactly one type argument. */
  readonly as: StubMeaning;
}

export interface TypeTable {
  readonly lang: string;
  /** A `primitive` type expression's name → the scalar it is. */
  readonly primitives: Readonly<Record<string, Scalar>>;
  readonly stubs: readonly StubRow[];
  /**
   * Kinds whose nameless invocables are constructors, lowered as
   * `operation new(…): Struct on module`. Without the row a nameless invocable
   * folds like a lambda: a lambda written in a field initializer is parented to
   * the type too, so "nameless, parent is a type" alone does not say constructor.
   */
  readonly constructorKinds: readonly string[];
  /**
   * The language writes every return type, `void` included, so an invocable
   * whose type expression is absent in a model that writes them returns
   * nothing. False where an unwritten return is unknown (an unannotated
   * function), which then prints `opaque "?"`.
   */
  readonly returnAlwaysWritten: boolean;
  /**
   * The `primitive` words a written return uses to say it returns no value
   * (TypeScript's `void`): lowered as no return. Empty where the language
   * writes no such type expression (Java: a `void` return carries none, MM-7).
   */
  readonly noValue: readonly string[];
}

const NUMBER: Scalar = "number";

export const JAVA_TYPE_TABLE: TypeTable = {
  lang: "java",
  primitives: {
    byte: NUMBER,
    short: NUMBER,
    int: NUMBER,
    long: NUMBER,
    float: NUMBER,
    double: NUMBER,
    boolean: "boolean",
    char: "string",
  },
  stubs: [
    { module: "java.lang", name: "String", as: "string" },
    { module: "java.lang", name: "CharSequence", as: "string" },
    { module: "java.lang", name: "Character", as: "string" },
    { module: "java.lang", name: "Byte", as: NUMBER },
    { module: "java.lang", name: "Short", as: NUMBER },
    { module: "java.lang", name: "Integer", as: NUMBER },
    { module: "java.lang", name: "Long", as: NUMBER },
    { module: "java.lang", name: "Float", as: NUMBER },
    { module: "java.lang", name: "Double", as: NUMBER },
    { module: "java.lang", name: "Number", as: NUMBER },
    { module: "java.math", name: "BigDecimal", as: NUMBER },
    { module: "java.math", name: "BigInteger", as: NUMBER },
    { module: "java.lang", name: "Boolean", as: "boolean" },
    { module: "java.util", name: "List", as: "sequence" },
    { module: "java.util", name: "Set", as: "sequence" },
    { module: "java.util", name: "Collection", as: "sequence" },
    { module: "java.lang", name: "Iterable", as: "sequence" },
    { module: "java.util", name: "Optional", as: "optional" },
  ],
  constructorKinds: ["constructor"],
  returnAlwaysWritten: true,
  noValue: [],
};

/**
 * TypeScript (M28): the extractor writes `typeExpr` since contract 1.5.0. A
 * return may go unwritten, so absence stays unknown and a written `void` is a
 * word of its own. The standard library is the stub module `<lib>`.
 */
export const TS_TYPE_TABLE: TypeTable = {
  lang: "ts",
  primitives: { string: "string", number: NUMBER, bigint: NUMBER, boolean: "boolean" },
  stubs: [
    { module: "<lib>", name: "Array", as: "sequence" },
    { module: "<lib>", name: "ReadonlyArray", as: "sequence" },
    { module: "<lib>", name: "Set", as: "sequence" },
    { module: "<lib>", name: "ReadonlySet", as: "sequence" },
  ],
  constructorKinds: ["constructor"],
  returnAlwaysWritten: false,
  noValue: ["void"],
};

/**
 * The other languages' tables are EMPTY on purpose (§26.8, M25c): their
 * extractors write no `typeExpr` yet, so a table would only rename stubs. The
 * constructor kinds are kept, since they decide `new` and not a type.
 */
const empty = (lang: string, constructorKinds: readonly string[] = []): TypeTable => ({
  lang,
  primitives: {},
  stubs: [],
  constructorKinds,
  returnAlwaysWritten: false,
  noValue: [],
});

export const TYPE_TABLES: Readonly<Record<string, TypeTable>> = {
  java: JAVA_TYPE_TABLE,
  csharp: empty("csharp", ["constructor"]),
  ts: TS_TYPE_TABLE,
  js: empty("js"),
  python: empty("python"),
  rb: empty("rb"),
  ex: empty("ex"),
  clj: empty("clj"),
  go: empty("go"),
  php: empty("php"),
  rust: empty("rust"),
};

/** The table of a language; an unknown one gets an empty table. */
export function typeTableOf(lang: string): TypeTable {
  return TYPE_TABLES[lang] ?? empty(lang);
}

/** Whether a table says nothing about types (primitives and library types). */
export function isEmptyTable(table: TypeTable): boolean {
  return Object.keys(table.primitives).length === 0 && table.stubs.length === 0;
}
