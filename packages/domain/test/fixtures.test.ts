import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Model } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, type Boundaries, type CodeGraph, type EntryLayer } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import { describe, expect, it } from "vitest";
import { lower, parseReadings, print, type LowerOptions, type Readings } from "../src/index.js";
import { agreementViolations, closureViolations, lexicalViolations, realizationViolations } from "./properties.js";

/**
 * The fixtures with their hand-written readings (PLAN.md §31.11, §31.12 M31e and M31f): the snapshots, the
 * four properties, and the two that hold the lowering to its inputs (scrambled ids; determinism). The
 * readings are a person's plausible answers for that code, not the fake client's. The TypeScript fixture
 * is lowered with a boundaries value, so that its entry points give commands and queries.
 */

const FIXTURES_DIR = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const TS_BOUNDARIES = fileURLToPath(new URL("./typescript.boundaries.json", import.meta.url));

const modelOf = (fixture: string): Model => readModelFileSync(`${FIXTURES_DIR}${fixture}/expected/model.jsonl`);
const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["fixture"] }).union);
const readingsOf = (fixture: string): Readings => parseReadings(JSON.parse(readFileSync(`${FIXTURES_DIR}${fixture}/readings.json`, "utf8")));
const boundariesOf = (fixture: string): Boundaries | undefined =>
  fixture === "typescript" ? parseBoundaries(JSON.parse(readFileSync(TS_BOUNDARIES, "utf8"))) : undefined;
const optionsOf = (fixture: string): LowerOptions => ({ boundaries: boundariesOf(fixture) });

/**
 * The same model and readings with every id replaced by a meaningless one,
 * consistently: entity ids, every reference to one in the model, the
 * readings' keys and every id a reading names. Names, kinds, anchors untouched.
 */
function scrambled(model: Model, readings: Readings): { model: Model; readings: Readings } {
  const ids = new Map<string, string>();
  // A permutation that reverses the sorted order, so every id-ordered walk changes order.
  const sorted = model.entities.map((entity) => entity.id).sort();
  sorted.forEach((id, index) => ids.set(id, `${model.lang}:scrambled/${String(sorted.length - index).padStart(6, "0")}`));
  const remap = (value: unknown, keyName: string | undefined): unknown => {
    if (typeof value === "string") return keyName === "name" ? value : (ids.get(value) ?? value);
    if (Array.isArray(value)) return value.map((item) => remap(item, keyName));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, k === "anchor" || k === "comments" || k === "signature" || k === "at" ? v : remap(v, k)]),
      );
    }
    return value;
  };
  const remapped = new Map([...readings].map(([id, reading]) => [ids.get(id) ?? id, remap(reading, undefined) as typeof reading]));
  return { model: remap(model, undefined) as Model, readings: remapped };
}

describe.each(["java", "typescript"])("fixtures/%s", (fixture) => {
  const model = modelOf(fixture);
  const graph = graphOf(model);
  const readings = readingsOf(fixture);
  const lowered = lower(graph, readings, optionsOf(fixture));
  const text = print(lowered);
  const snapshot = `${FIXTURES_DIR}${fixture}/expected/model.domain`;

  /**
   * `fixtures/<lang>/expected/model.domain`, byte for byte. A change to the lowering shows in review as the lines
   * it moved. `CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures` rewrites it; read the diff.
   */
  it("lowers to its committed snapshot", () => {
    if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(snapshot, text);
    expect(existsSync(snapshot), "write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures").toBe(true);
    expect(text).toBe(readFileSync(snapshot, "utf8"));
  });

  it("reads every struct and module the Data & Operation model lowers, and names no id the model lacks", () => {
    const dataop = lowerDataOp(graph);
    const units = [...dataop.modules.map((module) => module.entity), ...dataop.modules.flatMap((module) => module.structs.map((struct) => struct.entity))];
    expect(units.filter((id) => !readings.has(id))).toEqual([]);
    expect([...readings.keys()].filter((id) => !graph.has(id))).toEqual([]);
    expect(lowered.summary.notLowered["reading of an id the model does not hold"]).toBeUndefined();
  });

  it("1, lexical: every token lexes, braces balance, the text parses with no keyword or non-bare name printed bare", () => {
    expect(lexicalViolations(text)).toEqual([]);
  });

  it("2, closure: every name referenced is declared in the text or is a primitive", () => {
    expect(closureViolations(text)).toEqual([]);
  });

  it("3, realization: every element and clause carries a code entity and a basis", () => {
    expect(realizationViolations(lowered)).toEqual([]);
  });

  it("4, agreement with the Data & Operation model: fields, raising, owners by rule 2", () => {
    const boundaries = boundariesOf(fixture);
    const dataop = boundaries === undefined ? lowerDataOp(graph) : lowerDataOp(graph, entriesOf(graph, boundaries));
    expect(agreementViolations(lowered, dataop, graph)).toEqual([]);
  });

  it("is deterministic: two runs print the same bytes", () => {
    expect(print(lower(graphOf(modelOf(fixture)), readingsOf(fixture), optionsOf(fixture)))).toBe(text);
  });

  it("names come from names, never ids: a model and readings whose ids are scrambled print the same text", () => {
    const other = scrambled(model, readings);
    expect(other.model.entities.some((entity) => entity.id.includes("scrambled"))).toBe(true);
    expect([...other.readings.keys()].every((id) => id.includes("scrambled"))).toBe(true);
    expect(print(lower(graphOf(other.model), other.readings, optionsOf(fixture)))).toBe(text);
  });
});

describe("what each fixture is pinned on", () => {
  it("java: an aggregate with a contained entity, a value, a repository, a service, a type answered notDomain, a low-confidence concept, a precondition raising an error event", () => {
    const lowered = lower(graphOf(modelOf("java")), readingsOf("java"));
    const elements = lowered.contexts.flatMap((context) => context.modules.flatMap((module) => module.elements));
    expect(elements.some((element) => element.kind === "aggregate" && element.contains.length > 0)).toBe(true);
    expect(elements.some((element) => element.kind === "value")).toBe(true);
    expect(elements.some((element) => element.kind === "repository" && element.repositoryFor !== undefined)).toBe(true);
    expect(elements.some((element) => element.kind.endsWith("service"))).toBe(true);
    expect(lowered.summary.notLowered["type answered notDomain"] ?? 0).toBeGreaterThan(0);
    expect(lowered.summary.findings["candidate-concept"] ?? 0).toBeGreaterThan(0);
    expect(elements.some((element) => element.operations.some((op) => op.preconditions.some((item) => item.raising !== undefined)))).toBe(true);
  });

  it("typescript: owners by rule 1 and 4, rule 5's finding, implied commands and queries, an entry with no reading", () => {
    const lowered = lower(graphOf(modelOf("typescript")), readingsOf("typescript"), optionsOf("typescript"));
    expect(lowered.summary.owners["rule 1"]).toBeGreaterThan(0);
    expect(lowered.summary.owners["rule 4"]).toBeGreaterThan(0);
    expect(lowered.summary.findings["unowned-operation"] ?? 0).toBeGreaterThan(0);
    expect(lowered.summary.findings["implied-command"] ?? 0).toBeGreaterThan(0);
    expect(lowered.summary.findings["implied-query"] ?? 0).toBeGreaterThan(0);
    expect(lowered.summary.implied.commands).toBeGreaterThan(0);
    expect(lowered.summary.implied.queries).toBeGreaterThan(0);
    expect(lowered.summary.notLowered["entry point: no reading of its own"] ?? 0).toBeGreaterThan(0);
  });
});

/** The entries dataop is handed when the lowering is given a boundaries value: the same as `lower` hands it. */
function entriesOf(graph: CodeGraph, boundaries: Boundaries): { entries: string[]; candidateEntries: string[] } {
  const inferred = new Set<EntryLayer>(["no caller", "concept"]);
  const rows = applyBoundaries(graph, boundaries).entries.filter((row) => row.stimulus !== null);
  return { entries: rows.filter((row) => !inferred.has(row.layer)).map((row) => row.entry), candidateEntries: rows.filter((row) => inferred.has(row.layer)).map((row) => row.entry) };
}
