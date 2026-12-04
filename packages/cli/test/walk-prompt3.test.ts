import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROMPT_VERSION, decodeRecords, encodeRecordsToString, walkRecords, walkSidecarPathFor, compileDefinition, parseWalkDefinition } from "@codegraph/insights";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { FIXTURE, machine, walkOptions, type Machine } from "./walk-machine.js";

/**
 * WALKS MOVE TO PROMPT 3 (PLAN.md §31.14, ruling 10): one prompt version for explain and for a walk of one's own. A
 * walk store of before — `walk-refs-v2.walk.jsonl`, the side-car a run of the `refs` definition wrote under version 2
 * against the fake client, kept as a fixture — decodes to its bytes, and its next plan asks every unit a model
 * answered again, once, and says so before any call; a run writes version 3, and the plan after it asks nothing.
 */

const FIXTURES = new URL("../../insights/test/fixtures/", import.meta.url);
const V2 = readFileSync(fileURLToPath(new URL("walk-refs-v2.walk.jsonl", FIXTURES)), "utf8");
const DEFINITION = readFileSync(fileURLToPath(new URL("walk-refs.walk.json", FIXTURES)), "utf8");
const DEFINITION_PATH = "/virtual/refs.walk.json";
const OLD = "/virtual/old.refs.walk.jsonl";
const SIDECAR = walkSidecarPathFor(FIXTURE, "refs");

async function walk(m: Machine, argv: readonly string[]) {
  const io = captureIo();
  const code = await walkCommand(walkOptions(["--walk", DEFINITION_PATH, ...argv]), io, m.seam);
  return { code, out: io.stdout(), err: io.stderr() };
}

describe("a walk store of before (prompt version 2)", () => {
  const format = walkRecords(compileDefinition(parseWalkDefinition(JSON.parse(DEFINITION) as unknown)));
  const before = decodeRecords(format, V2);
  const answered = before.records.filter((record) => record.origin === "llm");

  it("decodes and re-encodes to its bytes", () => {
    expect(before.header.promptVersion).toBe("2");
    expect(encodeRecordsToString(format, before.header, before.records, before.eof!, before.failures)).toBe(V2);
  });

  it("is asked again whole, once: every unit a model answered planned and counted before any call; a run writes 3, and asks nothing after", async () => {
    const m = machine({ files: new Map([[DEFINITION_PATH, DEFINITION], [OLD, V2]]) });
    expect((await walk(m, ["--import", OLD, "--yes"])).code).toBe(EXIT.OK);
    const plan = JSON.parse((await walk(m, ["--dry-run", "--json"])).out) as { estimates: { reasked?: number; byStatus: Record<string, number> } };
    expect(plan.estimates.byStatus["reuse"]).toBe(0);
    expect(plan.estimates.byStatus["llm"]).toBe(new Set(answered.map((record) => (record.scc ?? [record.id])[0])).size);
    expect(plan.estimates.reasked).toBe(plan.estimates.byStatus["llm"]);
    const text = (await walk(m, ["--dry-run"])).out;
    expect(text).toContain(`  reasked: ${plan.estimates.reasked} of the ${plan.estimates.reasked} units to ask hold a record this run replaces (paid for before; on a store of an earlier prompt, every unit a model answered)`);
    expect((await walk(m, ["--estimate"])).out).toContain(`  reasked: ${plan.estimates.reasked} of the`);

    expect((await walk(m, ["--yes"])).code).toBe(EXIT.OK);
    const after = decodeRecords(format, m.disk.get(SIDECAR) ?? "");
    expect(after.header.promptVersion).toBe(PROMPT_VERSION);
    expect(PROMPT_VERSION).toBe("3");
    const again = JSON.parse((await walk(m, ["--dry-run", "--json"])).out) as { estimates: { calls: number; reasked?: number } };
    expect(again.estimates.calls).toBe(0);
    expect(again.estimates.reasked).toBeUndefined();
  });
});
