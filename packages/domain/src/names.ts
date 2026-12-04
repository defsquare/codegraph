/**
 * The name and string rules of Specy's `.domain` grammar
 * (`src/grammars/domain.ebnf`, "Literals and identifiers").
 *
 * Two name positions: a `typeName` is PascalCase (`upperLetter {letter |
 * digit}`), an `identifier` either case (`letter {letter | digit}`): ASCII, no
 * `_`. A name the code spells that fits neither, or that is a terminal word of
 * the grammar, is printed QUOTED, `@"…"`: `domain.ebnf`'s `quotedName`, part of
 * its `observed` level (docs/domain.md DM-9). It lives here, in one function.
 */

/**
 * Every word `domain.ebnf` writes as a terminal, plus the three words the
 * additions print (`observed`, `strict`, `opaque`). Excluded: the letters of
 * the character classes and the compact duration units the grammar says are
 * no keywords (`ms`, `s`, `h`, `d`, `w`, `y`). Hyphenated terminals are listed
 * for completeness; no bare name can spell one.
 */
export const DOMAIN_KEYWORDS = [
  "ACL", "CS", "Conformist", "N", "OHS", "Partnership", "PublishedLanguage", "REQ", "SeparateWays", "SharedKernel",
  "about", "action", "aggregate", "agreement", "alert", "and", "api", "application", "as", "asynchronous-projection",
  "boolean", "businessDay", "businessDays", "calls", "caused-by", "change", "choreography", "code", "command",
  "compensate", "compensation", "contain", "contains", "context", "coordination", "core", "creates", "date",
  "datetime", "days", "decimal", "default", "defined", "depends", "described-by", "describes", "detection", "does",
  "domain", "downstream", "duplicate", "duration", "effects", "else", "emits", "enforcement", "entities", "entity",
  "enum", "error", "escalation", "event", "event-sourced", "every", "exists", "exposed-by", "exposes", "external",
  "false", "fields", "final", "for", "forall", "foreach", "from", "future", "futureOrPresent", "generic", "guard",
  "hours", "idempotent", "identity", "if", "immutable", "in", "infrastructure", "instant", "int", "integer",
  "interface", "invariant", "invariants", "is", "list", "long", "machine", "manual", "map", "matches", "max",
  "maxLength", "meta", "min", "minLength", "minutes", "models", "module", "months", "must", "n", "not", "null",
  "observed", "of", "offset", "on", "opaque", "operations", "optional", "or", "orchestration", "ordered",
  "organization", "participants", "past", "pastOrPresent", "pattern", "postcondition", "precondition", "predicate",
  "projected-by", "query", "raising", "range", "reaction", "read-only", "reads-from", "reconciliation", "reference",
  "references", "rejection", "rejects", "repository", "required", "requirements-source", "requires", "resolves",
  "retry", "returns", "safe", "satisfies", "scale", "schedule", "seconds", "service", "set", "sets", "sourced-from", "spi", "state",
  "states", "step", "strict", "string", "subdomain", "supporting", "suspend", "symmetric", "synced-via",
  "synchronous-query", "temporal", "then", "time", "trigger", "triggered-by", "true", "unique", "unsafe", "upstream",
  "uuid", "value", "void", "weeks", "when", "where", "years",
] as const;

const KEYWORDS: ReadonlySet<string> = new Set(DOMAIN_KEYWORDS);

const TYPE_NAME = /^[A-Z][A-Za-z0-9]*$/u;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*$/u;

export type NamePosition = "type" | "identifier";

export function isKeyword(name: string): boolean {
  return KEYWORDS.has(name);
}

/** A name the grammar accepts unquoted in that position. */
export function isBareName(name: string, position: NamePosition): boolean {
  return (position === "type" ? TYPE_NAME : IDENTIFIER).test(name) && !KEYWORDS.has(name);
}

/**
 * What `domain.ebnf`'s `character` can hold of a text, for a `stringLiteral` and a `quotedName` alike: neither has
 * an escape, and `character` excludes `"` and every control character. So `"` is written `'`, and a run of line
 * breaks, tabs or other control characters one space. A backslash is a character like any other.
 */
export function spellingOf(text: string): string {
  let out = "";
  let gap = false;
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      if (!gap) out += " ";
      gap = true;
      continue;
    }
    out += char === '"' ? "'" : char;
    gap = false;
  }
  return out;
}

/** A `stringLiteral`: a description or a source's name, never a name. */
export function printString(text: string): string {
  return `"${spellingOf(text)}"`;
}

/**
 * A name printed quoted, `quotedName = "@" , '"' , character , { character } , '"'`: no escape. A name holding
 * `"` or a control character is printed lossily ({@link spellingOf}), so names are told apart by their spelling:
 * the lowering qualifies two elements that print one spelling, as two of one name (DM-9).
 */
export function quoteName(name: string): string {
  return `@"${spellingOf(name)}"`;
}

/** One name in a position, quoted when it must be. */
export function printName(name: string, position: NamePosition): string {
  return isBareName(name, position) ? name : quoteName(name);
}

/**
 * Words an answer writes where a name should be absent (`handles: { command: null, name: "none" }`): what the
 * prompt asks as null, said badly. Compared trimmed and case-insensitive; an empty name says nothing too.
 */
export const NOTHING_WORDS = ["none", "null", "n/a", "nothing", "unknown"] as const;

const NOTHING: ReadonlySet<string> = new Set(NOTHING_WORDS);

/** A name that names nothing: empty, whitespace, or one of {@link NOTHING_WORDS}. */
export function namesNothing(name: string): boolean {
  const word = name.trim().toLowerCase();
  return word === "" || NOTHING.has(word);
}

const MODEL_NAME = /^[a-z][A-Za-z0-9]*(?:-[a-z][A-Za-z0-9]*)*$/u;

/** `.dataop`'s model name, which the lowering takes as the model's: kebab-case words. */
export function isModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}

/** The default context's name: the model's name, its kebab-case words capitalized and joined (`order-service` → `OrderService`). */
export function contextNameOf(modelName: string): string {
  return modelName
    .split("-")
    .filter((word) => word.length > 0)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("");
}
