import {
  BoundariesError,
  ENTRY_LAYERS,
  SYSTEM_KINDS,
  SelectorError,
  applyBoundaries,
  checkBoundaryTerms,
  entrySeeds,
  parseBoundaries,
  reach,
  toJsonString,
  usesBoundaries,
  type Boundaries,
  type BoundaryResult,
  type CodeGraph,
  type EntryRow,
  type OutboundRow,
  type ReachResult,
  type Selector,
} from "@codegraph/analyzer";
import type { AnalyzeOptions } from "../args.js";
import { checkConceptLabels, projectionOf, readConcepts, type ConceptReading } from "./concepts.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, outLines, type IoSink } from "../io.js";
import type { AnalysisSource } from "../source.js";
import { readJson, realInputFs, type InputFs } from "./walk-input.js";

/**
 * `analyze --report entrypoints|outbound|reach --boundaries FILE` (PLAN §25.2).
 *
 * A SHELL over `applyBoundaries` and `reach`: it reads the file, hands the
 * analyzer its JSON, and formats. It reads the BASE graph (`source.graph()`),
 * so a model read from `model.jsonl` and one hydrated from the store give the
 * same rows. A rule's result is never stored.
 */

/** Read and check the file before any model is opened: a faulty file costs no import. */
export function readBoundaries(path: string, fs: InputFs = realInputFs()): Boundaries {
  const json = readJson(fs, path, "--boundaries");
  let boundaries: Boundaries;
  try {
    boundaries = parseBoundaries(json);
  } catch (error) {
    if (!(error instanceof BoundariesError)) throw error;
    const lines = error.issues.map((issue) => `  ${issue.path === "" ? "(boundaries)" : issue.path}: ${issue.message}`);
    throw new UsageError(
      `--boundaries ${path}: ${error.issues.length} fault${error.issues.length === 1 ? "" : "s"}\n${lines.join("\n")}`,
      "A codegraph.boundaries/1 file, or an M23 stack table (plugin/references/stacks/*.json); docs: /docs/reference/boundaries/.",
      { cause: error },
    );
  }
  checkConceptLabels(boundaries, path);
  return boundaries;
}

/** A boundaries file given to a walk: what its selectors read, or the file read for its entries alone. */
export interface WalkBoundaries {
  /** The file, when a selector reads it (entry, outbound, rule terms; IN-11). */
  readonly selectors: Boundaries | undefined;
  /**
   * The file, when one is given and no selector reads it: its entries still stand as operation units of
   * their own (M26 S2, docs/insights.md IN-15). The runner says it, or says it was not read when none stands.
   */
  readonly entriesOnly: { readonly path: string; readonly boundaries: Boundaries } | undefined;
}

/**
 * The boundaries file a walk's selectors read (`--boundaries FILE` on `walk` and `explain`, IN-11), checked
 * BEFORE any model: a boundary term with no file, and a `rule:` the file does not hold, are usage errors naming
 * where the term sits. A file no selector reads is kept for its entries alone (M26 S2).
 */
export function boundariesFor(
  selectors: readonly (readonly [string, Selector])[],
  path: string | undefined,
  origin: string,
  fs: InputFs,
): WalkBoundaries {
  const boundaries = path === undefined ? undefined : readBoundaries(path, fs);
  for (const [where, selector] of selectors) {
    try {
      checkBoundaryTerms(selector, boundaries);
    } catch (error) {
      if (!(error instanceof SelectorError)) throw error;
      throw new UsageError(
        `${origin}: ${where}: ${error.message}`,
        error.code === "no-boundaries"
          ? "entry, outbound and rule match what a boundaries file finds: pass --boundaries FILE (a stack table such as plugin/references/stacks/spring.json reads as its inbound half)."
          : "'codegraph analyze MODEL --report entrypoints|outbound --boundaries FILE' prints every rule's name with what it found.",
        { cause: error },
      );
    }
  }
  if (boundaries !== undefined && path !== undefined && !selectors.some(([, selector]) => usesBoundaries(selector))) {
    return { selectors: undefined, entriesOnly: { path, boundaries } };
  }
  return { selectors: boundaries, entriesOnly: undefined };
}

export const ARTEFACT_KIND = "codegraph.analyze/1";
export const LAYER = "the base graph, not folded: every entity and every edge, stubs and inferences included";

interface Context {
  readonly report: "entrypoints" | "outbound" | "reach";
  readonly path: string;
  readonly boundaries: Boundaries;
  readonly source: AnalysisSource;
  /** What the file's concepts rules were read against (M24g): `unused` for a file without one, which prints as before. */
  readonly concepts: ConceptReading;
}

export function boundaryReport(source: AnalysisSource, options: AnalyzeOptions, boundaries: Boundaries, io: IoSink): ExitCode {
  const concepts = readConcepts(boundaries, source.paths[0] ?? "", options.insights);
  if (options.insights !== undefined && concepts.status === "unused") errLine(io, `note: --insights ${options.insights} is not read: the boundaries file holds no concepts rule.`);
  const graph = source.graph();
  const context: Context = { report: options.report as Context["report"], path: options.boundaries ?? "", boundaries, source, concepts };
  noteLanguage(graph, boundaries, io);
  const projection = projectionOf(concepts);
  const result = applyBoundaries(graph, boundaries, projection === undefined ? {} : { concepts: projection });
  const exitCode = source.clean ? EXIT.OK : EXIT.FINDINGS;
  switch (context.report) {
    case "entrypoints":
      entrypointsReport(result, context, options.json, io);
      return exitCode;
    case "outbound":
      outboundReport(result, context, options.json, io);
      return exitCode;
    case "reach": {
      const from = options.from ?? "entries";
      const seeds = from === "entries" ? entrySeeds(graph, result) : [from];
      const slice = reach(graph, seeds, { via: options.via, ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }) });
      if (slice.unknown.length > 0) {
        throw new UsageError(`--from ${from}: the model declares no entity with this id`, "An id as the reports print it (codegraph analyze --report entrypoints), or `entries`.");
      }
      reachReport(slice, from, context, options.json, io);
      return exitCode;
    }
  }
}

/** The file says which language it was written for; another model's rows are still printed, with a note. */
export function noteLanguage(graph: CodeGraph, boundaries: Boundaries, io: IoSink): void {
  if (boundaries.lang === undefined) return;
  const langs = [...new Set(graph.union.models.map((model) => model.lang))].sort();
  if (!langs.includes(boundaries.lang)) {
    errLine(io, `warning: --boundaries names lang ${boundaries.lang}; the model is ${langs.join(", ")}. Its names may find nothing here.`);
  }
}

function headerLines(context: Context): string[] {
  const { boundaries } = context;
  const named = [boundaries.name, boundaries.lang === undefined ? undefined : `(${boundaries.lang})`].filter((part) => part !== undefined).join(" ");
  const read = boundaries.stackTable ? ", an M23 stack table read as inbound alone" : "";
  return [
    `codegraph analyze — ${context.report}`,
    `models: ${context.source.paths.join(", ")}`,
    `boundaries: ${context.path}${named === "" ? "" : ` — ${named}`}${read}`,
    ...conceptsHeader(context.concepts),
    `layer:  ${LAYER}`,
    "",
  ];
}

/** Where the concept labels came from, or why the concepts rules were not evaluated; nothing for a file without one. */
export function conceptsHeader(concepts: ConceptReading): string[] {
  switch (concepts.status) {
    case "unused":
      return [];
    case "read":
      return [`insights: ${concepts.path} — ${concepts.projection.size} types labelled (read-only; a label is explain's inference, never a fact)`];
    case "not evaluated":
      return [`insights: not read — ${concepts.reason}; the concepts rules are not evaluated`];
  }
}

export function conceptsJson(concepts: ConceptReading): Record<string, unknown> {
  switch (concepts.status) {
    case "unused":
      return {};
    case "read":
      return { insights: { store: concepts.path, evaluated: true, reason: null, labelled: concepts.projection.size } };
    case "not evaluated":
      return { insights: { store: concepts.path, evaluated: false, reason: concepts.reason, labelled: null } };
  }
}

function envelope(context: Context): Record<string, unknown> {
  return {
    kind: ARTEFACT_KIND,
    report: context.report,
    models: [...context.source.paths],
    modelClean: context.source.clean,
    layer: LAYER,
    boundaries: { file: context.path, name: context.boundaries.name ?? null, lang: context.boundaries.lang ?? null, stackTable: context.boundaries.stackTable },
    ...conceptsJson(context.concepts),
  };
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = header.map((title, i) => Math.max(title.length, ...rows.map((row) => (row[i] ?? "").length)));
  const line = (cells: readonly string[]): string =>
    `  ${cells
      .map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
      .join("  ")
      .trimEnd()}`;
  return [line(header), ...rows.map(line)];
}

const dash = (value: string | null): string => value ?? "-";

/**
 * What each rule found, the rules that found nothing named: they are the ones to drop or fix. A concepts rule
 * applied without the store was not asked, which is not finding nothing: counted apart, with the reason.
 */
function rulesLines(result: BoundaryResult, half: "inbound" | "outbound", concepts: ConceptReading): string[] {
  const rules = result.rules.filter((count) => count.rule.half === half);
  if (rules.length === 0) return [`rules: none in the ${half} half`];
  const unasked = rules.filter((count) => !count.evaluated);
  const empty = rules.filter((count) => count.evaluated && count.rows === 0);
  const found = rules.length - empty.length - unasked.length;
  const notEvaluated = concepts.status === "unused" ? "" : `, ${unasked.length} not evaluated`;
  const lines = [`rules: ${rules.length} ${half}, ${found} found rows, ${empty.length} found nothing${notEvaluated}`];
  if (empty.length > 0) lines.push(`  found nothing: ${empty.map((count) => count.rule.name).join(", ")}`);
  if (unasked.length > 0 && concepts.status === "not evaluated") lines.push(`  not evaluated (${concepts.reason}): ${unasked.map((count) => count.rule.name).join(", ")}`);
  return lines;
}

function rulesJson(result: BoundaryResult, half: "inbound" | "outbound"): unknown[] {
  return result.rules
    .filter((count) => count.rule.half === half)
    .map((count) => ({
      name: count.rule.name,
      kind: count.rule.kind,
      why: count.rule.why ?? null,
      matched: count.matched,
      rows: count.rows,
      ...(count.rule.map === "concepts" ? { evaluated: count.evaluated } : {}),
    }));
}

// ---------------------------------------------------------------------------

function entrypointsReport(result: BoundaryResult, context: Context, json: boolean, io: IoSink): void {
  const rows = result.entries;
  if (json) {
    io.out(toJsonString({ ...envelope(context), total: rows.length, rows: rows.map(entryJson), rules: rulesJson(result, "inbound") }));
    return;
  }
  // A layer only some files can fill is named only when the file holds its rule: a file without one prints as before.
  const layers = ENTRY_LAYERS.filter((layer) => {
    const map = RULE_OF_LAYER[layer];
    return map === undefined || context.boundaries.rules.some((rule) => rule.map === map);
  });
  const byLayer = layers.map((layer) => `${rows.filter((row) => row.layer === layer).length} ${layer}`);
  const unclassified = rows.filter((row) => row.stimulus === null);
  // A concept row keeps the entity's unclassified `no caller` row beside it (the report only adds): say how many.
  const byConcept = new Set(rows.filter((row) => row.layer === "concept").map((row) => row.entry));
  const reclassified = unclassified.filter((row) => byConcept.has(row.entry)).length;
  const lines = headerLines(context);
  lines.push(
    `entry points: ${rows.length} rows — ${byLayer.join(", ")}; ${unclassified.length} unclassified (no rule names them)` +
      (context.concepts.status === "unused" ? "" : `, ${reclassified} of them classified by a concepts rule`),
  );
  lines.push("order: layer, classified first, calls descending, entry");
  lines.push(
    ...table(
      ["ENTRY", "KIND", "LAYER", "EVIDENCE", "STIMULUS", "CALLS", "RULE"],
      rows.map((row) => [row.entry, dash(row.kind), row.layer, dash(evidenceText(row)), row.stimulus ?? "unclassified", String(row.calls), dash(row.rule)]),
    ),
  );
  if (rows.some((row) => row.kind === null)) lines.push("", "kind '-': an entries id the model does not declare.");
  lines.push("", ...rulesLines(result, "inbound", context.concepts));
  outLines(io, lines);
}

/** The layers a stack table cannot fill, with the map whose rule fills each (BD-11, BD-13). */
const RULE_OF_LAYER: Partial<Record<EntryRow["layer"], string>> = { concept: "concepts", registration: "registrations", declaration: "declarations" };

const EVIDENCE_WIDTH = 80;

/**
 * The evidence column. A handler wired by value (BD-13) adds the strings its site wrote — a route, a declared
 * name — after the target and member or the helper: `Hono.get "/orders/:id"`. Cut at 80 characters; the JSON
 * carries the arguments whole.
 */
function evidenceText(row: EntryRow): string | null {
  if (row.evidence === null || (row.layer !== "registration" && row.layer !== "declaration")) return row.evidence;
  const strings = (row.arguments ?? []).flatMap((argument) => (argument.value.k === "string" ? [JSON.stringify(argument.value.v)] : []));
  const text = strings.length === 0 ? row.evidence : `${row.evidence} ${strings.join(", ")}`;
  return text.length <= EVIDENCE_WIDTH ? text : `${text.slice(0, EVIDENCE_WIDTH - 1)}…`;
}

function entryJson(row: EntryRow): Record<string, unknown> {
  return { entry: row.entry, kind: row.kind, layer: row.layer, evidence: row.evidence, stimulus: row.stimulus, rule: row.rule, calls: row.calls, arguments: row.arguments };
}

function outboundReport(result: BoundaryResult, context: Context, json: boolean, io: IoSink): void {
  const rows = result.outbound;
  if (json) {
    io.out(toJsonString({ ...envelope(context), total: rows.length, rows: rows.map(outboundJson), rules: rulesJson(result, "outbound") }));
    return;
  }
  const lines = headerLines(context);
  const bySystem = SYSTEM_KINDS.map((kind) => [kind, rows.filter((row) => row.system === kind).length] as const).filter(([, count]) => count > 0);
  const named = rows.filter((row) => row.member !== null).length;
  // A concept row is a labelled type, not an edge: counted apart, printed after every edge row.
  const edges = rows.filter((row) => row.edge !== null).length;
  const typed = context.concepts.status === "unused" ? "" : `, ${rows.length - edges} ${rows.length - edges === 1 ? "type" : "types"} a concepts rule names`;
  lines.push(`outbound: ${edges} ${edges === 1 ? "edge crosses" : "edges cross"} to a stub a rule names${typed}${bySystem.length === 0 ? "" : ` — ${bySystem.map(([kind, count]) => `${kind} ${count}`).join(", ")}`}`);
  lines.push(`members named: ${named} of ${edges} (an edge names its member when the extractor writes MM-6's member)`);
  lines.push(`order: stub, member, from, anchor${context.concepts.status === "unused" ? "" : "; the concepts rows last, by type (stub '-', effect '- (no edge)')"}`);
  lines.push(
    ...table(
      ["SYSTEM", "STUB", "MEMBER", "EFFECT", "FROM", "ANCHOR", "RULE"],
      rows.map((row) => [
        row.system,
        dash(row.stub),
        dash(row.member),
        row.effect ?? `- (${row.missing ?? ""})`,
        row.from,
        `${row.anchor.file}:${row.anchor.span[0]}`,
        row.effectRule === null ? row.rule : `${row.rule}, ${row.effectRule}`,
      ]),
    ),
  );
  lines.push("", ...rulesLines(result, "outbound", context.concepts));
  outLines(io, lines);
}

function outboundJson(row: OutboundRow): Record<string, unknown> {
  return {
    system: row.system,
    stub: row.stub,
    member: row.member,
    effect: row.effect,
    missing: row.missing,
    from: row.from,
    edge: row.edge,
    provenance: row.provenance,
    anchor: row.anchor,
    rule: row.rule,
    effectRule: row.effectRule,
  };
}

function reachReport(slice: ReachResult, from: string, context: Context, json: boolean, io: IoSink): void {
  const depth = slice.maxDepth === undefined ? "none" : String(slice.maxDepth);
  if (json) {
    io.out(
      toJsonString({
        ...envelope(context),
        from,
        via: slice.via,
        maxDepth: slice.maxDepth ?? null,
        seeds: [...slice.seeds],
        total: slice.rows.length,
        rows: slice.rows.map((row) => ({ id: row.id, external: row.external, depth: row.depth })),
      }),
    );
    return;
  }
  const lines = headerLines(context);
  const external = slice.rows.filter((row) => row.external).length;
  const deepest = slice.rows.reduce((max, row) => Math.max(max, row.depth), 0);
  lines.push(`reach from ${from === "entries" ? `the classified entry points (${slice.seeds.length})` : from} via ${slice.via}; max depth ${depth}`);
  lines.push(`reached: ${slice.rows.length} entities, ${external} external (where the slice leaves the code), deepest ${deepest}`);
  lines.push("order: depth (breadth-first, from the nearest start), then id");
  lines.push(...table(["DEPTH", "EXTERNAL", "ID"], slice.rows.map((row) => [String(row.depth), row.external ? "yes" : "", row.id])));
  outLines(io, lines);
}
