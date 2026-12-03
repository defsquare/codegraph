import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NavigatorModel, NavNode } from "@codegraph/navigator";
import { SCOPE_LEVELS } from "@codegraph/vocabulary";
import type { VocabularyArtifact } from "@codegraph/vocabulary";
import { buildIndexes } from "../src/model/indexes.js";
import { visibleRows } from "../src/model/flatten.js";
import { foldPackages } from "../src/model/fold.js";
import { searchNodes } from "../src/model/search.js";
import {
  defaultDirectoryDepth,
  deepestDirectory,
  directoryDepth,
  directoryFolder,
  hasDirectories,
  pathText,
} from "../src/model/directories.js";
import { graphDisplay, graphModes } from "../src/model/graph.js";
import { graphLayoutBudget } from "../src/model/layout.js";
import { couplingLevels, couplingRows } from "../src/model/coupling.js";
import { markOf, rowText } from "../src/model/marks.js";
import { CyclesView } from "../src/components/CyclesView.js";
import { CouplingView } from "../src/components/CouplingView.js";
import { DepsView } from "../src/components/DepsView.js";
import { scopeChain, scopeForNode, indexVocabulary } from "../src/model/words.js";
import { artifact, directoryArtifact, vocabularyArtifact } from "./fixture.js";

/**
 * DIRECTORIES IN THE PAGE (PLAN §28.4, M27c). Everything below runs on the
 * hand-written `directoryArtifact()` (the TypeScript fixture's shape); every
 * expected value is counted by hand from the picture in `fixture.ts`. A model
 * without directories (`artifact()`) must render exactly as before.
 */
const model = directoryArtifact();
const ix = buildIndexes(model);
const names = (nodes: Iterable<number>) => [...nodes].map((node) => model.nodes[node]?.name);

describe("the tree of a model with directories", () => {
  it("is the directory tree, once: no dotted fold of a directory or of a file at the root", () => {
    const fold = foldPackages(model);
    // index.d.ts and index.ts share the dotted prefix `index`; they are paths, not packages.
    // The corpus in the model's order (directories first), then the externals.
    expect(fold.roots).toEqual([3, 6, 1, 2, 0]);
    expect(fold.groups).toEqual([]);
    expect(fold.labels.size).toBe(0);
    expect(fold.extraChildren.size).toBe(0);
    expect(fold.parentOf.size).toBe(0);
  });

  it("never wraps directories with dots in their names in a synthetic group", () => {
    const dotted: NavigatorModel = {
      ...model,
      nodes: [
        { name: "lib.new", kind: "directory", category: "module", isStub: false, isDirectory: true, children: [] },
        { name: "lib.old", kind: "directory", category: "module", isStub: false, isDirectory: true, children: [] },
      ],
      roots: [0, 1],
      deps: [],
    };
    const fold = foldPackages(dotted);
    expect(fold.roots).toEqual([0, 1]);
    expect(fold.groups).toEqual([]);
  });

  it("expands a directory to its subdirectories and files, each row showing its label", () => {
    const rows = visibleRows(model, ix.fold, new Set([6, 7, 8]));
    expect(rows.map((row) => [row.node, row.depth])).toEqual([
      [3, 0], [6, 0], [7, 1], [8, 2], [9, 3], [11, 3], [13, 3], [15, 1],
      [1, 0], [2, 0], [0, 0],
    ]);
    expect(rows.map((row) => rowText(ix, row.node))).toEqual([
      "legacy", "packages", "order", "src", "legacy", "money.ts", "order.ts", "pricing",
      "index.d.ts", "index.ts", "@megacorp/ledger",
    ]);
  });

  it("marks a directory apart from a file with the tree's letterform vocabulary", () => {
    expect(markOf(model.nodes[6] as NavNode)).toEqual({ glyph: "D", className: "glyph-module glyph-directory", title: "directory" });
    expect(markOf(model.nodes[13] as NavNode)).toEqual({ glyph: "M", className: "glyph-module", title: "module" });
    expect(markOf(model.nodes[14] as NavNode).glyph).toBe("T");
  });

  it("still finds a file by its whole path", () => {
    const found = searchNodes(ix.searchKeys, "order/src/money");
    expect(names(found.matches)).toEqual(["packages/order/src/money.ts"]);
  });

  it("writes a path by what the rows show", () => {
    expect(pathText(model, 13)).toBe("packages › order › src");
    expect(pathText(model, 14)).toBe("packages › order › src › order.ts");
  });

  it("leaves the tree of a model without directories exactly as it was", () => {
    const plain = artifact();
    const plainIx = buildIndexes(plain);
    expect(hasDirectories(plain)).toBe(false);
    expect(visibleRows(plain, plainIx.fold, new Set([0])).map((row) => rowText(plainIx, row.node))).toEqual(["p", "A", "C"]);
    expect(markOf(plain.nodes[0] as NavNode).glyph).toBe("M");
  });
});

describe("the directory depth, counted on the tree", () => {
  it("counts each directory on the parent chain, itself included", () => {
    expect([3, 6, 7, 8, 9, 15, 16].map((node) => directoryDepth(model, node))).toEqual([1, 1, 2, 3, 4, 2, 3]);
    expect(directoryDepth(model, 13)).toBeUndefined();
    expect(deepestDirectory(model)).toBe(4);
    expect(deepestDirectory(artifact())).toBe(0);
  });

  it("folds a node to its directory N levels down, or its own when written higher, or its module", () => {
    const at = (depth: number) => directoryFolder(model, depth);
    expect([14, 10, 18, 5, 2, 0].map(at(1))).toEqual([6, 6, 6, 3, 2, 0]);
    expect([14, 10, 18, 5].map(at(2))).toEqual([7, 7, 15, 3]);
    expect([14, 10, 18, 5].map(at(3))).toEqual([8, 8, 16, 3]);
    expect([14, 10, 18, 5].map(at(4))).toEqual([8, 9, 16, 3]);
  });

  it("opens at depth 1 when that shows two directories", () => {
    expect(defaultDirectoryDepth(model)).toBe(1);
  });

  it("opens deeper when everything sits under one directory", () => {
    // src/ › a/ › a.ts, src/ › b/ › b.ts: depth 1 is one node; depth 2 is two.
    const nested: NavigatorModel = {
      ...model,
      nodes: [
        { name: "src", kind: "directory", category: "module", isStub: false, isDirectory: true, children: [1, 3] },
        { name: "src/a", kind: "directory", category: "module", isStub: false, isDirectory: true, parent: 0, children: [2] },
        { name: "src/a/a.ts", kind: "module", category: "module", isStub: false, parent: 1, children: [] },
        { name: "src/b", kind: "directory", category: "module", isStub: false, isDirectory: true, parent: 0, children: [4] },
        { name: "src/b/b.ts", kind: "module", category: "module", isStub: false, parent: 3, children: [] },
      ],
      roots: [0],
      deps: [],
    };
    expect(defaultDirectoryDepth(nested)).toBe(2);
  });
});

describe("the Graph tab's directories mode", () => {
  const draw = (depth: number) => graphDisplay(model, { mode: "directories", depth, hideExternals: false, minFanIn: 0 });
  const edges = (depth: number) =>
    draw(depth).edges.map((edge) => [model.nodes[edge.from]?.name, model.nodes[edge.to]?.name, edge.count, edge.allDeclared]);

  it("is offered only when the model has a directory", () => {
    expect(graphModes(model)).toEqual(["modules", "types", "directories"]);
    expect(graphModes(artifact())).toEqual(["modules", "types"]);
  });

  it("at depth 1: the two top directories, the root file and the stub; rows inside one node not drawn", () => {
    expect(names(draw(1).nodes.map((node) => node.node)).sort()).toEqual(["@megacorp/ledger", "index.ts", "legacy", "packages"]);
    expect(edges(1)).toEqual([
      ["index.ts", "packages", 1, true],
      ["legacy", "@megacorp/ledger", 1, true],
      ["packages", "legacy", 1, true],
    ]);
  });

  it("at depth 2: order and pricing apart, legacy kept as its own directory", () => {
    expect(edges(2)).toEqual([
      ["index.ts", "packages/order", 1, true],
      ["legacy", "@megacorp/ledger", 1, true],
      ["packages/order", "packages/pricing", 2, false],
      ["packages/pricing", "legacy", 1, true],
    ]);
  });

  it("at depth 3: src under each package; legacy/list.ts still inside order's src", () => {
    expect(edges(3)).toEqual([
      ["index.ts", "packages/order/src", 1, true],
      ["legacy", "@megacorp/ledger", 1, true],
      ["packages/order/src", "packages/pricing/src", 2, false],
      ["packages/pricing/src", "legacy", 1, true],
    ]);
  });

  it("at the deepest depth: each file in its own directory", () => {
    expect(edges(4)).toEqual([
      ["index.ts", "packages/order/src", 1, true],
      ["legacy", "@megacorp/ledger", 1, true],
      ["packages/order/src", "packages/pricing/src", 2, false],
      ["packages/order/src/legacy", "packages/order/src", 1, true],
      ["packages/pricing/src", "legacy", 1, true],
    ]);
    expect(edges(9)).toEqual(edges(4));
  });

  it("drops the stub and its links when externals are hidden", () => {
    const hidden = graphDisplay(model, { mode: "directories", depth: 1, hideExternals: true, minFanIn: 0 });
    expect(names(hidden.nodes.map((node) => node.node)).sort()).toEqual(["index.ts", "legacy", "packages"]);
  });

  it("sizes a node by fan-in only where the artifact measured it at this grain: a directory at the drawn depth", () => {
    const fanIn = (depth: number) => new Map(draw(depth).nodes.map((node) => [model.nodes[node.node]?.name, node.fanIn]));
    expect(fanIn(1).get("packages")).toBe(1);
    // A file's metric is a module's; legacy at depth 2 is shown for its files, measured at depth 1.
    expect(fanIn(1).get("index.ts")).toBe(0);
    expect(fanIn(2).get("legacy")).toBe(0);
    expect(fanIn(2).get("packages/order")).toBe(1);
  });

  it("lays out like the modules mode: whole discs, not compound members", () => {
    expect(graphLayoutBudget("directories", 10)).toEqual(graphLayoutBudget("modules", 10));
  });

  it("leaves the modules mode of a model with directories at files", () => {
    const modules = graphDisplay(model, { mode: "modules", hideExternals: false, minFanIn: 0 });
    expect(names(modules.nodes.map((node) => node.node))).not.toContain("packages");
  });
});

describe("the Coupling tab", () => {
  it("ranks directories apart from modules, offered only when the model has one", () => {
    expect(couplingLevels(model)).toEqual(["module", "type", "directory"]);
    expect(couplingLevels(artifact())).toEqual(["module", "type"]);
    const modules = couplingRows(model, "module", false).map((row) => row.name);
    const directories = couplingRows(model, "directory", false).map((row) => row.name);
    expect(modules).not.toContain("packages");
    expect(modules).toContain("packages/order/src/order.ts");
    expect(directories.sort()).toEqual([
      "legacy", "packages", "packages/order", "packages/order/src", "packages/order/src/legacy",
      "packages/pricing", "packages/pricing/src",
    ]);
    expect(couplingRows(model, "directory", false).find((row) => row.name === "packages/order/src")?.path).toBe("packages › order");
  });

  it("captions what a directory's fan-in is", () => {
    const html = renderToStaticMarkup(<CouplingView ix={ix} hideExternals={false} onReveal={() => undefined} />);
    expect(html).toContain(">Directories<");
    const plain = renderToStaticMarkup(<CouplingView ix={buildIndexes(artifact())} hideExternals={false} onReveal={() => undefined} />);
    expect(plain).not.toContain("Directories");
  });
});

describe("the Cycles tab", () => {
  it("names the directory report among the levels", () => {
    const html = renderToStaticMarkup(<CyclesView ix={ix} onReveal={() => undefined} />);
    expect(html).toContain("Directories");
  });

  it("shows no directory level on a model without the report", () => {
    const plain = artifact();
    const withReports: NavigatorModel = {
      ...plain,
      reports: { cycles: (model.reports?.cycles ?? []).filter((report) => report.level !== "directory") },
    };
    const html = renderToStaticMarkup(<CyclesView ix={buildIndexes(withReports)} onReveal={() => undefined} />);
    expect(html).not.toContain("Directories");
  });
});

describe("the Navigate panel on a selected directory", () => {
  it("says a directory owns no row and what its numbers count, instead of 'nothing depends on it'", () => {
    const html = renderToStaticMarkup(<DepsView ix={ix} selection={7} onNavigate={() => undefined} />);
    expect(html).toContain("owns no dependency row");
    expect(html).toContain("depth 2");
    expect(html).not.toContain("Nothing in this corpus depends on it");
  });

  it("is unchanged for a file", () => {
    const html = renderToStaticMarkup(<DepsView ix={ix} selection={13} onNavigate={() => undefined} />);
    expect(html).not.toContain("owns no dependency row");
    expect(html).toContain("Imports");
  });
});

describe("the Vocabulary tab on a selected directory", () => {
  const idOf = (node: number): string => model.nodes[node]?.id ?? "";
  const scopes = (): VocabularyArtifact => {
    const base = vocabularyArtifact();
    const corpus = base.scopes[0];
    if (corpus === undefined) throw new Error("fixture");
    return {
      ...base,
      scopes: [
        corpus,
        { ...corpus, level: "directory", name: "packages", id: idOf(6), kind: "directory", parent: 0 },
        { ...corpus, level: "directory", name: "packages/order", id: idOf(7), kind: "directory", parent: 1 },
        { ...corpus, level: "directory", name: "packages/order/src", id: idOf(8), kind: "directory", parent: 2 },
        { ...corpus, level: "module", name: "packages/order/src/order.ts", id: idOf(13), kind: "module", parent: 3 },
      ],
    };
  };

  it("restates no level: the package's own list holds `directory`", () => {
    expect(SCOPE_LEVELS).toContain("directory");
  });

  it("shows the directory's own scope, and the breadcrumb climbs through directories", () => {
    const vocabulary = indexVocabulary(scopes());
    expect(scopeForNode(ix, vocabulary, 7)).toBe(2);
    expect(scopeChain(vocabulary.artifact, scopeForNode(ix, vocabulary, 14))).toEqual([0, 1, 2, 3, 4]);
  });
});
