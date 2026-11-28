import type { Edge, EdgeKind, EntityId, NamedArgument, Provenance, SourceAnchor } from "@codegraph/core";
import { folderFor } from "../fold.js";
import { entityName, entityParent, type CodeGraph } from "../graph.js";
import { compareIds } from "../order.js";
import { compileSelector, memberMatcher, type SelectorMatcher } from "../selectors.js";
import type { Boundaries, BoundaryRule, Effect, EffectRule, InboundRule, RuleName, StimulusKind, SystemKind, SystemRule } from "./parse.js";
import { reach, type ReachOptions, type ReachResult } from "./reach.js";
import { arityOf, hierarchyOf, isOperation } from "./structure.js";

/**
 * APPLYING THE RULES: one function from (graph, boundaries) to the entry
 * inventory and the outbound rows, each row carrying the rule that found it.
 * Never stored (PLAN §25 intro: a function of model and rules).
 *
 * The inbound half reproduces `plugin/queries/entry-points.sql` row for row:
 * its layers, its precedence and its order (`boundaries-oracle.test.ts` holds
 * the two equal on every fixture with a stack table).
 */

/** The layers, in precedence order: a row of a later layer is dropped when an earlier one found the same entity. */
export const ENTRY_LAYERS = ["annotation", "supertype", "by hand", "type name", "no caller"] as const;
export type EntryLayer = (typeof ENTRY_LAYERS)[number];

export interface EntryRow {
  /** The entity, or the id an `entries` rule names when the model does not declare it. */
  readonly entry: EntityId;
  /** The entity's kind; null for an `entries` id the model does not declare. */
  readonly kind: string | null;
  readonly layer: EntryLayer;
  /** The annotation, supertype or pattern that found it; null for `by hand` and `no caller`. */
  readonly evidence: string | null;
  /** Null: no rule classifies it (a `no caller` row no `operations` rule names). */
  readonly stimulus: StimulusKind | null;
  /** The rule that found the row; null exactly when `stimulus` is. */
  readonly rule: RuleName | null;
  /** Invocation edges the entity writes, every provenance. */
  readonly calls: number;
  /** The annotation's arguments, for the `annotation` layer; null otherwise. */
  readonly arguments: readonly NamedArgument[] | null;
}

/** Why an outbound row carries no effect. */
export type MissingEffect = "no member" | "no effect rule";

export interface OutboundRow {
  readonly system: SystemKind;
  /** The stub the edge reaches. */
  readonly stub: EntityId;
  /** MM-6: the member as written; null when the edge names none. */
  readonly member: string | null;
  readonly effect: Effect | null;
  /** Null when `effect` is set; otherwise why it is not. */
  readonly missing: MissingEffect | null;
  /** The corpus entity that writes the edge: the adapter. */
  readonly from: EntityId;
  readonly edge: EdgeKind;
  readonly provenance: Provenance;
  readonly anchor: SourceAnchor;
  /** The `modules` or `types` rule that matched the stub. */
  readonly rule: RuleName;
  /** The `effects` rule that matched the member; null when none did. */
  readonly effectRule: RuleName | null;
}

export interface RuleCount {
  readonly rule: BoundaryRule;
  /** Rows the rule produced before layer precedence (inbound) — equal to `rows` outbound. */
  readonly matched: number;
  /** Rows of the result that carry the rule (as `rule`, or as `effectRule`). */
  readonly rows: number;
}

export interface BoundaryResult {
  readonly boundaries: Boundaries;
  /** In `entry-points.sql`'s order: layer, classified first, calls descending, entry, evidence. */
  readonly entries: readonly EntryRow[];
  /** By stub, member, from, anchor. */
  readonly outbound: readonly OutboundRow[];
  /** Every rule of the file, in file order, with what it found; a rule with `rows` 0 found nothing. */
  readonly rules: readonly RuleCount[];
  /** The rows one rule found (an effect rule's rows are outbound rows). */
  rowsOf(rule: RuleName): { readonly entries: readonly EntryRow[]; readonly outbound: readonly OutboundRow[] };
}

/** The edges that cross: what runs. A `reference` names a member without calling it. */
export const OUTBOUND_EDGE_KINDS: readonly EdgeKind[] = ["invocation", "access"];

export function applyBoundaries(graph: CodeGraph, boundaries: Boundaries): BoundaryResult {
  const inbound = inboundRows(graph, boundaries);
  const outbound = outboundRows(graph, boundaries);

  const entriesByRule = new Map<RuleName, EntryRow[]>();
  for (const row of inbound.kept) if (row.rule !== null) push(entriesByRule, row.rule, row);
  const outboundByRule = new Map<RuleName, OutboundRow[]>();
  for (const row of outbound) {
    push(outboundByRule, row.rule, row);
    if (row.effectRule !== null) push(outboundByRule, row.effectRule, row);
  }
  const rules = boundaries.rules.map((rule) => {
    const rows = (entriesByRule.get(rule.name)?.length ?? 0) + (outboundByRule.get(rule.name)?.length ?? 0);
    return { rule, matched: rule.half === "inbound" ? (inbound.matched.get(rule.name) ?? 0) : rows, rows };
  });
  return {
    boundaries,
    entries: inbound.kept,
    outbound,
    rules,
    rowsOf: (rule) => ({ entries: entriesByRule.get(rule) ?? [], outbound: outboundByRule.get(rule) ?? [] }),
  };
}

/** The classified entries that can run: the seeds of the slice from the entries (as `chains.sql` seeds it). */
export function entrySeeds(graph: CodeGraph, result: BoundaryResult): readonly EntityId[] {
  const seeds = new Set<EntityId>();
  for (const row of result.entries) if (row.stimulus !== null && isOperation(graph.entity(row.entry))) seeds.add(row.entry);
  return [...seeds].sort(compareIds);
}

/** The forward slice from every classified entry at once: each reached unit's distance from the nearest entry. */
export function reachFromEntries(graph: CodeGraph, result: BoundaryResult, options: ReachOptions = {}): ReachResult {
  return reach(graph, entrySeeds(graph, result), options);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

// ---------------------------------------------------------------------------
// Inbound: the three layers of `entry-points.sql`
// ---------------------------------------------------------------------------

interface Uncalled {
  /** Every operation nothing calls, by the type it is written in (undefined: at no type). */
  readonly byType: ReadonlyMap<EntityId | undefined, readonly EntityId[]>;
  readonly all: readonly EntityId[];
}

const UNCALLED = new WeakMap<CodeGraph, Uncalled>();

/**
 * An operation is a candidate entry point when nothing calls it: not the
 * target of an invocation nor a candidate of any edge, not an operation that
 * overrides a called one (same name and arity in a type below the callee's),
 * not a constructor, not a stub, and not written inside another operation.
 */
function uncalledOf(graph: CodeGraph): Uncalled {
  const cached = UNCALLED.get(graph);
  if (cached !== undefined) return cached;
  const hierarchy = hierarchyOf(graph);

  const called = new Set<EntityId>();
  for (const edge of graph.edges) {
    if (edge.edge === "invocation") called.add(edge.to);
    for (const candidate of edge.candidates ?? []) called.add(candidate);
  }
  const overriding = new Set<EntityId>();
  for (const id of called) {
    const callee = graph.entity(id);
    const parent = callee === undefined ? undefined : entityParent(callee);
    const name = callee === undefined ? undefined : entityName(callee);
    if (callee === undefined || parent === undefined || name === undefined) continue;
    const arity = arityOf(callee);
    for (const type of hierarchy.below(parent)) {
      for (const child of graph.childrenOf(type)) {
        const entity = graph.entity(child);
        if (entity !== undefined && entityName(entity) === name && arityOf(entity) === arity) overriding.add(child);
      }
    }
  }

  const byType = new Map<EntityId | undefined, EntityId[]>();
  const all: EntityId[] = [];
  for (const id of graph.ids()) {
    const entity = graph.entity(id);
    if (entity === undefined || !isOperation(entity) || graph.isStub(id) || entityName(entity) === undefined || entity.kind === "constructor") continue;
    const parent = entityParent(entity);
    if (parent !== undefined && isOperation(graph.entity(parent))) continue;
    if (called.has(id) || overriding.has(id)) continue;
    all.push(id);
    push(byType, parent, id);
  }
  const uncalled = { byType, all };
  UNCALLED.set(graph, uncalled);
  return uncalled;
}

interface Found {
  readonly ref: EntityId | null;
  readonly id: EntityId;
  readonly layer: EntryLayer;
  readonly evidence: string | null;
  readonly rule: InboundRule | null;
  readonly arguments: readonly NamedArgument[] | null;
}

/** `*` matches any run of characters, separators included: in the selectors' glob, that is `**`. */
const wholeNameGlob = (pattern: string): string => pattern.replace(/\*+/g, "**");

function inboundRows(graph: CodeGraph, boundaries: Boundaries): { kept: EntryRow[]; matched: Map<RuleName, number> } {
  const hierarchy = hierarchyOf(graph);
  const uncalled = uncalledOf(graph);
  const rules = boundaries.rules.filter((rule): rule is InboundRule => rule.half === "inbound");
  const found: Found[] = [];
  const add = (ref: EntityId | null, id: EntityId, layer: EntryLayer, evidence: string | null, rule: InboundRule | null, args: readonly NamedArgument[] | null = null): void => {
    found.push({ ref, id, layer, evidence, rule, arguments: args });
  };

  for (const rule of rules) {
    switch (rule.map) {
      case "annotations":
        for (const annotation of hierarchy.named(rule.key)) {
          for (const edge of graph.incomingOfKind(annotation, "annotationUse")) {
            add(edge.from, edge.from, "annotation", rule.key, rule, argumentsOf(edge));
          }
        }
        break;
      case "supertypes":
        for (const supertype of hierarchy.named(rule.key)) {
          for (const type of hierarchy.below(supertype)) for (const ref of uncalled.byType.get(type) ?? []) add(ref, ref, "supertype", rule.key, rule);
        }
        break;
      case "entries":
        add(graph.has(rule.key) ? rule.key : null, rule.key, "by hand", null, rule);
        break;
      case "types": {
        // Through the selectors, over the types that hold an uncalled operation: the same rows, fewer tests.
        const matcher: SelectorMatcher = compileSelector({ type: "name", glob: wholeNameGlob(rule.key) }, graph);
        for (const [type, refs] of uncalled.byType) {
          if (type !== undefined && matcher.matches(type)) for (const ref of refs) add(ref, ref, "type name", rule.key, rule);
        }
        break;
      }
      case "operations":
        break;
    }
  }
  const byName = new Map<string, InboundRule>();
  for (const rule of rules) if (rule.map === "operations" && !byName.has(rule.key)) byName.set(rule.key, rule);
  const conventional = new Set(boundaries.conventional);
  for (const ref of uncalled.all) {
    const name = entityName(graph.entity(ref)!) as string;
    const rule = byName.get(name);
    if (rule !== undefined || !conventional.has(name)) add(ref, ref, "no caller", null, rule ?? null);
  }

  const matched = new Map<RuleName, number>();
  for (const row of found) if (row.rule !== null) matched.set(row.rule.name, (matched.get(row.rule.name) ?? 0) + 1);

  // Precedence, as the statement's WHERE: an entity found by an earlier layer is not repeated by a later one.
  const refsOf = (layers: readonly EntryLayer[]): ReadonlySet<EntityId> =>
    new Set(found.filter((row) => layers.includes(row.layer) && row.ref !== null).map((row) => row.ref as EntityId));
  const before: Readonly<Record<EntryLayer, ReadonlySet<EntityId>>> = {
    annotation: new Set(),
    supertype: refsOf(["annotation"]),
    "by hand": refsOf(["annotation", "supertype"]),
    "type name": refsOf(["annotation", "supertype", "by hand"]),
    "no caller": refsOf(["annotation", "supertype", "by hand", "type name"]),
  };
  const kept = found
    .filter((row) => row.ref === null || !before[row.layer].has(row.ref))
    .map((row): EntryRow => {
      const entity = row.ref === null ? undefined : graph.entity(row.ref);
      return {
        entry: row.ref ?? row.id,
        kind: entity?.kind ?? null,
        layer: row.layer,
        evidence: row.evidence,
        stimulus: row.rule?.kind ?? null,
        rule: row.rule?.name ?? null,
        calls: row.ref === null ? 0 : graph.outgoing(row.ref).filter((edge) => edge.edge === "invocation").length,
        arguments: row.arguments,
      };
    })
    .sort(compareEntryRows);
  return { kept, matched };
}

function argumentsOf(edge: Edge): readonly NamedArgument[] | null {
  return edge.edge === "annotationUse" ? edge.arguments : null;
}

const nullsFirst = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : compareIds(a, b));

/** `entry-points.sql`'s ORDER BY, then the rule and the arguments, so no two runs disagree. */
export function compareEntryRows(a: EntryRow, b: EntryRow): number {
  return (
    ENTRY_LAYERS.indexOf(a.layer) - ENTRY_LAYERS.indexOf(b.layer) ||
    Number(a.stimulus === null) - Number(b.stimulus === null) ||
    b.calls - a.calls ||
    compareIds(a.entry, b.entry) ||
    nullsFirst(a.evidence, b.evidence) ||
    nullsFirst(a.rule, b.rule) ||
    compareIds(JSON.stringify(a.arguments), JSON.stringify(b.arguments))
  );
}

// ---------------------------------------------------------------------------
// Outbound: edges to a stub a rule names
// ---------------------------------------------------------------------------

interface CompiledSystemRule {
  readonly rule: SystemRule;
  readonly matcher: SelectorMatcher;
  readonly effects: readonly { readonly rule: EffectRule; readonly test: (member: string) => boolean }[];
}

/**
 * A `types` rule names the stub's type (the nearest type at or above the
 * target); a `modules` rule the stub or any container above it — an Elixir
 * module is a type in the model and a Java package a module, and both are
 * what a person calls the module. Both match names through the selectors'
 * `name` term. `types` rules are tried first, then `modules`, each in file
 * order: the first that matches files the edge.
 */
/** The entity and every container above it, nearest first; a parent cycle ends the walk. */
function containersOf(graph: CodeGraph, id: EntityId): readonly EntityId[] {
  const chain: EntityId[] = [];
  for (let cursor: EntityId | undefined = id; cursor !== undefined && !chain.includes(cursor); cursor = graph.parentOf(cursor)) chain.push(cursor);
  return chain;
}

function outboundRows(graph: CodeGraph, boundaries: Boundaries): OutboundRow[] {
  const folder = folderFor(graph);
  const effects = boundaries.rules.filter((rule): rule is EffectRule => rule.map === "effects");
  const systems = boundaries.rules.filter((rule): rule is SystemRule => rule.half === "outbound" && rule.map !== "effects");
  const compiled: CompiledSystemRule[] = [...systems.filter((rule) => rule.map === "types"), ...systems.filter((rule) => rule.map === "modules")].map((rule) => ({
    rule,
    matcher: compileSelector({ type: "name", glob: wholeNameGlob(rule.key) }, graph),
    effects: effects.filter((effect) => effect.key === rule.key).map((effect) => ({ rule: effect, test: memberMatcher(effect.member) })),
  }));
  if (compiled.length === 0) return [];

  const byStub = new Map<EntityId, CompiledSystemRule | null>();
  const ruleFor = (stub: EntityId): CompiledSystemRule | null => {
    let hit = byStub.get(stub);
    if (hit !== undefined) return hit;
    const type = folder.containingType(stub) ?? stub;
    const chain = containersOf(graph, stub);
    hit = compiled.find(({ rule, matcher }) => (rule.map === "types" ? matcher.matches(type) : chain.some((id) => matcher.matches(id)))) ?? null;
    byStub.set(stub, hit);
    return hit;
  };

  const rows: OutboundRow[] = [];
  for (const edge of graph.edges) {
    if (!OUTBOUND_EDGE_KINDS.includes(edge.edge) || !graph.isStub(edge.to)) continue;
    const system = ruleFor(edge.to);
    if (system === null) continue;
    const member = edge.member ?? null;
    const effect = member === null ? undefined : system.effects.find(({ test }) => test(member));
    rows.push({
      system: system.rule.kind,
      stub: edge.to,
      member,
      effect: effect?.rule.kind ?? null,
      missing: effect !== undefined ? null : member === null ? "no member" : "no effect rule",
      from: edge.from,
      edge: edge.edge,
      provenance: edge.provenance,
      anchor: edge.anchor,
      rule: system.rule.name,
      effectRule: effect?.rule.name ?? null,
    });
  }
  return rows.sort(
    (a, b) =>
      compareIds(a.stub, b.stub) ||
      nullsFirst(a.member, b.member) ||
      compareIds(a.from, b.from) ||
      compareIds(a.anchor.file, b.anchor.file) ||
      a.anchor.span[0] - b.anchor.span[0] ||
      compareIds(a.edge, b.edge) ||
      compareIds(a.provenance, b.provenance),
  );
}
