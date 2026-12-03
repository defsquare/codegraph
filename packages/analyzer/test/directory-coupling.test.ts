import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type EntityId, type Model } from "@codegraph/core";

import { directoryCoupling, directoryDepth, directoryImportGraph } from "../src/directories.js";
import { containingDirectory, foldGraph, isDirectoryModule } from "../src/fold.js";
import { buildGraph, hasTrait, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { coupling } from "../src/metrics/coupling.js";
import { declaredOnly, identityView, internalOnly, type View } from "../src/views.js";
import { dirEdge, dirId, directory, fileId, fileModule, stubModule, tsModel } from "./directory-model.js";

/**
 * M27c (PLAN §28.4): a directory row is measured WITH ITS WHOLE SUBTREE against
 * its peers: its fan-in and fan-out are read off the import layer folded at the
 * directory's OWN depth, where everything below it is one node and the others
 * are the directories at that depth or shallower and the modules outside every
 * directory.
 *
 *   a/            depth 1
 *     x.ts
 *     b/          depth 2
 *       y.ts
 *     empty/      depth 2, holds nothing
 *   c/            depth 1
 *     z.ts
 *   e/            depth 1, holds nothing
 *   r.ts          a file at the root
 *   ext           a stub module
 *
 * imports: y→z, z→x, x→y, y→x, r→y, y→ext
 */
const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["demo"] }).union);

const hand = graphOf(
  tsModel(
    [
      directory("a"),
      directory("a/b", dirId("a")),
      directory("a/empty", dirId("a")),
      directory("c"),
      directory("e"),
      fileModule("a/x.ts", dirId("a")),
      fileModule("a/b/y.ts", dirId("a/b")),
      fileModule("c/z.ts", dirId("c")),
      fileModule("r.ts"),
      stubModule("ext"),
    ],
    [
      dirEdge("import", fileId("a/b/y.ts"), fileId("c/z.ts"), "declared", "a/b/y.ts", 1),
      dirEdge("import", fileId("c/z.ts"), fileId("a/x.ts"), "declared", "c/z.ts", 1),
      dirEdge("import", fileId("a/x.ts"), fileId("a/b/y.ts"), "declared", "a/x.ts", 1),
      dirEdge("import", fileId("a/b/y.ts"), fileId("a/x.ts"), "declared", "a/b/y.ts", 2),
      dirEdge("import", fileId("r.ts"), fileId("a/b/y.ts"), "declared", "r.ts", 1),
      dirEdge("import", fileId("a/b/y.ts"), fileId("ext"), "derived", "a/b/y.ts", 3),
    ],
  ),
);

const pick = (row: { fanIn: number; fanOut: number; instability: number } | undefined) =>
  row === undefined ? undefined : { fanIn: row.fanIn, fanOut: row.fanOut, instability: row.instability };

describe("directoryDepth", () => {
  it("counts the directories on the parent chain, the directory included", () => {
    expect(directoryDepth(hand, dirId("a"))).toBe(1);
    expect(directoryDepth(hand, dirId("a/b"))).toBe(2);
    expect(directoryDepth(hand, dirId("e"))).toBe(1);
  });

  it("is undefined for what is no directory", () => {
    expect(directoryDepth(hand, fileId("a/x.ts"))).toBeUndefined();
    expect(directoryDepth(hand, fileId("ext"))).toBeUndefined();
    expect(directoryDepth(hand, "ts:nowhere" as EntityId)).toBeUndefined();
  });

  it("is undefined, and terminates, for a directory on a malformed parent cycle; no row follows", () => {
    const chained = ["TNamed", "TModule", "TWithChildren", "TChildOf"];
    const p = { ...directory("p"), parent: dirId("q"), traits: chained } as never;
    const r = { ...directory("r"), parent: fileId("r/x.ts"), traits: chained } as never;
    const g = graphOf(
      tsModel(
        [p, directory("q", dirId("p")), fileModule("p/x.ts", dirId("p")), r, fileModule("r/x.ts", dirId("r"))],
        [dirEdge("import", fileId("p/x.ts"), fileId("r/x.ts"))],
      ),
    );
    for (const id of [dirId("p"), dirId("q"), dirId("r")]) expect(directoryDepth(g, id), id).toBeUndefined();
    expect(directoryCoupling(g).size).toBe(0);
  });

  it("is the depth at which the fold first keeps the directory as its own container", () => {
    for (const id of hand.ids()) {
      const depth = directoryDepth(hand, id);
      if (depth === undefined) continue;
      expect(containingDirectory(hand, id, depth), id).toBe(id);
      if (depth > 1) expect(containingDirectory(hand, id, depth - 1), id).not.toBe(id);
    }
  });
});

describe("directoryCoupling, on a hand-built model", () => {
  const rows = directoryCoupling(hand);

  it("reads `a` at depth 1: a/x.ts and a/b/y.ts are one node; in from c and r.ts, out to c and ext", () => {
    expect(pick(rows.get(dirId("a")))).toEqual({ fanIn: 2, fanOut: 2, instability: 0.5 });
  });

  it("reads `a/b` at depth 2: out to c, ext and a (x.ts alone, now); in from a and r.ts", () => {
    expect(pick(rows.get(dirId("a/b")))).toEqual({ fanIn: 2, fanOut: 3, instability: 0.6 });
  });

  it("reads `c` at depth 1: in from a, out to a", () => {
    expect(pick(rows.get(dirId("c")))).toEqual({ fanIn: 1, fanOut: 1, instability: 0.5 });
  });

  it("gives no row to a directory nothing folds into, nor to anything that is no directory", () => {
    expect(rows.has(dirId("e"))).toBe(false);
    expect(rows.has(dirId("a/empty"))).toBe(false);
    expect([...rows.keys()].sort()).toEqual([dirId("a"), dirId("a/b"), dirId("c")].sort());
  });

  it("follows the view: under declaredOnly, a/b loses the derived import of ext", () => {
    expect(pick(directoryCoupling(hand, declaredOnly).get(dirId("a/b")))).toEqual({ fanIn: 2, fanOut: 2, instability: 0.5 });
  });

  it("is empty on a model with no directory", () => {
    const flat = graphOf(tsModel([fileModule("r.ts"), fileModule("s.ts")], [dirEdge("import", fileId("r.ts"), fileId("s.ts"))]));
    expect(directoryCoupling(flat).size).toBe(0);
  });
});

const fixtureGraph = (fixture: string): CodeGraph =>
  buildGraph(
    loadModels(readModelFileSync(fileURLToPath(new URL(`../../../fixtures/${fixture}/expected/model.jsonl`, import.meta.url))), {
      sources: [`fixtures/${fixture}`],
    }).union,
  );

const typescript = fixtureGraph("typescript");

function directoryNamed(graph: CodeGraph, name: string): EntityId {
  const found = [...graph.ids()].filter((id) => {
    const entity = graph.entity(id);
    return entity !== undefined && isDirectoryModule(entity) && (entity as { name?: string }).name === name;
  });
  expect(found, name).toHaveLength(1);
  return found[0] as EntityId;
}

describe("directoryCoupling, on fixtures/typescript", () => {
  /**
   * Counted by hand from the fixture's 22 module imports (fixtures/typescript/src):
   * every import but three stays inside packages/order/src; the three that leave
   * it are augment.ts → legacy-lib (ambient), ledger-adapter.ts → @megacorp/ledger
   * (stub) and order.ts → packages/pricing/src/index.ts. Inside it, ui/order-table.tsx
   * → order.ts leaves `ui`; legacy/acme-report.ts → legacy/acme.ts stays in `legacy`;
   * packages/order/src/legacy/list.ts imports nothing and nothing imports it.
   */
  const expected: Record<string, { fanIn: number; fanOut: number; instability: number }> = {
    legacy: { fanIn: 0, fanOut: 0, instability: 0 },
    packages: { fanIn: 0, fanOut: 2, instability: 1 },
    "packages/order": { fanIn: 0, fanOut: 3, instability: 1 },
    "packages/pricing": { fanIn: 1, fanOut: 0, instability: 0 },
    "packages/order/src": { fanIn: 0, fanOut: 3, instability: 1 },
    "packages/pricing/src": { fanIn: 1, fanOut: 0, instability: 0 },
    "packages/order/src/ui": { fanIn: 0, fanOut: 1, instability: 1 },
    "packages/order/src/legacy": { fanIn: 0, fanOut: 0, instability: 0 },
  };
  const rows = directoryCoupling(typescript);

  it.each(Object.keys(expected))("%s, as counted by hand", (name) => {
    expect(pick(rows.get(directoryNamed(typescript, name)))).toEqual(expected[name]);
  });

  it("has a row for each of the 8 directories, and for nothing else", () => {
    expect(rows.size).toBe(8);
    for (const id of rows.keys()) expect(isDirectoryModule(typescript.entity(id)!), id).toBe(true);
  });

  it.each<[string, View]>([
    ["all", identityView],
    ["internalOnly", internalOnly],
    ["declaredOnly", declaredOnly],
  ])("equals, under %s, the coupling row of the import-layer fold at the directory's own depth", (_name, view) => {
    const viewed = directoryCoupling(typescript, view);
    for (const id of typescript.ids()) {
      const depth = directoryDepth(typescript, id);
      if (depth === undefined) continue;
      const fold = foldGraph(typescript, { level: "directory", depth, edgeKinds: ["import"], view });
      expect(viewed.get(id), id).toEqual(coupling(fold).rows.find((row) => row.id === id));
    }
  });

  it("directoryImportGraph is the import-layer directory fold", () => {
    expect(directoryImportGraph(typescript).edges).toEqual(foldGraph(typescript, { level: "directory", edgeKinds: ["import"] }).edges);
    expect(directoryImportGraph(typescript, identityView, 2).nodes).toEqual(
      foldGraph(typescript, { level: "directory", depth: 2, edgeKinds: ["import"] }).nodes,
    );
  });
});

describe.each(["java", "csharp", "elixir", "ruby", "python", "unicode"])("on fixtures/%s, which has no directory", (fixture) => {
  it("directoryCoupling is empty", () => {
    const graph = fixtureGraph(fixture);
    expect(directoryCoupling(graph).size).toBe(0);
    for (const id of graph.ids()) {
      const entity = graph.entity(id);
      if (entity !== undefined && hasTrait(entity, "TModule")) expect(directoryDepth(graph, id), id).toBeUndefined();
    }
  });
});
