import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildCity, type Building, type CityModel, type District } from "../src/city.js";
import {
  DIRECTORY_LAYOUT_ALGORITHM,
  DISTRICT_LAYOUT_ALGORITHM,
  DISTRICT_LAYOUT_ORDER,
  LAYOUT_ALGORITHM,
  layoutCity,
  type Bounds,
  type CityLayout,
  type PlacedBuilding,
  type PlacedDistrict,
} from "../src/layout.js";
import { javaGraph } from "./fixture.js";
import { flattened, syntheticDirectoryCity } from "./synthetic-directories.js";

/**
 * What these tests guard is the CONTRACT of placement, not one packer's
 * arithmetic: every building stands somewhere, nothing overlaps, streets and
 * avenues stay open, a district contains exactly its buildings, and the same
 * city lays out byte-identically twice. The packer behind those promises is
 * replaceable; these properties are not.
 */

const EPS = 1e-6;

/** Fabricate a minimal city: layout must read only districts, footprints and
 * district arrows. `deps` are module-level dependencies (from depends on to);
 * `parents` nests a district inside another. */
function cityOf(
  specs: readonly { id: string; district: string; width: number; depth: number; height?: number }[],
  deps: readonly (readonly [string, string])[] = [],
  parents: Readonly<Record<string, string>> = {},
): CityModel {
  const buildings: Building[] = [...specs]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((spec) => ({
      id: spec.id,
      name: spec.id,
      kind: "class",
      isStub: false,
      district: spec.district,
      height: spec.height ?? 10,
      footprint: { width: spec.width, depth: spec.depth },
      metrics: {},
      attributes: [],
      operations: [],
    }));
  const grouped = new Map<string, Building[]>();
  for (const building of buildings) {
    grouped.set(building.district, [...(grouped.get(building.district) ?? []), building]);
  }
  const districts: District[] = [...grouped.keys()].sort().map((id) => ({
    id,
    name: id,
    kind: "package",
    isStub: false,
    ...(parents[id] === undefined ? {} : { parent: parents[id] as string }),
    buildings: (grouped.get(id) ?? []).map((building) => building.id),
    footprintDemand: (grouped.get(id) ?? []).reduce(
      (total, building) => total + building.footprint.width * building.footprint.depth,
      0,
    ),
  }));
  return {
    kind: "codegraph.city/1",
    generatedBy: "@codegraph/city",
    view: { name: "all", filters: [] },
    corpus: { name: "toy", roots: [] },
    conventions: { arrowAttachment: "roof", heightAxis: "y", groundPlane: "xz", units: "city" },
    bindings: [],
    districts,
    buildings,
    arrows: [],
    districtArrows: deps.map(([from, to]) => ({
      from,
      to,
      count: 1,
      kinds: ["import"],
      provenances: ["declared"],
      inferred: false,
      crossDistrict: true,
      feedback: false,
    })),
    diagnostics: {
      unplacedBuildings: [],
      droppedArrows: 0,
      selfArrows: 0,
      droppedDistrictArrows: 0,
      selfDistrictArrows: 0,
      unmeasured: {},
      fold: { unfoldableEntities: 0, droppedEdges: 0, foldedEdges: 0 },
    },
  };
}

function footprintOf(building: PlacedBuilding): Bounds {
  return {
    x: building.position.x,
    y: building.position.y,
    width: building.footprint.width,
    depth: building.footprint.depth,
  };
}

/** Disjoint with at least `gap` of open ground along one axis. */
function separated(a: Bounds, b: Bounds, gap: number): boolean {
  return (
    a.x + a.width + gap <= b.x + EPS ||
    b.x + b.width + gap <= a.x + EPS ||
    a.y + a.depth + gap <= b.y + EPS ||
    b.y + b.depth + gap <= a.y + EPS
  );
}

function contains(outer: Bounds, inner: Bounds, inset: number): boolean {
  return (
    inner.x >= outer.x + inset - EPS &&
    inner.y >= outer.y + inset - EPS &&
    inner.x + inner.width <= outer.x + outer.width - inset + EPS &&
    inner.y + inner.depth <= outer.y + outer.depth - inset + EPS
  );
}

/** Every promise the layout makes, checked on one laid-out city. */
function assertWellFormed(laid: CityLayout): void {
  const districtById = new Map(laid.districts.map((district) => [district.id, district]));
  const { buildingGap, districtPadding, districtGap } = laid.layout;

  for (const building of laid.buildings) {
    const district = districtById.get(building.district);
    expect(district, `building ${building.id} has a district`).toBeDefined();
    if (district === undefined) continue;
    expect(
      contains(district.bounds, footprintOf(building), districtPadding),
      `${building.id} stands inside ${district.id}, clear of the border`,
    ).toBe(true);
  }

  for (const district of laid.districts) {
    const placed = laid.buildings.filter((building) => building.district === district.id);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i] as PlacedBuilding;
        const b = placed[j] as PlacedBuilding;
        expect(
          separated(footprintOf(a), footprintOf(b), buildingGap),
          `${a.id} and ${b.id} keep a street of ${buildingGap} open`,
        ).toBe(true);
      }
    }
  }

  // Nesting rewrote the old "every pair keeps an avenue" promise. The durable
  // properties: an ancestor CONTAINS its descendants, clear of its sidewalk;
  // two unrelated districts stay apart — by an avenue when both are roots, by
  // at least a street when either is nested inside some parent.
  const isAncestor = (a: PlacedDistrict, b: PlacedDistrict): boolean => {
    for (let parent = b.parent; parent !== undefined; ) {
      if (parent === a.id) return true;
      parent = districtById.get(parent)?.parent;
    }
    return false;
  };
  for (let i = 0; i < laid.districts.length; i += 1) {
    for (let j = i + 1; j < laid.districts.length; j += 1) {
      const a = laid.districts[i] as PlacedDistrict;
      const b = laid.districts[j] as PlacedDistrict;
      if (isAncestor(a, b) || isAncestor(b, a)) {
        const [outer, inner] = isAncestor(a, b) ? [a, b] : [b, a];
        expect(
          contains(outer.bounds, inner.bounds, districtPadding),
          `${inner.id} lies inside ${outer.id}, clear of the sidewalk`,
        ).toBe(true);
      } else {
        const gap = a.parent === undefined && b.parent === undefined ? districtGap : buildingGap;
        expect(
          separated(a.bounds, b.bounds, gap),
          `${a.id} and ${b.id} keep open ground of ${gap}`,
        ).toBe(true);
      }
    }
  }

  // A district's own buildings and its child districts share one packing, so
  // they too keep a street open.
  for (const district of laid.districts) {
    if (district.parent === undefined) continue;
    const parent = districtById.get(district.parent);
    if (parent === undefined) continue;
    for (const building of laid.buildings.filter((b) => b.district === parent.id)) {
      expect(
        separated(district.bounds, footprintOf(building), buildingGap),
        `${building.id} keeps a street from nested ${district.id}`,
      ).toBe(true);
    }
  }

  for (const district of laid.districts) {
    expect(
      contains(laid.bounds, district.bounds, 0),
      `${district.id} lies within the city bounds`,
    ).toBe(true);
  }
}

describe("layoutCity places everything", () => {
  const city = cityOf([
    { id: "java:a/Big", district: "java:a", width: 12, depth: 12 },
    { id: "java:a/Mid", district: "java:a", width: 6, depth: 6 },
    { id: "java:a/Tiny", district: "java:a", width: 2, depth: 2 },
    { id: "java:b/Other", district: "java:b", width: 8, depth: 8 },
  ]);

  it("gives every building a position and every district bounds", () => {
    const laid = layoutCity(city);
    expect(laid.buildings).toHaveLength(city.buildings.length);
    expect(laid.districts).toHaveLength(city.districts.length);
    for (const building of laid.buildings) {
      expect(building.position.x).toBeTypeOf("number");
      expect(building.position.y).toBeTypeOf("number");
    }
    for (const district of laid.districts) {
      expect(district.bounds.width).toBeGreaterThan(0);
      expect(district.bounds.depth).toBeGreaterThan(0);
    }
    assertWellFormed(laid);
  });

  it("changes nothing the city model already said", () => {
    const laid = layoutCity(city);
    // Same order, same ids, and every pre-existing key byte-identical.
    laid.buildings.forEach((building, index) => {
      const { position: _position, ...rest } = building;
      expect(rest).toStrictEqual(city.buildings[index]);
    });
    laid.districts.forEach((district, index) => {
      const { bounds: _bounds, ...rest } = district;
      expect(rest).toStrictEqual(city.districts[index]);
    });
    expect(laid.arrows).toBe(city.arrows);
    expect(laid.kind).toBe(city.kind);
  });

  it("declares its algorithm and parameters in the artefact", () => {
    const laid = layoutCity(city);
    expect(laid.layout.algorithm).toBe(LAYOUT_ALGORITHM);
    expect(laid.layout.order).toBe("area-desc,id-asc");
    expect(laid.layout.districtAlgorithm).toBe(DISTRICT_LAYOUT_ALGORITHM);
    expect(laid.layout.districtOrder).toBe(DISTRICT_LAYOUT_ORDER);
    expect(laid.layout.buildingGap).toBeGreaterThan(0);
    expect(laid.layout.districtPadding).toBeGreaterThan(0);
    expect(laid.layout.districtGap).toBeGreaterThan(0);
  });

  it("honours caller-supplied streets, sidewalks and avenues", () => {
    const laid = layoutCity(city, { buildingGap: 5, districtPadding: 4, districtGap: 11 });
    expect(laid.layout).toMatchObject({ buildingGap: 5, districtPadding: 4, districtGap: 11 });
    assertWellFormed(laid);
  });

  it("rejects a negative gap instead of folding buildings into each other", () => {
    expect(() => layoutCity(city, { buildingGap: -1 })).toThrow(/buildingGap/);
  });
});

describe("degenerate cities", () => {
  it("an empty city lays out to an empty ground plane", () => {
    const laid = layoutCity(cityOf([]));
    expect(laid.districts).toHaveLength(0);
    expect(laid.buildings).toHaveLength(0);
    expect(laid.bounds).toStrictEqual({ x: 0, y: 0, width: 0, depth: 0 });
    expect(laid.layout.algorithm).toBe(LAYOUT_ALGORITHM);
  });

  it("a lone building stands at the sidewalk corner of its district", () => {
    const laid = layoutCity(cityOf([{ id: "java:a/Only", district: "java:a", width: 4, depth: 4 }]));
    const district = laid.districts[0] as (typeof laid.districts)[number];
    const building = laid.buildings[0] as PlacedBuilding;
    const padding = laid.layout.districtPadding;
    expect(building.position).toStrictEqual({
      x: district.bounds.x + padding,
      y: district.bounds.y + padding,
    });
    expect(district.bounds.width).toBeCloseTo(4 + 2 * padding, 6);
    expect(district.bounds.depth).toBeCloseTo(4 + 2 * padding, 6);
  });
});

describe("readability over density", () => {
  it("a district of equal buildings settles into a square-ish block, not a strip", () => {
    const specs = Array.from({ length: 30 }, (_, index) => ({
      id: `java:a/T${String(index).padStart(2, "0")}`,
      district: "java:a",
      width: 5,
      depth: 5,
    }));
    const laid = layoutCity(cityOf(specs));
    const district = laid.districts[0] as (typeof laid.districts)[number];
    const aspect = district.bounds.width / district.bounds.depth;
    expect(aspect).toBeGreaterThan(1 / 3);
    expect(aspect).toBeLessThan(3);
  });

  it("many districts settle into a square-ish city", () => {
    const specs = Array.from({ length: 24 }, (_, index) => ({
      id: `java:p${String(index).padStart(2, "0")}/T`,
      district: `java:p${String(index).padStart(2, "0")}`,
      width: 6,
      depth: 6,
    }));
    const laid = layoutCity(cityOf(specs));
    const aspect = laid.bounds.width / laid.bounds.depth;
    expect(aspect).toBeGreaterThan(1 / 3);
    expect(aspect).toBeLessThan(3);
  });
});

describe("dependency-ordered districts", () => {
  const spec = (district: string, side = 8) => ({
    id: `${district}/T`,
    district,
    width: side,
    depth: side,
  });
  const districtOf = (laid: CityLayout, id: string): PlacedDistrict =>
    laid.districts.find((district) => district.id === id) as PlacedDistrict;
  /** `a` lies strictly above `b` on the landscape (smaller layout y = the far
   * side the camera reads as the top). */
  const above = (a: PlacedDistrict, b: PlacedDistrict): boolean =>
    a.bounds.y + a.bounds.depth <= b.bounds.y + EPS;

  it("a district stands above the district it depends on", () => {
    const laid = layoutCity(
      cityOf([spec("java:a"), spec("java:b")], [["java:a", "java:b"]]),
    );
    expect(above(districtOf(laid, "java:a"), districtOf(laid, "java:b"))).toBe(true);
    assertWellFormed(laid);
  });

  it("a dependency chain stacks top to bottom", () => {
    const laid = layoutCity(
      cityOf(
        [spec("java:a"), spec("java:b"), spec("java:c")],
        [
          ["java:a", "java:b"],
          ["java:b", "java:c"],
        ],
      ),
    );
    expect(above(districtOf(laid, "java:a"), districtOf(laid, "java:b"))).toBe(true);
    expect(above(districtOf(laid, "java:b"), districtOf(laid, "java:c"))).toBe(true);
    assertWellFormed(laid);
  });

  it("a two-district cycle shares one row, side by side", () => {
    const laid = layoutCity(
      cityOf(
        [spec("java:a"), spec("java:b")],
        [
          ["java:a", "java:b"],
          ["java:b", "java:a"],
        ],
      ),
    );
    const a = districtOf(laid, "java:a");
    const b = districtOf(laid, "java:b");
    expect(a.bounds.y).toBeCloseTo(b.bounds.y, 6);
    // Side by side: disjoint on x, an avenue apart.
    const [left, right] = a.bounds.x < b.bounds.x ? [a, b] : [b, a];
    expect(left.bounds.x + left.bounds.width + laid.layout.districtGap).toBeLessThanOrEqual(
      right.bounds.x + EPS,
    );
    assertWellFormed(laid);
  });

  it("a cycle stands, as one row, above its shared dependency", () => {
    const laid = layoutCity(
      cityOf(
        [spec("java:a"), spec("java:b"), spec("java:c")],
        [
          ["java:a", "java:b"],
          ["java:b", "java:a"],
          ["java:a", "java:c"],
          ["java:b", "java:c"],
        ],
      ),
    );
    const a = districtOf(laid, "java:a");
    const b = districtOf(laid, "java:b");
    const c = districtOf(laid, "java:c");
    expect(a.bounds.y).toBeCloseTo(b.bounds.y, 6);
    expect(above(a, c)).toBe(true);
    expect(above(b, c)).toBe(true);
    assertWellFormed(laid);
  });

  it("orders nested child districts by dependency inside their parent", () => {
    const laid = layoutCity(
      cityOf(
        [spec("java:p", 4), spec("java:p.x", 4), spec("java:p.y", 4)],
        [["java:p.x", "java:p.y"]],
        { "java:p.x": "java:p", "java:p.y": "java:p" },
      ),
    );
    expect(above(districtOf(laid, "java:p.x"), districtOf(laid, "java:p.y"))).toBe(true);
    assertWellFormed(laid);
  });

  it("a dependency tangle wider than any row wraps instead of becoming a ribbon", () => {
    // 24 districts all in one giant cycle: side-by-side is impossible, so the
    // near-square promise wins over the same-row promise.
    const ids = Array.from({ length: 24 }, (_, i) => `java:c${String(i).padStart(2, "0")}`);
    const laid = layoutCity(
      cityOf(
        ids.map((id) => spec(id, 6)),
        ids.map((id, i) => [id, ids[(i + 1) % ids.length] as string] as const),
      ),
    );
    const aspect = laid.bounds.width / laid.bounds.depth;
    expect(aspect).toBeGreaterThan(1 / 3);
    expect(aspect).toBeLessThan(3);
    assertWellFormed(laid);
  });

  it("a dependency on a nested district orders the ROOTS: lifting, never name-splitting", () => {
    // java:a depends on java:p.y (nested in java:p): a must stand above p.
    const laid = layoutCity(
      cityOf(
        [spec("java:a", 4), spec("java:p", 4), spec("java:p.y", 4)],
        [["java:a", "java:p.y"]],
        { "java:p.y": "java:p" },
      ),
    );
    expect(above(districtOf(laid, "java:a"), districtOf(laid, "java:p"))).toBe(true);
    assertWellFormed(laid);
  });
});

describe("determinism", () => {
  it("the same city lays out byte-identically twice", () => {
    const specs = Array.from({ length: 17 }, (_, index) => ({
      id: `java:a/T${index}`,
      district: `java:${index % 3}`,
      width: 2 + (index % 7),
      depth: 2 + ((index * 3) % 5),
    }));
    const first = layoutCity(cityOf(specs));
    const second = layoutCity(cityOf(specs));
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe("the real fixture", () => {
  it("lays out the Spoon-extracted city with every invariant intact", () => {
    const laid = layoutCity(buildCity(javaGraph()));
    expect(laid.buildings.length).toBeGreaterThan(0);
    assertWellFormed(laid);
    for (const building of laid.buildings) {
      expect(building.position.x).toBeGreaterThanOrEqual(0);
      expect(building.position.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("nests the extractor's package containment as districts within districts", () => {
    const laid = layoutCity(buildCity(javaGraph()));
    const byId = new Map(laid.districts.map((district) => [district.id, district]));
    const adapter = byId.get("java:com.acme.order.adapter");
    const order = byId.get("java:com.acme.order");
    expect(adapter?.parent).toBe("java:com.acme.order");
    expect(byId.get("java:com.acme.order.legacy")?.parent).toBe("java:com.acme.order");
    // The child plot lies physically inside the parent's bounds.
    expect(adapter && order).toBeTruthy();
    if (adapter && order) {
      expect(adapter.bounds.x).toBeGreaterThanOrEqual(order.bounds.x);
      expect(adapter.bounds.y).toBeGreaterThanOrEqual(order.bounds.y);
      expect(adapter.bounds.x + adapter.bounds.width).toBeLessThanOrEqual(
        order.bounds.x + order.bounds.width + 1e-9,
      );
      expect(adapter.bounds.y + adapter.bounds.depth).toBeLessThanOrEqual(
        order.bounds.y + order.bounds.depth + 1e-9,
      );
    }
  });

  it("a cyclic or dangling parent demotes the district to a root, never crashes", () => {
    const city = buildCity(javaGraph());
    const twisted = {
      ...city,
      districts: city.districts.map((district) =>
        district.id === "java:com.acme.order"
          ? { ...district, parent: "java:com.acme.order.adapter" } // cycle with its own child
          : district.id === "java:com.megacorp.ledger"
            ? { ...district, parent: "java:not.a.district" } // dangling
            : district,
      ),
    };
    const laid = layoutCity(twisted);
    for (const district of laid.districts) {
      expect(district.bounds.width).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("properties", () => {
  const buildingArb = fc.record({
    district: fc.integer({ min: 0, max: 4 }),
    width: fc.double({ min: 0.5, max: 40, noNaN: true }),
    depth: fc.double({ min: 0.5, max: 40, noNaN: true }),
  });

  it("any city lays out with no overlap, full containment and open streets", () => {
    fc.assert(
      fc.property(fc.array(buildingArb, { minLength: 0, maxLength: 50 }), (specs) => {
        const city = cityOf(
          specs.map((spec, index) => ({
            id: `java:d${spec.district}/T${String(index).padStart(3, "0")}`,
            district: `java:d${spec.district}`,
            width: Math.round(spec.width * 1000) / 1000,
            depth: Math.round(spec.depth * 1000) / 1000,
          })),
        );
        assertWellFormed(layoutCity(city));
      }),
      { numRuns: 60 },
    );
  });

  it("any dependency set yields a layout where acyclic dependents stand above", () => {
    const depArb = fc.tuple(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }));
    fc.assert(
      fc.property(
        fc.array(buildingArb, { minLength: 1, maxLength: 30 }),
        fc.array(depArb, { minLength: 0, maxLength: 12 }),
        (specs, deps) => {
          const districtId = (index: number): string => `java:d${index}`;
          const city = cityOf(
            specs.map((spec, index) => ({
              id: `java:d${spec.district}/T${String(index).padStart(3, "0")}`,
              district: districtId(spec.district),
              width: Math.round(spec.width * 1000) / 1000,
              depth: Math.round(spec.depth * 1000) / 1000,
            })),
            deps
              .map(([from, to]) => [districtId(from), districtId(to)] as const)
              .filter(([from, to]) => from !== to),
          );
          const laid = layoutCity(city);
          assertWellFormed(laid);

          const present = new Set(laid.districts.map((district) => district.id));
          const edges = new Map<string, Set<string>>();
          for (const arrow of city.districtArrows) {
            if (!present.has(arrow.from) || !present.has(arrow.to)) continue;
            edges.set(arrow.from, new Set([...(edges.get(arrow.from) ?? []), arrow.to]));
          }
          const reaches = (from: string, to: string): boolean => {
            const seen = new Set<string>([from]);
            const queue = [from];
            for (let head = 0; head < queue.length; head += 1) {
              const at = queue[head] as string;
              if (at === to) return true;
              for (const next of edges.get(at) ?? []) {
                if (!seen.has(next)) {
                  seen.add(next);
                  queue.push(next);
                }
              }
            }
            return false;
          };
          const byId = new Map(laid.districts.map((district) => [district.id, district]));
          for (const arrow of city.districtArrows) {
            const from = byId.get(arrow.from);
            const to = byId.get(arrow.to);
            if (from === undefined || to === undefined) continue;
            // A depends on B and B never (even transitively) depends back:
            // A stands strictly above B. Cycles instead share a row band.
            if (!reaches(arrow.to, arrow.from)) {
              expect(
                from.bounds.y + from.bounds.depth,
                `${arrow.from} above ${arrow.to}`,
              ).toBeLessThanOrEqual(to.bounds.y + EPS);
            }
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // M27c: a directory is a district with children and NO building of its own.
  // Districts form a random forest (parent index below own index); buildings
  // land on some of them; a district with nothing below it is pruned, as
  // `buildCity` never emits one, so every building-less district has children.
  it("a forest with building-less parents lays out with no overlap and full containment", () => {
    const forestArb = fc.record({
      parents: fc.array(fc.option(fc.nat(), { nil: undefined }), { minLength: 1, maxLength: 10 }),
      buildings: fc.array(buildingArb, { minLength: 1, maxLength: 30 }),
    });
    fc.assert(
      fc.property(forestArb, ({ parents, buildings }) => {
        const n = parents.length;
        const parentOf = parents.map((p, index) => (p === undefined || index === 0 ? undefined : p % index));
        const base = cityOf(
          buildings.map((spec, index) => {
            const district = spec.district % n;
            return {
              id: `java:d${district}/T${String(index).padStart(3, "0")}`,
              district: `java:d${district}`,
              width: Math.round(spec.width * 1000) / 1000,
              depth: Math.round(spec.depth * 1000) / 1000,
            };
          }),
        );
        const kept = new Set<number>();
        for (const district of base.districts) {
          for (let cursor: number | undefined = Number(district.id.slice("java:d".length)); cursor !== undefined; cursor = parentOf[cursor]) {
            kept.add(cursor);
          }
        }
        const own = new Map(base.districts.map((d) => [d.id, d] as const));
        const districts: District[] = [...kept]
          .map((index) => `java:d${index}`)
          .sort()
          .map((id) => {
            const parent = parentOf[Number(id.slice("java:d".length))];
            return {
              ...(own.get(id) ?? { id, name: id, kind: "directory", isStub: false, buildings: [], footprintDemand: 0 }),
              ...(parent === undefined ? {} : { parent: `java:d${parent}` }),
            };
          });
        assertWellFormed(layoutCity({ ...base, districts }));
      }),
      { numRuns: 80 },
    );
  });

  it("a chain of building-less parents costs one sidewalk per level, no more", () => {
    // d0 > d1 > d2 > d3 > d4 (holds one 4x4 building): five levels deep.
    const base = cityOf([{ id: "java:d4/T", district: "java:d4", width: 4, depth: 4 }]);
    const chain: District[] = ["java:d0", "java:d1", "java:d2", "java:d3"].map((id, index) => ({
      id,
      name: id,
      kind: "directory",
      isStub: false,
      buildings: [],
      footprintDemand: 0,
      ...(index === 0 ? {} : { parent: `java:d${index - 1}` }),
    }));
    const leaf = { ...(base.districts[0] as District), parent: "java:d3" };
    const laid = layoutCity({ ...base, districts: [...chain, leaf] });
    assertWellFormed(laid);
    const pad = laid.layout.districtPadding;
    expect(laid.bounds.width).toBeCloseTo(4 + 2 * pad * 5, 6);
    expect(laid.districts.map((d) => d.bounds.width)).toEqual([34, 28, 22, 16, 10]);
  });
});

/**
 * M27c: directories nest districts several levels deep, and a packing that
 * loses ground at each level loses it again in every level above. Shelves did:
 * on this city the ground was 2.4 times the flat city's for the same buildings.
 */
describe("directory ground hugs what it holds", () => {
  const city = syntheticDirectoryCity();
  const laid = layoutCity(city);
  const flat = layoutCity(flattened(city));
  const area = (b: Bounds): number => b.width * b.depth;

  it("the synthetic city has the shape it claims: 4 top directories, 15 flat districts, nesting 4 deep", () => {
    const tops = laid.districts.filter((d) => d.parent === undefined && d.buildings.length === 0);
    expect(tops).toHaveLength(4);
    expect(laid.districts.filter((d) => d.parent === undefined && d.buildings.length > 0)).toHaveLength(15);
    const byId = new Map(laid.districts.map((d) => [d.id, d] as const));
    const depth = (d: PlacedDistrict): number => (d.parent === undefined ? 0 : 1 + depth(byId.get(d.parent) as PlacedDistrict));
    expect(Math.max(...laid.districts.map(depth))).toBe(4);
  });

  it("is well formed: no overlap, every district inside its directory, streets open", () => {
    assertWellFormed(laid);
  });

  // The ground nesting must cost is the flat city's plus each directory's
  // sidewalk ring (districtPadding on every side). The 1.25 lets several levels
  // of packing lose a quarter more than the flat city's single one; shelves
  // lost 1.90 times that.
  it("costs at most 1.25 times the flat city's ground plus the directories' sidewalks", () => {
    const pad = laid.layout.districtPadding;
    const sidewalks = laid.districts
      .filter((d) => d.buildings.length === 0)
      .reduce((total, d) => total + area(d.bounds) - (d.bounds.width - 2 * pad) * (d.bounds.depth - 2 * pad), 0);
    expect(area(laid.bounds)).toBeLessThanOrEqual(1.25 * (area(flat.bounds) + sidewalks));
  });

  it("keeps the city within a 1:2 aspect, as a camera frames it", () => {
    const aspect = laid.bounds.width / laid.bounds.depth;
    expect(aspect).toBeGreaterThanOrEqual(0.5);
    expect(aspect).toBeLessThanOrEqual(2);
  });

  it("is deterministic, and declares its packer only where a directory exists", () => {
    expect(JSON.stringify(layoutCity(syntheticDirectoryCity()))).toBe(JSON.stringify(laid));
    expect(laid.layout.directoryAlgorithm).toBe(DIRECTORY_LAYOUT_ALGORITHM);
    expect(flat.layout.directoryAlgorithm).toBeUndefined();
    expect("directoryAlgorithm" in layoutCity(buildCity(javaGraph())).layout).toBe(false);
  });
});
