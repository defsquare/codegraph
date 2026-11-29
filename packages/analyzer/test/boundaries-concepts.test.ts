import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import type { Edge, Entity, EntityId } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import {
  BoundariesError,
  STIMULUS_KINDS,
  SYSTEM_KINDS,
  applyBoundaries,
  entrySeeds,
  parseBoundaries,
  parseRuleName,
  ruleName,
  type BoundaryResult,
  type ConceptProjection,
} from "../src/boundaries/index.js";
import { buildGraph, hasTrait, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { compileSelector, formatTerm, parseSelector, parseTerm, selectorToJson, type Selector } from "../src/selectors.js";
import { csharpGraph, elixirGraph, javaGraph, rubyGraph, toyModel, typescriptGraph } from "./fixture.js";

/**
 * RULES OVER INSIGHTS (PLAN §25.3, last bullet; M24g; `docs/boundaries.md`
 * BD-11): `inbound.concepts` and `outbound.concepts` match the concept label
 * explain's store gave a type. The analyzer reads no store: it is handed a
 * projection (entity id → label) as data, and without one a concept rule is
 * NOT EVALUATED — counted apart from a rule that found nothing.
 */

const KIND = "codegraph.boundaries/1";

function issuesOf(json: unknown): readonly { path: string; message: string; valid: readonly string[] }[] {
  try {
    parseBoundaries(json);
  } catch (error) {
    expect(error).toBeInstanceOf(BoundariesError);
    return (error as BoundariesError).issues;
  }
  throw new Error("expected a BoundariesError");
}

describe("parsing the two maps", () => {
  it("reads a label (spaces kept) to a kind or { kind, why }, last in each half, under HALF.concepts:LABEL", () => {
    const boundaries = parseBoundaries({
      kind: KIND,
      inbound: { types: { "*Controller": "inbound request" }, concepts: { applicationService: "inbound command", "use case": { kind: "inbound query", why: "a reader's label" } } },
      outbound: { modules: { "Ecto.Repo": "database" }, effects: { "Ecto.Repo": { "get*": "read" } }, concepts: { repository: "database" } },
    });
    expect(boundaries.rules.map((rule) => [rule.name, rule.map, rule.key, rule.kind, rule.why])).toEqual([
      ["inbound.types:*Controller", "types", "*Controller", "inbound request", undefined],
      ["inbound.concepts:applicationService", "concepts", "applicationService", "inbound command", undefined],
      ["inbound.concepts:use case", "concepts", "use case", "inbound query", "a reader's label"],
      ["outbound.modules:Ecto.Repo", "modules", "Ecto.Repo", "database", undefined],
      ["outbound.effects:Ecto.Repo>get*", "effects", "Ecto.Repo", "read", undefined],
      ["outbound.concepts:repository", "concepts", "repository", "database", undefined],
    ]);
  });

  it("an unknown kind names the valid ones; a label is exact, so `?` and `[` are no fault; an effect cannot hang on a label", () => {
    const issues = issuesOf({
      kind: KIND,
      inbound: { concepts: { controller: "inbound read", "odd?[x]": "temporal" } },
      outbound: { concepts: { gateway: "queue" }, effects: { gateway: { "send*": "send" } } },
    });
    expect(issues.map((issue) => issue.path)).toEqual(['inbound.concepts["controller"]', 'outbound.effects["gateway"]', 'outbound.concepts["gateway"]']);
    expect(issues[0]!.valid).toEqual(STIMULUS_KINDS);
    expect(issues[2]!.valid).toEqual(SYSTEM_KINDS);
    expect(issues[2]!.message).toContain('unknown system kind "queue"; valid: database, cache');
  });

  it("an empty label is refused, and an M23 stack table has no such key", () => {
    expect(issuesOf({ kind: KIND, outbound: { concepts: { "": "database" } } }).map((issue) => issue.path)).toEqual(['outbound.concepts[""]']);
    expect(issuesOf({ stack: "x", concepts: { repository: "database" } }).map((issue) => issue.path)).toEqual(["concepts"]);
  });

  it("a concept rule's name parses back, whatever the label holds (property)", () => {
    fc.assert(
      fc.property(fc.constantFrom("inbound", "outbound"), fc.string({ minLength: 1 }), (half, label) => {
        expect(parseRuleName(ruleName(half, "concepts", label))).toEqual({ half, map: "concepts", key: label, member: undefined });
      }),
      { numRuns: 300 },
    );
  });
});

describe("a concept rule's name in a selector holds spaces too (property, as M24c's on rule names)", () => {
  const label = fc.stringMatching(/^[A-Za-z0-9_ .*:>-]{1,16}$/u).filter((text) => text.trim() === text);
  it("parses back from text, alone and nested, and from JSON", () => {
    fc.assert(
      fc.property(fc.constantFrom("inbound.concepts", "outbound.concepts"), label, (head, key) => {
        const rule = `${head}:${key}`;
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

// ---------------------------------------------------------------------------
// A hand-built corpus: a controller, a service, a repository interface with no edge
// ---------------------------------------------------------------------------

const at = (file: string, line: number) => ({ file, span: [line, line + 3] as [number, number] });
function entity(id: string, kind: string, traits: readonly string[], extra: Record<string, unknown> = {}): Entity {
  return { id, kind, traits: [...traits], name: id.split("/").pop()!.split(".").pop()!, ...extra } as unknown as Entity;
}
const APP = "java:app";
const typeOf = (id: string, line: number): Entity => entity(id, "class", ["TNamed", "TType", "TChildOf"], { parent: APP, isStub: false, anchor: at(`${id.slice(APP.length + 1)}.java`, line) });
const operationOf = (id: string, parent: string): Entity => entity(id, "method", ["TNamed", "TChildOf", "TInvocable", "TWithInvocations"], { parent, signature: id });
const call = (from: string, to: string, line: number): Edge => ({ edge: "invocation", from, to, provenance: "declared", anchor: at("x.java", line) }) as Edge;

const CONTROLLER = `${APP}/OwnerController`;
const SERVICE = `${APP}/Clinic`;
const REPOSITORY = `${APP}/OwnerRepository`;
const graph: CodeGraph = buildGraph(
  loadModels({
    ...toyModel(
      [
        entity(APP, "package", ["TNamed", "TModule", "TWithChildren"], { name: "app", isStub: false, definedIn: ["T.java"] }),
        typeOf(CONTROLLER, 1),
        operationOf(`${CONTROLLER}.show`, CONTROLLER),
        operationOf(`${CONTROLLER}.list`, CONTROLLER),
        typeOf(SERVICE, 10),
        operationOf(`${SERVICE}.find`, SERVICE),
        operationOf(`${SERVICE}.purge`, SERVICE),
        { ...operationOf(`${SERVICE}.<init>`, SERVICE), kind: "constructor" } as Entity,
        typeOf(REPOSITORY, 20),
        operationOf(`${REPOSITORY}.findById`, REPOSITORY),
      ],
      [call(`${CONTROLLER}.show`, `${SERVICE}.find`, 3), call(`${SERVICE}.find`, `${REPOSITORY}.findById`, 12)],
    ),
    schemaVersion: "1.1.0",
  }).union,
);

const FILE = parseBoundaries({
  kind: KIND,
  inbound: { types: { "*Controller": "inbound request" }, concepts: { controller: "inbound query", applicationService: "inbound command" } },
  outbound: { concepts: { repository: "database", gateway: "http api" } },
});
const PROJECTION: ConceptProjection = new Map([
  [CONTROLLER, "controller"],
  [SERVICE, "applicationService"],
  [REPOSITORY, "repository"],
  // A label no rule names, and an id the model does not hold: neither finds anything.
  [`${APP}/Ghost`, "repository"],
]);

describe("applied with a projection", () => {
  const result = applyBoundaries(graph, FILE, { concepts: PROJECTION });

  it("an inbound concept rule classifies the UNCALLED operations of a labelled type, in a layer of its own placed last; a structural rule that classified one wins", () => {
    expect(result.entries.map((row) => [row.entry, row.layer, row.evidence, row.stimulus, row.rule])).toEqual([
      [`${CONTROLLER}.show`, "type name", "*Controller", "inbound request", "inbound.types:*Controller"],
      [`${CONTROLLER}.list`, "type name", "*Controller", "inbound request", "inbound.types:*Controller"],
      // The service's uncalled operation keeps its unclassified `no caller` row, and the concept row classifies it.
      [`${SERVICE}.purge`, "no caller", null, null, null],
      [`${SERVICE}.purge`, "concept", "applicationService", "inbound command", "inbound.concepts:applicationService"],
    ]);
    const count = (name: string) => result.rules.find((rule) => rule.rule.name === name)!;
    expect([count("inbound.concepts:controller").matched, count("inbound.concepts:controller").rows, count("inbound.concepts:controller").evaluated]).toEqual([2, 0, true]);
    expect(count("inbound.types:*Controller").evaluated).toBe(true);
  });

  it("an outbound concept rule files a labelled corpus type as an adapter with no edge: stub, member, edge and provenance null, `no edge` missing, the type's own anchor", () => {
    expect(result.outbound).toEqual([
      {
        system: "database",
        stub: null,
        member: null,
        effect: null,
        missing: "no edge",
        from: REPOSITORY,
        edge: null,
        provenance: null,
        anchor: at("OwnerRepository.java", 20),
        rule: "outbound.concepts:repository",
        effectRule: null,
      },
    ]);
    expect(result.rowsOf("outbound.concepts:repository").outbound.map((row) => row.from)).toEqual([REPOSITORY]);
    expect(result.rules.find((rule) => rule.rule.name === "outbound.concepts:gateway")).toMatchObject({ matched: 0, rows: 0, evaluated: true });
  });

  it("a called operation of a labelled type is no entry; the classified concept rows seed the slice from the entries", () => {
    expect(result.entries.some((row) => row.entry === `${SERVICE}.find`)).toBe(false);
    expect(result.entries.some((row) => row.entry === `${SERVICE}.<init>`)).toBe(false);
    expect(entrySeeds(graph, result)).toContain(`${SERVICE}.purge`);
    expect(entrySeeds(graph, result)).not.toContain(`${SERVICE}.find`);
  });

  it("the selector terms read the concept rows: rule:, outbound, entry:KIND", () => {
    const matching = (text: string): EntityId[] => {
      const matcher = compileSelector(parseTerm(text), graph, undefined, { boundaries: result });
      return graph.ids().filter((id) => matcher.matches(id));
    };
    expect(matching("rule:outbound.concepts:repository")).toEqual([REPOSITORY]);
    expect(matching("outbound:database")).toEqual([REPOSITORY]);
    expect(matching("entry:inbound command")).toEqual([`${SERVICE}.purge`]);
    expect(matching("entry:unclassified")).toEqual([]);
  });
});

describe("applied without a projection: the concept rules are not evaluated", () => {
  const result = applyBoundaries(graph, FILE);

  it("they find no row and are counted as not evaluated, apart from a rule that found nothing", () => {
    const concepts = result.rules.filter((count) => count.rule.map === "concepts");
    expect(concepts.map((count) => [count.rule.name, count.matched, count.rows, count.evaluated])).toEqual([
      ["inbound.concepts:controller", 0, 0, false],
      ["inbound.concepts:applicationService", 0, 0, false],
      ["outbound.concepts:repository", 0, 0, false],
      ["outbound.concepts:gateway", 0, 0, false],
    ]);
    expect(result.rules.filter((count) => count.rule.map !== "concepts").every((count) => count.evaluated)).toBe(true);
    expect(result.outbound).toEqual([]);
    expect(result.entries.every((row) => row.layer !== "concept")).toBe(true);
  });

  it("a projection given to a file without concept rules changes nothing", () => {
    const plain = parseBoundaries({ kind: KIND, inbound: { types: { "*Controller": "inbound request" } } });
    const without = applyBoundaries(graph, plain);
    const withIt = applyBoundaries(graph, plain, { concepts: PROJECTION });
    expect(withIt.entries).toEqual(without.entries);
    expect(withIt.outbound).toEqual(without.outbound);
    expect(withIt.rules).toEqual(without.rules);
  });
});

describe("an entity a concept classifies is no longer `entry:unclassified`, though its `no caller` row stays", () => {
  it("the row is kept (the report only adds), the term reads the entity", () => {
    const file = parseBoundaries({ kind: KIND, inbound: { concepts: { controller: "inbound query" } } });
    const result = applyBoundaries(graph, file, { concepts: PROJECTION });
    const list = `${CONTROLLER}.list`;
    expect(result.entries.filter((row) => row.entry === list).map((row) => [row.layer, row.stimulus])).toEqual([
      ["no caller", null],
      ["concept", "inbound query"],
    ]);
    const unclassified = compileSelector(parseTerm("entry:unclassified"), graph, undefined, { boundaries: result });
    const classified = compileSelector(parseTerm("entry"), graph, undefined, { boundaries: result });
    expect(unclassified.matches(list)).toBe(false);
    expect(classified.matches(list)).toBe(true);
    // Without the projection, the same entity is unclassified, as before.
    const before = compileSelector(parseTerm("entry:unclassified"), graph, undefined, { boundaries: applyBoundaries(graph, file) });
    expect(before.matches(list)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The property of the M24g row: with and without the projection, the reports
// differ ONLY by the rows a concept rule adds.
// ---------------------------------------------------------------------------

const STACKS = fileURLToPath(new URL("../../../plugin/references/stacks/", import.meta.url));
const table = (name: string): Record<string, unknown> => JSON.parse(readFileSync(`${STACKS}${name}.json`, "utf8")) as Record<string, unknown>;

/** A stack table rewritten as a boundaries file, so it may carry concept rules. */
function withConcepts(stack: Record<string, unknown>, inbound: Record<string, string>, outbound: Record<string, string>): Record<string, unknown> {
  const { stack: name, lang, ...maps } = stack;
  return { kind: KIND, name, lang, inbound: { ...maps, concepts: inbound }, outbound: { modules: { "java.*": "other service" }, concepts: outbound } };
}

const FIXTURES: readonly (readonly [string, CodeGraph, string])[] = [
  ["java", javaGraph(), "spring"],
  ["csharp", csharpGraph(), "aspnet"],
  ["typescript", typescriptGraph(), "nestjs"],
  ["elixir", elixirGraph(), "phoenix"],
  ["ruby", rubyGraph(), "rails"],
];
const LABELS = ["repository", "applicationService", "aggregate", "notDomain", "infrastructure service"] as const;

/** `sub` is `full` with rows inserted: every row of `sub` present, unchanged, in the same relative order. */
function isSubsequence<T>(sub: readonly T[], full: readonly T[]): { readonly ok: boolean; readonly added: readonly T[] } {
  const added: T[] = [];
  let i = 0;
  for (const row of full) {
    if (i < sub.length && JSON.stringify(sub[i]) === JSON.stringify(row)) i += 1;
    else added.push(row);
  }
  return { ok: i === sub.length, added };
}

describe("with and without the store, a report differs only by the rows a concept rule adds (property, the five fixtures)", () => {
  it.each(FIXTURES)("%s", (_lang, fixture, stack) => {
    const types = fixture
      .ids()
      .filter((id) => !fixture.isStub(id) && hasTrait(fixture.entity(id)!, "TType"))
      .slice(0, 60);
    const label = fc.constantFrom(...LABELS);
    const kinds = fc.record({ inbound: fc.dictionary(label, fc.constantFrom(...STIMULUS_KINDS), { maxKeys: 3 }), outbound: fc.dictionary(label, fc.constantFrom(...SYSTEM_KINDS), { maxKeys: 3 }) });
    const projection = fc.array(fc.tuple(fc.constantFrom(...types), label), { maxLength: 25 });
    let added = 0;
    fc.assert(
      fc.property(kinds, projection, ({ inbound, outbound }, pairs) => {
        const boundaries = parseBoundaries(withConcepts(table(stack), inbound, outbound));
        const without: BoundaryResult = applyBoundaries(fixture, boundaries);
        const withIt: BoundaryResult = applyBoundaries(fixture, boundaries, { concepts: new Map(pairs) });
        const entries = isSubsequence(without.entries, withIt.entries);
        const out = isSubsequence(without.outbound, withIt.outbound);
        expect(entries.ok).toBe(true);
        expect(out.ok).toBe(true);
        added += entries.added.length + out.added.length;
        expect(entries.added.every((row) => row.layer === "concept" && row.rule?.startsWith("inbound.concepts:"))).toBe(true);
        expect(out.added.every((row) => row.edge === null && row.rule.startsWith("outbound.concepts:"))).toBe(true);
        // Every structural rule counts the same; a concept rule is evaluated with the store only.
        for (const [i, count] of without.rules.entries()) {
          const other = withIt.rules[i]!;
          if (count.rule.map === "concepts") expect([count.evaluated, other.evaluated]).toEqual([false, true]);
          else expect(other).toEqual(count);
        }
      }),
      { numRuns: 25 },
    );
    // Not vacuous: the runs did add concept rows.
    expect(added).toBeGreaterThan(0);
  });
});
