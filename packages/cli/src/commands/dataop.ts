import { Buffer } from "node:buffer";
import { applyBoundaries, buildGraph, compileSelector, type EntryLayer, type EntryRow, type Selector } from "@codegraph/analyzer";
import { DataOpError, formatSummary, lower, print } from "@codegraph/dataop";
import type { DataOpOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, errLines, type IoSink } from "../io.js";
import { loadModelFiles } from "../load.js";
import { readBoundaries } from "./boundaries-reports.js";
import { asUsageError } from "./walk-input.js";

/** Entry-inventory layers that INFER an entry rather than read a rule at the declaration: written `entry?`. */
const INFERRED_LAYERS: ReadonlySet<EntryLayer> = new Set<EntryLayer>(["no caller", "concept"]);

/**
 * The inventory's residue: uncalled, and named by no rule. "No operation of the model calls it" is a position
 * in the dependency graph, which Specy says the mark does NOT mean (Entry point) — so it is not marked at all.
 * A `no caller` row an `operations` rule names (`main`, `perform`) keeps its `entry?`.
 */
function isResidue(row: EntryRow): boolean {
  return row.layer === "no caller" && row.stimulus === null;
}

/**
 * `codegraph dataop <model.jsonl...> [--out FILE] [--name NAME]
 * [--boundaries FILE] [--scope SEL]...` (PLAN.md §26.5).
 *
 * Writes the model lowered into a Specy Data & Operation model (`.dataop`, at
 * the `observed` level) on stdout, or to `--out FILE`. The lowering lives in
 * `@codegraph/dataop`; this command reads the boundaries file and the scope,
 * and moves bytes (decision 7).
 *
 * It reads the `.jsonl` itself, never a store: the lowering reads each model's
 * contract version from its header, which says whether `TWithReceiver` is a fact.
 *
 * STREAM PURITY (decision 3): stdout carries the `.dataop` text and nothing
 * else; the summary of what was and was not lowered goes to stderr.
 */
export function dataopCommand(options: DataOpOptions, io: IoSink): ExitCode {
  // A faulty boundaries file is refused before any model is read.
  const boundaries = options.boundaries === undefined ? undefined : readBoundaries(options.boundaries);
  const loaded = loadModelFiles(options.models);
  const graph = buildGraph(loaded.union);
  const result = boundaries === undefined ? undefined : applyBoundaries(graph, boundaries);

  let scope: { matches(id: string): boolean } | undefined;
  if (options.scope.length > 0) {
    const selector: Selector = options.scope.length === 1 ? (options.scope[0] as Selector) : { type: "any", of: options.scope };
    try {
      scope = compileSelector(selector, graph, undefined, result === undefined ? {} : { boundaries: result });
    } catch (error) {
      throw asUsageError(error, "--scope");
    }
  }

  const marked = result?.entries.filter((row) => !isResidue(row));
  const residue = result === undefined ? 0 : result.entries.length - (marked?.length ?? 0);

  let text: string;
  let summary: readonly string[];
  try {
    const model = lower(graph, {
      name: options.name,
      // A rule at the declaration is a fact; a `no caller` row a rule names and a `concept` (a model's label) are inferences.
      entries: marked?.filter((row) => !INFERRED_LAYERS.has(row.layer)).map((row) => row.entry),
      candidateEntries: marked?.filter((row) => INFERRED_LAYERS.has(row.layer)).map((row) => row.entry),
      scope,
    });
    text = print(model);
    summary = formatSummary(model.summary);
  } catch (error) {
    if (error instanceof DataOpError) {
      throw new UsageError(error.message, "codegraph dataop --help names the flags; --scope selects the modules lowered.", { cause: error });
    }
    throw error;
  }

  if (!loaded.clean) {
    errLines(io, [
      "warning: the models are not clean; the Data & Operation model was lowered anyway.",
      `Run 'codegraph validate ${loaded.paths.join(" ")}' for the detail.`,
    ]);
  }
  if (boundaries !== undefined && result !== undefined) {
    const rows = `${result.entries.length} entry row${result.entries.length === 1 ? "" : "s"}`;
    errLine(io, `boundaries: ${options.boundaries ?? ""} — ${rows}${residue === 0 ? "" : `, ${residue} uncalled and named by no rule (not marked)`}.`);
  }
  errLines(io, summary);

  if (options.out !== undefined) {
    io.writeFile(options.out, text);
    errLine(io, `wrote ${Buffer.byteLength(text, "utf8")} bytes to ${options.out}.`);
  } else {
    io.out(text);
  }
  return loaded.clean ? EXIT.OK : EXIT.FINDINGS;
}
