import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelFileSync, type EntityId, type Model } from "@codegraph/core";

import { buildGraph, hasTrait, type CodeGraph } from "../src/graph.js";
import { loadDecodedModels, loadModels } from "../src/load.js";
import {
  containingDirectory,
  containingModule,
  foldGraph,
  foldLevelLabel,
  isDirectoryModule,
  type FoldedGraph,
  type FoldOptions,
} from "../src/fold.js";
import { composeViews, declaredOnly, identityView, internalOnly, provenanceOnly, type View } from "../src/views.js";
import { couplingToJson, cyclesToJson, foldedGraphToJson, toJsonString } from "../src/exports/json.js";
import { couplingToCsv, cyclesToCsv, foldedGraphToCsv } from "../src/exports/csv.js";
import { toDot } from "../src/exports/dot.js";
import { toPlantUml } from "../src/exports/plantuml.js";
import { coupling } from "../src/metrics/coupling.js";
import { cycles } from "../src/metrics/cycles.js";
import { importModel, openStore } from "../src/store/import.js";
import { foldFromStore } from "../src/store/fold-sql.js";
import type { SqliteDatabase } from "../src/store/sqlite.js";
import {
  cls,
  dirEdge,
  dirId,
  directory,
  fileId,
  fileModule,
  invocable,
  stubFunction,
  stubModule,
  treeModel,
  treeShapeArb,
  tsModel,
} from "./directory-model.js";

/**
 * M27b (PLAN §28.3): the THIRD fold level. An entity folds to the directory its
 * file is written in, or with `depth: N` to that directory's ancestor N
 * directories below the root; a file at the root folds to its own module and a
 * stub to its stub module. In memory (`foldGraph`) and in SQL (`foldFromStore`),
 * held equal on every fixture at every depth.
 *
 *   main.ts                     a file at the root: function main()
 *   a/                          depth 1, holds no file directly
 *     b/                        depth 2
 *       b1.ts                   class B1 { m() }
 *       b2.ts                   function f()
 *       c/                      depth 3 (the deepest)
 *         c1.ts                 function g()
 *     d/                        depth 2
 *       d1.ts                   class D1
 *   lodash                      a stub module: function chunk
 *
 *   e1 import     main.ts → b1.ts        e5 invocation g → D1
 *   e2 import     b1.ts → b2.ts          e6 invocation main → chunk
 *   e3 invocation B1.m → f               e7 reference  D1 → B1
 *   e4 invocation f → g                  e8 invocation B1.m → chunk
 */

const A = dirId("a");
const AB = dirId("a/b");
const ABC = dirId("a/b/c");
const AD = dirId("a/d");
const MAIN = fileId("main.ts");
const LODASH = fileId("lodash");
const B1F = "a/b/b1.ts";
const B2F = "a/b/b2.ts";
const C1F = "a/b/c/c1.ts";
const D1F = "a/d/d1.ts";

const B1 = `${fileId(B1F)}/B1`;
const B1M = `${fileId(B1F)}/B1.m`;
const F = `${fileId(B2F)}/f`;
const G = `${fileId(C1F)}/g`;
const D1 = `${fileId(D1F)}/D1`;
const MAINFN = `${MAIN}/main`;
const CHUNK = `${LODASH}/chunk`;

function handModel(): Model {
  return tsModel(
    [
      directory("a"),
      directory("a/b", A),
      directory("a/b/c", AB),
      directory("a/d", A),
      fileModule("main.ts"),
      invocable("main.ts", "main"),
      fileModule(B1F, AB),
      cls(B1F, "B1"),
      invocable(B1F, "m", "B1"),
      fileModule(B2F, AB),
      invocable(B2F, "f"),
      fileModule(C1F, ABC),
      invocable(C1F, "g"),
      fileModule(D1F, AD),
      cls(D1F, "D1"),
      stubModule("lodash"),
      stubFunction("lodash", "chunk"),
    ],
    [
      dirEdge("import", MAIN, fileId(B1F), "declared", "main.ts", 1),
      dirEdge("import", fileId(B1F), fileId(B2F), "declared", B1F, 1),
      dirEdge("invocation", B1M, F, "declared", B1F, 6),
      dirEdge("invocation", F, G, "declared", B2F, 6),
      dirEdge("invocation", G, D1, "derived", C1F, 6),
      dirEdge("invocation", MAINFN, CHUNK, "declared", "main.ts", 6),
      dirEdge("reference", D1, B1, "declared", D1F, 4),
      dirEdge("invocation", B1M, CHUNK, "declared", B1F, 7),
    ],
  );
}

const handGraph = (): CodeGraph => buildGraph(loadModels(handModel(), { sources: ["demo"] }).union);

type Pair = readonly [from: string, to: string, count: number];
const pairs = (folded: FoldedGraph): Pair[] => folded.edges.map((edge) => [edge.from, edge.to, edge.count] as const);
const memberCounts = (folded: FoldedGraph): Record<string, number> =>
  Object.fromEntries(folded.nodes.map((node) => [node.id, node.members]));
const sorted = (ids: readonly string[]): string[] => [...ids].sort();

describe("the directory level, by hand", () => {
  const graph = handGraph();

  it("without a depth, folds each entity to its file's own directory", () => {
    const folded = foldGraph(graph, { level: "directory" });
    expect(folded.level).toBe("directory");
    expect("depth" in folded).toBe(false);
    // `a` holds no file: it is no node. A directory is never a member, so the
    // five members of a/b are b1.ts, B1, B1.m, b2.ts and f.
    expect(memberCounts(folded)).toEqual({ [AB]: 5, [ABC]: 2, [AD]: 2, [MAIN]: 2, [LODASH]: 2 });
    expect(folded.node(AB)).toMatchObject({ kind: "directory", name: "a/b", isStub: false });
    expect(folded.node(LODASH)).toMatchObject({ kind: "module", isStub: true });
    expect(sorted(folded.nodes.map((n) => n.id))).toEqual(folded.nodes.map((n) => n.id));
    expect(pairs(folded)).toEqual(
      ([
        [AB, AB, 2], // e2, e3: two files of one directory, a self-loop
        [AB, ABC, 1], // e4
        [AB, LODASH, 1], // e8
        [ABC, AD, 1], // e5
        [AD, AB, 1], // e7
        [MAIN, AB, 1], // e1
        [MAIN, LODASH, 1], // e6
      ] as Pair[]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : 1)),
    );
    expect(folded.edges.filter((e) => e.selfLoop).map((e) => e.from)).toEqual([AB]);
    expect(folded.diagnostics).toEqual({ unfoldableEntities: [], droppedEdges: 0, foldedEdges: 8 });
  });

  it("at depth 1, folds everything under `a` onto `a`", () => {
    const folded = foldGraph(graph, { level: "directory", depth: 1 });
    expect(folded.depth).toBe(1);
    expect(memberCounts(folded)).toEqual({ [A]: 9, [MAIN]: 2, [LODASH]: 2 });
    expect(pairs(folded)).toEqual([
      [A, A, 5], // e2, e3, e4, e5, e7
      [A, LODASH, 1],
      [MAIN, A, 1],
      [MAIN, LODASH, 1],
    ]);
    expect(folded.diagnostics.foldedEdges).toBe(8);
  });

  it("at depth 2, folds c onto b and leaves d", () => {
    const folded = foldGraph(graph, { level: "directory", depth: 2 });
    expect(memberCounts(folded)).toEqual({ [AB]: 7, [AD]: 2, [MAIN]: 2, [LODASH]: 2 });
    expect(pairs(folded)).toEqual([
      [AB, AB, 3], // e2, e3, e4
      [AB, AD, 1], // e5
      [AB, LODASH, 1],
      [AD, AB, 1],
      [MAIN, AB, 1],
      [MAIN, LODASH, 1],
    ]);
  });

  it("at the deepest depth and past it, equals the fold without a depth", () => {
    const none = foldGraph(graph, { level: "directory" });
    for (const depth of [3, 4, 50]) {
      const folded = foldGraph(graph, { level: "directory", depth });
      expect(folded.depth).toBe(depth);
      expect(folded.nodes).toEqual(none.nodes);
      expect(folded.edges).toEqual(none.edges);
      expect(folded.diagnostics).toEqual(none.diagnostics);
    }
  });

  it("drops the directory self-loops under dropSelfLoops, and only those", () => {
    const folded = foldGraph(graph, { level: "directory", depth: 1, dropSelfLoops: true });
    expect(pairs(folded)).toEqual([
      [A, LODASH, 1],
      [MAIN, A, 1],
      [MAIN, LODASH, 1],
    ]);
    expect(folded.diagnostics).toEqual({ unfoldableEntities: [], droppedEdges: 0, foldedEdges: 3 });
  });

  it("under internalOnly, loses the stub module; its function cannot be placed, as at module level", () => {
    // `chunk` is no stub (only a type or a module carries isStub), so the view
    // keeps it while it excludes its container: unfoldable, and e6, e8 dropped.
    const folded = foldGraph(graph, { level: "directory", view: internalOnly });
    expect(memberCounts(folded)).toEqual({ [AB]: 5, [ABC]: 2, [AD]: 2, [MAIN]: 2 });
    expect(folded.diagnostics).toEqual({ unfoldableEntities: [CHUNK], droppedEdges: 2, foldedEdges: 6 });
    expect(foldGraph(graph, { level: "module", view: internalOnly }).diagnostics).toEqual(folded.diagnostics);
  });

  it("under declaredOnly, loses the derived edge g → D1", () => {
    const folded = foldGraph(graph, { level: "directory", view: declaredOnly });
    expect(pairs(folded).find(([from, to]) => from === ABC && to === AD)).toBeUndefined();
    expect(folded.diagnostics.foldedEdges).toBe(7);
  });

  it("exposes the container rule as containingDirectory", () => {
    expect(containingDirectory(graph, B1M)).toBe(AB);
    expect(containingDirectory(graph, B1M, 1)).toBe(A);
    expect(containingDirectory(graph, G, 2)).toBe(AB);
    expect(containingDirectory(graph, G, 9)).toBe(ABC);
    expect(containingDirectory(graph, MAINFN)).toBe(MAIN);
    expect(containingDirectory(graph, MAINFN, 1)).toBe(MAIN);
    expect(containingDirectory(graph, CHUNK, 1)).toBe(LODASH);
    // A directory's own container is itself (or its ancestor at a depth).
    expect(containingDirectory(graph, ABC)).toBe(ABC);
    expect(containingDirectory(graph, ABC, 1)).toBe(A);
    // The module fold does not move: the nearest module of anything in a file is the file.
    expect(containingModule(graph, B1M)).toBe(fileId(B1F));
  });
});

describe("what the directory level refuses and survives", () => {
  const graph = handGraph();

  it("throws a RangeError naming a depth that is not an integer >= 1", () => {
    for (const depth of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => foldGraph(graph, { level: "directory", depth }), String(depth)).toThrow(RangeError);
      expect(() => foldGraph(graph, { level: "directory", depth }), String(depth)).toThrow(String(depth));
      expect(() => containingDirectory(graph, B1M, depth), String(depth)).toThrow(RangeError);
    }
  });

  it("throws a RangeError for a depth given at another level", () => {
    for (const level of ["type", "module"] as const) {
      expect(() => foldGraph(graph, { level, depth: 2 })).toThrow(RangeError);
      expect(() => foldGraph(graph, { level, depth: 2 })).toThrow(/2/);
    }
  });

  it("an entity with no module is unfoldable, as at module level", () => {
    const orphan = { id: "ts:x%2Fy.ts/Ghost", kind: "class", traits: ["TNamed", "TType"], name: "Ghost", isStub: true } as never;
    const model = handModel();
    const g = buildGraph(loadModels({ ...model, entities: [...model.entities, orphan] }, { sources: ["demo"] }).union);
    for (const depth of [undefined, 1]) {
      const options: FoldOptions = depth === undefined ? { level: "directory" } : { level: "directory", depth };
      expect(foldGraph(g, options).diagnostics.unfoldableEntities).toEqual(["ts:x%2Fy.ts/Ghost"]);
    }
    expect(containingDirectory(g, "ts:x%2Fy.ts/Ghost")).toBeUndefined();
  });

  it("terminates on a malformed parent cycle between directories", () => {
    // p ⇄ q: neither has a depth. Without a depth each is its own container;
    // with one, what is under them has no ancestor at that depth: unfoldable.
    const p = { ...directory("p"), parent: dirId("q"), traits: ["TNamed", "TModule", "TWithChildren", "TChildOf"] } as never;
    const q = directory("q", dirId("p"));
    const model = tsModel([p, q, fileModule("p/x.ts", dirId("p")), invocable("p/x.ts", "h")], []);
    const g = buildGraph(loadModels(model, { sources: ["demo"] }).union);
    const none = foldGraph(g, { level: "directory" });
    expect(memberCounts(none)).toEqual({ [dirId("p")]: 2 });
    expect(containingDirectory(g, `${fileId("p/x.ts")}/h`)).toBe(dirId("p"));
    const deep = foldGraph(g, { level: "directory", depth: 1 });
    expect(deep.nodes).toEqual([]);
    expect(deep.diagnostics.unfoldableEntities).toEqual(sorted([fileId("p/x.ts"), `${fileId("p/x.ts")}/h`]));
    expect(containingDirectory(g, `${fileId("p/x.ts")}/h`, 1)).toBeUndefined();
    // The SQL fixpoints never resolve a cycle either: the same answer.
    const { db, graph: decoded } = storeOfModel("cycle-dirs", model);
    try {
      expectTwin(db, decoded, "cycle-dirs", [undefined, 1, 2]);
    } finally {
      db.close();
    }
  });

  it("terminates on a parent cycle that passes through a non-directory", () => {
    // r → x.ts → r: the directory r is its own nearest directory above itself.
    const r = { ...directory("r"), parent: fileId("r/x.ts"), traits: ["TNamed", "TModule", "TWithChildren", "TChildOf"] } as never;
    const model = tsModel([r, fileModule("r/x.ts", dirId("r")), invocable("r/x.ts", "h")], []);
    const g = buildGraph(loadModels(model, { sources: ["demo"] }).union);
    expect(memberCounts(foldGraph(g, { level: "directory" }))).toEqual({ [dirId("r")]: 2 });
    expect(foldGraph(g, { level: "directory", depth: 3 }).nodes).toEqual([]);
    const { db, graph: decoded } = storeOfModel("cycle-through-file", model);
    try {
      expectTwin(db, decoded, "cycle-through-file", [undefined, 1, 3]);
    } finally {
      db.close();
    }
  });
});

/* ------------------------------------------------------------------------ */
/* Every fixture, both forms.                                                */
/* ------------------------------------------------------------------------ */

const FIXTURES = ["java", "csharp", "typescript", "elixir", "ruby", "python", "unicode"] as const;
const fixturePath = (name: string): string =>
  fileURLToPath(new URL(`../../../fixtures/${name}/expected/model.jsonl`, import.meta.url));

const scratch = mkdtempSync(join(tmpdir(), "codegraph-directory-fold-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Corpus {
  readonly name: string;
  readonly graph: CodeGraph;
  readonly path: string;
  db?: SqliteDatabase;
}

const corpora: Corpus[] = FIXTURES.map((name) => {
  const path = fixturePath(name);
  return { name, path, graph: buildGraph(loadDecodedModels([readModelFileSync(path)]).union) };
});
afterAll(() => {
  for (const corpus of corpora) corpus.db?.close();
});

function storeFor(corpus: Corpus): SqliteDatabase {
  corpus.db ??= openStore(importModel(corpus.path, join(scratch, `${corpus.name}.db`)).path);
  return corpus.db;
}

function storeOfModel(name: string, model: Model): { db: SqliteDatabase; graph: CodeGraph } {
  const path = join(scratch, `${name}.jsonl`);
  writeFileSync(path, encodeModelToString(model), "utf8");
  const db = openStore(importModel(path, join(scratch, `${name}.db`)).path);
  return { db, graph: buildGraph(loadDecodedModels([model]).union) };
}

/** The deepest directory's depth, counted on the `parent` chain by hand (never off the path). */
function deepest(graph: CodeGraph): number {
  let max = 0;
  for (const id of graph.ids()) {
    if (!isDirectoryModule(graph.entity(id)!)) continue;
    let depth = 0;
    for (let cursor: EntityId | undefined = id; cursor !== undefined; cursor = graph.parentOf(cursor)) {
      const entity = graph.entity(cursor);
      if (entity !== undefined && isDirectoryModule(entity)) depth += 1;
    }
    max = Math.max(max, depth);
  }
  return max;
}

/** `undefined` (no depth) and every depth from 1 to one past the deepest directory. */
const depthsOf = (graph: CodeGraph): (number | undefined)[] => [
  undefined,
  ...Array.from({ length: deepest(graph) + 1 }, (_, i) => i + 1),
];

const at = (depth: number | undefined, rest: Omit<FoldOptions, "level" | "depth"> = {}): FoldOptions =>
  depth === undefined ? { level: "directory", ...rest } : { level: "directory", depth, ...rest };

/** The folded graph as bytes, with its level and depth taken out. */
function bytesBelowLevel(folded: FoldedGraph): string {
  const { level: _level, depth: _depth, ...rest } = foldedGraphToJson(folded) as ReturnType<typeof foldedGraphToJson> & { depth?: number };
  return toJsonString(rest);
}

const VIEWS: [string, View][] = [
  ["all", identityView],
  ["internalOnly", internalOnly],
  ["declaredOnly", declaredOnly],
  ["internalOnly+declaredOnly", composeViews(internalOnly, declaredOnly)],
  ["provenance", provenanceOnly("declared", "derived")],
];

describe("the TypeScript fixture, folded by directory", () => {
  const graph = corpora.find((c) => c.name === "typescript")!.graph;

  /**
   * Counted by hand from `fixtures/typescript/src` (`find -type f`), the files
   * the extractor reads (package.json and tsconfig.json are not corpus files):
   *
   *   legacy/                     depth 1: acme-report.ts, acme.ts
   *   packages/                   depth 1: no file
   *     order/                    depth 2: no corpus file
   *       src/                    depth 3: 19 files
   *         legacy/               depth 4: list.ts
   *         ui/                   depth 4: order-table.tsx
   *     pricing/                  depth 2: no file
   *       src/                    depth 3: index.ts
   *
   * and four modules outside every directory, each its own node: the stubs
   * `<lib>`, `<unresolved>`, `@megacorp/ledger`, and the ambient
   * `declare module "legacy-lib"` (not a stub). No file sits at the root.
   */
  const OUTSIDE = ["ts:<lib>", "ts:<unresolved>", "ts:@megacorp%2Fledger", "ts:legacy-lib"];
  const dirs = (ids: string[]): string[] => ids.map((path) => dirId(path));

  const expected: [number | undefined, string[]][] = [
    [undefined, dirs(["legacy", "packages/order/src", "packages/order/src/legacy", "packages/order/src/ui", "packages/pricing/src"])],
    [1, dirs(["legacy", "packages"])],
    [2, dirs(["legacy", "packages/order", "packages/pricing"])],
    [3, dirs(["legacy", "packages/order/src", "packages/pricing/src"])],
    [4, dirs(["legacy", "packages/order/src", "packages/order/src/legacy", "packages/order/src/ui", "packages/pricing/src"])],
    [5, dirs(["legacy", "packages/order/src", "packages/order/src/legacy", "packages/order/src/ui", "packages/pricing/src"])],
  ];

  it("has 8 directories, the deepest at depth 4 (else the cases below say nothing)", () => {
    expect(graph.ids().filter((id) => isDirectoryModule(graph.entity(id)!))).toHaveLength(8);
    expect(deepest(graph)).toBe(4);
  });

  for (const [depth, directories] of expected) {
    it(`has ${directories.length} directory nodes + 4 outside at depth ${depth ?? "none"}`, () => {
      const folded = foldGraph(graph, at(depth));
      expect(folded.nodes.map((n) => n.id).sort()).toEqual([...directories, ...OUTSIDE].sort());
      const inside = foldGraph(graph, at(depth, { view: internalOnly }));
      expect(inside.nodes.map((n) => n.id).sort()).toEqual([...directories, "ts:legacy-lib"].sort());
    });
  }

  it("folds the 24 file modules into their directories: 2 + 19 + 1 + 1 + 1", () => {
    const folded = foldGraph(graph, { level: "directory" });
    const files = new Map<string, number>();
    for (const id of graph.ids()) {
      const entity = graph.entity(id)!;
      if (isDirectoryModule(entity) || graph.parentOf(id) === undefined) continue;
      const parent = graph.entity(graph.parentOf(id)!)!;
      if (!isDirectoryModule(parent)) continue;
      const container = containingDirectory(graph, id)!;
      expect(folded.node(container)).toBeDefined();
      files.set(container, (files.get(container) ?? 0) + 1);
    }
    expect(Object.fromEntries(files)).toEqual({
      [dirId("legacy")]: 2,
      [dirId("packages/order/src")]: 19,
      [dirId("packages/order/src/legacy")]: 1,
      [dirId("packages/order/src/ui")]: 1,
      [dirId("packages/pricing/src")]: 1,
    });
  });
});

describe("the Elixir fixture, folded by directory", () => {
  const graph = corpora.find((c) => c.name === "elixir")!.graph;

  /**
   * Counted by hand from `fixtures/elixir/src` (`find -type f`): 23 corpus files,
   * every `.ex` and `.exs` (PLAN §28.1, M27e):
   *
   *   config/                     depth 1: config.exs
   *   lib/                        depth 1: no file
   *     acme_order/               depth 2: 14 files (application … two_modules, pricing.ex included)
   *       legacy/                 depth 3: atom_module.ex, broken.ex
   *       pricing/                depth 3: premium.ex, standard.ex
   *       schema/                 depth 3: line.ex
   *   test/                       depth 1: test_helper.exs
   *     acme_order/               depth 2: order_test.exs
   *
   * and three modules outside every directory, each its own node: `mix.exs`, the
   * one file at the root, and the stubs `<otp>` and `<deps>`.
   */
  const OUTSIDE = ["ex:mix.exs", "ex:<otp>", "ex:<deps>"];
  const dirs = (paths: string[]): string[] => paths.map((path) => `ex:${path.replaceAll("/", "%2F")}#dir`);
  const deepestDirs = dirs([
    "config",
    "lib/acme_order",
    "lib/acme_order/legacy",
    "lib/acme_order/pricing",
    "lib/acme_order/schema",
    "test",
    "test/acme_order",
  ]);

  const expected: [number | undefined, string[]][] = [
    [undefined, deepestDirs],
    [1, dirs(["config", "lib", "test"])],
    [2, dirs(["config", "lib/acme_order", "test", "test/acme_order"])],
    [3, deepestDirs],
    [4, deepestDirs],
  ];

  it("has 8 directories, the deepest at depth 3 (else the cases below say nothing)", () => {
    expect(graph.ids().filter((id) => isDirectoryModule(graph.entity(id)!))).toHaveLength(8);
    expect(deepest(graph)).toBe(3);
  });

  for (const [depth, directories] of expected) {
    it(`has ${directories.length} directory nodes + 3 outside at depth ${depth ?? "none"}`, () => {
      const folded = foldGraph(graph, at(depth));
      expect(folded.nodes.map((n) => n.id).sort()).toEqual([...directories, ...OUTSIDE].sort());
      const inside = foldGraph(graph, at(depth, { view: internalOnly }));
      expect(inside.nodes.map((n) => n.id).sort()).toEqual([...directories, "ex:mix.exs"].sort());
    });
  }

  it("folds the 22 files below a directory into it: 1 + 14 + 2 + 2 + 1 + 1 + 1", () => {
    expect(filesPerDirectory(graph)).toEqual({
      "ex:config#dir": 1,
      "ex:lib%2Facme_order#dir": 14,
      "ex:lib%2Facme_order%2Flegacy#dir": 2,
      "ex:lib%2Facme_order%2Fpricing#dir": 2,
      "ex:lib%2Facme_order%2Fschema#dir": 1,
      "ex:test#dir": 1,
      "ex:test%2Facme_order#dir": 1,
    });
  });
});

describe("the Python fixture, folded by directory", () => {
  const graph = corpora.find((c) => c.name === "python")!.graph;

  /**
   * Counted by hand from `fixtures/python/src` (`find -type f`): 51 walked files,
   * `.py`, `.pyi` and the script `bin/acme-report` (its shell neighbour
   * `bin/setup` is not walked, nor `env/`, `.tox/`, `__pycache__/`,
   * `vendor/site-packages/`; the fixture's README). Every directory holds a file:
   *
   *   bin/                        depth 1: acme-report
   *   src/                        depth 1: acme.py
   *     acme/                     depth 2: __init__.py
   *     acme_order/               depth 2: 23 files (__init__.py and _speedups.pyi included)
   *       _vendor/                depth 3: __init__.py, tinyjson.py
   *       legacy/                 depth 3: 7 files
   *       orders/                 depth 3: __init__.py, base.py, order.py
   *       pricing/                depth 3: __init__.py, discounts.py, discounts.pyi, rules.py
   *     acme_plugins/             depth 2: stripe.py
   *   tests/                      depth 1: 5 files
   *     integration/              depth 2: fakes.py
   *     unit/                     depth 2: fakes.py
   *
   * Outside every directory, each its own node: `conftest.py`, the one file at
   * the root, and every stub module, `src/acme_order/pricing/missing.py` (a
   * relative import no file answers) included: a stub stays flat.
   */
  const dirs = (paths: string[]): string[] => paths.map((path) => `python:${path.replaceAll("/", "%2F")}#dir`);
  const all = dirs([
    "bin",
    "src",
    "src/acme",
    "src/acme_order",
    "src/acme_order/_vendor",
    "src/acme_order/legacy",
    "src/acme_order/orders",
    "src/acme_order/pricing",
    "src/acme_plugins",
    "tests",
    "tests/integration",
    "tests/unit",
  ]);
  const stubModules = graph.ids().filter((id) => graph.isStub(id) && hasTrait(graph.entity(id)!, "TModule"));
  const OUTSIDE = ["python:conftest.py", ...stubModules];

  const expected: [number | undefined, string[]][] = [
    [undefined, all],
    [1, dirs(["bin", "src", "tests"])],
    [2, dirs(["bin", "src", "src/acme", "src/acme_order", "src/acme_plugins", "tests", "tests/integration", "tests/unit"])],
    [3, all],
    [4, all],
  ];

  it("has 12 directories, the deepest at depth 3, and the flat stub missing.py among the stubs", () => {
    expect(graph.ids().filter((id) => isDirectoryModule(graph.entity(id)!))).toHaveLength(12);
    expect(deepest(graph)).toBe(3);
    expect(stubModules).toContain("python:src%2Facme_order%2Fpricing%2Fmissing.py");
  });

  for (const [depth, directories] of expected) {
    it(`has ${directories.length} directory nodes + conftest.py + the stub modules at depth ${depth ?? "none"}`, () => {
      const folded = foldGraph(graph, at(depth));
      expect(folded.nodes.map((n) => n.id).sort()).toEqual([...directories, ...OUTSIDE].sort());
      const inside = foldGraph(graph, at(depth, { view: internalOnly }));
      expect(inside.nodes.map((n) => n.id).sort()).toEqual([...directories, "python:conftest.py"].sort());
    });
  }

  it("folds the 50 files below a directory into it: 1 + 1 + 1 + 23 + 2 + 7 + 3 + 4 + 1 + 5 + 1 + 1", () => {
    expect(filesPerDirectory(graph)).toEqual({
      "python:bin#dir": 1,
      "python:src#dir": 1,
      "python:src%2Facme#dir": 1,
      "python:src%2Facme_order#dir": 23,
      "python:src%2Facme_order%2F_vendor#dir": 2,
      "python:src%2Facme_order%2Flegacy#dir": 7,
      "python:src%2Facme_order%2Forders#dir": 3,
      "python:src%2Facme_order%2Fpricing#dir": 4,
      "python:src%2Facme_plugins#dir": 1,
      "python:tests#dir": 5,
      "python:tests%2Fintegration#dir": 1,
      "python:tests%2Funit#dir": 1,
    });
  });
});

/** Each file module whose parent is a directory, counted under the node it folds to (no depth). */
function filesPerDirectory(graph: CodeGraph): Record<string, number> {
  const folded = foldGraph(graph, { level: "directory" });
  const files = new Map<string, number>();
  for (const id of graph.ids()) {
    const entity = graph.entity(id)!;
    if (isDirectoryModule(entity) || graph.parentOf(id) === undefined) continue;
    if (!isDirectoryModule(graph.entity(graph.parentOf(id)!)!)) continue;
    const container = containingDirectory(graph, id)!;
    expect(folded.node(container), id).toBeDefined();
    files.set(container, (files.get(container) ?? 0) + 1);
  }
  return Object.fromEntries(files);
}

describe("(a) a model with no directory: the directory fold IS the module fold", () => {
  // TypeScript (M27a), Python and Elixir (M27e) write directories; these four do not.
  for (const corpus of corpora.filter((c) => ["java", "csharp", "ruby", "unicode"].includes(c.name))) {
    it(`on ${corpus.name}, at every depth and under every view`, () => {
      expect(deepest(corpus.graph)).toBe(0);
      for (const [name, view] of VIEWS) {
        const module = bytesBelowLevel(foldGraph(corpus.graph, { level: "module", view }));
        for (const depth of [undefined, 1, 2, 7]) {
          expect(bytesBelowLevel(foldGraph(corpus.graph, at(depth, { view }))), `${name}/${depth}`).toBe(module);
        }
      }
    });
  }
});

/** (b) What a fold keeps, drops and cannot place does not depend on how coarse it is. */
function expectConserved(graph: CodeGraph, why: string): void {
  for (const [name, view] of VIEWS) {
    const module = foldGraph(graph, { level: "module", view });
    const sum = (f: FoldedGraph): number => f.nodes.reduce((total, node) => total + node.members, 0);
    for (const depth of depthsOf(graph)) {
      const folded = foldGraph(graph, at(depth, { view }));
      const label = `${why}/${name}/${depth}`;
      expect(folded.diagnostics, label).toEqual(module.diagnostics);
      expect(sum(folded), label).toBe(sum(module));
    }
  }
}

/** (c) Each node at depth N+1 lies inside exactly one node at depth N, and the edges at N are those at N+1, mapped. */
function expectRefines(graph: CodeGraph, why: string): void {
  const depths = depthsOf(graph).filter((d): d is number => d !== undefined);
  const none = foldGraph(graph, { level: "directory" });
  for (const depth of depths) {
    const coarse = foldGraph(graph, { level: "directory", depth });
    const fine = foldGraph(graph, { level: "directory", depth: depth + 1 });
    const label = `${why}/${depth}`;
    const up = new Map<string, string>();
    for (const id of graph.ids()) {
      const entity = graph.entity(id)!;
      if (isDirectoryModule(entity)) continue;
      const f = containingDirectory(graph, id, depth + 1);
      const c = containingDirectory(graph, id, depth);
      if (f === undefined || c === undefined) continue;
      expect(up.get(f) ?? c, `${label}: ${f} maps to two nodes`).toBe(c);
      up.set(f, c);
    }
    for (const node of fine.nodes) expect(up.has(node.id), `${label}: ${node.id}`).toBe(true);
    const mapped = new Map<string, number>();
    for (const edge of fine.edges) {
      const key = `${up.get(edge.from)} ${up.get(edge.to)}`;
      mapped.set(key, (mapped.get(key) ?? 0) + edge.count);
    }
    expect(new Map(coarse.edges.map((e) => [`${e.from} ${e.to}`, e.count]))).toEqual(mapped);
    if (depth > deepest(graph)) {
      expect(coarse.nodes, label).toEqual(none.nodes);
      expect(coarse.edges, label).toEqual(none.edges);
    }
  }
}

describe("(b) conservation and (c) refinement", () => {
  for (const corpus of corpora) {
    it(`hold on ${corpus.name}`, () => {
      expectConserved(corpus.graph, corpus.name);
      expectRefines(corpus.graph, corpus.name);
    });
  }

  it("hold on the hand model", () => {
    expectConserved(handGraph(), "hand");
    expectRefines(handGraph(), "hand");
  });

  it("hold on every generated directory tree", () => {
    fc.assert(
      fc.property(treeShapeArb, (shape) => {
        const graph = buildGraph(loadModels(treeModel(shape), { sources: ["demo"] }).union);
        expectConserved(graph, "generated");
        expectRefines(graph, "generated");
      }),
      { numRuns: 60 },
    );
  });
});

/* ------------------------------------------------------------------------ */
/* (d) THE TWIN.                                                             */
/* ------------------------------------------------------------------------ */

const TWIN_OPTIONS: [string, Omit<FoldOptions, "level" | "depth">][] = [
  ["all", { view: identityView }],
  ["internalOnly", { view: internalOnly }],
  ["declaredOnly", { view: declaredOnly }],
  ["imports", { edgeKinds: ["import"] }],
  ["dropSelfLoops", { dropSelfLoops: true }],
];

function expectTwin(
  db: SqliteDatabase,
  graph: CodeGraph,
  why: string,
  depths: readonly (number | undefined)[] = depthsOf(graph),
): void {
  for (const depth of depths) {
    for (const [name, rest] of TWIN_OPTIONS) {
      const options = at(depth, rest);
      const label = `${why}/${name}/${depth ?? "none"}`;
      const sql = foldFromStore(db, options);
      expect(sql, `${label}: the SQL fold refused`).toBeDefined();
      const memory = foldGraph(graph, options);
      expect(sql!.level, label).toBe("directory");
      expect(sql!.depth, label).toBe(depth);
      expect(sql!.nodes, `${label}: nodes`).toEqual(memory.nodes);
      expect(sql!.edges, `${label}: edges`).toEqual(memory.edges);
      expect(sql!.diagnostics, `${label}: diagnostics`).toEqual(memory.diagnostics);
      expect(toJsonString(foldedGraphToJson(sql!)), label).toBe(toJsonString(foldedGraphToJson(memory)));
    }
  }
}

describe("(d) the SQL fold equals the in-memory fold at the directory level", () => {
  for (const corpus of corpora) {
    it(`on ${corpus.name}, at every depth`, () => {
      expectTwin(storeFor(corpus), corpus.graph, corpus.name);
    });
  }

  it("on the hand model", () => {
    const { db, graph } = storeOfModel("hand", handModel());
    try {
      expectTwin(db, graph, "hand");
    } finally {
      db.close();
    }
  });

  it("on generated directory trees", () => {
    let run = 0;
    fc.assert(
      fc.property(treeShapeArb, (shape) => {
        const { db, graph } = storeOfModel(`tree-${run++}`, treeModel(shape));
        try {
          expectTwin(db, graph, "generated");
        } finally {
          db.close();
        }
      }),
      { numRuns: 15 },
    );
  });

  it("refuses the same invalid depth the in-memory fold refuses", () => {
    const db = storeFor(corpora.find((c) => c.name === "typescript")!);
    expect(() => foldFromStore(db, { level: "directory", depth: 0 })).toThrow(RangeError);
    expect(() => foldFromStore(db, { level: "module", depth: 1 })).toThrow(RangeError);
  });

  it("leaves no scratch table behind", () => {
    const db = storeFor(corpora.find((c) => c.name === "typescript")!);
    foldFromStore(db, { level: "directory", depth: 2 });
    const temp = db.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'table'").all();
    expect(temp).toEqual([]);
  });
});

/* ------------------------------------------------------------------------ */
/* Reports and exports at the directory level.                              */
/* ------------------------------------------------------------------------ */

describe("reports and exports at the directory level", () => {
  const graph = handGraph();
  const none = foldGraph(graph, { level: "directory" });
  const one = foldGraph(graph, { level: "directory", depth: 1 });

  it("coupling and cycles repeat the level, and the depth only when one was given", () => {
    expect(coupling(one)).toMatchObject({ level: "directory", depth: 1 });
    expect(cycles(one)).toMatchObject({ level: "directory", depth: 1 });
    expect("depth" in coupling(none)).toBe(false);
    expect("depth" in cycles(none)).toBe(false);
    expect(JSON.parse(toJsonString(couplingToJson(coupling(one)))).depth).toBe(1);
    expect(JSON.parse(toJsonString(cyclesToJson(cycles(one)))).depth).toBe(1);
    expect("depth" in JSON.parse(toJsonString(couplingToJson(coupling(none))))).toBe(false);
    expect("depth" in JSON.parse(toJsonString(cyclesToJson(cycles(none))))).toBe(false);
  });

  it("measures a directory as a coarser module: a/b ⇄ a/d is a cycle at no depth, a self-loop at depth 1", () => {
    // a/b → a/b/c → a/d → a/b
    expect(cycles(none).components.map((c) => c.members)).toEqual([[AB, ABC, AD]]);
    expect(cycles(none).selfLoops).toEqual([AB]);
    expect(cycles(one).components).toEqual([]);
    expect(cycles(one).selfLoops).toEqual([A]);
    const row = coupling(one).rows.find((r) => r.id === A)!;
    expect(row).toMatchObject({ fanOut: 1, fanIn: 1, outgoingEdgeCount: 1, incomingEdgeCount: 1 });
  });

  it("the folded-graph JSON carries depth only when one was given, right after the level", () => {
    const json = JSON.parse(toJsonString(foldedGraphToJson(one)));
    expect(Object.keys(json).slice(0, 4)).toEqual(["kind", "generatedBy", "level", "depth"]);
    expect(json.depth).toBe(1);
    expect("depth" in JSON.parse(toJsonString(foldedGraphToJson(none)))).toBe(false);
  });

  it("PlantUML draws a directory as a package, never a class, and says what a box is", () => {
    const uml = toPlantUml(one);
    expect(uml).toMatch(/^package "a" as \S+ <<directory>> \{$/m);
    expect(uml).toMatch(/^package "main\.ts" as \S+ <<module>> \{$/m);
    expect(uml).not.toMatch(/^class /m);
    expect(uml).not.toContain("hide circle");
    expect(uml).toContain("title codegraph — directory-level dependencies, depth 1, view all");
    expect(uml).toContain("' level: directory (depth 1)");
    expect(uml).toContain("a box | one directory, or a module outside every directory; nothing below it is drawn");
    expect(toPlantUml(none)).toContain("title codegraph — directory-level dependencies, view all");
  });

  it("DOT and CSV state the depth with the level", () => {
    expect(toDot(one)).toContain("// level: directory (depth 1)");
    expect(toDot(none)).toContain("// level: directory\n");
    const rows = foldedGraphToCsv(one).trim().split("\n").slice(1);
    expect(rows.every((row) => row.endsWith(",directory (depth 1),all"))).toBe(true);
    expect(couplingToCsv(coupling(one)).trim().split("\n")[1]).toMatch(/,directory \(depth 1\),all$/);
    expect(cyclesToCsv(cycles(one)).trim().split("\n")[1]).toMatch(/,directory \(depth 1\),all$/);
    expect(foldedGraphToCsv(none).trim().split("\n")[1]).toMatch(/,directory,all$/);
  });

  it("names a level for a person the same way everywhere", () => {
    expect(foldLevelLabel(none)).toBe("directory");
    expect(foldLevelLabel(one)).toBe("directory (depth 1)");
    expect(foldLevelLabel(foldGraph(graph, { level: "module" }))).toBe("module");
  });
});
