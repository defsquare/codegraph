import type { EntityId } from "@codegraph/core";
import type { FieldDeclaration, FieldType, ItemFieldType } from "./definition.js";
import type { Level } from "./schema.js";
import { shownLine, type SourceSlice } from "./source.js";
import type { AnswerBlock } from "./spec.js";

/**
 * CHECKED FIELDS (PLAN.md §25.4): what `keep` refuses of an answer that names
 * evidence the prompt never showed. An `anchor` must fall on a line a source
 * slice of the prompt showed (an elided middle shows none) and, with
 * `mentions`, that line must hold the sibling field's text — the check against
 * an invented name. An `entity` must be an id the prompt wrote. A list item
 * that fails is dropped; a block field that fails is nulled; the record's
 * metadata counts both.
 *
 * A check proves that the line was shown and holds the name, never that it
 * means what the claim says (§25.8): what passes is still a claim.
 */

/** What one prompt showed: the source slices of the members it showed in full, and every entity id it wrote. */
export interface Shown {
  readonly level: Level;
  readonly slices: readonly SourceSlice[];
  readonly ids: ReadonlySet<EntityId>;
  /**
   * Per member shown in full, the field names its Fields list showed (a type's), as written: what a prompt-3 `field`
   * answer (`identity`, an invariant's `over`, a state machine's `field`) is checked against (PLAN.md §31.5). Absent
   * from a Shown built by hand: no field was shown.
   */
  readonly fields?: ReadonlyMap<EntityId, readonly string[]>;
}

/** A prompt that showed nothing: every anchor and entity fails. */
export function nothingShown(level: Level): Shown {
  return { level, slices: [], ids: new Set() };
}

/** The record metadata keys a checked block carries; values are decimal counts and the kinds checked, as text. */
export const CHECKS_METADATA = Object.freeze({
  /** List items dropped, over the block. */
  dropped: "checks.dropped",
  /** Block fields nulled. */
  nulled: "checks.nulled",
  /** `checks.field.<name>`: the kinds checked in that field (`anchor`, `entity`, `anchor,entity`), so a reader with no definition knows it. */
  field: (name: string): string => `checks.field.${name}`,
  /** `checks.field.<name>.lost`: what that field lost — items dropped, or 1 when it was nulled. */
  lost: (name: string): string => `checks.field.${name}.lost`,
});

const KIND_ORDER = ["anchor", "entity"] as const;

/** The checked kinds a field holds, in a fixed order; none for an unchecked field. */
export function checkedKinds(type: FieldType): readonly ("anchor" | "entity")[] {
  const found = new Set<string>();
  if (type.kind === "anchor" || type.kind === "entity") found.add(type.kind);
  if (type.kind === "list") for (const field of type.fields) if (field.type.kind === "anchor" || field.type.kind === "entity") found.add(field.type.kind);
  return KIND_ORDER.filter((kind) => found.has(kind));
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One checked value against what was shown; `siblings` is the object it sits in (the block, or a list item). Null claims nothing and passes. */
function passes(type: ItemFieldType, value: unknown, siblings: Record<string, unknown>, shown: Shown): boolean {
  if (value === null) return true;
  if (type.kind === "entity") return typeof value === "string" && shown.ids.has(value);
  if (type.kind !== "anchor") return true;
  if (!isObject(value) || typeof value["file"] !== "string" || typeof value["line"] !== "number") return false;
  const { file, line } = value as { file: string; line: number };
  const mention = type.mentions === undefined ? undefined : siblings[type.mentions];
  const needle = typeof mention === "string" ? mention.trim() : undefined;
  if (type.mentions !== undefined && (needle === undefined || needle === "")) return false;
  return shown.slices.some((slice) => {
    if (slice.missing || slice.file !== file) return false;
    const text = shownLine(slice, line);
    return text !== undefined && (needle === undefined || text.includes(needle));
  });
}

export interface CheckedBlock {
  readonly block: AnswerBlock;
  /** Undefined when the level declares no checked field: such a record carries no checks metadata. */
  readonly metadata: Readonly<Record<string, string>> | undefined;
}

/** Check a validated block's anchors and entities against what its prompt showed. */
export function checkBlock(block: AnswerBlock, fields: readonly FieldDeclaration[], shown: Shown): CheckedBlock {
  const checked = fields.filter((field) => checkedKinds(field.type).length > 0);
  if (checked.length === 0) return { block, metadata: undefined };
  const out: Record<string, unknown> = { ...block };
  const metadata: Record<string, string> = {};
  let dropped = 0;
  let nulled = 0;
  for (const field of checked) {
    const value = block[field.name];
    let lost = 0;
    if (field.type.kind === "list") {
      const items = field.type.fields;
      if (Array.isArray(value)) {
        const kept = value.filter((item) => isObject(item) && items.every((f) => passes(f.type, item[f.name], item, shown)));
        lost = value.length - kept.length;
        dropped += lost;
        out[field.name] = kept;
      }
    } else if (!passes(field.type as ItemFieldType, value, block as Record<string, unknown>, shown)) {
      lost = 1;
      nulled += 1;
      out[field.name] = null;
    }
    metadata[CHECKS_METADATA.field(field.name)] = checkedKinds(field.type).join(",");
    metadata[CHECKS_METADATA.lost(field.name)] = String(lost);
  }
  metadata[CHECKS_METADATA.dropped] = String(dropped);
  metadata[CHECKS_METADATA.nulled] = String(nulled);
  return { block: out, metadata: Object.fromEntries(Object.entries(metadata).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}
