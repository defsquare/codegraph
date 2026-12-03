import { expect, it } from "vitest";
import { isDirectoryModule, type CodeGraph } from "@codegraph/analyzer";
import type { Model } from "@codegraph/core";
import { buildCity, type District } from "../src/city.js";
import { layoutCity } from "../src/layout.js";
import { stripDirectories } from "./fixture.js";

export type DistrictTree = Readonly<Record<string, { parent?: string; label?: string }>>;

/**
 * M27c's directory-district properties (PLAN §28.4), stated once for a fixture
 * whose extractor writes directories (Python and Elixir since M27e; TypeScript
 * states its own in typescript-fixture.test.ts). `expected` is the district tree
 * derived by hand, every district of the city but the stubs: directories and files.
 */
export function itNestsDistrictsByDirectory(
  model: () => Model,
  graphOf: (model: Model) => CodeGraph,
  expected: DistrictTree,
  directories: readonly string[],
): void {
  const graph = graphOf(model());
  const city = buildCity(graph);

  it("is the district tree read off the fixture's directory tree; a stub district stays flat", () => {
    for (const district of city.districts.filter((d) => d.isStub)) {
      expect(district.parent, district.id).toBeUndefined();
      expect(district.label, district.id).toBeUndefined();
    }
    const actual = Object.fromEntries(
      city.districts.filter((d) => !d.isStub).map((d) => [
        d.id,
        { ...(d.parent === undefined ? {} : { parent: d.parent }), ...(d.label === undefined ? {} : { label: d.label }) },
      ]),
    );
    expect(actual).toEqual(expected);
  });

  it("a directory district stands on no building, demands no ground of its own and keeps its model fields", () => {
    const found = city.districts.filter((d) => {
      const entity = graph.entity(d.id);
      return entity !== undefined && isDirectoryModule(entity);
    });
    expect(found.map((d) => d.id).sort()).toEqual([...directories].sort());
    for (const district of found) {
      expect(district.buildings, district.id).toEqual([]);
      expect(district.footprintDemand, district.id).toBe(0);
      expect(district.kind, district.id).toBe("directory");
      expect(district.isStub, district.id).toBe(false);
      expect(district.name, district.id).toBe((graph.entity(district.id) as { name?: string }).name);
    }
  });

  it("no district arrow starts or ends on a directory", () => {
    const directoryIds = new Set(directories);
    expect(city.districtArrows.length).toBeGreaterThan(0);
    for (const arrow of city.districtArrows) {
      expect(directoryIds.has(arrow.from) || directoryIds.has(arrow.to), `${arrow.from} -> ${arrow.to}`).toBe(false);
    }
  });

  it("stripping the directories changes nothing but districts: buildings, arrows and file districts' own fields are equal", () => {
    const stripped = buildCity(graphOf(stripDirectories(model())));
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
}
