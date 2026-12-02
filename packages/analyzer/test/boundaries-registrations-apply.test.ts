import { fileURLToPath } from "node:url";
import { readModelFileSync, type Edge, type Entity } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import { applyBoundaries, ENTRY_LAYERS, entrySeeds, parseBoundaries } from "../src/boundaries/index.js";
import { buildGraph } from "../src/graph.js";
import { loadDecodedModels, loadModels } from "../src/load.js";

/**
 * HANDLERS WIRED BY VALUE, FOUND (BD-13). A `registrations` rule finds the
 * invocables a call of a member of a target is handed; a `declarations` rule
 * those written in the arguments of a call to a helper of the code's own.
 * Both read MM-9's `arguments` on the invocation edge: nothing is inferred.
 * The file's grammar is `boundaries-registrations.test.ts`.
 */

const fixture = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));
const graph = buildGraph(loadDecodedModels([readModelFileSync(fixture)]).union);
const ROUTES = "ts:packages%2Forder%2Fsrc%2Froutes.ts";

const file = (inbound: unknown) => parseBoundaries({ kind: "codegraph.boundaries/1", inbound });
const short = (id: string): string => id.slice(ROUTES.length + 1);
/** By entry: the report's own order (stimulus, then layer) is `boundaries.test.ts`'s matter. */
const byEntry = <R extends { entry: string }>(rows: readonly R[]): R[] => [...rows].sort((a, b) => (a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0));

describe("registrations: an invocable handed to a call of a member of a target", () => {
  const result = applyBoundaries(graph, file({ registrations: { Router: { on: "inbound request" }, Document: { "add*": "external event" } } }));
  const rows = byEntry(result.entries.filter((row) => row.layer === "registration"));

  it("finds the inline arrow, the function named where a value goes, and the arrow a variable holds", () => {
    expect(rows.map((row) => [short(row.entry), row.evidence, row.stimulus, row.rule])).toEqual([
      ["audit#18:22", "Router.on", "inbound request", "inbound.registrations:Router>on"],
      ["label", "Router.on", "inbound request", "inbound.registrations:Router>on"],
      ["mount#21:28", "Router.on", "inbound request", "inbound.registrations:Router>on"],
      ["mount#23:39", "Document.addEventListener", "external event", "inbound.registrations:Document>add*"],
    ]);
  });

  it("carries what the registering call wrote, as an annotation row carries its arguments", () => {
    const inline = rows.find((row) => short(row.entry) === "mount#21:28")!;
    expect(inline.arguments).toEqual([
      { name: "0", value: { k: "string", v: "/orders/:id" } },
      { name: "1", value: { k: "invocable", id: `${ROUTES}/mount#21:28` } },
    ]);
  });

  it("makes each a seed of reach and flow, and counts the rule's rows", () => {
    const seeds = entrySeeds(graph, result).map(short);
    for (const name of ["audit#18:22", "label", "mount#21:28", "mount#23:39"]) expect(seeds).toContain(name);
    const counts = new Map(result.rules.map((count) => [count.rule.name, count.matched]));
    expect(counts.get("inbound.registrations:Router>on")).toBe(3);
    expect(counts.get("inbound.registrations:Document>add*")).toBe(1);
  });

  it("the first rule that matches a call, in file order, files it: a member named before `*` wins", () => {
    const both = applyBoundaries(graph, file({ registrations: { Router: { on: "inbound command", "*": "framework callback" } } }));
    expect(new Set(both.entries.filter((row) => row.layer === "registration").map((row) => row.stimulus))).toEqual(new Set(["inbound command"]));
    const star = applyBoundaries(graph, file({ registrations: { Router: { "*": "framework callback", on: "inbound command" } } }));
    expect(new Set(star.entries.filter((row) => row.layer === "registration").map((row) => row.stimulus))).toEqual(new Set(["framework callback"]));
  });

  it("a target names the type or any container above it; a name that matches none finds nothing", () => {
    const byModule = applyBoundaries(graph, file({ registrations: { "<lib>": { addEventListener: "external event" } } }));
    expect(byModule.entries.filter((row) => row.layer === "registration").map((row) => short(row.entry))).toEqual(["mount#23:39"]);
    const none = applyBoundaries(graph, file({ registrations: { Express: { on: "inbound request" } } }));
    expect(none.entries.filter((row) => row.layer === "registration")).toEqual([]);
    expect(none.rules.find((count) => count.rule.name === "inbound.registrations:Express>on")?.matched).toBe(0);
  });

  it("stands before the layers that guess: a registered function is not also a `no caller` row", () => {
    expect(ENTRY_LAYERS).toEqual(["annotation", "supertype", "by hand", "registration", "declaration", "type name", "no caller", "concept"]);
    const registered = new Set(rows.map((row) => row.entry));
    expect(result.entries.filter((row) => row.layer === "no caller" && registered.has(row.entry))).toEqual([]);
  });
});

// A hand-built corpus, as the TypeScript extractor writes `export const op = defineOperation({ name, method, path, handle })`.
const at = (line: number) => ({ file: "src/ops.ts", span: [line, line] as [number, number] });
const M = "ts:src%2Fops.ts";
const fn = (id: string, name: string, parent: string, line: number, kind = "function"): Entity =>
  ({ id, kind, traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"], name, parent, signature: name, anchor: at(line), parameters: [] }) as unknown as Entity;
const arrow = (id: string, parent: string, line: number): Entity =>
  ({ id, kind: "arrowFunction", traits: ["TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"], parent, signature: "()", anchor: at(line), parameters: [] }) as unknown as Entity;
const HELPER = `${M}/defineOperation`;
const HANDLE = `${M}/completeOp#12:11`;
const DIRECT = `${M}/onStart#20:9`;
// `const guarded = (kind, handler) => …`: the model writes the variable and, beneath it, the arrow that calls resolve to.
const HELD = `${M}/guarded#30:17`;
const WRAPPED = `${M}/boot#22:30`;
const OBJECT = [
  { name: "name", value: { k: "string", v: "complete_session" } },
  { name: "method", value: { k: "string", v: "POST" } },
  { name: "path", value: { k: "string", v: "/sessions/{id}/complete" } },
  { name: "handle", value: { k: "invocable", id: HANDLE } },
];
const declared = buildGraph(
  loadModels([
    {
      schemaVersion: "1.3.0",
      lang: "ts",
      extractor: { name: "by-hand", version: "0" },
      root: "/corpus",
      entities: [
        { id: M, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "src/ops.ts", isStub: false, definedIn: ["src/ops.ts"] } as unknown as Entity,
        fn(HELPER, "defineOperation", M, 1),
        fn(`${M}/atStart`, "atStart", M, 3),
        fn(`${M}/completeOp`, "completeOp", M, 10, "variable"),
        arrow(HANDLE, `${M}/completeOp`, 12),
        fn(`${M}/boot`, "boot", M, 19),
        arrow(DIRECT, `${M}/boot`, 20),
        { id: `${M}/guarded`, kind: "variable", traits: ["TNamed", "TChildOf", "TSourceAnchor"], name: "guarded", parent: M, anchor: at(30) } as unknown as Entity,
        arrow(HELD, `${M}/guarded`, 30),
        arrow(WRAPPED, `${M}/boot`, 22),
      ],
      edges: [
        { edge: "invocation", from: `${M}/completeOp`, to: HELPER, provenance: "declared", anchor: at(10), arguments: [{ name: "0", value: { k: "object", entries: OBJECT } }] } as unknown as Edge,
        { edge: "invocation", from: `${M}/boot`, to: `${M}/atStart`, provenance: "declared", anchor: at(20), arguments: [{ name: "0", value: { k: "invocable", id: DIRECT } }] } as unknown as Edge,
        { edge: "invocation", from: `${M}/boot`, to: HELPER, provenance: "declared", anchor: at(21) } as unknown as Edge,
        { edge: "invocation", from: `${M}/boot`, to: HELD, provenance: "declared", anchor: at(22), arguments: [{ name: "0", value: { k: "string", v: "convention" } }, { name: "1", value: { k: "invocable", id: WRAPPED } }] } as unknown as Edge,
      ],
    },
  ]).union,
);

describe("declarations: an invocable written in the arguments of a call to a helper of the code's own", () => {
  const result = applyBoundaries(declared, file({ declarations: { "define*": "inbound request", atStart: "lifecycle" } }));
  const rows = byEntry(result.entries.filter((row) => row.layer === "declaration"));

  it("finds the handler inside the object the helper is given, and one given directly", () => {
    expect(rows.map((row) => [row.entry, row.evidence, row.stimulus, row.rule])).toEqual([
      [HANDLE, "defineOperation", "inbound request", "inbound.declarations:define*"],
      [DIRECT, "atStart", "lifecycle", "inbound.declarations:atStart"],
    ]);
  });

  it("carries the entries written beside the handler: what the code itself declares of it", () => {
    expect(rows.find((row) => row.entry === HANDLE)!.arguments).toEqual(OBJECT);
    expect(rows.find((row) => row.entry === DIRECT)!.arguments).toEqual([{ name: "0", value: { k: "invocable", id: DIRECT } }]);
  });

  it("names a helper held by a variable after the variable: calls resolve to the arrow beneath it, which has no name", () => {
    const held = applyBoundaries(declared, file({ declarations: { guarded: "inbound request" } })).entries.filter((row) => row.layer === "declaration");
    expect(held.map((row) => [row.entry, row.evidence, row.arguments?.[0]])).toEqual([[WRAPPED, "guarded", { name: "0", value: { k: "string", v: "convention" } }]]);
  });

  it("a call that hands the helper nothing invocable finds nothing", () => {
    expect(result.rules.find((count) => count.rule.name === "inbound.declarations:define*")?.matched).toBe(1);
  });
});
