import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type Entity, type Model } from "@codegraph/core";
import { buildDomainFacts, buildGraph, isDirectoryModule, loadModels } from "@codegraph/analyzer";
import { buildWalk } from "../src/order.js";
import { planRun } from "../src/plan.js";
import { createSourceReader } from "../src/source.js";
import { collectUnits } from "../src/units.js";
import { EXPLAIN, toySpeller } from "./fixture.js";

/**
 * M27 (PLAN §28.7 "a reader opens a directory row as a file"): explain reads
 * source through ANCHORS (`source.ts`), never through `definedIn` or a parent
 * chain, and a directory has no anchor. Pinned on the TypeScript fixture with
 * a reader that records every path it is asked for and serves the corpus: the
 * paths asked are the same with and without directories, every one a file of
 * the corpus, none a directory row.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE = join(ROOT, "fixtures/typescript/src");
const fixture = readModelFileSync(join(ROOT, "fixtures/typescript/expected/model.jsonl"));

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

/** Every path the plan's prompts asked the reader for, and the ones it could not serve. */
function asked(model: Model): { paths: string[]; misses: readonly string[] } {
  const paths = new Set<string>();
  const reader = createSourceReader((relative) => {
    paths.add(relative);
    try {
      return readFileSync(join(SOURCE, relative), "utf8");
    } catch {
      return undefined;
    }
  });
  const graph = buildGraph(loadModels(model, { sources: ["fixtures/typescript"] }).union);
  const facts = buildDomainFacts(graph);
  const units = collectUnits(graph, facts);
  const walk = buildWalk(units, graph);
  const env = { graph, facts, units, reader, unitOf: walk.unitOf, speller: toySpeller(graph), spec: EXPLAIN };
  planRun(walk, new Map(), env, { models: { leaf: "m", rollup: "m" }, depth: 1, maxLines: 50, maxScc: 8, force: false, maxCalls: undefined, inScope: undefined, terms: 20 });
  return { paths: [...paths].sort(), misses: reader.misses() };
}

describe("explain's source reader is never asked for a directory", () => {
  const a = asked(fixture);

  it("asks for the corpus's files, every one found, none a directory row", () => {
    expect(a.paths.length, "a plan that read nothing pins nothing").toBeGreaterThan(20);
    expect(a.misses).toEqual([]);
    expect(a.paths.filter((path) => path.endsWith("/"))).toEqual([]);
    const directoryRows = fixture.entities.filter(isDirectoryModule).flatMap((entity) => (entity as { definedIn?: string[] }).definedIn ?? []);
    expect(directoryRows).toHaveLength(8);
    expect(a.paths.filter((path) => directoryRows.includes(path))).toEqual([]);
  });

  it("asks for the same paths as the model without directories", () => {
    expect(a.paths).toEqual(asked(stripDirectories(fixture)).paths);
  });
});
