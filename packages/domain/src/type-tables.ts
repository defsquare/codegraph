import type { Primitive } from "./model.js";

/**
 * THE DOMAIN TYPE TABLES (PLAN.md §31.7): per language, which written types
 * `.domain`'s type language says exactly. `.dataop`'s table folds every number
 * into `number`; `.domain` tells `int`, `long` and `decimal` apart and has
 * dates, so the lowering reads the type expression again through this table.
 * Data, not code: a language gains a row here, never a branch in the lowering.
 *
 * A library type is matched on the stub's `name` plus its parent module's
 * `name`, as dataop matches it, and never on an id.
 */

/**
 * `async`: a wrapper that says WHEN a value comes, not what it is (TypeScript's `Promise`). A use with one type
 * argument is lowered, and rendered, as that argument: asynchrony is no domain fact (M31j). `.dataop`'s own table
 * has no such row: its text keeps the wrapper.
 */
export type StubMeaning = Primitive | "list" | "set" | "map" | "optional" | "async";

export interface StubRow {
  readonly module: string;
  readonly name: string;
  /** `list`, `set`, `optional` and `async` apply to a use with one type argument, `map` to one with two. */
  readonly as: StubMeaning;
}

/** An annotation that marks the identity field: matched as a stub row is. */
export interface AnnotationRow {
  readonly module: string;
  readonly name: string;
}

export interface DomainTypeTable {
  readonly lang: string;
  readonly primitives: Readonly<Record<string, Primitive>>;
  readonly stubs: readonly StubRow[];
  readonly identityAnnotations: readonly AnnotationRow[];
}

const JAVA_TABLE: DomainTypeTable = {
  lang: "java",
  primitives: {
    byte: "int",
    short: "int",
    int: "int",
    long: "long",
    float: "decimal",
    double: "decimal",
    boolean: "boolean",
    char: "string",
  },
  stubs: [
    { module: "java.lang", name: "String", as: "string" },
    { module: "java.lang", name: "CharSequence", as: "string" },
    { module: "java.lang", name: "Character", as: "string" },
    { module: "java.lang", name: "Byte", as: "int" },
    { module: "java.lang", name: "Short", as: "int" },
    { module: "java.lang", name: "Integer", as: "int" },
    { module: "java.lang", name: "Long", as: "long" },
    { module: "java.lang", name: "Float", as: "decimal" },
    { module: "java.lang", name: "Double", as: "decimal" },
    { module: "java.math", name: "BigDecimal", as: "decimal" },
    { module: "java.math", name: "BigInteger", as: "integer" },
    { module: "java.lang", name: "Boolean", as: "boolean" },
    { module: "java.util", name: "UUID", as: "uuid" },
    { module: "java.time", name: "LocalDate", as: "date" },
    { module: "java.time", name: "LocalDateTime", as: "datetime" },
    { module: "java.time", name: "OffsetDateTime", as: "datetime" },
    { module: "java.time", name: "ZonedDateTime", as: "datetime" },
    { module: "java.time", name: "Instant", as: "datetime" },
    { module: "java.util", name: "Date", as: "datetime" },
    { module: "java.time", name: "LocalTime", as: "time" },
    { module: "java.time", name: "Duration", as: "duration" },
    { module: "java.util", name: "List", as: "list" },
    { module: "java.util", name: "Collection", as: "list" },
    { module: "java.lang", name: "Iterable", as: "list" },
    { module: "java.util", name: "Set", as: "set" },
    { module: "java.util", name: "Map", as: "map" },
    { module: "java.util", name: "Optional", as: "optional" },
  ],
  identityAnnotations: [
    { module: "jakarta.persistence", name: "Id" },
    { module: "jakarta.persistence", name: "EmbeddedId" },
    { module: "javax.persistence", name: "Id" },
    { module: "javax.persistence", name: "EmbeddedId" },
    { module: "org.springframework.data.annotation", name: "Id" },
  ],
};

/** TypeScript: `number` says no more than a number, so `decimal`; the standard library is the stub module `<lib>`. */
const TS_TABLE: DomainTypeTable = {
  lang: "ts",
  primitives: { string: "string", number: "decimal", bigint: "integer", boolean: "boolean" },
  stubs: [
    { module: "<lib>", name: "Array", as: "list" },
    { module: "<lib>", name: "ReadonlyArray", as: "list" },
    { module: "<lib>", name: "Set", as: "set" },
    { module: "<lib>", name: "ReadonlySet", as: "set" },
    { module: "<lib>", name: "Map", as: "map" },
    { module: "<lib>", name: "ReadonlyMap", as: "map" },
    { module: "<lib>", name: "Date", as: "datetime" },
    { module: "<lib>", name: "Promise", as: "async" },
  ],
  identityAnnotations: [],
};

/** C#: no extractor writes a type expression yet; the identity attribute is EF Core's. */
const CSHARP_TABLE: DomainTypeTable = {
  lang: "csharp",
  primitives: {},
  stubs: [],
  identityAnnotations: [{ module: "System.ComponentModel.DataAnnotations", name: "Key" }],
};

const empty = (lang: string): DomainTypeTable => ({ lang, primitives: {}, stubs: [], identityAnnotations: [] });

export const DOMAIN_TYPE_TABLES: Readonly<Record<string, DomainTypeTable>> = {
  java: JAVA_TABLE,
  ts: TS_TABLE,
  csharp: CSHARP_TABLE,
};

export function domainTypeTableOf(lang: string): DomainTypeTable {
  return DOMAIN_TYPE_TABLES[lang] ?? empty(lang);
}

/** The kinds that are enums, in every profile that has one (`enum` in Java, C#, TypeScript, PHP, Rust). */
export const ENUM_KINDS: readonly string[] = ["enum"];
