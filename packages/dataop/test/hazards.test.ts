import { getProfile } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import {
  DATAOP_KEYWORDS,
  RECEIVER_FALLBACK,
  isBareName,
  lower,
  print,
  printName,
  receiverKinds,
  type DataOpModel,
} from "../src/index.js";
import { lex, parse } from "./grammar.js";
import { agreementViolations, closureViolations, lexicalViolations } from "./properties.js";
import { edge, field, graphOf, lambda, lowered, method, param, pkg, type } from "./toy.js";

/**
 * §26.9: each hazard with the test that pins it (the scrambled-ids one runs on
 * every fixture, in fixtures.test.ts), and the properties shown to bite.
 */

const M = "java:com.acme.order";

describe("a quoted name printed bare, or a keyword", () => {
  it.each(DATAOP_KEYWORDS)("the keyword %s, as every kind of name, is quoted and the text parses", (word) => {
    const S = `${M}/${word}`;
    const op = `${S}.${word}(x)`;
    const { text } = lowered({
      entities: [
        pkg(M, word),
        type(S, word, M),
        field(`${S}.f`, word, S, { receiver: true }),
        field(`${S}.g`, `${word}G`, S, { value: { k: "boolean", v: true } }),
        method(op, word, S, { receiver: true, params: [`${op}#p`] }),
        param(`${op}#p`, word, op),
        method(`${S}.other()`, "other", S, { receiver: true }),
      ],
      edges: [edge("invocation", `${S}.other()`, op), edge("access", `${S}.other()`, `${S}.f`, { receiver: "self" })],
    });
    expect(lexicalViolations(text)).toEqual([]);
    expect(text).toContain(`module @"${word}" {`);
    expect(text).toContain(`struct @"${word}" {`);
    expect(text).toContain(`operation @"${word}"(@"${word}": `);
    expect(text).toContain(`reads { _.@"${word}" }`);
  });

  it("the grammar's keyword list is the EBNF's: every terminal word of two letters or more", () => {
    // Restated from data-operation.ebnf; a word the grammar gains must be quoted too.
    expect([...DATAOP_KEYWORDS].sort()).toEqual(
      [
        "and", "array", "boolean", "corresponds", "depends", "derives", "else", "ensures", "entry", "errors", "external",
        "false", "flow", "from", "global", "implements", "in", "is", "meta", "model", "module", "not", "null", "number",
        "observed", "of", "old", "on", "opaque", "operation", "or", "raise", "reads", "represents", "requires", "result",
        "return", "schema", "state", "strict", "string", "struct", "to", "true", "uses", "via", "void", "when", "write", "writes",
      ].sort(),
    );
  });

  it.each(["valid?", "@cents", "Größe", "_", "2fa", "a b", 'say "hi"', "back\\slash", "src/order.ts", "<=>"])(
    "a non-bare name %j is quoted and lexes back to itself",
    (name) => {
      expect(isBareName(name)).toBe(false);
      const tokens = lex(printName(name));
      expect(tokens).toEqual([{ kind: "quoted", text: name, line: 1 }]);
    },
  );

  it("the lexical property sees what it forbids", () => {
    const ok = 'model m observed {\n  module a {\n  }\n}\n';
    expect(lexicalViolations(ok)).toEqual([]);
    expect(lexicalViolations(ok.replace("module a", "module model"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("module a", "module Größe"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("  }\n}", "  }\n"))).not.toEqual([]);
    expect(lexicalViolations(ok.replace("module a {\n  }", 'module a {\n    struct S {\n      schema {\n      }\n      operation f()\n        writes { _.x }\n        reads { _.y }\n    }\n  }'))).not.toEqual([]);
    expect(() => parse(ok)).not.toThrow();
  });
});

describe("the fallback without TWithReceiver taken for a fact", () => {
  const python = {
    lang: "python",
    entities: [
      pkg("python:src/a.py", "src/a.py", { kind: "module" }),
      type("python:src/a.py/A", "A", "python:src/a.py"),
      field("python:src/a.py/A.n", "n", "python:src/a.py/A", { value: { k: "number", v: "1" } }),
      method("python:src/a.py/A.make", "make", "python:src/a.py/A"),
    ],
  };

  it("is stated in the header, pinned to the profile's licence", () => {
    // Python's profile licenses TWithReceiver on no kind: the header says so and the fallback holds.
    expect(receiverKinds("python")).toEqual([]);
    const { text } = lowered(python);
    expect(text).toContain(`// receivers (python, contract 1.2.0): the profile licenses TWithReceiver on no kind`);
    expect(text).toContain(`Fallback: ${RECEIVER_FALLBACK}.`);
    // ...so a field with a value is a schema field, and a method with no marker is attached.
    expect(text).toContain("        n: opaque");
    expect(text).toContain("      operation make(): opaque \"?\"\n");
  });

  it("is not taken where the profile licenses the marker and the contract is 1.2.0", () => {
    const licensed = getProfile("java")?.kinds;
    expect(receiverKinds("java")).toEqual(
      Object.entries(licensed ?? {})
        .filter(([, spec]) => spec.optional.includes("TWithReceiver") || spec.required.includes("TWithReceiver"))
        .map(([kind]) => kind)
        .sort(),
    );
    const { text } = lowered({
      entities: [pkg(M, "com.acme.order"), type(`${M}/A`, "A", M), field(`${M}/A.n`, "n", `${M}/A`), method(`${M}/A.make()`, "make", `${M}/A`)],
    });
    expect(text).toContain(`// receivers (java, contract 1.2.0): TWithReceiver is read as a fact on ${receiverKinds("java").join(", ")}`);
    expect(text).toContain("      global n: opaque \"?\" = opaque\n");
    expect(text).toContain("operation make(): opaque \"?\" on module");
  });

  it("is taken for a Java model stating a contract before 1.2.0, and the header says why", () => {
    const { text } = lowered({
      schemaVersion: "1.1.0",
      entities: [pkg(M, "com.acme.order"), type(`${M}/A`, "A", M), field(`${M}/A.n`, "n", `${M}/A`), method(`${M}/A.make()`, "make", `${M}/A`)],
    });
    expect(text).toContain("// receivers (java, contract 1.1.0): the model states a contract before 1.2.0");
    expect(text).toContain("        n: opaque \"?\"\n");
    expect(text).toContain("      operation make(): opaque \"?\"\n");
  });
});

describe("a flattened field anchored on the subtype", () => {
  it("keeps the // source: of its declaring type's file", () => {
    const Base = `${M}/Base`;
    const Sub = `${M}/Sub`;
    const { model, text } = lowered({
      entities: [
        pkg(M, "com.acme.order"),
        type(Base, "Base", M, { file: "Base.java" }),
        field(`${Base}.id`, "id", Base, { receiver: true, file: "Base.java", line: 3 }),
        type(Sub, "Sub", M, { file: "Sub.java" }),
      ],
      edges: [edge("inheritance", Sub, Base)],
    });
    const sub = model.modules[0]?.structs.find((struct) => struct.name === "Sub");
    expect(sub?.fields[0]?.anchor?.file).toBe("Base.java");
    expect(text).toMatch(/struct Sub \{\n {6}\/\/ source: Sub\.java:1-1\n[^]*id: opaque "\?"\n {10}\/\/ source: Base\.java:3-3\n/u);
  });
});

describe("a fold losing an edge: the agreement and closure properties bite", () => {
  const O = `${M}/Order`;
  const toy = {
    entities: [
      pkg(M, "com.acme.order"),
      pkg("java:java.util", "java.util", { stub: true }),
      type("java:java.util/List", "List", "java:java.util", { stub: true }),
      type(O, "Order", M),
      field(`${O}.lines`, "lines", O, { receiver: true }),
      method(`${O}.add()`, "add", O, { receiver: true }),
      method(`${O}.size()`, "size", O, { receiver: true }),
    ],
    edges: [
      edge("invocation", `${O}.add()`, `${O}.size()`),
      edge("invocation", `${O}.add()`, "java:java.util/List"),
      edge("access", `${O}.add()`, `${O}.lines`, { receiver: "self" }),
    ],
  };

  it("holds on the honest model", () => {
    const graph = graphOf(toy);
    const model = lower(graph);
    expect(agreementViolations(graph, model)).toEqual([]);
    expect(closureViolations(model)).toEqual([]);
  });

  it("finds an edge the ledger dropped, an item no edge backs, and a reference nothing declares", () => {
    const graph = graphOf(toy);
    const model = lower(graph);
    const dropped: DataOpModel = { ...model, ledger: model.ledger.slice(1) };
    expect(agreementViolations(graph, dropped)).not.toEqual([]);

    const struct = model.modules[0]?.structs[0];
    const add = struct?.operations.find((op) => op.name === "add");
    if (struct === undefined || add === undefined) throw new Error("no Order.add");
    const invented = { ...add, reads: [...add.reads, { k: "self" as const, field: "lines", target: `${O}.size()` }] };
    const withInvented: DataOpModel = {
      ...model,
      modules: [{ ...model.modules[0]!, structs: [{ ...struct, operations: struct.operations.map((op) => (op === add ? invented : op)) }] }],
    };
    expect(agreementViolations(graph, withInvented)).not.toEqual([]);

    expect(closureViolations({ ...model, externals: [] })).not.toEqual([]);
    expect(print({ ...model, externals: [] })).not.toContain("external");
  });
});

describe("a standalone nameless operation: the properties bite", () => {
  const MOD = "ts:src%2Fapp.ts";
  const toy = {
    lang: "typescript",
    entities: [
      pkg(MOD, "src/app.ts", { kind: "module" }),
      method(`${MOD}/createApp`, "createApp", MOD, { kind: "function", line: 2 }),
      lambda(`${MOD}/createApp#3:20`, `${MOD}/createApp`, { kind: "arrowFunction", line: 3 }),
      lambda(`${MOD}/createApp#4:20`, `${MOD}/createApp`, { kind: "arrowFunction", line: 4 }),
      method(`${MOD}/handle`, "handle", MOD, { kind: "function", line: 6 }),
    ],
    edges: [edge("invocation", `${MOD}/createApp#3:20`, `${MOD}/handle`)],
  };
  const options = { entries: [`${MOD}/createApp#3:20`, `${MOD}/createApp#4:20`] };

  it("holds on the honest model", () => {
    const graph = graphOf(toy);
    const model = lower(graph, options);
    expect(agreementViolations(graph, model)).toEqual([]);
    expect(closureViolations(model)).toEqual([]);
  });

  it("finds an edge charged past the entry it belongs to, and two nameless operations under one name", () => {
    const graph = graphOf(toy);
    const model = lower(graph, options);
    const module = model.modules[0]!;
    const handler = module.operations.find((op) => op.name === "createApp#3")!;
    const createApp = module.operations.find((op) => op.name === "createApp")!;
    // The fold of old: the handler's call charged to the function it is written in.
    const folded: DataOpModel = {
      ...model,
      ledger: model.ledger.map((entry) => (entry.operation === handler.entity ? { ...entry, operation: createApp.entity } : entry)),
      modules: [
        {
          ...module,
          operations: module.operations.map((op) =>
            op === createApp ? { ...op, dependsOn: handler.dependsOn, sources: [...op.sources, handler.entity] } : op === handler ? { ...op, dependsOn: [] } : op,
          ),
        },
      ],
    };
    expect(agreementViolations(graph, folded).some((line) => line.includes("past the nearest operation"))).toBe(true);
    const renamed: DataOpModel = {
      ...model,
      modules: [{ ...module, operations: module.operations.map((op) => (op.name === "createApp#4" ? { ...op, name: "createApp#3" } : op)) }],
    };
    expect(closureViolations(renamed).some((line) => line.includes("not unique"))).toBe(true);
  });
});
