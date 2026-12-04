/**
 * `@codegraph/behaviour` — what a codebase does when the outside calls it
 * (PLAN.md §27): every entry point with its ordered flow, the rules that can
 * refuse it, the structures it names and the systems it reaches, as one
 * document (`codegraph.behaviour/1`) and one page.
 *
 * PURE COMPUTATION, like `@codegraph/dataop`: it reads the analyzer's graph
 * and returns values and text. No DOM, no I/O, no provider.
 */
export * from "./model.js";
export { buildBehaviour, type BuildOptions } from "./build.js";
export { crossesStorage, reachOf, type CallStep, type Reach, type ReachVisitor, type Taken } from "./reach.js";
export { renderPage } from "./page.js";
export { PAGE_SCRIPT } from "./page-script.js";
export { PAGE_STYLE } from "./page-style.js";
