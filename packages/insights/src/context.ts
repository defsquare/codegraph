import { typeExprReferences, type EntityId, type Literal, type NamedArgument, type SourceAnchor, type TypeExpr } from "@codegraph/core";
import {
  directoriesAbove,
  entityName,
  folderFor,
  hasTrait,
  isDirectoryModule,
  labelUnderDirectory,
  type AnnotationFact,
  type CodeGraph,
  type DomainFacts,
  type ModuleFact,
  type OperationFact,
  type TypeDossier,
} from "@codegraph/analyzer";
import { digestOf, type JsonValue } from "./fingerprint.js";
import type { DownOrder, Unit } from "./order.js";
import type { RecordSource, RecordSummary } from "./records.js";
import type { Level, WordEntry } from "./schema.js";
import type { SourceReader, SourceSlice } from "./source.js";
import type { WalkSpec } from "./spec.js";
import type { DirectoryUnit, UnitSet } from "./units.js";

/**
 * THE CONTEXT PACK: everything one prompt is built from, as data. Source
 * slices from anchors, the Javadoc the model already carries, the dossier's
 * facts (calls, accesses, throws, fields, supertypes, imports, annotations,
 * metrics, framework roles), and — the point of the bottom-up walk — the
 * EXPLANATIONS already produced for what this unit depends on, so the prompt
 * carries a callee's summary instead of its source.
 *
 * Depth: 1 gives each dependency's summary; 2 also nests the dependencies'
 * dependencies' summaries (one line each); deeper repeats the nesting. A
 * dependency with no record yet (out of scope, or failed) is shown as such —
 * a fact the model must not paper over.
 *
 * A SUMMARY IS READ WHEN A PROMPT READS IT (M16b). A pack is built for every
 * unit of every plan — its fingerprint needs the facts — but only a unit that
 * is about to be sent has its prompt rendered. So `summary` and `concept` are
 * memoized getters over the record source: building a pack reads no block,
 * and a re-run that reuses everything never touches one. The fingerprint
 * reads neither (it hashes part IDS), which is what makes that sound.
 *
 * WORDS (PLAN.md §20.3), when the walk's spec asks them. A member asks the
 * model to define the words of its names: its own, an operation's
 * parameters', a type's fields'. They are GIVEN, split by the injected
 * `Speller` (the CLI hands `@codegraph/vocabulary`'s in), so this package runs
 * no splitter. A module is also shown what its types said of the words they
 * spell, heaviest first, cut at `terms`: read like a summary, when the prompt
 * renders, and never hashed. A spec without words collects none.
 *
 * WHERE A UNIT IS WRITTEN (M27d, `context.directories`): each directory above
 * its members with the names written directly in it. Absent, never empty: a
 * unit under no directory has no key, so no section and no fingerprint input.
 *
 * THE TYPES AN OPERATION NAMES (prompt 3, `WalkSpec.namesTypes`): the corpus
 * types its signature, field accesses, calls and throw sites name, each once,
 * by id and name. An operation is asked before its types, so nothing is
 * quoted of them: the section gives the ids an answer may refer to.
 */

/** What a unit's names spell, injected: `@codegraph/vocabulary` through the CLI, a toy in tests. */
export interface Speller {
  /** The words of an entity's own name a definition is asked for, each once, in name order; none for an unnamed name. */
  words(id: EntityId): readonly string[];
  /** A module's askable words, heaviest first: the order its glossary is cut in. */
  ranked(moduleId: EntityId): readonly string[];
}

/** One identifier of a member and the words of it the model defines. */
export interface NameWords {
  /** As the code writes it. */
  readonly identifier: string;
  readonly words: readonly string[];
}

/** A word a module's types spell, with what each of them said of it. */
export interface GlossaryWord {
  readonly word: string;
  /** Read from the record source on first use: a type's `words` entry for this word, by type name. */
  readonly entries: readonly { readonly type: string; readonly entry: WordEntry }[];
  /** A type that spells it has no `words` yet (not explained, or under prompt 1): it may still define it. */
  readonly pending: boolean;
}

/**
 * The glossary words a module is asked to reconcile: those a type defined. A
 * word its types all left undefined has nothing to reconcile, and asking
 * paid for an "undefined term" (PetClinic's `birth`). Read when it renders.
 */
export function glossaryAsked(member: MemberPack): readonly GlossaryWord[] {
  return member.glossary.filter((g) => g.entries.length > 0);
}

export interface DependencySummary {
  readonly id: EntityId;
  readonly level: Level;
  readonly name: string;
  /** What the spec quotes of the record (`RecordSummary.description`); empty when `missing`. */
  readonly summary: string;
  /** The label the spec quotes beside it, if any. */
  readonly concept: string | undefined;
  readonly missing: boolean;
  readonly children: readonly DependencySummary[];
}

export interface CallFact {
  readonly target: string;
  readonly targetType: string | undefined;
  readonly stereotype: string | undefined;
  readonly external: boolean;
  readonly provenance: string;
  /** The stub's member the site names: present only under `context.members` (units.ts), so a pack without it hashes as before. */
  readonly member?: string;
}

export interface AccessSummary {
  readonly field: string;
  readonly ownerType: string | undefined;
  readonly mode: "read" | "write" | "read/write";
  readonly external: boolean;
  /** As `CallFact.member`. */
  readonly member?: string;
}

export interface FieldSummary {
  readonly name: string;
  readonly type: string | undefined;
  readonly typeKind: string | undefined;
  readonly external: boolean | undefined;
  readonly value: string | undefined;
  readonly annotations: readonly string[];
}

export interface MemberPack {
  readonly id: EntityId;
  readonly level: Level;
  /** The `lang` of the model that declares it — a profile code (`java`, `ts`, `rb`…), its source fence's info string. Never hashed. */
  readonly lang: string | undefined;
  readonly kind: string;
  readonly name: string;
  readonly signature: string | undefined;
  readonly containingType: string | undefined;
  readonly containingModule: string | undefined;
  readonly comments: readonly string[];
  /** Rendered `@Name(arg = value, …)`. */
  readonly annotations: readonly string[];
  readonly metrics: Readonly<Record<string, number>> | undefined;
  readonly entryPoint: boolean;
  readonly stereotype: string | undefined;
  readonly source: SourceSlice | undefined;
  readonly calls: readonly CallFact[];
  readonly accesses: readonly AccessSummary[];
  readonly throws: readonly { readonly name: string; readonly external: boolean }[];
  /**
   * An operation's: the anchors of the CONDITIONAL constructs its call and throw sites are written under (MM-9), each
   * once, in source order; empty where the extractor does not say. What a rule's line is counted against (rules.ts):
   * never rendered, never hashed.
   */
  readonly constructs: readonly SourceAnchor[];
  readonly fields: readonly FieldSummary[];
  readonly supertypes: readonly { readonly name: string; readonly relation: string; readonly external: boolean }[];
  readonly injectionPoints: readonly { readonly name: string; readonly declaredType: string | undefined; readonly candidates: readonly string[] }[];
  /** Explained parts of this member: a type's operations, a module's types. */
  readonly parts: readonly DependencySummary[];
  readonly imports: readonly { readonly name: string; readonly count: number; readonly external: boolean }[];
  /** The identifiers whose words this member's block defines: its own name first. Only those with a word. */
  readonly names: readonly NameWords[];
  /** A module's: the words its types spell, heaviest first, cut at `terms`. Empty below a module. */
  readonly glossary: readonly GlossaryWord[];
  /** An operation's, under a spec that names types (`WalkSpec.namesTypes`): the corpus types it names, sorted by id. Absent otherwise. */
  readonly typesNamed?: readonly TypeNamed[];
}

/** A corpus type an operation names, as its prompt lists it under `## Types named`. */
export interface TypeNamed {
  readonly id: EntityId;
  readonly name: string;
}

/** A dependent listed by its signature: in reach, not quoted (not asked yet when this unit is). */
export interface ListedDependent {
  readonly id: EntityId;
  readonly name: string;
  readonly signature: string | undefined;
}

/** What a down walk's prompt shows of what reaches a unit (PLAN.md §25.6). */
export interface ReachingPack {
  /** The dependents it quotes, already asked: their records in this walk. */
  readonly dependents: readonly DependencySummary[];
  /** At depth 2 and deeper: the units farther up the chain to the nearest root, root first (the first quoted one excluded). */
  readonly chain: readonly DependencySummary[];
  /** The dependents in reach it does not quote, by signature. */
  readonly also: readonly ListedDependent[];
  /** A hub's counts instead of any dependent: K operations in reach call it, under M root units. */
  readonly hub: { readonly dependents: number; readonly entries: number; readonly max: number } | undefined;
  /** At distance 0. */
  readonly root: boolean;
}

/** Another walk's records, read only, that a prompt quotes (`context.quotes`). */
export interface QuotedWalk {
  readonly walk: string;
  readonly records: RecordSource;
}

/** What a prompt quotes of another walk: its answers for the unit's members and, where nothing else shows them, its callees. */
export interface QuotedPack {
  readonly walk: string;
  readonly members: readonly DependencySummary[];
  readonly callees: readonly DependencySummary[];
  /** Per quoted id, sorted: the quoted record's fingerprint, null where it has none — hashed by the quoting unit. */
  readonly fingerprints: readonly (readonly [EntityId, string | null])[];
}

/** How many names a directory shows of what is written directly in it; the rest are counted. */
export const DIRECTORY_NAMES_SHOWN = 40;

/** A directory above a unit, as its prompt shows it: the names written directly in it, cut at `DIRECTORY_NAMES_SHOWN`. */
export interface DirectoryAbove {
  readonly id: EntityId;
  readonly name: string;
  /** Labels under it (`labelUnderDirectory`): directories first, a trailing `/`, then files; each group sorted. */
  readonly holds: readonly string[];
  /** How many names the cut left out. */
  readonly more: number;
}

export interface ContextPack {
  readonly unit: Unit;
  /** The walk this pack is built for: its prompt and its hashes are the spec's to complete. */
  readonly spec: WalkSpec;
  readonly level: Level;
  readonly members: readonly MemberPack[];
  /** Dependencies OTHER than the unit's own parts (calls, type dependencies, imports). */
  readonly dependencies: readonly DependencySummary[];
  readonly depth: number;
  /** Inputs for the fingerprint: texts shown, and a digest of the facts shown. */
  readonly sources: readonly string[];
  readonly comments: readonly string[];
  readonly signatures: readonly string[];
  readonly factsDigest: string;
  /** Per member: the words asked and a module's glossary words — never what was said of them. */
  readonly words: readonly { readonly names: readonly NameWords[]; readonly glossary: readonly string[] }[];
  /** A down walk's: what reaches the unit. Absent on an up walk. */
  readonly reaching?: ReachingPack;
  /** A quoting walk's: what the other walk answered. Absent when the walk quotes none. */
  readonly quoted?: QuotedPack;
  /** `context.directories`: the directories above the unit, outermost first. Absent without the option, or above no directory. */
  readonly directories?: readonly DirectoryAbove[];
}

export interface ContextEnv {
  readonly graph: CodeGraph;
  readonly facts: DomainFacts;
  readonly units: UnitSet;
  readonly reader: SourceReader;
  readonly records: RecordSource;
  readonly unitOf: ReadonlyMap<EntityId, Unit>;
  readonly depth: number;
  readonly maxLines: number;
  readonly speller: Speller;
  /** A module's glossary keeps its heaviest `terms` words. */
  readonly terms: number;
  /** The walk: what is asked of every unit and what is kept of the answer. */
  readonly spec: WalkSpec;
  /** A down walk's order (`buildDownWalk`), its unit's `deps` being what reaches it. Absent: the walk is bottom-up. */
  readonly down?: DownOrder;
  /** The walk a prompt quotes, read only. */
  readonly quotes?: QuotedWalk;
  /** `context.directories` (M27d): a prompt shows where its unit is written. Absent: it does not. */
  readonly directories?: true;
}

/** Each id's model `lang`, first declaration first — as `buildGraph` reads a union. One pass per graph. */
const LANGS = new WeakMap<CodeGraph, ReadonlyMap<EntityId, string>>();

function langOf(graph: CodeGraph, id: EntityId): string | undefined {
  let langs = LANGS.get(graph);
  if (langs === undefined) {
    const map = new Map<EntityId, string>();
    for (const model of graph.union.models) for (const entity of model.entities) if (!map.has(entity.id)) map.set(entity.id, model.lang);
    LANGS.set(graph, (langs = map));
  }
  return langs.get(id);
}

function displayName(graph: CodeGraph, id: EntityId): string {
  const entity = graph.entity(id);
  return (entity === undefined ? undefined : entityName(entity)) ?? id;
}

/** A unit's name as a person reads it: a module's nameless operation by its label (M26), anything else as before. */
function unitName(env: Pick<ContextEnv, "graph" | "units">, id: EntityId): string {
  return env.units.operations.get(id)?.label ?? displayName(env.graph, id);
}

/** The summaries of the operation units a type or module holds beyond a type's members (M26), sorted. */
function heldSummaries(env: ContextEnv, id: EntityId): DependencySummary[] {
  return env.units.heldBy(id).flatMap((held) => {
    const unit = env.unitOf.get(held);
    return unit === undefined ? [] : summariesOf(env, unit, 1, new Set()).filter((s) => s.id === held);
  });
}

export function renderLiteral(value: Literal): string {
  switch (value.k) {
    case "string":
      return JSON.stringify(value.v);
    case "number":
      return value.v;
    case "boolean":
      return String(value.v);
    case "null":
      return "null";
    case "enum":
      return `${value.type.slice(value.type.lastIndexOf("/") + 1)}.${value.name}`;
    case "type":
      return `${value.type.slice(value.type.lastIndexOf("/") + 1)}.class`;
    case "array":
      return `[${value.items.map(renderLiteral).join(", ")}]`;
    case "annotation":
      return `@${value.type.slice(value.type.lastIndexOf("/") + 1)}(${renderArguments(value.arguments)})`;
    case "unevaluated":
      return value.source;
    // MM-9 (contract 1.3.0): a call site's values. No entity's value holds one
    // today; rendered so the switch stays total over core's closed vocabulary.
    case "invocable":
      return value.id.slice(value.id.lastIndexOf("/") + 1);
    case "object":
      return `{${value.entries.map((e) => `${e.name}: ${renderLiteral(e.value)}`).join(", ")}}`;
  }
}

function renderArguments(args: readonly NamedArgument[]): string {
  return args.map((a) => `${a.name} = ${renderLiteral(a.value)}`).join(", ");
}

export function renderAnnotation(fact: AnnotationFact): string {
  const name = fact.name ?? fact.annotation.slice(fact.annotation.lastIndexOf("/") + 1);
  return fact.arguments.length === 0 ? `@${name}` : `@${name}(${renderArguments(fact.arguments)})`;
}

/** The summaries of one unit's members, nested to `depth` through the unit graph. */
function summariesOf(env: ContextEnv, unit: Unit, depth: number, seen: ReadonlySet<string>): DependencySummary[] {
  const nextSeen = new Set(seen).add(unit.id);
  const children =
    depth > 1
      ? unit.deps.filter((d) => !nextSeen.has(d)).flatMap((d) => {
          const dep = env.unitOf.get(d);
          return dep === undefined ? [] : summariesOf(env, dep, depth - 1, nextSeen);
        })
      : [];
  return unit.members.map((id) => lazySummary(env, id, unit.level, children));
}

/** `missing` costs a fingerprint lookup; `summary`/`concept` ask the source once, on first use. */
function lazySummary(env: ContextEnv, id: EntityId, level: Level, children: readonly DependencySummary[], records: RecordSource = env.records): DependencySummary {
  let read = false;
  let quoted: RecordSummary | undefined;
  const quote = (): RecordSummary | undefined => {
    if (!read) {
      quoted = records.summary(id);
      read = true;
    }
    return quoted;
  };
  return {
    id,
    level,
    name: unitName(env, id),
    get summary() {
      return quote()?.description ?? "";
    },
    get concept() {
      return quote()?.concept;
    },
    get missing() {
      return records.fingerprint(id) === undefined;
    },
    children,
  };
}

function commentsOf(graph: CodeGraph, id: EntityId): readonly string[] {
  const entity = graph.entity(id);
  if (entity === undefined || !hasTrait(entity, "TComment")) return [];
  const value = (entity as Record<string, unknown>)["comments"];
  return Array.isArray(value) ? value.filter((c): c is string => typeof c === "string") : [];
}

/** The identifiers among `ids` that spell a word to define, in order, each identifier once; none for a walk without words. */
function namesOf(env: ContextEnv, ids: readonly EntityId[]): NameWords[] {
  if (env.spec.words === undefined) return [];
  const names: NameWords[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const entity = env.graph.entity(id);
    const identifier = entity === undefined ? undefined : entityName(entity);
    if (identifier === undefined || seen.has(identifier)) continue;
    const words = env.speller.words(id);
    if (words.length === 0) continue;
    seen.add(identifier);
    names.push({ identifier, words });
  }
  return names;
}

function parametersOf(env: ContextEnv, id: EntityId): EntityId[] {
  const value = (env.graph.entity(id) as Record<string, unknown> | undefined)?.["parameters"];
  return Array.isArray(value) ? value.filter((p): p is EntityId => typeof p === "string") : [];
}

function typeNames(env: ContextEnv, dossier: TypeDossier): NameWords[] {
  return namesOf(env, [dossier.id, ...dossier.fields.map((f) => f.id)]);
}

/**
 * The words a module's types spell, heaviest first by the speller's ranking
 * (an unranked word after, by text), cut at `terms` — the candidates, which
 * are hashed. What the types said of them is read once, when a prompt first
 * asks, and decides which are asked (`glossaryAsked`).
 */
function glossaryOf(env: ContextEnv, types: readonly TypeDossier[], moduleId: EntityId): GlossaryWord[] {
  if (env.spec.words === undefined) return [];
  const spelledBy = new Map<string, EntityId[]>();
  for (const t of types) {
    for (const word of new Set(typeNames(env, t).flatMap((n) => n.words))) spelledBy.set(word, [...(spelledBy.get(word) ?? []), t.id]);
  }
  const rank = new Map(env.speller.ranked(moduleId).map((word, i) => [word, i]));
  const ordered = [...spelledBy.keys()].sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || (a < b ? -1 : a > b ? 1 : 0));
  let read: { said: Map<string, { type: string; entry: WordEntry }[]>; wordless: Set<EntityId> } | undefined;
  const records = (): NonNullable<typeof read> => {
    if (read === undefined) {
      read = { said: new Map(), wordless: new Set() };
      for (const t of types) {
        const words = env.records.words(t.id);
        if (words === undefined) read.wordless.add(t.id);
        for (const entry of words ?? []) {
          const list = read.said.get(entry.word) ?? [];
          list.push({ type: t.name ?? t.id, entry });
          read.said.set(entry.word, list);
        }
      }
    }
    return read;
  };
  return ordered.slice(0, Math.max(0, env.terms)).map((word) => ({
    word,
    get entries() {
      return records().said.get(word) ?? [];
    },
    get pending() {
      return (spelledBy.get(word) ?? []).some((id) => records().wordless.has(id));
    },
  }));
}

/** The constructs a rule may sit on: a test that decides. A `try`, a `catch` and a `finally` decide nothing. */
const CONDITIONAL_CONSTRUCTS: ReadonlySet<string> = new Set(["if", "conditional", "and", "or", "nullish", "switch", "for", "forOf", "forIn", "while", "doWhile"]);

/**
 * The conditional constructs the sites of an operation are written under, read off its `invocation` and `throws` edges
 * and those of what is written inside it (a lambda, a local function) short of a type or an operation asked on its own
 * — the sources the analyzer reads an operation's facts from.
 */
function constructsOf(env: Pick<ContextEnv, "graph" | "units">, id: EntityId): SourceAnchor[] {
  const found = new Map<string, SourceAnchor>();
  const seen = new Set<EntityId>();
  const queue: EntityId[] = [id];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of env.graph.outgoing(current)) {
      if (edge.edge !== "invocation" && edge.edge !== "throws") continue;
      for (const construct of edge.under ?? []) {
        if (!CONDITIONAL_CONSTRUCTS.has(construct.k)) continue;
        const { file, span } = construct.anchor;
        found.set(`${file}\u0000${span[0]}\u0000${span[1]}`, { file, span: [span[0], span[1]] });
      }
    }
    for (const child of env.graph.childrenOf(current)) {
      const entity = env.graph.entity(child);
      if (entity === undefined || hasTrait(entity, "TType") || env.units.operations.has(child)) continue;
      queue.push(child);
    }
  }
  return [...found.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.span[0] - b.span[0] || a.span[1] - b.span[1]));
}

/** The ids an entity's declared type names: its erased head and every id of its written type expression. */
function typedIds(env: Pick<ContextEnv, "graph">, id: EntityId): EntityId[] {
  const entity = env.graph.entity(id) as Record<string, unknown> | undefined;
  if (entity === undefined) return [];
  const declared = typeof entity["declaredType"] === "string" ? [entity["declaredType"]] : [];
  const expr = entity["typeExpr"] as TypeExpr | undefined;
  return [...declared, ...(expr === undefined ? [] : typeExprReferences(expr).map((r) => r.id))];
}

/**
 * The corpus types an operation names (PLAN.md §31.3): its return and parameter types, the types declaring the
 * fields it accesses, the types of what it calls, the types it throws — each once, sorted by id, a corpus type being
 * one the walk holds a dossier of. Nothing else of them.
 */
function typesNamedOf(env: ContextEnv, id: EntityId, fact: OperationFact): TypeNamed[] {
  const named = new Set<EntityId>([
    ...typedIds(env, id),
    ...parametersOf(env, id).flatMap((parameter) => typedIds(env, parameter)),
    ...fact.accesses.flatMap((a) => (a.ownerType === undefined ? [] : [a.ownerType])),
    ...fact.invocations.flatMap((c) => (c.targetType === undefined ? [] : [c.targetType])),
    ...fact.throws.map((t) => t.to),
  ]);
  return [...named]
    .filter((type) => env.units.types.has(type))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((type) => ({ id: type, name: env.units.types.get(type)?.name ?? displayName(env.graph, type) }));
}

/** `dossier`: the type above it; undefined for an operation no type holds (M26: a module's function). */
function operationPack(env: ContextEnv, id: EntityId, fact: OperationFact, dossier: TypeDossier | undefined): MemberPack {
  const folder = folderFor(env.graph);
  const module = folder.containingModule(id);
  return {
    id,
    level: "operation",
    lang: langOf(env.graph, id),
    kind: fact.kind,
    name: fact.name ?? (fact.kind === "constructor" && dossier !== undefined ? `${dossier.name ?? "constructor"}` : unitName(env, id)),
    signature: fact.signature,
    containingType: dossier === undefined ? undefined : (dossier.name ?? dossier.id),
    containingModule: module === undefined ? undefined : displayName(env.graph, module),
    comments: commentsOf(env.graph, id),
    annotations: fact.annotations.map(renderAnnotation),
    metrics: fact.metrics,
    entryPoint: fact.entryPoint,
    stereotype: undefined,
    source: fact.anchor === undefined ? undefined : env.reader.slice(fact.anchor, env.maxLines),
    calls: fact.invocations.map((c) => ({
      target: unitName(env, c.to),
      targetType: c.targetTypeName ?? (c.targetType === undefined ? undefined : displayName(env.graph, c.targetType)),
      stereotype: c.targetStereotype,
      external: c.external,
      provenance: c.provenance,
      ...(c.member === undefined ? {} : { member: c.member }),
    })),
    accesses: fact.accesses.map((a) => ({
      field: a.field ?? a.to,
      ownerType: a.ownerTypeName,
      mode: a.isRead && a.isWrite ? "read/write" : a.isWrite ? "write" : "read",
      external: a.external,
      ...(a.member === undefined ? {} : { member: a.member }),
    })),
    throws: fact.throws.map((t) => ({ name: t.name ?? t.to, external: t.external })),
    constructs: constructsOf(env, id),
    fields: [],
    supertypes: [],
    injectionPoints: [],
    parts: [],
    imports: [],
    names: namesOf(env, [id, ...parametersOf(env, id)]),
    glossary: [],
    ...(env.spec.namesTypes?.("operation") === true ? { typesNamed: typesNamedOf(env, id, fact) } : {}),
  };
}

function typePack(env: ContextEnv, dossier: TypeDossier): MemberPack {
  const parts = dossier.operations
    .filter((op) => env.units.operations.get(op.id)?.rule === "member")
    .flatMap((op) => {
      const unit = env.unitOf.get(op.id);
      return unit === undefined ? [] : summariesOf(env, unit, 1, new Set()).filter((s) => s.id === op.id);
    });
  const nested = env.graph
    .childrenOf(dossier.id)
    .filter((child) => env.units.types.has(child))
    .flatMap((child) => {
      const unit = env.unitOf.get(child);
      return unit === undefined ? [] : summariesOf(env, unit, 1, new Set()).filter((s) => s.id === child);
    });
  return {
    id: dossier.id,
    level: "type",
    lang: langOf(env.graph, dossier.id),
    kind: dossier.kind,
    name: dossier.name ?? dossier.id,
    signature: undefined,
    containingType: undefined,
    containingModule: dossier.module === undefined ? undefined : displayName(env.graph, dossier.module),
    comments: commentsOf(env.graph, dossier.id),
    annotations: dossier.annotations.map(renderAnnotation),
    metrics: dossier.metrics,
    entryPoint: false,
    stereotype: dossier.stereotype,
    source: dossier.anchor === undefined ? undefined : env.reader.slice(dossier.anchor, env.maxLines),
    calls: [],
    accesses: [],
    throws: [],
    constructs: [],
    fields: dossier.fields.map((f) => ({
      name: f.name ?? f.id,
      type: f.declaredTypeName,
      typeKind: f.declaredTypeKind,
      external: f.declaredTypeExternal,
      value: f.value === undefined ? undefined : renderLiteral(f.value),
      annotations: f.annotations.map(renderAnnotation),
    })),
    supertypes: dossier.supertypes.map((s) => ({ name: s.name ?? s.to, relation: s.relation, external: s.external })),
    injectionPoints: dossier.injectionPoints.map((p) => ({
      name: displayName(env.graph, p.id),
      declaredType: p.declaredType === undefined ? undefined : displayName(env.graph, p.declaredType),
      candidates: p.candidates.map((c) => displayName(env.graph, c)),
    })),
    parts: [...parts, ...heldSummaries(env, dossier.id), ...nested],
    imports: [],
    names: typeNames(env, dossier),
    glossary: [],
  };
}

function modulePack(env: ContextEnv, module: ModuleFact): MemberPack {
  const parts = module.types
    .filter((t) => env.units.types.has(t))
    .flatMap((t) => {
      const unit = env.unitOf.get(t);
      return unit === undefined ? [] : summariesOf(env, unit, 1, new Set()).filter((s) => s.id === t);
    });
  return {
    id: module.id,
    level: "module",
    lang: langOf(env.graph, module.id),
    kind: env.graph.entity(module.id)?.kind ?? "module",
    name: module.name ?? module.id,
    signature: undefined,
    containingType: undefined,
    containingModule: undefined,
    comments: commentsOf(env.graph, module.id),
    annotations: [],
    metrics: undefined,
    entryPoint: false,
    stereotype: undefined,
    source: undefined,
    calls: [],
    accesses: [],
    throws: [],
    constructs: [],
    fields: [],
    supertypes: [],
    injectionPoints: [],
    parts: [...parts, ...heldSummaries(env, module.id)],
    imports: module.imports.map((i) => ({ name: i.name ?? i.to, count: i.count, external: i.external })),
    names: namesOf(env, [module.id]),
    glossary: glossaryOf(
      env,
      module.types.flatMap((t) => {
        const dossier = env.units.types.get(t);
        return dossier === undefined ? [] : [dossier];
      }),
      module.id,
    ),
  };
}

/** A directory unit (M27d): no source; its parts are what is written directly in it, its imports its subtree's. */
function directoryPack(env: ContextEnv, directory: DirectoryUnit): MemberPack {
  const parts = [...directory.directories, ...directory.modules].flatMap((id) => {
    const unit = env.unitOf.get(id);
    return unit === undefined ? [] : summariesOf(env, unit, 1, new Set()).filter((s) => s.id === id);
  });
  return {
    id: directory.id,
    level: "directory",
    lang: langOf(env.graph, directory.id),
    kind: directory.kind,
    name: directory.name ?? directory.id,
    signature: undefined,
    containingType: undefined,
    containingModule: undefined,
    comments: commentsOf(env.graph, directory.id),
    annotations: [],
    metrics: undefined,
    entryPoint: false,
    stereotype: undefined,
    source: undefined,
    calls: [],
    accesses: [],
    throws: [],
    constructs: [],
    fields: [],
    supertypes: [],
    injectionPoints: [],
    parts,
    imports: directory.imports.map((i) => ({ name: i.name ?? i.to, count: i.count, external: i.external })),
    names: namesOf(env, [directory.id]),
    glossary: [],
  };
}

function memberPack(env: ContextEnv, id: EntityId): MemberPack {
  const op = env.units.operations.get(id);
  if (op !== undefined) return operationPack(env, id, op.fact, op.typeId === undefined ? undefined : env.units.types.get(op.typeId));
  const type = env.units.types.get(id);
  if (type !== undefined) return typePack(env, type);
  const module = env.units.modules.get(id);
  if (module !== undefined) return modulePack(env, module);
  const directory = env.units.directories.get(id);
  if (directory !== undefined) return directoryPack(env, directory);
  throw new Error(`insights: ${id} is not a unit member`);
}

/** Facts only — no source, no comments, no explanations — for the fingerprint. */
function factsProjection(members: readonly MemberPack[]): unknown {
  return members.map((m) => ({
    id: m.id,
    kind: m.kind,
    annotations: m.annotations,
    metrics: m.metrics ?? null,
    entryPoint: m.entryPoint,
    stereotype: m.stereotype ?? null,
    calls: m.calls,
    accesses: m.accesses,
    throws: m.throws,
    fields: m.fields,
    supertypes: m.supertypes,
    injectionPoints: m.injectionPoints,
    imports: m.imports,
    partIds: m.parts.map((p) => p.id),
  }));
}

export function contextPackFor(unit: Unit, env: ContextEnv): ContextPack {
  const members = unit.members.map((id) => memberPack(env, id));
  const partIds = new Set(members.flatMap((m) => m.parts.map((p) => p.id)));
  const { down } = env;
  // Turned over, a unit's deps are what reaches it; what it calls is read on the walk it was turned from.
  const callees = down === undefined ? unit.deps : (down.up.unitOf.get(unit.members[0] ?? "")?.deps ?? []);
  const dependencies = callees.flatMap((depId) => {
    const dep = (down?.up.unitOf ?? env.unitOf).get(depId);
    if (dep === undefined) return [];
    // A part (a type's own operation, a module's own type) is listed under the
    // member; everything else is a dependency proper.
    if (dep.members.every((m) => partIds.has(m))) return [];
    // Down, a callee is not answered by this walk: shown by what the quoted walk said of it, or NOT EXPLAINED.
    if (down !== undefined) return dep.members.map((id) => lazySummary(env, id, dep.level, [], env.quotes?.records ?? NOTHING));
    return summariesOf(env, dep, env.depth, new Set([unit.id]));
  });
  const reaching = down === undefined ? undefined : reachingOf(env, down, unit);
  // Down, the callees are quoted under the dependencies (above); up, the section lists them beside the unit.
  const quoted = env.quotes === undefined ? undefined : quotedOf(env, env.quotes, unit, down === undefined ? dependencies : [], down === undefined ? [] : dependencies);
  const directories = env.directories === true ? directoriesOf(env.graph, unit.members) : [];
  return {
    unit,
    spec: env.spec,
    level: unit.level,
    members,
    dependencies,
    depth: env.depth,
    sources: members.map((m) => m.source?.text ?? ""),
    comments: members.flatMap((m) => m.comments),
    signatures: members.map((m) => m.signature ?? ""),
    factsDigest: digestOf(factsProjection(members)),
    words: members.map((m) => ({ names: m.names, glossary: m.glossary.map((g) => g.word) })),
    ...(reaching === undefined ? {} : { reaching }),
    ...(quoted === undefined ? {} : { quoted }),
    ...(directories.length === 0 ? {} : { directories }),
  };
}

/** Its path from the top: the directories at or above a directory, outermost first. */
function pathFromTop(graph: CodeGraph, directory: EntityId): readonly EntityId[] {
  return [...directoriesAbove(graph, directory)].reverse();
}

const byChain = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return (a[i] as string) < (b[i] as string) ? -1 : 1;
  return a.length - b.length;
};

/**
 * The directories above the members, each once, in tree order (outermost first along each path): a directory member's
 * strictly above it, any other's at or above its module. Never read off an id or a path.
 */
function directoriesOf(graph: CodeGraph, members: readonly EntityId[]): DirectoryAbove[] {
  const ids = new Set<EntityId>();
  for (const member of members) for (const id of directoriesAbove(graph, member)) if (id !== member) ids.add(id);
  return [...ids]
    .map((id) => ({ id, chain: pathFromTop(graph, id) }))
    .sort((a, b) => byChain(a.chain, b.chain))
    .map(({ id }) => directoryAbove(graph, id));
}

/** Each directory as a prompt shows it, built once per graph: a directory sits above every unit written below it. */
const SHOWN_DIRECTORIES = new WeakMap<CodeGraph, Map<EntityId, DirectoryAbove>>();

function directoryAbove(graph: CodeGraph, id: EntityId): DirectoryAbove {
  let shown = SHOWN_DIRECTORIES.get(graph);
  if (shown === undefined) SHOWN_DIRECTORIES.set(graph, (shown = new Map()));
  let found = shown.get(id);
  if (found === undefined) shown.set(id, (found = shownDirectory(graph, id)));
  return found;
}

/** The labels of the modules whose `parent` it is, cut at `DIRECTORY_NAMES_SHOWN`. */
function shownDirectory(graph: CodeGraph, id: EntityId): DirectoryAbove {
  const directories: string[] = [];
  const files: string[] = [];
  for (const child of graph.childrenOf(id)) {
    const entity = graph.entity(child);
    if (entity === undefined || !hasTrait(entity, "TModule")) continue;
    const label = labelUnderDirectory(graph, child) ?? entityName(entity) ?? child;
    if (isDirectoryModule(entity)) directories.push(`${label}/`);
    else files.push(label);
  }
  const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const names = [...directories.sort(byCodeUnits), ...files.sort(byCodeUnits)];
  const entity = graph.entity(id);
  return {
    id,
    name: (entity === undefined ? undefined : entityName(entity)) ?? id,
    holds: names.slice(0, DIRECTORY_NAMES_SHOWN),
    more: Math.max(0, names.length - DIRECTORY_NAMES_SHOWN),
  };
}

/** A source that holds nothing: what a down walk's callees are read from when it quotes no walk. */
const NOTHING: RecordSource = { fingerprint: () => undefined, summary: () => undefined, words: () => undefined, size: () => 0 };

function reachingOf(env: ContextEnv, down: DownOrder, unit: Unit): ReachingPack {
  const info = down.units.get(unit.id);
  const summary = (unitId: string): DependencySummary[] => {
    const dep = env.unitOf.get(unitId);
    return dep === undefined ? [] : dep.members.map((id) => lazySummary(env, id, dep.level, []));
  };
  const signatureOf = (id: EntityId): string | undefined => env.units.operations.get(id)?.fact.signature;
  return {
    dependents: unit.deps.flatMap(summary),
    // The chain's first unit is one of the dependents already shown; the rest, root first.
    chain: env.depth >= 2 ? [...(info?.chain ?? []).slice(1)].reverse().flatMap(summary) : [],
    also: (info?.also ?? []).flatMap((unitId) => (env.unitOf.get(unitId)?.members ?? []).map((id) => ({ id, name: unitName(env, id), signature: signatureOf(id) }))),
    hub: info?.hub === true ? { dependents: info.dependents.length, entries: info.entries, max: down.maxDependents ?? 0 } : undefined,
    root: info?.distance === 0,
  };
}

/** `listed`: callees the section shows; `elsewhere`: callees another section shows from the quoted walk. Both hashed. */
function quotedOf(env: ContextEnv, quotes: QuotedWalk, unit: Unit, listed: readonly DependencySummary[], elsewhere: readonly DependencySummary[]): QuotedPack {
  const members = unit.members.map((id) => lazySummary(env, id, unit.level, [], quotes.records));
  const others = listed.map((callee) => lazySummary(env, callee.id, callee.level, [], quotes.records));
  const ids = new Set([...unit.members, ...others.map((s) => s.id), ...elsewhere.map((s) => s.id)]);
  const fingerprints = [...ids].sort().map((id) => [id, quotes.records.fingerprint(id) ?? null] as const);
  return { walk: quotes.walk, members, callees: others, fingerprints };
}

/**
 * What a pack adds to its unit's hashes beyond the engine's inputs: a down walk's listed dependents (by id and
 * signature) and whether it is a hub — the dependents it quotes are hashed as its dependencies — a quoting walk's
 * quoted fingerprints, the directories a pack shows (M27d) and the types an operation's prompt names (prompt 3).
 * Nothing for an up walk that quotes none, shows no directory and names no type, so its hashes keep their bytes.
 */
export function packInputs(pack: ContextPack): { readonly reaching?: JsonValue; readonly quotes?: JsonValue; readonly directories?: JsonValue; readonly typesNamed?: JsonValue } {
  const { reaching, quoted, directories } = pack;
  const named = pack.spec.namesTypes?.(pack.level) === true;
  return {
    ...(reaching === undefined ? {} : { reaching: { also: reaching.also.map((d) => [d.id, d.signature ?? null]), hub: reaching.hub !== undefined } }),
    ...(quoted === undefined ? {} : { quotes: { walk: quoted.walk, records: quoted.fingerprints.map(([id, fingerprint]) => [id, fingerprint]) } }),
    // What the section shows; absent with no section, so every other pack hashes as before.
    ...(directories === undefined ? {} : { directories: directories.map((d) => [d.id, [...d.holds], d.more]) }),
    // Per member, what `## Types named` lists: a type renamed, moved, or newly named re-asks the operation.
    ...(named ? { typesNamed: pack.members.map((m) => (m.typesNamed ?? []).map((t) => [t.id, t.name])) } : {}),
  };
}
