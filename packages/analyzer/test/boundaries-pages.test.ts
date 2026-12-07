import type { Edge, Entity, Model } from "@codegraph/core";
import { describe, expect, it } from "vitest";
import { BoundariesError, pageEntries, parseBoundaries } from "../src/boundaries/index.js";
import { buildGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";

/**
 * PAGE ENTRIES (BD-14). `inbound.pages` says which entry points answer a
 * person with a page: by a call on their request path (`calls`), or by an
 * annotation on them or above them (`annotations`, taken back by `unless`).
 * It classifies no stimulus, so it adds no rule; `pageEntries` reads it.
 */

function issuesOf(json: unknown): readonly { path: string; message: string }[] {
  try {
    parseBoundaries(json);
  } catch (error) {
    if (error instanceof BoundariesError) return error.issues;
    throw error;
  }
  return [];
}
const file = (pages: unknown, extra: Record<string, unknown> = {}) => parseBoundaries({ kind: "codegraph.boundaries/1", inbound: { ...extra, pages } });

describe("inbound.pages: the file", () => {
  it("reads the call rules and the annotation rules in file order, and adds no rule", () => {
    const boundaries = file({ calls: { Context: ["html", "redirect"], "View*": ["render"] }, annotations: { Controller: { unless: ["ResponseBody"], why: "a view name" }, Page: {} } });
    expect(boundaries.pages).toEqual({
      calls: [
        { target: "Context", members: ["html", "redirect"] },
        { target: "View*", members: ["render"] },
      ],
      annotations: [
        { name: "Controller", unless: ["ResponseBody"] },
        { name: "Page", unless: [] },
      ],
    });
    expect(boundaries.rules).toEqual([]);
  });

  it("is absent from a file that says nothing of pages, and from a stack table, which may not hold it", () => {
    expect(parseBoundaries({ kind: "codegraph.boundaries/1", inbound: { operations: { main: "lifecycle" } } }).pages).toBeUndefined();
    expect(parseBoundaries({ stack: "spring", lang: "java", annotations: { GetMapping: "inbound request" } }).pages).toBeUndefined();
    expect(issuesOf({ stack: "spring", pages: { calls: {} } }).map((issue) => issue.path)).toEqual(["pages"]);
  });

  it("reports every fault with its path: a wrong shape, an unknown key, an empty list, a pattern only `*` may write", () => {
    const issues = issuesOf({
      kind: "codegraph.boundaries/1",
      inbound: { pages: { calls: { Context: "html", Empty: [], "Vie?": ["x"], Ok: ["a?", ""] }, annotations: { Controller: ["ResponseBody"], Page: { except: [] }, View: { unless: "x" } }, returns: {} } },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      "inbound.pages.returns",
      'inbound.pages.calls["Context"]',
      'inbound.pages.calls["Empty"]',
      'inbound.pages.calls["Vie?"]',
      'inbound.pages.calls["Ok"][0]',
      'inbound.pages.calls["Ok"][1]',
      'inbound.pages.annotations["Controller"]',
      'inbound.pages.annotations["Page"].except',
      'inbound.pages.annotations["View"].unless',
    ]);
    expect(issuesOf({ kind: "codegraph.boundaries/1", inbound: { pages: [] } }).map((issue) => issue.path)).toEqual(["inbound.pages"]);
  });
});

// A hand-built corpus, as the TypeScript extractor writes Hono routes: handlers that answer through the context's helpers.
const at = (line: number, file = "src/routes.ts") => ({ file, span: [line, line] as [number, number] });
const M = "ts:src%2Froutes.ts";
const LIB = "ts:hono";
const CONTEXT = `${LIB}/Context`;
const fn = (id: string, name: string, parent: string, line: number): Entity =>
  ({ id, kind: "function", traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TSourceAnchor", "TWithParameters"], name, parent, signature: name, anchor: at(line), parameters: [] }) as unknown as Entity;
const call = (from: string, to: string, line: number, extra: Record<string, unknown> = {}): Edge =>
  ({ edge: "invocation", from, to, provenance: "declared", anchor: at(line), ...extra }) as unknown as Edge;
const model = (lang: string, entities: Entity[], edges: Edge[]): Model => ({ schemaVersion: "1.5.0", lang, extractor: { name: "toy", version: "0.0.0" }, root: "toy", entities, edges }) as Model;
const [SHOW, SAVE, LIST, HEALTH, LAYOUT, GUESS] = ["show", "save", "list", "health", "layout", "guess"].map((name) => `${M}/${name}`) as [string, string, string, string, string, string];

const hono = buildGraph(
  loadModels(
    model(
      "ts",
      [
        { id: M, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "src/routes.ts", isStub: false, definedIn: ["src/routes.ts"] } as unknown as Entity,
        { id: LIB, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "hono", isStub: true, definedIn: [] } as unknown as Entity,
        { id: CONTEXT, kind: "class", traits: ["TType", "TNamed", "TChildOf", "TWithChildren"], name: "Context", isStub: true, parent: LIB } as unknown as Entity,
        fn(SHOW, "show", M, 1),
        fn(SAVE, "save", M, 5),
        fn(LIST, "list", M, 9),
        fn(HEALTH, "health", M, 13),
        fn(LAYOUT, "layout", M, 17),
        fn(GUESS, "guess", M, 21),
      ],
      [
        call(SHOW, LAYOUT, 2),
        call(LAYOUT, CONTEXT, 18, { member: "html" }),
        call(SAVE, CONTEXT, 6, { member: "redirect" }),
        call(LIST, CONTEXT, 10, { member: "json" }),
        call(GUESS, CONTEXT, 22, { member: "html", provenance: "derived" }),
      ],
    ),
    { sources: ["toy"] },
  ).union,
);

describe("calls: a member of an external type, called on the entry's request path", () => {
  const isPage = pageEntries(hono, file({ calls: { Context: ["html", "redirect"] } }));

  it("recognises the entry that calls it and the entry whose callee does, with the rule, the call as written and its line", () => {
    expect(isPage(SAVE)).toEqual({ rule: "inbound.pages.calls:Context>redirect", evidence: "Context.redirect", anchor: at(6) });
    expect(isPage(SHOW)).toEqual({ rule: "inbound.pages.calls:Context>html", evidence: "Context.html", anchor: at(18) });
  });

  it("leaves an entry that answers otherwise, or that calls nothing", () => {
    expect(isPage(LIST)).toBeUndefined();
    expect(isPage(HEALTH)).toBeUndefined();
  });

  it("reads facts only: a call the extractor derived makes no page", () => {
    expect(isPage(GUESS)).toBeUndefined();
  });

  it("a target names the type or a container above it, and a member is a glob", () => {
    const byModule = pageEntries(hono, file({ calls: { hono: ["*"] } }));
    expect(byModule(LIST)?.rule).toBe("inbound.pages.calls:hono>*");
    expect(pageEntries(hono, file({ calls: { Express: ["html"] } }))(SHOW)).toBeUndefined();
  });

  it("of two page calls one entity writes, the one written first is the evidence, whatever order the model lists them in", () => {
    const BOTH = `${M}/both`;
    const edges = [call(BOTH, CONTEXT, 31, { member: "redirect" }), call(BOTH, CONTEXT, 27, { member: "html" })];
    for (const order of [edges, [...edges].reverse()]) {
      const graph = buildGraph(loadModels(model("ts", [...hono.entities.values()].filter((entity) => entity.id !== BOTH).concat(fn(BOTH, "both", M, 25)), order), { sources: ["toy"] }).union);
      expect(pageEntries(graph, file({ calls: { Context: ["html", "redirect"] } }))(BOTH)).toMatchObject({ evidence: "Context.html", anchor: at(27) });
    }
  });

  it("answers nothing without the key, and for an id the model does not hold", () => {
    expect(pageEntries(hono, parseBoundaries({ kind: "codegraph.boundaries/1" }))(SHOW)).toBeUndefined();
    expect(isPage("ts:src%2Fnowhere.ts/x")).toBeUndefined();
  });
});

// As the Java extractor writes Spring MVC: the mapping on the method, `@Controller` on its type.
const P = "java:web";
const jt = (id: string, name: string, stub = false): Entity =>
  ({ id, kind: stub ? "annotation" : "class", traits: ["TType", "TNamed", "TChildOf", "TWithChildren", ...(stub ? [] : ["TSourceAnchor"])], name, isStub: stub, parent: P, ...(stub ? {} : { anchor: at(1, "Web.java") }) }) as unknown as Entity;
const jm = (id: string, name: string, parent: string, line: number): Entity =>
  ({ id, kind: "method", traits: ["TNamed", "TChildOf", "TInvocable", "TSourceAnchor", "TWithParameters"], name, parent, signature: `${name}()`, anchor: at(line, "Web.java"), parameters: [] }) as unknown as Entity;
const uses = (from: string, to: string, line: number): Edge => ({ edge: "annotationUse", from, to, provenance: "declared", anchor: at(line, "Web.java"), arguments: [] }) as unknown as Edge;
const [CONTROLLER, REST, BODY] = ["Controller", "RestController", "ResponseBody"].map((name) => `java:org.springframework/${name}`) as [string, string, string];
const spring = buildGraph(
  loadModels(
    model(
      "java",
      [
        { id: P, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "web", isStub: false, definedIn: ["Web.java"] } as unknown as Entity,
        { ...jt(CONTROLLER, "Controller", true), parent: P },
        { ...jt(REST, "RestController", true), parent: P },
        { ...jt(BODY, "ResponseBody", true), parent: P },
        jt(`${P}/Owners`, "Owners"),
        jm(`${P}/Owners.form()`, "form", `${P}/Owners`, 3),
        jm(`${P}/Owners.data()`, "data", `${P}/Owners`, 6),
        jt(`${P}/Api`, "Api"),
        jm(`${P}/Api.list()`, "list", `${P}/Api`, 12),
      ],
      [uses(`${P}/Owners`, CONTROLLER, 2), uses(`${P}/Owners.data()`, BODY, 5), uses(`${P}/Api`, REST, 11)],
    ),
    { sources: ["toy"] },
  ).union,
);

describe("annotations: on the entry or on a container above it, unless another takes the page back", () => {
  const isPage = pageEntries(spring, file({ annotations: { Controller: { unless: ["ResponseBody"] } } }));

  it("recognises a handler of an annotated type, with the annotation's use as its place", () => {
    expect(isPage(`${P}/Owners.form()`)).toEqual({ rule: "inbound.pages.annotations:Controller", evidence: "@Controller", anchor: at(2, "Web.java") });
  });

  it("leaves the handler that carries an `unless` annotation, and a type under another annotation", () => {
    expect(isPage(`${P}/Owners.data()`)).toBeUndefined();
    expect(isPage(`${P}/Api.list()`)).toBeUndefined();
  });

  it("with no `unless`, every handler of the type is a page", () => {
    expect(pageEntries(spring, file({ annotations: { Controller: {} } }))(`${P}/Owners.data()`)?.evidence).toBe("@Controller");
  });
});
