import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readModelFileSync, type Model } from "@codegraph/core";
import { buildGraph, loadModels, parseBoundaries, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { lower, parseReadings, print, type DomainModel, type LowerOptions, type Reading, type Readings } from "../src/index.js";
import { applyBoundaries, type EntryLayer } from "@codegraph/analyzer";
import { lower as lowerDataOp } from "@codegraph/dataop";
import { agreementViolations, closureViolations, lexicalViolations, realizationViolations } from "../src/properties.js";
import { scrambled } from "./scramble.js";
import { edge, field, lowered, method, moduleReading, operationReading, pkg, primitive, type, typeReading } from "./toy.js";

/**
 * THE DIRECTORY FOLD (PLAN.md §31.7, first row; §28.3): a domain module is the directory of its files, `depth`
 * directories below the root when given, through the analyzer's fold (`containingDirectory`). Where the
 * extractor writes no directory the fold changes nothing, to the byte.
 */

const FIXTURES_DIR = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const TS_BOUNDARIES = fileURLToPath(new URL("./typescript.boundaries.json", import.meta.url));
const modelOf = (fixture: string): Model => readModelFileSync(`${FIXTURES_DIR}${fixture}/expected/model.jsonl`);
const graphOf = (model: Model): CodeGraph => buildGraph(loadModels(model, { sources: ["fixture"] }).union);
const readingsOf = (fixture: string): Readings => parseReadings(JSON.parse(readFileSync(`${FIXTURES_DIR}${fixture}/readings.json`, "utf8")));
const tsBoundaries = parseBoundaries(JSON.parse(readFileSync(TS_BOUNDARIES, "utf8")));
const moduleNames = (model: DomainModel): string[] => model.contexts.flatMap((context) => context.modules.map((module) => module.name));

describe("a model with no directory entity (fixtures/java)", () => {
  const graph = graphOf(modelOf("java"));
  const readings = readingsOf("java");
  const atModule = print(lower(graph, readings));

  it("prints at level directory exactly what it prints at level module, at any depth", () => {
    expect(print(lower(graph, readings, { level: "directory" }))).toBe(atModule);
    expect(print(lower(graph, readings, { level: "directory", depth: 1 }))).toBe(atModule);
  });
});

describe.each([
  ["model.directory.domain", { level: "directory" } as LowerOptions],
  ["model.directory-depth-2.domain", { level: "directory", depth: 2 } as LowerOptions],
])("fixtures/typescript at level directory: %s", (snapshotName, fold) => {
  const model = modelOf("typescript");
  const graph = graphOf(model);
  const readings = readingsOf("typescript");
  const options: LowerOptions = { ...fold, boundaries: tsBoundaries };
  const domain = lower(graph, readings, options);
  const text = print(domain);
  const snapshot = `${FIXTURES_DIR}typescript/expected/${snapshotName}`;

  it("lowers to its committed snapshot", () => {
    if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(snapshot, text);
    expect(existsSync(snapshot), "write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test directory").toBe(true);
    expect(text).toBe(readFileSync(snapshot, "utf8"));
  });

  it("folds the files into their directories", () => {
    // `legacy`, `src/legacy` and `src/ui` hold nothing lowered (every type there is answered notDomain): not printed.
    const expected = fold.depth === 2 ? ["packages/order", "packages/pricing"] : ["packages/order/src", "packages/pricing/src"];
    expect(moduleNames(domain)).toEqual(expected);
  });

  it("holds the properties, and is deterministic", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(domain)).toEqual([]);
    expect(print(lower(graphOf(modelOf("typescript")), readingsOf("typescript"), options))).toBe(text);
    const inferred = new Set<EntryLayer>(["no caller", "concept"]);
    const rows = applyBoundaries(graph, tsBoundaries).entries.filter((row) => row.stimulus !== null);
    const dataop = lowerDataOp(graph, {
      entries: rows.filter((row) => !inferred.has(row.layer)).map((row) => row.entry),
      candidateEntries: rows.filter((row) => inferred.has(row.layer)).map((row) => row.entry),
    });
    expect(agreementViolations(domain, dataop, graph)).toEqual([]);
  });

  it("names come from names, never ids: scrambled ids print the same text", () => {
    const other = scrambled(model, readings);
    expect(print(lower(graphOf(other.model), other.readings, options))).toBe(text);
  });

  it("counts the folded modules that have no description: their directory has no reading", () => {
    expect(domain.summary.notLowered["folded module: its directory has no reading"]).toBe(moduleNames(domain).filter((name) => name !== "legacy-lib").length);
  });
});

// ---------------------------------------------------------------------------
// Two files of one directory, one at the root's level.
// ---------------------------------------------------------------------------
const SRC = "ts:src#dir";
const SALES = "ts:src%2Fsales#dir";
const A = "ts:src%2Fsales%2Fa.ts";
const B = "ts:src%2Fsales%2Fb.ts";
const BILL = "ts:src%2Fbilling.ts";

const tree = {
  lang: "ts",
  schemaVersion: "1.5.0",
  entities: [
    pkg(SRC, "src", { kind: "directory", definedIn: ["src/"] }),
    pkg(SALES, "src/sales", { kind: "directory", parent: SRC, definedIn: ["src/sales/"] }),
    pkg(A, "src/sales/a.ts", { kind: "module", parent: SALES, definedIn: ["src/sales/a.ts"] }),
    pkg(B, "src/sales/b.ts", { kind: "module", parent: SALES, definedIn: ["src/sales/b.ts"] }),
    pkg(BILL, "src/billing.ts", { kind: "module", parent: SRC, definedIn: ["src/billing.ts"] }),
    type(`${A}/Foo`, "Foo", A, { file: "src/sales/a.ts" }),
    field(`${A}/Foo.id`, "id", `${A}/Foo`, { kind: "property", typeExpr: primitive("string"), file: "src/sales/a.ts", line: 2 }),
    type(`${B}/Foo`, "Foo", B, { file: "src/sales/b.ts" }),
    method(`${B}/audit`, "audit", B, { kind: "function", receiver: false, file: "src/sales/b.ts", line: 5 }),
    type(`${BILL}/Invoice`, "Invoice", BILL, { file: "src/billing.ts" }),
  ],
  edges: [
    edge("import", BILL, A, { anchor: { file: "src/billing.ts", span: [1, 1] } }),
    edge("import", A, B, { anchor: { file: "src/sales/a.ts", span: [1, 1] } }),
  ],
};

const TREE: Readonly<Record<string, Reading>> = {
  [SALES]: { ...moduleReading({ description: "Selling." }), level: "directory" },
  [B]: moduleReading({ serviceKind: "applicationService", description: "The sales use cases." }),
  [`${A}/Foo`]: typeReading("entity", { identity: "id" }),
  [`${B}/Foo`]: typeReading("entity"),
  [`${B}/audit`]: operationReading({ name: "Audit", safe: true }),
  [`${BILL}/Invoice`]: typeReading("valueType"),
};

describe("a directory fold on a hand-built tree", () => {
  const atDirectory = lowered(tree, TREE, { level: "directory" });
  const atDepthOne = lowered(tree, TREE, { level: "directory", depth: 1 });

  it("names each folded module after its directory, described by the directory's reading when there is one", () => {
    expect(atDirectory.model.contexts[0]?.modules.map((module) => [module.name, module.description])).toEqual([
      ["src", undefined],
      ["src/sales", "Selling."],
    ]);
    expect(atDirectory.model.summary.notLowered["folded module: its directory has no reading"]).toBe(1);
    expect(atDirectory.text).toContain('module @"src/sales" :: "Selling." {');
  });

  it("keeps two files' elements of one name apart by their file, never by a name of its own", () => {
    const sales = atDirectory.model.contexts[0]?.modules.find((module) => module.name === "src/sales");
    expect(sales?.elements.map((element) => element.name).sort()).toEqual(["src/sales/a.ts.Foo", "src/sales/b.ts", "src/sales/b.ts.Foo"]);
    expect(atDirectory.text).toContain('entity @"src/sales/a.ts.Foo"');
    expect(closureViolations(atDirectory.text)).toEqual([]);
    expect(lexicalViolations(atDirectory.text)).toEqual([]);
  });

  it("rule 4 reads the file's serviceKind: the file forms one service inside its folded module", () => {
    expect(atDirectory.text).toMatch(/module @"src\/sales" :: "Selling\." \{[^]*application service @"src\/sales\/b\.ts" :: "The sales use cases\." \{[^]*audit\(\)/u);
  });

  it("folds the import graph the same way and drops a directory's dependency on itself", () => {
    const src = atDirectory.model.contexts[0]?.modules.find((module) => module.name === "src");
    expect(src?.dependsOn.map((item) => [item.target.name, item.evidence])).toEqual([["src/sales", { anchor: { file: "src/billing.ts", span: [1, 1] }, basis: "declared" }]]);
    const sales = atDirectory.model.contexts[0]?.modules.find((module) => module.name === "src/sales");
    expect(sales?.dependsOn).toEqual([]);
  });

  it("at depth 1 folds everything into the one directory below the root, with no dependency on itself", () => {
    expect(moduleNames(atDepthOne.model)).toEqual(["src"]);
    expect(atDepthOne.model.contexts[0]?.modules[0]?.dependsOn).toEqual([]);
    expect(realizationViolations(atDepthOne.model)).toEqual([]);
  });

  it("says in its header that its modules are directories", () => {
    expect(atDirectory.text).toContain("// modules: the directory of each file, the fold of PLAN.md §28.");
    expect(atDepthOne.text).toContain("// modules: the directory of each file, at most 1 below the root, the fold of PLAN.md §28.");
    expect(lowered(tree, TREE).text).not.toContain("// modules:");
  });

  it("refuses a depth at level module, and a depth that is not a whole number above 0", () => {
    expect(() => lowered(tree, TREE, { depth: 2 })).toThrow(/depth/u);
    expect(() => lowered(tree, TREE, { level: "directory", depth: 0 })).toThrow(/depth/u);
  });
});
