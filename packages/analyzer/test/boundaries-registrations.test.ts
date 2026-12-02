import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BoundariesError, INBOUND_MAPS, STACK_TABLE_KEYS, parseBoundaries, parseRuleName, ruleName } from "../src/boundaries/index.js";

/**
 * HANDLERS WIRED BY VALUE (BD-13). Two inbound maps say where a function
 * becomes an entry point by being handed over, not by being named:
 *
 *  - `registrations`: `{ target: { member: stimulus } }` — an invocable passed
 *    to a call of that member of an external target (`app.get(path, fn)`);
 *  - `declarations`: `{ helper: stimulus }` — an invocable written in the
 *    arguments of a call to a helper of the code's own (`defineOperation({ …,
 *    handle: fn })`).
 *
 * Here: the file. What the rules find is `boundaries-registrations-apply`.
 */

const FILE = {
  kind: "codegraph.boundaries/1",
  name: "hono",
  lang: "ts",
  inbound: {
    registrations: {
      MiddlewareHandlerInterface: { "*": "framework callback" },
      hono: { use: { kind: "framework callback", why: "runs before every route" }, "*": "inbound request" },
    },
    declarations: { defineOperation: "inbound request", "define*Job": { kind: "temporal", why: "the scheduler's helpers" } },
  },
};

function issuesOf(json: unknown): readonly { path: string; message: string; valid: readonly string[] }[] {
  try {
    parseBoundaries(json);
  } catch (error) {
    if (error instanceof BoundariesError) return error.issues;
    throw error;
  }
  return [];
}

describe("inbound.registrations and inbound.declarations: the file", () => {
  it("reads one rule per target and member, then one per helper, in file order, each under a stable name", () => {
    const rules = parseBoundaries(FILE).rules;
    expect(rules.map((rule) => [rule.name, rule.kind])).toEqual([
      ["inbound.registrations:MiddlewareHandlerInterface>*", "framework callback"],
      ["inbound.registrations:hono>use", "framework callback"],
      ["inbound.registrations:hono>*", "inbound request"],
      ["inbound.declarations:defineOperation", "inbound request"],
      ["inbound.declarations:define*Job", "temporal"],
    ]);
    expect(rules.map((rule) => [rule.half, rule.map, rule.key, "member" in rule ? rule.member : undefined, rule.why])).toEqual([
      ["inbound", "registrations", "MiddlewareHandlerInterface", "*", undefined],
      ["inbound", "registrations", "hono", "use", "runs before every route"],
      ["inbound", "registrations", "hono", "*", undefined],
      ["inbound", "declarations", "defineOperation", undefined, undefined],
      ["inbound", "declarations", "define*Job", undefined, "the scheduler's helpers"],
    ]);
  });

  it("come after `entries` and before `concepts`, and no stack table holds them", () => {
    expect(INBOUND_MAPS).toEqual(["annotations", "supertypes", "types", "operations", "entries", "registrations", "declarations", "concepts"]);
    expect(STACK_TABLE_KEYS).not.toContain("registrations");
    expect(STACK_TABLE_KEYS).not.toContain("declarations");
    expect(issuesOf({ stack: "hono", registrations: {} }).map((issue) => issue.path)).toEqual(["registrations"]);
  });

  it("reports every fault with its path: a target that is no object, an empty member, a pattern, a word", () => {
    const issues = issuesOf({
      kind: "codegraph.boundaries/1",
      inbound: {
        registrations: { hono: "inbound request", express: { "": "inbound request", "ge?": "inbound request", post: "a request", put: "inbound command" }, "[x]": { get: "inbound request" } },
        declarations: { "define?": "inbound request", defineJob: "sometimes" },
      },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      'inbound.registrations["hono"]',
      'inbound.registrations["express"][""]',
      'inbound.registrations["express"]["ge?"]',
      'inbound.registrations["express"]["post"]',
      'inbound.registrations["[x]"]',
      'inbound.declarations["define?"]',
      'inbound.declarations["defineJob"]',
    ]);
    expect(issues[0]!.message).toContain("{ member glob: kind of stimulus }");
    expect(issues[3]!.valid).toContain("inbound request");
  });

  it("a registration's name parses back to its target and member, whatever they hold", () => {
    const text = fc.string({ minLength: 1 }).filter((key) => !key.includes(">"));
    fc.assert(
      fc.property(text, fc.string({ minLength: 1 }), (target, member) => {
        expect(parseRuleName(ruleName("inbound", "registrations", target, member))).toEqual({ half: "inbound", map: "registrations", key: target, member });
      }),
    );
    expect(parseRuleName("inbound.declarations:defineOperation")).toEqual({ half: "inbound", map: "declarations", key: "defineOperation", member: undefined });
  });
});
