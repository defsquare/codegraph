import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import {
  INSIGHTS_GENERATOR,
  INSIGHTS_KIND,
  INSIGHTS_METAMODEL,
  PROMPT_VERSION,
  decodeInsights,
  encodeInsightsToString,
  sqliteInsightsStore,
  type InsightRecord,
  type InsightsEof,
  type InsightsHeader,
} from "@codegraph/insights";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * M31c: THE READER FOLLOWS PROMPT 3 (PLAN.md §31.12). A store holds records of both prompts until a run replaces the
 * old ones, so `codegraph insights` prints a prompt-3 record by its fields — references by id, the join key a reader
 * pastes back into `--id` — says what the checks removed on receipt, and still prints a record of before as it did,
 * its prompt said. One hand-built store, both shapes.
 */

const HEADER: InsightsHeader = {
  t: "header", kind: INSIGHTS_KIND, generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, metamodel: INSIGHTS_METAMODEL,
  models: { leaf: "cheap/model", rollup: "strong/model" }, depth: 1,
  source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
};
const FP = "a".repeat(64);
const P = "java:com.acme.order";
const PLACE = `${P}/Order.place(com.acme.order.Line)`;
const TOTAL = `${P}/Order.total()`;
const GET_ID = `${P}/Order.getId()`;
const ORDER = `${P}/Order`;
const ADD = `${P}/Money.add(com.acme.order.Money)`;
const MONEY = `${P}/Money`;

const RECORDS: InsightRecord[] = [
  {
    t: "i", id: ADD, level: "operation", kind: "method", name: "add", origin: "llm", model: "cheap/model", fingerprint: FP,
    block: {
      name: "Add money", description: "Adds two amounts.", safe: true, idempotent: true, owner: "valueType", handlesCommand: null, emits: [], preconditions: [],
      postconditions: [], invariantsEnforced: [], usesSpi: [], domainTerms: ["money"], words: [], confidence: 0.7,
    },
  },
  {
    t: "i", id: GET_ID, level: "operation", kind: "method", name: "getId", origin: "template", prompt: "3", fingerprint: FP,
    block: { name: "getId", description: "Getter: returns the `id` field of `Order`.", safe: true, idempotent: true, handles: null, emits: [], preconditions: [], usesSpi: [], confidence: 1 },
  },
  {
    t: "i", id: PLACE, level: "operation", kind: "method", name: "place", file: "com/acme/order/Order.java", origin: "llm", prompt: "3", fingerprint: FP, model: "cheap/model",
    usage: { promptTokens: 1000, completionTokens: 200, cost: 0.001 },
    block: {
      name: "Place an order", description: "Places the order once its lines are priced.", safe: false, idempotent: false,
      handles: { command: `${P}/PlaceOrder`, name: "Place order" },
      emits: [{ event: `${P}/OrderPlaced`, name: "Order placed", kind: "internal", at: 14 }, { event: null, name: "Order refused", kind: "error", at: null }],
      preconditions: [{ name: "Order has lines", predicate: "the order holds at least one line", violationReason: "an empty order cannot be placed", at: 12 }],
      usesSpi: [{ port: `${P}/OrderRepository`, name: "Order storage", capability: "persistence" }, { port: null, name: "Mailer", capability: "messaging" }],
      rules: [
        {
          name: "An empty order is refused", kind: "guard", when: "the order holds no line",
          inputs: [{ name: "lines", role: "receiverField" }, { name: "command.customer", role: "argumentField" }],
          effects: [{ kind: "raise", target: "EmptyOrder", value: null, matched: true }], otherwise: [], token: "lines", at: { file: "com/acme/order/Order.java", line: 12 },
        },
      ],
      words: [{ word: "place", in: ["place"], concern: "domain", sense: "submit", meaning: "To submit the order.", confidence: 0.9 }],
      confidence: 0.8,
    },
    metadata: { "checks.dropped": "0", "checks.field.emits": "entity,line", "checks.field.emits.lost": "1", "checks.field.rules": "anchor", "checks.field.rules.lost": "0", "checks.nulled": "1" },
  },
  {
    t: "i", id: TOTAL, level: "operation", kind: "method", name: "total", origin: "llm", prompt: "3", fingerprint: FP, model: "cheap/model",
    block: { name: "Total the order", description: "Sums the lines.", safe: true, idempotent: true, handles: null, emits: [], preconditions: [], usesSpi: [], words: [], confidence: 0.6 },
  },
  {
    t: "i", id: MONEY, level: "type", kind: "class", name: "Money", origin: "llm", model: "strong/model", fingerprint: FP,
    block: {
      name: "Money", description: "An amount.", concept: "valueType", eventKind: null, interfaceRole: null, aggregateRoot: null, containedIn: null, syncPattern: null, identity: null,
      fields: [{ name: "cents", type: "long", kind: "primitive" }], invariants: [], stateMachine: null, relatesTo: [], exposes: ["add"], dependsOn: [], domainTerms: [], words: [], confidence: 0.5,
    },
  },
  {
    t: "i", id: ORDER, level: "type", kind: "class", name: "Order", file: "com/acme/order/Order.java", origin: "llm", prompt: "3", model: "strong/model", fingerprint: FP,
    block: {
      name: "Order", description: "An order and its lines.", concept: "aggregate", eventKind: null, interfaceRole: null, syncPattern: null, identity: "id",
      contains: [`${P}/Line`], repositoryFor: null, about: null, sourcedFrom: null,
      invariants: [{ name: "Total is the sum of the lines", predicate: "total equals the sum of line amounts", enforcement: "rejection", over: ["total", "lines"], enforcedBy: [PLACE] }],
      stateMachine: { field: "status", states: ["DRAFT", "PLACED"], transitions: [{ from: "DRAFT", to: "PLACED", operation: PLACE }] },
      words: [], confidence: 0.9,
    },
    metadata: { "checks.dropped": "1", "checks.field.invariants": "entity,field", "checks.field.invariants.lost": "1", "checks.nulled": "0" },
  },
  {
    t: "i", id: P, level: "module", kind: "package", name: "com.acme.order", origin: "llm", prompt: "3", model: "strong/model", fingerprint: FP,
    block: {
      name: "Ordering", description: "Orders and their placement.", serviceKind: "applicationService", boundedContextHint: { name: "Ordering", rationale: "its own language" },
      sharedKernelHint: null, ubiquitousLanguage: [{ term: "order", definition: "what a customer asks for" }], words: [], glossary: [], confidence: 0.6,
    },
  },
] as InsightRecord[];

const eof = (records: number): InsightsEof => ({ t: "eof", counts: { records, llm: records - 1, template: 1, reused: 0, failed: 0 }, usage: { promptTokens: 1000, completionTokens: 200, cost: 0.001 }, generatedAt: "2026-12-04T10:00:00.000Z" });

let dir: string;
let model: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "insights-p3-"));
  model = join(dir, "model.jsonl");
  writeFileSync(model, "not a model\n");
  const store = sqliteInsightsStore(loadSqlite().open(join(dir, "model.insights.db")));
  store.importFile(decodeInsights(encodeInsightsToString(HEADER, RECORDS, eof(RECORDS.length))));
  store.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function insights(...argv: string[]) {
  const io = captureIo();
  const code = runSync(["insights", model, ...argv], io);
  return { code, out: io.stdout(), err: io.stderr() };
}

describe("insights --id, a prompt-3 record: its fields by name, ids as ids", () => {
  it("an operation", () => {
    const { code, out } = insights("--id", PLACE);
    expect(code).toBe(EXIT.OK);
    expect(out.split("\n")).toEqual(
      [
        PLACE,
        "  operation (method) · confidence 0.80 · prompt 3",
        "  com/acme/order/Order.java · llm · cheap/model · 1000 + 200 tokens, $0.0010",
        "  checks: 1 removed on receipt: emits 1 (entity, line)",
        "",
        "Places the order once its lines are priced.",
        "",
        "name: Place an order",
        "safe: no · idempotent: no",
        `handles: Place order (command ${P}/PlaceOrder)`,
        "emits:",
        `  - Order placed · internal · ${P}/OrderPlaced · line 14`,
        "  - Order refused · error · no type shown · no line",
        "preconditions:",
        "  - Order has lines: the order holds at least one line · refused: an empty order cannot be placed · line 12",
        "uses SPI:",
        `  - Order storage (persistence) · port ${P}/OrderRepository`,
        "  - Mailer (messaging) · no port shown",
        "rules:",
        "  - guard: An empty order is refused · com/acme/order/Order.java:12",
        "    when the order holds no line; reads lines (receiverField), command.customer (argumentField)",
        "    then raise EmptyOrder [matched]",
        "words:",
        "  - place (domain, 0.90): submit — To submit the order.",
        "",
      ],
    );
  });

  it("a type", () => {
    const { out } = insights("--id", ORDER);
    expect(out.split("\n")).toEqual(
      [
        ORDER,
        "  type (class) · aggregate · confidence 0.90 · prompt 3",
        "  com/acme/order/Order.java · llm · strong/model",
        "  checks: 1 removed on receipt: invariants 1 (entity, field)",
        "",
        "An order and its lines.",
        "",
        "name: Order",
        "identity: id",
        `contains: ${P}/Line`,
        "repository for: none",
        "about: none",
        "invariants:",
        `  - Total is the sum of the lines (rejection): total equals the sum of line amounts · over total, lines · enforced by ${PLACE}`,
        "state machine: on status: DRAFT, PLACED",
        `  - DRAFT → PLACED by ${PLACE}`,
        "words: none",
        "",
      ],
    );
  });

  it("a module", () => {
    const { out } = insights("--id", P);
    expect(out.split("\n")).toEqual(
      [
        P,
        "  module (package) · confidence 0.60 · prompt 3",
        "  llm · strong/model",
        "  checks: nothing removed on receipt",
        "",
        "Orders and their placement.",
        "",
        "name: Ordering",
        "service kind: applicationService",
        "bounded context: Ordering — its own language",
        "ubiquitous language:",
        "  - order: what a customer asks for",
        "words: none",
        "glossary: none",
        "",
      ],
    );
  });

  it("an operation with nothing removed, and a template, which no model answered", () => {
    expect(insights("--id", TOTAL).out).toContain("  checks: nothing removed on receipt\n");
    expect(insights("--id", TOTAL).out).toContain("handles: none\n");
    const template = insights("--id", GET_ID).out;
    expect(template).toContain("  checks: none — templated, no model answered\n");
    expect(template).toContain("  words: none — templated, no model judged it\n");
  });

  it("--json is the record as the store holds it, `prompt` and metadata included", () => {
    expect(JSON.parse(insights("--id", PLACE, "--json").out)).toEqual(RECORDS[2]);
  });
});

describe("insights --id, a record of before prompt 3: as it printed, its prompt said", () => {
  it("the block as JSON, as before M31a, with its prompt and a word on its references", () => {
    const { out } = insights("--id", ADD);
    expect(out.split("\n").slice(0, 5)).toEqual([
      ADD,
      "  operation (method) · confidence 0.70 · prompt 2",
      "  llm · cheap/model",
      "  rules: not asked — explained before rules were asked, or with --no-rules; 'codegraph explain' asks it again",
      "  checks: none — explained under prompt 2, before references were checked; 'codegraph explain' replaces it",
    ]);
    expect(out).toContain('"owner": "valueType"');
  });
});

describe("insights, the summary and the lists over both prompts", () => {
  it("the summary counts the records per prompt, and says what a run replaces", () => {
    const { out } = insights();
    expect(out).toContain("  prompts: 5 records of prompt 3, 2 from before it — 'codegraph explain' replaces those 2\n");
    const doc = JSON.parse(insights("--json").out) as { prompts: unknown };
    expect(doc.prompts).toEqual({ "3": 5, before: 2 });
  });

  it("an operation's label: what it handles, else safe or unsafe; a record of before keeps its owner", () => {
    const rows = insights("--level", "operation").out.trimEnd().split("\n").map((line) => line.split("\t").slice(0, 2));
    expect(rows).toEqual([
      [ADD, "owned by valueType"],
      [GET_ID, "safe"],
      [PLACE, "handles Place order"],
      [TOTAL, "safe"],
    ]);
  });

  it("--concept and a type's and a module's labels as before", () => {
    expect(insights("--concept", "aggregate").out).toBe(`${ORDER}\taggregate\t0.90\tAn order and its lines.\n`);
    expect(insights("--level", "module").out).toBe(`${P}\tcontext: Ordering\t0.60\tOrders and their placement.\n`);
  });
});
