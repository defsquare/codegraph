import { describe, expect, it } from "vitest";
import { CLASSIFICATIONS, CONTEXTS_KIND, ContextsError, MAP_PATTERNS, parseContexts, parseContextsText, positionOfPattern } from "../src/index.js";

/**
 * `codegraph.contexts/1` (PLAN.md §31.8): a person's file, read as boundaries
 * files are (BD-2): closed vocabularies, and EVERY fault reported with its
 * path, never the first alone.
 */

const ACME = {
  kind: CONTEXTS_KIND,
  organization: "Acme",
  contexts: {
    Ordering: { shortname: "ORD", modules: ["com.acme.order*"] },
    Billing: { modules: ["com.acme.billing"] },
  },
  map: [{ from: "Ordering", to: "Billing", pattern: "ACL" }],
  subdomains: { OrderTaking: { classification: "core", contexts: ["Ordering"] } },
};

const issuesOf = (json: unknown): { path: string; message: string }[] => {
  try {
    parseContexts(json);
  } catch (error) {
    if (error instanceof ContextsError) return error.issues.map(({ path, message }) => ({ path, message }));
    throw error;
  }
  return [];
};

describe("parseContexts", () => {
  it("reads the §31.8 example", () => {
    const file = parseContexts(ACME);
    expect(file.organization).toBe("Acme");
    expect(file.contexts).toEqual([
      { name: "Ordering", shortname: "ORD", modules: ["com.acme.order*"] },
      { name: "Billing", shortname: undefined, modules: ["com.acme.billing"] },
    ]);
    expect(file.map).toEqual([{ from: "Ordering", to: "Billing", pattern: "ACL" }]);
    expect(file.subdomains).toEqual([{ name: "OrderTaking", classification: "core", contexts: ["Ordering"] }]);
    expect(file.proposal).toBeUndefined();
  });

  it("holds the vocabularies of domain.ebnf: eight map patterns by position, three classifications", () => {
    expect(MAP_PATTERNS).toEqual(["OHS", "CS", "Conformist", "ACL", "SharedKernel", "PublishedLanguage", "Partnership", "SeparateWays"]);
    expect(MAP_PATTERNS.map(positionOfPattern)).toEqual(["upstream", "downstream", "downstream", "downstream", "symmetric", "symmetric", "symmetric", "symmetric"]);
    expect(CLASSIFICATIONS).toEqual(["core", "supporting", "generic"]);
  });

  it("collects every fault of one file, each with its path", () => {
    const issues = issuesOf({
      kind: "codegraph.contexts/2",
      extra: true,
      contexts: {
        Ordering: { shortname: "order-x", modules: ["com.acme.?rder", "com.acme.order*", "com.acme.order*"] },
        Billing: { modules: [] },
        Pricing: { modules: ["com.acme.order*"], colour: "red" },
      },
      map: [
        { from: "Ordering", to: "Shipping", pattern: "ACL" },
        { from: "Ordering", to: "Billing", pattern: "Anticorruption" },
        { from: "Billing", to: "Billing", pattern: "OHS" },
        { from: "Billing", to: "Ordering", pattern: "OHS" },
        { from: "Ordering", to: "Billing", pattern: "CS" },
      ],
      subdomains: { OrderTaking: { classification: "central", contexts: ["Ordering", "Nowhere"] } },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      "kind",
      "extra",
      'contexts["Ordering"].shortname',
      'contexts["Ordering"].modules[0]',
      'contexts["Ordering"].modules[2]',
      'contexts["Billing"].modules',
      'contexts["Pricing"].colour',
      'contexts["Pricing"].modules[0]',
      "map[0].to",
      "map[1].pattern",
      "map[2].to",
      "map[3]",
      "map[4]",
      "subdomains",
      'subdomains["OrderTaking"].classification',
      'subdomains["OrderTaking"].contexts[1]',
    ]);
    const at = (path: string): string => issues.find((issue) => issue.path === path)?.message ?? "";
    expect(at("kind")).toMatch(/codegraph\.contexts\/1/u);
    expect(at('contexts["Ordering"].modules[0]')).toMatch(/only "\*" is a wildcard/u);
    expect(at('contexts["Ordering"].modules[2]')).toMatch(/twice/u);
    expect(at('contexts["Pricing"].modules[0]')).toMatch(/Ordering/u);
    expect(at("map[0].to")).toMatch(/Ordering, Billing, Pricing/u);
    expect(at("map[1].pattern")).toMatch(/OHS, CS, Conformist, ACL/u);
    expect(at("map[4]")).toMatch(/map\[1\]/u);
    expect(at("subdomains")).toMatch(/organization/u);
    expect(at('subdomains["OrderTaking"].classification')).toMatch(/core, supporting, generic/u);
  });

  it("requires a context, and refuses what is not an object", () => {
    expect(issuesOf({ kind: CONTEXTS_KIND, contexts: {} }).map((issue) => issue.path)).toEqual(["contexts"]);
    expect(issuesOf({ kind: CONTEXTS_KIND }).map((issue) => issue.path)).toEqual(["contexts"]);
    expect(issuesOf([]).map((issue) => issue.path)).toEqual([""]);
  });

  it("takes the header a proposal writes", () => {
    const digest = "a".repeat(64);
    expect(parseContexts({ ...ACME, proposal: { digest } }).proposal).toEqual({ digest });
    expect(issuesOf({ ...ACME, proposal: { digest: "x" } }).map((issue) => issue.path)).toEqual(["proposal.digest"]);
  });

  it("parses text, and says where the JSON breaks", () => {
    expect(parseContextsText(JSON.stringify(ACME)).contexts).toHaveLength(2);
    expect(() => parseContextsText("{ nope")).toThrow(ContextsError);
  });
});
