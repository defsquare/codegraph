import { describe, expect, it } from "vitest";
import { legendModel } from "../src/scene/legend.js";
import { makeCity } from "./fixture.js";

describe("legendModel", () => {
  const entries = legendModel(makeCity());

  it("states the view and the city's shape first", () => {
    expect(entries[0]).toEqual({
      swatch: null,
      label: "view full",
      detail: "3 districts, 4 buildings, 2 arrows",
    });
  });

  it("derives one line per binding from the artifact, unmeasured count included", () => {
    const height = entries.find((entry) => entry.label.startsWith("height"));
    expect(height?.label).toBe("height = loc (linear)");
    expect(height?.detail).toContain("1 unmeasured, drawn at the minimum");
    const footprint = entries.find((entry) => entry.label.startsWith("footprint"));
    expect(footprint?.label).toBe("footprint = members (sqrt)");
    expect(footprint?.detail).not.toContain("unmeasured");
  });

  it("explains exactly the swatches the renderer draws — no retired hues", () => {
    // Arrows only ever render in the fan direction hues now (provenance is the
    // saturation channel); a declared/inferred swatch would describe colors
    // that never appear.
    expect(entries.map((entry) => entry.swatch).filter((s) => s !== null)).toEqual([
      "building",
      "stub",
      "fanIn",
      "fanOut",
    ]);
  });

  it("declares both layout algorithms, the gaps and the district arrows", () => {
    const layout = entries.find((entry) => entry.label.startsWith("layout "));
    expect(layout?.label).toBe("layout shelf-rows + dependency-rows");
    expect(layout?.detail).toBe("gaps 2/3/6 (street/sidewalk/avenue)");
    const arrows = entries.at(-1);
    expect(arrows?.label).toBe("district arrows");
    expect(arrows?.detail).toContain("stands above what it depends on");
  });

  it("an artifact from before dependency-rows declares its one packer", () => {
    const old = makeCity();
    const { districtAlgorithm: _a, districtOrder: _o, ...bare } = old.layout as unknown as Record<
      string,
      unknown
    >;
    const entries = legendModel({ ...old, layout: bare } as never);
    expect(entries.at(-1)?.label).toBe("layout shelf-rows");
    expect(entries.some((entry) => entry.label === "district arrows")).toBe(false);
  });
});
