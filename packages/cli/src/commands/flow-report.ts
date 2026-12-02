import {
  SelectorError,
  applyBoundaries,
  checkBoundaryTerms,
  entrySeeds,
  flowArguments,
  flowLabel,
  flowUnder,
  flows,
  flowToMermaid,
  formatTerm,
  toJsonString,
  type Boundaries,
  type BoundaryResult,
  type CodeGraph,
  type Flow,
  type FlowResult,
  type FlowStep,
  type Selector,
} from "@codegraph/analyzer";
import type { SourceAnchor } from "@codegraph/core";
import type { AnalyzeOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, outLines, type IoSink } from "../io.js";
import type { AnalysisSource } from "../source.js";
import { ARTEFACT_KIND, LAYER, conceptsHeader, conceptsJson, noteLanguage } from "./boundaries-reports.js";
import { projectionOf, readConcepts, type ConceptReading } from "./concepts.js";

/**
 * `analyze --report flow --from ID|entries [--boundaries FILE] [--via …] [--max-depth N] [--exclude SEL]…`
 * (docs/boundaries.md BD-12): the ordered call tree behind an entry point. A SHELL over the analyzer's
 * `flows`: it reads the file (optional here: without one there are no exits, and `--from entries` is refused),
 * hands the analyzer the selectors, and formats the tree as text, JSON or one Mermaid sequence diagram. It reads
 * the BASE graph, as the boundary reports do; nothing is stored.
 */

/** A boundary term in `--exclude` needs the file, and a `rule:` the file must hold: refused before any model is read. */
export function checkFlowSelectors(selectors: readonly Selector[], boundaries: Boundaries | undefined): void {
  for (const selector of selectors) {
    try {
      checkBoundaryTerms(selector, boundaries);
    } catch (error) {
      if (!(error instanceof SelectorError)) throw error;
      throw new UsageError(
        `--exclude ${formatTerm(selector) ?? "(selector)"}: ${error.message}`,
        error.code === "no-boundaries"
          ? "entry, outbound and rule match what a boundaries file finds: pass --boundaries FILE."
          : "'codegraph analyze MODEL --report entrypoints|outbound --boundaries FILE' prints every rule's name with what it found.",
        { cause: error },
      );
    }
  }
}

const ORDER =
  "a unit's sites by the end line of their anchor, then the later start first (the model holds lines, no column: " +
  "an argument before the call that takes it); on one line a raise after the calls, then the model's edge order";

const LEGEND = "anchors: file:line, file:start-end over several lines   -> call   ~> call an inference admitted   ^ ref (expanded earlier in this flow)   + cut (--max-depth)   ! raise   => exit   […]: the control constructs a site is written under, outermost first";

interface Context {
  readonly source: AnalysisSource;
  readonly options: AnalyzeOptions;
  readonly path: string | undefined;
  readonly boundaries: Boundaries | undefined;
  readonly concepts: ConceptReading | undefined;
  readonly graph: CodeGraph;
}

export function flowReport(source: AnalysisSource, options: AnalyzeOptions, boundaries: Boundaries | undefined, io: IoSink): ExitCode {
  const concepts = boundaries === undefined ? undefined : readConcepts(boundaries, source.paths[0] ?? "", options.insights);
  if (options.insights !== undefined && (concepts === undefined || concepts.status === "unused")) {
    errLine(io, `note: --insights ${options.insights} is not read: the boundaries file holds no concepts rule.`);
  }
  const graph = source.graph();
  if (boundaries !== undefined) noteLanguage(graph, boundaries, io);
  const projection = concepts === undefined ? undefined : projectionOf(concepts);
  const applied: BoundaryResult | undefined = boundaries === undefined ? undefined : applyBoundaries(graph, boundaries, projection === undefined ? {} : { concepts: projection });

  const from = options.from ?? "entries";
  const starts = from === "entries" ? entrySeeds(graph, applied as BoundaryResult) : [from];
  const result = flows(graph, starts, {
    via: options.via,
    ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
    ...(applied === undefined ? {} : { boundaries: applied }),
    exclude: options.exclude ?? [],
    showAccessors: options.showAccessors ?? false,
  });
  if (from !== "entries") {
    if (result.unknown.length > 0) throw new UsageError(`--from ${from}: the model declares no entity with this id`, "An id as the reports print it (codegraph analyze --report entrypoints), or `entries`.");
    if (result.notInvocable.length > 0) throw new UsageError(`--from ${from}: not an invocable`, "A flow starts at something that runs: a function, a method, a lambda (an entry point the boundaries file names).");
    if (result.excludedStarts.length > 0) throw new UsageError(`--from ${from}: an --exclude term matches it`, "Drop the term, or start from another entity.");
  }

  const context: Context = { source, options, path: options.boundaries, boundaries, concepts, graph };
  if (options.format === "mermaid") {
    io.out(flowToMermaid(graph, result.flows[0] as Flow));
  } else if (options.json) {
    io.out(toJsonString(flowJson(result, context, from)));
  } else {
    outLines(io, flowText(result, context, from));
  }
  return source.clean ? EXIT.OK : EXIT.FINDINGS;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const VIA_MEANING = {
  facts: "facts — declared calls, raises and exits",
  candidates: "candidates — facts, + the sites of another provenance, + the candidates an edge lists (each marked)",
  dispatch: "dispatch — candidates, + the operation of the same name and arity below a member called (each marked)",
} as const;

function headerLines(result: FlowResult, context: Context, from: string): string[] {
  const { boundaries, options } = context;
  const named = boundaries === undefined ? "" : [boundaries.name, boundaries.lang === undefined ? undefined : `(${boundaries.lang})`].filter((part) => part !== undefined).join(" ");
  const total = result.flows.reduce((sum, flow) => sum + flow.counts.accessors, 0);
  const excluded = result.flows.reduce((sum, flow) => sum + flow.counts.excluded, 0);
  const lines = [
    "codegraph analyze — flow",
    `models: ${context.source.paths.join(", ")}`,
    boundaries === undefined
      ? "boundaries: none — no exit is named, and only a nameless invocable nothing named encloses stands on its own"
      : `boundaries: ${context.path ?? ""}${named === "" ? "" : ` — ${named}`}${boundaries.stackTable ? ", an M23 stack table read as inbound alone" : ""}`,
    ...(context.concepts === undefined ? [] : conceptsHeader(context.concepts)),
    `layer:  ${LAYER}`,
    `from: ${from === "entries" ? `the classified entry points that are invocables (${result.flows.length + result.excludedStarts.length})` : from}`,
    `via: ${VIA_MEANING[result.via]}`,
    `max depth: ${result.maxDepth === undefined ? "none" : String(result.maxDepth)}`,
    `exclude: ${(options.exclude ?? []).length === 0 ? "nothing" : `${(options.exclude ?? []).map((selector) => formatTerm(selector) ?? "(selector)").join(", ")} — ${excluded} ${excluded === 1 ? "call" : "calls"} kept out${result.excludedStarts.length === 0 ? "" : `, ${result.excludedStarts.length} entries not drawn`}`}`,
    `accessors: ${result.showAccessors ? "shown" : `hidden — ${total} getters and setters with no step beneath them (--show-accessors shows them)`}`,
    `order: ${ORDER}`,
    `legend: ${LEGEND}`,
  ];
  return lines;
}

function flowText(result: FlowResult, context: Context, from: string): string[] {
  const lines = headerLines(result, context, from);
  let steps = 0;
  for (const flow of result.flows) {
    const anchor = flow.anchor === null ? "" : `  ${flow.anchor.file}:${flow.anchor.span[0]}`;
    lines.push("", `flow ${flow.entry} — ${flowLabel(context.graph, flow.entry)}${anchor}`);
    if (flow.cut) lines.push("  + cut at --max-depth 0");
    stepLines(context.graph, flow.steps, lines);
    lines.push(`  ${countsLine(flow)}`);
    steps += sizeOf(flow.steps);
  }
  lines.push("", `total: ${result.flows.length} ${result.flows.length === 1 ? "flow" : "flows"}, ${steps} steps`);
  return lines;
}

function stepLines(graph: CodeGraph, steps: readonly FlowStep[], lines: string[]): void {
  for (const step of steps) {
    const pad = "  ".repeat(step.depth);
    const at = `  ${anchorText(step.anchor)}`;
    switch (step.kind) {
      case "raise":
        lines.push(`${pad}! raise ${flowLabel(graph, step.to)}${step.arguments === undefined ? "" : `(${flowArguments(graph, step.arguments)})`}${hop(graph, step)}${under(step)}${at}`);
        break;
      case "exit":
        lines.push(
          `${pad}=> ${step.system} ${flowLabel(graph, step.stub)}${step.member === null ? "" : `.${step.member}`} (${step.effect ?? step.missing ?? ""})${hop(graph, step)}${at}`,
        );
        break;
      case "call":
      case "ref":
      case "cut": {
        const marker = step.kind === "ref" ? "^" : step.kind === "cut" ? "+" : step.via === null ? "->" : "~>";
        const excluded = step.excluded === 0 ? "" : ` (+${step.excluded} excluded)`;
        lines.push(`${pad}${marker} ${flowLabel(graph, step.to)}${hop(graph, step)}${excluded}${under(step)}${at}`);
        if (step.kind === "call") stepLines(graph, step.steps, lines);
        break;
      }
    }
  }
}

/** `  [if a > for of b]`: what the site is written under, when the model says. */
const under = (step: FlowStep): string => (step.under === undefined ? "" : `  [${flowUnder(step.under)}]`);

/** `file:line`; a site written over several lines `file:start-end`: its END places it in the order. */
function anchorText(anchor: SourceAnchor): string {
  return `${anchor.file}:${anchor.span[0]}${anchor.span[1] === anchor.span[0] ? "" : `-${anchor.span[1]}`}`;
}

/** How an inference admitted the step; nothing for a fact. */
function hop(graph: CodeGraph, step: FlowStep): string {
  if (step.via === null) return "";
  if (step.via.through === null) return ` [${step.provenance}]`;
  return ` [${step.via.inference === "dispatch" ? "dispatch via" : "candidate of"} ${flowLabel(graph, step.via.through)}]`;
}

function countsLine(flow: Flow): string {
  const c = flow.counts;
  const total = c.calls + c.raises + c.exits + c.refs + c.cuts;
  return (
    `steps: ${total} — ${c.calls} calls, ${c.raises} raises, ${c.exits} exits, ${c.refs} refs, ${c.cuts} cut; ${c.inferred} inferred; ` +
    `${c.accessors} accessors hidden, ${c.excluded} calls excluded, ${c.external} calls to stubs no rule names, ${c.constructors} constructors folded into their raise`
  );
}

const sizeOf = (steps: readonly FlowStep[]): number => steps.reduce((sum, step) => sum + 1 + ("steps" in step ? sizeOf(step.steps) : 0), 0);

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

function flowJson(result: FlowResult, context: Context, from: string): Record<string, unknown> {
  const { boundaries, graph } = context;
  return {
    kind: ARTEFACT_KIND,
    report: "flow",
    models: [...context.source.paths],
    modelClean: context.source.clean,
    layer: LAYER,
    boundaries: boundaries === undefined ? null : { file: context.path ?? null, name: boundaries.name ?? null, lang: boundaries.lang ?? null, stackTable: boundaries.stackTable },
    ...(context.concepts === undefined ? {} : conceptsJson(context.concepts)),
    from,
    via: result.via,
    maxDepth: result.maxDepth ?? null,
    showAccessors: result.showAccessors,
    exclude: (context.options.exclude ?? []).map((selector) => formatTerm(selector) ?? null),
    order: ORDER,
    excludedEntries: [...result.excludedStarts],
    notInvocableEntries: [...result.notInvocable],
    total: { flows: result.flows.length, steps: result.flows.reduce((sum, flow) => sum + sizeOf(flow.steps), 0) },
    flows: result.flows.map((flow) => ({
      entry: flow.entry,
      label: flowLabel(graph, flow.entry),
      anchor: flow.anchor,
      cut: flow.cut,
      counts: flow.counts,
      excluded: flow.excluded,
      steps: flow.steps.map((step) => stepJson(graph, step)),
    })),
  };
}

/** One step, kind-tagged; `via` null on a fact. `arguments` and `under` (MM-9) are the edge's, present when it states them. */
function stepJson(graph: CodeGraph, step: FlowStep): Record<string, unknown> {
  const base = {
    kind: step.kind,
    depth: step.depth,
    to: step.to,
    label: flowLabel(graph, step.to),
    site: step.site,
    edge: step.edge,
    provenance: step.provenance,
    via: step.via,
    anchor: step.anchor,
    ...(step.arguments === undefined ? {} : { arguments: step.arguments }),
    ...(step.under === undefined ? {} : { under: step.under }),
  };
  switch (step.kind) {
    case "raise":
      return { ...base, constructor: step.constructor };
    case "exit":
      return { ...base, system: step.system, stub: step.stub, member: step.member, effect: step.effect, missing: step.missing, rule: step.rule, effectRule: step.effectRule };
    case "call":
    case "ref":
    case "cut":
      return { ...base, excluded: step.excluded, steps: step.steps.map((inner) => stepJson(graph, inner)) };
  }
}
