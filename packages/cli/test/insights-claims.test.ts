import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import {
  CHECKS_METADATA,
  CLAIMS_KIND,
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
  parseWalkDefinition,
  sqliteInsightsStore,
  walkRecords,
  walkStorePathFor,
  type CompiledWalk,
  type InsightRecord,
  type InsightsEof,
  type InsightsHeader,
  type WalkRecord,
  type WalkRecordsHeader,
} from "@codegraph/insights";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `codegraph insights --claims` (PLAN.md §25.4, M24d): every walk's store
 * beside a model, read as readers and unioned into claims — one declared field
 * of one record, with its walk, version, digest, model and confidence, and
 * what a checked field lost. Explain's store is not read; nothing is written;
 * a store that cannot be read refuses the answer, named.
 */

const RISK = compileDefinition(parseWalkDefinition({
  kind: WALK_DEFINITION_KIND,
  name: "risk",
  answer: { fields: { operation: { owner: "string", risky: "boolean" }, type: { level: { enum: ["low", "high"], nullable: true } } } },
}));
const STATE = compileDefinition(parseWalkDefinition({
  kind: WALK_DEFINITION_KIND,
  name: "process-state",
  version: "3",
  levels: ["type"],
  answer: { fields: { type: { shape: { enum: ["record", "dictionary"] }, keys: { list: { key: "string", at: { anchor: { mentions: "key" } } } }, owner: "entity" } } },
}));

const headerOf = (compiled: CompiledWalk, model: string): WalkRecordsHeader => ({
  t: "header", kind: WALK_RECORDS_KIND,
  walk: { name: compiled.name, version: compiled.version, digest: compiled.digest, answerDigest: answerDigestOf(compiled.answer) },
  generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, models: { leaf: model, rollup: model }, provider: "claude-code", depth: 1,
  source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
});
const FP = "f".repeat(64);
const OP = "java:com.acme.order/OrderService#place(Order)";
const TYPE = "java:com.acme.order/Order";
const eof = (records: number): InsightsEof => ({ t: "eof", counts: { records, llm: records, template: 0, reused: 0, failed: 0 }, usage: { promptTokens: 1, completionTokens: 1 }, generatedAt: "2026-11-27T10:00:00.000Z" });

const RISK_RECORDS: WalkRecord[] = [
  { t: "i", id: OP, level: "operation", kind: "method", file: "src/OrderService.java", origin: "llm", model: "sonnet", fingerprint: FP,
    block: { answer: "Writes the order.", owner: "aggregate", risky: true, description: "Places.", confidence: 0.7 } },
  { t: "i", id: TYPE, level: "type", kind: "class", origin: "llm", model: "sonnet", fingerprint: FP, block: { answer: "Holds lines.", level: null, description: "An order.", confidence: 0.9 } },
];
// What keep leaves of a checked answer: one key item dropped, the owner nulled (an id the prompt never wrote).
const STATE_RECORDS: WalkRecord[] = [
  { t: "i", id: TYPE, level: "type", kind: "class", name: "Order", file: "src/Order.java", origin: "llm", model: "opus", fingerprint: FP,
    block: { answer: "A record of lines.", keys: [{ at: { file: "src/Order.java", line: 12 }, key: "lines" }], owner: null, shape: "record", description: "Order state.", confidence: 0.8 },
    metadata: {
      [CHECKS_METADATA.dropped]: "1", [CHECKS_METADATA.field("keys")]: "anchor", [CHECKS_METADATA.lost("keys")]: "1",
      [CHECKS_METADATA.field("owner")]: "entity", [CHECKS_METADATA.lost("owner")]: "1", [CHECKS_METADATA.nulled]: "1",
    } },
];

const EXPLAIN_HEADER: InsightsHeader = {
  t: "header", kind: INSIGHTS_KIND, generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, metamodel: INSIGHTS_METAMODEL,
  models: { leaf: "m", rollup: "m" }, depth: 1, source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
};
const EXPLAIN_RECORD: InsightRecord = { t: "i", id: OP, level: "operation", kind: "method", origin: "llm", fingerprint: FP,
  block: { name: "place", description: "Places.", safe: false, idempotent: null, owner: "aggregate", handlesCommand: null, emits: [], preconditions: [], postconditions: [], invariantsEnforced: [], usesSpi: [], domainTerms: [], words: [], confidence: 0.5 } };

let dir: string;
let model: string;
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function writeWalkStore(path: string, compiled: CompiledWalk, records: WalkRecord[], served: string): void {
  const format = walkRecords(compiled);
  const store = sqliteInsightsStore(loadSqlite().open(path), { format });
  store.importFile(decodeRecords(format, encodeRecordsToString(format, headerOf(compiled, served), records, eof(records.length), [])));
  store.close();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "insights-claims-"));
  model = join(dir, "model.jsonl");
  writeFileSync(model, "not a model\n");
  writeWalkStore(walkStorePathFor(model, "risk"), RISK, RISK_RECORDS, "sonnet");
  writeWalkStore(walkStorePathFor(model, "process-state"), STATE, STATE_RECORDS, "opus");
  const explain = sqliteInsightsStore(loadSqlite().open(join(dir, "model.insights.db")));
  explain.importFile(decodeInsights(encodeInsightsToString(EXPLAIN_HEADER, [EXPLAIN_RECORD], eof(1), [])));
  explain.close();
  // Not walk stores of this model: another model's, a name no walk can have, a side-car.
  copyFileSync(walkStorePathFor(model, "risk"), join(dir, "other.risk.walk.db"));
  copyFileSync(walkStorePathFor(model, "risk"), join(dir, "model.Not_A_Name.walk.db"));
  writeFileSync(join(dir, "model.risk.walk.jsonl"), "");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function insights(...argv: string[]) {
  const io = captureIo();
  const code = runSync(["insights", model, ...argv], io);
  return { code, out: io.stdout(), err: io.stderr() };
}

describe("codegraph insights --claims: every walk's answers beside the model, as claims", () => {
  it("prints per entity, per walk record, each declared field — and what a checked field lost", () => {
    const { code, out, err } = insights("--claims");
    expect(code).toBe(EXIT.OK);
    expect(err).toBe("");
    expect(out.trimEnd().split("\n")).toEqual([
      `claims: 6 claims from 2 walks beside ${model} (process-state v3, definition ${STATE.digest.slice(0, 12)}; risk v1, definition ${RISK.digest.slice(0, 12)}) — what a model answered, never a fact`,
      TYPE + " (type class)",
      "  process-state v3 · opus · confidence 0.80",
      '    keys: [{"at":{"file":"src/Order.java","line":12},"key":"lines"}]  [checked: anchor; 1 dropped]',
      "    owner: —  [checked: entity; nulled]",
      "    shape: record",
      "  risk v1 · sonnet · confidence 0.90",
      "    level: —",
      OP + " (operation method)",
      "  risk v1 · sonnet · confidence 0.70",
      "    owner: aggregate",
      "    risky: true",
    ]);
  });

  it("--json is one codegraph.claims/1 document: the walks by name, the claims flat, every key always present", () => {
    const doc = JSON.parse(insights("--claims", "--json").out) as { kind: string; walks: Record<string, unknown>[]; claims: Record<string, unknown>[] } & Record<string, unknown>;
    expect(Object.keys(doc)).toEqual(["kind", "model", "id", "walks", "claims"]);
    expect(doc.kind).toBe(CLAIMS_KIND);
    expect(doc.model).toBe(model);
    expect(doc.id).toBeNull();
    expect(doc.walks).toEqual([
      { name: "process-state", version: "3", digest: STATE.digest, answerDigest: answerDigestOf(STATE.answer), store: walkStorePathFor(model, "process-state"), models: { leaf: "opus", rollup: "opus" }, provider: "claude-code", records: 1 },
      { name: "risk", version: "1", digest: RISK.digest, answerDigest: answerDigestOf(RISK.answer), store: walkStorePathFor(model, "risk"), models: { leaf: "sonnet", rollup: "sonnet" }, provider: "claude-code", records: 2 },
    ]);
    expect(doc.claims).toHaveLength(6);
    for (const claim of doc.claims) {
      expect(Object.keys(claim)).toEqual(["entity", "level", "kind", "name", "file", "walk", "version", "digest", "model", "confidence", "field", "value", "checked"]);
    }
    expect(doc.claims[0]).toEqual({
      entity: TYPE, level: "type", kind: "class", name: "Order", file: "src/Order.java", walk: "process-state", version: "3", digest: STATE.digest, model: "opus", confidence: 0.8,
      field: "keys", value: [{ at: { file: "src/Order.java", line: 12 }, key: "lines" }], checked: { kinds: ["anchor"], lost: 1 },
    });
    expect(doc.claims.map((c) => `${c["entity"] as string} ${c["walk"] as string}.${c["field"] as string} ${JSON.stringify(c["checked"])}`)).toEqual([
      `${TYPE} process-state.keys {"kinds":["anchor"],"lost":1}`,
      `${TYPE} process-state.owner {"kinds":["entity"],"lost":1}`,
      `${TYPE} process-state.shape null`,
      `${TYPE} risk.level null`,
      `${OP} risk.owner null`,
      `${OP} risk.risky null`,
    ]);
    // Explain's store is not a walk's: none of its blocks is a claim.
    expect(doc.claims.some((c) => c["walk"] === "explain" || c["field"] === "safe")).toBe(false);
  });

  it("--id keeps one entity's claims; an entity no walk answered has none, which is an answer (exit 0)", () => {
    const one = JSON.parse(insights("--claims", "--id", OP, "--json").out) as { id: string; walks: unknown[]; claims: { entity: string }[] };
    expect(one.id).toBe(OP);
    expect(one.walks).toHaveLength(2);
    expect(one.claims.map((c) => c.entity)).toEqual([OP, OP]);
    expect(insights("--claims", "--id", OP).out).toContain("    risky: true\n");
    const none = insights("--claims", "--id", "java:nope/Nothing");
    expect(none.code).toBe(EXIT.OK);
    expect(none.out).toBe("");
    expect(none.err).toBe("no claim for 'java:nope/Nothing' in 2 walks.\n");
    expect(JSON.parse(insights("--claims", "--id", "java:nope/Nothing", "--json").out)).toMatchObject({ kind: CLAIMS_KIND, id: "java:nope/Nothing", claims: [] });
  });

  it("reads and writes nothing else: not a byte of a store or the model changes, not a file appears (no -wal, no -shm)", () => {
    const listing = readdirSync(dir).sort();
    const before = new Map(listing.map((name) => [name, sha256(join(dir, name))]));
    for (const argv of [[], ["--json"], ["--id", OP], ["--id", TYPE, "--json"]]) insights("--claims", ...argv);
    expect(readdirSync(dir).sort()).toEqual(listing);
    for (const [name, digest] of before) expect(sha256(join(dir, name)), name).toBe(digest);
  });
});

describe("codegraph insights --claims: no store, a store it must refuse, a question it does not mix", () => {
  it("no walk's store beside the model: no claim, said on stderr; the document is empty", () => {
    const lone = join(dir, "lone.jsonl");
    writeFileSync(lone, "");
    const io = captureIo();
    expect(runSync(["insights", lone, "--claims"], io)).toBe(EXIT.OK);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toContain(`no claim: no walk's store beside ${lone}`);
    const json = captureIo();
    runSync(["insights", lone, "--claims", "--json"], json);
    expect(JSON.parse(json.stdout())).toEqual({ kind: CLAIMS_KIND, model: lone, id: null, walks: [], claims: [] });
  });

  it("another walk's store under a walk's name, or an older store, refuses the whole answer, named, bytes untouched", () => {
    const foreign = walkStorePathFor(model, "audit");
    copyFileSync(walkStorePathFor(model, "risk"), foreign);
    try {
      const before = sha256(foreign);
      const { code, out, err } = insights("--claims");
      expect(code).toBe(EXIT.USAGE);
      expect(out).toBe("");
      expect(err).toContain(`${foreign}: this store holds the records of the walk "risk" (codegraph.walkRecords/1), not of the walk "audit"`);
      expect(err).toContain("answers for none when one cannot be read");
      expect(sha256(foreign)).toBe(before);
    } finally {
      rmSync(foreign, { force: true });
    }
    const older = walkStorePathFor(model, "older");
    copyFileSync(walkStorePathFor(model, "risk"), older);
    const db = loadSqlite().open(older);
    db.exec("PRAGMA user_version = 1");
    db.close();
    try {
      const before = sha256(older);
      const { code, err } = insights("--claims", "--json");
      expect(code).toBe(EXIT.USAGE);
      expect(err).toContain(`${older}: this insights store is at version 1 and this build reads 2 to 3: a reader never migrates it`);
      expect(sha256(older)).toBe(before);
    } finally {
      rmSync(older, { force: true });
    }
  });

  it("--claims is its own question: with --walk, --store or another question it is a usage error; with --id it narrows", () => {
    for (const argv of [["--walk", "risk"], ["--store", walkStorePathFor(model, "risk")], ["--level", "type"], ["--failures"], ["--runs"], ["--word", "order"]]) {
      const { code, err } = insights("--claims", ...argv);
      expect(code, argv.join(" ")).toBe(EXIT.USAGE);
      expect(err, argv.join(" ")).toContain(`--claims and ${argv[0] as string} ask different questions`);
    }
    expect(insights("--claims", "--id", OP).code).toBe(EXIT.OK);
  });
});
