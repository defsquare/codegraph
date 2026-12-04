import {
  COMPLETION_TOKENS_PER_BLOCK,
  COMPLETION_TOKENS_PER_GLOSSARY_ENTRY,
  COMPLETION_TOKENS_PER_RULE,
  RULES_PER_UNMEASURED_OPERATION,
  COMPLETION_TOKENS_PER_WORD,
  EXPLAIN_WALK,
  explainWithRules,
  EXPLAIN_WALK_NAME,
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_METAMODEL,
  BASE_LEVELS,
  PROMPT_VERSION,
  customizeExplain,
  explainRecords,
  explainWalkIdentity,
  insightsStorePathFor,
  parseExplainFile,
  type EntityInstruction,
  type ExplainFile,
  type InsightsHeader,
  type ReachBound,
  type RootsSpec,
  type Selection,
  type WalkIdentity,
  UNBOUNDED_REACH,
} from "@codegraph/insights";
import { boundariesFor } from "./boundaries-reports.js";
import { conceptsFor } from "./concepts.js";
import type { Selector } from "@codegraph/analyzer";
import type { ExplainOptions, RunFlags, SelectionFlags } from "../args.js";
import { UsageError, type ExitCode } from "../exit.js";
import { errLine, type IoSink } from "../io.js";
import { sidecarPathFor } from "../insights-paths.js";
import { asUsageError, instructionsOf, readJson } from "./walk-input.js";
import { realSeam, runWalk, type HeaderInputs, type RunWords, type WalkRun, type WalkSeam } from "./walk-run.js";

/**
 * `codegraph explain [model.jsonl] [--src DIR] [--out FILE] [--model SLUG] …`
 *
 * THE BUILT-IN WALK (PLAN.md §22): the Specy question asked of every unit,
 * bottom-up, into `<model>.insights.db` and its side-car. This file says only
 * what is explain's — its spec and how it may be customized, its defaults, its
 * store path, its header, its JSON kinds and its words; the run itself is the
 * shared runner's (walk-run.ts), the one `codegraph walk` runs on too.
 *
 * CUSTOMIZED, IT STAYS EXPLAIN: `--instructions`, the selection flags and
 * `--walk FILE` (a definition that may not change the task nor the answer)
 * add to its prompt or narrow what it asks; its kind, its store and its
 * blocks are explain's. With nothing to carry, the spec is explain's default
 * (`explainWithRules`: `EXPLAIN_WALK` plus the rules of an asked operation,
 * PLAN.md §30) and the header gains no key; `--no-rules` asks `EXPLAIN_WALK`
 * itself, whose prompts, schemas and hashes are those of before.
 */

export type { WalkFs as ExplainFs, WalkSeam as ExplainSeam, WalkStores as ExplainStores } from "./walk-run.js";
export { estimatedCost, realSeam } from "./walk-run.js";
export { sidecarPathFor };

/** Explain's `--json` kinds: they keep their names and bytes (PLAN.md §22.5). */
export const EXPLAIN_KINDS = {
  plan: "codegraph.explainPlan/1",
  estimate: "codegraph.explainEstimate/1",
  summary: "codegraph.explainSummary/1",
} as const;

const EXPLAIN_WORDS: RunWords = {
  command: "explain",
  planTitle: "explain plan",
  estimateTitle: "explain estimate",
  store: "insights store",
  sidecar: ".insights.jsonl",
  answered: "explained",
  keepBoth: "--out FILE keeps both",
};

/** What customizes explain, from `explain`'s flags or from `walk --walk explain`'s. */
export type ExplainInputs = Pick<RunFlags, "models" | "out" | "typed" | "noDirectories"> &
  SelectionFlags &
  Pick<ExplainOptions, "scope" | "terms" | "instructions" | "walkFile"> &
  Partial<Pick<ExplainOptions, "noRules">>;

/** How a command other than explain presents explain's run: its kinds and titles (`walk --walk explain`). */
export interface ExplainAs {
  readonly kinds: WalkRun["kinds"];
  readonly words: Pick<RunWords, "command" | "planTitle" | "estimateTitle">;
  /** Whether a customized explain's identity rides on the JSON documents (a walk's do; explain's keep their bytes). */
  readonly identity: boolean;
}

/**
 * Explain, as the runner runs it. A flag replaces the `--walk` file's key (PLAN.md §22.5); `--scope a,b` is
 * `--include id:a --include id:b`, compiled like any include under the walk's resolved view.
 */
export function explainRun(inputs: ExplainInputs, seam: WalkSeam, as?: ExplainAs, note: (line: string) => void = () => {}): WalkRun {
  const file = inputs.walkFile === undefined ? undefined : explainFileOf(inputs.walkFile, seam);
  const flagInstructions = instructionsOf(inputs.instructions, seam.fs);
  // Shown unless turned off, by the flag or the --walk file: off, explain is customized and its header says so.
  const hidden = inputs.noDirectories || file?.context.directories === false;
  // Asked unless turned off, by the flag or the --walk file (PLAN §30.2): off, explain asks what it asked before and its header says so.
  const ruled = inputs.noRules !== true && file?.rules !== false;
  const customization: { readonly instructions: string; readonly entities: readonly EntityInstruction[]; readonly directories?: false; readonly rules?: false } = {
    instructions: flagInstructions ?? file?.customization.instructions ?? "",
    entities: file?.customization.entities ?? [],
    ...(hidden ? { directories: false } : {}),
    ...(ruled ? {} : { rules: false }),
  };
  let identity: WalkIdentity | undefined;
  try {
    identity = explainWalkIdentity(customization);
  } catch (error) {
    throw asUsageError(error, inputs.walkFile ?? "explain's customization", new Map([["prompt.instructions", "--instructions"]]));
  }
  const format = explainRecords(identity);
  const out = inputs.out ?? sidecarPathFor(inputs.models[0] ?? "model.jsonl");

  const scoped = inputs.scope.map((id): Selector => ({ type: "id", id }));
  const include = scoped.length + inputs.include.length > 0 ? [...scoped, ...inputs.include] : (file?.selection.include ?? []);
  const exclude = inputs.exclude.length > 0 ? inputs.exclude : (file?.selection.exclude ?? []);
  const levels = inputs.levels ?? file?.selection.levels ?? BASE_LEVELS;
  const closure = inputs.closure ?? file?.selection.closure ?? "none";
  // A flag replaces its key of the file: --roots the roots, --max-depth and --via the bound's two halves.
  const roots: RootsSpec | undefined = inputs.roots ?? file?.selection.roots;
  if (roots === undefined && (inputs.maxDepth !== undefined || inputs.via !== undefined)) {
    throw new UsageError(
      `${inputs.maxDepth !== undefined ? "--max-depth" : "--via"} bounds the distance from roots, and there are none`,
      "Add --roots SEL|entries|sources (or roots in the --walk file): the distance is measured from them.",
    );
  }
  const reach: ReachBound | undefined =
    roots === undefined ? undefined : { maxDepth: inputs.maxDepth ?? file?.selection.reach?.maxDepth, via: inputs.via ?? file?.selection.reach?.via ?? UNBOUNDED_REACH.via };
  const selectors: (readonly [string, Selector])[] = [
    ...include.map((selector) => ["--include", selector] as const),
    ...exclude.map((selector) => ["--exclude", selector] as const),
    ...(roots === undefined || roots === "sources" ? [] : [["--roots", roots === "entries" ? ({ type: "entry" } as const) : roots] as const]),
    ...customization.entities.map((entry, i) => [`prompt.entities[${i}].select`, entry.select] as const),
  ];
  const given = boundariesFor(selectors, inputs.boundaries, inputs.walkFile ?? "explain", seam.fs);
  const boundaries = given.selectors;
  const concepts = conceptsFor(selectors, boundaries, inputs.models[0] ?? "", inputs.insights, note);
  // Only the selection inputs `--scope` did not have are priced: `--scope` alone prints what it always printed.
  const priced = inputs.include.length > 0 || inputs.exclude.length > 0 || inputs.levels !== undefined || inputs.closure !== undefined || roots !== undefined || file !== undefined;

  return {
    words: { ...EXPLAIN_WORDS, ...as?.words },
    out,
    storePath: insightsStorePathFor(out),
    format,
    kinds: as?.kinds ?? EXPLAIN_KINDS,
    identity: as?.identity === true && identity !== undefined ? { name: identity.name, version: identity.version, digest: identity.digest } : undefined,
    context: {
      depth: inputs.typed.depth ?? file?.context.depth ?? 1,
      maxLines: inputs.typed.maxLines ?? file?.context.maxLines ?? 200,
      ...(hidden ? {} : { directories: true }),
    },
    levels,
    terms: inputs.terms,
    priced,
    priceInJson: as !== undefined,
    completion: outputAssumption(levels.includes("directory"), ruled),
    journal: true,
    boundaries,
    entriesOnly: given.entriesOnly,
    noBoundaries: inputs.noBoundaries,
    ...(concepts === undefined ? {} : { concepts }),
    spec: (env) => customizeExplain(ruled ? explainWithRules(env.units) : EXPLAIN_WALK, customization, env),
    selection: (env): Selection | undefined => {
      // With nothing that filters, no predicate at all: the plan every explain before M21 made. Naming `directory`
      // filters nothing either: its units exist only because it is named.
      if (include.length === 0 && exclude.length === 0 && BASE_LEVELS.every((level) => levels.includes(level)) && roots === undefined) return undefined;
      const unknown = inputs.scope.filter((id) => !env.graph.has(id));
      if (unknown.length > 0) {
        throw new UsageError(
          `--scope names ${unknown.length === 1 ? "an id" : "ids"} the model does not declare: ${unknown.join(", ")}`,
          "Scope takes module or type ids exactly as the model renders them (see 'codegraph export --format json').",
        );
      }
      // Trivial members stay explain's: templated, never asked nor skipped.
      return { include, exclude, levels, closure, trivial: "ask", ...(roots === undefined ? {} : { roots, ...(reach === undefined ? {} : { reach }) }) };
    },
    header: (run) => headerFor(run, identity),
  };
}

/** A `--walk FILE` handed to explain: read, and checked for what explain may not change, every fault with its path. */
function explainFileOf(path: string, seam: WalkSeam): ExplainFile {
  const json = readJson(seam.fs, path, "--walk");
  try {
    return parseExplainFile(json);
  } catch (error) {
    throw asUsageError(error, path);
  }
}

/** Explain's header; a customized explain's carries `walk` right after `kind` (schema order). */
function headerFor(run: HeaderInputs, identity: WalkIdentity | undefined): InsightsHeader {
  return {
    t: "header",
    kind: INSIGHTS_KIND,
    ...(identity === undefined ? {} : { walk: { name: EXPLAIN_WALK_NAME, version: identity.version, digest: identity.digest } }),
    generatedBy: INSIGHTS_GENERATOR,
    promptVersion: PROMPT_VERSION,
    metamodel: INSIGHTS_METAMODEL,
    models: { leaf: run.models.leaf, rollup: run.models.rollup },
    ...(run.provider === undefined ? {} : { provider: run.provider }),
    depth: run.depth,
    source: { paths: [...run.paths], langs: [...run.langs], view: { name: run.view.name, filters: [...run.view.filters] } },
    ...(run.entries === undefined ? {} : { entries: { count: run.entries.count, digest: run.entries.digest } }),
  };
}

/**
 * What explain's output figure assumes, from the constants it is computed with; a directory's is the module's,
 * unmeasured; a rule's was fitted on the two live runs of M30e (PLAN §30.4). Every figure was fitted on prompt 2's
 * blocks: under prompt 3 they are assumptions until a live run fits them (PLAN §31.4, M31i).
 */
function outputAssumption(directories: boolean, ruled: boolean): string {
  const { operation, type, module, directory } = COMPLETION_TOKENS_PER_BLOCK;
  const asked = directories ? `, directory ${directory} (the module's figure, unmeasured)` : "";
  const rules = ruled
    ? `; plus ${COMPLETION_TOKENS_PER_RULE} per rule an operation is expected to answer (its cyclomatic complexity less one where measured, ${RULES_PER_UNMEASURED_OPERATION} where not), fitted on two live runs (gpt-5.6-luna; a Java application, a TypeScript bounded context)`
    : "";
  return `operation ${operation}, type ${type}, module ${module}${asked} tokens per block asked for, plus ${COMPLETION_TOKENS_PER_WORD} per word and ${COMPLETION_TOKENS_PER_GLOSSARY_ENTRY} per glossary entry asked to define (gpt-5.6-luna, reasoning included)${rules}; every figure was fitted on prompt ${FITTED_ON_PROMPT}'s blocks, and is an assumption under prompt ${PROMPT_VERSION} until a live run fits it`;
}

/** The prompt the completion figures were fitted on (PLAN §20.3, §30.10): prompt 3 has not been run live yet. */
const FITTED_ON_PROMPT = "2";

export async function explainCommand(flags: ExplainOptions, io: IoSink, seam: WalkSeam = realSeam()): Promise<ExitCode> {
  return runWalk(flags, explainRun(flags, seam, undefined, (line) => errLine(io, line)), io, seam);
}
