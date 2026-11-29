import { existsSync } from "node:fs";
import { loadSqlite, type Boundaries, type BoundaryRule, type ConceptProjection, type Selector } from "@codegraph/analyzer";
import { DOMAIN_CONCEPTS, InsightsStoreError, sqliteInsightsStore } from "@codegraph/insights";
import { UsageError } from "../exit.js";
import { storePathForModel } from "../insights-paths.js";

/**
 * RULES OVER INSIGHTS (PLAN §25.3, last bullet; M24g; `docs/boundaries.md` BD-11): the CLI opens explain's
 * store beside the model as a READER and hands the analyzer what it says each type is — a map from entity id
 * to concept label — as it hands explain a speller. The analyzer never reads a store.
 *
 * The reader is M16c's: the file is checked first (opening a path that does not exist would create it), an
 * ordinary connection under `query_only` (a read-only FILE handle strands `-wal`/`-shm` beside the model), no
 * migration, an older or foreign store refused with the store's words. WAL: it neither blocks a run in
 * progress nor waits on one. Only the type rows' indexed `concept` column is read, never a block.
 */

/** What the concept rules of a boundaries file were read against. */
export type ConceptReading =
  /** The file holds no concept rule: no store was looked for. */
  | { readonly status: "unused" }
  | { readonly status: "read"; readonly path: string; readonly projection: ConceptProjection }
  /** The rules are not evaluated, and why: no store there, or the store's own refusal. */
  | { readonly status: "not evaluated"; readonly path: string; readonly reason: string };

export const conceptRules = (boundaries: Boundaries): readonly BoundaryRule[] => boundaries.rules.filter((rule) => rule.map === "concepts");

const VOCABULARY: readonly string[] = DOMAIN_CONCEPTS;

/**
 * A label the store's vocabulary cannot hold is a usage error naming the valid ones (BD-2: never a row
 * nobody can file). Explain's type block takes a closed `concept`, spelled in camel case (`applicationService`).
 */
export function checkConceptLabels(boundaries: Boundaries, path: string): void {
  const unknown = conceptRules(boundaries).filter((rule) => !VOCABULARY.includes(rule.key));
  if (unknown.length === 0) return;
  const lines = unknown.map((rule) => `  ${rule.half}.concepts[${JSON.stringify(rule.key)}]: unknown concept "${rule.key}"; valid: ${VOCABULARY.join(", ")}`);
  throw new UsageError(
    `--boundaries ${path}: ${unknown.length} fault${unknown.length === 1 ? "" : "s"}\n${lines.join("\n")}`,
    "A concepts key is a concept of explain's type records, as 'codegraph insights' prints them (concepts: …); docs: /docs/reference/boundaries/.",
  );
}

/**
 * The projection for a file's concept rules. `explicit` (`--insights FILE`) is the person's choice: a store
 * missing or refused there is a usage error. The default store beside the first model may be absent or
 * refused: the rules are then not evaluated, and the reason is said.
 */
export function readConcepts(boundaries: Boundaries, modelPath: string, explicit: string | undefined): ConceptReading {
  if (conceptRules(boundaries).length === 0) return { status: "unused" };
  const path = explicit ?? storePathForModel(modelPath);
  if (!existsSync(path)) {
    if (explicit !== undefined) throw new UsageError(`--insights ${path}: no insights store there`, "'codegraph explain <model.jsonl>' writes <model>.insights.db; --insights names one elsewhere.");
    return { status: "not evaluated", path, reason: `no insights store beside the model (${path})` };
  }
  const db = loadSqlite().open(path);
  try {
    const store = sqliteInsightsStore(db, { readOnly: true });
    const projection = new Map<string, string>();
    for (const row of store.query({ level: "type" })) if (row.concept !== undefined) projection.set(row.id, row.concept);
    return { status: "read", path, projection };
  } catch (error) {
    if (!(error instanceof InsightsStoreError)) throw error;
    if (explicit !== undefined) throw new UsageError(`--insights ${path}: ${error.message}`, "Pass --insights FILE to read another store.", { cause: error });
    return { status: "not evaluated", path, reason: error.message };
  } finally {
    db.close();
  }
}

/** The projection to apply, if any. */
export const projectionOf = (reading: ConceptReading): ConceptProjection | undefined => (reading.status === "read" ? reading.projection : undefined);

/** Every `rule:` name a selector holds, at any depth. */
function ruleNamesOf(selector: Selector): string[] {
  switch (selector.type) {
    case "rule":
      return [selector.name];
    case "edge":
      return selector.to === undefined ? [] : ruleNamesOf(selector.to);
    case "edgeIn":
      return selector.from === undefined ? [] : ruleNamesOf(selector.from);
    case "all":
    case "any":
      return selector.of.flatMap(ruleNamesOf);
    case "not":
      return ruleNamesOf(selector.of);
    default:
      return [];
  }
}

/**
 * The projection a WALK's selectors read (`walk`, `explain`), read before any model. A walk is paid: a
 * `rule:` naming a concepts rule that cannot be evaluated is refused (its complement would select
 * everything); `entry` and `outbound` then match the structural rules alone, and a note says so.
 */
export function conceptsFor(
  selectors: readonly (readonly [string, Selector])[],
  boundaries: Boundaries | undefined,
  modelPath: string,
  explicit: string | undefined,
  note: (line: string) => void,
): ConceptProjection | undefined {
  if (boundaries === undefined) {
    if (explicit !== undefined) note(`note: --insights ${explicit} is not read: no selector reads the boundaries file.`);
    return undefined;
  }
  const reading = readConcepts(boundaries, modelPath, explicit);
  switch (reading.status) {
    case "unused":
      if (explicit !== undefined) note(`note: --insights ${explicit} is not read: the boundaries file holds no concepts rule.`);
      return undefined;
    case "read":
      note(`note: the concepts rules read ${reading.projection.size} type labels from ${reading.path} (read-only).`);
      return reading.projection;
    case "not evaluated": {
      const concepts = new Set(conceptRules(boundaries).map((rule) => rule.name));
      for (const [where, selector] of selectors) {
        const named = ruleNamesOf(selector).find((name) => concepts.has(name));
        if (named !== undefined) {
          throw new UsageError(
            `${where}: "rule:${named}" reads explain's concept labels, and the concepts rules are not evaluated: ${reading.reason}`,
            "'codegraph explain <model.jsonl>' writes <model>.insights.db beside the model; --insights FILE names a store elsewhere.",
          );
        }
      }
      note(`note: the concepts rules are not evaluated (${reading.reason}): entry and outbound match the other rules alone.`);
      return undefined;
    }
  }
}
