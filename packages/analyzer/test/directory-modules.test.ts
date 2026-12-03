import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelRecordsSync, SCHEMA_VERSION, type Edge, type Entity, type Model } from "@codegraph/core";

import { buildGraph, type CodeGraph } from "../src/graph.js";
import { loadDecodedModels, loadModels } from "../src/load.js";
import { containingModule, foldGraph, isDirectoryModule, type FoldLevel } from "../src/fold.js";
import { buildDomainFacts, domainFactsToJsonString } from "../src/domain-facts.js";
import { importGraph, typeDependencyGraph } from "../src/queries.js";
import { coupling } from "../src/metrics/coupling.js";
import { cycles } from "../src/metrics/cycles.js";
import { toDot } from "../src/exports/dot.js";
import { couplingToCsv, cyclesToCsv, foldedGraphToCsv } from "../src/exports/csv.js";
import { couplingToJson, cyclesToJson, foldedGraphToJson, toJsonString } from "../src/exports/json.js";
import { identityView, internalOnly, type View } from "../src/views.js";
import { importModel, openStore, readStoreRecords } from "../src/store/import.js";
import { directoryModuleIds, foldFromStore, importGraphFromStore } from "../src/store/fold-sql.js";
import { renderStoreIds, storeLang } from "../src/store/ids.js";
import { compileSelector } from "../src/selectors.js";
import { fileDependencies } from "../src/evolution.js";
import { typescriptFixture } from "./fixture.js";

/**
 * M27a (PLAN §28.2, §28.3): a DIRECTORY MODULE — a module whose `definedIn`
 * names a directory row (a path ending with `/`) — is where a file is written,
 * not code. Adding directories to a model must change nothing that was paid
 * for or reported: the property below strips them and compares every output
 * that exists today, byte for byte.
 *
 *   src/                          directory
 *     domain/                     directory
 *       order.ts                  module: class Order { total() }, function price()
 *     infra/                      directory
 *       repo.ts                   module: class Repo { save() }
 *   main.ts                       module at the root: no parent
 *   lodash                        stub module
 *
 * order.ts ⇄ repo.ts import each other (a module cycle), main.ts imports repo.ts
 * and lodash.
 */

const DIR_SRC = "ts:src#dir";
const DIR_DOMAIN = "ts:src%2Fdomain#dir";
const DIR_INFRA = "ts:src%2Finfra#dir";
const ORDER = "ts:src%2Fdomain%2Forder.ts";
const REPO = "ts:src%2Finfra%2Frepo.ts";
const MAIN = "ts:main.ts";
const LODASH = "ts:lodash";

const INVOCABLE = ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];
const CLASS = ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"];

function directory(id: string, path: string, parent?: string): Entity {
  return {
    id,
    kind: "directory",
    traits: parent === undefined ? ["TNamed", "TModule", "TWithChildren"] : ["TNamed", "TModule", "TWithChildren", "TChildOf"],
    name: path,
    isStub: false,
    definedIn: [`${path}/`],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

function fileModule(id: string, path: string, parent?: string): Entity {
  return {
    id,
    kind: "module",
    traits: parent === undefined ? ["TNamed", "TModule", "TWithChildren"] : ["TNamed", "TModule", "TWithChildren", "TChildOf"],
    name: path,
    isStub: false,
    definedIn: [path],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

function type(id: string, name: string, parent: string, file: string, line: number): Entity {
  return { id, kind: "class", traits: CLASS, name, isStub: false, parent, anchor: { file, span: [line, line + 4] } } as unknown as Entity;
}

function invocable(id: string, kind: string, name: string, parent: string, file: string, line: number): Entity {
  return {
    id,
    kind,
    traits: INVOCABLE,
    name,
    signature: `${name}()`,
    parent,
    parameters: [],
    localVariables: [],
    anchor: { file, span: [line, line + 1] },
  } as unknown as Entity;
}

function edge(kind: string, from: string, to: string, file: string, line: number): Edge {
  return { edge: kind, from, to, provenance: "declared", anchor: { file, span: [line, line] } } as unknown as Edge;
}

const O = "src/domain/order.ts";
const R = "src/infra/repo.ts";

function withDirectories(): Model {
  return {
    schemaVersion: SCHEMA_VERSION,
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [
      directory(DIR_SRC, "src"),
      directory(DIR_DOMAIN, "src/domain", DIR_SRC),
      directory(DIR_INFRA, "src/infra", DIR_SRC),
      fileModule(ORDER, O, DIR_DOMAIN),
      type(`${ORDER}/Order`, "Order", ORDER, O, 3),
      invocable(`${ORDER}/Order.total`, "method", "total", `${ORDER}/Order`, O, 4),
      invocable(`${ORDER}/price`, "function", "price", ORDER, O, 10),
      fileModule(REPO, R, DIR_INFRA),
      type(`${REPO}/Repo`, "Repo", REPO, R, 3),
      invocable(`${REPO}/Repo.save`, "method", "save", `${REPO}/Repo`, R, 4),
      fileModule(MAIN, "main.ts"),
      invocable(`${MAIN}/main`, "function", "main", MAIN, "main.ts", 3),
      { id: LODASH, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "lodash", isStub: true, definedIn: [] } as unknown as Entity,
      { id: `${LODASH}/chunk`, kind: "function", traits: ["TNamed", "TInvocable", "TChildOf"], name: "chunk", signature: "chunk()", parent: LODASH } as unknown as Entity,
    ],
    edges: [
      edge("import", ORDER, REPO, O, 1),
      edge("import", REPO, ORDER, R, 1),
      edge("import", MAIN, REPO, "main.ts", 1),
      edge("import", MAIN, LODASH, "main.ts", 2),
      edge("invocation", `${ORDER}/Order.total`, `${ORDER}/price`, O, 5),
      edge("invocation", `${REPO}/Repo.save`, `${ORDER}/Order.total`, R, 5),
      edge("invocation", `${ORDER}/price`, `${REPO}/Repo.save`, O, 11),
      edge("invocation", `${MAIN}/main`, `${REPO}/Repo.save`, "main.ts", 4),
      edge("invocation", `${MAIN}/main`, `${LODASH}/chunk`, "main.ts", 5),
    ],
  } as unknown as Model;
}

/**
 * The same model as an extractor before M27 wrote it: no directory entity, and
 * no `parent`/`TChildOf` on what one held. Generic, so it strips the fixture too.
 */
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

const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["demo"] }).union);

const VIEWS: [string, View][] = [
  ["all", identityView],
  ["internalOnly", internalOnly],
];

/** Every report that exists today, as the bytes a caller would print. */
function reports(graph: CodeGraph): Record<string, string> {
  const out: Record<string, string> = {
    domainFacts: domainFactsToJsonString(buildDomainFacts(graph)),
  };
  for (const [name, view] of VIEWS) {
    const deps = importGraph(graph, view);
    out[`deps/${name}`] = toJsonString({ ...foldedGraphToJson(deps), importDiagnostics: deps.importDiagnostics });
    out[`deps.dot/${name}`] = toDot(deps);
    out[`types/${name}`] = toJsonString(foldedGraphToJson(typeDependencyGraph(graph, view)));
    out[`domainFacts/${name}`] = domainFactsToJsonString(buildDomainFacts(graph, { view }));
    for (const level of ["module", "type"] as FoldLevel[]) {
      const folded = foldGraph(graph, { level, view });
      out[`fold/${level}/${name}`] = toJsonString(foldedGraphToJson(folded));
      out[`fold.csv/${level}/${name}`] = foldedGraphToCsv(folded);
      out[`coupling/${level}/${name}`] = toJsonString(couplingToJson(coupling(folded)));
      out[`coupling.csv/${level}/${name}`] = couplingToCsv(coupling(folded));
      out[`cycles/${level}/${name}`] = toJsonString(cyclesToJson(cycles(folded)));
      out[`cycles.csv/${level}/${name}`] = cyclesToCsv(cycles(folded));
    }
  }
  return out;
}

const scratch = mkdtempSync(join(tmpdir(), "codegraph-directories-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function storeOf(name: string, model: Model) {
  const path = join(scratch, `${name}.jsonl`);
  writeFileSync(path, encodeModelToString(model), "utf8");
  const db = openStore(importModel(path, join(scratch, `${name}.db`)).path);
  return { path, db, graph: buildGraph(loadDecodedModels([model]).union) };
}

describe("a directory module, defined once", () => {
  const graph = graphOf(withDirectories());

  it("is a module whose definedIn names a directory row, never a file module or a stub", () => {
    const directories = graph.ids().filter((id) => isDirectoryModule(graph.entity(id)!));
    expect(directories).toEqual([DIR_SRC, DIR_DOMAIN, DIR_INFRA].sort());
  });

  it("is decided by the file table, not by the kind's name", () => {
    const renamed = { ...graph.entity(DIR_DOMAIN)!, kind: "module" } as Entity;
    expect(isDirectoryModule(renamed)).toBe(true);
    // A file module whose path has no extension (`Makefile`, `bin/codegraph`) is not one.
    expect(isDirectoryModule({ ...graph.entity(MAIN)!, definedIn: ["bin/codegraph"] } as unknown as Entity)).toBe(false);
    // Without TModule, a `/` row names nothing this rule speaks of.
    expect(isDirectoryModule({ id: "x", kind: "class", traits: ["TNamed"], definedIn: ["a/"] } as unknown as Entity)).toBe(false);
  });

  it("is not 'a module all of whose children are modules' (a C# outer namespace)", () => {
    const outer = { id: "cs:A", kind: "namespace", traits: ["TNamed", "TModule", "TWithChildren"], name: "A", isStub: false, definedIn: ["A.cs"] };
    expect(isDirectoryModule(outer as unknown as Entity)).toBe(false);
  });

  it("leaves the nearest self-or-ancestor module of anything in a file the FILE", () => {
    expect(containingModule(graph, ORDER)).toBe(ORDER);
    expect(containingModule(graph, `${ORDER}/Order.total`)).toBe(ORDER);
    expect(containingModule(graph, `${REPO}/Repo`)).toBe(REPO);
  });
});

describe("stripping directories changes nothing", () => {
  const withDirs = graphOf(withDirectories());
  const stripped = graphOf(stripDirectories(withDirectories()));

  it("the stripped model really is the pre-M27 shape (guard against a vacuous pass)", () => {
    expect(withDirs.ids().length - stripped.ids().length).toBe(3);
    expect(stripped.parentOf(ORDER)).toBeUndefined();
    expect(withDirs.parentOf(ORDER)).toBe(DIR_DOMAIN);
  });

  const left = reports(withDirs);
  const right = reports(stripped);
  for (const name of Object.keys(right)) {
    it(`${name} is byte-identical`, () => {
      expect(left[name]).toBe(right[name]);
    });
  }

  it("on the TypeScript fixture (meaningful once the extractor writes directories)", () => {
    const fixture = typescriptFixture();
    const a = reports(buildGraph(loadModels(fixture, { sources: ["fixtures/typescript"] }).union));
    const b = reports(buildGraph(loadModels(stripDirectories(fixture), { sources: ["fixtures/typescript"] }).union));
    for (const name of Object.keys(b)) expect(a[name], name).toBe(b[name]);
  });
});

describe("the SQL twin", () => {
  const store = storeOf("dirs", withDirectories());
  afterAll(() => store.db.close());

  it("names the same directory modules as the in-memory definition", () => {
    const ids = renderStoreIds(store.db, storeLang(store.db), "1");
    const sql = [...directoryModuleIds(store.db)].map((surrogate) => ids.get(surrogate)!).sort();
    const memory = store.graph.ids().filter((id) => isDirectoryModule(store.graph.entity(id)!));
    expect(sql).toEqual(memory);
    expect(sql.length).toBe(3);
  });

  it("folds as the in-memory fold does, at both levels and under both views", () => {
    for (const level of ["module", "type"] as FoldLevel[]) {
      for (const [name, view] of VIEWS) {
        const sql = foldFromStore(store.db, { level, view });
        expect(sql, `${level}/${name}`).toBeDefined();
        expect(toJsonString(foldedGraphToJson(sql!)), `${level}/${name}`).toBe(
          toJsonString(foldedGraphToJson(foldGraph(store.graph, { level, view }))),
        );
      }
    }
  });

  it("answers the import graph as the in-memory one does", () => {
    const sql = importGraphFromStore(store.db)!;
    const memory = importGraph(store.graph);
    expect(toJsonString({ ...foldedGraphToJson(sql), d: sql.importDiagnostics })).toBe(
      toJsonString({ ...foldedGraphToJson(memory), d: memory.importDiagnostics }),
    );
  });

  it("keeps the store's import → export the identity for a model with directories", () => {
    const back = [...readStoreRecords(store.db)];
    expect(back).toEqual([...readModelRecordsSync(store.path)]);
    expect(back.filter((r) => r.t === "f").map((r) => (r as { path: string }).path)).toContain("src/domain/");
  });
});

describe("the TypeScript fixture, as the extractor writes it", () => {
  const fixture = typescriptFixture();

  it("carries directory modules (else the fixture cases hold vacuously)", () => {
    expect(fixture.entities.filter(isDirectoryModule).length).toBeGreaterThan(0);
  });

  it("folds in SQL as in memory, at both levels and under both views", () => {
    const store = storeOf("typescript", fixture);
    try {
      for (const level of ["module", "type"] as FoldLevel[]) {
        for (const [name, view] of VIEWS) {
          expect(toJsonString(foldedGraphToJson(foldFromStore(store.db, { level, view })!)), `${level}/${name}`).toBe(
            toJsonString(foldedGraphToJson(foldGraph(store.graph, { level, view }))),
          );
        }
      }
      const ids = renderStoreIds(store.db, storeLang(store.db), "1");
      expect([...directoryModuleIds(store.db)].map((surrogate) => ids.get(surrogate)!).sort()).toEqual(
        store.graph.ids().filter((id) => isDirectoryModule(store.graph.entity(id)!)),
      );
      expect([...readStoreRecords(store.db)]).toEqual([...readModelRecordsSync(store.path)]);
    } finally {
      store.db.close();
    }
  });
});

describe("what reads files and selectors never opens a directory row", () => {
  const graph = graphOf(withDirectories());

  it("`file:` never names a directory: it reads anchors, and a directory has none", () => {
    const matcher = compileSelector({ type: "file", glob: "src/**" }, graph);
    expect(graph.ids().filter((id) => matcher.matches(id) && isDirectoryModule(graph.entity(id)!))).toEqual([]);
  });

  // §28.2: an accident of how fileDependencies was written (it reads anchors, never the file table), pinned.
  it("fileDependencies goes through anchors: no directory path, the same files and pairs as without directories", () => {
    const withDirs = fileDependencies(graph);
    const stripped = fileDependencies(graphOf(stripDirectories(withDirectories())));
    expect([...withDirs.files].filter((file) => file.endsWith("/"))).toEqual([]);
    expect([...withDirs.files].sort()).toEqual([...stripped.files].sort());
    expect(withDirs.edges).toEqual(stripped.edges);
  });
});
