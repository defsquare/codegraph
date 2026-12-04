/**
 * A TEST-SIDE reader of `.domain`, written from Specy's EBNF
 * (`src/grammars/domain.ebnf`) and NOT from the printer: no parser accepts the
 * `observed` level yet (PLAN.md §31.9), so this one stands in for the subset
 * the lowering prints, with the additions of §31.9 (`observed` after the
 * context's name, `opaque "…"` as a type, `@"…"` names). The lexer takes the
 * token rules literally: a `typeName` is PascalCase, an `identifier` ASCII
 * letters and digits, a string has no `"` and no escape, a keyword is a
 * keyword wherever it stands. A keyword, or a camelCase word, where a type name
 * is expected is a parse error: that is how a name printed bare is caught.
 */

import { DOMAIN_KEYWORDS } from "./names.js";

export type TokenKind = "keyword" | "word" | "quoted" | "string" | "number" | "punct";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly line: number;
}

export class GrammarError extends Error {}

const KEYWORDS: ReadonlySet<string> = new Set(DOMAIN_KEYWORDS);
const HYPHENATED = DOMAIN_KEYWORDS.filter((word) => word.includes("-"));
const PUNCT = ["-->", "::", "..", "{", "}", "(", ")", "<", ">", ",", ":", "="];
const PRIMITIVES = new Set(["string", "int", "integer", "long", "decimal", "boolean", "date", "datetime", "time", "duration", "uuid"]);

function readQuoted(text: string, start: number, line: number): [string, number] {
  let i = start + 1;
  let out = "";
  for (;;) {
    const char = text[i];
    if (char === undefined || char === "\n" || char === "\r") throw new GrammarError(`line ${line}: unterminated quoted name`);
    if (char === '"') return [out, i + 1];
    if (char === "\\") {
      const next = text[i + 1];
      if (next !== '"' && next !== "\\") throw new GrammarError(`line ${line}: escape \\${next ?? ""} in a quoted name`);
      out += next;
      i += 2;
      continue;
    }
    out += char;
    i += 1;
  }
}

/** Every token of the text, comments dropped; throws on any character no token rule accepts. */
export function lex(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const char = text[i] as string;
    if (char === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (char === " ") {
      i += 1;
      continue;
    }
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
      continue;
    }
    if (char === '"') {
      // `stringLiteral`: no `"`, no escape, no line break.
      const end = text.indexOf('"', i + 1);
      const value = end === -1 ? undefined : text.slice(i + 1, end);
      if (value === undefined || /[\r\n]/u.test(value)) throw new GrammarError(`line ${line}: unterminated string`);
      tokens.push({ kind: "string", text: value, line });
      i = end + 1;
      continue;
    }
    if (char === "@") {
      if (text[i + 1] !== '"') throw new GrammarError(`line ${line}: @ must open a quoted name`);
      const [value, next] = readQuoted(text, i + 1, line);
      if (value.length === 0) throw new GrammarError(`line ${line}: an empty quoted name`);
      tokens.push({ kind: "quoted", text: value, line });
      i = next;
      continue;
    }
    const digits = /^\d+/u.exec(text.slice(i));
    if (digits !== null) {
      tokens.push({ kind: "number", text: digits[0], line });
      i += digits[0].length;
      continue;
    }
    const hyphenated = HYPHENATED.find((word) => text.startsWith(word, i) && !/[A-Za-z0-9-]/u.test(text[i + word.length] ?? ""));
    if (hyphenated !== undefined) {
      tokens.push({ kind: "keyword", text: hyphenated, line });
      i += hyphenated.length;
      continue;
    }
    const word = /^[A-Za-z][A-Za-z0-9]*/u.exec(text.slice(i));
    if (word !== null) {
      if (/[_]/u.test(text[i + word[0].length] ?? "")) throw new GrammarError(`line ${line}: "_" is in no token of the grammar`);
      tokens.push({ kind: KEYWORDS.has(word[0]) ? "keyword" : "word", text: word[0], line });
      i += word[0].length;
      continue;
    }
    const punct = PUNCT.find((candidate) => text.startsWith(candidate, i));
    if (punct !== undefined) {
      tokens.push({ kind: "punct", text: punct, line });
      i += punct.length;
      continue;
    }
    throw new GrammarError(`line ${line}: character ${JSON.stringify(char)} is in no token of the grammar`);
  }
  return tokens;
}

/** What the parser hands back: the names declared and referenced, for closure (§31.11, property 2). */
export interface Parsed {
  readonly contexts: string[];
  readonly modules: string[];
  readonly elements: string[];
  /** Type names a field, a reference, `entities`, `for` or `about` names. */
  readonly typeRefs: string[];
  /** Module names `depends on` names. */
  readonly moduleRefs: string[];
  readonly subdomains: string[];
  /** Context names a `map` entry names. */
  readonly contextRefs: string[];
  /** Subdomain names a `models` clause names. */
  readonly subdomainRefs: string[];
}

/** The subset of `domainFile` the lowering prints; anything else is an error here. */
export function parse(text: string): Parsed {
  const tokens = lex(text);
  let at = 0;
  const parsed: Parsed = { contexts: [], modules: [], elements: [], typeRefs: [], moduleRefs: [], subdomains: [], contextRefs: [], subdomainRefs: [] };

  const peek = (offset = 0): Token | undefined => tokens[at + offset];
  const fail = (what: string): never => {
    const token = peek();
    throw new GrammarError(`line ${token?.line ?? "EOF"}: expected ${what}, found ${token === undefined ? "end of text" : `${token.kind} ${JSON.stringify(token.text)}`}`);
  };
  const isKeyword = (word: string, offset = 0): boolean => peek(offset)?.kind === "keyword" && peek(offset)?.text === word;
  const isPunct = (symbol: string): boolean => peek()?.kind === "punct" && peek()?.text === symbol;
  const keyword = (word: string): void => {
    if (!isKeyword(word)) fail(`keyword ${word}`);
    at += 1;
  };
  const punct = (symbol: string): void => {
    if (!isPunct(symbol)) fail(`"${symbol}"`);
    at += 1;
  };
  const typeName = (): string => {
    const token = peek();
    if (token?.kind === "quoted" || (token?.kind === "word" && /^[A-Z]/u.test(token.text))) {
      at += 1;
      return token.text;
    }
    return fail("a type name (PascalCase, or @\"…\")");
  };
  const identifier = (): string => {
    const token = peek();
    if (token?.kind === "quoted" || token?.kind === "word") {
      at += 1;
      return token.text;
    }
    return fail("an identifier (or @\"…\")");
  };
  const description = (): void => {
    if (!isPunct("::")) return;
    at += 1;
    if (peek()?.kind !== "string") fail("a description string");
    at += 1;
  };
  const fieldType = (): void => {
    const token = peek();
    if (token?.kind === "keyword" && (PRIMITIVES.has(token.text) || token.text === "void")) at += 1;
    else if (isKeyword("list") || isKeyword("set")) {
      at += 1;
      punct("<");
      fieldType();
      punct(">");
    } else if (isKeyword("map")) {
      at += 1;
      punct("<");
      fieldType();
      punct(",");
      fieldType();
      punct(">");
    } else if (isKeyword("opaque")) {
      at += 1;
      if (peek()?.kind !== "string") fail("the opaque type's string");
      at += 1;
    } else parsed.typeRefs.push(typeName());
  };
  const block = (inner: () => void): void => {
    punct("{");
    while (!isPunct("}")) inner();
    punct("}");
  };
  const fields = (): void => {
    keyword("fields");
    block(() => {
      identifier();
      punct(":");
      fieldType();
      if (isKeyword("optional")) at += 1;
    });
  };
  const identity = (): void => {
    if (!isKeyword("identity")) return;
    at += 1;
    identifier();
    punct(":");
    fieldType();
  };
  const references = (): void => {
    if (!isKeyword("references")) return;
    at += 1;
    block(() => {
      identifier();
      punct(":");
      parsed.typeRefs.push(typeName());
      if (peek()?.kind !== "number") fail("a cardinality");
      at += 1;
      punct("..");
      if (peek()?.kind === "number" || isKeyword("n") || isKeyword("N")) at += 1;
      else fail("a cardinality's upper bound");
    });
  };
  const entities = (): void => {
    if (!isKeyword("entities")) return;
    at += 1;
    punct("{");
    parsed.typeRefs.push(typeName());
    while (!isPunct("}")) parsed.typeRefs.push(typeName());
    punct("}");
  };
  const header = (): void => {
    parsed.elements.push(typeName());
  };
  const string = (what: string): void => {
    if (peek()?.kind !== "string") fail(what);
    at += 1;
  };
  /** `expression`: the lowering prints `opaque "…"` alone there (§31.9, addition 2). */
  const expression = (): void => {
    keyword("opaque");
    string("the opaque predicate's string");
  };
  const precondition = (): void => {
    keyword("precondition");
    if (peek()?.kind === "string") at += 1;
    else identifier();
    description();
    punct("{");
    expression();
    punct("}");
    keyword("rejects");
    string("the violation reason");
    if (isKeyword("raising")) {
      at += 1;
      parsed.typeRefs.push(typeName());
    }
  };
  /** `operationBody`, and a signature's `{ conditionClause* }`, and a safe operation's: what the lowering prints of each. */
  const body = (): void => {
    if (isKeyword("safe") || isKeyword("unsafe")) at += 1;
    if (isKeyword("idempotent")) at += 1;
    while (!isPunct("}")) {
      if (isKeyword("precondition")) precondition();
      else if (isKeyword("emits")) {
        at += 1;
        parsed.typeRefs.push(typeName());
      } else fail("an operation clause");
    }
  };
  /** `commandTriggeredOp` | `internalOp` | `valueOpDef` | `safeOpDef` | `operationSignature`. */
  const operation = (): void => {
    if (peek()?.kind === "string") {
      at += 1;
      keyword("on");
      parsed.typeRefs.push(typeName());
      description();
      punct("{");
      body();
      punct("}");
      return;
    }
    identifier();
    punct("(");
    if (!isPunct(")")) {
      identifier();
      punct(":");
      fieldType();
      while (isPunct(",")) {
        at += 1;
        identifier();
        punct(":");
        fieldType();
      }
    }
    punct(")");
    if (isPunct(":")) {
      at += 1;
      fieldType();
    }
    description();
    if (isPunct("{")) {
      at += 1;
      body();
      punct("}");
    }
  };
  const operations = (): void => {
    if (!isKeyword("operations")) return;
    at += 1;
    block(operation);
  };
  const states = (): void => {
    if (!isKeyword("states")) return;
    at += 1;
    block(() => {
      keyword("machine");
      typeName();
      block(() => {
        if (isKeyword("state") || isKeyword("final")) {
          at += 1;
          identifier();
          return;
        }
        identifier();
        punct("-->");
        identifier();
        keyword("on");
        if (peek()?.kind === "string") at += 1;
        else identifier();
      });
    });
  };
  const invariants = (): void => {
    if (!isKeyword("invariants")) return;
    at += 1;
    block(() => {
      identifier();
      description();
      punct("{");
      expression();
      keyword("enforcement");
      if (isKeyword("rejection") || isKeyword("alert")) at += 1;
      else if (isKeyword("compensation")) {
        at += 1;
        // Under `observed` the compensating command may be left out (§31.9).
        if (peek()?.kind === "word" || peek()?.kind === "quoted") parsed.typeRefs.push(typeName());
      } else fail("an enforcement strategy");
      punct("}");
    });
  };

  const element = (): void => {
    if (isKeyword("enum")) {
      at += 1;
      header();
      description();
      punct("{");
      identifier();
      enumValue();
      while (!isPunct("}")) {
        identifier();
        enumValue();
      }
      punct("}");
    } else if (isKeyword("value")) {
      at += 1;
      header();
      description();
      punct("{");
      fields();
      operations();
      invariants();
      punct("}");
    } else if (isKeyword("entity") || isKeyword("aggregate")) {
      const aggregate = isKeyword("aggregate");
      at += 1;
      header();
      description();
      punct("{");
      identity();
      fields();
      if (aggregate) entities();
      references();
      operations();
      states();
      invariants();
      punct("}");
    } else if (isKeyword("read-only") && isKeyword("entity", 1)) {
      at += 2;
      header();
      description();
      punct("{");
      if (isKeyword("sourced-from")) {
        at += 1;
        if (peek()?.kind !== "string") fail("the source's string");
        at += 1;
      }
      identity();
      fields();
      references();
      operations();
      invariants();
      punct("}");
    } else if (isKeyword("command")) {
      at += 1;
      header();
      description();
      punct("{");
      identity();
      fields();
      punct("}");
    } else if (isKeyword("query")) {
      at += 1;
      header();
      description();
      punct("{");
      fields();
      punct("}");
    } else if (isKeyword("event") || ((isKeyword("error") || isKeyword("external") || isKeyword("temporal")) && isKeyword("event", 1))) {
      at += isKeyword("event") ? 1 : 2;
      header();
      description();
      punct("{");
      if (isKeyword("about")) {
        at += 1;
        parsed.typeRefs.push(typeName());
      }
      fields();
      punct("}");
    } else if ((isKeyword("domain") || isKeyword("application") || isKeyword("infrastructure")) && isKeyword("service", 1)) {
      at += 2;
      header();
      description();
      punct("{");
      keyword("operations");
      block(operation);
      punct("}");
    } else if (isKeyword("repository") || (isKeyword("read-only") && isKeyword("repository", 1))) {
      at += isKeyword("repository") ? 1 : 2;
      header();
      if (isKeyword("for")) {
        at += 1;
        parsed.typeRefs.push(typeName());
      }
      description();
      block(operation);
    } else if ((isKeyword("api") || isKeyword("spi")) && isKeyword("interface", 1)) {
      at += 2;
      header();
      description();
      block(operation);
    } else fail("a definition");
  };
  function enumValue(): void {
    if (!isPunct("=")) return;
    at += 1;
    const token = peek();
    if (token?.kind === "string" || token?.kind === "number" || isKeyword("true") || isKeyword("false") || isKeyword("null")) at += 1;
    else fail("a literal value");
  }

  const module = (): void => {
    keyword("module");
    parsed.modules.push(typeName());
    description();
    punct("{");
    if (isKeyword("depends")) {
      at += 1;
      keyword("on");
      punct("{");
      parsed.moduleRefs.push(typeName());
      while (!isPunct("}")) parsed.moduleRefs.push(typeName());
      punct("}");
    }
    while (!isPunct("}")) element();
    punct("}");
  };

  const MAP_PATTERNS: Readonly<Record<string, readonly string[]>> = {
    upstream: ["OHS"],
    downstream: ["CS", "Conformist", "ACL"],
    symmetric: ["SharedKernel", "PublishedLanguage", "Partnership", "SeparateWays"],
  };
  const context = (): void => {
    keyword("context");
    parsed.contexts.push(typeName());
    if (isPunct("(")) {
      at += 1;
      if (peek()?.kind !== "word") fail("a shortname (an identifier)");
      at += 1;
      punct(")");
    }
    keyword("observed");
    description();
    punct("{");
    if (isKeyword("models")) {
      at += 1;
      parsed.subdomainRefs.push(typeName());
      while (isPunct(",")) {
        at += 1;
        parsed.subdomainRefs.push(typeName());
      }
    }
    if (isKeyword("map")) {
      at += 1;
      block(() => {
        const position = Object.keys(MAP_PATTERNS).find((word) => isKeyword(word));
        if (position === undefined) return fail("upstream, downstream or symmetric");
        at += 1;
        parsed.contextRefs.push(typeName());
        punct(":");
        const pattern = peek();
        if (pattern?.kind !== "keyword" || !(MAP_PATTERNS[position] as readonly string[]).includes(pattern.text)) fail(`a ${position} pattern (${(MAP_PATTERNS[position] as readonly string[]).join(", ")})`);
        at += 1;
      });
    }
    while (!isPunct("}")) module();
    punct("}");
  };

  while (at < tokens.length) {
    if (!isKeyword("organization")) {
      context();
      continue;
    }
    at += 1;
    typeName();
    description();
    punct("{");
    while (isKeyword("subdomain")) {
      at += 1;
      parsed.subdomains.push(typeName());
      if (!isKeyword("core") && !isKeyword("supporting") && !isKeyword("generic")) fail("a classification (core, supporting, generic)");
      at += 1;
      description();
    }
    context();
    while (!isPunct("}")) context();
    punct("}");
  }
  return parsed;
}

/** `{` and `}`, `<` and `>` balance, in order. */
export function balanced(tokens: readonly Token[]): boolean {
  const stack: string[] = [];
  const pairs: Record<string, string> = { "}": "{", ">": "<" };
  for (const token of tokens) {
    if (token.kind !== "punct") continue;
    if (token.text === "{" || token.text === "<") stack.push(token.text);
    else if (token.text === "}" || token.text === ">") if (stack.pop() !== pairs[token.text]) return false;
  }
  return stack.length === 0;
}
