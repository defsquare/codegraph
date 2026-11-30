/**
 * A TEST-SIDE reader of `.dataop`, written from Specy's EBNF
 * (`src/grammars/data-operation.ebnf`) and NOT from the printer: no parser of
 * the language exists (§26.6), so this one stands in, for the subset the
 * lowering prints. The lexer takes the token rules literally (an `identifier`
 * is ASCII; a string has `\"` and `\\` and no line break; a keyword is a
 * keyword wherever it stands), and the parser follows `operationDef`'s clause
 * order. A keyword where a name is expected is a parse error — which is how a
 * keyword printed bare is caught.
 */

import { DATAOP_KEYWORDS } from "../src/names.js";

export type TokenKind = "keyword" | "identifier" | "quoted" | "string" | "number" | "punct" | "receiver";

export interface Token {
  readonly kind: TokenKind;
  /** The token's text; for `quoted` and `string`, the unescaped content. */
  readonly text: string;
  readonly line: number;
}

export class GrammarError extends Error {}

const KEYWORDS: ReadonlySet<string> = new Set(DATAOP_KEYWORDS);
const PUNCT = ["->", "::", "!=", ">=", "<=", "{", "}", "(", ")", "<", ">", ",", ":", ".", "?", "=", "-", "[", "]"];

/** `stringLiteral`: one line, `\"` and `\\` the only escapes. Returns the unescaped text and the index after it. */
function readString(text: string, start: number, line: number): [string, number] {
  let i = start + 1;
  let out = "";
  for (;;) {
    const char = text[i];
    if (char === undefined || char === "\n" || char === "\r") throw new GrammarError(`line ${line}: unterminated string`);
    if (char === '"') return [out, i + 1];
    if (char === "\\") {
      const next = text[i + 1];
      if (next !== '"' && next !== "\\") throw new GrammarError(`line ${line}: escape \\${next ?? ""} is not in the grammar`);
      out += next;
      i += 2;
      continue;
    }
    out += char;
    i += 1;
  }
}

/** Every token of the text, comments dropped; throws on any character the token rules do not accept. */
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
    if (char === " " || char === "\t") {
      i += 1;
      continue;
    }
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
      continue;
    }
    if (char === '"') {
      const [value, next] = readString(text, i, line);
      tokens.push({ kind: "string", text: value, line });
      i = next;
      continue;
    }
    if (char === "@") {
      if (text[i + 1] !== '"') throw new GrammarError(`line ${line}: @ must open a quoted name`);
      const [value, next] = readString(text, i + 1, line);
      if (value.length === 0) throw new GrammarError(`line ${line}: a quoted name is empty (rule 25)`);
      tokens.push({ kind: "quoted", text: value, line });
      i = next;
      continue;
    }
    const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(text.slice(i));
    if (number !== null && (/\d/u.test(char) || (char === "-" && /\d/u.test(text[i + 1] ?? "")))) {
      tokens.push({ kind: "number", text: number[0], line });
      i += number[0].length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(text.slice(i));
    if (word !== null) {
      const value = word[0];
      if (value === "_") tokens.push({ kind: "receiver", text: value, line });
      else if (/^_[A-Za-z0-9_]+$|^[A-Za-z][A-Za-z0-9_]*$/u.test(value)) {
        tokens.push({ kind: KEYWORDS.has(value) ? "keyword" : "identifier", text: value, line });
      } else throw new GrammarError(`line ${line}: "${value}" is not an identifier`);
      i += value.length;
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

/** What the parser hands back: every declared and every referenced qualified name, as segments. */
export interface Parsed {
  modelName: string;
  readonly modules: string[][];
  readonly references: string[][];
  operations: number;
  structs: number;
}

/**
 * The subset of `dataOpFile` the lowering prints: `modelDef` with
 * `externalDecl`, `moduleDef`, `structDef` (schema, globals, operations),
 * `globalDef`, `operationDef` (errors, depends on, uses, reads, writes, in
 * that order), types and JSON values. Anything else is an error here.
 */
export function parse(text: string): Parsed {
  const tokens = lex(text);
  let at = 0;
  const parsed: Parsed = { modelName: "", modules: [], references: [], operations: 0, structs: 0 };

  const peek = (offset = 0): Token | undefined => tokens[at + offset];
  const fail = (what: string): never => {
    const token = peek();
    throw new GrammarError(`line ${token?.line ?? "EOF"}: expected ${what}, found ${token === undefined ? "end of text" : `${token.kind} ${JSON.stringify(token.text)}`}`);
  };
  const isKeyword = (word: string, offset = 0): boolean => peek(offset)?.kind === "keyword" && peek(offset)?.text === word;
  const isPunct = (symbol: string, offset = 0): boolean => peek(offset)?.kind === "punct" && peek(offset)?.text === symbol;
  const keyword = (word: string): void => {
    if (!isKeyword(word)) fail(`keyword ${word}`);
    at += 1;
  };
  const punct = (symbol: string): void => {
    if (!isPunct(symbol)) fail(`"${symbol}"`);
    at += 1;
  };
  const name = (): string => {
    const token = peek();
    if (token === undefined || (token.kind !== "identifier" && token.kind !== "quoted")) return fail("a name (an identifier or @\"…\")");
    at += 1;
    return token.text;
  };
  const qualified = (): string[] => {
    const segments = [name()];
    while (isPunct(".") && (peek(1)?.kind === "identifier" || peek(1)?.kind === "quoted")) {
      at += 1;
      segments.push(name());
    }
    return segments;
  };
  const reference = (): string[] => {
    const segments = qualified();
    parsed.references.push(segments);
    return segments;
  };

  const type = (): void => {
    const token = peek();
    if (token?.kind === "keyword" && ["string", "number", "boolean"].includes(token.text)) at += 1;
    else if (isKeyword("array")) {
      at += 1;
      punct("<");
      type();
      punct(">");
    } else if (isKeyword("opaque")) {
      at += 1;
      if (peek()?.kind !== "string") fail("the opaque type's string");
      at += 1;
    } else if (isPunct("(")) {
      at += 1;
      if (!isPunct(")")) {
        type();
        while (isPunct(",")) {
          at += 1;
          type();
        }
      }
      punct(")");
      punct("->");
      if (isKeyword("void")) at += 1;
      else type();
    } else reference();
    if (isPunct("?")) at += 1;
  };

  const json = (): void => {
    const token = peek();
    if (token?.kind === "string" || token?.kind === "number") at += 1;
    else if (isKeyword("true") || isKeyword("false") || isKeyword("null")) at += 1;
    else if (isPunct("[")) {
      at += 1;
      if (!isPunct("]")) {
        json();
        while (isPunct(",")) {
          at += 1;
          json();
        }
      }
      punct("]");
    } else fail("a JSON value");
  };

  const external = (): void => {
    keyword("external");
    if (isKeyword("struct") || isKeyword("module")) at += 1;
    else fail("struct or module");
    qualified();
  };

  const global = (): void => {
    keyword("global");
    name();
    punct(":");
    type();
    punct("=");
    if (isKeyword("opaque")) {
      at += 1;
      if (peek()?.kind === "string") at += 1;
    } else json();
  };

  const accessTarget = (): void => {
    if (peek()?.kind === "receiver") {
      at += 1;
      punct(".");
      name();
      while (isPunct(".")) {
        at += 1;
        name();
      }
    } else reference();
  };
  const list = (item: () => void): void => {
    punct("{");
    item();
    while (isPunct(",")) {
      at += 1;
      item();
    }
    punct("}");
  };

  const operation = (): void => {
    if (isKeyword("entry")) {
      at += 1;
      if (isPunct("?")) at += 1;
    }
    keyword("operation");
    parsed.operations += 1;
    name();
    punct("(");
    if (!isPunct(")")) {
      const param = (): void => {
        name();
        punct(":");
        type();
      };
      param();
      while (isPunct(",")) {
        at += 1;
        param();
      }
    }
    punct(")");
    if (isPunct(":")) {
      at += 1;
      type();
    }
    if (isKeyword("on")) {
      at += 1;
      if (isKeyword("module")) at += 1;
      else reference();
    }
    // Clause order of `operationDef`: a clause out of order is not consumed, and the caller then fails on it.
    if (isKeyword("errors")) {
      at += 1;
      punct("{");
      while (!isPunct("}")) {
        name();
        if (isKeyword("of")) {
          at += 1;
          reference();
        }
        if (isPunct(",")) at += 1;
      }
      punct("}");
    }
    if (isKeyword("depends")) {
      at += 1;
      keyword("on");
      list(() => {
        reference();
        if (isPunct("(")) {
          at += 1;
          if (!isPunct(")")) {
            type();
            while (isPunct(",")) {
              at += 1;
              type();
            }
          }
          punct(")");
        }
        if (isPunct("?")) at += 1;
      });
    }
    if (isKeyword("uses")) {
      at += 1;
      list(() => {
        reference();
        if (isPunct("?")) at += 1;
      });
    }
    if (isKeyword("reads")) {
      at += 1;
      list(accessTarget);
    }
    if (isKeyword("writes")) {
      at += 1;
      list(accessTarget);
    }
  };

  const struct = (): void => {
    keyword("struct");
    parsed.structs += 1;
    name();
    punct("{");
    keyword("schema");
    punct("{");
    while (!isPunct("}")) {
      name();
      punct(":");
      type();
    }
    punct("}");
    while (!isPunct("}")) {
      if (isKeyword("global")) global();
      else if (isKeyword("operation") || isKeyword("entry")) operation();
      else fail("global or operation");
    }
    punct("}");
  };

  const module = (): void => {
    keyword("module");
    parsed.modules.push(qualified());
    punct("{");
    while (!isPunct("}")) {
      if (isKeyword("external")) external();
      else if (isKeyword("struct")) struct();
      else if (isKeyword("global")) global();
      else if (isKeyword("operation") || isKeyword("entry")) operation();
      else fail("a declaration");
    }
    punct("}");
  };

  keyword("model");
  const words = [name()];
  while (isPunct("-")) {
    at += 1;
    words.push(name());
  }
  if (!words.every((word) => /^[a-z][A-Za-z0-9]*$/u.test(word))) fail("a kebab-case model name");
  parsed.modelName = words.join("-");
  keyword("observed");
  punct("{");
  while (isKeyword("external")) external();
  module();
  while (!isPunct("}")) {
    if (isKeyword("module")) module();
    else if (isKeyword("external")) external();
    else fail("a module or an external declaration");
  }
  punct("}");
  if (at !== tokens.length) fail("the end of the text");
  return parsed;
}

/** `{` and `}`, `(` and `)` balance, in order. */
export function balanced(tokens: readonly Token[]): boolean {
  const stack: string[] = [];
  const pairs: Record<string, string> = { "}": "{", ")": "(" };
  for (const token of tokens) {
    if (token.kind !== "punct") continue;
    if (token.text === "{" || token.text === "(") stack.push(token.text);
    else if (token.text === "}" || token.text === ")") if (stack.pop() !== pairs[token.text]) return false;
  }
  return stack.length === 0;
}
