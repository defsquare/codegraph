import type { BehaviourDocument, Place } from "@codegraph/behaviour";

/**
 * THE SCENARIOS DOCUMENT (`codegraph.scenarios/1`, PLAN.md §32.3): for one
 * entry point, the rules a scenario is to be written for, each with what the
 * behaviour document says of the way to it. From M32a it holds the targets
 * alone; the join, the witnesses and the runs come after (docs/scenarios.md).
 *
 * Three kinds of knowledge, as in the behaviour document (never merged):
 *
 *  - a FACT of the behaviour document: a rule, its place, the call steps on
 *    the way, the constructs each is written under.
 *  - a CANDIDATE: a target whose path holds a call step dispatch chose (`via`)
 *    or whose edge is an inference (`inferred`).
 *  - a READING made by a stated rule: `own` and `before`. Each rule is written
 *    beside the field, with where it is wrong.
 *
 * Never stored, never read back by codegraph.
 */
export const SCENARIOS_KIND = "codegraph.scenarios/1";

export type { Place };

/** Which way a rule is asked: a run it refuses, a run that passes it. */
export type Asked = "fail" | "pass";

/** A construct on the way to a raise site, with the FILE it is written in (a behaviour Condition holds a line only). */
export interface PlacedCondition {
  readonly k: string;
  readonly source?: string;
  readonly branch?: "then" | "else";
  readonly case?: string;
  readonly at: Place;
}

/** A call step taken: the last one enters the operation that holds the raise site. Empty path: the entry's own operation holds it. */
export interface PathStep {
  /** The operation the step enters. */
  readonly operation: string;
  /** The call site, in the calling operation's file. */
  readonly at: Place;
  /** CANDIDATE: the declaration the site names, when dispatch chose `operation` (BH-2). */
  readonly via?: string;
  /** CANDIDATE: the edge is an inference of the extractor. */
  readonly inferred?: true;
}

/** A rule on the entry's request path, with what the way to it says. */
export interface Target {
  /** The rule's number in the behaviour document. */
  readonly rule: number;
  /** The named operation the site belongs to, as the behaviour document holds it. */
  readonly operation: string;
  readonly error: string;
  /** READING of the behaviour document (BH-4). */
  readonly code?: string;
  /** READING of the behaviour document (BH-4). */
  readonly message?: string;
  readonly at: Place;
  /** Sorted: fail, pass. */
  readonly asked: readonly Asked[];
  /**
   * The call steps from the entry to the operation whose steps hold the raise:
   * the first path of BH-5's walk (depth first, own steps in source order) that
   * reaches it from the request side.
   */
  readonly path: readonly PathStep[];
  /** CANDIDATE: a step of the path has `via` or `inferred`. */
  readonly candidate?: true;
  /**
   * READING: the innermost construct the site is written under is the rule's
   * own condition, the one a scenario flips. Wrong where a site's own test is
   * not the innermost construct (a `for` written around one `if`, a guard
   * clause that returned earlier and is no construct at all). Absent: the site
   * is written under nothing.
   */
  readonly own?: PlacedCondition;
  /**
   * The constructs a run must pass to reach the site, outermost first: the
   * `under` of every call step of the path, in path order, then the rule's own
   * `under` but its last. Facts; that a run must hold them all is the path's.
   */
  readonly outer: readonly PlacedCondition[];
  /**
   * READING: the request-path rules met earlier in the walk, selected or not,
   * in flow order — source order read as evaluation order. Wrong where a loop,
   * an early return or two exclusive branches reorder: a rule listed may never
   * run before this one, or run after it.
   */
  readonly before: readonly number[];
  /** How many call steps of the request side call the operation whose steps hold the raise. More than one: several ways in. */
  readonly entered: number;
}

/** A rule a selector named that no scenario can be written for. */
export interface Refused {
  readonly rule: number;
  readonly code?: string;
  readonly at: Place;
  readonly asked: readonly Asked[];
  /** `stored`: every path to it passes below a storage crossing (BH-5), so no request triggers it. */
  readonly reason: "stored";
}

/** The entry, as the behaviour document names it (BH-7). */
export interface ScenarioEntry {
  readonly id: string;
  readonly label: string;
  readonly verb?: string;
  readonly route?: string;
  readonly declared?: Readonly<Record<string, string>>;
  readonly at: Place;
}

export interface ScenariosDocument {
  readonly kind: typeof SCENARIOS_KIND;
  readonly corpus: BehaviourDocument["corpus"];
  readonly entry: ScenarioEntry;
  /** In flow order. */
  readonly targets: readonly Target[];
  /** By rule number. */
  readonly refused: readonly Refused[];
  /** The entry's stored rules that no selector named. */
  readonly stored: number;
}

/**
 * What to target. A rule selector is a rule's number, a code (every rule
 * within the entry's reach that carries it) or `CODE@file:line`. No selector
 * at all: every request-path rule, asked both ways.
 */
export interface Selection {
  /** An entry's id, the name it declares (`declared.name`) or its label: exact. */
  readonly entry: string;
  readonly fail: readonly string[];
  readonly pass: readonly string[];
}

/** An entry as an error lists it. */
export interface EntryCandidate {
  readonly id: string;
  readonly label: string;
  readonly name?: string;
}

/** What the selection could not be read as. Values, never thrown: the command line words them. */
export type TargetsError =
  /** No entry has this id, name or label; `candidates` lists every entry. */
  | { readonly kind: "no-entry"; readonly entry: string; readonly candidates: readonly EntryCandidate[] }
  /** Several entries answer to it; `candidates` lists them. */
  | { readonly kind: "several-entries"; readonly entry: string; readonly candidates: readonly EntryCandidate[] }
  /** A selector that names no rule within the entry's reach; `codes` lists the codes there are. */
  | { readonly kind: "no-rule"; readonly selector: string; readonly entry: string; readonly codes: readonly string[] };

export type TargetsResult = { readonly document: ScenariosDocument } | { readonly error: TargetsError };
