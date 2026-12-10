import { describe, expect, it } from "vitest";
import { buildingBoxes, type BuildingBox } from "../src/scene/buildings.js";
import {
  buildingDetails,
  districtDetails,
  operationDisplay,
  operationList,
} from "../src/scene/details.js";
import { districtPlates } from "../src/scene/districts.js";
import { makeCity, makeDirectoryCity, makeOldCity } from "./fixture.js";

/**
 * The click panel's data — pure, DOM-free, so the arithmetic the old tooltip
 * inlined (children counts, fan sums) is asserted here once and the DOM layer
 * only prints it.
 */
describe("districtDetails", () => {
  const city = makeCity();
  const plates = districtPlates(city);
  const boxes = buildingBoxes(city);
  // The panel counts the ARTIFACT's arrows — containment pairs included, which
  // is exactly what the ground arrows do not draw.
  const arcs = city.districtArrows;
  const order = plates.find((plate) => plate.id === "java:com.acme.order");

  it("counts buildings, nested districts and both fan directions", () => {
    expect(order).toBeDefined();
    if (order === undefined) return;
    const details = districtDetails(plates, boxes, arcs, order);
    // The id the navigator carries on its module node: the hand-off key.
    expect(details.id).toBe("java:com.acme.order");
    expect(details.title).toBe("com.acme.order");
    expect(details.meta).toBe("module");
    expect(details.rows).toEqual([
      { label: "buildings", value: "2" },
      { label: "nested districts", value: "1" },
      { label: "fan-in", value: "1 modules / 2 deps" },
      { label: "fan-out", value: "1 modules / 3 deps" },
    ]);
  });

  it("names the parent and the stub state in the meta line", () => {
    const deep = plates.find((plate) => plate.id === "java:com.acme.order.deep");
    expect(deep).toBeDefined();
    if (deep === undefined) return;
    const details = districtDetails(plates, boxes, arcs, { ...deep, isStub: true });
    expect(details.meta).toBe("module (stub) — in java:com.acme.order");
  });
});

describe("districtDetails of a directory (M27c)", () => {
  const city = makeDirectoryCity();
  const plates = districtPlates(city);
  const boxes = buildingBoxes(city);
  const arcs = city.districtArrows;
  const plate = (id: string) => {
    const found = plates.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no plate ${id}`);
    return found;
  };

  it("says what it is, its full path and what lies below; no fan, since no arrow touches a directory", () => {
    const details = districtDetails(plates, boxes, arcs, plate("dir:src/sub"));
    expect(details.id).toBe("dir:src/sub");
    expect(details.title).toBe("sub");
    expect(details.meta).toBe("directory — src/sub");
    expect(details.rows).toEqual([
      { label: "nested districts", value: "1" },
      { label: "districts below", value: "1" },
      { label: "buildings below", value: "1" },
      { label: "dependencies", value: "none drawn at directory level" },
    ]);
  });

  it("a file district under a directory: its label as title, its full path in the meta line", () => {
    const details = districtDetails(plates, boxes, arcs, plate("file:src/a.ts"));
    expect(details.title).toBe("a.ts");
    expect(details.meta).toBe("module — src/a.ts");
    expect(details.rows).toEqual([
      { label: "buildings", value: "1" },
      { label: "nested districts", value: "0" },
      { label: "fan-in", value: "0 modules / 0 deps" },
      { label: "fan-out", value: "1 modules / 1 deps" },
    ]);
  });
});

describe("operationDisplay", () => {
  it("splits the operation name from its parameter list", () => {
    expect(operationDisplay("bill(Order)")).toEqual({ name: "bill", params: "(Order)" });
    expect(operationDisplay("run()")).toEqual({ name: "run", params: "()" });
  });

  it("shortens java.lang and java.util parameter types to their symbol name", () => {
    expect(operationDisplay("format(java.lang.String, java.util.List)")).toEqual({
      name: "format",
      params: "(String, List)",
    });
  });

  it("shortens their subpackages too, but leaves other packages whole", () => {
    expect(
      operationDisplay("apply(java.util.function.Function, com.acme.order.Order)"),
    ).toEqual({ name: "apply", params: "(Function, com.acme.order.Order)" });
  });

  it("shortens types nested inside generics", () => {
    expect(operationDisplay("index(java.util.Map<java.lang.String, com.acme.Order>)")).toEqual({
      name: "index",
      params: "(Map<String, com.acme.Order>)",
    });
  });

  it("treats a signature without a parameter list as all name", () => {
    expect(operationDisplay("toString")).toEqual({ name: "toString", params: "" });
  });

  it("prints declared parameters as name: Type pairs, over the signature's types", () => {
    expect(
      operationDisplay("bill(com.acme.Order, int)", [
        { name: "order", type: "Order" },
        { name: "count", type: "int" },
      ]),
    ).toEqual({ name: "bill", params: "(order: Order, count: int)" });
  });

  it("prints a bare name for a declared parameter whose type is unresolved", () => {
    expect(operationDisplay("bill(com.acme.Order)", [{ name: "order" }])).toEqual({
      name: "bill",
      params: "(order)",
    });
  });

  it("prints () for an explicitly empty parameter list", () => {
    expect(operationDisplay("run()", [])).toEqual({ name: "run", params: "()" });
  });
});

describe("operationList", () => {
  it("lists named operations and counts nameless ones (lambdas) apart", () => {
    const { items, anonymous } = operationList([
      { signature: "bill(java.lang.String)" },
      { signature: "()" },
      { signature: "(<unknown>)" },
      { signature: "place(Order)" },
    ]);
    expect(items).toEqual([
      { name: "bill", params: "(String)" },
      { name: "place", params: "(Order)" },
    ]);
    expect(anonymous).toBe(2);
  });

  it("uses declared parameters when the artifact carries them", () => {
    const { items } = operationList([
      { signature: "bill(java.lang.String)", parameters: [{ name: "reference", type: "String" }] },
    ]);
    expect(items).toEqual([{ name: "bill", params: "(reference: String)" }]);
  });

  it("lists an operation the model names, though its signature starts at the parameter list", () => {
    // TypeScript's signatures: `(learner: Slug): Session`. The name is the model's.
    const { items, anonymous } = operationList([
      { kind: "arrowFunction", signature: "(e: Enrollment): boolean" },
      { name: "enroll", kind: "method", signature: "(learner: Slug): Session", parameters: [{ name: "learner", type: "Slug" }] },
      { name: "complete", kind: "method", signature: "(): Session" },
      { kind: "constructor", signature: "(props: Props): Session", parameters: [{ name: "props", type: "Props" }] },
    ]);
    expect(items).toEqual([
      { name: "complete", params: "(): Session" },
      { name: "constructor", params: "(props: Props)" },
      { name: "enroll", params: "(learner: Slug)" },
    ]);
    expect(anonymous).toBe(1);
  });

  it("keeps what a signature spells before its parameter list over the bare name", () => {
    // Ruby's `self.` and Elixir's arity say more than the name alone.
    const { items } = operationList([
      { name: "included", kind: "method", signature: "self.included(base)" },
      { name: "start", kind: "function", signature: "start/2" },
    ]);
    expect(items).toEqual([
      { name: "self.included", params: "(base)" },
      { name: "start/2", params: "" },
    ]);
  });

  it("keeps constructors — <init> is a name", () => {
    const { items, anonymous } = operationList([{ signature: "<init>(java.util.List)" }]);
    expect(items).toEqual([{ name: "<init>", params: "(List)" }]);
    expect(anonymous).toBe(0);
  });
});

describe("buildingDetails", () => {
  const boxes = buildingBoxes(makeCity());

  it("carries meta, metric rows, attributes and operations", () => {
    const service = boxes.find((box) => box.id === "java:com.acme.order/OrderService");
    expect(service).toBeDefined();
    if (service === undefined) return;
    const details = buildingDetails(service);
    // The id the navigator carries on its type node: the hand-off key.
    expect(details.id).toBe("java:com.acme.order/OrderService");
    expect(details.title).toBe("OrderService");
    expect(details.meta).toBe("class — com.acme.order");
    expect(details.rows).toEqual([
      { label: "loc", value: "120" },
      { label: "members", value: "9" },
    ]);
    expect(details.attributes).toEqual([{ name: "orders", type: "OrderRepository" }]);
    expect(details.operations).toEqual([{ signature: "bill(Order)" }, { signature: "place(Order)" }]);
  });

  it("shows the module as the source writes it, its key's escapes decoded", () => {
    const service = boxes.find((box) => box.id === "java:com.acme.order/OrderService");
    expect(service).toBeDefined();
    if (service === undefined) return;
    const typescript = {
      ...service,
      identity: { lang: "ts", module: "src%2Fdomain%2Forder.ts", symbol: "Order" },
    };
    expect(buildingDetails(typescript).meta).toBe("class — src/domain/order.ts");
  });

  it("keeps 'unmeasured' distinguishable from a value, and flags stubs", () => {
    const stub = boxes.find((box) => box.id === "java:com.acme.web/OrderController");
    expect(stub).toBeDefined();
    if (stub === undefined) return;
    const details = buildingDetails(stub);
    expect(details.meta).toBe("class (stub) — com.acme.web");
    expect(details.rows).toContainEqual({ label: "loc", value: "unmeasured", className: "unmeasured" });
  });

  it("shows empty member lists for an old artifact rather than failing", () => {
    const old = buildingBoxes(makeOldCity());
    const box = old.find((candidate) => candidate.id === "java:com.acme.order/Order");
    expect(box).toBeDefined();
    if (box === undefined) return;
    const details = buildingDetails(box);
    expect(details.attributes).toEqual([]);
    expect(details.operations).toEqual([]);
    // With no identity, the meta line falls back to the district id.
    expect(details.meta).toBe("class — java:com.acme.order");
  });

  it("labels the history join's owner as a row, share included", () => {
    const service = boxes.find((box) => box.id === "java:com.acme.order/OrderService");
    expect(service).toBeDefined();
    if (service === undefined) return;
    const owned = { ...service, owner: { name: "alice <a@x>", share: 0.845 } };
    const details = buildingDetails(owned);
    expect(details.rows).toContainEqual({ label: "owner", value: "alice (85% of added lines)" });
    // Without a join, no owner row is invented.
    expect(buildingDetails(service).rows.some((row) => row.label === "owner")).toBe(false);
  });

  /** M10a: the panel offers "view source" exactly when both facts are there. */
  describe("the source link", () => {
    const repository = {
      remote: "https://github.com/acme/demo",
      commit: "4b9d4a51ea36d18a0e6e1c0bc0f3d1a8b3a5f0c1",
      root: "src/main/java",
    } as const;
    const anchored = {
      ...(boxes.find((box) => box.id === "java:com.acme.order/OrderService") as BuildingBox),
      source: { file: "com/acme/order/OrderService.java", span: [15, 22] as const },
    };

    it("points at the anchor's lines and says which they are", () => {
      const details = buildingDetails(anchored, { repository });
      expect(details.link?.url).toBe(
        `https://github.com/acme/demo/blob/${repository.commit}/` +
          "src/main/java/com/acme/order/OrderService.java#L15-L22",
      );
      expect(details.link?.label).toBe("com/acme/order/OrderService.java:15-22");
    });

    it("follows the scrubbed revision when a replay supplies one", () => {
      const scrubbed = "e".repeat(40);
      const details = buildingDetails(anchored, { repository, commit: scrubbed });
      expect(details.link?.url).toContain(`/blob/${scrubbed}/`);
    });

    it("is absent without repository facts, and absent for an unanchored building", () => {
      expect(buildingDetails(anchored).link).toBeUndefined();
      const stub = boxes.find((box) => box.id === "java:com.acme.web/OrderController");
      expect(buildingDetails(stub as BuildingBox, { repository }).link).toBeUndefined();
    });
  });
});
