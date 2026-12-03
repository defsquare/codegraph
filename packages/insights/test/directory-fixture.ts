import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Edge, type Entity, type Model, SCHEMA_VERSION } from "@codegraph/core";
import { buildDomainFacts, buildGraph, loadModels, type CodeGraph, type DomainFacts } from "@codegraph/analyzer";
import { contextPackFor, type ContextPack } from "../src/context.js";
import { buildWalk, type WalkPlan } from "../src/order.js";
import { planRun, type PlanEnv, type PlanOptions, type RunPlan } from "../src/plan.js";
import { sourceOf } from "../src/records.js";
import type { WalkRecord } from "../src/schema.js";
import { createSourceReader, type SourceReader } from "../src/source.js";
import type { WalkSpec } from "../src/spec.js";
import { collectUnits, type CollectOptions, type UnitSet } from "../src/units.js";
import { EXPLAIN, toySpeller } from "./fixture.js";

/** Helpers of the M27d suites: a fixture as a walk sees it, and one plan over it. */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export type FixtureLang = "java" | "csharp" | "typescript" | "elixir" | "ruby" | "python";
export const FIXTURE_LANGS: readonly FixtureLang[] = ["java", "csharp", "typescript", "elixir", "ruby", "python"];
/** The fixtures whose extractor writes directories (PLAN.md §28.1): TypeScript since M27a, Elixir and Python since M27e. */
export const DIRECTORY_LANGS: readonly FixtureLang[] = ["typescript", "elixir", "python"];
/** The fixtures whose model holds no directory: every walk on them is what it was before M27. */
export const NO_DIRECTORY_LANGS: readonly FixtureLang[] = FIXTURE_LANGS.filter((lang) => !DIRECTORY_LANGS.includes(lang));

export interface Loaded {
  readonly graph: CodeGraph;
  readonly facts: DomainFacts;
  readonly reader: SourceReader;
}

/** A committed fixture with its corpus as the source reader. */
export function loadFixture(lang: FixtureLang): Loaded {
  const model = readModelFileSync(join(ROOT, `fixtures/${lang}/expected/model.jsonl`));
  return loadModel(model, `fixtures/${lang}`, join(ROOT, `fixtures/${lang}/src`));
}

export function loadModel(model: Model, sources: string, src?: string): Loaded {
  const reader = createSourceReader((relative) => {
    if (src === undefined) return undefined;
    const path = join(src, relative);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  });
  const graph = buildGraph(loadModels(model, { sources: [sources] }).union);
  return { graph, facts: buildDomainFacts(graph), reader };
}

export const OPTIONS: PlanOptions = {
  models: { leaf: "m", rollup: "r" },
  depth: 1,
  maxLines: 50,
  maxScc: 4,
  force: false,
  maxCalls: undefined,
  inScope: undefined,
  terms: 20,
};

export interface Planned {
  readonly units: UnitSet;
  readonly walk: WalkPlan;
  readonly env: PlanEnv;
  readonly plan: RunPlan;
  /** The pack of a unit as the plan built it (against the records it was handed). */
  pack(unitId: string): ContextPack;
}

/** Units, walk and plan of a loaded model, the M27d options given. */
export function planned(
  loaded: Loaded,
  opts: { readonly collect?: CollectOptions; readonly directories?: true; readonly spec?: WalkSpec; readonly existing?: ReadonlyMap<string, WalkRecord>; readonly plan?: Partial<PlanOptions> } = {},
): Planned {
  const { graph, facts, reader } = loaded;
  const units = opts.collect === undefined ? collectUnits(graph, facts) : collectUnits(graph, facts, opts.collect);
  const walk = buildWalk(units, graph);
  const spec = opts.spec ?? EXPLAIN;
  const env: PlanEnv = { graph, facts, units, reader, unitOf: walk.unitOf, speller: toySpeller(graph), spec, ...(opts.directories === true ? { directories: true as const } : {}) };
  const existing = opts.existing ?? new Map<string, WalkRecord>();
  const options = { ...OPTIONS, ...opts.plan };
  const plan = planRun(walk, existing, env, options);
  const records = sourceOf(existing, spec);
  return {
    units,
    walk,
    env,
    plan,
    pack: (unitId) => {
      const unit = walk.units.find((u) => u.id === unitId);
      if (unit === undefined) throw new Error(`no unit ${unitId}`);
      return contextPackFor(unit, { ...env, records, depth: options.depth, maxLines: options.maxLines, terms: options.terms });
    },
  };
}

/** A record per member of every step, carrying the plan's fingerprint: a store a run of that plan would have left. */
export function filledBy(plan: RunPlan, describe: (id: string) => string = (id) => `About ${id}.`): Map<string, WalkRecord> {
  const records = new Map<string, WalkRecord>();
  for (const step of plan.steps) {
    for (const id of step.unit.members) {
      records.set(id, { t: "i", id, level: step.unit.level, kind: "k", origin: "llm", fingerprint: step.fingerprint, block: { description: describe(id), confidence: 1 } });
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// A synthetic model with directories: three that hold units, two that hold none
// ---------------------------------------------------------------------------

export const SYN = {
  src: "ts:src#dir",
  domain: "ts:src%2Fdomain#dir",
  infra: "ts:src%2Finfra#dir",
  assets: "ts:assets#dir",
  img: "ts:assets%2Fimg#dir",
  order: "ts:src%2Fdomain%2Forder.ts",
  repo: "ts:src%2Finfra%2Frepo.ts",
  main: "ts:main.ts",
} as const;

const INVOCABLE = ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];

const moduleTraits = (parent: string | undefined): { traits: string[]; parent?: string } =>
  parent === undefined ? { traits: ["TNamed", "TModule", "TWithChildren"] } : { traits: ["TNamed", "TModule", "TWithChildren", "TChildOf"], parent };

export const directoryEntity = (id: string, path: string, parent?: string): Entity =>
  ({ id, kind: "directory", name: path, isStub: false, definedIn: [`${path}/`], ...moduleTraits(parent) }) as unknown as Entity;
export const fileEntity = (id: string, path: string, parent?: string): Entity =>
  ({ id, kind: "module", name: path, isStub: false, definedIn: [path], ...moduleTraits(parent) }) as unknown as Entity;
const klass = (id: string, name: string, parent: string, at: string): Entity =>
  ({ id, kind: "class", traits: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"], name, isStub: false, parent, anchor: { file: at, span: [3, 8] } }) as unknown as Entity;
const invocable = (id: string, kind: string, name: string, parent: string, at: string, line: number): Entity =>
  ({ id, kind, traits: INVOCABLE, name, signature: `${name}()`, parent, parameters: [], localVariables: [], anchor: { file: at, span: [line, line + 1] } }) as unknown as Entity;
const edge = (kind: string, from: string, to: string, at: string, line: number): Edge =>
  ({ edge: kind, from, to, provenance: "declared", anchor: { file: at, span: [line, line] } }) as unknown as Edge;

/**
 *   src/ → domain/ → order.ts (class Order { total() })
 *        → infra/  → repo.ts  (class Repo { save() })
 *   assets/ → img/  (no file below either: no unit)
 *   main.ts at the root (function main)
 */
export function syntheticModel(extraFiles: readonly Entity[] = []): Model {
  const O = "src/domain/order.ts";
  const R = "src/infra/repo.ts";
  return {
    schemaVersion: SCHEMA_VERSION,
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [
      directoryEntity(SYN.src, "src"),
      directoryEntity(SYN.domain, "src/domain", SYN.src),
      directoryEntity(SYN.infra, "src/infra", SYN.src),
      directoryEntity(SYN.assets, "assets"),
      directoryEntity(SYN.img, "assets/img", SYN.assets),
      fileEntity(SYN.order, O, SYN.domain),
      klass(`${SYN.order}/Order`, "Order", SYN.order, O),
      invocable(`${SYN.order}/Order.total`, "method", "total", `${SYN.order}/Order`, O, 4),
      fileEntity(SYN.repo, R, SYN.infra),
      klass(`${SYN.repo}/Repo`, "Repo", SYN.repo, R),
      invocable(`${SYN.repo}/Repo.save`, "method", "save", `${SYN.repo}/Repo`, R, 4),
      fileEntity(SYN.main, "main.ts"),
      invocable(`${SYN.main}/main`, "function", "main", SYN.main, "main.ts", 3),
      ...extraFiles,
    ],
    edges: [
      edge("import", SYN.repo, SYN.order, R, 1),
      edge("import", SYN.main, SYN.repo, "main.ts", 1),
      edge("invocation", `${SYN.repo}/Repo.save`, `${SYN.order}/Order.total`, R, 5),
      edge("invocation", `${SYN.main}/main`, `${SYN.repo}/Repo.save`, "main.ts", 4),
    ],
  } as unknown as Model;
}

export const loadSynthetic = (extraFiles: readonly Entity[] = []): Loaded => loadModel(syntheticModel(extraFiles), "demo");
