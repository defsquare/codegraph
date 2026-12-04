import { describe, expect, it } from "vitest";
import { directoryDepth, directoryImportGraph, isDirectoryModule, sortIds } from "@codegraph/analyzer";
import { COMPLETION_TOKENS_PER_BLOCK, summaryOf } from "../src/explain-spec.js";
import { renderPrompts } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import { ANSWER_BLOCKS, BASE_LEVELS, InsightRecord, LEVELS, responseSchemaName, type ModuleBlock, type WalkRecord } from "../src/schema.js";
import { LEVEL_RANK } from "../src/sidecar.js";
import { EXPLAIN } from "./fixture.js";
import { FIXTURE_LANGS, NO_DIRECTORY_LANGS, OPTIONS, SYN, filledBy, loadFixture, loadSynthetic, planned, type FixtureLang } from "./directory-fixture.js";

/**
 * M27d, the level `directory` (PLAN.md §28.4): a directory module with a unit
 * below it is a unit of its own, asked after its files and subdirectories and
 * shown their answers — and only when the walk names the level. Named, it
 * changes no other unit; not named, nothing differs at all.
 */

const TS = loadFixture("typescript");
const DIRS = [
  "ts:legacy#dir",
  "ts:packages#dir",
  "ts:packages%2Forder#dir",
  "ts:packages%2Forder%2Fsrc#dir",
  "ts:packages%2Forder%2Fsrc%2Flegacy#dir",
  "ts:packages%2Forder%2Fsrc%2Fui#dir",
  "ts:packages%2Fpricing#dir",
  "ts:packages%2Fpricing%2Fsrc#dir",
];
const SRC = "ts:packages%2Forder%2Fsrc#dir";

/**
 * The directory units of every fixture, read by hand off its tree under `fixtures/<lang>/src`: each directory there
 * holds a file with a unit, at some depth, so each is one. Elixir's `mix.exs` and Python's `conftest.py` sit at the
 * root, under none; Python's `env/`, `.tox/`, `vendor/` and `__pycache__/` are not read, so none of theirs is written.
 */
const DIRECTORY_UNITS: Readonly<Record<FixtureLang, readonly string[]>> = {
  typescript: DIRS,
  elixir: [
    "ex:config#dir",
    "ex:lib#dir",
    "ex:lib%2Facme_order#dir",
    "ex:lib%2Facme_order%2Flegacy#dir",
    "ex:lib%2Facme_order%2Fpricing#dir",
    "ex:lib%2Facme_order%2Fschema#dir",
    "ex:test#dir",
    "ex:test%2Facme_order#dir",
  ],
  python: [
    "python:bin#dir",
    "python:src#dir",
    "python:src%2Facme#dir",
    "python:src%2Facme_order#dir",
    "python:src%2Facme_order%2F_vendor#dir",
    "python:src%2Facme_order%2Flegacy#dir",
    "python:src%2Facme_order%2Forders#dir",
    "python:src%2Facme_order%2Fpricing#dir",
    "python:src%2Facme_plugins#dir",
    "python:tests#dir",
    "python:tests%2Fintegration#dir",
    "python:tests%2Funit#dir",
  ],
  java: [],
  csharp: [],
  ruby: [],
};

describe("the levels", () => {
  it("are the three every walk walks, then directory, appended: a stored level index keeps its meaning", () => {
    expect(BASE_LEVELS).toEqual(["operation", "type", "module"]);
    expect(LEVELS).toEqual(["operation", "type", "module", "directory"]);
    expect(LEVEL_RANK).toEqual({ operation: 0, type: 1, module: 2, directory: 3 });
  });
});

describe("directory units", () => {
  it("exist only when asked for: the plain call collects none and holds the three levels", () => {
    const plain = planned(TS).units;
    expect(plain.directories.size).toBe(0);
    expect(plain.levels).toEqual(BASE_LEVELS);
    expect(plain.levelOf(SRC)).toBeUndefined();
  });

  it("asked for, every directory module with a unit below it is one, and levelOf answers directory", () => {
    const asked = planned(TS, { collect: { directories: true } }).units;
    expect([...asked.directories.keys()]).toEqual(DIRS);
    expect(asked.levels).toEqual(LEVELS);
    for (const id of DIRS) expect(asked.levelOf(id)).toBe("directory");
    const plain = planned(TS).units;
    expect([...asked.operations.keys()]).toEqual([...plain.operations.keys()]);
    expect([...asked.types.keys()]).toEqual([...plain.types.keys()]);
    expect([...asked.modules.keys()]).toEqual([...plain.modules.keys()]);
  });

  it("holds the module and directory units directly below it, each sorted", () => {
    const asked = planned(TS, { collect: { directories: true } }).units;
    const src = asked.directories.get(SRC)!;
    expect(src.directories).toEqual(["ts:packages%2Forder%2Fsrc%2Flegacy#dir", "ts:packages%2Forder%2Fsrc%2Fui#dir"]);
    expect(src.modules).toHaveLength(19);
    expect(src.modules).toEqual(sortIds(src.modules));
    expect(src.modules.every((id) => TS.graph.parentOf(id) === SRC && asked.modules.has(id))).toBe(true);
    expect(asked.directories.get("ts:packages#dir")).toMatchObject({ directories: ["ts:packages%2Forder#dir", "ts:packages%2Fpricing#dir"], modules: [], kind: "directory", name: "packages" });
  });

  it("a directory with no unit below it, at any depth, is none", () => {
    const asked = planned(loadSynthetic(), { collect: { directories: true } }).units;
    expect([...asked.directories.keys()]).toEqual([SYN.src, SYN.domain, SYN.infra]);
    expect(asked.levelOf(SYN.assets)).toBeUndefined();
    expect(asked.levelOf(SYN.img)).toBeUndefined();
  });

  for (const [lang, one] of [
    ["elixir", { id: "ex:test#dir", directories: ["ex:test%2Facme_order#dir"], modules: ["ex:test%2Ftest_helper.exs"], name: "test" }],
    ["python", { id: "python:src#dir", directories: ["python:src%2Facme#dir", "python:src%2Facme_order#dir", "python:src%2Facme_plugins#dir"], modules: ["python:src%2Facme.py"], name: "src" }],
  ] as const) {
    it(`on ${lang}, asked for, every directory module is one, holding what is written directly in it`, () => {
      const loaded = loadFixture(lang);
      const asked = planned(loaded, { collect: { directories: true } }).units;
      expect([...asked.directories.keys()]).toEqual(DIRECTORY_UNITS[lang]);
      expect(loaded.graph.ids().filter((id) => isDirectoryModule(loaded.graph.entity(id)!))).toEqual(DIRECTORY_UNITS[lang]);
      for (const id of DIRECTORY_UNITS[lang]) expect(asked.levelOf(id)).toBe("directory");
      expect(asked.directories.get(one.id)).toMatchObject({ directories: one.directories, modules: one.modules, kind: "directory", name: one.name });
      const plain = planned(loaded).units;
      expect(plain.directories.size).toBe(0);
      expect([...asked.operations.keys()]).toEqual([...plain.operations.keys()]);
      expect([...asked.types.keys()]).toEqual([...plain.types.keys()]);
      expect([...asked.modules.keys()]).toEqual([...plain.modules.keys()]);
    });
  }

  it("a model without directories has none, asked or not", () => {
    for (const lang of NO_DIRECTORY_LANGS) {
      const loaded = loadFixture(lang);
      expect(loaded.graph.ids().some((id) => isDirectoryModule(loaded.graph.entity(id)!)), lang).toBe(false);
      expect(planned(loaded, { collect: { directories: true } }).units.directories.size, lang).toBe(0);
    }
  });
});

describe("the order", () => {
  const { units, walk } = planned(TS, { collect: { directories: true } });

  it("a directory depends on the units directly below it and on nothing else, and nothing but a directory depends on one", () => {
    for (const directory of units.directories.values()) {
      const unit = walk.unitOf.get(directory.id)!;
      expect(unit.level).toBe("directory");
      expect(unit.members).toEqual([directory.id]);
      const below = [...directory.modules, ...directory.directories].map((id) => walk.unitOf.get(id)!.id);
      expect(unit.deps).toEqual(sortIds([...new Set(below)]));
    }
    for (const unit of walk.units) {
      for (const dep of unit.deps) if (walk.unitOf.get(dep)!.level === "directory") expect(unit.level).toBe("directory");
    }
  });

  it("a directory is asked after its files and subdirectories", () => {
    const position = new Map(walk.units.map((unit, i) => [unit.id, i]));
    for (const directory of units.directories.values()) {
      const unit = walk.unitOf.get(directory.id)!;
      for (const dep of unit.deps) {
        expect(position.get(dep)!).toBeLessThan(position.get(unit.id)!);
        expect(walk.unitOf.get(dep)!.layer).toBeLessThan(unit.layer);
      }
    }
  });
});

describe("naming the level changes no other unit", () => {
  for (const lang of FIXTURE_LANGS) {
    it(`on ${lang}: the same units in the same relative order, the same fingerprints and statuses, plus one step per directory`, () => {
      const loaded = lang === "typescript" ? TS : loadFixture(lang);
      const off = planned(loaded).plan;
      const on = planned(loaded, { collect: { directories: true } }).plan;
      const base = on.steps.filter((step) => step.unit.level !== "directory");
      expect(base.map((s) => [s.unit.id, s.status, s.fingerprint, s.calls, s.promptTokens, s.completionTokens])).toEqual(
        off.steps.map((s) => [s.unit.id, s.status, s.fingerprint, s.calls, s.promptTokens, s.completionTokens]),
      );
      expect(sortIds(on.steps.filter((step) => step.unit.level === "directory").map((step) => step.unit.id))).toEqual(sortIds(DIRECTORY_UNITS[lang]));
      for (const level of BASE_LEVELS) expect(on.estimates.byLevel[level]).toEqual(off.estimates.byLevel[level]);
    });
  }

  it("a store filled without the level plans zero calls at the three other levels, one per directory", () => {
    const off = planned(TS).plan;
    const on = planned(TS, { collect: { directories: true }, existing: filledBy(off) }).plan;
    for (const step of on.steps) {
      if (step.unit.level === "directory") expect(step.status, step.unit.id).toBe("llm");
      else expect(["reuse", "template"], step.unit.id).toContain(step.status);
    }
    expect(on.estimates.byLevel.directory).toMatchObject({ units: 8, calls: 8 });
    for (const level of BASE_LEVELS) expect(on.estimates.byLevel[level].calls).toBe(0);
  });

  it("the estimate has a directory row exactly when the walk walks the level", () => {
    expect("directory" in planned(TS).plan.estimates.byLevel).toBe(false);
    expect(planned(TS, { collect: { directories: true } }).plan.estimates.byLevel.directory?.units).toBe(8);
    expect(planned(loadFixture("java"), { collect: { directories: true } }).plan.estimates.byLevel.directory).toEqual({ calls: 0, promptTokens: 0, completionTokens: 0, units: 0 });
  });
});

describe("a directory's pack and prompt", () => {
  // Every unit holds a record: a directory's pack quotes its subdirectories' as its files'.
  const on = planned(TS, { collect: { directories: true }, existing: filledBy(planned(TS, { collect: { directories: true } }).plan) });

  it("shows the units below it as its parts, directories first, then by id, with its imports at its own depth", () => {
    const pack = on.pack(SRC);
    expect(pack.level).toBe("directory");
    const [member] = pack.members;
    expect(member).toMatchObject({ id: SRC, level: "directory", kind: "directory", name: "packages/order/src", source: undefined, glossary: [] });
    const directory = on.units.directories.get(SRC)!;
    expect(member!.parts.map((p) => p.id)).toEqual([...directory.directories, ...directory.modules]);
    const folded = directoryImportGraph(TS.graph, undefined, directoryDepth(TS.graph, SRC));
    const expected = folded
      .outgoing(SRC)
      .filter((edge) => !edge.selfLoop)
      .map((edge) => ({ name: folded.node(edge.to)?.name ?? edge.to, count: edge.count, external: folded.node(edge.to)?.isStub ?? true }));
    expect(expected.length, "the fixture's src imports something outside it").toBeGreaterThan(0);
    expect(member!.imports).toEqual(expected);
    expect(pack.dependencies).toEqual([]);
  });

  it("its prompt names the unit a directory, heads its parts as what is written in it, and quotes their records", () => {
    const pack = on.pack(SRC);
    const [prompt] = renderPrompts(pack, 4);
    expect(prompt!.schemaName).toBe("codegraph_directory");
    expect(prompt!.user.split("\n")[0]).toBe(`# Unit: directory ${SRC}`);
    expect(prompt!.user).toContain("Directories and files in this directory, as already explained:");
    const directory = on.units.directories.get(SRC)!;
    for (const id of [...directory.directories, ...directory.modules]) expect(prompt!.user).toContain(`About ${id}.`);
    expect(prompt!.system).toContain("Specy Module made of the files and directories below it");
  });

  it("its prompt does not say it depends on nothing in the corpus: what it imports is listed, and never ordered", () => {
    const [prompt] = renderPrompts(on.pack(SRC), 4);
    expect(prompt!.user).toContain("- packages/pricing/src ×1");
    expect(prompt!.user).not.toContain("(no dependencies inside the corpus)");
    expect(prompt!.user).toContain("## What the dependencies do\n(a directory is shown by what is written in it; what the code below it imports is listed under Imports)");
    // Any other level keeps the line it always had.
    const module = on.walk.units.find((unit) => unit.level === "module" && unit.deps.length === 0)!;
    const pack = on.pack(module.id);
    if (pack.dependencies.length === 0) expect(renderPrompts(pack, 4)[0]!.user).toContain("(no dependencies inside the corpus)");
  });
});

describe("explain answers a directory with a module block", () => {
  it("validates a ModuleBlock with its words and an empty glossary", () => {
    const block: ModuleBlock = {
      name: "Orders", description: "The order package.", serviceKind: null, boundedContextHint: { name: "Ordering", rationale: "r" },
      sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.7,
    };
    expect(ANSWER_BLOCKS.directory.parse(block)).toEqual(block);
    expect(() => ANSWER_BLOCKS.directory.parse({ ...block, glossary: undefined })).toThrow();
    expect(responseSchemaName("directory")).toBe("codegraph_directory");
    // A directory answers a module block, priced at the module figure of prompt 2: no live run of prompt 3 asked one (M31i).
    expect(COMPLETION_TOKENS_PER_BLOCK.directory).toBe(530);
    expect(summaryOf({ level: "directory", block })).toEqual({ description: "The order package.", concept: "context: Ordering" });
    const record = { t: "i", id: SRC, level: "directory", kind: "directory", name: "packages/order/src", origin: "llm", prompt: "3", block, fingerprint: "f".repeat(64) };
    expect(InsightRecord.parse(record)).toEqual(record);
  });

  it("a run records a directory unit with its kind and name and no file, after the records below it", async () => {
    const off = planned(TS).plan;
    const existing = filledBy(off);
    const { plan, env } = planned(TS, { collect: { directories: true }, existing });
    const requests: CompletionRequest[] = [];
    const complete: Completer = async (request) => {
      requests.push(request);
      const block = {
        name: "D", description: "A directory.", serviceKind: null, boundedContextHint: null,
        sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5,
      };
      return { json: block, model: request.model };
    };
    const book = memoryBook<WalkRecord>(existing.values(), EXPLAIN);
    const result = await executeRun<WalkRecord>(plan, env, book, complete, { maxScc: OPTIONS.maxScc, depth: 1, maxLines: OPTIONS.maxLines, terms: OPTIONS.terms }, { concurrency: 1 });
    expect(result.counts.llm).toBe(8);
    expect(requests.map((r) => r.schemaName)).toEqual(Array(8).fill("codegraph_directory"));
    const written = result.records.filter((r) => r.level === "directory");
    expect(written.map((r) => r.id)).toEqual(DIRS);
    for (const record of written) {
      expect(record.kind).toBe("directory");
      expect(record.name).toBe(TS.graph.entity(record.id)!.name);
      expect(record.file).toBeUndefined();
      expect(record.model).toBe("r");
    }
    // The outer directories were asked after the inner ones, and quoted what those answered.
    const packages = requests.find((r) => r.user.startsWith("# Unit: directory ts:packages#dir\n"))!;
    expect(packages.user).toContain("A directory.");
  });
});
