import { declaredOnly, internalOnly } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import { buildNavigator, type NavigatorModel, type NavNode } from "../src/index.js";
import { pythonGraph } from "./fixture.js";

/** Real Ruff-parser output over fixtures/python/src — the rules survive a sixth language's shapes. */
function model(options: Parameters<typeof buildNavigator>[1] = {}): NavigatorModel {
  return buildNavigator(pythonGraph(), options);
}

const byId = (built: NavigatorModel, id: string): NavNode | undefined => built.nodes.find((node) => node.id === id);

function childrenOf(built: NavigatorModel, node: NavNode | undefined, category: string): string[] {
  return (node?.children ?? [])
    .map((index) => built.nodes[index] as NavNode)
    .filter((child) => child.category === category)
    .map((child) => child.name);
}

describe("navigator over the python fixture", () => {
  it("nests every file, a module named by its path, under its directories — packages hold no submodules — with its classes below", () => {
    const built = model();
    for (const root of built.roots) expect(built.nodes[root]?.category).toBe("module");
    // MM-10 (M27e): a file is written in a directory, a module itself; the chain ends at the one directly under the root.
    const order = built.nodes.find((node) => node.name === "src/acme_order/orders/order.py");
    const chain: string[] = [];
    for (let at = order?.parent; at !== undefined; at = built.nodes[at]?.parent) chain.push(built.nodes[at]?.name ?? "?");
    expect(chain).toEqual(["src/acme_order/orders", "src/acme_order", "src"]);
    // A package is its `__init__.py`, a child of the directory like its siblings, and holds no module (PLAN §28.5).
    const pricing = built.nodes.find((node) => node.name === "src/acme_order/pricing/__init__.py");
    expect(built.nodes[pricing?.parent ?? -1]?.name).toBe("src/acme_order/pricing");
    expect(childrenOf(built, pricing, "module")).toEqual([]);
    const directory = built.nodes[pricing?.parent ?? -1];
    expect(childrenOf(built, directory, "module").sort()).toEqual(
      [
        "src/acme_order/pricing/__init__.py",
        "src/acme_order/pricing/discounts.py",
        "src/acme_order/pricing/discounts.pyi",
        "src/acme_order/pricing/rules.py",
      ].sort(),
    );
    // At the root, besides the stubs (`src/acme_order/pricing/missing.py`, a stub, among them):
    // the three top directories and conftest.py, the one file there.
    const corpusRoots = built.roots.map((index) => built.nodes[index] as NavNode).filter((node) => !node.isStub);
    expect(corpusRoots.map((node) => node.name).sort()).toEqual(["bin", "conftest.py", "src", "tests"]);
    expect(byId(built, "python:src%2Facme_order%2Fpricing%2Fmissing.py")?.parent).toBeUndefined();
    // A class written inside a class is below it.
    const type = byId(built, "python:src%2Facme_order%2Forders%2Forder.py/Order");
    expect(type?.category).toBe("type");
    expect(built.nodes[type?.parent ?? -1]?.name).toBe("src/acme_order/orders/order.py");
    expect(childrenOf(built, type, "type")).toEqual(["Line"]);
    // What the corpus does not declare: stub roots, named as the import writes them.
    expect(built.nodes.find((node) => node.name === "<builtins>")?.isStub).toBe(true);
    expect(byId(built, "python:<site>%2Fdjango.db")?.name).toBe("django.db");
    expect(byId(built, "python:<site>%2Fdjango.db")?.isStub).toBe(true);
  });

  it("lists a module's functions and variables, and a class's methods and attributes, as its members", () => {
    const built = model();
    const settings = built.nodes.find((node) => node.name === "src/acme_order/settings.py");
    expect(childrenOf(built, settings, "operation")).toEqual(["bump"]);
    expect(childrenOf(built, settings, "attribute")).toEqual(["DEBUG", "DEFAULT_CURRENCY", "HOOKS", "counter"]);
    const order = byId(built, "python:src%2Facme_order%2Forders%2Forder.py/Order");
    // A property, its setter and its deleter are three operations of one name.
    expect(childrenOf(built, order, "operation")).toEqual(["__init__", "total", "total", "total"]);
    // `self.x = …` in a method is an attribute of the class.
    expect(childrenOf(built, order, "attribute")).toEqual(["currency", "lines", "reference"]);
  });

  it("classifies the Python edge kinds into the shared role vocabulary, inferences kept apart", () => {
    const built = model();
    const roles = new Set(built.deps.map((dep) => dep.role));
    for (const role of ["import", "extends", "invokes", "reads", "typeReference", "returnType", "parameterType", "fieldType"]) {
      expect(roles, role).toContain(role);
    }
    for (const dep of built.deps) expect(["declared", "derived", "generated"]).toContain(dep.provenance);
    // `self.repository = Repository()` in `__init__` is a fact; `self.repository.save()` in
    // `run` reads an attribute only ever assigned that class: an inference, on rows of its own.
    const service = built.nodes.findIndex((node) => node.id === "python:src%2Facme_order%2Fservices.py/Service");
    const repository = built.nodes.findIndex((node) => node.id === "python:src%2Facme_order%2Frepository.py/Repository");
    const rows = built.deps.filter((dep) => dep.from === service && dep.to === repository);
    const via = (member: string) => rows.filter((row) => built.nodes[row.member ?? -1]?.name === member);
    expect(via("__init__").map((row) => row.provenance)).toEqual(["declared"]);
    expect(via("run").length).toBeGreaterThan(0);
    for (const row of via("run")) expect(row.provenance).toBe("derived");
    // A base a `namedtuple(…)` call gives: a generated row.
    const amount = built.nodes.findIndex((node) => node.id === "python:src%2Facme_order%2Fmoney.py/Amount");
    expect(built.deps.find((dep) => dep.from === amount)?.provenance).toBe("generated");
  });

  it("reads an annotation as the type of what it annotates: a parameter, a field, a return", () => {
    const built = model();
    const node = (id: string) => built.nodes.findIndex((candidate) => candidate.id === id);
    const order = node("python:src%2Facme_order%2Forders%2Forder.py/Order");
    const rows = (from: string) => built.deps.filter((dep) => dep.from === node(from) && dep.to === order);
    const memberOf = (dep: { member?: number } | undefined) => built.nodes[dep?.member ?? -1]?.name;
    // `def checkout(order: Order, …) -> Order`: a parameter type and a return type.
    const services = rows("python:src%2Facme_order%2Fservices.py");
    const parameter = services.find((dep) => dep.role === "parameterType");
    expect([memberOf(parameter), parameter?.detail]).toEqual(["checkout", "parameter #1 (order)"]);
    expect(services.filter((dep) => dep.role === "returnType").map(memberOf)).toContain("checkout");
    // A dataclass field `order: "Order"`: a field type.
    const receipt = rows("python:src%2Facme_order%2Frecords.py/Receipt").find((dep) => dep.role === "fieldType");
    expect(memberOf(receipt)).toBe("order");
  });

  it("keeps facts alone under declaredOnly and drops every stub under internalOnly", () => {
    const declared = model({ view: declaredOnly });
    for (const dep of declared.deps) expect(dep.provenance).toBe("declared");
    expect(declared.deps.length).toBeLessThan(model().deps.length);
    const internal = model({ view: internalOnly });
    for (const node of internal.nodes) expect(node.isStub, node.name).toBe(false);
    expect(internal.nodes.some((node) => node.id === "python:src%2Facme_order%2Forders%2Forder.py/Order")).toBe(true);
  });
});
