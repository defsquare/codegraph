import { describe, expect, it } from "vitest";
import { buildCity } from "../src/city.js";
import { itNestsDistrictsByDirectory, type DistrictTree } from "./directory-districts.js";
import { graphOfPython, pythonGraph, pythonModel } from "./fixture.js";

const PKG = "python:src%2Facme_order%2F";

/**
 * The city over the Ruff-parser snapshot: districts are FILES (the module is
 * the file, a package its `__init__.py`, and no package holds its submodules)
 * nested in their DIRECTORIES since M27e,
 * buildings are every `class` — nested, written in a function, or made by a
 * call — and what the corpus does not declare stands as unmeasured stub
 * buildings below `<builtins>`, a `<stdlib>` module or a `<site>` one, each
 * named as the import writes it. The transform knows no language.
 */
describe("the city over the python fixture", () => {
  const city = buildCity(pythonGraph());

  it("makes a district of every file that declares a class, named by its path, in its directory's district", () => {
    const districts = new Map(city.districts.map((d) => [d.id, d]));
    // No package holds its submodules: a file's district stands in its DIRECTORY's
    // (M27e, PLAN §28.5), the package's `__init__.py` beside its siblings.
    expect(districts.get(`${PKG}orders%2Forder.py`)?.parent).toBe("python:src%2Facme_order%2Forders#dir");
    expect(districts.get(`${PKG}pricing%2F__init__.py`)?.parent).toBe("python:src%2Facme_order%2Fpricing#dir");
    expect(districts.get(`${PKG}pricing%2Frules.py`)?.parent).toBe("python:src%2Facme_order%2Fpricing#dir");
    expect(districts.get(`${PKG}orders%2Forder.py`)?.name).toBe("src/acme_order/orders/order.py");
    expect(districts.get(`${PKG}pricing%2F__init__.py`)?.name).toBe("src/acme_order/pricing/__init__.py");
    // A file that declares no class (variables, functions, imports) is no district.
    expect(districts.has(`${PKG}settings.py`)).toBe(false);
    expect(districts.has(`${PKG}retry.py`)).toBe(false);
    // A stub module that holds a class is a district named by its dotted name — for
    // `models.Model` reached through `from django.db import models`, the dotted module.
    expect(districts.get("python:<site>%2Fdjango.db.models")?.name).toBe("django.db.models");
    expect(districts.get("python:<site>%2Fdjango.db.models")?.isStub).toBe(true);
  });

  it("makes a building of every class, wherever it is written and however it is made", () => {
    const buildings = new Map(city.buildings.map((b) => [b.id, b]));
    for (const building of city.buildings) expect(building.kind, building.id).toBe("class");
    const inOrder = city.buildings.filter((b) => b.district === `${PKG}orders%2Forder.py`).map((b) => b.id);
    expect(inOrder.sort()).toEqual([`${PKG}orders%2Forder.py/Order`, `${PKG}orders%2Forder.py/Order.Line`]);
    // A class written in a function, and classes a call makes, stand in their file's district.
    expect(buildings.get(`${PKG}factory.py/make.Local`)?.district).toBe(`${PKG}factory.py`);
    expect(buildings.get(`${PKG}money.py/Amount`)?.district).toBe(`${PKG}money.py`);
    expect(buildings.get(`${PKG}records.py/Totals`)?.district).toBe(`${PKG}records.py`);
    // A class's methods, its property's accessors included, and its attributes are its own.
    const order = buildings.get(`${PKG}orders%2Forder.py/Order`);
    expect(order?.attributes.map((a) => a.name)).toEqual(["currency", "lines", "reference"]);
    expect(order?.operations.length).toBe(4);
  });

  it("measures every corpus building and no stub, and marks stubs", () => {
    for (const building of city.buildings) {
      expect(building.metrics["loc"] === null, building.id).toBe(building.isStub);
    }
    const stubs = city.buildings.filter((b) => b.isStub).map((b) => b.id);
    expect(stubs).toContain("python:<builtins>/Exception");
    expect(stubs).toContain("python:<stdlib>%2Fenum/Enum");
    expect(stubs).toContain("python:<site>%2Fdjango.db.models/Model");
    // A relative import to a file that is not there: a stub, never a corpus building.
    expect(stubs).toContain(`${PKG}pricing%2Fmissing.py/Seasonal`);
  });

  it("draws an arrow per folded dependency, inferred exactly when an edge is not declared", () => {
    expect(city.arrows.length).toBeGreaterThan(10);
    for (const arrow of city.arrows) {
      expect(arrow.inferred, `${arrow.from} → ${arrow.to}`).toBe(arrow.provenances.some((p) => p !== "declared"));
    }
    const arrow = (from: string, to: string) => city.arrows.find((a) => a.from === from && a.to === to);
    expect(arrow(`${PKG}orders%2Forder.py/Order`, `${PKG}orders%2Fbase.py/Base`)?.inferred).toBe(false);
    // A base read through an alias, and the base a `namedtuple(…)` call gives: inferences.
    expect(arrow(`${PKG}aliases.py/Ledger`, `${PKG}orders%2Fbase.py/Auditable`)?.provenances).toEqual(["derived"]);
    expect(arrow(`${PKG}money.py/Amount`, "python:<builtins>/tuple")?.provenances).toEqual(["generated"]);
  });
});

/**
 * M27e: the Python extractor writes directories (PLAN §28.1), and the city nests
 * by them as it does for TypeScript (M27c, PLAN §28.4). Derived by hand from
 * `fixtures/python/src` (`grep -c '^ *class '`, classes a call makes counted with
 * their file): a file is a district when it declares a class, 38 of the 51
 * walked files. Without one: bin/acme-report, conftest.py, tests/conftest.py,
 * the four `__init__.py` of acme_order, legacy, orders and _vendor,
 * acme_order's cycle_b.py, refunds.py, retry.py, settings.py and _speedups.pyi,
 * and legacy/helpers.py. A directory is a district when a district lies below
 * it: eleven of the twelve; `bin` holds only acme-report and is no district.
 * conftest.py, at the root, holds no class; every stub district stays flat,
 * `src/acme_order/pricing/missing.py` (a stub keyed by a path below a
 * directory) included.
 */
describe("directories as nested districts (python fixture)", () => {
  const dir = (path: string): string => `python:${path.replaceAll("/", "%2F")}#dir`;
  const files = (directory: string, names: readonly string[]): [string, { parent: string; label: string }][] =>
    names.map((name) => [
      `python:${`${directory}/${name}`.replaceAll("/", "%2F").replaceAll("#", "%23")}`,
      { parent: dir(directory), label: name },
    ]);
  const EXPECTED: DistrictTree = {
    // Directories.
    [dir("src")]: {},
    [dir("src/acme")]: { parent: dir("src"), label: "acme" },
    [dir("src/acme_order")]: { parent: dir("src"), label: "acme_order" },
    [dir("src/acme_order/_vendor")]: { parent: dir("src/acme_order"), label: "_vendor" },
    [dir("src/acme_order/legacy")]: { parent: dir("src/acme_order"), label: "legacy" },
    [dir("src/acme_order/orders")]: { parent: dir("src/acme_order"), label: "orders" },
    [dir("src/acme_order/pricing")]: { parent: dir("src/acme_order"), label: "pricing" },
    [dir("src/acme_plugins")]: { parent: dir("src"), label: "acme_plugins" },
    [dir("tests")]: {},
    [dir("tests/integration")]: { parent: dir("tests"), label: "integration" },
    [dir("tests/unit")]: { parent: dir("tests"), label: "unit" },
    // Files under a directory: 1 + 1 + 17 + 1 + 5 + 2 + 4 + 1 + 4 + 1 + 1.
    ...Object.fromEntries([
      ...files("src", ["acme.py"]),
      ...files("src/acme", ["__init__.py"]),
      ...files("src/acme_order", [
        "aliases.py",
        "compat.py",
        "cycle_a.py",
        "errors.py",
        "factory.py",
        "flows.py",
        "money.py",
        "packing.py",
        "payments.py",
        "promo#2024.py",
        "records.py",
        "repository.py",
        "services.py",
        "shapes.py",
        "shipping.py",
        "two_stars.py",
        "unicode_names.py",
      ]),
      ...files("src/acme_order/_vendor", ["tinyjson.py"]),
      ...files("src/acme_order/legacy", ["bom.py", "broken.py", "latin.py", "mac.py", "report.py"]),
      ...files("src/acme_order/orders", ["base.py", "order.py"]),
      ...files("src/acme_order/pricing", ["__init__.py", "discounts.py", "discounts.pyi", "rules.py"]),
      ...files("src/acme_plugins", ["stripe.py"]),
      ...files("tests", ["queue.py", "test_orders.py", "test_queue.py", "test_tie.py"]),
      ...files("tests/integration", ["fakes.py"]),
      ...files("tests/unit", ["fakes.py"]),
    ]),
  };
  const DIRECTORIES = Object.keys(EXPECTED).filter((id) => id.endsWith("#dir"));

  it("derives 11 directory districts and 38 file districts by hand; bin and the stub missing.py stand apart", () => {
    expect(DIRECTORIES).toHaveLength(11);
    expect(Object.keys(EXPECTED).length - DIRECTORIES.length).toBe(38);
    const city = buildCity(pythonGraph());
    expect(city.districts.some((d) => d.id === dir("bin"))).toBe(false);
    const missing = city.districts.find((d) => d.id === `${PKG}pricing%2Fmissing.py`);
    expect(missing?.isStub).toBe(true);
    expect(missing?.parent).toBeUndefined();
  });

  itNestsDistrictsByDirectory(pythonModel, graphOfPython, EXPECTED, DIRECTORIES);
});
