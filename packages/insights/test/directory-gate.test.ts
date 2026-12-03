import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { identityView } from "@codegraph/analyzer";
import {
  DEFAULT_WALK_DEFINITION,
  EXPLAIN_WALK_DEFINITION,
  compileDefinition,
  definitionDigest,
  definitionToJson,
  parseWalkDefinition,
} from "../src/definition.js";
import { answerDigestOf } from "../src/format.js";
import { sha256 } from "../src/fingerprint.js";
import { renderPrompts } from "../src/prompt.js";
import { BASE_LEVELS, responseJsonSchema } from "../src/schema.js";
import { EXPLAIN } from "./fixture.js";
import { FIXTURE_LANGS, loadFixture, planned } from "./directory-fixture.js";

/**
 * THE M27d GATE (PLAN.md §28.2, "what must not move"): with neither option, a
 * walk is what it was before directories could be asked. `m27d-before.json`
 * was captured on the code as it stood before M27d, through the same calls as
 * below: per fixture, the units, the order, every plan step and its
 * fingerprint, the estimates and every prompt's bytes, under explain and under
 * the default walk, at depths 1 and 2; and the canonical bytes, digests and
 * system messages of the printable definitions and of five definitions that
 * do not name the level. `CODEGRAPH_UPDATE_SNAPSHOTS=1` rewrites it — only for
 * a change that is MEANT to move a stored hash.
 */

const PINNED = fileURLToPath(new URL("./fixtures/m27d-before.json", import.meta.url));

const DEFINITIONS: readonly unknown[] = [
  { kind: "codegraph.walk/1" },
  { kind: "codegraph.walk/1", name: "risk", version: "2", levels: ["operation", "type"], prompt: { task: "Say the risk.", instructions: "Be brief." }, answer: { label: "risk", fields: { operation: { risk: { enum: ["low", "high"] }, notes: "string[]" }, type: { risk: { enum: ["low", "high"] } } } } },
  { kind: "codegraph.walk/1", name: "tasks", prompt: { task: { operation: "A", module: "M" } }, answer: { fields: { module: { area: "string", where: "anchor" } } }, context: { depth: 2, members: true } },
  { kind: "codegraph.walk/1", name: "down", direction: "down", levels: ["operation"], roots: "sources", reach: { maxDepth: 2 } },
  { kind: "codegraph.walk/1", name: "q", context: { quotes: "explain" }, closure: "all", trivial: "ask" },
];

const SHAPES = ["block", "scc"] as const;

function current(): Record<string, unknown> {
  const out: Record<string, unknown> = {
    DEFAULT_WALK_DEFINITION: JSON.stringify(DEFAULT_WALK_DEFINITION),
    EXPLAIN_WALK_DEFINITION: JSON.stringify(EXPLAIN_WALK_DEFINITION),
    explain: Object.fromEntries(
      BASE_LEVELS.flatMap((level) => SHAPES.map((shape) => [`${level}/${shape}`, { system: sha256(EXPLAIN.system(level, shape)), schema: sha256(JSON.stringify(responseJsonSchema(level, shape))) }])),
    ),
    definitions: DEFINITIONS.map((json) => {
      const definition = parseWalkDefinition(json);
      const compiled = compileDefinition(definition);
      return {
        json: JSON.stringify(definitionToJson(definition)),
        digest: definitionDigest(definition),
        answerDigest: answerDigestOf(compiled.answer),
        systems: Object.fromEntries(BASE_LEVELS.flatMap((level) => SHAPES.map((shape) => [`${level}/${shape}`, sha256(compiled.system(level, shape))]))),
      };
    }),
    fixtures: {} as Record<string, unknown>,
  };
  for (const lang of FIXTURE_LANGS) {
    const loaded = loadFixture(lang);
    const { units, walk } = planned(loaded);
    const compiled = compileDefinition(parseWalkDefinition({ kind: "codegraph.walk/1" }));
    const specs = { explain: EXPLAIN, walk: compiled.spec({ graph: loaded.graph, view: identityView, units, walk }) };
    const perSpec: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(specs)) {
      for (const depth of [1, 2]) {
        const p = planned(loaded, { spec, plan: { depth, models: { leaf: "m", rollup: "r" } } });
        const prompts = p.walk.units.flatMap((unit) => renderPrompts(p.pack(unit.id), 4).map((prompt) => `${prompt.system}\u0000${prompt.user}`));
        perSpec[`${name}/${depth}`] = {
          units: sha256(JSON.stringify({ operations: [...p.units.operations.keys()], types: [...p.units.types.keys()], modules: [...p.units.modules.keys()] })),
          walk: sha256(JSON.stringify(p.walk.units)),
          steps: sha256(JSON.stringify(p.plan.steps.map((s) => [s.unit.id, s.status, s.fingerprint, s.calls, s.promptTokens, s.completionTokens]))),
          estimates: JSON.stringify(p.plan.estimates),
          prompts: sha256(prompts.join("\u0001")),
          count: p.walk.units.length,
        };
      }
    }
    (out["fixtures"] as Record<string, unknown>)[lang] = perSpec;
  }
  return out;
}

describe("with neither option, nothing moved", () => {
  const now = current();
  if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] === "1") writeFileSync(PINNED, `${JSON.stringify(now, null, 1)}`);
  const before = JSON.parse(readFileSync(PINNED, "utf8")) as Record<string, unknown>;

  it("the printable definitions print what they printed", () => {
    expect(now["DEFAULT_WALK_DEFINITION"]).toBe(before["DEFAULT_WALK_DEFINITION"]);
    expect(now["EXPLAIN_WALK_DEFINITION"]).toBe(before["EXPLAIN_WALK_DEFINITION"]);
  });

  it("explain's system messages and response schemas, per level and shape", () => {
    expect(now["explain"]).toEqual(before["explain"]);
  });

  it("a definition that does not name the level: canonical bytes, digest, answer digest, system messages", () => {
    expect(now["definitions"]).toEqual(before["definitions"]);
  });

  for (const lang of FIXTURE_LANGS) {
    it(`on ${lang}: units, order, steps, fingerprints, estimates and prompts, under explain and the default walk`, () => {
      expect((now["fixtures"] as Record<string, unknown>)[lang]).toEqual((before["fixtures"] as Record<string, unknown>)[lang]);
    });
  }
});
