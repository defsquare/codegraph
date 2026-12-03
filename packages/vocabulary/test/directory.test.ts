import { fileURLToPath } from "node:url";
import { readModelFileSync, type Entity, type Model } from "@codegraph/core";
import { buildGraph, isDirectoryModule, loadModels, type CodeGraph } from "@codegraph/analyzer";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildVocabulary, operationScope } from "../src/aggregate.js";
import { vocabularyToJsonString, type VocabularyArtifact, type VocabularyScope } from "../src/artifact.js";
import { vocabularyCarriers, type Carrier } from "../src/carriers.js";
import { expectClosed } from "./closure.js";
import { cls, dir, directoryCorpus, file, graphOf, method } from "./toy.js";

/**
 * A directory as a vocabulary scope (PLAN.md §28.4, M27c): the words of every
 * name below it — its own, its subdirectories', every file module's under it
 * at any depth and everything those hold — each entity counted once. A file's
 * scope keeps its words; a directory is no module scope, so a term's
 * `modules` and `exclusive` count files as they did before directories.
 */

const ts = (entities: readonly Entity[]) => graphOf([{ lang: "ts", entities }]);

/** A scope's table as `text → [weight, occurrences, carriers]`. */
function rowsOf(artifact: VocabularyArtifact, scope: VocabularyScope | undefined): Record<string, readonly number[]> {
  return Object.fromEntries((scope?.terms ?? []).map(([term, ...counts]) => [artifact.terms[term]?.text ?? "?", counts]));
}

const scopeById = (artifact: VocabularyArtifact, id: string): VocabularyScope | undefined =>
  artifact.scopes.find((scope) => scope.id === id);

describe("the hand-counted directory corpus", () => {
  const graph = ts(directoryCorpus());
  const artifact = buildVocabulary(graph);

  it("lists the corpus, then directories, then modules, then types, each level in id order", () => {
    expect(artifact.scopes.map((scope) => [scope.level, scope.id, scope.parent])).toEqual([
      ["corpus", undefined, undefined],
      ["directory", "ts:src#dir", 0],
      ["directory", "ts:src%2Fbilling#dir", 1],
      ["module", "ts:main.ts", 0],
      ["module", "ts:src%2Fbilling%2Finvoice.ts", 2],
      ["module", "ts:src%2Forder.ts", 1],
      ["type", "ts:main.ts/Main", 3],
      ["type", "ts:src%2Fbilling%2Finvoice.ts/Invoice", 4],
      ["type", "ts:src%2Forder.ts/Order", 5],
    ]);
    expect(artifact.scopes[1]).toMatchObject({ name: "src", kind: "directory" });
  });

  it("counts every name below a directory once, at the weight its own scope gives it", () => {
    // src: its own name, src/billing, both files, Order, total, the parameter, Invoice, its property, billOrder.
    expect(artifact.scopes.map((scope) => scope.entities)).toEqual([12, 10, 5, 2, 4, 4, 1, 2, 3]);
    // `order`: src/order.ts 8, Order 8, the parameter 1, Invoice's property 4, billOrder 3.
    expect(rowsOf(artifact, artifact.scopes[1])["order"]).toEqual([24, 5, 5]);
    expect(rowsOf(artifact, artifact.scopes[2])["order"]).toEqual([7, 2, 2]);
    expect(rowsOf(artifact, artifact.scopes[5])["order"]).toEqual([17, 3, 3]);
    expect(rowsOf(artifact, artifact.scopes[0])["order"]).toEqual([24, 5, 5]);
    // `src`: the directory's own name 8, and 1 as the qualifier of src/billing and of both files.
    expect(rowsOf(artifact, artifact.scopes[1])["src"]).toEqual([11, 4, 4]);
    expect(rowsOf(artifact, artifact.scopes[2])["src"]).toEqual([2, 2, 2]);
    expect(rowsOf(artifact, artifact.scopes[2])["billing"]).toEqual([9, 2, 2]);
    expect(rowsOf(artifact, artifact.scopes[4])["billing"]).toEqual([1, 1, 1]);
  });

  it("counts files, never directories, in a term's modules and exclusive", () => {
    const term = (text: string) => artifact.terms.find((entry) => entry.text === text);
    expect(term("order")).toMatchObject({ modules: 2, types: 2 });
    expect(term("order")).not.toHaveProperty("exclusive");
    expect(term("src")).toMatchObject({ modules: 2, types: 0 });
    // Said by src/billing and by src/billing/invoice.ts: one module scope.
    expect(term("billing")).toMatchObject({ modules: 1, types: 0, exclusive: 4 });
  });

  it("places nothing at the corpus alone", () => {
    expect(artifact.diagnostics.unplaced).toEqual([]);
  });

  it("is closed", () => {
    expectClosed(artifact, graph);
  });

  it("counts an operation inside its module or type, never inside a directory", () => {
    const billOrder = operationScope(graph, artifact, "ts:src%2Fbilling%2Finvoice.ts/billOrder");
    expect(billOrder?.parent).toBe(4);
    const total = operationScope(graph, artifact, "ts:src%2Forder.ts/Order.total");
    expect(total?.parent).toBe(8);
  });

  it("answers a directory's carriers: every name below it that says the word", () => {
    const answer = vocabularyCarriers(graph, artifact).answer({ scope: "ts:src#dir", term: "order" });
    expect(answer).toMatchObject({ status: "found", scope: { level: "directory", id: "ts:src#dir", name: "src" }, weight: 24, total: 5 });
    if (answer.status !== "found") return;
    expect(answer.carriers.map((carrier: Carrier) => [carrier.name, carrier.role, carrier.weight, carrier.id ?? carrier.owner])).toEqual([
      ["src/order.ts", "module", 8, "ts:src%2Forder.ts"],
      ["Order", "type", 8, "ts:src%2Forder.ts/Order"],
      ["order", "attribute", 4, "ts:src%2Fbilling%2Finvoice.ts/Invoice"],
      ["billOrder", "operation", 3, "ts:src%2Fbilling%2Finvoice.ts"],
      ["order", "parameter", 1, "ts:src%2Forder.ts/Order"],
    ]);
    // The directory's own name carries its id, as a module's does.
    const own = vocabularyCarriers(graph, artifact).answer({ scope: "ts:src#dir", term: "src" });
    expect(own).toMatchObject({ status: "found", weight: 11, total: 4 });
    if (own.status !== "found") return;
    expect(own.carriers.map((carrier) => [carrier.id, carrier.kind, carrier.weight])).toEqual([
      ["ts:src#dir", "directory", 8],
      ["ts:src%2Fbilling#dir", "directory", 1],
      ["ts:src%2Fbilling%2Finvoice.ts", "module", 1],
      ["ts:src%2Forder.ts", "module", 1],
    ]);
  });
});

/** The model as it was before M27a: no directory, a file's `parent` and `TChildOf` dropped with it. */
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

describe("fixtures/typescript, against its own model stripped of its directories", () => {
  const model = readModelFileSync(fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url)));
  const graphOfModel = (payload: Model): CodeGraph => buildGraph(loadModels(payload, { sources: ["fixtures/typescript"] }).union);
  const graph = graphOfModel(model);
  const withDirs = buildVocabulary(graph);
  const without = buildVocabulary(graphOfModel(stripDirectories(model)));

  /** A scope as a person compares it: its rows by word, its parent and its index left out. */
  const comparable = (artifact: VocabularyArtifact, scope: VocabularyScope) => {
    const { terms, parent: _parent, ...counts } = scope;
    return { ...counts, terms: terms.map(([term, ...rest]) => [artifact.terms[term]?.text, artifact.terms[term]?.class, ...rest]) };
  };
  const key = (entry: { text: string; class: string }) => `${entry.text} ${entry.class}`;

  it("has its eight directories as directory scopes, and no directory among the modules", () => {
    const directories = withDirs.scopes.filter((scope) => scope.level === "directory");
    expect(directories.map((scope) => scope.name)).toEqual([
      "legacy",
      "packages",
      "packages/order",
      "packages/order/src",
      "packages/order/src/legacy",
      "packages/order/src/ui",
      "packages/pricing",
      "packages/pricing/src",
    ]);
    const modules = withDirs.scopes.filter((scope) => scope.level === "module");
    expect(modules.every((scope) => graph.entity(scope.id ?? "") !== undefined && !isDirectoryModule(graph.entity(scope.id ?? "")!))).toBe(true);
  });

  it("gives every module and type scope the same counts, but for its parent", () => {
    for (const level of ["module", "type"] as const) {
      const a = withDirs.scopes.filter((scope) => scope.level === level).map((scope) => comparable(withDirs, scope));
      const b = without.scopes.filter((scope) => scope.level === level).map((scope) => comparable(without, scope));
      expect(a).toEqual(b);
    }
  });

  it("gives every term the same modules, types and exclusive module", () => {
    const exclusiveId = (artifact: VocabularyArtifact, at: number | undefined) => (at === undefined ? undefined : artifact.scopes[at]?.id);
    const before = new Map(without.terms.map((entry) => [key(entry), entry]));
    for (const entry of withDirs.terms) {
      const old = before.get(key(entry));
      const spread = { modules: entry.modules, types: entry.types, exclusive: exclusiveId(withDirs, entry.exclusive) };
      if (old === undefined) expect(spread, entry.text).toEqual({ modules: 0, types: 0, exclusive: undefined });
      else expect(spread, entry.text).toEqual({ modules: old.modules, types: old.types, exclusive: exclusiveId(without, old.exclusive) });
    }
  });

  it("parents each file module on its directory, and each directory on the one above, or the corpus", () => {
    const at = (index: number | undefined) => (index === undefined ? undefined : withDirs.scopes[index]);
    for (const scope of withDirs.scopes) {
      if (scope.level !== "directory" && scope.level !== "module") continue;
      const above = graph.parentOf(scope.id ?? "");
      const expected = above === undefined ? undefined : above;
      expect(at(scope.parent)?.id, scope.id).toBe(expected);
    }
  });

  it("holds in each directory's own scope its name alone, beside the scopes below it", () => {
    const own = withDirs.scopes
      .map((scope, index) => ({ scope, index }))
      .filter(({ scope }) => scope.level === "directory")
      .map(({ scope, index }) => {
        const below = withDirs.scopes.filter((other) => other.parent === index && (other.level === "directory" || other.level === "module"));
        return scope.entities - below.reduce((sum, other) => sum + other.entities, 0);
      });
    expect(own).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("is closed", () => {
    expectClosed(withDirs, graph);
  });
});

describe("properties, over generated directory trees", () => {
  // Directory i hangs under the root or an earlier one (so some hold no file);
  // each file under the root or one directory, with a class and a method.
  const WORDS = ["order", "line", "billing", "src", "ui"];
  const tree = fc
    .integer({ min: 0, max: 5 })
    .chain((dirs) =>
      fc.record({
        dirs: fc.tuple(...Array.from({ length: dirs }, (_, i) => fc.tuple(fc.integer({ min: -1, max: i - 1 }), fc.constantFrom(...WORDS)))),
        files: fc.array(fc.tuple(fc.integer({ min: -1, max: dirs - 1 }), fc.constantFrom(...WORDS)), { minLength: 1, maxLength: 6 }),
      }),
    )
    .map(({ dirs, files }) => {
      const paths: string[] = [];
      const entities: Entity[] = [];
      dirs.forEach(([parent, word], i) => {
        const path = parent === -1 ? `${word}${i}` : `${paths[parent]}/${word}${i}`;
        paths.push(path);
        entities.push(dir(path, parent === -1 ? undefined : dir(paths[parent] ?? "").id));
      });
      files.forEach(([at, word], j) => {
        const module = file(at === -1 ? `${word}${j}.ts` : `${paths[at]}/${word}${j}.ts`, at === -1 ? undefined : dir(paths[at] ?? "").id);
        const type = `${module.id}/${word}Type`;
        entities.push(module, cls(type, `${word}Type`, module.id), method(`${type}.get${word}`, `get${word}`, type));
      });
      return entities;
    });

  it("is closed, and each directory's own share is its name alone", () => {
    fc.assert(
      fc.property(tree, (entities) => {
        const graph = ts(entities);
        const artifact = buildVocabulary(graph);
        expectClosed(artifact, graph);
        artifact.scopes.forEach((scope, index) => {
          if (scope.level !== "directory") return;
          const below = artifact.scopes.filter((other) => other.parent === index && other.level !== "type");
          expect(scope.entities - below.reduce((sum, other) => sum + other.entities, 0)).toBe(1);
        });
      }),
    );
  });

  it("writes the same bytes whatever the order the entities arrive in", () => {
    fc.assert(
      fc.property(
        tree.chain((entities) => fc.tuple(fc.constant(entities), fc.shuffledSubarray(entities, { minLength: entities.length }))),
        ([entities, shuffled]) => {
          expect(vocabularyToJsonString(buildVocabulary(ts(shuffled)))).toBe(vocabularyToJsonString(buildVocabulary(ts(entities))));
        },
      ),
    );
  });
});
