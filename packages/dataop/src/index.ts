/**
 * `@codegraph/dataop` — a code graph lowered into a Specy Data & Operation
 * model (`.dataop`) at the `observed` level (PLAN.md §26).
 *
 * PURE COMPUTATION, like `@codegraph/city` and `@codegraph/vocabulary`: it
 * reads the analyzer's graph and returns text. No DOM, no I/O, no provider.
 * `lower` builds the value, `print` writes it, `formatSummary` says what was
 * and was not lowered.
 */
export * from "./model.js";
export * from "./names.js";
export * from "./type-tables.js";
export { lower, defaultModelName, receiverKinds, DataOpError, type LowerOptions } from "./lower.js";
export { print, printType, headerLines, receiverSentence, typeSentence, RECEIVER_FALLBACK, STANDALONE_SENTENCE } from "./print.js";
export { summarize, formatSummary, type LoweringTally } from "./summary.js";
export { compareText, qnameKey, refKey, typeKey } from "./keys.js";
