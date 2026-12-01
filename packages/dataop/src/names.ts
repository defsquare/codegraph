/**
 * The name and string rules of Specy's `.dataop` grammar
 * (`src/grammars/data-operation.ebnf`, "Names and literals", rule 25).
 *
 * A name is BARE — ASCII letters, digits and `_`, not starting with a digit,
 * `_` alone excluded — or QUOTED, `@"…"`. A quoted name is one segment
 * whatever it holds and is never a keyword, so every name the code spells is
 * printable: it is quoted when it is not bare or when it is a keyword.
 */

/**
 * Every word the grammar writes as a terminal, in the EBNF's spelling. `entry`
 * is a keyword in front of `operation` only; it is quoted everywhere anyway —
 * a quoted name is the same name as its bare spelling, so quoting costs nothing
 * and a reader never has to know the position rule.
 */
export const DATAOP_KEYWORDS = [
  "and",
  "array",
  "boolean",
  "corresponds",
  "depends",
  "derives",
  "else",
  "ensures",
  "entry",
  "errors",
  "external",
  "false",
  "flow",
  "from",
  "global",
  "implements",
  "in",
  "is",
  "meta",
  "model",
  "module",
  "not",
  "null",
  "number",
  "observed",
  "of",
  "old",
  "on",
  "opaque",
  "operation",
  "or",
  "raise",
  "reads",
  "represents",
  "requires",
  "result",
  "return",
  "schema",
  "state",
  "strict",
  "string",
  "struct",
  "to",
  "true",
  "uses",
  "via",
  "void",
  "when",
  "write",
  "writes",
] as const;

const KEYWORDS: ReadonlySet<string> = new Set(DATAOP_KEYWORDS);

/** `identifier` of the EBNF: `letter {identChar}` | `"_" identChar {identChar}`, ASCII letters only. */
const IDENTIFIER = /^(?:[A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)$/u;

export function isKeyword(name: string): boolean {
  return KEYWORDS.has(name);
}

/** A name the grammar accepts unquoted. */
export function isBareName(name: string): boolean {
  return IDENTIFIER.test(name) && !KEYWORDS.has(name);
}

/**
 * A string literal: `\"` and `\\` are the only escapes and a line break is not
 * representable, so CR and LF are written as spaces. The lowering never hands
 * a text with a line break to a position where it would change meaning
 * (`opaque` texts and values are checked first); a NAME with one is the only
 * caller, and no extractor writes such a name.
 */
export function printString(text: string): string {
  const escaped = text.replace(/[\\"]/gu, (char) => `\\${char}`).replace(/[\r\n]/gu, " ");
  return `"${escaped}"`;
}

/** Whether a text can be carried verbatim by a string literal. */
export function isOneLine(text: string): boolean {
  return !/[\r\n]/u.test(text);
}

/** One name, quoted when it must be. */
export function printName(name: string): string {
  return isBareName(name) ? name : `@${printString(name)}`;
}

/** `a.b.c`, each segment a name. */
export function printQualified(segments: readonly string[]): string {
  return segments.map(printName).join(".");
}

/**
 * A model name (`modelName` of the EBNF): kebab-case words, each starting with
 * a lowercase ASCII letter. Undefined when the text yields none.
 */
export function kebabModelName(text: string): string | undefined {
  const words = text
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) return undefined;
  const name = words.join("-");
  return isModelName(name) ? name : undefined;
}

const MODEL_NAME = /^[a-z][A-Za-z0-9]*(?:-[a-z][A-Za-z0-9]*)*$/u;

/** `modelName = modelWord {"-" modelWord}`, `modelWord = lowerLetter {letter | digit}`. */
export function isModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}
