import type { EntityId } from "@codegraph/core";
import { sortIds } from "@codegraph/analyzer";
import { digestOf } from "./fingerprint.js";
import type { RunPlan } from "./plan.js";
import type { RecordSource } from "./records.js";
import type { EntriesStamp, StoreHeader } from "./schema.js";
import type { UnitSet } from "./units.js";

/**
 * WHICH ENTRIES A STORE WAS BUILT WITH (PLAN.md §31.6, docs/insights.md IN-15).
 * An entry a boundaries file classifies stands as an operation unit of its own
 * (M26 S2); a run that reads no file folds it back into the operation it is
 * written in, and asks that operation again. The header of a store and of its
 * side-car says which entries stood alone in the last run that wrote, and a
 * run compares its own set with it before any count.
 */

/**
 * The entries that stand alone in this unit set: the operation units whose rule is `standalone`, sorted. A member or a
 * module's function a file classifies is a unit with or without the file, so it is not one: on a corpus whose entry
 * points are all methods the set is empty.
 */
export function standaloneUnitIds(units: Pick<UnitSet, "operations">): EntityId[] {
  return sortIds([...units.operations.values()].filter((unit) => unit.rule === "standalone").map((unit) => unit.id));
}

/** How many, and sha256 of the canonical JSON of the ids sorted (`sortIds`); undefined when there are none. */
export function entriesStamp(ids: Iterable<EntityId>): EntriesStamp | undefined {
  const sorted = sortIds(ids);
  return sorted.length === 0 ? undefined : { count: sorted.length, digest: digestOf(sorted) };
}

/** How this run stands to a boundaries file: one read, declined on purpose (`--no-boundaries`), or none given. */
export type BoundariesRead = "file" | "declined" | "none";

/**
 * What a run must say of the store's stamp before any count:
 *  - `differs`: the file read stands another set apart (or none): the store's records are asked again where it moves them;
 *  - `folded`: the run declines the file on purpose, and the stored set folds back into the operations it is written in;
 *  - `refused`: the run reads no file and declines none, on a store that names entries — it would fold them back unseen.
 */
export type EntriesChange =
  | { readonly kind: "differs"; readonly stored: EntriesStamp; readonly current: EntriesStamp | undefined }
  | { readonly kind: "folded"; readonly stored: EntriesStamp }
  | { readonly kind: "refused"; readonly stored: EntriesStamp };

/**
 * The store's stamp against this run's set; undefined when there is nothing to say: equal, neither has one, or the
 * store names none (a store of before, or built without a file: the M26 notes count what the new units ask again).
 */
export function entriesChange(stored: Pick<StoreHeader, "entries"> | undefined, current: EntriesStamp | undefined, read: BoundariesRead): EntriesChange | undefined {
  const previous = stored?.entries;
  if (previous === undefined) return undefined;
  switch (read) {
    case "none":
      return { kind: "refused", stored: previous };
    case "declined":
      return { kind: "folded", stored: previous };
    case "file":
      return current !== undefined && current.count === previous.count && current.digest === previous.digest ? undefined : { kind: "differs", stored: previous, current };
  }
}

/** The units this plan asks again although a member holds a record: what a changed set replaces, whatever moved it. */
export function recordsAskedAgain(plan: RunPlan, existing: Pick<RecordSource, "fingerprint">): number {
  return plan.steps.filter((step) => step.status === "llm" && step.unit.members.some((member) => existing.fingerprint(member) !== undefined)).length;
}
