import type { ControlConstruct, Edge, EdgeKind, Entity, EntityId, NamedArgument, Provenance, SourceAnchor } from "@codegraph/core";
import type { BoundaryResult, OutboundRow } from "../boundaries/apply.js";
import type { Effect, SystemKind, RuleName } from "../boundaries/parse.js";
import { dispatchSteps, type ReachInference } from "../boundaries/reach.js";
import { isOperation } from "../boundaries/structure.js";
import { entityName, hasTrait, type CodeGraph } from "../graph.js";
import { compareIds } from "../order.js";
import { compileSelector, type Selector, type SelectorMatcher } from "../selectors.js";

/**
 * THE FLOW (BD-12): the ORDERED call tree behind one invocable — what a sequence
 * diagram is drawn from. Reach answers a set (what can run); a flow answers an
 * order (first this, then that, refused here), from the model alone:
 *
 *  - a unit's SITES are the edges it writes and those written by the nameless
 *    invocables inside it that do not stand on their own (a callback belongs to
 *    the body it is written in), in anchor order;
 *  - a site is a CALL (an invocation, or an access that reaches an invocable: a
 *    getter), a RAISE (a `throws`), or an EXIT (an edge a boundaries file's
 *    outbound rule files, as `--report outbound` says it);
 *  - the three inferences are reach's (BD-7), never mixed with facts: a step an
 *    inference admitted carries `via`; keeping the steps with `via: null` keeps
 *    exactly the facts;
 *  - each invocable is expanded once per flow: a later call to it is a `ref`.
 *
 * Pure: the graph in, the tree out; nothing is stored (BD-8).
 */

export const FLOW_STEP_KINDS = ["call", "raise", "exit", "ref", "cut"] as const;
export type FlowStepKind = (typeof FLOW_STEP_KINDS)[number];

/** How an inference admitted a step: `through` the member a dispatch hop went through, or the edge's target whose candidates it listed. */
export interface FlowVia {
  readonly inference: Exclude<ReachInference, "facts">;
  /** Null for a site of a provenance other than `declared`: the edge itself is the inference. */
  readonly through: EntityId | null;
}

interface FlowStepBase {
  readonly kind: FlowStepKind;
  /** 1 for the start's own steps; a call's body is one deeper; an inferred alternative sits at its call's depth. */
  readonly depth: number;
  /** The invocable that writes the edge: the expanded unit or a nameless invocable folded into it. */
  readonly site: EntityId;
  /** The callee, the raised type or the stub. */
  readonly to: EntityId;
  readonly edge: EdgeKind;
  readonly provenance: Provenance;
  /** The site's anchor (file and line span: the model holds no column). */
  readonly anchor: SourceAnchor;
  /** Null: a fact. */
  readonly via: FlowVia | null;
  /**
   * MM-9, as the edge states them: the arguments the site writes, and the control constructs it is written
   * under, outermost first. Each key is absent when the edge has none — a model whose extractor does not
   * say, or a site under no construct. No source is read to complete either.
   */
  readonly arguments?: readonly NamedArgument[];
  readonly under?: readonly ControlConstruct[];
}

/** `call`: expanded here; `ref`: expanded earlier in this flow (or the start itself); `cut`: its body is beyond `maxDepth`. */
export interface FlowCallStep extends FlowStepBase {
  readonly kind: "call" | "ref" | "cut";
  readonly steps: readonly FlowStep[];
  /** Inferred alternatives of this call that `exclude` dropped. */
  readonly excluded: number;
}

export interface FlowRaiseStep extends FlowStepBase {
  readonly kind: "raise";
  /** The constructor of the raised type invoked at the same anchor, folded into the raise; null when none was. */
  readonly constructor: EntityId | null;
}

/** An edge an outbound rule files: the fields `--report outbound` prints for it. */
export interface FlowExitStep extends FlowStepBase {
  readonly kind: "exit";
  readonly system: SystemKind;
  readonly stub: EntityId;
  readonly member: string | null;
  readonly effect: Effect | null;
  readonly missing: OutboundRow["missing"];
  readonly rule: RuleName;
  readonly effectRule: RuleName | null;
}

export type FlowStep = FlowCallStep | FlowRaiseStep | FlowExitStep;

export interface FlowCounts {
  readonly calls: number;
  readonly raises: number;
  readonly exits: number;
  readonly refs: number;
  readonly cuts: number;
  /** Steps with `via`: what an inference added. */
  readonly inferred: number;
  /** Getters and setters with no step beneath, hidden (`showAccessors` false). */
  readonly accessors: number;
  /** Calls `exclude` kept the flow out of. */
  readonly excluded: number;
  /** Calls into a stub no outbound rule names (every one without a boundaries file). */
  readonly external: number;
  /** Constructors of a raised type folded into their raise. */
  readonly constructors: number;
}

export interface Flow {
  readonly entry: EntityId;
  /** The start's own anchor; null when the model gives it none. */
  readonly anchor: SourceAnchor | null;
  readonly steps: readonly FlowStep[];
  /** True when `maxDepth` is 0 and the start has steps. */
  readonly cut: boolean;
  /** Over the bodies shown (a cut call's body is not). */
  readonly counts: FlowCounts;
  /** What `exclude` kept out, by id, with how many calls; sorted by id. */
  readonly excluded: readonly { readonly id: EntityId; readonly count: number }[];
}

export interface FlowOptions {
  /** Default `facts`. */
  readonly via?: ReachInference;
  /** Nesting bound; undefined: none. The bounded flow is the unbounded one cut at this depth. */
  readonly maxDepth?: number;
  /** `applyBoundaries` of the same graph: exits, and the entries that stand on their own (S2). */
  readonly boundaries?: BoundaryResult;
  /** Selectors (any of them) naming what a flow may not enter; a start they name is listed in `excludedStarts`. */
  readonly exclude?: readonly Selector[];
  /** Default false: a getter or setter with no step beneath it is counted, not shown. */
  readonly showAccessors?: boolean;
}

export interface FlowResult {
  readonly via: ReachInference;
  readonly maxDepth: number | undefined;
  readonly showAccessors: boolean;
  /** One per start that is an invocable the model declares and `exclude` does not name, in the order given. */
  readonly flows: readonly Flow[];
  readonly unknown: readonly EntityId[];
  readonly notInvocable: readonly EntityId[];
  readonly excludedStarts: readonly EntityId[];
}

export function flows(graph: CodeGraph, starts: readonly EntityId[], options: FlowOptions = {}): FlowResult {
  const via = options.via ?? "facts";
  const maxDepth = options.maxDepth;
  if (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < 0)) throw new RangeError(`maxDepth must be a non-negative integer, got ${maxDepth}`);
  const context = contextOf(graph, via, options);

  const result = { flows: [] as Flow[], unknown: [] as EntityId[], notInvocable: [] as EntityId[], excludedStarts: [] as EntityId[] };
  for (const start of [...new Set(starts)]) {
    if (!graph.has(start)) result.unknown.push(start);
    else if (!isOperation(graph.entity(start))) result.notInvocable.push(start);
    else if (context.excluded(start)) result.excludedStarts.push(start);
    else result.flows.push(flowFrom(context, start, maxDepth));
  }
  return { via, maxDepth, showAccessors: options.showAccessors ?? false, ...result };
}

// ---------------------------------------------------------------------------
// The sites of a unit
// ---------------------------------------------------------------------------

type SiteKind = "call" | "raise" | "exit" | "external" | "none";

interface Site {
  readonly edge: Edge;
  readonly kind: SiteKind;
  /** A raise's folded constructor; a call folded into a raise is not a site. */
  readonly constructor: EntityId | null;
  readonly row: OutboundRow | null;
}

interface Context {
  readonly graph: CodeGraph;
  readonly via: ReachInference;
  readonly showAccessors: boolean;
  excluded(id: EntityId): boolean;
  /** The unit's sites a step can come from, admitted by the inference, in anchor order. */
  sitesOf(unit: EntityId): readonly Site[];
  /** Whether expanding the unit gives a step before exclusion and accessors are applied. */
  hasSites(unit: EntityId): boolean;
  dispatch(member: EntityId): readonly EntityId[];
}

const isNameless = (entity: Entity | undefined): boolean => entity !== undefined && isOperation(entity) && entityName(entity) === undefined;

function contextOf(graph: CodeGraph, via: ReachInference, options: FlowOptions): Context {
  const boundaries = options.boundaries;
  const matchers: SelectorMatcher[] = (options.exclude ?? []).map((selector) => compileSelector(selector, graph, undefined, boundaries === undefined ? {} : { boundaries }));
  const excludedCache = new Map<EntityId, boolean>();
  const excluded = (id: EntityId): boolean => {
    let hit = excludedCache.get(id);
    if (hit === undefined) excludedCache.set(id, (hit = matchers.some((matcher) => matcher.matches(id))));
    return hit;
  };

  // S2: an entity an inbound rule classifies stands on its own; a nameless one is then never folded into its parent.
  const entries = new Set<EntityId>();
  for (const row of boundaries?.entries ?? []) if (row.stimulus !== null) entries.add(row.entry);
  const exits = new Map<string, OutboundRow>();
  for (const row of boundaries?.outbound ?? []) if (row.edge !== null && row.stub !== null && row.provenance !== null) exits.set(rowKey(row.from, row.stub, row.edge, row.provenance, row.anchor, row.member), row);

  const admitted = (edge: Edge): boolean => edge.provenance === "declared" || via !== "facts";

  /** The unit and the nameless invocables written inside it that neither stand on their own nor are called. */
  const unitsOf = (unit: EntityId): EntityId[] => {
    const units = [unit];
    const visit = (id: EntityId): void => {
      for (const child of graph.childrenOf(id)) {
        const entity = graph.entity(child);
        if (entity === undefined || hasTrait(entity, "TType")) continue;
        if (isOperation(entity)) {
          // A named invocable is a unit of its own; a nameless one an edge invokes runs where it is called.
          if (!isNameless(entity) || entries.has(child) || graph.callersOf(child).length > 0) continue;
          units.push(child);
        }
        visit(child);
      }
    };
    visit(unit);
    return units;
  };

  const sitesCache = new Map<EntityId, readonly Site[]>();
  const sitesOf = (unit: EntityId): readonly Site[] => {
    const cached = sitesCache.get(unit);
    if (cached !== undefined) return cached;
    const sites: Site[] = [];
    for (const from of unitsOf(unit)) {
      const written = graph.outgoing(from).filter(admitted);
      // `throw new E(…)`: the constructor of E invoked at the raise's own anchor is the raise, not a call before it.
      const folded = new Map<Edge, EntityId>();
      const taken = new Set<Edge>();
      for (const edge of written) {
        if (edge.edge !== "throws") continue;
        const ctor = written.find((other) => other.edge === "invocation" && !taken.has(other) && sameAnchor(other.anchor, edge.anchor) && graph.parentOf(other.to) === edge.to && isOperation(graph.entity(other.to)));
        if (ctor === undefined) continue;
        taken.add(ctor);
        folded.set(edge, ctor.to);
      }
      for (const edge of written) {
        if (taken.has(edge)) continue;
        const kind = siteKind(edge);
        const candidates = via !== "facts" && (edge.candidates ?? []).some((id) => isOperation(graph.entity(id)) && !graph.isStub(id));
        if (kind === "none" && !candidates) continue;
        const row = kind === "exit" ? (exits.get(rowKey(edge.from, edge.to, edge.edge, edge.provenance, edge.anchor, edge.member ?? null)) ?? null) : null;
        sites.push({ edge, kind, constructor: folded.get(edge) ?? null, row });
      }
    }
    const order = sites.map((site, index) => ({ site, index }));
    order.sort((a, b) => compareSites(a.site, b.site) || a.index - b.index);
    const result = order.map(({ site }) => site);
    sitesCache.set(unit, result);
    return result;
  };

  function siteKind(edge: Edge): SiteKind {
    if (edge.edge === "throws") return "raise";
    if (edge.edge !== "invocation" && edge.edge !== "access") return "none";
    if (graph.isStub(edge.to)) {
      if (exits.has(rowKey(edge.from, edge.to, edge.edge, edge.provenance, edge.anchor, edge.member ?? null))) return "exit";
      return edge.edge === "invocation" ? "external" : "none";
    }
    return isOperation(graph.entity(edge.to)) ? "call" : "none";
  }

  const dispatch = via === "dispatch" ? dispatchSteps(graph) : new Map<EntityId, readonly EntityId[]>();
  return {
    graph,
    via,
    showAccessors: options.showAccessors ?? false,
    excluded,
    sitesOf,
    // A site of kind none or external is kept for the candidates its edge lists: those give steps.
    hasSites: (unit) => sitesOf(unit).some((site) => (site.kind !== "external" && site.kind !== "none") || (via !== "facts" && (site.edge.candidates ?? []).some((id) => !graph.isStub(id) && isOperation(graph.entity(id))))),
    dispatch: (member) => dispatch.get(member) ?? [],
  };
}

function rowKey(from: EntityId, to: EntityId, edge: EdgeKind, provenance: Provenance, anchor: SourceAnchor, member: string | null): string {
  return [from, to, edge, provenance, anchor.file, anchor.span[0], anchor.span[1], member ?? ""].join("\u0000");
}

const sameAnchor = (a: SourceAnchor, b: SourceAnchor): boolean => a.file === b.file && a.span[0] === b.span[0] && a.span[1] === b.span[1];

/**
 * Anchor order. The model holds lines, not columns: a site ends where its expression ends, so ordering by the
 * END line, then the LATER start first, puts an argument before the call that takes it (`f(\n g()\n)`) and a
 * chained call after the one it is chained on. Ties on one line are not ordered by the source (the model cannot
 * say): a raise comes after the calls of its line, then the model's own edge order decides, deterministically.
 */
function compareSites(a: Site, b: Site): number {
  return (
    compareIds(a.edge.anchor.file, b.edge.anchor.file) ||
    a.edge.anchor.span[1] - b.edge.anchor.span[1] ||
    b.edge.anchor.span[0] - a.edge.anchor.span[0] ||
    (a.kind === "raise" ? 1 : 0) - (b.kind === "raise" ? 1 : 0)
  );
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

interface Body {
  accessors: number;
  external: number;
  constructors: number;
  readonly excluded: Map<EntityId, number>;
}

type MutableCall = { -readonly [K in keyof FlowCallStep]: FlowCallStep[K] };

function flowFrom(context: Context, start: EntityId, maxDepth: number | undefined): Flow {
  const { graph } = context;
  const bodies = new WeakMap<object, Body>();
  const expanded = new Set<EntityId>([start]);

  /** The steps of a unit's body at `depth`, unbounded: the bound is applied to the finished tree. */
  const expand = (unit: EntityId, depth: number, owner: object): FlowStep[] => {
    const body: Body = { accessors: 0, external: 0, constructors: 0, excluded: new Map() };
    bodies.set(owner, body);
    const steps: FlowStep[] = [];
    for (const site of context.sitesOf(unit)) {
      const { edge } = site;
      const via: FlowVia | null = edge.provenance === "declared" ? null : { inference: "candidates", through: null };
      const base = { depth, site: edge.from, edge: edge.edge, provenance: edge.provenance, anchor: edge.anchor, ...writtenAt(edge) };
      let primary: MutableCall | undefined;
      switch (site.kind) {
        case "raise":
          steps.push({ ...base, kind: "raise", to: edge.to, via, constructor: site.constructor });
          if (site.constructor !== null) body.constructors++;
          break;
        case "exit": {
          const row = site.row as OutboundRow;
          steps.push({
            ...base,
            kind: "exit",
            to: edge.to,
            via,
            system: row.system,
            stub: edge.to,
            member: row.member,
            effect: row.effect,
            missing: row.missing,
            rule: row.rule,
            effectRule: row.effectRule,
          });
          break;
        }
        case "external":
          body.external++;
          break;
        case "call":
          primary = call(edge.to, { ...base, via }, body, steps);
          break;
        case "none":
          break;
      }
      // The inferred alternatives of this call: the operations below a member (dispatch), the candidates an edge lists.
      const alternatives: [EntityId, FlowVia][] = [];
      if (site.kind === "call" && !(via?.inference === "dispatch")) for (const to of context.dispatch(edge.to)) alternatives.push([to, { inference: "dispatch", through: edge.to }]);
      if (context.via !== "facts") for (const to of [...(edge.candidates ?? [])].sort(compareIds)) if (!graph.isStub(to) && isOperation(graph.entity(to))) alternatives.push([to, { inference: "candidates", through: edge.to }]);
      for (const [to, hop] of alternatives) {
        if (context.excluded(to)) {
          body.excluded.set(to, (body.excluded.get(to) ?? 0) + 1);
          if (primary !== undefined) primary.excluded++;
          continue;
        }
        call(to, { ...base, via: hop }, body, steps, hop.inference === "dispatch");
      }
    }
    return steps;
  };

  /** One call step, or none: excluded, or a hidden accessor. */
  const call = (to: EntityId, base: Omit<FlowStepBase, "kind" | "to">, body: Body, steps: FlowStep[], dispatched = false): MutableCall | undefined => {
    if (context.excluded(to)) {
      body.excluded.set(to, (body.excluded.get(to) ?? 0) + 1);
      return undefined;
    }
    const alternatives = dispatched ? [] : context.dispatch(to);
    if (!context.showAccessors && base.edge === "access" && !context.hasSites(to) && alternatives.length === 0) {
      body.accessors++;
      return undefined;
    }
    const step: MutableCall = { ...base, kind: "ref", to, steps: [], excluded: 0 };
    steps.push(step);
    if (expanded.has(to)) return step;
    expanded.add(to);
    step.kind = "call";
    step.steps = expand(to, base.depth + 1, step);
    return step;
  };

  const root = {};
  const whole = expand(start, 1, root);
  const steps = maxDepth === undefined ? whole : bound(whole, maxDepth);

  // The counts and the exclusions of the bodies shown.
  const totals = { calls: 0, raises: 0, exits: 0, refs: 0, cuts: 0, inferred: 0, accessors: 0, excluded: 0, external: 0, constructors: 0 };
  const excludedIds = new Map<EntityId, number>();
  const addBody = (owner: object): void => {
    const body = bodies.get(owner);
    if (body === undefined) return;
    totals.accessors += body.accessors;
    totals.external += body.external;
    totals.constructors += body.constructors;
    for (const [id, count] of body.excluded) {
      totals.excluded += count;
      excludedIds.set(id, (excludedIds.get(id) ?? 0) + count);
    }
  };
  const tally = (list: readonly FlowStep[]): void => {
    for (const step of list) {
      if (step.via !== null) totals.inferred++;
      switch (step.kind) {
        case "call":
          totals.calls++;
          addBody(originOf.get(step) ?? step);
          tally(step.steps);
          break;
        case "ref":
          totals.refs++;
          break;
        case "cut":
          totals.cuts++;
          break;
        case "raise":
          totals.raises++;
          break;
        case "exit":
          totals.exits++;
          break;
      }
    }
  };
  if (maxDepth !== 0) addBody(root);
  tally(steps);

  const anchor = (graph.entity(start) as { readonly anchor?: SourceAnchor } | undefined)?.anchor ?? null;
  return {
    entry: start,
    anchor,
    steps,
    cut: maxDepth === 0 && whole.length > 0,
    counts: totals,
    excluded: [...excludedIds].sort(([a], [b]) => compareIds(a, b)).map(([id, count]) => ({ id, count })),
  };
}

/** A bounded copy's call step → the unbounded step whose body it shows. */
const originOf = new WeakMap<object, object>();

/** The tree cut at `maxDepth`: deeper steps dropped; a call at the bound with steps beneath it becomes a `cut`. */
function bound(steps: readonly FlowStep[], maxDepth: number): FlowStep[] {
  const out: FlowStep[] = [];
  for (const step of steps) {
    if (step.depth > maxDepth) continue;
    if (step.kind !== "call") {
      out.push(step);
      continue;
    }
    const copy: FlowCallStep =
      step.depth === maxDepth ? { ...step, kind: step.steps.length > 0 ? "cut" : "call", steps: [] } : { ...step, steps: bound(step.steps, maxDepth) };
    if (copy.kind === "call" && step.depth < maxDepth) originOf.set(copy, originOf.get(step) ?? step);
    out.push(copy);
  }
  return out;
}

/** The edge's `arguments` and `under`, each only when it states one (an annotation use never reaches a flow). */
function writtenAt(edge: Edge): { readonly arguments?: readonly NamedArgument[]; readonly under?: readonly ControlConstruct[] } {
  if (edge.edge !== "invocation" && edge.edge !== "throws") return {};
  return { ...(edge.arguments === undefined ? {} : { arguments: edge.arguments }), ...(edge.under === undefined ? {} : { under: edge.under }) };
}
