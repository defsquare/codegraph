import { crossesStorage, reachOf, type BehaviourDocument, type BehaviourEntry, type BehaviourRule, type Condition, type Place, type Taken } from "@codegraph/behaviour";
import { SCENARIOS_KIND, type Asked, type EntryCandidate, type PathStep, type PlacedCondition, type Refused, type ScenarioEntry, type Selection, type Target, type TargetsError, type TargetsResult } from "./model.js";

/**
 * THE TARGETS OF AN ENTRY (PLAN.md §32.3): its rules on the request path, in
 * flow order, each with the way to it. Everything here is read off the
 * behaviour document; "request path" is BH-5's walk (`reachOf`), called with
 * a visitor and never restated.
 */
export function targetsOf(document: BehaviourDocument, selection: Selection): TargetsResult {
  const found = entryOf(document, selection.entry);
  if ("error" in found) return found;
  const entry = found.entry;

  const flow = walk(document, entry.id);

  // The selection: each selector names rules within the entry's reach, or is an error.
  const asked = new Map<number, Set<Asked>>();
  const selectors: readonly (readonly [string, Asked])[] = [...selection.fail.map((text) => [text, "fail"] as const), ...selection.pass.map((text) => [text, "pass"] as const)];
  for (const [text, way] of selectors) {
    const named = rulesNamed(document, entry, text);
    if (named.length === 0) return { error: { kind: "no-rule", selector: text, entry: entry.id, codes: codesOf(document, entry) } };
    for (const rule of named) {
      const ways = asked.get(rule) ?? new Set<Asked>();
      ways.add(way);
      asked.set(rule, ways);
    }
  }
  const everything = selectors.length === 0;
  const waysOf = (rule: number): Asked[] => (everything ? ["fail", "pass"] : (["fail", "pass"] as const).filter((way) => asked.get(rule)?.has(way) === true));

  const order = [...flow.met.keys()];
  const targets: Target[] = [];
  order.forEach((rule, index) => {
    if (!everything && !asked.has(rule)) return;
    targets.push(targetOf(document.rules[rule]!, flow.met.get(rule)!, waysOf(rule), order.slice(0, index), flow.entered.get(flow.holder.get(rule)!) ?? 0));
  });

  const stored = entry.rules.filter((rule) => rule.where === "stored").map((rule) => rule.rule);
  const refused: Refused[] = stored
    .filter((rule) => asked.has(rule))
    .sort((a, b) => a - b)
    .map((rule) => {
      const held = document.rules[rule]!;
      return { rule, ...(held.code === undefined ? {} : { code: held.code }), at: held.at, asked: waysOf(rule), reason: "stored" as const };
    });

  return {
    document: {
      kind: SCENARIOS_KIND,
      corpus: document.corpus,
      entry: scenarioEntry(entry),
      targets,
      refused,
      stored: stored.filter((rule) => !asked.has(rule)).length,
    },
  };
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

interface Flow {
  /** Each request-path rule with the call steps of its first request-side meeting, in the order met. */
  readonly met: Map<number, readonly Taken[]>;
  /** The operation whose steps hold each met rule's raise. */
  readonly holder: Map<number, string>;
  /** Per operation: the call steps of the request side that call it. */
  readonly entered: Map<string, number>;
}

/**
 * BH-5's walk with a visitor. An operation is expanded from the request at
 * most once, so each request-side call step is counted once, and a rule's
 * first request-side meeting is the first path of the depth-first walk to it.
 */
function walk(document: BehaviourDocument, entry: string): Flow {
  const met = new Map<number, readonly Taken[]>();
  const holder = new Map<number, string>();
  const entered = new Map<string, number>();
  reachOf(
    entry,
    (id) => document.operations[id]?.steps,
    (step, operation, stored, path) => {
      if (stored) return;
      if (step.t === "raise" && !met.has(step.rule)) {
        met.set(step.rule, [...path]);
        holder.set(step.rule, operation);
      } else if (step.t === "call" && !crossesStorage(document.operations[operation]?.steps)) {
        entered.set(step.operation, (entered.get(step.operation) ?? 0) + 1);
      }
    },
  );
  return { met, holder, entered };
}

function targetOf(rule: BehaviourRule, taken: readonly Taken[], asked: Asked[], before: number[], entered: number): Target {
  const path: PathStep[] = taken.map(({ step }) => ({
    operation: step.operation,
    at: placeOf(step.at),
    ...(step.via === undefined ? {} : { via: step.via }),
    ...(step.inferred === undefined ? {} : { inferred: true as const }),
  }));
  const outer: PlacedCondition[] = [];
  for (const { step } of taken) for (const condition of step.under ?? []) outer.push(placed(condition, step.at.file));
  const own = rule.under.at(-1);
  for (const condition of rule.under.slice(0, -1)) outer.push(placed(condition, rule.at.file));
  const candidate = path.some((step) => step.via !== undefined || step.inferred === true);
  return {
    rule: rule.id,
    operation: rule.operation,
    error: rule.error,
    ...(rule.code === undefined ? {} : { code: rule.code }),
    ...(rule.message === undefined ? {} : { message: rule.message }),
    at: rule.at,
    asked,
    path,
    ...(candidate ? { candidate: true as const } : {}),
    ...(own === undefined ? {} : { own: placed(own, rule.at.file) }),
    outer,
    before,
    entered,
  };
}

const placeOf = (at: Place): Place => (at.endLine === undefined ? { file: at.file, line: at.line } : { file: at.file, line: at.line, endLine: at.endLine });

function placed(condition: Condition, file: string): PlacedCondition {
  return {
    k: condition.k,
    ...(condition.source === undefined ? {} : { source: condition.source }),
    ...(condition.branch === undefined ? {} : { branch: condition.branch }),
    ...(condition.case === undefined ? {} : { case: condition.case }),
    at: { file, line: condition.line },
  };
}

// ---------------------------------------------------------------------------
// The selection
// ---------------------------------------------------------------------------

const NUMBER = /^(?:0|[1-9][0-9]*)$/u;
const PLACED = /^([^@]+)@(.+):([1-9][0-9]*)$/u;

/** The rules within the entry's reach a selector names: by number, by `CODE@file:line`, else by code. */
function rulesNamed(document: BehaviourDocument, entry: BehaviourEntry, text: string): number[] {
  const reach = entry.rules.map((rule) => rule.rule);
  if (NUMBER.test(text)) return reach.filter((rule) => rule === Number(text));
  const site = PLACED.exec(text);
  if (site !== null) {
    const [, code, file, line] = site;
    return reach.filter((rule) => {
      const held = document.rules[rule]!;
      return held.code === code && held.at.file === file && held.at.line === Number(line);
    });
  }
  return reach.filter((rule) => document.rules[rule]!.code === text);
}

/** The codes of the rules within the entry's reach, sorted, each once. */
function codesOf(document: BehaviourDocument, entry: BehaviourEntry): string[] {
  const codes = new Set<string>();
  for (const { rule } of entry.rules) {
    const code = document.rules[rule]!.code;
    if (code !== undefined) codes.add(code);
  }
  return [...codes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// ---------------------------------------------------------------------------
// The entry
// ---------------------------------------------------------------------------

function entryOf(document: BehaviourDocument, query: string): { readonly entry: BehaviourEntry } | { readonly error: TargetsError } {
  const answering = document.entries.filter((entry) => entry.id === query || entry.declared?.["name"] === query || entry.label === query);
  if (answering.length === 1) return { entry: answering[0]! };
  const kind = answering.length === 0 ? ("no-entry" as const) : ("several-entries" as const);
  return { error: { kind, entry: query, candidates: (answering.length === 0 ? document.entries : answering).map(candidateOf) } };
}

function candidateOf(entry: BehaviourEntry): EntryCandidate {
  const name = entry.declared?.["name"];
  return { id: entry.id, label: entry.label, ...(name === undefined ? {} : { name }) };
}

function scenarioEntry(entry: BehaviourEntry): ScenarioEntry {
  return {
    id: entry.id,
    label: entry.label,
    ...(entry.verb === undefined ? {} : { verb: entry.verb }),
    ...(entry.route === undefined ? {} : { route: entry.route }),
    ...(entry.declared === undefined ? {} : { declared: entry.declared }),
    at: entry.at,
  };
}
