/**
 * `@codegraph/domain` — a code graph and explain's readings lowered into a
 * Specy domain model (`.domain`) at the `observed` level (PLAN.md §31.7).
 *
 * PURE COMPUTATION, like `@codegraph/dataop`, which it builds on: it reads
 * the analyzer's graph and the readings it is handed, and returns text. No
 * DOM, no I/O, no store, no provider. `lower` builds the value, `print` writes
 * it, `formatSummary` says what was and was not lowered, `parseReadings` reads
 * a readings document, `parseContexts` a contexts file (§31.8).
 */
export * from "./model.js";
export * from "./readings.js";
export * from "./contexts.js";
export * from "./propose.js";
export * from "./names.js";
export * from "./type-tables.js";
export { lower, DomainError, DEFAULT_MIN_CONFIDENCE, type LowerOptions, type DomainLevel } from "./lower.js";
export { print, printType, headerLines, ADDITIONS, BASIS_SENTENCE, ADDITIONS_SENTENCE } from "./print.js";
export { formatSummary, summarize, type Tally } from "./summary.js";
export { compareText } from "./keys.js";
