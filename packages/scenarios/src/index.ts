/**
 * `@codegraph/scenarios` — for each rule of an entry point, a run it refuses
 * and a run that succeeds (PLAN.md §32). From M32a: the targets, read from a
 * behaviour document (`targetsOf`). From M32b: the join of each target to the
 * refusals of a domain model (`joinOf`), read from the lowered model
 * (`refusalsOfDomain`) or from a refusals document through a twin document
 * (`parseRefusals`, `parseTwin`).
 *
 * PURE COMPUTATION: it reads documents and values it is handed and returns
 * values. No file, no process, no network.
 */
export * from "./model.js";
export { targetsOf } from "./targets.js";
export { joinOf, describeRefusal } from "./join.js";
export { parseRefusals, parseTwin, JoinDocumentError, REFUSALS_KIND } from "./documents.js";
export { refusalsOfDomain } from "./lowered.js";
