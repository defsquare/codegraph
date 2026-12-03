import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readModelFileSync, type EntityId } from "@codegraph/core";

import { labelUnderDirectory } from "../src/directories.js";
import { isDirectoryModule } from "../src/fold.js";
import { buildGraph, hasTrait, type CodeGraph } from "../src/graph.js";
import { loadModels } from "../src/load.js";

/**
 * M27c (PLAN §28.4): a tree row and a district show a module written under a
 * directory by its path RELATIVE to that directory. The label is read off the
 * file table's paths (`definedIn`), never off an id or a name.
 */

const graphOf = (fixture: string): CodeGraph =>
  buildGraph(
    loadModels(readModelFileSync(fileURLToPath(new URL(`../../../fixtures/${fixture}/expected/model.jsonl`, import.meta.url))), {
      sources: [`fixtures/${fixture}`],
    }).union,
  );

const typescript = graphOf("typescript");

/** The one module of the fixture with this name. */
function moduleNamed(graph: CodeGraph, name: string): EntityId {
  const found = [...graph.ids()].filter((id) => {
    const entity = graph.entity(id);
    return entity !== undefined && hasTrait(entity, "TModule") && (entity as { name?: string }).name === name;
  });
  expect(found, name).toHaveLength(1);
  return found[0] as EntityId;
}

describe("labelUnderDirectory", () => {
  it("names a file by what follows its directory", () => {
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "packages/order/src/order.ts"))).toBe("order.ts");
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "legacy/acme.ts"))).toBe("acme.ts");
  });

  it("names a directory by its last segment, without the row's trailing slash", () => {
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "packages/order/src"))).toBe("src");
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "packages/order"))).toBe("order");
  });

  it("gives nothing for a module under no directory: a top directory, a stub, an ambient module", () => {
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "packages"))).toBeUndefined();
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "<unresolved>"))).toBeUndefined();
    expect(labelUnderDirectory(typescript, moduleNamed(typescript, "legacy-lib"))).toBeUndefined();
  });

  it("gives nothing for what is no module", () => {
    const type = [...typescript.ids()].find((id) => {
      const entity = typescript.entity(id);
      return entity !== undefined && hasTrait(entity, "TType") && !hasTrait(entity, "TModule");
    });
    expect(type).toBeDefined();
    expect(labelUnderDirectory(typescript, type as EntityId)).toBeUndefined();
  });

  it.each(["typescript", "elixir", "python"])("labels every module that stands under a directory in fixtures/%s, and no other", (fixture) => {
    const graph = fixture === "typescript" ? typescript : graphOf(fixture);
    let labelled = 0;
    for (const id of graph.ids()) {
      const entity = graph.entity(id);
      if (entity === undefined || !hasTrait(entity, "TModule")) continue;
      const parent = graph.parentOf(id);
      const parentEntity = parent === undefined ? undefined : graph.entity(parent);
      const under = parentEntity !== undefined && isDirectoryModule(parentEntity);
      const label = labelUnderDirectory(graph, id);
      expect(label !== undefined, id).toBe(under);
      if (label !== undefined) expect(label, id).not.toContain("/");
      if (label !== undefined) labelled += 1;
    }
    expect(labelled).toBeGreaterThan(0);
  });

  it("names an Elixir file and directory by what follows their directory; a root file and a stub get nothing", () => {
    const elixir = graphOf("elixir");
    expect(labelUnderDirectory(elixir, moduleNamed(elixir, "lib/acme_order/order.ex"))).toBe("order.ex");
    expect(labelUnderDirectory(elixir, moduleNamed(elixir, "lib/acme_order/pricing"))).toBe("pricing");
    expect(labelUnderDirectory(elixir, moduleNamed(elixir, "lib"))).toBeUndefined();
    expect(labelUnderDirectory(elixir, moduleNamed(elixir, "mix.exs"))).toBeUndefined();
    expect(labelUnderDirectory(elixir, "ex:<otp>" as EntityId)).toBeUndefined();
  });

  it("names a Python package's file like its siblings; a root file and a flat stub get nothing", () => {
    const python = graphOf("python");
    expect(labelUnderDirectory(python, moduleNamed(python, "src/acme_order/orders/order.py"))).toBe("order.py");
    expect(labelUnderDirectory(python, moduleNamed(python, "src/acme_order/__init__.py"))).toBe("__init__.py");
    expect(labelUnderDirectory(python, moduleNamed(python, "src/acme_order/pricing"))).toBe("pricing");
    expect(labelUnderDirectory(python, moduleNamed(python, "src"))).toBeUndefined();
    expect(labelUnderDirectory(python, moduleNamed(python, "conftest.py"))).toBeUndefined();
    // A relative import no file answers: a stub keyed by a path below a directory, and flat.
    expect(labelUnderDirectory(python, "python:src%2Facme_order%2Fpricing%2Fmissing.py" as EntityId)).toBeUndefined();
  });

  it.each(["java", "csharp", "ruby", "unicode"])("gives nothing anywhere in fixtures/%s, which has no directory", (fixture) => {
    const graph = graphOf(fixture);
    for (const id of graph.ids()) expect(labelUnderDirectory(graph, id), id).toBeUndefined();
  });
});
