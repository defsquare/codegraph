import { Buffer } from "node:buffer";
import { existsSync, readFileSync } from "node:fs";
import type { EntityId } from "@codegraph/core";
import {
  applyBoundaries,
  buildDomainFacts,
  buildGraph,
  compileSelector,
  loadSqlite,
  type Boundaries,
  type CodeGraph,
  type ConceptProjection,
  type Selector,
} from "@codegraph/analyzer";
import {
  ContextsError,
  DomainError,
  READINGS_KIND,
  formatSummary,
  lower,
  parseContexts,
  parseReadings,
  print,
  ReadingsError,
  type ContextsFile,
  type PageEntry,
  type Readings,
} from "@codegraph/domain";
import {
  InsightsStoreError,
  collectUnits,
  entriesStamp,
  sqliteInsightsStore,
  standaloneEntries,
  standaloneUnitIds,
  type EntriesStamp,
  type InsightRecord,
  type InsightsHeader,
} from "@codegraph/insights";
import type { DomainOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { storePathForModel } from "../insights-paths.js";
import { errLine, errLines, type IoSink } from "../io.js";
import { loadModelFiles } from "../load.js";
import { readBoundaries } from "./boundaries-reports.js";
import { asUsageError } from "./walk-input.js";

/**
 * `codegraph domain <model.jsonl...> [--out FILE] [--name NAME] [--boundaries FILE] [--contexts FILE] [--insights FILE]
 * [--level module|directory] [--depth N] [--scope SEL]... [--min-confidence X]` (PLAN.md §31.10).
 *
 * Writes the model and explain's answers lowered into a Specy domain model (`.domain`, observed) on stdout, or
 * to `--out FILE`. The lowering is `@codegraph/domain`'s; this command opens explain's store READ-ONLY, projects
 * its prompt-3 records into the readings the lowering declares, reads the boundaries file, sets its entries
 * against the store's stamp (§31.6), and moves bytes. It writes nothing but `--out`.
 *
 * STREAM PURITY (decision 3): stdout carries the `.domain` text and nothing else; notes and the summary go to stderr.
 */
export function domainCommand(options: DomainOptions, io: IoSink): ExitCode {
  // A faulty boundaries or contexts file is refused before any model or store is read.
  const boundaries = options.boundaries === undefined ? undefined : readBoundaries(options.boundaries);
  const contexts = options.contexts === undefined ? undefined : readContexts(options.contexts);
  const modelPath = options.models[0] ?? "model.jsonl";
  const storePath = options.insights ?? storePathForModel(modelPath);
  const { records, header } = readStore(storePath, options.insights !== undefined);
  const projected = readingsFromRecords(records);

  const loaded = loadModelFiles(options.models);
  const graph = buildGraph(loaded.union);
  const concepts = conceptsOf(projected.readings);
  const result = boundaries === undefined ? undefined : applyBoundaries(graph, boundaries, { concepts });

  let scope: { matches(id: string): boolean } | undefined;
  if (options.scope.length > 0) {
    const selector: Selector = options.scope.length === 1 ? (options.scope[0] as Selector) : { type: "any", of: options.scope };
    try {
      scope = compileSelector(selector, graph, undefined, result === undefined ? {} : { boundaries: result });
    } catch (error) {
      throw asUsageError(error, "--scope");
    }
  }

  let text: string;
  let summary: readonly string[];
  let pages: readonly PageEntry[];
  let modelName: string;
  try {
    const model = lower(graph, projected.readings, {
      name: options.name,
      minConfidence: options.minConfidence,
      scope,
      level: options.level,
      depth: options.depth,
      boundaries,
      contexts,
    });
    text = print(model);
    summary = formatSummary(model.summary);
    pages = model.pages;
    modelName = model.name;
  } catch (error) {
    // The file is applied to this model's modules: one named by two contexts is a fault of the file, as its own are.
    if (error instanceof ContextsError) throw contextsUsageError(options.contexts ?? "", error);
    if (error instanceof DomainError) {
      throw new UsageError(error.message, "codegraph domain --help names the flags; --scope selects the modules lowered.", { cause: error });
    }
    throw error;
  }

  if (!loaded.clean) {
    errLines(io, [
      "warning: the models are not clean; the domain model was lowered anyway.",
      `Run 'codegraph validate ${loaded.paths.join(" ")}' for the detail.`,
    ]);
  }
  errLine(io, `insights: ${storePath} (read-only) — ${projected.readings.size} reading${projected.readings.size === 1 ? "" : "s"} of prompt 3.`);
  const earlier = earlierLine(projected.earlier);
  if (earlier !== undefined) errLine(io, earlier);
  if (boundaries !== undefined) {
    const line = stampLine(options.boundaries ?? "", header?.entries, entriesOfFile(graph, boundaries, concepts));
    if (line !== undefined) errLine(io, line);
  }
  errLines(io, summary);
  if (options.pages !== undefined) {
    io.writeFile(options.pages, pagesDocument(modelName, options.boundaries ?? "", pages));
    const none = boundaries?.pages === undefined ? ": the boundaries file names none (inbound.pages)" : "";
    errLine(io, `wrote ${pages.length} page entr${pages.length === 1 ? "y" : "ies"} to ${options.pages}${none}.`);
  }

  if (options.out !== undefined) {
    io.writeFile(options.out, text);
    errLine(io, `wrote ${Buffer.byteLength(text, "utf8")} bytes to ${options.out}.`);
  } else {
    io.out(text);
  }
  return loaded.clean ? EXIT.OK : EXIT.FINDINGS;
}

/** Every fault of a contexts file, one line each with its path (BD-2). */
function contextsUsageError(path: string, error: ContextsError): UsageError {
  const lines = error.issues.map((issue) => `  ${issue.path === "" ? "(contexts)" : issue.path}: ${issue.message}`);
  return new UsageError(
    `--contexts ${path}: ${error.issues.length} fault${error.issues.length === 1 ? "" : "s"}\n${lines.join("\n")}`,
    "A codegraph.contexts/1 file: docs /docs/reference/contexts/; 'codegraph domain contexts <model.jsonl>' proposes one.",
    { cause: error },
  );
}

/** `--contexts FILE`, read and checked: every fault at once, before anything else is read. */
export function readContexts(path: string): ContextsFile {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "no such file" : error instanceof SyntaxError ? `not JSON: ${error.message}` : String(error);
    throw new UsageError(`--contexts ${path}: ${why}`, "A codegraph.contexts/1 file; 'codegraph domain contexts <model.jsonl>' proposes one.", { cause: error });
  }
  try {
    return parseContexts(json);
  } catch (error) {
    if (error instanceof ContextsError) throw contextsUsageError(path, error);
    throw error;
  }
}

/** The refusal when no store is there: the lowering reads explain's answers, and there are none. */
export function noStoreError(path: string, explicit: boolean): UsageError {
  return new UsageError(
    `no insights store at ${path}: explain has not run on this model, and the domain model is lowered from its answers`,
    explicit
      ? "--insights names explain's store (<model>.insights.db); 'codegraph explain <model.jsonl>' writes it."
      : "'codegraph explain <model.jsonl>' writes <model>.insights.db beside the model; --insights FILE names a store elsewhere.",
  );
}

/**
 * Explain's store, opened as a READER (`query_only`, no migration, nothing written; M16c, BD-11): checked first,
 * since opening a path that does not exist would create it. An older or foreign store is refused with its words.
 */
function readStore(path: string, explicit: boolean): { readonly records: readonly InsightRecord[]; readonly header: InsightsHeader | undefined } {
  if (!existsSync(path)) throw noStoreError(path, explicit);
  const db = loadSqlite().open(path);
  try {
    const store = sqliteInsightsStore(db, { readOnly: true });
    return { records: store.records(), header: store.header() };
  } catch (error) {
    if (!(error instanceof InsightsStoreError)) throw error;
    throw new UsageError(`${path}: ${error.message}`, "Pass --insights FILE to read another store.", { cause: error });
  } finally {
    db.close();
  }
}

/**
 * THE PROJECTION (PLAN.md §31.7): each record of prompt 3 becomes a reading — its level, its block, its origin —
 * directory records included, an operation's rules with it. A record of an earlier prompt holds the shape of
 * before: it is skipped and counted, and its unit is one with no reading. The readings are then checked by the
 * lowering's own parser, so a block it does not declare is refused, never read half.
 */
export function readingsFromRecords(records: readonly InsightRecord[]): { readonly readings: Readings; readonly earlier: EarlierRecords } {
  const entries: Record<string, unknown> = {};
  const earlier = { llm: 0, template: 0 };
  for (const record of records) {
    if (record.prompt !== "3") {
      earlier[record.origin] += 1;
      continue;
    }
    entries[record.id] = { level: record.level, origin: record.origin, ...record.block };
  }
  try {
    return { readings: parseReadings({ kind: READINGS_KIND, readings: entries }), earlier };
  } catch (error) {
    if (!(error instanceof ReadingsError)) throw error;
    throw new UsageError(
      `the store holds a prompt-3 block the domain lowering does not read:\n${error.faults.slice(0, 10).join("\n")}`,
      "This build's explain and its domain lowering disagree on prompt 3: rebuild both from one checkout.",
      { cause: error },
    );
  }
}

/** What a type was answered, for a boundaries file's `concepts` rules (BD-11): from the readings already read. */
function conceptsOf(readings: Readings): ConceptProjection {
  const projection = new Map<EntityId, string>();
  for (const [id, reading] of readings) if (reading.level === "type") projection.set(id, reading.concept);
  return projection;
}

/**
 * The entries this file stands apart on this model, as explain counts them (IN-15, §31.6): the units its
 * standalone rule makes, through insights' own functions, so the digest is the one a store's header holds.
 */
export function entriesOfFile(graph: CodeGraph, boundaries: Boundaries, concepts: ConceptProjection = new Map()): EntriesStamp | undefined {
  const standalone = standaloneEntries(graph, applyBoundaries(graph, boundaries, { concepts }));
  const facts = buildDomainFacts(graph, { standalone });
  return entriesStamp(standaloneUnitIds(collectUnits(graph, facts, { standalone })));
}

/** The records of an earlier prompt, by who wrote them: a model (`llm`) or the template rule (IN-7). */
export interface EarlierRecords {
  readonly llm: number;
  readonly template: number;
}

/**
 * The note on records of an earlier prompt: not read, and what an explain run would do with them — ask again
 * the ones a model wrote (and pay for them), rewrite the templated ones with no call. A zero clause is not said.
 */
export function earlierLine(earlier: EarlierRecords): string | undefined {
  const count = earlier.llm + earlier.template;
  if (count === 0) return undefined;
  const asked = `${earlier.llm} written by a model, which an explain run would ask again`;
  const templated = `${earlier.template} templated, which ${earlier.llm === 0 ? "an explain run" : "it"} would rewrite with no call`;
  const clauses = earlier.llm > 0 && earlier.template > 0 ? `${asked}, and ${templated}` : earlier.llm > 0 ? asked : templated;
  return (
    `note: ${count} record${count === 1 ? "" : "s"} of an earlier prompt ${count === 1 ? "was" : "were"} skipped, ` +
    `so ${count === 1 ? "its unit has" : "their units have"} no reading here: ${clauses}.`
  );
}

/**
 * THE STAMP (PLAN.md §31.6): the entries the boundaries file stands apart, set against those the store was built
 * with. Nothing to say when they agree, or when the file stands none apart. Otherwise explain ran without this
 * file: those entry points have no reading of their own, and the lowering counts them.
 */
export function stampLine(path: string, stored: EntriesStamp | undefined, current: EntriesStamp | undefined): string | undefined {
  if (current === undefined) return undefined;
  if (stored !== undefined && stored.count === current.count && stored.digest === current.digest) return undefined;
  const store = stored === undefined ? "the store names no entries" : `the store was built with ${stored.count} other entr${stored.count === 1 ? "y" : "ies"}`;
  return (
    `note: --boundaries ${path} stands ${current.count} entr${current.count === 1 ? "y" : "ies"} apart and ${store}: ` +
    "explain was run without this file, so those entry points have no reading of their own (the summary counts them: entry point: no reading of its own)."
  );
}

export const PAGES_KIND = "codegraph.pages/1";

/**
 * `--pages FILE` (DM-27): the entry points that answer a person with a page, which the text leaves out. A list of
 * what the lowering decided, never read back; `file` and `line` are the handler's own.
 */
export function pagesDocument(model: string, boundaries: string, pages: readonly PageEntry[]): string {
  const rows = pages.map((page) => ({
    entry: page.entity,
    label: page.label,
    file: page.anchor?.file ?? null,
    line: page.anchor?.span[0] ?? null,
    stimulus: page.stimulus,
    rule: page.rule,
    evidence: page.evidence,
    outcome: page.outcome,
  }));
  return `${JSON.stringify({ kind: PAGES_KIND, model, boundaries, pages: rows }, null, 2)}\n`;
}
