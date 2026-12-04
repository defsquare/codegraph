import { selectorToJson, type Boundaries, type ConceptProjection, type Selector } from "@codegraph/analyzer";
import {
  DEFAULT_WALK_DEFINITION,
  EXPLAIN_WALK_DEFINITION,
  INSIGHTS_GENERATOR,
  WALK_PROMPT_VERSION,
  WALK_COMPLETION_TOKENS_PER_BLOCK,
  WALK_DEFINITION_KIND,
  WALK_RECORDS_KIND,
  answerDigestOf,
  compileDefinition,
  insightsStorePathFor,
  parseWalkDefinition,
  walkRecords,
  walkSidecarPathFor,
  type CompiledWalk,
  type JsonValue,
  type WalkDefinition,
  type WalkRecordsHeader,
} from "@codegraph/insights";
import { DEFAULT_TERMS, type WalkOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, outLine, type IoSink } from "../io.js";
import { boundariesFor } from "./boundaries-reports.js";
import { conceptsFor } from "./concepts.js";
import { asUsageError, instructionsOf, readJson, realInputFs, textOf, type InputFs } from "./walk-input.js";
import type { RunWords, WalkRun, WalkSeam } from "./walk-run.js";

/**
 * `codegraph walk [model.jsonl] [--walk FILE|explain] [--prompt TEXT] [--include SEL]… [--name N] …`
 *
 * A WALK OF THE USER'S (PLAN.md §22): a `codegraph.walk/1` definition — a file,
 * the default one, or the flags alone — compiled into a spec and a selection
 * and run by the runner explain runs on, into the walk's OWN store
 * (`<model>.N.walk.db`) and side-car. `--walk explain` runs the built-in on
 * explain's store, as `codegraph explain` would, with this command's kinds.
 *
 * A FLAG REPLACES THE FILE'S KEY, AND THE RESULT IS WHAT IS DIGESTED: every
 * flag is folded into the definition's JSON before it is parsed, so an
 * override is validated with a path like any key of the file, and the digest
 * the store records is the effective definition's.
 *
 * THE RUNNER IS LOADED LAST: printing a definition, and refusing one, read no
 * model and need no provider, so they never pay for the provider SDK.
 */

/** A walk's `--json` kinds (PLAN.md §22.5): `walk: { name, version, digest }` rides on each. */
export const WALK_KINDS = {
  plan: "codegraph.walkPlan/1",
  estimate: "codegraph.walkEstimate/1",
  summary: "codegraph.walkSummary/1",
} as const;

/** `seam` undefined: the real one, made once the runner is loaded. */
export async function walkCommand(options: WalkOptions, io: IoSink, seam?: WalkSeam): Promise<ExitCode> {
  if (options.printDefinition !== undefined) {
    outLine(io, JSON.stringify(options.printDefinition === "explain" ? EXPLAIN_WALK_DEFINITION : DEFAULT_WALK_DEFINITION, null, 2));
    return EXIT.OK;
  }
  if (options.walk === "explain") {
    const [{ explainRun }, runner] = await Promise.all([import("./explain.js"), import("./walk-run.js")]);
    const used = seam ?? runner.realSeam();
    const as = { kinds: WALK_KINDS, words: { command: "walk", planTitle: "walk plan (explain)", estimateTitle: "walk estimate (explain)" }, identity: true } as const;
    return runner.runWalk(options, explainRun({ ...options, scope: [], terms: DEFAULT_TERMS, walkFile: undefined }, used, as, (line) => errLine(io, line)), io, used);
  }
  const fs = seam?.fs ?? realInputFs();
  const definition = effectiveDefinition(options, fs);
  const selectors = definitionSelectors(definition);
  const given = boundariesFor(selectors, options.boundaries, options.walk ?? "the default definition with these flags", fs);
  const boundaries = given.selectors;
  const concepts = conceptsFor(selectors, boundaries, options.models[0] ?? "", options.insights, (line) => errLine(io, line));
  const run = { ...definedRun(compileDefinition(definition, boundaries === undefined ? {} : { boundaries }), options, boundaries, concepts), entriesOnly: given.entriesOnly, noBoundaries: options.noBoundaries };
  const runner = await import("./walk-run.js");
  return runner.runWalk(options, run, io, seam ?? runner.realSeam());
}

/** The flags a definition key is replaced by, by the key's path: what a fault at that path is reported as coming from. */
type Folded = Map<string, string>;

const isObject = (value: unknown): value is Record<string, JsonValue> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * `value` at `path` of `json`, made as it goes. A step through something that is not an object is left alone:
 * the file's own fault there is the one to report, and the parser reports it with its path.
 */
function fold(json: Record<string, JsonValue>, path: readonly string[], value: JsonValue | undefined, flag: string, folded: Folded): void {
  if (value === undefined) return;
  let at: Record<string, JsonValue> = json;
  for (const key of path.slice(0, -1)) {
    const next = at[key] ?? {};
    if (!isObject(next)) return;
    at = at[key] = { ...next };
  }
  at[path[path.length - 1] as string] = value;
  folded.set(path.join("."), flag);
}

/**
 * `--levels` without `directory` on a file that names it: the directory's task and fields leave with the level. Unnamed,
 * the level has no unit to ask, and the definition refuses its keys; a flag narrows a file, it never invalidates one.
 */
function dropDirectoryKeys(json: Record<string, JsonValue>): void {
  for (const [outer, inner] of [["prompt", "task"], ["answer", "fields"]] as const) {
    const holder = json[outer];
    if (!isObject(holder) || !isObject(holder[inner]) || !("directory" in holder[inner])) continue;
    const { directory: _dropped, ...kept } = holder[inner];
    json[outer] = { ...holder, [inner]: kept };
  }
}

/** Several terms are any of them; one is itself (as a file would spell it). */
function selectorJson(selectors: readonly Selector[]): JsonValue | undefined {
  if (selectors.length === 0) return undefined;
  const [only] = selectors;
  return (selectors.length === 1 && only !== undefined ? selectorToJson(only) : { any: selectors.map((selector) => selectorToJson(selector)) }) as JsonValue;
}

/** The definition the walk runs: the file's (or the default), every flag folded over its key, then parsed whole. */
export function effectiveDefinition(options: WalkOptions, fs: InputFs): WalkDefinition {
  const origin = options.walk ?? "the default definition with these flags";
  const raw = options.walk === undefined ? { kind: WALK_DEFINITION_KIND } : readJson(fs, options.walk, "--walk");
  const folded: Folded = new Map();
  const json: unknown = isObject(raw) ? { ...raw } : raw;
  if (isObject(json)) {
    fold(json, ["name"], options.name, "--name", folded);
    const task = options.prompt ?? (options.promptFile === undefined ? undefined : textOf(fs, options.promptFile, "--prompt-file"));
    fold(json, ["prompt", "task"], task, options.prompt === undefined ? "--prompt-file" : "--prompt", folded);
    fold(json, ["prompt", "instructions"], instructionsOf(options.instructions, fs), "--instructions", folded);
    fold(json, ["select"], selectorJson(options.include), "--include", folded);
    fold(json, ["exclude"], selectorJson(options.exclude), "--exclude", folded);
    fold(json, ["levels"], options.levels === undefined ? undefined : [...options.levels], "--levels", folded);
    if (options.levels !== undefined && !options.levels.includes("directory")) dropDirectoryKeys(json);
    fold(json, ["closure"], options.closure, "--closure", folded);
    fold(json, ["roots"], options.roots === undefined ? undefined : typeof options.roots === "string" ? options.roots : (selectorToJson(options.roots) as JsonValue), "--roots", folded);
    fold(json, ["reach", "maxDepth"], options.maxDepth, "--max-depth", folded);
    fold(json, ["reach", "via"], options.via, "--via", folded);
    if (json["roots"] === undefined && (options.maxDepth !== undefined || options.via !== undefined)) {
      throw new UsageError(
        `${options.maxDepth !== undefined ? "--max-depth" : "--via"} bounds the distance from roots, and ${options.walk === undefined ? "none is given" : `${options.walk} names none`}`,
        "Add --roots SEL|entries|sources (or roots in the --walk file): the distance is measured from them.",
      );
    }
    fold(json, ["context", "depth"], options.typed.depth, "--depth", folded);
    fold(json, ["context", "maxLines"], options.typed.maxLines, "--max-lines", folded);
    fold(json, ["direction"], options.direction, "--direction", folded);
    fold(json, ["layering"], options.layering, "--layering", folded);
    fold(json, ["context", "maxDependents"], options.maxDependents, "--max-dependents", folded);
    fold(json, ["context", "quotes"], options.quotes, "--quotes", folded);
    // The section is on unless turned off: the flag only turns it off; without it, the definition's key stands.
    fold(json, ["context", "directories"], options.noDirectories ? false : undefined, "--no-directories", folded);
  }
  try {
    return parseWalkDefinition(json);
  } catch (error) {
    throw asUsageError(error, origin, folded);
  }
}

/** Every selector a definition holds, by where it sits: what a boundaries file is checked against. */
function definitionSelectors(definition: WalkDefinition): readonly (readonly [string, Selector])[] {
  const { roots } = definition;
  return [
    ...(definition.select === undefined ? [] : [["select", definition.select] as const]),
    ...(definition.exclude === undefined ? [] : [["exclude", definition.exclude] as const]),
    ...(roots === undefined || roots === "sources" ? [] : [["roots", roots === "entries" ? ({ type: "entry" } as const) : roots] as const]),
    ...definition.prompt.entities.map((entry, i) => [`prompt.entities[${i}].select`, entry.select] as const),
  ];
}

/** A defined walk, as the runner runs it: its own store and kinds, its selection always, its completion the measured table's. */
function definedRun(compiled: CompiledWalk, options: WalkOptions, boundaries: Boundaries | undefined, concepts: ConceptProjection | undefined): WalkRun {
  const format = walkRecords(compiled);
  const out = options.out ?? walkSidecarPathFor(options.models[0] ?? "model.jsonl", compiled.name);
  const words: RunWords = {
    command: "walk",
    planTitle: `walk plan (${compiled.name})`,
    estimateTitle: `walk estimate (${compiled.name})`,
    store: `store of the walk "${compiled.name}"`,
    sidecar: `.${compiled.name}.walk.jsonl`,
    answered: "answered",
    keepBoth: "--name OTHER keeps both",
  };
  const answerDigest = answerDigestOf(compiled.answer);
  return {
    words,
    out,
    storePath: insightsStorePathFor(out),
    format,
    kinds: WALK_KINDS,
    identity: { name: compiled.name, version: compiled.version, digest: compiled.digest },
    context: {
      depth: compiled.context.depth,
      maxLines: compiled.context.maxLines,
      ...(compiled.context.members === true ? { members: true } : {}),
      ...(compiled.context.directories === false ? {} : { directories: true }),
    },
    levels: compiled.selection.levels,
    terms: DEFAULT_TERMS,
    priced: true,
    priceInJson: true,
    completion: outputAssumption(compiled.selection.levels.includes("directory")),
    journal: false,
    boundaries,
    ...(concepts === undefined ? {} : { concepts }),
    down: compiled.down,
    quotes: compiled.quotes,
    spec: (env) => compiled.spec(env),
    selection: () => compiled.selection,
    header: (run): WalkRecordsHeader => ({
      t: "header",
      kind: WALK_RECORDS_KIND,
      walk: { name: compiled.name, version: compiled.version, digest: compiled.digest, answerDigest, ...(compiled.direction === "down" ? { direction: "down" as const } : {}) },
      generatedBy: INSIGHTS_GENERATOR,
      promptVersion: WALK_PROMPT_VERSION,
      models: { leaf: run.models.leaf, rollup: run.models.rollup },
      ...(run.provider === undefined ? {} : { provider: run.provider }),
      depth: run.depth,
      source: { paths: [...run.paths], langs: [...run.langs], view: { name: run.view.name, filters: [...run.view.filters] } },
      ...(run.entries === undefined ? {} : { entries: { count: run.entries.count, digest: run.entries.digest } }),
    }),
  };
}

/** What a defined walk's output figure assumes, from the table it is computed with; nothing measured a declared field. */
function outputAssumption(directories: boolean): string {
  const { operation, type } = WALK_COMPLETION_TOKENS_PER_BLOCK;
  const unmeasured = directories ? "no module nor directory was measured, each takes the type's figure" : "no module was measured, it takes the type's figure";
  return `operation ${operation}, type ${type} tokens per block asked for (sonnet through claude-code, on a walk that declares no field: declared fields add to it; ${unmeasured})`;
}
