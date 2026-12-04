import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import {
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_METAMODEL,
  PROMPT_VERSION,
  WALK_DEFINITION_KIND,
  WALK_RECORDS_KIND,
  answerDigestOf,
  compileDefinition,
  decodeInsights,
  decodeRecords,
  encodeInsightsToString,
  encodeRecordsToString,
  insightsStorePathFor,
  parseWalkDefinition,
  sqliteInsightsStore,
  walkReader,
  walkRecords,
  walkStorePathFor,
  type InsightsHeader,
  type StoreHeader,
  type WalkRecordsHeader,
} from "@codegraph/insights";
import { explainCommand } from "../src/commands/explain.js";
import { walkCommand } from "../src/commands/walk.js";
import { parseInvocation, type ExplainOptions, type WalkOptions } from "../src/args.js";
import { EXIT, UsageError } from "../src/exit.js";
import { sidecarPathFor } from "../src/insights-paths.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { FIXTURE, KEY, explainOptions, machine, type Machine } from "./walk-machine.js";

/**
 * M31d (PLAN.md §31.6, docs/insights.md IN-15): a store says which entries a
 * boundaries file stood alone in the last run that wrote. A run that reads no
 * file on such a store is refused, its bytes untouched; `--no-boundaries`
 * folds them back on purpose; a file naming another set says so before the
 * estimate; a corpus whose entries are methods stamps nothing.
 */

const TS = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));
const TS_SRC = fileURLToPath(new URL("../../../fixtures/typescript/src", import.meta.url));
const SPRING = fileURLToPath(new URL("../../../plugin/references/stacks/spring.json", import.meta.url));
const NOTIFICATIONS = "ts:packages%2Forder%2Fsrc%2Fnotifications.ts";
const HANDLER = `${NOTIFICATIONS}/both#8:16`;
const MOUNTED = "ts:packages%2Forder%2Fsrc%2Froutes.ts/mount#21:28";
const APPLY_TAX = "ts:packages%2Fpricing%2Fsrc%2Findex.ts/applyTax";
const boundariesFile = (entries: readonly string[]): string =>
  JSON.stringify({ kind: "codegraph.boundaries/1", name: "toy", lang: "ts", inbound: { entries: Object.fromEntries(entries.map((id) => [id, "inbound request"])) } });
/** One standalone entry (the handler; applyTax is a module's function, a unit with or without the file). */
const ONE = resolve("/virtual/one.boundaries.json");
/** Two: the handler and the arrow `mount` registers. */
const TWO = resolve("/virtual/two.boundaries.json");

const SIDECAR = sidecarPathFor(TS);
const STORE = insightsStorePathFor(SIDECAR);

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
  const files = new Map([...TS_SOURCES, [ONE, boundariesFile([HANDLER, APPLY_TAX])], [TWO, boundariesFile([HANDLER, MOUNTED])], [resolve(SPRING), readFileSync(SPRING, "utf8")]]);
  const m = machine({ files, env: { OPENROUTER_API_KEY: KEY } });
  machines.push(m);
  return m;
}

function explainArgs(argv: readonly string[]): ExplainOptions {
  const invocation = parseInvocation(["explain", TS, "--src", TS_SRC, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not explain");
  return invocation.options as ExplainOptions;
}
function walkArgs(argv: readonly string[]): WalkOptions {
  const invocation = parseInvocation(["walk", TS, "--src", TS_SRC, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "walk") throw new Error("not a walk");
  return invocation.options as WalkOptions;
}
async function explain(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await explainCommand(explainArgs(argv), io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}
async function refused(run: Promise<unknown>): Promise<UsageError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return error as UsageError;
  }
  throw new Error("the run was not refused");
}

/** The header the store holds, read back as a reader would. */
function storedHeader(m: Machine, path: string, walk?: string): StoreHeader | undefined {
  const db = loadSqlite().open(m.storeFile(path));
  const store = walk === undefined ? sqliteInsightsStore(db, { readOnly: true }) : sqliteInsightsStore(db, { format: walkReader(walk), readOnly: true });
  try {
    return store.header();
  } finally {
    store.close();
  }
}

describe("a store built with a boundaries file records which entries stood alone", () => {
  it("writes the stamp on a run that writes, in the store and the side-car's header; a plan writes nothing", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", TWO, "--dry-run"])).code).toBe(EXIT.OK);
    expect(m.storeSha(STORE)).toBeUndefined();
    const run = await explain(m, ["--boundaries", TWO, "--yes"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    const entries = storedHeader(m, STORE)?.entries;
    expect(entries?.count).toBe(2);
    expect(entries?.digest).toMatch(/^[0-9a-f]{64}$/u);
    const first = JSON.parse(m.disk.get(resolve(SIDECAR))?.split("\n")[0] ?? "{}") as InsightsHeader;
    expect(first.entries).toEqual(entries);
    // Run again with the same file: nothing to say, nothing asked.
    const again = await explain(m, ["--boundaries", TWO, "--dry-run"]);
    expect(again.stdout).not.toMatch(/a different set|fold back|folds? .* back into/u);
  });

  it("refuses a run that reads no boundaries file, plan, estimate or run, and leaves the store's bytes and the side-car alone", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", TWO, "--yes"])).code).toBe(EXIT.OK);
    const sha = m.storeSha(STORE);
    const sidecar = m.disk.get(resolve(SIDECAR));
    const calls = m.calls.length;
    for (const argv of [["--dry-run"], ["--estimate"], ["--yes"], ["--yes", "--force"]]) {
      const error = await refused(explainCommand(explainArgs(argv), captureIo(), m.seam));
      expect(error.message).toMatch(/was built with 2 entries of a boundaries file standing alone as operation units, and this run reads no boundaries file/u);
      expect(error.hint).toContain("--boundaries FILE");
      expect(error.hint).toContain("--no-boundaries");
      expect(m.storeSha(STORE)).toBe(sha);
      expect(m.disk.get(resolve(SIDECAR))).toBe(sidecar);
    }
    expect(m.calls.length).toBe(calls);
  });

  it("refuses on the side-car's stamp when there is no store yet", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", ONE, "--yes"])).code).toBe(EXIT.OK);
    const sidecar = m.disk.get(resolve(SIDECAR))!;
    rmSync(m.storeFile(STORE));
    const error = await refused(explainCommand(explainArgs(["--dry-run"]), captureIo(), m.seam));
    expect(error.message).toContain(SIDECAR);
    expect(error.message).toContain("1 entry of a boundaries file standing alone as an operation unit");
    expect(m.storeSha(STORE)).toBeUndefined();
    expect(m.disk.get(resolve(SIDECAR))).toBe(sidecar);
  });

  it("--no-boundaries plans, says what it folds back, and a run that writes removes the stamp", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", TWO, "--yes"])).code).toBe(EXIT.OK);
    const sha = m.storeSha(STORE);
    const plan = await explain(m, ["--no-boundaries", "--dry-run"]);
    expect(plan.code, plan.stderr).toBe(EXIT.OK);
    expect(plan.stdout).toMatch(/^note: --no-boundaries: the 2 entries this store was built with standing alone fold back into the operations they are written in: \d+ units holding a record are asked again and their records REPLACED/mu);
    const estimate = await explain(m, ["--no-boundaries", "--estimate"]);
    expect(estimate.stdout.split("\n")[0]).toMatch(/^note: --no-boundaries: the 2 entries/u);
    expect(m.storeSha(STORE)).toBe(sha);
    const run = await explain(m, ["--no-boundaries", "--yes"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    expect(storedHeader(m, STORE)?.entries).toBeUndefined();
    expect(m.disk.get(resolve(SIDECAR))?.split("\n")[0]).not.toContain('"entries"');
    // The store names none now: a run without a file is no longer refused.
    expect((await explain(m, ["--dry-run"])).code).toBe(EXIT.OK);
  });

  it("says a file naming another set differs, before the estimate, and the run that writes records the new set", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", TWO, "--yes"])).code).toBe(EXIT.OK);
    const two = storedHeader(m, STORE)?.entries;
    const estimate = await explain(m, ["--boundaries", ONE, "--estimate"]);
    expect(estimate.code, estimate.stderr).toBe(EXIT.OK);
    expect(estimate.stdout.split("\n")[0]).toMatch(/^note: this store was built with 2 entries of a boundaries file standing alone as operation units; this run's file names 1, a different set: \d+ units? holding a record (is|are) asked again and (its record|their records) REPLACED/u);
    const run = await explain(m, ["--boundaries", ONE, "--yes"]);
    expect(run.code, run.stderr).toBe(EXIT.OK);
    const one = storedHeader(m, STORE)?.entries;
    expect(one?.count).toBe(1);
    expect(one?.digest).not.toBe(two?.digest);
  });

  it("says a file that stands no entry apart folds the store's back", async () => {
    const m = newMachine();
    expect((await explain(m, ["--boundaries", ONE, "--yes"])).code).toBe(EXIT.OK);
    const plan = await explain(m, ["--boundaries", resolve(SPRING), "--dry-run"]);
    expect(plan.code, plan.stderr).toBe(EXIT.OK);
    expect(plan.stdout).toMatch(/^note: this store was built with 1 entry of a boundaries file standing alone as an operation unit; this run's file names none, so it folds back into the operation it is written in: /mu);
  });

  it("refuses --boundaries and --no-boundaries together", () => {
    expect(() => explainArgs(["--boundaries", ONE, "--no-boundaries"])).toThrow(/--boundaries and --no-boundaries/u);
    expect(() => walkArgs(["--prompt", "p", "--boundaries", ONE, "--no-boundaries"])).toThrow(/--boundaries and --no-boundaries/u);
  });
});

describe("a walk's store carries the stamp as explain's does", () => {
  it("stamps, refuses without the file, and plans with --no-boundaries", async () => {
    const m = newMachine();
    const store = walkStorePathFor(TS, "toy");
    const io = captureIo();
    expect(await walkCommand(walkArgs(["--prompt", "Say what it does.", "--name", "toy", "--boundaries", ONE, "--yes"]), io, m.seam), io.stderr()).toBe(EXIT.OK);
    expect(storedHeader(m, store, "toy")?.entries?.count).toBe(1);
    const sha = m.storeSha(store);
    const error = await refused(walkCommand(walkArgs(["--prompt", "Say what it does.", "--name", "toy", "--dry-run"]), captureIo(), m.seam));
    expect(error.message).toContain(`store of the walk "toy" (${store})`);
    expect(m.storeSha(store)).toBe(sha);
    const declined = captureIo();
    expect(await walkCommand(walkArgs(["--prompt", "Say what it does.", "--name", "toy", "--no-boundaries", "--dry-run"]), declined, m.seam)).toBe(EXIT.OK);
    expect(declined.stdout()).toMatch(/^note: --no-boundaries: the 1 entry this store was built with standing alone folds back into the operation it is written in/mu);
  });
});

describe("where every entry point is a method, the file stands nothing apart", () => {
  it("the Java fixture with the Spring table: the plan is the plan without it, and the store gets no stamp", async () => {
    const m = machine({ files: new Map([[resolve(SPRING), readFileSync(SPRING, "utf8")]]) });
    machines.push(m);
    const run = async (argv: readonly string[]) => {
      const io = captureIo();
      const code = await explainCommand(explainOptions(argv), io, m.seam);
      return { code, stdout: io.stdout(), stderr: io.stderr() };
    };
    const without = await run(["--dry-run", "--json"]);
    const withFile = await run(["--boundaries", SPRING, "--dry-run", "--json"]);
    expect(withFile.code, withFile.stderr).toBe(EXIT.OK);
    expect(withFile.stdout).toBe(without.stdout);
    expect((await run(["--boundaries", SPRING, "--yes"])).code).toBe(EXIT.OK);
    const store = insightsStorePathFor(sidecarPathFor(FIXTURE));
    expect(storedHeader(m, store)?.entries).toBeUndefined();
    // Nothing recorded, nothing refused: a run without the file plans as it did.
    expect((await run(["--dry-run"])).code).toBe(EXIT.OK);
  });
});

describe("codegraph insights prints the stamp", () => {
  const ENTRIES = { count: 3, digest: "0123456789abcdef".repeat(4) };
  const EXPLAIN_HEADER: InsightsHeader = {
    t: "header", kind: INSIGHTS_KIND, generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, metamodel: INSIGHTS_METAMODEL,
    models: { leaf: "m", rollup: "m" }, depth: 1, source: { paths: ["model.jsonl"], langs: ["ts"], view: { name: "all", filters: [] } },
  };
  const eof = { t: "eof" as const, counts: { records: 0, llm: 0, template: 0, reused: 0, failed: 0 }, usage: { promptTokens: 0, completionTokens: 0 }, generatedAt: "2026-12-04T00:00:00.000Z" };
  let dir: string;
  const modelIn = (name: string): string => join(dir, name, "model.jsonl");
  const insights = (model: string, ...argv: string[]) => {
    const io = captureIo();
    const code = runSync(["insights", model, ...argv], io);
    return { code, out: io.stdout(), err: io.stderr() };
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "insights-entries-"));
    for (const [name, header] of [["stamped", { ...EXPLAIN_HEADER, entries: ENTRIES }], ["plain", EXPLAIN_HEADER]] as const) {
      const model = modelIn(name);
      mkdirSync(join(dir, name));
      writeFileSync(model, "not a model\n");
      const store = sqliteInsightsStore(loadSqlite().open(join(dir, name, "model.insights.db")));
      store.importFile(decodeInsights(encodeInsightsToString(header, [], eof)));
      store.close();
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("a line in the summary, the header's key in --json; neither on a store with none", () => {
    const text = insights(modelIn("stamped"));
    expect(text.code).toBe(EXIT.OK);
    expect(text.out).toContain("  entries: 3 standing alone as operation units, from a boundaries file (set 0123456789ab): run with that file, or --no-boundaries to fold them back");
    const doc = JSON.parse(insights(modelIn("stamped"), "--json").out) as { header: InsightsHeader };
    expect(doc.header.entries).toEqual(ENTRIES);
    expect(insights(modelIn("plain")).out).not.toContain("entries:");
    expect((JSON.parse(insights(modelIn("plain"), "--json").out) as { header: InsightsHeader }).header).not.toHaveProperty("entries");
  });

  it("a walk's summary too", () => {
    const compiled = compileDefinition(parseWalkDefinition({ kind: WALK_DEFINITION_KIND, name: "toy" }));
    const format = walkRecords(compiled);
    const header: WalkRecordsHeader = {
      t: "header", kind: WALK_RECORDS_KIND, walk: { name: "toy", version: compiled.version, digest: compiled.digest, answerDigest: answerDigestOf(compiled.answer) },
      generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, models: { leaf: "m", rollup: "m" }, depth: 1,
      source: { paths: ["model.jsonl"], langs: ["ts"], view: { name: "all", filters: [] } }, entries: { ...ENTRIES, count: 1 },
    };
    const model = modelIn("stamped");
    const store = sqliteInsightsStore(loadSqlite().open(walkStorePathFor(model, "toy")), { format });
    store.importFile(decodeRecords(format, encodeRecordsToString(format, header, [], eof)));
    store.close();
    const { code, out } = insights(model, "--walk", "toy");
    expect(code).toBe(EXIT.OK);
    expect(out).toContain("  entries: 1 standing alone as an operation unit, from a boundaries file (set 0123456789ab): run with that file, or --no-boundaries to fold it back");
  });
});
