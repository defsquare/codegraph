import { contextPackFor, packInputs, type ContextEnv, type ContextPack } from "./context.js";
import { chainOf, fingerprintOf, type JsonValue } from "./fingerprint.js";
import type { Unit, WalkPlan } from "./order.js";
import { directoriesSection, estimateTokens, renderPrompts, type Prompt } from "./prompt.js";
import { sourceOf, type RecordSource } from "./records.js";
import { strictJsonSchema, type ByLevel, type FailureRecord, type Level, type WalkRecord } from "./schema.js";
import { responseSchemaOf } from "./spec.js";
import type { TemplateKind, UnitSet } from "./units.js";

/**
 * THE RUN PLAN: what a run will do before it spends anything. Every unit in
 * walk order gets a status —
 *
 *   template     a trivial member, when the spec templates them; the block is computed, no model call
 *   reuse        every member already has a record with THIS fingerprint
 *                (or with the stamp from before the split, `stampedBeforeSplit`)
 *   skip-scope   outside the selection (`inScope`, selection.ts) and not
 *                reusable; dependents see it as NOT EXPLAINED
 *   skip-budget  `--max-calls` is spent; this and every later call is skipped,
 *                so what does run is always a dependency-consistent prefix
 *   llm          a model call (several, for a cycle larger than `--max-scc`)
 *
 * `existing` is a RecordSource (records.ts) — the store, on a real corpus — or
 * a plain map of records, which is copied into one.
 *
 * Fingerprints are exact here — they depend on inputs and on dependency
 * hashes, never on explanation text — so `reuse` is decided correctly
 * before any call. Token counts are ESTIMATES: prompts are rendered against
 * the records that exist now, and a dependency explained later in this run
 * will make the real prompt a little longer.
 */

export type StepStatus = "llm" | "template" | "reuse" | "skip-scope" | "skip-budget";

export interface PlanStep {
  readonly unit: Unit;
  readonly status: StepStatus;
  readonly model: string;
  readonly fingerprint: string;
  readonly template: TemplateKind | undefined;
  /** Model calls this step will make (0 unless `llm`). */
  readonly calls: number;
  /** Estimated prompt (input) tokens over those calls. */
  readonly promptTokens: number;
  /** Estimated completion (output) tokens over those calls — one block per member asked for. */
  readonly completionTokens: number;
}

export interface LevelEstimate {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  units: number;
}

/** What `context.directories` costs a plan (M27d): its sections are already inside the totals. */
export interface DirectoriesEstimate {
  /** Prompts to send that show the section. */
  prompts: number;
  /** The estimated tokens of those sections. */
  promptTokens: number;
  /** Of the units those prompts ask, the ones that hold a record: asked again. */
  reasked: number;
}

/** What the rules cost a plan (PLAN.md §30.4): the figures are already inside the totals. */
export interface RulesEstimate {
  /** Operations a prompt to send asks their rules. */
  operations: number;
  /** The rules they are expected to answer (`WalkSpec.expects`). */
  expected: number;
  /** Of those operations, the ones whose expectation is a measure; the others take a flat figure. */
  measured: number;
  /** The completion tokens the expected rules add. */
  completionTokens: number;
  /** Of those operations, the ones that hold a record: asked again. */
  reasked: number;
}

export interface RunPlan {
  readonly steps: readonly PlanStep[];
  /** Per unit id, its plan-time hashes: what the run's records and dependents hash. */
  readonly hashes: ReadonlyMap<string, UnitHashes>;
  readonly estimates: {
    readonly calls: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    /** `directory` present exactly when the walk walks the level (`UnitSet.levels`). */
    readonly byLevel: ByLevel<LevelEstimate>;
    readonly byStatus: Readonly<Record<StepStatus, number>>;
    /** Present exactly when a prompt to send shows the section: the option is on by default, and a plan it adds nothing to keeps its bytes. */
    readonly directories?: DirectoriesEstimate;
    /** Present exactly when a prompt to send asks an operation its rules: a walk that asks none keeps its bytes. */
    readonly rules?: RulesEstimate;
    /**
     * Of the units to ask (`llm`), the ones a member of which holds a record: what the run REPLACES, paid for
     * before — every unit a model explained, on a store of an earlier prompt (PLAN.md §31.4). Present exactly when
     * it is not zero, so a plan that replaces nothing keeps its bytes.
     */
    readonly reasked?: number;
  };
}

export interface PlanOptions {
  readonly models: { readonly leaf: string; readonly rollup: string };
  readonly depth: number;
  readonly maxLines: number;
  readonly maxScc: number;
  /** Re-explain everything, ignoring matching fingerprints. */
  readonly force: boolean;
  readonly maxCalls: number | undefined;
  /** Undefined = everything is in scope. */
  readonly inScope: ((unit: Unit) => boolean) | undefined;
  /** A module's glossary keeps its heaviest `terms` words (`--terms`). */
  readonly terms: number;
  /** What the transport adds to every prompt, for the estimate; the caller's to know (absent = nothing). */
  readonly promptOverhead?: PromptOverhead;
  /**
   * Under `maxCalls`, who gets the calls first: the lowest value, ties in walk
   * order — a selection with roots passes each unit's distance, so `skip-budget`
   * falls on the farthest. Absent: walk order, so what runs is a
   * dependency-consistent prefix (the budget as it always was).
   */
  readonly priority?: ((unit: Unit) => number) | undefined;
}

/**
 * Prompt tokens a call is billed beyond its system and user text: a fixed
 * count, plus the response schema when the transport puts it in the prompt.
 * A number, never a provider: the walk does not learn who it talks to.
 */
export interface PromptOverhead {
  readonly perCall: number;
  readonly schema: boolean;
}

export type PlanEnv = Omit<ContextEnv, "records" | "depth" | "maxLines" | "terms">;

export function modelFor(level: Level, models: PlanOptions["models"]): string {
  return level === "operation" ? models.leaf : models.rollup;
}

/** A planned unit's two hashes (fingerprint.ts): the one its records carry, and the one a word-blind dependent takes. */
export interface UnitHashes {
  readonly level: Level;
  readonly fingerprint: string;
  readonly chain: string;
}

/** A unit's dependencies as already hashed, in `unit.deps` order. */
export function dependenciesOf(unit: Unit, hashes: ReadonlyMap<string, UnitHashes>): readonly UnitHashes[] {
  return unit.deps.map((d) => hashes.get(d) ?? { level: unit.level, fingerprint: "", chain: "" });
}

/** Every input but the dependencies' hashes and the words; the spec's own (`walk`) only when it gives one. */
function inputsOf(pack: ContextPack, model: string, depth: number, missingDependencies: readonly string[]) {
  const walk = pack.spec.fingerprint?.(pack);
  return {
    level: pack.level,
    members: pack.unit.members,
    model,
    sources: pack.sources,
    comments: pack.comments,
    signatures: pack.signatures,
    factsDigest: pack.factsDigest,
    // A dependency unit that had no record when this unit was explained is
    // part of what it was explained WITHOUT; once it exists, redo the unit.
    // At plan time that is a skipped dependency; at run time (run.ts) it is
    // also a failed one — the record carries the run-time value.
    missingDependencies: [...missingDependencies].sort(),
    depth,
    ...(walk === undefined ? {} : { walk }),
    // A down walk's listed dependents and hub, a quoting walk's quoted fingerprints; nothing on any other walk.
    ...packInputs(pack),
  };
}

/** The spec's `asks` as a fingerprint input: the key only when it gives one, so every other hash keeps its bytes. */
function asksOf(pack: ContextPack): { readonly asks?: JsonValue } {
  const asks = pack.spec.asks?.(pack);
  return asks === undefined ? {} : { asks };
}

/**
 * A unit's hashes from its pack and its dependencies' hashes. It hashes a
 * dependency's whole fingerprint where its prompt shows that dependency's
 * words (the spec's `words.reads`), else the dependency's chain.
 */
export function unitHashes(
  pack: ContextPack,
  model: string,
  depth: number,
  dependencies: readonly UnitHashes[],
  missingDependencies: readonly string[],
): UnitHashes {
  const inputs = inputsOf(pack, model, depth, missingDependencies);
  const reads = (dependency: Level): boolean => pack.spec.words?.reads(pack.level, dependency) ?? false;
  return {
    level: pack.level,
    fingerprint: fingerprintOf({
      ...inputs,
      dependencyFingerprints: dependencies.map((d) => (reads(d.level) ? d.fingerprint : d.chain)).sort(),
      words: pack.words,
      ...asksOf(pack),
    }, pack.spec.prompt),
    chain: chainOf({ ...inputs, dependencyFingerprints: dependencies.map((d) => d.chain).sort() }, pack.spec.prompt),
  };
}

/**
 * The fingerprint as stamped before the split (2026-11): a unit hashed its
 * dependencies' whole fingerprints. Read for `reuse` only, never written: a
 * match means every transitive input is unchanged, words included, so the
 * split would reuse the record too. A leaf's is its fingerprint.
 */
export function stampedBeforeSplit(
  pack: ContextPack,
  model: string,
  depth: number,
  dependencyFingerprints: readonly string[],
  missingDependencies: readonly string[],
): string {
  return fingerprintOf({ ...inputsOf(pack, model, depth, missingDependencies), dependencyFingerprints: [...dependencyFingerprints].sort(), words: pack.words, ...asksOf(pack) }, pack.spec.prompt);
}

/**
 * The scope of a RETRY: the units a side-car recorded as failed, plus their
 * DIRECT dependents — explained without them, so stale the moment they exist.
 * Nothing further up moves: a unit hashes its dependencies' plan-time
 * hashes, which a failure never changed. Matching is by member, so a
 * failure still finds its unit after a re-extraction regrouped a cycle.
 */
export function retryScope(failures: readonly FailureRecord[], walk: WalkPlan): (unit: Unit) => boolean {
  const failed = new Set<string>();
  for (const failure of failures) {
    for (const member of failure.members) {
      const unit = walk.unitOf.get(member);
      if (unit !== undefined) failed.add(unit.id);
    }
  }
  return (unit) => failed.has(unit.id) || unit.deps.some((dep) => failed.has(dep));
}

/** A trivial member's unit (units.ts classifies): one operation, alone. A spec templates it (below) or a selection may skip it. */
export function trivialKindOf(unit: Unit, units: UnitSet): TemplateKind | undefined {
  if (unit.level !== "operation" || unit.members.length !== 1) return undefined;
  return units.operations.get(unit.members[0] ?? "")?.template;
}

/** A trivial member's template kind — only for a spec that templates them; any other asks it. */
function templateOf(env: PlanEnv, unit: Unit): TemplateKind | undefined {
  return env.spec.template === undefined ? undefined : trivialKindOf(unit, env.units);
}

export function planRun(
  walk: WalkPlan,
  existing: RecordSource | ReadonlyMap<string, WalkRecord>,
  env: PlanEnv,
  options: PlanOptions,
): RunPlan {
  const { priority } = options;
  if (priority === undefined || options.maxCalls === undefined) return planWith(walk, existing, env, options, undefined);
  // The budget by priority: plan with none, grant calls nearest first until one does not fit, then plan with that grant.
  // A unit the grant left out is `skip-budget` — and so is one only the skips made unreusable: the total never grows.
  const free = planWith(walk, existing, env, { ...options, maxCalls: undefined }, undefined);
  const index = new Map(walk.units.map((unit, i) => [unit.id, i]));
  const wanting = free.steps.filter((step) => step.status === "llm");
  wanting.sort((a, b) => priority(a.unit) - priority(b.unit) || (index.get(a.unit.id) ?? 0) - (index.get(b.unit.id) ?? 0));
  const granted = new Set<string>();
  let left = options.maxCalls;
  for (const step of wanting) {
    if (step.calls > left) break;
    left -= step.calls;
    granted.add(step.unit.id);
  }
  return planWith(walk, existing, env, options, granted);
}

function planWith(
  walk: WalkPlan,
  existing: RecordSource | ReadonlyMap<string, WalkRecord>,
  env: PlanEnv,
  options: PlanOptions,
  granted: ReadonlySet<string> | undefined,
): RunPlan {
  const records = sourceOf(existing, env.spec);
  const contextEnv: ContextEnv = { ...env, records, depth: options.depth, maxLines: options.maxLines, terms: options.terms };
  const hashes = new Map<string, UnitHashes>();
  const before = new Map<string, string>();
  const steps: PlanStep[] = [];
  const byLevel: Partial<Record<Level, LevelEstimate>> = {};
  for (const level of env.units.levels) byLevel[level] = { calls: 0, promptTokens: 0, completionTokens: 0, units: 0 };
  const directories: DirectoriesEstimate | undefined = env.directories === true ? { prompts: 0, promptTokens: 0, reasked: 0 } : undefined;
  const { expects } = env.spec;
  const rules: RulesEstimate | undefined = expects === undefined ? undefined : { operations: 0, expected: 0, measured: 0, completionTokens: 0, reasked: 0 };
  const byStatus: Record<StepStatus, number> = { llm: 0, template: 0, reuse: 0, "skip-scope": 0, "skip-budget": 0 };
  const overhead = options.promptOverhead ?? { perCall: 0, schema: false };
  const schemaTokens = new Map<string, number>();
  const overheadOf = (level: Level, shape: Prompt["shape"]): number => {
    if (!overhead.schema) return overhead.perCall;
    const key = `${level}/${shape}`;
    let tokens = schemaTokens.get(key);
    if (tokens === undefined) schemaTokens.set(key, (tokens = estimateTokens(JSON.stringify(strictJsonSchema(responseSchemaOf(env.spec, level, shape))))));
    return overhead.perCall + tokens;
  };
  let budget = options.maxCalls ?? Number.POSITIVE_INFINITY;
  let exhausted = false;
  let reasked = 0;
  const statusOf = new Map<string, StepStatus>();

  for (const unit of walk.units) {
    const model = modelFor(unit.level, options.models);
    const pack = contextPackFor(unit, contextEnv);
    const missing = unit.deps.filter((d) => {
      const status = statusOf.get(d);
      return status === "skip-scope" || status === "skip-budget";
    });
    const own = unitHashes(pack, model, options.depth, dependenciesOf(unit, hashes), missing);
    const { fingerprint } = own;
    hashes.set(unit.id, own);
    const stamped =
      unit.deps.length === 0 ? fingerprint : stampedBeforeSplit(pack, model, options.depth, unit.deps.map((d) => before.get(d) ?? ""), missing);
    before.set(unit.id, stamped);
    const estimate = byLevel[unit.level];
    if (estimate === undefined) throw new Error(`insights: a ${unit.level} unit in a walk collected for ${env.units.levels.join(", ")}`);
    estimate.units += 1;

    const template = templateOf(env, unit);
    const reusable =
      !options.force &&
      // Fingerprints alone: a plan that reuses everything reads no block (M16b).
      unit.members.every((id) => {
        const held = records.fingerprint(id);
        return held === fingerprint || held === stamped;
      });

    let status: StepStatus;
    let prompts: readonly Prompt[] = [];
    if (template !== undefined) status = "template";
    else if (reusable) status = "reuse";
    else if (options.inScope !== undefined && !options.inScope(unit)) status = "skip-scope";
    else {
      prompts = renderPrompts(pack, options.maxScc);
      if (granted !== undefined ? !granted.has(unit.id) || prompts.length > budget : exhausted || prompts.length > budget) {
        exhausted = true;
        status = "skip-budget";
        prompts = [];
      } else {
        status = "llm";
        budget -= prompts.length;
      }
    }
    const promptTokens = prompts.reduce((sum, p) => sum + estimateTokens(p.system) + estimateTokens(p.user) + overheadOf(unit.level, p.shape), 0);
    const completionTokens = prompts.reduce((sum, p) => sum + env.spec.completionTokens(unit.level, p.memberIds.length, p.asked), 0);
    statusOf.set(unit.id, status);
    byStatus[status] += 1;
    if (status === "llm" && unit.members.some((id) => records.fingerprint(id) !== undefined)) reasked += 1;
    estimate.calls += prompts.length;
    estimate.promptTokens += promptTokens;
    estimate.completionTokens += completionTokens;
    if (directories !== undefined && pack.directories !== undefined && prompts.length > 0) {
      directories.prompts += prompts.length;
      directories.promptTokens += prompts.length * estimateTokens(directoriesSection(pack.directories).join("\n"));
      if (unit.members.some((id) => records.fingerprint(id) !== undefined)) directories.reasked += 1;
    }
    if (rules !== undefined && expects !== undefined) {
      for (const prompt of prompts) {
        const sent = new Set(prompt.memberIds);
        for (const member of pack.members) {
          const expected = sent.has(member.id) ? expects(member) : undefined;
          if (expected === undefined) continue;
          rules.operations += 1;
          rules.expected += expected.rules;
          if (expected.measured) rules.measured += 1;
          if (records.fingerprint(member.id) !== undefined) rules.reasked += 1;
        }
        // What the rules add, by the spec's own figure: the prompt's estimate less the same prompt asked none.
        const { rules: _rules, ...without } = prompt.asked;
        rules.completionTokens += env.spec.completionTokens(unit.level, prompt.memberIds.length, prompt.asked) - env.spec.completionTokens(unit.level, prompt.memberIds.length, without);
      }
    }
    steps.push({ unit, status, model, fingerprint, template, calls: prompts.length, promptTokens, completionTokens });
  }

  return {
    steps,
    hashes,
    estimates: {
      calls: steps.reduce((n, s) => n + s.calls, 0),
      promptTokens: steps.reduce((n, s) => n + s.promptTokens, 0),
      completionTokens: steps.reduce((n, s) => n + s.completionTokens, 0),
      byLevel: byLevel as ByLevel<LevelEstimate>,
      byStatus,
      ...(directories === undefined || directories.prompts === 0 ? {} : { directories }),
      ...(rules === undefined || rules.operations === 0 ? {} : { rules }),
      ...(reasked === 0 ? {} : { reasked }),
    },
  };
}

/** What the M26 operation units change for a store written before them (docs/insights.md IN-15). */
export interface HeldUnitsChange {
  /** Operation units that are no type's direct member: a module's, or an entry standing alone. None were asked before M26. */
  readonly added: number;
  /** Of those, the entries the boundaries file stood apart (S2): a run without the file folds them back. */
  readonly standalone: number;
  /** Of those, the ones no member of which holds a record: new to this store. */
  readonly fresh: number;
  /** Units this plan asks again although they hold a record, whose dependency cone holds a fresh unit. */
  readonly replaced: number;
}

/**
 * The plan's account of the M26 units: what is new, and which records it
 * replaces next to them — a unit asked again whose hashes reach, through its
 * dependencies, an added unit the store holds no record of (it calls one, or
 * is the type or module above one): a store written before M26. Records do
 * not keep their inputs, so "no record" is the mark of a unit the store's
 * runs never had. Zero everywhere on a corpus whose invocables all sit in
 * types, and once a run under M26 has recorded the new units.
 */
export function heldUnitsChange(plan: RunPlan, units: UnitSet, existing: Pick<RecordSource, "fingerprint">): HeldUnitsChange {
  let added = 0;
  let standalone = 0;
  let fresh = 0;
  const isFresh = new Set<string>();
  for (const unit of units.operations.values()) {
    if (unit.rule === "member") continue;
    added += 1;
    if (unit.rule === "standalone") standalone += 1;
    if (existing.fingerprint(unit.id) === undefined) {
      fresh += 1;
      isFresh.add(unit.id);
    }
  }
  if (fresh === 0) return { added, standalone, fresh, replaced: 0 };
  // Steps come dependencies first, so one pass settles which cones hold a fresh unit.
  const touched = new Set<string>();
  let replaced = 0;
  for (const step of plan.steps) {
    const { unit } = step;
    if (!(unit.members.some((id) => isFresh.has(id)) || unit.deps.some((dep) => touched.has(dep)))) continue;
    touched.add(unit.id);
    if (step.status === "llm" && unit.members.some((id) => existing.fingerprint(id) !== undefined)) replaced += 1;
  }
  return { added, standalone, fresh, replaced };
}
