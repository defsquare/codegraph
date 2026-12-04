import { createHash } from "node:crypto";
import { WALK_PROMPT_VERSION, type Level } from "./schema.js";

/**
 * WHAT A RECORD IS A FUNCTION OF. The fingerprint is a sha256 over every input
 * the explanation was computed from — the source slices, the comments, the
 * signature, a digest of the model facts, the walk's prompt version, the model slug
 * — plus the fingerprints of the units it depended on. Merkle-style: change a
 * leaf's source and exactly its transitive dependents and containers change
 * fingerprint; nothing else does.
 *
 * DELIBERATELY EXCLUDED: the explanation text itself. Two runs of the same
 * prompt can return different words, and if those words fed the fingerprint a
 * single non-deterministic answer would cascade re-runs up the whole graph.
 *
 * TWO HASHES PER UNIT. The fingerprint is stored on its records; the CHAIN is
 * the same hash without the words asked, and is what a dependent hashes of a
 * dependency whose words its prompt never shows (the spec's `words.reads`). So a
 * lexicon correction re-explains the units whose words moved and the modules
 * that reconcile them — not every caller above them. Never stored. The spec's
 * `asks` is left out of it the same way: what a unit is asked that no
 * dependent quotes (explain's rules, PLAN.md §30.2).
 *
 * THE WALK'S OWN INPUT (PLAN.md §22.1) is `walk`: what a spec says it asks
 * beyond the engine's inputs. Explain's spec says nothing, so the key is
 * ABSENT — not null — and every fingerprint ever stored keeps its bytes.
 */

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface FingerprintInputs {
  readonly level: Level;
  /** The unit's members, sorted. */
  readonly members: readonly string[];
  readonly model: string;
  /** Per member, in member order: the source text the prompt will show. */
  readonly sources: readonly string[];
  readonly comments: readonly string[];
  readonly signatures: readonly string[];
  /** A digest of the facts shown (calls, accesses, throws, fields, imports…). */
  readonly factsDigest: string;
  /** Per dependency, sorted: its fingerprint where this unit's prompt reads its words, else its chain. */
  readonly dependencyFingerprints: readonly string[];
  /** Dependencies that had NO record when this unit was explained, sorted — once one exists, redo. */
  readonly missingDependencies: readonly string[];
  /** The context depth: a deeper prompt is a different prompt. */
  readonly depth: number;
  /**
   * Per member, the words its prompt asks to define and a module's glossary
   * words: a function of the names and the lexicon, hashed so a lexicon
   * correction re-explains the units whose words it changed. Left out of the
   * chain: only a module's fingerprint carries its types' (theirs, whole).
   */
  readonly words: readonly { readonly names: readonly { readonly identifier: string; readonly words: readonly string[] }[]; readonly glossary: readonly string[] }[];
  /** The spec's fingerprint input (`WalkSpec.fingerprint`); hashed by the chain too. Absent when the spec gives none. */
  readonly walk?: JsonValue;
  /**
   * What the unit is asked that no dependent quotes (`WalkSpec.asks`, PLAN.md §30.2): hashed here and LEFT OUT OF THE
   * CHAIN, as the words are, so it re-asks the unit and nothing above it. Absent when the spec gives none.
   */
  readonly asks?: JsonValue;
  /** A down walk's (PLAN.md §25.6): the dependents in reach it lists unquoted, by id and signature, and whether it is a hub. Absent going up. */
  readonly reaching?: JsonValue;
  /** A quoting walk's: the other walk, and each quoted record's fingerprint (null for none). Absent when it quotes none. */
  readonly quotes?: JsonValue;
  /** `context.directories` (M27d): each directory the prompt shows, with what it holds. Absent when it shows none. */
  readonly directories?: JsonValue;
  /** Per member, the types `## Types named` lists, by id and name (`WalkSpec.namesTypes`). Absent for a spec that names none. */
  readonly typesNamed?: JsonValue;
}

/** JSON with object keys sorted at every level, so equal values hash equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function digestOf(value: unknown): string {
  return sha256(canonicalJson(value));
}

/**
 * `promptVersion`: the walk's (`WalkSpec.prompt`), the engine's when it says none. Explain's moved to 3 with its
 * blocks (PLAN.md §31.4) and every explain fingerprint with it; no walk's prompt moved, so none of theirs did.
 */
export function fingerprintOf(inputs: FingerprintInputs, promptVersion: string = WALK_PROMPT_VERSION): string {
  return digestOf({ promptVersion, ...inputs });
}

/** A unit as its word-blind dependents see it: every input but the words and what only it is asked, over its dependencies' chains. */
export function chainOf(inputs: Omit<FingerprintInputs, "words" | "asks">, promptVersion: string = WALK_PROMPT_VERSION): string {
  return digestOf({ promptVersion, chain: true, ...inputs });
}
