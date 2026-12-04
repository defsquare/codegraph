import type { Entity } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import { contextPackFor, type ContextEnv } from "../src/context.js";
import { buildWalk } from "../src/order.js";
import { unitHashes } from "../src/plan.js";
import { TYPES_NAMED_HEADING, renderPrompts, shownBy } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { createSourceReader, mapReader } from "../src/source.js";
import type { WalkSpec } from "../src/spec.js";
import { EXPLAIN, edge, field, graphOf, method, pkg, prepared, stubType, toySpeller, type } from "./fixture.js";

/**
 * `## Types named` (PLAN.md §31.3): an operation's prompt lists the corpus types its signature, field accesses, calls
 * and throw sites name, each once, with its id and nothing else — so an answer can refer to a command, an event or a
 * port it was not quoted (an operation is asked before its types). Counted by hand on the corpus below.
 */

const P = "java:p";
const ORDER = "java:p/Order";
const LINE = "java:p/Line";
const MONEY = "java:p/Money";
const PLACED = "java:p/OrderPlaced";
const REFUSED = "java:p/OrderRefused";
const LEDGER = "java:p/Ledger";
const UNNAMED = "java:p/Unnamed";
const STRING = "java:java.lang/String";
const PLACE = `${ORDER}.place(java:p/Line)`;

function corpus(names: Readonly<Record<string, string>> = {}) {
  const parameter: Entity = {
    id: `${PLACE}.line`, kind: "parameter", traits: ["TNamed", "TChildOf", "TTypedEntity"], name: "line", parent: PLACE, declaredType: LINE,
  } as Entity;
  const named = (id: string, parent: string, extra: Record<string, unknown> = {}): Entity => type(id, parent, { ...extra, ...(names[id] === undefined ? {} : { name: names[id] }) });
  const graph = graphOf(
    [
      pkg(P), pkg("java:java.lang", true),
      named(ORDER, P), named(LINE, P), named(MONEY, P), named(PLACED, P), named(REFUSED, P), named(LEDGER, P), named(UNNAMED, P),
      stubType(STRING, "java:java.lang"),
      field(`${ORDER}.total`, ORDER, { declaredType: MONEY }),
      method(PLACE, ORDER, { declaredType: MONEY, parameters: [parameter.id], signature: "place(Line)" }),
      parameter,
      method(`${PLACED}.<init>()`, PLACED, { kind: "constructor" }),
      method(`${LEDGER}.post()`, LEDGER),
      method(`${STRING}.length()`, STRING),
    ],
    [
      edge("access", PLACE, `${ORDER}.total`, "declared", { isRead: false, isWrite: true }),
      edge("invocation", PLACE, `${PLACED}.<init>()`),
      edge("invocation", PLACE, `${LEDGER}.post()`),
      edge("invocation", PLACE, `${STRING}.length()`),
      edge("throws", PLACE, REFUSED),
    ],
  );
  const { facts, units } = prepared(graph);
  const walk = buildWalk(units, graph);
  const env = (spec: WalkSpec): ContextEnv => ({
    graph, facts, units, reader: createSourceReader(mapReader(new Map())), records: memoryBook([], spec), unitOf: walk.unitOf,
    depth: 1, maxLines: 200, speller: toySpeller(graph), terms: 60, spec,
  });
  const pack = (id: string, spec: WalkSpec = EXPLAIN) => contextPackFor(walk.unitOf.get(id)!, env(spec));
  return { pack };
}

/** Explain without the section: a walk's spec, as any definition compiles to. */
const UNNAMING: WalkSpec = (({ namesTypes: _namesTypes, ...rest }) => rest)(EXPLAIN);

describe("## Types named", () => {
  it("lists the types an operation's signature, accesses, calls and throws name, each once by id, sorted, no stub, nothing else", () => {
    const user = renderPrompts(corpus().pack(PLACE), 12)[0]!.user;
    const section = user.slice(user.indexOf(TYPES_NAMED_HEADING)).split("\n\n")[0]!.split("\n");
    expect(section.slice(2)).toEqual([
      `- Ledger (${LEDGER})`,
      `- Line (${LINE})`,
      `- Money (${MONEY})`,
      `- Order (${ORDER})`,
      `- OrderPlaced (${PLACED})`,
      `- OrderRefused (${REFUSED})`,
    ]);
    expect(user).not.toContain(UNNAMED);
    expect(user).not.toContain(STRING);
    // After the unit, before what its dependencies do.
    expect(user.indexOf(TYPES_NAMED_HEADING)).toBeLessThan(user.indexOf("## What the dependencies do"));
  });

  it("is asked of operations only, and only by a spec that names types", () => {
    const { pack } = corpus();
    expect(renderPrompts(pack(ORDER), 12)[0]!.user).not.toContain(TYPES_NAMED_HEADING);
    expect(renderPrompts(pack(PLACE, UNNAMING), 12)[0]!.user).not.toContain(TYPES_NAMED_HEADING);
    expect(pack(PLACE, UNNAMING).members[0]!.typesNamed).toBeUndefined();
  });

  it("joins what the prompt showed: an answer may refer to those ids, and a type's shown fields are listed", () => {
    const { pack } = corpus();
    const shown = shownBy(pack(PLACE), { memberIds: [PLACE] });
    for (const id of [LEDGER, LINE, MONEY, ORDER, PLACED, REFUSED]) expect(shown.ids.has(id), id).toBe(true);
    expect(shown.ids.has(UNNAMED)).toBe(false);
    expect(shownBy(pack(ORDER), { memberIds: [ORDER] }).fields?.get(ORDER)).toEqual(["total"]);
  });

  it("moves the operation's fingerprint when a named type is renamed, and nothing of a walk that names none", () => {
    // The return type: no other fact of the operation spells its name, so only the section shows the rename.
    const before = corpus();
    const after = corpus({ [MONEY]: "Amount" });
    const hash = (c: ReturnType<typeof corpus>, spec: WalkSpec = EXPLAIN) => unitHashes(c.pack(PLACE, spec), "m", 1, [], []).fingerprint;
    expect(hash(after)).not.toBe(hash(before));
    expect(renderPrompts(after.pack(PLACE), 12)[0]!.user).toContain(`- Amount (${MONEY})`);
    expect(hash(after, UNNAMING)).toBe(hash(before, UNNAMING));
  });
});
