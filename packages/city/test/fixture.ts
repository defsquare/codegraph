import { fileURLToPath } from "node:url";
import { readModelFileSync, type Edge, type Entity, type Model } from "@codegraph/core";
import { buildGraph, isDirectoryModule, loadModels, type CodeGraph } from "@codegraph/analyzer";

/**
 * The committed M2 snapshot: real Spoon output over `fixtures/java/src`. A city
 * built from a hand-written toy proves the arithmetic; a city built from this
 * proves the transform survives what an extractor actually emits.
 */
const FIXTURE = fileURLToPath(
  new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url),
);

export function javaGraph(): CodeGraph {
  const model = readModelFileSync(FIXTURE);
  return buildGraph(loadModels(model, { sources: ["fixtures/java"] }).union);
}

/** The committed M12 snapshot: real Roslyn output over `fixtures/csharp/src`. */
const CSHARP_FIXTURE = fileURLToPath(
  new URL("../../../fixtures/csharp/expected/model.jsonl", import.meta.url),
);

export function csharpGraph(): CodeGraph {
  const model = readModelFileSync(CSHARP_FIXTURE);
  return buildGraph(loadModels(model, { sources: ["fixtures/csharp"] }).union);
}

/** The committed M13 snapshot: real compiler-API output over `fixtures/typescript/src`. */
const TYPESCRIPT_FIXTURE = fileURLToPath(
  new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url),
);

export function typescriptGraph(): CodeGraph {
  return graphOfTypescript(typescriptModel());
}

export function typescriptModel(): Model {
  return readModelFileSync(TYPESCRIPT_FIXTURE);
}

export function graphOfTypescript(model: Model): CodeGraph {
  return buildGraph(loadModels(model, { sources: ["fixtures/typescript"] }).union);
}

/**
 * The model as it was before M27a: every directory module removed, and a file
 * that stood in one loses `parent` and `TChildOf` (the analyzer's
 * `directory-readers.test.ts` strips the same way).
 */
export function stripDirectories(model: Model): Model {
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

/** The committed M15 snapshot: real parser-as-library output over `fixtures/elixir/src`. */
const ELIXIR_FIXTURE = fileURLToPath(
  new URL("../../../fixtures/elixir/expected/model.jsonl", import.meta.url),
);

export function elixirGraph(): CodeGraph {
  return graphOfElixir(elixirModel());
}

export function elixirModel(): Model {
  return readModelFileSync(ELIXIR_FIXTURE);
}

export function graphOfElixir(model: Model): CodeGraph {
  return buildGraph(loadModels(model, { sources: ["fixtures/elixir"] }).union);
}

/** The committed M18 snapshot: real Prism output over `fixtures/ruby/src`. */
const RUBY_FIXTURE = fileURLToPath(
  new URL("../../../fixtures/ruby/expected/model.jsonl", import.meta.url),
);

export function rubyGraph(): CodeGraph {
  const model = readModelFileSync(RUBY_FIXTURE);
  return buildGraph(loadModels(model, { sources: ["fixtures/ruby"] }).union);
}

/** The committed M22 snapshot: real Ruff-parser output over `fixtures/python/src`. */
const PYTHON_FIXTURE = fileURLToPath(
  new URL("../../../fixtures/python/expected/model.jsonl", import.meta.url),
);

export function pythonGraph(): CodeGraph {
  return graphOfPython(pythonModel());
}

export function pythonModel(): Model {
  return readModelFileSync(PYTHON_FIXTURE);
}

export function graphOfPython(model: Model): CodeGraph {
  return buildGraph(loadModels(model, { sources: ["fixtures/python"] }).union);
}

export function graphOf(entities: readonly Entity[], edges: readonly Edge[] = []): CodeGraph {
  const model: Model = {
    schemaVersion: "1.0.0",
    lang: "java",
    extractor: { name: "test", version: "0.0.0" },
    root: "test",
    entities: [...entities],
    edges: [...edges],
  };
  return buildGraph(loadModels(model, { sources: ["toy"] }).union);
}

/** Several models under one union — for corpus-name tests over multiple roots. */
export function graphOfModels(
  parts: readonly {
    root: string;
    entities: readonly Entity[];
    edges?: readonly Edge[];
    repository?: Model["repository"];
  }[],
): CodeGraph {
  const models: Model[] = parts.map((part) => ({
    schemaVersion: "1.0.0",
    lang: "java",
    extractor: { name: "test", version: "0.0.0" },
    root: part.root,
    ...(part.repository === undefined ? {} : { repository: part.repository }),
    entities: [...part.entities],
    edges: [...(part.edges ?? [])],
  }));
  return buildGraph(loadModels(models, { sources: models.map((_, i) => `toy${i}`) }).union);
}

export function pkg(id: string, isStub = false, parent?: string): Entity {
  return {
    id,
    kind: "package",
    traits:
      parent === undefined
        ? ["TNamed", "TWithChildren", "TModule"]
        : ["TNamed", "TWithChildren", "TModule", "TChildOf"],
    name: id,
    isStub,
    ...(parent === undefined ? {} : { parent }),
    definedIn: isStub ? [] : ["T.java"],
  } as Entity;
}

/** A directory module as M27a writes one: its one `definedIn` row ends with `/`. */
export function directory(id: string, path: string, parent?: string, isStub = false): Entity {
  return {
    id,
    kind: "directory",
    traits: ["TNamed", "TModule", "TWithChildren", ...(parent === undefined ? [] : ["TChildOf"])],
    name: path.slice(0, -1),
    isStub,
    definedIn: [path],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

/** A file module, the module of every TypeScript file; `parent` is its directory. */
export function file(id: string, path: string, parent?: string): Entity {
  return {
    id,
    kind: "module",
    traits: ["TNamed", "TModule", "TWithChildren", ...(parent === undefined ? [] : ["TChildOf"])],
    name: path,
    isStub: false,
    definedIn: [path],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

/**
 * A type with a real anchor, because `loc` is measured from it. `lines` is the
 * span length the metric must read back.
 */
export function type(
  id: string,
  parent: string,
  lines: number,
  extra: Record<string, unknown> = {},
): Entity {
  return {
    id,
    kind: "class",
    traits: ["TNamed", "TChildOf", "TWithChildren", "TType", "TSourceAnchor"],
    name: id,
    isStub: false,
    parent,
    anchor: { file: `${id}.java`, span: [1, lines] as [number, number] },
    ...extra,
  } as Entity;
}

export function stubType(id: string, parent: string): Entity {
  return {
    id,
    kind: "class",
    traits: ["TNamed", "TChildOf", "TType"],
    name: id,
    isStub: true,
    parent,
  } as Entity;
}

/**
 * A method, optionally carrying an extractor-supplied measurement such as
 * `cyclomatic` — the loose-key hook `sum:<key>` reads.
 */
export function method(id: string, parent: string, extra: Record<string, unknown> = {}): Entity {
  return {
    id,
    kind: "method",
    traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations"],
    name: id,
    signature: id,
    parent,
    ...extra,
  } as Entity;
}

export function param(id: string, parent: string): Entity {
  return {
    id,
    kind: "parameter",
    traits: ["TNamed", "TChildOf", "TTypedEntity"],
    name: id,
    parent,
  } as Entity;
}

export function field(id: string, parent: string, extra: Record<string, unknown> = {}): Entity {
  return {
    id,
    kind: "attribute",
    traits: ["TNamed", "TChildOf", "TStructural"],
    name: id,
    parent,
    ...extra,
  } as Entity;
}

const ANCHOR = { file: "T.java", span: [1, 1] as [number, number] };

export function edge(
  kind: Edge["edge"],
  from: string,
  to: string,
  provenance: Edge["provenance"] = "declared",
): Edge {
  // An annotationUse always carries its (possibly empty) argument list (§1.6).
  return {
    edge: kind,
    from,
    to,
    provenance,
    anchor: ANCHOR,
    ...(kind === "annotationUse" ? { arguments: [] } : {}),
  } as Edge;
}
