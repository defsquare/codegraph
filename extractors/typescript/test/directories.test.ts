import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extract } from "../src/extraction.js";
import { VERSION } from "../src/main.js";
import { keyIndex, renderKey, type Key } from "../src/model/keys.js";
import type { Entity, Model } from "../src/model/model.js";
import { encode, encodeToString } from "../src/model/writer.js";
import { Progress } from "../src/progress.js";
import { extractFixture } from "./harness.js";

/**
 * M27 (PLAN §28.1): every directory between the model root and a corpus file
 * is a `directory` entity keyed `(<path>, "", "dir")`, its path a file-table
 * row ending in `/`; a corpus file's module is its child. Read off the file
 * system, never off a name: stubs, ambient and external modules stay flat.
 */
const scratch = mkdtempSync(join(tmpdir(), "codegraph-ts-directories-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function corpus(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function extractAt(root: string): Model {
  return extract(
    { sources: ["."], cwd: root, repository: undefined, tsconfig: undefined, allowJs: false, ignoreNodeModules: false },
    Progress.silent(),
    VERSION,
  ).model;
}

const dirKey = (path: string): Key => ({ module: path.replaceAll("/", "%2F"), symbol: "", disambiguator: "dir" });

/** Lines of one kind, parsed. */
function records(lines: readonly string[], t: string): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((record) => record["t"] === t);
}

describe("the writer: a directory names itself (contract 1.4.0)", () => {
  // A directory `assets`, the stub an unresolved `import "assets"` makes, a
  // file below the directory and a nameless function at the file's top level.
  const file: Key = { module: "assets%2Flogo.ts", symbol: "" };
  const nameless: Key = { module: "assets%2Flogo.ts", symbol: "", disambiguator: "3:1" };
  const stub: Key = { module: "assets", symbol: "" };
  const model: Model = {
    lang: "ts",
    extractor: { name: "codegraph-typescript", version: "0" },
    root: ".",
    entities: [
      { key: stub, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "assets", isStub: true, definedIn: [] },
      { key: dirKey("assets"), kind: "directory", traits: ["TNamed", "TModule", "TWithChildren"], name: "assets", isStub: false, definedIn: ["assets/"] },
      {
        key: file,
        kind: "module",
        traits: ["TNamed", "TModule", "TWithChildren", "TChildOf", "TSourceAnchor"],
        name: "assets/logo.ts",
        isStub: false,
        parent: dirKey("assets"),
        definedIn: ["assets/logo.ts"],
        anchor: { file: "assets/logo.ts", span: [1, 3] },
      },
      { key: nameless, kind: "arrowFunction", traits: ["TChildOf", "TInvocable", "TSourceAnchor"], parent: file, anchor: { file: "assets/logo.ts", span: [3, 3] } },
    ],
    edges: [],
  };
  const out = [...encode(model)];
  const entities = records(out, "e");

  // MM-10 arrived in 1.4.0; a later, additive step keeps it (1.5.0: MM-11).
  it("writes schema version 1.4.0 or later", () => {
    const [major, minor] = (JSON.parse(out[0] as string).schemaVersion as string).split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(4);
  });

  it("interns the directory's path with a trailing slash, before the files below it", () => {
    expect(records(out, "f")).toEqual([
      { t: "f", i: 0, path: "assets/" },
      { t: "f", i: 1, path: "assets/logo.ts" },
    ]);
  });

  it("writes the directory beside the stub of the same path: two records, each its own module", () => {
    expect(entities.map((record) => [record["i"], record["m"], record["s"], record["d"]])).toEqual([
      [0, 0, "assets", undefined],
      [1, 1, "assets", "dir"],
      [2, 2, "assets%2Flogo.ts", undefined],
      [3, 2, "", "3:1"],
    ]);
    expect(out[2 + 2]).toBe('{"t":"e","i":1,"k":1,"tr":[3,2,5],"m":1,"s":"assets","d":"dir","name":"assets","isStub":false,"definedIn":[0]}');
    expect(entities[2]?.["parent"]).toBe(1);
  });
});

describe("directories of a small corpus", () => {
  const root = corpus("small", {
    "root.ts": 'import "assets";\nimport { x } from "lodash";\nexport const r = x;\nexport const m = Math.max(1, 2);\n',
    "assets/logo.ts": "export const logo = 1;\n",
    "deep/only/sub/leaf.ts": 'import { r } from "../../../root.js";\nexport const leaf = r;\n',
    "types/ambient.d.ts": 'declare module "ambient-x" {\n  export const y: number;\n}\n',
  });
  const model = extractAt(root);
  const byIndex = new Map(model.entities.map((entity) => [keyIndex(entity.key), entity]));
  const get = (key: Key): Entity | undefined => byIndex.get(keyIndex(key));
  const directories = model.entities.filter((entity) => entity.kind === "directory");

  it("makes one entity per directory between the root and a corpus file, the ones holding only directories included", () => {
    expect(directories.map((entity) => entity.name).sort()).toEqual(["assets", "deep", "deep/only", "deep/only/sub", "types"]);
    for (const directory of directories) {
      const path = directory.name as string;
      expect(directory.key).toEqual(dirKey(path));
      expect(directory.traits).toEqual(path.includes("/") ? ["TNamed", "TModule", "TWithChildren", "TChildOf"] : ["TNamed", "TModule", "TWithChildren"]);
      expect(directory.isStub).toBe(false);
      expect(directory.definedIn).toEqual([`${path}/`]);
      expect(directory.anchor).toBeUndefined();
      expect(directory.metrics).toBeUndefined();
      expect(directory.space).toBeUndefined();
      expect(directory.parent).toEqual(path.includes("/") ? dirKey(path.slice(0, path.lastIndexOf("/"))) : undefined);
    }
  });

  it("parents every corpus file module below the root by its directory, a chain of exactly its depth", () => {
    const files = model.entities.filter((entity) => entity.kind === "module" && entity.isStub === false && entity.anchor?.file === entity.name);
    expect(files.map((entity) => entity.name).sort()).toEqual(["assets/logo.ts", "deep/only/sub/leaf.ts", "root.ts", "types/ambient.d.ts"]);
    for (const file of files) {
      const path = file.name as string;
      const depth = path.split("/").length - 1;
      if (depth === 0) {
        expect(file.parent).toBeUndefined();
        expect(file.traits).not.toContain("TChildOf");
        continue;
      }
      expect(file.parent).toEqual(dirKey(path.slice(0, path.lastIndexOf("/"))));
      expect(file.traits).toContain("TChildOf");
      let at: Entity | undefined = file;
      let steps = 0;
      while (at?.parent !== undefined) {
        at = get(at.parent);
        expect(at?.kind).toBe("directory");
        steps += 1;
      }
      expect(steps).toBe(depth);
    }
  });

  it("makes no entity for the root", () => {
    expect(model.entities.filter((entity) => entity.key.disambiguator === "dir" && !directories.includes(entity))).toEqual([]);
    expect(directories.some((entity) => entity.name === "" || entity.name === ".")).toBe(false);
  });

  it("leaves stub, ambient, lib and package modules flat", () => {
    const flat = model.entities.filter((entity) => entity.kind === "module" && entity.anchor?.file !== entity.name);
    expect(flat.map((entity) => renderKey(entity.key)).sort()).toEqual(["ts:<lib>", "ts:ambient-x", "ts:assets", "ts:lodash"]);
    for (const entity of flat) {
      expect(entity.parent).toBeUndefined();
      expect(entity.traits).not.toContain("TChildOf");
    }
  });

  it("writes a directory and the stub of an import named like it as two entities, each its own module", () => {
    const out = encodeToString(model).split("\n").filter((line) => line !== "");
    const named = records(out, "e").filter((record) => record["s"] === "assets");
    expect(named.map((record) => [record["m"] === record["i"], record["d"], record["isStub"]])).toEqual([
      [true, undefined, true],
      [true, "dir", false],
    ]);
  });

  it("gives each directory one file-table row ending in `/`, which no anchor names", () => {
    const out = encodeToString(model).split("\n").filter((line) => line !== "");
    const rows = new Map(records(out, "f").map((record) => [record["i"] as number, record["path"] as string]));
    const directoryRows = new Set([...rows].filter(([, path]) => path.endsWith("/")).map(([index]) => index));
    expect(directoryRows.size).toBe(directories.length);
    const named: number[] = [];
    for (const record of [...records(out, "e"), ...records(out, "x")]) {
      if (Array.isArray(record["anchor"])) named.push(record["anchor"][0] as number);
      if (typeof record["sourceFile"] === "number") named.push(record["sourceFile"]);
      for (const construct of (record["under"] as { anchor: number[] }[] | undefined) ?? []) named.push(construct.anchor[0] as number);
      if (record["d"] === "dir") {
        expect(record["definedIn"]).toHaveLength(1);
        expect(directoryRows.has((record["definedIn"] as number[])[0] as number)).toBe(true);
      }
    }
    expect(named.filter((index) => directoryRows.has(index))).toEqual([]);
  });

  it("writes the same bytes twice", () => {
    expect(encodeToString(extractAt(root))).toBe(encodeToString(model));
  });
});

describe("directories of the fixture", () => {
  const { model } = extractFixture();

  it("are the eight directories of fixtures/typescript/src, counted by hand", () => {
    expect(
      model.entities
        .filter((entity) => entity.kind === "directory")
        .map((entity) => entity.name)
        .sort(),
    ).toEqual([
      "legacy",
      "packages",
      "packages/order",
      "packages/order/src",
      "packages/order/src/legacy",
      "packages/order/src/ui",
      "packages/pricing",
      "packages/pricing/src",
    ]);
  });

  it("parent every corpus file module (the fixture has none at its root)", () => {
    const files = model.entities.filter((entity) => entity.kind === "module" && entity.isStub === false && entity.anchor?.file === entity.name);
    expect(files.length).toBe(24);
    for (const file of files) {
      const path = file.name as string;
      expect(file.parent).toEqual(dirKey(path.slice(0, path.lastIndexOf("/"))));
    }
  });
});
