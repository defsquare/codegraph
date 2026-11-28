import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import {
  REACH_INFERENCES,
  STIMULUS_KINDS,
  STORE_OPEN_OPTIONS,
  applyBoundaries,
  buildGraph,
  createHelperViews,
  hydrateModel,
  importModel,
  loadDecodedModels,
  loadModels,
  loadSqlite,
  parseBoundariesText,
  queryStore,
  reach,
  type CodeGraph,
  type ReachInference,
  type SqliteDatabase,
} from "@codegraph/analyzer";
import { REPO_ROOT, pluginFiles, queryFiles, readDoc, readPlugin } from "./plugin-support.js";

/**
 * THE BOUNDARY REPORTS EQUAL M23'S QUERY FILES (PLAN §25.7, M24b).
 *
 * `applyBoundaries` and `reach` are a second implementation of
 * `entry-points.sql` and `reach.sql`, in TypeScript over a graph, so that the
 * reports run on a model read from `model.jsonl` as well as from the store.
 * Two implementations drift unless one is held to the other: on each fixture
 * with a stack table, with the shipped table and with the page's own table
 * (which exercises all five layers), every row of the statement is a row of
 * the report, in the statement's order; and the slice from every entry point,
 * on each inference, is the statement's slice.
 */

const KINDS = (() => {
  const page = readDoc("discover/stimuli.md");
  return [...page.slice(page.indexOf("| Stimulus | What it is"), page.indexOf("Five tables ship")).matchAll(/^\| `([a-z ]+)` \|/gm)].map((match) => match[1]!);
})();

const FIXTURE: Readonly<Record<string, string>> = { java: "java", csharp: "csharp", ts: "typescript", ex: "elixir", rb: "ruby" };
const TABLES = pluginFiles("references/stacks").map((path) => ({ path, text: readPlugin(path), lang: (JSON.parse(readPlugin(path)) as { lang: string }).lang }));

/** The page's example table (`discover/stimuli.md`), plus an id the model does not declare. */
const PAGE_TABLE = JSON.stringify({
  annotations: { Audited: "inbound command" },
  supertypes: { LedgerClient: "external event" },
  types: { "*Service": "inbound command" },
  operations: { running: "temporal" },
  conventional: ["toString", "equals", "hashCode", "compareTo", "main"],
  entries: { "java:com.acme.order/Notifications.notifyShipped(com.acme.order.Order)": "internal event", "java:com.acme.order/Nowhere.run()": "inbound command" },
});

/** Ids a person names that a stronger layer already found: the statement drops the `by hand` row, or the `type name` one. */
const OVERLAPS = JSON.stringify({
  supertypes: { LedgerClient: "external event" },
  types: { "*Service": "inbound command" },
  entries: {
    "java:com.acme.order.adapter/LedgerAdapter.post(java.lang.Object)": "internal event",
    "java:com.acme.order/OrderService.bill(com.acme.order.Order)": "inbound query",
  },
});

/** Patterns over dotted Elixir names: a `*` crosses the dots, as SQLite's GLOB does. */
const DOTTED = JSON.stringify({ types: { "*Stock": "internal event", "AcmeOrder.*": "inbound request", "*.Pricing.*": "framework callback" } });

const CASES = [
  ...TABLES.map((table) => ({ name: table.path.slice("references/stacks/".length), fixture: FIXTURE[table.lang]!, text: table.text })),
  { name: "the page's table", fixture: "java", text: PAGE_TABLE },
  { name: "entries a stronger layer finds", fixture: "java", text: OVERLAPS },
  { name: "dotted patterns", fixture: "elixir", text: DOTTED },
];

const statement = (name: string): string => queryFiles().find((file) => file.name === name)!.statement;
const ENTRY_POINTS = statement("entry-points");
const REACH = statement("reach");
/** `reach.sql` without its last inference: the candidates, no dispatch. */
const REACH_NO_DISPATCH = (() => {
  const start = REACH.indexOf("  UNION\n  -- candidates: a call may run the operation of the same name");
  const end = REACH.indexOf("),\nreach(ref, depth)");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return REACH.slice(0, start) + REACH.slice(end);
})();

const scratch = mkdtempSync(join(tmpdir(), "codegraph-boundaries-oracle-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Opened {
  readonly db: SqliteDatabase;
  /** The graph from the `.jsonl`, and the graph hydrated from the store: the two sources a report reads. */
  readonly fromFile: CodeGraph;
  readonly fromStore: CodeGraph;
}

const opened = new Map<string, Opened>();
function open(fixture: string): Opened {
  const cached = opened.get(fixture);
  if (cached !== undefined) return cached;
  const model = join(REPO_ROOT, "fixtures", fixture, "expected", "model.jsonl");
  const store = join(scratch, `${fixture}.db`);
  importModel(model, store);
  const db = loadSqlite().open(store, { ...STORE_OPEN_OPTIONS, readOnly: true });
  createHelperViews(db);
  const result = {
    db,
    fromFile: buildGraph(loadModels(readModelFileSync(model)).union),
    fromStore: buildGraph(loadDecodedModels([hydrateModel(db)]).union),
  };
  opened.set(fixture, result);
  return result;
}
afterAll(() => {
  for (const { db } of opened.values()) db.close();
});

const parseArguments = (value: unknown): unknown => (value === null ? null : JSON.parse(String(value)));

describe("the vocabularies", () => {
  it("the eight kinds of stimulus are the page's", () => {
    expect(STIMULUS_KINDS).toEqual(KINDS);
  });
});

describe.each(CASES)("$name on fixtures/$fixture", ({ fixture, text }) => {
  const sqlRows = () => queryStore(open(fixture).db, ENTRY_POINTS, { params: { stack: text } }).rows;
  const boundaries = parseBoundariesText(text);

  it("the inventory is the rows of entry-points.sql, in its order: entities, kinds, layers, evidence, stimuli, calls", () => {
    const expected = sqlRows().map((row) => [row[0], row[1], row[2], row[3], row[4], Number(row[5])]);
    expect(expected.length).toBeGreaterThan(0);
    for (const graph of [open(fixture).fromFile, open(fixture).fromStore]) {
      const result = applyBoundaries(graph, boundaries);
      expect(result.entries.map((row) => [row.entry, row.kind, row.layer, row.evidence, row.stimulus, row.calls])).toEqual(expected);
    }
  });

  it("each row's annotation arguments are the statement's", () => {
    const expected = sqlRows().map((row) => JSON.stringify([row[0], row[3], parseArguments(row[6])])).sort();
    const result = applyBoundaries(open(fixture).fromFile, boundaries);
    expect(result.entries.map((row) => JSON.stringify([row.entry, row.evidence, row.arguments])).sort()).toEqual(expected);
  });

  it("a row carries a rule exactly when it carries a stimulus, and the rule's own word", () => {
    const result = applyBoundaries(open(fixture).fromFile, boundaries);
    const byName = new Map(boundaries.rules.map((rule) => [rule.name, rule]));
    for (const row of result.entries) {
      expect(row.rule === null).toBe(row.stimulus === null);
      if (row.rule !== null) expect(byName.get(row.rule)?.kind).toBe(row.stimulus);
    }
  });
});

describe.each(Object.values(FIXTURE))("reach on fixtures/%s", (fixture) => {
  /** Every entity a table finds, the unclassified included: the seeds the page walks from, one at a time. */
  const seeds = (): readonly string[] => {
    const table = TABLES.find((entry) => FIXTURE[entry.lang] === fixture)!;
    const rows = applyBoundaries(open(fixture).fromFile, parseBoundariesText(table.text)).entries;
    return [...new Set(rows.map((row) => row.entry))].sort();
  };

  it.each(REACH_INFERENCES)("on %s, the slice from every entry point is reach.sql's, depth for depth", (via: ReachInference) => {
    const { db, fromFile, fromStore } = open(fixture);
    const sql = via === "candidates" ? REACH_NO_DISPATCH : REACH;
    const list = seeds();
    expect(list.length).toBeGreaterThan(3);
    for (const id of list) {
      const expected = queryStore(db, sql, { params: { id, candidates: via === "facts" ? 0 : 1 } }).rows.map((row) => [row[0], Number(row[1]) === 1, Number(row[2])]);
      for (const graph of [fromFile, fromStore]) {
        const rows = reach(graph, [id], { via, maxDepth: 20 }).rows.map((row) => [row.id, row.external, row.depth]);
        expect(rows, `${fixture} ${via} ${id}`).toEqual(expected);
      }
    }
  });

  it("the three inferences only ever add: facts ⊆ candidates ⊆ dispatch, with no unit moved further away", () => {
    const { fromFile } = open(fixture);
    for (const id of seeds()) {
      const [facts, candidates, dispatch] = REACH_INFERENCES.map((via) => reach(fromFile, [id], { via }));
      for (const [smaller, larger] of [[facts!, candidates!], [candidates!, dispatch!]] as const) {
        for (const row of smaller.rows) expect(larger.distance(row.id)! <= row.depth, `${id} ${row.id}`).toBe(true);
      }
    }
  });
});
