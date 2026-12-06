import type { BehaviourDocument, Place } from "@codegraph/behaviour";

/**
 * THE SCENARIOS DOCUMENT (`codegraph.scenarios/1`, PLAN.md §32.3): for one
 * entry point, the rules a scenario is to be written for, each with what the
 * behaviour document says of the way to it. From M32a it holds the targets
 * alone; the join, the witnesses and the runs come after (docs/scenarios.md).
 *
 * Four kinds of knowledge, as in the behaviour document (never merged):
 *
 *  - a FACT of the behaviour document: a rule, its place, the call steps on
 *    the way, the constructs each is written under. From M32b, a FACT of the
 *    model joined against: a refusal, its code or its line, the command a twin
 *    document binds an entry to.
 *  - a CANDIDATE: a target whose path holds a call step dispatch chose (`via`)
 *    or whose edge is an inference (`inferred`).
 *  - a READING made by a stated rule: `own` and `before`. Each rule is written
 *    beside the field, with where it is wrong.
 *  - a DERIVATION (M32b): the join, which refusal of the model a raise site
 *    is. Made by equality alone: by code within the entry's command (several
 *    commands may share a code), by line anywhere in the lowered model (a
 *    line is the raise site's address). Printed with what joined each pair.
 *    Never a name or a message read.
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
  /**
   * DERIVATION (M32b, PLAN.md §32.4): the refusals of the entry's command this
   * rule is, each with what joined it (a line or a code). Present when the
   * document holds a join and the entry has a command; empty: the
   * `no-model-rule` finding says why. Absent from a document without a join.
   */
  readonly joined?: readonly JoinedRefusal[];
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
  /** DERIVATION (M32b): the entry's command and the findings of the join. Absent: no join was asked (M32a's document, byte for byte). */
  readonly join?: Join;
}

// ---------------------------------------------------------------------------
// The join (M32b, PLAN.md §32.4, docs/scenarios.md SC-10 to SC-14)
// ---------------------------------------------------------------------------

/**
 * A refusal of a domain model, as the join reads it: FACTS of the model it
 * comes from (the lowered model's precondition, or the refusals document's
 * entry), never re-read from a Specy text. `kind` is OPEN: the synthesis owns
 * the vocabulary (`precondition`, `not-in-state`, `not-found`, `invariant`…).
 */
export interface ModelRefusal {
  readonly kind: string;
  /** The precondition's or the invariant's name; a `not-found` or `not-in-state` refusal may have none. */
  readonly name?: string;
  /** The reason the model words: a precondition's violation reason, the reason the synthesis gives. */
  readonly text?: string;
  /** The code the twin answers it with, RESOLVED by whoever wrote the refusals (the synthesis): what a join by code reads. */
  readonly code?: string;
  /** The throw-site line the lowered model keeps for it: what a join by line reads. Absent: it can never join by line. */
  readonly at?: { readonly file: string; readonly line: number };
  /**
   * Where the model states it, when that is not the handling operation (an element's or an operation's name):
   * the refusals document's own, or, joined by line, the lowered operation that keeps the precondition.
   */
  readonly statedIn?: string;
}

/** One command of the model: the operation that handles it, and every refusal trying the command can answer with. */
export interface CommandRefusals {
  readonly command: string;
  readonly operation: string;
  /** The lowered model's: the code entities the handling operation was lowered from, how an entry finds its command there. */
  readonly entities?: readonly string[];
  readonly refusals: readonly ModelRefusal[];
}

/**
 * THE MODEL'S SIDE OF THE JOIN, from either source: `lowered`, the
 * `DomainModel` codegraph lowers (its preconditions, by line), or `document`,
 * a `codegraph.refusals/1` document the synthesis writes (by code).
 */
export interface ModelRefusals {
  readonly source: JoinSource;
  readonly commands: readonly CommandRefusals[];
  /**
   * Every refusal the model keeps on a line, with the operation that states
   * it, whatever command (if any) that operation handles: what a join by line
   * reads, since a line is the raise site's own address (the whole lowered
   * model is its scope; one not the handler's is joined with `statedIn`).
   */
  readonly placed: readonly { readonly operation: string; readonly refusal: ModelRefusal }[];
}

export type JoinSource = "lowered" | "document";

/** What a twin document binds one of its operations to: the part of it the join reads (Specy's `TwinBinding`). */
export type TwinBinding =
  | { readonly kind: "command"; readonly command: string; readonly operation?: string }
  | { readonly kind: "view"; readonly view: "read" | "list" | "created" | "evaluate"; readonly of: string }
  | { readonly kind: "unbound"; readonly why: string };

/** A twin document's `operations`, by operation id: the name an entry declares (BH-7). */
export type TwinOperations = ReadonlyMap<string, TwinBinding>;

/** The model to join against: the lowered model finds an entry's command by its entities, a refusals document through the twin. */
export type JoinInput =
  | { readonly source: "lowered"; readonly refusals: ModelRefusals }
  | { readonly source: "document"; readonly refusals: ModelRefusals; readonly twin: TwinOperations };

/** DERIVATION: a refusal a rule was joined to, and what joined them. */
export interface JoinedRefusal extends ModelRefusal {
  /** `line`: the rule's place is the line the model keeps (lowered model); `code`: the rule's code is the refusal's (refusals document). */
  readonly by: "line" | "code";
}

/** The entry's command, and the FACT that settled it. */
export interface JoinCommand {
  readonly name: string;
  /**
   * The operation that handles it. By code, the join's scope and nowhere else (its list of refusals); by line, the
   * operation whose preconditions `model-only` reads, the join itself reaching any precondition on the rule's line.
   */
  readonly operation: string;
  readonly settled:
    /** The twin document binds the name the entry declares to this command (and names its handler, when it does). */
    | { readonly by: "twin"; readonly operationId: string; readonly handler?: string }
    /** The lowered model's operation that handles a command was lowered from the entry. */
    | { readonly by: "lowered"; readonly entity: string };
}

/** A rule as a finding names it: its number, place and message (the message tells two sites apart on the wire). */
export interface RuleRef {
  readonly rule: number;
  readonly at: Place;
  readonly message?: string;
}

/**
 * What the join could not do, each RECOMPUTABLE from the inputs and worded
 * with what a person needs to act. `no-command` is the entry's; `no-model-rule`
 * a selected target's; `shared-code`, `model-only` and `stored-only` are the
 * whole entry's, whatever the selection.
 */
export type JoinFinding =
  | {
      readonly finding: "no-command";
      /**
       * `view`: the twin binds the entry to a read, list, created or evaluate; `unbound`: the twin says it does not
       * answer it; `no-binding`: the twin has no operation of the name the entry declares (or it declares none);
       * `not-in-refusals`: the refusals document holds no such command (or no such handler of it);
       * `several-operations`: several operations handle the command and nothing names one; `no-handler`: no
       * operation of the lowered model that handles a command was lowered from the entry.
       */
      readonly case: "view" | "unbound" | "no-binding" | "not-in-refusals" | "several-operations" | "no-handler";
      /** The operations that answered, for `several-operations`. */
      readonly operations?: readonly string[];
      readonly text: string;
    }
  | {
      readonly finding: "no-model-rule";
      readonly rule: number;
      readonly at: Place;
      /**
       * `no-code`: the rule carries no code (refusals document); `code-not-carried`: no refusal of the command's
       * operation carries its code; `no-refusal-on-line`: no precondition of the whole lowered model keeps its line.
       */
      readonly case: "no-code" | "code-not-carried" | "no-refusal-on-line";
      /** By code, information and never a join: the other commands whose refusals carry the code. Empty by line. */
      readonly elsewhere: readonly { readonly operation: string; readonly command?: string; readonly name?: string }[];
      readonly text: string;
    }
  | { readonly finding: "shared-code"; readonly code: string; readonly rules: readonly RuleRef[]; readonly text: string }
  | { readonly finding: "model-only"; readonly refusal: ModelRefusal; readonly text: string }
  | { readonly finding: "stored-only"; readonly refusal: ModelRefusal; readonly rules: readonly number[]; readonly text: string };

/** DERIVATION: the join of one entry, as the document holds it. */
export interface Join {
  readonly source: JoinSource;
  /** Absent: the entry has no command (`no-command`), and no target holds `joined`. */
  readonly command?: JoinCommand;
  /** `no-command`; then `no-model-rule` in flow order; then `shared-code` by code; then `model-only`, then `stored-only`, each by refusal. */
  readonly findings: readonly JoinFinding[];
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
