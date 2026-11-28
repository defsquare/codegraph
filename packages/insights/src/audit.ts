import type { EntityId } from "@codegraph/core";
import type { Boundaries, RuleName } from "@codegraph/analyzer";
import type { BoundarySample } from "./sample.js";

/**
 * THE AUDIT'S READER (PLAN.md §25.3, BD-10): what the shipped walk
 * `boundaries-audit` answered of each rule's sample, as a precision per rule.
 * The walk is asked blind — its prompt names no rule — so a rule is judged by
 * answers about its rows, not by agreement with itself. A rule under the
 * threshold is LISTED for removal; nothing is rewritten, the person decides.
 * A rule flagged broad that no answer covers is said to be unaudited.
 */

export const AUDIT_WALK_NAME = "boundaries-audit";
/** The shipped definition's `sample.perRule` (pinned equal by a test). */
export const AUDIT_PER_RULE = 5;
/** A rule whose confirmed share of its answered sample is below this is listed for removal. */
export const AUDIT_THRESHOLD = 0.8;
export const AUDIT_VERDICTS = ["yes", "no", "unsure"] as const;
export type AuditVerdict = (typeof AUDIT_VERDICTS)[number];
export const AUDIT_KIND = "codegraph.boundariesAudit/1";

/** One answer of the walk, by entity: is it an entry point, and of which kind of stimulus. */
export interface AuditAnswer {
  readonly entry: AuditVerdict;
  /** A kind of stimulus, or `none`; null when the record holds none. */
  readonly stimulus: string | null;
}

export interface RuleAudit {
  readonly rule: RuleName;
  /** The rule's kind of stimulus, as the file says it. */
  readonly kind: string;
  /** Distinct entities the rule found, and how many the sample drew. */
  readonly rows: number;
  readonly sampled: number;
  /** Sampled entities with a record: answered `yes` or `no`; `unsure` is counted apart, and in no precision. */
  readonly answered: number;
  readonly confirmed: number;
  readonly unsure: number;
  /** Of the confirmed, those whose stimulus is the rule's kind. */
  readonly kindAgrees: number;
  /** confirmed / answered; null with nothing answered. */
  readonly precision: number | null;
  /** precision under the threshold: listed for removal. */
  readonly remove: boolean;
  readonly broad: boolean;
  /** Nothing answered: no claim either way. */
  readonly unaudited: boolean;
}

export interface AuditReport {
  readonly kind: typeof AUDIT_KIND;
  readonly threshold: number;
  readonly perRule: number;
  readonly rules: readonly RuleAudit[];
  /** The rules listed for removal, in file order. */
  readonly remove: readonly RuleName[];
  /** Broad rules with nothing answered. */
  readonly unauditedBroad: readonly RuleName[];
}

/** The answers a store holds, from each record's block; a record without a verdict is no answer. */
export function auditAnswers(records: Iterable<{ readonly id: EntityId; readonly block: Readonly<Record<string, unknown>> }>): ReadonlyMap<EntityId, AuditAnswer> {
  const answers = new Map<EntityId, AuditAnswer>();
  for (const record of records) {
    const entry = record.block["entry"];
    if (typeof entry !== "string" || !(AUDIT_VERDICTS as readonly string[]).includes(entry)) continue;
    const stimulus = record.block["stimulus"];
    answers.set(record.id, { entry: entry as AuditVerdict, stimulus: typeof stimulus === "string" ? stimulus : null });
  }
  return answers;
}

export interface AuditOptions {
  readonly threshold?: number;
  /** Rules flagged broad (`broadRules`). */
  readonly broad?: readonly RuleName[];
}

export function auditRules(boundaries: Boundaries, sample: BoundarySample, answers: ReadonlyMap<EntityId, AuditAnswer>, options: AuditOptions = {}): AuditReport {
  const threshold = options.threshold ?? AUDIT_THRESHOLD;
  const broad = new Set(options.broad ?? []);
  const kinds = new Map(boundaries.rules.map((rule) => [rule.name, rule.kind]));
  const rules = sample.rules.map((drawn): RuleAudit => {
    const given = drawn.ids.map((id) => answers.get(id)).filter((answer): answer is AuditAnswer => answer !== undefined);
    const kind = kinds.get(drawn.rule) ?? "";
    const confirmed = given.filter((answer) => answer.entry === "yes");
    const answered = given.filter((answer) => answer.entry !== "unsure").length;
    const precision = answered === 0 ? null : confirmed.length / answered;
    return {
      rule: drawn.rule,
      kind,
      rows: drawn.rows,
      sampled: drawn.ids.length,
      answered,
      confirmed: confirmed.length,
      unsure: given.length - answered,
      kindAgrees: confirmed.filter((answer) => answer.stimulus === kind).length,
      precision,
      remove: precision !== null && precision < threshold,
      broad: broad.has(drawn.rule),
      unaudited: answered === 0,
    };
  });
  return {
    kind: AUDIT_KIND,
    threshold,
    perRule: sample.perRule,
    rules,
    remove: rules.filter((rule) => rule.remove).map((rule) => rule.rule),
    unauditedBroad: rules.filter((rule) => rule.broad && rule.unaudited).map((rule) => rule.rule),
  };
}
