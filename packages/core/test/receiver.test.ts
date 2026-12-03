import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Edge, RECEIVERS, RECEIVER_EDGE_KINDS } from "../src/edges.js";
import { receiverViolations } from "../src/integrity.js";
import { decodeModel, encodeModel, encodeModelToString } from "../src/jsonl.js";
import { SCHEMA_VERSION, parseModel, type Model } from "../src/model.js";
import { EDGE_KINDS, TRAIT_NAMES, type EdgeKind } from "../src/names.js";
import { validateEntity } from "../src/profile.js";
import { PROFILES, javaProfile } from "../src/profiles/index.js";
import { MARKER_TRAITS, TRAITS } from "../src/traits.js";
import { EdgeRec, WIRE_TRAITS } from "../src/wire.js";

/**
 * MM-8 (docs/model-metamodel.md, PLAN §26.3): a member that needs an instance
 * says so (`TWithReceiver`), and an access says whether it went through the
 * accessor's own receiver (`receiver: "self" | "other"`).
 */

const pkg = "java:com.acme.order";
const order = "java:com.acme.order/Order";
const lines = "java:com.acme.order/Order.lines";
const merge = "java:com.acme.order/Order.merge(com.acme.order.Order)";
const stubPkg = "java:java.lang";
const system = "java:java.lang/System";

const ENTITIES = [
  { id: pkg, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "com.acme.order", definedIn: ["O.java"], isStub: false },
  {
    id: order,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name: "Order",
    isStub: false,
    parent: pkg,
    anchor: { file: "O.java", span: [1, 9] },
  },
  {
    id: lines,
    kind: "attribute",
    traits: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor", "TWithReceiver"],
    name: "lines",
    parent: order,
    anchor: { file: "O.java", span: [2, 2] },
  },
  {
    id: merge,
    kind: "method",
    traits: ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TTypedEntity", "TChildOf", "TSourceAnchor", "TWithReceiver"],
    name: "merge",
    signature: "merge(com.acme.order.Order)",
    parameters: [],
    localVariables: [],
    parent: order,
    anchor: { file: "O.java", span: [3, 8] },
  },
  { id: stubPkg, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "java.lang", definedIn: [], isStub: true },
  { id: system, kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: "System", isStub: true, parent: stubPkg },
];

function access(receiver: string | undefined, at = 4, to = lines, kind: EdgeKind = "access"): Edge {
  const edge: Record<string, unknown> = { edge: kind, from: merge, to, provenance: "declared", anchor: { file: "O.java", span: [at, at] } };
  if (kind === "access") Object.assign(edge, { isRead: true, isWrite: false });
  if (kind === "annotationUse") edge["arguments"] = [];
  if (receiver !== undefined) edge["receiver"] = receiver;
  return edge as unknown as Edge;
}

function model(edges: Edge[], schemaVersion = SCHEMA_VERSION): Model {
  return { schemaVersion, lang: "java", extractor: { name: "test", version: "0" }, root: "demo", entities: ENTITIES, edges } as unknown as Model;
}

const edgeLines = (m: Model): string[] => [...encodeModel(m)].filter((text) => text.startsWith('{"t":"x"'));

describe("the marker (MM-8)", () => {
  it("is one more name of the closed vocabulary, contributing no key", () => {
    expect(TRAIT_NAMES).toContain("TWithReceiver");
    expect(MARKER_TRAITS.has("TWithReceiver")).toBe(true);
    expect(Object.keys(TRAITS.TWithReceiver.shape)).toEqual([]);
    expect(Object.keys(WIRE_TRAITS.TWithReceiver.shape)).toEqual([]);
  });

  it("is licensed by the Java profile, optional, on attribute, method and constructor only", () => {
    for (const [kind, spec] of Object.entries(javaProfile.kinds)) {
      const licensed = ["attribute", "method", "constructor"].includes(kind);
      expect(spec.optional.includes("TWithReceiver"), kind).toBe(licensed);
      expect(spec.required, kind).not.toContain("TWithReceiver");
    }
  });

  it("keeps a member without it profile-valid, and refuses it on a lambda", () => {
    for (const entity of ENTITIES.slice(2, 4)) {
      expect(validateEntity(javaProfile, entity as never)).toEqual([]);
      const without = { ...entity, traits: entity.traits.filter((t) => t !== "TWithReceiver") };
      expect(validateEntity(javaProfile, without as never)).toEqual([]);
    }
    const lambda = {
      id: "java:com.acme.order/Order.merge(com.acme.order.Order)#O.java:5:9",
      kind: "lambda",
      traits: ["TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor", "TWithReceiver"],
      signature: "lambda",
      parameters: [],
      localVariables: [],
      parent: merge,
      anchor: { file: "O.java", span: [5, 5] },
    };
    expect(validateEntity(javaProfile, lambda as never).map((issue) => issue.code)).toContain("trait-not-allowed");
  });

  it("is licensed by no other profile, whose notes say its extractor does not emit MM-8 (nor MM-7, but TypeScript's since M28)", () => {
    for (const profile of Object.values(PROFILES)) {
      const notes = (profile.notes ?? []).join("\n");
      if (profile === javaProfile) {
        expect(notes).toMatch(/absence of `TWithReceiver` means "no receiver"/);
        continue;
      }
      for (const spec of Object.values(profile.kinds)) expect(spec.optional, profile.lang).not.toContain("TWithReceiver");
      if (profile.lang === "ts") expect(notes, profile.lang).toMatch(/emitted since M28.*MM-8 is not emitted/s);
      else expect(notes, profile.lang).toMatch(/MM-7 and MM-8 .*not emitted/);
    }
  });
});

describe("the attribute on an access (MM-8)", () => {
  it("is legal on access, and on no other kind", () => {
    expect([...RECEIVER_EDGE_KINDS]).toEqual(["access"]);
    for (const kind of EDGE_KINDS) {
      expect(Edge.safeParse(access("self", 4, lines, kind)).success, kind).toBe(kind === "access");
    }
  });

  it('is "self" or "other", nothing else', () => {
    expect([...RECEIVERS]).toEqual(["self", "other"]);
    expect(Edge.safeParse(access("this")).success).toBe(false);
    expect(Edge.safeParse(access("")).success).toBe(false);
  });

  it("is one optional field on every edge type, so a consumer reads `edge.receiver` unnarrowed", () => {
    const parsed: Edge = parseModel(model([access("other")])).edges[0]!;
    const receiver: "self" | "other" | undefined = parsed.receiver;
    expect(receiver).toBe("other");
    expect(parseModel(model([access(undefined)])).edges[0]!.receiver).toBeUndefined();
  });
});

describe("the wire", () => {
  it("writes `receiver` after the access flags, before sourceFile and anchor", () => {
    const [text] = edgeLines(model([access("self")]));
    expect(text).toBe('{"t":"x","k":0,"f":3,"o":2,"p":0,"isRead":true,"isWrite":false,"receiver":"self","anchor":[0,4,4]}');
    expect(EdgeRec.safeParse(JSON.parse(text!)).success).toBe(true);
    expect(EdgeRec.safeParse({ ...JSON.parse(text!), receiver: "this" }).success).toBe(false);
  });

  it("round-trips the receiver, and an edge without one decodes without the key", () => {
    const back = decodeModel(encodeModelToString(model([access("other"), access(undefined, 5)])).split("\n"));
    expect(back.edges.map((e) => e.receiver)).toEqual(["other", undefined]);
    expect(Object.hasOwn(back.edges[1]!, "receiver")).toBe(false);
  });

  // `this.lines = other.lines` writes one edge per receiver at one site: two facts.
  it("keeps a self and an other access at one site as two edges, absent first, then by code unit", () => {
    const edges = [access("self"), access(undefined), access("other")];
    const expected = edgeLines(model(edges));
    expect(expected.map((text) => (JSON.parse(text) as { receiver?: string }).receiver)).toEqual([undefined, "other", "self"]);
    for (const order_ of [[2, 1, 0], [1, 0, 2], [0, 2, 1]]) {
      expect(edgeLines(model(order_.map((i) => edges[i]!)))).toEqual(expected);
    }
  });

  it("sorts it after member: an edge's member decides before its receiver", () => {
    const named = (member: string, receiver: string): Edge => ({ ...access(receiver), member } as unknown as Edge);
    const order_ = edgeLines(model([named("b", "other"), named("a", "self")])).map((text) => JSON.parse(text) as { member: string });
    expect(order_.map((e) => e.member)).toEqual(["a", "b"]);
  });
});

describe("the integrity rule: receiver ⇒ access, to an entity that is not a stub", () => {
  it("accepts a receiver on an access to a corpus field", () => {
    expect(receiverViolations(model([access("self"), access("other", 5)]))).toEqual([]);
  });

  it("names an access to a stub, and a receiver on another kind read off the wire", () => {
    const toStub = { ...access("other", 5, system), member: "out" } as unknown as Edge;
    const wrongKind = { ...access(undefined, 6, order, "reference"), receiver: "self" } as unknown as Edge;
    expect(receiverViolations(model([access("self"), toStub, wrongKind])).map((v) => [v.path, v.reason])).toEqual([
      ["edges[1]", "target-stub"],
      ["edges[2]", "kind"],
    ]);
  });

  it("says nothing about an edge without one", () => {
    expect(receiverViolations(model([access(undefined, 5, system)]))).toEqual([]);
  });
});

describe("properties", () => {
  const isStub = new Set<string>([system, stubPkg]);
  const arbEdge = fc
    .record({
      kind: fc.constantFrom<EdgeKind>("access", "invocation", "reference"),
      to: fc.constantFrom(lines, order, system),
      at: fc.integer({ min: 4, max: 6 }),
      receiver: fc.option(fc.constantFrom(...RECEIVERS), { nil: undefined }),
    })
    .map(({ kind, to, at, receiver }) => {
      const edge = access(undefined, at, to, kind) as unknown as Record<string, unknown>;
      if (receiver !== undefined) edge["receiver"] = receiver;
      return edge as unknown as Edge;
    });

  it("violations are exactly the receivers on another kind or to a stub", () => {
    fc.assert(
      fc.property(fc.array(arbEdge, { maxLength: 12 }), (edges) => {
        const expected = edges.flatMap((edge, index) => {
          if (edge.receiver === undefined) return [];
          if (edge.edge !== "access") return [`edges[${index}]`];
          return isStub.has(edge.to) ? [`edges[${index}]`] : [];
        });
        expect(receiverViolations(model(edges)).map((v) => v.path)).toEqual(expected);
      }),
    );
  });

  it("encode is order-invariant and decode ∘ encode keeps every receiver", () => {
    const accesses = arbEdge.filter((edge) => edge.edge === "access");
    fc.assert(
      fc.property(
        fc.array(accesses, { maxLength: 12 }).chain((edges) => fc.tuple(fc.constant(edges), fc.shuffledSubarray(edges, { minLength: edges.length, maxLength: edges.length }))),
        ([edges, shuffled]) => {
          const text = encodeModelToString(model(edges));
          expect(encodeModelToString(model(shuffled))).toBe(text);
          const back = decodeModel(text.split("\n"));
          const count = (list: readonly Edge[]): string[] => list.map((e) => JSON.stringify([e.to, e.anchor.span[0], e.receiver ?? null])).sort();
          expect(count(back.edges)).toEqual(count(edges));
          expect(encodeModelToString(back)).toBe(text);
        },
      ),
    );
  });
});
