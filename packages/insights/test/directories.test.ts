import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, SCHEMA_VERSION, type Edge, type Entity, type Model } from "@codegraph/core";
import { buildDomainFacts, buildGraph, isDirectoryModule, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { buildWalk } from "../src/order.js";
import { planRun } from "../src/plan.js";
import { createSourceReader } from "../src/source.js";
import { collectUnits } from "../src/units.js";
import { EXPLAIN, toySpeller } from "./fixture.js";

/**
 * M27a (PLAN §28.2): a directory is not a module unit. A model that gains
 * directories plans the same units, in the same order, with the same
 * fingerprints — so a store filled before M27 plans zero calls after it.
 *
 *   src/ → domain/ → order.ts (class Order { total() }, function price())
 *        → infra/  → repo.ts  (class Repo { save() })
 *   main.ts at the root (function main), lodash a stub
 */

const DIR_SRC = "ts:src#dir";
const DIR_DOMAIN = "ts:src%2Fdomain#dir";
const DIR_INFRA = "ts:src%2Finfra#dir";
const ORDER = "ts:src%2Fdomain%2Forder.ts";
const REPO = "ts:src%2Finfra%2Frepo.ts";
const MAIN = "ts:main.ts";
const LODASH = "ts:lodash";
const O = "src/domain/order.ts";
const R = "src/infra/repo.ts";

const INVOCABLE = ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];

const childOf = (parent: string | undefined): { traits: string[]; parent?: string } =>
  parent === undefined
    ? { traits: ["TNamed", "TModule", "TWithChildren"] }
    : { traits: ["TNamed", "TModule", "TWithChildren", "TChildOf"], parent };

const directory = (id: string, path: string, parent?: string): Entity =>
  ({ id, kind: "directory", name: path, isStub: false, definedIn: [`${path}/`], ...childOf(parent) }) as unknown as Entity;
const file = (id: string, path: string, parent?: string): Entity =>
  ({ id, kind: "module", name: path, isStub: false, definedIn: [path], ...childOf(parent) }) as unknown as Entity;
const klass = (id: string, name: string, parent: string, at: string, line: number): Entity =>
  ({
    id,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name,
    isStub: false,
    parent,
    anchor: { file: at, span: [line, line + 4] },
  }) as unknown as Entity;
const invocable = (id: string, kind: string, name: string, parent: string, at: string, line: number): Entity =>
  ({ id, kind, traits: INVOCABLE, name, signature: `${name}()`, parent, parameters: [], localVariables: [], anchor: { file: at, span: [line, line + 1] } }) as unknown as Entity;
const edge = (kind: string, from: string, to: string, at: string, line: number): Edge =>
  ({ edge: kind, from, to, provenance: "declared", anchor: { file: at, span: [line, line] } }) as unknown as Edge;

function withDirectories(): Model {
  return {
    schemaVersion: SCHEMA_VERSION,
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [
      directory(DIR_SRC, "src"),
      directory(DIR_DOMAIN, "src/domain", DIR_SRC),
      directory(DIR_INFRA, "src/infra", DIR_SRC),
      file(ORDER, O, DIR_DOMAIN),
      klass(`${ORDER}/Order`, "Order", ORDER, O, 3),
      invocable(`${ORDER}/Order.total`, "method", "total", `${ORDER}/Order`, O, 4),
      invocable(`${ORDER}/price`, "function", "price", ORDER, O, 10),
      file(REPO, R, DIR_INFRA),
      klass(`${REPO}/Repo`, "Repo", REPO, R, 3),
      invocable(`${REPO}/Repo.save`, "method", "save", `${REPO}/Repo`, R, 4),
      file(MAIN, "main.ts"),
      invocable(`${MAIN}/main`, "function", "main", MAIN, "main.ts", 3),
      { id: LODASH, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "lodash", isStub: true, definedIn: [] } as unknown as Entity,
      { id: `${LODASH}/chunk`, kind: "function", traits: ["TNamed", "TInvocable", "TChildOf"], name: "chunk", signature: "chunk()", parent: LODASH } as unknown as Entity,
    ],
    edges: [
      edge("import", ORDER, REPO, O, 1),
      edge("import", REPO, ORDER, R, 1),
      edge("import", MAIN, REPO, "main.ts", 1),
      edge("import", MAIN, LODASH, "main.ts", 2),
      edge("invocation", `${ORDER}/Order.total`, `${ORDER}/price`, O, 5),
      edge("invocation", `${REPO}/Repo.save`, `${ORDER}/Order.total`, R, 5),
      edge("invocation", `${ORDER}/price`, `${REPO}/Repo.save`, O, 11),
      edge("invocation", `${MAIN}/main`, `${REPO}/Repo.save`, "main.ts", 4),
      edge("invocation", `${MAIN}/main`, `${LODASH}/chunk`, "main.ts", 5),
    ],
  } as unknown as Model;
}

/** The model as written before M27: no directory, no `parent`/`TChildOf` on what one held. */
function stripDirectories(model: Model): Model {
  const removed = new Set(model.entities.filter(isDirectoryModule).map((entity) => entity.id));
  const entities = model.entities
    .filter((entity) => !removed.has(entity.id))
    .map((entity) => {
      const parent = (entity as { parent?: string }).parent;
      if (parent === undefined || !removed.has(parent)) return entity;
      const { parent: _dropped, ...rest } = entity as Entity & { parent?: string };
      return { ...rest, traits: entity.traits.filter((trait) => trait !== "TChildOf") } as Entity;
    });
  return { ...model, entities };
}

/** The units, the walk and the plan, as the bytes a dry run would show. */
function planned(model: Model, sources: string): Record<string, string> {
  const graph: CodeGraph = buildGraph(loadModels(model, { sources: [sources] }).union);
  const facts = buildDomainFacts(graph);
  const units = collectUnits(graph, facts);
  const walk = buildWalk(units, graph);
  const env = { graph, facts, units, reader: createSourceReader(() => undefined), unitOf: walk.unitOf, speller: toySpeller(graph), spec: EXPLAIN };
  const plan = planRun(walk, new Map(), env, { models: { leaf: "m", rollup: "m" }, depth: 1, maxLines: 50, maxScc: 8, force: false, maxCalls: undefined, inScope: undefined, terms: 20 });
  return {
    units: JSON.stringify({ operations: [...units.operations.keys()], types: [...units.types.keys()], modules: [...units.modules.keys()] }),
    walk: JSON.stringify(walk.units),
    plan: JSON.stringify(
      plan.steps.map((step) => ({ id: step.unit.id, status: step.status, fingerprint: step.fingerprint, calls: step.calls, in: step.promptTokens, out: step.completionTokens })),
    ),
    estimates: JSON.stringify(plan.estimates),
  };
}

describe("a directory is not a unit: the explain walk plans the same with and without directories", () => {
  it("on the synthetic model", () => {
    const model = withDirectories();
    expect(model.entities.filter(isDirectoryModule)).toHaveLength(3);
    const a = planned(model, "demo");
    const b = planned(stripDirectories(model), "demo");
    for (const name of Object.keys(b)) expect(a[name], name).toBe(b[name]);
    expect(JSON.parse(a["units"]!).modules).toEqual([MAIN, ORDER, REPO]);
  });

  it("on fixtures/typescript", () => {
    const model = readModelFileSync(fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url)));
    const a = planned(model, "fixtures/typescript");
    const b = planned(stripDirectories(model), "fixtures/typescript");
    for (const name of Object.keys(b)) expect(a[name], name).toBe(b[name]);
  });
});
