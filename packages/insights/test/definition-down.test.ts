import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_DEPENDENTS,
  DEFAULT_WALK_DEFINITION,
  DOWN_RULE,
  GENERIC_RULES,
  WALK_DEFINITION_KIND,
  WalkDefinitionError,
  compileDefinition,
  definitionDigest,
  definitionToJson,
  parseExplainFile,
  parseWalkDefinition,
  QUOTES_RULE,
} from "../src/definition.js";

/**
 * `direction`, `layering`, `context.maxDependents` and `context.quotes` in a
 * `codegraph.walk/1` file (PLAN.md §25.6): a down walk needs roots and the
 * operation level; every key is absent from the canonical form of an up walk
 * that does not set it, so every earlier definition keeps its digest (the
 * pinned digests of checked-fields.test.ts are the byte-level proof).
 */

const K = { kind: WALK_DEFINITION_KIND };
const DOWN = { ...K, direction: "down", roots: "entries", levels: ["operation"] };

function issues(json: unknown): readonly { path: string; message: string }[] {
  try {
    parseWalkDefinition(json);
  } catch (error) {
    expect(error).toBeInstanceOf(WalkDefinitionError);
    return (error as WalkDefinitionError).issues;
  }
  throw new Error("expected a WalkDefinitionError");
}

function explainIssues(json: unknown): readonly { path: string; message: string }[] {
  try {
    parseExplainFile(json);
  } catch (error) {
    expect(error).toBeInstanceOf(WalkDefinitionError);
    return (error as WalkDefinitionError).issues;
  }
  throw new Error("expected a WalkDefinitionError");
}

describe("direction and its keys, read", () => {
  it("up is the default; a down walk defaults to the nearest layering and a cap on the dependents it quotes", () => {
    expect(parseWalkDefinition(K)).toMatchObject({ direction: "up", layering: undefined, context: { depth: 1 } });
    expect(parseWalkDefinition(K).context).not.toHaveProperty("maxDependents");
    expect(parseWalkDefinition(DOWN)).toMatchObject({ direction: "down", layering: "nearest", context: { maxDependents: DEFAULT_MAX_DEPENDENTS } });
    expect(parseWalkDefinition({ ...DOWN, layering: "all-callers", context: { maxDependents: 5, depth: 2 } })).toMatchObject({
      layering: "all-callers",
      context: { maxDependents: 5, depth: 2 },
    });
  });

  it.each([
    [{ ...K, direction: "down", levels: ["operation"] }, "direction", /needs roots/u],
    [{ ...K, direction: "down", roots: "entries" }, "levels", /operation.*only.*cross-level/u],
    [{ ...K, direction: "down", roots: "entries", levels: ["operation", "type"] }, "levels", /operation/u],
    [{ ...DOWN, closure: "dependencies" }, "closure", /down walk/u],
    [{ ...DOWN, closure: "containers" }, "closure", /down walk/u],
    [{ ...K, direction: "sideways" }, "direction", /unknown direction "sideways"; valid: up, down/u],
    [{ ...K, layering: "nearest" }, "layering", /down walk/u],
    [{ ...DOWN, layering: "widest" }, "layering", /unknown layering "widest"; valid: nearest, all-callers/u],
    [{ ...K, context: { maxDependents: 3 } }, "context.maxDependents", /down walk/u],
    [{ ...DOWN, context: { maxDependents: 0 } }, "context.maxDependents", /at least 1/u],
    [{ ...K, context: { quotes: "Explain!" } }, "context.quotes", /walk name/u],
    [{ ...K, name: "review", context: { quotes: "review" } }, "context.quotes", /another walk/u],
  ])("%j is refused at %s", (json, path, gist) => {
    const found = issues(json).find((issue) => issue.path === path);
    expect(found, JSON.stringify(issues(json))).toBeDefined();
    expect(found?.message).toMatch(gist);
  });

  it("quotes names explain or another walk, in either direction", () => {
    expect(parseWalkDefinition({ ...K, context: { quotes: "explain" } }).context.quotes).toBe("explain");
    expect(parseWalkDefinition({ ...DOWN, context: { quotes: "risk" } }).context.quotes).toBe("risk");
  });
});

describe("explain stays an up walk", () => {
  it.each([
    [{ ...K, direction: "down" }, "direction"],
    [{ ...K, layering: "nearest" }, "layering"],
    [{ ...K, context: { maxDependents: 3 } }, "context.maxDependents"],
    [{ ...K, context: { quotes: "risk" } }, "context.quotes"],
  ])("a file handed to explain is refused for %j at %s", (json, path) => {
    const found = explainIssues(json).find((issue) => issue.path === path);
    expect(found, JSON.stringify(explainIssues(json))).toBeDefined();
    expect(found?.message).toMatch(/explain/u);
  });

  it("direction up, spelled, is explain's own and accepted", () => {
    expect(() => parseExplainFile({ ...K, direction: "up" })).not.toThrow();
  });
});

describe("the canonical form and the digest", () => {
  it("an up walk emits none of the new keys: the default definition is unchanged", () => {
    for (const key of ["direction", "layering"]) expect(DEFAULT_WALK_DEFINITION).not.toHaveProperty(key);
    expect(Object.keys(DEFAULT_WALK_DEFINITION["context"] as object)).toEqual(["depth", "maxLines", "source"]);
    expect(definitionDigest(parseWalkDefinition({ ...K, direction: "up" }))).toBe(definitionDigest(parseWalkDefinition(K)));
  });

  it("a down walk spells direction, layering and maxDependents, so a spelled default digests as an omitted one, and parses back", () => {
    const short = parseWalkDefinition(DOWN);
    const long = parseWalkDefinition({ ...DOWN, layering: "nearest", context: { maxDependents: DEFAULT_MAX_DEPENDENTS } });
    expect(definitionToJson(short)).toMatchObject({ direction: "down", layering: "nearest", context: { maxDependents: DEFAULT_MAX_DEPENDENTS } });
    expect(definitionDigest(short)).toBe(definitionDigest(long));
    expect(parseWalkDefinition(definitionToJson(short))).toEqual(short);
    // direction is in the digest: the same file walking up is another definition.
    const upward = parseWalkDefinition({ ...K, roots: "entries", levels: ["operation"] });
    expect(definitionDigest(short)).not.toBe(definitionDigest(upward));
    for (const other of [{ ...DOWN, layering: "all-callers" }, { ...DOWN, context: { maxDependents: 4 } }]) {
      expect(definitionDigest(parseWalkDefinition(other))).not.toBe(definitionDigest(short));
    }
  });

  it("quotes is emitted when set, and moves the digest", () => {
    const quoting = parseWalkDefinition({ ...K, context: { quotes: "explain" } });
    expect(definitionToJson(quoting)["context"]).toEqual({ depth: 1, maxLines: 200, source: true, quotes: "explain" });
    expect(parseWalkDefinition(definitionToJson(quoting))).toEqual(quoting);
    expect(definitionDigest(quoting)).not.toBe(definitionDigest(parseWalkDefinition(K)));
  });
});

describe("the system message per direction", () => {
  it("a down walk says what reaches a unit where an up walk says what it depends on; quoting adds its own rule", () => {
    const up = compileDefinition(parseWalkDefinition(K));
    const down = compileDefinition(parseWalkDefinition(DOWN));
    expect(up.system("operation", "block")).toContain(GENERIC_RULES[4]);
    expect(up.system("operation", "block")).not.toContain(DOWN_RULE);
    expect(down.system("operation", "block")).toContain(DOWN_RULE);
    expect(down.system("operation", "block")).not.toContain(GENERIC_RULES[4]);
    const quoting = compileDefinition(parseWalkDefinition({ ...DOWN, context: { quotes: "explain" } }));
    expect(quoting.system("operation", "block")).toContain(QUOTES_RULE("explain"));
    expect(down.system("operation", "block")).not.toContain(QUOTES_RULE("explain"));
  });

  it("a down walk's default task asks what the operation is for, from what reaches it", () => {
    const down = compileDefinition(parseWalkDefinition(DOWN));
    expect(down.definition.prompt.task.operation).toMatch(/reach/u);
    expect(compileDefinition(parseWalkDefinition(K)).definition.prompt.task.operation).not.toMatch(/reach/u);
  });

  it("compiles the direction and its keys onto the walk", () => {
    expect(compileDefinition(parseWalkDefinition(K))).toMatchObject({ direction: "up", down: undefined, quotes: undefined });
    expect(compileDefinition(parseWalkDefinition({ ...DOWN, context: { quotes: "explain" } }))).toMatchObject({
      direction: "down",
      down: { layering: "nearest", maxDependents: DEFAULT_MAX_DEPENDENTS },
      quotes: "explain",
    });
  });
});
