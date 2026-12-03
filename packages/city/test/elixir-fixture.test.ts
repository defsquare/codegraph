import { describe, expect, it } from "vitest";
import { buildCity } from "../src/city.js";
import { itNestsDistrictsByDirectory, type DistrictTree } from "./directory-districts.js";
import { elixirGraph, elixirModel, graphOfElixir } from "./fixture.js";

/**
 * The city over the parser-as-library snapshot: districts are FILES (the
 * module is the file), buildings are every `defmodule` and `defprotocol`
 * (the Elixir profile marks both TType), and the external modules stand as
 * unmeasured stub buildings below the `<otp>` and `<deps>` districts. The
 * transform knows no language.
 */
describe("the city over the elixir fixture", () => {
  const city = buildCity(elixirGraph());

  it("makes a district of every corpus file that holds a defmodule, scripts included", () => {
    const names = new Map(city.districts.map((d) => [d.id, d]));
    expect(names.has("ex:lib%2Facme_order%2Forder.ex")).toBe(true);
    // A script file with no defmodule holds no building and so no district; mix.exs holds one.
    expect(names.has("ex:mix.exs")).toBe(true);
    expect(names.has("ex:test%2Ftest_helper.exs")).toBe(false);
    // A file district stands in the district of its directory (M27e); mix.exs, at the root, in none.
    expect(names.get("ex:lib%2Facme_order%2Forder.ex")?.parent).toBe("ex:lib%2Facme_order#dir");
    expect(names.get("ex:mix.exs")?.parent).toBeUndefined();
  });

  it("makes a building of every defmodule, nested ones and defimpl modules alike", () => {
    const kinds = new Map(city.buildings.map((b) => [b.id, b.kind]));
    expect(kinds.get("ex:lib%2Facme_order%2Forder.ex/AcmeOrder%2EOrder")).toBe("module");
    expect(kinds.get("ex:lib%2Facme_order%2Fpriceable.ex/AcmeOrder%2EPriceable")).toBe("protocol");
    expect(kinds.get("ex:lib%2Facme_order%2Fnotifier.ex/AcmeOrder%2ENotifier%2ESms%2EGateway")).toBe("module");
    expect(kinds.get("ex:lib%2Facme_order%2Fmoney.ex/String%2EChars%2EAcmeOrder%2EMoney")).toBe("module");
    // Functions, fields, attributes and parameters are not buildings.
    expect([...kinds.keys()].some((id) => id.includes("#") || id.includes(".@"))).toBe(false);
  });

  it("draws arrows for the folded dependencies and marks stubs", () => {
    expect(city.arrows.length).toBeGreaterThan(10);
    const stubs = city.buildings.filter((b) => b.isStub).map((b) => b.id);
    expect(stubs).toContain("ex:<otp>/GenServer");
    expect(stubs).toContain("ex:<deps>/Ecto%2ESchema");
  });
});

/**
 * M27e: the Elixir extractor writes directories (PLAN §28.1), and the city nests
 * by them as it does for TypeScript (M27c, PLAN §28.4). Derived by hand from
 * `fixtures/elixir/src`: a file is a district when it holds a defmodule (20 of
 * the 23 files: config/config.exs and test/test_helper.exs hold none, and
 * lib/acme_order/legacy/broken.ex does not parse, so it yields none); a
 * directory is a district when a district lies below it. Seven of the eight
 * directories do; `config` holds only config.exs and is no district. mix.exs,
 * at the root, and the stubs `<otp>` and `<deps>` stay flat.
 */
describe("directories as nested districts (elixir fixture)", () => {
  const LIB = "ex:lib#dir";
  const ACME = "ex:lib%2Facme_order#dir";
  const file = (dir: string, path: string): [string, { parent: string; label: string }] => [
    `ex:${path.replaceAll("/", "%2F").replaceAll("#", "%23")}`,
    { parent: dir, label: path.slice(path.lastIndexOf("/") + 1) },
  ];
  const EXPECTED: DistrictTree = {
    // Directories.
    [LIB]: {},
    [ACME]: { parent: LIB, label: "acme_order" },
    "ex:lib%2Facme_order%2Flegacy#dir": { parent: ACME, label: "legacy" },
    "ex:lib%2Facme_order%2Fpricing#dir": { parent: ACME, label: "pricing" },
    "ex:lib%2Facme_order%2Fschema#dir": { parent: ACME, label: "schema" },
    "ex:test#dir": {},
    "ex:test%2Facme_order#dir": { parent: "ex:test#dir", label: "acme_order" },
    // Files under a directory: fourteen in lib/acme_order, four below it, one in test/acme_order.
    ...Object.fromEntries(
      [
        "application.ex",
        "dynamic.ex",
        "errors.ex",
        "macros.ex",
        "money.ex",
        "notifier.ex",
        "order.ex",
        "priceable.ex",
        "pricing.ex",
        "promo#2024.ex",
        "repo.ex",
        "reporting.ex",
        "stock.ex",
        "two_modules.ex",
      ].map((name) => file(ACME, `lib/acme_order/${name}`)),
    ),
    ...Object.fromEntries([file("ex:lib%2Facme_order%2Flegacy#dir", "lib/acme_order/legacy/atom_module.ex")]),
    ...Object.fromEntries([
      file("ex:lib%2Facme_order%2Fpricing#dir", "lib/acme_order/pricing/premium.ex"),
      file("ex:lib%2Facme_order%2Fpricing#dir", "lib/acme_order/pricing/standard.ex"),
      file("ex:lib%2Facme_order%2Fschema#dir", "lib/acme_order/schema/line.ex"),
      file("ex:test%2Facme_order#dir", "test/acme_order/order_test.exs"),
    ]),
    // The one file at the root.
    "ex:mix.exs": {},
  };
  const DIRECTORIES = Object.keys(EXPECTED).filter((id) => id.endsWith("#dir"));

  it("derives 7 directory districts and 20 file districts by hand, and the stubs stand apart", () => {
    expect(DIRECTORIES).toHaveLength(7);
    expect(Object.keys(EXPECTED).length - DIRECTORIES.length).toBe(20);
    const city = buildCity(elixirGraph());
    expect(city.districts.filter((d) => d.isStub).map((d) => d.id).sort()).toEqual(["ex:<deps>", "ex:<otp>"]);
    expect(city.districts.some((d) => d.id === "ex:config#dir")).toBe(false);
  });

  itNestsDistrictsByDirectory(elixirModel, graphOfElixir, EXPECTED, DIRECTORIES);
});
