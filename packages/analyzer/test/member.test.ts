import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelFileSync, readModelRecordsSync, type Edge, type Model } from "@codegraph/core";

import { checkConformance } from "../src/conformance.js";
import { buildGraph } from "../src/graph.js";
import { loadDecodedModels, loadModels } from "../src/load.js";
import { compileSelector, formatTerm, parseSelector, selectorToJson, SelectorError } from "../src/selectors.js";
import { createHelperViews } from "../src/store/helper-views.js";
import { hydrateModel, importModel, openStore, readStoreRecords } from "../src/store/import.js";
import { DB_VERSION } from "../src/store/schema.js";

/**
 * MM-6 through the analyzer: an edge to a stub names the member it reaches,
 * and nothing between the file and a query drops it — the loaded union, the
 * `model.db` cache, its `dep` view, the JSON selector, the conformance gate.
 */

const fixture = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-member-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const original = readModelFileSync(fixture);
const isStub = new Set(original.entities.filter((e) => (e as Record<string, unknown>)["isStub"] === true).map((e) => e.id));

/**
 * The members the Java extractor names itself (M24a): the two this file adds
 * come on top of them, so every count below is the fixture's plus two.
 */
const fixtureMembers = original.edges.flatMap((edge) => (edge.member === undefined ? [] : [edge.member]));

/**
 * The first invocation of the fixture whose target is a stub and that names no
 * member (a constructor call, in the Java fixture), named twice on its own line.
 */
const site = original.edges.findIndex(
  (edge) => edge.edge === "invocation" && isStub.has(edge.to) && edge.member === undefined,
);
const named: Model = {
  ...original,
  schemaVersion: "1.1.0",
  edges: original.edges.flatMap((edge, index) =>
    index === site ? [{ ...edge, member: "save" } as Edge, { ...edge, member: "findById" } as Edge] : [edge],
  ),
};
const namedPath = join(scratch, "named.jsonl");
writeFileSync(namedPath, encodeModelToString(named), "utf8");

describe("loading", () => {
  it("keeps the member on both entry points", () => {
    for (const union of [loadModels(named).union, loadDecodedModels([readModelFileSync(namedPath)]).union]) {
      expect(union.edges.filter((e) => e.member !== undefined).map((e) => e.member).sort()).toEqual(
        [...fixtureMembers, "findById", "save"].sort(),
      );
    }
  });
});

describe("model.db", () => {
  const dbPath = importModel(namedPath, join(scratch, "named.db")).path;

  // 5 added `edge.member`; any later version keeps it (6: MM-7, MM-8).
  it("bumps the store version past the one without it, so an older cache is regenerated", () => {
    expect(DB_VERSION).toBeGreaterThanOrEqual(5);
  });

  it("holds the member in `edge.member`, not in `extra`", () => {
    const db = openStore(dbPath);
    try {
      const all = db.prepare("SELECT count(*) AS n FROM edge WHERE member IS NOT NULL AND extra IS NULL").get() as { n: number };
      expect(all.n).toBe(fixtureMembers.length + 2);
      const rows = db.prepare("SELECT member, extra FROM edge WHERE member IN ('findById', 'save') ORDER BY id").all();
      expect(rows).toEqual([
        { member: "findById", extra: null },
        { member: "save", extra: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("hands back the identical record stream and model", () => {
    const db = openStore(dbPath);
    try {
      expect([...readStoreRecords(db)]).toEqual([...readModelRecordsSync(namedPath)]);
      expect(hydrateModel(db)).toEqual(readModelFileSync(namedPath));
    } finally {
      db.close();
    }
  });

  it("exposes it on the `dep` view, NULL where the edge names none", () => {
    const db = openStore(dbPath);
    try {
      createHelperViews(db);
      const counts = db
        .prepare("SELECT count(*) AS edges, count(member) AS named FROM dep")
        .get() as { edges: number; named: number };
      expect(counts).toEqual({ edges: named.edges.length, named: fixtureMembers.length + 2 });
      const members = db.prepare("SELECT member FROM dep WHERE member GLOB 'find*'").all();
      expect(members).toEqual([{ member: "findById" }]);
    } finally {
      db.close();
    }
  });
});

describe("the JSON selector", () => {
  const graph = buildGraph(loadModels(named).union);
  const caller = named.edges[site]!.from;
  const target = named.edges[site]!.to;

  it("matches the entity that writes an edge naming a member the glob matches", () => {
    const select = (member: string): readonly string[] =>
      compileSelector(parseSelector({ edge: { kind: "invocation", member } }), graph).matchingIds();
    expect(select("find*")).toEqual([caller]);
    expect(select("save")).toEqual([caller]);
    expect(select("delete*")).toEqual([]);
  });

  it("combines with `to`, and reads `edgeIn` the other way", () => {
    const out = parseSelector({ edge: { kind: "invocation", to: { id: target }, member: "sa*" } });
    expect(compileSelector(out, graph).matchingIds()).toEqual([caller]);
    const into = parseSelector({ edgeIn: { kind: "invocation", member: "findById" } });
    expect(compileSelector(into, graph).matchingIds()).toEqual([target]);
  });

  it("lets `*` cross a `/`, since an Elixir member carries its arity", () => {
    const elixir: Model = { ...named, edges: named.edges.map((e, i) => (i === site ? ({ ...e, member: "insert/2" } as Edge) : e)) };
    const on = buildGraph(loadModels(elixir).union);
    expect(compileSelector(parseSelector({ edge: { kind: "invocation", member: "insert*" } }), on).matchingIds()).toEqual([caller]);
  });

  it("round-trips through `selectorToJson`, and has no text form", () => {
    const json = { edge: { kind: "invocation", member: "insert*" } };
    expect(selectorToJson(parseSelector(json))).toEqual(json);
    expect(formatTerm(parseSelector(json))).toBeUndefined();
    expect(formatTerm(parseSelector({ edge: { kind: "invocation" } }))).toBe("edge:invocation");
  });

  it("refuses an empty or non-string member", () => {
    for (const member of ["", 3]) {
      expect(() => parseSelector({ edge: { kind: "invocation", member } })).toThrow(SelectorError);
    }
  });
});

describe("conformance", () => {
  it("counts the members named against the edges to stubs that could name one", () => {
    const eligible = original.edges.filter((e) => ["invocation", "access", "reference"].includes(e.edge) && isStub.has(e.to)).length;
    const before = checkConformance(loadModels(original).union).subject;
    // The Java extractor names members (M24a), so the fixture counts some itself.
    expect(fixtureMembers.length).toBeGreaterThan(0);
    expect([before.membersNamed, before.edgesToStubs]).toEqual([fixtureMembers.length, eligible]);
    const after = checkConformance(loadModels(named).union).subject;
    expect([after.membersNamed, after.edgesToStubs]).toEqual([fixtureMembers.length + 2, eligible + 1]);
  });

  it("is an error to name a member on an edge to a corpus entity", () => {
    const internal = original.edges.findIndex((e) => e.edge === "invocation" && !isStub.has(e.to));
    const bad: Model = { ...original, edges: original.edges.map((e, i) => (i === internal ? ({ ...e, member: "x" } as Edge) : e)) };
    const report = checkConformance(loadModels(bad).union);
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => [f.rule, f.code, f.path])).toEqual([["member", "member-target-not-stub", `edges[${internal}].member`]]);
  });

  it("is an error to name one on a kind that cannot carry it, read off the wire", () => {
    const at = original.edges.findIndex((e) => e.edge === "import");
    const lines = encodeModelToString(original).split("\n");
    const edgeLines = lines.map((line, i) => [line, i] as const).filter(([line]) => line.startsWith('{"t":"x"'));
    const [line, i] = edgeLines[at]!;
    lines[i] = line.replace(/"p":(\d+),/, '"p":$1,"member":"x",');
    const path = join(scratch, "bad-kind.jsonl");
    writeFileSync(path, lines.join("\n"), "utf8");
    const report = checkConformance(loadDecodedModels([readModelFileSync(path)]).union);
    expect(report.findings.map((f) => [f.rule, f.code])).toEqual([["member", "member-kind"]]);
  });
});
