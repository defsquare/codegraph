import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import {
  COMPLETION_TOKENS_PER_BLOCK,
  COMPLETION_TOKENS_PER_GLOSSARY_ENTRY,
  COMPLETION_TOKENS_PER_RULE,
  RULES_PER_UNMEASURED_OPERATION,
  COMPLETION_TOKENS_PER_WORD,
  decodeInsights,
  encodeInsightsToString,
  estimateTokens,
  insightsStorePathFor,
  responseJsonSchema,
  RULES_ANSWER_BLOCKS,
  cycleResponseSchema,
  strictJsonSchema,
  sqliteInsightsStore,
  type InsightRecord,
  type InsightsStore,
  INSIGHTS_DB_VERSION,
} from "@codegraph/insights";
import { CLAUDE_CODE_DEFAULT_MODEL, CLAUDE_CODE_SCAFFOLD_TOKENS, LlmError, OPENROUTER_ENVELOPE_TOKENS, PROVIDERS, fakeLlmClient, type LlmClient, type LlmRequest, type Provider } from "@codegraph/llm";
import { EXIT, UsageError } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { run } from "../src/main.js";
import { explainCommand, realSeam, sidecarPathFor, type ExplainSeam } from "../src/commands/explain.js";
import { DEFAULT_CLAUDE_CODE_MODEL, DEFAULT_EXPLAIN_MODEL, DEFAULT_MAX_TOKENS_PER_UNIT, EXPLAIN_PROVIDERS, parseInvocation } from "../src/args.js";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const SRC = fileURLToPath(new URL("../../../fixtures/java/src", import.meta.url));
const KEY = "sk-or-v1-test";

/** The fixture's source tree, loaded once into memory so the seam never touches disk during a run. */
function sourceFiles(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out.set(resolve(path), readFileSync(path, "utf8"));
    }
  };
  walk(SRC);
  return out;
}
const SOURCES = sourceFiles();

/** The words a prompt lists for one member, by identifier: the lines under its "Words to define". */
function wordsAsked(user: string, id: string): Map<string, string[]> {
  // The member's own heading: its id also appears in other members' sections.
  const start = user.split("\n").findIndex((line) => line.startsWith("### ") && line.includes(`(${id})`));
  const section = start < 0 ? "" : user.split("\n").slice(start).join("\n").split(/\n#{2,3} /u)[0] ?? "";
  const asked = new Map<string, string[]>();
  const head = section.indexOf("Words to define");
  if (head < 0) return asked;
  for (const line of section.slice(head).split("\n").slice(1)) {
    const match = /^- `(.+)`: (.+)$/u.exec(line);
    if (match === null) break;
    for (const word of (match[2] ?? "").split(", ")) asked.set(word, [...(asked.get(word) ?? []), match[1] ?? ""]);
  }
  return asked;
}

/** The words a module prompt asks it to reconcile, in order. */
function glossaryAsked(user: string): string[] {
  const head = user.indexOf("Words its types define");
  if (head < 0) return [];
  return user.slice(head).split("\n").slice(1).flatMap((line) => {
    const match = /^- (\S+)$/u.exec(line);
    return match === null ? [] : [match[1] ?? ""];
  });
}

/** Answers a valid block from the request alone, like the insights run tests: every listed word defined, once. */
function answer(request: LlmRequest): unknown {
  const unitId = /^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? "";
  const level = request.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
  const block = (id: string): unknown => {
    const short = id.slice(id.lastIndexOf("/") + 1);
    const words = [...wordsAsked(request.user, id)].map(([word, identifiers]) => ({ word, in: identifiers, concern: "domain", sense: `${word} in ${short}`, meaning: `What ${word} means in ${short}.`, confidence: 0.7 }));
    if (level === "operation") {
      return { name: short, description: `Explains ${short}.`, safe: false, idempotent: null, handles: null, emits: [], preconditions: [], usesSpi: [], ...(JSON.stringify(request.schema.jsonSchema).includes('"rules"') ? { rules: [] } : {}), words, confidence: 0.6 };
    }
    if (level === "type") {
      return { name: short, description: `Type ${short}.`, concept: "entity", eventKind: null, interfaceRole: null, syncPattern: null, identity: null, contains: [], repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words, confidence: 0.6 };
    }
    const glossary = glossaryAsked(request.user).map((word) => ({ word, concern: "domain", sense: `${word} in ${short}`, meaning: `What ${word} means in ${short}.`, polysemous: false, senses: [] }));
    return { name: short, description: `Module ${short}.`, serviceKind: null, boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words, glossary, confidence: 0.5 };
  };
  const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
  return cycle === undefined ? block(unitId) : { members: cycle.split(", ").map((id) => ({ id, block: block(id) })) };
}

/** The stores of a test "machine": real SQLite, in memory, surviving `close()` so a second run finds them. */
type Stores = Map<string, InsightsStore>;
let clock = 0;

/** `confirm` answers every question; `null` is a session with no terminal to ask on. */
function seamWith(
  env: Record<string, string | undefined>,
  files = new Map<string, string>(),
  confirm: boolean | null = true,
  stores: Stores = new Map(),
  wrap: (store: InsightsStore) => InsightsStore = (store) => store,
) {
  const client = fakeLlmClient({ respond: answer, usage: () => ({ promptTokens: 100, completionTokens: 20, cost: 0.0001 }) });
  const disk = new Map<string, string>([...SOURCES, ...files]);
  const mtimes = new Map<string, number>();
  const providers: Provider[] = [];
  const questions: string[] = [];
  const alive = new Set<number>();
  const seam: ExplainSeam = {
    env,
    fs: {
      exists: (path) => disk.has(resolve(path)),
      readFile: (path) => disk.get(resolve(path)),
      stat: (path) => {
        const text = disk.get(resolve(path));
        return text === undefined ? undefined : { size: text.length, mtimeMs: mtimes.get(resolve(path)) ?? 0 };
      },
      writeLinesAtomic: (path, lines) => {
        disk.set(resolve(path), [...lines].map((line) => `${line}\n`).join(""));
        mtimes.set(resolve(path), (clock += 1));
      },
      remove: (path) => void disk.delete(resolve(path)),
    },
    stores: {
      check: () => undefined,
      exists: (path) => stores.has(resolve(path)),
      open: (path) => {
        let store = stores.get(resolve(path));
        if (store === undefined) {
          store = sqliteInsightsStore(loadSqlite().open(":memory:"));
          stores.set(resolve(path), store);
        }
        return wrap({ ...store, close: () => undefined });
      },
    },
    pid: 1000,
    isAlive: (pid) => alive.has(pid),
    clientFor: (resolution) => {
      providers.push(resolution.provider);
      return client;
    },
    now: () => new Date("2026-09-02T10:00:00.000Z"),
    confirm:
      confirm === null
        ? undefined
        : (question) => {
            questions.push(question);
            return Promise.resolve(confirm);
          },
  };
  /** An edit made outside codegraph: new bytes, a new mtime. */
  const edit = (path: string, text: string): void => {
    disk.set(resolve(path), text);
    mtimes.set(resolve(path), (clock += 1));
  };
  return { seam, client, disk, providers, questions, stores, alive, edit };
}

const CF_ENV = { CLOUDFLARE_API_TOKEN: "cf-token", CLOUDFLARE_ACCOUNT_ID: "acc-1" };

function options(argv: readonly string[]) {
  const invocation = parseInvocation(["explain", FIXTURE, "--src", SRC, ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not an explain invocation");
  return invocation.options;
}

const OUT = resolve("/virtual/model.insights.jsonl");
const DB = insightsStorePathFor(OUT);

describe("explain --dry-run", () => {
  it("prints the plan on stdout, needs no key, and is byte-identical across runs", async () => {
    const a = captureIo();
    const b = captureIo();
    const codeA = await explainCommand(options(["--dry-run"]), a, seamWith({}).seam);
    const codeB = await explainCommand(options(["--dry-run"]), b, seamWith({}).seam);
    expect(codeA).toBe(EXIT.OK);
    expect(a.stdout()).toBe(b.stdout());
    expect(a.stdout()).toContain("explain plan:");
    expect(a.stdout()).toMatch(/template\s+L0 operation java:com\.acme\.order\//u);
    expect(a.stdout()).toMatch(/llm\s+L\d+ type\s+java:com\.acme\.order\/Order/u);
    expect(a.stdout()).toMatch(/llm\s+L\d+ module\s+java:com\.acme\.order\b/u);
    expect(a.files().size).toBe(0);
    expect(codeB).toBe(EXIT.OK);
  });

  it("migrates a store an older build wrote, as a reader's refusal says it does, and calls nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "explain-v1-"));
    try {
      const path = join(dir, "model.insights.db");
      const v1 = loadSqlite().open(path);
      v1.exec(readFileSync(fileURLToPath(new URL("../../insights/test/fixtures/store-v1.sql", import.meta.url)), "utf8"));
      v1.close();
      const seam: ExplainSeam = { ...realSeam(), env: {}, clientFor: () => { throw new Error("a dry run asks for no client"); } };
      expect(await explainCommand(options(["--out", join(dir, "model.insights.jsonl"), "--dry-run"]), captureIo(), seam)).toBe(EXIT.OK);
      const after = loadSqlite().open(path);
      expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: INSIGHTS_DB_VERSION });
      expect(after.prepare("SELECT count(*) AS n FROM insight").get()).toEqual({ n: 6 });
      after.close();
      expect(readdirSync(dir)).toEqual(["model.insights.db"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--json prints one machine-readable plan whose operations precede their type", async () => {
    const io = captureIo();
    await explainCommand(options(["--dry-run", "--json"]), io, seamWith({}).seam);
    const plan = JSON.parse(io.stdout()) as { kind: string; steps: { id: string; level: string; layer: number }[]; estimates: { calls: number } };
    expect(plan.kind).toBe("codegraph.explainPlan/1");
    expect(plan.estimates.calls).toBeGreaterThan(0);
    const order = plan.steps.find((s) => s.id === "java:com.acme.order/Order")!;
    for (const step of plan.steps.filter((s) => s.level === "operation" && s.id.startsWith("java:com.acme.order/Order."))) {
      expect(step.layer).toBeLessThan(order.layer);
    }
  });

  it("goes through run() as the one asynchronous command", async () => {
    const io = captureIo();
    const outcome = run(["explain", FIXTURE, "--src", SRC, "--dry-run", "--json"], io);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toBe(EXIT.OK);
    expect(io.stdout()).toContain("codegraph.explainPlan/1");
  });
});

describe("explain asks for the words of the names (PLAN.md §20.3)", () => {
  const explained = async (argv: readonly string[] = []) => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY });
    expect(await explainCommand(options(["--out", OUT, ...argv]), captureIo(), machine.seam)).toBe(EXIT.OK);
    return { records: decodeInsights(machine.disk.get(OUT)!).records, calls: machine.client.calls };
  };

  it("lists each identifier's words as the vocabulary splits them, and never their class", async () => {
    const { calls } = await explained();
    const order = calls.find((c) => c.user.startsWith("# Unit: type java:com.acme.order/Order\n"))?.user ?? "";
    expect(order).toContain("Words to define in `words` (each once, with every identifier it appears in):\n- `Order`: order\n- `MAX_LINES`: max, lines\n");
    expect(order.slice(order.indexOf("Words to define"))).not.toMatch(/\b(domain|technical|keyword|short)\b/u);
    const service = calls.find((c) => c.user.startsWith("# Unit: type java:com.acme.order/OrderService\n"))?.user ?? "";
    expect(service).toContain("- `OrderService`: order, service\n");
  });

  it("every record the model wrote defines its words; a module reconciles its types', heaviest first", async () => {
    const { records } = await explained();
    for (const record of records) {
      if (record.origin === "template") expect(record.block).not.toHaveProperty("words");
      else expect(record.block.words, record.id).toBeDefined();
    }
    const service = records.find((r) => r.id === "java:com.acme.order/OrderService");
    expect(service?.block.words?.map((w) => [w.word, w.in])).toEqual([["order", ["OrderService"]], ["service", ["OrderService"]], ["ledger", ["ledger"]]]);
    const module = records.find((r) => r.id === "java:com.acme.order");
    const glossary = module?.level === "module" ? (module.block.glossary ?? []) : [];
    expect(glossary[0]?.word).toBe("order");
    expect(glossary.length).toBeGreaterThan(10);
  });

  it("--terms N cuts a module's glossary to its N heaviest words", async () => {
    const { records, calls } = await explained(["--terms", "2"]);
    const module = records.find((r) => r.id === "java:com.acme.order");
    expect(module?.level === "module" ? module.block.glossary?.map((g) => g.word) : undefined).toEqual(["order", "basket"]);
    for (const call of calls.filter((c) => c.schema.name.startsWith("codegraph_module"))) expect(glossaryAsked(call.user).length).toBeLessThanOrEqual(2);
  });

  it("--terms is part of what a module was explained from: the same N reuses it, another redoes modules alone", async () => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT, "--terms", "2"]), captureIo(), machine.seam);
    const first = machine.client.calls.length;
    await explainCommand(options(["--out", OUT, "--terms", "2"]), captureIo(), machine.seam);
    expect(machine.client.calls.length).toBe(first);
    await explainCommand(options(["--out", OUT, "--terms", "3"]), captureIo(), machine.seam);
    const redone = machine.client.calls.slice(first).map((c) => c.schema.name);
    expect(redone.length).toBeGreaterThan(0);
    expect(new Set(redone)).toEqual(new Set(["codegraph_module"]));
  });

  it("--terms must be a whole number >= 1", () => {
    expect(() => options(["--terms", "0"])).toThrow(/invalid value '0' for --terms/u);
    expect(options([]).terms).toBe(60);
  });
});

describe("explain runs the walk against the model client", () => {
  it("writes header, sorted records and eof; templated accessors carry no model; the journal is gone", async () => {
    const { seam, client, disk } = seamWith({ OPENROUTER_API_KEY: KEY });
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT]), io, seam);
    expect(code).toBe(EXIT.OK);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toContain("wrote ");
    const text = disk.get(OUT);
    expect(text).toBeDefined();
    const file = decodeInsights(text!);
    expect(file.header.kind).toBe("codegraph.insights/2");
    expect(file.header.metamodel).toBe("specy.domain/3");
    expect(file.truncated).toBe(false);
    expect(file.eof?.generatedAt).toBe("2026-09-02T10:00:00.000Z");
    expect(file.eof?.counts.failed).toBe(0);
    expect(file.records.length).toBe(file.eof?.counts.records);
    const templated = file.records.filter((r) => r.origin === "template");
    expect(templated.length).toBeGreaterThan(0);
    for (const r of templated) expect(r.model).toBeUndefined();
    const explained = file.records.filter((r) => r.origin === "llm");
    // One call per unit, but a cycle call yields one record per member.
    expect(explained.length).toBeGreaterThanOrEqual(client.calls.length - countRepairs(client.calls));
    expect(countRepairs(client.calls)).toBe(0);
    for (const r of explained) expect(r.key?.lang).toBe("java");
    expect(disk.has(`${OUT}.journal`)).toBe(false);
    // Records sort operations → types → modules, by id.
    const levels = file.records.map((r) => r.level);
    expect(levels.indexOf("type")).toBeGreaterThan(levels.lastIndexOf("operation"));
    expect(levels.indexOf("module")).toBeGreaterThan(levels.lastIndexOf("type"));
  });

  it("a second run over the same side-car makes zero calls and leaves the body unchanged", async () => {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), first.seam);
    const before = first.disk.get(OUT)!;
    const second = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, before]]));
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT]), io, second.seam);
    expect(code).toBe(EXIT.OK);
    expect(second.client.calls).toHaveLength(0);
    const body = (text: string) => text.split("\n").slice(0, -2).join("\n");
    expect(body(second.disk.get(OUT)!)).toBe(body(before));
  });

  it("resumes from a journal left by a run of an older build — merged once, then gone for good", async () => {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), first.seam);
    const records = decodeInsights(first.disk.get(OUT)!).records;
    // Pretend the run died after the operations: only their records are in the journal.
    const journal = records.filter((r: InsightRecord) => r.level === "operation").map((r) => `${JSON.stringify(r)}\n`).join("");
    const resumed = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[`${OUT}.journal`, journal]]));
    const io = captureIo();
    await explainCommand(options(["--out", OUT]), io, resumed.seam);
    expect(io.stderr()).toContain("resuming from");
    const levels = resumed.client.calls.map((c) => c.schema.name);
    expect(levels.every((n) => n !== "codegraph_operation" && n !== "codegraph_operation_cycle")).toBe(true);
    expect(levels.length).toBeGreaterThan(0);
    expect(resumed.disk.has(`${OUT}.journal`)).toBe(false);
  });

  it("--max-calls caps the calls and the rest is reported as skipped", async () => {
    const { seam, client } = seamWith({ OPENROUTER_API_KEY: KEY });
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT, "--max-calls", "3"]), io, seam);
    expect(code).toBe(EXIT.OK);
    expect(client.calls.length).toBeLessThanOrEqual(3);
    expect(io.stderr()).toMatch(/\d+ skipped/u);
  });
});

describe("explain records what failed, and --retry-failed redoes exactly that", () => {
  const MODULE = "java:com.acme.order";
  const CREDITS = "This request requires more credits, or fewer max_tokens. You requested up to 131072 tokens, but can only afford 50350.";

  /** The healthy fake, except that the unit named `unitId` (every unit, when undefined) is refused. */
  // A refusal about ONE unit (it does not fit), as opposed to CREDITS, which is about the account.
  const TOO_LONG = "This endpoint's maximum context length is 163840 tokens. However, you requested about 698701 tokens.";

  function refusing(seam: ExplainSeam, client: LlmClient, unitId: string | undefined, status = 400, message = TOO_LONG): ExplainSeam {
    const broke: LlmClient = {
      name: client.name,
      complete: (request) =>
        unitId === undefined || request.user.startsWith(`# Unit: module ${unitId}\n`)
          ? client.complete(request).then(() => Promise.reject(new LlmError(message, status, false)))
          : client.complete(request),
    };
    return { ...seam, clientFor: () => broke };
  }

  async function failedRun() {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT]), io, refusing(first.seam, first.client, MODULE));
    return { code, io, text: first.disk.get(OUT)!, calls: first.client.calls.length };
  }

  it("writes one failure record per failed unit — entity, reason, status — and says how to retry", async () => {
    const { code, io, text } = await failedRun();
    expect(code).toBe(EXIT.FINDINGS);
    const file = decodeInsights(text);
    expect(file.truncated).toBe(false);
    expect(file.eof?.counts.failed).toBe(1);
    expect(file.records.map((r) => r.id)).not.toContain(MODULE);
    expect(file.failures).toEqual([
      {
        t: "f",
        id: MODULE,
        key: { lang: "java", module: "com.acme.order", symbol: "" },
        level: "module",
        members: [MODULE],
        model: DEFAULT_EXPLAIN_MODEL,
        reason: { kind: "provider", message: TOO_LONG, status: 400, retryable: false },
        attempts: 1,
        calls: 0,
      },
    ]);
    expect(io.stderr()).toContain(`failed: ${MODULE}: ${TOO_LONG}`);
    expect(io.stderr()).toContain("--retry-failed");
  });

  it("--retry-failed calls the failed unit and its direct dependents only, and clears the failure", async () => {
    const { text } = await failedRun();
    const retry = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, text]]));
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT, "--retry-failed"]), io, retry.seam);
    expect(code).toBe(EXIT.OK);
    expect(io.stderr()).toContain("retrying 1 failed unit");
    const units = retry.client.calls.map((c) => /^# Unit: (\w+) (\S+)/u.exec(c.user)?.slice(1, 3).join(" "));
    expect(units).toContain(`module ${MODULE}`);
    expect(units.every((u) => u?.startsWith("module "))).toBe(true);
    const file = decodeInsights(retry.disk.get(OUT)!);
    expect(file.failures).toEqual([]);
    expect(file.eof?.counts.failed).toBe(0);
    expect(file.records.map((r) => r.id)).toContain(MODULE);
    // Everything else was carried over untouched.
    const before = new Map(decodeInsights(text).records.map((r) => [r.id, JSON.stringify(r)]));
    const called = new Set(units.map((u) => u?.split(" ")[1]));
    for (const r of file.records) if (!called.has(r.id)) expect(JSON.stringify(r)).toBe(before.get(r.id));
  });

  it("a retry that fails again keeps the record and counts the attempt", async () => {
    const { text } = await failedRun();
    const retry = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, text]]));
    const code = await explainCommand(options(["--out", OUT, "--retry-failed"]), captureIo(), refusing(retry.seam, retry.client, MODULE));
    expect(code).toBe(EXIT.FINDINGS);
    expect(decodeInsights(retry.disk.get(OUT)!).failures.map((f) => [f.id, f.attempts])).toEqual([[MODULE, 2]]);
  });

  it("a 402 on the first call aborts the run: one call, one failure, and the way to resume", async () => {
    const { seam, client, disk } = seamWith({ OPENROUTER_API_KEY: KEY });
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT, "--concurrency", "1"]), io, refusing(seam, client, undefined, 402, CREDITS));
    expect(code).toBe(EXIT.FINDINGS);
    expect(client.calls).toHaveLength(1);
    const file = decodeInsights(disk.get(OUT)!);
    expect(file.failures).toHaveLength(1);
    expect(file.failures[0]?.reason.status).toBe(402);
    expect(file.records.every((r) => r.origin === "template")).toBe(true);
    expect(io.stderr()).toMatch(/aborted: .* answered 402/u);
    expect(io.stderr()).toMatch(/67 units were not attempted/u);
    expect(io.stderr()).toContain("--max-tokens");
    expect(io.stderr()).not.toContain("with --retry-failed");
    // A 500 on every call is each unit's own problem: the run goes through all of them.
    const flaky = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT, "--concurrency", "1"]), captureIo(), refusing(flaky.seam, flaky.client, undefined, 500, "upstream error"));
    expect(flaky.client.calls.length).toBe(68);
  });

  it("--max-tokens caps every call; without it every call is capped at the default per unit it answers", async () => {
    const capped = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT, "--max-tokens", "4096"]), captureIo(), capped.seam);
    expect(capped.client.calls.length).toBeGreaterThan(0);
    expect(capped.client.calls.every((c) => c.maxTokens === 4096)).toBe(true);
    const defaulted = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), defaulted.seam);
    // The scaling for a cycle is explain-cap.test.ts's; here, no call goes uncapped.
    expect(defaulted.client.calls.every((c) => c.maxTokens !== undefined && c.maxTokens % DEFAULT_MAX_TOKENS_PER_UNIT === 0)).toBe(true);
    expect(() => options(["--max-tokens", "0"])).toThrow(/--max-tokens/u);
  });

  it("--retry-failed with nothing to retry makes no call; without a side-car, or with --scope, it is a usage error", async () => {
    const clean = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), clean.seam);
    const again = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, clean.disk.get(OUT)!]]));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--retry-failed"]), io, again.seam)).toBe(EXIT.OK);
    expect(again.client.calls).toHaveLength(0);
    expect(io.stderr()).toContain("nothing to retry");
    await expect(explainCommand(options(["--out", OUT, "--retry-failed"]), captureIo(), seamWith({ OPENROUTER_API_KEY: KEY }).seam)).rejects.toThrow(/no side-car/u);
    expect(() => options(["--retry-failed", "--scope", MODULE])).toThrow(/--retry-failed/u);
  });
});

describe("explain works against the insights store; the side-car is its export (M16a)", () => {
  const ENV = { OPENROUTER_API_KEY: KEY };
  const body = (text: string) => text.split("\n").slice(0, -2).join("\n");

  it("a run fills the store beside the side-car, and the side-car IS the store's export", async () => {
    const { seam, disk, stores } = seamWith(ENV);
    expect(await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), seam)).toBe(EXIT.OK);
    const store = stores.get(DB)!;
    expect(store).toBeDefined();
    expect(`${[...store.export()].join("\n")}\n`).toBe(disk.get(OUT));
    expect(store.openRuns()).toEqual([]);
    expect(store.exported()).toEqual({ path: OUT, size: disk.get(OUT)!.length, mtimeMs: expect.any(Number) as number });
    expect([...disk.keys()].filter((path) => path.endsWith(".journal"))).toEqual([]);
  });

  it("a second run reads the STORE: zero calls even with the side-car deleted, which is then written again", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    const before = first.disk.get(OUT)!;
    const second = seamWith(ENV, new Map(), true, first.stores);
    expect(await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), second.seam)).toBe(EXIT.OK);
    expect(second.client.calls).toHaveLength(0);
    expect(body(second.disk.get(OUT)!)).toBe(body(before));
  });

  it("first contact: a side-car with no store beside it is imported, said so, and costs no call", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    const sidecar = first.disk.get(OUT)!;
    const fresh = seamWith(ENV, new Map([[OUT, sidecar]]));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--yes"]), io, fresh.seam)).toBe(EXIT.OK);
    expect(io.stderr()).toMatch(/imported \d+ records? from .*model\.insights\.jsonl into .*model\.insights\.db/u);
    expect(fresh.client.calls).toHaveLength(0);
    expect(fresh.stores.get(DB)!.records()).toHaveLength(decodeInsights(sidecar).records.length);
    expect(body(fresh.disk.get(OUT)!)).toBe(body(sidecar));
  });

  it("--dry-run and --estimate read a side-car without creating a store", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    for (const flag of ["--dry-run", "--estimate"]) {
      const fresh = seamWith({}, new Map([[OUT, first.disk.get(OUT)!]]));
      const io = captureIo();
      expect(await explainCommand(options(["--out", OUT, flag, "--json"]), io, fresh.seam)).toBe(EXIT.OK);
      expect((JSON.parse(io.stdout()) as { byStatus?: { llm: number }; estimates?: { byStatus: { llm: number } } })).toMatchObject(
        flag === "--estimate" ? { byStatus: { llm: 0 } } : { estimates: { byStatus: { llm: 0 } } },
      );
      expect(fresh.stores.size).toBe(0);
    }
  });

  it("a run killed mid-layer keeps what it bought AND what it lost: the next run says so, reuses both, and re-asks nothing it has", async () => {
    const MODULE = "java:com.acme.order";
    const stores: Stores = new Map();
    // The provider refuses one unit (a failure row), then the process dies on the 12th committed unit.
    let commits = 0;
    const dying = seamWith(ENV, new Map(), true, stores, (store) => ({
      ...store,
      putUnit: (run, unit, records) => {
        if ((commits += 1) === 12) throw new Error("SIGKILL");
        store.putUnit(run, unit, records);
      },
    }));
    const refuse = (request: LlmRequest): unknown => {
      if (request.user.startsWith("# Unit: operation java:com.acme.order/Order.total()")) throw new LlmError("rate limited", 429, true);
      return answer(request);
    };
    dying.seam.clientFor = () => fakeLlmClient({ respond: refuse });
    await expect(explainCommand(options(["--out", OUT, "--yes", "--concurrency", "1"]), captureIo(), dying.seam)).rejects.toThrow("SIGKILL");

    const store = stores.get(DB)!;
    expect(store.records()).toHaveLength(11);
    expect(store.openRuns()).toHaveLength(1);
    expect(dying.disk.has(OUT)).toBe(false);
    const lost = store.failures().map((f) => f.id);

    const next = seamWith(ENV, new Map(), true, stores);
    const io = captureIo();
    await explainCommand(options(["--out", OUT, "--yes"]), io, next.seam);
    expect(io.stderr()).toMatch(/interrupted.*11 records/u);
    expect(store.openRuns()).toEqual([]);
    const asked = next.client.calls.map((c) => /^# Unit: \w+ (\S+)/u.exec(c.user)?.[1]);
    const kept = new Set(store.records().filter((r) => r.origin === "llm").map((r) => r.id));
    expect(asked.length).toBeGreaterThan(0);
    // What the dead run failed on is asked again; nothing it committed is.
    for (const id of lost) expect(asked).toContain(id);
    expect(decodeInsights(next.disk.get(OUT)!).truncated).toBe(false);
    expect(kept.has(MODULE)).toBe(true);
  });

  it("refuses to write beside a LIVE run, and says whose", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    const store = first.stores.get(DB)!;
    store.beginRun({ header: store.header()!, startedAt: "2026-09-19T08:00:00.000Z", pid: 4242 });
    const second = seamWith(ENV, new Map(), true, first.stores);
    second.alive.add(4242);
    await expect(explainCommand(options(["--out", OUT, "--yes", "--force"]), captureIo(), second.seam)).rejects.toThrow(/pid 4242/u);
    expect(second.client.calls).toHaveLength(0);
  });

  it("a side-car edited outside is noticed, never obeyed: the store wins until --import", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    const original = first.disk.get(OUT)!;
    const file = decodeInsights(original);
    const fewer = encodeInsightsToString(file.header, file.records.slice(1), { ...file.eof!, counts: { ...file.eof!.counts, records: file.records.length - 1 } });

    const second = seamWith(ENV, new Map([[OUT, original]]), true, first.stores);
    second.edit(OUT, fewer);
    const io = captureIo();
    await explainCommand(options(["--out", OUT, "--yes"]), io, second.seam);
    expect(io.stderr()).toMatch(/changed outside codegraph.*--import/su);
    expect(second.client.calls).toHaveLength(0);
    expect(body(second.disk.get(OUT)!)).toBe(body(original));
  });

  it("--import replaces the store with a side-car — asked first when there is something to lose; --export writes it back", async () => {
    const first = seamWith(ENV);
    await explainCommand(options(["--out", OUT, "--yes"]), captureIo(), first.seam);
    const file = decodeInsights(first.disk.get(OUT)!);
    const fewer = encodeInsightsToString(file.header, file.records.slice(1), { ...file.eof!, counts: { ...file.eof!.counts, records: file.records.length - 1 } });
    const EDITED = resolve("/virtual/edited.jsonl");

    const declined = seamWith({}, new Map([[EDITED, fewer]]), false, first.stores);
    const no = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--import", EDITED]), no, declined.seam)).toBe(EXIT.OK);
    expect(declined.questions[0]).toMatch(/replace/iu);
    expect(first.stores.get(DB)!.records()).toHaveLength(file.records.length);

    const scripted = seamWith({}, new Map([[EDITED, fewer]]), null, first.stores);
    await expect(explainCommand(options(["--out", OUT, "--import", EDITED]), captureIo(), scripted.seam)).rejects.toThrow(/no terminal to confirm on/u);

    const accepted = seamWith({}, new Map([[EDITED, fewer]]), null, first.stores);
    expect(await explainCommand(options(["--out", OUT, "--import", EDITED, "--yes"]), captureIo(), accepted.seam)).toBe(EXIT.OK);
    expect(first.stores.get(DB)!.records()).toHaveLength(file.records.length - 1);

    const exporting = seamWith({}, new Map(), null, first.stores);
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--export"]), io, exporting.seam)).toBe(EXIT.OK);
    expect(exporting.disk.get(OUT)).toBe(fewer);
    expect(io.stderr()).toMatch(/wrote \d+ records/u);
    expect(exporting.client.calls).toHaveLength(0);
  });

  it("--export with no store, and --import of a file that is no side-car, are usage errors", async () => {
    const empty = seamWith({});
    await expect(explainCommand(options(["--out", OUT, "--export"]), captureIo(), empty.seam)).rejects.toThrow(/no insights store/u);
    const junk = seamWith({}, new Map([[resolve("/virtual/junk.jsonl"), "{}\n"]]));
    await expect(explainCommand(options(["--out", OUT, "--import", "/virtual/junk.jsonl"]), captureIo(), junk.seam)).rejects.toThrow(/not a codegraph\.insights\/2 side-car/u);
    expect(junk.stores.size).toBe(0);
  });

  it("on a real disk: one .db and one .jsonl beside each other, nothing else, and a second run that trusts its own export", async () => {
    const dir = mkdtempSync(join(tmpdir(), "explain-store-"));
    try {
      const out = join(dir, "model.insights.jsonl");
      const runOnDisk = async () => {
        const client = fakeLlmClient({ respond: answer });
        const io = captureIo();
        const code = await explainCommand(options(["--out", out, "--yes"]), io, { ...realSeam(), env: ENV, clientFor: () => client });
        return { code, calls: client.calls.length, stderr: io.stderr() };
      };
      const first = await runOnDisk();
      expect(first.code).toBe(EXIT.OK);
      expect(first.calls).toBeGreaterThan(0);
      expect(readdirSync(dir).sort()).toEqual(["model.insights.db", "model.insights.jsonl"]);
      const second = await runOnDisk();
      expect(second.calls).toBe(0);
      expect(second.stderr).not.toContain("changed outside");
      expect(readdirSync(dir).sort()).toEqual(["model.insights.db", "model.insights.jsonl"]);
      // The file on disk is the store's export, byte for byte.
      const store = sqliteInsightsStore(loadSqlite().open(join(dir, "model.insights.db")));
      expect(`${[...store.export()].join("\n")}\n`).toBe(readFileSync(out, "utf8"));
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a runtime with no SQLite is told before anything is priced or asked", async () => {
    const { seam, client, questions } = seamWith(ENV);
    seam.stores.check = () => {
      throw new Error("SQLite is unavailable in this runtime");
    };
    await expect(explainCommand(options(["--out", OUT]), captureIo(), seam)).rejects.toThrow(/needs SQLite/u);
    expect(client.calls).toHaveLength(0);
    expect(questions).toEqual([]);
  });
});

describe("explain asks an operation its rules (PLAN.md §30)", () => {
  const systemsOf = (calls: readonly LlmRequest[], schema: string): Set<string> => new Set(calls.filter((call) => call.schema.name === schema).map((call) => call.system));
  const asksRules = (call: LlmRequest): boolean => "rules" in ((call.schema.jsonSchema as { properties?: object }).properties ?? {});

  it("by default: a Rules section and a required `rules` in every operation prompt, numbered source, and in no other level", async () => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY });
    expect(await explainCommand(options(["--out", OUT]), captureIo(), machine.seam)).toBe(EXIT.OK);
    const operations = machine.client.calls.filter((call) => call.schema.name === "codegraph_operation");
    expect(operations.length).toBeGreaterThan(0);
    for (const call of operations) {
      expect(call.system).toContain("\n## Rules\n");
      expect(asksRules(call)).toBe(true);
      expect(call.user).toMatch(/\n\s*\d+ \| /u);
    }
    for (const call of machine.client.calls.filter((call) => !call.schema.name.startsWith("codegraph_operation"))) {
      expect(call.system).not.toContain("## Rules");
      expect(asksRules(call)).toBe(false);
    }
    const file = decodeInsights(machine.disk.get(OUT)!);
    expect(file.header.walk).toBeUndefined();
    const asked = file.records.filter((record) => record.level === "operation" && record.origin === "llm");
    expect(asked.every((record) => Array.isArray((record.block as { rules?: unknown }).rules))).toBe(true);
    // Checked on receipt (§30.3): the record says its rules were, and how many it lost.
    expect(asked.every((record) => record.metadata?.["checks.field.rules"] === "anchor" && record.metadata["checks.field.rules.lost"] === "0")).toBe(true);
    // A templated member was not asked: no key, never an empty list.
    const templated = file.records.filter((record) => record.origin === "template");
    expect(templated.length).toBeGreaterThan(0);
    expect(templated.every((record) => !("rules" in record.block) && record.metadata === undefined)).toBe(true);
  });

  it("--no-rules asks the question as it was, and the header says so", async () => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY });
    expect(await explainCommand(options(["--out", OUT, "--no-rules"]), captureIo(), machine.seam)).toBe(EXIT.OK);
    for (const call of machine.client.calls) {
      expect(call.system).not.toContain("## Rules");
      expect(asksRules(call)).toBe(false);
    }
    const file = decodeInsights(machine.disk.get(OUT)!);
    expect(file.header.walk).toMatchObject({ name: "explain", version: "3" });
    expect(file.records.every((record) => !("rules" in record.block))).toBe(true);
    // The two questions differ in the operation's system message alone.
    const byDefault = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), byDefault.seam);
    expect(systemsOf(byDefault.client.calls, "codegraph_type")).toEqual(systemsOf(machine.client.calls, "codegraph_type"));
    expect(systemsOf(byDefault.client.calls, "codegraph_operation")).not.toEqual(systemsOf(machine.client.calls, "codegraph_operation"));
  });

  it("a store explained with --no-rules, run again by default, asks its asked operations again and nothing above them", async () => {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT, "--no-rules"]), captureIo(), first.seam);
    const operations = first.client.calls.filter((call) => call.schema.name.startsWith("codegraph_operation")).length;
    const second = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, first.disk.get(OUT)!]]));
    expect(await explainCommand(options(["--out", OUT]), captureIo(), second.seam)).toBe(EXIT.OK);
    expect(second.client.calls.map((call) => call.schema.name).filter((name) => !name.startsWith("codegraph_operation"))).toEqual([]);
    expect(second.client.calls).toHaveLength(operations);
    // And back: the rules stay in the store, nothing is asked.
    const third = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, second.disk.get(OUT)!]]));
    expect(await explainCommand(options(["--out", OUT]), captureIo(), third.seam)).toBe(EXIT.OK);
    expect(third.client.calls).toHaveLength(0);
  });
  it("--estimate prices the expected rules and says where the figure was fitted; --no-rules prints the estimate of before", async () => {
    const estimate = async (args: string[]) => {
      const io = captureIo();
      expect(await explainCommand(options(["--out", OUT, "--estimate", ...args]), io, seamWith({ OPENROUTER_API_KEY: KEY }).seam)).toBe(EXIT.OK);
      return io.stdout();
    };
    const ruled = JSON.parse(await estimate(["--json"]));
    const plain = JSON.parse(await estimate(["--json", "--no-rules"]));
    expect(ruled.rules.operations).toBeGreaterThan(0);
    expect(ruled.rules.expected).toBeGreaterThan(0);
    // The Java fixture went through the metrics pass: every asked operation is measured.
    expect(ruled.rules.measured).toBe(ruled.rules.operations);
    expect(ruled.rules.reasked).toBe(0);
    expect(ruled.rules.completionTokens).toBe(ruled.rules.expected * COMPLETION_TOKENS_PER_RULE);
    expect(ruled.completionTokens - plain.completionTokens).toBe(ruled.rules.completionTokens);
    expect(ruled.assumptions.completionTokens).toContain(`${COMPLETION_TOKENS_PER_RULE} per rule`);
    // M30e: the figure is no longer an assumption, and the sentence says what it rests on.
    expect(ruled.assumptions.completionTokens).toContain("fitted on two live runs of prompt 3");
    expect(ruled.assumptions.completionTokens).not.toContain("prompt 2");
    expect(ruled.assumptions.completionTokens).not.toContain("no live run");
    expect("rules" in plain).toBe(false);
    expect(plain.assumptions.completionTokens).not.toContain("per rule");
    const text = await estimate([]);
    expect(text).toContain(`  rules: asked of ${ruled.rules.operations} operations, ~${ruled.rules.expected} expected (${ruled.rules.measured} measured, 0 assumed), ~${ruled.rules.completionTokens} completion tokens (in the totals); 0 of them hold a record and are asked again`);
    expect(text).toContain(`${COMPLETION_TOKENS_PER_RULE} per rule`);
    const before = await estimate(["--no-rules"]);
    expect(before).not.toContain("rules:");
    expect(before).not.toContain("per rule");
  });

  it("the plan tells a store explained before how many operations it will be asked again, in text and in JSON", async () => {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT, "--no-rules"]), captureIo(), first.seam);
    const operations = first.client.calls.filter((call) => call.schema.name.startsWith("codegraph_operation")).length;
    const planned = async (args: string[]) => {
      const io = captureIo();
      expect(await explainCommand(options(["--out", OUT, "--dry-run", ...args]), io, seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, first.disk.get(OUT)!]])).seam)).toBe(EXIT.OK);
      return io.stdout();
    };
    const plan = JSON.parse(await planned(["--json"]));
    expect(plan.estimates.rules).toMatchObject({ operations, reasked: operations });
    expect(plan.estimates.calls).toBe(operations);
    expect(await planned([])).toContain(`; ${operations} of them hold a record and are asked again`);
    // The store as it was asked: nothing to send, and not a word of rules.
    const same = JSON.parse(await planned(["--json", "--no-rules"]));
    expect(same.estimates.calls).toBe(0);
    expect("rules" in same.estimates).toBe(false);
  });

  it("M30d: what a run stored is what `insights --rules` reads — the rule kept with its marks, the rule on an unshown line gone", async () => {
    const ENSURE = "java:com.acme.order/StockGuard.ensure(int)";
    // A model that reads `ensure` right once, invents a call, and cites a line the prompt never showed.
    const respond = (request: LlmRequest): unknown => {
      const block = answer(request) as { rules?: unknown[] };
      if (!request.user.startsWith(`# Unit: operation ${ENSURE}`)) return block;
      const source = /Source \((\S+):(\d+)-\d+\)/u.exec(request.user);
      if (source === null) throw new Error("the prompt shows no source");
      const file = source[1] ?? "";
      const line = request.user.split("\n").map((text) => /^\s*(\d+) \| .*quantity < 0/u.exec(text)?.[1]).find((found) => found !== undefined);
      const rule = (name: string, at: number, effects: unknown[]) => ({ name, kind: "guard", when: "the quantity is negative", inputs: [{ name: "quantity", role: "parameter" }], effects, otherwise: [], token: "quantity", at: { file, line: at } });
      return {
        ...block,
        rules: [
          rule("A negative quantity is refused", Number(line), [{ kind: "raise", target: "EmptyBasketException", value: '"negative quantity"' }, { kind: "call", target: "phantom", value: null }]),
          rule("A rule of nowhere", 9999, [{ kind: "return", target: "result", value: "0" }]),
        ],
      };
    };
    const machine = seamWith({ OPENROUTER_API_KEY: KEY });
    const seam: ExplainSeam = { ...machine.seam, clientFor: () => fakeLlmClient({ respond, usage: () => ({ promptTokens: 100, completionTokens: 20 }) }) };
    expect(await explainCommand(options(["--out", OUT]), captureIo(), seam)).toBe(EXIT.OK);

    // The side-car the run exported, in a store on disk: what `insights` opens.
    const dir = mkdtempSync(join(tmpdir(), "explain-rules-"));
    try {
      const model = join(dir, "model.jsonl");
      const store = sqliteInsightsStore(loadSqlite().open(join(dir, "model.insights.db")));
      store.importFile(decodeInsights(machine.disk.get(OUT)!));
      store.close();
      const insights = async (...argv: string[]) => {
        const io = captureIo();
        expect(await run(["insights", model, ...argv], io)).toBe(EXIT.OK);
        return { out: io.stdout(), err: io.stderr() };
      };
      const asked = decodeInsights(machine.disk.get(OUT)!).records.filter((record) => record.level === "operation" && record.origin === "llm").length;
      const { out, err } = await insights("--rules");
      const file = "com/acme/order/StockGuard.java";
      expect(out).toBe(
        `${ENSURE}\t${file}:12\tguard\tA negative quantity is refused\tthe quantity is negative\traise EmptyBasketException "negative quantity" [matched]; call phantom [unmatched]\t\n`,
      );
      expect(err).toContain(`1 rule in 1 operation (1 guard); ${asked} operations were asked, ${asked - 1} hold none.`);
      expect(err).not.toContain("explained without");
      expect(await insights("--rules", "--unmatched")).toMatchObject({ out });
      const doc = JSON.parse((await insights("--rules", "--json")).out);
      expect(doc).toMatchObject({
        kind: "codegraph.insightsRules/1",
        counts: { operations: 1, rules: 1, byKind: { guard: 1, branch: 0, loop: 0 }, effects: { matched: 1, unmatched: 1, unchecked: 0 } },
        asked,
        holding: 1,
        withoutRules: 0,
      });
      expect(doc.operations).toHaveLength(1);
      expect(doc.operations[0]).toMatchObject({ id: ENSURE, file });
      // The summary counts them, and says of the dropped rule nothing: the record's metadata does.
      expect((await insights()).out).toContain(`  rules: 1 held by 1 of the ${asked} operations asked`);
      expect((await insights("--id", ENSURE, "--json")).out).toContain('"checks.field.rules.lost":"1"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("explain --estimate", () => {
  it("reports input and output token volume per level on stdout, needs no key, and is byte-identical across runs", async () => {
    const a = captureIo();
    const b = captureIo();
    expect(await explainCommand(options(["--estimate"]), a, seamWith({}).seam)).toBe(EXIT.OK);
    expect(await explainCommand(options(["--estimate"]), b, seamWith({}).seam)).toBe(EXIT.OK);
    expect(a.stdout()).toBe(b.stdout());
    const text = a.stdout();
    expect(text).toContain("explain estimate:");
    expect(text).toMatch(/units: 77 \(operation 57, type 17, module 3\) in \d+ layers/u);
    expect(text).toMatch(/calls: 68 \(template 9, reuse 0, skipped 0\)/u);
    expect(text).toMatch(/operation\s+48\s+[\d ]+\s+[\d ]+/u);
    expect(text).toMatch(/type\s+17\s+[\d ]+\s+[\d ]+/u);
    expect(text).toMatch(/module\s+3\s+[\d ]+\s+[\d ]+/u);
    expect(text).toMatch(/total\s+68\s+[\d ]+\s+[\d ]+/u);
    expect(text).toContain("cost: pass --price-in USD --price-out USD");
    expect(a.files().size).toBe(0);
  });

  it("prices the volume when both prices are given, in text and JSON", async () => {
    const io = captureIo();
    await explainCommand(options(["--estimate", "--price-in", "0.10", "--price-out", "0.60"]), io, seamWith({}).seam);
    expect(io.stdout()).toMatch(/cost at \$0\.1\/M in, \$0\.6\/M out: \$\d+\.\d{4}/u);
    const json = captureIo();
    await explainCommand(options(["--estimate", "--json", "--price-in", "0.10", "--price-out", "0.60"]), json, seamWith({}).seam);
    const report = JSON.parse(json.stdout()) as { kind: string; calls: number; promptTokens: number; completionTokens: number; cost: number; byLevel: Record<string, { completionTokens: number }> };
    expect(report.kind).toBe("codegraph.explainEstimate/1");
    expect(report.calls).toBe(68);
    // Output = one measured block figure per block asked for (a cycle call asks for several), plus one
    // per word and one per glossary entry its prompt asks, plus one per rule an operation is expected to
    // answer (its cyclomatic complexity less one, as its prompt prints it) — counted here on the prompts a run sends.
    const per = COMPLETION_TOKENS_PER_BLOCK;
    const ran = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), ran.seam);
    const expected = { operation: 0, type: 0, module: 0 };
    for (const call of ran.client.calls) {
      const level = call.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "") as keyof typeof expected;
      const unit = /^# Unit: \w+ (\S+)/u.exec(call.user)?.[1] ?? "";
      const members = /Return one entry per id: (.+)\./u.exec(call.user)?.[1]?.split(", ") ?? [unit];
      const words = members.reduce((n, id) => n + wordsAsked(call.user, id).size, 0);
      const measured = [...call.user.matchAll(/^metrics: .*\bcyclomatic=(\d+)/gmu)].map((match) => Math.max(0, Number(match[1]) - 1));
      const rules = level !== "operation" ? 0 : measured.reduce((n, count) => n + count, 0) + RULES_PER_UNMEASURED_OPERATION * (members.length - measured.length);
      expected[level] += per[level] * members.length + COMPLETION_TOKENS_PER_WORD * words + COMPLETION_TOKENS_PER_GLOSSARY_ENTRY * glossaryAsked(call.user).length + COMPLETION_TOKENS_PER_RULE * rules;
    }
    let sum = 0;
    for (const level of ["operation", "type", "module"] as const) {
      const tokens = report.byLevel[level]?.completionTokens ?? 0;
      expect(tokens, level).toBe(expected[level]);
      sum += tokens;
    }
    expect(report.completionTokens).toBe(sum);
    expect(report.promptTokens).toBeGreaterThan(report.completionTokens);
    expect(report.cost).toBeCloseTo((report.promptTokens * 0.1 + report.completionTokens * 0.6) / 1_000_000, 10);
  });

  it("goes through run() and rejects a malformed price at parse time", async () => {
    const io = captureIo();
    expect(await run(["explain", FIXTURE, "--src", SRC, "--estimate", "--json"], io)).toBe(EXIT.OK);
    expect(io.stdout()).toContain("codegraph.explainEstimate/1");
    expect(() => parseInvocation(["explain", FIXTURE, "--estimate", "--price-in", "cheap"])).toThrow(/--price-in must be a non-negative USD amount/u);
    expect(() => parseInvocation(["explain", FIXTURE, "--estimate", "--price-out=-1"])).toThrow(/--price-out must be/u);
  });
});

describe("explain confirms before spending", () => {
  it("prints the token estimate on stderr and asks once before the first call", async () => {
    const { seam, client, questions } = seamWith({ OPENROUTER_API_KEY: KEY });
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--price-in", "0.10", "--price-out", "0.60"]), io, seam)).toBe(EXIT.OK);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/^Run 68 model calls \(~[\d ]+ input \+ ~[\d ]+ output tokens, ~\$\d+\.\d{4}\)\? \[y\/N\] $/u);
    expect(io.stderr()).toMatch(/explain estimate:[\s\S]*total\s+68\s+[\d ]+\s+[\d ]+[\s\S]*wrote /u);
    expect(io.stdout()).toBe("");
    expect(client.calls.length).toBeGreaterThan(0);
  });

  it("a declined run makes no call and writes nothing", async () => {
    const { seam, client, disk } = seamWith({ OPENROUTER_API_KEY: KEY }, new Map(), false);
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT]), io, seam)).toBe(EXIT.OK);
    expect(client.calls).toHaveLength(0);
    expect(disk.has(OUT)).toBe(false);
    expect(disk.has(`${OUT}.journal`)).toBe(false);
    expect(io.stderr()).toContain("aborted: no call was made");
  });

  it("--yes runs without asking, and without a terminal", async () => {
    const { seam, client, questions } = seamWith({ OPENROUTER_API_KEY: KEY }, new Map(), null);
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "-y"]), io, seam)).toBe(EXIT.OK);
    expect(questions).toHaveLength(0);
    expect(client.calls.length).toBeGreaterThan(0);
    expect(io.stderr()).not.toContain("explain estimate:");
  });

  it("with no terminal and no --yes, refuses with a usage error before any call", async () => {
    const { seam, client, disk } = seamWith({ OPENROUTER_API_KEY: KEY }, new Map(), null);
    await expect(explainCommand(options(["--out", OUT]), captureIo(), seam)).rejects.toThrow(/this run needs 68 model calls .* no terminal to confirm on/u);
    expect(client.calls).toHaveLength(0);
    expect(disk.has(OUT)).toBe(false);
  });

  it("a run that plans no call does not ask", async () => {
    const first = seamWith({ OPENROUTER_API_KEY: KEY });
    await explainCommand(options(["--out", OUT]), captureIo(), first.seam);
    const second = seamWith({ OPENROUTER_API_KEY: KEY }, new Map([[OUT, first.disk.get(OUT)!]]), null);
    expect(await explainCommand(options(["--out", OUT]), captureIo(), second.seam)).toBe(EXIT.OK);
    expect(second.questions).toHaveLength(0);
  });
});

describe("explain picks its provider from the flag or the environment", () => {
  it("auto routes through Cloudflare AI Gateway when only its variables are set, and records it in the header", async () => {
    const { seam, providers, disk } = seamWith(CF_ENV);
    const io = captureIo();
    const code = await explainCommand(options(["--out", OUT]), io, seam);
    expect(code).toBe(EXIT.OK);
    expect(new Set(providers)).toEqual(new Set(["cloudflare"]));
    expect(io.stderr()).toContain("provider: fake (CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID set)");
    expect(decodeInsights(disk.get(OUT)!).header.provider).toBe("cloudflare");
  });

  it("auto keeps OpenRouter when both are configured; --provider cloudflare overrides", async () => {
    const both = { OPENROUTER_API_KEY: KEY, ...CF_ENV };
    const a = seamWith(both);
    await explainCommand(options(["--out", OUT]), captureIo(), a.seam);
    expect(new Set(a.providers)).toEqual(new Set(["openrouter"]));
    const b = seamWith(both);
    const io = captureIo();
    await explainCommand(options(["--out", OUT, "--provider", "cloudflare"]), io, b.seam);
    expect(new Set(b.providers)).toEqual(new Set(["cloudflare"]));
    expect(io.stderr()).toContain("--provider cloudflare");
  });

  it("--provider cloudflare without its variables is a usage error naming them", async () => {
    const io = captureIo();
    await expect(explainCommand(options(["--out", OUT, "--provider", "cloudflare"]), io, seamWith({ OPENROUTER_API_KEY: KEY }).seam)).rejects.toThrow(
      /CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not set/u,
    );
    expect(io.stdout()).toBe("");
  });

  it("rejects an unknown provider at parse time", () => {
    expect(() => parseInvocation(["explain", FIXTURE, "--provider", "azure"])).toThrow(/invalid value 'azure' for --provider/u);
    expect(options([]).provider).toBe("auto");
  });
});

describe("explain runs the installed Claude Code as a provider (PLAN.md §21, M20b)", () => {
  const HOME = "/home/test";
  const KNOWN = `${HOME}/.local/bin/claude`;
  const ON_PATH = "/usr/bin/claude";
  const NOTE = "note: --max-tokens does not apply to claude-code (the CLI has no output cap); ignored.";
  /** A binary planted on the fake disk: discovery only asks whether it exists. */
  const binary = (...paths: string[]) => new Map(paths.map((path) => [resolve(path), ""]));

  it("auto with no key and a binary in a known install location runs through claude-code, on sonnet, and records it", async () => {
    const machine = seamWith({ HOME }, binary(KNOWN));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT]), io, machine.seam)).toBe(EXIT.OK);
    expect(new Set(machine.providers)).toEqual(new Set(["claude-code"]));
    expect(io.stderr()).toContain(`provider: fake (found in a known install location: ${KNOWN})`);
    expect(machine.client.calls.length).toBeGreaterThan(0);
    expect(machine.client.calls.every((c) => c.model === "sonnet")).toBe(true);
    const file = decodeInsights(machine.disk.get(OUT)!);
    expect(file.header.provider).toBe("claude-code");
    expect(file.header.models).toEqual({ leaf: "sonnet", rollup: "sonnet" });
  });

  it("--dry-run and --estimate print the model the resolved provider would run, and need neither key nor binary", async () => {
    for (const flag of ["--dry-run", "--estimate"]) {
      const found = captureIo();
      expect(await explainCommand(options([flag]), found, seamWith({ HOME }, binary(KNOWN)).seam)).toBe(EXIT.OK);
      expect(found.stdout()).toContain("models: sonnet (operations), sonnet (types, modules)");
      // Asked for and not installed: still the plan, still its default — the error waits for a run that calls.
      const asked = captureIo();
      expect(await explainCommand(options([flag, "--provider", "claude-code"]), asked, seamWith({}).seam)).toBe(EXIT.OK);
      expect(asked.stdout()).toContain("models: sonnet (operations), sonnet (types, modules)");
      const keyed = captureIo();
      expect(await explainCommand(options([flag]), keyed, seamWith({ OPENROUTER_API_KEY: KEY, HOME }, binary(KNOWN)).seam)).toBe(EXIT.OK);
      expect(keyed.stdout()).toContain(`models: ${DEFAULT_EXPLAIN_MODEL} (operations), ${DEFAULT_EXPLAIN_MODEL} (types, modules)`);
      const pinned = captureIo();
      expect(await explainCommand(options([flag, "--provider", "claude-code", "--model", "claude-sonnet-5-5", "--rollup-model", "opus"]), pinned, seamWith({}).seam)).toBe(EXIT.OK);
      expect(pinned.stdout()).toContain("models: claude-sonnet-5-5 (operations), opus (types, modules)");
    }
    const json = captureIo();
    await explainCommand(options(["--dry-run", "--json"]), json, seamWith({ HOME }, binary(KNOWN)).seam);
    expect(JSON.parse(json.stdout())).toMatchObject({ models: { leaf: "sonnet", rollup: "sonnet" } });
  });

  it("auto with a key AND a binary keeps OpenRouter — a key is deliberate, an installed CLI is ambient — and says how to switch", async () => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY, HOME }, binary(KNOWN));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT]), io, machine.seam)).toBe(EXIT.OK);
    expect(new Set(machine.providers)).toEqual(new Set(["openrouter"]));
    expect(io.stderr()).toContain("provider: fake (OpenRouter and Claude Code are configured; using OpenRouter (pass --provider claude-code to run the local Claude Code))");
    expect(decodeInsights(machine.disk.get(OUT)!).header.provider).toBe("openrouter");
  });

  it("--provider claude-code with nothing found is a usage error that leads with what was searched, then how to point at the binary", async () => {
    const machine = seamWith({});
    const io = captureIo();
    const failure = await explainCommand(options(["--out", OUT, "--provider", "claude-code"]), io, machine.seam).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe("no claude on PATH or in a known install location, and this run needs 68 model calls");
    expect((failure as UsageError).hint).toContain("Install Claude Code (https://code.claude.com/docs/en/setup) and log in, or point at the binary with --claude-path FILE or CLAUDE_CODE_PATH.");
    expect((failure as UsageError).hint).toContain("Models: sonnet.");
    expect(io.stdout()).toBe("");
    expect(machine.providers).toEqual([]);
  });

  it("a named binary that does not exist is a usage error leading with that path — never 'not set', never a fall-through to the binary on PATH", async () => {
    const flagged = seamWith({ PATH: "/usr/bin" }, binary(ON_PATH));
    const byFlag = await explainCommand(options(["--out", OUT, "--claude-path", "/nowhere/claude"]), captureIo(), flagged.seam).then(() => undefined, (error: unknown) => error);
    expect(byFlag).toBeInstanceOf(UsageError);
    expect((byFlag as UsageError).message).toBe("--claude-path /nowhere/claude does not exist, and this run needs 68 model calls");
    expect(flagged.providers).toEqual([]);
    expect(flagged.client.calls).toHaveLength(0);
    const exported = seamWith({ PATH: "/usr/bin", CLAUDE_CODE_PATH: "/x/claude" }, binary(ON_PATH));
    const byEnv = await explainCommand(options(["--out", OUT, "--provider", "claude-code"]), captureIo(), exported.seam).then(() => undefined, (error: unknown) => error);
    expect((byEnv as UsageError).message).toBe("CLAUDE_CODE_PATH=/x/claude does not exist, and this run needs 68 model calls");
    expect(exported.providers).toEqual([]);
  });

  it("--claude-path with a key provider is refused at parse time: that provider would never run the binary", () => {
    for (const provider of ["openrouter", "cloudflare"]) {
      expect(() => options(["--provider", provider, "--claude-path", "/opt/tools/claude"])).toThrow(`--claude-path names a binary that --provider ${provider} would never run`);
    }
    expect(options(["--provider", "claude-code", "--claude-path", "/opt/tools/claude"]).claudePath).toBe("/opt/tools/claude");
    expect(options(["--provider", "auto", "--claude-path", "/opt/tools/claude"]).claudePath).toBe("/opt/tools/claude");
  });

  it("--claude-path FILE on the disk wins — over the binary on PATH and over a key — and the reason says so", async () => {
    const machine = seamWith({ OPENROUTER_API_KEY: KEY, PATH: "/usr/bin" }, binary(ON_PATH, "/opt/tools/claude"));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--claude-path", "/opt/tools/claude"]), io, machine.seam)).toBe(EXIT.OK);
    expect(new Set(machine.providers)).toEqual(new Set(["claude-code"]));
    expect(io.stderr()).toContain("provider: fake (--provider claude-code, --claude-path: /opt/tools/claude)");
    expect(decodeInsights(machine.disk.get(OUT)!).header.provider).toBe("claude-code");
  });

  it("--max-tokens does not apply to claude-code: said once on stderr, and nothing said on a key provider", async () => {
    const machine = seamWith({ HOME }, binary(KNOWN));
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--max-tokens", "100", "--provider", "claude-code"]), io, machine.seam)).toBe(EXIT.OK);
    expect(io.stderr().split(NOTE)).toHaveLength(2);
    const keyed = seamWith({ OPENROUTER_API_KEY: KEY });
    const quiet = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--max-tokens", "100"]), quiet, keyed.seam)).toBe(EXIT.OK);
    expect(quiet.stderr()).not.toContain("--max-tokens does not apply");
  });

  it("--estimate on claude-code counts the scaffolding and schema Claude Code adds to every prompt, and says so; OpenRouter its envelope", async () => {
    const estimate = async (args: string[], machine: ReturnType<typeof seamWith>) => {
      const io = captureIo();
      expect(await explainCommand(options(["--out", OUT, "--estimate", ...args]), io, machine.seam)).toBe(EXIT.OK);
      return io.stdout();
    };
    const keyed = JSON.parse(await estimate(["--json"], seamWith({ OPENROUTER_API_KEY: KEY })));
    const local = JSON.parse(await estimate(["--json", "--provider", "claude-code"], seamWith({ HOME }, binary(KNOWN))));
    expect(local.calls).toBe(keyed.calls);
    expect(local.completionTokens).toBe(keyed.completionTokens);
    const levels = ["operation", "type", "module"] as const;
    // Explain asks an operation its rules by default: that schema is sent, and it is the largest since prompt 3.
    const ruled = [RULES_ANSWER_BLOCKS.operation, cycleResponseSchema(RULES_ANSWER_BLOCKS.operation)].map((zod) => estimateTokens(JSON.stringify(strictJsonSchema(zod))));
    const schemas = [...ruled, ...levels.flatMap((level) => (["block", "scc"] as const).map((shape) => estimateTokens(JSON.stringify(responseJsonSchema(level, shape)))))];
    // Over the bare characters / 4: OpenRouter adds its envelope per call, Claude Code its scaffolding and the schema.
    const bare = keyed.promptTokens - keyed.calls * OPENROUTER_ENVELOPE_TOKENS;
    const added = local.promptTokens - bare;
    expect(added).toBeGreaterThan(keyed.calls * CLAUDE_CODE_SCAFFOLD_TOKENS);
    expect(added).toBeLessThanOrEqual(keyed.calls * (CLAUDE_CODE_SCAFFOLD_TOKENS + Math.max(...schemas)));
    expect(local.assumptions.promptTokens).toContain(`${CLAUDE_CODE_SCAFFOLD_TOKENS} per call + the response schema (claude-code)`);
    expect(keyed.assumptions.promptTokens).toBe(`characters of the rendered prompts / 4, + ${OPENROUTER_ENVELOPE_TOKENS} per call (openrouter)`);

    const said = `plus ${String(CLAUDE_CODE_SCAFFOLD_TOKENS).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")} per call and the response schema that claude-code adds to every prompt`;
    expect(await estimate(["--provider", "claude-code"], seamWith({ HOME }, binary(KNOWN)))).toContain(said);
    expect(await estimate([], seamWith({ OPENROUTER_API_KEY: KEY }))).toContain(`plus ${OPENROUTER_ENVELOPE_TOKENS} per call that openrouter adds to every prompt`);
  });

  it("a 402 from claude-code aborts the run without the --max-tokens hint, which is a key provider's", async () => {
    const machine = seamWith({ HOME }, binary(KNOWN));
    const broke: LlmClient = { name: "fake", complete: () => Promise.reject(new LlmError("billing: out of credit", 402, false)) };
    const io = captureIo();
    expect(await explainCommand(options(["--out", OUT, "--concurrency", "1"]), io, { ...machine.seam, clientFor: () => broke })).toBe(EXIT.FINDINGS);
    expect(io.stderr()).toMatch(/aborted: .* answered 402/u);
    expect(io.stderr()).not.toContain("--max-tokens");
  });

  it("the flags: --provider claude-code and --claude-path parse, azure is still refused, --model has no static default", () => {
    expect(EXPLAIN_PROVIDERS).toEqual(["auto", ...PROVIDERS]);
    // Restated in args.ts (which must not load @codegraph/llm, and with it the SDK, for every command) and pinned here.
    expect(DEFAULT_CLAUDE_CODE_MODEL).toBe(CLAUDE_CODE_DEFAULT_MODEL);
    const parsed = options(["--provider", "claude-code", "--claude-path", "/opt/tools/claude"]);
    expect(parsed.provider).toBe("claude-code");
    expect(parsed.claudePath).toBe("/opt/tools/claude");
    expect(options([]).model).toBeUndefined();
    expect(options([]).rollupModel).toBeUndefined();
    expect(options([]).claudePath).toBeUndefined();
    expect(() => parseInvocation(["explain", FIXTURE, "--provider", "azure"])).toThrow(/invalid value 'azure' for --provider/u);
  });
});

describe("explain usage errors exit 2 with nothing on stdout", () => {
  it("without an API key when calls are planned", async () => {
    // The real seam reads the process environment: a key in the developer's shell must not make it found,
    // and neither must the Claude Code installed on this machine — PATH, HOME and the variables point nowhere.
    for (const name of ["OPENROUTER_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_AI_GATEWAY_ID", "CLAUDE_CODE_PATH", "USERPROFILE", "APPDATA"]) vi.stubEnv(name, undefined);
    vi.stubEnv("PATH", "");
    vi.stubEnv("HOME", "/nonexistent/home");
    // The Homebrew locations are probed by absolute path: on a machine that has one, ask for OpenRouter by name.
    const homebrew = ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"].some((path) => existsSync(path));
    try {
      const io = captureIo();
      const code = await run(["explain", FIXTURE, "--src", SRC, "--out", OUT, ...(homebrew ? ["--provider", "openrouter"] : [])], io);
      expect(code).toBe(EXIT.USAGE);
      expect(io.stdout()).toBe("");
      expect(io.stderr()).toContain("OPENROUTER_API_KEY");
      expect(io.stderr()).toContain("CLOUDFLARE_API_TOKEN");
      expect(io.stderr()).toContain("--provider claude-code");
    } finally {
      vi.unstubAllEnvs();
    }
  }, 20_000);

  it("with --src and two models", () => {
    expect(() => parseInvocation(["explain", FIXTURE, FIXTURE, "--src", SRC])).toThrow(/--src applies to one model/u);
  });

  it("with a source root that does not hold the anchored files", async () => {
    const io = captureIo();
    const code = await explainCommand(options(["--dry-run"]), io, seamWith({}, new Map()).seam);
    expect(code).toBe(EXIT.OK); // the fixture sources are on the fake disk
    const wrong = captureIo();
    const invocation = parseInvocation(["explain", FIXTURE, "--src", "/nowhere", "--dry-run"]);
    if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("unreachable");
    await expect(explainCommand(invocation.options, wrong, seamWith({}).seam)).rejects.toThrow(/does not contain/u);
  });

  it("with a --scope id the model does not declare", async () => {
    const io = captureIo();
    await expect(explainCommand(options(["--dry-run", "--scope", "java:nope/Nothing"]), io, seamWith({}).seam)).rejects.toThrow(/--scope names an id/u);
  });
});

describe("sidecarPathFor", () => {
  it("replaces .jsonl and appends otherwise", () => {
    expect(sidecarPathFor("out/model.jsonl")).toBe("out/model.insights.jsonl");
    expect(sidecarPathFor("model.db")).toBe("model.db.insights.jsonl");
  });
});

describe("the CLI stays off the provider SDK", () => {
  it("imports @codegraph/llm, never the SDK", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (entry.endsWith(".ts")) files.push(path);
      }
    };
    walk(src);
    const offenders = files.filter((f) => readFileSync(f, "utf8").includes("@openrouter" + "/sdk")).map((f) => relative(src, f));
    expect(offenders).toEqual([]);
  });
});

function countRepairs(calls: readonly LlmRequest[]): number {
  return calls.filter((c) => c.user.includes("## Your previous answer was not valid")).length;
}
