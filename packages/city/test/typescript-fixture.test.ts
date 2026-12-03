import { describe, expect, it } from "vitest";
import { isDirectoryModule } from "@codegraph/analyzer";
import { buildCity, type District } from "../src/city.js";
import { layoutCity } from "../src/layout.js";
import { graphOfTypescript, stripDirectories, typescriptGraph, typescriptModel } from "./fixture.js";

/**
 * The city over the compiler-API snapshot: districts are FILES (the module is
 * the file), buildings are every kind the TypeScript profile marks TType —
 * class, abstract class, interface, type alias, enum — and stubs stand as
 * unmeasured buildings, exactly as the Java and C# cities treat them. The
 * transform knows no language.
 */
describe("the city over the typescript fixture", () => {
  const city = buildCity(typescriptGraph());

  it("makes a district of every module, files and the corpus-declared ambient module alike", () => {
    const names = new Map(city.districts.map((d) => [d.id, d]));
    expect(names.has("ts:packages%2Forder%2Fsrc%2Forder.ts")).toBe(true);
    expect(names.has("ts:legacy-lib")).toBe(true);
    // A file district stands in the district of its directory (M27c).
    expect(names.get("ts:packages%2Forder%2Fsrc%2Forder.ts")?.parent).toBe("ts:packages%2Forder%2Fsrc#dir");
  });

  it("makes a building of every type kind, aliases and const enums included", () => {
    const kinds = new Map(city.buildings.map((b) => [b.id, b.kind]));
    expect(kinds.get("ts:packages%2Forder%2Fsrc%2Fmoney.ts/Money")).toBe("class");
    expect(kinds.get("ts:packages%2Forder%2Fsrc%2Fmoney.ts/Cents")).toBe("typeAlias");
    expect(kinds.get("ts:packages%2Forder%2Fsrc%2Fchannel.ts/Priority")).toBe("enum");
    expect(kinds.get("ts:packages%2Forder%2Fsrc%2Fabstract-order.ts/AbstractOrder")).toBe("abstractClass");
    expect(kinds.get("ts:packages%2Forder%2Fsrc%2Fpriceable.ts/Priceable")).toBe("interface");
    expect(kinds.get("ts:legacy%2Facme.ts/Acme.Order.Registry")).toBe("class");
    // Members, locals, parameters and arrows are not buildings.
    expect([...kinds.keys()].some((id) => id.includes("#") || /\.[a-z]/.test(id.split("/").at(-1) ?? ""))).toBe(false);
  });

  it("draws arrows for the folded dependencies and marks stubs", () => {
    expect(city.arrows.length).toBeGreaterThan(10);
    const stubs = city.buildings.filter((b) => b.isStub).map((b) => b.id);
    expect(stubs).toContain("ts:<lib>/Error");
    expect(stubs).toContain("ts:<unresolved>/LedgerClient");
  });
});

/**
 * M27c (PLAN §28.4): a directory module is a district that HOLDS districts. The
 * tree below is hand-derived: the files that hold a building are the 17 corpus
 * file districts the city had before directories existed (`order-table.tsx`
 * holds none: a React component is a function, not a type); each one's
 * directory chain is read off `fixtures/typescript/src`. Seven of the eight
 * directories have such a file below them; `packages/order/src/ui` has none and
 * is no district (no empty ground).
 */
describe("directories as nested districts (typescript fixture)", () => {
  const city = buildCity(typescriptGraph());
  const byId = new Map(city.districts.map((d) => [d.id, d] as const));
  const SRC = "ts:packages%2Forder%2Fsrc#dir";
  const DIRECTORIES = [
    "ts:legacy#dir",
    "ts:packages#dir",
    "ts:packages%2Forder#dir",
    SRC,
    "ts:packages%2Forder%2Fsrc%2Flegacy#dir",
    "ts:packages%2Fpricing#dir",
    "ts:packages%2Fpricing%2Fsrc#dir",
  ];

  const EXPECTED: Readonly<Record<string, { parent?: string; label?: string }>> = {
    // Directories.
    "ts:legacy#dir": {},
    "ts:packages#dir": {},
    "ts:packages%2Forder#dir": { parent: "ts:packages#dir", label: "order" },
    [SRC]: { parent: "ts:packages%2Forder#dir", label: "src" },
    "ts:packages%2Forder%2Fsrc%2Flegacy#dir": { parent: SRC, label: "legacy" },
    "ts:packages%2Fpricing#dir": { parent: "ts:packages#dir", label: "pricing" },
    "ts:packages%2Fpricing%2Fsrc#dir": { parent: "ts:packages%2Fpricing#dir", label: "src" },
    // Files under a directory.
    "ts:legacy%2Facme-report.ts": { parent: "ts:legacy#dir", label: "acme-report.ts" },
    "ts:legacy%2Facme.ts": { parent: "ts:legacy#dir", label: "acme.ts" },
    "ts:packages%2Forder%2Fsrc%2Fabstract-order.ts": { parent: SRC, label: "abstract-order.ts" },
    "ts:packages%2Forder%2Fsrc%2Faugment.ts": { parent: SRC, label: "augment.ts" },
    "ts:packages%2Forder%2Fsrc%2Fbasket.ts": { parent: SRC, label: "basket.ts" },
    "ts:packages%2Forder%2Fsrc%2Fchannel.ts": { parent: SRC, label: "channel.ts" },
    "ts:packages%2Forder%2Fsrc%2Fdecorators.ts": { parent: SRC, label: "decorators.ts" },
    "ts:packages%2Forder%2Fsrc%2Fdiscountable.ts": { parent: SRC, label: "discountable.ts" },
    "ts:packages%2Forder%2Fsrc%2Fledger-adapter.ts": { parent: SRC, label: "ledger-adapter.ts" },
    "ts:packages%2Forder%2Fsrc%2Flegacy%2Flist.ts": { parent: "ts:packages%2Forder%2Fsrc%2Flegacy#dir", label: "list.ts" },
    "ts:packages%2Forder%2Fsrc%2Fmoney.ts": { parent: SRC, label: "money.ts" },
    "ts:packages%2Forder%2Fsrc%2Forder.ts": { parent: SRC, label: "order.ts" },
    "ts:packages%2Forder%2Fsrc%2Fpriceable.ts": { parent: SRC, label: "priceable.ts" },
    "ts:packages%2Forder%2Fsrc%2Freporting.ts": { parent: SRC, label: "reporting.ts" },
    "ts:packages%2Forder%2Fsrc%2Froutes.ts": { parent: SRC, label: "routes.ts" },
    "ts:packages%2Forder%2Fsrc%2Frésumé.ts": { parent: SRC, label: "résumé.ts" },
    "ts:packages%2Fpricing%2Fsrc%2Findex.ts": { parent: "ts:packages%2Fpricing%2Fsrc#dir", label: "index.ts" },
    // Outside every directory: exactly as before.
    "ts:<lib>": {},
    "ts:<unresolved>": {},
    "ts:legacy-lib": {},
  };

  it("is the district tree read off the fixture's directory tree", () => {
    const actual = Object.fromEntries(
      city.districts.map((d) => [
        d.id,
        { ...(d.parent === undefined ? {} : { parent: d.parent }), ...(d.label === undefined ? {} : { label: d.label }) },
      ]),
    );
    expect(actual).toEqual(EXPECTED);
    expect(byId.has("ts:packages%2Forder%2Fsrc%2Fui#dir")).toBe(false);
  });

  it("a directory district stands on no building, demands no ground of its own and keeps its model fields", () => {
    const graph = typescriptGraph();
    const directories = city.districts.filter((d) => {
      const entity = graph.entity(d.id);
      return entity !== undefined && isDirectoryModule(entity);
    });
    expect(directories.map((d) => d.id).sort()).toEqual([...DIRECTORIES].sort());
    for (const district of directories) {
      expect(district.buildings, district.id).toEqual([]);
      expect(district.footprintDemand, district.id).toBe(0);
      expect(district.kind, district.id).toBe("directory");
      expect(district.isStub, district.id).toBe(false);
      expect(district.name, district.id).toBe((graph.entity(district.id) as { name?: string }).name);
    }
    // Core's own decoding of the rendered id, display only: the path stays escaped.
    expect(byId.get(SRC)?.identity).toEqual({ lang: "ts", module: "packages%2Forder%2Fsrc", symbol: "", disambiguator: "dir" });
  });

  it("no district arrow starts or ends on a directory", () => {
    const directoryIds = new Set(DIRECTORIES);
    expect(city.districtArrows.length).toBeGreaterThan(0);
    for (const arrow of city.districtArrows) {
      expect(directoryIds.has(arrow.from) || directoryIds.has(arrow.to), `${arrow.from} -> ${arrow.to}`).toBe(false);
    }
  });

  it("stripping the directories changes nothing but districts: buildings, arrows and file districts' own fields are equal", () => {
    const stripped = buildCity(graphOfTypescript(stripDirectories(typescriptModel())));
    expect(city.buildings).toEqual(stripped.buildings);
    expect(city.arrows).toEqual(stripped.arrows);
    expect(city.districtArrows).toEqual(stripped.districtArrows);
    expect(city.bindings).toEqual(stripped.bindings);
    expect(city.diagnostics).toEqual(stripped.diagnostics);

    const own = ({ parent: _parent, label: _label, ...rest }: District): Omit<District, "parent" | "label"> => rest;
    const strippedById = new Map(stripped.districts.map((d) => [d.id, d] as const));
    const withBuildings = city.districts.filter((d) => d.buildings.length > 0);
    expect(withBuildings.map((d) => d.id)).toEqual(stripped.districts.map((d) => d.id));
    for (const district of withBuildings) {
      const before = strippedById.get(district.id) as District;
      expect(own(district), district.id).toEqual(own(before));
      expect(before.parent, district.id).toBeUndefined();
      expect(before.label, district.id).toBeUndefined();
    }
  });

  it("lays out with every directory containing its districts", () => {
    const laid = layoutCity(city);
    const bounds = new Map(laid.districts.map((d) => [d.id, d.bounds] as const));
    for (const district of laid.districts) {
      if (district.parent === undefined) continue;
      const inner = bounds.get(district.id);
      const outer = bounds.get(district.parent);
      expect(inner && outer, district.id).toBeTruthy();
      if (inner === undefined || outer === undefined) continue;
      const pad = laid.layout.districtPadding;
      expect(inner.x, district.id).toBeGreaterThanOrEqual(outer.x + pad - 1e-6);
      expect(inner.y, district.id).toBeGreaterThanOrEqual(outer.y + pad - 1e-6);
      expect(inner.x + inner.width, district.id).toBeLessThanOrEqual(outer.x + outer.width - pad + 1e-6);
      expect(inner.y + inner.depth, district.id).toBeLessThanOrEqual(outer.y + outer.depth - pad + 1e-6);
    }
  });
});
