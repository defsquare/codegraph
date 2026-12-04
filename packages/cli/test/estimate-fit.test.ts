import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { buildDomainFacts, buildGraph, identityView, loadModels } from "@codegraph/analyzer";
import { COMPLETION_TOKENS_PER_BLOCK, COMPLETION_TOKENS_PER_RULE } from "@codegraph/insights";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation } from "../src/args.js";
import { explainCommand, realSeam, type ExplainSeam } from "../src/commands/explain.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";

/**
 * THE REFIT TOOL OF M31i (`scripts/estimate-fit.mjs`): explain runs over a copy of the Java fixture with a fake client
 * that charges a known price — per block asked, by level, and per rule an operation is expected to answer (its
 * cyclomatic complexity less one), nothing per word or glossary entry — and the tool, reading the store it wrote,
 * recovers that price by least squares and leaves the store as it found it.
 */

const FIXTURE = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const SRC = fileURLToPath(new URL("../../../fixtures/java/src", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../scripts/estimate-fit.mjs", import.meta.url));
const PRICE: Record<string, number> = { operation: 300, type: 500, module: 700 };
const PER_RULE = 150;

const levelOf = (request: LlmRequest): string => request.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
const idsOf = (request: LlmRequest): string[] => {
  const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
  return cycle === undefined ? [/^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? ""] : cycle.split(", ");
};

/** The rules the estimate expects of each operation (explain-spec.ts `expectedRules`), from the model's own metrics. */
const expected = new Map<string, number>();
for (const type of buildDomainFacts(buildGraph(loadModels(readModelFileSync(FIXTURE), { sources: ["java"] }).union), { view: identityView }).types) {
  for (const op of type.operations) {
    const cyclomatic = op.metrics?.["cyclomatic"];
    expected.set(op.id, cyclomatic === undefined ? 1 : Math.max(0, Math.round(cyclomatic) - 1));
  }
}
const charge = (request: LlmRequest): number => {
  const level = levelOf(request);
  return idsOf(request).reduce((sum, id) => sum + (PRICE[level] ?? 0) + (level === "operation" ? PER_RULE * (expected.get(id) ?? 0) : 0), 0);
};

function answer(request: LlmRequest): unknown {
  const level = levelOf(request);
  const rules = JSON.stringify(request.schema.jsonSchema).includes('"rules"');
  const block = (id: string): unknown => {
    const name = id.slice(id.lastIndexOf("/") + 1);
    if (level === "operation") return { name, description: "Does it.", safe: true, idempotent: null, handles: null, emits: [], preconditions: [], usesSpi: [], ...(rules ? { rules: [] } : {}), words: [], confidence: 0.5 };
    if (level === "type") {
      return { name, description: "A type.", concept: "entity", eventKind: null, interfaceRole: null, syncPattern: null, identity: null, contains: [], repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words: [], confidence: 0.5 };
    }
    return { name, description: "A module.", serviceKind: null, boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5 };
  };
  const ids = idsOf(request);
  return /Return one entry per id/u.test(request.user) ? { members: ids.map((id) => ({ id, block: block(id) })) } : block(ids[0] as string);
}

let dir: string;
let model: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "estimate-fit-"));
  model = join(dir, "model.jsonl");
  copyFileSync(FIXTURE, model);
  const invocation = parseInvocation(["explain", model, "--src", SRC, "--yes"]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not an explain invocation");
  const client = fakeLlmClient({
    respond: answer,
    usage: (request) => ({ promptTokens: Math.ceil((request.system.length + request.user.length) / 4), completionTokens: charge(request) }),
  });
  const seam: ExplainSeam = { ...realSeam(), env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, clientFor: () => client, confirm: undefined };
  expect(await explainCommand(invocation.options, captureIo(), seam)).toBe(EXIT.OK);
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Fit {
  coefficients: Record<string, number>;
  dependent: string[];
  absent: string[];
  rms: number;
}
interface Result {
  planned: number;
  compared: number;
  left: Record<string, number>;
  levels: Record<string, { units: number; prompt: { ratio: number }; completion: { actual: number }; fit: Fit }>;
  joint: Fit;
}
const fit = (...args: string[]): Result => JSON.parse(execFileSync(process.execPath, [SCRIPT, model, "--src", SRC, "--json", ...args], { encoding: "utf8" })) as Result;

describe("estimate-fit on the fake client's store", { timeout: 60_000 }, () => {
  it("compares every unit the run asked, its plan's fingerprint being the record's", () => {
    const result = fit();
    expect(result.compared).toBe(result.planned);
    expect(result.left).toEqual({ noRecord: 0, notModel: 0, noUsage: 0, fingerprint: 0 });
    expect(Object.keys(result.levels)).toEqual(["operation", "type", "module"]);
    // The side-car holds the same records: the same comparison.
    expect(fit("--store", join(dir, "model.insights.jsonl")).compared).toBe(result.compared);
  });

  it("recovers the fake's price per block and per rule, level by level and jointly, with no residual", () => {
    const result = fit();
    expect([...expected.values()].some((n) => n > 1)).toBe(true);
    expect(result.levels["operation"]!.fit.coefficients["rule"]).toBeCloseTo(PER_RULE, 6);
    expect(result.joint.coefficients["rule"]).toBeCloseTo(PER_RULE, 6);
    for (const [level, price] of Object.entries(PRICE)) {
      const own = result.levels[level]!.fit;
      expect(own.coefficients["block"]).toBeCloseTo(price, 6);
      expect(own.rms).toBeLessThan(1e-6);
      expect(result.joint.coefficients[`block:${level}`]).toBeCloseTo(price, 6);
    }
    expect(result.joint.rms).toBeLessThan(1e-6);
    expect(Math.abs(result.joint.coefficients["word"] ?? 0)).toBeLessThan(1e-6);
  });

  it("says which columns no unit asked: a directory on this fixture", () => {
    expect(fit().joint.absent).toEqual(expect.arrayContaining(["block:directory"]));
  });

  it("prices the prompt at four characters a token, as the fake charged", () => {
    const result = fit();
    for (const level of Object.keys(PRICE)) expect(result.levels[level]!.prompt.ratio).toBeCloseTo(1, 2);
  });

  it("leaves out, by fingerprint, units whose prompt the flags given would not rebuild", () => {
    const result = fit("--depth", "2");
    expect(result.compared).toBe(0);
    expect(result.left.fingerprint).toBe(result.planned);
  });

  it("reads the store and writes nothing", () => {
    const db = join(dir, "model.insights.db");
    const before = { bytes: readFileSync(db), mtime: statSync(db).mtimeMs };
    fit();
    expect(readFileSync(db).equals(before.bytes)).toBe(true);
    expect(statSync(db).mtimeMs).toBe(before.mtime);
  });

  it("prints its tables, and refuses a call without --src", () => {
    const text = execFileSync(process.execPath, [SCRIPT, model, "--src", SRC], { encoding: "utf8" });
    expect(text).toMatch(/== operation: \d+ units, \d+ calls/u);
    expect(text).toMatch(new RegExp(`block\\s+fitted\\s+300\\s+now\\s+${COMPLETION_TOKENS_PER_BLOCK.operation}`, "u"));
    expect(text).toMatch(new RegExp(`rule\\s+fitted\\s+150\\s+now\\s+${COMPLETION_TOKENS_PER_RULE}`, "u"));
    const refused = spawnSync(process.execPath, [SCRIPT, model], { encoding: "utf8" });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("usage: estimate-fit.mjs MODEL --src DIR");
  });
});

describe("the least squares", () => {
  it("reports a column the earlier ones span, and fits the rest", async () => {
    const { leastSquares } = (await import(SCRIPT)) as { leastSquares: (rows: unknown[], columns: string[]) => Fit };
    // `rule` is always the block count: the data cannot tell the two apart.
    const rows = [1, 2, 3, 4].map((n) => ({ x: { block: n, rule: n, word: n * n }, y: 300 * n + 10 * n * n }));
    const fitted = leastSquares(rows, ["block", "rule", "word", "glossary"]);
    expect(fitted.dependent).toEqual(["rule"]);
    expect(fitted.absent).toEqual(["glossary"]);
    expect(fitted.coefficients["block"]).toBeCloseTo(300, 6);
    expect(fitted.coefficients["word"]).toBeCloseTo(10, 6);
  });
});
