import type { CityLayout } from "@codegraph/city";

/**
 * A hand-laid three-building city, structurally identical to what
 * `codegraph city --layout` writes. Values are chosen so tests can assert
 * exact centers/roofs: district A at (0,0), district B at (20,0).
 */
export function makeCity(overrides: Partial<CityLayout> = {}): CityLayout {
  const city = {
    kind: "codegraph.city/1",
    generatedBy: "@codegraph/city",
    view: {
      name: "full",
      internalOnly: false,
      declaredOnly: false,
      description: "every entity and every edge",
    },
    corpus: { name: "acme", roots: ["fixtures/acme/src"] },
    conventions: {
      arrowAttachment: "roof",
      heightAxis: "y",
      groundPlane: "xz",
      units: "city",
    },
    bindings: [
      {
        channel: "height",
        metric: "loc",
        unit: "lines",
        describe: "lines of code spanned by the entity's anchor",
        scale: "linear",
        range: { min: 1, max: 40 },
        domain: { min: 4, max: 120 },
        unmeasured: 1,
      },
      {
        channel: "footprint",
        metric: "members",
        unit: "entities",
        describe: "entities folded into the building",
        scale: "sqrt",
        range: { min: 2, max: 14 },
        domain: { min: 1, max: 9 },
        unmeasured: 0,
      },
    ],
    districts: [
      {
        id: "java:com.acme.order",
        name: "com.acme.order",
        kind: "module",
        isStub: false,
        identity: { lang: "java", module: "com.acme.order", symbol: "" },
        buildings: ["java:com.acme.order/OrderService", "java:com.acme.order/Order"],
        footprintDemand: 52,
        bounds: { x: 0, y: 0, width: 18, depth: 14 },
      },
      {
        id: "java:com.acme.order.deep",
        name: "com.acme.order.deep",
        kind: "module",
        isStub: false,
        identity: { lang: "java", module: "com.acme.order.deep", symbol: "" },
        parent: "java:com.acme.order",
        buildings: ["java:com.acme.order.deep/Util"],
        footprintDemand: 4,
        bounds: { x: 1, y: 8, width: 6, depth: 5 },
      },
      {
        id: "java:com.acme.web",
        name: "com.acme.web",
        kind: "module",
        isStub: false,
        identity: { lang: "java", module: "com.acme.web", symbol: "" },
        buildings: ["java:com.acme.web/OrderController"],
        footprintDemand: 16,
        bounds: { x: 20, y: 0, width: 10, depth: 10 },
      },
    ],
    buildings: [
      {
        id: "java:com.acme.order.deep/Util",
        name: "Util",
        kind: "class",
        isStub: false,
        district: "java:com.acme.order.deep",
        identity: { lang: "java", module: "com.acme.order.deep", symbol: "Util" },
        height: 5,
        footprint: { width: 2, depth: 2 },
        position: { x: 2, y: 9 },
        metrics: { loc: 12, members: 2 },
        attributes: [],
        operations: [{ signature: "format(Order)" }],
      },
      {
        id: "java:com.acme.order/Order",
        name: "Order",
        kind: "class",
        isStub: false,
        district: "java:com.acme.order",
        identity: { lang: "java", module: "com.acme.order", symbol: "Order" },
        height: 10,
        footprint: { width: 4, depth: 4 },
        position: { x: 10, y: 3 },
        metrics: { loc: 30, members: 4 },
        attributes: [{ name: "reference", type: "String" }, { name: "total" }],
        operations: [{ signature: "price()" }],
      },
      {
        id: "java:com.acme.order/OrderService",
        name: "OrderService",
        kind: "class",
        isStub: false,
        district: "java:com.acme.order",
        identity: { lang: "java", module: "com.acme.order", symbol: "OrderService" },
        height: 40,
        footprint: { width: 6, depth: 6 },
        position: { x: 3, y: 3 },
        metrics: { loc: 120, members: 9 },
        attributes: [{ name: "orders", type: "OrderRepository" }],
        operations: [{ signature: "bill(Order)" }, { signature: "place(Order)" }],
      },
      {
        id: "java:com.acme.web/OrderController",
        name: "OrderController",
        kind: "class",
        isStub: true,
        district: "java:com.acme.web",
        identity: { lang: "java", module: "com.acme.web", symbol: "OrderController" },
        height: 1,
        footprint: { width: 4, depth: 4 },
        position: { x: 23, y: 3 },
        metrics: { loc: null, members: 1 },
        attributes: [],
        operations: [],
      },
    ],
    arrows: [
      {
        from: "java:com.acme.order/OrderService",
        to: "java:com.acme.order/Order",
        count: 6,
        kinds: ["accesses", "invokes"],
        provenances: ["declared"],
        inferred: false,
        crossDistrict: false,
      },
      {
        from: "java:com.acme.web/OrderController",
        to: "java:com.acme.order/OrderService",
        count: 2,
        kinds: ["invokes"],
        provenances: ["declared", "derived"],
        inferred: true,
        crossDistrict: true,
      },
    ],
    districtArrows: [
      {
        from: "java:com.acme.order",
        to: "java:com.acme.order.deep",
        count: 3,
        kinds: ["invokes"],
        provenances: ["declared"],
        inferred: false,
        crossDistrict: true,
      },
      {
        from: "java:com.acme.web",
        to: "java:com.acme.order",
        count: 2,
        kinds: ["invokes"],
        provenances: ["declared", "derived"],
        inferred: true,
        crossDistrict: true,
      },
    ],
    diagnostics: {
      unplacedBuildings: [],
      droppedArrows: 0,
      selfArrows: 0,
      droppedDistrictArrows: 0,
      selfDistrictArrows: 1,
      unmeasured: { loc: 1 },
      fold: { unfoldableEntities: 0, droppedEdges: 0, foldedEdges: 8 },
    },
    layout: {
      algorithm: "shelf-rows",
      order: "area-desc,id-asc",
      districtAlgorithm: "dependency-rows",
      districtOrder: "layer-desc,scc,id-asc",
      buildingGap: 2,
      districtPadding: 3,
      districtGap: 6,
    },
    bounds: { x: 0, y: 0, width: 30, depth: 14 },
    ...overrides,
  };
  return city as unknown as CityLayout;
}

/**
 * The same city as an artifact from BEFORE corpus/identity/members existed —
 * every new key stripped. The renderer must keep accepting these files.
 */
export function makeOldCity(): CityLayout {
  const city = makeCity() as unknown as Record<string, unknown>;
  const { corpus: _corpus, ...rest } = city;
  return {
    ...rest,
    districts: (rest["districts"] as Record<string, unknown>[]).map(
      ({ identity: _i, ...district }) => district,
    ),
    buildings: (rest["buildings"] as Record<string, unknown>[]).map(
      ({ identity: _i, attributes: _a, operations: _o, ...building }) => building,
    ),
  } as unknown as CityLayout;
}

/**
 * M27c: a city whose model has DIRECTORIES, laid out as `codegraph city
 * --layout` lays one out — `src` (a directory: districts, no building) holds
 * the file `src/a.ts` and the directory `src/sub`, which holds `src/sub/b.ts`;
 * `root.ts` stands outside every directory. `label` is the path relative to
 * the directory above, absent where it would equal `name`.
 */
export function makeDirectoryCity(): CityLayout {
  const base = makeCity() as unknown as Record<string, unknown>;
  const district = (
    id: string,
    name: string,
    kind: string,
    bounds: { x: number; y: number; width: number; depth: number },
    extra: Record<string, unknown> = {},
  ) => ({ id, name, kind, isStub: false, buildings: [], footprintDemand: 0, bounds, ...extra });
  const building = (id: string, districtId: string, x: number, y: number) => ({
    id,
    name: id,
    kind: "class",
    isStub: false,
    district: districtId,
    height: 4,
    footprint: { width: 2, depth: 2 },
    position: { x, y },
    metrics: { loc: 10, members: 1 },
    attributes: [],
    operations: [],
  });
  return {
    ...base,
    districts: [
      district("dir:src", "src", "directory", { x: 0, y: 0, width: 28, depth: 18 }),
      district("dir:src/sub", "src/sub", "directory", { x: 13, y: 3, width: 12, depth: 12 }, { parent: "dir:src", label: "sub" }),
      district("file:root.ts", "root.ts", "module", { x: 34, y: 0, width: 8, depth: 8 }, {
        buildings: ["file:root.ts/R"],
        footprintDemand: 4,
      }),
      district("file:src/a.ts", "src/a.ts", "module", { x: 3, y: 3, width: 8, depth: 8 }, {
        parent: "dir:src",
        label: "a.ts",
        buildings: ["file:src/a.ts/A"],
        footprintDemand: 4,
      }),
      district("file:src/sub/b.ts", "src/sub/b.ts", "module", { x: 16, y: 6, width: 6, depth: 6 }, {
        parent: "dir:src/sub",
        label: "b.ts",
        buildings: ["file:src/sub/b.ts/B"],
        footprintDemand: 4,
      }),
    ],
    buildings: [
      building("file:root.ts/R", "file:root.ts", 37, 3),
      building("file:src/a.ts/A", "file:src/a.ts", 6, 6),
      building("file:src/sub/b.ts/B", "file:src/sub/b.ts", 18, 8),
    ],
    arrows: [],
    districtArrows: [
      {
        from: "file:src/a.ts",
        to: "file:src/sub/b.ts",
        count: 1,
        kinds: ["imports"],
        provenances: ["declared"],
        inferred: false,
        crossDistrict: true,
      },
    ],
    bounds: { x: 0, y: 0, width: 42, depth: 18 },
  } as unknown as CityLayout;
}
