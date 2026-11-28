import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { sqliteInsightsStore } from "@codegraph/insights";
import type { LlmRequest } from "@codegraph/llm";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT, UsageError } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { storePathForModel } from "../src/insights-paths.js";
import { runSync } from "../src/main.js";
import { FIXTURE, explainOptions, machine, schemaAnswer, unitOf, walkOptions, type Machine } from "./walk-machine.js";

/**
 * RULES OVER INSIGHTS through the CLI (PLAN §25.3, last bullet; M24g; `docs/boundaries.md` BD-11). A store is
 * built on the Java fixture by `explain` with the FAKE client, answering `repository` for `LedgerAdapter` and
 * `applicationService` for `OrderService`; the reports open it beside a copy of the model as a READER (M16c).
 * No provider is called.
 */

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const SPRING = JSON.parse(readFileSync(join(REPO, "plugin/references/stacks/spring.json"), "utf8")) as Record<string, unknown>;
const ADAPTER = "java:com.acme.order.adapter/LedgerAdapter";
const SERVICE = "java:com.acme.order/OrderService";
const LABELS: Readonly<Record<string, string>> = { [ADAPTER]: "repository", [SERVICE]: "applicationService" };

/** The fake's answer from the schema, with the concept a type of ours is given. */
function labelled(request: LlmRequest): unknown {
  const answer = schemaAnswer(request) as Record<string, unknown>;
  const relabel = (id: string, block: Record<string, unknown>): Record<string, unknown> =>
    "concept" in block && LABELS[id] !== undefined ? { ...block, concept: LABELS[id] } : block;
  if (Array.isArray(answer["members"])) {
    return { members: (answer["members"] as { id: string; block: Record<string, unknown> }[]).map((member) => ({ ...member, block: relabel(member.id, member.block) })) };
  }
  return relabel(unitOf(request), answer);
}

/** The spring stack table, as a boundaries file with concepts rules. */
function withConcepts(inbound: Record<string, string>, outbound: Record<string, string>): string {
  const { stack, lang, ...maps } = SPRING;
  return JSON.stringify({ kind: "codegraph.boundaries/1", name: stack, lang, inbound: { ...maps, concepts: inbound }, outbound: { concepts: outbound } });
}

let dir: string;
/** A model copy with the store beside it, and one with none. */
let model: string;
let lonely: string;
let store: string;
let conceptsFile: string;
let plainFile: string;
let builder: Machine;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "analyze-concepts-"));
  builder = machine({ respond: labelled });
  const io = captureIo();
  expect(await explainCommand(explainOptions(["--yes"]), io, builder.seam), io.stderr()).toBe(EXIT.OK);
  mkdirs(join(dir, "with"), join(dir, "without"));
  model = join(dir, "with", "model.jsonl");
  lonely = join(dir, "without", "model.jsonl");
  copyFileSync(FIXTURE, model);
  copyFileSync(FIXTURE, lonely);
  store = storePathForModel(model);
  copyFileSync(builder.storeFile(storePathForModel(FIXTURE)), store);
  conceptsFile = join(dir, "concepts.json");
  writeFileSync(conceptsFile, withConcepts({ applicationService: "inbound command" }, { repository: "database", infrastructureService: "http api" }));
  plainFile = join(REPO, "plugin/references/stacks/spring.json");
}, 60_000);
afterAll(() => {
  builder.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function mkdirs(...paths: string[]): void {
  for (const path of paths) mkdirSync(path, { recursive: true });
}

function analyze(...argv: string[]) {
  const io = captureIo();
  const code = runSync(["analyze", "--no-cache", ...argv], io);
  return { code, out: io.stdout(), err: io.stderr() };
}
const json = (...argv: string[]) => {
  const result = analyze(...argv, "--json");
  expect(result.code, result.err).toBe(EXIT.OK);
  return JSON.parse(result.out) as { rows: Record<string, unknown>[]; rules: Record<string, unknown>[]; insights?: Record<string, unknown> };
};

describe("an inbound and an outbound concepts rule, on a store the fake explain wrote", () => {
  it("the inbound rule classifies the service's operations in the concept layer; the outbound rule files the adapter with no edge", () => {
    const entries = json(model, "--report", "entrypoints", "--boundaries", conceptsFile);
    const concept = entries.rows.filter((row) => row["layer"] === "concept");
    expect(concept.length).toBeGreaterThan(0);
    for (const row of concept) {
      expect(String(row["entry"]).startsWith(`${SERVICE}.`), String(row["entry"])).toBe(true);
      expect(row).toMatchObject({ evidence: "applicationService", stimulus: "inbound command", rule: "inbound.concepts:applicationService" });
      // Uncalled, so its unclassified `no caller` row is there too: the concept row is added beside it.
      expect(entries.rows.some((other) => other["entry"] === row["entry"] && other["layer"] === "no caller" && other["stimulus"] === null)).toBe(true);
    }
    expect(entries.insights).toEqual({ store, evaluated: true, reason: null, labelled: expect.any(Number) as number });

    const outbound = json(model, "--report", "outbound", "--boundaries", conceptsFile);
    expect(outbound.rows).toEqual([
      expect.objectContaining({ system: "database", stub: null, member: null, effect: null, missing: "no edge", from: ADAPTER, edge: null, provenance: null, rule: "outbound.concepts:repository", effectRule: null }),
    ]);
    expect(outbound.rules).toEqual([
      { name: "outbound.concepts:repository", kind: "database", why: null, matched: 1, rows: 1, evaluated: true },
      { name: "outbound.concepts:infrastructureService", kind: "http api", why: null, matched: 0, rows: 0, evaluated: true },
    ]);
  });

  it("the text report names the store, the concept layer and the rows with no edge", () => {
    const { code, out } = analyze(model, "--report", "outbound", "--boundaries", conceptsFile);
    expect(code).toBe(EXIT.OK);
    expect(out).toContain(`insights: ${store} — `);
    expect(out).toMatch(/outbound: 0 edges cross to a stub a rule names, 1 type a concepts rule names — database 1/u);
    expect(out).toMatch(new RegExp(`database +- +- +- \\(no edge\\) +${ADAPTER.replace(/[.]/gu, "\\.")} +[^ ]*LedgerAdapter\\.java:\\d+ +outbound\\.concepts:repository`, "u"));
    expect(out).toContain("rules: 2 outbound, 1 found rows, 1 found nothing, 0 not evaluated");
    const entries = analyze(model, "--report", "entrypoints", "--boundaries", conceptsFile).out;
    expect(entries).toMatch(/entry points: \d+ rows — 0 annotation, 0 supertype, 0 by hand, 0 type name, \d+ no caller, [1-9]\d* concept; \d+ unclassified \(no rule names them\), \d+ of them classified by a concepts rule/u);
  });
});

/** `sub` is `full` with rows inserted: every row of `sub` present, unchanged, in the same relative order. */
function added(sub: readonly unknown[], full: readonly unknown[]): unknown[] | undefined {
  const extra: unknown[] = [];
  let i = 0;
  for (const row of full) {
    if (i < sub.length && JSON.stringify(sub[i]) === JSON.stringify(row)) i += 1;
    else extra.push(row);
  }
  return i === sub.length ? extra : undefined;
}

describe("with and without the store, the reports differ only by the rows a concepts rule adds", () => {
  it.each(["entrypoints", "outbound"] as const)("%s", (report) => {
    const withIt = json(model, "--report", report, "--boundaries", conceptsFile);
    const without = json(lonely, "--report", report, "--boundaries", conceptsFile);
    const extra = added(without.rows, withIt.rows);
    expect(extra).toBeDefined();
    expect(extra!.length).toBeGreaterThan(0);
    for (const row of extra as Record<string, unknown>[]) expect(String(row["rule"])).toMatch(/^(inbound|outbound)\.concepts:/u);
  });

  it("reach from the entries reaches at least as far with the store", () => {
    const ids = (path: string) => new Set(json(path, "--report", "reach", "--from", "entries", "--boundaries", conceptsFile).rows.map((row) => row["id"]));
    const withIt = ids(model);
    for (const id of ids(lonely)) expect(withIt.has(id), String(id)).toBe(true);
  });

  it("a file without concepts rules prints the same bytes beside a store, beside none, and beside a file that is no store", () => {
    const garbage = join(dir, "garbage");
    mkdirs(garbage);
    const garbageModel = join(garbage, "model.jsonl");
    copyFileSync(FIXTURE, garbageModel);
    writeFileSync(storePathForModel(garbageModel), "not a database");
    for (const report of [["entrypoints"], ["outbound"], ["reach", "--from", "entries"]]) {
      for (const format of [[], ["--json"]]) {
        const argv = ["--report", ...report, "--boundaries", plainFile, ...format];
        const reference = analyze(lonely, ...argv);
        for (const path of [model, garbageModel]) {
          const other = analyze(path, ...argv);
          expect(other.code).toBe(reference.code);
          expect(other.out.replaceAll(path, "MODEL")).toBe(reference.out.replaceAll(lonely, "MODEL"));
          expect(other.err).toBe(reference.err);
        }
      }
    }
  });
});

describe("without a store, the concepts rules are not evaluated, and the report says so", () => {
  it("the text says why and which, apart from the rules that found nothing", () => {
    const { code, out } = analyze(lonely, "--report", "outbound", "--boundaries", conceptsFile);
    expect(code).toBe(EXIT.OK);
    const where = storePathForModel(lonely);
    expect(out).toContain(`insights: not read — no insights store beside the model (${where}); the concepts rules are not evaluated`);
    expect(out).toContain("rules: 2 outbound, 0 found rows, 0 found nothing, 2 not evaluated");
    expect(out).toContain(`  not evaluated (no insights store beside the model (${where})): outbound.concepts:repository, outbound.concepts:infrastructureService`);
  });

  it("the JSON says it per rule and in the envelope", () => {
    const doc = json(lonely, "--report", "entrypoints", "--boundaries", conceptsFile);
    expect(doc.insights).toEqual({ store: storePathForModel(lonely), evaluated: false, reason: `no insights store beside the model (${storePathForModel(lonely)})`, labelled: null });
    expect(doc.rules.find((rule) => rule["name"] === "inbound.concepts:applicationService")).toMatchObject({ rows: 0, evaluated: false });
    expect(doc.rules.find((rule) => rule["name"] === "inbound.annotations:GetMapping")).not.toHaveProperty("evaluated");
  });
});

// ---------------------------------------------------------------------------
// M16c's read-only handle test, applied to this reader
// ---------------------------------------------------------------------------

describe("the store is opened as a reader (M16c)", () => {
  const scratch: string[] = [];
  afterEach(() => {
    for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
  });
  function copyBeside(): { model: string; store: string; dir: string } {
    const here = mkdtempSync(join(dir, "ro-"));
    scratch.push(here);
    const copy = join(here, "model.jsonl");
    copyFileSync(FIXTURE, copy);
    copyFileSync(store, storePathForModel(copy));
    return { model: copy, store: storePathForModel(copy), dir: here };
  }

  it("leaves the store's bytes and mtime unchanged, and no -wal or -shm beside it", () => {
    const here = copyBeside();
    const before = { bytes: readFileSync(here.store), mtime: statSync(here.store).mtimeMs, files: readdirSync(here.dir).sort() };
    for (const report of [["entrypoints"], ["outbound"], ["reach", "--from", "entries"]]) {
      expect(analyze(here.model, "--report", ...report, "--boundaries", conceptsFile).code).toBe(EXIT.OK);
      expect(analyze(here.model, "--report", ...report, "--boundaries", conceptsFile, "--json").code).toBe(EXIT.OK);
    }
    // The store was read, not skipped.
    expect(json(here.model, "--report", "outbound", "--boundaries", conceptsFile).insights).toMatchObject({ store: here.store, evaluated: true });
    expect(readFileSync(here.store).equals(before.bytes)).toBe(true);
    expect(statSync(here.store).mtimeMs).toBe(before.mtime);
    expect(readdirSync(here.dir).sort()).toEqual(before.files);
  });

  it("reads a store another handle is writing: a run open and a write transaction held", () => {
    const here = copyBeside();
    const db = loadSqlite().open(here.store);
    const writer = sqliteInsightsStore(db);
    const run = writer.beginRun({ header: writer.header()!, startedAt: "2026-11-28T10:00:00.000Z", pid: 1 });
    db.exec("BEGIN IMMEDIATE");
    db.exec("UPDATE run SET pid = 2 WHERE id = (SELECT max(id) FROM run)");
    try {
      const doc = json(here.model, "--report", "outbound", "--boundaries", conceptsFile);
      expect(doc.insights).toMatchObject({ evaluated: true });
      expect(doc.rows.map((row) => row["from"])).toEqual([ADAPTER]);
    } finally {
      db.exec("ROLLBACK");
    }
    // The writer was not disturbed: its run still ends.
    writer.finishRun(run, { eof: { t: "eof", counts: { records: writer.records().length, llm: 0, template: 0, reused: 0, failed: 0 }, usage: { promptTokens: 0, completionTokens: 0, cost: 0 }, generatedAt: "2026-11-28T10:00:01.000Z" }, failures: [] });
    writer.close();
  });

  it("an older store is refused with the reader's message, left untouched, and the concepts rules are not evaluated", () => {
    const here = mkdtempSync(join(dir, "older-"));
    scratch.push(here);
    const copy = join(here, "model.jsonl");
    copyFileSync(FIXTURE, copy);
    const older = storePathForModel(copy);
    const v1 = loadSqlite().open(older);
    v1.exec(readFileSync(join(REPO, "packages/insights/test/fixtures/store-v1.sql"), "utf8"));
    v1.close();
    const before = { bytes: readFileSync(older), mtime: statSync(older).mtimeMs };
    const { code, out } = analyze(copy, "--report", "outbound", "--boundaries", conceptsFile);
    expect(code).toBe(EXIT.OK);
    expect(out).toMatch(/insights: not read — .*at version 1 and this build reads 2.*; the concepts rules are not evaluated/u);
    expect(out).toContain("2 not evaluated");
    expect(readFileSync(older).equals(before.bytes)).toBe(true);
    expect(statSync(older).mtimeMs).toBe(before.mtime);
    // Named with --insights, the same store is the person's choice: refused as a usage error.
    expect(analyze(lonely, "--report", "outbound", "--boundaries", conceptsFile, "--insights", older).code).toBe(EXIT.USAGE);
  });
});

describe("--insights FILE and the labels", () => {
  it("names the store; a missing one is a usage error and creates nothing", () => {
    const doc = json(lonely, "--report", "outbound", "--boundaries", conceptsFile, "--insights", store);
    expect(doc.insights).toMatchObject({ store, evaluated: true });
    const missing = join(dir, "nowhere.insights.db");
    const result = analyze(lonely, "--report", "outbound", "--boundaries", conceptsFile, "--insights", missing);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.err).toContain("no insights store there");
    expect(readdirSync(dir)).not.toContain("nowhere.insights.db");
  });

  it("is refused without --boundaries, and noted as not read for a file with no concepts rule", () => {
    expect(analyze(lonely, "--report", "deps", "--insights", store).code).toBe(EXIT.USAGE);
    const result = analyze(lonely, "--report", "outbound", "--boundaries", plainFile, "--insights", store);
    expect(result.code).toBe(EXIT.OK);
    expect(result.err).toContain(`note: --insights ${store} is not read: the boundaries file holds no concepts rule.`);
  });

  it("a label the store's vocabulary cannot hold is refused before the model is read, naming the valid ones", () => {
    const file = join(dir, "spaced.json");
    writeFileSync(file, withConcepts({ "application service": "inbound command" }, {}));
    const result = analyze(join(dir, "no-such-model.jsonl"), "--report", "entrypoints", "--boundaries", file);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.err).toContain('inbound.concepts["application service"]: unknown concept "application service"; valid: boundedContext');
    expect(result.err).toContain("applicationService");
  });
});

// ---------------------------------------------------------------------------
// A walk's plan selects with rule:outbound.concepts:repository
// ---------------------------------------------------------------------------

describe("a walk selects by a concepts rule", () => {
  const BOUNDARIES = resolve("/virtual/concepts.json");
  let machines: Machine[] = [];
  afterEach(() => {
    for (const m of machines) m.cleanup();
    machines = [];
  });
  const plan = async (argv: readonly string[]) => {
    const m = machine({ files: new Map([[BOUNDARIES, withConcepts({}, { repository: "database" })]]) });
    machines.push(m);
    const io = captureIo();
    const code = await walkCommand(walkOptions(["--prompt", "Say what it does.", "--include", "rule:outbound.concepts:repository", "--boundaries", BOUNDARIES, ...argv, "--dry-run", "--json"]), io, m.seam);
    return { code, stdout: io.stdout(), stderr: io.stderr() };
  };

  it("asks the labelled type's units and nothing else", async () => {
    const { code, stdout, stderr } = await plan(["--insights", store]);
    expect(code, stderr).toBe(EXIT.OK);
    expect(stderr).toContain(`the concepts rules read`);
    const steps = (JSON.parse(stdout) as { steps: { id: string; status: string }[] }).steps;
    const asked = steps.filter((step) => step.status === "llm").map((step) => step.id);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).toContain(ADAPTER);
    for (const id of asked) expect(id.startsWith(ADAPTER), id).toBe(true);
  });

  it("without a store the walk is refused: a paid selection never reads an unevaluated rule", async () => {
    // The fixture's own directory holds no store, so the default is not there.
    try {
      await plan([]);
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      expect((error as UsageError).message).toContain('"rule:outbound.concepts:repository" reads explain\'s concept labels, and the concepts rules are not evaluated: no insights store beside the model');
      return;
    }
    throw new Error("expected a refusal");
  });
});
