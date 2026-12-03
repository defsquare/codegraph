import { describe, expect, it } from "vitest";
import { districtGroundArrows } from "../src/scene/districtArrows.js";
import { districtPlates } from "../src/scene/districts.js";
import {
  GROUND_ARROW_LIFT,
  GROUND_ARROW_PAIR_OFFSET,
  GROUND_ARROW_SEGMENTS,
  PLATE_THICKNESS,
} from "../src/theme.js";
import { makeCity } from "./fixture.js";

/**
 * The fixture carries two district arrows: order -> order.deep (a containment
 * pair — order.deep stands ON order, so no ground arrow) and web -> order
 * (roots side by side — the one arrow the land shows). Plate geometry:
 * order x [0,18] z [0,14] (center 9,7), web x [20,30] z [0,10] (center 25,5).
 */
describe("districtGroundArrows", () => {
  const city = makeCity();
  const plates = districtPlates(city);
  const arrows = districtGroundArrows(city, plates);
  const only = arrows[0]!;

  it("draws one arrow per district pair and none for containment pairs", () => {
    expect(arrows).toHaveLength(1);
    expect(only.from).toBe("java:com.acme.web");
    expect(only.to).toBe("java:com.acme.order");
    expect(only.segments).toHaveLength(GROUND_ARROW_SEGMENTS);
  });

  it("lies flat on the land, just above the plates", () => {
    for (const segment of only.segments) {
      for (const point of segment) {
        expect(point[1]).toBeCloseTo(PLATE_THICKNESS + GROUND_ARROW_LIFT, 6);
      }
    }
  });

  it("runs from the source plate's edge to the target plate's edge", () => {
    const shaft = only.segments[0]!;
    // Center-to-center (25,5) -> (9,7), clipped to the plates' curbs.
    expect(shaft[0][0]).toBeCloseTo(20, 6);
    expect(shaft[0][2]).toBeCloseTo(5.625, 6);
    expect(shaft[1][0]).toBeCloseTo(18, 6);
    expect(shaft[1][2]).toBeCloseTo(5.875, 6);
  });

  it("puts both arrowhead strokes at the target end, pointing back", () => {
    const [shaft, left, right] = only.segments as readonly (typeof only.segments)[number][];
    expect(left![0]).toEqual(shaft![1]);
    expect(right![0]).toEqual(shaft![1]);
    // Back toward the source (larger x) and diverging from each other.
    expect(left![1][0]).toBeGreaterThan(shaft![1][0]);
    expect(right![1][0]).toBeGreaterThan(shaft![1][0]);
    expect(left![1][2]).not.toBeCloseTo(right![1][2], 3);
  });

  it("slides a mutual pair apart so both directions stay visible", () => {
    const cyclic = makeCity({
      districtArrows: [
        ...city.districtArrows,
        {
          from: "java:com.acme.order",
          to: "java:com.acme.web",
          count: 1,
          kinds: ["invocation"],
          provenances: ["declared"],
          inferred: false,
          crossDistrict: true,
        },
      ],
    } as never);
    const both = districtGroundArrows(cyclic, districtPlates(cyclic));
    expect(both).toHaveLength(2);
    const midpoint = (arc: (typeof both)[number]): readonly [number, number] => {
      const shaft = arc.segments[0]!;
      return [(shaft[0][0] + shaft[1][0]) / 2, (shaft[0][2] + shaft[1][2]) / 2];
    };
    const [a, b] = [midpoint(both[0]!), midpoint(both[1]!)];
    const apart = Math.hypot(a[0] - b[0], a[1] - b[1]);
    expect(apart).toBeGreaterThan(GROUND_ARROW_PAIR_OFFSET * 0.9);
  });

  it("copies inferred verbatim and weights on the artifact's count scale", () => {
    expect(only.inferred).toBe(true);
    expect(only.count).toBe(2);
    // The scale spans ALL district arrows of the artifact (max count 3).
    expect(only.weight).toBeCloseTo(Math.log1p(2) / Math.log1p(3));
  });

  it("copies feedback verbatim, defaulting to false for artifacts predating it", () => {
    // The containment pair is the artifact's first arrow and draws nothing,
    // so the one ground arrow is its second.
    expect(arrows.map((arc) => arc.feedback)).toEqual([false]);
    const cut = makeCity({
      districtArrows: city.districtArrows.map((arrow, i) => ({
        ...arrow,
        feedback: i === 1,
      })) as never,
    });
    const cutArcs = districtGroundArrows(cut, districtPlates(cut));
    expect(cutArcs.map((arc) => arc.feedback)).toEqual([true]);
  });

  it("flags an arc external when either endpoint is a stub district", () => {
    expect(only.external).toBe(false);
    const stubbed = makeCity({
      districts: city.districts.map((district) =>
        district.id === "java:com.acme.web" ? { ...district, isStub: true } : district,
      ),
    } as never);
    const stubbedArcs = districtGroundArrows(stubbed, districtPlates(stubbed));
    expect(stubbedArcs.map((arc) => [arc.from, arc.external])).toEqual([
      ["java:com.acme.web", true],
    ]);
  });

  it("tolerates an artifact without districtArrows (older cities draw none)", () => {
    const bare = { ...city, districtArrows: undefined };
    expect(districtGroundArrows(bare as never, plates)).toEqual([]);
  });
});
