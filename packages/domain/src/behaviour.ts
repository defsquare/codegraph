import type { Entity, EntityId, SourceAnchor, TypeExpr } from "@codegraph/core";
import {
  applyBoundaries,
  entityName,
  folderFor,
  hasTrait,
  pageEntries,
  reach,
  type Boundaries,
  type CodeGraph,
  type PageMatch,
  type StimulusKind,
} from "@codegraph/analyzer";
import type {
  DataOpModel,
  LedgerEntry,
  ModuleDecl as DataOpModule,
  OperationDecl as DataOpOperation,
  StructDecl,
} from "@codegraph/dataop";
import { compareText, firstAnchor } from "./keys.js";
import { namesNothing, spellingOf } from "./names.js";
import {
  KINDS_WITH_INVARIANTS,
  KINDS_WITH_STATES,
  type Basis,
  type DomainSummary,
  type DomainType,
  type ElementDecl,
  type ElementKind,
  type EmitDecl,
  type Evidence,
  type FieldDecl,
  type HandledRef,
  type Finding,
  type InvariantDecl,
  type NameRef,
  type NotLoweredReason,
  type OperationDecl,
  type OperationForm,
  type OwnerRule,
  type PageEntry,
  type PageOutcome,
  type ParamDecl,
  type PreconditionDecl,
  type StateMachineDecl,
  type TransitionDecl,
} from "./model.js";
import type { ModuleReading, OperationReading, Readings, RuleReading, TypeReading } from "./readings.js";

/**
 * THE BEHAVIOUR (PLAN.md §31.7, M31f): operations and their owners, `safe`, preconditions and what they
 * raise, events, commands and queries (from the answers, and from the entry points a boundaries value
 * classifies), invariants and state machines, and the findings that join an answer to the facts.
 *
 * It reads the Data & Operation model for the facts of each operation (its parameters, its writes through
 * the ledger, its calls, its folded nameless invocables) and the graph for throw sites, enclosure and
 * reach. It never parses an id: an id is a key into the readings and a handle into the graph.
 */

/** What the structural pass hands the behaviour pass: names, kinds and types, already decided. */
export interface BehaviourContext {
  readonly graph: CodeGraph;
  readonly readings: Readings;
  readonly dataop: DataOpModel;
  readonly boundaries: Boundaries | undefined;
  count(reason: NotLoweredReason, by?: number): void;
  /** The element a struct is lowered as, with its structure. */
  element(struct: EntityId): ElementDecl | undefined;
  /** Every element name the structure already holds: an implied element may not take one. */
  readonly names: ReadonlyMap<string, ElementDecl>;
  /**
   * A typed entity's type in `.domain`'s words; `optional` when the written type may be absent; `awaited` the `async`
   * wrappers of the type table it was printed without (`Promise`), which {@link noteAwaited} counts where it is printed.
   */
  typeOf(entity: Entity): { readonly type: DomainType; readonly optional: boolean; readonly awaited: readonly string[] };
  /** A return that an `async` wrapper holds what says no value of (`Promise<void>`): no return, as `void`. */
  returnsNothing(entity: Entity): boolean;
  noteAwaited(names: readonly string[]): void;
  /** A typed entity's written type as text, for `opaque "…"`. */
  render(entity: Entity): string;
}

export interface BehaviourResult {
  /** By owner: a struct's entity, or a module's for the service it forms (rule 4). */
  readonly operations: ReadonlyMap<EntityId, readonly OperationDecl[]>;
  readonly invariants: ReadonlyMap<EntityId, readonly InvariantDecl[]>;
  readonly stateMachines: ReadonlyMap<EntityId, readonly StateMachineDecl[]>;
  /** Elements no type declares, by module: rule-4 services, implied commands, queries and error events. */
  readonly implied: ReadonlyMap<EntityId, readonly ElementDecl[]>;
  /** Findings on elements of the structure (`unraised-event`), by struct. */
  readonly elementFindings: ReadonlyMap<EntityId, readonly Finding[]>;
  /** Findings on modules (`unowned-operation`), by module. */
  readonly moduleFindings: ReadonlyMap<EntityId, readonly Finding[]>;
  readonly owners: Readonly<Record<`rule ${OwnerRule}`, number>>;
  readonly impliedCounts: DomainSummary["implied"];
  /** By entity id. */
  readonly pages: readonly PageEntry[];
}

const SERVICE_KINDS: Readonly<Record<string, ElementKind>> = {
  domainService: "domain service",
  applicationService: "application service",
  infrastructureService: "infrastructure service",
  repository: "repository",
};
const FORMS: Readonly<Partial<Record<ElementKind, OperationForm>>> = {
  entity: "operation",
  aggregate: "operation",
  "domain service": "operation",
  "application service": "operation",
  value: "value",
  "read-only entity": "safe",
  "infrastructure service": "signature",
  repository: "signature",
  "read-only repository": "signature",
  "api interface": "signature",
  "spi interface": "signature",
};
const ENTITY_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "read-only entity"]);
/** The kinds an operation written in no type may belong to by rules 2 and 3. */
const RULE_2_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["entity", "aggregate", "value"]);
const SERVICE_ELEMENT_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["domain service", "application service", "infrastructure service"]);
const EVENT_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["event", "error event"]);
const ANY_EVENT: ReadonlySet<ElementKind> = new Set<ElementKind>(["event", "error event", "external event", "temporal event"]);
const COMMAND_STIMULI: ReadonlySet<StimulusKind> = new Set<StimulusKind>(["inbound command", "inbound request", "inbound query"]);
/** Writes that are no state of the domain: a local's, and the instance a constructor builds. */
const NOT_A_WRITE = new Set(["target is a local or a parameter", "the instance a constructor builds"]);

function anchorOf(entity: Entity | undefined): SourceAnchor | undefined {
  const anchor = entity === undefined ? undefined : (entity as Record<string, unknown>)["anchor"];
  return typeof anchor === "object" && anchor !== null ? (anchor as SourceAnchor) : undefined;
}
const keyOf = <T>(entity: Entity, key: string): T | undefined => (entity as Record<string, unknown>)[key] as T | undefined;
const ev = (anchor: SourceAnchor | undefined, basis: Basis): Evidence => ({ anchor, basis });
const lineAt = (file: string, line: number): SourceAnchor => ({ file, span: [line, line] });
/** The type a written type names, a nullable unwrapped: what rules 2 and 3 compare. */
function namedType(expr: TypeExpr | undefined): EntityId | undefined {
  if (expr === undefined) return undefined;
  if (expr.k === "nullable") return namedType(expr.of);
  return expr.k === "named" && expr.args === undefined ? expr.type : undefined;
}

interface OpInfo {
  readonly op: DataOpOperation;
  readonly module: DataOpModule;
  readonly struct: StructDecl | undefined;
}

export function lowerBehaviour(ctx: BehaviourContext): BehaviourResult {
  const { graph, readings, dataop } = ctx;
  const folder = folderFor(graph);
  const kindOf = (id: EntityId): ElementKind | undefined => ctx.element(id)?.kind;
  const nameRef = (id: EntityId): NameRef | undefined => {
    const element = ctx.element(id);
    return element === undefined ? undefined : { name: element.name, entity: id };
  };
  const operationReading = (id: EntityId): OperationReading | undefined => {
    const reading = readings.get(id);
    return reading?.level === "operation" ? reading : undefined;
  };

  // ------------------------------------------------------------------
  // The operations of the Data & Operation model, and the functions written inside another (§31.6).
  // ------------------------------------------------------------------
  const ops = new Map<EntityId, OpInfo>();
  for (const module of dataop.modules) {
    for (const op of module.operations) ops.set(op.entity, { op, module, struct: undefined });
    for (const struct of module.structs) for (const op of struct.operations) ops.set(op.entity, { op, module, struct });
  }
  /** The nearest operation enclosing an operation, when one does: what it does counts for that unit. */
  const enclosingCache = new Map<EntityId, EntityId | null>();
  const enclosing = (id: EntityId): EntityId | undefined => {
    const cached = enclosingCache.get(id);
    if (cached !== undefined) return cached ?? undefined;
    let found: EntityId | undefined;
    let invocableAbove = false;
    // An entry a boundaries rule names stands alone, as explain's unit does (IN-15): never folded into its encloser.
    if (ops.get(id)?.op.standalone === "entry") {
      enclosingCache.set(id, null);
      return undefined;
    }
    const seen = new Set<EntityId>([id]);
    for (let cursor = graph.parentOf(id); cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
      seen.add(cursor);
      const entity = graph.entity(cursor);
      if (entity === undefined || hasTrait(entity, "TModule")) break;
      if (hasTrait(entity, "TInvocable") && !hasTrait(entity, "TType")) invocableAbove = true;
      if (invocableAbove && ops.has(cursor)) {
        found = cursor;
        break;
      }
    }
    enclosingCache.set(id, found ?? null);
    return found;
  };
  /** The unit an operation's facts count for: itself, or the operation that encloses it, transitively. */
  const headOf = (id: EntityId): EntityId => {
    let cursor = id;
    for (let up = enclosing(cursor); up !== undefined; up = enclosing(cursor)) cursor = up;
    return cursor;
  };
  const groups = new Map<EntityId, EntityId[]>();
  for (const id of ops.keys()) {
    const head = headOf(id);
    groups.set(head, [...(groups.get(head) ?? []), ...(head === id ? [] : [id])]);
  }
  const groupOf = (head: EntityId): EntityId[] => [head, ...(groups.get(head) ?? [])];

  // Facts per unit: writes (from the ledger), throw sites, calls into the corpus, calls out of it.
  const ledgerByOp = new Map<EntityId, LedgerEntry[]>();
  const writesByFrom = new Map<EntityId, LedgerEntry[]>();
  const isWrite = (entry: LedgerEntry): boolean =>
    entry.edge.edge === "access" &&
    (entry.edge as { isWrite?: boolean }).isWrite === true &&
    !("notDeclared" in entry.outcome && NOT_A_WRITE.has(entry.outcome.notDeclared));
  for (const entry of dataop.ledger) {
    if (entry.operation !== undefined) ledgerByOp.set(entry.operation, [...(ledgerByOp.get(entry.operation) ?? []), entry]);
    if (isWrite(entry)) writesByFrom.set(entry.edge.from, [...(writesByFrom.get(entry.edge.from) ?? []), entry]);
  }
  const writesOf = (head: EntityId): EntityId[] => [
    ...new Set(groupOf(head).flatMap((id) => (ledgerByOp.get(id) ?? []).filter(isWrite).map((entry) => entry.edge.to))),
  ];
  const throwSites = (head: EntityId): { to: EntityId; anchor: SourceAnchor | undefined }[] =>
    groupOf(head)
      .flatMap((id) => ops.get(id)?.op.sources ?? [id])
      .flatMap((source) => graph.outgoingOfKind(source, "throws").map((edge) => ({ to: edge.to, anchor: edge.anchor })));
  const callees = (head: EntityId): EntityId[] => [
    ...new Set(groupOf(head).flatMap((id) => (ops.get(id)?.op.dependsOn ?? []).filter((item) => !item.candidate).map((item) => headOf(item.target)))),
  ];
  const callsOut = (head: EntityId): boolean => groupOf(head).some((id) => (ops.get(id)?.op.uses.length ?? 0) > 0);
  /** What the unit and what it reaches in the corpus write, and whether any of it calls out of the corpus. */
  const closureCache = new Map<EntityId, { writes: boolean; out: boolean }>();
  const closureOf = (head: EntityId): { writes: boolean; out: boolean } => {
    const cached = closureCache.get(head);
    if (cached !== undefined) return cached;
    const seen = new Set<EntityId>([head]);
    const queue = [head];
    let writes = false;
    let out = false;
    while (queue.length > 0) {
      const next = queue.shift() as EntityId;
      if (writesOf(next).length > 0) writes = true;
      if (callsOut(next)) out = true;
      for (const callee of callees(next)) {
        if (seen.has(callee) || !ops.has(callee)) continue;
        seen.add(callee);
        queue.push(callee);
      }
    }
    const result = { writes, out };
    closureCache.set(head, result);
    return result;
  };

  const labelOf = (id: EntityId): string => {
    const info = ops.get(id);
    if (info === undefined) return entityName(graph.entity(id) as Entity) ?? "?";
    return info.struct === undefined ? `${info.op.name} (${info.module.segments.join(".")})` : `${info.struct.name}.${info.op.name}`;
  };
  const paramsOf = (op: DataOpOperation): ParamDecl[] =>
    op.params.map((item) => {
      const entity = graph.entity(item.entity);
      if (entity === undefined) return { name: item.name, type: { k: "opaque", text: "?" } };
      const typed = ctx.typeOf(entity);
      return { name: item.name, type: typed.optional ? { k: "opaque", text: ctx.render(entity) } : typed.type };
    });
  /** The `async` wrappers an entity's printed type dropped: counted once it is printed. */
  const awaitedOf = (id: EntityId): readonly string[] => {
    const entity = graph.entity(id);
    return entity === undefined ? [] : ctx.typeOf(entity).awaited;
  };
  const noteParams = (op: DataOpOperation): void => {
    for (const item of op.params) ctx.noteAwaited(awaitedOf(item.entity));
  };
  const returnsOf = (op: DataOpOperation): DomainType | undefined => {
    if (op.constructor || op.returns === undefined) return undefined;
    const entity = graph.entity(op.entity);
    if (entity === undefined) return { k: "opaque", text: "?" };
    if (keyOf<TypeExpr>(entity, "typeExpr") === undefined && keyOf<EntityId>(entity, "declaredType") === undefined) return { k: "opaque", text: "?" };
    if (ctx.returnsNothing(entity)) return undefined;
    const typed = ctx.typeOf(entity);
    return typed.optional ? { k: "opaque", text: ctx.render(entity) } : typed.type;
  };

  // ------------------------------------------------------------------
  // Implied elements: one table of names, so none takes another's.
  // ------------------------------------------------------------------
  interface ImpliedDraft {
    kind: ElementKind;
    readonly name: string;
    readonly module: EntityId;
    readonly entities: EntityId[];
    readonly anchor: SourceAnchor | undefined;
    readonly description: string | undefined;
    readonly fields: FieldDecl[] | undefined;
    readonly findings: Finding[];
    /** `claimed` when an answer gave the name; `derived` when it is the code's (an entry's operation, M31j). */
    readonly basis: Basis;
  }
  const implied = new Map<string, ImpliedDraft>();
  const impliedCounts = { commands: 0, queries: 0, errorEvents: 0, services: 0, afterOperation: { commands: 0, queries: 0, qualified: 0 }, heldByPage: 0 };
  /** An implied element by name: reused when it exists of the same kind; undefined when another holds the name. */
  const imply = (draft: ImpliedDraft): NameRef | undefined => {
    // Keyed by spelling, as the elements are: two names that print alike are one name here.
    const taken = ctx.names.get(spellingOf(draft.name));
    if (taken !== undefined) {
      if (taken.kind === draft.kind) return { name: taken.name, entity: taken.entities[0] as EntityId };
      ctx.count("implied element: its name is taken");
      return undefined;
    }
    const existing = implied.get(spellingOf(draft.name));
    if (existing !== undefined) {
      if (existing.kind !== draft.kind) {
        ctx.count("implied element: its name is taken");
        return undefined;
      }
      for (const id of draft.entities) if (!existing.entities.includes(id)) existing.entities.push(id);
      return { name: existing.name, entity: existing.entities[0] as EntityId };
    }
    implied.set(spellingOf(draft.name), draft);
    if (draft.kind === "command") impliedCounts.commands += 1;
    else if (draft.kind === "query") impliedCounts.queries += 1;
    else if (draft.kind === "error event") impliedCounts.errorEvents += 1;
    else impliedCounts.services += 1;
    return { name: draft.name, entity: draft.entities[0] as EntityId };
  };

  // ------------------------------------------------------------------
  // Commands and queries from the entry points a boundaries value classifies.
  // ------------------------------------------------------------------
  const entryCommands = new Map<EntityId, HandledRef>();
  const impliedByEntry = new Set<EntityId>();
  /** An entry whose reading names no command or query: its element takes the operation's own code name (M31j). */
  interface CodeNamed {
    readonly entry: EntityId;
    readonly info: OpInfo;
    readonly kind: ElementKind;
    readonly stimulus: StimulusKind;
    /** The names it may take, the operation's own first, then qualified as DM-3 qualifies: by its type, by its module. */
    readonly names: readonly string[];
    /** Set on a page entry (DM-27). */
    readonly page: PageMatch | undefined;
  }
  const codeNamed: CodeNamed[] = [];
  const entryFields = (info: OpInfo, entry: EntityId): FieldDecl[] =>
    paramsOf(info.op).map((item, index) => ({
      name: item.name,
      type: item.type,
      optional: false,
      entities: [info.op.params[index]?.entity ?? entry],
      evidence: ev(info.op.anchor, "declared"),
      findings: [],
    }));
  const entryFindings = (kind: ElementKind, entry: EntityId, stimulus: StimulusKind, named: string, page: PageMatch | undefined): Finding[] => [
    ...(kind === "command" ? [{ code: "no-identity", text: "command with no identity: the entry point's parameters hold none" } as const] : []),
    {
      code: kind === "command" ? "implied-command" : "implied-query",
      text:
        `implied by the entry point ${labelOf(entry)} (${stimulus})` +
        (page === undefined ? "" : `, a page handler (${page.evidence}) that holds the write itself`) +
        `: no type declares this ${kind}${named}`,
    },
  ];
  // Page entries (BD-14, DM-27): what answers a person with a page is the interface's, not a query of the domain;
  // it stands for a command only where the write is written beside it, the model holding no other place for it.
  const pages = new Map<EntityId, PageEntry>();
  const notePage = (entry: EntityId, stimulus: StimulusKind, page: PageMatch, outcome: PageOutcome): void => {
    pages.set(entry, { entity: entry, label: labelOf(entry), anchor: ops.get(entry)?.op.anchor ?? (graph.entity(entry) as { anchor?: SourceAnchor } | undefined)?.anchor, stimulus, rule: page.rule, evidence: page.evidence, outcome });
    if (outcome === "command") impliedCounts.heldByPage += 1;
  };
  /** The nearest type above an entity, else the nearest module: where its own code is written. */
  const homeOf = (id: EntityId): EntityId | undefined => {
    const seen = new Set<EntityId>();
    let module: EntityId | undefined;
    for (let cursor = graph.parentOf(id); cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
      seen.add(cursor);
      const traits = graph.entity(cursor)?.traits ?? [];
      if (traits.includes("TType")) return cursor;
      if (module === undefined && traits.includes("TModule")) module = cursor;
    }
    return module;
  };
  const within = (id: EntityId, home: EntityId): boolean => {
    const seen = new Set<EntityId>();
    for (let cursor: EntityId | undefined = id; cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
      if (cursor === home) return true;
      seen.add(cursor);
    }
    return false;
  };
  if (ctx.boundaries !== undefined) {
    const concepts = new Map<EntityId, string>();
    for (const [id, reading] of readings) if (reading.level === "type") concepts.set(id, reading.concept);
    const result = applyBoundaries(graph, ctx.boundaries, { concepts });
    const pageOf = pageEntries(graph, ctx.boundaries);
    const writing = (ids: readonly EntityId[]): boolean =>
      ids.some((id) => (writesByFrom.get(id) ?? []).length > 0) || result.outbound.some((out) => out.effect === "write" && ids.includes(out.from));
    const seen = new Set<EntityId>();
    for (const row of result.entries) {
      if (row.stimulus === null || !COMMAND_STIMULI.has(row.stimulus) || seen.has(row.entry)) continue;
      seen.add(row.entry);
      const page = pageOf(row.entry);
      const info = ops.get(row.entry);
      if (info === undefined) {
        ctx.count("entry point: no operation of the model");
        // A type an annotation made an entry is no handler: only what can be called is listed.
        const entity = graph.entity(row.entry);
        if (page !== undefined && entity !== undefined && hasTrait(entity, "TInvocable")) notePage(row.entry, row.stimulus, page, "no operation");
        continue;
      }
      const reading = operationReading(row.entry);
      if (reading === undefined) {
        ctx.count("entry point: no reading of its own");
        if (page !== undefined) notePage(row.entry, row.stimulus, page, "no reading");
        continue;
      }
      if (reading.handles?.command !== null && reading.handles?.command !== undefined && kindOf(reading.handles.command) === "command") {
        if (page !== undefined) notePage(row.entry, row.stimulus, page, "declared command");
        continue;
      }
      let kind: ElementKind = row.stimulus === "inbound command" ? "command" : "query";
      let reached: EntityId[] | undefined;
      if (row.stimulus === "inbound request") {
        reached = reach(graph, [row.entry], { via: "facts" }).rows.map((item) => item.id);
        kind = writing(reached) ? "command" : "query";
      }
      if (page !== undefined) {
        if (kind === "query") {
          ctx.count("entry point: answers with a page and writes nothing, no query implied");
          notePage(row.entry, row.stimulus, page, "no query");
          continue;
        }
        reached ??= reach(graph, [row.entry], { via: "facts" }).rows.map((item) => item.id);
        const home = homeOf(row.entry);
        const own = reached.filter((id) => id === row.entry || (home !== undefined && within(id, home)));
        if (!writing(own)) {
          ctx.count("entry point: answers with a page, no write in its own type or module");
          notePage(row.entry, row.stimulus, page, "no write of its own");
          continue;
        }
      }
      const name = reading.handles?.name.trim() ?? "";
      if (namesNothing(name)) {
        const own = info.op.name;
        const module = info.module.segments.join(".");
        const names = info.struct === undefined ? [own, `${module}.${own}`] : [own, `${info.struct.name}.${own}`, `${module}.${info.struct.name}.${own}`];
        codeNamed.push({ entry: row.entry, info, kind, stimulus: row.stimulus, names, page });
        continue;
      }
      const findings = entryFindings(kind, row.entry, row.stimulus, "", page);
      const ref = imply({ kind, name, module: info.module.entity, entities: [row.entry], anchor: info.op.anchor, description: undefined, fields: entryFields(info, row.entry), findings, basis: "claimed" });
      if (page !== undefined) notePage(row.entry, row.stimulus, page, ref === undefined ? "name taken" : "command");
      if (ref === undefined) continue;
      if (implied.get(spellingOf(ref.name))?.entities[0] === row.entry) noteParams(info.op);
      impliedByEntry.add(row.entry);
      if (kind === "command") entryCommands.set(row.entry, { ...ref, basis: "claimed" });
    }
  }
  // The code names, after every name a reading gave: each takes the first of its names no other element holds and no
  // other code name shares. Decided on the whole set at once, so the outcome reads no order; one never merges into
  // another element, whose name is no claim about it. A name that qualification does not free is counted as a name taken.
  let level = codeNamed.map(() => 0);
  const nameAt = (index: number): string => (codeNamed[index] as CodeNamed).names[level[index] as number] as string;
  const clashing = (): boolean[] => {
    const spelled = codeNamed.map((_, index) => spellingOf(nameAt(index)));
    const shared = new Map<string, number>();
    for (const name of spelled) shared.set(name, (shared.get(name) ?? 0) + 1);
    return spelled.map((name) => ctx.names.has(name) || implied.has(name) || (shared.get(name) ?? 0) > 1);
  };
  for (;;) {
    const clash = clashing();
    const next = level.map((at, index) => (clash[index] === true && at < (codeNamed[index] as CodeNamed).names.length - 1 ? at + 1 : at));
    if (next.every((at, index) => at === level[index])) break;
    level = next;
  }
  const unresolved = clashing();
  codeNamed.forEach((item, index) => {
    if (unresolved[index] === true) {
      ctx.count("implied element: its name is taken");
      if (item.page !== undefined) notePage(item.entry, item.stimulus, item.page, "name taken");
      return;
    }
    const name = nameAt(index);
    const findings = entryFindings(item.kind, item.entry, item.stimulus, ", and its reading names none: the name is the operation's own", item.page);
    if (item.page !== undefined) notePage(item.entry, item.stimulus, item.page, "command");
    implied.set(spellingOf(name), {
      kind: item.kind,
      name,
      module: item.info.module.entity,
      entities: [item.entry],
      anchor: item.info.op.anchor,
      description: undefined,
      fields: entryFields(item.info, item.entry),
      findings,
      basis: "derived",
    });
    noteParams(item.info.op);
    if (item.kind === "command") {
      impliedCounts.commands += 1;
      impliedCounts.afterOperation.commands += 1;
      entryCommands.set(item.entry, { name, entity: item.entry, basis: "derived" });
    } else {
      impliedCounts.queries += 1;
      impliedCounts.afterOperation.queries += 1;
    }
    if (level[index] !== 0) impliedCounts.afterOperation.qualified += 1;
    impliedByEntry.add(item.entry);
  });

  // ------------------------------------------------------------------
  // Owners (§31.7, the five rules in order) and the operations.
  // ------------------------------------------------------------------
  const owners: Record<`rule ${OwnerRule}`, number> = { "rule 1": 0, "rule 2": 0, "rule 3": 0, "rule 4": 0 };
  const serviceOf = new Map<EntityId, NameRef | null>();
  const moduleFindings = new Map<EntityId, Finding[]>();
  const operations = new Map<EntityId, OperationDecl[]>();
  const opDecls = new Map<EntityId, OperationDecl>();
  const ownerKindOf = new Map<EntityId, ElementKind>();

  const ruleTwo = (head: EntityId): EntityId | undefined => {
    const found = new Set<EntityId>();
    for (const id of groupOf(head)) {
      const op = ops.get(id)?.op;
      for (const write of op?.writes ?? []) {
        if (write.k !== "param") continue;
        const param = op?.params.find((item) => item.name === write.param);
        const entity = param === undefined ? undefined : graph.entity(param.entity);
        const type = entity === undefined ? undefined : namedType(keyOf<TypeExpr>(entity, "typeExpr")) ?? keyOf<EntityId>(entity, "declaredType");
        const kind = type === undefined ? undefined : kindOf(type);
        if (type !== undefined && kind !== undefined && RULE_2_KINDS.has(kind)) found.add(type);
      }
    }
    return found.size === 1 ? [...found][0] : undefined;
  };
  const ruleThree = (info: OpInfo): EntityId | undefined => {
    const first = info.op.params[0];
    const firstEntity = first === undefined ? undefined : graph.entity(first.entity);
    const opEntity = graph.entity(info.op.entity);
    if (firstEntity === undefined || opEntity === undefined) return undefined;
    const taken = namedType(keyOf<TypeExpr>(firstEntity, "typeExpr"));
    const returned = namedType(keyOf<TypeExpr>(opEntity, "typeExpr"));
    const kind = taken === undefined ? undefined : kindOf(taken);
    return taken !== undefined && taken === returned && kind !== undefined && RULE_2_KINDS.has(kind) ? taken : undefined;
  };
  const ruleFour = (module: DataOpModule): NameRef | null => {
    const cached = serviceOf.get(module.entity);
    if (cached !== undefined) return cached;
    const found = readings.get(module.entity);
    const reading = found?.level === "module" ? (found as ModuleReading) : undefined;
    const kind = reading?.serviceKind === null || reading?.serviceKind === undefined ? undefined : SERVICE_KINDS[reading.serviceKind];
    let ref: NameRef | null = null;
    if (kind !== undefined) {
      ref =
        imply({
          kind,
          name: module.segments.join("."),
          module: module.entity,
          entities: [module.entity],
          anchor: module.anchor,
          description: reading?.description.trim() === "" ? undefined : reading?.description,
          fields: undefined,
          findings: [],
          basis: "claimed",
        }) ?? null;
    }
    serviceOf.set(module.entity, ref);
    return ref;
  };

  const heads = [...ops.keys()].filter((id) => headOf(id) === id);
  for (const id of ops.keys()) if (headOf(id) !== id) ctx.count("operation: a local function, counted for the operation that encloses it");

  for (const head of heads) {
    const info = ops.get(head) as OpInfo;
    const reading = operationReading(head);
    if (reading === undefined) {
      ctx.count("operation: no reading");
      continue;
    }
    if (reading.origin === "template") {
      ctx.count("operation: templated accessor");
      continue;
    }
    // The owner, by the first rule that decides.
    let owner: { id: EntityId; kind: ElementKind; rule: OwnerRule; module: EntityId } | undefined;
    if (info.struct !== undefined) {
      const kind = kindOf(info.struct.entity);
      if (kind === undefined) {
        ctx.count("operation: written in a type not lowered");
        continue;
      }
      owner = { id: info.struct.entity, kind, rule: 1, module: info.module.entity };
    } else {
      const byWrite = ruleTwo(head);
      const byShape = byWrite === undefined ? ruleThree(info) : undefined;
      const chosen = byWrite ?? byShape;
      if (chosen !== undefined) {
        const element = ctx.element(chosen) as ElementDecl;
        owner = { id: chosen, kind: element.kind, rule: byWrite !== undefined ? 2 : 3, module: moduleOfStruct(chosen) };
      } else {
        const found = readings.get(info.module.entity);
        const moduleReading = found?.level === "module" ? (found as ModuleReading) : undefined;
        if (moduleReading?.serviceKind === "notDomain") {
          ctx.count("operation: in a module answered notDomain");
          continue;
        }
        const service = ruleFour(info.module);
        if (service === null) {
          ctx.count("operation: no owner");
          const list = moduleFindings.get(info.module.entity) ?? [];
          list.push({
            code: "unowned-operation",
            text: `${labelOf(head)} has no owner: it is written in no type, writes the fields of no entity or value through a parameter, does not take and return one, and its module forms no service`,
          });
          moduleFindings.set(info.module.entity, list);
          continue;
        }
        owner = { id: service.entity, kind: implied.get(service.name)?.kind ?? "domain service", rule: 4, module: info.module.entity };
      }
    }
    const form = FORMS[owner.kind];
    if (form === undefined) {
      ctx.count("operation: its owner holds no operations");
      continue;
    }
    owners[`rule ${owner.rule}`] += 1;
    ownerKindOf.set(head, owner.kind);

    const findings: Finding[] = [];
    const anchor = info.op.anchor;
    const file = anchor?.file ?? anchorOf(graph.entity(head))?.file;
    // `safe`, against the writes the code model holds.
    const closure = closureOf(head);
    if (reading.safe && closure.writes) {
      const own = writesOf(head).length > 0;
      findings.push({ code: "safe-disagrees", text: own ? "answered safe, but it writes" : "answered safe, but an operation it reaches in the corpus writes" });
    } else if (!reading.safe && !info.op.constructor && !closure.writes && !closure.out) {
      findings.push({ code: "safe-disagrees", text: "answered unsafe, but it writes nothing and no call leaves the corpus" });
    }
    // A service that writes an entity's fields.
    if (SERVICE_ELEMENT_KINDS.has(owner.kind)) {
      const written = writesOf(head)
        .map((target) => ({ target, type: folder.containingType(target) }))
        .filter((item) => item.type !== undefined && ENTITY_KINDS.has(kindOf(item.type) ?? "enum"));
      for (const type of [...new Set(written.map((item) => item.type as EntityId))].sort((a, b) => compareText(nameRef(a)?.name ?? "", nameRef(b)?.name ?? ""))) {
        const fieldNames = written.filter((item) => item.type === type).map((item) => entityName(graph.entity(item.target) as Entity) ?? "?");
        findings.push({ code: "misplaced-behaviour", text: `a service operation writes the fields of the ${kindOf(type)} ${nameRef(type)?.name} (${[...new Set(fieldNames)].sort().join(", ")})` });
      }
    }

    const throws = throwSites(head);
    const errorEventAt = (line: number): { ref: NameRef | undefined; anchor: SourceAnchor | undefined; thrown: EntityId | undefined } => {
      const site = throws.find((item) => item.anchor?.span[0] === line);
      if (site !== undefined) return { ref: kindOf(site.to) === "error event" ? nameRef(site.to) : undefined, anchor: site.anchor, thrown: site.to };
      // The guard rule on that line, and the throw site of the type its raise effect names, at or after it.
      const rule = (reading.rules ?? []).find((item) => item.kind === "guard" && item.at.line === line);
      const raised = rule?.effects.find((effect) => effect.kind === "raise")?.target;
      const later = raised === undefined ? undefined : throws.filter((item) => (item.anchor?.span[0] ?? 0) >= line && entityName(graph.entity(item.to) as Entity) === raised).sort((a, b) => (a.anchor?.span[0] ?? 0) - (b.anchor?.span[0] ?? 0))[0];
      if (later !== undefined) return { ref: kindOf(later.to) === "error event" ? nameRef(later.to) : undefined, anchor: later.anchor, thrown: later.to };
      return { ref: undefined, anchor: rule === undefined ? undefined : lineAt(rule.at.file, rule.at.line), thrown: undefined };
    };

    const preconditions: PreconditionDecl[] = reading.preconditions.map((item) => {
      if (item.at === null) {
        return {
          name: item.name,
          predicate: item.predicate,
          reason: item.violationReason,
          raising: undefined,
          entities: [head],
          evidence: ev(anchor, "claimed"),
          findings: [{ code: "unanchored-precondition", text: "the answer gave this precondition no line of the operation" }],
        };
      }
      const joined = errorEventAt(item.at);
      if (joined.thrown !== undefined && joined.ref === undefined) ctx.count("precondition: the throw site raises no error event");
      return {
        name: item.name,
        predicate: item.predicate,
        reason: item.violationReason,
        raising: joined.ref,
        entities: [head, ...(joined.thrown === undefined ? [] : [joined.thrown])],
        evidence: ev(joined.anchor ?? (file === undefined ? anchor : lineAt(file, item.at)), "claimed"),
        findings: [],
      };
    });

    const emits: EmitDecl[] = [];
    for (const item of reading.emits) {
      const site = item.at === null ? undefined : throws.find((candidate) => candidate.anchor?.span[0] === item.at);
      const at = site?.anchor ?? (item.at === null || file === undefined ? anchor : lineAt(file, item.at));
      const condition = conditionOf(reading.rules ?? [], item.name);
      let target: NameRef | undefined;
      if (item.event !== null && ANY_EVENT.has(kindOf(item.event) ?? "enum")) target = nameRef(item.event);
      else if (item.event === null && namesNothing(item.name)) ctx.count("emits: no event, and a name that says nothing");
      else if (item.kind === "error") {
        target = imply({
          kind: "error event",
          name: item.name,
          module: owner.module,
          entities: [head, ...(site === undefined ? [] : [site.to])],
          anchor: at,
          description: undefined,
          fields: [],
          // One finding per element: the operation that implies it first says what evidences it.
          findings: [{ code: "implied-event", text: impliedEventText(labelOf(head), site?.anchor, item.at === null ? undefined : at) }],
          basis: "claimed",
        });
      } else ctx.count("emits: an event no type declares");
      if (target === undefined) continue;
      emits.push({ target, condition, entities: [head, ...(item.event === null ? [] : [item.event])], evidence: ev(at, "claimed"), findings: [] });
    }

    let handles: HandledRef | undefined;
    const command = reading.handles?.command ?? null;
    if (command !== null && kindOf(command) === "command") handles = { ...(nameRef(command) as NameRef), basis: "claimed" };
    else if (entryCommands.has(head)) handles = entryCommands.get(head);
    else if (reading.handles !== null && !namesNothing(reading.handles.name) && !impliedByEntry.has(head)) {
      ctx.count("handles: a command no type declares, and no entry point implies");
    }

    const basis: Basis = owner.rule === 1 ? "declared" : owner.rule === 4 ? "claimed" : "derived";
    const decl: OperationDecl = {
      name: info.op.name,
      label: reading.name,
      description: reading.description.trim() === "" ? undefined : reading.description,
      form,
      ownerRule: owner.rule,
      handles,
      params: paramsOf(info.op),
      // A constructor gives an instance of the type it is written in.
      returns: info.op.constructor && owner.rule === 1 ? { k: "ref", ref: { name: (ctx.element(owner.id) as ElementDecl).name, entity: owner.id } } : returnsOf(info.op),
      safety: { safe: reading.safe, idempotent: reading.idempotent === true, entities: [head], evidence: ev(anchor, "claimed"), findings: [] },
      preconditions,
      emits,
      entities: groupOf(head),
      evidence: ev(anchor, basis),
      findings,
    };
    opDecls.set(head, decl);
    noteParams(info.op);
    if (!info.op.constructor && info.op.returns !== undefined) ctx.noteAwaited(awaitedOf(info.op.entity));
    operations.set(owner.id, [...(operations.get(owner.id) ?? []), decl]);
  }
  for (const list of operations.values()) {
    list.sort((a, b) => compareText(a.name, b.name) || compareText(a.label, b.label) || (a.evidence.anchor?.span[0] ?? 0) - (b.evidence.anchor?.span[0] ?? 0));
  }

  function moduleOfStruct(struct: EntityId): EntityId {
    for (const module of dataop.modules) if (module.structs.some((item) => item.entity === struct)) return module.entity;
    return struct;
  }

  // ------------------------------------------------------------------
  // Invariants and state machines, from the type's reading.
  // ------------------------------------------------------------------
  const invariants = new Map<EntityId, InvariantDecl[]>();
  const stateMachines = new Map<EntityId, StateMachineDecl[]>();
  for (const module of dataop.modules) {
    for (const struct of module.structs) {
      const element = ctx.element(struct.entity);
      const found = readings.get(struct.entity);
      const reading = found?.level === "type" ? (found as TypeReading) : undefined;
      if (element === undefined || reading === undefined) continue;
      if (reading.invariants.length > 0 && !KINDS_WITH_INVARIANTS.has(element.kind)) ctx.count("invariant: on a kind with no invariants block", reading.invariants.length);
      else {
        const list = reading.invariants.map((item): InvariantDecl => {
          const enforcing = item.enforcedBy.filter((id) => ops.has(id));
          if (enforcing.length < item.enforcedBy.length) ctx.count("invariant: enforcedBy names no operation the model holds", item.enforcedBy.length - enforcing.length);
          const guards = enforcing.flatMap((id) => (operationReading(id)?.rules ?? []).filter((rule) => rule.kind === "guard").map((rule) => lineAt(rule.at.file, rule.at.line)));
          const over = new Set(struct.fields.filter((field) => item.over.includes(field.name)).map((field) => field.entity));
          const enforcingHeads = new Set(enforcing.map(headOf));
          const findings: Finding[] = [];
          for (const head of heads.filter((id) => !enforcingHeads.has(id)).sort((a, b) => compareText(labelOf(a), labelOf(b)))) {
            const hit = writesOf(head).filter((target) => over.has(target));
            if (hit.length === 0) continue;
            const names = [...new Set(hit.map((target) => entityName(graph.entity(target) as Entity) ?? "?"))].sort().join(", ");
            findings.push({ code: "unguarded-write", text: `${labelOf(head)} writes ${names} and is not among the operations that enforce it` });
          }
          return {
            name: item.name,
            predicate: item.predicate,
            enforcement: item.enforcement,
            entities: [struct.entity, ...enforcing],
            evidence: ev(firstAnchor(guards) ?? struct.anchor, "claimed"),
            findings,
          };
        });
        if (list.length > 0) invariants.set(struct.entity, list);
      }
      const machine = reading.stateMachine;
      if (machine === null) continue;
      if (!KINDS_WITH_STATES.has(element.kind)) {
        ctx.count("state machine: on a kind with no states block");
        continue;
      }
      const field = struct.fields.find((item) => item.name === machine.field);
      if (field === undefined) {
        ctx.count("state machine: its field is not a field of the type");
        continue;
      }
      const fieldEntity = graph.entity(field.entity);
      const enumType = fieldEntity === undefined ? undefined : namedType(keyOf<TypeExpr>(fieldEntity, "typeExpr")) ?? keyOf<EntityId>(fieldEntity, "declaredType");
      const enumElement = enumType === undefined ? undefined : ctx.element(enumType);
      const findings: Finding[] = [];
      if (enumElement?.kind === "enum") {
        const constants = new Set(enumElement.values.map((value) => value.name));
        const unknown = machine.states.filter((state) => !constants.has(state));
        if (unknown.length > 0) findings.push({ code: "unknown-state", text: `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} no constant of ${enumElement.name}` });
      }
      const transitions: TransitionDecl[] = [];
      for (const transition of machine.transitions) {
        const decl = opDecls.get(headOf(transition.operation));
        if (decl === undefined || !ops.has(transition.operation)) {
          ctx.count("transition: its operation is not lowered");
          continue;
        }
        const rules = (operationReading(transition.operation)?.rules ?? []).filter((rule) =>
          [...rule.effects, ...rule.otherwise].some((effect) => effect.kind === "write" && (effect.target === machine.field || effect.target.endsWith(`.${machine.field}`))),
        );
        const evidence = rules[0] === undefined ? decl.evidence.anchor : lineAt(rules[0].at.file, rules[0].at.line);
        transitions.push({
          from: transition.from,
          to: transition.to,
          operation: { name: decl.name, label: decl.handles !== undefined && decl.form === "operation" ? decl.label : undefined },
          entities: [struct.entity, transition.operation],
          evidence: ev(evidence, "claimed"),
          findings: rules.length === 0 ? [{ code: "unevidenced-transition", text: `no rule of ${labelOf(transition.operation)} writes ${machine.field}` }] : [],
        });
      }
      stateMachines.set(struct.entity, [
        {
          name: machine.field,
          field: machine.field,
          states: machine.states.map((state) => ({ name: state, entities: [struct.entity, field.entity], evidence: ev(field.anchor, "claimed"), findings: [] })),
          transitions,
          entities: [struct.entity, field.entity],
          evidence: ev(field.anchor, "claimed"),
          findings,
        },
      ]);
    }
  }

  // ------------------------------------------------------------------
  // Events no operation raises.
  // ------------------------------------------------------------------
  const raised = new Set<EntityId>();
  for (const decl of opDecls.values()) {
    for (const item of decl.emits) raised.add(item.target.entity);
    for (const item of decl.preconditions) if (item.raising !== undefined) raised.add(item.raising.entity);
  }
  const elementFindings = new Map<EntityId, Finding[]>();
  for (const module of dataop.modules) {
    for (const struct of module.structs) {
      const element = ctx.element(struct.entity);
      if (element !== undefined && EVENT_KINDS.has(element.kind) && !raised.has(struct.entity)) {
        elementFindings.set(struct.entity, [{ code: "unraised-event", text: "no operation the readings explain emits or raises it" }]);
      }
    }
  }

  // ------------------------------------------------------------------
  // The implied elements, as elements.
  // ------------------------------------------------------------------
  const impliedByModule = new Map<EntityId, ElementDecl[]>();
  for (const draft of implied.values()) {
    const element: ElementDecl = {
      kind: draft.kind,
      name: draft.name,
      description: draft.description,
      identity: undefined,
      fields: draft.fields,
      references: undefined,
      contains: [],
      repositoryFor: undefined,
      about: undefined,
      sourcedFrom: undefined,
      values: [],
      operations: draft.kind === "command" || draft.kind === "query" || draft.kind === "error event" ? [] : (operations.get(draft.entities[0] as EntityId) ?? []),
      invariants: [],
      stateMachines: [],
      entities: draft.entities,
      evidence: ev(draft.anchor, draft.basis),
      findings: draft.findings,
    };
    impliedByModule.set(draft.module, [...(impliedByModule.get(draft.module) ?? []), element]);
  }
  const pageList = [...pages.values()].sort((a, b) => compareText(a.entity, b.entity));
  return { operations, invariants, stateMachines, implied: impliedByModule, elementFindings, moduleFindings, owners, impliedCounts, pages: pageList };
}

/**
 * `implied-event`: what evidences an event no type declares. The throw site on the answer's line when the model holds
 * one; else the line the answer gave, where the model holds no throw (a refusal need not be a throw: a returned error,
 * an early return); else nothing, since the answer gave no line or the check nulled it.
 */
function impliedEventText(operation: string, site: SourceAnchor | undefined, line: SourceAnchor | undefined): string {
  const head = `implied by the answer of ${operation}: no type declares this event`;
  if (site !== undefined) return `${head}; the throw site at ${site.file}:${site.span[0]} evidences it`;
  if (line !== undefined) return `${head}, and the model holds no throw site on the line the answer gave (${line.file}:${line.span[0]})`;
  return `${head}, and no line of the code evidences it (the answer gave none, or the check nulled it)`;
}

/** The `when` of the rule that emits an event only under a condition: kept beside `emits`, which has no guard. */
function conditionOf(rules: readonly RuleReading[], event: string): string | undefined {
  const rule = rules.find((item) => item.effects.some((effect) => effect.kind === "emit" && effect.target === event));
  return rule?.when;
}
