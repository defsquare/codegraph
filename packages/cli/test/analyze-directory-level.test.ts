import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { isDirectoryModule } from "@codegraph/analyzer";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `analyze --level directory [--depth N]` (PLAN §28.3) end to end. The
 * TypeScript fixture is the one model whose extractor writes directories; the
 * nodes expected are read off its SOURCE TREE (`fixtures/typescript/src`, the
 * root it was extracted from), never off a report. The Java fixture has none,
 * so there the directory fold must be the module fold.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE = join(ROOT, "fixtures/typescript/src");
const scratch = mkdtempSync(join(tmpdir(), "codegraph-analyze-directory-level-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A private copy, so the store this suite builds lands in the scratch directory, never beside a fixture. */
function copied(name: string, from: string): string {
  mkdirSync(join(scratch, name));
  const path = join(scratch, name, "model.jsonl");
  copyFileSync(from, path);
  return path;
}

const TS_SOURCE = join(ROOT, "fixtures/typescript/expected/model.jsonl");
const TS = copied("typescript", TS_SOURCE);
const JAVA = copied("java", join(ROOT, "fixtures/java/expected/model.jsonl"));

function run(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(args, io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

/** The directory (path from the root, `/`-separated) of every source file the extractor reads, as written on disk. */
function sourceFileDirectories(dir = SOURCE, prefix = ""): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFileDirectories(join(dir, entry.name), relative));
    else if ([".ts", ".tsx"].includes(extname(entry.name))) out.push(prefix);
  }
  return out;
}

const fixture = readModelFileSync(TS_SOURCE);
/** A directory entity's id by its path: the model's own `name` (a path from the root), never a parsed id. */
const directoryId = new Map(fixture.entities.filter(isDirectoryModule).map((entity) => [String((entity as { name?: unknown }).name), entity.id]));

/**
 * What stays flat (PLAN §28.1): a corpus module under no directory. No source
 * file is written at this fixture's root, so these are its ambient
 * `declare module` blocks (`legacy-lib`), each folding to itself.
 */
const flatModules = fixture.entities
  .filter((entity) => entity.traits.includes("TModule") && entity.isStub !== true && !isDirectoryModule(entity))
  .filter((entity) => (entity as { parent?: string }).parent === undefined)
  .map((entity) => entity.id);

function expectedNodes(depth: number | undefined): readonly string[] {
  const directories = sourceFileDirectories();
  // No source file is written at the root of this fixture, so none folds to its own module.
  expect(directories).not.toContain("");
  const folded = directories.map((path) => (depth === undefined ? path : path.split("/").slice(0, depth).join("/")));
  const fromTree = [...new Set(folded)].map((path) => {
    const id = directoryId.get(path);
    expect(id, `the fixture carries a directory entity for ${path}`).toBeDefined();
    return id!;
  });
  return [...fromTree, ...flatModules].sort();
}

interface FoldJson {
  readonly level: string;
  readonly depth?: number;
  readonly layer: string;
  readonly nodes: readonly { readonly id: string; readonly isStub: boolean }[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly selfLoop: boolean; readonly kinds: readonly string[] }[];
}

describe("the TypeScript fixture folded to directories", () => {
  it("is read from a source tree with directories (else every case below holds vacuously)", () => {
    expect(directoryId.size).toBeGreaterThan(0);
    expect(expectedNodes(1).length).toBeGreaterThan(1);
    expect(flatModules.length).toBe(1);
  });

  for (const report of ["deps", "coupling", "cycles"]) {
    for (const depth of [undefined, 1]) {
      for (const json of [false, true]) {
        const flags = ["--report", report, "--level", "directory", ...(depth === undefined ? [] : ["--depth", String(depth)]), ...(json ? ["--json"] : [])];
        it(`analyze ${flags.join(" ")}: the store and --no-cache print the same bytes`, () => {
          const cached = run(["analyze", TS, ...flags]);
          const direct = run(["analyze", TS, ...flags, "--no-cache"]);
          expect(cached.stderr).toContain("cache: ");
          expect(direct.stderr).toContain("cache: not used — disabled by --no-cache");
          expect([EXIT.OK, EXIT.FINDINGS], cached.stderr).toContain(cached.code);
          expect(direct.code, direct.stderr).toBe(cached.code);
          expect(direct.stdout).toBe(cached.stdout);
          expect(direct.stderr.split("\n").filter((line) => line.startsWith("fold("))).toEqual(
            cached.stderr.split("\n").filter((line) => line.startsWith("fold(")),
          );

          if (json) {
            const payload = JSON.parse(cached.stdout) as FoldJson;
            expect(payload.level).toBe("directory");
            expect(payload.depth).toBe(depth);
            expect("depth" in payload).toBe(depth !== undefined);
            expect(payload.layer).toBe(report === "deps" ? "import edges only, directory -> directory" : "every edge kind folded to directory level");
          } else {
            expect(cached.stdout).toContain("level:  directory\n");
            if (depth === undefined) expect(cached.stdout).not.toContain("depth:");
            else expect(cached.stdout).toContain(`level:  directory\ndepth:  ${depth} (segments below the model root)\nview:`);
            expect(cached.stdout).toContain(
              report === "deps" ? "layer:  import edges only, directory -> directory\n" : "layer:  every edge kind folded to directory level\n",
            );
          }
        });
      }
    }
  }

  for (const depth of [undefined, 1]) {
    it(`deps${depth === undefined ? "" : ` --depth ${depth}`}: the corpus nodes are the directories the source tree gives`, () => {
      const flags = ["--report", "deps", "--level", "directory", ...(depth === undefined ? [] : ["--depth", String(depth)]), "--json"];
      const payload = JSON.parse(run(["analyze", TS, ...flags]).stdout) as FoldJson;
      expect(payload.nodes.filter((node) => !node.isStub).map((node) => node.id)).toEqual(expectedNodes(depth));
      // The import layer, and nothing else.
      for (const edge of payload.edges) expect(edge.kinds).toEqual(["import"]);
    });
  }

  it("deps: an import between two files of one directory is a self-loop, kept and marked as at type level", () => {
    const text = run(["analyze", TS, "--report", "deps", "--level", "directory", "--depth", "1"]).stdout;
    const payload = JSON.parse(run(["analyze", TS, "--report", "deps", "--level", "directory", "--depth", "1", "--json"]).stdout) as FoldJson;
    const selfLoops = payload.edges.filter((edge) => edge.selfLoop);
    expect(selfLoops.length).toBeGreaterThan(0);
    for (const edge of selfLoops) expect(edge.from).toBe(edge.to);
    expect(text.split("\n").filter((line) => line.endsWith("(self)")).length).toBe(selfLoops.length);
  });

  it("export carries --depth to the same fold", () => {
    const analyzed = JSON.parse(run(["analyze", TS, "--report", "coupling", "--level", "directory", "--depth", "1", "--json"]).stdout) as {
      rows: readonly { id: string }[];
    };
    const exported = run(["export", TS, "--format", "json", "--level", "directory", "--depth", "1"]);
    expect(exported.code, exported.stderr).toBe(EXIT.OK);
    const graph = JSON.parse(exported.stdout) as FoldJson;
    expect(graph.level).toBe("directory");
    expect(graph.depth).toBe(1);
    expect(graph.nodes.map((node) => node.id)).toEqual(analyzed.rows.map((row) => row.id).sort());
    expect(graph.nodes.filter((node) => !node.isStub).map((node) => node.id)).toEqual(expectedNodes(1));
  });

  it("without --level directory, no report gains a depth line or key", () => {
    for (const report of ["deps", "coupling", "cycles"]) {
      for (const level of ["module", "type"]) {
        const text = run(["analyze", TS, "--report", report, "--level", level]).stdout;
        expect(text, `${report} ${level}`).not.toContain("depth");
        const payload = JSON.parse(run(["analyze", TS, "--report", report, "--level", level, "--json"]).stdout) as Record<string, unknown>;
        expect("depth" in payload, `${report} ${level}`).toBe(false);
      }
    }
  });
});

describe("a model with no directory folds to directories as to modules", () => {
  const without = (payload: Record<string, unknown>): Record<string, unknown> => {
    const { level: _level, layer: _layer, ...rest } = payload;
    return rest;
  };

  for (const report of ["coupling", "cycles"]) {
    it(`${report}: the Java fixture's nodes and edges are the same at both levels`, () => {
      const module = run(["analyze", JAVA, "--report", report, "--level", "module", "--json"]);
      const directory = run(["analyze", JAVA, "--report", report, "--level", "directory", "--json"]);
      expect(directory.code, directory.stderr).toBe(module.code);
      expect(without(JSON.parse(directory.stdout) as Record<string, unknown>)).toEqual(without(JSON.parse(module.stdout) as Record<string, unknown>));
    });
  }

  it("the Java fixture holds no directory (else the case above would be no test)", () => {
    expect(readModelFileSync(JAVA).entities.filter(isDirectoryModule)).toEqual([]);
  });
});
