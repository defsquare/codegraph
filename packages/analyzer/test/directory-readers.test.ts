import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type Entity, type Model } from "@codegraph/core";

import { buildGraph, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { isDirectoryModule } from "../src/fold.js";
import { fileDependencies, fileMeasures, joinOnPaths } from "../src/evolution.js";

/**
 * M27 (PLAN §28.2, §28.7 "a reader opens a directory row as a file"): the
 * history join reaches files through ANCHORS, never through the file table or
 * `definedIn`, so a directory row (a path ending with `/`) never enters its
 * domain. That is an accident of how `fileDependencies` was written, so it is
 * pinned here on the TypeScript fixture, which holds 8 directories.
 */

const fixture = readModelFileSync(fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url)));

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

const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["fixtures/typescript"] }).union);
const withDirs = graphOf(fixture);
const without = graphOf(stripDirectories(fixture));
const directories = fixture.entities.filter(isDirectoryModule);
const directoryPaths = directories.flatMap((entity) => (entity as { definedIn?: string[] }).definedIn ?? []);

describe("the history join never reaches a directory row", () => {
  it("the fixture's directories have no anchor, and their one definedIn row ends with '/'", () => {
    expect(directories).toHaveLength(8);
    for (const entity of directories) expect((entity as { anchor?: unknown }).anchor, entity.id).toBeUndefined();
    expect(directoryPaths).toHaveLength(8);
    expect(directoryPaths.every((path) => path.endsWith("/"))).toBe(true);
  });

  it("fileDependencies: the same files and edges with and without directories, none a directory", () => {
    const a = fileDependencies(withDirs);
    const b = fileDependencies(without);
    expect([...a.files].sort()).toEqual([...b.files].sort());
    expect(a.edges).toEqual(b.edges);
    expect([...a.files].filter((file) => file.endsWith("/"))).toEqual([]);
    expect(a.files.size).toBeGreaterThan(0);
  });

  it("fileMeasures: the same per-file lines, branches and cycles (a file's parent is now a directory, with no anchor)", () => {
    const a = fileMeasures(withDirs, fileDependencies(withDirs));
    const b = fileMeasures(without, fileDependencies(without));
    expect([...a.entries()]).toEqual([...b.entries()]);
  });

  it("joinOnPaths: a history path that names a directory joins nothing", () => {
    const join = joinOnPaths(fileDependencies(withDirs).files, ["src/packages/order/src/", "packages/order/src/", "src/packages/order/src/order.ts"]);
    expect([...join.modelOf.entries()]).toEqual([["src/packages/order/src/order.ts", "packages/order/src/order.ts"]]);
  });
});
