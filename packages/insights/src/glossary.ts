import { naturalKeyIndex, naturalKeyIssues, renderId, type NaturalKey } from "@codegraph/core";
import { WORD_CONCERNS, type GlossaryEntry, type InsightRecord, type Level, type RecordKey, type WordConcern } from "./schema.js";
import type { GlossaryHit, InsightsStore, WordHit } from "./store.js";

/**
 * THE READERS OF THE WORDS (PLAN.md §20.3, layer 3): what the records' `words`
 * and the modules' `glossary` say, rolled up over the store. None calls a
 * model; none opens the model either — a record is placed in its module by its
 * natural key, rendered by core, never by parsing its id.
 *
 * A record a model wrote under prompt 1 defines no word, so every report also
 * says how many such records it cannot see (`withoutWords`).
 */

/** Why a record carries no `words`: a model explained it under prompt 1, before words were asked; or no model did (a template). */
export type WordsAbsence = "prompt-1" | "templated";

export function wordsAbsence(record: InsightRecord): WordsAbsence | undefined {
  if (record.block.words !== undefined) return undefined;
  return record.origin === "template" ? "templated" : "prompt-1";
}

/** The rendered id of the module a key names; undefined without a key, or for one core cannot render (a hand-edited side-car's). */
export function moduleOf(key: RecordKey | undefined): string | undefined {
  const module = moduleKey(key);
  return module === undefined ? undefined : renderId(module);
}

function moduleKey(key: RecordKey | undefined): NaturalKey | undefined {
  if (key === undefined) return undefined;
  // MM-1: a module names itself, its symbol empty.
  const module: NaturalKey = { lang: key.lang, module: key.module, symbol: "" };
  return naturalKeyIssues(module).length === 0 ? module : undefined;
}

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Module ids in code-unit order, the records without one last. */
const byModule = (a: string | undefined, b: string | undefined): number =>
  a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : byCodeUnits(a, b);

interface ModuleGroup<T> {
  /** `naturalKeyIndex`, the comparable form: the rendered id is for display (MM-1). */
  readonly index: string | undefined;
  readonly module: string | undefined;
  readonly items: T[];
}

function groupByModule<T>(items: readonly T[], keyOf: (item: T) => RecordKey | undefined): Map<string | undefined, ModuleGroup<T>> {
  const groups = new Map<string | undefined, ModuleGroup<T>>();
  for (const item of items) {
    const key = moduleKey(keyOf(item));
    const index = key === undefined ? undefined : naturalKeyIndex(key);
    let group = groups.get(index);
    if (group === undefined) {
      group = { index, module: key === undefined ? undefined : renderId(key), items: [] };
      groups.set(index, group);
    }
    group.items.push(item);
  }
  return groups;
}

export interface WordModule {
  /** The module's rendered id; undefined gathers the records whose natural key is missing or cannot render. */
  readonly module: string | undefined;
  /** The module's own reconciliation of the word, when its glossary has one. */
  readonly glossary: readonly GlossaryHit[];
  /** The module itself, then its types, then its operations; by id within a level. */
  readonly entries: readonly WordHit[];
}

export interface WordReport {
  /** As the splitter spells it: lowercase. */
  readonly word: string;
  readonly modules: readonly WordModule[];
  readonly withoutWords: number;
}

const TOP_DOWN: Readonly<Record<Level, number>> = { directory: 0, module: 1, type: 2, operation: 3 };

/** `insights --word`: every entity whose names spell the word, by module, from one index lookup. */
export function wordReport(store: InsightsStore, word: string): WordReport {
  // `toLowerCase`, as the splitter: locale-independent.
  const spelled = word.toLowerCase();
  const entries = groupByModule(store.wordHits(spelled), (hit) => hit.key);
  const glossaries = groupByModule(store.glossaryEntries(spelled), (hit) => hit.key);
  const modules: WordModule[] = [];
  for (const group of entries.values()) {
    const sorted = [...group.items].sort((a, b) => TOP_DOWN[a.level] - TOP_DOWN[b.level] || byCodeUnits(a.id, b.id));
    modules.push({ module: group.module, glossary: glossaries.get(group.index)?.items ?? [], entries: sorted });
  }
  // A glossary entry with no entity behind it here (its types answered without the word) is still the module's.
  for (const group of glossaries.values()) if (!entries.has(group.index)) modules.push({ module: group.module, glossary: group.items, entries: [] });
  return { word: spelled, modules: modules.sort((a, b) => byModule(a.module, b.module)), withoutWords: store.withoutWords() };
}

export interface PolysemousWord {
  readonly word: string;
  /** A module's types disagree on it (`typesDisagree`). */
  readonly flagged: boolean;
  /** The modules' entries give it more than one sense. */
  readonly acrossModules: boolean;
  /** Distinct senses over the entries and the senses of each flag that holds. */
  readonly senses: number;
  /** Every module's entry for the word, by module id: side by side, for a human to judge. */
  readonly entries: readonly GlossaryHit[];
}

export interface PolysemyReport {
  /** The most senses first, then by word. */
  readonly words: readonly PolysemousWord[];
  readonly withoutWords: number;
}

/** Two senses are one when they differ only in case and spacing: the model's wording varies, its meaning is what is compared. */
const sense = (text: string): string => text.trim().replace(/\s+/gu, " ").toLowerCase();

/**
 * A module's `polysemous` flag, as far as the senses it lists bear it out: two
 * at least. The flag is the model's judgement of meaning, the senses its
 * evidence (PetClinic's `owner` module flagged `owners`, its three types giving
 * one sense). The record keeps what the model wrote; every reader asks this.
 */
export function typesDisagree(entry: GlossaryEntry): boolean {
  return entry.polysemous && new Set(entry.senses.map((s) => sense(s.sense))).size > 1;
}

/** `insights --polysemy`: the corpus has no call to judge a word across modules, so this lays the modules' senses side by side. */
export function polysemyReport(store: InsightsStore): PolysemyReport {
  const byWord = new Map<string, GlossaryHit[]>();
  for (const hit of store.glossaryEntries()) {
    const hits = byWord.get(hit.entry.word) ?? [];
    hits.push(hit);
    byWord.set(hit.entry.word, hits);
  }
  // A flag its senses do not bear out lists one sense: a rewording of the entry's own, not another.
  const listed = (entry: GlossaryEntry): readonly string[] => (typesDisagree(entry) ? entry.senses.map((s) => s.sense) : []);
  const words: PolysemousWord[] = [];
  for (const [word, entries] of byWord) {
    const flagged = entries.some((hit) => typesDisagree(hit.entry));
    const judged = new Set(entries.map((hit) => `${hit.entry.concern}\u0000${sense(hit.entry.sense)}`));
    const senses = new Set(entries.flatMap((hit) => [hit.entry.sense, ...listed(hit.entry)].map(sense)));
    if (flagged || judged.size > 1) words.push({ word, flagged, acrossModules: judged.size > 1, senses: senses.size, entries });
  }
  words.sort((a, b) => b.senses - a.senses || byCodeUnits(a.word, b.word));
  return { words, withoutWords: store.withoutWords() };
}

export interface ModuleConcerns {
  readonly module: string | undefined;
  /** Distinct words its records define. */
  readonly words: number;
  /** Distinct words given each concern: a word two units judged differently counts under both. */
  readonly concerns: Readonly<Record<WordConcern, number>>;
}

export interface ConcernsReport {
  /** The most words first, then by module id; the records without a natural key last. */
  readonly modules: readonly ModuleConcerns[];
  readonly withoutWords: number;
}

/** `insights --concerns`: per module, the cognitive-load proxy of PLAN.md §20.3 split by what the model judged each word to be about. */
export function concernsReport(store: InsightsStore): ConcernsReport {
  const groups = groupByModule(store.concernRows(), (row) =>
    row.lang === undefined || row.module === undefined ? undefined : { lang: row.lang, module: row.module, symbol: "" },
  );
  const modules = [...groups.values()].map((group): ModuleConcerns => {
    const concerns = Object.fromEntries(WORD_CONCERNS.map((concern) => [concern, 0])) as Record<WordConcern, number>;
    for (const row of group.items) concerns[row.concern] += 1;
    return { module: group.module, words: new Set(group.items.map((row) => row.word)).size, concerns };
  });
  const unplaced = (m: ModuleConcerns): number => (m.module === undefined ? 1 : 0);
  modules.sort((a, b) => unplaced(a) - unplaced(b) || b.words - a.words || byModule(a.module, b.module));
  return { modules, withoutWords: store.withoutWords() };
}

/**
 * WHAT A PAGE IS TOLD OF A WORD UNDER A SCOPE (M19c) — `codegraph serve`'s
 * `/glossary.json?term=…&scope=…`, under the Vocabulary tab's clicked word.
 * The kind is restated by the page and pinned, as `INSIGHT_ANSWER_KIND` is.
 */
export const GLOSSARY_ANSWER_KIND = "codegraph.glossary/1";

/** How many of each list an answer carries unless asked for another number; `total` always counts them all. */
export const GLOSSARY_LIMIT = 200;

/**
 * The module and the type the model folds an entity into, and the directories
 * above that module (M27c): the scopes it counts under.
 */
export interface Place {
  readonly module?: string;
  readonly type?: string;
  /** Absent when the module stands under no directory. */
  readonly directories?: readonly string[];
}

/**
 * Where an id sits in the model, or undefined for one it does not hold (or
 * whose view drops it). Injected: this package never opens a model, and only
 * the model knows an operation's type.
 */
export type Placement = (id: string) => Place | undefined;

export interface GlossaryQuery {
  readonly term: string;
  /** A module's or a type's id; absent for the corpus. */
  readonly scope?: string;
  /** A whole number >= 0; `GLOSSARY_LIMIT` by default. */
  readonly limit?: number;
}

/** One entity's entry; `owner` names the type (else the module) a member folds into — the node a page reveals for it. */
export type ScopedWord = Omit<WordHit, "key"> & { readonly owner?: string };
export type ScopedGlossary = Omit<GlossaryHit, "key">;

export type GlossaryAnswer =
  | {
      readonly kind: typeof GLOSSARY_ANSWER_KIND;
      readonly status: "found";
      /** As the splitter spells it: lowercase. */
      readonly term: string;
      readonly scope?: string;
      readonly total: { readonly entries: number; readonly glossary: number };
      /** The module, then its types, then its operations; by id within a level. The first `limit`. */
      readonly entries: readonly ScopedWord[];
      /** The modules' reconciliations, by id. The first `limit`. */
      readonly glossary: readonly ScopedGlossary[];
      readonly withoutWords: number;
    }
  | { readonly kind: typeof GLOSSARY_ANSWER_KIND; readonly status: "unknown-scope"; readonly scope: string }
  /** The server's answer when it has no store it may read — never this function's. */
  | { readonly kind: typeof GLOSSARY_ANSWER_KIND; readonly status: "no-store" };

/**
 * The entries of the entities under a scope, by the fold the vocabulary counts
 * with: under a module, what folds into it (its own record included); under a
 * type, the type and its members. An id the model does not place is left out,
 * as the vocabulary leaves it.
 */
export function answerGlossary(store: InsightsStore, query: GlossaryQuery, placement: Placement): GlossaryAnswer {
  const limit = query.limit ?? GLOSSARY_LIMIT;
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError(`a glossary limit is a whole number >= 0, not ${limit}`);
  const scope = query.scope;
  if (scope !== undefined) {
    const own = placement(scope);
    if (own?.module !== scope && own?.type !== scope) return { kind: GLOSSARY_ANSWER_KIND, status: "unknown-scope", scope };
  }
  const under = (place: Place | undefined): place is Place =>
    place !== undefined &&
    (scope === undefined || place.module === scope || place.type === scope || place.directories?.includes(scope) === true);

  const term = query.term.toLowerCase();
  const entries: ScopedWord[] = [];
  for (const { key: _key, ...hit } of store.wordHits(term)) {
    const place = placement(hit.id);
    if (!under(place)) continue;
    const owner = place.type === hit.id || place.module === hit.id ? undefined : (place.type ?? place.module);
    entries.push(owner === undefined ? hit : { ...hit, owner });
  }
  entries.sort((a, b) => TOP_DOWN[a.level] - TOP_DOWN[b.level] || byCodeUnits(a.id, b.id));
  const glossary: ScopedGlossary[] = [];
  for (const { key: _key, ...hit } of store.glossaryEntries(term)) if (under(placement(hit.id))) glossary.push(hit);
  glossary.sort((a, b) => byCodeUnits(a.id, b.id));

  return {
    kind: GLOSSARY_ANSWER_KIND,
    status: "found",
    term,
    ...(scope === undefined ? {} : { scope }),
    total: { entries: entries.length, glossary: glossary.length },
    entries: entries.slice(0, limit),
    glossary: glossary.slice(0, limit),
    withoutWords: store.withoutWords(),
  };
}
