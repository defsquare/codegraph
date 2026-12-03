import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ModelDecoder, decodeModel, encodeModel, encodeModelToString, JsonlError } from "../src/jsonl.js";
import { readModelFileSync } from "../src/jsonl-file.js";
import { SCHEMA_VERSION, parseModel, type Model } from "../src/model.js";
import { HeaderRec } from "../src/wire.js";

/**
 * The JSONL interchange (docs/model-encoding.md §2). The tests that matter are
 * the ones about LOSS: what a round trip must preserve, what it must drop on
 * purpose, and which malformed files must be refused rather than half-read.
 */

const fixture = fileURLToPath(new URL("../../../fixtures/java/expected/model.jsonl", import.meta.url));

/** The real extractor output — 166 entities of genuinely awkward Java. */
function loadFixture(): Model {
  return parseModel(readModelFileSync(fixture));
}

/** A v1-era model: the same entities, with the `children` key put back on. */
function withChildren(model: Model): Model {
  const childrenOf = new Map<string, string[]>();
  for (const entity of model.entities) {
    const parent = (entity as Record<string, unknown>)["parent"];
    if (typeof parent === "string") {
      childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), entity.id]);
    }
  }
  return {
    ...model,
    entities: model.entities.map((entity) =>
      entity.traits.includes("TWithChildren")
        ? ({ ...entity, children: childrenOf.get(entity.id) ?? [] } as typeof entity)
        : entity,
    ),
  };
}

function byId(model: Model): Map<string, unknown> {
  return new Map(model.entities.map((entity) => [entity.id, entity]));
}

function lines(model: Model): string[] {
  return [...encodeModel(model)];
}

describe("round trip on the real fixture corpus", () => {
  const model = loadFixture();
  const text = encodeModelToString(model);
  const back = decodeModel(text.split("\n"));

  it("preserves every entity, key for key", () => {
    const before = byId(model);
    const after = byId(back);
    expect(after.size).toBe(before.size);
    for (const [id, entity] of before) expect(after.get(id)).toEqual(entity);
  });

  it("preserves every edge", () => {
    const key = (edge: unknown): string => JSON.stringify(edge);
    expect(back.edges.map(key).sort()).toEqual(model.edges.map(key).sort());
  });

  it("preserves the header facts", () => {
    expect(back.schemaVersion).toBe(model.schemaVersion);
    expect(back.lang).toBe(model.lang);
    expect(back.root).toBe(model.root);
    expect(back.extractor).toEqual(model.extractor);
  });

  /**
   * The claim the whole format rests on: identity travels as `(m, s, d)`, so
   * not one rendered id string is written to the file.
   */
  it("contains no rendered id anywhere in the file", () => {
    for (const entity of model.entities) expect(text).not.toContain(entity.id);
  });

  /**
   * MM-2: `children` is the exact inverse of `parent`. A v1-era model carrying
   * it is not carrying an extension — the key is DROPPED, or the format would
   * re-serialize the very index it removed.
   */
  it("drops `children` — the inverse of `parent` (MM-2)", () => {
    const v1 = withChildren(model);
    expect(v1.entities.filter((e) => "children" in (e as object)).length).toBeGreaterThan(0);

    const encoded = encodeModelToString(v1);
    expect(encoded).not.toContain('"children"');
    const decoded = decodeModel(encoded.split("\n"));
    for (const entity of decoded.entities) expect(entity).not.toHaveProperty("children");
    // The trait itself stays: it says "this is a container".
    expect(decoded.entities.some((e) => e.traits.includes("TWithChildren"))).toBe(true);
    // And nothing else changed: dropping a derived key is not losing data.
    expect(decoded.entities.map((e) => e.id)).toEqual(back.entities.map((e) => e.id));
  });

  it("is smaller than the same model as one JSON document", () => {
    expect(text.length).toBeLessThan(JSON.stringify(model).length);
  });

  it("is byte-identical across runs", () => {
    expect(encodeModelToString(model)).toBe(text);
  });

  it("is byte-identical however the extractor happened to order its output", () => {
    const shuffled: Model = {
      ...model,
      entities: [...model.entities].reverse(),
      edges: [...model.edges].reverse(),
    };
    expect(encodeModelToString(shuffled)).toBe(text);
  });
});

/**
 * Measures (M10b, METAMODEL §3.8). The map is data — no ids, no paths — so the
 * only wire questions are the two that make a file diffable: does it come back
 * exactly, and is its ORDER canonical whatever order the extractor measured in.
 */
describe("a measure map on the wire", () => {
  function measured(metrics: Record<string, number>): Model {
    const model = loadFixture();
    const [first, ...rest] = model.entities;
    const entity = {
      ...(first as object),
      traits: [...(first as { traits: string[] }).traits, "TMetrics"],
      metrics,
    } as unknown as (typeof model.entities)[number];
    return { ...model, entities: [entity, ...rest] };
  }

  it("round-trips verbatim, empty map included", () => {
    for (const metrics of [{ sloc: 42, cyclomatic: 7 }, { "acme:halstead": 3.5 }, {}]) {
      const back = decodeModel(encodeModelToString(measured(metrics)).split("\n"));
      const entity = back.entities.find((candidate) => candidate.traits.includes("TMetrics"));
      expect((entity as unknown as { metrics: unknown }).metrics).toEqual(metrics);
    }
  });

  it("writes its keys sorted, so two runs that measured the same thing agree", () => {
    const forwards = encodeModelToString(measured({ cyclomatic: 7, sloc: 42 }));
    const backwards = encodeModelToString(measured({ sloc: 42, cyclomatic: 7 }));
    expect(forwards).toBe(backwards);
    expect(forwards).toContain('"metrics":{"cyclomatic":7,"sloc":42}');
  });

  it("refuses a value that is not a measurement", () => {
    for (const bad of [{ sloc: "42" }, { sloc: null }] as unknown as Record<string, number>[]) {
      expect(() => decodeModel(encodeModelToString(measured(bad)).split("\n"))).toThrow();
    }
  });
});

/**
 * Values on the wire (M10c, §1.6). The claim that matters is the one the
 * ENCODING makes: an id inside a value is a surrogate like any other, so
 * closure reaches into a value tree without anyone checking it afterwards.
 */
describe("a value on the wire", () => {
  const module = "java:com.acme.order";
  const audited = "java:com.acme.order/Audited";
  const money = "java:com.acme.order/Money";

  /** A tiny closed model: a module, an annotation type, a type, one constant. */
  function valued(value: unknown, args: unknown[]): Model {
    return {
      schemaVersion: SCHEMA_VERSION,
      lang: "java",
      extractor: { name: "test", version: "0" },
      root: "demo",
      entities: [
        {
          id: module,
          kind: "package",
          traits: ["TNamed", "TModule", "TWithChildren"],
          name: "com.acme.order",
          definedIn: ["A.java"],
          isStub: false,
        },
        {
          id: audited,
          kind: "annotation",
          traits: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"],
          name: "Audited",
          isStub: false,
          parent: module,
          anchor: { file: "A.java", span: [1, 3] },
        },
        {
          id: money,
          kind: "class",
          traits: [
            "TNamed", "TType", "TWithInheritances", "TWithImplements",
            "TWithChildren", "TChildOf", "TSourceAnchor",
          ],
          name: "Money",
          isStub: false,
          parent: module,
          anchor: { file: "A.java", span: [5, 9] },
        },
        {
          id: `${money}.LIMIT`,
          kind: "attribute",
          traits: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor", "TWithValue"],
          name: "LIMIT",
          parent: money,
          anchor: { file: "A.java", span: [6, 6] },
          value,
        },
      ],
      edges: [
        {
          edge: "annotationUse",
          from: money,
          to: audited,
          provenance: "declared",
          anchor: { file: "A.java", span: [4, 4] },
          arguments: args,
        },
      ],
    } as unknown as Model;
  }

  it("round-trips a value tree, ids and written order intact", () => {
    const value = {
      k: "array",
      items: [
        { k: "type", type: money },
        { k: "enum", type: audited, name: "RUNTIME" },
        { k: "number", v: "9223372036854775807" },
      ],
    };
    const args = [
      { name: "value", value: { k: "string", v: "monthly" } },
      { name: "on", value: { k: "type", type: money } },
    ];
    const back = decodeModel(encodeModelToString(valued(value, args)).split("\n"));
    const constant = back.entities.find((entity) => entity.traits.includes("TWithValue"));
    expect((constant as unknown as { value: unknown }).value).toEqual(value);
    expect((back.edges[0] as unknown as { arguments: unknown }).arguments).toEqual(args);
  });

  it("writes every id inside a value as a surrogate — no rendered id survives", () => {
    const text = encodeModelToString(
      valued({ k: "type", type: money }, [{ name: "value", value: { k: "type", type: audited } }]),
    );
    expect(text).not.toContain(money);
    expect(text).not.toContain(audited);
    // The value line names the type by its surrogate (Money is entity 3 of 4).
    expect(text).toContain('"value":{"k":"type","type":');
  });

  it("cannot express a value pointing at an entity the model does not declare", () => {
    expect(() =>
      encodeModelToString(valued({ k: "type", type: "java:elsewhere/Ghost" }, [])),
    ).toThrow(/references an entity this model does not declare/);
    expect(() =>
      encodeModelToString(
        valued({ k: "null" }, [{ name: "value", value: { k: "enum", type: "java:elsewhere/Ghost", name: "X" } }]),
      ),
    ).toThrow(/references an entity this model does not declare/);
  });

  it("omits an empty argument list and restores it — the edge kind vouches for the key", () => {
    const text = encodeModelToString(valued({ k: "null" }, []));
    expect(text).not.toContain('"arguments"');
    const back = decodeModel(text.split("\n"));
    expect((back.edges[0] as unknown as { arguments: unknown }).arguments).toEqual([]);
  });
});

describe("repository provenance rides in the header (M10a)", () => {
  const repository = {
    remote: "https://github.com/google/gson",
    commit: "4b9d4a51ea36d18a0e6e1c0bc0f3d1a8b3a5f0c1",
    root: "gson/src/main/java",
  } as const;

  it("survives a round trip, verbatim", () => {
    const model: Model = { ...loadFixture(), repository };
    const back = decodeModel(encodeModelToString(model).split("\n"));
    expect(back.repository).toEqual(repository);
    expect(HeaderRec.parse(JSON.parse(lines(model)[0]!)).repository).toEqual(repository);
  });

  it("is absent from the header of a model that has none — absence is honest", () => {
    const model = loadFixture();
    expect(lines(model)[0]).not.toContain("repository");
    expect(decodeModel(encodeModelToString(model).split("\n")).repository).toBeUndefined();
  });

  it("refuses a header whose repository is not the normalized form", () => {
    const model: Model = {
      ...loadFixture(),
      // Cast: the writer trusts its input, so the refusal must come from the READER.
      repository: { ...repository, remote: "git@github.com:google/gson.git" } as never,
    };
    expect(() => decodeModel(encodeModelToString(model).split("\n"))).toThrow(/header/);
  });
});

describe("the container contract — section order and the trailer", () => {
  const model = loadFixture();

  it("emits header, files, entities, edges, eof in that order", () => {
    const tags = lines(model).map((line) => (JSON.parse(line) as { t: string }).t);
    expect(tags[0]).toBe("header");
    expect(tags.at(-1)).toBe("eof");
    const order = ["header", "f", "e", "x", "eof"];
    let at = 0;
    for (const tag of tags) {
      const rank = order.indexOf(tag);
      expect(rank).toBeGreaterThanOrEqual(at);
      at = rank;
    }
  });

  it("declares the vocabularies it uses in the header (MM-3)", () => {
    const header = HeaderRec.parse(JSON.parse(lines(model)[0]!));
    expect(header.dict.kinds).toEqual([...header.dict.kinds].sort());
    expect(header.dict.traits.length).toBeGreaterThan(0);
    expect(header.dict.provenance).toContain("declared");
  });

  it("counts what it wrote, so truncation is detectable", () => {
    const all = lines(model);
    const eof = JSON.parse(all.at(-1)!) as { counts: Record<string, number> };
    expect(eof.counts["entities"]).toBe(model.entities.length);
    expect(eof.counts["edges"]).toBe(model.edges.length);
  });

  it("refuses a file with no eof record — the writer may have been killed", () => {
    const all = lines(model);
    expect(() => decodeModel(all.slice(0, -1))).toThrow(/truncated/);
  });

  it("refuses a file whose eof disagrees with its content", () => {
    const all = lines(model);
    const withoutLastEdge = [...all.slice(0, -2), all.at(-1)!];
    expect(() => decodeModel(withoutLastEdge)).toThrow(/eof declares .* edges but the file carries/);
  });

  it("refuses a record before the header", () => {
    expect(() => decodeModel(['{"t":"f","i":0,"path":"A.java"}'])).toThrow(/record before the header/);
  });

  it("refuses a section that reopens", () => {
    const all = lines(model);
    const firstFile = all.find((line) => line.startsWith('{"t":"f"'))!;
    const scrambled = [...all.slice(0, -1), firstFile, all.at(-1)!];
    expect(() => decodeModel(scrambled)).toThrow(/after the section it belongs to closed/);
  });

  it("refuses an unknown record type rather than skipping it", () => {
    const all = lines(model);
    const withJunk = [...all.slice(0, -1), '{"t":"ts","x":1}', all.at(-1)!];
    expect(() => decodeModel(withJunk)).toThrow(/unknown record type/);
  });

  it("names the line a malformed record is on", () => {
    const all = lines(model);
    const broken = [...all.slice(0, 2), "{not json", ...all.slice(2)];
    expect(() => decodeModel(broken)).toThrow(/line 3: not JSON/);
  });

  it("ignores blank lines", () => {
    const all = lines(model);
    expect(decodeModel([...all, "", "  "]).entities.length).toBe(model.entities.length);
  });
});

describe("references are surrogates, and closure is checked as they resolve", () => {
  const model = loadFixture();

  it("refuses an edge pointing past the last entity", () => {
    const all = lines(model);
    const at = all.findIndex((line) => line.startsWith('{"t":"x"'));
    const edge = JSON.parse(all[at]!) as Record<string, unknown>;
    edge["o"] = model.entities.length + 5;
    const broken = [...all.slice(0, at), JSON.stringify(edge), ...all.slice(at + 1)];
    expect(() => decodeModel(broken)).toThrow(/closure/);
  });

  it("refuses an entity whose module is declared later", () => {
    const all = lines(model);
    const at = all.findIndex((line) => line.startsWith('{"t":"e"'));
    const entity = JSON.parse(all[at]!) as Record<string, unknown>;
    entity["m"] = model.entities.length - 1;
    const broken = [...all.slice(0, at), JSON.stringify(entity), ...all.slice(at + 1)];
    expect(() => decodeModel(broken)).toThrow(/declared later/);
  });

  it("refuses an out-of-order surrogate", () => {
    const all = lines(model);
    const at = all.findIndex((line) => line.startsWith('{"t":"e"'));
    const entity = JSON.parse(all[at]!) as Record<string, unknown>;
    entity["i"] = 7;
    const broken = [...all.slice(0, at), JSON.stringify(entity), ...all.slice(at + 1)];
    expect(() => decodeModel(broken)).toThrow(/out of order/);
  });

  it("refuses a dictionary index the header never declared", () => {
    const all = lines(model);
    const at = all.findIndex((line) => line.startsWith('{"t":"x"'));
    const edge = JSON.parse(all[at]!) as Record<string, unknown>;
    edge["k"] = 99;
    const broken = [...all.slice(0, at), JSON.stringify(edge), ...all.slice(at + 1)];
    expect(() => decodeModel(broken)).toThrow(/not in the header dictionary/);
  });
});

describe("what the encoder refuses to write", () => {
  const base = {
    schemaVersion: SCHEMA_VERSION,
    lang: "demo",
    extractor: { name: "test", version: "0" },
    root: "/corpus",
  };
  const moduleEntity = {
    id: "demo:m",
    kind: "package",
    traits: ["TNamed", "TModule"],
    name: "m",
    definedIn: [],
    isStub: false,
  };

  it("refuses two entities claiming one natural key", () => {
    const model = parseModel({
      ...base,
      entities: [moduleEntity, { id: "demo:m/A", kind: "class", traits: [] }, { id: "demo:m/A", kind: "class", traits: [] }],
      edges: [],
    });
    expect(() => encodeModelToString(model)).toThrow(/duplicate natural key: demo:m\/A/);
  });

  it("refuses an entity whose module no entity declares", () => {
    const model = parseModel({
      ...base,
      entities: [{ id: "demo:orphan/A", kind: "class", traits: [] }],
      edges: [],
    });
    expect(() => encodeModelToString(model)).toThrow(/declares no module entity/);
  });

  it("refuses an edge to an entity the model does not declare", () => {
    const model = parseModel({
      ...base,
      entities: [moduleEntity, { id: "demo:m/A", kind: "class", traits: [] }],
      edges: [
        {
          edge: "invocation",
          from: "demo:m/A",
          to: "demo:m/Nowhere",
          provenance: "declared",
          anchor: { file: "A.java", span: [1, 1] },
        },
      ],
    });
    expect(() => encodeModelToString(model)).toThrow(/references an entity this model does not declare/);
  });
});

describe("a module names itself, which is what makes every reference an int", () => {
  const model = parseModel({
    schemaVersion: SCHEMA_VERSION,
    lang: "demo",
    extractor: { name: "test", version: "0" },
    root: "/corpus",
    entities: [
      { id: "demo:a.b", kind: "package", traits: ["TNamed", "TModule"], name: "b", definedIn: ["A.java"], isStub: false },
      { id: "demo:a.b/T", kind: "class", traits: ["TNamed", "TChildOf"], name: "T", parent: "demo:a.b" },
      { id: "demo:a.b/T.m(int)", kind: "method", traits: ["TNamed", "TChildOf"], name: "m", parent: "demo:a.b/T" },
      { id: "demo:a.b/T#A.java:9", kind: "lambda", traits: ["TChildOf"], parent: "demo:a.b/T.m(int)" },
    ],
    edges: [],
  });
  const records = lines(model).map((line) => JSON.parse(line) as Record<string, unknown>);
  const entities = records.filter((record) => record["t"] === "e");

  it("writes the module's own path in its symbol slot, pointing at itself", () => {
    expect(entities[0]).toMatchObject({ i: 0, m: 0, s: "a.b" });
  });

  it("writes members as a symbol under their module's surrogate", () => {
    expect(entities[1]).toMatchObject({ i: 1, m: 0, s: "T" });
    expect(entities[3]).toMatchObject({ m: 0, s: "T.m(int)" });
  });

  // Canonical order puts the bare symbol before any disambiguated form of it,
  // so the lambda `T#A.java:9` sorts between `T` and `T.m(int)`.
  it("keeps the anonymous-entity disambiguator separate from the symbol", () => {
    expect(entities[2]).toMatchObject({ m: 0, s: "T", d: "A.java:9" });
  });

  it("rebuilds every rendered id exactly", () => {
    expect(decodeModel(lines(model)).entities.map((e) => e.id)).toEqual([
      "demo:a.b",
      "demo:a.b/T",
      "demo:a.b/T#A.java:9",
      "demo:a.b/T.m(int)",
    ]);
  });
});

describe("an entity attached straight to its module", () => {
  /**
   * Empty symbol plus a disambiguator — a top-level lambda in a language that
   * has them. The module test cannot be "empty symbol" alone, or this entity
   * would shadow the real module and inherit its path.
   */
  const model = parseModel({
    schemaVersion: SCHEMA_VERSION,
    lang: "demo",
    extractor: { name: "test", version: "0" },
    root: "/corpus",
    entities: [
      { id: "demo:a.b", kind: "package", traits: ["TModule"], definedIn: [], isStub: false },
      { id: "demo:a.b#A.demo:3", kind: "lambda", traits: [] },
    ],
    edges: [],
  });

  it("round-trips without stealing the module's path", () => {
    const records = lines(model).map((line) => JSON.parse(line) as Record<string, unknown>);
    const entities = records.filter((record) => record["t"] === "e");
    expect(entities[0]).toMatchObject({ i: 0, m: 0, s: "a.b" });
    expect(entities[1]).toMatchObject({ i: 1, m: 0, s: "", d: "A.demo:3" });
    expect(decodeModel(lines(model)).entities.map((e) => e.id)).toEqual([
      "demo:a.b",
      "demo:a.b#A.demo:3",
    ]);
  });
});

describe("a module with a disambiguator — a directory (MM-10)", () => {
  /**
   * PLAN §28.7: a directory and a stub share the path `assets` (an unresolved
   * `import "assets"`), and a nameless top-level function of a file below it
   * has the same empty-symbol, disambiguated shape as the directory. Each module
   * names itself; the function's module stays its file.
   */
  const model = parseModel({
    schemaVersion: SCHEMA_VERSION,
    lang: "ts",
    extractor: { name: "test", version: "0" },
    root: "/corpus",
    entities: [
      { id: "ts:assets", kind: "module", traits: ["TNamed", "TModule", "TWithChildren"], name: "assets", definedIn: [], isStub: true },
      {
        id: "ts:assets#dir",
        kind: "directory",
        traits: ["TNamed", "TModule", "TWithChildren"],
        name: "assets",
        definedIn: ["assets/"],
        isStub: false,
      },
      {
        id: "ts:assets%2Flogo.ts",
        kind: "module",
        traits: ["TNamed", "TModule", "TWithChildren", "TChildOf"],
        name: "assets/logo.ts",
        definedIn: ["assets/logo.ts"],
        isStub: false,
        parent: "ts:assets#dir",
      },
      {
        id: "ts:assets%2Flogo.ts#12:3",
        kind: "arrowFunction",
        traits: ["TChildOf", "TSourceAnchor"],
        parent: "ts:assets%2Flogo.ts",
        anchor: { file: "assets/logo.ts", span: [12, 14] },
      },
    ],
    edges: [],
  });
  const entities = (): Record<string, unknown>[] =>
    lines(model)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record["t"] === "e");

  it("round-trips the stub, the directory, the file and the nameless function", () => {
    expect(decodeModel(lines(model))).toEqual(model);
  });

  it("writes each of the three modules pointing at itself", () => {
    const [stub, directory, file] = entities();
    expect(stub).toMatchObject({ i: 0, m: 0, s: "assets" });
    expect(directory).toMatchObject({ i: 1, m: 1, s: "assets", d: "dir" });
    expect(file).toMatchObject({ i: 2, m: 2, s: "assets%2Flogo.ts", parent: 1 });
  });

  it("files the nameless function under its file, never under a module of its own", () => {
    expect(entities()[3]).toMatchObject({ i: 3, m: 2, s: "", d: "12:3" });
  });

  it("writes a directory with no stub beside it", () => {
    const alone = { ...model, entities: model.entities.filter((entity) => entity.id !== "ts:assets") };
    expect(decodeModel(lines(alone))).toEqual(alone);
  });

  it("refuses a keyed entity whose path only a directory holds", () => {
    const keyed = {
      ...model,
      entities: [...model.entities.filter((entity) => entity.id !== "ts:assets"), { id: "ts:assets/x", kind: "variable", traits: [] }],
    };
    expect(() => encodeModelToString(keyed)).toThrow(/declares no module entity/);
  });
});

describe("extension keys", () => {
  it("carries a key no trait contributes through the round trip", () => {
    const model = parseModel({
      schemaVersion: SCHEMA_VERSION,
      lang: "demo",
      extractor: { name: "test", version: "0" },
      root: "/corpus",
      entities: [
        { id: "demo:m", kind: "package", traits: ["TModule"], definedIn: [], isStub: false },
        { id: "demo:m/A", kind: "class", traits: [], vendorFlag: "keep me" },
      ],
      edges: [],
    });
    const back = decodeModel(lines(model));
    expect(back.entities.find((e) => e.id === "demo:m/A")).toHaveProperty("vendorFlag", "keep me");
  });
});

describe("the incremental decoder", () => {
  it("refuses to be finished twice", () => {
    const decoder = new ModelDecoder();
    for (const line of lines(loadFixture())) decoder.push(line);
    decoder.finish();
    expect(() => decoder.finish()).toThrow(/already called/);
  });

  it("exposes the natural keys it decoded, by surrogate", () => {
    const decoder = new ModelDecoder();
    for (const line of lines(loadFixture())) decoder.push(line);
    const model = decoder.finish();
    expect(decoder.keys.length).toBe(model.entities.length);
    expect(decoder.keys[0]!.lang).toBe("java");
  });

  it("reports an empty file as such", () => {
    expect(() => new ModelDecoder().finish()).toThrow(JsonlError);
    expect(() => new ModelDecoder().finish()).toThrow(/empty file/);
  });
});
