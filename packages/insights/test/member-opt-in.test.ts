import { describe, expect, it } from "vitest";
import { buildDomainFacts, identityView } from "@codegraph/analyzer";
import type { Edge, Entity } from "@codegraph/core";
import { contextPackFor, type ContextEnv } from "../src/context.js";
import {
  WALK_DEFINITION_KIND,
  WalkDefinitionError,
  compileDefinition,
  definitionDigest,
  definitionToJson,
  parseExplainFile,
  parseWalkDefinition,
} from "../src/definition.js";
import { buildWalk } from "../src/order.js";
import { renderPrompts } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { unitHashes } from "../src/plan.js";
import { createSourceReader, mapReader } from "../src/source.js";
import { collectUnits } from "../src/units.js";
import { edge, graphOf, method, pkg, stubType, toySpeller, type } from "./fixture.js";

/**
 * A WALK MAY SHOW MEMBERS (M24d, second half). `context.members: true` keeps
 * the MM-6 member on every fact — a set producer's split facts unfolded — and
 * the prompt's call and field-access lines name the stub once and its member.
 * A definition without the key (and explain, always) sees what it saw.
 */

const K = { kind: WALK_DEFINITION_KIND } as const;
const P = "java:p";
const T = "java:p/T";
const F = `${T}.f()`;
const UTIL = "java:java.util";
const LIST = "java:java.util/List";
const SYSTEM = "java:java.lang/System";
const LANG = "java:java.lang";
const SOURCE = ["class T {", "  Object f(List v) {", "    return v.isEmpty() ? null : v.get(0);", "  }", "}"].join("\n");
const SITE = { file: "T.java", span: [3, 3] as [number, number] };

const ENTITIES: Entity[] = [
  pkg(P),
  pkg(UTIL, true),
  pkg(LANG, true),
  type(T, P, { anchor: { file: "T.java", span: [1, 5] } }),
  method(F, T, { anchor: { file: "T.java", span: [2, 4] } }),
  stubType(LIST, UTIL),
  stubType(SYSTEM, LANG),
];

const call = (member?: string): Edge => edge("invocation", F, LIST, "declared", { anchor: SITE, ...(member === undefined ? {} : { member }) });
const read = (member?: string, flags = { isRead: true, isWrite: false }): Edge =>
  edge("access", F, SYSTEM, "declared", { anchor: SITE, ...flags, ...(member === undefined ? {} : { member }) });

const MEMBERS = { ...K, name: "outbound", levels: ["operation"], context: { members: true } };
const PLAIN = { ...K, name: "outbound", levels: ["operation"] };

/** What a walk of `json` sees of the unit `f`: its prompt, its facts digest and its fingerprint. */
function seen(edges: readonly Edge[], json: unknown, lang = "java") {
  const graph = graphOf(ENTITIES, edges, lang);
  const compiled = compileDefinition(parseWalkDefinition(json));
  const facts = buildDomainFacts(graph);
  const units = collectUnits(graph, facts, { members: compiled.context.members === true });
  const walk = buildWalk(units, graph);
  const spec = compiled.spec({ graph, view: identityView, units, walk });
  const env: ContextEnv = {
    graph,
    facts,
    units,
    reader: createSourceReader(mapReader(new Map([["T.java", SOURCE]]))),
    records: memoryBook([], spec),
    unitOf: walk.unitOf,
    depth: 1,
    maxLines: 200,
    speller: toySpeller(graph),
    terms: 60,
    spec,
  };
  const pack = contextPackFor(walk.unitOf.get(F)!, env);
  const hashes = unitHashes(pack, "m", 1, [], []);
  return { user: renderPrompts(pack, 12).map((p) => p.user).join("\n"), factsDigest: pack.factsDigest, fingerprint: hashes.fingerprint, pack };
}

const linesOf = (user: string, heading: string): string[] => {
  const lines = user.split("\n");
  const at = lines.indexOf(heading);
  if (at < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith("- ")) break;
    out.push(line);
  }
  return out;
};

describe("the key: context.members", () => {
  it("absent or false: nothing in the canonical form, the digest unmoved", () => {
    const absent = parseWalkDefinition(PLAIN);
    const spelled = parseWalkDefinition({ ...PLAIN, context: { members: false } });
    expect(absent.context.members).toBeUndefined();
    expect(definitionToJson(absent)["context"]).toEqual({ depth: 1, maxLines: 200, source: true });
    expect(definitionToJson(spelled)).toEqual(definitionToJson(absent));
    expect(definitionDigest(spelled)).toBe(definitionDigest(absent));
  });

  it("true: spelled in the canonical form, which parses back, and another digest", () => {
    const opted = parseWalkDefinition(MEMBERS);
    expect(opted.context.members).toBe(true);
    const json = definitionToJson(opted);
    expect(json["context"]).toEqual({ depth: 1, maxLines: 200, source: true, members: true });
    expect(parseWalkDefinition(json)).toEqual(opted);
    expect(definitionDigest(opted)).not.toBe(definitionDigest(parseWalkDefinition(PLAIN)));
  });

  it("a value that is not a boolean is a fault at its path", () => {
    expect(() => parseWalkDefinition({ ...K, context: { members: "yes" } })).toThrow(WalkDefinitionError);
    try {
      parseWalkDefinition({ ...K, context: { members: "yes" } });
    } catch (error) {
      expect((error as WalkDefinitionError).path).toBe("context.members");
    }
  });

  it("explain never opts in: a file handed to explain with members true is refused at context.members", () => {
    expect(() => parseExplainFile({ ...K, context: { members: true } })).toThrow(/context\.members/u);
    expect(parseExplainFile({ ...K, context: { members: false } }).context).toEqual({ depth: 1, maxLines: 200, source: true });
  });
});

describe("the units: collectUnits keeps the member under the opt-in", () => {
  it("a set producer's split facts are not folded, each keeps its member", () => {
    const graph = graphOf(ENTITIES, [call("isEmpty"), call("get"), read("out")], "java");
    const facts = buildDomainFacts(graph);
    const folded = collectUnits(graph, facts).operations.get(F)!.fact;
    const kept = collectUnits(graph, facts, { members: true }).operations.get(F)!.fact;
    expect(folded.invocations.map((c) => c.member)).toEqual([undefined]);
    expect(kept.invocations.map((c) => c.member).sort()).toEqual(["get", "isEmpty"]);
    expect(kept.accesses.map((a) => a.member)).toEqual(["out"]);
  });

  it("the trivial-member rule reads the folded facts either way: the opt-in moves no template", () => {
    const graph = graphOf(ENTITIES, [read("out"), read("err")], "java");
    const facts = buildDomainFacts(graph);
    expect(collectUnits(graph, facts, { members: true }).operations.get(F)!.template).toBe(collectUnits(graph, facts).operations.get(F)!.template);
  });
});

describe("the prompt: a call and an access name the stub once, and the member", () => {
  it("opted in: `- get of List (external)`, `- read System.out (external)`, one line per member", () => {
    const { user } = seen([call("isEmpty"), call("get"), read("out")], MEMBERS);
    expect(linesOf(user, "Calls:").sort()).toEqual(["- get of List (external)", "- isEmpty of List (external)"]);
    expect(linesOf(user, "Field accesses:")).toEqual(["- read System.out (external)"]);
  });

  it("opted in, an edge that names no member renders as it does today", () => {
    const { user } = seen([call(), read()], MEMBERS);
    expect(linesOf(user, "Calls:")).toEqual(["- List of List (external)"]);
    expect(linesOf(user, "Field accesses:")).toEqual(["- read System.System (external)"]);
  });

  it("without the key: the member is nowhere, the split folded, as before", () => {
    const { user } = seen([call("isEmpty"), call("get"), read("out")], PLAIN);
    expect(linesOf(user, "Calls:")).toEqual(["- List of List (external)"]);
    expect(linesOf(user, "Field accesses:")).toEqual(["- read System.System (external)"]);
    expect(seen([call("isEmpty"), call("get"), read("out")], PLAIN)).toMatchObject({ factsDigest: seen([call(), read()], PLAIN).factsDigest });
  });

  it("a repeating producer (Elixir) keeps its N facts either way; the opt-in adds the member to each", () => {
    const { user } = seen([call("lookup/2"), call("delete/2")], MEMBERS, "ex");
    expect(linesOf(user, "Calls:").sort()).toEqual(["- delete/2 of List (external)", "- lookup/2 of List (external)"]);
  });
});

describe("the fingerprint: the opt-in enters an opted-in walk's, and no other", () => {
  it("the same facts, opted in or not, fingerprint apart even where no edge names a member", () => {
    const plain = seen([call()], PLAIN);
    const opted = seen([call()], MEMBERS);
    expect(opted.user).toBe(plain.user);
    expect(opted.factsDigest).toBe(plain.factsDigest);
    expect(opted.fingerprint).not.toBe(plain.fingerprint);
  });

  it("the spec's walk input carries `members` only when opted in", () => {
    const plain = seen([call()], PLAIN);
    const opted = seen([call()], MEMBERS);
    expect(plain.pack.spec.fingerprint?.(plain.pack)).not.toHaveProperty("members");
    expect(opted.pack.spec.fingerprint?.(opted.pack)).toHaveProperty("members", true);
  });
});
