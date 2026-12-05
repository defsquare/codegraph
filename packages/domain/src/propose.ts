import { namePatternMatcher, patternFault, type CodeGraph } from "@codegraph/analyzer";
import type { EntityId } from "@codegraph/core";
import { CONTEXTS_KIND, ContextsError, parseContexts, type ContextsFile } from "./contexts.js";
import { compareText } from "./keys.js";
import { lower, type LowerOptions } from "./lower.js";
import { CLASSIFICATIONS, DOWNSTREAM_PATTERNS, MAP_PATTERNS, SYMMETRIC_PATTERNS, UPSTREAM_PATTERNS, type DomainModel } from "./model.js";
import { isBareName } from "./names.js";
import type { ModuleReading, Readings } from "./readings.js";

/**
 * `codegraph domain contexts` (PLAN.md §31.8, DM-26): a model writes the contexts file in ONE call, from what the
 * lowering already holds — the modules it prints with their descriptions and their bounded-context and
 * shared-kernel hints, the folded import graph between them — and the words two modules use in two senses. Its
 * answer is checked on receipt as BD-10 checks a proposed boundaries file: what names nothing the model holds is
 * dropped and listed, a module two contexts name is resolved or its patterns dropped, and the file that remains
 * must parse and lower with no fault. Pure: the CLI calls the provider and writes the file.
 */

/** Output tokens assumed for the one call: not measured. */
export const CONTEXTS_COMPLETION_TOKENS = 1500;
/** At most this many words in two senses are shown, the most senses first. */
export const CONTEXTS_WORDS_SHOWN = 60;

export interface CensusModule {
  readonly name: string;
  readonly description: string | undefined;
  /** `boundedContextHint`s of the module's own reading and of the files folded into it: `Name: rationale`. */
  readonly hints: readonly string[];
  readonly sharedKernel: readonly string[];
  /** How many domain elements the lowering prints in it. */
  readonly elements: number;
}

/** A word whose senses differ between modules, or within one: `insights --polysemy`'s, passed in by the CLI. */
export interface CensusWord {
  readonly word: string;
  readonly senses: readonly { readonly module: string; readonly sense: string }[];
}

export interface ContextsCensus {
  readonly level: "module" | "directory";
  readonly modules: readonly CensusModule[];
  /** The folded import graph between printed modules: `from` depends on `to`. */
  readonly imports: readonly { readonly from: string; readonly to: string }[];
  readonly words: { readonly shown: readonly CensusWord[]; readonly omitted: number };
}

/** The census of a model lowered with NO contexts file: one context holds every module, so every import is kept. */
export function contextsCensus(model: DomainModel, readings: Readings, words: readonly CensusWord[]): ContextsCensus {
  const modules = model.contexts.flatMap((context) => context.modules);
  const census = modules.map((module): CensusModule => {
    const own = module.entities
      .map((id) => ({ id, reading: readings.get(id) }))
      .filter((item): item is { id: EntityId; reading: ModuleReading } => item.reading !== undefined && (item.reading.level === "module" || item.reading.level === "directory"));
    return {
      name: module.name,
      description: module.description,
      hints: own.flatMap(({ reading }) => (reading.boundedContextHint === null ? [] : [`${reading.boundedContextHint.name}: ${reading.boundedContextHint.rationale}`])),
      sharedKernel: own.flatMap(({ reading }) => (reading.sharedKernelHint === null ? [] : [reading.sharedKernelHint])),
      elements: module.elements.length,
    };
  });
  const imports = modules.flatMap((module) => module.dependsOn.map((item) => ({ from: module.name, to: item.target.name })));
  const sorted = [...words].sort((a, b) => b.senses.length - a.senses.length || compareText(a.word, b.word));
  return {
    level: model.fold === undefined ? "module" : "directory",
    modules: census,
    imports,
    words: { shown: sorted.slice(0, CONTEXTS_WORDS_SHOWN), omitted: Math.max(0, sorted.length - CONTEXTS_WORDS_SHOWN) },
  };
}

// ---------------------------------------------------------------------------
// The request: one call
// ---------------------------------------------------------------------------

export interface ContextsRequest {
  readonly model: string;
  readonly system: string;
  readonly user: string;
  readonly schemaName: string;
  readonly jsonSchema: Record<string, unknown>;
}

const nullable = (type: string): { type: [string, "null"] } => ({ type: [type, "null"] });
const strict = (properties: Record<string, unknown>): Record<string, unknown> => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

/** The answer's schema, strict (every key required, nullable where it may be absent): the contexts file as lists. */
export const CONTEXTS_ANSWER_SCHEMA: Record<string, unknown> = strict({
  organization: nullable("string"),
  contexts: { type: "array", items: strict({ name: { type: "string" }, shortname: nullable("string"), modules: { type: "array", items: { type: "string" } } }) },
  map: { type: "array", items: strict({ from: { type: "string" }, to: { type: "string" }, pattern: { type: "string", enum: [...MAP_PATTERNS] } }) },
  subdomains: {
    type: "array",
    items: strict({ name: { type: "string" }, classification: { type: "string", enum: [...CLASSIFICATIONS] }, contexts: { type: "array", items: { type: "string" } } }),
  },
});

const SYSTEM = [
  "You propose the bounded contexts of a codebase, as a domain-driven designer would, from a census of its modules.",
  "A bounded context is a boundary inside which every word has one meaning. Group modules whose language is one; split where a word changes sense.",
  "",
  "Rules:",
  "- Every module listed belongs to exactly ONE context. Name modules by patterns over their names, exactly as listed: a name alone, or with `*`, which matches any run of characters, separators included (`packages/order/*`). No other wildcard.",
  "- Never write a module name the census does not list; never let two contexts' patterns match one module.",
  "- A context's name is PascalCase. Its shortname, when you give one, is two to four capital letters; else null.",
  `- The map gives the pattern between two contexts, one entry per pair: ${UPSTREAM_PATTERNS.join(", ")} (stated by the upstream context), ${DOWNSTREAM_PATTERNS.join(", ")} (by the downstream one), ${SYMMETRIC_PATTERNS.join(", ")} (symmetric). Which context is downstream is read from the imports, not from you: \`from\` and \`to\` only name the pair. Give an entry only for two contexts the imports connect.`,
  `- Subdomains are the problem space: name each part of the business the contexts are models of, classify it ${CLASSIFICATIONS.join(", ")}, and list the contexts that model it. organization names the business; null when the census does not tell it, and then no subdomain.`,
  "- Fewer, larger contexts are better than one per module. One context for the whole codebase is a valid answer.",
].join("\n");

function material(census: ContextsCensus): string {
  const lines = [`## Modules (${census.modules.length}, ${census.level === "directory" ? "each a directory of files" : "each a code module"})`];
  for (const module of census.modules) {
    lines.push(`- ${module.name} — ${module.elements} element${module.elements === 1 ? "" : "s"}${module.description === undefined ? "" : `: ${module.description}`}`);
    for (const hint of module.hints) lines.push(`  bounded-context hint: ${hint}`);
    for (const hint of module.sharedKernel) lines.push(`  shared-kernel hint: ${hint}`);
  }
  lines.push("", `## Imports between modules (${census.imports.length}): the first depends on the second`);
  for (const item of census.imports) lines.push(`- ${item.from} -> ${item.to}`);
  lines.push("", `## Words in two senses (${census.words.shown.length}${census.words.omitted === 0 ? "" : `, ${census.words.omitted} more not shown`})`);
  for (const word of census.words.shown) {
    lines.push(`- ${word.word}: ${word.senses.map((sense) => `${sense.module}: ${sense.sense}`).join("; ")}`);
  }
  return lines.join("\n");
}

/** The one call: the same on every run of the same census and model. */
export function contextsRequest(census: ContextsCensus, model: string): ContextsRequest {
  return { model, system: SYSTEM, user: material(census), schemaName: "codegraph_contexts", jsonSchema: CONTEXTS_ANSWER_SCHEMA };
}

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

/** Why a proposed item is not in the file. */
export const CONTEXTS_DROP_REASONS = [
  "a module the model does not hold",
  "matches no module",
  "not a pattern",
  "names a module another context names",
  "duplicate",
  "no pattern left",
  "not an identifier",
  "unknown context",
  "unknown pattern",
  "unknown classification",
  "with itself",
  "no organization",
] as const;
export type ContextsDropReason = (typeof CONTEXTS_DROP_REASONS)[number];

export interface DroppedItem {
  /** `context X`, `pattern "p" of X`, `shortname of X`, `map X–Y`, `subdomain S`, `subdomain S: context X`. */
  readonly what: string;
  readonly reason: ContextsDropReason;
  readonly detail: string | undefined;
}

export interface ContextsProposal {
  /** The file, without its proposal header: the CLI stamps it. Keys in the order the file is written. */
  readonly document: Record<string, unknown>;
  readonly file: ContextsFile;
  readonly kept: { readonly contexts: number; readonly patterns: number; readonly map: number; readonly subdomains: number };
  readonly dropped: readonly DroppedItem[];
}

/** An answer that is not the schema's shape, or that keeps nothing: nothing is written. */
export class ContextsAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextsAnswerError";
  }
}

interface Answer {
  readonly organization: string | null;
  readonly contexts: readonly { readonly name: string; readonly shortname: string | null; readonly modules: readonly string[] }[];
  readonly map: readonly { readonly from: string; readonly to: string; readonly pattern: string }[];
  readonly subdomains: readonly { readonly name: string; readonly classification: string; readonly contexts: readonly string[] }[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function answerOf(json: unknown): Answer {
  const bad = (what: string): never => {
    throw new ContextsAnswerError(`the answer is not the schema's shape: ${what}`);
  };
  if (!isObject(json)) return bad("not an object");
  const { organization, contexts, map, subdomains } = json;
  if (organization !== null && typeof organization !== "string") bad("organization is neither a string nor null");
  if (!Array.isArray(contexts) || !contexts.every((c) => isObject(c) && typeof c["name"] === "string" && (c["shortname"] === null || typeof c["shortname"] === "string") && isStrings(c["modules"]))) {
    bad("contexts is not a list of { name, shortname, modules }");
  }
  if (!Array.isArray(map) || !map.every((m) => isObject(m) && typeof m["from"] === "string" && typeof m["to"] === "string" && typeof m["pattern"] === "string")) {
    bad("map is not a list of { from, to, pattern }");
  }
  if (!Array.isArray(subdomains) || !subdomains.every((s) => isObject(s) && typeof s["name"] === "string" && typeof s["classification"] === "string" && isStrings(s["contexts"]))) {
    bad("subdomains is not a list of { name, classification, contexts }");
  }
  return json as unknown as Answer;
}

/** Module entities a pattern names in the graph: how broad it is, to settle two contexts naming one module. */
function breadth(graph: CodeGraph, pattern: string): number {
  return namePatternMatcher(graph, pattern)
    .matchingIds()
    .filter((id) => graph.entity(id)?.traits.includes("TModule") === true).length;
}

type Held = Map<string, { readonly shortname: string | undefined; modules: string[] }>;

/**
 * The answer checked, then lowered until it holds. A pattern that matches no module the lowering reads is dropped
 * (`a module the model does not hold` with no `*`, `matches no module` with one); of two patterns naming one module,
 * the broader (more module entities matched) is dropped and the narrower kept, both when they are as broad; a
 * context left with no pattern goes, and every map entry and subdomain entry that named it. The file that remains
 * parses and lowers with no fault: each round drops one pattern at least, so the loop ends.
 */
export function receiveContexts(graph: CodeGraph, readings: Readings, json: unknown, options: Pick<LowerOptions, "level" | "depth" | "name"> = {}): ContextsProposal {
  const answer = answerOf(json);
  const dropped: DroppedItem[] = [];
  const drop = (what: string, reason: ContextsDropReason, detail?: string): void => {
    dropped.push({ what, reason, detail });
  };

  // The contexts, their names and patterns, refused as the parser would refuse them.
  const contexts: Held = new Map();
  const owner = new Map<string, string>();
  for (const item of answer.contexts) {
    const name = item.name.trim();
    if (name === "" || contexts.has(name)) {
      drop(`context ${JSON.stringify(item.name)}`, "duplicate");
      continue;
    }
    let shortname: string | undefined;
    if (item.shortname !== null && item.shortname.trim() !== "") {
      if (isBareName(item.shortname, "identifier")) shortname = item.shortname;
      else drop(`shortname of ${name}`, "not an identifier", item.shortname);
    }
    const modules: string[] = [];
    for (const pattern of item.modules) {
      const what = `pattern "${pattern}" of ${name}`;
      if (pattern === "" || patternFault(pattern) !== undefined) drop(what, "not a pattern");
      else if (modules.includes(pattern)) drop(what, "duplicate");
      else if (owner.has(pattern)) drop(what, "names a module another context names", `${owner.get(pattern) ?? ""} writes the same pattern`);
      else {
        owner.set(pattern, name);
        modules.push(pattern);
      }
    }
    contexts.set(name, { shortname, modules });
  }

  const lowerOptions: LowerOptions = { level: options.level, depth: options.depth, name: options.name };
  for (;;) {
    for (const [name, context] of contexts) {
      if (context.modules.length > 0) continue;
      contexts.delete(name);
      drop(`context ${name}`, "no pattern left");
    }
    if (contexts.size === 0) throw new ContextsAnswerError("no context of the answer names a module the model holds: nothing to write");
    const { file, lost } = fileOf(answer, contexts);
    try {
      const model = lower(graph, readings, { ...lowerOptions, contexts: file });
      const empty = model.summary.contextsFile?.emptyPatterns ?? [];
      if (empty.length === 0) return proposalOf(file, [...dropped, ...lost]);
      for (const item of empty) {
        const context = contexts.get(item.context);
        if (context !== undefined) context.modules = context.modules.filter((pattern) => pattern !== item.pattern);
        drop(`pattern "${item.pattern}" of ${item.context}`, item.pattern.includes("*") ? "matches no module" : "a module the model does not hold");
      }
    } catch (error) {
      if (!(error instanceof ContextsError)) throw error;
      // A fault no pattern can settle (a context named after the model while some module is named by none): said, not guessed.
      if (error.issues.some((issue) => issue.conflict === undefined)) throw new ContextsAnswerError(error.message);
      const losers = new Set<string>();
      for (const issue of error.issues) {
        const [a, b] = issue.conflict?.patterns ?? [];
        if (a === undefined || b === undefined) continue;
        const [wa, wb] = [breadth(graph, a.pattern), breadth(graph, b.pattern)];
        for (const [loser, winner] of wa > wb ? [[a, b]] : wb > wa ? [[b, a]] : [[a, b], [b, a]]) {
          if (loser === undefined || winner === undefined || losers.has(`${loser.context}\u0000${loser.pattern}`)) continue;
          losers.add(`${loser.context}\u0000${loser.pattern}`);
          const context = contexts.get(loser.context);
          if (context !== undefined) context.modules = context.modules.filter((pattern) => pattern !== loser.pattern);
          drop(`pattern "${loser.pattern}" of ${loser.context}`, "names a module another context names", `${issue.conflict?.module ?? ""}, which ${winner.context} names with "${winner.pattern}"`);
        }
      }
    }
  }
}

/** The file of what is held so far, with the map entries and subdomain entries the held contexts cannot carry. */
function fileOf(answer: Answer, contexts: Held): { file: ContextsFile; lost: DroppedItem[] } {
  const lost: DroppedItem[] = [];
  const drop = (what: string, reason: ContextsDropReason, detail?: string): void => {
    lost.push({ what, reason, detail });
  };
  const map: { from: string; to: string; pattern: string }[] = [];
  const pairs = new Set<string>();
  for (const item of answer.map) {
    const what = `map ${item.from}–${item.to}`;
    if (!(MAP_PATTERNS as readonly string[]).includes(item.pattern)) drop(what, "unknown pattern", item.pattern);
    else if (!contexts.has(item.from) || !contexts.has(item.to)) drop(what, "unknown context");
    else if (item.from === item.to) drop(what, "with itself");
    else {
      const pair = [item.from, item.to].sort().join("\u0000");
      if (pairs.has(pair)) drop(what, "duplicate");
      else {
        pairs.add(pair);
        map.push({ from: item.from, to: item.to, pattern: item.pattern });
      }
    }
  }
  const organization = answer.organization === null || answer.organization.trim() === "" ? undefined : answer.organization;
  const subdomains: { name: string; classification: string; contexts: string[] }[] = [];
  for (const item of answer.subdomains) {
    const what = `subdomain ${item.name}`;
    if (organization === undefined) drop(what, "no organization");
    else if (item.name.trim() === "" || subdomains.some((subdomain) => subdomain.name === item.name)) drop(what, "duplicate");
    else if (!(CLASSIFICATIONS as readonly string[]).includes(item.classification)) drop(what, "unknown classification", item.classification);
    else {
      const listed = [...new Set(item.contexts)];
      for (const name of listed) if (!contexts.has(name)) drop(`${what}: context ${name}`, "unknown context");
      subdomains.push({ name: item.name, classification: item.classification, contexts: listed.filter((name) => contexts.has(name)) });
    }
  }
  return { file: parseContexts(documentOf(organization, contexts, map, subdomains)), lost };
}

function documentOf(
  organization: string | undefined,
  contexts: ReadonlyMap<string, { readonly shortname: string | undefined; readonly modules: readonly string[] }>,
  map: readonly { readonly from: string; readonly to: string; readonly pattern: string }[],
  subdomains: readonly { readonly name: string; readonly classification: string; readonly contexts: readonly string[] }[],
): Record<string, unknown> {
  return {
    kind: CONTEXTS_KIND,
    ...(organization === undefined ? {} : { organization }),
    contexts: Object.fromEntries(
      [...contexts].map(([name, context]) => [name, { ...(context.shortname === undefined ? {} : { shortname: context.shortname }), modules: [...context.modules] }]),
    ),
    ...(map.length === 0 ? {} : { map: map.map((item) => ({ from: item.from, to: item.to, pattern: item.pattern })) }),
    ...(subdomains.length === 0 ? {} : { subdomains: Object.fromEntries(subdomains.map((item) => [item.name, { classification: item.classification, contexts: [...item.contexts] }])) }),
  };
}

function proposalOf(file: ContextsFile, dropped: readonly DroppedItem[]): ContextsProposal {
  const contexts = new Map(file.contexts.map((context) => [context.name, { shortname: context.shortname, modules: context.modules }]));
  return {
    document: documentOf(file.organization, contexts, file.map, file.subdomains),
    file,
    kept: {
      contexts: file.contexts.length,
      patterns: file.contexts.reduce((total, context) => total + context.modules.length, 0),
      map: file.map.length,
      subdomains: file.subdomains.length,
    },
    dropped,
  };
}
