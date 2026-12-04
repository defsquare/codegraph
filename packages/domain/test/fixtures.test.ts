import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Model } from "@codegraph/core";
import { buildGraph, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import { describe, expect, it } from "vitest";
import { lower, parseReadings, print, type Readings } from "../src/index.js";
import { closureViolations, lexicalViolations, realizationViolations } from "./properties.js";

/**
 * The Java fixture with its hand-written readings (PLAN.md §31.11, §31.12
 * M31e): the snapshot, the three properties, and the two that hold the
 * lowering to its inputs (scrambled ids; determinism). The readings are a
 * person's plausible answers for that code, not the fake client's.
 */

const FIXTURES_DIR = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const MODEL = `${FIXTURES_DIR}java/expected/model.jsonl`;
const READINGS = `${FIXTURES_DIR}java/readings.json`;
const SNAPSHOT = `${FIXTURES_DIR}java/expected/model.domain`;

const modelOf = (): Model => readModelFileSync(MODEL);
const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["fixture"] }).union);
const readingsOf = (): Readings => parseReadings(JSON.parse(readFileSync(READINGS, "utf8")));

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

const model = modelOf();
const graph = graphOf(model);
const readings = readingsOf();
const lowered = lower(graph, readings);
const text = print(lowered);

/**
 * `fixtures/java/expected/model.domain`, byte for byte. A change to the lowering shows in review as the lines it
 * moved. `CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures` rewrites it; read the diff.
 */
it("fixtures/java lowers to its committed snapshot", () => {
  if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(SNAPSHOT, text);
  expect(existsSync(SNAPSHOT), "write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures").toBe(true);
  expect(text).toBe(readFileSync(SNAPSHOT, "utf8"));
});

describe("fixtures/java/readings.json", () => {
  it("reads every struct and module the Data & Operation model lowers, and names no id the model lacks", () => {
    const dataop = lowerDataOp(graph);
    const units = [...dataop.modules.map((module) => module.entity), ...dataop.modules.flatMap((module) => module.structs.map((struct) => struct.entity))];
    expect(units.filter((id) => !readings.has(id))).toEqual([]);
    expect([...readings.keys()].filter((id) => !graph.has(id))).toEqual([]);
    expect(lowered.summary.notLowered["reading of an id the model does not hold"]).toBeUndefined();
  });

  it("holds what the step is pinned on: an aggregate with a contained entity, a value, a repository, a service, a type answered notDomain, a low-confidence concept", () => {
    const elements = lowered.contexts.flatMap((context) => context.modules.flatMap((module) => module.elements));
    expect(elements.some((element) => element.kind === "aggregate" && element.contains.length > 0)).toBe(true);
    expect(elements.some((element) => element.kind === "value")).toBe(true);
    expect(elements.some((element) => element.kind === "repository" && element.repositoryFor !== undefined)).toBe(true);
    expect(elements.some((element) => element.kind.endsWith("service"))).toBe(true);
    expect(lowered.summary.notLowered["type answered notDomain"] ?? 0).toBeGreaterThan(0);
    expect(lowered.summary.findings["candidate-concept"] ?? 0).toBeGreaterThan(0);
  });
});

describe("fixtures/java", () => {
  it("1, lexical: every token lexes, braces balance, the text parses with no keyword or non-bare name printed bare", () => {
    expect(lexicalViolations(text)).toEqual([]);
  });

  it("2, closure: every name referenced is declared in the text or is a primitive", () => {
    expect(closureViolations(text)).toEqual([]);
  });

  it("3, realization: every element and clause carries a code entity and a basis", () => {
    expect(realizationViolations(lowered)).toEqual([]);
  });

  it("is deterministic: two runs print the same bytes", () => {
    expect(print(lower(graphOf(modelOf()), readingsOf()))).toBe(text);
  });

  it("names come from names, never ids: a model and readings whose ids are scrambled print the same text", () => {
    const other = scrambled(model, readings);
    expect(other.model.entities.some((entity) => entity.id.includes("scrambled"))).toBe(true);
    expect([...other.readings.keys()].every((id) => id.includes("scrambled"))).toBe(true);
    expect(print(lower(graphOf(other.model), other.readings))).toBe(text);
  });
});
