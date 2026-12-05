import { describe, expect, it } from "vitest";
import type { Edge, Entity } from "@codegraph/core";
import { contextPackFor, packInputs, type Speller } from "../src/context.js";
import { fingerprintOf } from "../src/fingerprint.js";
import { buildWalk } from "../src/order.js";
import { planRun, retryScope, type PlanEnv, type PlanOptions, type RunPlan } from "../src/plan.js";
import { COMPLETION_TOKENS_PER_BLOCK, COMPLETION_TOKENS_PER_GLOSSARY_ENTRY, COMPLETION_TOKENS_PER_WORD } from "../src/explain-spec.js";
import { estimateTokens } from "../src/prompt.js";
import { memoryBook, type RecordBook } from "../src/records.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import { responseJsonSchema, type Block, type FailureRecord, type InsightRecord, type ModuleBlock, type OperationBlock, type TypeBlock } from "../src/schema.js";
import { createSourceReader, mapReader } from "../src/source.js";
import { EXPLAIN, edge, field, graphOf, method, packageCorpus, pkg, prepared, toySpeller, type } from "./fixture.js";

const P = "java:p";
const T = "java:p/T";
const m = (name: string): string => `${T}.${name}()`;

const SOURCE = ["class T {", "  int total;", "  int getTotal() { return total; }", "  int f() { return g(); }", "  int g() { return h(); }", "  int h() { return 1; }", "}"].join("\n");

function corpus(extraEdges: Edge[] = []) {
  const entities: Entity[] = [
    pkg(P),
    type(T, P, { anchor: { file: "T.java", span: [1, 7] } }),
    field(`${T}.total`, T),
    method(m("getTotal"), T, { anchor: { file: "T.java", span: [3, 3] }, metrics: { sloc: 1, cyclomatic: 1 } }),
    method(m("f"), T, { anchor: { file: "T.java", span: [4, 4] } }),
    method(m("g"), T, { anchor: { file: "T.java", span: [5, 5] } }),
    method(m("h"), T, { anchor: { file: "T.java", span: [6, 6] } }),
  ];
  const edges: Edge[] = [
    edge("access", m("getTotal"), `${T}.total`, "declared", { isRead: true, isWrite: false }),
    edge("invocation", m("f"), m("g")),
    edge("invocation", m("g"), m("h")),
    ...extraEdges,
  ];
  const graph = graphOf(entities, edges);
  const { facts, units } = prepared(graph);
  const walk = buildWalk(units, graph);
  const env: PlanEnv = { graph, facts, units, reader: createSourceReader(mapReader(new Map([["T.java", SOURCE]]))), unitOf: walk.unitOf, speller: toySpeller(graph), spec: EXPLAIN };
  return { graph, units, walk, env };
}

const OPTIONS: PlanOptions = {
  models: { leaf: "leaf-model", rollup: "rollup-model" },
  depth: 1,
  maxLines: 100,
  maxScc: 12,
  force: false,
  maxCalls: undefined,
  inScope: undefined,
  terms: 60,
};

function operationBlock(name: string): OperationBlock {
  return { name, description: `Explains ${name}.`, safe: true, idempotent: true, handles: null, emits: [], preconditions: [], usesSpi: [], words: [], confidence: 0.7 };
}
function typeBlock(name: string): TypeBlock {
  return { name, description: `Type ${name}.`, concept: "entity", eventKind: null, interfaceRole: null, syncPattern: null, identity: "total", contains: [], repositoryFor: null, about: null, sourcedFrom: null, invariants: [], stateMachine: null, words: [], confidence: 0.6 };
}
function moduleBlock(name: string): ModuleBlock {
  return { name, description: `Module ${name}.`, serviceKind: null, boundedContextHint: null, sharedKernelHint: null, ubiquitousLanguage: [], words: [], glossary: [], confidence: 0.5 };
}

/** The words a prompt lists for one member, by identifier: the lines under its "Words to define". */
function wordsAsked(user: string, id: string): Map<string, string[]> {
  // The member's own heading: its id also appears in other members' sections.
  const start = user.split("\n").findIndex((line) => line.startsWith("### ") && line.includes(`(${id})`));
  const section = start < 0 ? "" : user.split("\n").slice(start).join("\n").split(/\n#{2,3} /u)[0] ?? "";
  const asked = new Map<string, string[]>();
  const head = section.indexOf("Words to define");
  if (head < 0) return asked;
  for (const line of section.slice(head).split("\n").slice(1)) {
    const match = /^- `(.+)`: (.+)$/u.exec(line);
    if (match === null) break;
    for (const word of (match[2] ?? "").split(", ")) asked.set(word, [...(asked.get(word) ?? []), match[1] ?? ""]);
  }
  return asked;
}

/** The words a module prompt asks it to reconcile, in order. */
function glossaryAsked(user: string): string[] {
  const head = user.indexOf("Words its types define");
  if (head < 0) return [];
  return user
    .slice(head)
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const match = /^- (\S+)$/u.exec(line);
      return match === null ? [] : [match[1] ?? ""];
    });
}

/** Answers from the request alone: the unit id is on the first line, the member ids under "Return one entry per id", the words under "Words to define". */
function fakeCompleter(overrides: { badFirst?: Set<string>; failing?: Set<string>; throwing?: Map<string, unknown>; wordless?: Set<string>; words?: (id: string) => unknown } = {}): Completer & { requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  const seenBad = new Set<string>();
  const completer = (async (request: CompletionRequest) => {
    requests.push(request);
    const unitId = /^# Unit: \w+ (\S+)/u.exec(request.user)?.[1] ?? "";
    const level = request.schemaName.replace(/^codegraph_/u, "").replace(/_cycle$/u, "");
    const blockFor = (id: string): Block => {
      const block = level === "operation" ? operationBlock(id) : level === "type" ? typeBlock(id) : moduleBlock(id);
      const words =
        overrides.words?.(id) ??
        [...wordsAsked(request.user, id)].map(([word, identifiers]) => ({ word, in: identifiers, concern: "domain", sense: `${word} sense`, meaning: `What ${word} means in ${id}.`, confidence: 0.8 }));
      const glossary = glossaryAsked(request.user).map((word) => ({ word, concern: "domain", sense: `${word} sense`, meaning: `What ${word} means here.`, polysemous: false, senses: [] }));
      return (level === "module" ? { ...block, words, glossary } : { ...block, words }) as Block;
    };
    if (overrides.throwing?.has(unitId)) throw overrides.throwing.get(unitId);
    if (overrides.failing?.has(unitId)) return { json: { nonsense: true }, model: request.model };
    if (overrides.wordless?.has(unitId)) {
      const { words: _, ...prompt1 } = blockFor(unitId) as OperationBlock;
      return { json: prompt1, model: request.model };
    }
    if (overrides.badFirst?.has(unitId) && !seenBad.has(unitId)) {
      seenBad.add(unitId);
      return { json: { wrong: "shape" }, model: request.model, usage: { promptTokens: 5, completionTokens: 1 } };
    }
    const cycle = /Return one entry per id: (.+)\./u.exec(request.user)?.[1];
    const json = cycle === undefined ? blockFor(unitId) : { members: cycle.split(", ").map((id) => ({ id, block: blockFor(id) })) };
    return { json, model: `${request.model}-served`, usage: { promptTokens: 100, completionTokens: 20, cost: 0.001 } };
  }) as Completer & { requests: CompletionRequest[] };
  completer.requests = requests;
  return completer;
}

async function run(existing: Map<string, InsightRecord>, options: Partial<PlanOptions> = {}, completer = fakeCompleter(), concurrency = 1, previousFailures: readonly FailureRecord[] = []) {
  const { walk, env } = corpus();
  const plan = planRun(walk, existing, env, { ...OPTIONS, ...options });
  const emitted: string[] = [];
  const layers: number[] = [];
  const result = await executeRun(plan, env, existing, completer, { maxScc: 12, depth: 1, maxLines: 100, terms: 60, previousFailures }, {
    concurrency,
    onRecord: (r) => void emitted.push(r.id),
    onLayer: (l) => void layers.push(l),
  });
  return { plan, result, emitted, layers, completer };
}

/** A book that counts what is asked of it: `fingerprint` is free, `summary` and `words` read (a projection of) a block. */
function spyBook(records: Iterable<InsightRecord> = []) {
  const inner = memoryBook(records, EXPLAIN);
  const gets: string[] = [];
  const puts: string[] = [];
  let alls = 0;
  const book: RecordBook = {
    fingerprint: (id) => inner.fingerprint(id),
    summary: (id) => {
      gets.push(id);
      return inner.summary(id);
    },
    words: (id) => {
      gets.push(id);
      return inner.words(id);
    },
    size: () => inner.size(),
    put: (unitId, unit) => {
      puts.push(unitId);
      return inner.put(unitId, unit);
    },
    all: () => {
      alls += 1;
      return inner.all();
    },
  };
  return { book, gets, puts, alls: () => alls };
}

describe("lazy reads (M16b): a block is read only when a prompt quotes it", () => {
  it("a plan that reuses everything decides on fingerprints alone — not one block is read", async () => {
    const first = await run(new Map());
    const { walk, env } = corpus();
    const spy = spyBook(first.result.records);
    const plan = planRun(walk, spy.book, env, OPTIONS);
    expect(plan.estimates.byStatus.llm).toBe(0);
    expect(plan.estimates.byStatus.reuse).toBeGreaterThan(0);
    expect(spy.gets).toEqual([]);
  });

  it("a plan from a book equals the plan from the same records as a map", async () => {
    const first = await run(new Map());
    const { walk, env } = corpus();
    const records = new Map(first.result.records.map((r) => [r.id, r]));
    // Drop one leaf: its dependents are re-planned, and their prompts quote what is left.
    records.delete(m("h"));
    const fromMap = planRun(walk, records, env, OPTIONS);
    const fromBook = planRun(walk, memoryBook(records.values(), EXPLAIN), env, OPTIONS);
    expect(JSON.stringify(fromBook.steps)).toBe(JSON.stringify(fromMap.steps));
    expect(fromBook.estimates).toEqual(fromMap.estimates);
  });

  it("a run that reuses everything reads no block, commits only its templates, and keeps no record of its own", async () => {
    const first = await run(new Map());
    const { walk, env } = corpus();
    const spy = spyBook(first.result.records);
    const plan = planRun(walk, spy.book, env, OPTIONS);
    const result = await executeRun(plan, env, spy.book, fakeCompleter(), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    expect(spy.gets).toEqual([]);
    expect(spy.puts).toEqual([m("getTotal")]);
    expect(result.counts.records).toBe(first.result.records.length);
    // `records` materializes every record: a convenience the CLI never touches.
    expect(spy.alls()).toBe(0);
    expect(result.records.map((r) => r.id)).toEqual(first.result.records.map((r) => r.id));
    expect(spy.alls()).toBe(1);
  });

  it("a cold run asks the book only for what its prompts quote — a unit's dependencies and parts — after they were put", async () => {
    const { walk, env } = corpus();
    const spy = spyBook();
    const plan = planRun(walk, spy.book, env, OPTIONS);
    const planGets = spy.gets.length;
    await executeRun(plan, env, spy.book, fakeCompleter(), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    const asked = new Set(spy.gets.slice(planGets));
    // g quotes h, f quotes g, T quotes its operations, p quotes T. Nobody quotes the module or f's caller.
    expect([...asked].sort()).toEqual([T, m("f"), m("g"), m("getTotal"), m("h")].sort());
    expect(spy.puts).toEqual([m("getTotal"), m("h"), m("g"), m("f"), T, P]);
  });

  it("the layer hook hands over what is owed, not every record so far", async () => {
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const seen: unknown[][] = [];
    await executeRun(plan, env, new Map(), fakeCompleter(), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, {
      concurrency: 1,
      onLayer: (...args) => void seen.push(args),
    });
    expect(seen.every((args) => args.length === 2 && typeof args[0] === "number" && Array.isArray(args[1]))).toBe(true);
  });
});

describe("planRun", () => {
  it("templates the getter, plans one call per other unit, and estimates tokens", () => {
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const status = new Map(plan.steps.map((s) => [s.unit.id, s.status]));
    expect(status.get(m("getTotal"))).toBe("template");
    expect(status.get(m("h"))).toBe("llm");
    expect(status.get(T)).toBe("llm");
    expect(status.get(P)).toBe("llm");
    expect(plan.estimates.calls).toBe(5);
    expect(plan.estimates.byStatus).toEqual({ llm: 5, template: 1, reuse: 0, "skip-scope": 0, "skip-budget": 0 });
    expect(plan.estimates.promptTokens).toBeGreaterThan(0);
    // The type defines `total` (its field), the module `java` (its name) and reconciles `total`.
    const { operation, type, module } = COMPLETION_TOKENS_PER_BLOCK;
    expect(plan.estimates.completionTokens).toBe(3 * operation + (type + COMPLETION_TOKENS_PER_WORD) + (module + COMPLETION_TOKENS_PER_WORD + COMPLETION_TOKENS_PER_GLOSSARY_ENTRY));
    expect(plan.estimates.byLevel.operation.completionTokens).toBe(3 * operation);
    expect(plan.steps.find((s) => s.unit.id === m("getTotal"))?.completionTokens).toBe(0);
    expect(plan.steps.find((s) => s.unit.id === m("h"))?.model).toBe("leaf-model");
    expect(plan.steps.find((s) => s.unit.id === T)?.model).toBe("rollup-model");
    for (const step of plan.steps) expect(step.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a prompt overhead adds its tokens to every call, the response schema's when it rides in the prompt, and nothing where no call is made", () => {
    const { walk, env } = corpus();
    const bare = planRun(walk, new Map(), env, OPTIONS);
    const fixed = planRun(walk, new Map(), env, { ...OPTIONS, promptOverhead: { perCall: 1000, schema: false } });
    const schemed = planRun(walk, new Map(), env, { ...OPTIONS, promptOverhead: { perCall: 1000, schema: true } });
    const before = new Map(bare.steps.map((s) => [s.unit.id, s]));
    for (const [plan, schema] of [[fixed, false], [schemed, true]] as const) {
      for (const step of plan.steps) {
        const was = before.get(step.unit.id)!;
        const perCall = 1000 + (schema ? estimateTokens(JSON.stringify(responseJsonSchema(step.unit.level))) : 0);
        expect(step.promptTokens - was.promptTokens).toBe(step.calls * perCall);
        expect(step.completionTokens).toBe(was.completionTokens);
      }
    }
    expect(fixed.estimates.promptTokens - bare.estimates.promptTokens).toBe(1000 * bare.estimates.calls);
    expect(fixed.steps.find((s) => s.unit.id === m("getTotal"))?.promptTokens).toBe(0);
    expect(planRun(walk, new Map(), env, { ...OPTIONS, promptOverhead: { perCall: 0, schema: false } }).estimates).toEqual(bare.estimates);
  });

  it("--max-calls keeps a dependency-consistent prefix of the walk", () => {
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, { ...OPTIONS, maxCalls: 2 });
    const llm = plan.steps.filter((s) => s.status === "llm").map((s) => s.unit.id);
    expect(llm).toEqual([m("h"), m("g")]);
    expect(plan.estimates.byStatus["skip-budget"]).toBe(3);
  });

  it("--scope skips units outside it unless they can be reused", () => {
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, { ...OPTIONS, inScope: (u) => u.level !== "module" });
    expect(plan.steps.find((s) => s.unit.id === P)?.status).toBe("skip-scope");
    expect(plan.steps.find((s) => s.unit.id === T)?.status).toBe("llm");
  });
});

/** A lexicon correction in miniature: one entity's name now spells one more word, every other entity's the same. */
function respelled(speller: Speller, id: string, word: string): Speller {
  return { ...speller, words: (entity) => (entity === id ? [...speller.words(entity), word] : speller.words(entity)) };
}

const statusOf = (plan: RunPlan): Map<string, string> => new Map(plan.steps.map((s) => [s.unit.id, s.status]));

describe("a words-only change (PLAN §20.3): stale where a prompt reads the words, nowhere else", () => {
  it("re-explains the operation whose words moved, not its callers nor its type, which see its summary only", async () => {
    const first = await run(new Map());
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const { walk, env } = corpus();
    const status = statusOf(planRun(walk, existing, { ...env, speller: respelled(env.speller, m("h"), "extra") }, OPTIONS));
    expect(status.get(m("h"))).toBe("llm");
    expect(status.get(m("g"))).toBe("reuse");
    expect(status.get(m("f"))).toBe("reuse");
    expect(status.get(T)).toBe("reuse");
    expect(status.get(P)).toBe("reuse");
  });

  it("re-explains a type whose words moved and its module, which reconciles its types' words — even when its own candidates did not move", async () => {
    const first = await run(new Map());
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const { walk, env } = corpus();
    // `total` is already the module's one candidate (the field's word): only the type's own entry changes.
    const status = statusOf(planRun(walk, existing, { ...env, speller: respelled(env.speller, T, "total") }, OPTIONS));
    expect(status.get(T)).toBe("llm");
    expect(status.get(P)).toBe("llm");
    for (const op of [m("f"), m("g"), m("h")]) expect(status.get(op)).toBe("reuse");
  });

  it("a type that depends on it and a module that imports its module stay reused", async () => {
    const graph = packageCorpus(2, [[1, 0]]);
    const { facts, units } = prepared(graph);
    const walk = buildWalk(units, graph);
    const env: PlanEnv = { graph, facts, units, reader: createSourceReader(mapReader(new Map())), unitOf: walk.unitOf, speller: toySpeller(graph), spec: EXPLAIN };
    const C0 = "java:p0/C";
    const C1 = "java:p1/C";
    expect(walk.unitOf.get(C1)?.deps).toContain(C0);
    expect(walk.unitOf.get("java:p1")?.deps).toContain("java:p0");
    const cold = planRun(walk, new Map(), env, OPTIONS);
    const first = await executeRun(cold, env, new Map(), fakeCompleter(), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    const existing = new Map(first.records.map((r) => [r.id, r]));
    const status = statusOf(planRun(walk, existing, { ...env, speller: respelled(env.speller, C0, "extra") }, OPTIONS));
    expect(status.get(C0)).toBe("llm");
    expect(status.get("java:p0")).toBe("llm");
    expect(status.get(C1)).toBe("reuse");
    expect(status.get("java:p1")).toBe("reuse");
  });

  it("a source change still reaches every transitive dependent", async () => {
    const first = await run(new Map());
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const { walk, env } = corpus();
    const edited = SOURCE.replace("return 1;", "return 2;");
    const status = statusOf(planRun(walk, existing, { ...env, reader: createSourceReader(mapReader(new Map([["T.java", edited]]))) }, OPTIONS));
    for (const id of [m("h"), m("g"), m("f"), T, P]) expect(status.get(id)).toBe("llm");
  });
});

describe("records stamped before the split (every dependent hashed its dependencies' whole fingerprints)", () => {
  /** The previous fold, restated here rather than read from the plan: a unit hashed its dependencies' fingerprints, words included. */
  function stampedBefore(records: ReadonlyMap<string, InsightRecord>): Map<string, InsightRecord> {
    const { walk, env } = corpus();
    const contextEnv = { ...env, records: memoryBook([], EXPLAIN), depth: 1, maxLines: 100, terms: 60 };
    const before = new Map<string, string>();
    for (const unit of walk.units) {
      const pack = contextPackFor(unit, contextEnv);
      const { sources, comments, signatures, factsDigest, words } = pack;
      const model = unit.level === "operation" ? OPTIONS.models.leaf : OPTIONS.models.rollup;
      const dependencyFingerprints = unit.deps.map((d) => before.get(d) ?? "").sort();
      // What the pack adds of its own (prompt 3's `## Types named`) is not what the split changed: hashed as now.
      before.set(unit.id, fingerprintOf({ level: unit.level, members: unit.members, model, sources, comments, signatures, factsDigest, dependencyFingerprints, missingDependencies: [], depth: 1, words, ...packInputs(pack) }, EXPLAIN.prompt));
    }
    return new Map([...records].map(([id, r]) => [id, { ...r, fingerprint: before.get(walk.unitOf.get(id)?.id ?? "") ?? "" }]));
  }

  it("are reused while nothing changed: a store paid for before the split is not re-explained for it", async () => {
    const first = await run(new Map());
    const records = new Map(first.result.records.map((r) => [r.id, r]));
    const stamped = stampedBefore(records);
    // Not vacuous: every unit with a dependency is stamped differently from now on.
    expect([...stamped.values()].filter((r) => r.fingerprint !== records.get(r.id)?.fingerprint).map((r) => r.id).sort()).toEqual([m("f"), m("g"), P, T].sort());
    const second = await run(stamped);
    expect(second.completer.requests).toHaveLength(0);
    expect(second.plan.estimates.byStatus.reuse).toBe(5);
  });

  it("follow a dependency's words once more, since that stamp cannot tell them apart; what is re-explained moves to the split", async () => {
    const first = await run(new Map());
    const stamped = stampedBefore(new Map(first.result.records.map((r) => [r.id, r])));
    const { walk, env } = corpus();
    const status = statusOf(planRun(walk, stamped, { ...env, speller: respelled(env.speller, m("h"), "extra") }, OPTIONS));
    expect(status.get(m("h"))).toBe("llm");
    expect(status.get(m("g"))).toBe("llm");
    expect(status.get(m("f"))).toBe("llm");
    expect(status.get(m("getTotal"))).toBe("template");
  });

  it("a stale stamp from before is not reused: a source change still re-explains", async () => {
    const first = await run(new Map());
    const stamped = stampedBefore(new Map(first.result.records.map((r) => [r.id, r])));
    const { walk, env } = corpus();
    const edited = SOURCE.replace("return 1;", "return 2;");
    const status = statusOf(planRun(walk, stamped, { ...env, reader: createSourceReader(mapReader(new Map([["T.java", edited]]))) }, OPTIONS));
    for (const id of [m("h"), m("g"), m("f"), T, P]) expect(status.get(id)).toBe("llm");
  });
});

describe("executeRun", () => {
  it("produces one record per unit member in walk order, layer hooks in order, and carries usage", async () => {
    const { result, emitted, layers, completer } = await run(new Map());
    expect(result.records.map((r) => r.id)).toEqual([m("f"), m("g"), m("getTotal"), m("h"), T, P]);
    expect(emitted.indexOf(m("h"))).toBeLessThan(emitted.indexOf(m("g")));
    expect(emitted.indexOf(m("g"))).toBeLessThan(emitted.indexOf(m("f")));
    expect(emitted.indexOf(T)).toBeGreaterThan(emitted.indexOf(m("f")));
    expect(emitted.indexOf(P)).toBeGreaterThan(emitted.indexOf(T));
    expect(layers).toEqual([...layers].sort((a, b) => a - b));
    expect(result.counts).toEqual({ records: 6, llm: 5, template: 1, reused: 0, failed: 0, skipped: 0, calls: 5 });
    expect(result.usage).toEqual({ promptTokens: 500, completionTokens: 100, cost: 0.005 });
    expect(result.failures).toEqual([]);
    const getter = result.records.find((r) => r.id === m("getTotal"));
    expect(getter?.origin).toBe("template");
    expect(getter?.model).toBeUndefined();
    expect(getter?.block.description).toBe("Getter: returns the `total` field of `T`.");
    const h = result.records.find((r) => r.id === m("h"));
    expect(h?.model).toBe("leaf-model-served");
    expect(h?.usage).toEqual({ promptTokens: 100, completionTokens: 20, cost: 0.001 });
    // The caller's prompt carried the callee's fresh explanation.
    const fPrompt = completer.requests.find((r) => r.user.startsWith(`# Unit: operation ${m("f")}`));
    expect(fPrompt?.user).toContain("Explains java:p/T.g().");
  });

  it("a second run over the same inputs makes zero calls", async () => {
    const first = await run(new Map());
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const second = await run(existing);
    expect(second.completer.requests).toHaveLength(0);
    expect(second.plan.estimates.byStatus.reuse).toBe(5);
    expect(second.result.records).toEqual(first.result.records);
  });

  it("changing a leaf's model re-explains the leaf and its dependents only", async () => {
    const first = await run(new Map());
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const { walk, env } = corpus();
    const plan = planRun(walk, existing, env, { ...OPTIONS, models: { leaf: "leaf-v2", rollup: "rollup-model" } });
    const status = new Map(plan.steps.map((s) => [s.unit.id, s.status]));
    expect(status.get(m("h"))).toBe("llm");
    expect(status.get(m("g"))).toBe("llm");
    expect(status.get(T)).toBe("llm");
    expect(status.get(P)).toBe("llm");
  });

  it("repairs one malformed answer, and records a failure after the second", async () => {
    const repaired = await run(new Map(), {}, fakeCompleter({ badFirst: new Set([m("h")]) }));
    expect(repaired.result.failures).toEqual([]);
    expect(repaired.result.counts.calls).toBe(6);
    const hRequests = repaired.completer.requests.filter((r) => r.user.startsWith(`# Unit: operation ${m("h")}`));
    expect(hRequests).toHaveLength(2);
    expect(hRequests[1]?.user).toContain("## Your previous answer was not valid");

    const failed = await run(new Map(), {}, fakeCompleter({ failing: new Set([m("h")]) }));
    expect(failed.result.failures.map((f) => f.id)).toEqual([m("h")]);
    expect(failed.result.counts.failed).toBe(1);
    expect(failed.result.records.map((r) => r.id)).not.toContain(m("h"));
    // The dependent still ran, saw the gap, and said so.
    const gPrompt = failed.completer.requests.find((r) => r.user.startsWith(`# Unit: operation ${m("g")}`));
    expect(gPrompt?.user).toContain("NOT EXPLAINED");
    // …and once h exists, g's fingerprint must change: a later run redoes it.
    const okPlan = planRun(corpus().walk, new Map(failed.result.records.map((r) => [r.id, r])), corpus().env, OPTIONS);
    expect(okPlan.steps.find((s) => s.unit.id === m("g"))?.status).toBe("llm");
  });

  it("asks again for an answer without its words, as prompt 1 answered, and records a failure after the second", async () => {
    const failed = await run(new Map(), {}, fakeCompleter({ wordless: new Set([m("h")]) }));
    expect(failed.result.failures.map((f) => [f.id, f.reason.kind])).toEqual([[m("h"), "invalid-answer"]]);
    expect(failed.result.failures[0]?.reason.message).toContain("words");
    const hRequests = failed.completer.requests.filter((r) => r.user.startsWith(`# Unit: operation ${m("h")}`));
    expect(hRequests).toHaveLength(2);
  });

  it("every record the model wrote defines the words its prompt listed; a templated one defines none", async () => {
    const { result, completer } = await run(new Map());
    const byId = new Map(result.records.map((r) => [r.id, r]));
    expect(byId.get(T)?.block.words?.map((w) => [w.word, w.in])).toEqual([["total", ["total"]]]);
    expect(byId.get(P)?.block.words?.map((w) => w.word)).toEqual(["java"]);
    const module = byId.get(P);
    expect(module?.level === "module" ? module.block.glossary?.map((g) => g.word) : undefined).toEqual(["total"]);
    expect(byId.get(m("getTotal"))?.origin).toBe("template");
    expect(byId.get(m("getTotal"))?.block).not.toHaveProperty("words");
    for (const record of result.records.filter((r) => r.origin === "llm")) {
      const prompt = completer.requests.find((r) => r.user.includes(`(${record.id})`) && r.user.startsWith(`# Unit: ${record.level} `));
      expect(record.block.words?.map((w) => w.word)).toEqual([...wordsAsked(prompt?.user ?? "", record.id).keys()]);
    }
  });

  it("keeps of an answer's words one entry per word listed, restating `in` from the split", async () => {
    const answered = [
      { word: "TOTAL", in: ["somewhere"], concern: "domain", sense: "a sum", meaning: "What the type adds up.", confidence: 7 },
      { word: "total", in: [], concern: "technical", sense: "again", meaning: "A second entry.", confidence: 0.5 },
      { word: "invented", in: ["total"], concern: "domain", sense: "made up", meaning: "Not in any name.", confidence: 0.5 },
    ];
    const { result } = await run(new Map(), {}, fakeCompleter({ words: (id) => (id === T ? answered : undefined) }));
    const words = result.records.find((r) => r.id === T)?.block.words;
    expect(words).toEqual([{ word: "total", in: ["total"], concern: "domain", sense: "a sum", meaning: "What the type adds up.", confidence: 1 }]);
  });

  it("keeps of a module's glossary one entry per word it was asked to reconcile", async () => {
    const completer = fakeCompleter();
    const inner = completer as Completer;
    const doubled: Completer = async (request) => {
      const completion = await inner(request);
      if (!request.schemaName.startsWith("codegraph_module")) return completion;
      const block = completion.json as ModuleBlock;
      const extra = { word: "basket", concern: "domain", sense: "s", meaning: "m", polysemous: false, senses: [] };
      return { ...completion, json: { ...block, glossary: [...(block.glossary ?? []), ...(block.glossary ?? []), extra] } };
    };
    const { result } = await run(new Map(), {}, Object.assign(doubled, { requests: completer.requests }));
    const module = result.records.find((r) => r.id === P);
    expect(module?.level === "module" && module.block.glossary?.map((g) => g.word)).toEqual(["total"]);
  });

  it("asks a module about no word its types left undefined, and drops an entry for one", async () => {
    const completer = fakeCompleter({ words: (id) => (id === T ? [] : undefined) });
    const inner = completer as Completer;
    const insisting: Completer = async (request) => {
      const completion = await inner(request);
      if (!request.schemaName.startsWith("codegraph_module")) return completion;
      const block = completion.json as ModuleBlock;
      const total = { word: "total", concern: "ambiguous", sense: "undefined term", meaning: "No type defines it.", polysemous: false, senses: [] };
      return { ...completion, json: { ...block, glossary: [...(block.glossary ?? []), total] } };
    };
    const { result } = await run(new Map(), {}, Object.assign(insisting, { requests: completer.requests }));
    expect(result.records.find((r) => r.id === T)?.block.words).toEqual([]);
    const prompt = completer.requests.find((r) => r.user.startsWith(`# Unit: module ${P}`));
    expect(prompt?.user).not.toContain("Words its types define");
    const module = result.records.find((r) => r.id === P);
    expect(module?.level === "module" && module.block.glossary).toEqual([]);
  });

  it("concurrency does not change the record set", async () => {
    const serial = await run(new Map(), {}, fakeCompleter(), 1);
    const parallel = await run(new Map(), {}, fakeCompleter(), 4);
    expect(JSON.stringify(parallel.result.records)).toBe(JSON.stringify(serial.result.records));
  });

  it("a cycle is one call and every member gets a record listing the cycle", async () => {
    const { walk, env } = corpus([edge("invocation", m("h"), m("f"))]);
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const completer = fakeCompleter();
    const result = await executeRun(plan, env, new Map(), completer, { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    const cycle = plan.steps.find((s) => s.unit.members.length === 3);
    expect(cycle?.calls).toBe(1);
    // One call, three blocks asked for: the output estimate scales with the members.
    expect(cycle?.completionTokens).toBe(3 * COMPLETION_TOKENS_PER_BLOCK.operation);
    for (const id of [m("f"), m("g"), m("h")]) {
      const rec = result.records.find((r) => r.id === id);
      expect(rec?.scc).toEqual([m("f"), m("g"), m("h")]);
      expect(rec?.usage?.promptTokens).toBe(33);
    }
    expect(result.counts.calls).toBe(3);
  });

  it("each request says how many units its call answers: a cycle's members asked together, a chunk's past maxScc, one alone", async () => {
    const { walk, env } = corpus([edge("invocation", m("h"), m("f"))]);
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const whole = fakeCompleter();
    await executeRun(plan, env, new Map(), whole, { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    const cycleRequest = whole.requests.find((r) => r.schemaName.endsWith("_cycle"));
    expect(cycleRequest?.units).toBe(3);
    expect(whole.requests.filter((r) => !r.schemaName.endsWith("_cycle")).every((r) => r.units === 1)).toBe(true);
    // Past maxScc the cycle is asked in chunks: each call answers its chunk's members, not the cycle's.
    const chunked = fakeCompleter();
    await executeRun(planRun(walk, new Map(), env, { ...OPTIONS, maxScc: 2 }), env, new Map(), chunked, { maxScc: 2, depth: 1, maxLines: 100, terms: 60 }, { concurrency: 1 });
    expect(chunked.requests.filter((r) => r.schemaName === "codegraph_operation_cycle").map((r) => r.units)).toEqual([2, 1]);
  });

  it("a failure is a record: the unit, its entities, the model asked, the reason and what it cost", async () => {
    // What a provider error looks like from here: an Error carrying `status` and `retryable`.
    const credits = Object.assign(new Error("This request requires more credits, or fewer max_tokens."), { status: 402, retryable: false });
    const { result } = await run(new Map(), {}, fakeCompleter({ throwing: new Map([[P, credits]]), failing: new Set([m("h")]) }));
    expect(result.failures).toEqual([
      {
        t: "f",
        id: m("h"),
        level: "operation",
        members: [m("h")],
        model: "leaf-model",
        reason: { kind: "invalid-answer", message: expect.stringContaining("invalid answer after repair") as string },
        attempts: 1,
        calls: 2,
      },
      {
        t: "f",
        id: P,
        level: "module",
        members: [P],
        model: "rollup-model",
        reason: { kind: "provider", message: "This request requires more credits, or fewer max_tokens.", status: 402, retryable: false },
        attempts: 1,
        calls: 0,
      },
    ]);
  });

  it("hands the failures so far to the layer hook, so an interrupted run has already written them", async () => {
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const seen: string[][] = [];
    await executeRun(plan, env, new Map(), fakeCompleter({ failing: new Set([m("h")]) }), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, {
      concurrency: 1,
      onLayer: (_layer, failures) => void seen.push(failures.map((f) => f.id)),
    });
    expect(seen[0]).toEqual([m("h")]);
    expect(seen.at(-1)).toEqual([m("h")]);
  });

  it("hands a finished UNIT over whole — every member of a cycle at once — which is what a store commits", async () => {
    const { walk, env } = corpus([edge("invocation", m("h"), m("f"))]);
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const units: { unit: string; ids: string[] }[] = [];
    const result = await executeRun(plan, env, new Map(), fakeCompleter(), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, {
      concurrency: 1,
      onUnit: (records, step) => void units.push({ unit: step.unit.id, ids: records.map((r) => r.id) }),
    });
    expect(units).toContainEqual({ unit: m("f"), ids: [m("f"), m("g"), m("h")] });
    // Templates are units too; reuse and skips hand nothing over.
    expect(units.flatMap((u) => u.ids).sort()).toEqual(result.records.map((r) => r.id).sort());
  });

  it("reports a failure the moment it happens, not at the layer boundary — and never for a unit it did not attempt", async () => {
    const credits = Object.assign(new Error("no credits"), { status: 402, retryable: false });
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const events: string[] = [];
    const result = await executeRun(plan, env, new Map(), fakeCompleter({ throwing: new Map([[m("h"), credits]]) }), { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, {
      concurrency: 1,
      onFailure: (failure, step) => void events.push(`failed ${failure.id} in ${step.unit.id} (attempt ${failure.attempts})`),
      onLayer: (layer) => void events.push(`layer ${layer}`),
    });
    expect(events[0]).toBe(`failed ${m("h")} in ${m("h")} (attempt 1)`);
    expect(events.filter((e) => e.startsWith("failed"))).toHaveLength(1);
    expect(result.aborted?.notAttempted).toBeGreaterThan(0);
  });

  it("retryScope plans the failed units and their direct dependents, and nothing else", async () => {
    const failed = await run(new Map(), {}, fakeCompleter({ failing: new Set([m("h")]) }));
    const existing = new Map(failed.result.records.map((r) => [r.id, r]));
    const { walk, env } = corpus();
    const plan = planRun(walk, existing, env, { ...OPTIONS, inScope: retryScope(failed.result.failures, walk) });
    const status = new Map(plan.steps.map((s) => [s.unit.id, s.status]));
    expect(status.get(m("h"))).toBe("llm");
    // g was explained WITHOUT h: stale once h exists.
    expect(status.get(m("g"))).toBe("llm");
    // …and so was T, which rolls h up. Nothing further: P hashes T's plan-time fingerprint, which never moved.
    expect(status.get(T)).toBe("llm");
    expect(status.get(m("f"))).toBe("reuse");
    expect(status.get(P)).toBe("reuse");

    const retried = await run(existing, { inScope: retryScope(failed.result.failures, walk) }, fakeCompleter(), 1, failed.result.failures);
    expect(retried.completer.requests).toHaveLength(3);
    expect(retried.result.failures).toEqual([]);
    expect(retried.result.records.map((r) => r.id)).toContain(m("h"));
  });

  it("a unit that fails again counts its attempts; one that was not attempted keeps its failure", async () => {
    const first = await run(new Map(), {}, fakeCompleter({ failing: new Set([m("h")]) }));
    const existing = new Map(first.result.records.map((r) => [r.id, r]));
    const again = await run(existing, {}, fakeCompleter({ failing: new Set([m("h")]) }), 1, first.result.failures);
    expect(again.result.failures.map((f) => [f.id, f.attempts])).toEqual([[m("h"), 2]]);
    // Out of scope this time: not attempted, still without a record — the failure stands as it was.
    const scoped = await run(existing, { inScope: (u) => u.id === m("g") }, fakeCompleter(), 1, first.result.failures);
    expect(scoped.result.failures).toEqual(first.result.failures);
    expect(scoped.result.counts.failed).toBe(0);
  });

  it("a 401/402/403 aborts the run: nothing further is called, and what was not attempted is not a failure", async () => {
    const credits = Object.assign(new Error("This request requires more credits"), { status: 402, retryable: false });
    const steps: string[] = [];
    const { walk, env } = corpus();
    const plan = planRun(walk, new Map(), env, OPTIONS);
    const completer = fakeCompleter({ throwing: new Map([[m("h"), credits]]) });
    const result = await executeRun(plan, env, new Map(), completer, { maxScc: 12, depth: 1, maxLines: 100, terms: 60 }, {
      concurrency: 1,
      onStep: (e) => void steps.push(`${e.step.unit.id} ${e.outcome}${e.aborted === true ? " aborted" : ""}`),
    });
    expect(completer.requests).toHaveLength(1);
    expect(result.failures.map((f) => [f.id, f.reason.status])).toEqual([[m("h"), 402]]);
    expect(result.aborted).toEqual({ unit: m("h"), reason: { kind: "provider", message: "This request requires more credits", status: 402, retryable: false }, notAttempted: 4 });
    expect(result.counts).toMatchObject({ failed: 1, skipped: 4, template: 1, calls: 0 });
    // What needs no call still happens; what needed one is reported as not attempted.
    expect(result.records.map((r) => r.id)).toEqual([m("getTotal")]);
    expect(steps).toContain(`${m("g")} skipped aborted`);
    expect(steps).toContain(`${P} skipped aborted`);
  });

  it("other statuses fail their unit and the run goes on; an aborted run carries earlier failures it never reached", async () => {
    const busy = Object.assign(new Error("rate limited"), { status: 429, retryable: true });
    const ok = await run(new Map(), {}, fakeCompleter({ throwing: new Map([[m("h"), busy]]) }));
    expect(ok.result.aborted).toBeUndefined();
    expect(ok.completer.requests).toHaveLength(5);

    const first = await run(new Map(), {}, fakeCompleter({ failing: new Set([m("g")]) }));
    const denied = Object.assign(new Error("no auth"), { status: 401, retryable: false });
    const existing = new Map(first.result.records.filter((r) => r.id !== m("h")).map((r) => [r.id, r]));
    const again = await run(existing, {}, fakeCompleter({ throwing: new Map([[m("h"), denied]]) }), 1, first.result.failures);
    expect(again.result.failures.map((f) => [f.id, f.attempts])).toEqual([[m("g"), 1], [m("h"), 1]]);
  });
});
