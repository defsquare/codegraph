import fc from "fast-check";
import type { Edge, Entity, Provenance } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import {
  applyBoundaries,
  dispatchSteps,
  flows,
  flowArguments,
  flowLabel,
  flowParticipant,
  flowToMermaid,
  flowUnder,
  parseBoundaries,
  parseTerm,
  reach,
  type Flow,
  type FlowOptions,
  type FlowStep,
} from "../src/index.js";
import { buildGraph, type CodeGraph } from "../src/graph.js";
import { fileURLToPath } from "node:url";
import { readModelFileSync } from "@codegraph/core";
import { loadDecodedModels, loadModels } from "../src/load.js";
import { toyModel } from "./fixture.js";

/**
 * `flows` (BD-12): the ORDERED call tree behind an entry point, from the model alone — calls, raises and
 * exits in anchor order, an invocable expanded once per flow, the three inferences of reach never mixed with
 * the facts. A hand-built corpus pins each rule; generated graphs hold the properties.
 */

const FILE = "src/app.ts";
const span = (start: number, end = start) => ({ file: FILE, span: [start, end] as [number, number] });

function entity(id: string, kind: string, traits: readonly string[], extra: Record<string, unknown> = {}): Entity {
  return { id, kind, traits: [...traits], name: id.split("/").pop()!.split(".").pop()!, ...extra } as unknown as Entity;
}
const moduleOf = (id: string, isStub = false): Entity =>
  entity(id, "package", ["TNamed", "TModule", "TWithChildren"], { name: id.slice("java:".length), isStub, definedIn: isStub ? [] : [FILE] });
const typeOf = (id: string, parent: string | undefined, isStub = false): Entity =>
  entity(id, "class", parent === undefined ? ["TNamed", "TType"] : ["TNamed", "TType", "TChildOf"], { isStub, ...(parent === undefined ? {} : { parent }) });
const operationOf = (id: string, parent: string, at = span(1)): Entity =>
  entity(id, "method", ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor"], { parent, signature: id, anchor: at });
/** A lambda: invocable, no name. */
const namelessOf = (id: string, parent: string, at = span(1)): Entity => {
  const { name: _name, ...rest } = entity(id, "lambda", ["TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor"], { parent, anchor: at, signature: "()" }) as unknown as Record<string, unknown>;
  return rest as unknown as Entity;
};
const variableOf = (id: string, parent: string): Entity => entity(id, "variable", ["TNamed", "TChildOf"], { parent });
const call = (from: string, to: string, at: ReturnType<typeof span>, provenance: Provenance = "declared", extra: Record<string, unknown> = {}): Edge =>
  ({ edge: "invocation", from, to, provenance, anchor: at, ...extra }) as Edge;
const read = (from: string, to: string, at: ReturnType<typeof span>): Edge => ({ edge: "access", from, to, provenance: "declared", anchor: at, isRead: true, isWrite: false }) as Edge;
const raise = (from: string, to: string, at: ReturnType<typeof span>): Edge => ({ edge: "throws", from, to, provenance: "declared", anchor: at }) as Edge;
const implement = (from: string, to: string): Edge => ({ edge: "interfaceImplementation", from, to, provenance: "declared", anchor: span(1) }) as Edge;

function graphOf(entities: readonly Entity[], edges: readonly Edge[]): CodeGraph {
  return buildGraph(loadModels({ ...toyModel(entities, edges), schemaVersion: "1.1.0" }).union);
}

const APP = "java:app";
const S = `${APP}/Service`;
const V = `${APP}/Validator`;
const P = `${APP}/Port`;
const A = `${APP}/Adapter`;
const F = `${APP}/Fake`;
const E = `${APP}/Invalid`;
const REPO = "java:db/Repo";

/**
 * Service.handle, the entry: a validation that raises, a call through the Port interface (Adapter and the
 * test double Fake below it), a lambda written inside it, a getter read, a recursive call, a derived call,
 * a call whose argument is another call written on the next line, and an entry-like lambda it registers.
 */
const corpus = graphOf(
  [
    moduleOf(APP),
    moduleOf("java:db", true),
    typeOf(REPO, "java:db", true),
    typeOf(S, APP),
    typeOf(V, APP),
    typeOf(P, APP),
    typeOf(A, APP),
    { ...typeOf(F, APP), anchor: { file: "test/fake.ts", span: [1, 9] } } as Entity,
    typeOf(E, APP),
    operationOf(`${S}.handle`, S, span(1, 30)),
    namelessOf(`${S}.handle.lambda`, `${S}.handle`, span(5, 6)),
    variableOf(`${S}.handle.local`, `${S}.handle`),
    namelessOf(`${S}.handle.local.fn`, `${S}.handle.local`, span(13)),
    namelessOf(`${S}.handle.route`, `${S}.handle`, span(14)),
    operationOf(`${S}.step`, S, span(40)),
    operationOf(`${S}.state`, S, span(41)),
    operationOf(`${S}.late`, S, span(42)),
    operationOf(`${S}.outer`, S, span(43)),
    operationOf(`${S}.inner`, S, span(44)),
    operationOf(`${S}.registered`, S, span(45)),
    operationOf(`${V}.check`, V, span(50, 53)),
    operationOf(`${P}.save`, P, span(60)),
    operationOf(`${A}.save`, A, span(70, 72)),
    operationOf(`${F}.save`, F, { file: "test/fake.ts", span: [3, 3] }),
    { ...namelessOf(`${E}.ctor`, E, span(80)), kind: "constructor" } as Entity,
  ],
  [
    call(`${S}.handle`, `${V}.check`, span(2)),
    call(`${S}.handle`, `${P}.save`, span(3)),
    call(`${S}.handle.lambda`, `${S}.step`, span(5)),
    read(`${S}.handle`, `${S}.state`, span(7)),
    call(`${S}.handle`, `${S}.handle`, span(8)),
    call(`${S}.handle`, `${S}.late`, span(9), "derived"),
    call(`${S}.handle`, `${S}.outer`, span(10, 12)),
    call(`${S}.handle`, `${S}.inner`, span(12)),
    call(`${S}.handle`, `${S}.handle.local.fn`, span(15)),
    call(`${S}.handle.local.fn`, `${S}.step`, span(13)),
    call(`${S}.handle.route`, `${S}.registered`, span(14)),
    raise(`${V}.check`, E, span(51)),
    call(`${V}.check`, `${E}.ctor`, span(51)),
    call(`${V}.check`, `${S}.step`, span(52)),
    call(`${A}.save`, REPO, span(71), "declared", { member: "insert" }),
    call(`${A}.save`, REPO, span(72), "declared", { member: "log" }),
    call(`${S}.state`, `${S}.step`, span(41)),
    implement(A, P),
    implement(F, P),
  ],
);

const OUTBOUND = parseBoundaries({
  kind: "codegraph.boundaries/1",
  inbound: { entries: { [`${S}.handle.route`]: "inbound request" } },
  outbound: { types: { Repo: "database" }, effects: { Repo: { "insert*": "write" } } },
});

const short = (id: string): string => id.replace(`${APP}/`, "").replace("java:", "");

/** One line per step: depth, kind, target, the hop when inferred. */
function lines(steps: readonly FlowStep[]): string[] {
  return steps.flatMap((step) => [
    `${"  ".repeat(step.depth - 1)}${step.kind} ${short(step.to)}${step.via === null ? "" : ` ~${step.via.inference}${step.via.through === null ? "" : ` ${short(step.via.through)}`}`}`,
    ...("steps" in step ? lines(step.steps) : []),
  ]);
}

const flowOf = (graph: CodeGraph, id: string, options: FlowOptions = {}): Flow => {
  const result = flows(graph, [id], options);
  expect(result.unknown).toEqual([]);
  return result.flows[0]!;
};

describe("flow: the ordered call tree behind one invocable", () => {
  it("facts: calls, raises and the lambda written inside, in anchor order; an interface member is where it stops", () => {
    expect(lines(flowOf(corpus, `${S}.handle`).steps)).toEqual([
      "call Validator.check",
      "  raise Invalid",
      "  call Service.step",
      "call Port.save",
      "ref Service.step",
      "call Service.state",
      "  ref Service.step",
      "ref Service.handle",
      "call Service.inner",
      "call Service.outer",
      "call Service.registered",
      "call Service.handle.local.fn",
      "  ref Service.step",
    ]);
  });

  it("orders by the end of the anchor, then the later start first: an argument runs before the call that takes it", () => {
    const steps = flowOf(corpus, `${S}.handle`).steps.map((step) => short(step.to));
    expect(steps.indexOf("Service.inner")).toBeLessThan(steps.indexOf("Service.outer"));
  });

  it("folds the constructor a raise builds into the raise, and says which", () => {
    const check = flowOf(corpus, `${S}.handle`).steps[0]!;
    expect("steps" in check && check.steps[0]).toMatchObject({ kind: "raise", to: E, constructor: `${E}.ctor`, anchor: span(51) });
  });

  it("hides a getter with nothing beneath it, counted; --show-accessors shows it", () => {
    const hidden = flowOf(corpus, `${S}.handle`);
    expect(hidden.counts.accessors).toBe(0);
    // `state` calls `step`: a step beneath it, so it is kept even hidden. A getter whose only content is another
    // hidden getter is kept too: the rule reads the getter's own sites, not what hiding left of them.
    const leaf = graphOf(
      [moduleOf(APP), typeOf(S, APP), operationOf(`${S}.handle`, S, span(1, 9)), operationOf(`${S}.state`, S, span(20))],
      [read(`${S}.handle`, `${S}.state`, span(2))],
    );
    expect(flowOf(leaf, `${S}.handle`).steps).toEqual([]);
    expect(flowOf(leaf, `${S}.handle`).counts.accessors).toBe(1);
    expect(lines(flowOf(leaf, `${S}.handle`, { showAccessors: true }).steps)).toEqual(["call Service.state"]);
  });

  it("candidates: + the derived call, marked as inferred", () => {
    const found = lines(flowOf(corpus, `${S}.handle`, { via: "candidates" }).steps);
    expect(found).toContain("call Service.late ~candidates");
  });

  it("dispatch: + each operation of the same name below the member, saying which member it went through", () => {
    expect(lines(flowOf(corpus, `${S}.handle`, { via: "dispatch" }).steps).slice(3, 6)).toEqual([
      "call Port.save",
      "call Adapter.save ~dispatch Port.save",
      "call Fake.save ~dispatch Port.save",
    ]);
    expect(dispatchSteps(corpus).get(`${P}.save`)).toEqual([`${A}.save`, `${F}.save`]);
  });

  it("--exclude: a test double is left out and counted on the step that would have reached it", () => {
    const flow = flowOf(corpus, `${S}.handle`, { via: "dispatch", exclude: [parseTerm("file:test/**")] });
    expect(lines(flow.steps).slice(3, 5)).toEqual(["call Port.save", "call Adapter.save ~dispatch Port.save"]);
    expect(flow.steps[1]).toMatchObject({ kind: "call", to: `${P}.save`, excluded: 1 });
    expect(flow.excluded).toEqual([{ id: `${F}.save`, count: 1 }]);
  });

  it("a boundaries file: exits where a rule names the stub, and a lambda it names an entry stands on its own", () => {
    const boundaries = applyBoundaries(corpus, OUTBOUND);
    const flow = flowOf(corpus, `${S}.handle`, { via: "dispatch", boundaries, exclude: [parseTerm("file:test/**")] });
    const adapter = flow.steps[2]!;
    expect("steps" in adapter && adapter.steps).toEqual([
      expect.objectContaining({ kind: "exit", to: REPO, system: "database", member: "insert", effect: "write", rule: "outbound.types:Repo", depth: 2 }),
      expect.objectContaining({ kind: "exit", to: REPO, member: "log", effect: null, missing: "no effect rule" }),
    ]);
    expect(lines(flow.steps)).not.toContain("call Service.registered");
    // Without the file the route lambda is no entry: it is written inside `handle`, so its call is `handle`'s.
    const merged = graphOf(
      [moduleOf(APP), typeOf(S, APP), operationOf(`${S}.handle`, S, span(1, 30)), namelessOf(`${S}.handle.route`, `${S}.handle`, span(14)), operationOf(`${S}.registered`, S, span(45))],
      [call(`${S}.handle.route`, `${S}.registered`, span(14))],
    );
    expect(lines(flowOf(merged, `${S}.handle`).steps)).toEqual(["call Service.registered"]);
    expect(lines(flowOf(merged, `${S}.handle`, { boundaries: applyBoundaries(merged, OUTBOUND) }).steps)).toEqual([]);
  });

  it("starts at a nameless invocable", () => {
    expect(lines(flowOf(corpus, `${S}.handle.route`).steps)).toEqual(["call Service.registered"]);
  });

  it("--max-depth: a call whose body is beyond the bound says it was cut", () => {
    expect(lines(flowOf(corpus, `${S}.handle`, { maxDepth: 1 }).steps)).toEqual([
      "cut Validator.check",
      "call Port.save",
      "ref Service.step",
      "cut Service.state",
      "ref Service.handle",
      "call Service.inner",
      "call Service.outer",
      "call Service.registered",
      "cut Service.handle.local.fn",
    ]);
    const zero = flowOf(corpus, `${S}.handle`, { maxDepth: 0 });
    expect([zero.steps, zero.cut]).toEqual([[], true]);
  });

  it("refuses nothing silently: unknown ids and non-invocables are listed", () => {
    const result = flows(corpus, [`${S}.handle`, "java:nowhere", S], {});
    expect(result.flows.map((flow) => flow.entry)).toEqual([`${S}.handle`]);
    expect(result.unknown).toEqual(["java:nowhere"]);
    expect(result.notInvocable).toEqual([S]);
  });

  it("labels and participants come from the model's names: the type that owns an operation, else its module", () => {
    expect(flowLabel(corpus, `${S}.handle`)).toBe("Service.handle");
    expect(flowLabel(corpus, `${S}.handle.local.fn`)).toBe("Service.handle.local");
    expect(flowLabel(corpus, `${E}.ctor`)).toBe("Invalid.constructor");
    expect(flowLabel(corpus, `${S}.handle.lambda`)).toBe("Service.handle/lambda@5");
    expect(flowParticipant(corpus, `${S}.handle.lambda`)).toBe(S);
    expect(flowParticipant(corpus, REPO)).toBe(REPO);
  });

  it("draws a Mermaid sequence diagram: calls in order, a raise as a note, an exit to the system, dispatch marked", () => {
    const boundaries = applyBoundaries(corpus, OUTBOUND);
    const flow = flowOf(corpus, `${S}.handle`, { via: "dispatch", boundaries, exclude: [parseTerm("file:test/**")] });
    const text = flowToMermaid(corpus, flow);
    expect(text.split("\n").slice(0, 8)).toEqual([
      "sequenceDiagram",
      "  participant P1 as Service",
      "  participant P2 as Validator",
      "  participant P3 as Port",
      "  participant P4 as Adapter",
      "  participant P5 as Repo (database)",
      "  P1->>P2: check",
      "  Note over P2: raise Invalid at src/app.ts:51",
    ]);
    expect(text).toContain("\n  P1->>P3: save\n  alt dispatch via Port.save\n    P1--)P4: save [dispatch]\n    P4->>P5: insert (write)\n    P4->>P5: log\n  end\n");
    expect(text).toContain("  P1->>P1: step (above)");
    expect(text.endsWith("\n")).toBe(true);
    expect(flowToMermaid(corpus, flow)).toBe(text);
  });
});

// ---------------------------------------------------------------------------
// Properties, on generated graphs
// ---------------------------------------------------------------------------

/** Three types, B implementing A; each type writes operations named from a small set, so dispatch has work. */
const TYPES = ["A", "B", "C"] as const;
const NAMES = ["f", "g", "h", "k"] as const;
const OPS = TYPES.flatMap((type) => NAMES.map((name) => `${APP}/${type}.${name}`));
const ERR = `${APP}/Err`;

const edgeArb = fc.record({
  from: fc.nat({ max: OPS.length + 1 }),
  to: fc.nat({ max: OPS.length + 1 }),
  start: fc.integer({ min: 1, max: 6 }),
  length: fc.nat({ max: 2 }),
  kind: fc.constantFrom("invocation", "invocation", "access", "throws"),
  provenance: fc.constantFrom<Provenance>("declared", "declared", "derived", "dynamic-candidate"),
  candidate: fc.option(fc.nat({ max: OPS.length - 1 }), { nil: undefined }),
});

/** OPS, then two lambdas written inside A.f and B.g (indexes OPS.length and OPS.length + 1). */
type RawEdge = typeof edgeArb extends fc.Arbitrary<infer T> ? T : never;
function generated(raw: readonly RawEdge[]): CodeGraph {
  const lambdas = [`${APP}/A.f.lambda`, `${APP}/B.g.lambda`];
  const ids = [...OPS, ...lambdas];
  const edges: Edge[] = [implement(`${APP}/B`, `${APP}/A`)];
  for (const e of raw) {
    const from = ids[e.from]!;
    const at = span(e.start, e.start + e.length);
    if (e.kind === "throws") {
      edges.push(raise(from, ERR, at));
      continue;
    }
    const to = ids[e.to]!;
    if (from === to) continue;
    const extra = e.candidate === undefined || e.provenance === "declared" ? {} : { candidates: [OPS[e.candidate]!] };
    edges.push(e.kind === "access" ? { ...read(from, to, at), provenance: e.provenance, ...extra } as Edge : call(from, to, at, e.provenance, extra));
  }
  return graphOf(
    [
      moduleOf(APP),
      typeOf(ERR, APP),
      ...TYPES.map((type) => typeOf(`${APP}/${type}`, APP)),
      ...OPS.map((id) => operationOf(id, id.slice(0, id.lastIndexOf(".")))),
      namelessOf(lambdas[0]!, `${APP}/A.f`, span(3)),
      namelessOf(lambdas[1]!, `${APP}/B.g`, span(4)),
    ],
    edges,
  );
}

const walk = (steps: readonly FlowStep[]): FlowStep[] => steps.flatMap((step) => [step, ...("steps" in step ? walk(step.steps) : [])]);
/** A step's identity across inferences: a call, a ref or a cut of the same site are the same step. */
const identity = (step: FlowStep): string =>
  JSON.stringify([step.kind === "ref" || step.kind === "cut" ? "call" : step.kind, step.site, step.to, step.edge, step.provenance, step.anchor, step.via]);
const orderKey = (step: FlowStep): readonly [number, number] => [step.anchor.span[1], -step.anchor.span[0]];

/** The unbounded flow cut at `n`: steps deeper dropped, a call at the bound with steps beneath it becomes a cut. */
function prefix(steps: readonly FlowStep[], n: number): unknown[] {
  return steps
    .filter((step) => step.depth <= n)
    .map((step) => {
      if (!("steps" in step)) return step;
      if (step.depth === n) return { ...step, kind: step.kind === "call" && step.steps.length > 0 ? "cut" : step.kind, steps: [] };
      return { ...step, steps: prefix(step.steps, n) };
    });
}

const strip = (steps: readonly FlowStep[]): unknown[] => steps.map((step) => ("steps" in step ? { ...step, kind: step.kind === "cut" ? "call" : step.kind, steps: strip(step.steps) } : step));

describe("flow properties (generated graphs)", () => {
  const VIAS = ["facts", "candidates", "dispatch"] as const;
  const arb = fc.tuple(fc.array(edgeArb, { maxLength: 40 }), fc.nat({ max: OPS.length - 1 }));

  it("every step is backed by an edge, a dispatch step or an edge's candidate, and lies in reach", () => {
    fc.assert(
      fc.property(arb, ([raw, start]) => {
        const graph = generated(raw);
        for (const via of VIAS) {
          const flow = flowOf(graph, OPS[start]!, { via, showAccessors: true });
          const reached = reach(graph, [OPS[start]!], { via });
          for (const step of walk(flow.steps)) {
            const edges = graph.outgoing(step.site).filter((e) => e.anchor.span[0] === step.anchor.span[0] && e.anchor.span[1] === step.anchor.span[1] && e.edge === step.edge);
            if (step.via?.inference === "dispatch") {
              expect(edges.some((e) => e.to === step.via?.through)).toBe(true);
              expect(dispatchSteps(graph).get(step.via.through as string)).toContain(step.to);
            } else if (step.via?.inference === "candidates" && step.via.through !== null) {
              expect(edges.some((e) => e.to === step.via?.through && (e.candidates ?? []).includes(step.to))).toBe(true);
            } else {
              expect(edges.some((e) => e.to === step.to && e.provenance === step.provenance)).toBe(true);
            }
            if (step.via === null) expect(step.provenance).toBe("declared");
            if (step.kind !== "raise") expect(reached.distance(step.to)).toBeDefined();
          }
        }
      }),
    );
  });

  it("the steps of one invocable are in anchor order; each invocable is expanded at most once", () => {
    fc.assert(
      fc.property(arb, ([raw, start]) => {
        const graph = generated(raw);
        for (const via of VIAS) {
          const flow = flowOf(graph, OPS[start]!, { via, showAccessors: true });
          const check = (steps: readonly FlowStep[]): void => {
            for (let i = 1; i < steps.length; i++) {
              const [a, b] = [orderKey(steps[i - 1]!), orderKey(steps[i]!)];
              expect(a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])).toBe(true);
            }
            for (const step of steps) if ("steps" in step) check(step.steps);
          };
          check(flow.steps);
          const expanded = walk(flow.steps).filter((step) => step.kind === "call" || step.kind === "cut").map((step) => step.to);
          expect(new Set(expanded).size).toBe(expanded.length);
          expect(expanded).not.toContain(OPS[start]);
        }
      }),
    );
  });

  it("facts ⊆ candidates ⊆ dispatch, as step sets", () => {
    fc.assert(
      fc.property(arb, ([raw, start]) => {
        const graph = generated(raw);
        const sets = VIAS.map((via) => new Set(walk(flowOf(graph, OPS[start]!, { via }).steps).map(identity)));
        for (let i = 1; i < sets.length; i++) for (const step of sets[i - 1]!) expect(sets[i]!.has(step)).toBe(true);
      }),
    );
  });

  it("a flow under --max-depth N is a prefix-cut of the unbounded one", () => {
    fc.assert(
      fc.property(arb, fc.integer({ min: 1, max: 4 }), fc.constantFrom(...VIAS), ([raw, start], n, via) => {
        const graph = generated(raw);
        const whole = flowOf(graph, OPS[start]!, { via });
        const bounded = flowOf(graph, OPS[start]!, { via, maxDepth: n });
        expect(strip(bounded.steps)).toEqual(strip(prefix(whole.steps, n) as FlowStep[]));
        expect(bounded.steps).toEqual(prefix(whole.steps, n));
      }),
    );
  });
});

describe("what a site writes (MM-9): a step carries its edge's arguments and constructs", () => {
  const typescript = buildGraph(loadDecodedModels([readModelFileSync(fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url)))]).union);
  const SETTLE = "ts:packages%2Forder%2Fsrc%2Froutes.ts/settle";
  const flow = flows(typescript, [SETTLE]).flows[0]!;

  it("a raise holds the arguments of the throw and what it is written under, outermost first", () => {
    const raises = flow.steps.filter((step) => step.kind === "raise");
    expect(raises.map((step) => [step.arguments, step.under?.map((construct) => [construct.k, "source" in construct ? construct.source : undefined, "branch" in construct ? construct.branch : undefined])])).toEqual([
      [[{ name: "0", value: { k: "string", v: "ORDER_WITHOUT_REFERENCE" } }], [["forOf", "orders", undefined], ["if", 'order.reference === ""', "then"]]],
      [
        [{ name: "0", value: { k: "string", v: "REFERENCE_TOO_SHORT" } }],
        [["forOf", "orders", undefined], ["if", 'order.reference === ""', "else"], ["if", 'mode === "strict"', "then"], ["switch", "order.reference.length", undefined]],
      ],
    ]);
  });

  it("a call holds them too, and a step whose edge says neither has neither key", () => {
    const call = flow.steps.find((step) => step.kind !== "raise" && step.to.endsWith("/label"))!;
    expect(call.under?.map((construct) => construct.k)).toEqual(["forOf", "if", "if", "switch"]);
    expect("arguments" in call).toBe(false);
    const registering = flows(typescript, ["ts:packages%2Forder%2Fsrc%2Froutes.ts/mount"]).flows[0]!.steps.find((step) => step.to.endsWith("/Router.on"))!;
    expect(registering.arguments?.map((argument) => argument.value.k)).toEqual(["string", "invocable"]);
    expect("under" in registering).toBe(false);
  });
});

describe("flowUnder and flowArguments: a site's constructs and arguments as one line of text", () => {
  const anchor = span(1);
  it("names each construct by its keyword and its text, the `else` side as a negation", () => {
    expect(
      flowUnder([
        { k: "try", anchor },
        { k: "forOf", anchor, source: "orders" },
        { k: "if", branch: "then", anchor, source: "a" },
        { k: "if", branch: "else", anchor, source: "b && c" },
        { k: "conditional", branch: "then", anchor, source: "d" },
        { k: "and", anchor, source: "e" },
        { k: "or", anchor, source: "f" },
        { k: "nullish", anchor, source: "g" },
        { k: "switch", anchor, source: "h", case: "'x'" },
        { k: "switch", anchor, source: "h" },
        { k: "while", anchor, source: "i" },
        { k: "doWhile", anchor, source: "j" },
        { k: "for", anchor },
        { k: "forIn", anchor, source: "k" },
        { k: "catch", anchor, source: "error" },
        { k: "catch", anchor },
        { k: "finally", anchor },
      ]),
    ).toBe("try > for of orders > if a > if not (b && c) > if d > e && > f || > g ?? > switch h case 'x' > switch h default > while i > do while j > for > for in k > catch error > catch > finally");
  });

  it("writes a string between quotes, a number bare, an invocable by its label, anything else as its text", () => {
    const toy = buildGraph(loadModels({ ...toyModel([moduleOf("java:app")]), schemaVersion: "1.1.0" }).union);
    expect(
      flowArguments(toy, [
        { name: "0", value: { k: "string", v: "A_CODE" } },
        { name: "1", value: { k: "number", v: "3" } },
        { name: "2", value: { k: "unevaluated", source: "`n ${x}`" } },
        { name: "3", value: { k: "object", entries: [{ name: "id", value: { k: "null" } }] } },
      ]),
    ).toBe('"A_CODE", 3, `n ${x}`, { id: null }');
  });
});
