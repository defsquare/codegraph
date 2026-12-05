import { describe, expect, it } from "vitest";
import { contextPackFor } from "../src/context.js";
import { WALK_DEFINITION_KIND, compileDefinition, parseWalkDefinition } from "../src/definition.js";
import { unitHashes } from "../src/plan.js";
import { TYPES_NAMED_HEADING, renderPrompts } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { PROMPT_VERSION } from "../src/schema.js";
import type { WalkSpec } from "../src/spec.js";
import { javaWalk } from "./definition-fixture.js";

/**
 * A WALK UNDER PROMPT 3 (PLAN.md §31.14, ruling 10). One prompt version for explain and for a walk of one's own, and
 * what prompt 3 gave explain's operation prompt — the corpus types it names, by id — a walk gets where its answer can
 * use it: an operation asked for an entity. Its Evidence says how an entity is written: copied from the parentheses,
 * never composed, null (or left out) when the entity was not shown. A walk asked for no entity keeps its prompt.
 */

const { walk, base, entityEnv } = javaWalk();
const K = { kind: WALK_DEFINITION_KIND } as const;
const ENSURE = "java:com.acme.order/StockGuard.ensure(int)";
const EMPTY = "java:com.acme.order/EmptyBasketException";

const ENTITIES = parseWalkDefinition({
  ...K, name: "refs", levels: ["operation", "type"],
  answer: { fields: { operation: { touches: { list: { type: "entity" } }, decides: { type: "anchor", nullable: true } }, type: { about: "entity" } } },
});
const PLAIN = parseWalkDefinition({ ...K, name: "plain", answer: { fields: { operation: { risky: "boolean" } } } });

const specOf = (definition: typeof ENTITIES): WalkSpec => compileDefinition(definition).spec(entityEnv);
const packOf = (spec: WalkSpec, id: string) => contextPackFor(walk.unitOf.get(id)!, { ...base, spec, records: memoryBook([], spec), depth: 1, maxLines: 200, terms: 60 });

describe("a walk of one's own under prompt 3", () => {
  it("hashes the one prompt version, 3, as explain does", () => {
    const spec = specOf(PLAIN);
    expect(spec.prompt).toBeUndefined();
    const hashes = unitHashes(packOf(spec, ENSURE), "m", 1, [], []);
    expect(PROMPT_VERSION).toBe("3");
    expect(hashes.fingerprint).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("shows an operation asked for an entity the types it names, by id; one asked for none keeps its prompt", () => {
    const named = renderPrompts(packOf(specOf(ENTITIES), ENSURE), 12)[0]!.user;
    expect(named).toContain(TYPES_NAMED_HEADING);
    expect(named).toContain(`(${EMPTY})`);
    expect(renderPrompts(packOf(specOf(PLAIN), ENSURE), 12)[0]!.user).not.toContain(TYPES_NAMED_HEADING);
    // A type asked for an entity is shown no such section: it is asked after its operations, whose ids it is shown.
    expect(specOf(ENTITIES).namesTypes?.("type")).toBe(false);
  });

  it("says how an entity is written: copied, never composed; null where the field may be, left out where an item may not", () => {
    const compiled = compileDefinition(ENTITIES);
    const operation = compiled.system("operation", "block");
    expect(operation).toContain("- `touches[].type`: an entity id, exactly as this prompt writes one in parentheses after a name: copied, never an id you compose nor a name in its place; an item whose entity was not shown is left out.");
    expect(compiled.system("type", "block")).toContain("- `about`: an entity id, exactly as this prompt writes one in parentheses after a name: copied, never an id you compose nor a name in its place; null when the entity was not shown.");
  });
});
