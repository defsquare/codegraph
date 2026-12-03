import type { DepRow, NavigatorModel, NavNode } from "@codegraph/navigator";
import type { VocabularyArtifact, VocabularyScope } from "@codegraph/vocabulary";

/**
 * A hand-built artifact — the UI's own unit tests must not depend on the
 * builder running, only on the artifact CONTRACT.
 *
 *   p (module)
 *     A (type)         m() operation, f attribute
 *     C (type)         n() operation
 */
export function artifact(): NavigatorModel {
  const nodes: NavNode[] = [
    { name: "p", id: "java:p/p", kind: "package", category: "module", isStub: false, children: [1, 4] },
    {
      name: "A",
      id: "java:p/A",
      kind: "class",
      category: "type",
      isStub: false,
      parent: 0,
      children: [2, 3],
      metrics: { fanIn: 0, fanOut: 1, instability: 1 },
    },
    { name: "m", kind: "method", category: "operation", isStub: false, parent: 1, children: [], signature: "m()" },
    { name: "f", kind: "attribute", category: "attribute", isStub: false, parent: 1, children: [] },
    {
      name: "C",
      id: "java:p/C",
      kind: "class",
      category: "type",
      isStub: false,
      parent: 0,
      children: [5],
      metrics: { fanIn: 1, fanOut: 0, instability: 0 },
    },
    { name: "n", kind: "method", category: "operation", isStub: false, parent: 4, children: [], signature: "n()" },
  ];
  const deps: DepRow[] = [
    { role: "invokes", from: 1, to: 4, member: 2, toMember: 5, provenance: "declared", anchor: [0, 3, 3] },
    { role: "fieldType", from: 1, to: 4, member: 3, provenance: "declared", anchor: [0, 1, 1] },
    { role: "typeReference", from: 1, to: 4, provenance: "derived", anchor: [0, 2, 2] },
  ];
  return {
    kind: "codegraph.navigator/1",
    generatedBy: "@codegraph/navigator",
    view: { name: "all", filters: [] },
    corpus: { name: "toy", roots: ["toy"] },
    files: ["A.java"],
    nodes,
    roots: [0],
    deps,
    diagnostics: { selfDeps: 0, droppedDeps: 0 },
  };
}

const ROLES = { module: 0, type: 0, operation: 0, attribute: 0, parameter: 0, local: 0, other: 0 };

function scope(
  level: VocabularyScope["level"],
  name: string,
  terms: VocabularyScope["terms"],
  extra: { id?: string; kind?: string; parent?: number } = {},
): VocabularyScope {
  return {
    level,
    ...extra,
    name,
    entities: terms.length,
    roles: ROLES,
    skipped: { unnamed: 0, conventional: 0, numeric: 0 },
    distinct: terms.length,
    distinctDomain: 0,
    weight: terms.reduce((sum, row) => sum + row[1], 0),
    occurrences: terms.reduce((sum, row) => sum + row[2], 0),
    terms,
  };
}

/**
 * The words of the toy above, by hand — the CONTRACT again, not the builder:
 * the corpus, module p, types A and C, with the navigator's ids.
 */
export function vocabularyArtifact(): VocabularyArtifact {
  return {
    kind: "codegraph.vocabulary/1",
    generatedBy: "@codegraph/vocabulary",
    view: { name: "all", filters: [] },
    corpus: { name: "toy", roots: ["toy"] },
    langs: ["java"],
    weights: { module: 8, type: 8, operation: 3, attribute: 4, parameter: 1, local: 1, other: 1, qualifier: 1 },
    classes: ["domain", "technical", "keyword", "short"],
    technical: { words: 138, sha256: "4f34e69f52f5".padEnd(64, "0") },
    terms: [
      { text: "account", class: "domain", modules: 1, types: 1, exclusive: 1 },
      { text: "get", class: "technical", modules: 1, types: 1, exclusive: 1 },
      { text: "new", class: "keyword", modules: 1, types: 1, exclusive: 1 },
      { text: "order", class: "domain", modules: 1, types: 2, exclusive: 1 },
      { text: "x", class: "short", modules: 1, types: 1, exclusive: 1 },
    ],
    scopes: [
      scope("corpus", "toy", [[3, 19, 3, 3], [0, 8, 1, 1], [1, 3, 1, 1], [2, 1, 1, 1], [4, 1, 1, 1]]),
      scope("module", "p", [[3, 19, 3, 3], [0, 8, 1, 1], [1, 3, 1, 1], [2, 1, 1, 1], [4, 1, 1, 1]], { id: "java:p/p", kind: "package", parent: 0 }),
      scope("type", "A", [[3, 11, 2, 2], [1, 3, 1, 1], [4, 1, 1, 1]], { id: "java:p/A", kind: "class", parent: 1 }),
      scope("type", "C", [[0, 8, 1, 1], [3, 8, 1, 1], [2, 1, 1, 1]], { id: "java:p/C", kind: "class", parent: 1 }),
    ],
    diagnostics: { unplaced: [], withoutLexicon: [] },
  };
}

const dir = (
  name: string,
  children: readonly number[],
  extra: Partial<NavNode> = {},
): NavNode => ({ name, id: `ts:${encodeURIComponent(name)}#dir`, kind: "directory", category: "module", isStub: false, isDirectory: true, children, ...extra });
const file = (name: string, children: readonly number[], extra: Partial<NavNode> = {}): NavNode => ({
  name, id: `ts:${encodeURIComponent(name)}`, kind: "module", category: "module", isStub: false, children, ...extra,
});
const type = (name: string, parent: number): NavNode => ({
  name, id: `ts:x/${name}`, kind: "class", category: "type", isStub: false, parent, children: [],
});

/**
 * A model with DIRECTORIES, shaped like the TypeScript fixture (M27): the
 * corpus's files hang under their directory, two root files and one stub
 * stand under none. Depths on the `parent` chain: legacy 1, packages 1,
 * packages/order 2, packages/order/src 3, packages/order/src/legacy 4,
 * packages/pricing 2, packages/pricing/src 3.
 *
 *    0 @megacorp/ledger        stub module
 *    1 index.d.ts               root file
 *    2 index.ts                 root file
 *    3 legacy/                  4 legacy/acme.ts › 5 Acme
 *    6 packages/
 *      7 order/ › 8 src/        9 legacy/ › 10 list.ts
 *                              11 money.ts › 12 Money
 *                              13 order.ts › 14 Order
 *     15 pricing/ › 16 src/    17 index.ts › 18 Price
 */
export function directoryArtifact(): NavigatorModel {
  const nodes: NavNode[] = [
    { name: "@megacorp/ledger", id: "ts:%40megacorp%2Fledger", kind: "module", category: "module", isStub: true, children: [] },
    file("index.d.ts", []),
    file("index.ts", [], { metrics: { fanIn: 0, fanOut: 1, instability: 1 } }),
    dir("legacy", [4], { metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    file("legacy/acme.ts", [5], { parent: 3, label: "acme.ts", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    type("Acme", 4),
    dir("packages", [7, 15], { metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    dir("packages/order", [8], { parent: 6, label: "order", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    dir("packages/order/src", [9, 11, 13], { parent: 7, label: "src", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    dir("packages/order/src/legacy", [10], { parent: 8, label: "legacy", metrics: { fanIn: 0, fanOut: 1, instability: 1 } }),
    file("packages/order/src/legacy/list.ts", [], { parent: 9, label: "list.ts", metrics: { fanIn: 0, fanOut: 1, instability: 1 } }),
    file("packages/order/src/money.ts", [12], { parent: 8, label: "money.ts", metrics: { fanIn: 1, fanOut: 0, instability: 0 } }),
    type("Money", 11),
    file("packages/order/src/order.ts", [14], { parent: 8, label: "order.ts", metrics: { fanIn: 2, fanOut: 2, instability: 0.5 } }),
    type("Order", 13),
    dir("packages/pricing", [16], { parent: 6, label: "pricing", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    dir("packages/pricing/src", [17], { parent: 15, label: "src", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    file("packages/pricing/src/index.ts", [18], { parent: 16, label: "index.ts", metrics: { fanIn: 1, fanOut: 1, instability: 0.5 } }),
    type("Price", 17),
  ];
  const deps: DepRow[] = [
    { role: "import", from: 13, to: 11, provenance: "declared", anchor: [0, 1, 1] },
    { role: "typeReference", from: 14, to: 12, provenance: "declared", anchor: [0, 5, 5] },
    { role: "import", from: 13, to: 17, provenance: "declared", anchor: [0, 2, 2] },
    { role: "invokes", from: 14, to: 18, provenance: "derived", anchor: [0, 6, 6] },
    { role: "import", from: 10, to: 13, provenance: "declared", anchor: [1, 1, 1] },
    { role: "import", from: 4, to: 0, provenance: "declared", anchor: [2, 1, 1] },
    { role: "import", from: 2, to: 13, provenance: "declared", anchor: [3, 1, 1] },
    { role: "import", from: 17, to: 4, provenance: "declared", anchor: [4, 1, 1] },
  ];
  return {
    kind: "codegraph.navigator/1",
    generatedBy: "@codegraph/navigator",
    view: { name: "all", filters: [] },
    corpus: { name: "dirs", roots: ["dirs"] },
    files: [
      "packages/order/src/order.ts",
      "packages/order/src/legacy/list.ts",
      "legacy/acme.ts",
      "index.ts",
      "packages/pricing/src/index.ts",
    ],
    nodes,
    // The builder's order: a directory before its siblings that are none.
    roots: [3, 6, 0, 1, 2],
    deps,
    reports: {
      cycles: [
        { level: "module", components: [], tangle: { feedbackEdgeCount: 0, feedbackWeight: 0, cyclicWeight: 0, metric: 0 } },
        { level: "type", components: [], tangle: { feedbackEdgeCount: 0, feedbackWeight: 0, cyclicWeight: 0, metric: 0 } },
        { level: "directory", components: [], tangle: { feedbackEdgeCount: 0, feedbackWeight: 0, cyclicWeight: 0, metric: 0 } },
      ],
    },
    diagnostics: { selfDeps: 0, droppedDeps: 0 },
  };
}
