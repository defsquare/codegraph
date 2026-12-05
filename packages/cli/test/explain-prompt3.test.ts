import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { INSIGHTS_DB_VERSION, INSIGHTS_KIND, INSIGHTS_KIND_1, PROMPT_VERSION, decodeInsights, sqliteInsightsStore } from "@codegraph/insights";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation } from "../src/args.js";
import { explainCommand, realSeam, type ExplainSeam } from "../src/commands/explain.js";
import { EXIT, UsageError } from "../src/exit.js";
import { captureIo } from "../src/io.js";

/**
 * A STORE OF BEFORE MEETS PROMPT 3 (PLAN.md §31.4, §31.13 "a store paid for is re-asked unseen"). The store is the
 * Java golden's side-car as prompt 2 wrote it (`--no-rules`), imported and stamped version 3, as the build before
 * this one left it. Opened by this build it is migrated to 4 with every record's bytes; its plan asks every unit a
 * model explained again, and says so — in the plan, in the estimate, and on stderr before the question — and nothing
 * is called before a yes. A run under prompt 3 then writes the side-car's kind 2.
 */

const FIXTURE = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const SRC = fileURLToPath(new URL("../../../fixtures/java/src", import.meta.url));
const BEFORE = readFileSync(fileURLToPath(new URL("../../insights/test/fixtures/prompt2.insights.jsonl", import.meta.url)), "utf8");

const options = (argv: readonly string[]) => {
  const invocation = parseInvocation(["explain", FIXTURE, "--src", SRC, ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not an explain invocation");
  return invocation.options;
};

/** A valid prompt-3 block from the request alone: the level from the schema's name, a cycle's members from the prompt. */
function answer(request: LlmRequest): unknown {
  const level = request.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
  const rules = JSON.stringify(request.schema.jsonSchema).includes('"rules"') ? { rules: [] } : {};
  const block = (id: string): unknown => {
    const name = id.slice(id.lastIndexOf("/") + 1);
    if (level === "operation") return { name, description: "Does it.", safe: true, idempotent: null, handles: null, emits: [], preconditions: [], usesSpi: [], ...rules, words: [], confidence: 0.5 };
    if (level === "type") {
      return { name, description: "A type.", concept: "entity", eventKind: null, interfaceRole: null, syncPattern: null, identity: null, contains: [], repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words: [], confidence: 0.5 };
    }
    return { name, description: "A module.", serviceKind: null, boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5 };
  };
  const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
  const unit = /^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? "";
  return cycle === undefined ? block(unit) : { members: cycle.split(", ").map((id) => ({ id, block: block(id) })) };
}

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The store of before, at version 3, and the paths a run reads and writes. */
function storeOfBefore() {
  dir = mkdtempSync(join(tmpdir(), "explain-prompt3-"));
  const db = join(dir, "model.insights.db");
  const store = sqliteInsightsStore(loadSqlite().open(db));
  store.importFile(decodeInsights(BEFORE));
  store.close();
  const stamp = loadSqlite().open(db);
  stamp.exec("PRAGMA user_version = 3");
  stamp.close();
  return { db, out: join(dir, "model.insights.jsonl") };
}

function exportOf(db: string): string {
  const store = sqliteInsightsStore(loadSqlite().open(db), { readOnly: true });
  try {
    return `${[...store.export()].join("\n")}\n`;
  } finally {
    store.close();
  }
}

function seamWith(confirm: ((question: string) => Promise<boolean>) | undefined, client = fakeLlmClient({ respond: answer })): ExplainSeam {
  return { ...realSeam(), env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, clientFor: () => client, confirm };
}

/** The records prompt 2 wrote: a model's, and the templates it did not ask. */
const before = decodeInsights(BEFORE);
const modelWritten = new Set(before.records.filter((r) => r.origin === "llm").map((r) => (r.scc ?? [r.id])[0]));

describe("a store of before, under prompt 3", () => {
  it("is migrated to 4 by the plan, every record's bytes kept, and asks every unit a model explained again", async () => {
    const { db, out } = storeOfBefore();
    const io = captureIo();
    expect(await explainCommand(options(["--out", out, "--no-rules", "--dry-run", "--json"]), io, seamWith(undefined))).toBe(EXIT.OK);
    const version = loadSqlite().open(db);
    expect(version.prepare("PRAGMA user_version").get()).toEqual({ user_version: INSIGHTS_DB_VERSION });
    version.close();
    expect(exportOf(db)).toBe(BEFORE);

    const plan = JSON.parse(io.stdout()) as { estimates: { reasked?: number; byStatus: Record<string, number> }; steps: { id: string; status: string; members: string[] }[] };
    const asked = plan.steps.filter((step) => step.status === "llm");
    expect(plan.estimates.byStatus["reuse"]).toBe(0);
    expect(new Set(asked.map((step) => step.members[0]))).toEqual(modelWritten);
    expect(plan.estimates.reasked).toBe(asked.length);
    expect(asked.length).toBeGreaterThan(0);
  });

  it("prints the count in the plan and the estimate, and before the question; no terminal and no --yes calls nothing", async () => {
    const { db, out } = storeOfBefore();
    const line = `reasked: ${modelWritten.size} of the ${modelWritten.size} units to ask hold a record this run replaces`;
    const plan = captureIo();
    await explainCommand(options(["--out", out, "--no-rules", "--dry-run"]), plan, seamWith(undefined));
    expect(plan.stdout()).toContain(line);
    const estimate = captureIo();
    await explainCommand(options(["--out", out, "--no-rules", "--estimate"]), estimate, seamWith(undefined));
    expect(estimate.stdout()).toContain(line);

    const client = fakeLlmClient({ respond: answer });
    await expect(explainCommand(options(["--out", out, "--no-rules"]), captureIo(), seamWith(undefined, client))).rejects.toThrow(UsageError);
    const asked: string[] = [];
    const io = captureIo();
    const refused = seamWith((_question) => {
      asked.push(io.stderr());
      return Promise.resolve(false);
    }, client);
    await explainCommand(options(["--out", out, "--no-rules"]), io, refused);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(line);
    expect(client.calls).toHaveLength(0);
    expect(exportOf(db)).toBe(BEFORE);
    expect(readdirSync(dir!)).not.toContain("model.insights.jsonl");
  });

  it("a run replaces the records with prompt 3's and writes the side-car's kind 2; the file of before was kind 1", async () => {
    const { out } = storeOfBefore();
    expect(before.header.kind).toBe(INSIGHTS_KIND_1);
    expect(await explainCommand(options(["--out", out, "--no-rules", "--yes"]), captureIo(), seamWith(undefined))).toBe(EXIT.OK);
    const after = decodeInsights(readFileSync(out, "utf8"));
    expect(after.header.kind).toBe(INSIGHTS_KIND);
    expect(after.header.promptVersion).toBe(PROMPT_VERSION);
    expect(after.records.every((record) => record.prompt === "3")).toBe(true);
    expect(after.records.map((record) => record.id)).toEqual(before.records.map((record) => record.id));
  });
});
