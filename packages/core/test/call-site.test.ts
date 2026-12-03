import { describe, expect, it } from "vitest";

import { Edge } from "../src/edges.js";
import { siteViolations, unknownReferences } from "../src/integrity.js";
import { decodeModel, encodeModel, encodeModelToString, JsonlError, RecordReader } from "../src/jsonl.js";
import { Literal, literalReferences } from "../src/literal.js";
import { SCHEMA_VERSION, parseModel, type Model } from "../src/model.js";
import { EDGE_KINDS, type EdgeKind } from "../src/names.js";
import {
  ARGUMENT_EDGE_KINDS,
  CONTROL_CONSTRUCT_KINDS,
  ControlConstruct,
  SITE_TEXT_LIMIT,
  UNDER_EDGE_KINDS,
} from "../src/site.js";
import { EdgeRec } from "../src/wire.js";

/**
 * MM-9 (docs/model-metamodel.md): a call site and a throw site carry what they
 * WRITE — the arguments, in order, each a value the language fixes at the site,
 * a reference to a corpus invocable passed as a value, or the source text — and
 * the chain of control constructs the site is written under, outermost first.
 */

const mod = "ts:app.ts";
const register = "ts:app.ts/register";
const handler = "ts:app.ts/register#3:20";
const named = "ts:app.ts/onError";
const failure = "ts:app.ts/Failure";
const stubPkg = "ts:hono";
const hono = "ts:hono/Hono";

const fn = (id: string, name: string | undefined, line: number, kind = "function") => ({
  id,
  kind,
  traits: ["TInvocable", "TChildOf", "TSourceAnchor", "TWithInvocations", ...(name === undefined ? [] : ["TNamed"])],
  ...(name === undefined ? {} : { name }),
  signature: "()",
  parent: mod,
  anchor: { file: "app.ts", span: [line, line + 1] },
});

const ENTITIES = [
  { id: mod, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "app.ts", definedIn: ["app.ts"], isStub: false },
  fn(register, "register", 1),
  fn(handler, undefined, 3, "arrowFunction"),
  fn(named, "onError", 9),
  {
    id: failure,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name: "Failure",
    isStub: false,
    parent: mod,
    anchor: { file: "app.ts", span: [12, 14] },
  },
  { id: stubPkg, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "hono", definedIn: [], isStub: true },
  { id: hono, kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: "Hono", isStub: true, parent: stubPkg },
];

const anchor = (line: number) => ({ file: "app.ts", span: [line, line] as [number, number] });

const GET_ARGUMENTS = [
  { name: "0", value: { k: "string", v: "/admin/programs/:slug" } },
  { name: "1", value: { k: "invocable", id: handler } },
];

const UNDER_IF = [{ k: "if", branch: "then", anchor: anchor(2), source: "session === null" }];

function edge(kind: EdgeKind, extra: Record<string, unknown> = {}, line = 3, to = hono): Edge {
  const e: Record<string, unknown> = { edge: kind, from: register, to, provenance: "declared", anchor: anchor(line) };
  if (kind === "access") Object.assign(e, { isRead: true, isWrite: false });
  if (kind === "annotationUse") e["arguments"] = [];
  return { ...e, ...extra } as unknown as Edge;
}

function model(edges: Edge[], schemaVersion = SCHEMA_VERSION): Model {
  return { schemaVersion, lang: "ts", extractor: { name: "test", version: "0" }, root: ".", entities: ENTITIES, edges } as unknown as Model;
}

const edgeLines = (m: Model): string[] => [...encodeModel(m)].filter((text) => text.startsWith('{"t":"x"'));

describe("the two new values (MM-9, METAMODEL §1.6)", () => {
  it("a corpus invocable passed as a value is a reference to that entity, which counts for closure", () => {
    const value = { k: "invocable", id: handler };
    expect(Literal.parse(value)).toEqual(value);
    expect(literalReferences(value as Literal, "x")).toEqual([{ path: "x.id", id: handler }]);
    expect(Literal.safeParse({ k: "invocable" }).success).toBe(false);
  });

  it("a written object literal keeps its entries in written order, each a value", () => {
    const value = {
      k: "object",
      entries: [
        { name: "name", value: { k: "string", v: "complete_session" } },
        { name: "handle", value: { k: "invocable", id: handler } },
        { name: "input", value: { k: "unevaluated", source: "z.object({ id: Ulid })" } },
      ],
    };
    expect(Literal.parse(value)).toEqual(value);
    expect(literalReferences(value as Literal, "v")).toEqual([{ path: "v.entries[1].value.id", id: handler }]);
  });
});

describe("the control construct a site is written under", () => {
  it("is a closed vocabulary", () => {
    expect([...CONTROL_CONSTRUCT_KINDS].sort()).toEqual(
      ["and", "catch", "conditional", "doWhile", "finally", "for", "forIn", "forOf", "if", "nullish", "or", "switch", "try", "while"].sort(),
    );
    expect(ControlConstruct.safeParse({ k: "unless", anchor: anchor(1), source: "x" }).success).toBe(false);
  });

  it("states the branch of an `if` and of a conditional expression, and refuses one elsewhere", () => {
    expect(ControlConstruct.safeParse({ k: "if", branch: "else", anchor: anchor(1), source: "x" }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "conditional", branch: "then", anchor: anchor(1), source: "x" }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "if", anchor: anchor(1), source: "x" }).success).toBe(false);
    expect(ControlConstruct.safeParse({ k: "while", branch: "then", anchor: anchor(1), source: "x" }).success).toBe(false);
  });

  it("a switch clause names its case as written, absent for `default`; a try names no test", () => {
    expect(ControlConstruct.safeParse({ k: "switch", anchor: anchor(4), source: "action.type", case: "'complete'" }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "switch", anchor: anchor(4), source: "action.type" }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "try", anchor: anchor(4) }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "catch", anchor: anchor(4) }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "for", anchor: anchor(4) }).success).toBe(true);
    expect(ControlConstruct.safeParse({ k: "if", branch: "then", anchor: anchor(4) }).success).toBe(false);
  });

  it(`bounds its text to ${SITE_TEXT_LIMIT} code units`, () => {
    const at = (source: string) => ControlConstruct.safeParse({ k: "while", anchor: anchor(1), source }).success;
    expect(at("x".repeat(SITE_TEXT_LIMIT))).toBe(true);
    expect(at("x".repeat(SITE_TEXT_LIMIT + 1))).toBe(false);
    expect(at("")).toBe(false);
  });
});

describe("where the keys are legal", () => {
  it("`under` on invocation and throws, refused elsewhere by the parser", () => {
    expect([...UNDER_EDGE_KINDS].sort()).toEqual(["invocation", "throws"]);
    for (const kind of EDGE_KINDS) {
      const withUnder = Edge.safeParse({ ...edge(kind), under: UNDER_IF }).success;
      expect(withUnder, `${kind} under`).toBe((UNDER_EDGE_KINDS as readonly string[]).includes(kind));
    }
  });

  it("`arguments` on annotationUse, invocation and throws: kept there, stripped elsewhere by the parser", () => {
    expect([...ARGUMENT_EDGE_KINDS].sort()).toEqual(["annotationUse", "invocation", "throws"]);
    for (const kind of EDGE_KINDS) {
      const parsed = Edge.parse({ ...edge(kind), arguments: GET_ARGUMENTS }) as { arguments?: unknown };
      expect(parsed.arguments !== undefined, kind).toBe((ARGUMENT_EDGE_KINDS as readonly string[]).includes(kind));
    }
  });

  it("reports either key read off the wire on a kind that may not carry it", () => {
    const m = parseModel(model([edge("access", {}, 4, failure)]));
    const lines = encodeModelToString(m).split("\n");
    const at = lines.findIndex((line) => line.startsWith('{"t":"x"'));
    lines[at] = lines[at]!.replace('"isRead"', '"arguments":[{"name":"0","value":{"k":"null"}}],"under":[{"k":"try","anchor":[0,1,1]}],"isRead"');
    const decoded = decodeModel(lines);
    expect(siteViolations(decoded).map((v) => [v.path, v.reason])).toEqual([
      ["edges[0].under", "under-kind"],
      ["edges[0].arguments", "arguments-kind"],
    ]);
  });

  it("an empty `under` is refused: a site under nothing carries no key", () => {
    expect(Edge.safeParse(edge("invocation", { under: [] })).success).toBe(false);
  });

  it("keeps annotationUse's `arguments` required and invocation's optional", () => {
    const { arguments: _gone, ...bare } = edge("annotationUse") as unknown as Record<string, unknown>;
    expect(Edge.safeParse(bare).success).toBe(false);
    expect(Edge.safeParse(edge("invocation")).success).toBe(true);
  });
});

describe("the wire (contract 1.3.0)", () => {
  // The keys arrived in 1.3.0; a later, additive step keeps them (1.4.0: MM-10).
  it("is 1.3.0 or later", () => {
    const [major, minor] = SCHEMA_VERSION.split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(3);
  });

  it("decode → encode is the identity on both keys, the invocable a surrogate", () => {
    const m = parseModel(model([
      edge("invocation", { member: "get", arguments: GET_ARGUMENTS, under: UNDER_IF }),
      edge("throws", { arguments: [{ name: "0", value: { k: "string", v: "SESSION_NOT_FOUND" } }], under: UNDER_IF }, 5, failure),
    ]));
    const text = encodeModelToString(m);
    expect(encodeModelToString(decodeModel(text.split("\n")))).toBe(text);
    // Canonical order puts the throw first: same `f`, and `Failure` sorts before `Hono`.
    expect(decodeModel(text.split("\n")).edges).toEqual([m.edges[1], m.edges[0]]);
    const lines = edgeLines(m);
    expect(lines[1]).toBe(
      '{"t":"x","k":0,"f":3,"o":6,"p":0,"member":"get",' +
        '"arguments":[{"name":"0","value":{"k":"string","v":"/admin/programs/:slug"}},{"name":"1","value":{"k":"invocable","id":4}}],' +
        '"under":[{"k":"if","branch":"then","anchor":[0,2,2],"source":"session === null"}],"anchor":[0,3,3]}',
    );
  });

  it("writes an empty argument list on a throws edge (`throw new E()`), and none when the key is absent (`throw err`)", () => {
    const m = parseModel(model([edge("throws", { arguments: [] }, 5, failure), edge("throws", {}, 6, failure)]));
    const lines = edgeLines(m);
    expect(lines[0]).toContain('"arguments":[]');
    expect(lines[1]).not.toContain("arguments");
    const back = decodeModel(encodeModelToString(m).split("\n")).edges;
    expect(back[0]).toHaveProperty("arguments", []);
    expect(back[1]).not.toHaveProperty("arguments");
  });

  it("still omits an empty annotationUse list, which the kind vouches for", () => {
    const m = parseModel(model([edge("annotationUse", {}, 1, failure)]));
    expect(edgeLines(m)[0]).not.toContain("arguments");
  });

  it("orders edges that tie on everything else by arguments, then by under — absent first", () => {
    const one = [{ name: "0", value: { k: "string", v: "a" } }];
    const two = [{ name: "0", value: { k: "string", v: "b" } }];
    const m = parseModel(model([
      edge("invocation", { arguments: two }),
      edge("invocation", { arguments: one, under: UNDER_IF }),
      edge("invocation", { arguments: one }),
      edge("invocation"),
    ]));
    const decoded = decodeModel(encodeModelToString(m).split("\n")).edges;
    expect(decoded.map((e) => [JSON.stringify((e as { arguments?: unknown }).arguments ?? null), e.under === undefined])).toEqual([
      ["null", true],
      [JSON.stringify(one), true],
      [JSON.stringify(one), false],
      [JSON.stringify(two), true],
    ]);
  });

  it("makes a dangling invocable unwritable, and an unknown surrogate unreadable", () => {
    const dangling = model([edge("invocation", { arguments: [{ name: "0", value: { k: "invocable", id: "ts:app.ts/nowhere" } }] })]);
    expect(unknownReferences(parseModel(dangling)).map((r) => r.path)).toEqual(["edges[0].arguments[0].value.id"]);
    expect(() => encodeModelToString(parseModel(dangling))).toThrow(/nowhere/);
    const good = encodeModelToString(parseModel(model([edge("invocation", { arguments: GET_ARGUMENTS })]))).split("\n");
    const bad = good.map((line) => line.replace('"id":4', '"id":99'));
    expect(() => decodeModel(bad)).toThrow(JsonlError);
  });

  it("refuses an anchor of `under` that names no file of the table", () => {
    const good = encodeModelToString(parseModel(model([edge("invocation", { under: UNDER_IF })]))).split("\n");
    const bad = good.map((line) => line.replace('"anchor":[0,2,2]', '"anchor":[7,2,2]'));
    const reader = new RecordReader();
    expect(() => {
      for (const line of bad) reader.accept(line);
      reader.finish();
    }).toThrow(JsonlError);
  });

  it("publishes both keys on the edge record schema", () => {
    expect(Object.keys(EdgeRec.shape)).toEqual(expect.arrayContaining(["arguments", "under"]));
  });

  it("decodes a 1.2.0 file unchanged", () => {
    const old = encodeModelToString(parseModel(model([edge("invocation", { member: "get" })], "1.2.0")));
    expect(encodeModelToString(decodeModel(old.split("\n")))).toBe(old);
  });
});

describe("siteViolations: an invocable value names an invocable", () => {
  it("passes a reference to a function or a nameless invocable", () => {
    const m = parseModel(model([
      edge("invocation", { arguments: [...GET_ARGUMENTS, { name: "2", value: { k: "invocable", id: named } }] }),
    ]));
    expect(siteViolations(m)).toEqual([]);
  });

  it("reports one naming a type or a stub — not an invocable — wherever it sits in the value", () => {
    const m = parseModel(model([
      edge("invocation", { arguments: [{ name: "0", value: { k: "invocable", id: failure } }] }),
      edge("throws", { arguments: [{ name: "0", value: { k: "object", entries: [{ name: "x", value: { k: "invocable", id: hono } }] } }] }, 5, failure),
    ]));
    expect(siteViolations(m).map((v) => [v.path, v.reason, v.id])).toEqual([
      ["edges[0].arguments[0].value.id", "not-invocable", failure],
      ["edges[1].arguments[0].value.entries[0].value.id", "not-invocable", hono],
    ]);
  });
});
