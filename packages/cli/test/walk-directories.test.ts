import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { buildGraph, hasTrait, isDirectoryModule, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { walkStorePathFor } from "@codegraph/insights";
import { storePathForModel } from "../src/insights-paths.js";
import { explainCommand } from "../src/commands/explain.js";
import { insightsCommand } from "../src/commands/insights.js";
import { walkCommand } from "../src/commands/walk.js";
import { parseInvocation, type ExplainOptions, type InsightsOptions, type WalkOptions } from "../src/args.js";
import { EXIT } from "../src/exit.js";
import { insightLookup, storeReader } from "../src/insight-route.js";
import { captureIo } from "../src/io.js";
import { FIXTURE as JAVA, KEY, SRC as JAVA_SRC, machine, unitOf, type Machine } from "./walk-machine.js";

/**
 * M27d through the commands (PLAN.md §28.4, §28.8): the level `directory`,
 * asked only when `--levels` names it, and `context.directories`, the section
 * that shows where a unit is written — on by default, off with
 * `--no-directories`. The TypeScript fixture is the one model with
 * directories; on the Java fixture, which has none, neither moves a byte.
 */

const TS = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));
const TS_SRC = fileURLToPath(new URL("../../../fixtures/typescript/src", import.meta.url));
const ALL_LEVELS = "operation,type,module,directory";
const PROMPT = "What does this do?";

/** The fixture's sources, by resolved path: the machine's disk holds the Java fixture's only. */
function sources(dir: string, out = new Map<string, string>()): Map<string, string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sources(path, out);
    else out.set(resolve(path), readFileSync(path, "utf8"));
  }
  return out;
}
const TS_SOURCES = sources(TS_SRC);

const TS_GRAPH: CodeGraph = buildGraph(loadModels(readModelFileSync(TS), { sources: ["fixtures/typescript"] }).union);

/** The directory units the TS fixture must give, read off its graph: a directory module with a file (a non-directory module) anywhere below it. */
function expectedDirectories(): string[] {
  const graph = TS_GRAPH;
  const isDirectory = (id: string): boolean => {
    const entity = graph.entity(id);
    return entity !== undefined && isDirectoryModule(entity);
  };
  const isFile = (id: string): boolean => {
    const entity = graph.entity(id);
    return entity !== undefined && !graph.isStub(id) && hasTrait(entity, "TModule") && !isDirectoryModule(entity);
  };
  const holdsFile = (id: string): boolean => graph.childrenOf(id).some((child) => (isDirectory(child) ? holdsFile(child) : isFile(child)));
  return graph.ids().filter((id) => isDirectory(id) && !graph.isStub(id) && holdsFile(id)).sort();
}

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function tsMachine(): Machine {
  const m = machine({ files: TS_SOURCES, env: { OPENROUTER_API_KEY: KEY } });
  machines.push(m);
  return m;
}
function javaMachine(): Machine {
  const m = machine({ env: { OPENROUTER_API_KEY: KEY } });
  machines.push(m);
  return m;
}

function parsed<T>(command: "walk" | "explain", model: string, src: string, argv: readonly string[]): T {
  const invocation = parseInvocation([command, model, "--src", src, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== command) throw new Error(`not ${command}`);
  return invocation.options as T;
}

interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}
async function walk(m: Machine, argv: readonly string[], model = TS, src = TS_SRC): Promise<Ran> {
  const io = captureIo();
  const code = await walkCommand(parsed<WalkOptions>("walk", model, src, argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}
async function explain(m: Machine, argv: readonly string[], model = TS, src = TS_SRC): Promise<Ran> {
  const io = captureIo();
  const code = await explainCommand(parsed<ExplainOptions>("explain", model, src, argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}
function insights(argv: readonly string[]): Ran {
  const invocation = parseInvocation(["insights", TS, ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "insights") throw new Error("not insights");
  const io = captureIo();
  const code = insightsCommand(invocation.options as InsightsOptions, io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

interface Step {
  readonly id: string;
  readonly level: string;
  readonly layer: number;
  readonly members: readonly string[];
  readonly status: string;
  readonly calls: number;
  readonly promptTokens: number;
}
interface PlanJson {
  readonly steps: readonly Step[];
  readonly estimates: { readonly byLevel: Record<string, { units: number; calls: number }>; readonly directories?: { prompts: number; promptTokens: number; reasked: number } };
}
const ok = (ran: Ran): Ran => {
  expect(ran.code, ran.stderr).toBe(EXIT.OK);
  return ran;
};

describe("--levels …,directory: the level, asked only when named", () => {
  it("adds exactly the directory steps to a dry run, every other step equal", async () => {
    const m = tsMachine();
    const base = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--dry-run", "--json"])).stdout) as PlanJson;
    const named = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--levels", ALL_LEVELS, "--dry-run", "--json"])).stdout) as PlanJson;
    expect(base.steps.some((step) => step.level === "directory")).toBe(false);
    expect(base.estimates.byLevel).not.toHaveProperty("directory");
    const directories = named.steps.filter((step) => step.level === "directory");
    expect(directories.map((step) => step.id).sort()).toEqual(expectedDirectories());
    expect(named.steps.filter((step) => step.level !== "directory")).toEqual(base.steps);
    expect(named.estimates.byLevel["directory"]).toMatchObject({ units: directories.length, calls: directories.length });
    // A directory is asked after every unit written directly in it, and no unit waits for a directory.
    const layerOf = new Map(named.steps.map((step) => [step.id, step.layer]));
    for (const directory of directories) {
      const below = TS_GRAPH.childrenOf(directory.id).filter((child) => layerOf.has(child));
      expect(below.length, directory.id).toBeGreaterThan(0);
      for (const child of below) expect(layerOf.get(child), `${child} below ${directory.id}`).toBeLessThan(directory.layer);
    }
    expect(m.calls).toHaveLength(0);
  });

  it("prints the level's row and count, and names directories among the rollup's units, only when named", async () => {
    const m = tsMachine();
    const base = ok(await walk(m, ["--prompt", PROMPT, "--dry-run"])).stdout;
    const named = ok(await walk(m, ["--prompt", PROMPT, "--levels", ALL_LEVELS, "--dry-run"])).stdout;
    const n = expectedDirectories().length;
    expect(base).not.toContain("directory");
    expect(named).toMatch(new RegExp(`^  directory +${n} units +${n} calls ~\\d+ prompt tokens$`, "mu"));
    expect(named).toContain("(types, modules, directories); depth 1");
    // Every step line of the base plan is a step line of the named one, unchanged.
    const stepLines = (text: string) => text.split("\n").filter((line) => /^(llm|template|reuse|skip-scope|skip-budget) +L\d/u.test(line));
    expect(stepLines(named).filter((line) => !/ directory /u.test(line))).toEqual(stepLines(base));
    expect(stepLines(named).filter((line) => / directory /u.test(line))).toHaveLength(n);
  });

  it("estimates the added units and tokens before any call", async () => {
    const m = tsMachine();
    const text = ok(await walk(m, ["--prompt", PROMPT, "--levels", ALL_LEVELS, "--estimate"])).stdout;
    const n = expectedDirectories().length;
    expect(text).toMatch(new RegExp(`^  units: \\d+ \\(operation \\d+, type \\d+, module \\d+, directory ${n}\\) in \\d+ layers$`, "mu"));
    expect(text).toMatch(new RegExp(`^  directory +${n} +[\\d ]+ +[\\d ]+$`, "mu"));
    const json = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--levels", ALL_LEVELS, "--estimate", "--json"])).stdout) as { byLevel: Record<string, { calls: number; promptTokens: number; completionTokens: number }> };
    expect(json.byLevel["directory"]?.calls).toBe(n);
    expect(json.byLevel["directory"]?.promptTokens).toBeGreaterThan(0);
    expect(json.byLevel["directory"]?.completionTokens).toBe(620 * n);
    const explained = JSON.parse(ok(await explain(m, ["--levels", ALL_LEVELS, "--estimate", "--json"])).stdout) as { byLevel: Record<string, { calls: number; completionTokens: number }> };
    expect(explained.byLevel["directory"]?.calls).toBe(n);
    expect(m.calls).toHaveLength(0);
  });

  it("a run writes directory records to the store and the side-car, insights lists them, and a second run reuses everything", async () => {
    const m = tsMachine();
    ok(await walk(m, ["--prompt", PROMPT, "--name", "dirs", "--levels", ALL_LEVELS, "--yes"]));
    const asked = m.requests.filter((request) => request.user.startsWith("# Unit: directory ")).map(unitOf).sort();
    expect(asked).toEqual(expectedDirectories());
    const sidecar = m.disk.get(resolve(TS, "..", "model.dirs.walk.jsonl")) ?? "";
    const levels = sidecar.split("\n").filter((line) => line.includes('"level":"directory"'));
    expect(levels).toHaveLength(asked.length);

    const store = m.storeFile(walkStorePathFor(TS, "dirs"));
    const listed = ok(insights(["--store", store, "--walk", "dirs", "--level", "directory"])).stdout.split("\n").filter((line) => line !== "").map((line) => line.split("\t")[0]);
    expect(listed.sort()).toEqual(asked);
    expect(ok(insights(["--store", store, "--walk", "dirs"])).stdout).toMatch(new RegExp(`, ${asked.length} directories \\(`, "u"));

    const calls = m.calls.length;
    ok(await walk(m, ["--prompt", PROMPT, "--name", "dirs", "--levels", ALL_LEVELS, "--yes"]));
    expect(m.calls.length).toBe(calls);
  });

  it("explain records directories too: its summary counts them, and the page's lookup answers one", async () => {
    const m = tsMachine();
    ok(await explain(m, ["--levels", ALL_LEVELS, "--yes"]));
    const store = m.storeFile(storePathForModel(TS));
    const listed = ok(insights(["--store", store, "--level", "directory"])).stdout.split("\n").filter((line) => line !== "").map((line) => line.split("\t")[0]);
    expect(listed.sort()).toEqual(expectedDirectories());
    expect(ok(insights(["--store", store])).stdout).toMatch(new RegExp(`, ${listed.length} directories \\(`, "u"));

    const reader = storeReader(store);
    try {
      const id = expectedDirectories()[0] ?? "";
      const answer = insightLookup(reader).handle(new URLSearchParams({ id }));
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toMatchObject({ status: "explained", id, record: { level: "directory", block: { description: expect.any(String) } } });
    } finally {
      reader.close();
    }
  });

  it("a store filled without the level: naming it asks the directory units only", async () => {
    const m = tsMachine();
    ok(await walk(m, ["--prompt", PROMPT, "--name", "later", "--yes"]));
    expect(m.requests.some((request) => request.user.startsWith("# Unit: directory "))).toBe(false);
    const before = m.requests.length;
    ok(await walk(m, ["--prompt", PROMPT, "--name", "later", "--levels", ALL_LEVELS, "--yes"]));
    const added = m.requests.slice(before);
    expect(added.map(unitOf).sort()).toEqual(expectedDirectories());
    expect(added.every((request) => request.user.startsWith("# Unit: directory "))).toBe(true);
  });

  it("a summary of a store without a directory record prints no directory count", async () => {
    const m = tsMachine();
    ok(await walk(m, ["--prompt", PROMPT, "--name", "plain", "--yes"]));
    expect(ok(insights(["--store", m.storeFile(walkStorePathFor(TS, "plain")), "--walk", "plain"])).stdout).not.toContain("director");
  });
});

describe("context.directories, on by default: the prompts show where each unit is written (PLAN §28.8)", () => {
  const LINE = /^ {2}directories: shown in (\d+) prompts, ~(\d+) prompt tokens \(in the totals\); (\d+) of the units they ask hold a record and are asked again$/mu;
  const SECTION = "## Where this is written";
  type Estimate = { directories?: { prompts: number; promptTokens: number; reasked: number } } & Record<string, unknown>;

  it("a default estimate prices the section before any call, text and JSON; --no-directories carries no line and no key", async () => {
    const m = tsMachine();
    const text = ok(await walk(m, ["--prompt", PROMPT, "--estimate"])).stdout;
    const [, prompts, tokens, reasked] = LINE.exec(text) ?? [];
    expect(Number(prompts)).toBeGreaterThan(0);
    expect(Number(tokens)).toBeGreaterThan(0);
    expect(reasked).toBe("0");
    const json = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--estimate", "--json"])).stdout) as Estimate;
    expect(json.directories).toEqual({ prompts: Number(prompts), promptTokens: Number(tokens), reasked: 0 });
    const plan = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--dry-run", "--json"])).stdout) as PlanJson;
    expect(plan.estimates.directories).toEqual(json.directories);
    const off = ok(await walk(m, ["--prompt", PROMPT, "--no-directories", "--estimate"])).stdout;
    expect(off.split("\n").some((line) => LINE.test(line))).toBe(false);
    expect(JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--no-directories", "--estimate", "--json"])).stdout) as Estimate).not.toHaveProperty("directories");
    expect(m.calls).toHaveLength(0);
  });

  it("with the level too: the directory units are priced, and the section is counted on them", async () => {
    const m = tsMachine();
    const text = ok(await walk(m, ["--prompt", PROMPT, "--levels", ALL_LEVELS, "--estimate"])).stdout;
    const only = ok(await walk(m, ["--prompt", PROMPT, "--estimate"])).stdout;
    expect(Number(LINE.exec(text)?.[1])).toBeGreaterThan(Number(LINE.exec(only)?.[1]));
    expect(text).toContain(`, directory ${expectedDirectories().length})`);
    expect(m.calls).toHaveLength(0);
  });

  it("a store filled with --no-directories: the units the section re-asks are counted", async () => {
    const m = tsMachine();
    ok(await walk(m, ["--prompt", PROMPT, "--name", "warm", "--no-directories", "--yes"]));
    const text = ok(await walk(m, ["--prompt", PROMPT, "--name", "warm", "--estimate"])).stdout;
    const [, prompts, , reasked] = LINE.exec(text) ?? [];
    expect(Number(reasked)).toBeGreaterThan(0);
    expect(Number(reasked)).toBeLessThanOrEqual(Number(prompts));
    // Filled as the default asks, nothing is sent again: no prompt to send shows the section, so no line.
    ok(await walk(m, ["--prompt", PROMPT, "--name", "warm", "--yes"]));
    expect(ok(await walk(m, ["--prompt", PROMPT, "--name", "warm", "--estimate"])).stdout.split("\n").some((line) => LINE.test(line))).toBe(false);
  });

  it("the prompts sent carry the section by default; with --no-directories none does", async () => {
    const m = tsMachine();
    ok(await walk(m, ["--prompt", PROMPT, "--name", "shown", "--yes"]));
    expect(m.requests.some((request) => request.user.includes(SECTION))).toBe(true);
    const n = m.requests.length;
    ok(await walk(m, ["--prompt", PROMPT, "--name", "unshown", "--no-directories", "--yes"]));
    expect(m.requests.length).toBeGreaterThan(n);
    expect(m.requests.slice(n).some((request) => request.user.includes(SECTION))).toBe(false);
  });

  it("is the definition's context.directories: the flag folds false into it; a file's true is no key at all", async () => {
    const m = tsMachine();
    const digest = async (argv: readonly string[]): Promise<string> => (JSON.parse(ok(await walk(m, [...argv, "--dry-run", "--json"])).stdout) as { walk: { digest: string } }).walk.digest;
    const file = (path: string, context: Record<string, unknown> | undefined): string => {
      m.disk.set(resolve(path), JSON.stringify({ kind: "codegraph.walk/1", prompt: { task: PROMPT }, ...(context === undefined ? {} : { context }) }));
      return path;
    };
    const plain = await digest(["--prompt", PROMPT]);
    expect(await digest(["--walk", file("/virtual/none.json", undefined)])).toBe(plain);
    expect(await digest(["--walk", file("/virtual/on.json", { directories: true })])).toBe(plain);
    const flagged = await digest(["--prompt", PROMPT, "--no-directories"]);
    expect(flagged).not.toBe(plain);
    expect(await digest(["--walk", file("/virtual/off.json", { directories: false })])).toBe(flagged);
    // The flag replaces a file's key.
    expect(await digest(["--walk", file("/virtual/on2.json", { directories: true }), "--no-directories"])).toBe(flagged);
  });

  for (const command of ["walk", "explain"] as const) {
    it(`${command} on a model without directories: no directories line nor key, and --no-directories prints the same plan`, async () => {
      const m = javaMachine();
      const run = (argv: readonly string[]) => (command === "walk" ? walk(m, ["--prompt", PROMPT, ...argv], JAVA, JAVA_SRC) : explain(m, argv, JAVA, JAVA_SRC));
      for (const mode of [["--dry-run"], ["--estimate"]]) {
        const plain = ok(await run(mode)).stdout;
        expect(plain.split("\n").some((line) => LINE.test(line))).toBe(false);
        expect(ok(await run([...mode, "--no-directories"])).stdout).toBe(plain);
      }
      const plainJson = JSON.parse(ok(await run(["--dry-run", "--json"])).stdout) as PlanJson & { walk?: { digest: string } };
      const offJson = JSON.parse(ok(await run(["--dry-run", "--json", "--no-directories"])).stdout) as PlanJson & { walk?: { digest: string } };
      expect(plainJson.estimates).not.toHaveProperty("directories");
      // A walk's documents carry its identity: the digest is the one thing the flag moves; explain's carry none.
      if (command === "walk") expect(offJson.walk?.digest).not.toBe(plainJson.walk?.digest);
      expect({ ...offJson, walk: undefined }).toEqual({ ...plainJson, walk: undefined });
      expect(m.calls).toHaveLength(0);
    });
  }

  it("explain: a plain explain writes no walk key; --no-directories is a customized one, digested apart", async () => {
    const header = async (argv: readonly string[]): Promise<Record<string, unknown>> => {
      const m = javaMachine();
      ok(await explain(m, ["--yes", ...argv], JAVA, JAVA_SRC));
      const sidecar = m.disk.get(resolve(JAVA, "..", "model.insights.jsonl")) ?? "";
      return JSON.parse(sidecar.split("\n")[0] ?? "{}") as Record<string, unknown>;
    };
    const digestOf = (h: Record<string, unknown>): string | undefined => (h["walk"] as { digest?: string } | undefined)?.digest;
    expect(await header([])).not.toHaveProperty("walk");
    const off = await header(["--no-directories"]);
    expect(off).toHaveProperty("walk.name", "explain");
    const instructed = await header(["--instructions", "Be brief."]);
    const both = await header(["--instructions", "Be brief.", "--no-directories"]);
    expect(digestOf(off)).not.toBe(digestOf(instructed));
    expect(digestOf(both)).not.toBe(digestOf(instructed));
    expect(digestOf(both)).not.toBe(digestOf(off));
  });

  it("explain reads context.directories from its --walk file: false is the flag, true is the default", async () => {
    const m = tsMachine();
    const estimate = async (argv: readonly string[]): Promise<Estimate> => JSON.parse(ok(await explain(m, [...argv, "--estimate", "--json"])).stdout) as Estimate;
    m.disk.set(resolve("/virtual/explain-off.json"), JSON.stringify({ kind: "codegraph.walk/1", context: { directories: false } }));
    m.disk.set(resolve("/virtual/explain-on.json"), JSON.stringify({ kind: "codegraph.walk/1", context: { directories: true } }));
    const plain = await estimate([]);
    expect(plain.directories).toBeDefined();
    expect(await estimate(["--walk", "/virtual/explain-on.json"])).toEqual(plain);
    const off = await estimate(["--no-directories"]);
    expect(off).not.toHaveProperty("directories");
    expect(await estimate(["--walk", "/virtual/explain-off.json"])).toEqual(off);
    expect(await estimate(["--walk", "/virtual/explain-on.json", "--no-directories"])).toEqual(off);
  });
});

describe("--roots sources with the level named (engine report §6)", () => {
  interface Reached extends PlanJson {
    readonly reach: { readonly rootUnits: number };
    readonly price?: { readonly notWalked: { readonly unreached?: Record<string, number> } };
  }
  const plan = async (m: Machine, argv: readonly string[]): Promise<Reached> => JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--roots", "sources", "--dry-run", "--json", ...argv])).stdout) as Reached;

  it("a directory nothing of its level depends on — a top directory — is a source like a top module; the others come in through containers", async () => {
    const m = tsMachine();
    const base = await plan(m, []);
    const named = await plan(m, ["--levels", ALL_LEVELS]);
    // The top directories: those no directory unit holds.
    const directories = expectedDirectories();
    const top = directories.filter((id) => !directories.some((other) => TS_GRAPH.childrenOf(other).includes(id)));
    expect(top.length).toBeGreaterThan(0);
    expect(named.reach.rootUnits).toBe(base.reach.rootUnits + top.length);
    // No other unit's standing moves; the top directories are asked, the ones below them are not reached.
    expect(named.steps.filter((step) => step.level !== "directory")).toEqual(base.steps);
    const asked = named.steps.filter((step) => step.level === "directory" && step.status === "llm").map((step) => step.id).sort();
    expect(asked).toEqual(top);

    // Containers bring in every directory above an asked module, as they bring a module above an asked type.
    const closed = await plan(m, ["--levels", ALL_LEVELS, "--closure", "containers"]);
    const askedModules = new Set(closed.steps.filter((step) => step.level === "module" && step.status === "llm").map((step) => step.id));
    const above = directories.filter((id) => {
      const holds = (dir: string): boolean => TS_GRAPH.childrenOf(dir).some((child) => askedModules.has(child) || (directories.includes(child) && holds(child)));
      return holds(id);
    });
    const askedDirectories = closed.steps.filter((step) => step.level === "directory" && step.status === "llm").map((step) => step.id).sort();
    expect(askedDirectories).toEqual([...new Set([...above, ...top])].sort());
    expect(m.calls).toHaveLength(0);
  });
});

describe("--retry-failed and the level directory (report §8)", () => {
  const PRICING = "ts:packages%2Fpricing%2Fsrc%2Findex.ts";
  const TOP = "ts:packages#dir";
  /** A machine whose fake refuses the units `failing` names, until it is emptied. */
  function refusing(failing: Set<string>): Machine {
    const m = machine({ files: TS_SOURCES, env: { OPENROUTER_API_KEY: KEY }, refuse: (request) => failing.has(unitOf(request)) });
    machines.push(m);
    return m;
  }
  const failureLines = (sidecar: string | undefined): string[] => (sidecar ?? "").split("\n").filter((line) => line.startsWith('{"t":"f"'));
  const asked = (m: Machine, from: number): string[] => m.requests.slice(from).map(unitOf).sort();
  const directoryAbove = (id: string): string => expectedDirectories().find((dir) => TS_GRAPH.childrenOf(dir).includes(id)) ?? "";

  const commands = [
    { name: "explain", first: ["--levels", ALL_LEVELS], retry: [] as string[], sidecar: resolve(TS, "..", "model.insights.jsonl") },
    { name: "walk", first: ["--prompt", PROMPT, "--name", "again", "--levels", ALL_LEVELS], retry: ["--prompt", PROMPT, "--name", "again"], sidecar: resolve(TS, "..", "model.again.walk.jsonl") },
  ] as const;
  const runOf = (command: (typeof commands)[number]["name"]) => (m: Machine, argv: readonly string[]) => (command === "explain" ? explain(m, argv) : walk(m, argv));

  for (const command of commands) {
    it(`${command.name}: a directory failure recorded, --retry-failed asks it again and the failure is gone`, async () => {
      const failing = new Set([TOP]);
      const m = refusing(failing);
      const run = runOf(command.name);
      expect((await run(m, [...command.first, "--yes"])).code).toBe(EXIT.FINDINGS);
      expect(failureLines(m.disk.get(command.sidecar))).toHaveLength(1);
      failing.clear();
      const before = m.requests.length;
      ok(await run(m, [...command.retry, "--retry-failed", "--yes"]));
      expect(asked(m, before)).toEqual([TOP]);
      expect(failureLines(m.disk.get(command.sidecar))).toEqual([]);
    });

    it(`${command.name}: a failed module in a store that walked the level: its directory is among the dependents asked again`, async () => {
      const failing = new Set([PRICING]);
      const m = refusing(failing);
      const run = runOf(command.name);
      expect((await run(m, [...command.first, "--yes"])).code).toBe(EXIT.FINDINGS);
      failing.clear();
      const before = m.requests.length;
      ok(await run(m, [...command.retry, "--retry-failed", "--yes"]));
      const again = asked(m, before);
      expect(again).toContain(PRICING);
      expect(again).toContain(directoryAbove(PRICING));
      expect(failureLines(m.disk.get(command.sidecar))).toEqual([]);
    });
  }

  it("a retry on a store that never walked the level collects no directory unit", async () => {
    const failing = new Set([PRICING]);
    const m = refusing(failing);
    expect((await walk(m, ["--prompt", PROMPT, "--name", "base", "--yes"])).code).toBe(EXIT.FINDINGS);
    failing.clear();
    const plan = JSON.parse(ok(await walk(m, ["--prompt", PROMPT, "--name", "base", "--retry-failed", "--dry-run", "--json"])).stdout) as PlanJson;
    expect(plan.steps.some((step) => step.level === "directory")).toBe(false);
    expect(Object.keys(plan.estimates.byLevel)).toEqual(["operation", "type", "module"]);
    const before = m.requests.length;
    ok(await walk(m, ["--prompt", PROMPT, "--name", "base", "--retry-failed", "--yes"]));
    expect(asked(m, before)).toContain(PRICING);
    expect(m.requests.slice(before).some((request) => request.user.startsWith("# Unit: directory "))).toBe(false);
  });
});

describe("--levels narrows a file that names the directory level (docs/insights.md IN-9)", () => {
  const FILE = { kind: "codegraph.walk/1", name: "layout", levels: ["module", "directory"], prompt: { task: { module: "What is this file for?", directory: "What is this directory for?" } }, answer: { fields: { directory: { layer: "string" } } } };

  it("a flag that leaves the level out drops the directory's task and fields with it: the file stays valid, and its modules are asked as before", async () => {
    const m = tsMachine();
    m.disk.set(resolve("/virtual/layout.json"), JSON.stringify(FILE));
    type Plan = PlanJson;
    const whole = JSON.parse(ok(await walk(m, ["--walk", "/virtual/layout.json", "--dry-run", "--json"])).stdout) as Plan;
    const narrowed = JSON.parse(ok(await walk(m, ["--walk", "/virtual/layout.json", "--levels", "module", "--dry-run", "--json"])).stdout) as Plan;
    expect(whole.steps.some((step) => step.level === "directory")).toBe(true);
    expect(narrowed.steps.some((step) => step.level === "directory")).toBe(false);
    // A module is asked the same thing either way: the same step, the same prompt.
    const modules = (plan: Plan) => plan.steps.filter((step) => step.level === "module").map((step) => [step.id, step.status, step.promptTokens]);
    expect(modules(whole).length).toBeGreaterThan(0);
    expect(modules(narrowed)).toEqual(modules(whole));
  });

  it("the file itself is still refused when it gives a directory key without naming the level", async () => {
    const m = tsMachine();
    m.disk.set(resolve("/virtual/unnamed.json"), JSON.stringify({ ...FILE, levels: ["module"] }));
    await expect(walk(m, ["--walk", "/virtual/unnamed.json", "--dry-run"])).rejects.toThrow(/not a valid walk definition/u);
  });
});
