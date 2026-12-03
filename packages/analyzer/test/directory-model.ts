import fc from "fast-check";
import { SCHEMA_VERSION, type Edge, type Entity, type Model } from "@codegraph/core";

/**
 * Directory-shaped TypeScript models for the `directory` fold level (PLAN §28.3):
 * entities written the way the M27a extractor writes them, keyed by rendered
 * ids the encoder accepts (`ts:<path with %2F>[/symbol][#dir]`), so every model
 * here can also be imported into a store.
 */

const escape = (path: string): string => path.replaceAll("/", "%2F");

export const dirId = (path: string): string => `ts:${escape(path)}#dir`;
export const fileId = (path: string): string => `ts:${escape(path)}`;

const MODULE_TRAITS = ["TNamed", "TModule", "TWithChildren"];
const CLASS_TRAITS = ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"];
const INVOCABLE_TRAITS = ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TWithLocalVariables", "TWithInvocations", "TWithAccesses", "TChildOf", "TSourceAnchor"];

export function directory(path: string, parent?: string): Entity {
  return {
    id: dirId(path),
    kind: "directory",
    traits: parent === undefined ? MODULE_TRAITS : [...MODULE_TRAITS, "TChildOf"],
    name: path,
    isStub: false,
    definedIn: [`${path}/`],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

export function fileModule(path: string, parent?: string): Entity {
  return {
    id: fileId(path),
    kind: "module",
    traits: parent === undefined ? MODULE_TRAITS : [...MODULE_TRAITS, "TChildOf"],
    name: path,
    isStub: false,
    definedIn: [path],
    ...(parent === undefined ? {} : { parent }),
  } as unknown as Entity;
}

export function stubModule(name: string): Entity {
  return { id: fileId(name), kind: "module", traits: MODULE_TRAITS, name, isStub: true, definedIn: [] } as unknown as Entity;
}

export function cls(file: string, name: string, line = 3): Entity {
  return {
    id: `${fileId(file)}/${name}`,
    kind: "class",
    traits: CLASS_TRAITS,
    name,
    isStub: false,
    parent: fileId(file),
    anchor: { file, span: [line, line + 4] },
  } as unknown as Entity;
}

/** A method (`owner` = `Class`) or a function at the top of the file (`owner` undefined). */
export function invocable(file: string, name: string, owner?: string, line = 5): Entity {
  const symbol = owner === undefined ? name : `${owner}.${name}`;
  return {
    id: `${fileId(file)}/${symbol}`,
    kind: owner === undefined ? "function" : "method",
    traits: INVOCABLE_TRAITS,
    name,
    signature: `${name}()`,
    parent: owner === undefined ? fileId(file) : `${fileId(file)}/${owner}`,
    parameters: [],
    localVariables: [],
    anchor: { file, span: [line, line + 1] },
  } as unknown as Entity;
}

/** A function under a stub module: no anchor, as an extractor writes an external. */
export function stubFunction(module: string, name: string): Entity {
  return {
    id: `${fileId(module)}/${name}`,
    kind: "function",
    traits: ["TNamed", "TInvocable", "TChildOf"],
    name,
    signature: `${name}()`,
    parent: fileId(module),
  } as unknown as Entity;
}

export function dirEdge(
  kind: "import" | "invocation" | "reference",
  from: string,
  to: string,
  provenance: Edge["provenance"] = "declared",
  file = "x.ts",
  line = 1,
): Edge {
  return { edge: kind, from, to, provenance, anchor: { file, span: [line, line] } } as unknown as Edge;
}

export function tsModel(entities: readonly Entity[], edges: readonly Edge[]): Model {
  return {
    schemaVersion: SCHEMA_VERSION,
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [...entities],
    edges: [...edges],
  } as unknown as Model;
}

/**
 * A generated directory tree: directory `i` hangs under the root or under an
 * EARLIER directory (so the tree is acyclic and may hold directories with no
 * file), each file under the root or one directory, a class, a method and a
 * function per file, one stub module, and random edges between all of them.
 */
export interface TreeShape {
  /** Parent index per directory: -1 = the root, else a smaller index. */
  readonly dirs: readonly number[];
  /** Directory index per file: -1 = the root. */
  readonly files: readonly number[];
  readonly edges: readonly (readonly [number, number, boolean])[];
}

export const treeShapeArb: fc.Arbitrary<TreeShape> = fc
  .integer({ min: 0, max: 6 })
  .chain((dirCount) =>
    fc.record({
      dirs: fc.tuple(...Array.from({ length: dirCount }, (_, i) => fc.integer({ min: -1, max: i - 1 }))),
      files: fc.array(fc.integer({ min: -1, max: dirCount - 1 }), { minLength: 1, maxLength: 7 }),
      edges: fc.array(fc.tuple(fc.nat({ max: 60 }), fc.nat({ max: 60 }), fc.boolean()), { maxLength: 24 }),
    }),
  );

export function treeModel(shape: TreeShape): Model {
  const dirPaths: string[] = [];
  const entities: Entity[] = [];
  shape.dirs.forEach((parent, i) => {
    const path = parent === -1 ? `d${i}` : `${dirPaths[parent]}/d${i}`;
    dirPaths.push(path);
    entities.push(directory(path, parent === -1 ? undefined : dirId(dirPaths[parent]!)));
  });

  const files: string[] = [];
  const code: string[] = [];
  shape.files.forEach((dir, j) => {
    const path = dir === -1 ? `f${j}.ts` : `${dirPaths[dir]}/f${j}.ts`;
    files.push(fileId(path));
    const members = [cls(path, "C"), invocable(path, "m", "C"), invocable(path, "fn")];
    entities.push(fileModule(path, dir === -1 ? undefined : dirId(dirPaths[dir]!)), ...members);
    code.push(...members.map((member) => member.id));
  });
  entities.push(stubModule("ext"), stubFunction("ext", "x"));

  const pool = [...files, ...code, fileId("ext"), `${fileId("ext")}/x`];
  const seen = new Set<string>();
  const edges: Edge[] = [];
  for (const [a, b, derived] of shape.edges) {
    const from = pool[a % pool.length]!;
    const to = pool[b % pool.length]!;
    const kind = files.includes(from) && files.includes(to) ? "import" : "invocation";
    // One edge per (kind, from, to, provenance): the store keys an edge by it.
    const key = `${kind} ${from} ${to} ${derived}`;
    if (from === to || seen.has(key)) continue;
    seen.add(key);
    edges.push(dirEdge(kind, from, to, derived ? "derived" : "declared", "x.ts", edges.length + 1));
  }
  return tsModel(entities, edges);
}
