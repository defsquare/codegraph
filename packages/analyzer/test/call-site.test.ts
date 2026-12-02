import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readModelFileSync, readModelRecordsSync, type Edge, type Model } from "@codegraph/core";

import { checkConformance } from "../src/conformance.js";
import { loadDecodedModels, loadModels } from "../src/load.js";
import { hydrateModel, importModel, openStore, readStoreRecords } from "../src/store/import.js";
import { DB_VERSION } from "../src/store/schema.js";

/**
 * MM-9 through the analyzer: what a call or throw site writes — `arguments`
 * on an invocation or a throws edge, and `under`, the constructs it is written
 * inside — survives the loaded union and the `model.db` cache, and the
 * conformance gate checks that an `invocable` value names an invocable.
 */

const fixture = fileURLToPath(new URL("../../../fixtures/typescript/expected/model.jsonl", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-mm9-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const committed = readModelFileSync(fixture);
const carriesArguments = (edge: Edge): boolean => (edge.edge === "invocation" || edge.edge === "throws") && edge.arguments !== undefined;
const stated = committed.edges.filter(carriesArguments).length;
const situated = committed.edges.filter((edge) => edge.under !== undefined).length;

describe("the committed TypeScript fixture", () => {
  it("carries both keys, and the load keeps every one", () => {
    expect(stated).toBeGreaterThan(0);
    expect(situated).toBeGreaterThan(0);
    const union = loadDecodedModels([committed]).union;
    expect(union.edges.filter(carriesArguments)).toHaveLength(stated);
    expect(union.edges.filter((edge) => edge.under !== undefined)).toHaveLength(situated);
  });

  it("passes the conformance gate", () => {
    const report = checkConformance(loadDecodedModels([committed]).union);
    expect(report.findings).toEqual([]);
  });
});

describe("model.db", () => {
  const dbPath = importModel(fixture, join(scratch, "fixture.db")).path;

  it("bumps the store version, so an older cache is regenerated", () => {
    expect(DB_VERSION).toBe(7);
  });

  it("holds a site's arguments in `edge.arguments` and its constructs in `edge.under`, never in `extra`", () => {
    const db = openStore(dbPath);
    try {
      const row = (sql: string) => db.prepare(sql).get() as { n: number };
      expect(row("SELECT count(*) AS n FROM edge e JOIN edge_kind k ON k.id = e.kind_id WHERE k.name <> 'annotationUse' AND e.arguments IS NOT NULL").n).toBe(stated);
      expect(row("SELECT count(*) AS n FROM edge WHERE under IS NOT NULL").n).toBe(situated);
      expect(row("SELECT count(*) AS n FROM edge WHERE extra IS NOT NULL").n).toBe(0);
    } finally {
      db.close();
    }
  });

  it("lets SQL read a handler registered by value: the invocable's surrogate IS `entity.id`", () => {
    const db = openStore(dbPath);
    try {
      const rows = db
        .prepare(
          `SELECT json_extract(e.arguments, '$[0].value.v') AS path, h.symbol AS symbol, h.disambiguator AS at
             FROM edge e
             JOIN entity t ON t.id = e.to_id AND t.symbol = 'Router.on'
             JOIN entity h ON h.id = json_extract(e.arguments, '$[1].value.id')
            ORDER BY e.anchor_start`,
        )
        .all();
      expect(rows).toEqual([
        { path: "/orders/:id", symbol: "mount", at: "21:28" },
        { path: "/orders", symbol: "label", at: null },
        { path: "/audit", symbol: "audit", at: "18:22" },
      ]);
    } finally {
      db.close();
    }
  });

  it("hands back the identical record stream and model", () => {
    const db = openStore(dbPath);
    try {
      expect([...readStoreRecords(db)]).toEqual([...readModelRecordsSync(fixture)]);
      expect(hydrateModel(db)).toEqual(readModelFileSync(fixture));
    } finally {
      db.close();
    }
  });
});

describe("conformance", () => {
  it("is an error for an `invocable` value to name what is not one", () => {
    const at = committed.edges.findIndex((edge) => edge.edge === "invocation" && edge.arguments?.some((a) => a.value.k === "invocable"));
    const notInvocable = committed.entities.find((entity) => entity.kind === "class")!.id;
    const bad: Model = {
      ...committed,
      edges: committed.edges.map((edge, index) =>
        index === at ? ({ ...edge, arguments: [{ name: "0", value: { k: "invocable", id: notInvocable } }] } as Edge) : edge,
      ),
    };
    const report = checkConformance(loadModels(bad).union);
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => [f.rule, f.code, f.path, f.id])).toEqual([
      ["site", "argument-not-invocable", `edges[${at}].arguments[0].value.id`, notInvocable],
    ]);
  });
});
