import { describe, expect, it } from "vitest";
import { framingRadius, landscapeCenter } from "../src/scene/center.js";
import { makeCity } from "./fixture.js";

describe("landscapeCenter", () => {
  it("is the area-weighted centroid of building footprints, not the bounds center", () => {
    // Fixture buildings: Util 2x2 @ (2,9), Order 4x4 @ (10,3),
    // OrderService 6x6 @ (3,3), OrderController 4x4 @ (23,3).
    // Centroid = sum(area * footprint center) / sum(area).
    const center = landscapeCenter(makeCity());
    expect(center.x).toBeCloseTo(820 / 72);
    expect(center.z).toBeCloseTo(416 / 72);
    // The bounds rectangle center (15, 7) would sit right of the built mass.
    expect(center.x).not.toBeCloseTo(15);
  });

  it("counts stub buildings — they are part of the rendered landscape", () => {
    const city = makeCity();
    const withoutStub = {
      ...city,
      buildings: city.buildings.filter((building) => !building.isStub),
    };
    // Dropping the stub at (23..27) must pull the centroid left.
    expect(landscapeCenter(withoutStub as never).x).toBeLessThan(landscapeCenter(city).x);
  });

  it("falls back to the bounds center when there is nothing built", () => {
    const empty = { ...makeCity(), buildings: [] };
    const center = landscapeCenter(empty as never);
    expect(center).toEqual({ x: 15, z: 7 });
  });

  it("frames from the orbit center to the FARTHEST corner, not from a span", () => {
    // Bounds 30x14, centroid (820/72, 416/72): the far corner is (30, 14).
    const city = makeCity();
    const center = landscapeCenter(city);
    expect(framingRadius(city)).toBeCloseTo(Math.hypot(30 - center.x, 14 - center.z), 6);
    // A city whose mass sits at one end needs a BIGGER radius than half its
    // span — that asymmetry is exactly what a span-based framing clips off.
    expect(framingRadius(city)).toBeGreaterThan(30 / 2);
  });

  it("never returns zero, so the camera always has a distance to work from", () => {
    const degenerate = {
      ...makeCity(),
      buildings: [],
      bounds: { x: 0, y: 0, width: 0, depth: 0 },
    };
    expect(framingRadius(degenerate as never)).toBeGreaterThan(0);
  });

  it("falls back to the bounds center when every footprint has zero area", () => {
    const city = makeCity();
    const flat = {
      ...city,
      buildings: city.buildings.map((building) => ({
        ...building,
        footprint: { width: 0, depth: 0 },
      })),
    };
    const center = landscapeCenter(flat as never);
    expect(center).toEqual({ x: 15, z: 7 });
  });
});
