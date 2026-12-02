import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelFileSync, type Edge } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, reach } from "@codegraph/analyzer";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `analyze --report entrypoints|outbound|reach --boundaries FILE` (PLAN §25.2):
 * the CLI is a shell over `applyBoundaries` and `reach`. What it owns, and
 * what is tested here: the flags each report reads (any other is refused),
 * the file read and refused with every fault before a model is opened, the
 * same rows from the `.jsonl` and from the store, and the two forms.
 * The rows themselves are held to M23's SQL by `boundaries-oracle.test.ts`.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-analyze-boundaries-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function run(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(["analyze", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

function write(name: string, value: unknown): string {
  const path = join(scratch, name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2), "utf8");
  return path;
}

/** A private copy of the java fixture, so a store can be built beside it. */
const JAVA = join(scratch, "java.jsonl");
copyFileSync(join(ROOT, "fixtures/java/expected/model.jsonl"), JAVA);

const PAGE_TABLE = write("page.json", {
  annotations: { Audited: "inbound command" },
  supertypes: { LedgerClient: "external event" },
  types: { "*Service": "inbound command" },
  operations: { running: "temporal" },
  conventional: ["toString", "equals", "hashCode", "compareTo", "main"],
  entries: { "java:com.acme.order/Notifications.notifyShipped(com.acme.order.Order)": "internal event" },
});

/**
 * The Elixir fixture with MM-6 members written on its four calls into `:ets` and its one into `Ecto.Repo`; its call into
 * `Ecto.Schema` names none, and neither do its two accesses to a field of `%Ecto.Changeset{}` (`clear_errors/1`,
 * line.ex:26 and :27), whose members the extractor names and this model drops like every other.
 */
const ELIXIR = (() => {
  const model = readModelFileSync(join(ROOT, "fixtures/elixir/expected/model.jsonl"));
  const members = ["new/2", "insert/2", "lookup/2", "delete/2"];
  let ets = 0;
  // Whatever the extractor names today is dropped first: the rows below are the members written here.
  const edges = model.edges.map((written): Edge => {
    const edge = { ...written } as Edge & { member?: string };
    delete edge.member;
    if (edge.edge !== "invocation") return edge;
    if (edge.to === "ex:<otp>/ets") return { ...edge, member: members[ets++ % members.length]! };
    if (edge.to === "ex:<deps>/Ecto%2ERepo") return { ...edge, member: "__using__/1" };
    return edge;
  });
  const path = join(scratch, "elixir.jsonl");
  writeFileSync(path, encodeModelToString({ ...model, schemaVersion: "1.1.0", edges }), "utf8");
  return path;
})();

const OUTBOUND = write("outbound.json", {
  kind: "codegraph.boundaries/1",
  name: "acme",
  lang: "ex",
  outbound: {
    modules: { ets: "cache", "Ecto.*": "database" },
    effects: { ets: { "insert*": "write", "delete*": "write", "lookup*": "read" } },
  },
});

describe("the flags each report reads", () => {
  it.each([
    [["--report", "entrypoints"], "--report entrypoints needs --boundaries FILE"],
    [["--report", "deps", "--boundaries", PAGE_TABLE], "--boundaries does not apply with --report deps"],
    [["--report", "wiring", "--boundaries", PAGE_TABLE], "--boundaries does not apply with --report wiring"],
    [["--report", "entrypoints", "--boundaries", PAGE_TABLE, "--level", "type"], "--level does not apply with --report entrypoints"],
    [["--report", "outbound", "--boundaries", PAGE_TABLE, "--internal-only"], "--internal-only does not apply with --report outbound"],
    [["--report", "reach", "--boundaries", PAGE_TABLE, "--from", "entries", "--declared-only"], "--declared-only does not apply with --report reach"],
    [["--report", "entrypoints", "--boundaries", PAGE_TABLE, "--top", "3"], "--top does not apply with --report entrypoints"],
    [["--report", "entrypoints", "--boundaries", PAGE_TABLE, "--from", "entries"], "--from does not apply with --report entrypoints"],
    [["--report", "cycles", "--via", "dispatch"], "--via does not apply with --report cycles"],
    [["--report", "outbound", "--boundaries", PAGE_TABLE, "--max-depth", "2"], "--max-depth does not apply with --report outbound"],
    [["--report", "reach", "--boundaries", PAGE_TABLE], "--report reach needs --from entries|ID"],
    [["--report", "reach", "--boundaries", PAGE_TABLE, "--from", "entries", "--via", "guesses"], "guesses"],
  ])("%j is refused: %s", (args, message) => {
    const result = run([JAVA, ...args]);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
  });

  it("a file that is not a boundaries file is refused with every fault, before a model is read", () => {
    const bad = write("bad.json", { kind: "codegraph.boundaries/1", inbound: { types: { "*X": "inbound read" } }, outbound: { modules: { Repo: "db" } } });
    const result = run(["nowhere.jsonl", "--report", "entrypoints", "--boundaries", bad]);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.stderr).toContain("2 faults");
    expect(result.stderr).toContain('inbound.types["*X"]: unknown kind of stimulus "inbound read"');
    expect(result.stderr).toContain('outbound.modules["Repo"]: unknown system kind "db"; valid: database, cache, broker');
    expect(result.stderr).not.toContain("nowhere.jsonl");
  });

  it("a file that cannot be read, or is not JSON, is a usage error naming the flag", () => {
    expect(run([JAVA, "--report", "outbound", "--boundaries", join(scratch, "missing.json")]).stderr).toContain("--boundaries cannot read");
    expect(run([JAVA, "--report", "outbound", "--boundaries", write("broken.json", "{")]).stderr).toContain("is not JSON");
  });

  it("an id the model does not declare is refused by reach", () => {
    const result = run([JAVA, "--report", "reach", "--boundaries", PAGE_TABLE, "--from", "java:nowhere"]);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.stderr).toContain("--from java:nowhere: the model declares no entity with this id");
  });
});

describe("--report entrypoints", () => {
  const expected = applyBoundaries(buildGraph(loadModels(readModelFileSync(JAVA)).union), parseBoundaries(JSON.parse(readFileSync(PAGE_TABLE, "utf8"))));

  it("--json prints every row of the inventory, with the rule that found it, and what each rule found", () => {
    const result = run([JAVA, "--report", "entrypoints", "--boundaries", PAGE_TABLE, "--json", "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    const payload = JSON.parse(result.stdout) as { kind: string; report: string; boundaries: Record<string, unknown>; total: number; rows: { entry: string; layer: string; rule: string | null }[]; rules: { name: string; rows: number }[] };
    expect(payload.kind).toBe("codegraph.analyze/1");
    expect(payload.report).toBe("entrypoints");
    expect(payload.boundaries).toEqual({ file: PAGE_TABLE, name: null, lang: null, stackTable: true });
    expect(payload.total).toBe(expected.entries.length);
    expect(payload.rows.map((row) => [row.entry, row.layer, row.rule])).toEqual(expected.entries.map((row) => [row.entry, row.layer, row.rule]));
    expect(payload.rules.map((rule) => [rule.name, rule.rows])).toEqual(expected.rules.map((count) => [count.rule.name, count.rows]));
    expect(payload.rows.find((row) => row.layer === "by hand")?.rule).toBe("inbound.entries:java:com.acme.order/Notifications.notifyShipped(com.acme.order.Order)");
  });

  it("the store and the .jsonl print the same rows, and the text names the file, its reading and every layer", () => {
    const fromFile = run([JAVA, "--report", "entrypoints", "--boundaries", PAGE_TABLE, "--no-cache"]);
    const fromStore = run([JAVA, "--report", "entrypoints", "--boundaries", PAGE_TABLE]);
    expect(fromStore.stderr).toContain("cache:");
    expect(fromStore.stdout).toBe(fromFile.stdout);
    expect(fromFile.stdout).toContain(`boundaries: ${PAGE_TABLE}, an M23 stack table read as inbound alone`);
    expect(fromFile.stdout).toMatch(/entry points: \d+ rows — \d+ annotation, \d+ supertype, 1 by hand, \d+ type name, \d+ no caller; \d+ unclassified/);
    expect(fromFile.stdout).toContain("inbound.types:*Service");
    expect(fromFile.stdout).toMatch(/rules: 5 inbound, 5 found rows, 0 found nothing/);
  });
});

describe("--report outbound", () => {
  it("one row per call into a stub a rule names: system, member, effect, or why there is none", () => {
    const result = run([ELIXIR, "--report", "outbound", "--boundaries", OUTBOUND, "--json", "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    const payload = JSON.parse(result.stdout) as { rows: { system: string; stub: string; member: string | null; effect: string | null; missing: string | null; rule: string; effectRule: string | null }[]; rules: { name: string; rows: number }[] };
    expect(payload.rows.map((row) => [row.system, row.stub, row.member, row.effect, row.missing])).toEqual([
      ["database", "ex:<deps>/Ecto%2EChangeset", null, null, "no member"],
      ["database", "ex:<deps>/Ecto%2EChangeset", null, null, "no member"],
      ["database", "ex:<deps>/Ecto%2ERepo", "__using__/1", null, "no effect rule"],
      ["database", "ex:<deps>/Ecto%2ESchema", null, null, "no member"],
      ["cache", "ex:<otp>/ets", "delete/2", "write", null],
      ["cache", "ex:<otp>/ets", "insert/2", "write", null],
      ["cache", "ex:<otp>/ets", "lookup/2", "read", null],
      ["cache", "ex:<otp>/ets", "new/2", null, "no effect rule"],
    ]);
    expect(payload.rules).toEqual([
      expect.objectContaining({ name: "outbound.modules:ets", rows: 4 }),
      expect.objectContaining({ name: "outbound.modules:Ecto.*", rows: 4 }),
      expect.objectContaining({ name: "outbound.effects:ets>insert*", rows: 1 }),
      expect.objectContaining({ name: "outbound.effects:ets>delete*", rows: 1 }),
      expect.objectContaining({ name: "outbound.effects:ets>lookup*", rows: 1 }),
    ]);
  });

  it("the text form counts by system and says how many edges name their member", () => {
    const result = run([ELIXIR, "--report", "outbound", "--boundaries", OUTBOUND, "--no-cache"]);
    expect(result.stdout).toContain("outbound: 8 edges cross to a stub a rule names — database 4, cache 4");
    expect(result.stdout).toContain("members named: 5 of 8");
    expect(result.stdout).toContain("- (no effect rule)");
    expect(result.stdout).toContain("- (no member)");
    expect(result.stdout).toContain("rules: 5 outbound, 5 found rows, 0 found nothing");
  });

  it("a table written for another language is still applied, with a note", () => {
    const result = run([JAVA, "--report", "outbound", "--boundaries", OUTBOUND, "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.stderr).toContain("warning: --boundaries names lang ex; the model is java");
    expect(result.stdout).toContain("outbound: 0 edges");
  });
});

describe("--report reach", () => {
  const graph = buildGraph(loadModels(readModelFileSync(JAVA)).union);
  const ID = "java:com.acme.order/Order.discount(int)";

  it("from one id, on each inference, with a depth bound: the analyzer's rows", () => {
    for (const via of ["facts", "candidates", "dispatch"] as const) {
      const result = run([JAVA, "--report", "reach", "--boundaries", PAGE_TABLE, "--from", ID, "--via", via, "--max-depth", "2", "--json", "--no-cache"]);
      expect(result.code).toBe(EXIT.OK);
      const payload = JSON.parse(result.stdout) as { via: string; maxDepth: number; rows: { id: string; depth: number; external: boolean }[] };
      expect([payload.via, payload.maxDepth]).toEqual([via, 2]);
      expect(payload.rows).toEqual(reach(graph, [ID], { via, maxDepth: 2 }).rows);
    }
  });

  it("the page's example: the facts-only slice of Order.discount(int)", () => {
    const result = run([JAVA, "--report", "reach", "--boundaries", PAGE_TABLE, "--from", ID, "--json", "--no-cache"]);
    const payload = JSON.parse(result.stdout) as { rows: { id: string; depth: number; external: boolean }[] };
    expect(payload.rows.map((row) => [row.id, row.external, row.depth])).toEqual([
      [ID, false, 0],
      ["java:com.acme.order/AbstractOrder.total", false, 1],
      ["java:com.acme.order/Money.times(int)", false, 1],
      ["java:com.megacorp.ledger/LedgerClient", true, 1],
      ["java:com.acme.order/Money.<init>(long)", false, 2],
      ["java:com.acme.order/Money.cents", false, 2],
    ]);
  });

  it("from the entries: every classified entry point at depth 0, each unit at its distance from the nearest", () => {
    const result = run([JAVA, "--report", "reach", "--boundaries", PAGE_TABLE, "--from", "entries"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.stdout).toMatch(/reach from the classified entry points \(\d+\) via facts; max depth none/);
    expect(result.stdout).toMatch(/reached: \d+ entities, \d+ external/);
    expect(result.stdout).toMatch(/^ {2}0 +java:com\.acme\.order\/Order\.discount\(int\)$/m);
  });
});


describe("--report entrypoints: handlers wired by value (BD-13)", () => {
  const TS = join(ROOT, "fixtures/typescript/expected/model.jsonl");
  const BY_VALUE = write("by-value.json", {
    kind: "codegraph.boundaries/1",
    inbound: { registrations: { Router: { on: "inbound request" } }, declarations: { defineNothing: "inbound request" } },
  });

  it("names the two layers when the file holds such a rule, and prints what the registering call wrote", () => {
    const { code, stdout } = run([TS, "--report", "entrypoints", "--boundaries", BY_VALUE]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toMatch(/entry points: \d+ rows — 0 annotation, 0 supertype, 0 by hand, 3 registration, 0 declaration, 0 type name, \d+ no caller; /u);
    expect(stdout).toMatch(/registration\s+Router\.on "\/orders\/:id"\s+inbound request/u);
    expect(stdout).toContain("found nothing: inbound.declarations:defineNothing");
  });

  it("a file without one prints the layers it always printed", () => {
    const { stdout } = run([JAVA, "--report", "entrypoints", "--boundaries", PAGE_TABLE]);
    expect(stdout).not.toContain("registration");
    expect(stdout).not.toContain("declaration");
  });
});
