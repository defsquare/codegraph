import type { Edge, Entity, EntityId, SourceAnchor } from "@codegraph/core";
import {
  compareIds,
  compileSelector,
  entityName,
  entrySeeds,
  flowLabel,
  flows,
  hasTrait,
  type BoundaryResult,
  type CodeGraph,
  type EntryRow,
  type FlowStep,
  type ReachInference,
  type Selector,
} from "@codegraph/analyzer";
import { BEHAVIOUR_KIND, STORAGE_KINDS, type BehaviourDocument, type BehaviourEntry, type BehaviourOperation, type BehaviourRule, type BehaviourStep, type BehaviourStructure, type Condition, type Place } from "./model.js";
import { conditionsOf, writtenArguments, type WrittenArgument } from "./site.js";

/**
 * THE BEHAVIOUR DOCUMENT, BUILT (PLAN.md §27): the flows behind every entry
 * point a boundaries file classifies (BD-12), turned into one value.
 *
 * A flow is a tree per entry, and an operation reached from fifty entries is
 * expanded fifty times. The document holds each operation's OWN steps once
 * and lets a reader follow the calls: what an operation does is the same
 * whoever calls it, since the inference and the exclusions are the document's.
 *
 * Four readings are the builder's, each said in `model.ts` beside its field:
 * what is left out as quiet, an entry's `group`, a rule's `code` and
 * `message`, and `where` a rule stands for an entry. Everything else is the
 * flow's, which is the model's.
 */
export interface BuildOptions {
  /** What the corpus is called on the page: the model's root. */
  readonly name: string;
  /** The extractor that produced the model. */
  readonly producer: string;
  /** What no flow may enter, each with the text it was written as. */
  readonly exclude?: readonly { readonly text: string; readonly selector: Selector }[];
  /** Default `dispatch`: a call through a declaration continues into every implementation, each marked a candidate. */
  readonly via?: ReachInference;
}

type Draft = { -readonly [K in keyof BehaviourOperation]: BehaviourOperation[K] } & { steps: BehaviourStep[] };

export function buildBehaviour(graph: CodeGraph, boundaries: BoundaryResult, options: BuildOptions): BehaviourDocument {
  const exclude = options.exclude ?? [];
  const seeds = entrySeeds(graph, boundaries);
  const result = flows(graph, seeds, { via: options.via ?? "dispatch", boundaries, exclude: exclude.map((entry) => entry.selector) });
  const entryIds = result.flows.map((flow) => flow.entry);
  const isEntry = new Set<EntityId>(entryIds);

  // 1. Each operation's own steps, from the first place a flow expands it.
  const rules = new RuleBook(graph);
  const drafts = new Map<EntityId, Draft>();
  const expand = (id: EntityId, steps: readonly FlowStep[]): void => {
    if (drafts.has(id)) return;
    const draft = draftOf(graph, id);
    drafts.set(id, draft);
    draft.steps = ownSteps(graph, steps, rules);
    for (const step of steps) if (step.kind === "call") expand(step.to, step.steps);
  };
  for (const flow of result.flows) expand(flow.entry, flow.steps);

  // 2. Quiet operations leave: nothing beneath, no branch, not an entry. To a fixpoint, since leaving empties callers.
  for (let changed = true; changed; ) {
    changed = false;
    const quiet = new Set<EntityId>();
    for (const [id, draft] of drafts) if (!isEntry.has(id) && draft.steps.length === 0 && (draft.cyclomatic ?? 1) <= 1) quiet.add(id);
    for (const id of quiet) drafts.delete(id);
    for (const draft of drafts.values()) {
      const kept = draft.steps.filter((step) => step.t !== "call" || drafts.has(step.operation));
      if (kept.length !== draft.steps.length) {
        draft.elided += draft.steps.length - kept.length;
        draft.steps = kept;
        changed = true;
      }
    }
  }
  for (const draft of drafts.values()) draft.steps = mergeExits(draft.steps);

  // 3. What each entry reaches, and whether storage stands in between.
  const reached = new Map<EntityId, Reach>();
  for (const id of entryIds) reached.set(id, reachOf(id, drafts));
  const kept = new Set<EntityId>();
  for (const reach of reached.values()) for (const id of reach.operations.keys()) kept.add(id);

  // 4. Rules, numbered in a stable order; only those an entry reaches.
  const reachedRules = new Set<number>();
  for (const id of kept) for (const step of drafts.get(id)!.steps) if (step.t === "raise") reachedRules.add(step.rule);
  const order = [...reachedRules].sort((a, b) => comparePlaces(rules.draft(a).at, rules.draft(b).at) || compareIds(rules.draft(a).operation, rules.draft(b).operation) || compareText(rules.draft(a).error, rules.draft(b).error));
  const renumber = new Map(order.map((old, index) => [old, index]));
  const entriesPerRule = new Map<number, number>();
  for (const reach of reached.values()) for (const rule of reach.rules.keys()) entriesPerRule.set(rule, (entriesPerRule.get(rule) ?? 0) + 1);
  const finalRules: BehaviourRule[] = order.map((old, index) => ({ ...rules.draft(old), id: index, entries: entriesPerRule.get(old) ?? 0 }));

  const operations: Record<string, BehaviourOperation> = {};
  for (const id of [...kept].sort(compareIds)) {
    const draft = drafts.get(id)!;
    operations[id] = { ...draft, steps: draft.steps.map((step) => (step.t === "raise" ? { ...step, rule: renumber.get(step.rule)! } : step)) };
  }

  // 5. Entries and the structures they name.
  const rowOf = new Map<EntityId, EntryRow>();
  for (const row of boundaries.entries) if (row.stimulus !== null && !rowOf.has(row.entry)) rowOf.set(row.entry, row);
  const structures: Record<string, BehaviourStructure> = {};
  const entries: BehaviourEntry[] = entryIds.map((id) => {
    const reach = reached.get(id)!;
    // The request side: reached without storage in between, and not itself the operation that crosses to it.
    const requestSide = [...reach.operations].filter(([operation, stored]) => !stored && !crossesStorage(drafts.get(operation))).map(([operation]) => operation);
    const named = structuresOf(graph, requestSide);
    for (const structure of named) structures[structure.id] ??= structure;
    return entryOf(graph, id, rowOf.get(id)!, operations[id]!, reach, renumber, drafts, named.map((structure) => structure.id));
  });

  return {
    kind: BEHAVIOUR_KIND,
    corpus: { name: options.name, producer: options.producer, excluded: exclude.map((entry) => entry.text) },
    entries,
    operations,
    rules: finalRules,
    structures: Object.fromEntries(Object.keys(structures).sort(compareIds).map((id) => [id, structures[id]!])),
    unreached: unreachedRaises(graph, finalRules, exclude.map((entry) => entry.selector), boundaries),
  };
}

// ---------------------------------------------------------------------------
// Places, names
// ---------------------------------------------------------------------------

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const comparePlaces = (a: Place, b: Place): number => compareText(a.file, b.file) || a.line - b.line;

function placeOf(anchor: SourceAnchor, whole = false): Place {
  const [start, end] = anchor.span;
  return whole && end !== start ? { file: anchor.file, line: start, endLine: end } : { file: anchor.file, line: start };
}

const anchorOf = (entity: Entity | undefined): SourceAnchor | undefined => (entity as { readonly anchor?: SourceAnchor } | undefined)?.anchor;
const keyOf = <T>(entity: Entity | undefined, key: string): T | undefined => (entity as unknown as Record<string, T> | undefined)?.[key];

/** The directory of a file under the model's root; `.` at the root. */
function directoryOf(file: string): string {
  const cut = file.lastIndexOf("/");
  return cut < 0 ? "." : file.slice(0, cut);
}

/** A file without its extension. */
function withoutExtension(file: string): string {
  const slash = file.lastIndexOf("/");
  const dot = file.lastIndexOf(".");
  return dot > slash + 1 ? file.slice(0, dot) : file;
}

/** The nearest named thing an invocable is written in that is not a module: a type, or a named value (an object used as a namespace). */
function ownerOf(graph: CodeGraph, id: EntityId): string | undefined {
  const parentId = graph.parentOf(id);
  const parent = parentId === undefined ? undefined : graph.entity(parentId);
  if (parent === undefined || hasTrait(parent, "TModule") || hasTrait(parent, "TInvocable")) return undefined;
  return entityName(parent);
}

function draftOf(graph: CodeGraph, id: EntityId): Draft {
  const entity = graph.entity(id);
  const name = entity === undefined ? undefined : entityName(entity);
  const owner = name === undefined ? undefined : ownerOf(graph, id);
  const anchor = anchorOf(entity);
  const cyclomatic = keyOf<Record<string, number>>(entity, "metrics")?.["cyclomatic"];
  const comment = keyOf<readonly string[]>(entity, "comments")?.[0];
  const parameters = (keyOf<readonly EntityId[]>(entity, "parameters") ?? []).map((parameter) => {
    const declared = graph.entity(parameter);
    const type = typeNameOf(graph, declared);
    return { name: (declared === undefined ? undefined : entityName(declared)) ?? "?", ...(type === undefined ? {} : { type }) };
  });
  return {
    id,
    name: name ?? flowLabel(graph, id),
    ...(owner === undefined ? {} : { owner }),
    kind: entity?.kind ?? "?",
    group: anchor === undefined ? "." : directoryOf(anchor.file),
    at: anchor === undefined ? { file: "", line: 0 } : placeOf(anchor, true),
    ...(cyclomatic === undefined ? {} : { cyclomatic }),
    ...(comment === undefined ? {} : { comment }),
    parameters,
    steps: [],
    elided: 0,
  };
}

/** The name of an entity's declared type, when the model resolves one. */
function typeNameOf(graph: CodeGraph, entity: Entity | undefined): string | undefined {
  const declared = keyOf<EntityId>(entity, "declaredType");
  const type = declared === undefined ? undefined : graph.entity(declared);
  return type === undefined ? undefined : entityName(type);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/**
 * A unit's flow steps as the document's: a call (a `ref` is a call too: its
 * body is the operation's, held once), a raise, an exit. A fact call to a
 * declaration that dispatch then continued from is replaced by its
 * candidates: the declaration has no body, the candidates carry `via`.
 */
function ownSteps(graph: CodeGraph, steps: readonly FlowStep[], rules: RuleBook): BehaviourStep[] {
  const continued = new Set<EntityId>();
  for (const step of steps) if (step.via !== null && step.via.through !== null) continued.add(step.via.through);
  const out: BehaviourStep[] = [];
  for (const step of steps) {
    const at = placeOf(step.anchor);
    if (step.kind === "raise") {
      out.push({ t: "raise", rule: rules.ruleOf(step), at });
    } else if (step.kind === "exit") {
      const stub = graph.entity(step.stub);
      const stubName = (stub === undefined ? undefined : entityName(stub)) ?? step.stub;
      out.push({ t: "exit", system: step.system, effects: step.effect === null ? [] : [step.effect], members: [step.member === null ? stubName : `${stubName}.${step.member}`], sites: 1, at });
    } else {
      if (step.via === null && continued.has(step.to)) continue;
      const under = conditionsOf(siteEdge(graph, step));
      out.push({
        t: "call",
        operation: step.to,
        ...(step.via === null ? {} : step.via.through === null ? { inferred: true as const } : { via: step.via.through }),
        ...(under.length === 0 ? {} : { under }),
        at,
      });
    }
  }
  return out;
}

/** The edge a flow step stands for: the one its site writes to its target at its anchor. */
function siteEdge(graph: CodeGraph, step: FlowStep): Edge | undefined {
  // An inferred alternative is written by no edge of its own: its conditions are its fact step's.
  const target = step.via !== null && step.via.through !== null ? step.via.through : step.to;
  return graph
    .outgoing(step.site)
    .find((edge) => edge.edge === step.edge && edge.to === target && edge.anchor.file === step.anchor.file && edge.anchor.span[0] === step.anchor.span[0] && edge.anchor.span[1] === step.anchor.span[1]);
}

/** Consecutive crossings to one system are one exit: their effects together, each member once, in written order. */
function mergeExits(steps: readonly BehaviourStep[]): BehaviourStep[] {
  const out: BehaviourStep[] = [];
  for (const step of steps) {
    const last = out[out.length - 1];
    if (step.t === "exit" && last !== undefined && last.t === "exit" && last.system === step.system) {
      out[out.length - 1] = {
        ...last,
        effects: [...new Set([...last.effects, ...step.effects])].sort(compareText),
        members: [...new Set([...last.members, ...step.members])],
        sites: last.sites + step.sites,
      };
    } else out.push(step);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

type RuleDraft = Omit<BehaviourRule, "id" | "entries">;

/** A written string made of capitals, digits and underscores: what a code is taken to be. */
const CODE = /^[A-Z][A-Z0-9_]*$/u;

/** One rule per raise site: the operation that holds it, the type raised, the site's anchor. */
class RuleBook {
  private readonly ids = new Map<string, number>();
  private readonly drafts: RuleDraft[] = [];

  constructor(private readonly graph: CodeGraph) {}

  draft(id: number): RuleDraft {
    return this.drafts[id]!;
  }

  ruleOf(step: FlowStep): number {
    const key = JSON.stringify([step.site, step.to, step.anchor.file, step.anchor.span]);
    const known = this.ids.get(key);
    if (known !== undefined) return known;
    const id = this.drafts.length;
    this.ids.set(key, id);
    this.drafts.push(ruleDraft(this.graph, step.site, step.to, step.anchor, siteEdge(this.graph, step)));
    return id;
  }
}

function ruleDraft(graph: CodeGraph, site: EntityId, to: EntityId, anchor: SourceAnchor, edge: Edge | undefined): RuleDraft {
  const raised = graph.entity(to);
  const written: readonly WrittenArgument[] = writtenArguments(graph, edge);
  const strings = written.filter((argument) => argument.string !== undefined).map((argument) => argument.string as string);
  const code = strings.find((text) => CODE.test(text));
  const message = strings.find((text) => text !== code);
  const operation = standaloneOf(graph, site);
  return {
    operation,
    error: (raised === undefined ? undefined : entityName(raised)) ?? to,
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
    arguments: written.map((argument) => argument.text),
    under: conditionsOf(edge),
    at: placeOf(anchor),
    group: directoryOf(anchor.file),
  };
}

/** The operation a site belongs to: the nearest named invocable at or above it, else the site itself. */
function standaloneOf(graph: CodeGraph, site: EntityId): EntityId {
  const seen = new Set<EntityId>();
  for (let cursor: EntityId | undefined = site; cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
    seen.add(cursor);
    const entity = graph.entity(cursor);
    if (entity !== undefined && hasTrait(entity, "TInvocable") && entityName(entity) !== undefined) return cursor;
  }
  return site;
}

/** The raise sites of the corpus no entry's flow holds, outside what was excluded. */
function unreachedRaises(graph: CodeGraph, rules: readonly BehaviourRule[], exclude: readonly Selector[], boundaries: BoundaryResult): Place[] {
  const reached = new Set(rules.map((rule) => `${rule.at.file}:${rule.at.line}`));
  const matchers = exclude.map((selector) => compileSelector(selector, graph, undefined, { boundaries }));
  const places = new Map<string, Place>();
  for (const edge of graph.edges) {
    if (edge.edge !== "throws" || graph.isStub(edge.from) || matchers.some((matcher) => matcher.matches(edge.from))) continue;
    const place = placeOf(edge.anchor);
    const key = `${place.file}:${place.line}`;
    if (!reached.has(key)) places.set(key, place);
  }
  return [...places.values()].sort(comparePlaces);
}

// ---------------------------------------------------------------------------
// An entry's reach
// ---------------------------------------------------------------------------

interface Reach {
  /** Every operation within reach, with whether EVERY path to it passes below a storage crossing. */
  readonly operations: Map<EntityId, boolean>;
  /** Every rule within reach (by its draft number), with the same reading. */
  readonly rules: Map<number, boolean>;
}

/**
 * What an entry reaches. An operation that itself crosses to a storage system
 * puts everything it calls below storage; its own raises are not below it. An
 * operation reached both ways is reached from the request.
 */
function reachOf(entry: EntityId, drafts: ReadonlyMap<EntityId, Draft>): Reach {
  const operations = new Map<EntityId, boolean>();
  const rules = new Map<number, boolean>();
  const visit = (id: EntityId, stored: boolean): void => {
    const known = operations.get(id);
    if (known !== undefined && (known === stored || !known)) return;
    operations.set(id, stored);
    const draft = drafts.get(id);
    if (draft === undefined) return;
    const below = stored || crossesStorage(draft);
    for (const step of draft.steps) {
      if (step.t === "raise") rules.set(step.rule, (rules.get(step.rule) ?? true) && stored);
      else if (step.t === "call") visit(step.operation, below);
    }
  };
  visit(entry, false);
  return { operations, rules };
}

const crossesStorage = (draft: Draft | undefined): boolean => draft !== undefined && draft.steps.some((step) => step.t === "exit" && STORAGE_KINDS.includes(step.system));

function entryOf(
  graph: CodeGraph,
  id: EntityId,
  row: EntryRow,
  operation: BehaviourOperation,
  reach: Reach,
  renumber: ReadonlyMap<number, number>,
  drafts: ReadonlyMap<EntityId, Draft>,
  structures: readonly string[],
): BehaviourEntry {
  const exits = new Map<string, { effects: Set<string>; operations: number; members: Set<string> }>();
  for (const reached of [...reach.operations.keys()].sort(compareIds)) {
    const systems = new Set<string>();
    for (const step of drafts.get(reached)?.steps ?? []) {
      if (step.t !== "exit") continue;
      const exit = exits.get(step.system) ?? { effects: new Set<string>(), operations: 0, members: new Set<string>() };
      exits.set(step.system, exit);
      for (const effect of step.effects) exit.effects.add(effect);
      for (const member of step.members) exit.members.add(member);
      if (!systems.has(step.system)) exit.operations += 1;
      systems.add(step.system);
    }
  }
  const rules = [...reach.rules].map(([rule, stored]) => ({ rule: renumber.get(rule)!, where: stored ? ("stored" as const) : ("request" as const) }));
  rules.sort((a, b) => (a.where === b.where ? a.rule - b.rule : a.where === "request" ? -1 : 1));
  return {
    id,
    ...writtenAt(row, flowLabel(graph, id)),
    group: operation.at.file === "" ? "." : withoutExtension(operation.at.file),
    stimulus: row.stimulus as string,
    rule: row.rule as string,
    at: operation.at,
    ...(operation.comment === undefined ? {} : { comment: operation.comment }),
    rules,
    exits: [...exits].sort(([a], [b]) => compareText(a, b)).map(([system, exit]) => ({ system, effects: [...exit.effects].sort(compareText), operations: exit.operations, members: [...exit.members].sort(compareText) })),
    reach: reach.operations.size,
    structures,
  };
}

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

/** The nearest type at or above an entity, when the corpus declares it. */
function corpusTypeOf(graph: CodeGraph, id: EntityId | undefined): EntityId | undefined {
  const seen = new Set<EntityId>();
  for (let cursor = id; cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
    seen.add(cursor);
    const entity = graph.entity(cursor);
    if (entity === undefined) return undefined;
    if (hasTrait(entity, "TType")) return graph.isStub(cursor) ? undefined : cursor;
    if (hasTrait(entity, "TModule")) return undefined;
  }
  return undefined;
}

/**
 * The corpus types a set of operations names: the declared types of their
 * parameters, the types they call into and those they reference. Not the type
 * an operation is written in, unless another names it; not the types they
 * raise, which are their rules'.
 */
function structuresOf(graph: CodeGraph, operations: readonly EntityId[]): BehaviourStructure[] {
  const ids = new Set<EntityId>();
  const add = (id: EntityId | undefined): void => {
    const type = corpusTypeOf(graph, id);
    if (type !== undefined) ids.add(type);
  };
  for (const operation of operations) {
    for (const parameter of keyOf<readonly EntityId[]>(graph.entity(operation), "parameters") ?? []) add(keyOf<EntityId>(graph.entity(parameter), "declaredType"));
    for (const edge of graph.outgoing(operation)) if (edge.edge === "invocation" || edge.edge === "reference") add(edge.to);
  }
  return [...ids].sort(compareIds).map((id) => structureOf(graph, id));
}

function structureOf(graph: CodeGraph, id: EntityId): BehaviourStructure {
  const entity = graph.entity(id);
  const anchor = anchorOf(entity);
  const comment = keyOf<readonly string[]>(entity, "comments")?.[0];
  const fields = graph
    .childrenOf(id)
    .map((child) => graph.entity(child))
    .filter((child): child is Entity => child !== undefined && hasTrait(child, "TStructural") && entityName(child) !== undefined)
    .map((child) => {
      const type = typeNameOf(graph, child);
      return { name: entityName(child) as string, line: anchorOf(child)?.span[0] ?? 0, ...(type === undefined ? {} : { type }) };
    })
    .sort((a, b) => a.line - b.line || compareText(a.name, b.name))
    .map(({ line: _line, ...field }) => field);
  return {
    id,
    name: (entity === undefined ? undefined : entityName(entity)) ?? id,
    kind: entity?.kind ?? "?",
    at: anchor === undefined ? { file: "", line: 0 } : placeOf(anchor, true),
    ...(comment === undefined ? {} : { comment }),
    fields,
  };
}

export type { Condition };

/**
 * What the site that made an invocable an entry wrote of it (BD-13), and the
 * label that follows. A REGISTRATION: the member is the verb (the row's
 * evidence is `Target.member`, a member holds no dot), the first string the
 * call writes is the route. A DECLARATION: the strings written beside the
 * handler, by their names — `method` and `path` are the verb and the route,
 * `name` the label. Any other layer: the entity's own label and nothing else.
 */
function writtenAt(row: EntryRow, own: string): Pick<BehaviourEntry, "label" | "verb" | "route" | "declared"> {
  const strings = (row.arguments ?? []).flatMap((argument) => (argument.value.k === "string" ? [[argument.name, argument.value.v] as const] : []));
  if (row.layer === "registration" && row.evidence !== null) {
    const verb = row.evidence.slice(row.evidence.lastIndexOf(".") + 1);
    const route = strings[0]?.[1];
    return { label: `${verb} ${route ?? own}`, verb, ...(route === undefined ? {} : { route }) };
  }
  if (row.layer === "declaration" && row.evidence !== null) {
    const declared = Object.fromEntries(strings);
    const verb = declared["method"];
    const route = declared["path"];
    const label = declared["name"] ?? (verb !== undefined && route !== undefined ? `${verb} ${route}` : strings.length > 0 ? `${row.evidence} ${strings[0]![1]}` : own);
    return { label, ...(verb === undefined ? {} : { verb }), ...(route === undefined ? {} : { route }), ...(strings.length === 0 ? {} : { declared }) };
  }
  return { label: own };
}
