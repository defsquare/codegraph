import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { parseInvocation, type ExplainOptions, type WalkOptions } from "../src/args.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { KEY, machine, type Machine } from "./walk-machine.js";

/**
 * M26 through the commands, on the TypeScript fixture (docs/insights.md IN-15):
 * a module's functions are operation units of explain's plan; the entries a
 * boundaries file names stand on their own, rooted, ordered down from; the plan
 * says which entries stood apart, says that a file no selector reads is read
 * for its entries, and says which records it replaces next to units a store
 * written before M26 never had.
 */

const TS = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));
const TS_SRC = fileURLToPath(new URL("../../../fixtures/typescript/src", import.meta.url));
const NOTIFICATIONS = "ts:packages%2Forder%2Fsrc%2Fnotifications.ts";
const BOTH = `${NOTIFICATIONS}/both`;
const HANDLER = `${NOTIFICATIONS}/both#8:16`;
const APPLY_TAX = "ts:packages%2Fpricing%2Fsrc%2Findex.ts/applyTax";
const BOUNDARIES = resolve("/virtual/ts.boundaries.json");
const BOUNDARIES_TEXT = JSON.stringify({
  kind: "codegraph.boundaries/1",
  name: "toy",
  lang: "ts",
  inbound: { entries: { [HANDLER]: "inbound request", [APPLY_TAX]: "inbound request" } },
});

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

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function newMachine(): Machine {
  const m = machine({ files: new Map([...TS_SOURCES, [BOUNDARIES, BOUNDARIES_TEXT]]), env: { OPENROUTER_API_KEY: KEY } });
  machines.push(m);
  return m;
}

function walkArgs(argv: readonly string[]): WalkOptions {
  const invocation = parseInvocation(["walk", TS, "--src", TS_SRC, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "walk") throw new Error("not a walk");
  return invocation.options as WalkOptions;
}
function explainArgs(argv: readonly string[]): ExplainOptions {
  const invocation = parseInvocation(["explain", TS, "--src", TS_SRC, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not explain");
  return invocation.options as ExplainOptions;
}

interface Step {
  readonly id: string;
  readonly level: string;
  readonly layer: number;
  readonly members: readonly string[];
  readonly status: string;
}
interface Plan {
  readonly steps: readonly Step[];
  readonly reach?: { readonly rootUnits: number };
}

async function walk(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await walkCommand(walkArgs(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}
async function explain(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await explainCommand(explainArgs(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

describe("a module's functions and the boundaries file's entries, as walk units (M26)", () => {
  it("explain plans a module's function as an operation unit, and an entry in a function stays folded without a file", async () => {
    const { code, stdout, stderr } = await explain(newMachine(), ["--dry-run", "--json"]);
    expect(code, stderr).toBe(EXIT.OK);
    const steps = (JSON.parse(stdout) as Plan).steps;
    expect(steps.find((s) => s.members.includes(APPLY_TAX))?.level).toBe("operation");
    expect(steps.find((s) => s.members.includes(BOTH))?.level).toBe("operation");
    expect(steps.some((s) => s.members.includes(HANDLER))).toBe(false);
    expect(stderr).not.toContain("entries of the boundaries file");
  });

  it("roots a walk at the file's entries, each its own unit, and says it stood them apart", async () => {
    const { code, stdout, stderr } = await walk(newMachine(), ["--prompt", "Say what it does.", "--roots", "entries", "--boundaries", BOUNDARIES, "--dry-run", "--json"]);
    expect(code, stderr).toBe(EXIT.OK);
    const plan = JSON.parse(stdout) as Plan;
    expect(plan.reach?.rootUnits).toBe(2);
    expect(plan.steps.find((s) => s.members.includes(HANDLER))?.members).toEqual([HANDLER]);
    expect(stderr).toContain("note: 1 entry of the boundaries file stands as an operation unit of its own");
    expect(stderr).not.toContain("is read for its entries alone");
  });

  it("reads a file no selector reads for its entries, and orders a down walk from one of them", async () => {
    const { code, stdout, stderr } = await walk(newMachine(), ["--prompt", "Say what it does.", "--name", "down", "--direction", "down", "--levels", "operation", "--roots", `id:${HANDLER}`, "--boundaries", BOUNDARIES, "--dry-run", "--json"]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(stderr).toContain("is read for its entries alone: no selector uses entry, outbound or rule.");
    const asked = (JSON.parse(stdout) as Plan).steps.filter((s) => s.status === "llm");
    expect(asked[0]?.members).toEqual([HANDLER]);
    expect(asked.length).toBeGreaterThan(1);
  });

  it("says which records it replaces next to the units a store written before them never had", async () => {
    const m = newMachine();
    // A store whose records hold every unit but a module's function: the rule before M26, as far as a record can tell.
    const first = await explain(m, ["--yes", "--exclude", `id:${APPLY_TAX}`]);
    expect(first.code, first.stderr).toBe(EXIT.OK);
    const again = await explain(m, ["--dry-run"]);
    expect(again.code, again.stderr).toBe(EXIT.OK);
    // The plan's text goes to stdout, its notices first (as the digest notice).
    expect(again.stdout).toMatch(/note: \d+ units? holding a record (is|are) asked again and (its record|their records) REPLACED: .* the one operation unit this store holds no record of that stands in a module or as an entry/u);
    const settled = await explain(m, ["--yes"]);
    expect(settled.code, settled.stderr).toBe(EXIT.OK);
    expect((await explain(m, ["--dry-run"])).stdout).not.toContain("REPLACED");
  });
});
