/**
 * THE BEHAVIOUR DOCUMENT (`codegraph.behaviour/1`): what a codebase does when
 * the outside calls it, as one value a page shows and a scenario is written
 * from. Every entry point with the ordered steps behind it, the rules those
 * steps can refuse with, the structures they name and the systems they reach.
 *
 * Three kinds of knowledge, never merged (CLAUDE.md, provenance):
 *
 *  - a FACT of the graph: a call, a raise site with the arguments and the
 *    control constructs it is written under (MM-9), a crossing, a structure.
 *    Each carries its place.
 *  - a CANDIDATE: a call step with `via` set went through a declaration (an
 *    interface member) to an implementation the dispatch walk chose.
 *  - a READING made by a stated rule of the builder: `code` and `message` of a
 *    rule, `where` of an entry's rule, `group` of anything. Each rule is
 *    written beside the field.
 */
export const BEHAVIOUR_KIND = "codegraph.behaviour/1";

/** A place in the source: a file relative to the model's root, a 1-based line. */
export interface Place {
  readonly file: string;
  readonly line: number;
  readonly endLine?: number;
}

/**
 * A control construct a site is written under (core's `ControlConstruct`,
 * MM-9), flattened for display: its kind, the written text of its test, the
 * branch taken where it has two, the line of the test.
 */
export interface Condition {
  readonly k: string;
  readonly source?: string;
  readonly branch?: "then" | "else";
  readonly case?: string;
  readonly line: number;
}

/** One raise site: what is thrown, with what, under what, where. */
export interface BehaviourRule {
  /** Its index in `rules`. */
  readonly id: number;
  /** The operation that holds the site. */
  readonly operation: string;
  /** The name of the type thrown, as the graph resolves it. */
  readonly error: string;
  /** READING: the first written string argument made of capitals, digits and underscores only. */
  readonly code?: string;
  /** READING: the first other written string argument. */
  readonly message?: string;
  /** The site's written arguments, in order, as text. */
  readonly arguments: readonly string[];
  /** The constructs the site is written under, outermost first. Empty: under nothing. */
  readonly under: readonly Condition[];
  readonly at: Place;
  /** READING: see `BehaviourOperation.group`. */
  readonly group: string;
  /** How many entries reach it. */
  readonly entries: number;
}

export type BehaviourStep =
  | {
      readonly t: "call";
      /** The operation whose steps follow. */
      readonly operation: string;
      /** CANDIDATE: the declaration the site names, when `operation` is an implementation dispatch chose. */
      readonly via?: string;
      /** CANDIDATE: true when the edge itself is an inference of the extractor (a provenance other than `declared`). */
      readonly inferred?: true;
      readonly under?: readonly Condition[];
      readonly at: Place;
    }
  | { readonly t: "raise"; readonly rule: number; readonly at: Place }
  | {
      readonly t: "exit";
      /** The kind of system the boundaries file files the stub under (`database`, `mail`…). */
      readonly system: string;
      readonly effects: readonly string[];
      /** What is called, as `Stub.member`, in written order, each once. */
      readonly members: readonly string[];
      /** How many consecutive sites of the operation the step stands for. */
      readonly sites: number;
      readonly at: Place;
    };

export interface BehaviourOperation {
  readonly id: string;
  readonly name: string;
  /** The type or the named value it is written in, when it has one. */
  readonly owner?: string;
  readonly kind: string;
  /** READING: the directory of its file under the model's root; `.` at the root. */
  readonly group: string;
  readonly at: Place;
  readonly cyclomatic?: number;
  readonly comment?: string;
  readonly parameters: readonly { readonly name: string; readonly type?: string }[];
  /** Its own steps, in source order. */
  readonly steps: readonly BehaviourStep[];
  /** Calls left out: to operations that call nothing, raise nothing and do not branch. */
  readonly elided: number;
}

export interface BehaviourEntry {
  /** An operation id: `operations[id]` holds its steps. */
  readonly id: string;
  /** What a list shows: the verb and the route when it has them, else its name. */
  readonly label: string;
  readonly verb?: string;
  readonly route?: string;
  /** READING: what the list groups by — its file under the model's root, without its extension. */
  readonly group: string;
  /** The stimulus kind and the name of the boundaries rule that classified it. */
  readonly stimulus: string;
  readonly rule: string;
  /** The string properties of the object it was declared in, as written (`name`, `description`…). */
  readonly declared?: Readonly<Record<string, string>>;
  readonly at: Place;
  readonly comment?: string;
  /**
   * The rules within reach. READING of `where`: `stored` when every path to
   * the rule passes below an operation that itself crosses to a storage
   * system (`STORAGE_KINDS`) — the rule guards what storage returned, not
   * what the caller sent.
   */
  readonly rules: readonly { readonly rule: number; readonly where: "request" | "stored" }[];
  readonly exits: readonly { readonly system: string; readonly effects: readonly string[]; readonly operations: number; readonly members: readonly string[] }[];
  /** Operations within reach, the entry included. */
  readonly reach: number;
  /**
   * The corpus types the request side names: what its operations take as
   * parameters, call into or reference. READING of "request side": reached
   * without a storage crossing in between, and not itself the operation that
   * crosses.
   */
  readonly structures: readonly string[];
}

export interface BehaviourStructure {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly at: Place;
  readonly comment?: string;
  readonly fields: readonly { readonly name: string; readonly type?: string }[];
}

/** The system kinds a codebase keeps its own data in: a rule reached only below a crossing to one is `stored`. */
export const STORAGE_KINDS: readonly string[] = ["database", "cache", "object storage", "filesystem"];

export interface BehaviourDocument {
  readonly kind: typeof BEHAVIOUR_KIND;
  readonly corpus: {
    readonly name: string;
    /** The extractor that produced the model. */
    readonly producer: string;
    /** The `--exclude` selectors the document was built with. */
    readonly excluded: readonly string[];
  };
  readonly entries: readonly BehaviourEntry[];
  readonly operations: Readonly<Record<string, BehaviourOperation>>;
  readonly rules: readonly BehaviourRule[];
  readonly structures: Readonly<Record<string, BehaviourStructure>>;
  /** Raise sites no entry reaches. */
  readonly unreached: readonly Place[];
}
