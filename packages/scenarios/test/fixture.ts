import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Model } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, parseTerm, type Boundaries } from "@codegraph/analyzer";
import { buildBehaviour, type BehaviourDocument } from "@codegraph/behaviour";
import { lower, parseReadings, type DomainModel } from "@codegraph/domain";

/**
 * `fixtures/scenarios`: a small TypeScript corpus written for this package
 * (its README says what each rule is there for), extracted by
 * `codegraph-typescript`, with the boundaries file that classifies its
 * declared operations and files `Storage` as a database.
 */
const FIXTURE = fileURLToPath(new URL("../../../fixtures/scenarios/", import.meta.url));

export const MODEL: Model = readModelFileSync(`${FIXTURE}expected/model.jsonl`);
export const BOUNDARIES: Boundaries = parseBoundaries(JSON.parse(readFileSync(`${FIXTURE}boundaries.json`, "utf8")) as unknown);

/** The behaviour document of a model of the fixture, built as `codegraph behaviour` builds it. */
export function behaviourOf(model: Model = MODEL, exclude: readonly string[] = ["file:test/**"]): BehaviourDocument {
  const graph = buildGraph(loadModels(model, { sources: ["fixture"] }).union);
  return buildBehaviour(graph, applyBoundaries(graph, BOUNDARIES), {
    name: model.root,
    producer: `${model.extractor.name} ${model.extractor.version}`,
    exclude: exclude.map((text) => ({ text, selector: parseTerm(text) })),
  });
}

export const COMPLETE = "ts:app%2Froutes.ts/routes#11:13";
export const SERVICE = "ts:app%2Fservice.ts/complete";
export const SHIP = "ts:shipping%2Froutes.ts/shippingRoutes#11:13";

/** One of the fixture's hand-written documents (`refusals.json`, `twin.json`, `readings.json`), as a JSON value. */
export const json = (name: string): unknown => JSON.parse(readFileSync(`${FIXTURE}${name}`, "utf8")) as unknown;

/** The domain model `codegraph domain` lowers from the fixture's readings, with its boundaries file. */
export function loweredOf(model: Model = MODEL): DomainModel {
  const graph = buildGraph(loadModels(model, { sources: ["fixture"] }).union);
  return lower(graph, parseReadings(json("readings.json")), { boundaries: BOUNDARIES });
}
