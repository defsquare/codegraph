import {
  getProfile,
  isStubEntity,
  type Edge,
  type Entity,
  type EntityId,
  type Literal,
  type SourceAnchor,
  type TypeExpr,
} from "@codegraph/core";
import { entityName, folderFor, hasTrait, isDirectoryModule, type CodeGraph } from "@codegraph/analyzer";
import { isModelName, isOneLine, kebabModelName } from "./names.js";
import { typeTableOf, isEmptyTable, type Scalar, type TypeTable } from "./type-tables.js";
import type {
  AccessItem,
  DataOpModel,
  DataOpType,
  DependencyItem,
  EdgeClause,
  ErrorItem,
  ExternalDecl,
  FieldDecl,
  Finding,
  GlobalDecl,
  InitialValue,
  LanguageNote,
  LedgerEntry,
  ModuleDecl,
  NotDeclaredReason,
  OperationDecl,
  Param,
  QName,
  Ref,
  StructDecl,
  UseItem,
} from "./model.js";
import { summarize } from "./summary.js";
import { compareText, qnameKey, refKey, typeKey } from "./keys.js";

/**
 * THE LOWERING (PLAN.md §26.4): a code graph → a {@link DataOpModel}, at
 * Specy's `observed` level. It states what the model holds and nothing else:
 * where a fact is missing the value says `opaque`, `?` or a finding.
 *
 * Every name comes from an entity's `name` (and its ancestors', for a nested
 * path) and every module from its module entity's `name`, split where its
 * profile says the qualifier is a dot. No id is ever parsed or compared for
 * order: an id is only a handle into the graph, so a model whose ids are
 * scrambled lowers to the same text (§26.9).
 */

export interface LowerOptions {
  /** The model's name; default: the first model's root, last segment, kebab-case. */
  readonly name?: string | undefined;
  /** Operations the boundary rules put in the entry inventory by a declaration-site rule (§25.2): marked `entry`. */
  readonly entries?: Iterable<EntityId> | undefined;
  /** Operations the inventory INFERRED (no caller, a concept label): marked `entry?`, never `entry`. */
  readonly candidateEntries?: Iterable<EntityId> | undefined;
  /**
   * `--scope`: a module is lowered when this matches it or anything it
   * contains. What falls outside is external. Absent: every corpus module.
   */
  readonly scope?: { matches(id: EntityId): boolean } | undefined;
}

/** Why a nameless invocable is an operation of its own (docs/dataop.md §2.1): S1 `unenclosed`, S2 `entry`. */
type Standalone = NonNullable<OperationDecl["standalone"]>;

/** A lowering that cannot produce a model: nothing to lower, or a bad name. */
export class DataOpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataOpError";
  }
}

const CONTRACT_WITH_RECEIVER = [1, 2, 0] as const;

function atLeast(version: string, floor: readonly number[]): boolean {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < floor.length; i += 1) {
    const have = parts[i] ?? 0;
    const want = floor[i] ?? 0;
    if (Number.isNaN(have)) return false;
    if (have !== want) return have > want;
  }
  return true;
}

function anchorOf(entity: Entity): SourceAnchor | undefined {
  const anchor = (entity as Record<string, unknown>)["anchor"];
  return typeof anchor === "object" && anchor !== null ? (anchor as SourceAnchor) : undefined;
}

function keyOf<T>(entity: Entity, key: string): T | undefined {
  return (entity as Record<string, unknown>)[key] as T | undefined;
}

/** The model name a root gives (`fixtures/java/src` → `src`), or `model`. */
export function defaultModelName(root: string): string {
  const segments = root.split(/[\\/]/u).filter((segment) => segment.length > 0 && segment !== ".");
  return kebabModelName(segments[segments.length - 1] ?? "") ?? "model";
}

export function lower(graph: CodeGraph, options: LowerOptions = {}): DataOpModel {
  const folder = folderFor(graph);
  const name = options.name ?? defaultModelName(graph.union.models[0]?.root ?? "");
  if (!isModelName(name)) {
    throw new DataOpError(`"${name}" is not a model name: kebab-case words, each starting with a lowercase letter`);
  }

  // ------------------------------------------------------------------
  // Which model each entity comes from: its language, its contract.
  // ------------------------------------------------------------------
  const modelIndexOf = new Map<EntityId, number>();
  graph.union.models.forEach((model, index) => {
    for (const entity of model.entities) if (!modelIndexOf.has(entity.id)) modelIndexOf.set(entity.id, index);
  });
  const models = graph.union.models;
  const writesTypeExprs = models.map(
    (model) =>
      atLeast(model.schemaVersion, CONTRACT_WITH_RECEIVER) &&
      model.entities.some((entity) => keyOf<TypeExpr>(entity, "typeExpr") !== undefined),
  );
  const langOf = (id: EntityId): string => models[modelIndexOf.get(id) ?? 0]?.lang ?? "";
  const tableOf = (id: EntityId): TypeTable => typeTableOf(langOf(id));
  const typedModel = (id: EntityId): boolean => writesTypeExprs[modelIndexOf.get(id) ?? 0] ?? false;

  const receiverKindsCache = new Map<string, readonly string[]>();
  const receiverKindsOf = (lang: string): readonly string[] => {
    const cached = receiverKindsCache.get(lang);
    if (cached !== undefined) return cached;
    const kinds = receiverKinds(lang);
    receiverKindsCache.set(lang, kinds);
    return kinds;
  };
  /** Whether this entity's `TWithReceiver` (or its absence) is a fact (the ruling of §26.4). */
  const receiverKnown = (entity: Entity): boolean => {
    const model = models[modelIndexOf.get(entity.id) ?? 0];
    if (model === undefined || !atLeast(model.schemaVersion, CONTRACT_WITH_RECEIVER)) return false;
    return receiverKindsOf(model.lang).includes(entity.kind);
  };

  // ------------------------------------------------------------------
  // Names and modules.
  // ------------------------------------------------------------------
  const qualifierOf = (entity: Entity): string | undefined => {
    const qualified = getProfile(langOf(entity.id))?.lexicon?.qualified;
    return qualified !== undefined && Object.hasOwn(qualified, entity.kind) ? qualified[entity.kind] : undefined;
  };
  const moduleSegmentsCache = new Map<EntityId, readonly string[]>();
  /** A module's name, segment by segment where its profile's qualifier is the dot `.dataop` qualifies with. */
  const moduleSegments = (id: EntityId): readonly string[] => {
    const cached = moduleSegmentsCache.get(id);
    if (cached !== undefined) return cached;
    const entity = graph.entity(id);
    const name = entity === undefined ? "" : (entityName(entity) ?? "");
    const parts = entity !== undefined && qualifierOf(entity) === "." ? name.split(".") : [name];
    const segments = parts.every((part) => part.length > 0) ? parts : [name];
    moduleSegmentsCache.set(id, segments);
    return segments;
  };

  const isModule = (entity: Entity): boolean => hasTrait(entity, "TModule");
  const isType = (entity: Entity): boolean => hasTrait(entity, "TType") && !isModule(entity);
  const isNamed = (entity: Entity): boolean => entityName(entity) !== undefined;
  const moduleOf = (id: EntityId): EntityId | undefined => folder.containingModule(id);

  /** Ancestors strictly between the entity and its module, nearest first. */
  const ancestorsBelowModule = (id: EntityId): EntityId[] => {
    const out: EntityId[] = [];
    const self = graph.entity(id);
    if (self === undefined || isModule(self)) return out;
    const seen = new Set<EntityId>([id]);
    let cursor = graph.parentOf(id);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const entity = graph.entity(cursor);
      if (entity === undefined || isModule(entity)) break;
      out.push(cursor);
      cursor = graph.parentOf(cursor);
    }
    return out;
  };
  /** True when a nameless type encloses the entity: what it holds folds or is dropped, never lowered. */
  const underAnonymousType = (id: EntityId): boolean =>
    ancestorsBelowModule(id).some((ancestor) => {
      const entity = graph.entity(ancestor);
      return entity !== undefined && isType(entity) && !isNamed(entity);
    });

  // Scope: which corpus modules are lowered. A directory holds files, not code: it lowers to nothing (PLAN §28.3).
  const corpusModules = graph
    .ids()
    .map((id) => graph.entity(id))
    .filter(
      (entity): entity is Entity => entity !== undefined && isModule(entity) && !isStubEntity(entity) && !isDirectoryModule(entity),
    );
  const scoped = new Set<EntityId>();
  if (options.scope === undefined) {
    for (const module of corpusModules) scoped.add(module.id);
  } else {
    const scope = options.scope;
    for (const module of corpusModules) if (scope.matches(module.id)) scoped.add(module.id);
    for (const id of graph.ids()) {
      if (!scope.matches(id)) continue;
      const module = moduleOf(id);
      if (module !== undefined && corpusModules.some((candidate) => candidate.id === module)) scoped.add(module);
    }
  }
  if (scoped.size === 0) {
    throw new DataOpError(
      corpusModules.length === 0 ? "the model declares no corpus module: nothing to lower" : "the scope selects no module: nothing to lower",
    );
  }
  const lowered = (id: EntityId): boolean => {
    const module = moduleOf(id);
    return module !== undefined && scoped.has(module);
  };

  // ------------------------------------------------------------------
  // What each entity becomes.
  // ------------------------------------------------------------------
  /** A named corpus type outside any nameless type: a struct wherever its module is (lowered or external). */
  const isStructEntity = (entity: Entity): boolean =>
    isType(entity) && isNamed(entity) && !isStubEntity(entity) && moduleOf(entity.id) !== undefined && !underAnonymousType(entity.id);

  const structPathCache = new Map<EntityId, string>();
  /** A type's path below its module, one segment: `Basket.Line`, or the name itself where the profile qualifies it. */
  const structPath = (id: EntityId): string => {
    const cached = structPathCache.get(id);
    if (cached !== undefined) return cached;
    const entity = graph.entity(id);
    const own = entity === undefined ? "" : (entityName(entity) ?? "");
    let path = own;
    if (entity !== undefined && qualifierOf(entity) === undefined) {
      const names = ancestorsBelowModule(id)
        .map((ancestor) => graph.entity(ancestor))
        .map((ancestor) => (ancestor === undefined ? undefined : entityName(ancestor)))
        .filter((ancestorName): ancestorName is string => ancestorName !== undefined)
        .reverse();
      path = [...names, own].join(".");
    }
    structPathCache.set(id, path);
    return path;
  };

  const entries = new Set<EntityId>(options.entries ?? []);
  const candidateEntries = new Set<EntityId>(options.candidateEntries ?? []);

  const isConstructor = (entity: Entity): boolean => {
    if (!hasTrait(entity, "TInvocable") || isNamed(entity)) return false;
    if (!tableOf(entity.id).constructorKinds.includes(entity.kind)) return false;
    const parent = graph.parentOf(entity.id);
    const parentEntity = parent === undefined ? undefined : graph.entity(parent);
    return parentEntity !== undefined && isStructEntity(parentEntity);
  };
  const isInvocable = (entity: Entity): boolean => hasTrait(entity, "TInvocable") && !isType(entity) && !isModule(entity);
  const standaloneCache = new Map<EntityId, Standalone | null>();
  /**
   * THE SHARED RULE OF M26 (docs/dataop.md §2.1): a nameless invocable stands on its own when nothing invocable
   * encloses it below its module (S1, `unenclosed`: it sits in a module, a type, a variable or a property), or
   * when a boundaries rule names it an entry (S2, `entry`). One inside a standalone one folds into it.
   * The entries only add operations: a rule never takes one away. To hoist into the analyzer (one function).
   */
  const standaloneOf = (entity: Entity): Standalone | undefined => {
    const cached = standaloneCache.get(entity.id);
    if (cached !== undefined) return cached ?? undefined;
    let found: Standalone | undefined;
    if (
      isInvocable(entity) &&
      !isNamed(entity) &&
      !isStubEntity(entity) &&
      !isConstructor(entity) &&
      moduleOf(entity.id) !== undefined &&
      !underAnonymousType(entity.id)
    ) {
      const enclosed = ancestorsBelowModule(entity.id).some((ancestor) => {
        const ancestorEntity = graph.entity(ancestor);
        return ancestorEntity !== undefined && isInvocable(ancestorEntity);
      });
      if (!enclosed) found = "unenclosed";
      else if (entries.has(entity.id) || candidateEntries.has(entity.id)) found = "entry";
    }
    standaloneCache.set(entity.id, found ?? null);
    return found;
  };

  /** Lowered as an `operation`: named, a constructor, or a standalone nameless invocable; a delegate (also a type) is a struct. */
  const isOperationEntity = (entity: Entity): boolean =>
    isInvocable(entity) &&
    !isStubEntity(entity) &&
    (isNamed(entity) || isConstructor(entity) || standaloneOf(entity) !== undefined) &&
    moduleOf(entity.id) !== undefined &&
    !underAnonymousType(entity.id);

  /** The nearest self-or-ancestor lowered as an operation, below the module. */
  const operationAbove = (id: EntityId): EntityId | undefined => {
    const self = graph.entity(id);
    if (self !== undefined && isOperationEntity(self)) return id;
    for (const ancestor of ancestorsBelowModule(id)) {
      const entity = graph.entity(ancestor);
      if (entity !== undefined && isOperationEntity(entity)) return ancestor;
    }
    return undefined;
  };

  /** The nearest ancestor that is a struct, if any, below the module. */
  const structAbove = (id: EntityId): EntityId | undefined => {
    for (const ancestor of ancestorsBelowModule(id)) {
      const entity = graph.entity(ancestor);
      if (entity !== undefined && isStructEntity(entity)) return ancestor;
    }
    return undefined;
  };

  /** A member's path below its container (struct or module): named intermediates, then its own name. */
  const memberPath = (entity: Entity, container: EntityId | undefined): string => {
    const own = entityName(entity) ?? "";
    if (qualifierOf(entity) !== undefined) return own;
    const names: string[] = [];
    for (const ancestor of ancestorsBelowModule(entity.id)) {
      if (ancestor === container) break;
      const ancestorEntity = graph.entity(ancestor);
      const ancestorName = ancestorEntity === undefined ? undefined : entityName(ancestorEntity);
      if (ancestorName !== undefined) names.push(ancestorName);
    }
    return [...names.reverse(), own].join(".");
  };

  /** Whether a structural child of a struct is a schema field (it has a receiver, or the fallback says so). */
  const isSchemaField = (entity: Entity): boolean => (receiverKnown(entity) ? hasTrait(entity, "TWithReceiver") : true);

  type StructuralRole =
    | { readonly k: "field"; readonly struct: EntityId }
    | { readonly k: "global"; readonly struct: EntityId | undefined; readonly module: EntityId; readonly name: string }
    | { readonly k: "local" }
    | { readonly k: "none"; readonly reason: string };
  const roleCache = new Map<EntityId, StructuralRole>();
  const structuralRole = (entity: Entity): StructuralRole => {
    const cached = roleCache.get(entity.id);
    if (cached !== undefined) return cached;
    let role: StructuralRole;
    const module = moduleOf(entity.id);
    const parent = graph.parentOf(entity.id);
    const parentEntity = parent === undefined ? undefined : graph.entity(parent);
    if (!hasTrait(entity, "TStructural")) role = { k: "none", reason: "not a value holder" };
    else if (module === undefined) role = { k: "none", reason: "outside every module" };
    else if (underAnonymousType(entity.id)) role = { k: "none", reason: "a member of a nameless type" };
    else if (
      ancestorsBelowModule(entity.id).some((ancestor) => {
        const ancestorEntity = graph.entity(ancestor);
        return ancestorEntity !== undefined && hasTrait(ancestorEntity, "TInvocable") && !isType(ancestorEntity);
      })
    )
      role = { k: "local" };
    else if (parent !== undefined && parentEntity !== undefined && isStructEntity(parentEntity)) {
      role = isSchemaField(entity)
        ? { k: "field", struct: parent }
        : { k: "global", struct: parent, module, name: entityName(entity) ?? "" };
    } else {
      const struct = structAbove(entity.id);
      role = { k: "global", struct, module, name: memberPath(entity, struct) };
    }
    roleCache.set(entity.id, role);
    return role;
  };

  // ------------------------------------------------------------------
  // References, and the external declarations they need.
  // ------------------------------------------------------------------
  const externalsByKey = new Map<string, { decl: ExternalDecl; module: EntityId | undefined }>();
  const needExternal = (decl: ExternalDecl, declaredIn: EntityId | undefined): void => {
    const key = `${decl.kind}|${qnameKey(decl.name)}`;
    if (!externalsByKey.has(key)) externalsByKey.set(key, { decl, module: declaredIn });
  };
  const needExternalModule = (module: EntityId): void => {
    needExternal({ kind: "external-module", name: { module: moduleSegments(module), path: [] }, entity: module }, undefined);
  };

  /** A struct reference for a type entity: a struct of the model, or an external struct (declared on demand). */
  const typeRef = (id: EntityId): Ref | undefined => {
    const entity = graph.entity(id);
    if (entity === undefined || !isType(entity) || !isNamed(entity) || underAnonymousType(id)) return undefined;
    const module = moduleOf(id);
    const name: QName = { module: module === undefined ? null : moduleSegments(module), path: [structPath(id)] };
    if (!isStubEntity(entity) && module !== undefined && scoped.has(module)) return { kind: "struct", name };
    const decl: ExternalDecl = { kind: "external-struct", name, entity: id };
    if (module !== undefined && scoped.has(module)) needExternal(decl, module);
    else {
      if (module !== undefined) needExternalModule(module);
      needExternal(decl, undefined);
    }
    return { kind: "external-struct", name };
  };
  /** What a call into something outside the model uses: its type, else its module. */
  const externalRefOf = (id: EntityId): Ref | undefined => {
    const entity = graph.entity(id);
    if (entity === undefined) return undefined;
    if (isModule(entity)) {
      needExternalModule(id);
      return { kind: "external-module", name: { module: moduleSegments(id), path: [] } };
    }
    if (isType(entity)) return typeRef(id);
    const type = folder.containingType(id);
    if (type !== undefined && type !== id) {
      const ref = typeRef(type);
      if (ref !== undefined) return ref;
    }
    const module = moduleOf(id);
    if (module === undefined) return undefined;
    needExternalModule(module);
    return { kind: "external-module", name: { module: moduleSegments(module), path: [] } };
  };

  // ------------------------------------------------------------------
  // Types (§26.4, "Types").
  // ------------------------------------------------------------------
  /** A library type's meaning in the type table, matched on its name and its parent module's name. */
  function stubMeaning(id: EntityId): Scalar | "sequence" | "optional" | undefined {
    const entity = graph.entity(id);
    if (entity === undefined || !isStubEntity(entity)) return undefined;
    const stubName = entityName(entity);
    const parent = graph.parentOf(id);
    const parentEntity = parent === undefined ? undefined : graph.entity(parent);
    const moduleName = parentEntity !== undefined && isModule(parentEntity) ? entityName(parentEntity) : undefined;
    if (stubName === undefined || moduleName === undefined) return undefined;
    return tableOf(id).stubs.find((row) => row.name === stubName && row.module === moduleName)?.as;
  }
  const isScalar = (meaning: string | undefined): meaning is Scalar =>
    meaning === "string" || meaning === "number" || meaning === "boolean";

  /** The written text of a type expression, for `opaque "…"`: heads by module and path names, never an id. */
  const renderTypeExpr = (expr: TypeExpr): string => {
    switch (expr.k) {
      case "named": {
        const entity = graph.entity(expr.type);
        let head = "?";
        if (entity !== undefined) {
          const module = moduleOf(expr.type);
          const moduleEntity = module === undefined ? undefined : graph.entity(module);
          const qualified = moduleEntity !== undefined && qualifierOf(moduleEntity) === ".";
          const path = isType(entity) ? structPath(expr.type) : (entityName(entity) ?? "?");
          head =
            qualified && module !== undefined && module !== expr.type ? `${moduleSegments(module).join(".")}.${path}` : path;
        }
        return expr.args === undefined ? head : `${head}<${expr.args.map(renderTypeExpr).join(", ")}>`;
      }
      case "primitive":
        return expr.name;
      case "array":
        return `${renderTypeExpr(expr.of)}[]`;
      case "nullable":
        return `${renderTypeExpr(expr.of)}?`;
      case "function":
        return `(${expr.params.map(renderTypeExpr).join(", ")}) -> ${expr.returns === undefined ? "void" : renderTypeExpr(expr.returns)}`;
      case "union":
        return expr.of.map(renderTypeExpr).join(" | ");
      case "variable":
        return expr.name;
      case "literal":
        // A string as a quoted string, apostrophes escaped: `'it\'s'` stays one literal.
        return expr.value.k === "string" ? `'${expr.value.v.replace(/[\\']/gu, (char) => `\\${char}`)}'` : String(expr.value.v);
      case "unevaluated":
        return expr.source;
    }
  };
  const opaque = (text: string): DataOpType => ({ k: "opaque", text: isOneLine(text) ? text : "?" });
  const nullable = (of: DataOpType): DataOpType =>
    of.k === "nullable" ? of : of.k === "function" ? opaque(`${typeKey(of)}?`) : { k: "nullable", of };

  /** A written return that says "no value" (TypeScript's `void`), by the language's table. */
  const saysNoValue = (expr: TypeExpr, lang: string): boolean =>
    expr.k === "primitive" && typeTableOf(lang).noValue.includes(expr.name);

  const lowerTypeExpr = (expr: TypeExpr, lang: string): DataOpType => {
    switch (expr.k) {
      case "primitive": {
        const scalar = typeTableOf(lang).primitives[expr.name];
        return scalar === undefined ? opaque(expr.name) : { k: "scalar", name: scalar };
      }
      case "named": {
        const meaning = stubMeaning(expr.type);
        const args = expr.args ?? [];
        if (isScalar(meaning) && args.length === 0) return { k: "scalar", name: meaning };
        const only = args.length === 1 ? args[0] : undefined;
        if (meaning === "sequence" && only !== undefined) return { k: "array", of: lowerTypeExpr(only, lang) };
        if (meaning === "optional" && only !== undefined) return nullable(lowerTypeExpr(only, lang));
        if (args.length === 0) {
          const ref = typeRef(expr.type);
          if (ref !== undefined) return { k: "ref", ref };
        }
        return opaque(renderTypeExpr(expr));
      }
      case "array":
        return { k: "array", of: lowerTypeExpr(expr.of, lang) };
      case "nullable":
        return nullable(lowerTypeExpr(expr.of, lang));
      case "function":
        return {
          k: "function",
          params: expr.params.map((param) => lowerTypeExpr(param, lang)),
          returns: expr.returns === undefined || saysNoValue(expr.returns, lang) ? undefined : lowerTypeExpr(expr.returns, lang),
        };
      default:
        return opaque(renderTypeExpr(expr));
    }
  };

  /** A typed entity's type: its expression, else its declared head, else `opaque "?"`. */
  const typeOf = (entity: Entity): DataOpType => {
    const expr = keyOf<TypeExpr>(entity, "typeExpr");
    if (expr !== undefined) return lowerTypeExpr(expr, langOf(entity.id));
    const declared = keyOf<EntityId>(entity, "declaredType");
    if (declared !== undefined) {
      const meaning = stubMeaning(declared);
      if (isScalar(meaning)) return { k: "scalar", name: meaning };
      const ref = typeRef(declared);
      if (ref !== undefined) return { k: "ref", ref };
    }
    return opaque("?");
  };

  /** A literal as JSON, when it is one; `undefined` for an enum, a type, an annotation, a non-finite number. */
  const jsonOf = (value: Literal): string | undefined => {
    switch (value.k) {
      case "string":
        return isOneLine(value.v) ? `"${value.v.replace(/[\\"]/gu, (char) => `\\${char}`)}"` : undefined;
      case "number":
        return /^-?\d/u.test(value.v) ? value.v : undefined;
      case "boolean":
        return value.v ? "true" : "false";
      case "null":
        return "null";
      case "array": {
        const items = value.items.map(jsonOf);
        return items.every((item): item is string => item !== undefined) ? `[${items.join(", ")}]` : undefined;
      }
      default:
        return undefined;
    }
  };
  const initialValueOf = (entity: Entity): InitialValue => {
    const value = keyOf<Literal>(entity, "value");
    if (value === undefined) return { k: "opaque", text: undefined };
    if (value.k === "unevaluated") return { k: "opaque", text: isOneLine(value.source) ? value.source : undefined };
    const json = jsonOf(value);
    return json === undefined ? { k: "opaque", text: undefined } : { k: "json", text: json };
  };

  // ------------------------------------------------------------------
  // Collect the declarations.
  // ------------------------------------------------------------------
  const skipped: Record<string, number> = {};
  const skip = (reason: string): void => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };

  interface StructDraft {
    readonly entity: Entity;
    readonly module: EntityId;
    readonly own: Entity[];
    readonly globals: GlobalDecl[];
    readonly operations: EntityId[];
  }
  interface ModuleDraft {
    readonly entity: Entity;
    readonly structs: EntityId[];
    readonly globals: GlobalDecl[];
    readonly operations: EntityId[];
  }
  const moduleDrafts = new Map<EntityId, ModuleDraft>();
  for (const id of scoped) {
    const entity = graph.entity(id);
    if (entity !== undefined) moduleDrafts.set(id, { entity, structs: [], globals: [], operations: [] });
  }
  const structDrafts = new Map<EntityId, StructDraft>();
  const operationIds: EntityId[] = [];
  const folded = new Map<EntityId, EntityId[]>();
  let unplaced = 0;

  const globalOf = (entity: Entity, name: string): GlobalDecl => ({
    name,
    type: typeOf(entity),
    value: initialValueOf(entity),
    entity: entity.id,
    anchor: anchorOf(entity),
  });

  // Pass 1: structs (their drafts must exist before members are placed).
  for (const id of graph.ids()) {
    const entity = graph.entity(id);
    if (entity === undefined || isStubEntity(entity) || !lowered(id) || isModule(entity)) continue;
    if (isType(entity)) {
      if (!isNamed(entity)) continue; // its invocables fold, below
      if (underAnonymousType(id)) {
        skip("a type inside a nameless type");
        continue;
      }
      const module = moduleOf(id) as EntityId;
      structDrafts.set(id, { entity, module, own: [], globals: [], operations: [] });
      moduleDrafts.get(module)?.structs.push(id);
      if (hasTrait(entity, "TInvocable")) skip("an invocable type, lowered as a struct only");
    }
  }
  // Pass 2: members.
  for (const id of graph.ids()) {
    const entity = graph.entity(id);
    if (entity === undefined || isStubEntity(entity) || !lowered(id) || isModule(entity) || isType(entity)) continue;
    if (hasTrait(entity, "TInvocable")) {
      if (isOperationEntity(entity)) {
        operationIds.push(id);
        continue;
      }
      const target = operationAbove(graph.parentOf(id) ?? id);
      if (target === undefined || target === id) {
        unplaced += 1;
        continue;
      }
      const list = folded.get(target);
      if (list === undefined) folded.set(target, [id]);
      else list.push(id);
      continue;
    }
    if (!hasTrait(entity, "TStructural")) continue;
    const role = structuralRole(entity);
    if (role.k === "field") structDrafts.get(role.struct)?.own.push(entity);
    else if (role.k === "global") {
      const decl = globalOf(entity, role.name);
      if (role.struct !== undefined) structDrafts.get(role.struct)?.globals.push(decl);
      else moduleDrafts.get(role.module)?.globals.push(decl);
    } else if (role.k === "none") skip(role.reason);
  }

  // ------------------------------------------------------------------
  // Schemas: own fields, then the corpus supertypes' (inheritance, embedding).
  // ------------------------------------------------------------------
  const ownFieldsOf = (struct: EntityId): readonly Entity[] => {
    const draft = structDrafts.get(struct);
    if (draft !== undefined) return draft.own;
    // A supertype outside the scope: its fields are facts all the same.
    return graph
      .childrenOf(struct)
      .map((child) => graph.entity(child))
      .filter((child): child is Entity => child !== undefined && hasTrait(child, "TStructural") && structuralRole(child).k === "field");
  };
  const supertypesOf = (struct: EntityId): { corpus: EntityId[]; external: EntityId[] } => {
    const corpus: EntityId[] = [];
    const external: EntityId[] = [];
    const seen = new Set<EntityId>([struct]);
    let frontier = [struct];
    while (frontier.length > 0) {
      const next: EntityId[] = [];
      for (const id of frontier) {
        const targets = graph
          .outgoing(id)
          .filter((edge) => edge.edge === "inheritance" || edge.edge === "embedding")
          .map((edge) => edge.to)
          .filter((to) => !seen.has(to))
          .sort((a, b) => compareText(structPath(a), structPath(b)) || compareText(moduleKey(a), moduleKey(b)));
        for (const to of targets) {
          if (seen.has(to)) continue;
          seen.add(to);
          const entity = graph.entity(to);
          if (entity === undefined) continue;
          if (isStructEntity(entity)) {
            corpus.push(to);
            next.push(to);
          } else if (isType(entity)) external.push(to);
        }
      }
      frontier = next;
    }
    return { corpus, external };
  };
  function moduleKey(id: EntityId): string {
    const module = moduleOf(id);
    return module === undefined ? "" : moduleSegments(module).join(".");
  }

  interface Schema {
    readonly fields: FieldDecl[];
    /** Field name → field entity, own and flattened: what `_.name` may name. */
    readonly byEntity: Set<EntityId>;
    readonly flattened: QName[];
    readonly external: QName[];
    shadowed: number;
  }
  const schemaCache = new Map<EntityId, Schema>();
  const qnameOfStruct = (id: EntityId): QName => {
    const module = moduleOf(id);
    return { module: module === undefined ? null : moduleSegments(module), path: [structPath(id)] };
  };
  const fieldDecl = (entity: Entity, inheritedFrom: QName | undefined): FieldDecl => ({
    name: entityName(entity) ?? "",
    type: typeOf(entity),
    entity: entity.id,
    anchor: anchorOf(entity),
    inheritedFrom,
  });
  const schemaOf = (struct: EntityId): Schema => {
    const cached = schemaCache.get(struct);
    if (cached !== undefined) return cached;
    const schema: Schema = { fields: [], byEntity: new Set(), flattened: [], external: [], shadowed: 0 };
    const names = new Set<string>();
    const add = (entity: Entity, from: QName | undefined): void => {
      const fieldName = entityName(entity) ?? "";
      if (names.has(fieldName)) {
        schema.shadowed += 1;
        return;
      }
      names.add(fieldName);
      schema.fields.push(fieldDecl(entity, from));
      schema.byEntity.add(entity.id);
    };
    const own = [...ownFieldsOf(struct)].sort((a, b) => compareText(entityName(a) ?? "", entityName(b) ?? ""));
    for (const entity of own) add(entity, undefined);
    const supertypes = supertypesOf(struct);
    for (const supertype of supertypes.corpus) {
      const from = qnameOfStruct(supertype);
      schema.flattened.push(from);
      const inherited = [...ownFieldsOf(supertype)].sort((a, b) => compareText(entityName(a) ?? "", entityName(b) ?? ""));
      for (const entity of inherited) add(entity, from);
    }
    for (const external of supertypes.external) {
      const ref = typeRef(external);
      if (ref !== undefined) schema.external.push(ref.name);
    }
    schemaCache.set(struct, schema);
    return schema;
  };

  // ------------------------------------------------------------------
  // Operations: placement, signature, attachment.
  // ------------------------------------------------------------------
  interface OperationDraft {
    readonly entity: Entity;
    readonly name: string;
    readonly module: EntityId;
    readonly container: EntityId | undefined;
    readonly params: Param[];
    readonly returns: DataOpType | undefined;
    readonly on: "module" | QName | undefined;
    /** The struct whose instance `_` is: the attachment, when it is a struct of the model. */
    readonly receiver: EntityId | undefined;
    readonly constructor: boolean;
    readonly standalone: Standalone | undefined;
    readonly paramTypes: string;
  }
  const operationDrafts = new Map<EntityId, OperationDraft>();
  const attachmentOf = (entity: Entity): EntityId | undefined => {
    if (receiverKnown(entity) && !hasTrait(entity, "TWithReceiver")) return undefined;
    const attachedTo = keyOf<EntityId>(entity, "attachedTo");
    if (attachedTo !== undefined) return attachedTo;
    const parent = graph.parentOf(entity.id);
    const parentEntity = parent === undefined ? undefined : graph.entity(parent);
    return parent !== undefined && parentEntity !== undefined && isStructEntity(parentEntity) ? parent : undefined;
  };
  const paramsOf = (entity: Entity): Param[] =>
    (keyOf<readonly EntityId[]>(entity, "parameters") ?? []).map((paramId, index) => {
      const param = graph.entity(paramId);
      return {
        name: (param === undefined ? undefined : entityName(param)) ?? `#${index + 1}`,
        type: param === undefined ? opaque("?") : typeOf(param),
        entity: paramId,
      };
    });
  /**
   * Where a standalone nameless invocable runs: on the instance when it is written in the initializer of a
   * schema field (the receiver rules decide, fallback included), on no instance in a global's; written
   * directly in a type, as any member of it (`attachmentOf`).
   */
  const standaloneAttachment = (entity: Entity): EntityId | undefined => {
    if (keyOf<EntityId>(entity, "attachedTo") !== undefined || receiverKnown(entity)) return attachmentOf(entity);
    for (const ancestor of ancestorsBelowModule(entity.id)) {
      const holder = graph.entity(ancestor);
      if (holder === undefined || isStructEntity(holder)) break;
      if (!hasTrait(holder, "TStructural")) continue;
      const role = structuralRole(holder);
      return role.k === "field" ? role.struct : undefined;
    }
    return attachmentOf(entity);
  };
  /**
   * A standalone nameless invocable's name (docs/dataop.md §2.1): the named declarations it is written in below
   * its struct or module, then `#` and the line it starts on (`createAdminApp#1908`; `#23` directly in a module
   * or a type). Several starting on one line of one container take a rank (`#8.1`, `#8.2`) in an order read
   * from the model — last line, kind, parameters, edges by their targets' names — never from an id.
   */
  function nameStandalones(ids: readonly EntityId[]): Map<EntityId, string> {
    const bases = new Map<EntityId, string>();
    const groups = new Map<string, EntityId[]>();
    for (const id of ids) {
      const container = structAbove(id);
      const path: string[] = [];
      for (const ancestor of ancestorsBelowModule(id)) {
        if (ancestor === container) break;
        const ancestorEntity = graph.entity(ancestor);
        const ancestorName = ancestorEntity === undefined ? undefined : entityName(ancestorEntity);
        if (ancestorName !== undefined) path.push(ancestorName);
      }
      const line = anchorOf(graph.entity(id) as Entity)?.span[0];
      const base = `${path.reverse().join(".")}#${line ?? "?"}`;
      bases.set(id, base);
      const group = `${container ?? `module:${moduleOf(id) ?? ""}`}\u0000${base}`;
      const list = groups.get(group);
      if (list === undefined) groups.set(group, [id]);
      else list.push(id);
    }
    const targetText = (to: EntityId): string => {
      const target = graph.entity(to);
      if (target === undefined) return "?";
      const owner = folder.containingType(to);
      return `${moduleKey(to)}|${owner !== undefined && owner !== to ? structPath(owner) : ""}|${entityName(target) ?? target.kind}`;
    };
    const rankKey = (id: EntityId): string => {
      const entity = graph.entity(id) as Entity;
      const edges = graph
        .outgoing(id)
        .map((edge) => `${edge.edge}>${targetText(edge.to)}>${(edge as { member?: string }).member ?? ""}>${edge.anchor?.span.join("-") ?? ""}`)
        .sort(compareText);
      return [entity.kind, paramsOf(entity).map((param) => param.name).join(","), ...edges].join("\u0001");
    };
    const names = new Map<EntityId, string>();
    for (const group of groups.values()) {
      if (group.length === 1) {
        const only = group[0] as EntityId;
        names.set(only, bases.get(only) as string);
        continue;
      }
      group
        .map((id) => ({ id, last: anchorOf(graph.entity(id) as Entity)?.span[1] ?? 0, key: rankKey(id) }))
        .sort((a, b) => a.last - b.last || compareText(a.key, b.key))
        .forEach(({ id }, index) => names.set(id, `${bases.get(id) as string}.${index + 1}`));
    }
    return names;
  }
  const standaloneNames = nameStandalones(operationIds.filter((id) => standaloneOf(graph.entity(id) as Entity) !== undefined));

  for (const id of operationIds) {
    const entity = graph.entity(id) as Entity;
    const module = moduleOf(id) as EntityId;
    const container = structAbove(id);
    const constructor = isConstructor(entity);
    const standalone = standaloneOf(entity);
    const params = paramsOf(entity);
    let returns: DataOpType | undefined;
    if (constructor) returns = { k: "ref", ref: { kind: "struct", name: qnameOfStruct(container as EntityId) } };
    else {
      const expr = keyOf<TypeExpr>(entity, "typeExpr");
      const declared = keyOf<EntityId>(entity, "declaredType");
      if (expr === undefined && declared === undefined && typedModel(id) && tableOf(id).returnAlwaysWritten) returns = undefined;
      else if (expr !== undefined && saysNoValue(expr, langOf(id))) returns = undefined;
      else returns = typeOf(entity);
    }
    const attached = constructor ? undefined : standalone !== undefined ? standaloneAttachment(entity) : attachmentOf(entity);
    const attachedEntity = attached === undefined ? undefined : graph.entity(attached);
    const attachedStruct = attachedEntity !== undefined && isStructEntity(attachedEntity) && lowered(attached as EntityId) ? attached : undefined;
    if (attached !== undefined && attachedStruct === undefined) skip("an attachment to a struct outside the model");
    if (!constructor && attached === undefined && receiverKnown(entity) && hasTrait(entity, "TWithReceiver")) {
      skip("a receiver that is no struct of the model (written on module)");
    }
    let on: "module" | QName | undefined;
    if (container !== undefined) {
      if (attachedStruct === undefined) on = "module";
      else if (attachedStruct !== container) on = qnameOfStruct(attachedStruct);
    } else if (attachedStruct !== undefined) on = qnameOfStruct(attachedStruct);
    operationDrafts.set(id, {
      entity,
      name: constructor ? "new" : (standaloneNames.get(id) ?? memberPath(entity, container)),
      module,
      container,
      params,
      returns,
      on,
      receiver: attachedStruct,
      constructor,
      standalone,
      paramTypes: params.map((param) => typeKey(param.type)).join(","),
    });
    if (container !== undefined) structDrafts.get(container)?.operations.push(id);
    else moduleDrafts.get(module)?.operations.push(id);
  }
  // Overloads: operations of one container sharing a name.
  const byContainerName = new Map<string, EntityId[]>();
  for (const [id, draft] of operationDrafts) {
    const key = `${draft.container ?? `module:${draft.module}`}\u0000${draft.name}`;
    const list = byContainerName.get(key);
    if (list === undefined) byContainerName.set(key, [id]);
    else list.push(id);
  }
  const overloaded = new Set<EntityId>();
  let ambiguousOverloads = 0;
  for (const ids of byContainerName.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) overloaded.add(id);
    const seen = new Set<string>();
    for (const id of ids) {
      const types = operationDrafts.get(id)?.paramTypes ?? "";
      if (seen.has(types)) ambiguousOverloads += 1;
      seen.add(types);
    }
  }
  const operationRef = (id: EntityId): QName => {
    const draft = operationDrafts.get(id) as OperationDraft;
    return {
      module: moduleSegments(draft.module),
      path: draft.container === undefined ? [draft.name] : [structPath(draft.container), draft.name],
    };
  };
  const globalRef = (entity: Entity): QName | undefined => {
    const role = structuralRole(entity);
    if (role.k !== "global") return undefined;
    return {
      module: moduleSegments(role.module),
      path: role.struct === undefined ? [role.name] : [structPath(role.struct), role.name],
    };
  };

  // ------------------------------------------------------------------
  // Clauses: one pass over the edges, every one of the three kinds accounted for.
  // ------------------------------------------------------------------
  interface Clauses {
    errors: Map<string, ErrorItem>;
    dependsOn: Map<string, DependencyItem>;
    uses: Map<string, UseItem>;
    reads: Map<string, AccessItem>;
    writes: Map<string, AccessItem>;
    blindSpots: Map<string, Finding>;
  }
  const clauses = new Map<EntityId, Clauses>();
  const clausesOf = (id: EntityId): Clauses => {
    let found = clauses.get(id);
    if (found === undefined) {
      found = { errors: new Map(), dependsOn: new Map(), uses: new Map(), reads: new Map(), writes: new Map(), blindSpots: new Map() };
      clauses.set(id, found);
    }
    return found;
  };
  const ledger: LedgerEntry[] = [];
  const CLAUSE_KINDS = new Set(["invocation", "access", "throws"]);

  const addCandidateAware = <T extends { readonly candidate: boolean }>(map: Map<string, T>, key: string, item: T): void => {
    const existing = map.get(key);
    if (existing === undefined || (existing.candidate && !item.candidate)) map.set(key, item);
  };
  const blindSpot = (operation: EntityId, text: string): void => {
    clausesOf(operation).blindSpots.set(text, { code: "blind-spot", text });
  };
  const describeTarget = (id: EntityId): string => {
    const entity = graph.entity(id);
    if (entity === undefined) return "an unknown target";
    const own = entityName(entity) ?? "a nameless entity";
    const type = folder.containingType(id);
    return type !== undefined && type !== id ? `${structPath(type)}.${own}` : own;
  };

  /** One invocation target → a clause item, or why none. */
  const invocationItem = (
    operation: EntityId,
    target: EntityId,
    candidate: boolean,
  ): { clause: EdgeClause } | { reason: NotDeclaredReason } => {
    const entity = graph.entity(target);
    if (entity === undefined) return { reason: "target unknown" };
    const inside = !isStubEntity(entity) && lowered(target);
    if (inside) {
      if (isOperationEntity(entity)) {
        const ref = operationRef(target);
        const draft = operationDrafts.get(target) as OperationDraft;
        const disambiguator = overloaded.has(target) ? draft.params.map((param) => param.type) : undefined;
        const item: DependencyItem = { ref, disambiguator, candidate, target };
        addCandidateAware(clausesOf(operation).dependsOn, `${qnameKey(ref)}(${disambiguator?.map(typeKey).join(",") ?? ""})`, item);
        return { clause: "depends on" };
      }
      if (hasTrait(entity, "TInvocable") && !isType(entity)) return { reason: "target is a nameless invocable" };
      return { reason: "target is not an operation" };
    }
    const ref = externalRefOf(target);
    if (ref === undefined) return { reason: "target unknown" };
    addCandidateAware(clausesOf(operation).uses, refKey(ref), { ref, candidate });
    return { clause: "uses" };
  };

  /** One access → its read and write items, or why none; an undeclared write is a blind spot. */
  const accessItems = (
    operation: EntityId,
    edge: Extract<Edge, { edge: "access" }>,
  ): LedgerEntry["outcome"] => {
    const draft = operationDrafts.get(operation) as OperationDraft;
    const declared: EdgeClause[] = [];
    let reason: NotDeclaredReason | undefined;
    const target = graph.entity(edge.to);
    const fail = (why: NotDeclaredReason): void => {
      reason ??= why;
      if (edge.isWrite && why !== "the instance a constructor builds" && why !== "target is a local or a parameter") {
        blindSpot(operation, `writes ${describeTarget(edge.to)}: ${why}`);
      }
    };
    const put = (item: AccessItem, key: string): void => {
      const own = clausesOf(operation);
      if (edge.isRead && item.k !== "param") {
        own.reads.set(key, item);
        declared.push("reads");
      }
      if (edge.isWrite) {
        own.writes.set(key, item);
        declared.push("writes");
      }
    };
    if (target === undefined) fail("target unknown");
    else if (edge.provenance === "dynamic-candidate") fail("candidate access");
    else if (isStubEntity(target) || isType(target) || isModule(target)) fail(isStubEntity(target) ? "target is external" : "target is not a value holder");
    else {
      const role = structuralRole(target);
      if (role.k === "local") fail("target is a local or a parameter");
      else if (role.k === "none") fail("target is not a value holder");
      else if (!lowered(edge.to)) fail("target outside the scope");
      else if (role.k === "global") {
        const ref = globalRef(target) as QName;
        put({ k: "global", ref, target: edge.to }, `g|${qnameKey(ref)}`);
      } else {
        const receiverSchema = draft.receiver === undefined ? undefined : schemaOf(draft.receiver);
        const inReceiver = receiverSchema !== undefined && receiverSchema.byEntity.has(edge.to);
        const receiver = edge.receiver ?? (inReceiver ? "self" : "other");
        const fieldName = entityName(target) ?? "";
        // A constructor has no `_`: what it reaches of the instance it builds is not declared (§26.4).
        const ownInstance =
          draft.constructor &&
          draft.container !== undefined &&
          (edge.receiver === "self" || (edge.receiver === undefined && schemaOf(draft.container).byEntity.has(edge.to)));
        if (ownInstance) fail("the instance a constructor builds");
        else if (receiver === "self") {
          if (inReceiver) put({ k: "self", field: fieldName, target: edge.to }, `s|${fieldName}`);
          else fail("self access outside the receiver's schema");
        } else {
          // Through another instance: a read is not declared; a write goes through the one parameter typed by its owner.
          if (edge.isRead && !edge.isWrite) reason = "read through another instance";
          if (edge.isWrite) {
            const holders = draft.params.filter((param) => {
              const struct = param.type.k === "ref" && param.type.ref.kind === "struct" ? structOfQName(param.type.ref.name) : undefined;
              return struct !== undefined && schemaOf(struct).byEntity.has(edge.to);
            });
            if (holders.length === 1) {
              const param = (holders[0] as Param).name;
              clausesOf(operation).writes.set(`p|${param}|${fieldName}`, { k: "param", param, field: fieldName, target: edge.to });
              declared.push("writes");
              if (edge.isRead) reason = "read through another instance";
            } else {
              blindSpot(
                operation,
                `writes ${describeTarget(edge.to)} through another instance: ${holders.length === 0 ? "no parameter" : `${holders.length} parameters`} typed by its owner`,
              );
              reason ??= "write not attributable";
            }
          }
        }
      }
    }
    if (declared.length > 0) return { declared };
    return { notDeclared: reason ?? "target is not a value holder", clause: edge.isWrite ? "writes" : "reads" };
  };
  // A struct of the model by its QName: the reverse of `qnameOfStruct`, over the drafts only.
  const structByKey = new Map<string, EntityId>();
  for (const id of structDrafts.keys()) structByKey.set(qnameKey(qnameOfStruct(id)), id);
  function structOfQName(name: QName): EntityId | undefined {
    return structByKey.get(qnameKey(name));
  }

  graph.edges.forEach((edge) => {
    if (!CLAUSE_KINDS.has(edge.edge)) return;
    const source = graph.entity(edge.from);
    if (source === undefined || isStubEntity(source)) return;
    const module = moduleOf(edge.from);
    if (module === undefined) {
      ledger.push({ edge, operation: undefined, outcome: { notDeclared: "source outside every module", clause: undefined } });
      return;
    }
    if (!scoped.has(module)) return;
    const operation = operationAbove(edge.from);
    if (operation === undefined) {
      ledger.push({ edge, operation: undefined, outcome: { notDeclared: "no enclosing operation", clause: undefined } });
      return;
    }
    if (edge.edge === "throws") {
      const ref = typeRef(edge.to);
      if (ref === undefined) {
        ledger.push({ edge, operation, outcome: { notDeclared: "target is not a type", clause: "errors" } });
        return;
      }
      const errorName = ref.name.path[ref.name.path.length - 1] ?? "";
      clausesOf(operation).errors.set(refKey(ref), { name: errorName, payload: ref });
      ledger.push({ edge, operation, outcome: { declared: ["errors"] } });
      return;
    }
    if (edge.edge === "invocation") {
      const candidate = edge.provenance === "dynamic-candidate";
      const targets: { id: EntityId; candidate: boolean }[] = [{ id: edge.to, candidate }];
      for (const extra of edge.candidates ?? []) if (extra !== edge.to) targets.push({ id: extra, candidate: true });
      const outcomes = targets.map((target) => invocationItem(operation, target.id, target.candidate));
      const declared = outcomes.filter((outcome): outcome is { clause: EdgeClause } => "clause" in outcome).map((outcome) => outcome.clause);
      if (declared.length > 0) ledger.push({ edge, operation, outcome: { declared: [...new Set(declared)] } });
      else {
        const first = outcomes[0] as { reason: NotDeclaredReason };
        ledger.push({ edge, operation, outcome: { notDeclared: first.reason, clause: undefined } });
      }
      return;
    }
    ledger.push({ edge, operation, outcome: accessItems(operation, edge as Extract<Edge, { edge: "access" }>) });
  });

  // ------------------------------------------------------------------
  // Assemble, in canonical order (names, never ids).
  // ------------------------------------------------------------------
  const sortedValues = <T>(map: Map<string, T>): T[] => [...map.entries()].sort(([a], [b]) => compareText(a, b)).map(([, v]) => v);

  const operationDecl = (id: EntityId): OperationDecl => {
    const draft = operationDrafts.get(id) as OperationDraft;
    const own = clauses.get(id);
    const findings: Finding[] = [];
    const cyclomatic = keyOf<Record<string, number>>(draft.entity, "metrics")?.["cyclomatic"];
    if (cyclomatic !== undefined && cyclomatic > 1) findings.push({ code: "branching", text: `cyclomatic ${cyclomatic}` });
    if (own !== undefined) findings.push(...sortedValues(own.blindSpots));
    const foldedHere = folded.get(id) ?? [];
    return {
      name: draft.name,
      params: draft.params,
      returns: draft.returns,
      on: draft.on,
      entry: entries.has(id) ? "firm" : candidateEntries.has(id) ? "candidate" : undefined,
      constructor: draft.constructor,
      standalone: draft.standalone,
      entity: id,
      sources: [id, ...foldedHere],
      anchor: anchorOf(draft.entity),
      errors: own === undefined ? [] : sortedValues(own.errors),
      dependsOn: own === undefined ? [] : sortedValues(own.dependsOn),
      uses: own === undefined ? [] : sortedValues(own.uses),
      reads: own === undefined ? [] : sortedValues(own.reads),
      writes: own === undefined ? [] : sortedValues(own.writes),
      findings,
      overloaded: overloaded.has(id),
    };
  };
  const compareOperations = (a: OperationDecl, b: OperationDecl): number =>
    compareText(a.name, b.name) ||
    compareText(a.params.map((param) => typeKey(param.type)).join(","), b.params.map((param) => typeKey(param.type)).join(",")) ||
    compareAnchors(a.anchor, b.anchor);
  const compareGlobals = (a: GlobalDecl, b: GlobalDecl): number => compareText(a.name, b.name) || compareAnchors(a.anchor, b.anchor);

  const structDecl = (id: EntityId): StructDecl => {
    const draft = structDrafts.get(id) as StructDraft;
    const schema = schemaOf(id);
    return {
      name: structPath(id),
      entity: id,
      anchor: anchorOf(draft.entity),
      fields: schema.fields,
      flattened: schema.flattened,
      externalSupertypes: [...schema.external].sort((a, b) => compareText(qnameKey(a), qnameKey(b))),
      globals: [...draft.globals].sort(compareGlobals),
      operations: draft.operations.map(operationDecl).sort(compareOperations),
    };
  };

  // Structs and operations first: they declare the externals the module lists.
  const modulesBuilt = [...moduleDrafts.values()].map((draft) => {
    const structs = draft.structs.map(structDecl).sort((a, b) => compareText(a.name, b.name) || compareAnchors(a.anchor, b.anchor));
    const operations = draft.operations.map(operationDecl).sort(compareOperations);
    return { draft, structs, operations };
  });
  const externalsIn = (module: EntityId | undefined): ExternalDecl[] =>
    [...externalsByKey.values()]
      .filter((entry) => entry.module === module)
      .map((entry) => entry.decl)
      .sort(
        (a, b) =>
          compareText(a.kind, b.kind) ||
          compareText([...(a.name.module ?? []), ...a.name.path].join("."), [...(b.name.module ?? []), ...b.name.path].join(".")) ||
          compareText(qnameKey(a.name), qnameKey(b.name)),
      );
  const modules: ModuleDecl[] = modulesBuilt
    .map(({ draft, structs, operations }) => ({
      segments: moduleSegments(draft.entity.id),
      entity: draft.entity.id,
      anchor: anchorOf(draft.entity),
      externals: externalsIn(draft.entity.id),
      structs,
      globals: [...draft.globals].sort(compareGlobals),
      operations,
    }))
    .sort((a, b) => compareText(a.segments.join("."), b.segments.join(".")) || compareAnchors(a.anchor, b.anchor));

  const languages: LanguageNote[] = [];
  const noteKeys = new Set<string>();
  models.forEach((model, index) => {
    const receiverKinds = receiverKindsOf(model.lang);
    const contractOk = atLeast(model.schemaVersion, CONTRACT_WITH_RECEIVER);
    const note: LanguageNote = {
      lang: model.lang,
      schemaVersion: model.schemaVersion,
      receiverKinds: contractOk ? receiverKinds : [],
      fallback: receiverKinds.length === 0 ? "licence" : contractOk ? undefined : "contract",
      emptyTypeTable: isEmptyTable(typeTableOf(model.lang)),
      writesTypeExprs: writesTypeExprs[index] ?? false,
    };
    const key = JSON.stringify(note);
    if (noteKeys.has(key)) return;
    noteKeys.add(key);
    languages.push(note);
  });
  languages.sort((a, b) => compareText(a.lang, b.lang) || compareText(a.schemaVersion, b.schemaVersion));

  // Every entry handed in and not marked, by why: the summary accounts for each one.
  for (const id of new Set([...entries, ...candidateEntries])) {
    if (operationDrafts.has(id)) continue;
    const entity = graph.entity(id);
    if (entity === undefined) skip("an entry the model does not declare");
    else if (!isInvocable(entity) || isStubEntity(entity)) skip("an entry that is no invocable");
    else if (moduleOf(id) === undefined) skip("an entry outside every module");
    else if (!lowered(id)) skip("an entry outside the scope");
    else skip("an entry inside a nameless type");
  }

  const shadowedFields = [...structDrafts.keys()].reduce((total, id) => total + schemaOf(id).shadowed, 0);
  const model: Omit<DataOpModel, "summary"> = {
    name,
    languages,
    externals: externalsIn(undefined),
    modules,
    ledger,
  };
  return {
    ...model,
    summary: summarize(model, {
      foldedInvocables: [...folded.values()].reduce((total, list) => total + list.length, 0),
      unplacedInvocables: unplaced,
      skipped,
      shadowedFields,
      ambiguousOverloads,
    }),
  };
}

/** The kinds a language's profile licenses `TWithReceiver` on, sorted; none without a profile. */
export function receiverKinds(lang: string): readonly string[] {
  const profile = getProfile(lang);
  if (profile === undefined) return [];
  return Object.entries(profile.kinds)
    .filter(([, spec]) => spec.required.includes("TWithReceiver") || spec.optional.includes("TWithReceiver"))
    .map(([kind]) => kind)
    .sort(compareText);
}

function compareAnchors(a: SourceAnchor | undefined, b: SourceAnchor | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
  return compareText(a.file, b.file) || a.span[0] - b.span[0] || a.span[1] - b.span[1];
}
