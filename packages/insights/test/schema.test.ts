import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CONCEPT_DEFINITIONS, DOMAIN_CONCEPTS } from "../src/ddd.js";
import { compileDefinition, parseWalkDefinition } from "../src/definition.js";
import type { JsonSchema, ModuleBlock, OperationBlock, Prompt2OperationBlock, TypeBlock } from "../src/schema.js";
import {
  ANSWER_BLOCKS,
  BLOCKS,
  InsightRecord,
  LEVELS,
  PROMPT2_BLOCKS,
  PROMPT_VERSION,
  RULES_ANSWER_BLOCKS,
  StoredInsightRecord,
  WALK_PROMPT_VERSION,
  promptOfBlock,
  WORD_CONCERNS,
  clampConfidence,
  cycleResponseSchema,
  responseJsonSchema,
  responseSchemaName,
  sccResponseSchema,
  strictJsonSchema,
  strictify,
} from "../src/schema.js";
import { definitionWithFields, fieldsJsonArb } from "./definition-fixture.js";

/** Every object node in a JSON Schema, depth-first. */
function objectNodes(node: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(node)) node.forEach((n) => objectNodes(n, out));
  else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record["type"] === "object" && record["properties"] !== undefined) out.push(record);
    for (const value of Object.values(record)) objectNodes(value, out);
  }
  return out;
}

const FORBIDDEN = ["$schema", "$id", "minimum", "maximum", "minLength", "maxLength", "pattern", "format"];

/** The strict dialect: every object requires all its properties and forbids extras; no constraint keyword anywhere. */
function expectStrict(schema: JsonSchema): void {
  const objects = objectNodes(schema);
  expect(objects.length).toBeGreaterThan(0);
  for (const object of objects) {
    const properties = Object.keys(object["properties"] as Record<string, unknown>);
    expect(object["additionalProperties"]).toBe(false);
    expect([...(object["required"] as string[])].sort()).toEqual([...properties].sort());
  }
  const text = JSON.stringify(schema);
  for (const keyword of FORBIDDEN) expect(text).not.toContain(`"${keyword}"`);
}

describe("the response schemas are strict-compatible", () => {
  it.each(LEVELS.flatMap((level) => [[level, "block"] as const, [level, "scc"] as const]))(
    "%s/%s: every object requires all its properties and forbids extras; no constraint keywords",
    (level, shape) => {
      expectStrict(responseJsonSchema(level, shape));
      expect(responseSchemaName(level, shape)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    },
  );

  it("so is every schema a walk definition's field grammar compiles to, block and cycle (PLAN.md §22.2)", () => {
    fc.assert(
      fc.property(fieldsJsonArb, fc.constantFrom(...LEVELS), (fields, level) => {
        const compiled = compileDefinition(parseWalkDefinition(definitionWithFields(fields)));
        for (const zod of [compiled.answer[level], cycleResponseSchema(compiled.answer[level])]) {
          const schema = strictJsonSchema(zod);
          expectStrict(schema);
          expect(strictify(schema)).toEqual(schema);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("emits enums for the closed vocabularies so the model cannot invent a concept", () => {
    const type = responseJsonSchema("type");
    const concept = (type["properties"] as Record<string, { enum?: string[] }>)["concept"];
    expect(concept?.enum).toEqual([...DOMAIN_CONCEPTS]);
  });

  it("strictify is idempotent", () => {
    for (const level of LEVELS) {
      const once = responseJsonSchema(level);
      expect(strictify(once)).toEqual(once);
    }
  });
});

describe("blocks and records", () => {
  it("every domain concept has a one-line definition for the prompt", () => {
    for (const concept of DOMAIN_CONCEPTS) expect(CONCEPT_DEFINITIONS[concept].length).toBeGreaterThan(20);
  });

  it("clamps confidence into [0, 1] instead of rejecting the block", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: false }), (c) => {
        const clamped = clampConfidence({ confidence: c }).confidence;
        expect(clamped).toBeGreaterThanOrEqual(0);
        expect(clamped).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("a cycle response is one block per member id", () => {
    const parsed = sccResponseSchema("operation").safeParse({ members: [] });
    expect(parsed.success).toBe(true);
    const bad = sccResponseSchema("operation").safeParse({ members: [{ id: "x" }] });
    expect(bad.success).toBe(false);
  });

  it("a record is discriminated by level and rejects a block from another level", () => {
    const operation: Prompt2OperationBlock = {
      name: "bill",
      description: "Bills the order.",
      safe: false,
      idempotent: null,
      owner: "entity",
      handlesCommand: null,
      emits: [],
      preconditions: [],
      postconditions: [],
      invariantsEnforced: [],
      usesSpi: [],
      domainTerms: ["order"],
      confidence: 0.8,
    };
    const base = {
      t: "i",
      id: "java:p/A.bill()",
      kind: "method",
      origin: "llm",
      fingerprint: "a".repeat(64),
    };
    expect(InsightRecord.safeParse({ ...base, level: "operation", block: operation }).success).toBe(true);
    expect(InsightRecord.safeParse({ ...base, level: "type", block: operation }).success).toBe(false);
    expect(PROMPT2_BLOCKS.operation.safeParse(operation).success).toBe(true);
  });
});

/* ── prompt 3 (PLAN.md §31.3): the blocks reshaped, beside the shapes of before ── */

const ORDER = "java:com.acme/Order";
const PLACE = "java:com.acme/Order.place(com.acme.PlaceOrder)";
const P3_OPERATION: OperationBlock = {
  name: "Place an order",
  description: "Places the order once its lines are priced.",
  safe: false,
  idempotent: false,
  handles: { command: "java:com.acme/PlaceOrder", name: "Place order" },
  emits: [
    { event: "java:com.acme/OrderPlaced", name: "Order placed", kind: "internal", at: 14 },
    { event: null, name: "Order refused", kind: "error", at: null },
  ],
  preconditions: [{ name: "Order has lines", predicate: "the order holds at least one line", violationReason: "an empty order cannot be placed", at: 12 }],
  usesSpi: [{ port: "java:com.acme/OrderRepository", name: "Order storage", capability: "persistence" }, { port: null, name: "Mailer", capability: "messaging" }],
  rules: [
    {
      name: "An empty order is refused", kind: "guard", when: "the order holds no line",
      inputs: [{ name: "lines", role: "receiverField" }, { name: "command.customer", role: "argumentField" }],
      effects: [{ kind: "raise", target: "EmptyOrder", value: null, matched: true }], otherwise: [], token: "lines", at: { file: "com/acme/Order.java", line: 12 },
    },
  ],
  words: [{ word: "place", in: ["place"], concern: "domain", sense: "submit", meaning: "To submit the order.", confidence: 0.9 }],
  confidence: 0.8,
};
const P3_TYPE: TypeBlock = {
  name: "Order",
  description: "An order and its lines.",
  concept: "aggregate",
  eventKind: null,
  interfaceRole: null,
  syncPattern: null,
  identity: "id",
  contains: ["java:com.acme/OrderLine"],
  repositoryFor: null,
  about: null,
  sourcedFrom: null,
  invariants: [{ name: "Total is the sum of the lines", predicate: "total equals the sum of line amounts", enforcement: "rejection", over: ["total", "lines"], enforcedBy: [PLACE] }],
  stateMachine: { field: "status", states: ["DRAFT", "PLACED"], transitions: [{ from: "DRAFT", to: "PLACED", operation: PLACE }] },
  words: [],
  confidence: 0.7,
};
const P3_MODULE: ModuleBlock = {
  name: "Ordering",
  description: "Orders and their placement.",
  serviceKind: "applicationService",
  boundedContextHint: { name: "Ordering", rationale: "its own language" },
  sharedKernelHint: null,
  ubiquitousLanguage: [{ term: "order", definition: "what a customer asks for" }],
  words: [],
  glossary: [],
  confidence: 0.6,
};
const P3_RECORDS = [
  { t: "i", id: PLACE, level: "operation", kind: "method", origin: "llm", prompt: "3", block: P3_OPERATION, fingerprint: "a".repeat(64) },
  { t: "i", id: ORDER, level: "type", kind: "class", origin: "llm", prompt: "3", block: P3_TYPE, fingerprint: "b".repeat(64) },
  { t: "i", id: "java:com.acme", level: "module", kind: "package", origin: "llm", prompt: "3", block: P3_MODULE, fingerprint: "c".repeat(64) },
  { t: "i", id: "java:com.acme/<dir>", level: "directory", kind: "directory", origin: "llm", prompt: "3", block: { ...P3_MODULE, serviceKind: null }, fingerprint: "d".repeat(64) },
] as const;

describe("prompt 3: the reshaped blocks", () => {
  it("is a new prompt: every explain fingerprint moves, and no walk's", () => {
    expect(PROMPT_VERSION).toBe("3");
    expect(WALK_PROMPT_VERSION).toBe("2");
  });

  it.each(P3_RECORDS.map((record) => [record.level, record] as const))("a %s record round-trips to its bytes, `prompt` after `origin`", (_level, record) => {
    const parsed = InsightRecord.parse(record);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(record));
    expect(Object.keys(parsed).slice(4, 7)).toEqual(["origin", "prompt", "block"]);
    expect(JSON.stringify(InsightRecord.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(record));
  });

  it("tells the two shapes apart by `prompt`: neither block is read under the other's key", () => {
    const [operation] = P3_RECORDS;
    const { prompt: _prompt, ...unmarked } = operation;
    expect(InsightRecord.safeParse(unmarked).success).toBe(false);
    const before = { ...unmarked, block: { ...P3_OPERATION, owner: "entity" } };
    expect(InsightRecord.safeParse(before).success).toBe(false);
    expect(InsightRecord.safeParse({ ...operation, prompt: "4" }).success).toBe(false);
    // A record of before under prompt 3's key is refused: the key says what the block is.
    const v2: Prompt2OperationBlock = {
      name: "bill", description: "Bills.", safe: false, idempotent: null, owner: "entity", handlesCommand: null, emits: [], preconditions: [],
      postconditions: [], invariantsEnforced: [], usesSpi: [], domainTerms: [], confidence: 0.8,
    };
    expect(InsightRecord.safeParse({ ...operation, block: v2 }).success).toBe(false);
    expect(InsightRecord.safeParse({ ...unmarked, block: v2 }).success).toBe(true);
  });

  it("a block of each prompt says which it is, and a record read back from a store takes its `prompt` from it", () => {
    for (const record of P3_RECORDS) {
      expect(promptOfBlock(record.level, record.block)).toBe("3");
      const { prompt: _prompt, ...row } = record;
      expect(JSON.stringify(StoredInsightRecord.parse(row))).toBe(JSON.stringify(record));
    }
    for (const level of LEVELS) expect(promptOfBlock(level, { name: "x" })).toBeUndefined();
  });

  it("asks what §31.3 asks, and none of what it took away", () => {
    const keys = (level: (typeof LEVELS)[number]): string[] => Object.keys(responseJsonSchema(level)["properties"] as object);
    expect(keys("operation")).toEqual(["name", "description", "safe", "idempotent", "handles", "emits", "preconditions", "usesSpi", "words", "confidence"]);
    expect(Object.keys(strictJsonSchema(RULES_ANSWER_BLOCKS.operation)["properties"] as object)).toEqual([
      "name", "description", "safe", "idempotent", "handles", "emits", "preconditions", "usesSpi", "rules", "words", "confidence",
    ]);
    expect(keys("type")).toEqual([
      "name", "description", "concept", "eventKind", "interfaceRole", "syncPattern", "identity", "contains", "repositoryFor", "about", "sourcedFrom", "invariants", "stateMachine", "words", "confidence",
    ]);
    for (const level of ["module", "directory"] as const) {
      expect(keys(level)).toEqual(["name", "description", "serviceKind", "boundedContextHint", "sharedKernelHint", "ubiquitousLanguage", "words", "glossary", "confidence"]);
    }
    const gone = ["owner", "handlesCommand", "postconditions", "invariantsEnforced", "domainTerms", "fields", "relatesTo", "exposes", "dependsOn", "aggregateRoot", "containedIn", "apis", "spis", "concepts"];
    for (const level of LEVELS) for (const key of gone) expect(JSON.stringify(responseJsonSchema(level))).not.toContain(`"${key}"`);
  });

  it("a nullable object stays strict: `handles` is an object or null, every key required", () => {
    const handles = (responseJsonSchema("operation")["properties"] as Record<string, { anyOf?: Record<string, unknown>[] }>)["handles"];
    expect(handles?.anyOf?.map((branch) => branch["type"])).toEqual(["object", "null"]);
    expect(handles?.anyOf?.[0]?.["required"]).toEqual(["command", "name"]);
    expect(ANSWER_BLOCKS.operation.safeParse({ ...P3_OPERATION, handles: null }).success).toBe(true);
  });
});

describe("the words of a unit's names (prompt 2, PLAN.md §20.3)", () => {
  const v1: Prompt2OperationBlock = {
    name: "bill",
    description: "Bills the order.",
    safe: false,
    idempotent: null,
    owner: "entity",
    handlesCommand: null,
    emits: [],
    preconditions: [],
    postconditions: [],
    invariantsEnforced: [],
    usesSpi: [],
    domainTerms: ["order"],
    confidence: 0.8,
  };
  const word = { word: "bill", in: ["bill"], concern: "domain", sense: "invoice", meaning: "To charge the customer for the order.", confidence: 0.9 };
  const record = { t: "i", id: "java:p/A.bill()", level: "operation", kind: "method", origin: "llm", block: v1, fingerprint: "a".repeat(64) };

  it("decodes a record explained under prompt 1, and re-encodes it to its own bytes", () => {
    const parsed = InsightRecord.parse(record);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(record));
    expect("words" in parsed.block).toBe(false);
  });

  it("keeps a record's words and a module's glossary, after the block's own keys", () => {
    const parsed = InsightRecord.parse({ ...record, block: { ...v1, confidence: 0.8, words: [word] } });
    expect(Object.keys(parsed.block).slice(-2)).toEqual(["words", "confidence"]);
    const module = InsightRecord.parse({
      ...record,
      level: "module",
      kind: "package",
      block: {
        name: "billing",
        description: "Billing.",
        apis: [],
        spis: [],
        dependsOn: [],
        concepts: [],
        boundedContextHint: null,
        sharedKernelHint: null,
        ubiquitousLanguage: [],
        confidence: 0.5,
        glossary: [{ word: "bill", concern: "domain", sense: "invoice", meaning: "What a customer owes.", polysemous: true, senses: [{ in: "Invoice", sense: "invoice" }, { in: "Beak", sense: "a beak" }] }],
        words: [word],
      },
    });
    expect(Object.keys(module.block).slice(-3)).toEqual(["words", "glossary", "confidence"]);
  });

  it("asks every level for its words, and a module for its glossary, on the wire", () => {
    for (const level of LEVELS) {
      const schema = responseJsonSchema(level);
      expect(schema["required"]).toContain("words");
      const items = ((schema["properties"] as Record<string, { items?: Record<string, unknown> }>)["words"]?.items ?? {}) as Record<string, unknown>;
      expect(Object.keys(items["properties"] as object)).toEqual(["word", "in", "concern", "sense", "meaning", "confidence"]);
      expect((items["properties"] as Record<string, { enum?: string[] }>)["concern"]?.enum).toEqual([...WORD_CONCERNS]);
    }
    expect(responseJsonSchema("module")["required"]).toContain("glossary");
    expect(responseJsonSchema("type")["required"]).not.toContain("glossary");
  });

  it("refuses an answer without its words, though a record may lack them", () => {
    const { words: _words, rules: _rules, ...p3 } = P3_OPERATION;
    expect(BLOCKS.operation.safeParse(p3).success).toBe(true);
    expect(ANSWER_BLOCKS.operation.safeParse(p3).success).toBe(false);
    expect(ANSWER_BLOCKS.operation.safeParse({ ...p3, words: [] }).success).toBe(true);
    expect(sccResponseSchema("operation").safeParse({ members: [{ id: "x", block: p3 }] }).success).toBe(false);
    expect(sccResponseSchema("operation").safeParse({ members: [{ id: "x", block: { ...p3, words: [word] } }] }).success).toBe(true);
    expect(ANSWER_BLOCKS.operation.safeParse({ ...p3, words: [{ ...word, concern: "layer" }] }).success).toBe(false);
  });
});
