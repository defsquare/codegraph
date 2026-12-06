import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmRequest } from "@codegraph/llm";
import { DEFAULT_MAX_TOKENS_PER_UNIT } from "../src/args.js";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { explainOptions, machine, unitOf, walkOptions, type Machine } from "./walk-machine.js";

/**
 * THE DEFAULT OUTPUT CAP (M31j): `--max-tokens` omitted, a call to a key provider is capped at
 * DEFAULT_MAX_TOKENS_PER_UNIT per unit it answers; the flag, typed, caps every call as before;
 * claude-code has no cap to set. The cap is a property of the call, never of a fingerprint.
 */

const NOTE = "--max-tokens does not apply to claude-code";
const HOME = "/home/test";
const CLAUDE = resolve(`${HOME}/.local/bin/claude`);
const TASK = "Say which money amounts this code computes, and from what.";

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function newMachine(options: Parameters<typeof machine>[0] = {}): Machine {
  const m = machine(options);
  machines.push(m);
  return m;
}

async function explain(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await explainCommand(explainOptions(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

/** The units a request asks: a cycle's members it lists, else the one unit it names. */
function unitsAsked(request: LlmRequest): number {
  const listed = /Return one entry per id: (.+)\.$/mu.exec(request.user)?.[1];
  return listed === undefined ? 1 : listed.split(", ").length;
}

describe("the default cap reaches every call, scaled by the units it answers", () => {
  it("explain: one unit gets the default, a cycle of n units n × the default", async () => {
    const m = newMachine();
    const { code, stderr } = await explain(m, ["--yes"]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(m.calls.length).toBeGreaterThan(0);
    for (const call of m.calls) expect(call.maxTokens, unitOf(call)).toBe(DEFAULT_MAX_TOKENS_PER_UNIT * unitsAsked(call));
    // The fixture has cycles: at least one call answers several units at once.
    expect(m.calls.some((call) => unitsAsked(call) > 1)).toBe(true);
    expect(stderr).not.toContain(NOTE);
  });

  it("walk: the same default, the same scaling", async () => {
    const m = newMachine();
    const io = captureIo();
    expect(await walkCommand(walkOptions(["--prompt", TASK, "--yes"]), io, m.seam), io.stderr()).toBe(EXIT.OK);
    expect(m.calls.length).toBeGreaterThan(0);
    for (const call of m.calls) expect(call.maxTokens).toBe(DEFAULT_MAX_TOKENS_PER_UNIT * unitsAsked(call));
    expect(m.calls.some((call) => unitsAsked(call) > 1)).toBe(true);
  });

  it("an explicit --max-tokens caps every call at N, a cycle's included, as before", async () => {
    const m = newMachine();
    expect((await explain(m, ["--yes", "--max-tokens", "4096"])).code).toBe(EXIT.OK);
    expect(m.calls.some((call) => unitsAsked(call) > 1)).toBe(true);
    expect(m.calls.every((call) => call.maxTokens === 4096)).toBe(true);
  });

  it("--retry-failed redoes its units under the same default", async () => {
    const failing = (request: LlmRequest): boolean => unitOf(request).includes("Basket");
    const m = newMachine({ refuse: failing });
    expect((await explain(m, ["--yes"])).code).toBe(EXIT.FINDINGS);
    const retry = newMachine({ files: m.disk });
    // The store is a real file keyed by path: the retry reads the first machine's through its own seam.
    const seam = { ...retry.seam, stores: m.seam.stores };
    const io = captureIo();
    expect(await explainCommand(explainOptions(["--yes", "--retry-failed"]), io, seam), io.stderr()).toBe(EXIT.OK);
    expect(retry.calls.length).toBeGreaterThan(0);
    for (const call of retry.calls) expect(call.maxTokens).toBe(DEFAULT_MAX_TOKENS_PER_UNIT * unitsAsked(call));
  });
});

describe("claude-code has no output cap", () => {
  const local = () => newMachine({ env: { HOME }, files: new Map([[CLAUDE, ""]]) });

  it("the default does not apply and nothing is said; only a typed flag is noted", async () => {
    const quiet = local();
    const run = await explain(quiet, ["--yes", "--provider", "claude-code"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    expect(quiet.calls.length).toBeGreaterThan(0);
    expect(quiet.calls.every((call) => call.maxTokens === undefined)).toBe(true);
    expect(run.stderr).not.toContain(NOTE);
    const typed = local();
    const noted = await explain(typed, ["--yes", "--provider", "claude-code", "--max-tokens", "100"]);
    expect(noted.stderr.split(NOTE)).toHaveLength(2);
  });
});

describe("the plan says the cap in effect, in one line", () => {
  const capLines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("  cap: "));

  it("--dry-run and --estimate: the default, per unit; an explicit flag, per call; claude-code, none", async () => {
    const m = newMachine();
    const dry = await explain(m, ["--dry-run"]);
    expect(capLines(dry.stdout)).toEqual([
      "  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call",
    ]);
    const estimate = await explain(m, ["--estimate"]);
    expect(capLines(estimate.stdout)).toEqual(capLines(dry.stdout));
    const typed = await explain(m, ["--estimate", "--max-tokens", "16000"]);
    expect(capLines(typed.stdout)).toEqual(["  cap: 16 000 completion tokens per call (--max-tokens)"]);
    const local = newMachine({ env: { HOME }, files: new Map([[CLAUDE, ""]]) });
    expect(capLines((await explain(local, ["--dry-run", "--provider", "claude-code"])).stdout)).toEqual(["  cap: none (claude-code has no output cap)"]);
    expect(capLines((await explain(local, ["--estimate", "--provider", "claude-code", "--max-tokens", "100"])).stdout)).toEqual([
      "  cap: none (claude-code has no output cap; --max-tokens is ignored)",
    ]);
    // The JSON documents keep their shape.
    expect(Object.keys(JSON.parse((await explain(m, ["--dry-run", "--json"])).stdout) as object)).not.toContain("maxTokens");
  });

  it("the confirmation before a run says it too", async () => {
    const m = newMachine();
    const { code, stderr } = await explain(m, []);
    expect(code, stderr).toBe(EXIT.OK);
    expect(m.questions).toHaveLength(1);
    expect(capLines(stderr)).toHaveLength(1);
  });
});

describe("the cap is no part of a fingerprint", () => {
  const plan = async (m: Machine, argv: readonly string[]) => {
    const { code, stdout } = await explain(m, [...argv, "--dry-run", "--json"]);
    expect(code).toBe(EXIT.OK);
    return (JSON.parse(stdout) as { steps: { id: string; status: string }[] }).steps.map((s) => `${s.status} ${s.id}`);
  };

  it("a store answered under one cap plans the same llm and reused units under any other", async () => {
    const m = newMachine();
    const cold = await plan(m, []);
    expect(await plan(m, ["--max-tokens", "4096"])).toEqual(cold);
    expect((await explain(m, ["--yes", "--max-tokens", "4096"])).code).toBe(EXIT.OK);
    const warm = await plan(m, []);
    expect(warm.some((s) => s.startsWith("llm "))).toBe(false);
    expect(await plan(m, ["--max-tokens", "100000"])).toEqual(warm);
  });
});
