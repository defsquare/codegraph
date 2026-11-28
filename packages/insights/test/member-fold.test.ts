import { describe, expect, it } from "vitest";
import type { Edge, Entity } from "@codegraph/core";
import { contextPackFor, type ContextEnv } from "../src/context.js";
import { buildWalk } from "../src/order.js";
import { renderPrompts } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { unitHashes } from "../src/plan.js";
import { createSourceReader, mapReader } from "../src/source.js";
import { EXPLAIN, edge, graphOf, method, pkg, prepared, stubType, toySpeller, type } from "./fixture.js";

/**
 * MM-6 must not move explain. An extractor that starts naming members splits
 * `values.isEmpty() ? null : values.get(0)` into two edges to the `List` stub;
 * before, its own set merged them into one. A prompt never shows the member, so
 * the two must count as ONE in the pack, or a paid store re-asks every unit
 * after a mere extractor upgrade. The fold is on `member` alone: edges that
 * differ by anything else stay what they were.
 */

const P = "java:p";
const T = "java:p/T";
const F = `${T}.f()`;
const UTIL = "java:java.util";
const LIST = "java:java.util/List";
const SYSTEM = "java:java.lang/System";
const LANG = "java:java.lang";
const SOURCE = ["class T {", "  Object f(List v) {", "    return v.isEmpty() ? null : v.get(0);", "  }", "}"].join("\n");
const SITE = { file: "T.java", span: [3, 3] as [number, number] };
const OTHER = { file: "T.java", span: [4, 4] as [number, number] };

const ENTITIES: Entity[] = [
  pkg(P),
  pkg(UTIL, true),
  pkg(LANG, true),
  type(T, P, { anchor: { file: "T.java", span: [1, 5] } }),
  method(F, T, { anchor: { file: "T.java", span: [2, 4] } }),
  stubType(LIST, UTIL),
  stubType(SYSTEM, LANG),
];

const call = (extra: Record<string, unknown> = {}, anchor = SITE): Edge =>
  edge("invocation", F, LIST, "declared", { anchor, ...extra });
const read = (extra: Record<string, unknown> = {}, flags = { isRead: true, isWrite: false }): Edge =>
  edge("access", F, SYSTEM, "declared", { anchor: SITE, ...flags, ...extra });

/** What explain sees of the unit `f`: its pack's facts digest, its prompt, its fingerprint. */
function seen(edges: readonly Edge[], lang = "java") {
  const graph = graphOf(ENTITIES, edges, lang);
  const { facts, units } = prepared(graph);
  const plan = buildWalk(units, graph);
  const env: ContextEnv = {
    graph,
    facts,
    units,
    reader: createSourceReader(mapReader(new Map([["T.java", SOURCE]]))),
    records: memoryBook([], EXPLAIN),
    unitOf: plan.unitOf,
    depth: 1,
    maxLines: 200,
    speller: toySpeller(graph),
    terms: 60,
    spec: EXPLAIN,
  };
  const pack = contextPackFor(plan.unitOf.get(F)!, env);
  const prompts = renderPrompts(pack, 12);
  const hashes = unitHashes(pack, "m", 1, [], []);
  return {
    factsDigest: pack.factsDigest,
    user: prompts.map((p) => p.user),
    fingerprint: hashes.fingerprint,
    chain: hashes.chain,
  };
}

/**
 * A producer that writes one edge per occurrence (profile `edgeMultiplicity:
 * "repeat"`: Elixir, TypeScript) wrote `:ets.lookup(t, k); :ets.delete(t, k)`
 * on one line as TWO equal edges before it named members. Naming them must not
 * fold the two into one: the facts the walk sees are the multiset the producer
 * emitted before MM-6, member dropped, N staying N.
 */
describe("a repeating producer: members are dropped, nothing is folded", () => {
  it("two edges on one anchor naming two members are the two member-less equal edges", () => {
    const named = seen([call({ member: "lookup/2" }), call({ member: "delete/2" })], "ex");
    const before = seen([call(), call()], "ex");
    expect(named).toEqual(before);
    expect(named.user[0]!.match(/^- List of List \(external\)$/gmu)).toHaveLength(2);
  });

  it("two edges naming the same member twice stay two", () => {
    expect(seen([call({ member: "reverse/1" }), call({ member: "reverse/1" })], "ex")).toEqual(seen([call(), call()], "ex"));
  });

  it("two accesses naming two members stay two", () => {
    expect(seen([read({ member: "a" }), read({ member: "b" })], "ts")).toEqual(seen([read(), read()], "ts"));
  });

  it("a profile that states no multiplicity folds nothing either", () => {
    expect(seen([call({ member: "f" }), call({ member: "g" })], "go")).toEqual(seen([call(), call()], "go"));
  });
});

describe("a set producer (Java): explain folds edges that differ by member alone", () => {
  it("two calls to one stub that differ only by member are the one member-less call", () => {
    const named = seen([call({ member: "get" }), call({ member: "isEmpty" })]);
    const before = seen([call()]);
    expect(named).toEqual(before);
    expect(named.user[0]!.match(/^- List of List \(external\)$/gmu)).toHaveLength(1);
  });

  it("folds a member-less edge with a named one: `new X(…).append(…)` was one edge", () => {
    expect(seen([call(), call({ member: "append" })])).toEqual(seen([call()]));
  });

  it("folds two accesses with the same flags that differ only by member", () => {
    expect(seen([read({ member: "out" }), read({ member: "err" })])).toEqual(seen([read()]));
  });

  it("does not render the member anywhere", () => {
    // Names the source does not contain, so only a rendered member could print them.
    const user = seen([call({ member: "zorkMember" }), read({ member: "quuxField" })]).user.join("\n");
    expect(user).not.toMatch(/zorkMember|quuxField/u);
  });

  it("keeps edges that differ by anchor, by flags, or not at all, as they render today", () => {
    // Two lines: two edges, member or not.
    expect(seen([call({ member: "get" }), call({ member: "get" }, OTHER)])).toEqual(seen([call(), call({}, OTHER)]));
    // A read and a write are two facts, whatever their members.
    expect(seen([read({ member: "out" }), read({ member: "err" }, { isRead: false, isWrite: true })])).toEqual(
      seen([read(), read({}, { isRead: false, isWrite: true })]),
    );
    // Two byte-identical edges (what a non-merging extractor writes) are not folded.
    const twice = seen([call(), call()]);
    expect(twice).not.toEqual(seen([call()]));
    expect(twice.user[0]!.match(/^- List of List \(external\)$/gmu)).toHaveLength(2);
  });
});
