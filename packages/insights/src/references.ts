import type { EntityId } from "@codegraph/core";
import { CHECKS_METADATA, type Shown } from "./checks.js";
import type { MemberPack } from "./context.js";
import type { Level } from "./schema.js";
import { shownLine } from "./source.js";
import type { AnswerBlock, Kept } from "./spec.js";

/**
 * WHAT IS KEPT OF PROMPT 3'S REFERENCES (PLAN.md §31.5): explain's own block
 * checked as M24 checks a walk's fields, on receipt, with no model asked.
 *
 * - an `entity` is an id the prompt wrote (`Shown.ids`): in a list
 *   (`contains`, an invariant's `enforcedBy`) the item is dropped, a single
 *   one (`handles.command`, an emitted `event`, a `port`, `repositoryFor`,
 *   `about`) is nulled, and a state machine's transition whose `operation`
 *   fails is dropped;
 * - a `field` is a field the prompt showed of THIS type (`Shown.fields`):
 *   `identity` is nulled, an invariant's `over` loses the name, and a state
 *   machine whose `field` fails is nulled whole (its `field` is not
 *   nullable);
 * - a `line` (`at` on an emitted event, on a precondition) is a line of the
 *   member's OWN shown source, as §30.3 checks a rule's: in a cycle's prompt,
 *   another member's line fails; it is nulled.
 *
 * What is removed is counted in the record's metadata: `checks.dropped` (items
 * dropped) and `checks.nulled` (values nulled), added to what the rules' check
 * counts, and per field `checks.field.NAME` (the kinds checked in it) and
 * `checks.field.NAME.lost`. A field that loses nothing writes no key, so an
 * answer whose every reference holds keeps its metadata as it was. What passes
 * is still a claim (§25.8): the id was shown, not that the reading is right.
 */

/** The kinds a prompt-3 field holds, in the order the metadata names them. */
const KINDS: Readonly<Record<Level, Readonly<Record<string, string>>>> = {
  operation: { handles: "entity", emits: "entity,line", preconditions: "line", usesSpi: "entity" },
  type: { identity: "field", contains: "entity", repositoryFor: "entity", about: "entity", invariants: "entity,field", stateMachine: "entity,field" },
  module: {},
  directory: {},
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What one block lost: per top-level field, items dropped and values nulled. */
class Losses {
  readonly byField = new Map<string, number>();
  dropped = 0;
  nulled = 0;
  drop(field: string, items = 1): void {
    if (items === 0) return;
    this.dropped += items;
    this.byField.set(field, (this.byField.get(field) ?? 0) + items);
  }
  null(field: string): void {
    this.nulled += 1;
    this.byField.set(field, (this.byField.get(field) ?? 0) + 1);
  }
}

interface Checks {
  readonly entity: (value: unknown) => boolean;
  readonly field: (value: unknown) => boolean;
  readonly line: (value: unknown) => boolean;
}

/** Null passes everywhere: it claims nothing. */
function checksOf(member: MemberPack | undefined, shown: Shown): Checks {
  const fields = new Set(member === undefined ? [] : (shown.fields?.get(member.id) ?? []));
  const source = member?.source;
  return {
    entity: (value) => value === null || (typeof value === "string" && shown.ids.has(value as EntityId)),
    field: (value) => value === null || (typeof value === "string" && fields.has(value)),
    line: (value) =>
      value === null || (typeof value === "number" && source !== undefined && !source.missing && shownLine(source, value) !== undefined),
  };
}

/** A list's items that pass `keep`, each possibly restated; what fails is dropped and counted under `field`. */
function keptItems(list: unknown, field: string, losses: Losses, keep: (item: Record<string, unknown>) => Record<string, unknown> | undefined): unknown {
  if (!Array.isArray(list)) return list;
  const kept = list.flatMap((item) => {
    const restated = isObject(item) ? keep(item) : undefined;
    return restated === undefined ? [] : [restated];
  });
  losses.drop(field, list.length - kept.length);
  return kept;
}

/** An item's key nulled when it fails, counted under `field`. */
function nulledAt(item: Record<string, unknown>, key: string, passes: (value: unknown) => boolean, field: string, losses: Losses): Record<string, unknown> {
  if (!(key in item) || passes(item[key])) return item;
  losses.null(field);
  return { ...item, [key]: null };
}

function keepOperation(block: Record<string, unknown>, checks: Checks, losses: Losses): Record<string, unknown> {
  const out = { ...block };
  if (isObject(out["handles"])) out["handles"] = nulledAt(out["handles"], "command", checks.entity, "handles", losses);
  out["emits"] = keptItems(out["emits"], "emits", losses, (item) => nulledAt(nulledAt(item, "event", checks.entity, "emits", losses), "at", checks.line, "emits", losses));
  out["preconditions"] = keptItems(out["preconditions"], "preconditions", losses, (item) => nulledAt(item, "at", checks.line, "preconditions", losses));
  out["usesSpi"] = keptItems(out["usesSpi"], "usesSpi", losses, (item) => nulledAt(item, "port", checks.entity, "usesSpi", losses));
  return out;
}

function keepType(block: Record<string, unknown>, checks: Checks, losses: Losses): Record<string, unknown> {
  const out = { ...block };
  for (const key of ["identity", "repositoryFor", "about"] as const) {
    const passes = key === "identity" ? checks.field : checks.entity;
    if (key in out && !passes(out[key])) {
      losses.null(key);
      out[key] = null;
    }
  }
  if (Array.isArray(out["contains"])) {
    const kept = out["contains"].filter((id) => checks.entity(id) && id !== null);
    losses.drop("contains", out["contains"].length - kept.length);
    out["contains"] = kept;
  }
  out["invariants"] = keptItems(out["invariants"], "invariants", losses, (item) => {
    const listOf = (key: string, passes: (value: unknown) => boolean): unknown => {
      const values = item[key];
      if (!Array.isArray(values)) return values;
      const kept = values.filter((value) => value !== null && passes(value));
      losses.drop("invariants", values.length - kept.length);
      return kept;
    };
    return { ...item, over: listOf("over", checks.field), enforcedBy: listOf("enforcedBy", checks.entity) };
  });
  const machine = out["stateMachine"];
  if (isObject(machine)) {
    if (!checks.field(machine["field"]) || machine["field"] === null) {
      losses.null("stateMachine");
      out["stateMachine"] = null;
    } else {
      out["stateMachine"] = {
        ...machine,
        transitions: keptItems(machine["transitions"], "stateMachine", losses, (item) => (item["operation"] !== null && checks.entity(item["operation"]) ? item : undefined)),
      };
    }
  }
  return out;
}

/**
 * What is kept of a prompt-3 block's references, given the member its prompt showed and what that prompt showed. A
 * block of another shape, or a level with no reference (a module's, a directory's), comes back as it went in.
 */
export function keepReferences(block: AnswerBlock, member: MemberPack | undefined, shown: Shown, metadata: Readonly<Record<string, string>> | undefined): Kept {
  const kinds = KINDS[shown.level];
  if (Object.keys(kinds).length === 0) return metadata === undefined ? { block } : { block, metadata };
  const checks = checksOf(member, shown);
  const losses = new Losses();
  const kept = shown.level === "operation" ? keepOperation(block as Record<string, unknown>, checks, losses) : keepType(block as Record<string, unknown>, checks, losses);
  if (losses.byField.size === 0) return metadata === undefined ? { block } : { block, metadata };
  const out: Record<string, string> = { ...metadata };
  const add = (key: string, n: number): void => {
    out[key] = String(Number(out[key] ?? "0") + n);
  };
  add(CHECKS_METADATA.dropped, losses.dropped);
  add(CHECKS_METADATA.nulled, losses.nulled);
  for (const [field, lost] of losses.byField) {
    out[CHECKS_METADATA.field(field)] = kinds[field] ?? "";
    out[CHECKS_METADATA.lost(field)] = String(lost);
  }
  return { block: kept, metadata: Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}
