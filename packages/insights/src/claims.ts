import { CHECKS_METADATA } from "./checks.js";
import { WALK_BLOCK_KEYS } from "./definition.js";
import type { JsonValue } from "./fingerprint.js";
import type { Level, WalkRecord, WalkRecordsHeader } from "./schema.js";

/**
 * CLAIMS (PLAN.md §25.4, M24d): every walk's answers, read as one list a
 * consumer in another project reads and nothing else of the stores. A CLAIM is
 * one declared answer field of one walk record of one entity — never the
 * block's own `answer`, `description` or `confidence` — with the walk it comes
 * from, that walk's definition version and digest, the model that answered,
 * and the record's confidence. A field `keep` checked (an anchor, an entity,
 * or a list holding one) says so, with what the check removed.
 *
 * A CLAIM NEVER BECOMES A FACT. Nothing here writes; a claim whose checks all
 * passed is still a claim: a check proves a line was shown and holds a name,
 * not that the line means what the claim says (§25.8).
 */

export const CLAIMS_KIND = "codegraph.claims/1";

/** One store read: the walk whose store it is, by its file name, and what it holds. */
export interface ClaimSource {
  /** The store's path, as the reader opened it. */
  readonly store: string;
  readonly walk: string;
  /** Undefined for a store that nothing filled yet. */
  readonly header: WalkRecordsHeader | undefined;
  readonly records: readonly WalkRecord[];
}

/** A walk the document read: its identity as its store's header records it (null for a store with no header yet). */
export interface ClaimsWalk {
  readonly name: string;
  readonly version: string | null;
  readonly digest: string | null;
  readonly answerDigest: string | null;
  readonly store: string;
  readonly models: { readonly leaf: string; readonly rollup: string } | null;
  readonly provider: string | null;
  /** Every record of the store, whatever `--id` keeps. */
  readonly records: number;
}

/** What `keep` checked in a field and what it removed: list items dropped, or 1 for a field it nulled. */
export interface ClaimCheck {
  readonly kinds: readonly string[];
  readonly lost: number;
}

/** One claim. Every key is always present, null when the record has nothing to say: the shape does not vary. */
export interface Claim {
  readonly entity: string;
  readonly level: Level;
  readonly kind: string;
  readonly name: string | null;
  readonly file: string | null;
  readonly walk: string;
  readonly version: string | null;
  readonly digest: string | null;
  readonly model: string | null;
  readonly confidence: number | null;
  readonly field: string;
  readonly value: JsonValue;
  /** Null: the field was not checked (a plain field, or a record written before its walk checked anything). */
  readonly checked: ClaimCheck | null;
}

export interface ClaimsDocument {
  readonly kind: typeof CLAIMS_KIND;
  /** The model the stores sit beside; never opened. */
  readonly model: string;
  /** `--id`, or null for every entity. */
  readonly id: string | null;
  /** By name. */
  readonly walks: readonly ClaimsWalk[];
  /** By entity id, then walk name, then the block's field order. */
  readonly claims: readonly Claim[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const OWN_KEYS: ReadonlySet<string> = new Set(WALK_BLOCK_KEYS);

function checkOf(record: WalkRecord, field: string): ClaimCheck | null {
  const kinds = record.metadata?.[CHECKS_METADATA.field(field)];
  if (kinds === undefined) return null;
  const lost = Number(record.metadata?.[CHECKS_METADATA.lost(field)] ?? "0");
  return { kinds: kinds === "" ? [] : kinds.split(","), lost: Number.isFinite(lost) ? lost : 0 };
}

/** The claims of the given stores, of one entity or of all. Pure: the CLI opens the stores and hands their records in. */
export function claimsOf(sources: readonly ClaimSource[], model: string, id?: string): ClaimsDocument {
  const ordered = [...sources].sort((a, b) => compare(a.walk, b.walk));
  const walks: ClaimsWalk[] = ordered.map((source) => ({
    name: source.walk,
    version: source.header?.walk.version ?? null,
    digest: source.header?.walk.digest ?? null,
    answerDigest: source.header?.walk.answerDigest ?? null,
    store: source.store,
    models: source.header === undefined ? null : { leaf: source.header.models.leaf, rollup: source.header.models.rollup },
    provider: source.header?.provider ?? null,
    records: source.records.length,
  }));
  const claims: Claim[] = [];
  for (const source of ordered) {
    for (const record of source.records) {
      if (id !== undefined && record.id !== id) continue;
      const confidence = record.block["confidence"];
      for (const [field, value] of Object.entries(record.block)) {
        if (OWN_KEYS.has(field)) continue;
        claims.push({
          entity: record.id,
          level: record.level,
          kind: record.kind,
          name: record.name ?? null,
          file: record.file ?? null,
          walk: source.walk,
          version: source.header?.walk.version ?? null,
          digest: source.header?.walk.digest ?? null,
          model: record.model ?? null,
          confidence: typeof confidence === "number" ? confidence : null,
          field,
          value: (value ?? null) as JsonValue,
          checked: checkOf(record, field),
        });
      }
    }
  }
  // Stable: within one entity and walk, the block's own field order stands.
  claims.sort((a, b) => compare(a.entity, b.entity) || compare(a.walk, b.walk));
  return { kind: CLAIMS_KIND, model, id: id ?? null, walks, claims };
}
