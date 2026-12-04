import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readModelFileSync } from "@codegraph/core";
import { buildGraph, identityView, loadModels } from "@codegraph/analyzer";
import type { Readings } from "@codegraph/domain";
import {
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_METAMODEL,
  PROMPT_VERSION,
  encodeInsightsToString,
  type EntriesStamp,
  type InsightRecord,
  type InsightsHeader,
} from "@codegraph/insights";
import { run } from "../src/main.js";
import { captureIo } from "../src/io.js";

/**
 * A store built from READINGS, with no provider: each reading turned back into the prompt-3 record explain would
 * have written (its block, its level, its origin), a kind-2 side-car around them, imported the way a person
 * imports one (`codegraph explain <model> --import FILE --yes`). What `codegraph domain` then reads.
 */

export const FIXTURES = new URL("../../../fixtures/", import.meta.url);
const FP = "0".repeat(64);

/** The records of a readings map: one prompt-3 record per reading, its kind the entity's. */
export function recordsFromReadings(readings: Readings, kindOf: (id: string) => string): InsightRecord[] {
  return [...readings].map(([id, reading]) => {
    const { level, origin, ...block } = reading as unknown as Record<string, unknown> & { level: string; origin?: string };
    return { t: "i", id, level, kind: kindOf(id), origin: origin ?? "llm", prompt: "3", block, fingerprint: FP } as unknown as InsightRecord;
  });
}

/** A kind-2 side-car of explain holding `records`, its header stamped with `entries` when given. */
export function sidecarOf(records: readonly InsightRecord[], lang: string, entries?: EntriesStamp): string {
  const header: InsightsHeader = {
    t: "header",
    kind: INSIGHTS_KIND,
    generatedBy: INSIGHTS_GENERATOR,
    promptVersion: PROMPT_VERSION,
    metamodel: INSIGHTS_METAMODEL,
    models: { leaf: "hand/written", rollup: "hand/written" },
    depth: 1,
    source: { paths: ["model.jsonl"], langs: [lang], view: { name: identityView.descriptor.name, filters: [...identityView.descriptor.filters] } },
    ...(entries === undefined ? {} : { entries }),
  };
  const eof = {
    t: "eof" as const,
    counts: { records: records.length, llm: records.length, template: 0, reused: 0, failed: 0 },
    usage: { promptTokens: 0, completionTokens: 0 },
    generatedAt: "2026-12-04T00:00:00.000Z",
  };
  return encodeInsightsToString(header, records, eof);
}

/** A scratch directory holding a copy of the fixture's model, as `model.jsonl`. */
export function scratchModel(fixture: string): { readonly dir: string; readonly model: string } {
  const dir = mkdtempSync(join(tmpdir(), `codegraph-domain-${fixture}-`));
  const model = join(dir, "model.jsonl");
  copyFileSync(new URL(`${fixture}/expected/model.jsonl`, FIXTURES), model);
  return { dir, model };
}

/** The entity kinds of a model file, for the records' `kind`. */
export function kindsOf(model: string): (id: string) => string {
  const graph = buildGraph(loadModels(readModelFileSync(model), { sources: ["model"] }).union);
  return (id) => graph.entity(id)?.kind ?? "unknown";
}

/** Import a side-car's text into the store beside `model`, through the command a person runs. */
export async function importSidecar(model: string, text: string, name = "import.insights.jsonl"): Promise<void> {
  const path = join(model, "..", name);
  writeFileSync(path, text);
  const io = captureIo();
  const code = await run(["explain", model, "--import", path, "--yes"], io);
  if (code !== 0) throw new Error(`explain --import failed (${code}): ${io.stderr()}`);
}

/** Import a side-car FILE as it is (a prompt-2 fixture of insights). */
export async function importFile(model: string, file: URL): Promise<void> {
  await importSidecar(model, readFileSync(file, "utf8"), "given.insights.jsonl");
}
