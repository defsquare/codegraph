import { describe, expect, it } from "vitest";
import { namePatternMatcher, patternFault } from "../src/boundaries/index.js";
import { buildGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";
import { pkg, toyModel } from "./fixture.js";

/**
 * A boundaries pattern (BD-4) on its own, for a reader that is no boundaries
 * file: the contexts file of PLAN §31.8 names modules with it, so it must
 * match as the boundaries' `types` keys do, never as a second matcher would.
 */

const graph = buildGraph(loadModels(toyModel([pkg("com.acme.order"), pkg("com.acme.order.lines"), pkg("com.acme.pricing")])).union);

describe("namePatternMatcher", () => {
  it("lets a `*` cross the name's separators, as a `types` key does", () => {
    expect(namePatternMatcher(graph, "com.acme.order*").matchingIds()).toEqual(["com.acme.order", "com.acme.order.lines"]);
    expect(namePatternMatcher(graph, "*pricing").matchingIds()).toEqual(["com.acme.pricing"]);
  });

  it("matches the whole name with no `*`", () => {
    expect(namePatternMatcher(graph, "com.acme.order").matchingIds()).toEqual(["com.acme.order"]);
    expect(namePatternMatcher(graph, "com.acme").matchingIds()).toEqual([]);
  });
});

describe("patternFault", () => {
  it("refuses the wildcards a boundaries pattern refuses, and says why", () => {
    expect(patternFault("com.acme.*")).toBeUndefined();
    expect(patternFault("com.?cme")).toMatch(/only "\*" is a wildcard/u);
    expect(patternFault("com.[a]cme")).toMatch(/only "\*" is a wildcard/u);
  });
});
