import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extract } from "../src/extraction.js";
import { VERSION } from "../src/main.js";
import { renderKey } from "../src/model/keys.js";
import type { Edge, Model } from "../src/model/model.js";
import { encode } from "../src/model/writer.js";
import { Progress } from "../src/progress.js";
import { extractFixture } from "./harness.js";

/**
 * MM-6 (docs/model-metamodel.md): an `invocation`, `access` or `reference`
 * to a stub names the member the site reaches — the property name, as the
 * declaration writes it — so `fs.readFileSync` and `fs.writeFileSync` stay
 * two facts, and a read of a stub's field is told from a write of it. An
 * edge to a corpus entity never carries one: it already points at the member.
 */

/** `kind from -> to member [r/w]`, one string per edge. */
function lines(model: Model): string[] {
  const stub = new Set(model.entities.filter((e) => e.isStub === true).map((e) => renderKey(e.key)));
  return model.edges.map((edge) => describeEdge(edge, stub));
}

function describeEdge(edge: Edge, stub: ReadonlySet<string>): string {
  const to = renderKey(edge.to);
  const flags = edge.isRead === undefined ? "" : ` ${edge.isRead ? "r" : ""}${edge.isWrite ? "w" : ""}`;
  return `${edge.kind} ${renderKey(edge.from)} -> ${to}${stub.has(to) ? "" : " (corpus)"} ${edge.member ?? "-"}${flags} @${edge.anchor.span[0]}`;
}

describe("the fixture names the member of every edge to a stub that reaches one", () => {
  const { model } = extractFixture();
  const all = lines(model);
  const R = "ts:packages%2Forder%2Fsrc%2Freporting.ts";
  const B = "ts:packages%2Forder%2Fsrc%2Fbasket.ts";

  it("tells two calls of one lib type on one line apart: the repeat at reporting.ts:18 splits", () => {
    expect(all).toContain(`invocation ${R}/ensure -> ts:<lib>/Array map @18`);
    expect(all).toContain(`invocation ${R}/ensure -> ts:<lib>/Array reduce @18`);
  });

  it("names a method call, a property read and a static member of a lib type", () => {
    expect(all).toContain(`invocation ${B}/Basket.add -> ts:<lib>/Array push @7`);
    expect(all).toContain(`invocation ${B}/Basket.count -> ts:<lib>/Array filter @12`);
    expect(all).toContain(`access ${B}/Basket.count -> ts:<lib>/Array length r @12`);
    expect(all).toContain(`invocation ${R}/describe -> ts:<lib>/ArrayConstructor isArray @29`);
    expect(all).toContain("invocation ts:packages%2Fpricing%2Fsrc%2Findex.ts/applyTax -> ts:<lib>/Math round @9");
    expect(all).toContain("invocation ts:packages%2Forder%2Fsrc%2Fnotifications.ts/log -> ts:<lib>/Console log @28");
    expect(all).toContain(`access ${B}/Ops.[Symbol%2Eiterator] -> ts:<lib>/SymbolConstructor iterator r @26`);
  });

  it("names none where the site calls the type itself: a call or construct signature, `super(…)`, a type reference", () => {
    expect(all).toContain(`invocation ${R}/ensure -> ts:<lib>/StringConstructor - @21`);
    expect(all).toContain(`invocation ${R}/OrderError.constructor -> ts:<lib>/ErrorConstructor - @6`);
    expect(all).toContain("reference ts:packages%2Forder%2Fsrc%2Flazy.ts/load -> ts:<lib>/Promise - @2");
  });

  it("never names a member on an edge to a corpus entity, nor on a kind MM-6 does not license", () => {
    const stub = new Set(model.entities.filter((e) => e.isStub === true).map((e) => renderKey(e.key)));
    const offenders = model.edges.filter(
      (edge) => edge.member !== undefined && (!stub.has(renderKey(edge.to)) || !["invocation", "access", "reference"].includes(edge.kind)),
    );
    expect(offenders.map((edge) => describeEdge(edge, stub))).toEqual([]);
  });

  it("leaves only the two corpus repeats byte-identical (two reads of `this.tail`, two `Order`s in one parameter type)", () => {
    const seen = new Map<string, number>();
    for (const line of all) seen.set(line, (seen.get(line) ?? 0) + 1);
    const repeats = [...seen].filter(([, n]) => n > 1).map(([line]) => line);
    expect(repeats.sort()).toEqual([
      "access ts:packages%2Forder%2Fsrc%2Flegacy%2Flist.ts/List.length -> ts:packages%2Forder%2Fsrc%2Flegacy%2Flist.ts/List.tail (corpus) - r @7",
      `reference ${R}/describe#param:input -> ts:packages%2Forder%2Fsrc%2Forder.ts/Order (corpus) - @28`,
    ]);
  });
});

describe("an installed package: every site kind that reaches a stub", () => {
  const scratch = mkdtempSync(join(tmpdir(), "codegraph-ts-member-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const corpus = join(scratch, "corpus");
  mkdirSync(join(corpus, "src"), { recursive: true });
  mkdirSync(join(corpus, "node_modules", "store"), { recursive: true });
  mkdirSync(join(corpus, "node_modules", "legacy"), { recursive: true });
  writeFileSync(join(corpus, "tsconfig.json"), JSON.stringify({ compilerOptions: { types: [], jsx: "preserve", experimentalDecorators: true } }));
  writeFileSync(join(corpus, "node_modules", "store", "package.json"), JSON.stringify({ name: "store", version: "1.0.0", types: "index.d.ts" }));
  writeFileSync(
    join(corpus, "node_modules", "store", "index.d.ts"),
    [
      "export declare class Cache { size: number; get(key: string): unknown; set(key: string, value: unknown): void; }",
      "export declare const cache: Cache;",
      "export declare function readFileSync(path: string): string;",
      "export declare function writeFileSync(path: string, data: string): void;",
      "declare function open(): Cache;",
      "export default open;",
      "export declare function tag(strings: TemplateStringsArray): string;",
      "export declare function Widget(props: { label: string }): unknown;",
      "export declare function sealed(target: unknown): void;",
      "export interface Request { url: string; }",
      "export declare namespace util { function format(text: string): string; }",
      "export declare function load(): { config: string };",
      "declare global { function tick(): void; }",
      'declare module "shared" { export function extra(): void; }',
      "",
    ].join("\n"),
  );
  writeFileSync(join(corpus, "node_modules", "legacy", "package.json"), JSON.stringify({ name: "legacy", version: "1.0.0", types: "index.d.ts" }));
  writeFileSync(
    join(corpus, "node_modules", "legacy", "index.d.ts"),
    "declare function legacy(): void;\ndeclare namespace legacy { function json(): void; }\nexport = legacy;\n",
  );
  writeFileSync(
    join(corpus, "src", "app.ts"),
    [
      'import open, { Cache, cache, readFileSync, writeFileSync as write, tag, sealed, type Request, util } from "store";', // 1
      'import * as store from "store";', // 2
      'import legacy = require("legacy");', // 3
      "export function run(req: Request): string {", // 4
      "  const c = new Cache();", // 5
      "  cache.size = 2;", // 6
      "  const n = cache.size;", // 7
      "  c.set(\"k\", n);", // 8
      "  c.get(\"k\");", // 9
      "  write(\"p\", readFileSync(\"q\"));", // 10
      "  store.readFileSync(\"r\");", // 11
      "  open();", // 12
      "  util.format(\"x\");", // 13
      "  const f = readFileSync;", // 14
      "  const whole = cache;", // 15
      "  legacy();", // 16
      "  legacy.json();", // 17
      "  const xs: string[] = [];", // 18
      "  xs.length = 0;", // 19
      "  return tag`x` + req.url + f + whole;", // 20
      "}", // 21
      "@sealed", // 22
      "export class Kept {}", // 23
      "",
    ].join("\n"),
  );
  writeFileSync(join(corpus, "src", "more.ts"), 'import { load } from "store";\nexport function boot(): string {\n  tick();\n  return load().config;\n}\n');
  writeFileSync(join(corpus, "src", "shared.d.ts"), 'declare module "shared" {\n  export function own(): void;\n}\n');
  writeFileSync(join(corpus, "src", "merge.ts"), 'import "store";\nimport { extra, own } from "shared";\nexport function both(): void {\n  own();\n  extra();\n}\n');
  writeFileSync(join(corpus, "src", "view.tsx"), 'import { Widget } from "store";\nexport const View = () => <Widget label="x" />;\n');

  const { model } = extract(
    { sources: ["corpus"], cwd: scratch, repository: undefined, tsconfig: undefined, allowJs: false, ignoreNodeModules: false },
    Progress.silent(),
    VERSION,
  );
  const all = lines(model);
  const RUN = "ts:src%2Fapp.ts/run";

  it("names a stub's field written and read: a write and a read of one store stay two facts", () => {
    expect(all).toContain(`access ${RUN} -> ts:store/Cache size w @6`);
    expect(all).toContain(`access ${RUN} -> ts:store/Cache size r @7`);
    expect(all).toContain(`access ${RUN} -> ts:<lib>/Array length w @19`);
  });

  it("names the method of an external type, and none for `new` of the type", () => {
    expect(all).toContain(`invocation ${RUN} -> ts:store/Cache set @8`);
    expect(all).toContain(`invocation ${RUN} -> ts:store/Cache get @9`);
    expect(all).toContain(`invocation ${RUN} -> ts:store/Cache - @5`);
  });

  it("names a module's function by its EXPORTED name: named, aliased, namespace, default, nested in a namespace", () => {
    expect(all).toContain(`invocation ${RUN} -> ts:store writeFileSync @10`);
    expect(all).toContain(`invocation ${RUN} -> ts:store readFileSync @10`);
    expect(all).toContain(`invocation ${RUN} -> ts:store readFileSync @11`);
    expect(all).toContain(`invocation ${RUN} -> ts:store default @12`);
    expect(all).toContain(`invocation ${RUN} -> ts:store util.format @13`);
  });

  it("names a function used as a value (`reference`); none for a variable folded to its declared type", () => {
    expect(all).toContain(`reference ${RUN} -> ts:store readFileSync @14`);
    expect(all).toContain(`access ${RUN} -> ts:store/Cache - r @15`);
  });

  it("an `export =` module: calling the module itself names none, a member of its namespace names that member", () => {
    expect(all).toContain(`invocation ${RUN} -> ts:legacy - @16`);
    expect(all).toContain(`invocation ${RUN} -> ts:legacy json @17`);
  });

  it("names a tagged template's tag and a JSX component; a type reference to an exported type names none", () => {
    expect(all).toContain(`invocation ${RUN} -> ts:store tag @20`);
    expect(all).toContain("invocation ts:src%2Fview.tsx/View#2:21 -> ts:store Widget @2");
    expect(all).toContain(`reference ts:src%2Fapp.ts/run#param:req -> ts:store/Request - @4`);
    expect(all).toContain(`access ${RUN} -> ts:store/Request url r @20`);
  });

  it("a global a package declares names itself, never `global.…`; a member of a signature's anonymous type names none", () => {
    expect(all).toContain("invocation ts:src%2Fmore.ts/boot -> ts:store tick @3");
    expect(all).toContain("invocation ts:src%2Fmore.ts/boot -> ts:store load @4");
    expect(all).toContain("access ts:src%2Fmore.ts/boot -> ts:store - r @4");
  });

  it("a package augmenting a corpus-declared ambient module folds onto a corpus entity: no member there", () => {
    expect(all).toContain("invocation ts:src%2Fmerge.ts/both -> ts:shared/own (corpus) - @4");
    expect(all).toContain("invocation ts:src%2Fmerge.ts/both -> ts:shared (corpus) - @5");
  });

  it("a decorator is `annotationUse`: no member, MM-6 does not license one there", () => {
    expect(all).toContain("annotationUse ts:src%2Fapp.ts/Kept -> ts:store - @22");
  });
});

describe("the writer: `member` first among the optional keys, last in the sort", () => {
  const anchor = { file: "a.ts", span: [1, 1] as const };
  const at = { module: "a.ts", symbol: "" };
  const run = { module: "a.ts", symbol: "run" };
  const fs = { module: "node:fs", symbol: "" };
  const model: Model = {
    lang: "ts",
    extractor: { name: "codegraph-typescript", version: "0" },
    root: ".",
    entities: [
      { key: at, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "a.ts", definedIn: ["a.ts"] },
      { key: run, kind: "function", traits: ["TNamed", "TChildOf", "TInvocable", "TWithAccesses"], name: "run", parent: at },
      { key: fs, kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "node:fs", isStub: true, definedIn: [] },
    ],
    edges: [
      { kind: "access", from: run, to: fs, provenance: "declared", anchor, member: "writeFileSync", isRead: false, isWrite: true },
      { kind: "access", from: run, to: fs, provenance: "declared", anchor, member: "readFileSync", isRead: true, isWrite: false },
      { kind: "access", from: run, to: fs, provenance: "declared", anchor, isRead: true, isWrite: false },
    ],
  };
  const out = [...encode(model)];

  // The member arrived in 1.1.0; a later, additive step keeps it (1.3.0: MM-9).
  it("writes schema version 1.1.0 or later", () => {
    const [major, minor] = (JSON.parse(out[0] as string).schemaVersion as string).split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(1);
  });

  it("orders edges that tie on everything else by member, the absent one first, and writes it right after `p`", () => {
    expect(out.filter((line) => line.startsWith('{"t":"x"'))).toEqual([
      '{"t":"x","k":0,"f":1,"o":2,"p":0,"isRead":true,"isWrite":false,"anchor":[0,1,1]}',
      '{"t":"x","k":0,"f":1,"o":2,"p":0,"member":"readFileSync","isRead":true,"isWrite":false,"anchor":[0,1,1]}',
      '{"t":"x","k":0,"f":1,"o":2,"p":0,"member":"writeFileSync","isRead":false,"isWrite":true,"anchor":[0,1,1]}',
    ]);
  });
});
