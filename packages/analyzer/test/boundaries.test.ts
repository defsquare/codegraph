import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import type { Edge, Entity } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import {
  BoundariesError,
  EFFECTS,
  STIMULUS_KINDS,
  SYSTEM_KINDS,
  applyBoundaries,
  parseBoundaries,
  parseBoundariesText,
  parseRuleName,
  reach,
  reachFromEntries,
  ruleName,
} from "../src/boundaries/index.js";
import { buildGraph, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { ANCHOR, toyModel } from "./fixture.js";

/**
 * `codegraph.boundaries/1` (PLAN §25.2): parse and check, apply, reach. The
 * equality with M23's query files on the five fixtures is the CLI's
 * `boundaries-oracle.test.ts` (it needs the store); here, the shapes the
 * fixtures do not have: members on edges to stubs (MM-6, which no extractor
 * emits yet), every fault of a file at once, the three inferences one by one.
 */

const STACKS = fileURLToPath(new URL("../../../plugin/references/stacks/", import.meta.url));
const TABLES = readdirSync(STACKS)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({ name, json: JSON.parse(readFileSync(`${STACKS}${name}`, "utf8")) as Record<string, unknown> }));

/** The §25.2 example, as the plan writes it. */
const PHOENIX = {
  kind: "codegraph.boundaries/1",
  name: "phoenix",
  lang: "ex",
  inbound: {
    annotations: {},
    supertypes: { "Oban.Worker": "internal event" },
    types: { "*Controller": "inbound request" },
    operations: { perform: "internal event" },
    entries: {},
    conventional: ["init", "handle_call"],
  },
  outbound: {
    modules: { "Ecto.Repo": "database", "Swoosh.*": "mail" },
    types: {},
    effects: { "Ecto.Repo": { "insert*": "write", "get*": "read", all: "read" } },
  },
};

function issuesOf(json: unknown): readonly { path: string; message: string; valid: readonly string[] }[] {
  try {
    parseBoundaries(json);
  } catch (error) {
    expect(error).toBeInstanceOf(BoundariesError);
    return (error as BoundariesError).issues;
  }
  throw new Error("expected a BoundariesError");
}

describe("parsing", () => {
  it.each(TABLES.map((table) => [table.name, table.json] as const))("%s: an M23 stack table is a boundaries file, read as inbound alone", (_name, json) => {
    const boundaries = parseBoundaries(json);
    expect(boundaries.stackTable).toBe(true);
    expect(boundaries.name).toBe(json["stack"]);
    expect(boundaries.lang).toBe(json["lang"]);
    expect(boundaries.conventional).toEqual(json["conventional"]);
    const expected = (["annotations", "supertypes", "types", "operations", "entries"] as const).flatMap((map) =>
      Object.entries(json[map] as Record<string, string>).map(([key, kind]) => ({ name: `inbound.${map}:${key}`, kind })),
    );
    expect(boundaries.rules.map((rule) => ({ name: rule.name, kind: rule.kind }))).toEqual(expected);
    expect(boundaries.rules.every((rule) => rule.half === "inbound")).toBe(true);
  });

  it("reads the plan's example, every rule under a stable name, in file order", () => {
    const boundaries = parseBoundaries(PHOENIX);
    expect(boundaries.stackTable).toBe(false);
    expect(boundaries.rules.map((rule) => `${rule.name} = ${rule.kind}`)).toEqual([
      "inbound.supertypes:Oban.Worker = internal event",
      "inbound.types:*Controller = inbound request",
      "inbound.operations:perform = internal event",
      "outbound.modules:Ecto.Repo = database",
      "outbound.modules:Swoosh.* = mail",
      "outbound.effects:Ecto.Repo>insert* = write",
      "outbound.effects:Ecto.Repo>get* = read",
      "outbound.effects:Ecto.Repo>all = read",
    ]);
    expect(boundaries.conventional).toEqual(["init", "handle_call"]);
  });

  it("takes { kind, why } wherever it takes a word, and keeps the line", () => {
    const boundaries = parseBoundaries({
      kind: "codegraph.boundaries/1",
      inbound: { operations: { perform: { kind: "internal event", why: "Oban calls perform/1 for each job" } } },
      outbound: { types: { "Ecto.Repo": { kind: "database" } }, effects: { "Ecto.Repo": { "get*": { kind: "read", why: "a query" } } } },
    });
    expect(boundaries.rules.map((rule) => [rule.name, rule.why])).toEqual([
      ["inbound.operations:perform", "Oban calls perform/1 for each job"],
      ["outbound.types:Ecto.Repo", undefined],
      ["outbound.effects:Ecto.Repo>get*", "a query"],
    ]);
  });

  it("reports every fault, each with its path and the valid words, never the first only", () => {
    const issues = issuesOf({
      kind: "codegraph.boundaries/2",
      lang: "cobol",
      extra: true,
      inbound: {
        annotations: { GetMapping: "inbound read" },
        types: { "Foo?": "inbound query", "*Job": { kind: "temporal", note: "x" } },
        operations: [],
        conventional: ["main", 3],
        routes: {},
      },
      outbound: {
        modules: { "Ecto.Repo": "datastore" },
        types: { RestTemplate: { why: "no kind" } },
        effects: { Swoosh: { "send*": "send" }, "Ecto.Repo": { "insert*": "create", "get*": 4 } },
        queues: {},
      },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      "extra",
      "kind",
      "lang",
      "inbound.routes",
      'inbound.annotations["GetMapping"]',
      'inbound.types["Foo?"]',
      'inbound.types["*Job"].note',
      "inbound.operations",
      "inbound.conventional[1]",
      "outbound.queues",
      'outbound.modules["Ecto.Repo"]',
      'outbound.types["RestTemplate"].kind',
      'outbound.effects["Swoosh"]',
      'outbound.effects["Ecto.Repo"]["insert*"]',
      'outbound.effects["Ecto.Repo"]["get*"]',
    ]);
    const at = (path: string) => issues.find((issue) => issue.path === path)!;
    expect(at('inbound.annotations["GetMapping"]').valid).toEqual(STIMULUS_KINDS);
    expect(at('inbound.annotations["GetMapping"]').message).toContain('unknown kind of stimulus "inbound read"; valid: inbound command, inbound query');
    expect(at('outbound.modules["Ecto.Repo"]').valid).toEqual(SYSTEM_KINDS);
    expect(at('outbound.effects["Ecto.Repo"]["insert*"]').valid).toEqual(EFFECTS);
    expect(at('outbound.effects["Swoosh"]').valid).toEqual(["Ecto.Repo", "RestTemplate"]);
    expect(at("kind").message).toContain('expected "codegraph.boundaries/1"');
    expect(at("lang").valid).toContain("ex");
    expect(at('inbound.types["Foo?"]').message).toContain('only "*" is a wildcard');
  });

  it("names the boundaries kind when a file without one carries a key no stack table has", () => {
    const issues = issuesOf({ stack: "x", outbound: {} });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toBe("outbound");
    expect(issues[0]!.message).toContain('a file without "kind" is an M23 stack table');
  });

  it("refuses what is not an object, and text that is not JSON, at the document", () => {
    expect(issuesOf([]).map((issue) => issue.path)).toEqual([""]);
    expect(() => parseBoundariesText("{")).toThrow(/not JSON/);
  });

  it("takes a proposal's header (BD-10) and ignores it: the same rules, the same result, as without it", () => {
    const digest = "a".repeat(64);
    const withHeader = parseBoundaries({ ...PHOENIX, proposal: { digest } });
    expect(withHeader).toEqual(parseBoundaries(PHOENIX));
    expect(Object.keys(withHeader)).toEqual(Object.keys(parseBoundaries(PHOENIX)));
    expect(issuesOf({ ...PHOENIX, proposal: { digest: "nope", by: 1 } }).map((issue) => issue.path)).toEqual(["proposal.by", "proposal.digest"]);
    expect(issuesOf({ ...PHOENIX, proposal: "x" }).map((issue) => issue.path)).toEqual(["proposal"]);
    // A stack table has no header: the key is one no stack table has.
    expect(issuesOf({ stack: "x", proposal: { digest } }).map((issue) => issue.path)).toEqual(["proposal"]);
  });

  it("a rule's name parses back to its half, map, key and member, whatever the key holds", () => {
    const text = fc.string({ minLength: 1 }).filter((key) => !key.includes(">"));
    fc.assert(
      fc.property(fc.constantFrom("annotations", "supertypes", "types", "operations", "entries", "modules"), fc.string({ minLength: 1 }), (map, key) => {
        const half = map === "modules" ? "outbound" : "inbound";
        expect(parseRuleName(ruleName(half, map, key))).toEqual({ half, map, key, member: undefined });
      }),
    );
    fc.assert(
      fc.property(text, fc.string({ minLength: 1 }), (stub, member) => {
        expect(parseRuleName(ruleName("outbound", "effects", stub, member))).toEqual({ half: "outbound", map: "effects", key: stub, member });
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// A small Phoenix-shaped corpus, built by hand: members on edges to stubs
// ---------------------------------------------------------------------------

const at = (line: number) => ({ file: "lib/app/accounts.ex", span: [line, line] as [number, number] });

function entity(id: string, kind: string, traits: readonly string[], extra: Record<string, unknown> = {}): Entity {
  return { id, kind, traits: [...traits], name: id.split("/").pop()!.split(".").pop()!, ...extra } as unknown as Entity;
}
const moduleOf = (id: string, isStub = false): Entity => entity(id, "package", ["TNamed", "TModule", "TWithChildren"], { name: id.slice("java:".length), isStub, definedIn: isStub ? [] : ["T.java"] });
const typeOf = (id: string, parent: string | undefined, isStub = false): Entity =>
  entity(id, "class", parent === undefined ? ["TNamed", "TType"] : ["TNamed", "TType", "TChildOf"], { isStub, ...(parent === undefined ? {} : { parent }) });
const operationOf = (id: string, parent: string, parameters: readonly string[] = []): Entity =>
  entity(id, "method", ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", ...(parameters.length === 0 ? [] : ["TWithParameters"])], {
    parent,
    signature: id,
    ...(parameters.length === 0 ? {} : { parameters }),
  });
const parameterOf = (id: string, parent: string): Entity => entity(id, "parameter", ["TNamed", "TChildOf"], { parent });
const call = (from: string, to: string, line: number, member?: string, provenance: Edge["provenance"] = "declared"): Edge =>
  ({ edge: "invocation", from, to, provenance, anchor: at(line), ...(member === undefined ? {} : { member }) }) as Edge;

function graphOf(entities: readonly Entity[], edges: readonly Edge[]): CodeGraph {
  return buildGraph(loadModels({ ...toyModel(entities, edges), schemaVersion: "1.1.0" }).union);
}

const APP = "java:app";
const ACCOUNTS = `${APP}/Accounts`;
const REPO = "java:Ecto.Repo";
const SWOOSH = "java:Swoosh";
const EMAIL = `${SWOOSH}/Swoosh.Email`;
const LOGGER = "java:Logger";

const accounts = graphOf(
  [
    moduleOf(APP),
    typeOf(ACCOUNTS, APP),
    operationOf(`${ACCOUNTS}.create`, ACCOUNTS),
    operationOf(`${ACCOUNTS}.fetch`, ACCOUNTS),
    operationOf(`${ACCOUNTS}.list`, ACCOUNTS),
    operationOf(`${ACCOUNTS}.notify`, ACCOUNTS),
    { ...typeOf(REPO, undefined, true), name: "Ecto.Repo" } as Entity,
    moduleOf(SWOOSH, true),
    { ...typeOf(EMAIL, SWOOSH, true), name: "Swoosh.Email" } as Entity,
    { ...typeOf(LOGGER, undefined, true), name: "Logger" } as Entity,
  ],
  [
    call(`${ACCOUNTS}.create`, REPO, 3, "insert/2"),
    call(`${ACCOUNTS}.create`, REPO, 4, "transaction/1"),
    call(`${ACCOUNTS}.fetch`, REPO, 7, "get/2"),
    call(`${ACCOUNTS}.fetch`, LOGGER, 8, "info/1"),
    call(`${ACCOUNTS}.list`, REPO, 11, "all/1"),
    call(`${ACCOUNTS}.list`, REPO, 12),
    call(`${ACCOUNTS}.notify`, EMAIL, 15, "deliver/1"),
    { edge: "reference", from: `${ACCOUNTS}.list`, to: REPO, provenance: "declared", anchor: at(13), member: "all/1" } as Edge,
  ],
);

const OUTBOUND = parseBoundaries({
  kind: "codegraph.boundaries/1",
  outbound: {
    modules: { "Swoosh*": "mail" },
    types: { "Ecto.Repo": "database" },
    effects: { "Ecto.Repo": { "insert*": "write", "update*": "write", "delete*": "write", "get*": "read", "all*": "read", "one*": "read" }, "Swoosh*": { "deliver*": "send" } },
  },
});

describe("outbound: one row per edge that crosses to a stub a rule names", () => {
  const result = applyBoundaries(accounts, OUTBOUND);
  const rows = result.outbound.map((row) => [row.from.slice(ACCOUNTS.length + 1), row.system, row.stub, row.member, row.effect, row.missing, row.anchor.span[0], row.effectRule]);

  it("files each call by system, member and effect, and says why an effect is missing", () => {
    expect(rows).toEqual([
      ["list", "database", REPO, null, null, "no member", 12, null],
      ["list", "database", REPO, "all/1", "read", null, 11, "outbound.effects:Ecto.Repo>all*"],
      ["fetch", "database", REPO, "get/2", "read", null, 7, "outbound.effects:Ecto.Repo>get*"],
      ["create", "database", REPO, "insert/2", "write", null, 3, "outbound.effects:Ecto.Repo>insert*"],
      ["create", "database", REPO, "transaction/1", null, "no effect rule", 4, null],
      ["notify", "mail", EMAIL, "deliver/1", "send", null, 15, "outbound.effects:Swoosh*>deliver*"],
    ]);
  });

  it("leaves out a stub no rule names, and an edge that does not run (a reference)", () => {
    expect(result.outbound.some((row) => row.stub === LOGGER)).toBe(false);
    expect(result.outbound.every((row) => row.edge === "invocation")).toBe(true);
  });

  it("counts what every rule found, zero included, so a rule that finds nothing can be dropped", () => {
    expect(result.rules.map((count) => [count.rule.name, count.rows])).toEqual([
      ["outbound.modules:Swoosh*", 1],
      ["outbound.types:Ecto.Repo", 5],
      ["outbound.effects:Ecto.Repo>insert*", 1],
      ["outbound.effects:Ecto.Repo>update*", 0],
      ["outbound.effects:Ecto.Repo>delete*", 0],
      ["outbound.effects:Ecto.Repo>get*", 1],
      ["outbound.effects:Ecto.Repo>all*", 1],
      ["outbound.effects:Ecto.Repo>one*", 0],
      ["outbound.effects:Swoosh*>deliver*", 1],
    ]);
    expect(result.rowsOf("outbound.effects:Ecto.Repo>get*").outbound.map((row) => row.member)).toEqual(["get/2"]);
    expect(result.rowsOf("outbound.types:Ecto.Repo").outbound).toHaveLength(5);
    expect(result.rowsOf("no such rule")).toEqual({ entries: [], outbound: [] });
  });

  it("a `*` crosses the name's separators: `Swoosh.*` files `Swoosh.Adapters.Local`", () => {
    const deep = graphOf(
      [moduleOf(APP), typeOf(ACCOUNTS, APP), operationOf(`${ACCOUNTS}.send`, ACCOUNTS), { ...typeOf("java:Local", undefined, true), name: "Swoosh.Adapters.Local" } as Entity],
      [call(`${ACCOUNTS}.send`, "java:Local", 2, "deliver/2")],
    );
    const boundaries = parseBoundaries({ kind: "codegraph.boundaries/1", outbound: { types: { "Swoosh.*": "mail" } } });
    expect(applyBoundaries(deep, boundaries).outbound.map((row) => row.system)).toEqual(["mail"]);
  });
});

// ---------------------------------------------------------------------------
// Inbound: the layers and their precedence, on a toy
// ---------------------------------------------------------------------------

describe("inbound: the three layers, as `entry-points.sql` applies them", () => {
  const T = `${APP}/Jobs`;
  const graph = graphOf(
    [
      moduleOf(APP),
      typeOf(T, APP),
      operationOf(`${T}.perform`, T),
      operationOf(`${T}.helper`, T),
      operationOf(`${T}.init`, T),
      operationOf(`${T}.orphan`, T),
      { ...operationOf(`${T}.<init>`, T), kind: "constructor" } as Entity,
      { ...typeOf("java:Scheduled", undefined, true), name: "Scheduled" } as Entity,
    ],
    [
      call(`${T}.perform`, `${T}.helper`, 2),
      { edge: "annotationUse", from: `${T}.perform`, to: "java:Scheduled", provenance: "declared", anchor: ANCHOR, arguments: [] } as Edge,
    ],
  );
  const boundaries = parseBoundaries({
    kind: "codegraph.boundaries/1",
    inbound: {
      annotations: { Scheduled: "temporal" },
      types: { "*Jobs": "internal event" },
      operations: { perform: "internal event" },
      entries: { "java:app/Missing.run": "inbound command" },
      conventional: ["init"],
    },
  });
  const result = applyBoundaries(graph, boundaries);

  it("one row per entity and layer, the earlier layer first; a conventional name is left out of `no caller` only, a constructor of every layer", () => {
    expect(result.entries.map((row) => [row.entry, row.kind, row.layer, row.evidence, row.stimulus, row.rule, row.calls])).toEqual([
      [`${T}.perform`, "method", "annotation", "Scheduled", "temporal", "inbound.annotations:Scheduled", 1],
      ["java:app/Missing.run", null, "by hand", null, "inbound command", "inbound.entries:java:app/Missing.run", 0],
      [`${T}.init`, "method", "type name", "*Jobs", "internal event", "inbound.types:*Jobs", 0],
      [`${T}.orphan`, "method", "type name", "*Jobs", "internal event", "inbound.types:*Jobs", 0],
    ]);
  });

  it("counts a rule's rows before and after precedence", () => {
    const count = (name: string) => result.rules.find((rule) => rule.rule.name === name)!;
    expect([count("inbound.types:*Jobs").matched, count("inbound.types:*Jobs").rows]).toEqual([3, 2]);
    expect([count("inbound.operations:perform").matched, count("inbound.operations:perform").rows]).toEqual([1, 0]);
  });

  it("reaches from the classified entries that are in the model", () => {
    expect(reachFromEntries(graph, result).rows.map((row) => [row.id, row.depth])).toEqual([
      [`${T}.init`, 0],
      [`${T}.orphan`, 0],
      [`${T}.perform`, 0],
      [`${T}.helper`, 1],
    ]);
  });
});

describe("inbound: a getter read is a call", () => {
  const T = `${APP}/Money`;
  const graph = graphOf(
    [moduleOf(APP), typeOf(T, APP), operationOf(`${T}.text`, T), operationOf(`${T}.amount#get`, T), entity(`${T}.cents`, "property", ["TNamed", "TChildOf"], { parent: T })],
    [
      // `this.amount` reads the getter: TypeScript writes an access, not an invocation.
      { edge: "access", from: `${T}.text`, to: `${T}.amount#get`, provenance: "declared", anchor: at(3), isRead: true, isWrite: false } as Edge,
      { edge: "access", from: `${T}.text`, to: `${T}.cents`, provenance: "declared", anchor: at(4), isRead: true, isWrite: false } as Edge,
    ],
  );

  it("an operation an access reaches has a caller: it is no entry point", () => {
    const result = applyBoundaries(graph, parseBoundaries({ kind: "codegraph.boundaries/1", inbound: {} }));
    expect(result.entries.map((row) => row.entry)).toEqual([`${T}.text`]);
  });
});

// ---------------------------------------------------------------------------
// Reach: the three inferences, each adding to the one before
// ---------------------------------------------------------------------------

describe("reach", () => {
  const P = `${APP}/Port`;
  const A = `${APP}/Adapter`;
  const S = `${APP}/Service`;
  const graph = graphOf(
    [
      moduleOf(APP),
      typeOf(S, APP),
      typeOf(P, APP),
      typeOf(A, APP),
      operationOf(`${S}.run`, S),
      operationOf(`${S}.run.lambda`, `${S}.run`),
      operationOf(`${S}.step`, S),
      operationOf(`${S}.guess`, S),
      operationOf(`${S}.late`, S),
      operationOf(`${P}.save`, P, [`${P}.save.x`]),
      operationOf(`${A}.save`, A, [`${A}.save.y`]),
      operationOf(`${A}.save.overload`, A),
      parameterOf(`${P}.save.x`, `${P}.save`),
      parameterOf(`${A}.save.y`, `${A}.save`),
      { ...typeOf(REPO, undefined, true), name: "Ecto.Repo" } as Entity,
    ].map((e) => (e.id === `${A}.save.overload` ? ({ ...e, name: "save" } as Entity) : e)),
    [
      call(`${S}.run.lambda`, `${S}.step`, 2),
      call(`${S}.step`, `${P}.save`, 3),
      call(`${S}.step`, `${S}.late`, 4, undefined, "derived"),
      { ...call(`${S}.step`, REPO, 5, "insert/2", "dynamic-candidate"), candidates: [`${S}.guess`] } as Edge,
      { edge: "interfaceImplementation", from: A, to: P, provenance: "declared", anchor: ANCHOR } as Edge,
    ],
  );
  const depths = (via: "facts" | "candidates" | "dispatch", maxDepth?: number) =>
    Object.fromEntries(reach(graph, [`${S}.run`], { via, ...(maxDepth === undefined ? {} : { maxDepth }) }).rows.map((row) => [row.id.replace(`${APP}/`, "").replace("java:", ""), row.depth]));

  it("facts: declared calls and accesses, and an operation written inside a reached one", () => {
    expect(depths("facts")).toEqual({ "Service.run": 0, "Service.run.lambda": 1, "Service.step": 2, "Port.save": 3 });
  });

  it("candidates: + the other provenances, + the candidates an edge lists", () => {
    expect(depths("candidates")).toEqual({ "Service.run": 0, "Service.run.lambda": 1, "Service.step": 2, "Port.save": 3, "Service.late": 3, "Service.guess": 3, "Ecto.Repo": 3 });
  });

  it("dispatch: + the operation of the same name and arity in a type below the callee's", () => {
    expect(depths("dispatch")).toEqual({ "Service.run": 0, "Service.run.lambda": 1, "Service.step": 2, "Port.save": 3, "Service.late": 3, "Service.guess": 3, "Ecto.Repo": 3, "Adapter.save": 4 });
  });

  it("stops at the depth asked, says which seeds the model lacks, and marks stubs external", () => {
    expect(depths("dispatch", 2)).toEqual({ "Service.run": 0, "Service.run.lambda": 1, "Service.step": 2 });
    const result = reach(graph, [`${S}.run`, "java:nowhere"], { via: "candidates" });
    expect(result.unknown).toEqual(["java:nowhere"]);
    expect(result.rows.filter((row) => row.external).map((row) => row.id)).toEqual([REPO]);
    expect(result.distance(`${S}.late`)).toBe(3);
    expect(result.distance(`${A}.save`)).toBeUndefined();
  });

  it("from several seeds, a unit's depth is its distance from the nearest (property, random graphs)", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `${APP}/T.m${i}`);
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat({ max: 11 }), fc.nat({ max: 11 })), { maxLength: 40 }), fc.uniqueArray(fc.nat({ max: 11 }), { minLength: 1, maxLength: 4 }), (pairs, seeds) => {
        const edges = pairs.filter(([a, b]) => a !== b).map(([a, b], i) => call(ids[a]!, ids[b]!, i + 1));
        const g = graphOf([moduleOf(APP), typeOf(`${APP}/T`, APP), ...ids.map((id) => operationOf(id, `${APP}/T`))], edges);
        const together = reach(g, seeds.map((i) => ids[i]!));
        const alone = seeds.map((i) => reach(g, [ids[i]!]));
        for (const id of ids) {
          const nearest = Math.min(...alone.map((one) => one.distance(id) ?? Infinity));
          expect(together.distance(id) ?? Infinity).toBe(nearest);
        }
        // The breadth-first oracle: a reached unit's depth is one more than its nearest reached predecessor's.
        for (const row of together.rows) {
          if (row.depth === 0) continue;
          const before = edges.filter((e) => e.to === row.id).map((e) => together.distance(e.from) ?? Infinity);
          expect(Math.min(...before) + 1).toBe(row.depth);
        }
      }),
    );
  });
});
