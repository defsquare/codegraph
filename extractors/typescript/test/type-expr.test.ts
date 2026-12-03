import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeModel, unknownReferences } from "@codegraph/core";
import { extract } from "../src/extraction.js";
import { VERSION } from "../src/main.js";
import { renderKey } from "../src/model/keys.js";
import type { Entity, TypeExpr } from "../src/model/model.js";
import { encodeToString } from "../src/model/writer.js";
import { Progress } from "../src/progress.js";

/**
 * MM-7 in TypeScript (PLAN §26.10 lifted, M28): a typed entity carries the type
 * it WRITES as a tree — never one the checker inferred — with MM-11's literal
 * types, and `?:` read as the `nullable` the language writes.
 */

const scratch = mkdtempSync(join(tmpdir(), "codegraph-ts-type-expr-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const corpus = join(scratch, "corpus");
mkdirSync(join(corpus, "src"), { recursive: true });
writeFileSync(join(corpus, "tsconfig.json"), JSON.stringify({ compilerOptions: { types: [], strict: true, lib: ["es2022"] } }));
writeFileSync(
  join(corpus, "src", "level.ts"),
  [
    "export type Level = 'acquis' | 'en_cours' | 'non_acquis';",
    "export interface Line { readonly label: string; amount: number; level?: Level; note: string | undefined; due: Date | null; flag?: boolean | undefined }",
    "export type Pair = { a: number } & { b: string };",
    "export const DEFAULT = 'acquis';",
    "export function score(line: Line, weight: number, strict?: boolean): number { return strict ? line.amount * weight : 0; }",
    "export function lines(all: Line[], frozen: readonly string[], boxed: Array<Line>, pending: Promise<Line>): Line[] { return all; }",
    "export function first<T>(items: T[]): T | undefined { return items[0]; }",
    "export function each(items: Line[], visit: (line: Line, index: number) => void): void { items.forEach(visit); }",
    "export function constants(n: -1, hex: 0x10, yes: true, key: keyof Line, text: `a${string}`): 'x' | 2 | false { return 'x'; }",
    "export const inferred = (n: number) => n + 1;",
    "export function noted(x): void {}",
    "",
  ].join("\n"),
);

const { model } = extract(
  { sources: ["corpus"], cwd: scratch, repository: undefined, tsconfig: undefined, allowJs: false, ignoreNodeModules: false },
  Progress.silent(),
  VERSION,
);

const LEVEL = "ts:src%2Flevel.ts";
const byId = new Map<string, Entity>(model.entities.map((entity) => [renderKey(entity.key), entity]));

/** A type expression, readably: `string`, `Line`, `Array<Line>`, `'acquis'`, `T?`, `?text`. */
function show(expr: TypeExpr | undefined): string {
  if (expr === undefined) return "(none)";
  switch (expr.k) {
    case "named": {
      const head = byId.get(renderKey(expr.type))?.name ?? `→${renderKey(expr.type)}`;
      return expr.args === undefined ? head : `${head}<${expr.args.map(show).join(", ")}>`;
    }
    case "primitive":
      return expr.name;
    case "array":
      return `${show(expr.of)}[]`;
    case "nullable":
      return `${show(expr.of)}?`;
    case "function":
      return `(${expr.params.map(show).join(", ")}) -> ${expr.returns === undefined ? "nothing" : show(expr.returns)}`;
    case "union":
      return expr.of.map(show).join(" | ");
    case "variable":
      return `var ${expr.name}`;
    case "literal":
      return expr.value.k === "string" ? `'${expr.value.v}'` : String(expr.value.v);
    case "unevaluated":
      return `?${expr.source}`;
  }
}

const typeOf = (id: string): string => {
  const entity = byId.get(id);
  expect(entity, id).toBeDefined();
  return show(entity?.typeExpr);
};
const param = (fn: string, name: string): string => {
  const owner = byId.get(`${LEVEL}/${fn}`);
  expect(owner, fn).toBeDefined();
  const key = (owner?.parameters ?? []).find((candidate) => byId.get(renderKey(candidate))?.name === name);
  expect(key, `${fn}(${name})`).toBeDefined();
  return typeOf(renderKey(key!));
};

describe("what a declaration writes, as a tree", () => {
  it("a keyword is a primitive in the language's own word", () => {
    expect(param("score", "weight")).toBe("number");
    expect(typeOf(`${LEVEL}/Line.label`)).toBe("string");
    expect(typeOf(`${LEVEL}/score`)).toBe("number");
  });

  it("a literal type is MM-11's literal; a union of them keeps its written order, on the alias too", () => {
    expect(typeOf(`${LEVEL}/Level`)).toBe("'acquis' | 'en_cours' | 'non_acquis'");
    expect(param("constants", "n")).toBe("-1");
    expect(param("constants", "hex")).toBe("16");
    expect(param("constants", "yes")).toBe("true");
    expect(typeOf(`${LEVEL}/constants`)).toBe("'x' | 2 | false");
  });

  it("a named type is the id its reference edge reaches, with its written arguments", () => {
    expect(typeOf(`${LEVEL}/Line.level`)).toBe("Level?");
    expect(param("lines", "boxed")).toBe("Array<Line>");
    expect(param("lines", "pending")).toBe("Promise<Line>");
    const boxed = byId.get(renderKey((byId.get(`${LEVEL}/lines`)?.parameters ?? [])[2]!))?.typeExpr;
    expect(boxed?.k === "named" && byId.get(renderKey(boxed.type))?.isStub).toBe(true);
  });

  it("T[] and readonly T[] are arrays; a type parameter is a variable", () => {
    expect(param("lines", "all")).toBe("Line[]");
    expect(param("lines", "frozen")).toBe("string[]");
    expect(typeOf(`${LEVEL}/lines`)).toBe("Line[]");
    expect(param("first", "items")).toBe("var T[]");
  });

  it("nullable is where the language writes it: `?:`, `| undefined`, `| null` — once", () => {
    expect(param("score", "strict")).toBe("boolean?");
    expect(typeOf(`${LEVEL}/Line.note`)).toBe("string?");
    expect(typeOf(`${LEVEL}/Line.due`)).toBe("Date?");
    expect(typeOf(`${LEVEL}/Line.flag`)).toBe("boolean?");
    expect(typeOf(`${LEVEL}/first`)).toBe("var T?");
  });

  it("a function type lists its parameters; one returning void returns nothing, a declaration's written void is the word", () => {
    expect(param("each", "visit")).toBe("(Line, number) -> nothing");
    expect(typeOf(`${LEVEL}/each`)).toBe("void");
  });

  it("what it does not structure is unevaluated, its text kept", () => {
    expect(typeOf(`${LEVEL}/Pair`)).toBe("?{ a: number } & { b: string }");
    expect(param("constants", "key")).toBe("?keyof Line");
    expect(param("constants", "text")).toBe("?`a${string}`");
  });

  it("never what the checker inferred: an unannotated parameter, variable or return carries none", () => {
    expect(param("noted", "x")).toBe("(none)");
    expect(typeOf(`${LEVEL}/DEFAULT`)).toBe("(none)");
    expect(typeOf(`${LEVEL}/inferred`)).toBe("(none)");
  });

  it("an invocable whose return is written but names no declaration is typed by its expression alone", () => {
    const fn = byId.get(`${LEVEL}/score`);
    expect(fn?.declaredType).toBeUndefined();
    expect(fn?.traits).toContain("TTypedEntity");
  });
});

describe("the wire", () => {
  it("writes contract 1.5.0, surrogates inside the tree, and decodes closed in core", () => {
    const text = encodeToString(model);
    expect(text.split("\n")[0]).toContain('"schemaVersion":"1.5.0"');
    expect(text).toContain('"typeExpr":{"k":"union","of":[{"k":"literal","value":{"k":"string","v":"acquis"}}');
    const decoded = decodeModel(text.split("\n"));
    expect(unknownReferences(decoded)).toEqual([]);
    const level = decoded.entities.find((entity) => entity.id === "ts:src%2Flevel.ts/Line.level") as { typeExpr?: unknown } | undefined;
    expect(level?.typeExpr).toEqual({ k: "nullable", of: { k: "named", type: "ts:src%2Flevel.ts/Level" } });
  });
});
