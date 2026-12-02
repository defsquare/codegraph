import type { Edge, Entity } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { buildBehaviour } from "../src/index.js";

/**
 * WHAT AN ENTRY IS CALLED. A handler wired by value has no name of its own:
 * the document names it by what the site that made it an entry wrote (BD-13) —
 * the member and the first string of a registering call, the string entries
 * of the object a helper is given. Facts of the model, never a reading.
 */

const M = "ts:src%2Fapp.ts";
const at = (line: number) => ({ file: "src/app.ts", span: [line, line] as [number, number] });
const fn = (id: string, name: string, parent: string, line: number): Entity =>
  ({ id, kind: "function", traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"], name, parent, signature: name, anchor: at(line), parameters: [] }) as unknown as Entity;
const arrow = (id: string, parent: string, line: number): Entity =>
  ({ id, kind: "arrowFunction", traits: ["TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"], parent, signature: "()", anchor: at(line), parameters: [] }) as unknown as Entity;
const call = (from: string, to: string, line: number, extra: Record<string, unknown> = {}): Edge => ({ edge: "invocation", from, to, provenance: "declared", anchor: at(line), ...extra }) as unknown as Edge;

const ROUTE = `${M}/mount#11:20`;
const MIDDLEWARE = `${M}/mount#12:14`;
const DECLARED = `${M}/completeOp#22:11`;
const WRAPPED = `${M}/mount#14:30`;
const graph = buildGraph(
  loadModels([
    {
      schemaVersion: "1.3.0",
      lang: "ts",
      extractor: { name: "by-hand", version: "0" },
      root: "/corpus",
      entities: [
        { id: M, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "src/app.ts", isStub: false, definedIn: ["src/app.ts"] } as unknown as Entity,
        { id: "ts:hono", kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "hono", isStub: true, definedIn: [] } as unknown as Entity,
        { id: "ts:hono/Hono", kind: "class", traits: ["TNamed", "TType", "TChildOf"], name: "Hono", parent: "ts:hono", isStub: true } as unknown as Entity,
        fn(`${M}/mount`, "mount", M, 10),
        fn(`${M}/work`, "work", M, 30),
        fn(`${M}/defineOperation`, "defineOperation", M, 40),
        fn(`${M}/guarded`, "guarded", M, 45),
        fn(`${M}/completeOp`, "completeOp", M, 20),
        arrow(ROUTE, `${M}/mount`, 11),
        arrow(MIDDLEWARE, `${M}/mount`, 12),
        arrow(WRAPPED, `${M}/mount`, 14),
        arrow(DECLARED, `${M}/completeOp`, 22),
      ],
      edges: [
        call(`${M}/mount`, "ts:hono/Hono", 11, { member: "get", arguments: [{ name: "0", value: { k: "string", v: "/orders/:id" } }, { name: "1", value: { k: "invocable", id: ROUTE } }] }),
        call(`${M}/mount`, "ts:hono/Hono", 12, { member: "use", arguments: [{ name: "0", value: { k: "invocable", id: MIDDLEWARE } }] }),
        call(`${M}/mount`, `${M}/guarded`, 14, { arguments: [{ name: "0", value: { k: "string", v: "convention" } }, { name: "1", value: { k: "invocable", id: WRAPPED } }] }),
        call(`${M}/completeOp`, `${M}/defineOperation`, 20, {
          arguments: [
            {
              name: "0",
              value: {
                k: "object",
                entries: [
                  { name: "name", value: { k: "string", v: "complete_session" } },
                  { name: "description", value: { k: "string", v: "Completes a session." } },
                  { name: "method", value: { k: "string", v: "POST" } },
                  { name: "path", value: { k: "string", v: "/sessions/{id}/complete" } },
                  { name: "input", value: { k: "unevaluated", source: "z.object({})" } },
                  { name: "handle", value: { k: "invocable", id: DECLARED } },
                ],
              },
            },
          ],
        }),
        ...[ROUTE, MIDDLEWARE, WRAPPED, DECLARED].map((from, index) => call(from, `${M}/work`, 50 + index)),
      ],
    },
  ]).union,
);

const boundaries = parseBoundaries({
  kind: "codegraph.boundaries/1",
  inbound: { registrations: { hono: { use: "framework callback", "*": "inbound request" } }, declarations: { defineOperation: "inbound command", guarded: "inbound request" } },
});
const document = buildBehaviour(graph, applyBoundaries(graph, boundaries), { name: "app", producer: "by-hand 0" });
const entry = (id: string) => document.entries.find((candidate) => candidate.id === id)!;

describe("an entry wired by value is named by what its site wrote", () => {
  it("a registration: the member is its verb, the first string its route", () => {
    expect(entry(ROUTE)).toMatchObject({ verb: "get", route: "/orders/:id", label: "get /orders/:id", stimulus: "inbound request", rule: "inbound.registrations:hono>*" });
  });

  it("a registration that writes no string has a verb and keeps its own label", () => {
    const middleware = entry(MIDDLEWARE);
    expect(middleware.verb).toBe("use");
    expect(middleware.route).toBeUndefined();
    expect(middleware.label).toBe("use mount/arrowFunction@12");
  });

  it("a declaration: the object's string entries, as written; `method` and `path` are its verb and route, `name` its label", () => {
    expect(entry(DECLARED)).toMatchObject({
      declared: { name: "complete_session", description: "Completes a session.", method: "POST", path: "/sessions/{id}/complete" },
      verb: "POST",
      route: "/sessions/{id}/complete",
      label: "complete_session",
    });
  });

  it("a declaration through a helper that is given no object declares only its strings by position", () => {
    const wrapped = entry(WRAPPED);
    expect(wrapped.declared).toEqual({ "0": "convention" });
    expect(wrapped.verb).toBeUndefined();
    expect(wrapped.label).toBe("guarded convention");
  });

  it("an entry found any other way has none of the three", () => {
    const byHand = buildBehaviour(graph, applyBoundaries(graph, parseBoundaries({ kind: "codegraph.boundaries/1", inbound: { entries: { [ROUTE]: "inbound request" } } })), { name: "app", producer: "by-hand 0" });
    const only = byHand.entries[0]!;
    expect([only.verb, only.route, only.declared]).toEqual([undefined, undefined, undefined]);
  });
});
