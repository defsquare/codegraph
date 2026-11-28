import { afterEach, describe, expect, it } from "vitest";
import {
  WALK_DEFINITION_KIND,
  compileDefinition,
  decodeRecords,
  parseWalkDefinition,
  walkRecords,
  walkSidecarPathFor,
  walkStorePathFor,
} from "@codegraph/insights";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT, UsageError } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { storePathForModel } from "../src/insights-paths.js";
import { FIXTURE, explainOptions, machine, unitOf, walkOptions, type Machine } from "./walk-machine.js";

/**
 * `codegraph walk --direction down` (PLAN.md §25.6) on the Java fixture, through
 * the seam and the fake client: a walk from its roots, depth bounded, surface
 * first, each prompt showing what reaches its unit; the cone printed before the
 * run; and the same walk quoting an explain store the fake client filled,
 * opened read only. No model is called.
 */

const TASK = "Say which use this operation serves, from what reaches it.";
const DOWN = ["--prompt", TASK, "--name", "purpose", "--direction", "down", "--levels", "operation", "--roots", "sources", "--max-depth", "2"];
const STORE = walkStorePathFor(FIXTURE, "purpose");
const SIDECAR = walkSidecarPathFor(FIXTURE, "purpose");

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function newMachine(): Machine {
  const m = machine();
  machines.push(m);
  return m;
}

async function walk(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await walkCommand(walkOptions(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}
async function refusal(m: Machine, argv: readonly string[]): Promise<UsageError> {
  try {
    await walkCommand(walkOptions(argv), captureIo(), m.seam);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return error as UsageError;
  }
  throw new Error(`expected 'walk ${argv.join(" ")}' to be refused`);
}
interface PlanJson {
  readonly estimates: { readonly calls: number; readonly byStatus: Record<string, number> };
  readonly steps: readonly { readonly id: string; readonly level: string; readonly status: string; readonly layer: number }[];
  readonly cone?: { readonly layering: string; readonly maxDependents: number; readonly inReach: number; readonly roots: readonly { unit: string; units: number }[]; readonly hubs: readonly string[] };
  readonly walk: { readonly name: string; readonly digest: string };
}
async function plan(m: Machine, argv: readonly string[]): Promise<PlanJson> {
  const { code, stdout, stderr } = await walk(m, [...argv, "--dry-run", "--json"]);
  expect(code, stderr).toBe(EXIT.OK);
  return JSON.parse(stdout) as PlanJson;
}

describe("walk --direction down: from the roots, surface first", () => {
  it("plans the reach in layers by distance, prints the cone, and runs each unit after the callers it quotes", async () => {
    const m = newMachine();
    const before = await plan(m, DOWN);
    const asked = before.steps.filter((s) => s.status === "llm");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((s) => s.level === "operation")).toBe(true);
    // Surface first: the plan's steps are in layer order, and the roots (layer 0) come before anything else asked.
    expect(before.steps.map((s) => s.layer)).toEqual([...before.steps.map((s) => s.layer)].sort((a, b) => a - b));
    expect(Math.max(...asked.map((s) => s.layer))).toBeLessThanOrEqual(2);
    // The cone, before any spend: every root's, and the cap.
    expect(before.cone).toMatchObject({ layering: "nearest", maxDependents: 20 });
    expect(before.cone!.roots.length).toBeGreaterThan(0);
    expect(before.cone!.roots.every((root) => root.units >= 1 && root.units <= before.cone!.inReach)).toBe(true);
    const text = await walk(m, [...DOWN, "--dry-run"]);
    expect(text.stdout).toMatch(/^ {2}cone: an edit re-asks its unit and every unit that quotes it, transitively \(\d+ units in reach, layering nearest\)$/mu);
    expect(text.stdout).toMatch(/^ {4}a root's edit: \d+ to \d+ units, [\d.]+ on average over \d+ roots?; largest: /mu);
    const estimate = await walk(m, [...DOWN, "--estimate"]);
    expect(estimate.stdout).toContain("  cone: an edit re-asks");

    const run = await walk(m, [...DOWN, "--yes"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    expect(m.calls.length).toBe(before.estimates.calls);
    // Asked after every caller it quotes: a prompt quotes only units asked before it, by their descriptions.
    const order = m.calls.map(unitOf);
    for (const call of m.calls) {
      expect(call.user).toContain("## What reaches this");
      expect(call.system).toContain("What reaches this");
      expect(call.system).toContain(`## Your task\n${TASK}`);
      const section = call.user.slice(call.user.indexOf("## What reaches this"), call.user.indexOf("## What the dependencies do"));
      for (const quoted of section.matchAll(/^- \S+ \[operation\] \((.+?)\): Description of /gmu)) {
        expect(order.indexOf(quoted[1]!), `${quoted[1]} before ${unitOf(call)}`).toBeLessThan(order.indexOf(unitOf(call)));
      }
    }
    expect(m.calls.some((call) => /^- \S+ \[operation\] \(.+?\): Description of /mu.test(call.user.slice(call.user.indexOf("## What reaches this"))))).toBe(true);
    // A down walk's header says so; its records decode under its definition; a second plan calls nothing.
    const sidecar = m.disk.get(SIDECAR) ?? "";
    expect(JSON.parse(sidecar.split("\n")[0] ?? "")).toMatchObject({ walk: { name: "purpose", direction: "down" } });
    const compiled = compileDefinition(
      parseWalkDefinition({ kind: WALK_DEFINITION_KIND, name: "purpose", direction: "down", levels: ["operation"], roots: "sources", reach: { maxDepth: 2 }, prompt: { task: TASK } }),
    );
    expect(decodeRecords(walkRecords(compiled), sidecar).records.length).toBe(asked.length);
    expect((await plan(m, DOWN)).estimates.calls).toBe(0);
  });

  it("all-callers asks every caller in reach first; a lower cap makes hubs, which the cone names", async () => {
    const m = newMachine();
    const nearest = await plan(m, DOWN);
    const all = await plan(m, [...DOWN, "--layering", "all-callers", "--max-dependents", "1"]);
    expect(all.cone).toMatchObject({ layering: "all-callers", maxDependents: 1 });
    expect(all.walk.digest).not.toBe(nearest.walk.digest);
    expect(all.steps.filter((s) => s.status === "llm").map((s) => s.id).sort()).toEqual(nearest.steps.filter((s) => s.status === "llm").map((s) => s.id).sort());
    const text = await walk(m, [...DOWN, "--layering", "all-callers", "--max-dependents", "1", "--dry-run"]);
    if (all.cone!.hubs.length > 0) expect(text.stdout).toMatch(/hubs? \(more than 1 callers in reach\) quote none/u);
  });
});

describe("refusals", () => {
  it("a down walk needs roots, the operation level and no closure; layering and max-dependents need a down walk", async () => {
    const m = newMachine();
    expect((await refusal(m, ["--prompt", TASK, "--direction", "down", "--levels", "operation"])).message).toMatch(/direction \(from --direction\): a down walk needs roots/u);
    expect((await refusal(m, ["--prompt", TASK, "--direction", "down", "--roots", "sources"])).message).toMatch(/levels: a down walk asks operations only/u);
    expect((await refusal(m, [...DOWN, "--closure", "containers"])).message).toMatch(/closure \(from --closure\): a down walk/u);
    expect((await refusal(m, ["--prompt", TASK, "--layering", "nearest"])).message).toMatch(/layering \(from --layering\): layering orders a down walk/u);
    expect((await refusal(m, ["--prompt", TASK, "--max-dependents", "3"])).message).toMatch(/context\.maxDependents \(from --max-dependents\)/u);
    expect(m.storeFiles()).toEqual([]);
  });

  it("explain stays an up walk: walk --walk explain refuses the four flags, explain --walk refuses the keys", async () => {
    const m = newMachine();
    for (const flag of [["--direction", "down"], ["--layering", "nearest"], ["--max-dependents", "3"], ["--quotes", "risk"]]) {
      expect(() => walkOptions(["--walk", "explain", ...flag])).toThrow(/does not apply to --walk explain/u);
    }
    expect(() => walkOptions(["--walk", "explain", "--direction", "up"])).toThrow(UsageError);
    const file = "/virtual/down-explain.json";
    m.disk.set(file, JSON.stringify({ kind: WALK_DEFINITION_KIND, direction: "down" }));
    await expect(explainCommand(explainOptions(["--walk", file, "--dry-run"]), captureIo(), m.seam)).rejects.toThrow(/direction: explain walks up/u);
  });

  it("the same name walking the other way is another walk: its store is refused, bytes untouched", async () => {
    const m = newMachine();
    const up = ["--prompt", TASK, "--name", "purpose", "--levels", "operation", "--roots", "sources", "--max-depth", "2"];
    expect((await walk(m, [...up, "--yes"])).code).toBe(EXIT.OK);
    const sha = m.storeSha(STORE);
    const refused = await refusal(m, [...DOWN, "--dry-run"]);
    expect(refused.message).toMatch(/walking up: a walk turned over asks every unit again, in another order, so it is another walk/u);
    expect(m.storeSha(STORE)).toBe(sha);
  });
});

describe("--quotes: another walk's answers, read only", () => {
  it("a missing store is a usage error before any plan or spend", async () => {
    const m = newMachine();
    const refused = await refusal(m, [...DOWN, "--quotes", "explain"]);
    expect(refused.message).toMatch(/the walk quotes "explain", and there is no store of it at .*model\.insights\.db/u);
    expect(m.calls).toEqual([]);
    expect(m.storeFiles()).toEqual([]);
    expect((await refusal(m, [...DOWN, "--quotes", "risk"])).message).toMatch(/no store of it at .*model\.risk\.walk\.db/u);
    expect((await refusal(m, [...DOWN, "--quotes", "purpose"])).message).toMatch(/context\.quotes \(from --quotes\): a walk quotes another walk's store/u);
  });

  it("quotes explain's descriptions of the unit and of its callees; explain's store is never written", async () => {
    const m = newMachine();
    const explained = captureIo();
    expect(await explainCommand(explainOptions(["--yes"]), explained, m.seam)).toBe(EXIT.OK);
    const explainStore = storePathForModel(FIXTURE);
    const sha = m.storeSha(explainStore);
    const files = m.storeFiles();
    const explainCalls = m.calls.length;
    const quoting = [...DOWN, "--quotes", "explain"];
    const before = await plan(m, quoting);
    expect(before.walk.digest).not.toBe((await plan(m, DOWN)).walk.digest);
    const run = await walk(m, [...quoting, "--yes"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    const calls = m.calls.slice(explainCalls);
    expect(calls.length).toBe(before.estimates.calls);
    for (const call of calls) {
      expect(call.user).toContain("## What the walk `explain` says");
      expect(call.system).toContain("What the walk `explain` says");
    }
    // Explain's descriptions (the fake client's, `Description of <id>.`) of the unit itself, and of a callee.
    const self = calls.find((call) => call.user.includes(`## What the walk \`explain\` says\n- `) && call.user.includes(`(${unitOf(call)}): Description of ${unitOf(call)}.`));
    expect(self).toBeDefined();
    const withCallee = calls.find((call) => /## What the dependencies do\n- \S+ \[operation[^\]]*\] \((.+?)\): Description of \1\./u.test(call.user));
    expect(withCallee, "a callee quoted from explain's store").toBeDefined();
    // Read only: explain's store has its bytes, and no file appeared but the walk's own store.
    expect(m.storeSha(explainStore)).toBe(sha);
    expect(m.storeFiles().filter((file) => !files.includes(file))).toEqual([m.storeFile(STORE).split("/").pop()]);
    expect((await plan(m, quoting)).estimates.calls).toBe(0);
  });
});
