import { getProfile } from "@codegraph/core";
import { checkBlock, type Shown } from "./checks.js";
import type { MemberPack } from "./context.js";
import type { FieldDeclaration } from "./definition.js";
import type { AnswerBlock, Kept } from "./spec.js";

/**
 * WHAT IS KEPT OF AN OPERATION'S RULES (PLAN.md §29.3). Two checks and a count,
 * on receipt, none of which reads the model's judgement:
 *
 * 1. THE LINE. `at` must be a line the member's OWN source showed — in a
 *    cycle's prompt, a line of another member fails — and that line must hold
 *    `token`. A rule that fails is dropped and counted (checks.ts, reused).
 * 2. THE FACTS. `matched` is restated on every effect from the member's
 *    facts: true when they hold it, false when they could have and do not,
 *    null when no fact could say. Nothing is dropped on false: an extractor
 *    may have missed the site.
 * 3. THE COUNT. Where the model writes `under` (MM-9), the kept rules that sit
 *    on the line of a construct some site is written under.
 *
 * What passes is still a claim (§25.8): the line was shown and holds the name,
 * a write or a raise exists somewhere in the operation — never that it
 * happens under that condition.
 */

/** `rules` as checks.ts reads it: a list whose items anchor `at` on a line that holds `token`. */
const RULES_FIELD: FieldDeclaration = {
  name: "rules",
  type: { kind: "list", nullable: false, fields: [{ name: "at", type: { kind: "anchor", mentions: "token", nullable: false } }] },
};

/** The record metadata keys of the count; written only for a member whose sites are under a construct. */
export const RULES_METADATA = Object.freeze({
  /** The conditional constructs some call or throw site of the operation is written under. */
  constructs: "rules.under.constructs",
  /** The kept rules whose line is one of those constructs'. */
  under: "rules.under.matched",
});

const IDENTIFIER = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

const identifiers = (text: string): string[] => text.match(IDENTIFIER) ?? [];
const last = (names: readonly string[]): string | undefined => names[names.length - 1];

/** The field a written target names: its last name, an index dropped (`this.items[i].price` → `price`, `counts[key]` → `counts`). */
function fieldNamed(target: string): string | undefined {
  let text = target;
  for (let cut = text.replace(/\[[^[\]]*\]/gu, ""); cut !== text; cut = text.replace(/\[[^[\]]*\]/gu, "")) text = cut;
  return last(identifiers(text));
}

/** Whether a target is written as the object's own state: `this.x`, `self.x`, `@x`. */
const ownState = (target: string): boolean => /^\s*(?:this\s*\.|self\s*\.|@)/u.test(target);

/** The callees a written target names: every name written before a `(`, else its last name (`a.b(c).d(e)` → b, d; `audit.record` → record). */
function calleesNamed(target: string): string[] {
  const called = [...target.matchAll(/([\p{L}_$][\p{L}\p{N}_$]*)[!?]?\s*\(/gu)].map((match) => match[1] ?? "");
  if (called.length > 0) return called;
  const name = last(identifiers(target));
  return name === undefined ? [] : [name];
}

/** A fact's simple name: the last name before its parameter list (`Order.place(int)` → `place`). */
const simpleName = (text: string): string | undefined => last(identifiers(text.split("(")[0] ?? ""));

type Mark = boolean | null;

/**
 * One effect against the member's facts. `licensed`: the edge kinds the member's language profile writes — false is
 * said only where a fact of that kind could exist.
 */
function matchedOf(effect: { readonly kind: unknown; readonly target: unknown }, member: MemberPack, licensed: ReadonlySet<string>): Mark {
  const target = typeof effect.target === "string" ? effect.target : "";
  switch (effect.kind) {
    case "write": {
      const field = fieldNamed(target);
      if (field === undefined) return null;
      const named = member.accesses.filter((access) => access.field === field);
      if (named.some((access) => access.mode !== "read")) return true;
      if (!licensed.has("access")) return null;
      // A name no fact knows as a field is a local or a parameter, unless it is written as the object's own state.
      return named.length > 0 || ownState(target) ? false : null;
    }
    case "raise": {
      const names = new Set(identifiers(target));
      if (member.throws.some((thrown) => names.has(simpleName(thrown.name) ?? ""))) return true;
      return licensed.has("throws") ? false : null;
    }
    case "call": {
      const callees = new Set(calleesNamed(target));
      if (callees.size === 0) return null;
      const holds = member.calls.some(
        (call) =>
          callees.has(simpleName(call.target) ?? "") ||
          (call.member !== undefined && callees.has(call.member)) ||
          (call.targetType !== undefined && callees.has(simpleName(call.targetType) ?? "")),
      );
      if (holds) return true;
      if (!licensed.has("invocation")) return null;
      // A call into a stub that names no member may be this one: the model holds the call, not its name.
      return member.calls.some((call) => call.external && call.member === undefined) ? null : false;
    }
    default:
      // A return and an emit: no fact says what an operation returns or publishes.
      return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A rule's effects, each restated with its mark after `value`. */
function marked(effects: unknown, member: MemberPack | undefined, licensed: ReadonlySet<string>): unknown[] {
  if (!Array.isArray(effects)) return [];
  return effects.filter(isObject).map((effect) => {
    const { matched: _answered, ...written } = effect;
    return { ...written, matched: member === undefined ? null : matchedOf(written as { kind: unknown; target: unknown }, member, licensed) };
  });
}

/**
 * What is kept of an operation's answer for its rules; a block that holds no `rules` list (not asked) is returned as
 * it is, with no metadata.
 */
export function keepRules(block: AnswerBlock, member: MemberPack | undefined, shown: Shown): Kept {
  if (!Array.isArray(block["rules"])) return { block };
  const source = member?.source;
  const own: Shown = { level: shown.level, ids: shown.ids, slices: source === undefined || source.missing ? [] : [source] };
  const checked = checkBlock(block, [RULES_FIELD], own);
  const licensed = new Set<string>(member?.lang === undefined ? [] : (getProfile(member.lang)?.edges ?? []));
  const rules = (checked.block["rules"] as unknown[]).filter(isObject).map((rule) => ({
    ...rule,
    effects: marked(rule["effects"], member, licensed),
    otherwise: marked(rule["otherwise"], member, licensed),
  }));
  const metadata: Record<string, string> = { ...checked.metadata };
  const constructs = member?.constructs ?? [];
  if (constructs.length > 0) {
    const on = (rule: Record<string, unknown>): boolean => {
      const at = rule["at"] as { file: string; line: number };
      return constructs.some((construct) => construct.file === at.file && at.line >= construct.span[0] && at.line <= construct.span[1]);
    };
    metadata[RULES_METADATA.constructs] = String(constructs.length);
    metadata[RULES_METADATA.under] = String(rules.filter(on).length);
  }
  return { block: { ...checked.block, rules }, metadata: Object.fromEntries(Object.entries(metadata).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}
