import { Buffer } from "node:buffer";
import { entityName, flowLabel, hasTrait, type CodeGraph } from "@codegraph/analyzer";
import type { BehaviourDocument } from "@codegraph/behaviour";
import { targetsOf, type EntryCandidate, type PlacedCondition, type ScenariosDocument, type Target, type TargetsError } from "@codegraph/scenarios";
import type { ScenariosOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, errLines, outLines, type IoSink } from "../io.js";
import { behaviourDocumentOf } from "./behaviour.js";

const count = (n: number, word: string, plural = `${word}s`): string => `${n} ${n === 1 ? word : plural}`;

/**
 * `codegraph scenarios targets MODEL --boundaries FILE --entry ID|NAME
 * [--fail RULE]... [--pass RULE]... [--via …] [--exclude SEL]... [--out FILE]
 * [--json]` (PLAN.md §32.9, M32a).
 *
 * Builds the behaviour document exactly as `codegraph behaviour` does, reads
 * the entry's targets off it (`@codegraph/scenarios`), and prints them: text
 * by default, the `codegraph.scenarios/1` document with `--json`, and the
 * document to `--out` besides. A selection the document cannot answer is a
 * usage error that lists what it can.
 */
export function scenariosCommand(options: ScenariosOptions, io: IoSink): ExitCode {
  const { document: behaviour, loaded, graph } = behaviourDocumentOf(options);
  const result = targetsOf(behaviour, { entry: options.entry, fail: options.fail, pass: options.pass });
  if ("error" in result) throw usageOf(result.error, behaviour);
  const document = result.document;

  if (!loaded.clean) {
    errLines(io, ["warning: the models are not clean; the targets were read anyway.", `Run 'codegraph validate ${loaded.paths.join(" ")}' for the detail.`]);
  }
  const candidates = document.targets.filter((target) => target.candidate === true).length;
  errLine(io, `via: ${options.via}${options.exclude.length === 0 ? "" : `; exclude: ${options.exclude.map((entry) => entry.text).join(", ")}`}`);
  errLine(
    io,
    `scenarios: ${document.entry.label} — ${count(document.targets.length, "target")} (${count(candidates, "candidate")}), ` +
      `${count(document.refused.length, "rule")} refused, ${count(document.stored, "stored rule")} not asked.`,
  );

  const json = `${JSON.stringify(document, null, 2)}\n`;
  if (options.out !== undefined) {
    io.writeFile(options.out, json);
    errLine(io, `wrote ${Buffer.byteLength(json, "utf8")} bytes to ${options.out}.`);
  }
  if (options.json) io.out(json);
  else outLines(io, renderTargets(document, nameIn(behaviour, graph)));
  return loaded.clean ? EXIT.OK : EXIT.FINDINGS;
}

/** How many entries an unknown `--entry` lists; the document holds them all, `codegraph behaviour` prints them. */
const LISTED_ENTRIES = 20;

/** The selection error, worded with what the document holds. */
export function usageOf(error: TargetsError, behaviour: BehaviourDocument): UsageError {
  if (error.kind === "no-rule") {
    const label = behaviour.entries.find((entry) => entry.id === error.entry)?.label ?? error.entry;
    // Rules are numbered by file and line over the whole document (BH-4): another --via or --exclude renumbers them.
    const number = /^[0-9]+$/u.test(error.selector) ? " A number holds for one --via and --exclude set: rules are numbered over the whole document, so CODE@file:line is the selector that survives." : "";
    return new UsageError(
      `--fail/--pass ${JSON.stringify(error.selector)} names no rule within reach of ${label}`,
      `A rule is its number, a code, or CODE@file:line.${number} Codes within reach: ${error.codes.length === 0 ? "none" : error.codes.join(", ")}.`,
    );
  }
  const line = (candidate: EntryCandidate): string => `  ${candidate.label}${candidate.name === undefined || candidate.name === candidate.label ? "" : ` (${candidate.name})`}  ${candidate.id}`;
  if (error.kind === "several-entries") {
    return new UsageError(`--entry ${JSON.stringify(error.entry)}: ${error.candidates.length} entries answer to it`, `Name one by its id:\n${error.candidates.map(line).join("\n")}`);
  }
  // Every entry is a candidate: those that declare a name first, each group in the document's order, at most LISTED_ENTRIES.
  const ordered = [...error.candidates.filter((candidate) => candidate.name !== undefined), ...error.candidates.filter((candidate) => candidate.name === undefined)];
  const more = ordered.length - LISTED_ENTRIES;
  const lines = [`The entries (${ordered.length}), those that declare a name first:`, ...ordered.slice(0, LISTED_ENTRIES).map(line), ...(more > 0 ? [`… and ${more} more: codegraph behaviour lists every entry.`] : [])];
  return new UsageError(`--entry ${JSON.stringify(error.entry)}: no entry has this id, name or label`, lines.join("\n"));
}

/** An operation's display name: the document's, else the graph's (a declaration dispatch went through has no steps, so no row). */
function nameIn(behaviour: BehaviourDocument, graph: CodeGraph): (id: string) => string {
  return (id) => {
    const operation = behaviour.operations[id];
    if (operation !== undefined) return operation.owner === undefined ? operation.name : `${operation.owner}.${operation.name}`;
    const entity = graph.entity(id);
    const name = entity === undefined ? undefined : entityName(entity);
    if (name === undefined) return flowLabel(graph, id);
    const parentId = graph.parentOf(id);
    const parent = parentId === undefined ? undefined : graph.entity(parentId);
    const owner = parent !== undefined && hasTrait(parent, "TType") ? entityName(parent) : undefined;
    return owner === undefined ? name : `${owner}.${name}`;
  };
}

const where = (at: { readonly file: string; readonly line: number }): string => `${at.file}:${at.line}`;

function condition(placed: PlacedCondition): string {
  const test = placed.source === undefined ? "" : ` (${placed.source})`;
  const arm = placed.branch === undefined ? "" : ` ${placed.branch}`;
  const kase = placed.case === undefined ? "" : ` case ${placed.case}`;
  return `${placed.k}${test}${arm}${kase} at ${where(placed.at)}`;
}

/** The text a person reads: the entry, then each target in flow order, then what was refused and counted. */
export function renderTargets(document: ScenariosDocument, nameOf: (id: string) => string): string[] {
  const entry = document.entry;
  const route = entry.verb === undefined && entry.route === undefined ? "" : ` — ${[entry.verb, entry.route].filter((part) => part !== undefined).join(" ")}`;
  const lines = [
    `${entry.label}${route}`,
    `  entry ${entry.id} at ${where(entry.at)}`,
    `  ${count(document.targets.length, "target")} in flow order; ${count(document.refused.length, "rule")} refused; ${count(document.stored, "stored rule")} no selector named.`,
  ];
  for (const target of document.targets) lines.push("", ...targetLines(target, nameOf));
  if (document.refused.length > 0) {
    lines.push("", "refused");
    for (const refused of document.refused) {
      lines.push(`  rule ${refused.rule}${refused.code === undefined ? "" : ` ${refused.code}`} (${refused.asked.join(", ")}) at ${where(refused.at)}: stored — every path to it passes below a storage crossing, so no request triggers it.`);
    }
  }
  return lines;
}

function targetLines(target: Target, nameOf: (id: string) => string): string[] {
  const message = target.message === undefined ? "" : ` ${JSON.stringify(target.message)}`;
  const path =
    target.path.length === 0
      ? "the entry's own steps"
      : target.path.map((step) => `${nameOf(step.operation)}${step.via === undefined ? "" : ` via ${nameOf(step.via)}`}${step.inferred === true ? " (inferred)" : ""} at ${where(step.at)}`).join(" → ");
  return [
    `rule ${target.rule}  ${target.code ?? "(no code)"}  ${target.error}${message}${target.candidate === true ? "  [candidate]" : ""}`,
    `  asked    ${target.asked.join(", ")}`,
    `  at       ${where(target.at)} in ${nameOf(target.operation)}`,
    `  own      ${target.own === undefined ? "none: written under no construct" : `${condition(target.own)}  [reading]`}`,
    ...(target.outer.length === 0 ? ["  outer    none"] : target.outer.map((placed, index) => `  ${index === 0 ? "outer   " : "        "} ${condition(placed)}`)),
    `  path     ${path}`,
    `  before   ${target.before.length === 0 ? "none" : target.before.join(", ")}  [reading]`,
    `  entered  ${target.entered}`,
  ];
}
