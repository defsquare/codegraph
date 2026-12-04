import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation } from "../src/args.js";
import { explainCommand, realSeam, type ExplainSeam } from "../src/commands/explain.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * THE CENSUS OF M31i (`scripts/explain-census.mjs`), on what the fake client writes over the Java fixture: a prompt-3
 * side-car — every operation answers a command it was not shown, an event (of a type its prompt showed where there is
 * one) at a line no source showed, and a nothing-word as a name; every type an identity it does not hold — and the committed prompt-2 side-car, which the
 * census of §31.1 still reads. Pinned on a few figures, never as a snapshot.
 */

const FIXTURE = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const SRC = fileURLToPath(new URL("../../../fixtures/java/src", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../scripts/explain-census.mjs", import.meta.url));
const PROMPT2 = fileURLToPath(new URL("../../insights/test/fixtures/prompt2-rules.insights.jsonl", import.meta.url));
const NEVER = "java:com.acme.order/Phantom";
/** The corpus TYPE ids a prompt wrote, in the parentheses where IN-10 writes one. */
const shownType = (request: LlmRequest, self: string): string | undefined =>
  [...request.user.matchAll(/\((java:[\w.$]+\/[\w.$]+)\)/gu)].map((m) => m[1] as string).find((type) => type !== self);

function answer(request: LlmRequest): unknown {
  const level = request.schema.name.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
  const rules = JSON.stringify(request.schema.jsonSchema).includes('"rules"');
  const block = (id: string): unknown => {
    const name = id.slice(id.lastIndexOf("/") + 1);
    if (level === "operation") {
      return {
        name, description: "Does it.", safe: false, idempotent: true, handles: { command: NEVER, name: "None" },
        emits: [{ event: shownType(request, id) ?? NEVER, name: "Basket empty", kind: "error", at: 99999 }], preconditions: [], usesSpi: [],
        ...(rules ? { rules: [{ name: "r", kind: "guard", when: "never", inputs: [{ name: "x", role: "receiverField" }], effects: [], otherwise: [], token: "x", at: { file: "Nowhere.java", line: 1 } }] } : {}),
        words: [], confidence: 0.5,
      };
    }
    if (level === "type") {
      return {
        name, description: "A type.", concept: "entity", eventKind: null, interfaceRole: null, syncPattern: null, identity: "noSuchField",
        contains: [], repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words: [], confidence: 0.5,
      };
    }
    return { name, description: "A module.", serviceKind: "domainService", boundedContextHint: { name: "Ordering", rationale: "r" }, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5 };
  };
  const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
  const unit = /^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? "";
  return cycle === undefined ? block(unit) : { members: cycle.split(", ").map((id) => ({ id, block: block(id) })) };
}

let dir: string;
let sidecar: string;
let facts: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "explain-census-"));
  const model = join(dir, "model.jsonl");
  copyFileSync(FIXTURE, model);
  const invocation = parseInvocation(["explain", model, "--src", SRC, "--yes"]);
  if (invocation.kind !== "run" || invocation.command !== "explain") throw new Error("not an explain invocation");
  const client = fakeLlmClient({ respond: answer, usage: () => ({ promptTokens: 1000, completionTokens: 300 }) });
  const seam: ExplainSeam = { ...realSeam(), env: { OPENROUTER_API_KEY: "sk-or-v1-test" }, clientFor: () => client, confirm: undefined };
  expect(await explainCommand(invocation.options, captureIo(), seam)).toBe(EXIT.OK);
  sidecar = join(dir, "model.insights.jsonl");
  facts = join(dir, "model.domain-facts.json");
  const io = captureIo();
  expect(runSync(["domain-facts", FIXTURE, "--no-cache"], io)).toBe(EXIT.OK);
  writeFileSync(facts, io.stdout());
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const census = (...args: string[]): string => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

describe("the census of a prompt-3 side-car", { timeout: 60_000 }, () => {
  it("counts what was answered, what is null as stored, and what the checks removed, per field", () => {
    const doc = JSON.parse(census(sidecar, "--json", "--facts", facts)) as {
      kind: string;
      levels: Record<string, { records: number; modelWritten: number; templated: number }>;
      references: { level: string; field: string; answered: number; kept: number; nullAsStored: number; removedOnReceipt: number | null }[];
      operations: { handles: Record<string, number>; nothingNames: Record<string, number>; safe: Record<string, number> };
      rules: { asked: number; rules: number };
      modules: { serviceKind: Record<string, number>; distinctHintNames: string[] };
      usage: Record<string, { completionTokens: { sum: number } }>;
      facts: { compared: number; cells: Record<string, number> };
    };
    expect(doc.kind).toBe("codegraph.explainCensus/3");
    const ops = doc.levels["operation"]!;
    expect([ops.records, ops.modelWritten, ops.templated]).toEqual([57, 48, 9]);
    const row = (level: string, field: string) => doc.references.find((r) => r.level === level && r.field === field)!;
    // Every operation's command was never written: nulled on receipt, counted once per operation.
    expect(row("operation", "handles.command")).toMatchObject({ answered: 48, kept: 0, nullAsStored: 48, removedOnReceipt: 48 });
    // An event's type is kept where it was shown, nulled elsewhere; every line is nulled. The metadata holds ONE total
    // for both, so the census can say what is stored null per sub-field, and only per field what the checks removed.
    const event = row("operation", "emits[].event");
    expect(event.kept).toBeGreaterThan(0);
    expect(event.kept + event.nullAsStored).toBe(48);
    expect(event.removedOnReceipt).toBe(event.nullAsStored + 48);
    expect(row("operation", "emits[].at")).toMatchObject({ answered: 48, kept: 0, nullAsStored: 48, removedOnReceipt: null });
    expect(row("type", "identity")).toMatchObject({ kept: 0, nullAsStored: doc.levels["type"]!.modelWritten, removedOnReceipt: doc.levels["type"]!.modelWritten });
    expect(doc.operations.handles).toEqual({ none: 0, withCommand: 0, nameAlone: 48 });
    expect(doc.operations.nothingNames["handles.name"]).toBe(48);
    // The fabricated rule cites a file no prompt showed: dropped, so none is left.
    expect([doc.rules.asked, doc.rules.rules]).toEqual([48, 0]);
    expect(doc.modules.serviceKind).toEqual({ domainService: 3 });
    expect(doc.modules.distinctHintNames).toEqual(["Ordering"]);
    expect(doc.usage["operation"]!.completionTokens.sum).toBe(48 * 300);
    expect((doc.facts.cells["unsafe & no write"] ?? 0) + (doc.facts.cells["unsafe & write"] ?? 0)).toBe(doc.facts.compared);
  });

  it("prints the same as tables", () => {
    const text = census(sidecar);
    expect(text).toContain("explain census, prompt 3");
    expect(text).toMatch(/operation handles\.command\s+48\s+0\s+48\s+48/u);
    expect(text).toContain("names that say nothing (none, null, n/a, unknown, empty): handles.name 48, emits[].name 0");
  });

  it("copies the domain summary it is given, owners and findings read", () => {
    const summary = join(dir, "domain.txt");
    writeFileSync(summary, [
      "lowered: 1 context, 3 modules (2 dependencies), elements: 4 entity.",
      "behaviour: 10 operations (owners: 6 by rule 1, 2 by rule 2, 1 by rule 3, 0 by rule 4), 1 precondition, 2 emits, 0 invariants, 0 state machines.",
      "findings written: 3 owner-unsettled, 1 safe-disagrees.",
      "not lowered — no record: 4",
      "",
    ].join("\n"));
    const doc = JSON.parse(census(sidecar, "--json", "--domain-summary", summary)) as { domain: { owners: Record<string, number>; findings: Record<string, number>; notLowered: Record<string, number> } };
    expect(doc.domain.owners).toEqual({ "rule 1": 6, "rule 2": 2, "rule 3": 1, "rule 4": 0 });
    expect(doc.domain.findings).toEqual({ "owner-unsettled": 3, "safe-disagrees": 1 });
    expect(doc.domain.notLowered).toEqual({ "no record": 4 });
    expect(census(sidecar, "--domain-summary", summary)).toContain("    findings written: 3 owner-unsettled, 1 safe-disagrees.");
  });
});

describe("the census of a prompt-2 side-car (§31.1)", { timeout: 60_000 }, () => {
  it("still reads it with the domain facts, as it was run", () => {
    const text = census(PROMPT2, facts);
    expect(text).toContain("== type.fields vs the model's fields");
    expect(text).toContain("== operation.owner vs the concept answered for its type");
    expect(readFileSync(PROMPT2, "utf8")).not.toContain('"prompt":"3"');
  });
});
