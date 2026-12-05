import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { READING_BLOCKS, READING_ENVELOPE, type FieldShape, type ShapeFields, type Slot } from "@codegraph/domain";
import { BLOCKS, ORIGINS, Rule, type InsightRecord } from "@codegraph/insights";
import { readingsFromRecords } from "../src/commands/domain.js";

/**
 * THE PIN (PLAN.md §31.7): `@codegraph/domain` declares the readings it reads, and never imports
 * `@codegraph/insights`; the CLI, which imports both, holds them equal. Every key of explain's prompt-3 answer
 * blocks (operation, type, module, directory, and a rule) is a key of the readings, with the same nullability,
 * optionality and closed vocabularies, and the reverse — less the keys listed as not read (none: the readings
 * declare every field of §31.3). A field added on either side fails here. Then records of prompt 3, drawn as
 * insights' own store suite draws them, are projected and accepted by the lowering's parser.
 */

/** Keys of explain's blocks the readings do not declare, by level. Empty: every one is declared. */
const NOT_READ: Readonly<Record<string, readonly string[]>> = { operation: [], type: [], module: [], directory: [] };

/** One normal form for both sides: a tree of kinds, flags explicit, vocabularies sorted. */
type Norm =
  | { k: "string" | "number" | "boolean" }
  | { k: "enum"; values: string[] }
  | { k: "list"; of: NormSlot }
  | { k: "object"; fields: Record<string, NormSlot> };
interface NormSlot {
  shape: Norm;
  nullable: boolean;
  optional: boolean;
}

interface ZodDef {
  type: string;
  innerType?: ZodLike;
  element?: ZodLike;
  shape?: Record<string, ZodLike>;
  entries?: Record<string, string>;
}
interface ZodLike {
  _zod: { def: ZodDef };
}

function fromZod(schema: ZodLike): NormSlot {
  let current = schema;
  let nullable = false;
  let optional = false;
  for (;;) {
    const def = current._zod.def;
    if (def.type === "optional" && def.innerType !== undefined) optional = true;
    else if (def.type === "nullable" && def.innerType !== undefined) nullable = true;
    else break;
    current = def.innerType;
  }
  const def = current._zod.def;
  let shape: Norm;
  switch (def.type) {
    case "string":
    case "number":
    case "boolean":
      shape = { k: def.type };
      break;
    case "enum":
      shape = { k: "enum", values: Object.values(def.entries ?? {}).sort() };
      break;
    case "array":
      shape = { k: "list", of: fromZod(def.element as ZodLike) };
      break;
    case "object":
      shape = { k: "object", fields: Object.fromEntries(Object.entries(def.shape ?? {}).map(([key, value]) => [key, fromZod(value)])) };
      break;
    default:
      throw new Error(`a zod type the readings cannot restate: ${def.type}`);
  }
  return { shape, nullable, optional };
}

function fromShape(shape: FieldShape): Norm {
  switch (shape.k) {
    case "string":
    case "number":
    case "boolean":
      return { k: shape.k };
    case "enum":
      return { k: "enum", values: [...shape.values].sort() };
    case "list":
      return { k: "list", of: { shape: fromShape(shape.of), nullable: false, optional: false } };
    case "object":
      return { k: "object", fields: fromFields(shape.fields) };
  }
}
const fromSlot = (slot: Slot): NormSlot => ({ shape: fromShape(slot.shape), nullable: slot.nullable === true, optional: slot.optional === true });
const fromFields = (fields: ShapeFields): Record<string, NormSlot> => Object.fromEntries(Object.entries(fields).map(([key, slot]) => [key, fromSlot(slot)]));

const LEVELS = ["operation", "type", "module", "directory"] as const;

describe("the readings, pinned to explain's prompt-3 blocks", () => {
  it.each(LEVELS)("%s: the same keys, nullability, optionality and vocabularies, both ways", (level) => {
    const explain = fromZod(BLOCKS[level] as unknown as ZodLike).shape as Extract<Norm, { k: "object" }>;
    for (const key of NOT_READ[level] ?? []) delete explain.fields[key];
    expect(fromFields(READING_BLOCKS[level])).toEqual(explain.fields);
  });

  it("a rule: the stored rule, its roles prompt 3's (receiverField, argumentField)", () => {
    const rules = fromFields(READING_BLOCKS.operation)["rules"];
    expect(rules?.shape).toEqual({ k: "list", of: fromZod(Rule as unknown as ZodLike) });
  });

  it("the envelope: a reading's origin is the record's", () => {
    expect(fromFields(READING_ENVELOPE)["origin"]).toEqual({ shape: { k: "enum", values: [...ORIGINS].sort() }, nullable: false, optional: true });
  });

  it("bites: a key explain gained, or one the readings gained, fails", () => {
    const explain = (fromZod(BLOCKS.type as unknown as ZodLike).shape as Extract<Norm, { k: "object" }>).fields;
    expect({ ...fromFields(READING_BLOCKS.type), extra: explain["identity"] }).not.toEqual(explain);
    expect(fromFields(READING_BLOCKS.type)).not.toEqual({ ...explain, identity: { ...explain["identity"], nullable: false } });
  });
});

// The prompt-3 arbitraries of insights' store suite (`packages/insights/test/store.test.ts`), restated: a test file
// exports nothing, and importing it would run its suite here.
const wild = fc.string({ unit: "binary", maxLength: 12 });
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
const confidence = fc.double({ noNaN: true, noDefaultInfinity: true });
const strip = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const wordArb = fc.record({ word: wild, in: fc.array(wild, { maxLength: 2 }), concern: fc.constantFrom("domain", "technical", "ambiguous"), sense: wild, meaning: wild, confidence });
const wordsArb = maybe(fc.array(wordArb, { maxLength: 3 }));
const glossaryArb = fc.record({
  word: wild, concern: fc.constantFrom("domain", "technical", "ambiguous"), sense: wild, meaning: wild, polysemous: fc.boolean(),
  senses: fc.array(fc.record({ in: wild, sense: wild }), { maxLength: 2 }),
});
const effectArb = fc.record({ kind: fc.constantFrom("write", "raise", "return", "call", "emit"), target: wild, value: fc.option(wild, { nil: null }), matched: fc.option(fc.boolean(), { nil: null }) });
const rule3Arb = fc.record({
  name: wild, kind: fc.constantFrom("guard", "branch", "loop"), when: wild,
  inputs: fc.array(fc.record({ name: wild, role: fc.constantFrom("parameter", "receiverField", "argumentField", "local", "result", "constant") }), { maxLength: 2 }),
  effects: fc.array(effectArb, { maxLength: 2 }), otherwise: fc.array(effectArb, { maxLength: 2 }), token: wild, at: fc.record({ file: wild, line: fc.nat() }),
});
const ref = fc.option(wild, { nil: null });
const line = fc.option(fc.nat(), { nil: null });
const module3Arb = fc.record({
  name: wild, description: wild, serviceKind: fc.option(fc.constantFrom("domainService", "applicationService", "infrastructureService", "repository", "notDomain"), { nil: null }),
  boundedContextHint: fc.option(fc.record({ name: wild, rationale: wild }), { nil: null }), sharedKernelHint: fc.option(wild, { nil: null }),
  ubiquitousLanguage: fc.array(fc.record({ term: wild, definition: wild }), { maxLength: 2 }), words: wordsArb, glossary: maybe(fc.array(glossaryArb, { maxLength: 2 })), confidence,
}).map(strip);
const block3Arb = {
  operation: fc.record({
    name: wild, description: wild, safe: fc.boolean(), idempotent: fc.option(fc.boolean(), { nil: null }),
    handles: fc.option(fc.record({ command: ref, name: wild }), { nil: null }),
    emits: fc.array(fc.record({ event: ref, name: wild, kind: fc.constantFrom("internal", "external", "error", "temporal"), at: line }), { maxLength: 2 }),
    preconditions: fc.array(fc.record({ name: wild, predicate: wild, violationReason: wild, at: line }), { maxLength: 2 }),
    usesSpi: fc.array(fc.record({ port: ref, name: wild, capability: wild }), { maxLength: 2 }),
    rules: maybe(fc.array(rule3Arb, { maxLength: 2 })), words: wordsArb, confidence,
  }).map(strip),
  type: fc.record({
    name: wild, description: wild, concept: fc.constantFrom("entity", "aggregate", "repository", "event"), eventKind: fc.option(fc.constantFrom("internal", "error"), { nil: null }),
    interfaceRole: fc.option(fc.constantFrom("API", "SPI"), { nil: null }), syncPattern: fc.option(fc.constantFrom("synchronous-query", "asynchronous-projection"), { nil: null }),
    identity: ref, contains: fc.array(wild, { maxLength: 2 }), repositoryFor: ref, about: ref, sourcedFrom: ref,
    invariants: fc.array(fc.record({ name: wild, predicate: wild, enforcement: fc.constantFrom("rejection", "compensation", "alert"), over: fc.array(wild, { maxLength: 2 }), enforcedBy: fc.array(wild, { maxLength: 2 }) }), { maxLength: 2 }),
    stateMachine: fc.option(fc.record({ field: wild, states: fc.array(wild, { maxLength: 2 }), transitions: fc.array(fc.record({ from: wild, to: wild, operation: wild })) }), { nil: null }),
    words: wordsArb, confidence,
  }).map(strip),
  module: module3Arb,
  directory: module3Arb,
};
const recordArb = fc
  .constantFrom(...LEVELS)
  .chain((level) => fc.record({ origin: fc.constantFrom("llm", "template"), block: block3Arb[level] }).map((r) => ({ level, ...r })));

describe("records of prompt 3, projected", () => {
  it("any record insights' store suite draws is accepted by the lowering's parser, one reading per record", () => {
    fc.assert(
      fc.property(fc.array(recordArb, { maxLength: 6 }), (drawn) => {
        const records = drawn.map((r, index) => ({ t: "i", id: `id-${index}`, kind: "k", prompt: "3", fingerprint: "0".repeat(64), ...r }) as unknown as InsightRecord);
        const { readings, earlier } = readingsFromRecords(records);
        expect(readings.size).toBe(records.length);
        expect(earlier).toEqual({ llm: 0, template: 0 });
      }),
      { numRuns: 200 },
    );
  });
});
