import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readModelFileSync } from "@codegraph/core";
import { buildGraph, loadModels, parseBoundaries } from "@codegraph/analyzer";
import { parseReadings, type Readings } from "@codegraph/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { earlierLine, entriesOfFile, noStoreError, stampLine } from "../src/commands/domain.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { FIXTURES, importFile, importSidecar, kindsOf, recordsFromReadings, scratchModel, sidecarOf } from "./domain-store.js";

/**
 * `codegraph domain` END TO END, no provider (PLAN.md §31.10): a store built from the fixtures' hand-written
 * readings, imported as a person imports a side-car, read by the command, which must print the package's own
 * snapshots byte for byte. And: no store, a store of prompt 2 only, the stamp in its three cases, and the store
 * left as it was found.
 */

const readingsOf = (fixture: string): Readings => parseReadings(JSON.parse(readFileSync(new URL(`${fixture}/readings.json`, FIXTURES), "utf8")));
const snapshot = (fixture: string, name: string): string => readFileSync(new URL(`${fixture}/expected/${name}`, FIXTURES), "utf8");
const TS_BOUNDARIES = fileURLToPath(new URL("../../domain/test/typescript.boundaries.json", import.meta.url));
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function domain(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(["domain", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

async function storeFor(fixture: string, lang: string, entries?: Parameters<typeof sidecarOf>[2]): Promise<{ dir: string; model: string }> {
  const scratch = scratchModel(fixture);
  await importSidecar(scratch.model, sidecarOf(recordsFromReadings(readingsOf(fixture), kindsOf(scratch.model)), lang, entries));
  return scratch;
}

describe("domain: the fixtures, from a store built of their readings", () => {
  let java: { dir: string; model: string };
  let ts: { dir: string; model: string };
  beforeAll(async () => {
    java = await storeFor("java", "java");
    ts = await storeFor("typescript", "ts");
  });

  it("java: prints fixtures/java/expected/model.domain, the summary on stderr", () => {
    const { code, stdout, stderr } = domain([java.model]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(snapshot("java", "model.domain"));
    expect(stderr).toMatch(/^insights: .*model\.insights\.db \(read-only\) — \d+ readings of prompt 3\.$/mu);
    expect(stderr).toContain("behaviour: 30 operations");
  });

  it("typescript, with its boundaries file, at module and directory level", () => {
    expect(domain([ts.model, "--boundaries", TS_BOUNDARIES]).stdout).toBe(snapshot("typescript", "model.domain"));
    expect(domain([ts.model, "--boundaries", TS_BOUNDARIES, "--level", "directory"]).stdout).toBe(snapshot("typescript", "model.directory.domain"));
    expect(domain([ts.model, "--boundaries", TS_BOUNDARIES, "--level", "directory", "--depth", "2"]).stdout).toBe(
      snapshot("typescript", "model.directory-depth-2.domain"),
    );
  });

  it("writes to --out, and stdout carries nothing", () => {
    const out = join(java.dir, "model.domain");
    const io = captureIo();
    expect(runSync(["domain", java.model, "--out", out], io)).toBe(EXIT.OK);
    expect(io.stdout()).toBe("");
    expect(io.files().get(out)).toBe(snapshot("java", "model.domain"));
  });

  it("leaves the store as it found it: read-only, nothing beside it", () => {
    const db = join(java.dir, "model.insights.db");
    const before = { db: sha256(db), files: readdirSync(java.dir).sort() };
    domain([java.model]);
    domain([java.model, "--level", "directory"]);
    expect(sha256(db)).toBe(before.db);
    expect(readdirSync(java.dir).sort()).toEqual(before.files);
  });

  it("refuses a depth without --level directory, a bad name, a bad confidence: usage errors", () => {
    expect(domain([java.model, "--depth", "2"]).code).toBe(EXIT.USAGE);
    expect(domain([java.model, "--name", "Order Service"]).code).toBe(EXIT.USAGE);
    expect(domain([java.model, "--min-confidence", "2"]).code).toBe(EXIT.USAGE);
  });

  it("names the context after --name, and reads --min-confidence", () => {
    expect(domain([java.model, "--name", "order-taking"]).stdout).toContain("\ncontext OrderTaking observed {\n");
    expect(domain([java.model, "--min-confidence", "0.9"]).stdout).toContain("below 0.9");
  });
});

describe("domain: no store", () => {
  it("stops, non-zero, and says that explain has not run", () => {
    const { model } = scratchModel("java");
    const { code, stdout, stderr } = domain([model]);
    expect(code).toBe(EXIT.USAGE);
    expect(stdout).toBe("");
    expect(stderr).toContain(noStoreError(join(model, "..", "model.insights.db"), false).message);
    expect(stderr).toContain("explain has not run on this model");
    expect(domain([model, "--insights", join(model, "..", "elsewhere.db")]).stderr).toContain("no insights store at");
  });
});

describe("domain: a store of prompt 2 only", () => {
  it("counts every record as having no reading, says so, and invents nothing", async () => {
    const { model } = scratchModel("java");
    await importFile(model, new URL("../../insights/test/fixtures/prompt2.insights.jsonl", import.meta.url));
    const { code, stdout, stderr } = domain([model]);
    expect(code).toBe(EXIT.OK);
    expect(stderr).toContain("— 0 readings of prompt 3.");
    // 70 written by a model, 9 templated: an explain run asks the 70 and rewrites the 9 with no call.
    expect(stderr).toContain(
      "note: 79 records of an earlier prompt were skipped, so their units have no reading here: 70 written by a model, which an explain run would ask again, and 9 templated, which it would rewrite with no call.\n",
    );
    // An enum needs no answer; nothing else is lowered without one.
    expect(stdout).toContain("enum Channel {");
    for (const word of ["entity ", "aggregate ", "value ", "service ", "repository ", "event ", "command ", "query "]) expect(stdout).not.toContain(`\n    ${word}`);
    expect(stderr).toMatch(/not lowered — type with no reading: \d+/u);
    expect(stderr).toMatch(/not lowered — operation: no reading: \d+/u);
  });
});

describe("domain: the note on records of an earlier prompt says what a run would ask and what it would not", () => {
  it("both counts", () => {
    expect(earlierLine({ llm: 106, template: 33 })).toBe(
      "note: 139 records of an earlier prompt were skipped, so their units have no reading here: 106 written by a model, which an explain run would ask again, and 33 templated, which it would rewrite with no call.",
    );
  });

  it("written by a model only: no templated clause", () => {
    expect(earlierLine({ llm: 1, template: 0 })).toBe(
      "note: 1 record of an earlier prompt was skipped, so its unit has no reading here: 1 written by a model, which an explain run would ask again.",
    );
  });

  it("templated only: no model clause", () => {
    expect(earlierLine({ llm: 0, template: 4 })).toBe(
      "note: 4 records of an earlier prompt were skipped, so their units have no reading here: 4 templated, which an explain run would rewrite with no call.",
    );
  });

  it("none: no note", () => {
    expect(earlierLine({ llm: 0, template: 0 })).toBeUndefined();
  });
});

describe("domain: the store's entries against the boundaries file (§31.6)", () => {
  const graph = buildGraph(loadModels(readModelFileSync(new URL("typescript/expected/model.jsonl", FIXTURES).pathname), { sources: ["ts"] }).union);
  const current = entriesOfFile(graph, parseBoundaries(JSON.parse(readFileSync(TS_BOUNDARIES, "utf8"))));

  it("the file stands two handlers apart on the TypeScript fixture", () => {
    expect(current?.count).toBe(2);
  });

  it("the same entries: no line", async () => {
    const { model } = await storeFor("typescript", "ts", current);
    expect(domain([model, "--boundaries", TS_BOUNDARIES]).stderr).not.toContain("stands 2 entries apart");
  });

  it("a store that names none: one line, and the count of entry points with no reading", async () => {
    const { model } = await storeFor("typescript", "ts");
    const { stderr } = domain([model, "--boundaries", TS_BOUNDARIES]);
    expect(stderr).toContain(stampLine(TS_BOUNDARIES, undefined, current) as string);
    expect(stderr).toContain(
      `note: --boundaries ${TS_BOUNDARIES} stands 2 entries apart and the store names no entries: explain was run without this file, so those entry points have no reading of their own (the summary counts them: entry point: no reading of its own).`,
    );
    expect(stderr).toMatch(/not lowered — entry point: no reading of its own: 1/u);
  });

  it("a store built with other entries: one line", async () => {
    const { model } = await storeFor("typescript", "ts", { count: 1, digest: "f".repeat(64) });
    expect(domain([model, "--boundaries", TS_BOUNDARIES]).stderr).toContain("stands 2 entries apart and the store was built with 1 other entry: explain was run without this file");
  });
});

describe("domain --contexts FILE (PLAN.md §31.8)", () => {
  const CONTEXTS = fileURLToPath(new URL("typescript/contexts.json", FIXTURES));
  let ts: { dir: string; model: string };
  beforeAll(async () => {
    ts = await storeFor("typescript", "ts");
  });

  it("prints the package's snapshots with the fixture's contexts file, at module and directory level", () => {
    const { code, stdout, stderr } = domain([ts.model, "--boundaries", TS_BOUNDARIES, "--contexts", CONTEXTS]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(snapshot("typescript", "model.contexts.domain"));
    expect(stderr).toContain("contexts file: 1 map entry (positions: 1 declared");
    expect(domain([ts.model, "--boundaries", TS_BOUNDARIES, "--contexts", CONTEXTS, "--level", "directory"]).stdout).toBe(snapshot("typescript", "model.contexts.directory.domain"));
  });

  it("refuses a faulty file before any store is read, listing every fault with its path", () => {
    const { model, dir } = scratchModel("java");
    const file = join(dir, "contexts.json");
    writeFileSync(file, JSON.stringify({ kind: "codegraph.contexts/1", contexts: { A: { modules: [] } }, map: [{ from: "A", to: "B", pattern: "ACL" }] }));
    const { code, stderr } = domain([model, "--contexts", file]);
    expect(code).toBe(EXIT.USAGE);
    expect(stderr).toContain(`--contexts ${file}: 2 faults`);
    expect(stderr).toContain('  contexts["A"].modules: expected an array of module patterns with one at least');
    expect(stderr).toContain('  map[0].to: unknown context "B"; valid: A');
    expect(stderr).not.toContain("no insights store");
  });

  it("refuses a file that puts one module in two contexts, naming the module and both patterns", () => {
    const file = join(ts.dir, "twice.json");
    writeFileSync(file, JSON.stringify({ kind: "codegraph.contexts/1", contexts: { All: { modules: ["packages/*"] }, Pricing: { modules: ["packages/pricing/*"] } } }));
    const { code, stderr } = domain([ts.model, "--contexts", file]);
    expect(code).toBe(EXIT.USAGE);
    expect(stderr).toContain(
      'contexts["Pricing"].modules[0]: the module packages/pricing/src/index.ts is named by two contexts: All ("packages/*") and Pricing ("packages/pricing/*")',
    );
  });
});

describe("domain --pages FILE: the entry points that answer a person with a page (BD-14, DM-27)", () => {
  let ts: { dir: string; model: string };
  let boundaries: string;
  beforeAll(async () => {
    ts = await storeFor("typescript", "ts");
    // The fixture calls no page helper: any member of anything outside the code stands for one here.
    const file = JSON.parse(readFileSync(TS_BOUNDARIES, "utf8")) as { inbound: Record<string, unknown> };
    boundaries = join(ts.dir, "pages.boundaries.json");
    writeFileSync(boundaries, JSON.stringify({ ...file, inbound: { ...file.inbound, pages: { calls: { "*": ["*"] } } } }));
  });

  it("writes the list, says so, and the text loses what a page entry implied", () => {
    const pages = join(ts.dir, "model.pages.json");
    const io = captureIo();
    expect(runSync(["domain", ts.model, "--boundaries", boundaries, "--pages", pages], io)).toBe(EXIT.OK);
    const document = JSON.parse(io.files().get(pages) ?? "") as { kind: string; model: string; boundaries: string; pages: Record<string, unknown>[] };
    expect(document).toMatchObject({ kind: "codegraph.pages/1", boundaries });
    expect(document.pages.length).toBeGreaterThan(0);
    for (const page of document.pages) expect(Object.keys(page)).toEqual(["entry", "label", "file", "line", "stimulus", "rule", "evidence", "outcome"]);
    expect(io.stderr()).toContain(`wrote ${document.pages.length} page entr`);
    expect(io.stderr()).toMatch(/^page entries: \d+ \(/mu);
    // What each outcome takes out of the text: a query, or a command.
    const count = (text: string, kind: string): number => (text.match(new RegExp(`^\\s*${kind} `, "gmu")) ?? []).length;
    const outcome = (name: string): number => document.pages.filter((page) => page["outcome"] === name).length;
    expect(document.pages.map((page) => [page["label"], page["evidence"], page["outcome"]])).toEqual([["settle (packages/order/src/routes.ts)", "Array.length", "no write of its own"]]);
    expect(count(io.stdout(), "query")).toBe(count(snapshot("typescript", "model.domain"), "query") - outcome("no query"));
    expect(count(io.stdout(), "command")).toBe(count(snapshot("typescript", "model.domain"), "command") - outcome("no write of its own"));
    expect(io.stdout()).not.toContain("command SettleOrders");
  });

  it("a file that names no page: an empty list, and the text is the snapshot", () => {
    const pages = join(ts.dir, "none.pages.json");
    const io = captureIo();
    expect(runSync(["domain", ts.model, "--boundaries", TS_BOUNDARIES, "--pages", pages], io)).toBe(EXIT.OK);
    expect(JSON.parse(io.files().get(pages) ?? "")).toMatchObject({ kind: "codegraph.pages/1", pages: [] });
    expect(io.stderr()).toContain("wrote 0 page entries to");
    expect(io.stderr()).toContain("the boundaries file names none (inbound.pages)");
    expect(io.stdout()).toBe(snapshot("typescript", "model.domain"));
  });

  it("needs --boundaries, and is no flag of 'domain contexts'", () => {
    expect(domain([ts.model, "--pages", "x.json"])).toMatchObject({ code: EXIT.USAGE });
    expect(domain([ts.model, "--pages", "x.json"]).stderr).toContain("--pages needs --boundaries FILE");
    expect(domain(["contexts", ts.model, "--pages", "x.json", "--boundaries", TS_BOUNDARIES]).code).toBe(EXIT.USAGE);
  });
});
