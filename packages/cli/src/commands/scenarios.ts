import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { entityName, flowLabel, hasTrait, type CodeGraph } from "@codegraph/analyzer";
import type { BehaviourDocument } from "@codegraph/behaviour";
import {
  JoinDocumentError,
  joinOf,
  parseRefusals,
  parseTwin,
  refusalsOfDomain,
  targetsOf,
  type EntryCandidate,
  type JoinedRefusal,
  type JoinInput,
  type ModelRefusals,
  type PlacedCondition,
  type ScenariosDocument,
  type Target,
  type TargetsError,
  type TwinOperations,
} from "@codegraph/scenarios";
import type { ScenariosOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, errLines, outLines, type IoSink } from "../io.js";
import { behaviourDocumentOf } from "./behaviour.js";
import { domainModelOf } from "./domain.js";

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
  if (options.verb === "join") return joinCommand(options, io);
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

/**
 * `codegraph scenarios join` (PLAN.md §32.4, M32b): the targets of `targets`, each joined to the refusals of the
 * entry's command in a domain model. With `--refusals FILE --twin FILE`, a refusals document through the twin
 * document, by code; without them, the model `codegraph domain` lowers (one function, `domainModelOf`), by line.
 * The two documents are refused before any model is read; the join is `@codegraph/scenarios`'.
 */
function joinCommand(options: ScenariosOptions, io: IoSink): ExitCode {
  const documents =
    options.refusals !== undefined && options.twin !== undefined ? { refusals: readRefusals(options.refusals), twin: readTwin(options.twin) } : undefined;
  const { document: behaviour, loaded, graph } = behaviourDocumentOf(options);
  let input: JoinInput;
  let from: string;
  if (documents !== undefined) {
    input = { source: "document", refusals: documents.refusals, twin: documents.twin };
    from = `the refusals document ${options.refusals ?? ""}, through the twin document ${options.twin ?? ""}`;
  } else {
    const lowered = domainModelOf({
      models: options.models,
      boundaries: options.boundaries,
      contexts: options.contexts,
      insights: options.insights,
      name: undefined,
      minConfidence: undefined,
      scope: [],
      level: "module",
      depth: undefined,
    });
    input = { source: "lowered", refusals: refusalsOfDomain(lowered.model) };
    from = `the domain model lowered from ${lowered.storePath} (read-only)`;
  }
  const result = joinOf(behaviour, { entry: options.entry, fail: options.fail, pass: options.pass }, input);
  if ("error" in result) throw usageOf(result.error, behaviour);
  const document = result.document;

  if (!loaded.clean) {
    errLines(io, ["warning: the models are not clean; the join was made anyway.", `Run 'codegraph validate ${loaded.paths.join(" ")}' for the detail.`]);
  }
  const join = document.join;
  const joinedCount = document.targets.filter((target) => (target.joined ?? []).length > 0).length;
  errLine(io, `via: ${options.via}${options.exclude.length === 0 ? "" : `; exclude: ${options.exclude.map((entry) => entry.text).join(", ")}`}`);
  errLine(io, `join: ${from}`);
  errLine(
    io,
    `join: ${document.entry.label} — ${join?.command === undefined ? "no command" : `${join.command.name}, by ${join.source === "lowered" ? "line" : "code"}`}; ` +
      `${joinedCount} of ${count(document.targets.length, "target")} joined; ${count(join?.findings.length ?? 0, "finding")}.`,
  );

  const json = `${JSON.stringify(document, null, 2)}\n`;
  if (options.out !== undefined) {
    io.writeFile(options.out, json);
    errLine(io, `wrote ${Buffer.byteLength(json, "utf8")} bytes to ${options.out}.`);
  }
  if (options.json) io.out(json);
  else outLines(io, renderJoin(document, nameIn(behaviour, graph)));
  return loaded.clean ? EXIT.OK : EXIT.FINDINGS;
}

const REFUSALS_HINT = "A codegraph.refusals/1 document, as the synthesis is to write it: docs/scenarios.md (SC-12) gives its shape.";
const TWIN_HINT = "A twin document: its operations bind each operation id to a command, a view or unbound (docs/scenarios.md, SC-12).";

/** `--refusals FILE`, read and checked: every fault at once, each with its path. */
function readRefusals(path: string): ModelRefusals {
  const json = readJson(path, "refusals", REFUSALS_HINT);
  try {
    return parseRefusals(json);
  } catch (error) {
    throw documentError(error, path, "refusals", REFUSALS_HINT);
  }
}

/** `--twin FILE`, read and checked: the operations alone; every other key is tolerated. */
function readTwin(path: string): TwinOperations {
  const json = readJson(path, "twin", TWIN_HINT);
  try {
    return parseTwin(json);
  } catch (error) {
    throw documentError(error, path, "twin", TWIN_HINT);
  }
}

function readJson(path: string, flag: string, hint: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "no such file" : error instanceof SyntaxError ? `not JSON: ${error.message}` : String(error);
    throw new UsageError(`--${flag} ${path}: ${why}`, hint, { cause: error });
  }
}

function documentError(error: unknown, path: string, flag: string, hint: string): unknown {
  if (!(error instanceof JoinDocumentError)) return error;
  const lines = error.faults.map((fault) => `  ${fault}`);
  return new UsageError(`--${flag} ${path}: ${count(error.faults.length, "fault")}\n${lines.join("\n")}`, hint, { cause: error });
}

/** A joined refusal as the text prints it, with what joined it. */
function joinedLine(refusal: JoinedRefusal): string {
  const what = `${refusal.kind}${refusal.name === undefined ? "" : ` ${refusal.name}`}`;
  const by = refusal.by === "line" && refusal.at !== undefined ? `by line ${where(refusal.at)}` : `by code ${refusal.code ?? "?"}`;
  return `${what}  ${by}${refusal.statedIn === undefined ? "" : `, stated in ${refusal.statedIn}`}  [derivation]`;
}

/** The text a person reads: the entry, its command and what settled it, each target with what it joined and by what, the findings. */
export function renderJoin(document: ScenariosDocument, nameOf: (id: string) => string): string[] {
  const entry = document.entry;
  const join = document.join;
  const route = entry.verb === undefined && entry.route === undefined ? "" : ` — ${[entry.verb, entry.route].filter((part) => part !== undefined).join(" ")}`;
  const lines = [`${entry.label}${route}`, `  entry    ${entry.id} at ${where(entry.at)}`];
  const command = join?.command;
  if (command === undefined) lines.push("  command  none: see no-command below");
  else {
    lines.push(`  command  ${command.name}, handled by ${command.operation}`);
    const settled = command.settled;
    lines.push(
      settled.by === "twin"
        ? `  settled  the twin document binds operations[${JSON.stringify(settled.operationId)}] to ${command.name}${settled.handler === undefined ? "" : ` and names its handler ${settled.handler}`}`
        : `  settled  the lowered model's operation ${command.operation}, which handles ${command.name}, was lowered from the entry`,
    );
    // The scope per source: by code within the handler's list (codes are shared across commands), by line the whole model.
    const scope =
      join?.source === "lowered"
        ? "by line: the line a precondition's throw site keeps is the rule's place; any operation of the model, named when not the handler"
        : `by code: a refusal's code is the rule's; within ${command.operation}'s refusals alone`;
    lines.push(`  joined   ${scope}  [derivation]`);
  }
  lines.push(`  ${count(document.targets.length, "target")} in flow order; ${count(document.refused.length, "rule")} refused; ${count(document.stored, "stored rule")} no selector named.`);

  for (const target of document.targets) {
    const message = target.message === undefined ? "" : ` ${JSON.stringify(target.message)}`;
    lines.push("", `rule ${target.rule}  ${target.code ?? "(no code)"}  ${target.error}${message}${target.candidate === true ? "  [candidate]" : ""}`);
    lines.push(`  at       ${where(target.at)} in ${nameOf(target.operation)}`);
    if (target.joined === undefined) lines.push("  joined   not joined: the entry has no command");
    else if (target.joined.length === 0) lines.push("  joined   nothing: see no-model-rule below");
    else target.joined.forEach((refusal, index) => lines.push(`  ${index === 0 ? "joined  " : "        "} ${joinedLine(refusal)}`));
  }
  if (document.refused.length > 0) {
    lines.push("", "refused");
    for (const refused of document.refused) {
      lines.push(`  rule ${refused.rule}${refused.code === undefined ? "" : ` ${refused.code}`} (${refused.asked.join(", ")}) at ${where(refused.at)}: stored — every path to it passes below a storage crossing, so no request triggers it.`);
    }
  }
  const findings = join?.findings ?? [];
  lines.push("", findings.length === 0 ? "findings: none" : "findings  [derivation]");
  for (const finding of findings) lines.push(`  ${finding.finding}  ${finding.text}`);
  return lines;
}
