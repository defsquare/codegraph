import { z } from "zod";
import { SCALAR_LITERAL_FORMS, canonicalScalar, type ScalarLiteral } from "./literal.js";
import { EntityId } from "./primitives.js";

/**
 * THE TYPE DOOR (METAMODEL.md §1.7, MM-7): the type a declaration WRITES —
 * `List<OrderLine>`, `int[]`, `String?` — kept as a tree, where `declaredType`
 * keeps only its erased head. Built as `Literal` is (§1.6), and for the same
 * two reasons:
 *
 * 1. **A type expression is what is written, never what is inferred.** No
 *    `typeExpr` on a `var`, an untyped parameter or a `void` return; a written
 *    type the extractor did not structure (a wildcard, an intersection) is
 *    `unevaluated`, its source text kept. `nullable` is where the LANGUAGE
 *    writes it (`T?`, `T | null`), never inferred from an annotation.
 * 2. **Ids inside count for closure** (§8a). A `named` type resolves to a
 *    declared entity or a stub exactly like an edge endpoint — and in the JSONL
 *    encoding it is a file-scoped surrogate, so a dangling one is unwritable.
 *    A type the extractor cannot name is `unevaluated`, never a fabricated id.
 *
 * A value never replaces a dependency: the `reference` edges a written type
 * emits are still emitted. The tag set is closed and core-owned (MM-3).
 */
export type TypeExpr = TypeExprOf<EntityId>;

/** The nine tags, in the order METAMODEL.md §1.7 lists them (`literal`: MM-11, contract 1.5.0). */
export const TYPE_EXPR_FORMS = [
  "named",
  "primitive",
  "array",
  "nullable",
  "function",
  "union",
  "variable",
  "literal",
  "unevaluated",
] as const;

/**
 * One schema shape for both the in-memory form (ids) and the wire form
 * (surrogates): only the `named` target differs. Two canonical-form rules a
 * Zod refinement could not publish are stated as plain bounds instead:
 * `args`, when present, is non-empty (a raw use writes no list at all), and a
 * `union` has at least two members.
 */
export function typeExprSchema<T>(ref: z.ZodType, self: () => z.ZodType<T>, description: string): z.ZodType<T> {
  return z
    .discriminatedUnion("k", [
      z.object({
        k: z.literal("named"),
        type: ref,
        get args() {
          return z.array(self()).min(1).optional();
        },
      }),
      z.object({ k: z.literal("primitive"), name: z.string().min(1) }),
      z.object({
        k: z.literal("array"),
        get of() {
          return self();
        },
      }),
      z.object({
        k: z.literal("nullable"),
        get of() {
          return self();
        },
      }),
      z.object({
        k: z.literal("function"),
        get params() {
          return z.array(self());
        },
        get returns() {
          return self().optional();
        },
      }),
      z.object({
        k: z.literal("union"),
        get of() {
          return z.array(self()).min(2);
        },
      }),
      z.object({ k: z.literal("variable"), name: z.string().min(1) }),
      z.object({ k: z.literal("literal"), value: z.discriminatedUnion("k", [...SCALAR_LITERAL_FORMS]) }),
      z.object({ k: z.literal("unevaluated"), source: z.string().min(1) }),
    ])
    .meta({ id: "TypeExpr", description }) as unknown as z.ZodType<T>;
}

export const TypeExpr: z.ZodType<TypeExpr> = typeExprSchema<TypeExpr>(
  EntityId,
  () => TypeExpr,
  "The type a declaration writes (METAMODEL.md §1.7), as a tree. Never inferred: " +
    "a written type the extractor did not structure rides as `unevaluated` with its source text.",
);

/** One id a type expression points at, and where inside it it was written. */
export interface TypeExprReference {
  readonly path: string;
  readonly id: EntityId;
}

/**
 * Every id inside a type expression, in written order — what closure walks
 * (§8a). Paths are relative to the expression; a caller prefixes its own
 * (`entities[3].typeExpr`).
 */
export function typeExprReferences(expr: TypeExpr, prefix = ""): TypeExprReference[] {
  switch (expr.k) {
    case "named":
      return [
        { path: `${prefix}.type`, id: expr.type },
        ...(expr.args ?? []).flatMap((arg, index) => typeExprReferences(arg, `${prefix}.args[${index}]`)),
      ];
    case "array":
    case "nullable":
      return typeExprReferences(expr.of, `${prefix}.of`);
    case "function":
      return [
        ...expr.params.flatMap((param, index) => typeExprReferences(param, `${prefix}.params[${index}]`)),
        ...(expr.returns === undefined ? [] : typeExprReferences(expr.returns, `${prefix}.returns`)),
      ];
    case "union":
      return expr.of.flatMap((member, index) => typeExprReferences(member, `${prefix}.of[${index}]`));
    default:
      return [];
  }
}

/**
 * The same tree with every id mapped — the one walk both directions of the
 * encoding use (ids → surrogates, surrogates → ids), so encoder and decoder
 * cannot disagree on which positions hold a reference. Key order is fixed
 * (`k` first, then the form's keys as the table lists them): the encoded
 * bytes are canonical whatever order the producer built the object in.
 */
export function mapTypeExpr<From, To>(
  expr: TypeExprOf<From>,
  map: (ref: From) => To,
): TypeExprOf<To> {
  switch (expr.k) {
    case "named":
      return expr.args === undefined
        ? { k: "named", type: map(expr.type) }
        : { k: "named", type: map(expr.type), args: expr.args.map((arg) => mapTypeExpr(arg, map)) };
    case "primitive":
      return { k: "primitive", name: expr.name };
    case "array":
      return { k: "array", of: mapTypeExpr(expr.of, map) };
    case "nullable":
      return { k: "nullable", of: mapTypeExpr(expr.of, map) };
    case "function": {
      const params = expr.params.map((param) => mapTypeExpr(param, map));
      return expr.returns === undefined
        ? { k: "function", params }
        : { k: "function", params, returns: mapTypeExpr(expr.returns, map) };
    }
    case "union":
      return { k: "union", of: expr.of.map((member) => mapTypeExpr(member, map)) };
    case "variable":
      return { k: "variable", name: expr.name };
    case "literal":
      return { k: "literal", value: canonicalScalar(expr.value) };
    case "unevaluated":
      return { k: "unevaluated", source: expr.source };
  }
}

/**
 * A type expression whose `named` targets are `R` — an `EntityId` in memory
 * ({@link TypeExpr}), a surrogate on the wire (`WireTypeExpr`).
 */
export type TypeExprOf<R> =
  /** A declared type or a stub, with its WRITTEN type arguments in order (absent when none). */
  | { readonly k: "named"; readonly type: R; readonly args?: readonly TypeExprOf<R>[] }
  /** The language's own word: `int`, `long`, `boolean`, `char`. */
  | { readonly k: "primitive"; readonly name: string }
  | { readonly k: "array"; readonly of: TypeExprOf<R> }
  /** Only where the language writes it (`T?`, `T | null`). */
  | { readonly k: "nullable"; readonly of: TypeExprOf<R> }
  /** `returns` absent = the function returns no value. */
  | { readonly k: "function"; readonly params: readonly TypeExprOf<R>[]; readonly returns?: TypeExprOf<R> }
  /** Written alternatives, in written order; at least two. */
  | { readonly k: "union"; readonly of: readonly TypeExprOf<R>[] }
  /** A type parameter, by its written name. */
  | { readonly k: "variable"; readonly name: string }
  /**
   * MM-11: a literal type — `'acquis'`, `42`, `true` — its value spelled as the
   * value door spells it (§1.6). `null` and `undefined` stay `primitive`.
   */
  | { readonly k: "literal"; readonly value: ScalarLiteral }
  /** A written type the extractor did not structure; the text is still a fact. */
  | { readonly k: "unevaluated"; readonly source: string };
