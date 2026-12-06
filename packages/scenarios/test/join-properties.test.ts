import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Model } from "@codegraph/core";
import { joinOf, parseRefusals, parseTwin, refusalsOfDomain, targetsOf, type JoinInput, type ModelRefusal, type ScenariosDocument, type Selection } from "../src/index.js";
import { behaviourOf, json, loweredOf, MODEL } from "./fixture.js";

/**
 * THE JOIN'S CONTRACT, over the fixture and generated refusals documents:
 * two runs give the same bytes; the order of a refusals document (its
 * commands, each command's refusals) and of the model's records changes no
 * byte; every refusal a target joins is one of the entry's command's, and
 * carries its code; and a join only ADDS members to M32a's document.
 */

const document = behaviourOf();
const RAW = json("refusals.json") as { kind: string; commands: { command: string; operation: string; refusals: unknown[] }[] };
const TWIN = parseTwin(json("twin.json"));
const ENTRIES = ["complete_order", "ship_order", "ts:app%2Froutes.ts/routes#26:13", "ts:app%2Froutes-v2.ts/routesV2#10:13"];

const byCode = (raw: unknown = RAW): JoinInput => ({ source: "document", refusals: parseRefusals(raw), twin: TWIN });
const text = (input: JoinInput, behaviour = document): string =>
  ENTRIES.map((entry) => JSON.stringify(joinOf(behaviour, { entry, fail: [], pass: [] }, input))).join("\n");

function shuffle<T>(items: readonly T[], keys: readonly number[]): T[] {
  return items.map((item, index) => ({ item, key: keys[index] ?? 0, index })).sort((a, b) => a.key - b.key || a.index - b.index).map(({ item }) => item);
}

describe("determinism", () => {
  it("two runs give the same bytes, by code and by line", () => {
    expect(text(byCode())).toBe(text(byCode()));
    expect(text({ source: "lowered", refusals: refusalsOfDomain(loweredOf()) })).toBe(text({ source: "lowered", refusals: refusalsOfDomain(loweredOf()) }));
  });

  it("shuffling the commands of the refusals document, or the refusals of each, changes no byte", () => {
    const expected = text(byCode());
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: RAW.commands.length, maxLength: RAW.commands.length }), fc.array(fc.array(fc.nat(), { minLength: 8, maxLength: 8 }), { minLength: RAW.commands.length, maxLength: RAW.commands.length }), (commandKeys, refusalKeys) => {
        const commands = RAW.commands.map((command, index) => ({ ...command, refusals: shuffle(command.refusals, refusalKeys[index] ?? []) }));
        expect(text(byCode({ ...RAW, commands: shuffle(commands, commandKeys) }))).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });

  it("the order of the model's records changes no byte of the join by line", () => {
    const expected = text({ source: "lowered", refusals: refusalsOfDomain(loweredOf()) });
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: MODEL.entities.length, maxLength: MODEL.entities.length }), fc.array(fc.nat(), { minLength: MODEL.edges.length, maxLength: MODEL.edges.length }), (entityKeys, edgeKeys) => {
        const shuffled: Model = { ...MODEL, entities: shuffle(MODEL.entities, entityKeys), edges: shuffle(MODEL.edges, edgeKeys) };
        expect(text({ source: "lowered", refusals: refusalsOfDomain(loweredOf(shuffled)) }, behaviourOf(shuffled))).toBe(expected);
      }),
      { numRuns: 10 },
    );
  });
});

// Generated refusals documents: commands over a few names and handlers, refusals over the fixture's codes and others.
const CODES = ["UNAUTHORIZED", "INPUT_INVALID", "AMOUNT_NEGATIVE", "ORDER_ALREADY_COMPLETED", "MAIL_REJECTED", "CORRUPT_ROW", "ORDER_NOT_FOUND", "OTHER"];
const arbitraryRefusal = fc.record(
  { kind: fc.constantFrom("precondition", "not-in-state", "not-found", "invariant"), name: fc.constantFrom("a", "b", "c"), code: fc.constantFrom(...CODES), statedIn: fc.constantFrom("Order", "Money") },
  { requiredKeys: ["kind"] },
);
const arbitraryDocument = fc
  .uniqueArray(fc.record({ command: fc.constantFrom("CompleteOrder", "ShipOrder", "Other"), operation: fc.constantFrom("x", "y"), refusals: fc.array(arbitraryRefusal, { maxLength: 6 }) }), {
    selector: (command) => `${command.command} ${command.operation}`,
    maxLength: 5,
  })
  .map((commands) => ({ kind: "codegraph.refusals/1", commands }));
const arbitraryBinding = fc.record({ command: fc.constantFrom("CompleteOrder", "ShipOrder", "Other"), operation: fc.option(fc.constantFrom("x", "y"), { nil: undefined }) }).map((binding) =>
  binding.operation === undefined ? { command: binding.command } : binding,
);
const key = (refusal: ModelRefusal): string => JSON.stringify([refusal.kind, refusal.name, refusal.code, refusal.statedIn, refusal.text]);

describe("over generated refusals documents", () => {
  it("every refusal a target joins is the entry's command's, carries the target's code, and every such refusal is joined", () => {
    fc.assert(
      fc.property(arbitraryDocument, arbitraryBinding, fc.subarray(["UNAUTHORIZED", "INPUT_INVALID", "4", "7", "MAIL_REJECTED"]), (raw, binding, selected) => {
        const refusals = parseRefusals(raw);
        const twin = parseTwin({ operations: { complete_order: binding } });
        const result = joinOf(document, { entry: "complete_order", fail: selected, pass: [] }, { source: "document", refusals, twin });
        if ("error" in result) throw new Error(JSON.stringify(result.error));
        const joined = result.document;
        const command = joined.join?.command;
        if (command === undefined) {
          expect(joined.targets.every((target) => target.joined === undefined)).toBe(true);
          return;
        }
        const handling = refusals.commands.find((item) => item.command === command.name && item.operation === command.operation)!;
        expect(command.name).toBe(binding.command);
        for (const target of joined.targets) {
          const own = handling.refusals.filter((refusal) => target.code !== undefined && refusal.code === target.code).map(key).sort();
          expect(target.joined!.map(key).sort()).toEqual(own);
          for (const refusal of target.joined!) {
            expect(refusal.by).toBe("code");
            expect(refusal.code).toBe(target.code);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("a join only adds members: without `join` and `joined`, the document is M32a's", () => {
    fc.assert(
      fc.property(arbitraryDocument, arbitraryBinding, fc.constantFrom(...ENTRIES), fc.subarray(["1", "2", "5", "7", "9"]), (raw, binding, entry, fail) => {
        const selection: Selection = { entry, fail: entry === "complete_order" ? fail : [], pass: [] };
        const result = joinOf(document, selection, { source: "document", refusals: parseRefusals(raw), twin: parseTwin({ operations: { complete_order: binding, ship_order: binding } }) });
        const plain = targetsOf(document, selection);
        if ("error" in result || "error" in plain) throw new Error("expected documents");
        const { join: _join, ...rest } = result.document;
        const stripped: ScenariosDocument = { ...rest, targets: rest.targets.map(({ joined: _joined, ...target }) => target) };
        expect(JSON.stringify(stripped)).toBe(JSON.stringify(plain.document));
      }),
      { numRuns: 200 },
    );
  });
});
