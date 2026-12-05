import { RULE_KINDS, type RuleKind } from "./ddd.js";
import type { RuleEffect, StoredRule } from "./schema.js";
import type { InsightsStore, RulesHit } from "./store.js";

/**
 * THE READER OF THE RULES (PLAN.md §30.5): every rule explain's store holds,
 * per operation, as `codegraph insights --rules` prints them. It reads the
 * store's projection (`ruleHits`), never a block, and says beside the list how
 * many operations were asked and how many were explained without their rules
 * — the ones a default `codegraph explain` asks again.
 *
 * `matched` HAS THREE STATES AND A READER MUST SHOW THREE (§30.7): `unmatched`
 * says the operation's facts could have held that write, raise or call and do
 * not. An extractor may have missed the site: the rule is not thereby wrong.
 */

export interface RulesFilter {
  /** Keep the rules of this kind. */
  readonly kind?: RuleKind;
  /** Keep the rules one of whose effects, in either arm, is `matched: false`. */
  readonly unmatched?: boolean;
}

/** What the facts said of an effect, as a reader names it. */
export type EffectMark = "matched" | "unmatched" | "unchecked";

export function effectMark(effect: Pick<RuleEffect, "matched">): EffectMark {
  return effect.matched === true ? "matched" : effect.matched === false ? "unmatched" : "unchecked";
}

export interface RulesReport {
  /** The operations with a rule the filter keeps, in side-car order; each with those rules, in block order. */
  readonly operations: readonly RulesHit[];
  /** Over what is listed; `effects` counts both arms. */
  readonly counts: {
    readonly operations: number;
    readonly rules: number;
    readonly byKind: Readonly<Record<RuleKind, number>>;
    readonly effects: Readonly<Record<EffectMark, number>>;
  };
  /** Operations that hold a rules list, whatever the filter: asked, some with none found. */
  readonly asked: number;
  /** Of those, the operations that hold at least one rule, whatever the filter. */
  readonly holding: number;
  /** Operations a model explained with no rules key: before rules were asked, or with `--no-rules`. */
  readonly withoutRules: number;
}

const effectsOf = (rule: StoredRule): readonly RuleEffect[] => [...rule.effects, ...rule.otherwise];

export function rulesReport(store: Pick<InsightsStore, "ruleHits" | "withoutRules">, filter: RulesFilter = {}): RulesReport {
  const hits = store.ruleHits();
  const keeps = (rule: StoredRule): boolean =>
    (filter.kind === undefined || rule.kind === filter.kind) && (filter.unmatched !== true || effectsOf(rule).some((effect) => effect.matched === false));
  const operations = hits.map((hit) => ({ ...hit, rules: hit.rules.filter(keeps) })).filter((hit) => hit.rules.length > 0);
  const byKind = Object.fromEntries(RULE_KINDS.map((kind) => [kind, 0])) as Record<RuleKind, number>;
  const effects: Record<EffectMark, number> = { matched: 0, unmatched: 0, unchecked: 0 };
  let rules = 0;
  for (const operation of operations) {
    for (const rule of operation.rules) {
      rules += 1;
      byKind[rule.kind] += 1;
      for (const effect of effectsOf(rule)) effects[effectMark(effect)] += 1;
    }
  }
  return { operations, counts: { operations: operations.length, rules, byKind, effects }, asked: hits.length, holding: hits.filter((hit) => hit.rules.length > 0).length, withoutRules: store.withoutRules() };
}
