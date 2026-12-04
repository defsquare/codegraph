import { describe, expect, it } from "vitest";
import {
  CONTEXTS_ANSWER_SCHEMA,
  ContextsAnswerError,
  contextsCensus,
  contextsRequest,
  lower,
  parseContexts,
  print,
  receiveContexts,
  type Reading,
} from "../src/index.js";
import { closureViolations, lexicalViolations } from "../src/properties.js";
import { edge, field, graphOf, moduleReading, pkg, primitive, readingsOf, type, typeReading } from "./toy.js";

/**
 * `domain contexts`' pure half (PLAN.md §31.8, DM-26): the census and the one request, and the checks on receipt —
 * a module the model does not hold, a pattern matching nothing, one module in two contexts — each from an answer
 * written to make it. The file that remains always parses and lowers.
 */

const ORDER = "java:com.acme.order";
const PRICING = "java:com.acme.pricing";
const BILLING = "java:com.acme.billing";

const at = (file: string, line: number): { anchor: { file: string; span: [number, number] } } => ({ anchor: { file, span: [line, line] } });
const toy = {
  entities: [
    pkg(ORDER, "com.acme.order"),
    pkg(PRICING, "com.acme.pricing"),
    pkg(BILLING, "com.acme.billing"),
    type(`${ORDER}/Order`, "Order", ORDER, { file: "Order.java" }),
    field(`${ORDER}/Order.id`, "id", `${ORDER}/Order`, { typeExpr: primitive("long"), file: "Order.java", line: 2 }),
    type(`${PRICING}/Price`, "Price", PRICING, { file: "Price.java" }),
    type(`${BILLING}/Invoice`, "Invoice", BILLING, { file: "Invoice.java" }),
  ],
  edges: [edge("import", `${ORDER}/Order`, `${PRICING}/Price`, at("Order.java", 3))],
};
const READINGS: Readonly<Record<string, Reading>> = {
  [ORDER]: moduleReading({ description: "Orders.", boundedContextHint: { name: "Ordering", rationale: "orders have a language of their own" } }),
  [PRICING]: moduleReading({ sharedKernelHint: "money is shared" }),
  [`${ORDER}/Order`]: typeReading("aggregate", { identity: "id" }),
  [`${PRICING}/Price`]: typeReading("valueType"),
  [`${BILLING}/Invoice`]: typeReading("valueType"),
};
const graph = graphOf(toy);
const readings = readingsOf(READINGS);

const answer = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  organization: "Acme",
  contexts: [
    { name: "Ordering", shortname: "ORD", modules: ["com.acme.order"] },
    { name: "Pricing", shortname: null, modules: ["com.acme.pricing"] },
    { name: "Billing", shortname: null, modules: ["com.acme.billing"] },
  ],
  map: [{ from: "Ordering", to: "Pricing", pattern: "ACL" }],
  subdomains: [{ name: "OrderTaking", classification: "core", contexts: ["Ordering"] }],
  ...extra,
});

describe("the census and the one request", () => {
  const census = contextsCensus(lower(graph, readings), readings, [{ word: "price", senses: [{ module: "com.acme.order", sense: "what is billed" }, { module: "com.acme.pricing", sense: "a list price" }] }]);

  it("lists the printed modules with their descriptions and hints, and the folded imports", () => {
    expect(census.modules.map((module) => [module.name, module.hints, module.sharedKernel])).toEqual([
      ["com.acme.billing", [], []],
      ["com.acme.order", ["Ordering: orders have a language of their own"], []],
      ["com.acme.pricing", [], ["money is shared"]],
    ]);
    expect(census.imports).toEqual([{ from: "com.acme.order", to: "com.acme.pricing" }]);
  });

  it("shows them in one prompt, with a strict schema of the file as lists", () => {
    const request = contextsRequest(census, "m");
    expect(request.user).toContain("- com.acme.order — 1 element: Orders.\n  bounded-context hint: Ordering: orders have a language of their own");
    expect(request.user).toContain("- com.acme.order -> com.acme.pricing");
    expect(request.user).toContain("- price: com.acme.order: what is billed; com.acme.pricing: a list price");
    expect(request.system).toContain("exactly ONE context");
    expect(CONTEXTS_ANSWER_SCHEMA).toMatchObject({ additionalProperties: false, required: ["organization", "contexts", "map", "subdomains"] });
  });
});

describe("receiveContexts", () => {
  it("keeps an answer that names what the model holds, as a file that parses and lowers", () => {
    const proposal = receiveContexts(graph, readings, answer());
    expect(proposal.dropped).toEqual([]);
    expect(proposal.kept).toEqual({ contexts: 3, patterns: 3, map: 1, subdomains: 1 });
    expect(parseContexts(proposal.document)).toEqual(proposal.file);
    const text = print(lower(graph, readings, { contexts: proposal.file }));
    expect(lexicalViolations(text)).toEqual([]);
    expect(closureViolations(text)).toEqual([]);
  });

  it("drops a module the model does not hold and a pattern matching nothing, and lists both", () => {
    const proposal = receiveContexts(
      graph,
      readings,
      answer({
        contexts: [
          { name: "Ordering", shortname: "ORD", modules: ["com.acme.order", "com.acme.returns"] },
          { name: "Pricing", shortname: null, modules: ["com.acme.pricing", "com.nowhere.*"] },
          { name: "Billing", shortname: null, modules: ["com.acme.billing"] },
        ],
      }),
    );
    expect(proposal.dropped).toEqual([
      { what: 'pattern "com.acme.returns" of Ordering', reason: "a module the model does not hold", detail: undefined },
      { what: 'pattern "com.nowhere.*" of Pricing', reason: "matches no module", detail: undefined },
    ]);
    expect(proposal.file.contexts.map((context) => context.modules)).toEqual([["com.acme.order"], ["com.acme.pricing"], ["com.acme.billing"]]);
  });

  it("settles one module in two contexts by keeping the narrower pattern; a context left with none goes, with its map entry", () => {
    const proposal = receiveContexts(
      graph,
      readings,
      answer({
        contexts: [
          { name: "Ordering", shortname: "ORD", modules: ["com.acme.*"] },
          { name: "Pricing", shortname: null, modules: ["com.acme.pricing"] },
        ],
      }),
    );
    expect(proposal.dropped.map((item) => [item.what, item.reason])).toEqual([
      ['pattern "com.acme.*" of Ordering', "names a module another context names"],
      ["context Ordering", "no pattern left"],
      ["map Ordering–Pricing", "unknown context"],
      ["subdomain OrderTaking: context Ordering", "unknown context"],
    ]);
    expect(proposal.dropped[0]?.detail).toBe('com.acme.pricing, which Pricing names with "com.acme.pricing"');
    expect(proposal.file.contexts.map((context) => context.name)).toEqual(["Pricing"]);
  });

  it("drops both of two patterns as broad as each other", () => {
    const proposal = receiveContexts(
      graph,
      readings,
      answer({ contexts: [{ name: "A", shortname: null, modules: ["com.acme.order", "com.acme.pricing"] }, { name: "B", shortname: null, modules: ["*.order", "com.acme.billing"] }], map: [], subdomains: [] }),
    );
    expect(proposal.dropped.map((item) => item.what)).toEqual(['pattern "com.acme.order" of A', 'pattern "*.order" of B']);
    expect(proposal.file.contexts.map((context) => [context.name, context.modules])).toEqual([
      ["A", ["com.acme.pricing"]],
      ["B", ["com.acme.billing"]],
    ]);
  });

  it("refuses what the parser would: a bad shortname, a wildcard it does not have, an unknown pattern, a subdomain with no organization", () => {
    const proposal = receiveContexts(
      graph,
      readings,
      answer({
        organization: null,
        contexts: [
          { name: "Ordering", shortname: "order-x", modules: ["com.acme.order", "com.acme.?rder"] },
          { name: "Pricing", shortname: null, modules: ["com.acme.pricing"] },
        ],
        map: [{ from: "Ordering", to: "Pricing", pattern: "Anticorruption" }],
      }),
    );
    expect(proposal.dropped.map((item) => [item.what, item.reason])).toEqual([
      ["shortname of Ordering", "not an identifier"],
      ['pattern "com.acme.?rder" of Ordering', "not a pattern"],
      ["map Ordering–Pricing", "unknown pattern"],
      ["subdomain OrderTaking", "no organization"],
    ]);
  });

  it("refuses an answer that is not the schema's shape, or that keeps nothing", () => {
    expect(() => receiveContexts(graph, readings, { contexts: "all" })).toThrow(ContextsAnswerError);
    expect(() => receiveContexts(graph, readings, answer({ contexts: [{ name: "X", shortname: null, modules: ["nowhere"] }] }))).toThrow(/nothing to write/u);
  });
});
