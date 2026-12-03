import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as analyzer from "../src/index.js";

/**
 * THE PACKAGE SURFACE. This file was `seams.test.ts` while M3 was being built
 * in slices: each seam threw `M3: <slice> fills this in`, and this suite proved
 * the throw, so an unimplemented slice could never be mistaken for an empty
 * result. All five slices have landed, so the seams are gone and the file now
 * guards the two things that outlast them:
 *
 *  1. THE BARREL IS THE API. Every stage of the pipeline is reachable from
 *     `@codegraph/analyzer` itself. A function that exists in `src/` but is not
 *     re-exported is not delivered, and the failure would otherwise only appear
 *     in a downstream package (`cli`, later `viz`).
 *  2. NO SEAM PLACEHOLDER SURVIVES IN SHIPPED SOURCE. This is the durable form
 *     of the old assertion: it used to check that a named seam still threw;
 *     it now checks that no seam is left anywhere, which also catches a slice
 *     that landed only halfway (one exported function still throwing) and any
 *     future seam that is committed and then forgotten.
 */

const SEAM_MARKER = "slice fills this in";

/** Every function the pipeline's stages are driven through, by stage. */
const PUBLIC_API = {
  order: ["compareIds", "sortIds", "sortedUnique", "compareEdges", "comparePairs"],
  load: ["loadModels", "loadDecodedModels", "isClean"],
  graph: ["buildGraph", "hasTrait", "entityName", "entityParent"],
  views: ["projectView", "composeViews", "makeView", "provenanceOnly", "includesEntity", "includesEdge"],
  // PLAN §28.3: the directory level — the definition, its lookup, its option check and its label.
  fold: [
    "foldGraph",
    "createFolder",
    "folderFor",
    "containingType",
    "containingModule",
    "containingDirectory",
    "isDirectoryModule",
    "checkFoldDepth",
    "foldLevelLabel",
  ],
  // PLAN §28.4 (M27c): what the views read of a directory, the navigator and the city alike.
  directories: ["labelUnderDirectory", "directoriesAbove", "directoryDepth", "directoryImportGraph", "directoryCoupling"],
  // PLAN §22.3: the selector vocabulary — one AST, a text and a JSON surface.
  selectors: ["parseTerm", "parseSelector", "formatTerm", "selectorToJson", "compileSelector", "SelectorError", "memberMatcher", "usesBoundaries", "checkBoundaryTerms"],
  // PLAN §25.2: boundary rules, applied; the forward slice on three inferences.
  boundaries: [
    "parseBoundaries",
    "parseBoundariesText",
    "BoundariesError",
    "ruleName",
    "parseRuleName",
    "applyBoundaries",
    "compareEntryRows",
    "entrySeeds",
    "reachFromEntries",
    "reach",
    "reachSteps",
    "dispatchSteps",
    "hierarchyOf",
  ],
  // BD-12: the ordered call tree behind an entry point, and its sequence diagram.
  flow: ["flows", "flowArguments", "flowLabel", "flowParticipant", "flowToMermaid", "flowUnder"],
  queries: [
    "importGraph",
    "typeDependencyGraph",
    "dependenciesOf",
    "dependentsOf",
    "neighboursOf",
  ],
  metrics: [
    "coupling",
    "couplingRow",
    "topByFanIn",
    "topByFanOut",
    "cycles",
    "selfLoopEdges",
    "feedbackArcSet",
  ],
  exports: [
    "toDot",
    "escapeDot",
    "toPlantUml",
    "escapePlantUmlLabel",
    "foldedGraphToCsv",
    "couplingToCsv",
    "cyclesToCsv",
    "foldedGraphToJson",
    "couplingToJson",
    "cyclesToJson",
    "toJsonString",
  ],
  // The analysis store's single `node:sqlite` load site (PLAN.md §9.3). It is
  // in the barrel for the reason stated above — and because tsup bundles only
  // what the entry reaches, so an unexported module would not ship at all.
  store: [
    "loadSqlite",
    "createSchema",
    "traitContributedKeys",
    "importModel",
    "storePathFor",
    "openStore",
    "readStoreRecords",
    "hydrateModel",
    "foldFromStore",
    "directoryModuleSql",
    "directoryModuleIds",
    "translateView",
    "diagnoseStore",
    "renderStoreIds",
    "storeLang",
    "createHelperViews",
    "statementShape",
    "queryStore",
  ],
  // The cross-graph queries: the declared graph joined with mined history, on
  // paths. The CLI's `history` reports call each of them.
  evolution: [
    "joinOnPaths",
    "fileDependencies",
    "hiddenCoupling",
    "deadWeight",
    "fileMeasures",
    "joinedHotspots",
    "crossModuleShare",
  ],
} as const;

/** Non-function exports that are part of the contract too. */
const PUBLIC_VALUES = [
  "FOLD_LEVELS",
  "identityView",
  "internalOnly",
  "declaredOnly",
  "SELECTOR_TERMS",
  "SELECTOR_ERROR_CODES",
  "BOUNDARY_TERMS",
  "UNCLASSIFIED_ENTRY",
  "BOUNDARIES_KIND",
  "STIMULUS_KINDS",
  "SYSTEM_KINDS",
  "EFFECTS",
  "ENTRY_LAYERS",
  "REACH_INFERENCES",
  "OUTBOUND_EDGE_KINDS",
  "FOLDED_GRAPH_ARTEFACT_KIND",
  "ARTEFACT_GENERATOR",
  "DB_VERSION",
  "SCHEMA_TABLES_SQL",
  "SCHEMA_INDEXES_SQL",
  "STORE_OPEN_OPTIONS",
  "META_KEYS",
  "ENTITY_KEY_STORAGE",
  "EDGE_KEY_STORAGE",
  "NODE_VIEW_SQL",
  "DEP_VIEW_SQL",
  "HELPER_VIEWS_SQL",
  "QUERY_STATEMENT_KEYWORDS",
  "HOTSPOT_FAMILIES",
  "DEFAULT_HOTSPOT_FAMILY",
] as const;

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = `${dir}/${name}`;
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("the analyzer's public API", () => {
  for (const [stage, names] of Object.entries(PUBLIC_API)) {
    it(`exports every ${stage} function from the barrel`, () => {
      for (const name of names) {
        expect(typeof (analyzer as Record<string, unknown>)[name], name).toBe("function");
      }
    });
  }

  it("exports the pipeline's public values", () => {
    for (const name of PUBLIC_VALUES) {
      expect((analyzer as Record<string, unknown>)[name], name).toBeDefined();
    }
  });

  it("has no seam placeholder left anywhere in src", () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      readFileSync(file, "utf8").includes(SEAM_MARKER),
    );
    expect(offenders).toEqual([]);
  });

  it("no longer exposes the M0 placeholder", () => {
    expect("ANALYZER_PACKAGE" in analyzer).toBe(false);
  });
});
