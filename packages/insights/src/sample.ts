import type { EntityId } from "@codegraph/core";
import { compareIds, type BoundaryResult, type RuleName } from "@codegraph/analyzer";
import { sha256 } from "./fingerprint.js";

/**
 * THE AUDIT'S SAMPLE (PLAN.md §25.3, IN-14): N rows per inbound rule of a
 * boundaries file, chosen by a hash of the entity ids so the sample is the
 * same on every run, whatever order the model's records come in, and stable
 * as a rule grows: a rule's sample is its N rows of smallest `sha256(id)`
 * (ties by id), so one new row displaces at most one sampled row, and the
 * sample of N is a prefix of the sample of N + 1.
 *
 * Inbound rules only: their rows are entities (an entry point each); an
 * outbound rule's rows are edges, which the audit's question does not ask
 * about. An `entries` rule naming an id the model lacks samples nothing.
 */

export interface SampleSpec {
  /** Rows taken from each inbound rule; a rule with fewer rows gives them all. */
  readonly perRule: number;
}

export interface RuleSample {
  readonly rule: RuleName;
  /** Distinct entities the rule's rows carry. */
  readonly rows: number;
  /** The sampled ones, in sample order (hash, then id). */
  readonly ids: readonly EntityId[];
}

export interface BoundarySample {
  readonly perRule: number;
  /** Every inbound rule of the file, in file order; a rule with no row samples nothing. */
  readonly rules: readonly RuleSample[];
  /** The union of every rule's sample. */
  readonly ids: ReadonlySet<EntityId>;
}

/** The order a sample is drawn in: the hash of the id, then the id. */
export function sampleOrder(ids: Iterable<EntityId>): EntityId[] {
  return [...new Set(ids)].map((id) => ({ id, key: sha256(id) })).sort((a, b) => compareIds(a.key, b.key) || compareIds(a.id, b.id)).map(({ id }) => id);
}

export function boundarySample(result: BoundaryResult, spec: SampleSpec): BoundarySample {
  const ids = new Set<EntityId>();
  const rules = result.boundaries.rules
    .filter((rule) => rule.half === "inbound")
    .map((rule): RuleSample => {
      const rows = result.rowsOf(rule.name).entries.filter((row) => row.kind !== null).map((row) => row.entry);
      const ordered = sampleOrder(rows);
      const taken = ordered.slice(0, spec.perRule);
      for (const id of taken) ids.add(id);
      return { rule: rule.name, rows: ordered.length, ids: taken };
    });
  return { perRule: spec.perRule, rules, ids };
}
