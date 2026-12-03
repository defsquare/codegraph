import { fileURLToPath } from "node:url";
import { readModelFileSync, SCHEMA_VERSION, type Edge, type Entity, type Model } from "@codegraph/core";
import { buildGraph, isDirectoryModule, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { formatSummary, lower, print } from "../src/index.js";

/**
 * M27a (PLAN §28.3): a directory module — a module whose `definedIn` names a
 * directory row — lowers to nothing. Adding directories to a model changes no
 * line of the `.dataop` text and no count of its summary.
 *
 *   src/ → domain/ → order.ts (class Order { total(); id }, function price())
 *        → infra/  → repo.ts  (class Repo { save() })
 *   main.ts at the root, lodash a stub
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
const property = (id: string, name: string, parent: string, at: string, line: number): Entity =>
  ({ id, kind: "property", traits: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor"], name, parent, anchor: { file: at, span: [line, line] } }) as unknown as Entity;
const edge = (kind: string, from: string, to: string, at: string, line: number, extra: object = {}): Edge =>
  ({ edge: kind, from, to, provenance: "declared", anchor: { file: at, span: [line, line] }, ...extra }) as unknown as Edge;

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
      property(`${ORDER}/Order.id`, "id", `${ORDER}/Order`, O, 6),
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
      edge("import", MAIN, REPO, "main.ts", 1),
      edge("import", MAIN, LODASH, "main.ts", 2),
      edge("invocation", `${ORDER}/Order.total`, `${ORDER}/price`, O, 5),
      edge("access", `${ORDER}/Order.total`, `${ORDER}/Order.id`, O, 5, { isRead: true, isWrite: false }),
      edge("invocation", `${REPO}/Repo.save`, `${ORDER}/Order.total`, R, 5),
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

const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["demo"] }).union);

function bothWays(model: Model): { withDirs: string; stripped: string; summaries: [string, string] } {
  const a = lower(graphOf(model));
  const b = lower(graphOf(stripDirectories(model)));
  return { withDirs: print(a), stripped: print(b), summaries: [formatSummary(a.summary).join("\n"), formatSummary(b.summary).join("\n")] };
}

describe("a directory module lowers to nothing", () => {
  it("the synthetic model: the same .dataop text and summary with and without its directories", () => {
    const model = withDirectories();
    expect(model.entities.filter(isDirectoryModule)).toHaveLength(3);
    const { withDirs, stripped, summaries } = bothWays(model);
    expect(withDirs).toBe(stripped);
    expect(summaries[0]).toBe(summaries[1]);
    expect(withDirs).not.toContain("src/domain\"");
  });

  it("fixtures/typescript: the same .dataop text with and without its directories", () => {
    const model = readModelFileSync(fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url)));
    const { withDirs, stripped, summaries } = bothWays(model);
    expect(withDirs).toBe(stripped);
    expect(summaries[0]).toBe(summaries[1]);
  });
});
