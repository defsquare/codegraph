import { getProfile, isStubEntity, type Entity, type EntityId, type Literal, type SourceAnchor, type TypeExpr } from "@codegraph/core";
import {
  applyBoundaries,
  checkFoldDepth,
  containingDirectory,
  entityName,
  folderFor,
  hasTrait,
  isDirectoryModule,
  type Boundaries,
  type CodeGraph,
  type EntryLayer,
} from "@codegraph/analyzer";
import {
  DataOpError,
  lower as lowerDataOp,
  type DataOpModel,
  type FieldDecl as DataOpField,
  type ModuleDecl as DataOpModule,
  type StructDecl,
  typeTableOf as dataOpTypeTableOf,
} from "@codegraph/dataop";
import { lowerBehaviour } from "./behaviour.js";
import { assignContexts, contextMap, type ContextAssignment, type ContextUnit } from "./context-map.js";
import { ContextsError, type ContextsFile } from "./contexts.js";
import { compareText, firstAnchor } from "./keys.js";
import {
  ELEMENT_KINDS,
  KINDS_WITH_ABOUT,
  KINDS_WITH_FIELDS,
  KINDS_WITH_IDENTITY,
  KINDS_WITH_REFERENCES,
  type Basis,
  type ContainedDecl,
  type ContextDecl,
  type ContextsReport,
  type DependencyDecl,
  type DomainModel,
  type DomainType,
  type ElementDecl,
  type ElementKind,
  type EnumValueDecl,
  type Evidence,
  type FieldDecl,
  type Finding,
  type IdentityDecl,
  type ModuleDecl,
  type NameRef,
  type NotLoweredReason,
  type RefClause,
  type ReferenceDecl,
  type TextClause,
} from "./model.js";
import { contextNameOf, printString, spellingOf } from "./names.js";
import type { ModuleReading, Readings, TypeReading } from "./readings.js";
import { summarize, type Tally } from "./summary.js";
import { domainTypeTableOf, ENUM_KINDS, type DomainTypeTable, type StubMeaning } from "./type-tables.js";

/**
 * THE LOWERING (PLAN.md §31.7): a code graph and explain's readings → a
 * {@link DomainModel} at Specy's `observed` level. This file lowers the
 * structure (M31e); `behaviour.ts` the operations and what joins them (M31f).
 *
 * It lowers the graph to the Data & Operation model first and builds on it:
 * that model has flattened inherited fields, decided which member needs an
 * instance, named every struct, and every declaration of it carries its
 * entity — the join with the readings. The graph is read directly only for
 * what that model does not carry: type expressions in `.domain`'s own words,
 * enum constants, annotations and the import graph.
 *
 * No id is parsed or ordered on: an id is a handle into the graph and a key
 * into the readings, so a model whose ids are scrambled prints the same text.
 */

export type DomainLevel = "module" | "directory";

export interface LowerOptions {
  /** The model's name (kebab-case, as `.dataop`'s); default: the model root's last segment. The context is named after it. */
  readonly name?: string | undefined;
  /** A concept answered below this confidence is lowered with the finding `candidate-concept`. */
  readonly minConfidence?: number | undefined;
  /** `--scope`, as `codegraph dataop` takes it: the modules lowered. */
  readonly scope?: { matches(id: EntityId): boolean } | undefined;
  /**
   * `module` (the default): a domain module is a code module. `directory`: the directory of its file, the fold of
   * PLAN §28.3 (`containingDirectory`); where the model writes no directory it is the code module all the same.
   */
  readonly level?: DomainLevel | undefined;
  /** `directory` only: fold to the directory this many below the root (an integer >= 1); absent, each file's own. */
  readonly depth?: number | undefined;
  /**
   * A parsed contexts file (§31.8, DM-24): each module into the one context its patterns name, the map's patterns,
   * the organization and its subdomains. Absent: one context named after the model.
   */
  readonly contexts?: ContextsFile | undefined;
  /**
   * A parsed `codegraph.boundaries/1` value: its entry points give commands and queries no type declares
   * (§31.7, "Commands and queries"), and stand as operations of their own as explain's units do (§31.6).
   * Absent: only the types and the answers speak.
   */
  readonly boundaries?: Boundaries | undefined;
}

/** Entry-inventory layers that INFER an entry: dataop writes them `entry?` (as `codegraph dataop` does). */
const INFERRED_LAYERS: ReadonlySet<EntryLayer> = new Set<EntryLayer>(["no caller", "concept"]);

export const DEFAULT_MIN_CONFIDENCE = 0.5;

/** A lowering that cannot produce a model. */
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DomainError";
  }
}

function anchorOf(entity: Entity | undefined): SourceAnchor | undefined {
  const anchor = entity === undefined ? undefined : (entity as Record<string, unknown>)["anchor"];
  return typeof anchor === "object" && anchor !== null ? (anchor as SourceAnchor) : undefined;
}

function keyOf<T>(entity: Entity, key: string): T | undefined {
  return (entity as Record<string, unknown>)[key] as T | undefined;
}

const ev = (anchor: SourceAnchor | undefined, basis: Basis): Evidence => ({ anchor, basis });

/** What a struct is lowered as, or why it is not. */
type Decision =
  | { readonly kind: ElementKind; readonly reading: TypeReading | undefined; readonly findings: readonly Finding[] }
  | { readonly skip: NotLoweredReason };

const CONCEPT_KINDS: Readonly<Partial<Record<TypeReading["concept"], ElementKind>>> = {
  entity: "entity",
  aggregate: "aggregate",
  valueType: "value",
  readOnlyEntity: "read-only entity",
  command: "command",
  query: "query",
  domainService: "domain service",
  applicationService: "application service",
  infrastructureService: "infrastructure service",
  repository: "repository",
};

const EVENT_KINDS: Readonly<Record<NonNullable<TypeReading["eventKind"]>, ElementKind>> = {
  internal: "event",
  error: "error event",
  external: "external event",
  temporal: "temporal event",
};

/** The kinds a reference, `contains`, `for` or `about` may name: an entity of any sort. */
const ENTITY_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "read-only entity"]);

const formatConfidence = (value: number): string => String(Math.round(value * 100) / 100);

export function lower(graph: CodeGraph, readings: Readings, options: LowerOptions = {}): DomainModel {
  const directoryLevel = options.level === "directory";
  try {
    checkFoldDepth({ level: directoryLevel ? "directory" : "module", depth: options.depth });
  } catch (error) {
    if (error instanceof RangeError) throw new DomainError(error.message);
    throw error;
  }
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  let dataop: DataOpModel;
  try {
    // With a boundaries value, its entries are operations of their own, as explain's units are (IN-15).
    const rows = options.boundaries === undefined ? [] : applyBoundaries(graph, options.boundaries).entries.filter((row) => row.stimulus !== null);
    dataop = lowerDataOp(graph, {
      name: options.name,
      scope: options.scope,
      entries: rows.filter((row) => !INFERRED_LAYERS.has(row.layer)).map((row) => row.entry),
      candidateEntries: rows.filter((row) => INFERRED_LAYERS.has(row.layer)).map((row) => row.entry),
    });
  } catch (error) {
    if (error instanceof DataOpError) throw new DomainError(error.message);
    throw error;
  }

  const folder = folderFor(graph);
  const tally: Tally = {
    notLowered: {},
    qualifiedNames: 0,
    owners: { "rule 1": 0, "rule 2": 0, "rule 3": 0, "rule 4": 0 },
    implied: { commands: 0, queries: 0, errorEvents: 0, services: 0, afterOperation: { commands: 0, queries: 0, qualified: 0 }, heldByPage: 0 },
    pages: [],
    unwrapped: {},
  };
  const count = (reason: NotLoweredReason, by = 1): void => {
    tally.notLowered[reason] = (tally.notLowered[reason] ?? 0) + by;
  };

  // ------------------------------------------------------------------
  // Languages, and names of types outside the Data & Operation model.
  // ------------------------------------------------------------------
  const langById = new Map<EntityId, string>();
  for (const model of graph.union.models) for (const entity of model.entities) if (!langById.has(entity.id)) langById.set(entity.id, model.lang);
  const tableOf = (id: EntityId): DomainTypeTable => domainTypeTableOf(langById.get(id) ?? "");
  const dotQualified = (entity: Entity): boolean => getProfile(langById.get(entity.id) ?? "")?.lexicon?.qualified?.[entity.kind] === ".";
  const parentModuleName = (id: EntityId): string | undefined => {
    const parent = graph.parentOf(id);
    const entity = parent === undefined ? undefined : graph.entity(parent);
    return entity !== undefined && hasTrait(entity, "TModule") ? entityName(entity) : undefined;
  };

  const structs: { module: DataOpModule; struct: StructDecl }[] = dataop.modules.flatMap((module) =>
    module.structs.map((struct) => ({ module, struct })),
  );
  const structById = new Map(structs.map((item) => [item.struct.entity, item]));

  // ------------------------------------------------------------------
  // Pass 1: what each struct is (§31.7, "What becomes what").
  // ------------------------------------------------------------------
  const decide = (struct: StructDecl): Decision => {
    const entity = graph.entity(struct.entity);
    const found = readings.get(struct.entity);
    const reading = found?.level === "type" ? found : undefined;
    const findings: Finding[] = [];
    if (entity !== undefined && ENUM_KINDS.includes(entity.kind)) {
      // A fact, no answer needed; an explicit `notDomain` is the one answer that keeps it out.
      if (reading?.concept === "notDomain") return { skip: "type answered notDomain" };
      if (reading !== undefined && reading.concept !== "enum" && reading.concept !== "unknown") {
        findings.push({ code: "candidate-concept", text: `answered ${reading.concept}, but the code declares an enum` });
      }
      return { kind: "enum", reading, findings };
    }
    if (reading === undefined) return { skip: "type with no reading" };
    const concept = reading.concept;
    let kind: ElementKind | undefined;
    if (concept === "notDomain") return { skip: "type answered notDomain" };
    if (concept === "unknown") return { skip: "type answered unknown" };
    if (concept === "enum") return { skip: "type answered enum, no enum in the code" };
    if (concept === "interface") {
      if (reading.interfaceRole === null) return { skip: "type answered interface with no role" };
      kind = reading.interfaceRole === "API" ? "api interface" : "spi interface";
    } else if (concept === "event") kind = EVENT_KINDS[reading.eventKind ?? "internal"];
    else kind = CONCEPT_KINDS[concept];
    if (kind === undefined) return { skip: "type answered a concept no struct lowers to" };
    if (reading.confidence < minConfidence) {
      findings.push({
        code: "candidate-concept",
        text: `answered ${concept} with confidence ${formatConfidence(reading.confidence)}, below ${formatConfidence(minConfidence)}`,
      });
    }
    return { kind, reading, findings };
  };

  interface Draft {
    readonly module: DataOpModule;
    readonly struct: StructDecl;
    kind: ElementKind;
    readonly reading: TypeReading | undefined;
    readonly findings: Finding[];
    name: string;
  }
  const drafts = new Map<EntityId, Draft>();
  for (const { module, struct } of structs) {
    const decision = decide(struct);
    if ("skip" in decision) {
      count(decision.skip);
      continue;
    }
    drafts.set(struct.entity, { module, struct, kind: decision.kind, reading: decision.reading, findings: [...decision.findings], name: struct.name });
  }
  // Two elements of one name are told apart by their modules: a name is unique in a context (Specy rule 20).
  // By spelling: `A"B` and `A'B` print one quoted name (spellingOf), so they are two of one name too.
  const byName = new Map<string, Draft[]>();
  for (const draft of drafts.values()) byName.set(spellingOf(draft.name), [...(byName.get(spellingOf(draft.name)) ?? []), draft]);
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const draft of group) {
      draft.name = `${draft.module.segments.join(".")}.${draft.struct.name}`;
      tally.qualifiedNames += 1;
    }
  }
  const refOf = (id: EntityId): NameRef | undefined => {
    const draft = drafts.get(id);
    return draft === undefined ? undefined : { name: draft.name, entity: id };
  };
  const isEntityElement = (id: EntityId): boolean => {
    const draft = drafts.get(id);
    return draft !== undefined && ENTITY_KINDS.has(draft.kind);
  };

  // ------------------------------------------------------------------
  // Types, in `.domain`'s words.
  // ------------------------------------------------------------------
  const stubMeaning = (id: EntityId): StubMeaning | undefined => {
    const entity = graph.entity(id);
    if (entity === undefined || !isStubEntity(entity)) return undefined;
    const name = entityName(entity);
    const module = parentModuleName(id);
    return tableOf(id).stubs.find((row) => row.name === name && row.module === module)?.as;
  };
  /** A written type as text, for `opaque "…"`: names only, never an id. */
  const render = (expr: TypeExpr): string => {
    switch (expr.k) {
      case "named": {
        const unwrapped = asyncArgument(expr);
        if (unwrapped !== undefined) return render(unwrapped);
        const entity = graph.entity(expr.type);
        let head = "?";
        if (entity !== undefined) {
          const corpus = structById.get(expr.type);
          const module = corpus === undefined ? parentModuleName(expr.type) : corpus.module.segments.join(".");
          const moduleEntity = folder.containingModule(expr.type);
          const qualify = module !== undefined && moduleEntity !== undefined && moduleEntity !== expr.type && dotQualified(graph.entity(moduleEntity) as Entity);
          const own = corpus === undefined ? (entityName(entity) ?? "?") : corpus.struct.name;
          head = qualify ? `${module}.${own}` : own;
        }
        return expr.args === undefined ? head : `${head}<${expr.args.map(render).join(", ")}>`;
      }
      case "primitive":
        return expr.name;
      case "array":
        return `${render(expr.of)}[]`;
      case "nullable":
        return `${render(expr.of)}?`;
      case "function":
        return `(${expr.params.map(render).join(", ")}) -> ${expr.returns === undefined ? "void" : render(expr.returns)}`;
      case "union":
        return expr.of.map(render).join(" | ");
      case "variable":
        return expr.name;
      case "literal":
        return expr.value.k === "string" ? `'${expr.value.v}'` : String(expr.value.v);
      case "unevaluated":
        return expr.source;
    }
  };
  const opaque = (text: string): DomainType => ({ k: "opaque", text: /[\r\n]/u.test(text) ? "?" : text });
  /** What an `async` wrapper of the table holds (`Promise<T>` → `T`): lowered and rendered in its place (M31j). */
  function asyncArgument(expr: TypeExpr): TypeExpr | undefined {
    return expr.k === "named" && expr.args?.length === 1 && stubMeaning(expr.type) === "async" ? expr.args[0] : undefined;
  }
  /** The names of the `async` wrappers a written type holds, anywhere in it, once each: what the summary counts. */
  const awaitedIn = (expr: TypeExpr | undefined): string[] => {
    const found = new Set<string>();
    const walk = (item: TypeExpr): void => {
      switch (item.k) {
        case "named":
          if (asyncArgument(item) !== undefined) found.add(entityName(graph.entity(item.type) as Entity) ?? "?");
          for (const arg of item.args ?? []) walk(arg);
          return;
        case "array":
        case "nullable":
          return walk(item.of);
        case "union":
          return item.of.forEach(walk);
        case "function":
          item.params.forEach(walk);
          if (item.returns !== undefined) walk(item.returns);
          return;
        default:
          return;
      }
    };
    if (expr !== undefined) walk(expr);
    return [...found].sort(compareText);
  };

  interface Lowered {
    readonly type: DomainType;
    readonly optional: boolean;
  }
  /** A typed entity's type, the `async` wrappers it dropped named: counted where it is printed. */
  interface Typed extends Lowered {
    readonly awaited: readonly string[];
  }
  const plain = (type: DomainType): Lowered => ({ type, optional: false });
  const lowerNamed = (id: EntityId, whole: TypeExpr | undefined, args: readonly TypeExpr[], lang: DomainTypeTable): Lowered => {
    const meaning = stubMeaning(id);
    const fallback = (): Lowered => plain(opaque(whole === undefined ? render({ k: "named", type: id }) : render(whole)));
    if (meaning === "async") return args.length === 1 ? lowerExpr(args[0] as TypeExpr, lang) : fallback();
    if (meaning === undefined || meaning === "list" || meaning === "set" || meaning === "map" || meaning === "optional") {
      if (meaning === "optional" && args.length === 1) {
        const inner = lowerExpr(args[0] as TypeExpr, lang);
        return { type: inner.type, optional: true };
      }
      if ((meaning === "list" || meaning === "set") && args.length === 1) {
        const inner = lowerExpr(args[0] as TypeExpr, lang);
        return inner.optional ? fallback() : plain({ k: "collection", kind: meaning, of: [inner.type] });
      }
      if (meaning === "map" && args.length === 2) {
        const parts = args.map((arg) => lowerExpr(arg, lang));
        return parts.some((part) => part.optional) ? fallback() : plain({ k: "collection", kind: "map", of: parts.map((part) => part.type) });
      }
      if (meaning === undefined && args.length === 0) {
        const ref = refOf(id);
        if (ref !== undefined) return plain({ k: "ref", ref });
      }
      return fallback();
    }
    return args.length === 0 ? plain({ k: "primitive", name: meaning }) : fallback();
  };
  function lowerExpr(expr: TypeExpr, lang: DomainTypeTable): Lowered {
    switch (expr.k) {
      case "primitive": {
        const name = lang.primitives[expr.name];
        return plain(name === undefined ? opaque(expr.name) : { k: "primitive", name });
      }
      case "named":
        return lowerNamed(expr.type, expr, expr.args ?? [], lang);
      case "array": {
        const inner = lowerExpr(expr.of, lang);
        return inner.optional ? plain(opaque(render(expr))) : plain({ k: "collection", kind: "list", of: [inner.type] });
      }
      case "nullable":
        return { type: lowerExpr(expr.of, lang).type, optional: true };
      default:
        return plain(opaque(render(expr)));
    }
  }
  /** A typed entity's type: its expression, else its declared head, else `opaque "?"`. */
  const typeOf = (entity: Entity): Typed => {
    const table = tableOf(entity.id);
    const expr = keyOf<TypeExpr>(entity, "typeExpr");
    if (expr !== undefined) return { ...lowerExpr(expr, table), awaited: awaitedIn(expr) };
    const declared = keyOf<EntityId>(entity, "declaredType");
    if (declared !== undefined) return { ...lowerNamed(declared, undefined, [], table), awaited: [] };
    return { ...plain(opaque("?")), awaited: [] };
  };
  /** A printed type that dropped `async` wrappers, counted once per position: a field, an identity, a parameter, a return. */
  const noteAwaited = (names: readonly string[]): void => {
    for (const name of names) tally.unwrapped[name] = (tally.unwrapped[name] ?? 0) + 1;
  };
  /** A return whose `async` wrapper holds what says no value (`Promise<void>`): no return, as `void` is (dataop's table). */
  const returnsNothing = (entity: Entity): boolean => {
    let expr = keyOf<TypeExpr>(entity, "typeExpr");
    let unwrapped = false;
    for (let inner = expr === undefined ? undefined : asyncArgument(expr); inner !== undefined; inner = asyncArgument(inner)) {
      expr = inner;
      unwrapped = true;
    }
    return unwrapped && expr?.k === "primitive" && dataOpTypeTableOf(langById.get(entity.id) ?? "").noValue.includes(expr.name);
  };
  /** Whether a typed entity's written type names a struct anywhere in it. */
  const mentions = (entity: Entity, target: EntityId): boolean => {
    const walk = (expr: TypeExpr): boolean => {
      switch (expr.k) {
        case "named":
          return expr.type === target || (expr.args ?? []).some(walk);
        case "array":
        case "nullable":
          return walk(expr.of);
        case "union":
          return expr.of.some(walk);
        case "function":
          return expr.params.some(walk) || (expr.returns !== undefined && walk(expr.returns));
        default:
          return false;
      }
    };
    const expr = keyOf<TypeExpr>(entity, "typeExpr");
    return expr !== undefined ? walk(expr) : keyOf<EntityId>(entity, "declaredType") === target;
  };
  /** An identity annotation on a field, by the language's table. */
  const identityAnnotated = (field: EntityId): boolean =>
    graph.outgoingOfKind(field, "annotationUse").some((use) => {
      const target = graph.entity(use.to);
      const name = target === undefined ? undefined : entityName(target);
      const module = parentModuleName(use.to);
      return tableOf(field).identityAnnotations.some((row) => row.name === name && row.module === module);
    });

  // ------------------------------------------------------------------
  // Pass 2: each element's clauses.
  // ------------------------------------------------------------------
  const fieldEntity = (field: DataOpField): Entity | undefined => graph.entity(field.entity);

  const buildElement = (draft: Draft): ElementDecl => {
    const { struct, reading } = draft;
    const structEntity = graph.entity(struct.entity);
    const anchor = struct.anchor;
    const findings = draft.findings;
    const claimedHere = (): Evidence => ev(anchor, "claimed");
    const hasFields = KINDS_WITH_FIELDS.has(draft.kind);
    if (!hasFields && draft.kind !== "enum") count("a field of a kind with no fields block", struct.fields.length);
    const values = draft.kind === "enum" && structEntity !== undefined ? enumValues(structEntity) : [];
    const valueIds = new Set(values.map((value) => value.entities[0]));
    count("a static member (a global)", struct.globals.filter((global) => !valueIds.has(global.entity)).length);

    // Identity: the answer, else the annotation; under `observed` its absence is a finding.
    let identity: IdentityDecl | undefined;
    if (KINDS_WITH_IDENTITY.has(draft.kind) || draft.kind === "value") {
      const answered = reading?.identity ?? null;
      const byAnswer = answered === null ? undefined : struct.fields.find((field) => field.name === answered);
      if (answered !== null && byAnswer === undefined) count("identity: not a field of the type");
      const byAnnotation = struct.fields.filter((field) => identityAnnotated(field.entity));
      if (draft.kind === "value") {
        const marked = byAnnotation[0];
        if (marked !== undefined) {
          findings.push({ code: "candidate-concept", text: `answered valueType, but an identity annotation marks its field ${marked.name}` });
        }
      } else {
        const chosen = byAnswer ?? byAnnotation[0];
        const entity = chosen === undefined ? undefined : fieldEntity(chosen);
        if (chosen !== undefined && entity !== undefined) {
          const typed = typeOf(entity);
          noteAwaited(typed.awaited);
          identity = {
            name: chosen.name,
            type: typed.type,
            from: byAnswer !== undefined ? "answer" : "annotation",
            entities: [chosen.entity],
            evidence: ev(chosen.anchor, byAnswer !== undefined ? "claimed" : "derived"),
            findings: [],
          };
        } else {
          findings.push({
            code: "no-identity",
            text: `${draft.kind} with no identity: none was answered and no field carries an identity annotation`,
          });
        }
      }
    }

    // Fields and references, from the struct's schema (own fields, then flattened ones).
    const fields: FieldDecl[] = [];
    const references: ReferenceDecl[] = [];
    if (hasFields) {
      for (const field of struct.fields) {
        if (identity !== undefined && field.entity === identity.entities[0]) continue;
        const entity = fieldEntity(field);
        if (entity === undefined) continue;
        const { type, optional, awaited } = typeOf(entity);
        noteAwaited(awaited);
        const base = { entities: [field.entity], findings: [] };
        if (KINDS_WITH_REFERENCES.has(draft.kind)) {
          if (type.k === "ref" && isEntityElement(type.ref.entity)) {
            references.push({ ...base, name: field.name, target: type.ref, cardinality: { min: optional ? 0 : 1, max: 1 }, evidence: ev(field.anchor, "derived") });
            continue;
          }
          const only = type.k === "collection" && type.kind !== "map" ? type.of[0] : undefined;
          if (!optional && only !== undefined && only.k === "ref" && isEntityElement(only.ref.entity)) {
            references.push({ ...base, name: field.name, target: only.ref, cardinality: { min: 0, max: "n" }, evidence: ev(field.anchor, "derived") });
            continue;
          }
        }
        fields.push({ ...base, name: field.name, type, optional, evidence: ev(field.anchor, "declared") });
      }
    }

    // An aggregate's boundary: what it `contains`, kept where the contained type is an entity.
    const contains: ContainedDecl[] = [];
    if (draft.kind === "aggregate") {
      const seen = new Set<EntityId>();
      for (const id of reading?.contains ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const target = refOf(id);
        if (target === undefined || drafts.get(id)?.kind !== "entity" || id === struct.entity) {
          count("contains: not an entity the text declares");
          continue;
        }
        const holder = struct.fields.find((field) => {
          const entity = fieldEntity(field);
          return entity !== undefined && mentions(entity, id);
        });
        contains.push({
          target,
          compositionField: holder?.name,
          entities: [struct.entity, id, ...(holder === undefined ? [] : [holder.entity])],
          evidence: ev(holder?.anchor ?? drafts.get(id)?.struct.anchor, "claimed"),
          findings:
            holder === undefined
              ? [{ code: "candidate-concept", text: `contains ${target.name}, but no field of ${draft.name} holds one` }]
              : [],
        });
      }
      contains.sort((a, b) => compareText(a.target.name, b.target.name));
    }

    const refClause = (id: EntityId | null | undefined, reason: NotLoweredReason): RefClause | undefined => {
      if (id === null || id === undefined) return undefined;
      const target = refOf(id);
      if (target === undefined || !isEntityElement(id)) {
        count(reason);
        return undefined;
      }
      return { target, entities: [struct.entity, id], evidence: claimedHere(), findings: [] };
    };
    const repositoryFor = draft.kind === "repository" ? refClause(reading?.repositoryFor, "repositoryFor: not an entity the text declares") : undefined;
    if (repositoryFor !== undefined && drafts.get(repositoryFor.target.entity)?.kind === "read-only entity") draft.kind = "read-only repository";
    const about = KINDS_WITH_ABOUT.has(draft.kind) ? refClause(reading?.about, "about: not an entity the text declares") : undefined;
    const sourced = reading?.sourcedFrom ?? null;
    const sourcedFrom: TextClause | undefined =
      draft.kind === "read-only entity" && sourced !== null && sourced.trim() !== ""
        ? { text: sourced, entities: [struct.entity], evidence: claimedHere(), findings: [] }
        : undefined;

    const description = reading === undefined || reading.description.trim() === "" ? undefined : reading.description;
    return {
      kind: draft.kind,
      name: draft.name,
      description,
      identity,
      fields: hasFields ? fields : undefined,
      references: KINDS_WITH_REFERENCES.has(draft.kind) ? references : undefined,
      contains,
      repositoryFor,
      about,
      sourcedFrom,
      values,
      operations: [],
      invariants: [],
      stateMachines: [],
      entities: [struct.entity],
      evidence: ev(anchor, draft.kind === "enum" ? "declared" : "claimed"),
      findings,
    };
  };

  /** An enum's constants: its value holders with no receiver, typed by the enum or untyped, in declaration order. */
  function enumValues(enumEntity: Entity): EnumValueDecl[] {
    const out: { decl: EnumValueDecl; line: number }[] = [];
    for (const child of graph.childrenOf(enumEntity.id)) {
      const entity = graph.entity(child);
      if (entity === undefined || !hasTrait(entity, "TStructural") || hasTrait(entity, "TWithReceiver")) continue;
      const name = entityName(entity);
      if (name === undefined) continue;
      const expr = keyOf<TypeExpr>(entity, "typeExpr");
      const declared = keyOf<EntityId>(entity, "declaredType");
      const typed = expr !== undefined ? expr.k === "named" && expr.type === enumEntity.id : declared !== undefined ? declared === enumEntity.id : true;
      if (!typed) continue;
      const anchor = anchorOf(entity);
      out.push({ decl: { name, value: literalOf(keyOf<Literal>(entity, "value")), entities: [child], evidence: ev(anchor, "declared"), findings: [] }, line: anchor?.span[0] ?? 0 });
    }
    return out.sort((a, b) => a.line - b.line || compareText(a.decl.name, b.decl.name)).map((item) => item.decl);
  }
  function literalOf(value: Literal | undefined): string | undefined {
    if (value === undefined) return undefined;
    switch (value.k) {
      case "string":
        return printString(value.v);
      case "number":
        return /^-?\d+(?:\.\d+)?$/u.test(value.v) ? value.v : undefined;
      case "boolean":
        return value.v ? "true" : "false";
      case "null":
        return "null";
      default:
        return undefined;
    }
  }

  // ------------------------------------------------------------------
  // Modules, their dependencies, the context.
  // ------------------------------------------------------------------
  const structural = new Map<EntityId, ElementDecl>();
  for (const draft of drafts.values()) structural.set(draft.struct.entity, buildElement(draft));

  // The behaviour (M31f): operations, their owners, events, commands, invariants, state machines.
  const names = new Map<string, ElementDecl>([...structural.values()].map((element) => [spellingOf(element.name), element]));
  const renderEntity = (entity: Entity): string => {
    const expr = keyOf<TypeExpr>(entity, "typeExpr");
    if (expr !== undefined) return render(expr);
    const declared = keyOf<EntityId>(entity, "declaredType");
    return declared === undefined ? "?" : render({ k: "named", type: declared });
  };
  const behaviour = lowerBehaviour({
    graph,
    readings,
    dataop,
    boundaries: options.boundaries,
    count,
    element: (struct) => structural.get(struct),
    names,
    typeOf,
    render: renderEntity,
    returnsNothing,
    noteAwaited,
  });
  tally.owners = behaviour.owners;
  tally.implied = behaviour.impliedCounts;
  tally.pages = behaviour.pages;

  const elementsByModule = new Map<EntityId, ElementDecl[]>();
  for (const draft of drafts.values()) {
    const base = structural.get(draft.struct.entity) as ElementDecl;
    const element: ElementDecl = {
      ...base,
      operations: behaviour.operations.get(draft.struct.entity) ?? [],
      invariants: behaviour.invariants.get(draft.struct.entity) ?? [],
      stateMachines: behaviour.stateMachines.get(draft.struct.entity) ?? [],
      findings: [...base.findings, ...(behaviour.elementFindings.get(draft.struct.entity) ?? [])],
    };
    elementsByModule.set(draft.module.entity, [...(elementsByModule.get(draft.module.entity) ?? []), element]);
  }
  for (const [module, extra] of behaviour.implied) elementsByModule.set(module, [...(elementsByModule.get(module) ?? []), ...extra]);
  const queries = [...elementsByModule.values()].flat().filter((element) => element.kind === "query").length;
  if (queries > 0) count("query: reads-from and returns not stated", queries);

  const kindOrder = (kind: ElementKind): number => ELEMENT_KINDS.indexOf(kind);
  const moduleName = (module: DataOpModule): string => module.segments.join(".");

  // The domain modules: a code module, or at `level: "directory"` the directory of its file (PLAN §28.3), by the
  // analyzer's fold. Where the model writes no directory, the fold is the code module itself.
  interface Folded {
    readonly id: EntityId;
    readonly name: string;
    readonly anchor: SourceAnchor | undefined;
    readonly directory: boolean;
    readonly members: DataOpModule[];
  }
  const foldOf = (module: EntityId): EntityId => (directoryLevel ? (containingDirectory(graph, module, options.depth) ?? module) : module);
  const folded = new Map<EntityId, Folded>();
  for (const module of dataop.modules) {
    const id = foldOf(module.entity);
    const entity = graph.entity(id);
    const directory = id !== module.entity && entity !== undefined && isDirectoryModule(entity);
    const existing = folded.get(id);
    if (existing !== undefined) existing.members.push(module);
    else {
      folded.set(id, {
        id,
        name: directory ? (entityName(entity as Entity) ?? moduleName(module)) : moduleName(module),
        anchor: directory ? anchorOf(entity) : module.anchor,
        directory,
        members: [module],
      });
    }
  }
  const printed = new Map<EntityId, Folded>();
  for (const module of dataop.modules) count("a static member (a global)", module.globals.length);
  for (const unit of folded.values()) {
    const held = unit.members.reduce(
      (total, module) => total + (elementsByModule.get(module.entity) ?? []).length + (behaviour.moduleFindings.get(module.entity) ?? []).length,
      0,
    );
    if (held === 0) count("module with no domain element");
    else printed.set(unit.id, unit);
  }
  const printedOf = (module: EntityId | undefined): EntityId | undefined => (module === undefined ? undefined : foldOf(module));

  // The import graph, folded the same way: `depends on`, each with the first import as its evidence; a folded
  // module's dependency on itself is dropped.
  const moduleOf = (id: EntityId): EntityId | undefined => {
    const module = folder.containingModule(id);
    const entity = module === undefined ? undefined : graph.entity(module);
    return entity === undefined || isDirectoryModule(entity) ? undefined : module;
  };
  const imports = new Map<EntityId, Map<EntityId, { anchors: (SourceAnchor | undefined)[]; declared: boolean }>>();
  const unprinted = new Map<EntityId, Set<EntityId>>();
  for (const edge of graph.edges) {
    if (edge.edge !== "import") continue;
    const from = printedOf(moduleOf(edge.from));
    const to = printedOf(moduleOf(edge.to));
    if (from === undefined || to === undefined || from === to || !printed.has(from)) continue;
    if (!printed.has(to)) {
      unprinted.set(from, (unprinted.get(from) ?? new Set()).add(to));
      continue;
    }
    const byTarget = imports.get(from) ?? new Map();
    imports.set(from, byTarget);
    const entry = byTarget.get(to) ?? { anchors: [], declared: true };
    entry.anchors.push(edge.anchor);
    entry.declared &&= edge.provenance === "declared";
    byTarget.set(to, entry);
  }
  for (const targets of unprinted.values()) count("import: to a module the text does not declare", targets.size);

  // The contexts (DM-24): each folded module into the one context a contexts file names it in, the rest into one
  // context named after the model. Two contexts naming one module refuse the file before anything is built.
  const file = options.contexts;
  const defaultName = contextNameOf(dataop.name);
  const named = new Map<EntityId, string>();
  let assignment: ContextAssignment | undefined;
  if (file !== undefined) {
    const units: ContextUnit[] = [...folded.values()].map((unit) => ({
      id: unit.id,
      name: unit.name,
      members: unit.members.map((module) => module.entity),
      printed: printed.has(unit.id),
    }));
    assignment = assignContexts(graph, file, units);
    for (const [unit, context] of assignment.contextOf) named.set(unit, context);
    const unnamed = [...printed.values()].filter((unit) => !named.has(unit.id));
    if (unnamed.length > 0 && file.contexts.some((context) => context.name === defaultName)) {
      throw new ContextsError([
        {
          path: `contexts[${JSON.stringify(defaultName)}]`,
          message: `${defaultName} is the name of the context, after the model, that holds the modules no context names (${unnamed.length}, ${(unnamed[0] as Folded).name} first): rename it, or name those modules`,
          valid: [],
        },
      ]);
    }
  }
  const contextOf = (unit: EntityId): string => named.get(unit) ?? defaultName;

  const textOf = (description: string | undefined): string | undefined => (description === undefined || description.trim() === "" ? undefined : description);
  const modules: ModuleDecl[] = [...printed.values()].map((unit) => {
    // A directory is described by its own reading (explaining directories is opt-in); a code module by its own.
    const found = readings.get(unit.id);
    const reading = found !== undefined && found.level === (unit.directory ? "directory" : "module") ? (found as ModuleReading) : undefined;
    if (unit.directory && reading === undefined) count("folded module: its directory has no reading");
    // A module depends on a module of its own context; between two contexts, the import is the map's (DM-25).
    const dependsOn: DependencyDecl[] = [...(imports.get(unit.id) ?? new Map()).entries()]
      .filter(([to]) => contextOf(to) === contextOf(unit.id))
      .map(([to, entry]): DependencyDecl => ({
        target: { name: (printed.get(to) as Folded).name, entity: to },
        entities: [unit.id, to],
        evidence: ev(firstAnchor(entry.anchors), entry.declared ? "declared" : "derived"),
        findings: [],
      }))
      .sort((a, b) => compareText(a.target.name, b.target.name));
    const elements = unit.members
      .flatMap((module) => elementsByModule.get(module.entity) ?? [])
      .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || compareText(a.name, b.name));
    const findings = unit.members
      .flatMap((module) => behaviour.moduleFindings.get(module.entity) ?? [])
      .sort((a, b) => compareText(a.text, b.text));
    return {
      name: unit.name,
      description: textOf(reading?.description),
      dependsOn,
      elements,
      entities: [unit.id, ...unit.members.map((module) => module.entity).filter((id) => id !== unit.id)],
      evidence: ev(unit.anchor, "declared"),
      findings,
    };
  });
  modules.sort((a, b) => compareText(a.name, b.name));
  const directories = [...printed.values()].some((unit) => unit.directory);

  // Readings that placed nothing: an id the model does not hold, a level not read, an entity no struct or module stands for.
  const operationIds = new Set<EntityId>();
  for (const module of dataop.modules) {
    for (const operation of [...module.operations, ...module.structs.flatMap((struct) => struct.operations)]) {
      operationIds.add(operation.entity);
    }
  }
  const moduleIds = new Set(dataop.modules.map((module) => module.entity));
  for (const [id, reading] of readings) {
    if (!graph.has(id)) count("reading of an id the model does not hold");
    else if (reading.level === "directory") {
      if (!printed.has(id) || !(printed.get(id) as Folded).directory) count("reading of a level the lowering does not read");
    }
    else if (reading.level === "type" ? !structById.has(id) : reading.level === "module" ? !moduleIds.has(id) : !operationIds.has(id)) {
      count("reading of an entity no struct or module lowers from");
    }
  }

  if (dataop.modules.length === 0) throw new DomainError("the model declares no corpus module: nothing to lower");
  const fold = directories ? ({ level: "directory", depth: options.depth } as const) : undefined;
  const moduleIdOf = (module: ModuleDecl): EntityId => module.entities[0] as EntityId;
  if (file === undefined || assignment === undefined) {
    const contexts: ContextDecl[] = [
      {
        name: defaultName,
        shortname: undefined,
        level: "observed",
        models: [],
        map: [],
        modules,
        entities: modules.length > 0 ? modules.map(moduleIdOf) : dataop.modules.map((module) => module.entity),
        evidence: ev(undefined, "derived"),
        findings: [],
      },
    ];
    return { name: dataop.name, contexts, defaultContext: true, organization: undefined, minConfidence, fold, pages: tally.pages, summary: summarize(contexts, tally, undefined) };
  }

  const map = contextMap(file, contextOf, imports);
  const modelsOf = (name: string): string[] =>
    file.subdomains
      .filter((subdomain) => subdomain.contexts.includes(name))
      .map((subdomain) => subdomain.name)
      .sort(compareText);
  const contextDecl = (name: string, shortname: string | undefined, basis: Basis): ContextDecl => {
    const held = modules.filter((module) => contextOf(moduleIdOf(module)) === name);
    return {
      name,
      shortname,
      level: "observed",
      models: modelsOf(name),
      map: map.relations.get(name) ?? [],
      modules: held,
      entities: held.map(moduleIdOf),
      evidence: ev(undefined, basis),
      findings: map.findings.get(name) ?? [],
    };
  };
  const contexts = [...file.contexts].sort((a, b) => compareText(a.name, b.name)).map((entry) => contextDecl(entry.name, entry.shortname, "said"));
  const unnamed = modules.filter((module) => !named.has(moduleIdOf(module)));
  if (unnamed.length > 0) contexts.push(contextDecl(defaultName, undefined, "derived"));
  const said = (): Evidence => ev(undefined, "said");
  const organization =
    file.organization === undefined
      ? undefined
      : {
          name: file.organization,
          subdomains: [...file.subdomains]
            .sort((a, b) => compareText(a.name, b.name))
            .map((subdomain) => ({ name: subdomain.name, classification: subdomain.classification, entities: [], evidence: said(), findings: [] })),
          entities: [],
          evidence: said(),
          findings: [],
        };
  const report: ContextsReport = {
    unnamed: unnamed.map((module) => module.name),
    remainder: unnamed.length > 0 ? defaultName : undefined,
    emptyContexts: assignment.emptyContexts,
    emptyPatterns: assignment.emptyPatterns,
    unmodelled: file.subdomains.length === 0 ? [] : contexts.filter((context) => context.models.length === 0).map((context) => context.name),
    map: map.map,
    unqualified: map.unqualified,
  };
  return { name: dataop.name, contexts, defaultContext: false, organization, minConfidence, fold, pages: tally.pages, summary: summarize(contexts, tally, report) };
}
