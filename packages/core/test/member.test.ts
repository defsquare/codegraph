import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Edge, MEMBER_EDGE_KINDS } from "../src/edges.js";
import { memberViolations } from "../src/integrity.js";
import { decodeModel, encodeModel, encodeModelToString } from "../src/jsonl.js";
import { SCHEMA_VERSION, parseModel, type Model } from "../src/model.js";
import { EDGE_KINDS, type EdgeKind } from "../src/names.js";
import { EdgeRec } from "../src/wire.js";

/**
 * MM-6 (docs/model-metamodel.md): an edge to a stub may name the member it
 * reaches, as written at the site. A string, never an id: no entity is made.
 */

const pkg = "java:com.acme.order";
const service = "java:com.acme.order/OrderService";
const place = "java:com.acme.order/OrderService.place#()";
const stubPkg = "java:org.store";
const repo = "java:org.store/Repo";

const ENTITIES = [
  {
    id: pkg,
    kind: "package",
    traits: ["TNamed", "TModule", "TWithChildren"],
    name: "com.acme.order",
    definedIn: ["A.java"],
    isStub: false,
  },
  {
    id: service,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name: "OrderService",
    isStub: false,
    parent: pkg,
    anchor: { file: "A.java", span: [1, 9] },
  },
  {
    id: place,
    kind: "method",
    traits: ["TNamed", "TInvocable", "TWithInvocations", "TChildOf", "TSourceAnchor"],
    name: "place",
    signature: "place()",
    parent: service,
    anchor: { file: "A.java", span: [2, 8] },
  },
  { id: stubPkg, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "org.store", definedIn: [], isStub: true },
  { id: repo, kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: "Repo", isStub: true, parent: stubPkg },
];

function call(member: string | undefined, line = 3, to = repo, kind: EdgeKind = "invocation"): Edge {
  const edge: Record<string, unknown> = { edge: kind, from: place, to, provenance: "declared", anchor: { file: "A.java", span: [line, line] } };
  if (kind === "access") Object.assign(edge, { isRead: true, isWrite: false });
  if (kind === "annotationUse") edge["arguments"] = [];
  if (member !== undefined) edge["member"] = member;
  return edge as unknown as Edge;
}

function model(edges: Edge[], schemaVersion = SCHEMA_VERSION): Model {
  return { schemaVersion, lang: "java", extractor: { name: "test", version: "0" }, root: "demo", entities: ENTITIES, edges } as unknown as Model;
}

const edgeLines = (m: Model): string[] => [...encodeModel(m)].filter((line) => line.startsWith('{"t":"x"'));

describe("the attribute (MM-6)", () => {
  it("is legal on invocation, access and reference, and on no other kind", () => {
    expect([...MEMBER_EDGE_KINDS]).toEqual(["invocation", "access", "reference"]);
    for (const kind of EDGE_KINDS) {
      const parsed = Edge.safeParse(call("save", 3, repo, kind));
      expect(parsed.success, kind).toBe((MEMBER_EDGE_KINDS as readonly string[]).includes(kind));
    }
  });

  it("is a non-empty string", () => {
    expect(Edge.safeParse(call("")).success).toBe(false);
    expect(Edge.safeParse({ ...call(undefined), member: 3 }).success).toBe(false);
  });

  it("is one optional field on every edge type, so a consumer reads `edge.member` unnarrowed", () => {
    const parsed: Edge = parseModel(model([call("insert/2")])).edges[0]!;
    const member: string | undefined = parsed.member;
    expect(member).toBe("insert/2");
    expect(parseModel(model([call(undefined)])).edges[0]!.member).toBeUndefined();
  });
});

describe("the wire", () => {
  it("writes `member` right after the record's own fields, before every optional key", () => {
    const [line] = edgeLines(model([call("save", 3, repo, "access")]));
    expect(line).toBe('{"t":"x","k":0,"f":2,"o":4,"p":0,"member":"save","isRead":true,"isWrite":false,"anchor":[0,3,3]}');
    expect(EdgeRec.safeParse(JSON.parse(line!)).success).toBe(true);
  });

  it("round-trips the member, and an edge without one decodes without the key", () => {
    const back = decodeModel(encodeModelToString(model([call("save"), call(undefined, 4)])).split("\n"));
    expect(back.edges.map((e) => e.member)).toEqual(["save", undefined]);
    expect(Object.hasOwn(back.edges[1]!, "member")).toBe(false);
  });

  it("keeps two calls on one line to two members of one stub as two edges, in one order", () => {
    const edges = [call("save"), call(undefined), call("findById")];
    const expected = edgeLines(model(edges));
    expect(expected.map((line) => (JSON.parse(line) as { member?: string }).member)).toEqual([undefined, "findById", "save"]);
    for (const order of [[2, 1, 0], [1, 0, 2], [0, 2, 1]]) {
      expect(edgeLines(model(order.map((i) => edges[i]!)))).toEqual(expected);
    }
  });

  it("refuses a member that is not a non-empty string", () => {
    const text = encodeModelToString(model([call(undefined)])).replace('"p":0,', '"p":0,"member":"",');
    expect(() => decodeModel(text.split("\n"))).toThrow(/edge record/);
  });
});

describe("the schema version (1.0.0 → 1.1.0, additive)", () => {
  // The member arrived in 1.1.0; later, additive steps keep it (1.2.0: MM-7, MM-8; 1.3.0: MM-9; 1.4.0: MM-10).
  it("is 1.1.0 or later", () => {
    const [major, minor] = SCHEMA_VERSION.split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(1);
  });

  it("still decodes a 1.0.0 file, and keeps the version it states", () => {
    const old = model([call(undefined)], "1.0.0");
    const back = decodeModel(encodeModelToString(old).split("\n"));
    expect(back.schemaVersion).toBe("1.0.0");
    expect(back.edges).toEqual(old.edges);
  });

  // The fixtures are 1.0.0 files written before MM-6: re-encoding each is the
  // identity, so an edge with no member costs not one byte.
  const fixtures = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
  for (const lang of readdirSync(fixtures).sort()) {
    const path = `${fixtures}${lang}/expected/model.jsonl`;
    if (!existsSync(path)) continue;
    it(`re-encodes fixtures/${lang} byte for byte`, () => {
      const text = readFileSync(path, "utf8");
      expect(encodeModelToString(decodeModel(text.split("\n")))).toBe(text);
    });
  }
});

describe("the integrity rule: member ⇒ invocation, access or reference, to a stub", () => {
  it("accepts a member on each legal kind to a stub", () => {
    const legal = model([call("save"), call("count", 4, repo, "access"), call("Page", 5, repo, "reference")]);
    expect(memberViolations(legal)).toEqual([]);
  });

  it("names an edge to a corpus entity and an edge of another kind", () => {
    const bad = model([call("place", 3, service), call("save", 4, repo, "throws")]);
    expect(memberViolations(bad).map((v) => [v.path, v.reason])).toEqual([
      ["edges[0]", "target-not-stub"],
      ["edges[1]", "kind"],
    ]);
  });

  it("says nothing about an edge without a member", () => {
    expect(memberViolations(model([call(undefined, 3, service), call(undefined, 4, repo, "throws")]))).toEqual([]);
  });
});

describe("properties", () => {
  const targets = [service, repo, stubPkg] as const;
  const isStub = new Set<string>([repo, stubPkg]);
  const arbEdge = fc
    .record({
      kind: fc.constantFrom<EdgeKind>("invocation", "access", "reference", "throws", "import", "annotationUse"),
      to: fc.constantFrom(...targets),
      line: fc.integer({ min: 2, max: 4 }),
      member: fc.option(fc.constantFrom("save", "findById", "insert/2", "délai", "a\"b"), { nil: undefined }),
    })
    .map(({ kind, to, line, member }) => call(member, line, to, kind));

  it("violations are exactly the member edges of an illegal kind or to a non-stub", () => {
    fc.assert(
      fc.property(fc.array(arbEdge, { maxLength: 12 }), (edges) => {
        const expected = edges.flatMap((edge, index) => {
          const member = edge.member;
          if (member === undefined) return [];
          if (!(MEMBER_EDGE_KINDS as readonly string[]).includes(edge.edge)) return [`edges[${index}]`];
          return isStub.has(edge.to) ? [] : [`edges[${index}]`];
        });
        expect(memberViolations(model(edges)).map((v) => v.path)).toEqual(expected);
      }),
    );
  });

  it("encode is order-invariant and decode ∘ encode keeps every member", () => {
    fc.assert(
      fc.property(fc.array(arbEdge, { maxLength: 12 }).chain((edges) => fc.tuple(fc.constant(edges), fc.shuffledSubarray(edges, { minLength: edges.length, maxLength: edges.length }))), ([edges, shuffled]) => {
        const text = encodeModelToString(model(edges));
        expect(encodeModelToString(model(shuffled))).toBe(text);
        const back = decodeModel(text.split("\n"));
        const count = (list: readonly Edge[]): string[] => list.map((e) => JSON.stringify([e.edge, e.to, e.anchor.span[0], e.member ?? null])).sort();
        expect(count(back.edges)).toEqual(count(edges));
        expect(encodeModelToString(back)).toBe(text);
      }),
    );
  });
});
