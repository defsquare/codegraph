import { describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import { DOMAIN_KEYWORDS, isBareName, printName } from "../src/index.js";
import { lex } from "../src/grammar.js";
import { closureViolations, lexicalViolations } from "../src/properties.js";
import { field, lowered, method, moduleReading, named, operationReading, pkg, type, typeReading } from "./toy.js";

/**
 * PLAN.md §31.11, property 1: every name printed is one the grammar can read,
 * quoted or bare, and every keyword of `domain.ebnf` is tried as every kind of
 * name the lowering prints (§26.6, §26.9).
 */

describe("every keyword of domain.ebnf, as every kind of name", () => {
  it.each(DOMAIN_KEYWORDS)("%s is quoted wherever it is a name, and the text parses", (word) => {
    const M = `java:${word}`;
    const T = `${M}/${word}`;
    const K = `${M}/${word}Kind`;
    const { text } = lowered(
      {
        entities: [
          pkg(M, word),
          type(T, word, M),
          field(`${T}.f`, word, T, { typeExpr: named(K) }),
          type(K, `${word}Kind`, M, { kind: "enum" }),
          field(`${K}.c`, word, K, { typeExpr: named(K), receiver: false }),
        ],
      },
      { [T]: typeReading("entity", { identity: null }) },
    );
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(text).toContain(`module @"${word}" {`);
    expect(text).toContain(`entity @"${word}" :: `);
    expect(text).toContain(`@"${word}" : `);
    expect(text).toMatch(new RegExp(`\\n\\s+@"${word}"\\n\\s+// source: T\\.java:1-1 declared\\n`, "u"));
  });

  it.each(DOMAIN_KEYWORDS)("%s as an entry point's code name: the command named after it is quoted, and the text parses", (word) => {
    // An entry whose reading names no command takes its operation's own name (M31j): a name like any other.
    const M = "ts:src%2Fweb.ts";
    const OP = `${M}/${word}`;
    const { model, text } = lowered(
      { lang: "ts", schemaVersion: "1.5.0", entities: [pkg(M, "src/web.ts", { kind: "module" }), method(OP, word, M, { kind: "function", receiver: false, file: "src/web.ts" })] },
      { [M]: moduleReading({ serviceKind: "applicationService" }), [OP]: operationReading({ name: "Handle it", safe: false }) },
      { boundaries: parseBoundaries({ kind: "codegraph.boundaries/1", lang: "ts", inbound: { operations: { [word]: "inbound command" } } }) },
    );
    expect(model.summary.implied.afterOperation.commands).toBe(1);
    expect(text).toContain(`command ${printName(word, "type")} {`);
    expect(text).toContain(`"Handle it" on ${printName(word, "type")}`);
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });

  it("the keyword list is the EBNF's terminal words, less the letters of its character classes and its compact units, plus the additions' words", () => {
    // Restated from domain.ebnf on 2026-12-04; a word the grammar gains must be quoted too.
    for (const word of ["entity", "aggregate", "read-only", "sourced-from", "n", "N", "OHS", "SharedKernel", "list", "opaque", "observed"]) {
      expect(DOMAIN_KEYWORDS).toContain(word);
    }
    for (const word of ["ms", "s", "h", "d", "w", "y", "a", "Z"]) expect(DOMAIN_KEYWORDS).not.toContain(word);
    // 183 words of the grammar, and the additions' three.
    expect(new Set(DOMAIN_KEYWORDS).size).toBe(186);
  });
});

describe("a name the grammar cannot read bare", () => {
  it.each([
    ["Basket.Line", "type"],
    ["MAX_LINES", "identifier"],
    ["_x", "identifier"],
    ["order", "type"],
    ["Größe", "identifier"],
    ["2fa", "identifier"],
    ["back\\slash", "identifier"],
  ] as const)("%j in a %s position is quoted and lexes back to itself", (name, position) => {
    expect(isBareName(name, position)).toBe(false);
    expect(lex(printName(name, position))).toEqual([{ kind: "quoted", text: name, line: 1 }]);
  });

  it("writes no escape, as domain.ebnf's quotedName has none: a backslash as it is, `\"` as `'`, a line break as a space", () => {
    expect(printName("back\\slash", "identifier")).toBe('@"back\\slash"');
    expect(printName('say "hi"', "type")).toBe(`@"say 'hi'"`);
    expect(printName("two\nlines\tand a tab", "type")).toBe('@"two lines and a tab"');
    expect(lex(printName('say "hi"', "type"))).toEqual([{ kind: "quoted", text: "say 'hi'", line: 1 }]);
  });

  it("a camelCase name is bare as an identifier and quoted as a type name", () => {
    expect(printName("order", "identifier")).toBe("order");
    expect(printName("order", "type")).toBe('@"order"');
    expect(printName("Order", "type")).toBe("Order");
  });
});

describe("the lexical property sees what it forbids", () => {
  const ok = 'context A observed {\n  module B {\n    value C {\n      fields {\n        x : string\n      }\n    }\n  }\n}\n';
  it("accepts the honest text and refuses each fault", () => {
    expect(lexicalViolations(ok)).toEqual([]);
    expect(lexicalViolations(ok.replace("module B", "module entity"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("module B", "module b"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("x : string", "x_y : string"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("    }\n  }\n}", "    }\n  }\n"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("x : string", "x : Größe"))).not.toEqual([]);
  });

  it("closure refuses a type the text does not declare", () => {
    expect(closureViolations(ok)).toEqual([]);
    expect(closureViolations(ok.replace("x : string", "x : Money"))).toEqual(["type Money is declared nowhere in the text"]);
  });
});


describe("two names one quoted spelling prints the same are told apart", () => {
  // `A"B` and `A'B` both print `@"A'B"`: the printer qualifies them by their modules, as two elements of one name.
  const toy = {
    entities: [
      pkg("java:p", "p"),
      pkg("java:q", "q"),
      type('java:p/A"B', 'A"B', "java:p"),
      type("java:q/A'B", "A'B", "java:q"),
    ],
  };
  const { model, text } = lowered(toy, { 'java:p/A"B': typeReading("valueType"), "java:q/A'B": typeReading("valueType") });

  it("qualifies both by their module, so no two elements print one name", () => {
    expect(model.contexts.flatMap((context) => context.modules.flatMap((module) => module.elements.map((element) => element.name))).sort()).toEqual(["p.A\"B", "q.A'B"]);
    expect(text).toContain(`value @"p.A'B"`);
    expect(text).toContain(`value @"q.A'B"`);
    expect(model.summary.qualifiedNames).toBe(2);
    expect(closureViolations(text)).toEqual([]);
    expect(lexicalViolations(text)).toEqual([]);
  });
});
