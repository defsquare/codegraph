import { describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import {
  DEFAULT_WALK_DEFINITION,
  WALK_DEFINITION_KIND,
  WalkDefinitionError,
  boundariesDigestOf,
  compileDefinition,
  definitionDigest,
  definitionToJson,
  definitionUsesBoundaries,
  parseExplainFile,
  parseWalkDefinition,
} from "../src/definition.js";

/**
 * `roots` and `reach` in a `codegraph.walk/1` file (PLAN.md §25.5, IN-11): read
 * with a path for every fault, absent from the canonical form unless set (so
 * every earlier definition keeps its digest — the pinned digests of
 * checked-fields.test.ts are the byte-level proof), and a boundaries file
 * hashed into the digest exactly when a selector reads one.
 */

const K = { kind: WALK_DEFINITION_KIND };

function issues(json: unknown): readonly { path: string; message: string }[] {
  try {
    parseWalkDefinition(json);
  } catch (error) {
    expect(error).toBeInstanceOf(WalkDefinitionError);
    return (error as WalkDefinitionError).issues;
  }
  throw new Error("expected a WalkDefinitionError");
}

const SPRING = parseBoundaries({ stack: "spring", lang: "java", annotations: { GetMapping: "inbound query" }, operations: { main: "lifecycle" } });
const OTHER = parseBoundaries({ stack: "spring", lang: "java", annotations: { GetMapping: "inbound query" }, operations: { run: "lifecycle" } });

describe("roots and reach, read", () => {
  it("roots is a selector, entries or sources; reach is defaulted when roots alone is given", () => {
    expect(parseWalkDefinition({ ...K, roots: "entries" })).toMatchObject({ roots: "entries", reach: { maxDepth: undefined, via: "facts" } });
    expect(parseWalkDefinition({ ...K, roots: "sources", reach: { maxDepth: 0 } })).toMatchObject({ roots: "sources", reach: { maxDepth: 0, via: "facts" } });
    expect(parseWalkDefinition({ ...K, roots: { rule: "inbound.operations:main" }, reach: { maxDepth: null, via: "dispatch" } })).toMatchObject({
      roots: { type: "rule", name: "inbound.operations:main" },
      reach: { maxDepth: undefined, via: "dispatch" },
    });
    expect(parseWalkDefinition(K)).toMatchObject({ roots: undefined, reach: undefined });
  });

  it.each([
    [{ ...K, reach: { maxDepth: 2 } }, "reach", /add "roots"/u],
    [{ ...K, roots: "entry" }, "roots", /"entries".*"sources"/u],
    [{ ...K, roots: { entry: { kind: "inbound" } } }, "roots.entry.kind", /unknown kind of stimulus "inbound"/u],
    [{ ...K, roots: "entries", reach: { maxDepth: -1 } }, "reach.maxDepth", /at least 0/u],
    [{ ...K, roots: "entries", reach: { maxDepth: 1.5 } }, "reach.maxDepth", /integer/u],
    [{ ...K, roots: "entries", reach: { via: "calls" } }, "reach.via", /unknown inference "calls"; valid: facts, candidates, dispatch/u],
    [{ ...K, roots: "entries", reach: { depth: 2 } }, "reach.depth", /unknown key "depth"/u],
  ])("%j is refused at %s", (json, path, gist) => {
    const found = issues(json).find((issue) => issue.path === path);
    expect(found, JSON.stringify(issues(json))).toBeDefined();
    expect(found?.message).toMatch(gist);
  });
});

describe("the canonical form and the digest", () => {
  it("emits neither key without roots: the default definition is unchanged", () => {
    expect(DEFAULT_WALK_DEFINITION).not.toHaveProperty("roots");
    expect(DEFAULT_WALK_DEFINITION).not.toHaveProperty("reach");
  });

  it("spells reach whenever roots is set, so an omitted default and a spelled one digest the same, and parses back", () => {
    const short = parseWalkDefinition({ ...K, roots: "entries" });
    const long = parseWalkDefinition({ ...K, roots: "entries", reach: { maxDepth: null, via: "facts" } });
    expect(definitionToJson(short)).toMatchObject({ roots: "entries", reach: { maxDepth: null, via: "facts" } });
    expect(definitionDigest(short)).toBe(definitionDigest(long));
    expect(parseWalkDefinition(definitionToJson(short))).toEqual(short);
    const bounded = parseWalkDefinition({ ...K, roots: { kind: "method" }, reach: { maxDepth: 3 } });
    expect(parseWalkDefinition(definitionToJson(bounded))).toEqual(bounded);
    expect(definitionDigest(bounded)).not.toBe(definitionDigest(parseWalkDefinition({ ...K, roots: { kind: "method" }, reach: { maxDepth: 2 } })));
  });

  it("hashes the boundaries file's rules exactly when a selector reads one", () => {
    const reading = [
      parseWalkDefinition({ ...K, roots: "entries" }),
      parseWalkDefinition({ ...K, select: { not: { entry: {} } } }),
      parseWalkDefinition({ ...K, exclude: { rule: "inbound.operations:main" } }),
      parseWalkDefinition({ ...K, prompt: { entities: [{ select: { outbound: { kind: "database" } }, instructions: "Name the table." }] } }),
    ];
    for (const definition of reading) {
      expect(definitionUsesBoundaries(definition)).toBe(true);
      expect(definitionDigest(definition, SPRING)).not.toBe(definitionDigest(definition));
      expect(definitionDigest(definition, SPRING)).not.toBe(definitionDigest(definition, OTHER));
      expect(compileDefinition(definition, { boundaries: SPRING }).digest).toBe(definitionDigest(definition, SPRING));
    }
    const blind = [parseWalkDefinition(K), parseWalkDefinition({ ...K, roots: "sources" }), parseWalkDefinition({ ...K, roots: { kind: "method" } })];
    for (const definition of blind) {
      expect(definitionUsesBoundaries(definition)).toBe(false);
      expect(definitionDigest(definition, SPRING)).toBe(definitionDigest(definition));
    }
  });

  it("a rule's why and the file's spacing move no digest", () => {
    const why = parseBoundaries({ stack: "spring", lang: "java", annotations: { GetMapping: { kind: "inbound query", why: "Spring MVC" } }, operations: { main: "lifecycle" } });
    expect(boundariesDigestOf(why)).toBe(boundariesDigestOf(SPRING));
    expect(boundariesDigestOf(OTHER)).not.toBe(boundariesDigestOf(SPRING));
  });

  it("the compiled selection carries roots and reach; without them it is what it was", () => {
    expect(compileDefinition(parseWalkDefinition({ ...K, roots: "sources", reach: { maxDepth: 1 } })).selection).toMatchObject({ roots: "sources", reach: { maxDepth: 1, via: "facts" } });
    const plain = compileDefinition(parseWalkDefinition(K)).selection;
    expect("roots" in plain || "reach" in plain).toBe(false);
  });
});

describe("explain, customized, takes them too", () => {
  it("in its selection, never in its identity", () => {
    const file = parseExplainFile({ ...K, name: "explain", roots: "entries", reach: { maxDepth: 2 } });
    expect(file.selection).toMatchObject({ roots: "entries", reach: { maxDepth: 2, via: "facts" } });
    expect(() => parseExplainFile({ ...K, reach: { maxDepth: 2 } })).toThrow(/add "roots"/u);
  });
});
