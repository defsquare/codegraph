import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeModel, siteViolations, unknownReferences } from "@codegraph/core";
import { extract } from "../src/extraction.js";
import { VERSION } from "../src/main.js";
import { renderKey, type Key } from "../src/model/keys.js";
import type { ControlConstruct, Edge, Literal, Model, NamedArgument } from "../src/model/model.js";
import { encode, encodeToString } from "../src/model/writer.js";
import { Progress } from "../src/progress.js";

/**
 * MM-9 (docs/model-metamodel.md): a call site and a throw site carry what they
 * write — the arguments in order, an invocable written or named as a value as a
 * reference to it — and the constructs they are written under, outermost first.
 * Plus the MM-6 consequence for a callable PROPERTY of a stub (`app.get(…)`):
 * the edge reaches the type declaring the property, and names it.
 */

const scratch = mkdtempSync(join(tmpdir(), "codegraph-ts-site-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const corpus = join(scratch, "corpus");
mkdirSync(join(corpus, "src"), { recursive: true });
mkdirSync(join(corpus, "node_modules", "web"), { recursive: true });
writeFileSync(join(corpus, "tsconfig.json"), JSON.stringify({ compilerOptions: { types: [], strict: true } }));
writeFileSync(join(corpus, "node_modules", "web", "package.json"), JSON.stringify({ name: "web", version: "1.0.0", types: "index.d.ts" }));
writeFileSync(
  join(corpus, "node_modules", "web", "index.d.ts"),
  [
    "export interface Context { json(body: unknown, status?: number): Response; get: Get; }",
    "export interface Get { (key: string): unknown; }",
    "export type Handler = (c: Context) => unknown;",
    "export interface HandlerInterface { (path: string, ...handlers: Handler[]): App; }",
    "export declare class App { get: HandlerInterface; post: HandlerInterface; use: (handler: Handler) => App; }",
    "export declare const schema: { object(shape: Record<string, unknown>): unknown; string(): unknown };",
    "",
  ].join("\n"),
);
writeFileSync(
  join(corpus, "src", "app.ts"),
  [
    'import { App, schema, type Context } from "web";', // 1
    "export function onPost(c: Context): unknown {", // 2
    '  return c.json({ ok: true }, 201);', // 3
    "}", // 4
    "export const onPut = async (c: Context) => c.get(\"user\");", // 5
    "export function routes(app: App): void {", // 6
    '  app.get("/programs/:slug", async (c) => c.json(null));', // 7
    '  app.post("/programs", onPost);', // 8
    "  app.use(onPut);", // 9
    "  schema.object({ a: schema.string() });", // 10
    "}", // 11
    "export class Failure extends Error {", // 12
    "  constructor(readonly code: string, message: string) { super(message); }", // 13
    "}", // 14
    "export function define(spec: { name: string; handle: (n: number) => number }): unknown { return spec; }", // 15
    "export const op = define({ name: \"complete\", handle: (n) => n + 1 });", // 16
    "export function complete(state: string | null, items: string[], kind: string): void {", // 17
    "  if (state === null) throw new Failure(\"NOT_FOUND\", `no ${kind}`);", // 18
    "  if (state === \"done\") {", // 19
    "    throw new Failure(\"ALREADY_DONE\", \"done\");", // 20
    "  } else if (kind.length > 3) {", // 21
    "    for (const item of items) {", // 22
    "      onPost(null as unknown as Context);", // 23
    "    }", // 24
    "  } else {", // 25
    "    switch (kind) {", // 26
    '      case "a":', // 27
    "        try { define({ name: kind, handle: (n) => n }); } catch (error) { if (error instanceof Failure) throw error; }", // 28
    "        break;", // 29
    "      default:", // 30
    "        state.length > 0 && onPost(null as unknown as Context);", // 31
    "    }", // 32
    "  }", // 33
    "  const fallback = state ? define({ name: \"x\", handle: (n) => n }) : null;", // 34
    "  throw new Failure();".replace("Failure()", "Failure(\"LAST\", String(fallback))"), // 35
    "}", // 36
    "",
  ].join("\n"),
);

const { model } = extract(
  { sources: ["corpus"], cwd: scratch, repository: undefined, tsconfig: undefined, allowJs: false, ignoreNodeModules: false },
  Progress.silent(),
  VERSION,
);

const APP = "ts:src%2Fapp.ts";
const at = (edge: Edge): number => edge.anchor.span[0];
const id = (key: Key): string => renderKey(key);
const edgesAt = (kind: Edge["kind"], line: number, to?: string): Edge[] =>
  model.edges.filter((e) => e.kind === kind && at(e) === line && (to === undefined || id(e.to) === to));

/** A value, readably: `"s"`, `→id`, `{name: …}`, `?text`. */
function show(value: Literal): string {
  switch (value.k) {
    case "string":
      return JSON.stringify(value.v);
    case "number":
      return value.v;
    case "boolean":
      return String(value.v);
    case "null":
      return "null";
    case "invocable":
      return `→${id(value.id)}`;
    case "object":
      return `{${value.entries.map((e) => `${e.name}: ${show(e.value)}`).join(", ")}}`;
    case "array":
      return `[${value.items.map(show).join(", ")}]`;
    case "unevaluated":
      return `?${value.source}`;
    default:
      return value.k;
  }
}
const args = (edge: Edge | undefined): string[] | undefined =>
  edge?.arguments?.map((a: NamedArgument) => `${a.name}=${show(a.value)}`);
const under = (edge: Edge | undefined): string[] | undefined =>
  edge?.under?.map((c: ControlConstruct) =>
    [c.k, "branch" in c ? c.branch : undefined, "source" in c ? c.source : undefined, "case" in c ? `case ${c.case}` : undefined, `@${c.anchor.span[0]}`]
      .filter((part) => part !== undefined)
      .join(" "),
  );

describe("a callable property of a stub (MM-6): the edge reaches the type declaring it, and names it", () => {
  it("`app.get(…)`, `app.post(…)`, `app.use(…)` reach `App`, naming `get`, `post`, `use`", () => {
    expect(edgesAt("invocation", 7, "ts:web/App").map((e) => e.member)).toEqual(["get"]);
    expect(edgesAt("invocation", 8, "ts:web/App").map((e) => e.member)).toEqual(["post"]);
    expect(edgesAt("invocation", 9, "ts:web/App").map((e) => e.member)).toEqual(["use"]);
  });

  it("`c.get(…)` reaches `Context`, naming `get`, not the callable type `Get`", () => {
    expect(edgesAt("invocation", 5).map((e) => `${id(e.to)} ${e.member}`)).toEqual(["ts:web/Context get"]);
  });

  it("a method stays as it was: `c.json(…)` reaches `Context`, naming `json`", () => {
    expect(edgesAt("invocation", 3).map((e) => `${id(e.to)} ${e.member}`)).toEqual(["ts:web/Context json"]);
  });
});

describe("the arguments of a call", () => {
  it("a registration by value: the route literal, and a reference to the inline arrow", () => {
    expect(args(edgesAt("invocation", 7, "ts:web/App")[0])).toEqual(["0=\"/programs/:slug\"", `1=→${APP}/routes#7:30`]);
  });

  it("a named function, and a const bound to an arrow, passed by name: references to them", () => {
    expect(args(edgesAt("invocation", 8, "ts:web/App")[0])).toEqual(["0=\"/programs\"", `1=→${APP}/onPost`]);
    expect(args(edgesAt("invocation", 9, "ts:web/App")[0])).toEqual([`0=→${APP}/onPut#5:22`]);
  });

  it("an object literal handed to a corpus function: its entries, the handler a reference", () => {
    const edge = model.edges.find((e) => e.kind === "invocation" && id(e.from) === `${APP}/op` && id(e.to) === `${APP}/define`);
    expect(args(edge)).toEqual([`0={name: "complete", handle: →${APP}/op#16:54}`]);
  });

  it("literals other than strings: `c.json({ ok: true }, 201)`", () => {
    expect(args(edgesAt("invocation", 3)[0])).toEqual(["0={ok: true}", "1=201"]);
  });

  it("into a corpus entity, a `new` with a value written carries them: `new Failure(\"LAST\", …)`", () => {
    const construct = edgesAt("invocation", 35).find((e) => id(e.to) === `${APP}/Failure.constructor`);
    expect(args(construct)).toEqual(["0=\"LAST\"", "1=?String(fallback)"]);
  });

  it("into a corpus entity, an ordinary call carries them only when one holds an invocable: `define(…)` does, `complete(…)` would not", () => {
    expect(args(edgesAt("invocation", 34, `${APP}/define`)[0])).toEqual([`0={name: "x", handle: →${APP}/complete#local:fallback:34:9#34:56}`]);
    const plain = model.edges.filter((e) => e.kind === "invocation" && id(e.to) === `${APP}/onPost`);
    expect(plain.length).toBeGreaterThan(0);
    for (const edge of plain) expect(edge.arguments).toBeUndefined();
  });

  it("carries none where nothing written is a value or an invocable (`schema.object({ a: schema.string() })`)", () => {
    for (const edge of edgesAt("invocation", 10)) expect(edge.arguments, `${id(edge.to)} ${edge.member}`).toBeUndefined();
  });

  it("every invocable value names an entity that is one, and closes", () => {
    const decoded = decodeModel(encodeToString(model).split("\n"));
    expect(siteViolations(decoded)).toEqual([]);
    expect(unknownReferences(decoded)).toEqual([]);
  });
});

describe("the arguments of a throw", () => {
  const throws = (line: number) => edgesAt("throws", line, `${APP}/Failure`)[0];

  it("`throw new E(…)` carries what the constructor is handed, the business code first", () => {
    expect(args(throws(18))).toEqual(["0=\"NOT_FOUND\"", "1=?`no ${kind}`"]);
    expect(args(throws(20))).toEqual(["0=\"ALREADY_DONE\"", "1=\"done\""]);
    expect(args(throws(35))).toEqual(["0=\"LAST\"", "1=?String(fallback)"]);
  });

  it("`throw error` constructs nothing: no arguments key", () => {
    const rethrow = model.edges.find((e) => e.kind === "throws" && at(e) === 28);
    expect(rethrow).toBeDefined();
    expect(rethrow?.arguments).toBeUndefined();
  });
});

describe("the constructs a site is written under, outermost first", () => {
  it("a guard's own throw sits under its `if`", () => {
    expect(under(edgesAt("throws", 18)[0])).toEqual(["if then state === null @18"]);
  });

  it("an else-if chain is the outer `if`'s else, then the inner `if`'s then", () => {
    expect(under(edgesAt("throws", 20)[0])).toEqual(["if then state === \"done\" @19"]);
    expect(under(edgesAt("invocation", 23, `${APP}/onPost`)[0])).toEqual([
      "if else state === \"done\" @19",
      "if then kind.length > 3 @21",
      "forOf items @22",
    ]);
  });

  it("a switch clause, a try block, a catch block", () => {
    const outer = ["if else state === \"done\" @19", "if else kind.length > 3 @21"];
    expect(under(edgesAt("invocation", 28, `${APP}/define`)[0])).toEqual([...outer, "switch kind case \"a\" @27", "try @28"]);
    expect(under(edgesAt("throws", 28)[0])).toEqual([...outer, "switch kind case \"a\" @27", "catch error @28", "if then error instanceof Failure @28"]);
  });

  it("the default clause, then the right operand of `&&`", () => {
    expect(under(edgesAt("invocation", 31, `${APP}/onPost`)[0])).toEqual([
      "if else state === \"done\" @19",
      "if else kind.length > 3 @21",
      "switch kind @30",
      "and state.length > 0 @31",
    ]);
  });

  it("a conditional expression's arm", () => {
    expect(under(edgesAt("invocation", 34, `${APP}/define`)[0])).toEqual(["conditional then state @34"]);
  });

  it("an early exit puts nothing after it under anything: the last throw sits under nothing", () => {
    expect(edgesAt("throws", 35)[0]?.under).toBeUndefined();
  });
});

describe("the writer (contract 1.3.0)", () => {
  const anchor = { file: "a.ts", span: [1, 1] as const };
  const at0 = { module: "a.ts", symbol: "" };
  const run = { module: "a.ts", symbol: "run" };
  const f = { module: "a.ts", symbol: "run", disambiguator: "1:5" };
  const fs = { module: "node:fs", symbol: "" };
  const fn = (key: Key) => ({ key, kind: "function" as const, traits: ["TChildOf", "TInvocable", "TWithInvocations"] as const, parent: at0, signature: "()" });
  const small: Model = {
    lang: "ts",
    extractor: { name: "codegraph-typescript", version: "0" },
    root: ".",
    entities: [
      { key: at0, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "a.ts", definedIn: ["a.ts"] },
      fn(run),
      fn(f),
      { key: fs, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "node:fs", isStub: true, definedIn: [] },
    ],
    edges: [
      { kind: "invocation", from: run, to: fs, provenance: "declared", anchor, member: "readFileSync", arguments: [{ name: "0", value: { k: "string", v: "b" } }] },
      {
        kind: "invocation",
        from: run,
        to: fs,
        provenance: "declared",
        anchor,
        member: "readFileSync",
        arguments: [{ name: "0", value: { k: "invocable", id: f } }],
        under: [{ k: "if", branch: "then", anchor, source: "x" }],
      },
      { kind: "invocation", from: run, to: fs, provenance: "declared", anchor, member: "readFileSync" },
    ],
  };
  const out = [...encode(small)];

  // MM-9 arrived in 1.3.0; later, additive steps keep it (1.4.0: MM-10; 1.5.0: MM-11).
  it("writes schema version 1.3.0 or later", () => {
    const [major, minor] = (JSON.parse(out[0] as string).schemaVersion as string).split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(3);
  });

  it("orders edges tying on all else by arguments then under (wire JSON text), and writes both after `candidates`", () => {
    expect(out.filter((line) => line.startsWith('{"t":"x"'))).toEqual([
      '{"t":"x","k":0,"f":1,"o":3,"p":0,"member":"readFileSync","anchor":[0,1,1]}',
      '{"t":"x","k":0,"f":1,"o":3,"p":0,"member":"readFileSync","arguments":[{"name":"0","value":{"k":"invocable","id":2}}],"under":[{"k":"if","branch":"then","anchor":[0,1,1],"source":"x"}],"anchor":[0,1,1]}',
      '{"t":"x","k":0,"f":1,"o":3,"p":0,"member":"readFileSync","arguments":[{"name":"0","value":{"k":"string","v":"b"}}],"anchor":[0,1,1]}',
    ]);
  });
});
