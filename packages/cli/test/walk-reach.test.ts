import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import { WALK_DEFINITION_KIND, compileDefinition, parseWalkDefinition } from "@codegraph/insights";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT, UsageError } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { explainOptions, machine, walkOptions, type Machine } from "./walk-machine.js";

/**
 * `--roots`, `--max-depth`, `--via` and `--boundaries` on `walk` and `explain`
 * (PLAN.md §25.5, docs/insights.md IN-11), through the seam and the fake
 * client: the plan prices each depth before any spend, a budget falls on the
 * farthest units, the walk's units and layers do not move, a boundary term
 * without its file is a usage error, and the file's rules enter the digest
 * exactly when a selector reads them.
 */

const TASK = "Say what it does.";
const SPRING_PATH = resolve(fileURLToPath(new URL("../../../plugin/references/stacks/spring.json", import.meta.url)));
const SPRING_TEXT = readFileSync(SPRING_PATH, "utf8");
const OTHER_PATH = resolve("/virtual/other.json");
const OTHER_TEXT = JSON.stringify({ stack: "other", lang: "java", operations: { main: "lifecycle" } });

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function newMachine(): Machine {
  const m = machine({ files: new Map([[SPRING_PATH, SPRING_TEXT], [OTHER_PATH, OTHER_TEXT]]) });
  machines.push(m);
  return m;
}

async function walk(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await walkCommand(walkOptions(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

interface Step {
  readonly id: string;
  readonly level: string;
  readonly layer: number;
  readonly members: readonly string[];
  readonly status: string;
  readonly calls: number;
}
interface DepthRow {
  readonly maxDepth: number;
  readonly whole: boolean;
  readonly asked: number;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cost?: number;
}
interface Plan {
  readonly walk: { readonly digest: string };
  readonly steps: readonly Step[];
  readonly estimates: { readonly calls: number; readonly byStatus: Record<string, number> };
  readonly price?: { readonly notWalked: Record<string, unknown> };
  readonly reach?: { readonly roots: string; readonly via: string; readonly maxDepth: number | null; readonly rootUnits: number; readonly deepest: number; readonly depths: readonly DepthRow[] };
}

async function plan(m: Machine, argv: readonly string[]): Promise<Plan> {
  const { code, stdout, stderr } = await walk(m, [...argv, "--dry-run", "--json"]);
  expect(code, stderr).toBe(EXIT.OK);
  return JSON.parse(stdout) as Plan;
}

async function refusal(run: () => Promise<unknown>): Promise<UsageError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return error as UsageError;
  }
  throw new Error("expected a refusal");
}

const ROOTS = ["--roots", "entry:unclassified", "--boundaries", SPRING_PATH];

describe("walk --roots: the plan prices each depth before any spend", () => {
  it("one row per depth up to the bound, and the whole reach past it; the units and layers do not move", async () => {
    const m = newMachine();
    const plain = await plan(m, ["--prompt", TASK]);
    const bounded = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "0", "--closure", "containers"]);
    expect(bounded.steps.map((s) => [s.id, s.level, s.layer, s.members])).toEqual(plain.steps.map((s) => [s.id, s.level, s.layer, s.members]));
    const reach = bounded.reach!;
    expect(reach).toMatchObject({ roots: "entry:unclassified", via: "facts", maxDepth: 0 });
    expect(reach.rootUnits).toBeGreaterThan(0);
    expect(reach.depths[0]).toMatchObject({ maxDepth: 0, whole: false, asked: bounded.steps.filter((s) => s.status === "llm").length, calls: bounded.estimates.calls });
    if (reach.deepest > 0) expect(reach.depths.at(-1)).toMatchObject({ maxDepth: reach.deepest, whole: true });
    // Asking more never costs less.
    for (let i = 1; i < reach.depths.length; i += 1) expect(reach.depths[i]!.calls).toBeGreaterThanOrEqual(reach.depths[i - 1]!.calls);
    // Every unit past the bound is skip-scope, never another status.
    expect(new Set(bounded.steps.filter((s) => s.status !== "llm").map((s) => s.status))).toEqual(new Set(["skip-scope"]));
    expect(bounded.price?.notWalked).toHaveProperty("unreached");
  });

  it("unbounded: every depth to the deepest, the last row the whole reach; --estimate prints the table, with a cost when priced", async () => {
    const m = newMachine();
    const open = await plan(m, ["--prompt", TASK, ...ROOTS]);
    expect(open.reach!.maxDepth).toBeNull();
    expect(open.reach!.depths.map((row) => row.maxDepth)).toEqual(Array.from({ length: open.reach!.deepest + 1 }, (_, i) => i));
    expect(open.reach!.depths.at(-1)!.calls).toBe(open.estimates.calls);

    const text = (await walk(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "1", "--estimate", "--price-in", "0.10", "--price-out", "0.60"])).stdout;
    expect(text).toMatch(/reach: from entry:unclassified \(\d+ root units\) via facts, max depth 1; the reach ends at depth \d+/u);
    expect(text).toMatch(/\n {4}depth +units +calls +input tokens +output tokens +cost\n {4}0 +\d+/u);
    expect(text).toMatch(/\n {4}≤ 1 +\d+ +\d+ .*\$\d\.\d{4}\n/u);
    const estimate = JSON.parse((await walk(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "1", "--estimate", "--json", "--price-in", "0.10", "--price-out", "0.60"])).stdout) as Plan;
    expect(estimate.reach!.depths[1]!.cost).toBeCloseTo((estimate.reach!.depths[1]!.promptTokens * 0.1 + estimate.reach!.depths[1]!.completionTokens * 0.6) / 1e6, 10);
  });

  it("without roots, the documents keep their shape: no reach key, no unreached count", async () => {
    const m = newMachine();
    const p = await plan(m, ["--prompt", TASK, "--include", "kind:method"]);
    expect(p).not.toHaveProperty("reach");
    expect(p.price?.notWalked).not.toHaveProperty("unreached");
    expect((await walk(m, ["--prompt", TASK, "--estimate"])).stdout).not.toContain("reach:");
  });
});

describe("the budget follows distance", () => {
  it("with roots, --max-calls skips the farthest units; without, it keeps walk order", async () => {
    const m = newMachine();
    const free = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "2"]);
    const asked = free.steps.filter((s) => s.status === "llm").length;
    expect(asked).toBeGreaterThan(4);
    const budget = Math.floor(asked / 2);
    const capped = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "2", "--max-calls", String(budget)]);
    expect(capped.estimates.calls).toBeLessThanOrEqual(budget);
    // The depth-0 units are asked first: a root unit is never skip-budget while a farther one is asked.
    const depthZero = new Set((await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "0"])).steps.filter((s) => s.status === "llm").map((s) => s.id));
    const skippedRoots = capped.steps.filter((s) => s.status === "skip-budget" && depthZero.has(s.id));
    const askedFar = capped.steps.filter((s) => s.status === "llm" && !depthZero.has(s.id));
    expect(skippedRoots.length === 0 || askedFar.length === 0).toBe(true);

    // No roots: the budget is the prefix of the walk order, as it always was.
    const plain = await plan(m, ["--prompt", TASK, "--max-calls", String(budget)]);
    const statuses = plain.steps.map((s) => s.status).filter((s) => s === "llm" || s === "skip-budget");
    expect(statuses.indexOf("skip-budget")).toBeGreaterThan(0);
    expect(statuses.slice(statuses.indexOf("skip-budget"))).not.toContain("llm");
  });
});

describe("--boundaries", () => {
  it("a boundary term without its file is refused before any model, naming the flag", async () => {
    const m = newMachine();
    for (const argv of [["--include", "entry"], ["--roots", "entries"], ["--exclude", "outbound:database"], ["--roots", "rule:inbound.operations:main"]]) {
      const error = await refusal(() => walkCommand(walkOptions(["--prompt", TASK, ...argv, "--dry-run"]), captureIo(), m.seam));
      expect(error.message).toContain("--boundaries FILE");
    }
    const explain = await refusal(() => explainCommand(explainOptions(["--roots", "entries", "--dry-run"]), captureIo(), m.seam));
    expect(explain.message).toContain("--boundaries FILE");
  });

  it("an unknown rule lists the file's; reach without roots is refused, on walk and explain", async () => {
    const m = newMachine();
    const rule = await refusal(() => walkCommand(walkOptions(["--prompt", TASK, "--include", "rule:inbound.annotations:Gett", "--boundaries", SPRING_PATH, "--dry-run"]), captureIo(), m.seam));
    expect(rule.message).toContain("inbound.annotations:GetMapping");
    for (const flag of [["--max-depth", "1"], ["--via", "dispatch"]]) {
      expect((await refusal(() => walkCommand(walkOptions(["--prompt", TASK, ...flag, "--dry-run"]), captureIo(), m.seam))).message).toMatch(/bounds the distance from roots/u);
      expect((await refusal(() => explainCommand(explainOptions([...flag, "--dry-run"]), captureIo(), m.seam))).message).toMatch(/bounds the distance from roots/u);
    }
  });

  it("enters the walk's digest exactly when a selector reads it", async () => {
    const m = newMachine();
    const reading = (await plan(m, ["--prompt", TASK, ...ROOTS])).walk.digest;
    const other = (await plan(m, ["--prompt", TASK, "--roots", "entry:unclassified", "--boundaries", OTHER_PATH])).walk.digest;
    const definition = parseWalkDefinition({ kind: WALK_DEFINITION_KIND, prompt: { task: TASK }, roots: { entry: { kind: "unclassified" } } });
    expect(reading).toBe(compileDefinition(definition, { boundaries: parseBoundaries(JSON.parse(SPRING_TEXT)) }).digest);
    expect(other).not.toBe(reading);
    // A file no selector reads is said, and moves nothing.
    const blind = await walk(m, ["--prompt", TASK, "--include", "kind:method", "--boundaries", SPRING_PATH, "--dry-run", "--json"]);
    expect(blind.stderr).toContain("is not read: no selector uses entry, outbound or rule");
    expect((JSON.parse(blind.stdout) as Plan).walk.digest).toBe((await plan(m, ["--prompt", TASK, "--include", "kind:method"])).walk.digest);
  });

  it("explain takes the terms and the roots too, and its plan prices the depths", async () => {
    const m = newMachine();
    const io = captureIo();
    expect(await explainCommand(explainOptions([...ROOTS, "--max-depth", "1", "--dry-run", "--json"]), io, m.seam)).toBe(EXIT.OK);
    const explained = JSON.parse(io.stdout()) as Plan;
    expect(explained.reach).toMatchObject({ roots: "entry:unclassified", maxDepth: 1 });
    expect(explained).not.toHaveProperty("walk");
  });
});

describe("the flags, parsed", () => {
  it("--roots takes a word or one term; --max-depth a whole number, 0 included; --via one inference", () => {
    expect(walkOptions(["--roots", "entries"]).roots).toBe("entries");
    expect(walkOptions(["--roots", "sources"]).roots).toBe("sources");
    expect(walkOptions(["--roots", "entry"]).roots).toEqual({ type: "entry" });
    expect(walkOptions(["--roots", "entry:inbound request"]).roots).toEqual({ type: "entry", kind: "inbound request" });
    expect(walkOptions(["--roots", "kind:method", "--max-depth", "0", "--via", "dispatch"])).toMatchObject({ maxDepth: 0, via: "dispatch" });
    expect(explainOptions(["--roots", "name:*Controller", "--boundaries", "b.json"])).toMatchObject({ roots: { type: "name", glob: "*Controller" }, boundaries: "b.json" });
    for (const argv of [["--max-depth", "-1"], ["--max-depth", "1.5"], ["--max-depth", "x"], ["--via", "calls"], ["--roots", "entry:inbound"], ["--roots", "everything"]]) {
      expect(() => walkOptions(argv), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("--retry-failed takes its selection from the failures: --roots, --max-depth and --via go without it", () => {
    for (const argv of [["--roots", "sources"], ["--max-depth", "1"], ["--via", "facts"]]) {
      expect(() => walkOptions(["--retry-failed", ...argv]), argv.join(" ")).toThrow(/--retry-failed and --/u);
    }
  });
});

describe("a run with roots", () => {
  it("asks what the bound selects, and a second plan reuses every record: the records are the walk's, not the bound's", async () => {
    const m = newMachine();
    const before = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "1"]);
    const { code, stderr } = await walk(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "1", "--yes"]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(m.calls.length).toBe(before.estimates.calls);
    const again = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "1"]);
    expect(again.estimates.calls).toBe(0);
    // A deeper bound asks only what the shallower one did not: what was bought at depth 1 is reused at depth 2.
    const deeper = await plan(m, ["--prompt", TASK, ...ROOTS, "--max-depth", "2"]);
    const reused = new Set(deeper.steps.filter((s) => s.status === "reuse").map((s) => s.id));
    const unchanged = before.steps.filter((s) => s.status === "llm" && reused.has(s.id));
    expect(unchanged.length).toBeGreaterThan(0);
  });
});
