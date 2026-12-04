import { describe, expect, it } from "vitest";
import { READINGS_KIND, ReadingsError, parseReadings, readingsDocument } from "../src/index.js";
import { moduleReading, typeReading } from "./toy.js";

/** The readings document: what a file of hand-written readings, or the CLI, hands the lowering. */

const operation = {
  level: "operation",
  name: "Bill an order",
  description: "Issues the order's invoice.",
  safe: false,
  idempotent: false,
  handles: { command: null, name: "BillOrder" },
  emits: [{ event: null, name: "OrderBilled", kind: "internal", at: 19 }],
  preconditions: [{ name: "orderIsKnown", predicate: "the order has a reference", violationReason: "unknown order", at: null }],
  usesSpi: [{ port: "java:x/Ledger", name: "Ledger", capability: "posts documents" }],
  rules: [
    {
      name: "negative",
      kind: "guard",
      when: "quantity < 0",
      inputs: [{ name: "quantity", role: "parameter" }],
      effects: [{ kind: "raise", target: "EmptyBasketException", value: "negative quantity", matched: true }],
      otherwise: [],
      token: "quantity",
      at: { file: "StockGuard.java", line: 12 },
    },
  ],
  confidence: 0.8,
};

describe("parseReadings", () => {
  it("reads the three levels, keyed by entity id, and round-trips", () => {
    const document = { kind: READINGS_KIND, readings: { "java:x/A": typeReading("entity"), "java:x": moduleReading(), "java:x/A.f()": operation } };
    const readings = parseReadings(document);
    expect(readings.size).toBe(3);
    expect(readings.get("java:x/A.f()")?.level).toBe("operation");
    expect(parseReadings(JSON.parse(JSON.stringify(readingsDocument(readings))))).toEqual(readings);
  });

  it("collects every fault, each with its path, before refusing", () => {
    const bad = {
      kind: "codegraph.insights/1",
      readings: {
        "java:x/A": { ...typeReading("entity"), concept: "thing", contains: "java:x/B" },
        "java:x/B": { ...operation, emits: [{ event: null, name: "E", kind: "big", at: "19" }], extra: 1 },
        "java:x/C": { level: "unit" },
      },
    };
    try {
      parseReadings(bad);
      throw new Error("accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ReadingsError);
      expect((error as ReadingsError).faults).toEqual([
        `$.kind: expected "${READINGS_KIND}"`,
        '$.readings["java:x/A"].concept: expected one of boundedContext, module, interface, operation, command, query, reaction, entity, readOnlyEntity, aggregate, stateMachine, repository, event, valueType, enum, domainService, applicationService, infrastructureService, invariant, precondition, postcondition, agreement, reconciliation, notDomain, unknown',
        '$.readings["java:x/A"].contains: expected an array',
        '$.readings["java:x/B"].emits[0].kind: expected one of internal, external, error, temporal',
        '$.readings["java:x/B"].emits[0].at: expected a number',
        '$.readings["java:x/B"].extra: not a field of this reading',
        '$.readings["java:x/C"].level: expected one of operation, type, module, directory',
      ]);
    }
  });
});
