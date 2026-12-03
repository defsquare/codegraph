import { describe, expect, it } from "vitest";
import { buildingBoxes } from "../src/scene/buildings.js";
import { districtPlates } from "../src/scene/districts.js";
import { buildingLabel, districtLabel, districtTooltip } from "../src/scene/labels.js";
import { makeCity, makeDirectoryCity, makeOldCity } from "./fixture.js";

/**
 * The hover tooltip's one line. Labels are CONCATENATION of artifact-provided
 * identity components — the renderer never parses an id (CLAUDE.md invariant
 * 7); when the artifact carries no components it falls back to the name, and
 * as a last resort shows the id opaquely.
 */
describe("buildingLabel", () => {
  const boxes = buildingBoxes(makeCity());

  it("composes module/symbol from the artifact's identity components", () => {
    const service = boxes.find((box) => box.id === "java:com.acme.order/OrderService");
    expect(service && buildingLabel(service)).toBe("com.acme.order/OrderService");
  });

  it("appends the disambiguator when the identity has one", () => {
    const box = boxes[0];
    expect(box).toBeDefined();
    if (box === undefined) return;
    const anonymous = {
      ...box,
      identity: { lang: "java", module: "com.acme", symbol: "Order$1", disambiguator: "A.java:12" },
    };
    expect(buildingLabel(anonymous)).toBe("com.acme/Order$1#A.java:12");
  });

  it("shows the key's escaped characters as the source writes them (`%2F` is a `/`)", () => {
    const box = boxes[0];
    expect(box).toBeDefined();
    if (box === undefined) return;
    const typescript = {
      ...box,
      identity: {
        lang: "ts",
        module: "src%2Fapplication%2Ftypes.ts",
        symbol: "Foo.%23secret",
        disambiguator: "3:15",
      },
    };
    expect(buildingLabel(typescript)).toBe("src/application/types.ts/Foo.#secret#3:15");
  });

  it("decodes an escaped `%` once, so a literal `%2F` in a name stays `%2F`", () => {
    const box = boxes[0];
    expect(box).toBeDefined();
    if (box === undefined) return;
    const literal = { ...box, identity: { lang: "rb", module: "lib%2Fa.rb", symbol: "Money.%252F" } };
    expect(buildingLabel(literal)).toBe("lib/a.rb/Money.%2F");
  });

  it("falls back to the name, then the id, when identity is absent", () => {
    const old = buildingBoxes(makeOldCity());
    const named = old.find((box) => box.id === "java:com.acme.order/Order");
    expect(named && buildingLabel(named)).toBe("Order");
    const nameless = named === undefined ? undefined : { ...named, name: undefined };
    expect(nameless && buildingLabel(nameless)).toBe("java:com.acme.order/Order");
  });
});

describe("districtLabel", () => {
  it("shows the module's name, the path the model gives (identity is the fallback)", () => {
    const plates = districtPlates(makeCity());
    const order = plates.find((plate) => plate.id === "java:com.acme.order");
    expect(order && districtLabel(order)).toBe("com.acme.order");
  });

  it("falls back to the name, then the id", () => {
    const plates = districtPlates(makeOldCity());
    const order = plates.find((plate) => plate.id === "java:com.acme.order");
    expect(order && districtLabel(order)).toBe("com.acme.order");
    const nameless = order === undefined ? undefined : { ...order, name: undefined };
    expect(nameless && districtLabel(nameless)).toBe("java:com.acme.order");
  });
});

describe("directories (M27c)", () => {
  const plates = districtPlates(makeDirectoryCity());
  const plate = (id: string) => {
    const found = plates.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no plate ${id}`);
    return found;
  };

  it("a district under a directory shows its label, the path below that directory", () => {
    expect(districtLabel(plate("file:src/a.ts"))).toBe("a.ts");
    expect(districtLabel(plate("dir:src/sub"))).toBe("sub");
    expect(districtLabel(plate("dir:src"))).toBe("src");
    expect(districtLabel(plate("file:root.ts"))).toBe("root.ts");
  });

  it("hovering a directory says what it is: its kind, its full path, what lies below", () => {
    expect(districtTooltip(plate("dir:src"))).toBe("directory src — 3 districts, 2 buildings below");
    expect(districtTooltip(plate("dir:src/sub"))).toBe("directory src/sub — 1 district, 1 building below");
  });

  it("hovering a district with buildings names its full path, as before", () => {
    expect(districtTooltip(plate("file:src/sub/b.ts"))).toBe("src/sub/b.ts");
    const java = districtPlates(makeCity()).find((candidate) => candidate.id === "java:com.acme.order");
    expect(java && districtTooltip(java)).toBe("com.acme.order");
  });
});
