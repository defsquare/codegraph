import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Model } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, type CodeGraph, type EntryLayer } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import { describe, expect, it } from "vitest";
import { formatSummary, lower, parseContextsText, parseReadings, print, type LowerOptions, type Readings } from "../src/index.js";
import { agreementViolations, closureViolations, lexicalViolations, realizationViolations } from "../src/properties.js";
import { scrambled } from "./scramble.js";

/**
 * fixtures/typescript with its hand-written contexts file (`contexts.json`, beside its readings): two contexts,
 * order and pricing, one map entry. The snapshots at module and directory level, and the four properties of
 * PLAN.md §31.11 on each, closure now holding the contexts a map names and the subdomains a context models.
 */

const FIXTURE = fileURLToPath(new URL("../../../fixtures/typescript/", import.meta.url));
const TS_BOUNDARIES = fileURLToPath(new URL("./typescript.boundaries.json", import.meta.url));
const model: Model = readModelFileSync(`${FIXTURE}expected/model.jsonl`);
const graphOf = (from: Model): CodeGraph => buildGraph(loadModels(from, { sources: ["fixture"] }).union);
const readings: Readings = parseReadings(JSON.parse(readFileSync(`${FIXTURE}readings.json`, "utf8")));
const boundaries = parseBoundaries(JSON.parse(readFileSync(TS_BOUNDARIES, "utf8")));
const contexts = parseContextsText(readFileSync(`${FIXTURE}contexts.json`, "utf8"));

describe.each([
  ["model.contexts.domain", {} as LowerOptions],
  ["model.contexts.directory.domain", { level: "directory" } as LowerOptions],
])("fixtures/typescript with its contexts file: %s", (snapshotName, fold) => {
  const graph = graphOf(model);
  const options: LowerOptions = { ...fold, boundaries, contexts };
  const domain = lower(graph, readings, options);
  const text = print(domain);
  const snapshot = `${FIXTURE}expected/${snapshotName}`;

  it("lowers to its committed snapshot", () => {
    if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(snapshot, text);
    expect(existsSync(snapshot), "write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test contexts-fixture").toBe(true);
    expect(text).toBe(readFileSync(snapshot, "utf8"));
  });

  it("puts every module in the context the file names it in, none left over, and places Ordering downstream of Pricing", () => {
    expect(domain.contexts.map((context) => context.name)).toEqual(["Ordering", "Pricing"]);
    expect(domain.summary.contextsFile?.unnamed).toEqual([]);
    expect(domain.contexts[0]?.map.map((item) => [item.position, item.other, item.pattern, item.evidence.basis])).toEqual([["downstream", "Pricing", "ACL", "declared"]]);
    expect(domain.contexts[1]?.map).toEqual([]);
    expect(formatSummary(domain.summary)).toContain(
      "contexts file: 1 map entry (positions: 1 declared, 0 derived, 0 said: 0 with no import between the two, 0 with imports both ways), 0 dependencies with no entry.",
    );
  });

  it("holds the four properties", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(domain)).toEqual([]);
    const inferred = new Set<EntryLayer>(["no caller", "concept"]);
    const rows = applyBoundaries(graph, boundaries).entries.filter((row) => row.stimulus !== null);
    const dataop = lowerDataOp(graph, {
      entries: rows.filter((row) => !inferred.has(row.layer)).map((row) => row.entry),
      candidateEntries: rows.filter((row) => inferred.has(row.layer)).map((row) => row.entry),
    });
    expect(agreementViolations(domain, dataop, graph)).toEqual([]);
  });

  it("names come from names, never ids: scrambled ids print the same text", () => {
    const other = scrambled(model, readings);
    expect(print(lower(graphOf(other.model), other.readings, options))).toBe(text);
  });

  it("prints, beside the contexts, exactly what it prints without the file", () => {
    const without = print(lower(graph, readings, { ...fold, boundaries }));
    const elementsOf = (source: string): string[] => source.split("\n").filter((line) => /^\s+(aggregate|entity|value|command|query|event|error event|enum) /u.test(line)).map((line) => line.trim());
    expect(elementsOf(text).sort()).toEqual(elementsOf(without).sort());
  });
});
