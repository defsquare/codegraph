import { describe, expect, it } from "vitest";
import { CHECKS_METADATA } from "../src/checks.js";
import { CLAIMS_KIND, claimsOf, type ClaimSource } from "../src/claims.js";
import type { WalkRecord } from "../src/schema.js";

/** `claimsOf` (PLAN.md §25.4): the stores' records as flat claims, ordered, every key present; the CLI suite reads real stores. */

const FP = "0".repeat(64);
const rec = (id: string, block: Record<string, unknown>, extra: Partial<WalkRecord> = {}): WalkRecord =>
  ({ t: "i", id, level: "type", kind: "class", origin: "llm", fingerprint: FP, block, ...extra }) as WalkRecord;

describe("claimsOf", () => {
  const sources: ClaimSource[] = [
    { store: "m.zeta.walk.db", walk: "zeta", header: undefined, records: [rec("b", { answer: "x", z2: 1, z1: [], description: "d", confidence: 0.25 })] },
    {
      store: "m.alpha.walk.db", walk: "alpha", header: undefined,
      records: [
        rec("b", { answer: "x", who: null, description: "d", confidence: "?" }, { metadata: { [CHECKS_METADATA.field("who")]: "entity", [CHECKS_METADATA.lost("who")]: "1" } }),
        rec("a", { answer: "x", description: "d", confidence: 1 }),
      ],
    },
  ];

  it("orders walks by name and claims by entity then walk, keeping the block's field order; the block's own keys are no claim", () => {
    const doc = claimsOf(sources, "m.jsonl");
    expect(doc.kind).toBe(CLAIMS_KIND);
    expect(doc.walks.map((w) => [w.name, w.version, w.digest, w.models, w.records])).toEqual([["alpha", null, null, null, 2], ["zeta", null, null, null, 1]]);
    expect(doc.claims.map((c) => `${c.entity} ${c.walk}.${c.field}`)).toEqual(["b alpha.who", "b zeta.z2", "b zeta.z1"]);
    expect(doc.claims[0]).toMatchObject({ value: null, confidence: null, model: null, name: null, file: null, checked: { kinds: ["entity"], lost: 1 } });
    expect(doc.claims[1]).toMatchObject({ value: 1, confidence: 0.25, checked: null });
  });

  it("--id keeps one entity's; the walks are still all listed", () => {
    const doc = claimsOf(sources, "m.jsonl", "a");
    expect(doc.id).toBe("a");
    expect(doc.claims).toEqual([]);
    expect(doc.walks).toHaveLength(2);
  });
});
