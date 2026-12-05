import { describe, expect, it } from "vitest";
import { CONTEXTS_KIND, ContextsError, formatSummary, parseContexts, type ContextDecl, type DomainModel, type Reading } from "../src/index.js";
import { closureViolations, lexicalViolations, realizationViolations } from "../src/properties.js";
import { edge, field, lowered, moduleReading, pkg, primitive, type, typeReading } from "./toy.js";

/**
 * THE CONTEXTS FILE APPLIED (PLAN.md §31.8, DM-24, DM-25): every module in one
 * context; the map's position read off the folded import graph, its pattern
 * off the file; the two findings about contexts, each from a graph written to
 * produce it.
 */

const ORDER = "java:com.acme.order";
const PRICING = "java:com.acme.pricing";
const BILLING = "java:com.acme.billing";
const SHIPPING = "java:com.acme.shipping";

const at = (file: string, line: number): { anchor: { file: string; span: [number, number] } } => ({ anchor: { file, span: [line, line] } });

/**
 * Four packages, one entity each. Imports: order → pricing (one way), order ⇄ billing (both ways), shipping → order
 * (one way). Pricing and shipping import nothing of each other.
 */
const corpus = {
  entities: [
    pkg(ORDER, "com.acme.order"),
    pkg(PRICING, "com.acme.pricing"),
    pkg(BILLING, "com.acme.billing"),
    pkg(SHIPPING, "com.acme.shipping"),
    ...(
      [
        [ORDER, "Order", "Order.java"],
        [PRICING, "Price", "Price.java"],
        [BILLING, "Invoice", "Invoice.java"],
        [SHIPPING, "Parcel", "Parcel.java"],
      ] as const
    ).flatMap(([module, name, file]) => [
      type(`${module}/${name}`, name as string, module as string, { file }),
      field(`${module}/${name}.id`, "id", `${module}/${name}`, { typeExpr: primitive("long"), file, line: 2 }),
    ]),
  ],
  edges: [
    edge("import", `${ORDER}/Order`, `${PRICING}/Price`, at("Order.java", 3)),
    edge("import", `${ORDER}/Order`, `${BILLING}/Invoice`, at("Order.java", 4)),
    edge("import", `${BILLING}/Invoice`, `${ORDER}/Order`, at("Invoice.java", 3)),
    edge("import", `${SHIPPING}/Parcel`, `${ORDER}/Order`, at("Parcel.java", 3)),
  ],
};

const READINGS: Readonly<Record<string, Reading>> = {
  [ORDER]: moduleReading({ description: "Orders." }),
  [`${ORDER}/Order`]: typeReading("aggregate", { identity: "id" }),
  [`${PRICING}/Price`]: typeReading("valueType"),
  [`${BILLING}/Invoice`]: typeReading("entity", { identity: "id" }),
  [`${SHIPPING}/Parcel`]: typeReading("entity", { identity: "id" }),
};

const FOUR = {
  Ordering: { shortname: "ORD", modules: ["com.acme.order"] },
  Pricing: { modules: ["com.acme.pricing"] },
  Billing: { modules: ["com.acme.billing"] },
  Shipping: { modules: ["com.acme.shipping"] },
};

const withFile = (json: Record<string, unknown>): { model: DomainModel; text: string } =>
  lowered(corpus, READINGS, { contexts: parseContexts({ kind: CONTEXTS_KIND, ...json }) });
const contextNamed = (model: DomainModel, name: string): ContextDecl => model.contexts.find((context) => context.name === name) as ContextDecl;
const refusal = (run: () => unknown): { path: string; message: string }[] => {
  try {
    run();
  } catch (error) {
    if (error instanceof ContextsError) return error.issues.map(({ path, message }) => ({ path, message }));
    throw error;
  }
  return [];
};

describe("each module into one context", () => {
  it("lowers each module into the context whose pattern names it, contexts by name", () => {
    const { model } = withFile({ contexts: FOUR });
    expect(model.defaultContext).toBe(false);
    expect(model.contexts.map((context) => [context.name, context.modules.map((module) => module.name)])).toEqual([
      ["Billing", ["com.acme.billing"]],
      ["Ordering", ["com.acme.order"]],
      ["Pricing", ["com.acme.pricing"]],
      ["Shipping", ["com.acme.shipping"]],
    ]);
    expect(contextNamed(model, "Ordering").evidence.basis).toBe("said");
  });

  it("refuses a module two contexts name, naming the module and both patterns", () => {
    const issues = refusal(() => withFile({ contexts: { Ordering: { modules: ["com.acme.*"] }, Pricing: { modules: ["com.acme.pricing"] } } }));
    expect(issues).toEqual([
      {
        path: 'contexts["Pricing"].modules[0]',
        message: 'the module com.acme.pricing is named by two contexts: Ordering ("com.acme.*") and Pricing ("com.acme.pricing"); a module belongs to one context',
      },
    ]);
  });

  it("reports every module named twice at once", () => {
    const issues = refusal(() => withFile({ contexts: { All: { modules: ["com.acme.*"] }, Some: { modules: ["*.order", "*.billing"] } } }));
    expect(issues.map((issue) => issue.path)).toEqual(['contexts["Some"].modules[1]', 'contexts["Some"].modules[0]']);
  });

  it("puts the modules no context names into one context named after the model, and lists them", () => {
    const { model, text } = withFile({ contexts: { Ordering: FOUR.Ordering, Pricing: FOUR.Pricing } });
    expect(model.contexts.map((context) => context.name)).toEqual(["Ordering", "Pricing", "OrderService"]);
    expect(contextNamed(model, "OrderService").evidence.basis).toBe("derived");
    expect(model.summary.contextsFile?.unnamed).toEqual(["com.acme.billing", "com.acme.shipping"]);
    expect(formatSummary(model.summary)).toContain("contexts file: 2 modules no context names, in OrderService: com.acme.billing, com.acme.shipping");
    expect(text).toContain("// contexts: the modules no context of the file names are in OrderService, named after the model.");
  });

  it("refuses a file that names a context after the model while some module is named by none", () => {
    const issues = refusal(() => withFile({ contexts: { OrderService: { modules: ["com.acme.order"] } } }));
    expect(issues.map((issue) => issue.path)).toEqual(['contexts["OrderService"]']);
  });

  it("prints a context whose patterns match nothing, empty, and lists it with the pattern that matches nothing", () => {
    const { model, text } = withFile({ contexts: { ...FOUR, Returns: { modules: ["com.acme.returns*"] }, Pricing: { modules: ["com.acme.pricing", "com.acme.tariff"] } } });
    expect(contextNamed(model, "Returns").modules).toEqual([]);
    expect(text).toContain("context Returns observed {\n  // basis: said\n}");
    const summary = formatSummary(model.summary);
    expect(summary).toContain("contexts file: the context Returns names no module the lowering reads; printed empty.");
    expect(summary).toContain('contexts file: the pattern "com.acme.tariff" of Pricing matches no module the lowering reads.');
    expect(realizationViolations(model)).toEqual([]);
  });
});

describe("the map: the pattern is the file's, the position the import graph's", () => {
  it("makes the context that depends downstream, whichever the file writes first", () => {
    for (const [from, to] of [
      ["Ordering", "Pricing"],
      ["Pricing", "Ordering"],
    ]) {
      const { model, text } = withFile({ contexts: FOUR, map: [{ from, to, pattern: "ACL" }] });
      expect(contextNamed(model, "Ordering").map).toEqual([
        {
          position: "downstream",
          other: "Pricing",
          pattern: "ACL",
          dependency: "one way",
          entities: [ORDER, PRICING],
          evidence: { anchor: { file: "Order.java", span: [3, 3] }, basis: "declared" },
          findings: [],
        },
      ]);
      expect(contextNamed(model, "Pricing").map).toEqual([]);
      expect(text).toContain("map {\n    downstream Pricing : ACL\n      // source: Order.java:3-3 declared\n      // pattern: said\n  }");
    }
  });

  it("states an upstream pattern from the upstream context: the one the other depends on", () => {
    const { model } = withFile({ contexts: FOUR, map: [{ from: "Shipping", to: "Ordering", pattern: "OHS" }] });
    expect(contextNamed(model, "Ordering").map.map((item) => [item.position, item.other, item.pattern])).toEqual([["upstream", "Shipping", "OHS"]]);
    expect(contextNamed(model, "Shipping").map).toEqual([]);
  });

  it("derives the position when an import evidencing it is not declared", () => {
    const derived = { ...corpus, edges: corpus.edges.map((item) => (item.from === `${SHIPPING}/Parcel` ? { ...item, provenance: "derived" as const } : item)) };
    const model = lowered(derived, READINGS, { contexts: parseContexts({ kind: CONTEXTS_KIND, contexts: FOUR, map: [{ from: "Shipping", to: "Ordering", pattern: "CS" }] }) }).model;
    expect(contextNamed(model, "Shipping").map[0]?.evidence.basis).toBe("derived");
  });

  it("prints an entry no import evidences as the file states it, said, and counts it", () => {
    const { model, text } = withFile({ contexts: FOUR, map: [{ from: "Pricing", to: "Shipping", pattern: "SharedKernel" }] });
    expect(contextNamed(model, "Pricing").map).toEqual([
      { position: "symmetric", other: "Shipping", pattern: "SharedKernel", dependency: "none", entities: [], evidence: { anchor: undefined, basis: "said" }, findings: [] },
    ]);
    expect(text).toContain(`symmetric Shipping : SharedKernel\n      // basis: said\n      // position: the file's, read from its "from"; no import between the two contexts tells one`);
    expect(model.summary.contextsFile?.map).toMatchObject({ entries: 1, said: 1, noDependency: 1 });
  });

  it("writes unqualified-dependency on the context that depends, where the file states no pattern", () => {
    const { model } = withFile({ contexts: FOUR, map: [{ from: "Ordering", to: "Billing", pattern: "Partnership" }, { from: "Ordering", to: "Pricing", pattern: "ACL" }] });
    expect(contextNamed(model, "Shipping").findings).toEqual([
      { code: "unqualified-dependency", text: "Shipping depends on Ordering (first import at Parcel.java:3), and the contexts file states no pattern for the two" },
    ]);
    expect(model.summary.findings["unqualified-dependency"]).toBe(1);
  });

  it("writes mutual-dependency where two contexts import each other: on the entry, which stays said", () => {
    const { model } = withFile({ contexts: FOUR, map: [{ from: "Billing", to: "Ordering", pattern: "Partnership" }] });
    const [entry] = contextNamed(model, "Billing").map;
    expect(entry).toMatchObject({ position: "symmetric", other: "Ordering", dependency: "mutual", evidence: { anchor: { file: "Invoice.java", span: [3, 3] }, basis: "said" } });
    expect(entry?.findings.map((finding) => finding.code)).toEqual(["mutual-dependency"]);
    expect(entry?.findings[0]?.text).toMatch(/^Billing and Ordering import each other \(Billing first at Invoice\.java:3, Ordering first at Order\.java:4\)/u);
    expect(model.summary.contextsFile?.map).toMatchObject({ said: 1, mutual: 1 });
  });

  it("and, with no entry, on the first of the two by name, with unqualified-dependency", () => {
    const { model } = withFile({ contexts: FOUR });
    expect(contextNamed(model, "Billing").findings.map((finding) => finding.code)).toEqual(["mutual-dependency", "unqualified-dependency"]);
    expect(contextNamed(model, "Ordering").findings.map((finding) => finding.code)).toEqual(["unqualified-dependency"]);
    expect(model.summary.findings).toMatchObject({ "mutual-dependency": 1, "unqualified-dependency": 3 });
  });

  it("lifts an import between two contexts out of `depends on`: the map holds it", () => {
    const { model } = withFile({ contexts: FOUR });
    expect(model.contexts.flatMap((context) => context.modules.flatMap((module) => module.dependsOn))).toEqual([]);
    const one = lowered(corpus, READINGS).model;
    expect(one.contexts[0]?.modules.flatMap((module) => module.dependsOn.map((item) => item.target.name))).toHaveLength(4);
  });
});

describe("organization, subdomains, shortname", () => {
  const { model, text } = withFile({
    organization: "Acme",
    contexts: FOUR,
    map: [{ from: "Ordering", to: "Pricing", pattern: "Conformist" }],
    subdomains: { OrderTaking: { classification: "core", contexts: ["Ordering", "Billing"] }, Logistics: { classification: "supporting", contexts: ["Shipping"] } },
  });

  it("prints them in the clause order of domain.ebnf", () => {
    expect(text).toContain(
      [
        "organization Acme {",
        "  // basis: said",
        "  subdomain Logistics supporting",
        "    // basis: said",
        "  subdomain OrderTaking core",
        "    // basis: said",
        "",
        "  context Billing observed {",
        "    // basis: said",
        "    // FINDING: mutual-dependency: Billing and Ordering import each other (Billing first at Invoice.java:3, Ordering first at Order.java:4)",
        "    // FINDING: unqualified-dependency: Billing and Ordering depend on each other, and the contexts file states no pattern for the two",
        "    models OrderTaking",
      ].join("\n"),
    );
    expect(text).toContain("  context Ordering (ORD) observed {\n    // basis: said\n    models OrderTaking\n    map {\n      downstream Pricing : Conformist");
    expect(text).toContain("// contexts: a contexts file's, said: the modules of each context, the map's patterns, the subdomains; a position in the map is the import graph's, else the file's.");
    expect(text).not.toContain("no contexts file was given");
  });

  it("lists the contexts that model no subdomain where the organization declares some", () => {
    expect(model.summary.contextsFile?.unmodelled).toEqual(["Pricing"]);
  });

  it("holds the properties: lexical, closure (every context a map names, every subdomain a context models), realization", () => {
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
    expect(realizationViolations(model)).toEqual([]);
  });

  it("closure bites on a map or a models clause naming what the text does not declare", () => {
    expect(closureViolations(text.replace("downstream Pricing : Conformist", "downstream Tariffs : Conformist"))).toEqual(["context Tariffs is declared nowhere in the text"]);
    expect(closureViolations(text.replace("models OrderTaking", "models Accounting"))).toEqual(["subdomain Accounting is declared nowhere in the text"]);
  });
});

// ---------------------------------------------------------------------------
// The fold to directories, one module for two files (PLAN.md §31.13).
// ---------------------------------------------------------------------------
const SRC = "ts:src#dir";
const SALES = "ts:src%2Fsales#dir";
const A = "ts:src%2Fsales%2Fa.ts";
const B = "ts:src%2Fsales%2Fb.ts";

const tree = {
  lang: "ts",
  schemaVersion: "1.5.0",
  entities: [
    pkg(SRC, "src", { kind: "directory", definedIn: ["src/"] }),
    pkg(SALES, "src/sales", { kind: "directory", parent: SRC, definedIn: ["src/sales/"] }),
    pkg(A, "src/sales/a.ts", { kind: "module", parent: SALES, definedIn: ["src/sales/a.ts"] }),
    pkg(B, "src/sales/b.ts", { kind: "module", parent: SALES, definedIn: ["src/sales/b.ts"] }),
    type(`${A}/Cart`, "Cart", A, { file: "src/sales/a.ts" }),
    type(`${B}/Audit`, "Audit", B, { file: "src/sales/b.ts" }),
  ],
};
const TREE: Readonly<Record<string, Reading>> = { [`${A}/Cart`]: typeReading("valueType"), [`${B}/Audit`]: typeReading("valueType") };
const SPLIT = parseContexts({ kind: CONTEXTS_KIND, contexts: { Selling: { modules: ["src/sales/a.ts"] }, Auditing: { modules: ["src/sales/b.ts"] } } });

describe("the fold to directories gives one module two contexts", () => {
  it("is fine at level module: each file its own context", () => {
    expect(lowered(tree, TREE, { contexts: SPLIT }).model.contexts.map((context) => [context.name, context.modules.map((module) => module.name)])).toEqual([
      ["Auditing", ["src/sales/b.ts"]],
      ["Selling", ["src/sales/a.ts"]],
    ]);
  });

  it("refuses the file at level directory, naming the module and both patterns", () => {
    expect(refusal(() => lowered(tree, TREE, { contexts: SPLIT, level: "directory" }))).toEqual([
      {
        path: 'contexts["Auditing"].modules[0]',
        message:
          'the module src/sales is named by two contexts: Selling ("src/sales/a.ts") and Auditing ("src/sales/b.ts"); the fold to directories brings together src/sales/a.ts, which Selling names, and src/sales/b.ts, which Auditing names; a module belongs to one context',
      },
    ]);
  });

  it("takes a pattern that names the directory itself at level directory", () => {
    const file = parseContexts({ kind: CONTEXTS_KIND, contexts: { Selling: { modules: ["src/sales"] } } });
    expect(lowered(tree, TREE, { contexts: file, level: "directory" }).model.contexts.map((context) => context.name)).toEqual(["Selling"]);
  });
});
