import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeModelToString, getProfile, readModelFileSync, readModelRecordsSync, type Entity, type Model } from "@codegraph/core";
import {
  STORE_OPEN_OPTIONS,
  createHelperViews,
  directoryModuleIds,
  importModel,
  isDirectoryModule,
  loadSqlite,
  queryStore,
  type QueryResult,
  type SqliteDatabase,
} from "@codegraph/analyzer";
import { formatJson } from "../src/commands/query.js";
import { REPO_ROOT, queryFiles, type QueryFile } from "./plugin-support.js";

/**
 * M27 (PLAN §28.3, §28.7): A DIRECTORY CHANGES NO QUERY'S ANSWER BUT THE TWO
 * THAT REPORT IT. A directory is where a file is written: a module of the
 * model, but no code. So every shipped query, run on the TypeScript fixture as
 * the extractor writes it (8 directories, every file module a child of one)
 * and on the same model with its directories stripped (the pre-M27 shape: no
 * directory entity, no `parent` on what one held), returns the same rows —
 * except `kinds`, which counts the `directory` kind because the model holds
 * it, and `summary`, which counts directory rows of the file table apart from
 * files.
 *
 * The hazard this pins: the climbing queries stopped at "the top of the
 * parent chain", which was a file's module until a file had a parent; without
 * the `directory` stop, a function written straight in a file was charged to
 * `ts:packages#dir`.
 */

const fixture = readModelFileSync(join(REPO_ROOT, "fixtures", "typescript", "expected", "model.jsonl"));

function stripDirectories(model: Model): Model {
  const removed = new Set(model.entities.filter(isDirectoryModule).map((entity) => entity.id));
  const entities = model.entities
    .filter((entity) => !removed.has(entity.id))
    .map((entity) => {
      const parent = (entity as { parent?: string }).parent;
      if (parent === undefined || !removed.has(parent)) return entity;
      const { parent: _dropped, ...rest } = entity as Entity & { parent?: string };
      return { ...rest, traits: entity.traits.filter((trait) => trait !== "TChildOf") } as Entity;
    });
  return { ...model, entities };
}

const scratch = mkdtempSync(join(tmpdir(), "codegraph-plugin-queries-directories-"));
const stores: { with?: SqliteDatabase; without?: SqliteDatabase } = {};
function storeOf(name: string, model: Model): SqliteDatabase {
  const jsonl = join(scratch, `${name}.jsonl`);
  writeFileSync(jsonl, encodeModelToString(model), "utf8");
  importModel(jsonl, join(scratch, `${name}.db`));
  const db = loadSqlite().open(join(scratch, `${name}.db`), { ...STORE_OPEN_OPTIONS, readOnly: true });
  createHelperViews(db);
  return db;
}
beforeAll(() => {
  stores.with = storeOf("with", fixture);
  stores.without = storeOf("without", stripDirectories(fixture));
});
afterAll(() => {
  stores.with?.close();
  stores.without?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** What plugin-queries.test.ts asks the TypeScript fixture, restated: the ids are the same keys in both models. */
const STACK = JSON.stringify({
  annotations: { Audited: "inbound query" },
  supertypes: { LedgerClient: "external event" },
  types: { Basket: "inbound command" },
  operations: { ensure: "framework callback" },
  entries: {},
  conventional: getProfile("ts")?.lexicon?.conventional ?? [],
});
const NO_ROWS = '{"rows":[]}';

function ask(db: SqliteDatabase, cache: Map<string, QueryResult>, name: string): QueryResult {
  const known = cache.get(name);
  if (known !== undefined) return known;
  const saved = (other: string): string => formatJson(ask(db, cache, other));
  const params: Record<string, string | number> = (() => {
    switch (name) {
      case "annotated-with": return { names: '["Audited"]' };
      case "entry-points": return { stack: STACK };
      case "entry-point-kinds": return { inventory: saved("entry-points") };
      case "reach": return { id: "ts:packages%2Forder%2Fsrc%2Freporting.ts/ensure", candidates: 1 };
      case "chains": return { inventory: saved("entry-points"), candidates: 1 };
      case "chain-ranking": return { chains: saved("chains"), hotspots: NO_ROWS };
      case "chain-groups": return { chains: saved("chains"), min: 50 };
      case "shared-types": return { chains: saved("chains") };
      case "residue": return { inventory: saved("entry-points"), activity: NO_ROWS };
      case "chain-position": return { chains: saved("chains"), stdlib: '["<lib>","node:*"]' };
      case "purity": return { stdlib: '["<lib>","node:*"]' };
      default: return {};
    }
  })();
  const file = QUERIES.find((candidate) => candidate.name === name)!;
  // Without the LIMIT: a directory must not reach a row past the cut either.
  const found = queryStore(db, file.statement.replace(/\s+LIMIT \d+;$/, ";"), { params });
  cache.set(name, found);
  return found;
}

const QUERIES: readonly QueryFile[] = queryFiles();
const withCache = new Map<string, QueryResult>();
const withoutCache = new Map<string, QueryResult>();
const answer = (name: string): { with: QueryResult; without: QueryResult } => ({
  with: ask(stores.with!, withCache, name),
  without: ask(stores.without!, withoutCache, name),
});

const REPORTS_DIRECTORIES = ["kinds", "summary"];

describe("a directory changes no shipped query's answer but the two that report it", () => {
  it("the fixture holds directories, and file modules under them (else every case would pass vacuously)", () => {
    expect(directoryModuleIds(stores.with!).size).toBe(8);
    expect(directoryModuleIds(stores.without!).size).toBe(0);
    const directories = directoryModuleIds(stores.with!);
    const modules = queryStore(stores.with!, "SELECT id, parent_id FROM entity WHERE id = module_id").rows;
    const filesUnderOne = modules.filter(([id, parent]) => !directories.has(Number(id)) && directories.has(Number(parent)));
    expect(filesUnderOne).toHaveLength(24);
  });

  it.each(QUERIES.filter((file) => !REPORTS_DIRECTORIES.includes(file.name)).map((file) => [file.name] as const))("%s", (name) => {
    const { with: a, without: b } = answer(name);
    expect(a.columns).toEqual(b.columns);
    expect(a.rows).toEqual(b.rows);
    // And no cell names a directory: its rendered id carries `#dir`.
    expect(a.rows.flat().filter((cell) => typeof cell === "string" && cell.endsWith("#dir"))).toEqual([]);
  });

  it("kinds: the directories, counted as what they are, and the rest unchanged", () => {
    const { with: a, without: b } = answer("kinds");
    expect(a.rows.find((row) => row[0] === "directory")).toEqual(["directory", 8]);
    expect(a.rows.filter((row) => row[0] !== "directory")).toEqual(b.rows);
  });

  it("summary: 24 files and 8 directories, the files the same with or without", () => {
    const { with: a, without: b } = answer("summary");
    expect(a.columns).toEqual(["lang", "entities", "stubs", "edges", "files", "directories"]);
    expect(a.rows).toEqual([["ts", 225, 17, 159, 24, 8]]);
    expect(b.rows).toEqual([["ts", 217, 17, 159, 24, 0]]);
  });
});

/**
 * The same property for `docs/sql-cookbook.md`, whose recipes a person copies:
 * every SELECT returns the same rows with or without directories, but the
 * corpus-at-a-glance one, which counts them. The first two blocks are the
 * views, which both stores already hold (helper-views-docs.test.ts holds the
 * copies equal).
 */
describe("a directory changes no cookbook recipe's answer but the one that counts it", () => {
  const blocks = [...readFileSync(join(REPO_ROOT, "docs", "sql-cookbook.md"), "utf8").matchAll(/```sql\n([\s\S]*?)```/g)]
    .map((match) => match[1]!.trim())
    .filter((block) => !block.startsWith("CREATE"));

  it("finds the recipes, the counting one among them", () => {
    expect(blocks.length).toBeGreaterThan(12);
    expect(blocks.filter((block) => block.includes("AS directories"))).toHaveLength(1);
  });

  it.each(blocks.filter((block) => !block.includes("AS directories")).map((block) => [block.split("\n")[0]!, block] as const))("%s", (_first, block) => {
    // Without the LIMIT, as above: a directory ranked last is still a row.
    const whole = block.replace(/\s+LIMIT \d+;$/, ";");
    const a = queryStore(stores.with!, whole);
    const b = queryStore(stores.without!, whole);
    expect(a.rows).toEqual(b.rows);
  });
});

/**
 * The queries that climb a parent chain say what a directory is in SQL a
 * person can copy: one `directory` CTE, the same text in each, and it is the
 * analyzer's definition (`directoryModuleIds`, PLAN §28.3) — the CTE reads no
 * trait because only a `TModule` carries `definedIn`.
 */
describe("the directory the queries name is the analyzer's", () => {
  const cte = (statement: string): string | undefined => /directory\(id\) AS \([^\n]*\n[\s\S]*?'\/'\),/.exec(statement)?.[0];
  const naming = QUERIES.filter((file) => file.statement.includes("directory(id) AS ("));

  it("one text, in every query that climbs to a top", () => {
    expect(naming.map((file) => file.name)).toEqual(["branching-by-type", "chains", "residue"]);
    expect(new Set(naming.map((file) => cte(file.statement))).size).toBe(1);
  });

  it("selects directoryModuleIds, with directories and without", () => {
    const text = cte(naming[0]!.statement)!.replace(/,$/, "");
    for (const db of [stores.with!, stores.without!]) {
      const ids = queryStore(db, `WITH ${text} SELECT id FROM directory ORDER BY id;`).rows.map((row) => Number(row[0]));
      expect(new Set(ids)).toEqual(directoryModuleIds(db));
    }
  });
});

/**
 * `summary`'s files and directories, counted from the records on every fixture: a row ending with `/` is a directory.
 * The models that write directories (PLAN §28.1, TypeScript since M27a, Python and Elixir since M27e) hold the counts
 * read by hand off their trees under `fixtures/<lang>/src`; the others hold none.
 */
describe("summary counts the file table's two kinds of row on every fixture", () => {
  const LANGS = ["java", "csharp", "typescript", "elixir", "ruby", "python", "unicode"] as const;
  const WITH_DIRECTORIES: Partial<Record<(typeof LANGS)[number], readonly [files: number, directories: number]>> = {
    typescript: [24, 8],
    // config/ lib/ lib/acme_order/ {legacy,pricing,schema}/ test/ test/acme_order/; mix.exs sits at the root.
    elixir: [23, 8],
    // bin/ src/ src/{acme,acme_order,acme_plugins}/ src/acme_order/{_vendor,legacy,orders,pricing}/ tests/ tests/{integration,unit}/;
    // env/, .tox/, vendor/ and __pycache__/ are not read, so no directory of theirs is written.
    python: [51, 12],
  };
  it.each(LANGS)("%s", (lang) => {
    const jsonl = join(REPO_ROOT, "fixtures", lang, "expected", "model.jsonl");
    const paths = [...readModelRecordsSync(jsonl)].flatMap((record) => (record.t === "f" ? [record.path] : []));
    const db = join(scratch, `summary-${lang}.db`);
    importModel(jsonl, db);
    const store = loadSqlite().open(db, { ...STORE_OPEN_OPTIONS, readOnly: true });
    try {
      const summary = QUERIES.find((file) => file.name === "summary")!;
      const [row] = queryStore(store, summary.statement).rows;
      expect(row!.slice(4)).toEqual([paths.filter((path) => !path.endsWith("/")).length, paths.filter((path) => path.endsWith("/")).length]);
      expect(row!.slice(4), "the counts read off the tree").toEqual(WITH_DIRECTORIES[lang] ?? [row![4], 0]);
    } finally {
      store.close();
    }
  });
});
