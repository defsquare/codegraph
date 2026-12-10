import { renderId, type Entity } from "@codegraph/core";
import { internalOnly } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { springProfile } from "@codegraph/analyzer";
import { buildCity, CITY_ARTEFACT_KIND } from "../src/city.js";
import {
  directory,
  edge,
  field,
  file,
  graphOf,
  graphOfModels,
  javaGraph,
  method,
  param,
  pkg,
  stubType,
  type,
} from "./fixture.js";

/**
 * The city is a SECOND MODEL, so what these tests guard is the mapping, not a
 * picture: which model concept became which city concept, that every dimension
 * names the metric behind it, and that "unmeasured" never arrives disguised as
 * "smallest". Placement is deliberately absent and stays that way until the
 * layout pass lands.
 */

/** Two packages, three types of different sizes, one dependency between them. */
function toyGraph() {
  return graphOf(
    [
      pkg("java:a"),
      pkg("java:b"),
      type("java:a/Small", "java:a", 10),
      type("java:a/Big", "java:a", 110, { cyclomatic: 3 }),
      type("java:b/Other", "java:b", 60),
      method("java:a/Big.run()", "java:a/Big", { cyclomatic: 7 }),
      method("java:a/Big.stop()", "java:a/Big", { cyclomatic: 5 }),
      field("java:a/Big.state", "java:a/Big"),
    ],
    [
      edge("invocation", "java:a/Big.run()", "java:b/Other"),
      edge("reference", "java:a/Small", "java:a/Big", "derived"),
    ],
  );
}

describe("buildCity: the mapping", () => {
  it("turns modules into districts and types into buildings", () => {
    const city = buildCity(toyGraph());
    expect(city.kind).toBe(CITY_ARTEFACT_KIND);
    expect(city.districts.map((district) => district.id)).toEqual(["java:a", "java:b"]);
    expect(city.buildings.map((building) => building.id)).toEqual([
      "java:a/Big",
      "java:a/Small",
      "java:b/Other",
    ]);
    // A building stands in exactly one district, and the district lists it back.
    for (const building of city.buildings) {
      const district = city.districts.find((candidate) => candidate.id === building.district);
      expect(district?.buildings).toContain(building.id);
    }
  });

  it("draws a roof-to-roof arrow per type dependency, weighted and provenance-aware", () => {
    const city = buildCity(toyGraph());
    expect(city.conventions.arrowAttachment).toBe("roof");
    const arrows = city.arrows.map((arrow) => [arrow.from, arrow.to, arrow.inferred]);
    expect(arrows).toEqual([
      ["java:a/Big", "java:b/Other", false],
      ["java:a/Small", "java:a/Big", true],
    ]);
    expect(city.arrows[0]?.count).toBe(1);
    expect(city.arrows[0]?.crossDistrict).toBe(true);
    expect(city.arrows[1]?.crossDistrict).toBe(false);
  });

  it("does not place anything: layout is a later pass", () => {
    const city = buildCity(toyGraph());
    for (const building of city.buildings) {
      expect(building).not.toHaveProperty("position");
    }
    for (const district of city.districts) {
      expect(district).not.toHaveProperty("bounds");
      // What the layout pass gets instead: the area its buildings need.
      const own = city.buildings.filter((building) => building.district === district.id);
      const demand = own.reduce(
        (total, building) => total + building.footprint.width * building.footprint.depth,
        0,
      );
      expect(district.footprintDemand).toBeCloseTo(demand, 3);
    }
  });

  it("excludes a type whose module the model does not give, and says so", () => {
    // A type with no parent has no module to stand in; inventing one would put
    // a building on ground the model never described.
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/Placed", "java:a", 10),
      {
        id: "java:Floating",
        kind: "class",
        traits: ["TNamed", "TType"],
        name: "Floating",
        isStub: false,
      },
    ] as never);
    const city = buildCity(graph);
    expect(city.buildings.map((building) => building.id)).toEqual(["java:a/Placed"]);
    expect(city.diagnostics.unplacedBuildings).toEqual(["java:Floating"]);
  });

  it("nests a district under the nearest ANCESTOR district the model declares", () => {
    const graph = graphOf(
      [
        pkg("java:a"),
        pkg("java:a.sub", false, "java:a"),
        // An intermediate module the view keeps but nobody builds in — it is
        // no district, so its child must chain PAST it to java:a.
        pkg("java:a.empty", false, "java:a"),
        pkg("java:a.empty.deep", false, "java:a.empty"),
        type("java:a/Top", "java:a", 10),
        type("java:a.sub/Nested", "java:a.sub", 10),
        type("java:a.empty.deep/Deep", "java:a.empty.deep", 10),
      ],
      [],
    );
    const city = buildCity(graph);
    const parents = new Map(city.districts.map((d) => [d.id, d.parent] as const));
    expect(parents.get("java:a")).toBeUndefined();
    expect(parents.get("java:a.sub")).toBe("java:a");
    expect(parents.get("java:a.empty.deep")).toBe("java:a");
    // The empty intermediate module produced no district at all.
    expect(city.districts.map((d) => d.id)).not.toContain("java:a.empty");
  });

  it("makes a directory a district only when a district lies below it, holding no building itself", () => {
    // M27c: `src/` holds `src/a.ts` (a building) and `src/empty/` (a file with
    // no type); `src/empty/` and `docs/` have nothing below them in this city.
    const graph = graphOf([
      directory("dir:src", "src/"),
      directory("dir:src/empty", "src/empty/", "dir:src"),
      directory("dir:docs", "docs/"),
      file("file:src/a.ts", "src/a.ts", "dir:src"),
      file("file:src/empty/b.ts", "src/empty/b.ts", "dir:src/empty"),
      file("file:docs/c.ts", "docs/c.ts", "dir:docs"),
      file("file:root.ts", "root.ts"),
      type("file:src/a.ts/A", "file:src/a.ts", 10),
      type("file:root.ts/R", "file:root.ts", 10),
    ]);
    const city = buildCity(graph);
    expect(
      city.districts.map((d) => ({ id: d.id, parent: d.parent, label: d.label, buildings: d.buildings, demand: d.footprintDemand })),
    ).toEqual([
      { id: "dir:src", parent: undefined, label: undefined, buildings: [], demand: 0 },
      { id: "file:root.ts", parent: undefined, label: undefined, buildings: ["file:root.ts/R"], demand: expect.any(Number) },
      { id: "file:src/a.ts", parent: "dir:src", label: "a.ts", buildings: ["file:src/a.ts/A"], demand: expect.any(Number) },
    ]);
  });

  it("chains a file district past a directory the view excludes, and a directory cycle ends the walk", () => {
    const graph = graphOf([
      directory("dir:top", "top/"),
      directory("dir:top/hidden", "top/hidden/", "dir:top", true),
      file("file:top/hidden/a.ts", "top/hidden/a.ts", "dir:top/hidden"),
      type("file:top/hidden/a.ts/A", "file:top/hidden/a.ts", 10),
      // A malformed cycle between two directories must not hang the city.
      directory("dir:x", "x/", "dir:y"),
      directory("dir:y", "y/", "dir:x"),
      file("file:x/b.ts", "x/b.ts", "dir:x"),
      type("file:x/b.ts/B", "file:x/b.ts", 10),
    ]);
    const city = buildCity(graph, { view: internalOnly });
    const parents = Object.fromEntries(city.districts.map((d) => [d.id, d.parent ?? null]));
    // `dir:top/hidden` is a stub here, so internalOnly excludes it.
    expect(parents).toEqual({
      "dir:top": null,
      "dir:x": "dir:y",
      "dir:y": "dir:x",
      "file:top/hidden/a.ts": "dir:top",
      "file:x/b.ts": "dir:x",
    });
  });

  it("ships module-level dependencies as districtArrows, never re-derived downstream", () => {
    const city = buildCity(toyGraph());
    expect(city.districtArrows.map((a) => [a.from, a.to, a.count])).toEqual([
      ["java:a", "java:b", 1],
    ]);
    // The a->a type dependency folded into module cohesion, not an arrow.
    expect(city.diagnostics.selfDistrictArrows).toBeGreaterThanOrEqual(1);
    expect(city.districtArrows[0]?.crossDistrict).toBe(true);
  });

  it("marks the minimum feedback set on arrows — the analyzer's cut, not the renderer's guess", () => {
    // A mutual dependency with unequal weights: A->B carries 2 base edges,
    // B->A carries 1, so the analyzer's cut is the lighter B->A. The same
    // holds one level up for the district arrows.
    const graph = graphOf(
      [pkg("java:a"), pkg("java:b"), type("java:a/A", "java:a", 10), type("java:b/B", "java:b", 10)],
      [
        edge("reference", "java:a/A", "java:b/B"),
        edge("invocation", "java:a/A", "java:b/B"),
        edge("reference", "java:b/B", "java:a/A"),
      ],
    );
    const city = buildCity(graph);
    expect(city.arrows.map((a) => [a.from, a.to, a.feedback])).toEqual([
      ["java:a/A", "java:b/B", false],
      ["java:b/B", "java:a/A", true],
    ]);
    expect(city.districtArrows.map((a) => [a.from, a.to, a.feedback])).toEqual([
      ["java:a", "java:b", false],
      ["java:b", "java:a", true],
    ]);
  });

  it("marks no feedback on an acyclic city", () => {
    const city = buildCity(toyGraph());
    expect(city.arrows.every((a) => a.feedback === false)).toBe(true);
    expect(city.districtArrows.every((a) => a.feedback === false)).toBe(true);
  });

  it("drops a type-level self-dependency instead of drawing an arrow to one roof", () => {
    const graph = graphOf(
      [
        pkg("java:a"),
        type("java:a/T", "java:a", 20),
        method("java:a/T.one()", "java:a/T"),
        method("java:a/T.two()", "java:a/T"),
      ],
      [edge("invocation", "java:a/T.one()", "java:a/T.two()")],
    );
    const city = buildCity(graph);
    expect(city.arrows).toEqual([]);
    expect(city.diagnostics.selfArrows).toBe(1);
  });
});

describe("buildCity: dimensions state what produced them", () => {
  it("binds height to lines of code and footprint to members by default", () => {
    const city = buildCity(toyGraph());
    const height = city.bindings.find((binding) => binding.channel === "height");
    const footprint = city.bindings.find((binding) => binding.channel === "footprint");
    expect(height?.metric).toBe("loc");
    expect(height?.scale).toBe("linear");
    expect(height?.unit).toBe("source lines");
    expect(footprint?.metric).toBe("members");
    // Footprint scales the metric onto the SIDE through sqrt, so base area
    // grows linearly with the metric.
    expect(footprint?.scale).toBe("sqrt");
  });

  it("makes the biggest measured building the tallest and the smallest the shortest", () => {
    const city = buildCity(toyGraph());
    const height = (id: string): number =>
      city.buildings.find((building) => building.id === id)?.height ?? Number.NaN;
    expect(height("java:a/Big")).toBeGreaterThan(height("java:b/Other"));
    expect(height("java:b/Other")).toBeGreaterThan(height("java:a/Small"));
    const binding = city.bindings.find((b) => b.channel === "height");
    expect(binding?.domain).toEqual({ min: 10, max: 110 });
    expect(height("java:a/Big")).toBe(binding?.range.max);
    expect(height("java:a/Small")).toBe(binding?.range.min);
  });

  it("carries the raw measurement next to the dimension it produced", () => {
    const city = buildCity(toyGraph(), { carry: ["methods", "fields"] });
    const big = city.buildings.find((building) => building.id === "java:a/Big");
    expect(big?.metrics["loc"]).toBe(110);
    expect(big?.metrics["methods"]).toBe(2);
    expect(big?.metrics["fields"]).toBe(1);
  });

  it("renders an all-equal city as uniform, not as uniformly minimal", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/One", "java:a", 30),
      type("java:a/Two", "java:a", 30),
    ]);
    const city = buildCity(graph);
    const heights = city.buildings.map((building) => building.height);
    expect(new Set(heights).size).toBe(1);
    const binding = city.bindings.find((b) => b.channel === "height");
    expect(heights[0]).toBeGreaterThan(binding?.range.min ?? 0);
  });

  it("is configurable: any metric can drive any channel, on any scale", () => {
    const city = buildCity(toyGraph(), {
      height: { metric: "methods", scale: "linear", min: 5, max: 15 },
      footprint: { metric: "one", min: 4, max: 4 },
    });
    expect(city.bindings.find((b) => b.channel === "height")?.metric).toBe("methods");
    const big = city.buildings.find((building) => building.id === "java:a/Big");
    const small = city.buildings.find((building) => building.id === "java:a/Small");
    expect(big?.height).toBe(15);
    expect(small?.height).toBe(5);
    // A constant metric leaves every footprint identical.
    expect(new Set(city.buildings.map((b) => b.footprint.width))).toEqual(new Set([4]));
  });

  it("reads an extractor-supplied measurement, summed over the type's members", () => {
    // A pre-TMetrics (or hand-built) model may carry the key at top level: legal
    // because an entity is loose, uncontractual because nothing vouches for it.
    const city = buildCity(toyGraph(), { height: { metric: "sum:cyclomatic" } });
    const metrics = (id: string): number | null | undefined =>
      city.buildings.find((building) => building.id === id)?.metrics["sum:cyclomatic"];
    // 3 on the type + 7 + 5 on its methods.
    expect(metrics("java:a/Big")).toBe(15);
    // Nothing under Small carries the key: unmeasured, NOT zero.
    expect(metrics("java:a/Small")).toBeNull();
    expect(city.bindings.find((b) => b.channel === "height")?.unmeasured).toBe(2);
  });

  /**
   * M10b: `TMetrics`' map is the contractual home of a measure, so it is what
   * `attribute:`/`sum:` read — and it WINS over a same-named loose key, which
   * only a model predating the trait would carry.
   */
  it("reads the TMetrics map, in preference to a loose key of the same name", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/T", "java:a", 30, {
        traits: ["TNamed", "TChildOf", "TWithChildren", "TType", "TSourceAnchor", "TMetrics"],
        metrics: { sloc: 21 },
      }),
      method("java:a/T.run()", "java:a/T", {
        traits: ["TNamed", "TChildOf", "TInvocable", "TWithInvocations", "TMetrics"],
        metrics: { cyclomatic: 4, sloc: 9 },
        // The pre-trait spelling, deliberately disagreeing: the map is the fact.
        cyclomatic: 99,
      }),
    ]);
    const city = buildCity(graph, {
      height: { metric: "attribute:sloc" },
      carry: ["sum:cyclomatic", "sum:sloc"],
    });
    const building = city.buildings.find((candidate) => candidate.id === "java:a/T");
    expect(building?.metrics["attribute:sloc"]).toBe(21);
    expect(building?.metrics["sum:cyclomatic"]).toBe(4);
    // 21 on the type + 9 on its method — the form a per-method measure wants.
    expect(building?.metrics["sum:sloc"]).toBe(30);
  });

  it("floors an unmeasured building and counts it rather than calling it zero", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/Measured", "java:a", 40),
      // A stub type has no anchor: the model does not say how long it is.
      stubType("java:a/External", "java:a"),
    ]);
    const city = buildCity(graph);
    const external = city.buildings.find((building) => building.id === "java:a/External");
    const binding = city.bindings.find((b) => b.channel === "height");
    expect(external?.metrics["loc"]).toBeNull();
    expect(external?.height).toBe(binding?.range.min);
    expect(binding?.unmeasured).toBe(1);
    expect(city.diagnostics.unmeasured["loc"]).toBe(1);
  });

  it("rejects an unknown metric instead of quietly falling back", () => {
    expect(() => buildCity(toyGraph(), { height: { metric: "nonsense" } })).toThrow(
      /unknown metric source/,
    );
    expect(() => buildCity(toyGraph(), { height: { scale: "quadratic" } })).toThrow(/unknown scale/);
  });
});

describe("buildCity: views and determinism", () => {
  it("carries the view it was built under", () => {
    const city = buildCity(toyGraph(), { view: internalOnly });
    expect(city.view.name).toBe("internalOnly");
  });

  it("drops external buildings under internalOnly", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/Mine", "java:a", 20),
      stubType("java:a/Theirs", "java:a"),
    ]);
    expect(buildCity(graph).buildings).toHaveLength(2);
    const internal = buildCity(graph, { view: internalOnly });
    expect(internal.buildings.map((building) => building.id)).toEqual(["java:a/Mine"]);
  });

  it("is byte-identical across runs", () => {
    expect(JSON.stringify(buildCity(toyGraph()))).toBe(JSON.stringify(buildCity(toyGraph())));
  });
});

describe("buildCity: on real extractor output", () => {
  const graph = javaGraph();

  it("builds a city from the committed Java fixture", () => {
    const city = buildCity(graph, { view: internalOnly, carry: ["methods", "fanIn", "fanOut"] });
    expect(city.districts.length).toBeGreaterThan(0);
    expect(city.buildings.length).toBeGreaterThan(city.districts.length);
    expect(city.arrows.length).toBeGreaterThan(0);
    // Every building stands on ground the city declares, and every arrow
    // connects two buildings it declares — the city's own closure property.
    const districts = new Set(city.districts.map((district) => district.id));
    const buildings = new Set(city.buildings.map((building) => building.id));
    for (const building of city.buildings) expect(districts.has(building.district)).toBe(true);
    for (const arrow of city.arrows) {
      expect(buildings.has(arrow.from)).toBe(true);
      expect(buildings.has(arrow.to)).toBe(true);
    }
  });

  it("gives every building a positive height and footprint", () => {
    const city = buildCity(graph);
    for (const building of city.buildings) {
      expect(building.height).toBeGreaterThan(0);
      expect(building.footprint.width).toBeGreaterThan(0);
      expect(building.footprint.depth).toBeGreaterThan(0);
    }
  });
});

describe("buildCity: corpus name", () => {
  it("names the corpus after the model root and reports the roots", () => {
    expect(buildCity(toyGraph()).corpus).toEqual({ name: "test", roots: ["test"] });
  });

  it("joins deduped, sorted root basenames for a multi-root union", () => {
    const graph = graphOfModels([
      { root: "fixtures/java/src", entities: [pkg("java:a"), type("java:a/A", "java:a", 5)] },
      { root: "other/api/", entities: [pkg("java:b"), type("java:b/B", "java:b", 5)] },
    ]);
    expect(buildCity(graph).corpus).toEqual({
      name: "api + src",
      roots: ["fixtures/java/src", "other/api/"],
    });
  });

  it("lets the caller override the derived name", () => {
    const city = buildCity(toyGraph(), { name: "acme" });
    expect(city.corpus.name).toBe("acme");
    expect(city.corpus.roots).toEqual(["test"]);
  });

  it("falls back when no root yields a basename", () => {
    const graph = graphOfModels([
      { root: "", entities: [pkg("java:a"), type("java:a/A", "java:a", 5)] },
    ]);
    expect(buildCity(graph).corpus).toEqual({ name: "codegraph", roots: [] });
  });
});

/**
 * M10a: the city carries the repository facts and each building's anchor, so a
 * renderer can project a permalink. It projects NOTHING itself — a stored URL
 * would freeze one host's scheme into an artifact (METAMODEL §8a/§9).
 */
describe("buildCity: source provenance", () => {
  const repository = {
    remote: "https://github.com/acme/demo",
    commit: "4b9d4a51ea36d18a0e6e1c0bc0f3d1a8b3a5f0c1",
    root: "src/main/java",
  } as const;

  it("carries the union's repository and every anchored building's file and span", () => {
    const graph = graphOfModels([
      { root: "src", repository, entities: [pkg("java:a"), type("java:a/A", "java:a", 12)] },
    ]);
    const city = buildCity(graph);
    expect(city.corpus.repository).toEqual(repository);
    expect(city.buildings[0]?.source).toEqual({ file: "java:a/A.java", span: [1, 12] });
  });

  it("says nothing when the model does not know where it lives", () => {
    const city = buildCity(toyGraph());
    expect(city.corpus).not.toHaveProperty("repository");
  });

  it("leaves an unanchored building — a stub — without a source", () => {
    const graph = graphOfModels([
      {
        root: "src",
        repository,
        entities: [pkg("java:a"), type("java:a/A", "java:a", 12), stubType("java:a/S", "java:a")],
      },
    ]);
    const stub = buildCity(graph).buildings.find((building) => building.id === "java:a/S");
    expect(stub?.isStub).toBe(true);
    expect(stub).not.toHaveProperty("source");
  });

  /**
   * Two models from two repositories cannot share one block, and a building
   * does not know which model declared it — so the honest city states none.
   */
  it("states no repository when the union's models disagree", () => {
    const graph = graphOfModels([
      { root: "a", repository, entities: [pkg("java:a"), type("java:a/A", "java:a", 5)] },
      {
        root: "b",
        repository: { ...repository, remote: "https://github.com/acme/other" },
        entities: [pkg("java:b"), type("java:b/B", "java:b", 5)],
      },
    ]);
    expect(buildCity(graph).corpus).not.toHaveProperty("repository");
  });
});

/**
 * M10c: a declared constant reaches the detail panel as TEXT. The city derives
 * nothing — it states what the model wrote, with ids shown as names.
 */
describe("buildCity: declared values on attributes", () => {
  it("renders each literal form, and says nothing where the model says nothing", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/Policy", "java:a", 4),
      type("java:a/T", "java:a", 20),
      field("java:a/T.NAME", "java:a/T", {
        traits: ["TNamed", "TChildOf", "TStructural", "TWithValue"],
        value: { k: "string", v: "monthly" },
      }),
      field("java:a/T.LIMIT", "java:a/T", {
        traits: ["TNamed", "TChildOf", "TStructural", "TWithValue"],
        value: { k: "number", v: "100" },
      }),
      field("java:a/T.MODE", "java:a/T", {
        traits: ["TNamed", "TChildOf", "TStructural", "TWithValue"],
        value: { k: "enum", type: "java:a/Policy", name: "RUNTIME" },
      }),
      field("java:a/T.TAG", "java:a/T", {
        traits: ["TNamed", "TChildOf", "TStructural", "TWithValue"],
        value: { k: "unevaluated", source: "Ledger.AUDIT_TAG" },
      }),
      field("java:a/T.mutable", "java:a/T"),
    ]);
    const building = buildCity(graph).buildings.find((candidate) => candidate.id === "java:a/T");
    const byName = new Map(building?.attributes.map((a) => [a.name, a.value]));
    expect(byName.get("java:a/T.NAME")).toBe('"monthly"');
    expect(byName.get("java:a/T.LIMIT")).toBe("100");
    // The id inside the value is shown as the entity's NAME, never as an id.
    expect(byName.get("java:a/T.MODE")).toBe("java:a/Policy.RUNTIME");
    expect(byName.get("java:a/T.TAG")).toBe("Ledger.AUDIT_TAG");
    // No value declared: the key is absent, not an empty string.
    expect(byName.has("java:a/T.mutable")).toBe(true);
    expect(byName.get("java:a/T.mutable")).toBeUndefined();
  });
});

/**
 * M10d: the city offers the framework's own vocabulary as a channel. It
 * derives none of it — the analyzer does — and says nothing at all unless the
 * caller asks for a framework.
 */
describe("buildCity: architectural roles", () => {
  const ANN = "org.springframework.stereotype";

  /**
   * Names matter here: matching is (simple name, declaring module), so the
   * fixture states them the way an extractor does rather than reusing ids.
   */
  function springish() {
    return graphOf(
      [
        { ...pkg("java:a"), name: "a" } as Entity,
        { ...pkg(`java:${ANN}`, true), name: ANN } as Entity,
        type(`java:${ANN}/Service`, `java:${ANN}`, 2, { kind: "annotation", isStub: true, name: "Service" }),
        type("java:a/OrderService", "java:a", 30, { name: "OrderService" }),
        type("java:a/Helper", "java:a", 10, { name: "Helper" }),
      ],
      [edge("annotationUse", "java:a/OrderService", `java:${ANN}/Service`)],
    );
  }

  it("labels a building with the role its annotation assigns, and only that one", () => {
    const city = buildCity(springish(), { framework: springProfile });
    const byId = new Map(city.buildings.map((building) => [building.id, building.role]));
    expect(byId.get("java:a/OrderService")).toBe("service");
    // No annotation: no role. Never guessed from the name, which ends in
    // "Service" too — the point of matching on the written annotation.
    expect(byId.get("java:a/Helper")).toBeUndefined();
  });

  it("declares the channel's legend: which framework spoke, and the roles it used", () => {
    const city = buildCity(springish(), { framework: springProfile });
    expect(city.roles).toEqual({ framework: "spring", values: ["service"] });
  });

  it("says nothing about roles unless a framework was asked for", () => {
    const city = buildCity(springish());
    expect(city.roles).toBeUndefined();
    expect(city.buildings.every((building) => building.role === undefined)).toBe(true);
  });
});

describe("buildCity: members on buildings", () => {
  it("lists attributes and operations on every building, sorted", () => {
    const city = buildCity(toyGraph());
    const big = city.buildings.find((building) => building.id === "java:a/Big");
    expect(big?.operations).toEqual([
      { name: "java:a/Big.run()", kind: "method", signature: "java:a/Big.run()" },
      { name: "java:a/Big.stop()", kind: "method", signature: "java:a/Big.stop()" },
    ]);
    expect(big?.attributes).toEqual([{ name: "java:a/Big.state" }]);
    const small = city.buildings.find((building) => building.id === "java:a/Small");
    expect(small?.attributes).toEqual([]);
    expect(small?.operations).toEqual([]);
  });

  it("resolves an attribute's declaredType to a name, never a raw id", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/T", "java:a", 5),
      type("java:a/Other", "java:a", 5, { name: "Other" }),
      { ...field("java:a/T.x", "java:a/T"), declaredType: "java:a/Other" } as Entity,
      { ...field("java:a/T.y", "java:a/T"), declaredType: "java:gone/Missing" } as Entity,
    ]);
    const t = buildCity(graph).buildings.find((building) => building.id === "java:a/T");
    // x resolves through the graph; y's type is unknown, so the key is absent —
    // an unresolvable type never leaks as an id string.
    expect(t?.attributes).toEqual([{ name: "java:a/T.x", type: "Other" }, { name: "java:a/T.y" }]);
  });

  it("carries parameter names and resolved types on operations, in declaration order", () => {
    const graph = graphOf([
      pkg("java:a"),
      type("java:a/T", "java:a", 5),
      type("java:a/Other", "java:a", 5, { name: "Other" }),
      {
        ...method("java:a/T.m", "java:a/T"),
        parameters: ["java:a/T.m#b", "java:a/T.m#a"],
      } as Entity,
      { ...param("java:a/T.m#b", "java:a/T.m"), name: "b", declaredType: "java:a/Other" } as Entity,
      { ...param("java:a/T.m#a", "java:a/T.m"), name: "a", declaredType: "java:gone/Missing" } as Entity,
    ]);
    const t = buildCity(graph).buildings.find((building) => building.id === "java:a/T");
    // Declaration order (b before a), never re-sorted; an unresolvable
    // declaredType drops the key, exactly as it does on attributes.
    expect(t?.operations).toEqual([
      {
        name: "java:a/T.m",
        kind: "method",
        signature: "java:a/T.m",
        parameters: [{ name: "b", type: "Other" }, { name: "a" }],
      },
    ]);
  });

  it("carries an operation's own name and kind, never read out of its signature", () => {
    // TypeScript's shape: the signature starts at the parameter list, so the
    // name lives in `name` alone; a lambda and a constructor have none.
    const graph = graphOf([
      pkg("ts:m"),
      type("ts:m/Session", "ts:m", 5),
      { ...method("ts:m/Session.enroll", "ts:m/Session"), name: "enroll", signature: "(learner: Slug): Session" } as Entity,
      {
        id: "ts:m/Session.enroll#1:1",
        kind: "arrowFunction",
        traits: ["TChildOf", "TInvocable"],
        signature: "(e: Enrollment): boolean",
        parent: "ts:m/Session.enroll",
      } as Entity,
      {
        id: "ts:m/Session.constructor",
        kind: "constructor",
        traits: ["TChildOf", "TInvocable"],
        signature: "(props: Props): Session",
        parent: "ts:m/Session",
      } as Entity,
    ]);
    const session = buildCity(graph).buildings.find((building) => building.id === "ts:m/Session");
    expect(session?.operations).toEqual([
      { kind: "arrowFunction", signature: "(e: Enrollment): boolean" },
      { name: "enroll", kind: "method", signature: "(learner: Slug): Session" },
      { kind: "constructor", signature: "(props: Props): Session" },
    ]);
  });

  it("omits the parameters key when the model declares no parameter list", () => {
    const city = buildCity(toyGraph());
    const big = city.buildings.find((building) => building.id === "java:a/Big");
    expect(big?.operations.every((operation) => !("parameters" in operation))).toBe(true);
  });

  it("agrees with the methods and fields metrics on every real building", () => {
    const city = buildCity(javaGraph(), { carry: ["methods", "fields"] });
    for (const building of city.buildings) {
      expect(building.operations.length).toBe(building.metrics["methods"] ?? 0);
      expect(building.attributes.length).toBe(building.metrics["fields"] ?? 0);
    }
  });
});

describe("buildCity: identity display components", () => {
  it("emits the components core itself decodes from the rendered id", () => {
    const city = buildCity(toyGraph());
    const big = city.buildings.find((building) => building.id === "java:a/Big");
    expect(big?.identity).toEqual({ lang: "java", module: "a", symbol: "Big" });
    expect(Object.keys(big?.identity ?? {})).not.toContain("disambiguator");
    const district = city.districts.find((candidate) => candidate.id === "java:a");
    expect(district?.identity).toEqual({ lang: "java", module: "a", symbol: "" });
  });

  it("round-trips every emitted identity back to its id", () => {
    const city = buildCity(javaGraph());
    for (const element of [...city.buildings, ...city.districts]) {
      expect(element.identity).toBeDefined();
      if (element.identity !== undefined) expect(renderId(element.identity)).toBe(element.id);
    }
  });

  it("omits identity for an id that is not a rendered id, and still builds", () => {
    const graph = graphOf([pkg("weird"), type("weird/T", "weird", 5)]);
    const city = buildCity(graph);
    expect(city.buildings).toHaveLength(1);
    expect(city.buildings[0]?.identity).toBeUndefined();
    expect(city.districts[0]?.identity).toBeUndefined();
  });
});
