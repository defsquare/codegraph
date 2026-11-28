import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import type { Edge, Entity, EntityId } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import { STIMULUS_KINDS, SYSTEM_KINDS, applyBoundaries, parseBoundaries, type BoundaryResult } from "../src/boundaries/index.js";
import { buildGraph, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { sortIds } from "../src/order.js";
import {
  BOUNDARY_TERMS,
  SELECTOR_TERMS,
  SelectorError,
  UNCLASSIFIED_ENTRY,
  checkBoundaryTerms,
  compileSelector,
  formatTerm,
  parseSelector,
  parseTerm,
  selectorToJson,
  usesBoundaries,
  type Selector,
} from "../src/selectors.js";
import { declaredOnly, identityView, internalOnly } from "../src/views.js";
import { csharpGraph, elixirGraph, javaGraph, rubyGraph, toyModel, typescriptGraph } from "./fixture.js";

/**
 * THE BOUNDARY TERMS (PLAN §25.2, last bullet; `docs/boundaries.md` BD-9):
 * `entry`, `entry:KIND`, `outbound`, `outbound:KIND`, `rule:NAME`, in both
 * forms, read off `applyBoundaries` — on the five fixtures with their shipped
 * stack tables, and on a hand-built corpus for the outbound half no table has.
 */

const STACKS = fileURLToPath(new URL("../../../plugin/references/stacks/", import.meta.url));
const table = (name: string) => parseBoundaries(JSON.parse(readFileSync(`${STACKS}${name}.json`, "utf8")));

const FIXTURES: readonly (readonly [string, CodeGraph, BoundaryResult])[] = (
  [
    ["java", javaGraph(), "spring"],
    ["csharp", csharpGraph(), "aspnet"],
    ["typescript", typescriptGraph(), "nestjs"],
    ["elixir", elixirGraph(), "phoenix"],
    ["ruby", rubyGraph(), "rails"],
  ] as const
).map(([lang, graph, stack]) => [lang, graph, applyBoundaries(graph, table(stack))] as const);

function fault(run: () => unknown): SelectorError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SelectorError);
    return error as SelectorError;
  }
  throw new Error("expected a SelectorError, nothing was thrown");
}

const ids = (result: BoundaryResult, keep: (row: BoundaryResult["entries"][number]) => boolean, graph: CodeGraph): EntityId[] =>
  sortIds([...new Set(result.entries.filter(keep).map((row) => row.entry))].filter((id) => graph.has(id)));

describe("the terms, spelled", () => {
  it("are three, after the graph's own", () => {
    expect(BOUNDARY_TERMS).toEqual(["entry", "outbound", "rule"]);
    expect(SELECTOR_TERMS.slice(-3)).toEqual([...BOUNDARY_TERMS]);
  });

  it("read in both forms, and each form round-trips", () => {
    const cases: readonly (readonly [string, Selector, unknown])[] = [
      ["entry", { type: "entry" }, { entry: {} }],
      ["entry:inbound request", { type: "entry", kind: "inbound request" }, { entry: { kind: "inbound request" } }],
      ["entry:unclassified", { type: "entry", kind: "unclassified" }, { entry: { kind: "unclassified" } }],
      ["outbound", { type: "outbound" }, { outbound: {} }],
      ["outbound:http api", { type: "outbound", kind: "http api" }, { outbound: { kind: "http api" } }],
      ["rule:inbound.types:*Controller", { type: "rule", name: "inbound.types:*Controller" }, { rule: "inbound.types:*Controller" }],
      ["rule:outbound.effects:Ecto.Repo>insert*", { type: "rule", name: "outbound.effects:Ecto.Repo>insert*" }, { rule: "outbound.effects:Ecto.Repo>insert*" }],
      [
        "edge:invocation>rule:outbound.effects:Ecto.Repo>insert*",
        { type: "edge", kind: "invocation", to: { type: "rule", name: "outbound.effects:Ecto.Repo>insert*" } },
        { edge: { kind: "invocation", to: { rule: "outbound.effects:Ecto.Repo>insert*" } } },
      ],
      ["edge-in:invocation<entry:temporal", { type: "edgeIn", kind: "invocation", from: { type: "entry", kind: "temporal" } }, { edgeIn: { kind: "invocation", from: { entry: { kind: "temporal" } } } }],
    ];
    for (const [text, selector, json] of cases) {
      expect(parseTerm(text), text).toEqual(selector);
      expect(formatTerm(selector), text).toBe(text);
      expect(selectorToJson(selector), text).toEqual(json);
      expect(parseSelector(json), text).toEqual(selector);
    }
  });

  it("the unclassified spelling is no kind of stimulus, and never collides with one", () => {
    expect(STIMULUS_KINDS as readonly string[]).not.toContain(UNCLASSIFIED_ENTRY);
    // Every stimulus kind is two words or one hyphen-free word other than this one: none can be spelled `unclassified`.
    expect(new Set([...STIMULUS_KINDS, UNCLASSIFIED_ENTRY]).size).toBe(STIMULUS_KINDS.length + 1);
  });

  it("an unknown kind lists the valid ones as whole terms, and says how a spaced kind is written", () => {
    const error = fault(() => parseTerm("entry:inbound-request"));
    expect(error.code).toBe("unknown-stimulus");
    for (const kind of STIMULUS_KINDS) expect(error.message).toContain(`entry:${kind}`);
    expect(error.message).toContain("entry:unclassified");
    expect(error.message).toContain("--include 'entry:inbound request'");
    expect(error.valid).toEqual([...STIMULUS_KINDS, "unclassified"]);

    const system = fault(() => parseTerm("outbound:db"));
    expect(system.code).toBe("unknown-system");
    for (const kind of SYSTEM_KINDS) expect(system.message).toContain(`outbound:${kind}`);

    const json = fault(() => parseSelector({ any: [{ outbound: { kind: "queue" } }] }));
    expect(json.code).toBe("unknown-system");
    expect(json.path).toBe("any[0].outbound.kind");
    expect(json.message).toContain("valid: database, cache");
  });

  it("refuses a shape that is not a rule name, an empty payload, and a stray key", () => {
    expect(fault(() => parseTerm("rule:Controller")).code).toBe("unknown-rule");
    expect(fault(() => parseTerm("rule:outbound.effects:Ecto.Repo")).code).toBe("unknown-rule");
    for (const text of ["entry:", "outbound:", "rule:"]) expect(fault(() => parseTerm(text)).code, text).toBe("empty");
    expect(fault(() => parseSelector({ entry: { kind: "temporal", why: "x" } })).code).toBe("unknown-key");
    expect(fault(() => parseSelector({ entry: "temporal" })).code).toBe("wrong-type");
    expect(fault(() => parseSelector({ rule: 3 })).code).toBe("wrong-type");
  });

  it("an unknown prefix lists the bare terms too", () => {
    const error = fault(() => parseTerm("entries"));
    expect(error.code).toBe("unknown-term");
    expect(error.message).toContain("entry, outbound");
  });

  it("says which selectors need a file", () => {
    expect(usesBoundaries(parseTerm("kind:method"))).toBe(false);
    expect(usesBoundaries(parseTerm("edge:invocation>outbound"))).toBe(true);
    expect(usesBoundaries(parseSelector({ not: { all: [{ kind: "method" }, { rule: "inbound.operations:main" }] } }))).toBe(true);
  });
});

describe("a rule name holds `:`, `>`, `*` and dots: the term takes the whole remainder (property)", () => {
  const segment = fc.stringMatching(/^[A-Za-z0-9_.*:>]{1,12}$/u);
  const name = fc.oneof(
    fc.tuple(fc.constantFrom("inbound.annotations", "inbound.supertypes", "inbound.types", "inbound.operations", "inbound.entries", "outbound.modules", "outbound.types"), segment).map(([head, key]) => `${head}:${key}`),
    fc
      .tuple(fc.stringMatching(/^[A-Za-z0-9_.*:]{1,12}$/u), fc.stringMatching(/^[A-Za-z0-9_.*:>/]{1,8}$/u))
      .map(([stub, member]) => `outbound.effects:${stub}>${member}`),
  );

  it("parses back from text, alone and nested, and from JSON", () => {
    fc.assert(
      fc.property(name, (rule) => {
        const selector: Selector = { type: "rule", name: rule };
        expect(parseTerm(`rule:${rule}`)).toEqual(selector);
        expect(parseTerm(formatTerm(selector) as string)).toEqual(selector);
        expect(parseTerm(`edge:invocation>rule:${rule}`)).toEqual({ type: "edge", kind: "invocation", to: selector });
        expect(parseTerm(`edge-in:access<rule:${rule}`)).toEqual({ type: "edgeIn", kind: "access", from: selector });
        expect(parseSelector(selectorToJson(selector))).toEqual(selector);
      }),
      { numRuns: 300 },
    );
  });
});

describe("without the file, a boundary term is an error — never an empty match", () => {
  const graph = javaGraph();
  it.each(["entry", "entry:temporal", "outbound", "rule:inbound.operations:main", "edge:invocation>entry"])("%s", (text) => {
    const error = fault(() => compileSelector(parseTerm(text), graph, identityView));
    expect(error.code).toBe("no-boundaries");
    expect(error.message).toContain("--boundaries FILE");
  });

  it("inside not, too: the complement of nothing would be everything", () => {
    expect(fault(() => compileSelector({ type: "not", of: { type: "entry" } }, graph)).code).toBe("no-boundaries");
    expect(fault(() => checkBoundaryTerms(parseTerm("outbound:cache"), undefined)).code).toBe("no-boundaries");
  });

  it("an unknown rule lists the file's rules; one the file holds that found nothing selects nothing", () => {
    const spring = applyBoundaries(graph, table("spring"));
    const error = fault(() => compileSelector(parseTerm("rule:inbound.annotations:Gett"), graph, identityView, { boundaries: spring }));
    expect(error.code).toBe("unknown-rule");
    expect(error.message).toContain("inbound.annotations:GetMapping");
    expect(error.valid).toEqual(spring.boundaries.rules.map((rule) => rule.name));
    const empty = spring.rules.find((count) => count.rows === 0)!;
    expect(empty).toBeDefined();
    expect(compileSelector({ type: "rule", name: empty.rule.name }, graph, identityView, { boundaries: spring }).matchingIds()).toEqual([]);
  });
});

describe.each(FIXTURES)("%s, with its shipped stack table", (_lang, graph, result) => {
  const match = (text: string, view = identityView) => compileSelector(parseTerm(text), graph, view, { boundaries: result }).matchingIds();

  it("entry is every classified row's entity; entry:unclassified the others", () => {
    const classified = ids(result, (row) => row.stimulus !== null, graph);
    const unclassified = ids(result, (row) => row.stimulus === null, graph);
    // Only Elixir's fixture holds a framework entry its table names; every fixture has uncalled operations.
    expect(unclassified.length).toBeGreaterThan(0);
    expect(match("entry")).toEqual(classified);
    expect(match("entry:unclassified")).toEqual(unclassified);
    expect(classified.filter((id) => unclassified.includes(id))).toEqual([]);
  });

  it("entry:KIND is the rows of that kind, and the kinds partition entry", () => {
    const union = new Set<EntityId>();
    for (const kind of STIMULUS_KINDS) {
      const found = match(`entry:${kind}`);
      expect(found).toEqual(ids(result, (row) => row.stimulus === kind, graph));
      for (const id of found) union.add(id);
    }
    expect(sortIds([...union])).toEqual(match("entry"));
  });

  it("rule:NAME is what that rule found, for every rule of the file", () => {
    for (const count of result.rules) {
      const rows = result.rowsOf(count.rule.name);
      const expected = sortIds([...new Set([...rows.entries.map((row) => row.entry), ...rows.outbound.map((row) => row.from)])].filter((id) => graph.has(id)));
      expect(match(`rule:${count.rule.name}`), count.rule.name).toEqual(expected);
    }
  });

  it("composes with every other term and with and/or/not", () => {
    const entries = new Set(match("entry"));
    const methods = new Set(match("trait:TInvocable"));
    const both = compileSelector({ type: "all", of: [{ type: "entry" }, { type: "trait", trait: "TInvocable" }] }, graph, identityView, { boundaries: result }).matchingIds();
    expect(both).toEqual(sortIds([...entries].filter((id) => methods.has(id))));
    const neither = compileSelector({ type: "not", of: { type: "entry" } }, graph, identityView, { boundaries: result }).matchingIds();
    expect(neither.length + entries.size).toBe(graph.ids().length);
    const callers = match("edge:invocation>entry");
    for (const id of callers) expect(graph.outgoing(id).some((edge) => edge.edge === "invocation" && entries.has(edge.to))).toBe(true);
  });

  it("matches inside the view's projection, as every term does", () => {
    for (const view of [declaredOnly, internalOnly]) {
      const kept = match("entry", view);
      expect(kept).toEqual(match("entry").filter((id) => view.entity(graph.entity(id)!, graph)));
    }
  });

  it("outbound is empty here: a stack table has no outbound half", () => {
    expect(match("outbound")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The outbound half, on a hand-built corpus
// ---------------------------------------------------------------------------

const ANCHOR = { file: "lib/app/accounts.ex", span: [1, 1] as [number, number] };
const entity = (id: string, kind: string, traits: readonly string[], extra: Record<string, unknown> = {}): Entity =>
  ({ id, kind, traits: [...traits], name: id.split("/").pop()!.split(".").pop()!, ...extra }) as unknown as Entity;
const call = (from: string, to: string, member?: string): Edge =>
  ({ edge: "invocation", from, to, provenance: "declared", anchor: ANCHOR, ...(member === undefined ? {} : { member }) }) as Edge;

const APP = "java:app";
const ACCOUNTS = `${APP}/Accounts`;
const REPO = "java:Ecto.Repo";
const MAILER = "java:Mailer";
const accounts = buildGraph(
  loadModels({
    ...toyModel(
      [
        entity(APP, "package", ["TNamed", "TModule", "TWithChildren"], { name: "app", isStub: false, definedIn: ["T.java"] }),
        entity(ACCOUNTS, "class", ["TNamed", "TType", "TChildOf"], { parent: APP, isStub: false }),
        ...["create", "fetch", "notify", "pure"].map((name) => entity(`${ACCOUNTS}.${name}`, "method", ["TNamed", "TChildOf", "TInvocable", "TWithInvocations"], { parent: ACCOUNTS, signature: name })),
        entity(REPO, "class", ["TNamed", "TType"], { name: "Ecto.Repo", isStub: true }),
        entity(MAILER, "class", ["TNamed", "TType"], { name: "Mailer", isStub: true }),
      ],
      [call(`${ACCOUNTS}.create`, REPO, "insert/2"), call(`${ACCOUNTS}.fetch`, REPO, "get/2"), call(`${ACCOUNTS}.notify`, MAILER, "deliver/1"), call(`${ACCOUNTS}.pure`, `${ACCOUNTS}.fetch`)],
    ),
    schemaVersion: "1.1.0",
  }).union,
);
const OUTBOUND = applyBoundaries(
  accounts,
  parseBoundaries({
    kind: "codegraph.boundaries/1",
    outbound: { types: { "Ecto.Repo": "database", Mailer: "mail", Nothing: "cache" }, effects: { "Ecto.Repo": { "insert*": "write", "get*": "read" } } },
  }),
);

describe("outbound, outbound:KIND and the outbound rules: the operations that cross", () => {
  const match = (text: string) => compileSelector(parseTerm(text), accounts, identityView, { boundaries: OUTBOUND }).matchingIds();

  it("outbound is every row's `from`, by system kind", () => {
    expect(match("outbound")).toEqual([`${ACCOUNTS}.create`, `${ACCOUNTS}.fetch`, `${ACCOUNTS}.notify`]);
    expect(match("outbound:database")).toEqual([`${ACCOUNTS}.create`, `${ACCOUNTS}.fetch`]);
    expect(match("outbound:mail")).toEqual([`${ACCOUNTS}.notify`]);
    expect(match("outbound:cache")).toEqual([]);
  });

  it("an effect rule is its members' callers; a system rule all of its stub's", () => {
    expect(match("rule:outbound.effects:Ecto.Repo>insert*")).toEqual([`${ACCOUNTS}.create`]);
    expect(match("rule:outbound.types:Ecto.Repo")).toEqual([`${ACCOUNTS}.create`, `${ACCOUNTS}.fetch`]);
    expect(match("rule:outbound.types:Nothing")).toEqual([]);
  });

  it("nests: who calls an operation that reads the database", () => {
    expect(match("edge:invocation>rule:outbound.effects:Ecto.Repo>get*")).toEqual([`${ACCOUNTS}.pure`]);
  });
});
