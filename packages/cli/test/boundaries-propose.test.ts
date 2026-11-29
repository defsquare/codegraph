import { copyFileSync, mkdtempSync, readFileSync as readBytes, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { buildGraph, loadModels, parseBoundaries } from "@codegraph/analyzer";
import { AUDIT_PER_RULE, AUDIT_WALK_NAME, boundaryCensus, parseWalkDefinition, walkStorePathFor, type BoundaryCensus } from "@codegraph/insights";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation, type BoundariesOptions } from "../src/args.js";
import { boundariesCommand, type BoundariesSeam } from "../src/commands/boundaries.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { machine, schemaAnswer, unitOf, type Machine } from "./walk-machine.js";

/**
 * `codegraph boundaries propose|audit` (PLAN.md §25.3, BD-10), on the FAKE
 * client: the proposal of the Java and the Elixir fixture round-trips (the
 * file parses, `analyze --report entrypoints` runs on it), a hand-edited file
 * is not overwritten, the same answers give the same bytes, nothing is called
 * under --estimate and --dry-run; the audit walk's sample is the same on two
 * runs, and its store reads back as a precision per rule. No provider is called.
 */

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES = {
  java: { model: join(REPO, "fixtures/java/expected/model.jsonl"), src: join(REPO, "fixtures/java/src") },
  elixir: { model: join(REPO, "fixtures/elixir/expected/model.jsonl"), src: join(REPO, "fixtures/elixir/src") },
} as const;
type Fixture = keyof typeof FIXTURES;
const AUDIT_WALK = join(REPO, "plugin/walks/boundaries-audit.json");
const readFileSync = (path: string): string => readBytes(path, "utf8");

const scratch = mkdtempSync(join(tmpdir(), "codegraph-boundaries-propose-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function censusOf(fixture: Fixture): BoundaryCensus {
  return boundaryCensus(buildGraph(loadModels(readModelFileSync(FIXTURES[fixture].model), { sources: [fixture] }).union));
}

/** What a model might answer from the census it was shown: its names, plus one it invents per map. */
function answerFrom(census: BoundaryCensus): (request: LlmRequest) => unknown {
  return (request) => {
    if (request.schema.name.endsWith("inbound")) {
      return {
        annotations: [...census.annotations.shown.map((a) => ({ key: a.name, kind: "framework callback", why: `${a.name} marks a callback` })), { key: "InventedMapping", kind: "inbound query", why: "" }],
        supertypes: census.supertypes.shown.slice(0, 2).map((s) => ({ key: s.name, kind: "lifecycle", why: "" })),
        types: [...census.suffixes.shown.slice(0, 1).map((s) => ({ key: s.name, kind: "inbound request", why: "" })), { key: "*Nowhere", kind: "temporal", why: "" }],
        operations: census.operations.shown.slice(0, 3).map((o) => ({ key: o.name, kind: "lifecycle", why: "" })),
        conventional: [census.operations.shown.at(-1)?.name ?? "x", "toStringInvented"],
      };
    }
    const stub = census.stubs.shown[0]!;
    return {
      modules: [{ key: stub.name, kind: "other service", why: "" }],
      types: [],
      effects: stub.members.shown.slice(0, 1).map((m) => ({ stub: stub.name, member: m.name, kind: "read", why: "" })),
    };
  };
}

interface Disk {
  readonly files: Map<string, string>;
  readonly requests: LlmRequest[];
  readonly questions: string[];
  readonly seam: BoundariesSeam;
}

function disk(respond: (request: LlmRequest) => unknown, confirm: boolean | null = true): Disk {
  const files = new Map<string, string>();
  const requests: LlmRequest[] = [];
  const questions: string[] = [];
  const client = fakeLlmClient({ respond: (request) => (requests.push(request), respond(request)), usage: () => ({ promptTokens: 100, completionTokens: 20 }) });
  return {
    files,
    requests,
    questions,
    seam: {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      fs: { readFile: (path) => files.get(resolve(path)), writeFile: (path, text) => void files.set(resolve(path), text), exists: (path) => files.has(resolve(path)) },
      clientFor: () => client,
      confirm: confirm === null ? undefined : (question) => (questions.push(question), Promise.resolve(confirm)),
    },
  };
}

function options(argv: readonly string[]): BoundariesOptions {
  const invocation = parseInvocation(["boundaries", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "boundaries") throw new Error("not a boundaries invocation");
  return invocation.options;
}

async function propose(fixture: Fixture, d: Disk, argv: readonly string[] = []) {
  const io = captureIo();
  const out = join(scratch, `${fixture}.boundaries.json`);
  const code = await boundariesCommand(options(["propose", FIXTURES[fixture].model, "--no-cache", "--out", out, ...argv]), io, d.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr(), out: resolve(out) };
}

describe("the command line", () => {
  it("takes a verb, then one model; each verb refuses the other's flags", () => {
    expect(options(["propose", FIXTURES.java.model]).verb).toBe("propose");
    expect(() => options(["suggest", FIXTURES.java.model])).toThrow(/unknown boundaries verb/u);
    expect(() => options(["audit", FIXTURES.java.model])).toThrow(/--boundaries/u);
    expect(() => options(["audit", FIXTURES.java.model, "--boundaries", "b.json", "--yes"])).toThrow(/--yes is a flag of 'boundaries propose'/u);
    expect(() => options(["propose", FIXTURES.java.model, "--threshold", "0.5"])).toThrow(/--threshold is a flag of 'boundaries audit'/u);
    expect(() => options(["propose", FIXTURES.java.model, FIXTURES.elixir.model])).toThrow(/one model/u);
  });
});

describe.each(["java", "elixir"] as const)("propose on the %s fixture, fake client", (fixture) => {
  const census = censusOf(fixture);

  it("writes a file that parses, drops what the census did not show, and analyze runs on it", async () => {
    const d = disk(answerFrom(census));
    const { code, stderr, out } = await propose(fixture, d, ["--yes"]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(d.requests.map((request) => request.schema.name)).toEqual(["codegraph_boundaries_inbound", "codegraph_boundaries_outbound"]);
    const text = d.files.get(out)!;
    const boundaries = parseBoundaries(JSON.parse(text));
    expect(boundaries.lang).toBe(census.lang);
    expect(boundaries.rules.map((rule) => rule.name)).not.toContain("inbound.annotations:InventedMapping");
    expect(stderr).toContain("dropped inbound.annotations:InventedMapping");
    expect(stderr).toContain("dropped inbound.types:*Nowhere");
    expect(stderr).toContain("toStringInvented");
    expect(boundaries.rules.length).toBeGreaterThan(0);

    const path = join(scratch, `${fixture}-written.boundaries.json`);
    writeFileSync(path, text);
    const io = captureIo();
    expect(runSync(["analyze", FIXTURES[fixture].model, "--no-cache", "--report", "entrypoints", "--boundaries", path], io), io.stderr()).toBe(EXIT.OK);
    expect(io.stdout().length).toBeGreaterThan(0);
  });

  it("the same model and the same answers give byte-identical files", async () => {
    const [a, b] = [disk(answerFrom(census)), disk(answerFrom(census))];
    const [first, second] = [await propose(fixture, a, ["--yes"]), await propose(fixture, b, ["--yes"])];
    expect(a.files.get(first.out)).toBe(b.files.get(second.out));
  });
});

describe("a person's file is never overwritten", () => {
  it("the last proposal untouched is replaced; once edited, the proposal goes beside it with a diff", async () => {
    const census = censusOf("java");
    const d = disk(answerFrom(census));
    const first = await propose("java", d, ["--yes"]);
    expect(first.stderr).toContain(`wrote ${first.out}.`);
    const again = await propose("java", d, ["--yes"]);
    expect(again.stderr).toContain("it held the last proposal, untouched");

    const edited = d.files.get(first.out)!.replace('"framework callback"', '"lifecycle"');
    d.files.set(first.out, edited);
    const third = await propose("java", d, ["--yes"]);
    expect(third.code).toBe(EXIT.OK);
    expect(d.files.get(first.out)).toBe(edited);
    expect(d.files.get(`${first.out}.proposed`)).toBeDefined();
    expect(third.stderr).toContain("was edited since it was proposed");
    expect(third.stdout).toContain(`--- ${first.out}`);
    expect(third.stdout).toContain('-        "kind": "lifecycle",');
    expect(third.stdout).toContain('+        "kind": "framework callback",');
  });
});

describe("spending is stated first and confirmed", () => {
  const census = censusOf("elixir");

  it("--estimate and --dry-run make no call and write nothing", async () => {
    const d = disk(answerFrom(census));
    const estimate = await propose("elixir", d, ["--estimate"]);
    expect(estimate.code).toBe(EXIT.OK);
    expect(estimate.stdout).toMatch(/boundaries propose \(ex\): 2 model calls/u);
    expect(estimate.stdout).toMatch(/inbound\s+[\d ]+\s+1 500$/mu);
    const json = JSON.parse((await propose("elixir", d, ["--estimate", "--json"])).stdout) as { kind: string; calls: number };
    expect(json).toMatchObject({ kind: "codegraph.boundariesEstimate/1", calls: 2 });
    const plan = await propose("elixir", d, ["--dry-run"]);
    expect(plan.stdout).toContain("=== inbound: user");
    expect(plan.stdout).toContain("ets in <otp>");
    expect(d.requests).toEqual([]);
    expect(d.files.size).toBe(0);
  });

  it("asks before the calls; no, or no terminal without --yes, spends nothing", async () => {
    const no = disk(answerFrom(census), false);
    const declined = await propose("elixir", no);
    expect(no.questions).toHaveLength(1);
    expect(no.questions[0]).toMatch(/^Run 2 model calls/u);
    expect(declined.stderr).toContain("aborted: no call was made");
    expect(no.requests).toEqual([]);
    const headless = disk(answerFrom(census), null);
    await expect(propose("elixir", headless)).rejects.toThrow(/no terminal to confirm on/u);
    expect(headless.requests).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The audit: the shipped walk, then the reader
// ---------------------------------------------------------------------------

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});

/** A boundaries file that classifies rows on the Java fixture, written where the walk machine can read it. */
function javaRules(): string {
  const census = censusOf("java");
  const path = join(scratch, "audit.boundaries.json");
  writeFileSync(
    path,
    JSON.stringify({
      kind: "codegraph.boundaries/1",
      lang: "java",
      inbound: { annotations: { Override: "framework callback" }, operations: Object.fromEntries(census.operations.shown.slice(0, 4).map((o) => [o.name, "lifecycle"])) },
    }),
  );
  return path;
}

async function auditWalk(m: Machine, rules: string, argv: readonly string[]) {
  const invocation = parseInvocation(["walk", FIXTURES.java.model, "--src", FIXTURES.java.src, "--no-cache", "--walk", AUDIT_WALK, "--boundaries", rules, ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "walk") throw new Error("not a walk invocation");
  const io = captureIo();
  const code = await walkCommand(invocation.options, io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

describe("the audit", () => {
  it("the shipped definition samples AUDIT_PER_RULE rows, and its sample is the same on two runs", async () => {
    expect(parseWalkDefinition(JSON.parse(readFileSync(AUDIT_WALK))).sample).toEqual({ perRule: AUDIT_PER_RULE });
    const rules = javaRules();
    const files = new Map([[resolve(rules), readFileSync(rules)], [resolve(AUDIT_WALK), readFileSync(AUDIT_WALK)]]);
    const asked = async () => {
      const m = machine({ files });
      machines.push(m);
      const { code, stdout, stderr } = await auditWalk(m, rules, ["--dry-run", "--json"]);
      expect(code, stderr).toBe(EXIT.OK);
      return (JSON.parse(stdout) as { steps: { id: string; status: string }[] }).steps.filter((step) => step.status === "llm").map((step) => step.id);
    };
    const [first, second] = [await asked(), await asked()];
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual(first);
  });

  it("a fake run reads back as a precision per rule; a rule answered `no` is listed for removal, nothing rewritten", async () => {
    const rules = javaRules();
    const before = readFileSync(rules);
    const m = machine({
      files: new Map([[resolve(rules), before], [resolve(AUDIT_WALK), readFileSync(AUDIT_WALK)]]),
      // `yes` for an @Override method, `no` for anything else: the operations rules fall under the threshold.
      respond: (request) => {
        const answer = schemaAnswer(request) as Record<string, unknown>;
        const yes = request.user.includes("@Override");
        const patch = (block: Record<string, unknown>) => ({ ...block, entry: yes ? "yes" : "no", stimulus: yes ? "framework callback" : "none", wiring: [] });
        return request.schema.name.endsWith("_cycle") ? { members: (answer["members"] as { id: string; block: Record<string, unknown> }[]).map((x) => ({ id: x.id, block: patch(x.block) })) } : patch(answer);
      },
    });
    machines.push(m);
    const { code, stderr } = await auditWalk(m, rules, ["--yes"]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(m.requests.length).toBeGreaterThan(0);
    expect(m.requests.every((request) => !request.user.includes("inbound.") && unitOf(request) !== "")).toBe(true);

    const store = join(scratch, "audit.walk.db");
    copyFileSync(m.storeFile(walkStorePathFor(FIXTURES.java.model, AUDIT_WALK_NAME)), store);
    const io = captureIo();
    expect(await boundariesCommand(options(["audit", FIXTURES.java.model, "--no-cache", "--boundaries", rules, "--store", store, "--json"]), io), io.stderr()).toBe(EXIT.OK);
    const report = JSON.parse(io.stdout()) as { rules: { rule: string; answered: number; precision: number | null; remove: boolean }[]; remove: string[] };
    const override = report.rules.find((rule) => rule.rule === "inbound.annotations:Override")!;
    expect(override.answered).toBeGreaterThan(0);
    expect(override.precision).toBe(1);
    expect(report.remove.length).toBeGreaterThan(0);
    expect(report.remove).not.toContain("inbound.annotations:Override");
    expect(readFileSync(rules)).toBe(before);

    const text = captureIo();
    await boundariesCommand(options(["audit", FIXTURES.java.model, "--no-cache", "--boundaries", rules, "--store", store]), text);
    expect(text.stdout()).toContain("REMOVE?");
    expect(text.stdout()).toContain("Nothing was rewritten.");
  });
});
