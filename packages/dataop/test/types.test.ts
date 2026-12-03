import type { Entity, TypeExpr } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import { field, javaStubs, lowered, method, pkg, type } from "./toy.js";

/**
 * §26.4, "Types": one test per row, each a field of struct `Holder` typed by
 * the row's type expression. The Java table is the data under test; the other
 * languages' tables are empty and say so in the header.
 */

const M = "java:com.acme.order";
const Holder = `${M}/Holder`;

function fieldTyped(spec: { typeExpr?: TypeExpr; declaredType?: string }, extra: readonly Entity[] = [], lang = "java"): string {
  const { text } = lowered({
    lang,
    entities: [
      pkg(M, "com.acme.order"),
      ...javaStubs(),
      type(Holder, "Holder", M),
      type(`${M}/Line`, "Line", M),
      pkg("java:com.acme.billing", "com.acme.billing"),
      type("java:com.acme.billing/Invoice", "Invoice", "java:com.acme.billing"),
      ...extra,
      field(`${Holder}.x`, "x", Holder, { receiver: true, ...spec }),
    ],
  });
  const match = /\n {8}x: ([^\n]*)\n/u.exec(text);
  if (match === null) throw new Error(`no field x in:\n${text}`);
  return match[1] as string;
}

const named = (target: string, args?: TypeExpr[]): TypeExpr =>
  args === undefined ? { k: "named", type: target } : { k: "named", type: target, args };

describe("types", () => {
  it("primitive, or named on a scalar of the table → string, number, boolean", () => {
    expect(fieldTyped({ typeExpr: { k: "primitive", name: "long" } })).toBe("number");
    expect(fieldTyped({ typeExpr: { k: "primitive", name: "boolean" } })).toBe("boolean");
    expect(fieldTyped({ typeExpr: named("java:java.lang/String") })).toBe("string");
    expect(fieldTyped({ typeExpr: named("java:java.lang/Integer") })).toBe("number");
    expect(fieldTyped({ typeExpr: named("java:java.lang/Boolean") })).toBe("boolean");
  });

  it("named on a sequence of the table with one argument, array → array<T>", () => {
    expect(fieldTyped({ typeExpr: named("java:java.util/List", [named(`${M}/Line`)]) })).toBe("array<Line>");
    expect(fieldTyped({ typeExpr: { k: "array", of: { k: "primitive", name: "int" } } })).toBe("array<number>");
  });

  it("named on an optional of the table, nullable → T?", () => {
    expect(fieldTyped({ typeExpr: named("java:java.util/Optional", [named("java:java.lang/String")]) })).toBe("string?");
    expect(fieldTyped({ typeExpr: { k: "nullable", of: named(`${M}/Line`) } })).toBe("Line?");
  });

  it("named with no argument → a struct reference, qualified across modules", () => {
    expect(fieldTyped({ typeExpr: named(`${M}/Line`) })).toBe("Line");
    expect(fieldTyped({ typeExpr: named("java:com.acme.billing/Invoice") })).toBe("com.acme.billing.Invoice");
    expect(fieldTyped({ typeExpr: named("java:java.util/Map") })).toBe("java.util.Map");
  });

  it("function → (T, U) -> R, void when nothing is returned", () => {
    expect(fieldTyped({ typeExpr: { k: "function", params: [named(`${M}/Line`), { k: "primitive", name: "int" }], returns: named("java:java.lang/String") } })).toBe(
      "(Line, number) -> string",
    );
    expect(fieldTyped({ typeExpr: { k: "function", params: [named(`${M}/Line`)] } })).toBe("(Line) -> void");
  });

  it('anything else → opaque "<the expression, rendered>", heads named by module and path, never by id', () => {
    expect(fieldTyped({ typeExpr: named("java:java.util/Map", [named("java:java.lang/String"), named(`${M}/Line`)]) })).toBe(
      'opaque "java.util.Map<java.lang.String, com.acme.order.Line>"',
    );
    expect(fieldTyped({ typeExpr: { k: "union", of: [named(`${M}/Line`), { k: "primitive", name: "int" }] } })).toBe('opaque "com.acme.order.Line | int"');
    expect(fieldTyped({ typeExpr: { k: "variable", name: "T" } })).toBe('opaque "T"');
    expect(fieldTyped({ typeExpr: { k: "unevaluated", source: "? extends Line" } })).toBe('opaque "? extends Line"');
  });

  it("literal (MM-11) → opaque with the value as the type writes it: a quoted string, a number, a boolean", () => {
    const literal = (value: Extract<TypeExpr, { k: "literal" }>["value"]): TypeExpr => ({ k: "literal", value });
    expect(fieldTyped({ typeExpr: literal({ k: "string", v: "acquis" }) })).toBe(`opaque "'acquis'"`);
    expect(
      fieldTyped({
        typeExpr: { k: "union", of: [literal({ k: "string", v: "en_cours" }), literal({ k: "number", v: "-2" }), literal({ k: "boolean", v: true })] },
      }),
    ).toBe(`opaque "'en_cours' | -2 | true"`);
    expect(fieldTyped({ typeExpr: { k: "nullable", of: literal({ k: "string", v: "a" }) } })).toBe(`opaque "'a'"?`);
  });

  it("no typeExpr, declaredType present → a struct reference to it (the erased head)", () => {
    expect(fieldTyped({ declaredType: "java:java.util/List" })).toBe("java.util.List");
    expect(fieldTyped({ declaredType: `${M}/Line` })).toBe("Line");
  });

  it("no typeExpr, declaredType a scalar of the table → the scalar (no argument is lost: a scalar has none)", () => {
    expect(fieldTyped({ declaredType: "java:java.lang/String" })).toBe("string");
  });

  it('neither → opaque "?"', () => {
    expect(fieldTyped({})).toBe('opaque "?"');
  });

  it("a language whose table is empty prints a primitive opaque, and its header says the table is empty", () => {
    const { text } = lowered({
      lang: "python",
      entities: [
        pkg("python:src/a.py", "src/a.py", { kind: "module" }),
        type("python:src/a.py/A", "A", "python:src/a.py"),
        field("python:src/a.py/A.n", "n", "python:src/a.py/A", { typeExpr: { k: "primitive", name: "int" } }),
      ],
    });
    expect(text).toContain('n: opaque "int"');
    expect(text).toContain("// types (python): the type table is empty");
  });

  describe("TypeScript's table (M28)", () => {
    const F = "ts:src%2Fa.ts";
    const LIB = "ts:%3Clib%3E";
    const A = `${F}/A`;
    const lib = (name: string): Entity => type(`${LIB}/${name}`, name, LIB, { stub: true, kind: "interface" });

    function ts(typeExpr: TypeExpr | undefined, returns?: TypeExpr): string {
      const { text } = lowered({
        lang: "ts",
        entities: [
          pkg(F, "src/a.ts", { kind: "module" }),
          pkg(LIB, "<lib>", { kind: "module", stub: true }),
          lib("Array"),
          lib("ReadonlyArray"),
          lib("Set"),
          lib("ReadonlySet"),
          lib("Promise"),
          type(A, "A", F, { file: "src/a.ts" }),
          field(`${A}.x`, "x", A, { receiver: true, file: "src/a.ts", ...(typeExpr === undefined ? {} : { typeExpr }) }),
          method(`${A}.run`, "run", A, { receiver: true, file: "src/a.ts", ...(returns === undefined ? {} : { typeExpr: returns }) }),
        ],
      });
      return text;
    }
    const x = (typeExpr: TypeExpr): string => {
      const match = /\n {8}x: ([^\n]*)\n/u.exec(ts(typeExpr));
      if (match === null) throw new Error("no field x");
      return match[1] as string;
    };

    it("string, number, boolean are scalars; bigint is a number; another word stays opaque", () => {
      expect(x({ k: "primitive", name: "string" })).toBe("string");
      expect(x({ k: "primitive", name: "number" })).toBe("number");
      expect(x({ k: "primitive", name: "boolean" })).toBe("boolean");
      expect(x({ k: "primitive", name: "bigint" })).toBe("number");
      expect(x({ k: "primitive", name: "unknown" })).toBe('opaque "unknown"');
    });

    it("Array, ReadonlyArray, Set, ReadonlySet of one argument are sequences; Promise is not", () => {
      for (const name of ["Array", "ReadonlyArray", "Set", "ReadonlySet"]) {
        expect(x(named(`${LIB}/${name}`, [named(A)])), name).toBe("array<A>");
      }
      expect(x(named(`${LIB}/Promise`, [named(A)]))).toBe('opaque "Promise<A>"');
    });

    it("a written void returns nothing; an unwritten return stays unknown", () => {
      expect(ts(undefined, { k: "primitive", name: "void" })).toMatch(/\n {6}operation run\(\)\n/u);
      expect(ts(undefined)).toContain('operation run(): opaque "?"');
      expect(ts(undefined, { k: "function", params: [], returns: { k: "primitive", name: "void" } })).toContain("operation run(): () -> void");
    });

    it("says in its header that the table is filled and the model writes typeExpr", () => {
      const text = ts({ k: "primitive", name: "string" });
      expect(text).toContain("// types (ts): scalars, sequences and optionals from the type table; types from typeExpr.");
    });
  });
});
