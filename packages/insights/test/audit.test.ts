import { parseBoundaries } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { auditAnswers, auditRules } from "../src/audit.js";
import type { BoundarySample } from "../src/sample.js";

/** The audit's reader (BD-10): a precision per rule over its answered sample, a list for removal, nothing rewritten. */

const boundaries = parseBoundaries({
  kind: "codegraph.boundaries/1",
  inbound: { annotations: { GetMapping: "inbound query" }, operations: { call: "framework callback", run: "temporal" }, types: { "*Job": "temporal" } },
});
const sample: BoundarySample = {
  perRule: 3,
  rules: [
    { rule: "inbound.annotations:GetMapping", rows: 10, ids: ["a", "b", "c"] },
    { rule: "inbound.types:*Job", rows: 2, ids: ["j1", "j2"] },
    { rule: "inbound.operations:call", rows: 40, ids: ["x", "y", "z"] },
    { rule: "inbound.operations:run", rows: 1, ids: ["r"] },
  ],
  ids: new Set(["a", "b", "c", "j1", "j2", "x", "y", "z", "r"]),
};
const record = (id: string, entry: string, stimulus: string) => ({ id, block: { entry, stimulus } });

describe("the audit's precision per rule", () => {
  const answers = auditAnswers([
    record("a", "yes", "inbound query"),
    record("b", "yes", "inbound request"),
    record("c", "unsure", "none"),
    record("j1", "yes", "temporal"),
    record("j2", "yes", "temporal"),
    record("x", "no", "none"),
    record("y", "no", "none"),
    record("z", "yes", "framework callback"),
    { id: "r", block: { answer: "no verdict" } },
  ]);

  it("counts yes over yes + no, unsure apart, and the kind the confirmed rows agree on", () => {
    const report = auditRules(boundaries, sample, answers, { broad: ["inbound.operations:call", "inbound.operations:run"] });
    expect(report.rules.map((rule) => [rule.rule, rule.answered, rule.confirmed, rule.unsure, rule.kindAgrees, rule.precision])).toEqual([
      ["inbound.annotations:GetMapping", 2, 2, 1, 1, 1],
      ["inbound.types:*Job", 2, 2, 0, 2, 1],
      ["inbound.operations:call", 3, 1, 0, 1, 1 / 3],
      ["inbound.operations:run", 0, 0, 0, 0, null],
    ]);
    expect(report.remove).toEqual(["inbound.operations:call"]);
    expect(report.unauditedBroad).toEqual(["inbound.operations:run"]);
    expect(report.threshold).toBe(0.8);
  });

  it("the threshold is the person's", () => {
    expect(auditRules(boundaries, sample, answers, { threshold: 0.3 }).remove).toEqual([]);
  });
});
