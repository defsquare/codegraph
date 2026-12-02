import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  encodeModelToString,
  readModelFileSync,
  readModelRecordsSync,
  type Edge,
  type Entity,
  type Model,
  type TypeExpr,
} from "@codegraph/core";

import { checkConformance } from "../src/conformance.js";
import { loadDecodedModels, loadModels } from "../src/load.js";
import { createHelperViews } from "../src/store/helper-views.js";
import { hydrateModel, importModel, openStore, readStoreRecords } from "../src/store/import.js";
import { DB_VERSION } from "../src/store/schema.js";

/**
 * MM-7 and MM-8 through the analyzer: a typed entity's `typeExpr`, the marker
 * `TWithReceiver` and an access's `receiver` survive the loaded union, the
 * `model.db` cache and its `dep` view, and the conformance gate checks them.
 */

const fixture = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-mm78-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const committed = readModelFileSync(fixture);
const bag = (entity: Entity): Record<string, unknown> => entity as unknown as Record<string, unknown>;

/**
 * The committed fixture with MM-7/MM-8 taken out: the Java extractor writes
 * them since M25b, and the tests below add ONE of each by hand so that every
 * count they state is the one they planted.
 */
const original: Model = {
  ...committed,
  entities: committed.entities.map((entity) => {
    const { typeExpr: _written, ...rest } = bag(entity);
    return { ...rest, traits: entity.traits.filter((t) => t !== "TWithReceiver") } as unknown as Entity;
  }),
  edges: committed.edges.map((edge) => {
    const { receiver: _through, ...rest } = edge as Edge & { receiver?: string };
    return rest as Edge;
  }),
};
const isStub = new Set(original.entities.filter((e) => bag(e)["isStub"] === true).map((e) => e.id));

/** The first attribute whose declared type is a stub: it gets `List<…>`-shaped written type. */
const typedAt = original.entities.findIndex((e) => e.kind === "attribute" && typeof bag(e)["declaredType"] === "string");
const typed = original.entities[typedAt]!;
const head = bag(typed)["declaredType"] as string;
const WRITTEN: TypeExpr = { k: "named", type: head, args: [{ k: "array", of: { k: "primitive", name: "int" } }, { k: "variable", name: "T" }] };

/** The first access to a corpus field: stated through `self`, and once more through `other`. */
const site = original.edges.findIndex((e) => e.edge === "access" && !isStub.has(e.to));

const extended: Model = {
  ...original,
  schemaVersion: "1.2.0",
  entities: original.entities.map((entity, index) =>
    index === typedAt ? ({ ...entity, traits: [...entity.traits, "TWithReceiver"], typeExpr: WRITTEN } as Entity) : entity,
  ),
  edges: original.edges.flatMap((edge, index) =>
    index === site ? [{ ...edge, receiver: "self" } as Edge, { ...edge, receiver: "other" } as Edge] : [edge],
  ),
};
const extendedPath = join(scratch, "extended.jsonl");
writeFileSync(extendedPath, encodeModelToString(extended), "utf8");

describe("loading", () => {
  it("keeps the type expression, the marker and the receiver on both entry points", () => {
    for (const union of [loadModels(extended).union, loadDecodedModels([readModelFileSync(extendedPath)]).union]) {
      const entity = bag(union.entities.find((e) => e.id === typed.id)!);
      expect(entity["typeExpr"]).toEqual(WRITTEN);
      expect(entity["traits"]).toContain("TWithReceiver");
      expect(union.edges.filter((e) => e.receiver !== undefined).map((e) => e.receiver).sort()).toEqual(["other", "self"]);
    }
  });
});

describe("the committed Java fixture (M25b)", () => {
  const written = committed.entities.filter((e) => bag(e)["typeExpr"] !== undefined).length;
  const stated = committed.edges.filter((e) => e.receiver !== undefined).length;

  it("carries the extractor's facts, and the load keeps every one", () => {
    expect(written).toBeGreaterThan(0);
    expect(stated).toBeGreaterThan(0);
    const union = loadDecodedModels([committed]).union;
    expect(union.entities.filter((e) => bag(e)["typeExpr"] !== undefined)).toHaveLength(written);
    expect(union.edges.filter((e) => e.receiver !== undefined)).toHaveLength(stated);
    expect(checkConformance(union).ok).toBe(true);
  });

  it("lands in model.db, one type_expr per carrier and one receiver per stating access", () => {
    const db = openStore(importModel(fixture, join(scratch, "committed.db")).path);
    try {
      createHelperViews(db);
      expect(db.prepare("SELECT count(*) AS n FROM entity WHERE type_expr IS NOT NULL").get()).toEqual({ n: written });
      expect(db.prepare("SELECT count(receiver) AS n FROM dep").get()).toEqual({ n: stated });
    } finally {
      db.close();
    }
  });
});

describe("model.db", () => {
  const dbPath = importModel(extendedPath, join(scratch, "extended.db")).path;

  // 6 added `entity.type_expr` and `edge.receiver`; a later step keeps them (7: MM-9's `edge.under`).
  it("bumps the store version, so an older cache is regenerated", () => {
    expect(DB_VERSION).toBeGreaterThanOrEqual(6);
  });

  it("holds the type expression in `entity.type_expr`, as JSON with surrogates inside", () => {
    const db = openStore(dbPath);
    try {
      const rows = db.prepare("SELECT type_expr, extra FROM entity WHERE type_expr IS NOT NULL").all() as { type_expr: string; extra: string | null }[];
      expect(rows).toHaveLength(1);
      const stored = JSON.parse(rows[0]!.type_expr) as { k: string; type: unknown; args: unknown[] };
      expect(stored.k).toBe("named");
      expect(typeof stored.type).toBe("number");
      expect(stored.args).toEqual([{ k: "array", of: { k: "primitive", name: "int" } }, { k: "variable", name: "T" }]);
      expect(rows[0]!.extra).toBeNull();
    } finally {
      db.close();
    }
  });

  it("holds the receiver in `edge.receiver`, not in `extra`", () => {
    const db = openStore(dbPath);
    try {
      expect(db.prepare("SELECT receiver, extra FROM edge WHERE receiver IS NOT NULL ORDER BY id").all()).toEqual([
        { receiver: "other", extra: null },
        { receiver: "self", extra: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("hands back the identical record stream and model", () => {
    const db = openStore(dbPath);
    try {
      expect([...readStoreRecords(db)]).toEqual([...readModelRecordsSync(extendedPath)]);
      expect(hydrateModel(db)).toEqual(readModelFileSync(extendedPath));
    } finally {
      db.close();
    }
  });

  it("exposes the receiver on the `dep` view, NULL where none is stated", () => {
    const db = openStore(dbPath);
    try {
      createHelperViews(db);
      const counts = db.prepare("SELECT count(*) AS edges, count(receiver) AS stated FROM dep").get() as { edges: number; stated: number };
      expect(counts).toEqual({ edges: extended.edges.length, stated: 2 });
      expect(db.prepare("SELECT kind, receiver FROM dep WHERE receiver = 'self'").all()).toEqual([{ kind: "access", receiver: "self" }]);
    } finally {
      db.close();
    }
  });
});

describe("conformance", () => {
  it("accepts the three on a profile-valid model", () => {
    const report = checkConformance(loadModels(extended).union);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("reports a dangling id inside a type expression as closure, at its path", () => {
    const dangling = "java:com.acme.order/Nowhere";
    const bad: Model = {
      ...extended,
      entities: extended.entities.map((e) => (e.id === typed.id ? ({ ...e, typeExpr: { k: "array", of: { k: "named", type: dangling } } } as Entity) : e)),
    };
    const at = bad.entities.findIndex((e) => e.id === typed.id);
    const report = checkConformance(loadModels(bad).union);
    expect(report.findings.map((f) => [f.rule, f.code, f.path, f.id])).toEqual([
      ["closure", "dangling-reference", `entities[${at}].typeExpr.of.type`, dangling],
    ]);
  });

  it("is an error to state a receiver on an access to a stub", () => {
    const toStub = original.edges.findIndex((e) => e.edge === "access" && isStub.has(e.to));
    expect(toStub).toBeGreaterThanOrEqual(0);
    const bad: Model = { ...original, edges: original.edges.map((e, i) => (i === toStub ? ({ ...e, receiver: "other" } as Edge) : e)) };
    const report = checkConformance(loadModels(bad).union);
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => [f.rule, f.code, f.path])).toEqual([["receiver", "receiver-target-stub", `edges[${toStub}].receiver`]]);
  });

  it("is an error to state one on a kind that cannot carry it, read off the wire", () => {
    const at = original.edges.findIndex((e) => e.edge === "import");
    const lines = encodeModelToString(original).split("\n");
    const edgeLines = lines.map((line, i) => [line, i] as const).filter(([line]) => line.startsWith('{"t":"x"'));
    const [line, i] = edgeLines[at]!;
    lines[i] = line.replace(/,"anchor":/, ',"receiver":"self","anchor":');
    const path = join(scratch, "bad-kind.jsonl");
    writeFileSync(path, lines.join("\n"), "utf8");
    const report = checkConformance(loadDecodedModels([readModelFileSync(path)]).union);
    expect(report.findings.map((f) => [f.rule, f.code])).toEqual([["receiver", "receiver-kind"]]);
  });
});
