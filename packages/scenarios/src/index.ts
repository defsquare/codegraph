/**
 * `@codegraph/scenarios` — for each rule of an entry point, a run it refuses
 * and a run that succeeds (PLAN.md §32). From M32a: the targets, read from a
 * behaviour document (`targetsOf`).
 *
 * PURE COMPUTATION: it reads a `codegraph.behaviour/1` document and returns
 * values. No file, no process, no network.
 */
export * from "./model.js";
export { targetsOf } from "./targets.js";
