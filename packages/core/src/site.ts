import { z } from "zod";
import { SourceAnchor } from "./primitives.js";

/**
 * MM-9 (METAMODEL.md §4, docs/model-metamodel.md): what a call site and a
 * throw site WRITE. Two optional edge keys:
 *
 * - `arguments` — the written arguments, in written order, each a Literal
 *   (§1.6): a value the language fixes at the site, a corpus invocable passed
 *   as a value (`invocable`), a written object literal (`object`), else the
 *   source text (`unevaluated`). Positional arguments are named by their
 *   0-based position as decimal text (`"0"`, `"1"`): the position is what the
 *   site writes; a parameter's name is a fact about the callee.
 * - `under` — the chain of control constructs the site is written inside,
 *   within its own invocable, outermost first. Syntax, not data flow: a guard
 *   that exits earlier in the body (`if (x) throw A;` … later code) puts the
 *   later code under nothing.
 */

/** Edge kinds that may carry `arguments` (annotationUse: required; the others: optional). */
export const ARGUMENT_EDGE_KINDS = ["annotationUse", "invocation", "throws"] as const;

/** Edge kinds that may carry `under`. */
export const UNDER_EDGE_KINDS = ["invocation", "throws"] as const;

/**
 * The bound on a construct's written text, in UTF-16 code units. A producer
 * collapses whitespace runs to one space; a longer text is cut and ends with
 * `…` (U+2026), so a cut text is never mistaken for a whole one.
 */
export const SITE_TEXT_LIMIT = 200;

const text = z.string().min(1).max(SITE_TEXT_LIMIT);

/**
 * The closed vocabulary of constructs (MM-3), each with the anchor of its test
 * or header and, where it has one, that test's text:
 *
 * | `k` | the site is written in | `source` |
 * |---|---|---|
 * | `if` | the `then`/`else` branch of an `if` statement | its condition |
 * | `conditional` | the `then`/`else` arm of `c ? a : b` | its condition |
 * | `and` / `or` / `nullish` | the right operand of `&&` / `\|\|` / `??` (or `&&=` …) | the left operand |
 * | `switch` | a clause of a `switch`; `case` absent for `default` | the discriminant |
 * | `for` | the body of `for (;;)` | its condition, absent when none is written |
 * | `forOf` / `forIn` | the body of `for … of` / `for … in` | what it iterates |
 * | `while` / `doWhile` | the body of `while` / `do … while` | its condition |
 * | `try` / `finally` | the `try` / `finally` block | none |
 * | `catch` | the `catch` block | its binding, absent for `catch {}` |
 */
export const CONTROL_CONSTRUCT_KINDS = [
  "if",
  "conditional",
  "and",
  "or",
  "nullish",
  "switch",
  "for",
  "forOf",
  "forIn",
  "while",
  "doWhile",
  "try",
  "catch",
  "finally",
] as const;
export type ControlConstructKind = (typeof CONTROL_CONSTRUCT_KINDS)[number];

export const BRANCHES = ["then", "else"] as const;
export const Branch = z.enum(BRANCHES);

/** Builds the union over any anchor shape: `SourceAnchor` here, the interned tuple on the wire. */
export function controlConstructSchema<A extends z.ZodType>(anchor: A) {
  return z.discriminatedUnion("k", [
    z.object({ k: z.literal("if"), branch: Branch, anchor, source: text }).strict(),
    z.object({ k: z.literal("conditional"), branch: Branch, anchor, source: text }).strict(),
    z.object({ k: z.literal("and"), anchor, source: text }).strict(),
    z.object({ k: z.literal("or"), anchor, source: text }).strict(),
    z.object({ k: z.literal("nullish"), anchor, source: text }).strict(),
    z.object({ k: z.literal("switch"), anchor, source: text, case: text.optional() }).strict(),
    z.object({ k: z.literal("for"), anchor, source: text.optional() }).strict(),
    z.object({ k: z.literal("forOf"), anchor, source: text }).strict(),
    z.object({ k: z.literal("forIn"), anchor, source: text }).strict(),
    z.object({ k: z.literal("while"), anchor, source: text }).strict(),
    z.object({ k: z.literal("doWhile"), anchor, source: text }).strict(),
    z.object({ k: z.literal("try"), anchor }).strict(),
    z.object({ k: z.literal("catch"), anchor, source: text.optional() }).strict(),
    z.object({ k: z.literal("finally"), anchor }).strict(),
  ]);
}

export const ControlConstruct = controlConstructSchema(SourceAnchor).meta({
  id: "ControlConstruct",
  description:
    "A control construct a call or throw site is written inside, within its own invocable " +
    "(METAMODEL.md §4, MM-9): its kind, the branch taken where it has two, the anchor of its " +
    "test or header and that test's written text (whitespace collapsed, bounded).",
});
export type ControlConstruct = z.infer<typeof ControlConstruct>;

/** `under`: at least one construct; a site under nothing carries no key. */
export const Under = z.array(ControlConstruct).min(1);
