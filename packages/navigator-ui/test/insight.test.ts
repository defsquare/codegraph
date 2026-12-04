import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INSIGHT_ANSWER_KIND as CANONICAL_KIND, InsightRecord, answerInsight } from "@codegraph/insights";
import { INSIGHT_ANSWER_KIND, blockFacts, createInsightLoader, parseInsightAnswer, type Fetcher } from "../src/insight.js";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const ORDER = "java:com.acme.order/Order";

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const explained = (id = ORDER): unknown => ({
  kind: CANONICAL_KIND, id, status: "explained",
  record: {
    t: "i", id, level: "type", kind: "class", origin: "llm", model: "strong/model-served", fingerprint: "a".repeat(64),
    block: { name: "Order", description: "A customer's order.", concept: "aggregate", aggregateRoot: true, identity: "id", eventKind: null, fields: [], invariants: [{ name: "non-negative total", predicate: "total >= 0", enforcement: "rejection" }], exposes: ["total", "addLine"], domainTerms: [], confidence: 0.9 },
  },
});

const respond = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the explanation's bundle boundary", () => {
  /** The insights package is zod, the analyzer and the SQLite loader: none of it may reach the browser. */
  it("never imports @codegraph/insights — not even for types; the shape is restated here", () => {
    const offenders = sourceFiles(SRC).filter((path) => /from\s+"@codegraph\/insights"/u.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });

  /** THE DRIFT ALARM, as for the navigator artifact's kind. */
  it("restates the answer's kind exactly", () => {
    expect(INSIGHT_ANSWER_KIND).toBe(CANONICAL_KIND);
  });
});

describe("parseInsightAnswer", () => {
  it("reads an explained record down to what the panel shows", () => {
    expect(parseInsightAnswer(explained())).toEqual({
      status: "explained", id: ORDER, level: "type", origin: "llm", model: "strong/model-served", confidence: 0.9,
      description: "A customer's order.", concept: "aggregate",
      block: expect.objectContaining({ identity: "id" }) as unknown,
    });
  });

  it("reads a failure down to why", () => {
    const answer = parseInsightAnswer({ kind: CANONICAL_KIND, id: ORDER, status: "failed", failure: { model: "m", attempts: 2, reason: { kind: "provider", status: 402, message: "no credits" } } });
    expect(answer).toEqual({ status: "failed", id: ORDER, model: "m", attempts: 2, reason: "provider 402: no credits" });
  });

  it("reads a directory's record (M27d) as any explained one: a module's block, its level said, its facts listed", () => {
    const DIRECTORY = "ts:packages%2Forder#dir";
    const record = InsightRecord.parse({
      t: "i", id: DIRECTORY, level: "directory", kind: "directory", name: "packages/order", origin: "llm", model: "m", fingerprint: "b".repeat(64),
      block: {
        name: "order", description: "The order package.", apis: [{ name: "Orders", operations: ["bill"] }], spis: [], dependsOn: ["packages/pricing"],
        concepts: [], boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.7,
      },
    });
    // The answer as the store gives it: the same function the route serves it with.
    const answer = JSON.parse(JSON.stringify(answerInsight({ get: () => [record], failures: () => [] }, DIRECTORY))) as unknown;
    const insight = parseInsightAnswer(answer);
    expect(insight).toMatchObject({ status: "explained", id: DIRECTORY, level: "directory", description: "The order package.", confidence: 0.7, concept: undefined });
    expect(insight.status === "explained" ? blockFacts(insight.block).map((fact) => fact.label) : []).toEqual(["apis", "depends on"]);
  });

  it("anything else — another kind, a record without a block, not an object — is nothing to show, never a throw", () => {
    expect(parseInsightAnswer({ kind: "codegraph.navigator/1" })).toEqual({ status: "none" });
    expect(parseInsightAnswer({ kind: CANONICAL_KIND, id: ORDER, status: "explained", record: { id: ORDER } })).toEqual({ status: "none" });
    expect(parseInsightAnswer({ kind: CANONICAL_KIND, id: ORDER, status: "unknown" })).toEqual({ status: "none" });
    expect(parseInsightAnswer(null)).toEqual({ status: "none" });
    expect(parseInsightAnswer("<!doctype html>")).toEqual({ status: "none" });
  });
});

describe("the loader: quiet, and asked once", () => {
  it("fetches insight.json RELATIVE to the page (the app daemon serves under a token), with the id encoded", async () => {
    const urls: string[] = [];
    const fetcher: Fetcher = (url) => {
      urls.push(url);
      return Promise.resolve(respond(200, explained()));
    };
    const answer = await createInsightLoader(fetcher).load(ORDER);
    expect(answer.status).toBe("explained");
    expect(urls).toEqual([`insight.json?id=${encodeURIComponent(ORDER)}`]);
  });

  it("a 404, a server that is not codegraph's, a dropped connection: all are 'none' — a page with no explanations looks as it did", async () => {
    expect(await createInsightLoader(() => Promise.resolve(respond(404, { kind: CANONICAL_KIND, id: ORDER, status: "unknown" }))).load(ORDER)).toEqual({ status: "none" });
    expect(await createInsightLoader(() => Promise.resolve(new Response("<!doctype html>", { status: 200 }))).load(ORDER)).toEqual({ status: "none" });
    expect(await createInsightLoader(() => Promise.reject(new TypeError("fetch failed"))).load(ORDER)).toEqual({ status: "none" });
  });

  it("asks once per id, however often the node is reselected — and stops asking a server that has no such route", async () => {
    let calls = 0;
    const loader = createInsightLoader(() => {
      calls += 1;
      return Promise.resolve(respond(200, explained()));
    });
    await Promise.all([loader.load(ORDER), loader.load(ORDER)]);
    await loader.load(ORDER);
    expect(calls).toBe(1);

    // The Vite dev server and a static host answer index.html for anything: after one such answer, no more requests.
    let probes = 0;
    const absent = createInsightLoader(() => {
      probes += 1;
      return Promise.resolve(new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } }));
    });
    await absent.load("a");
    await absent.load("b");
    expect(probes).toBe(1);
  });
});

describe("blockFacts: the block as the panel lists it", () => {
  it("keeps what says something — named things, lists, true flags — and drops nulls, empties and what the header already shows", () => {
    const parsed = parseInsightAnswer(explained());
    if (parsed.status !== "explained") throw new Error("expected an explained answer");
    expect(blockFacts(parsed.block)).toEqual([
      { label: "aggregate root", values: ["yes"] },
      { label: "identity", values: ["id"] },
      { label: "invariants", values: ["non-negative total — total >= 0 (rejection)"] },
      { label: "exposes", values: ["total", "addLine"] },
    ]);
  });

  it("renders a state machine and nested hints without inventing structure", () => {
    expect(blockFacts({ stateMachine: { states: ["NEW", "PAID"], transitions: [{ from: "NEW", to: "PAID", operation: "pay" }] }, boundedContextHint: { name: "Ordering", rationale: "owns the order lifecycle" } })).toEqual([
      { label: "state machine", values: ["states: NEW, PAID", "NEW → PAID (pay)"] },
      { label: "bounded context hint", values: ["Ordering — owns the order lifecycle"] },
    ]);
  });
});

describe("blockFacts: the words a block defines (M19c)", () => {
  it("reads each word as word (concern) — sense, its meaning, where it is and how sure — never the identifiers in a definition's place", () => {
    expect(blockFacts({
      words: [
        { word: "order", in: ["Order", "sortOrder"], concern: "domain", sense: "a customer's request", meaning: "What a customer asks the shop for.", confidence: 0.9 },
        { word: "service", in: ["OrderService"], concern: "technical", sense: "a layer", meaning: "", confidence: 0.55 },
      ],
    })).toEqual([{
      label: "words",
      values: [
        "order (domain) — a customer's request. What a customer asks the shop for. In Order, sortOrder · 0.90",
        "service (technical) — a layer. In OrderService · 0.55",
      ],
    }]);
  });

  it("reads a module's glossary with the types that disagree, when they do", () => {
    expect(blockFacts({
      glossary: [
        { word: "order", concern: "domain", sense: "a customer's request", meaning: "What a customer asks for.", polysemous: true, senses: [{ in: "Order", sense: "a request" }, { in: "SortSpec", sense: "a sequence" }] },
        { word: "line", concern: "domain", sense: "an order line", meaning: "One article of an order.", polysemous: false, senses: [] },
        // Flagged, its types giving one sense: nothing they disagree on.
        { word: "owners", concern: "technical", sense: "an owner repository", meaning: "Where owners are kept.", polysemous: true, senses: [{ in: "OwnerController", sense: "an owner repository" }, { in: "PetController", sense: "An owner  repository" }] },
      ],
    })).toEqual([{
      label: "glossary",
      values: [
        "order (domain) — a customer's request. What a customer asks for. Its types disagree: Order — a request; SortSpec — a sequence",
        "line (domain) — an order line. One article of an order.",
        "owners (technical) — an owner repository. Where owners are kept.",
      ],
    }]);
  });

  it("falls back to the generic reading for an entry of another shape", () => {
    expect(blockFacts({ words: [{ word: "order", note: "kept" }], glossary: [] })).toEqual([{ label: "words", values: ["order — kept"] }]);
  });
});

describe("blockFacts: a prompt-3 block (M31c), references shown by name where the navigator holds the node", () => {
  const P = "java:com.acme.order";
  const PLACE = `${P}/Order.place(com.acme.order.Line)`;
  /** The navigator holds types and modules by id (members carry none): an operation's id stays an id. */
  const NAMES = new Map([[`${P}/OrderPlaced`, "OrderPlaced"], [`${P}/OrderRepository`, "OrderRepository"], [`${P}/Line`, "Line"], [`${P}/PlaceOrder`, "PlaceOrder"]]);
  const nameOf = (id: string): string | undefined => NAMES.get(id);

  it("an operation: what it handles, emits with kind and line, checks with the reason, uses through which port", () => {
    expect(
      blockFacts(
        {
          name: "Place an order", description: "Places it.", safe: false, idempotent: false,
          handles: { command: `${P}/PlaceOrder`, name: "Place order" },
          emits: [{ event: `${P}/OrderPlaced`, name: "Order placed", kind: "internal", at: 14 }, { event: null, name: "Order refused", kind: "error", at: null }],
          preconditions: [{ name: "Order has lines", predicate: "the order holds at least one line", violationReason: "an empty order cannot be placed", at: 12 }],
          usesSpi: [{ port: `${P}/OrderRepository`, name: "Order storage", capability: "persistence" }, { port: `${P}/Unknown`, name: "Mailer", capability: "messaging" }],
          words: [], confidence: 0.8,
        },
        nameOf,
      ),
    ).toEqual([
      { label: "handles", values: ["Place order (command PlaceOrder)"] },
      { label: "emits", values: ["Order placed (internal) · OrderPlaced · line 14", "Order refused (error)"] },
      { label: "preconditions", values: ["Order has lines — the order holds at least one line · refused: an empty order cannot be placed · line 12"] },
      { label: "uses spi", values: ["Order storage (persistence) · through OrderRepository", `Mailer (messaging) · through ${P}/Unknown`] },
    ]);
  });

  it("a type: identity, what it contains, its invariants over fields and enforced by operations, its state machine on a field", () => {
    expect(
      blockFacts(
        {
          name: "Order", description: "An order.", concept: "aggregate", eventKind: null, interfaceRole: null, syncPattern: null, identity: "id",
          contains: [`${P}/Line`], repositoryFor: null, about: null, sourcedFrom: null,
          invariants: [{ name: "Total is the sum", predicate: "total = sum(lines)", enforcement: "rejection", over: ["total", "lines"], enforcedBy: [PLACE] }],
          stateMachine: { field: "status", states: ["DRAFT", "PLACED"], transitions: [{ from: "DRAFT", to: "PLACED", operation: PLACE }] },
          words: [], confidence: 0.9,
        },
        nameOf,
      ),
    ).toEqual([
      { label: "identity", values: ["id"] },
      { label: "contains", values: ["Line"] },
      { label: "invariants", values: [`Total is the sum — total = sum(lines) (rejection) · over total, lines · enforced by ${PLACE}`] },
      { label: "state machine", values: ["on status: DRAFT, PLACED", `DRAFT → PLACED by ${PLACE}`] },
    ]);
  });

  it("a module: its service kind and hints", () => {
    expect(
      blockFacts({
        name: "Ordering", description: "Orders.", serviceKind: "applicationService", boundedContextHint: { name: "Ordering", rationale: "its own language" }, sharedKernelHint: null,
        ubiquitousLanguage: [{ term: "order", definition: "a request" }], words: [], glossary: [], confidence: 0.6,
      }),
    ).toEqual([
      { label: "service kind", values: ["applicationService"] },
      { label: "bounded context hint", values: ["Ordering — its own language"] },
      { label: "ubiquitous language", values: ["order — a request"] },
    ]);
  });

  it("a prompt-2 block reads as it did, names or not", () => {
    const before = {
      name: "Order", description: "An order.", concept: "aggregate", aggregateRoot: true, identity: "id", eventKind: null, fields: [],
      invariants: [{ name: "non-negative total", predicate: "total >= 0", enforcement: "rejection" }],
      stateMachine: { states: ["NEW", "PAID"], transitions: [{ from: "NEW", to: "PAID", operation: "pay" }] }, exposes: ["total", "addLine"], domainTerms: [], confidence: 0.9,
    };
    expect(blockFacts(before, nameOf)).toEqual(blockFacts(before));
    expect(blockFacts(before)).toEqual([
      { label: "aggregate root", values: ["yes"] },
      { label: "identity", values: ["id"] },
      { label: "invariants", values: ["non-negative total — total >= 0 (rejection)"] },
      { label: "state machine", values: ["states: NEW, PAID", "NEW → PAID (pay)"] },
      { label: "exposes", values: ["total", "addLine"] },
    ]);
  });
});
