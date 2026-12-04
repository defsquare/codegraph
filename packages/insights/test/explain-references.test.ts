import { describe, expect, it } from "vitest";
import { CHECKS_METADATA } from "../src/checks.js";
import { contextPackFor } from "../src/context.js";
import { EXPLAIN_WALK, explainWithRules } from "../src/explain-spec.js";
import { planRun } from "../src/plan.js";
import { renderPrompts, shownBy } from "../src/prompt.js";
import { memoryBook } from "../src/records.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import type { OperationBlock, TypeBlock, WalkRecord } from "../src/schema.js";
import type { WalkSpec } from "../src/spec.js";
import { RUN_OPTIONS, WALK_OPTIONS, javaWalk, schemaCompleter } from "./definition-fixture.js";

/**
 * M31b (PLAN.md §31.5): WHAT IS KEPT OF A PROMPT-3 REFERENCE. An entity must be an id the prompt wrote, a field a field
 * the prompt showed of this type, a line a line of the member's own shown source. What fails is nulled, or the item
 * dropped, and counted in the record's metadata; what holds is kept as answered, and an answer whose every reference
 * holds writes no `checks.*`. Counted by hand on fixtures/java: StockGuard.ensure throws EmptyBasketException at line 13
 * of a source shown 11-20; StockGuard.check is shown 22-23; Order declares MAX_LINES, trail and channel.
 */

const { walk, base } = javaWalk();
const SPECS: readonly (readonly [string, WalkSpec])[] = [
  ["explain --no-rules", EXPLAIN_WALK],
  ["explain", explainWithRules(base.units)],
];

const ENSURE = "java:com.acme.order/StockGuard.ensure(int)";
const CHECK = "java:com.acme.order/StockGuard.check(int)";
const EMPTY = "java:com.acme.order/EmptyBasketException";
const ORDER = "java:com.acme.order/Order";
const CHANNEL = "java:com.acme.order/Order.channel()";
const NEVER = "java:com.acme.order/Invented";

function packOf(spec: WalkSpec, id: string) {
  const env = { ...base, spec, records: memoryBook([], spec), depth: 1, maxLines: 200, terms: 60 };
  const pack = contextPackFor(walk.unitOf.get(id)!, env);
  const member = pack.members.find((m) => m.id === id)!;
  return { member, shown: shownBy(pack, renderPrompts(pack, 12)[0]!) };
}

const OPERATION: OperationBlock = {
  name: "Ensure stock", description: "Refuses a negative quantity.", safe: true, idempotent: true,
  handles: { command: EMPTY, name: "Ensure" },
  emits: [{ event: EMPTY, name: "Basket empty", kind: "error", at: 13 }],
  preconditions: [{ name: "Quantity is positive", predicate: "quantity >= 0", violationReason: "negative quantity", at: 12 }],
  usesSpi: [{ port: null, name: "Stock", capability: "persistence" }],
  words: [], confidence: 0.8,
};
const TYPE: TypeBlock = {
  name: "Order", description: "An order.", concept: "aggregate", eventKind: null, interfaceRole: null, syncPattern: null,
  identity: "channel", contains: [CHANNEL], repositoryFor: null, about: null, sourcedFrom: null,
  invariants: [{ name: "Lines bounded", predicate: "at most MAX_LINES", enforcement: "rejection", over: ["MAX_LINES", "trail"], enforcedBy: [CHANNEL] }],
  stateMachine: { field: "channel", states: ["WEB", "SHOP"], transitions: [{ from: "WEB", to: "SHOP", operation: CHANNEL }] },
  words: [], confidence: 0.7,
};

const checkKeys = (metadata: Readonly<Record<string, string>> | undefined): string[] => Object.keys(metadata ?? {}).filter((key) => key.startsWith("checks.") && !key.includes(".rules"));

describe.each(SPECS)("%s keeps a prompt-3 reference only where the prompt showed it", (_name, spec) => {
  it("is not vacuous: what the good answers cite was shown", () => {
    const ensure = packOf(spec, ENSURE);
    expect(ensure.shown.ids.has(EMPTY)).toBe(true);
    expect(ensure.member.source?.shown).toEqual([[11, 20]]);
    const order = packOf(spec, ORDER);
    expect(order.shown.fields?.get(ORDER)).toEqual(["MAX_LINES", "channel", "trail"]);
    expect(order.shown.ids.has(CHANNEL)).toBe(true);
  });

  it("an answer whose every reference holds loses nothing and writes no check of its own", () => {
    const ensure = packOf(spec, ENSURE);
    const kept = spec.keep({ ...OPERATION, ...(spec === EXPLAIN_WALK ? {} : { rules: [] }) }, ensure.member, ensure.shown);
    const { rules: _rules, ...block } = kept.block as OperationBlock;
    expect(block).toEqual(OPERATION);
    expect(checkKeys(kept.metadata).filter((key) => !["checks.dropped", "checks.nulled"].includes(key))).toEqual([]);
    if (spec === EXPLAIN_WALK) expect(kept.metadata).toBeUndefined();
    const order = packOf(spec, ORDER);
    const type = spec.keep(TYPE, order.member, order.shown);
    expect(type.block).toEqual(TYPE);
    expect(type.metadata).toBeUndefined();
  });

  it("an operation: an id never written nulled, a line of another cycle member nulled, each counted; the rest kept", () => {
    const ensure = packOf(spec, ENSURE);
    const check = packOf(spec, CHECK);
    // A cycle's prompt shows every member's source: both slices were shown, only ensure's is its own.
    const shown = { ...ensure.shown, slices: [...ensure.shown.slices, ...check.shown.slices] };
    const answer: OperationBlock = {
      ...OPERATION,
      handles: { command: NEVER, name: "Ensure" },
      emits: [{ event: NEVER, name: "Invented", kind: "internal", at: 22 }, { event: EMPTY, name: "Basket empty", kind: "error", at: 13 }],
      preconditions: [{ name: "Quantity is positive", predicate: "quantity >= 0", violationReason: "negative quantity", at: 22 }],
      usesSpi: [{ port: NEVER, name: "Stock", capability: "persistence" }],
    };
    const kept = spec.keep({ ...answer, ...(spec === EXPLAIN_WALK ? {} : { rules: [] }) }, ensure.member, shown);
    const block = kept.block as OperationBlock;
    expect(block.handles).toEqual({ command: null, name: "Ensure" });
    expect(block.emits).toEqual([{ event: null, name: "Invented", kind: "internal", at: null }, answer.emits[1]]);
    expect(block.preconditions).toEqual([{ ...answer.preconditions[0], at: null }]);
    expect(block.usesSpi).toEqual([{ port: null, name: "Stock", capability: "persistence" }]);
    expect([block.name, block.description, block.safe, block.confidence]).toEqual([answer.name, answer.description, answer.safe, answer.confidence]);
    const m = kept.metadata ?? {};
    expect(m[CHECKS_METADATA.nulled]).toBe("5");
    expect(m[CHECKS_METADATA.dropped]).toBe("0");
    expect([m[CHECKS_METADATA.field("handles")], m[CHECKS_METADATA.lost("handles")]]).toEqual(["entity", "1"]);
    expect([m[CHECKS_METADATA.field("emits")], m[CHECKS_METADATA.lost("emits")]]).toEqual(["entity,line", "2"]);
    expect([m[CHECKS_METADATA.field("preconditions")], m[CHECKS_METADATA.lost("preconditions")]]).toEqual(["line", "1"]);
    expect([m[CHECKS_METADATA.field("usesSpi")], m[CHECKS_METADATA.lost("usesSpi")]]).toEqual(["entity", "1"]);
  });

  it("a line on a member the prompt did not show in full, or whose source is missing, is nulled", () => {
    const ensure = packOf(spec, ENSURE);
    const unseen = spec.keep({ ...OPERATION, ...(spec === EXPLAIN_WALK ? {} : { rules: [] }) }, undefined, ensure.shown);
    expect((unseen.block as OperationBlock).emits[0]?.at).toBeNull();
    expect((unseen.block as OperationBlock).preconditions[0]?.at).toBeNull();
    const missing = { ...ensure.member, source: { ...ensure.member.source!, missing: true, text: "", shown: [] as [number, number][] } };
    expect((spec.keep({ ...OPERATION }, missing, ensure.shown).block as OperationBlock).emits[0]?.at).toBeNull();
  });

  it("a type: a field it does not hold nulled or dropped, an id never written dropped or nulled, each counted", () => {
    const order = packOf(spec, ORDER);
    const answer: TypeBlock = {
      ...TYPE,
      identity: "id",
      contains: [NEVER, CHANNEL],
      repositoryFor: NEVER,
      about: ORDER,
      invariants: [{ ...TYPE.invariants[0]!, over: ["MAX_LINES", "total"], enforcedBy: [NEVER, CHANNEL] }],
      stateMachine: { field: "channel", states: ["WEB"], transitions: [{ from: "WEB", to: "SHOP", operation: NEVER }, { from: "SHOP", to: "WEB", operation: CHANNEL }] },
    };
    const kept = spec.keep(answer, order.member, order.shown);
    const block = kept.block as TypeBlock;
    expect(block.identity).toBeNull();
    expect(block.contains).toEqual([CHANNEL]);
    expect(block.repositoryFor).toBeNull();
    expect(block.about).toBe(ORDER);
    expect(block.invariants).toEqual([{ ...TYPE.invariants[0]!, over: ["MAX_LINES"], enforcedBy: [CHANNEL] }]);
    expect(block.stateMachine).toEqual({ field: "channel", states: ["WEB"], transitions: [{ from: "SHOP", to: "WEB", operation: CHANNEL }] });
    expect([block.name, block.concept, block.confidence]).toEqual([answer.name, answer.concept, answer.confidence]);
    const m = kept.metadata ?? {};
    expect([m[CHECKS_METADATA.nulled], m[CHECKS_METADATA.dropped]]).toEqual(["2", "4"]);
    expect([m[CHECKS_METADATA.field("identity")], m[CHECKS_METADATA.lost("identity")]]).toEqual(["field", "1"]);
    expect([m[CHECKS_METADATA.field("contains")], m[CHECKS_METADATA.lost("contains")]]).toEqual(["entity", "1"]);
    expect([m[CHECKS_METADATA.field("repositoryFor")], m[CHECKS_METADATA.lost("repositoryFor")]]).toEqual(["entity", "1"]);
    expect([m[CHECKS_METADATA.field("invariants")], m[CHECKS_METADATA.lost("invariants")]]).toEqual(["entity,field", "2"]);
    expect([m[CHECKS_METADATA.field("stateMachine")], m[CHECKS_METADATA.lost("stateMachine")]]).toEqual(["entity,field", "1"]);
    expect(m[CHECKS_METADATA.field("about")]).toBeUndefined();
  });

  it("a state machine whose field the type does not hold is nulled whole: its field cannot be null", () => {
    const order = packOf(spec, ORDER);
    const kept = spec.keep({ ...TYPE, stateMachine: { ...TYPE.stateMachine!, field: "status" } }, order.member, order.shown);
    expect((kept.block as TypeBlock).stateMachine).toBeNull();
    expect(kept.metadata?.[CHECKS_METADATA.lost("stateMachine")]).toBe("1");
    expect(kept.metadata?.[CHECKS_METADATA.nulled]).toBe("1");
  });

  it("a field shown of ANOTHER type of the prompt does not pass", () => {
    const order = packOf(spec, ORDER);
    const shown = { ...order.shown, fields: new Map([["java:com.acme.order/Other", ["status"]], [ORDER, order.shown.fields?.get(ORDER) ?? []]]) };
    expect((spec.keep({ ...TYPE, identity: "status" }, order.member, shown).block as TypeBlock).identity).toBeNull();
  });
});

describe("a run: what the store holds of a fabricating model", () => {
  /** Every operation answers a command and an event that were never written, on a line never shown; every type, a field it does not hold. */
  function fabricating(): Completer {
    const inner = schemaCompleter(walk);
    return async (request: CompletionRequest) => {
      const completion = await inner(request);
      const json = completion.json as Record<string, unknown>;
      if (request.schemaName === "codegraph_operation") {
        return { ...completion, json: { ...json, handles: { command: NEVER, name: "Invented" }, emits: [{ event: NEVER, name: "Invented", kind: "internal", at: 100_000 }], preconditions: [], usesSpi: [] } };
      }
      if (request.schemaName === "codegraph_type") {
        return { ...completion, json: { ...json, identity: "noSuchField", contains: [NEVER], repositoryFor: null, about: null, invariants: [], stateMachine: null } };
      }
      return completion;
    };
  }

  it("nulls and drops on every asked unit and counts it; a templated member and a module carry no check", { timeout: 60_000 }, async () => {
    const spec = EXPLAIN_WALK;
    const plan = planRun(walk, new Map(), { ...base, spec }, WALK_OPTIONS);
    const result = await executeRun(plan, { ...base, spec }, new Map(), fabricating(), RUN_OPTIONS, { concurrency: 1 });
    expect(result.failures).toEqual([]);
    const records = result.records as unknown as WalkRecord[];
    const asked = records.filter((r) => r.origin === "llm" && r.level === "operation" && (r.scc ?? []).length === 0);
    expect(asked.length).toBeGreaterThan(10);
    for (const record of asked) {
      const block = record.block as unknown as OperationBlock;
      expect(block.handles, record.id).toEqual({ command: null, name: "Invented" });
      expect(block.emits, record.id).toEqual([{ event: null, name: "Invented", kind: "internal", at: null }]);
      expect(record.metadata?.[CHECKS_METADATA.nulled], record.id).toBe("3");
    }
    const types = records.filter((r) => r.level === "type" && (r.scc ?? []).length === 0);
    expect(types.length).toBeGreaterThan(5);
    for (const record of types) {
      expect((record.block as unknown as TypeBlock).identity, record.id).toBeNull();
      expect((record.block as unknown as TypeBlock).contains, record.id).toEqual([]);
      expect(record.metadata?.[CHECKS_METADATA.dropped], record.id).toBe("1");
    }
    for (const record of records.filter((r) => r.origin === "template" || r.level === "module")) {
      expect(record.metadata, record.id).toBeUndefined();
      if (record.origin === "template") expect((record.block as unknown as OperationBlock).handles).toBeNull();
    }
  });
});
