import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { buildGraph, loadModels, loadSqlite, type CodeGraph } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import { lower, parseReadings, READINGS_KIND } from "@codegraph/domain";
import { agreementViolations, closureViolations, lexicalViolations, realizationViolations } from "@codegraph/domain/properties";
import { sqliteInsightsStore, type InsightRecord } from "@codegraph/insights";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation } from "../src/args.js";
import { explainCommand, realSeam, type ExplainSeam } from "../src/commands/explain.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * THE WHOLE PIPELINE, NO PROVIDER (PLAN.md §31.11, §31.13 "the model writes an id it was not shown"): `explain` runs on
 * a copy of the Java fixture with a fake client, writes its store, and `codegraph domain` lowers that store. An honest
 * client's answers reach the `.domain`; a fabricating client's references (an id never written, a field the type does
 * not hold, a line of no shown source) are dropped on receipt by explain's checks, and the lowered text still holds
 * closure: no element or reference names what the model does not hold. The properties are the package's own
 * (`@codegraph/domain/properties`), not a copy.
 */

const FIXTURE = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const SRC = fileURLToPath(new URL("../../../fixtures/java/src", import.meta.url));
const NEVER = "java:com.acme.order/Phantom";

/** The corpus TYPE ids a prompt wrote, in the parentheses where IN-10 writes one (a type id holds no parenthesis). */
const shownTypes = (request: LlmRequest): string[] => [...new Set([...request.user.matchAll(/\((java:[\w.$]+\/[\w.$]+)\)/gu)].map((m) => m[1] as string))];

type Blocks = (level: string, id: string, request: LlmRequest, rules: boolean) => unknown;

/** Honest: every reference is an id the prompt wrote, or null; no line, no field it was not shown. */
const honest: Blocks = (level, id, request, rules) => {
  const name = id.slice(id.lastIndexOf("/") + 1);
  const types = shownTypes(request).filter((type) => type !== id);
  if (level === "operation") {
    return {
      name, description: "Does it.", safe: true, idempotent: null, handles: null,
      emits: types.slice(0, 1).map((event) => ({ event, name: "Happened", kind: "internal", at: null })),
      preconditions: [{ name: "allowed", predicate: "it is allowed", violationReason: "not allowed", at: null }],
      usesSpi: [], ...(rules ? { rules: [] } : {}), words: [], confidence: 0.8,
    };
  }
  if (level === "type") {
    return {
      name, description: "A type.", concept: types.length > 0 ? "aggregate" : "entity", eventKind: null, interfaceRole: null, syncPattern: null,
      identity: null, contains: types, repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words: [], confidence: 0.8,
    };
  }
  return { name, description: "A module.", serviceKind: null, boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.8 };
};

/** Fabricating: an id never written, a field the type does not hold, a line of no shown source, everywhere one fits. */
const fabricating: Blocks = (level, id, _request, rules) => {
  const name = id.slice(id.lastIndexOf("/") + 1);
  if (level === "operation") {
    return {
      name, description: "Does it.", safe: false, idempotent: null, handles: { command: NEVER, name: "Invent" },
      emits: [{ event: NEVER, name: "Overdrawn", kind: "error", at: 9999 }],
      preconditions: [{ name: "invented", predicate: "never shown", violationReason: "invented", at: 9999 }],
      usesSpi: [{ port: NEVER, name: "Invented", capability: "invented" }], ...(rules ? { rules: [] } : {}), words: [], confidence: 0.8,
    };
  }
  if (level === "type") {
    return {
      name, description: "A type.", concept: "aggregate", eventKind: null, interfaceRole: null, syncPattern: null,
      identity: "noSuchField", contains: [NEVER], repositoryFor: NEVER, about: NEVER, sourcedFrom: null,
      invariants: [{ name: "invented", predicate: "never shown", enforcement: "rejection", over: ["noSuchField"], enforcedBy: [NEVER] }],
      stateMachine: { field: "noSuchField", states: ["A", "B"], transitions: [{ from: "A", to: "B", operation: NEVER }] },
      words: [], confidence: 0.8,
    };
  }
  return { name, description: "A module.", serviceKind: "domainService", boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.8 };
};

/** A schema-valid answer from the request alone: the level from the schema's name, a cycle's members from the prompt. */
const answerWith =
  (blocks: Blocks) =>
  (request: LlmRequest): unknown => {
    const level = request.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
    const rules = JSON.stringify(request.schema.jsonSchema).includes('"rules"');
    const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
    const unit = /^# Unit: \w+ (\S+)/mu.exec(request.user)?.[1] ?? "";
    return cycle === undefined ? blocks(level, unit, request, rules) : { members: cycle.split(", ").map((id) => ({ id, block: blocks(level, id, request, rules) })) };
  };

interface Run {
  readonly dir: string;
  readonly model: string;
  readonly records: InsightRecord[];
  readonly calls: number;
}

async function explainWith(blocks: Blocks): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "codegraph-domain-pipeline-"));
  const model = join(dir, "model.jsonl");
  copyFileSync(FIXTURE, model);
  const client = fakeLlmClient({ respond: answerWith(blocks) });
  const seam: ExplainSeam = { ...realSeam(), env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, clientFor: () => client, confirm: undefined };
  const invocation = parseInvocation(["explain", model, "--src", SRC, "--yes"]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not an explain invocation");
  const io = captureIo();
  const code = await explainCommand(invocation.options, io, seam);
  if (code !== EXIT.OK) throw new Error(`explain exited ${code}: ${io.stderr()}`);
  const store = sqliteInsightsStore(loadSqlite().open(join(dir, "model.insights.db")), { readOnly: true });
  try {
    return { dir, model, records: store.records(), calls: client.calls.length };
  } finally {
    store.close();
  }
}

function domain(model: string): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(["domain", model], io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

const graph: CodeGraph = buildGraph(loadModels(readModelFileSync(FIXTURE), { sources: ["java"] }).union);
const readingsCount = (stderr: string): number => Number(/— (\d+) readings? of prompt 3\./u.exec(stderr)?.[1] ?? Number.NaN);
const lost = (records: readonly InsightRecord[], key: "checks.dropped" | "checks.nulled"): number =>
  records.reduce((total, record) => total + Number(record.metadata?.[key] ?? 0), 0);

/** The lowering of the store's records, as the command projects them: what the properties read. */
function lowered(records: readonly InsightRecord[]) {
  const entries = Object.fromEntries(records.filter((r) => r.prompt === "3").map((r) => [r.id, { level: r.level, origin: r.origin, ...r.block }]));
  return lower(graph, parseReadings({ kind: READINGS_KIND, readings: entries }));
}

describe("explain → store → domain, an honest client", () => {
  let run: Run;
  beforeAll(async () => {
    run = await explainWith(honest);
  });
  afterAll(() => rmSync(run.dir, { recursive: true, force: true }));

  it("explain wrote prompt-3 records, and domain reads every one of them", () => {
    const prompt3 = run.records.filter((record) => record.prompt === "3").length;
    expect(run.calls).toBeGreaterThan(0);
    expect(prompt3).toBe(run.records.length);
    const { code, stderr } = domain(run.model);
    expect(code).toBe(EXIT.OK);
    expect(readingsCount(stderr)).toBe(prompt3);
    expect(lost(run.records, "checks.dropped") + lost(run.records, "checks.nulled")).toBe(0);
  });

  it("the text passes lexical and closure, the model realization and agreement", () => {
    const { stdout } = domain(run.model);
    expect(lexicalViolations(stdout)).toEqual([]);
    expect(closureViolations(stdout)).toEqual([]);
    const model = lowered(run.records);
    expect(realizationViolations(model)).toEqual([]);
    expect(agreementViolations(model, lowerDataOp(graph), graph)).toEqual([]);
    expect(stdout).toContain("aggregate ");
  });
});

describe("explain → store → domain, a fabricating client", () => {
  let run: Run;
  beforeAll(async () => {
    run = await explainWith(fabricating);
  });
  afterAll(() => rmSync(run.dir, { recursive: true, force: true }));

  it("explain's checks drop the fabricated references on receipt, and count them", () => {
    expect(lost(run.records, "checks.dropped") + lost(run.records, "checks.nulled")).toBeGreaterThan(0);
    expect(JSON.stringify(run.records.map((record) => record.block))).not.toContain(NEVER);
    expect(JSON.stringify(run.records.map((record) => record.block))).not.toContain("noSuchField");
    expect(JSON.stringify(run.records.map((record) => record.block))).not.toContain("9999");
  });

  it("the lowered text still holds closure: nothing it names is something the model does not hold", () => {
    const { code, stdout, stderr } = domain(run.model);
    expect(code).toBe(EXIT.OK);
    expect(readingsCount(stderr)).toBe(run.records.length);
    // Nothing of the fabricated id, field or line reaches the text.
    expect(stdout).not.toContain("Phantom");
    expect(stdout).not.toContain("noSuchField");
    expect(stdout).not.toContain("9999");
    // A NAME the answer proposed beside a reference the checks nulled is kept, as §31.3 keeps a name alone: an error
    // event the answer named, declared in the text (so closure holds), claimed, with no throw site behind it.
    expect(stdout).toContain("    error event Overdrawn {\n");
    // …and flagged: no type declares it, and the check nulled its line, so no line of the code evidences it.
    expect(stdout).toMatch(
      /error event Overdrawn \{\n\s+\/\/ source: \S+ claimed\n\s+\/\/ FINDING: implied-event: implied by the answer of \S+: no type declares this event, and no line of the code evidences it \(the answer gave none, or the check nulled it\)\n/u,
    );
    expect(lexicalViolations(stdout)).toEqual([]);
    expect(closureViolations(stdout)).toEqual([]);
    const model = lowered(run.records);
    expect(realizationViolations(model)).toEqual([]);
    expect(agreementViolations(model, lowerDataOp(graph), graph)).toEqual([]);
  });
});
