import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type Edge, type Entity, type Model } from "@codegraph/core";
import {
  buildGraph,
  coupling,
  directoryCoupling,
  importGraph,
  isDirectoryModule,
  loadModels,
  type CodeGraph,
} from "@codegraph/analyzer";
import { buildNavigator, type NavigatorModel, type NavNode } from "../src/index.js";
import { javaGraph, typescriptGraph } from "./fixture.js";

/**
 * M27c (PLAN §28.4): what the navigator model says about DIRECTORY modules. A
 * directory row is flagged and labelled by its last segment, measured with its
 * whole subtree at its own depth, and the directories get a third cycle report.
 * A model without a directory gives the artifact it gave before.
 */

const typescript = typescriptGraph();
const built = buildNavigator(typescript);

const named = (model: NavigatorModel, name: string): NavNode => {
  const found = model.nodes.filter((node) => node.name === name);
  expect(found, name).toHaveLength(1);
  return found[0] as NavNode;
};
const shown = (node: NavNode): string => node.label ?? node.name;

describe("directory rows on fixtures/typescript", () => {
  it("flags exactly the 8 directory modules, and only them", () => {
    const flagged = built.nodes.filter((node) => node.isDirectory === true);
    expect(flagged.map((node) => node.name).sort()).toEqual(
      [
        "legacy",
        "packages",
        "packages/order",
        "packages/order/src",
        "packages/order/src/legacy",
        "packages/order/src/ui",
        "packages/pricing",
        "packages/pricing/src",
      ].sort(),
    );
    for (const node of flagged) {
      const entity = typescript.entity(node.id as string);
      expect(entity !== undefined && isDirectoryModule(entity), node.name).toBe(true);
      expect(node.category).toBe("module");
      expect(node.kind).toBe("directory");
    }
    for (const node of built.nodes) if (node.isDirectory !== true) expect("isDirectory" in node, node.name).toBe(false);
  });

  it("labels the chain packages > order > src > order.ts, and keeps every name whole", () => {
    const order = named(built, "packages/order/src/order.ts");
    const chain = [shown(order)];
    for (let at = order.parent; at !== undefined; at = built.nodes[at]?.parent) chain.push(shown(built.nodes[at] as NavNode));
    expect(chain.reverse()).toEqual(["packages", "order", "src", "order.ts"]);
    expect(named(built, "packages").label).toBeUndefined();
    expect(named(built, "packages/order/src/ui/order-table.tsx").label).toBe("order-table.tsx");
  });

  it("writes a label only on a module under a directory, and never one equal to the name", () => {
    for (const node of built.nodes) {
      if (node.label === undefined) continue;
      expect(node.category, node.name).toBe("module");
      expect(node.label, node.name).not.toBe(node.name);
      const parent = built.nodes[node.parent ?? -1];
      expect(parent?.isDirectory, node.name).toBe(true);
    }
    const stub = named(built, "<unresolved>");
    expect("label" in stub).toBe(false);
  });

  it("lists directories before files among a module's children, and at the roots", () => {
    const src = named(built, "packages/order/src");
    const children = src.children.map((index) => built.nodes[index] as NavNode);
    const firstFile = children.findIndex((node) => node.isDirectory !== true);
    expect(children.slice(0, firstFile).map(shown)).toEqual(["legacy", "ui"]);
    expect(children.slice(firstFile).some((node) => node.isDirectory === true)).toBe(false);
    expect(built.roots.slice(0, 2).map((index) => built.nodes[index]?.name)).toEqual(["legacy", "packages"]);
  });

  it("gives a directory the analyzer's row at its own depth, and a file module the import graph's row", () => {
    const directoryRows = directoryCoupling(typescript);
    const moduleRows = new Map(coupling(importGraph(typescript)).rows.map((row) => [row.id, row] as const));
    for (const node of built.nodes) {
      if (node.category !== "module") continue;
      const row = node.isDirectory === true ? directoryRows.get(node.id as string) : moduleRows.get(node.id as string);
      expect(row, node.name).toBeDefined();
      expect(node.metrics, node.name).toEqual({ fanIn: row?.fanIn, fanOut: row?.fanOut, instability: row?.instability });
    }
    expect(named(built, "packages/order").metrics).toEqual({ fanIn: 0, fanOut: 3, instability: 1 });
  });

  it("never makes a directory own a dependency row: it carries no edge", () => {
    const directories = new Set(built.nodes.flatMap((node, index) => (node.isDirectory === true ? [index] : [])));
    expect(directories.size).toBe(8);
    for (const dep of built.deps) {
      expect(directories.has(dep.from), JSON.stringify(dep)).toBe(false);
      expect(directories.has(dep.to), JSON.stringify(dep)).toBe(false);
    }
  });

  it("adds a third cycle report, at directory level, after module and type", () => {
    expect(built.reports?.cycles.map((report) => report.level)).toEqual(["module", "type", "directory"]);
    // No import cycle between the fixture's directories.
    expect(built.reports?.cycles[2]?.components).toEqual([]);
  });
});

describe("a model without a directory", () => {
  it("writes no third report, no flag and no label (fixtures/java)", () => {
    const java = buildNavigator(javaGraph());
    expect(java.reports?.cycles.map((report) => report.level)).toEqual(["module", "type"]);
    for (const node of java.nodes) {
      expect("isDirectory" in node, node.name).toBe(false);
      expect("label" in node, node.name).toBe(false);
    }
  });
});

// --- a toy with a cycle between two directories -------------------------------

const MODULE_TRAITS = ["TNamed", "TModule", "TWithChildren"];
const dir = (path: string): Entity =>
  ({ id: `ts:${path}#dir`, kind: "directory", traits: MODULE_TRAITS, name: path, isStub: false, definedIn: [`${path}/`] }) as unknown as Entity;
const file = (path: string, parent: string): Entity =>
  ({
    id: `ts:${path.replaceAll("/", "%2F")}`,
    kind: "module",
    traits: [...MODULE_TRAITS, "TChildOf"],
    name: path,
    isStub: false,
    definedIn: [path],
    parent: `ts:${parent}#dir`,
  }) as unknown as Entity;
const imports = (from: string, to: string): Edge =>
  ({
    edge: "import",
    from: `ts:${from.replaceAll("/", "%2F")}`,
    to: `ts:${to.replaceAll("/", "%2F")}`,
    provenance: "declared",
    anchor: { file: from, span: [1, 1] },
  }) as unknown as Edge;

function toy(): NavigatorModel {
  const model = {
    schemaVersion: "1.4.0",
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [dir("a"), dir("b"), file("a/x.ts", "a"), file("a/w.ts", "a"), file("b/y.ts", "b")],
    edges: [imports("a/x.ts", "b/y.ts"), imports("b/y.ts", "a/w.ts")],
  } as unknown as Model;
  return buildNavigator(buildGraph(loadModels(model, { sources: ["demo"] }).union));
}

describe("the directory cycle report", () => {
  it("maps a cycle between directories onto their rows", () => {
    const model = toy();
    const [moduleReport, , directoryReport] = model.reports?.cycles ?? [];
    expect(moduleReport?.components).toEqual([]);
    expect(directoryReport?.level).toBe("directory");
    expect(directoryReport?.components).toHaveLength(1);
    const component = directoryReport?.components[0];
    expect(component?.members.map((index) => model.nodes[index]?.name).sort()).toEqual(["a", "b"]);
    expect(component?.weight).toBe(2);
    expect(named(model, "a").metrics).toEqual({ fanIn: 1, fanOut: 1, instability: 0.5 });
  });
});

// --- stripping the directories changes nothing but the tree ------------------

const FIXTURE = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));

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

/** A node as its index-free content: what must not move when the tree's shape does. */
function nodeKey(model: NavigatorModel, index: number): string {
  const node = model.nodes[index] as NavNode;
  if (node.id !== undefined) return node.id;
  const owner = node.parent === undefined ? "" : nodeKey(model, node.parent);
  const anchor = node.anchor === undefined ? "" : `${model.files[node.anchor[0]]}:${node.anchor[1]}-${node.anchor[2]}`;
  return `${owner} > ${node.category} ${node.name} ${node.signature ?? ""} ${anchor}`;
}

function contentOf(model: NavigatorModel): { nodes: string[]; deps: string[] } {
  const nodes = model.nodes
    .flatMap((node, index) => {
      if (node.isDirectory === true) return [];
      const { name, id, kind, category, isStub, signature, metrics } = node;
      const anchor = node.anchor === undefined ? undefined : [model.files[node.anchor[0]], node.anchor[1], node.anchor[2]];
      const declaredType = node.declaredType === undefined ? undefined : nodeKey(model, node.declaredType);
      return [JSON.stringify({ key: nodeKey(model, index), name, id, kind, category, isStub, signature, anchor, declaredType, metrics })];
    })
    .sort();
  const deps = model.deps
    .map((dep) =>
      JSON.stringify({
        ...dep,
        from: nodeKey(model, dep.from),
        to: nodeKey(model, dep.to),
        member: dep.member === undefined ? undefined : nodeKey(model, dep.member),
        toMember: dep.toMember === undefined ? undefined : nodeKey(model, dep.toMember),
        anchor: [model.files[dep.anchor[0]], dep.anchor[1], dep.anchor[2]],
      }),
    )
    .sort();
  return { nodes, deps };
}

describe("stripping the directory entities and their parents", () => {
  const model = readModelFileSync(FIXTURE);
  const graphOfModel = (m: Model): CodeGraph => buildGraph(loadModels(m, { sources: ["fixtures/typescript"] }).union);
  const withDirs = buildNavigator(graphOfModel(model));
  const without = buildNavigator(graphOfModel(stripDirectories(model)));

  it("keeps every other node's name, id, kind, anchor, signature and metrics", () => {
    expect(contentOf(withDirs).nodes).toEqual(contentOf(without).nodes);
    expect(withDirs.nodes.length - without.nodes.length).toBe(8);
  });

  it("keeps the dependency rows, up to index renumbering, and the diagnostics", () => {
    expect(contentOf(withDirs).deps).toEqual(contentOf(without).deps);
    expect(withDirs.diagnostics).toEqual(without.diagnostics);
  });

  it("keeps the module and type cycle reports; the stripped model writes no third", () => {
    expect(without.reports?.cycles.map((report) => report.level)).toEqual(["module", "type"]);
    expect(withDirs.reports?.cycles.slice(0, 2).map((report) => report.tangle)).toEqual(without.reports?.cycles.map((report) => report.tangle));
  });
});
