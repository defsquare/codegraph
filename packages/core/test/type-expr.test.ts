import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Entity } from "../src/entity.js";
import { unknownReferences } from "../src/integrity.js";
import { decodeModel, encodeModel, encodeModelToString } from "../src/jsonl.js";
import { SCHEMA_VERSION, parseModel, type Model } from "../src/model.js";
import { TRAITS } from "../src/traits.js";
import { TYPE_EXPR_FORMS, TypeExpr, typeExprReferences } from "../src/type-expr.js";
import { EntityRec, WIRE_TRAITS, WireTypeExpr } from "../src/wire.js";

/**
 * MM-7 (docs/model-metamodel.md, PLAN §26.2): a typed entity carries the type
 * it WRITES as a tree, ids inside as surrogates on the wire.
 */

const pkg = "java:com.acme.order";
const basket = "java:com.acme.order/Basket";
const lines = "java:com.acme.order/Basket.lines";
const line = "java:com.acme.order/OrderLine";
const stubPkg = "java:java.util";
const list = "java:java.util/List";
const map = "java:java.util/Map";

const ENTITIES = [
  { id: pkg, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "com.acme.order", definedIn: ["B.java"], isStub: false },
  {
    id: basket,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name: "Basket",
    isStub: false,
    parent: pkg,
    anchor: { file: "B.java", span: [1, 9] },
  },
  {
    id: line,
    kind: "class",
    traits: ["TNamed", "TType", "TWithInheritances", "TWithImplements", "TWithChildren", "TChildOf", "TSourceAnchor"],
    name: "OrderLine",
    isStub: false,
    parent: pkg,
    anchor: { file: "L.java", span: [1, 3] },
  },
  { id: stubPkg, kind: "package", traits: ["TNamed", "TModule", "TWithChildren"], name: "java.util", definedIn: [], isStub: true },
  { id: list, kind: "interface", traits: ["TNamed", "TType", "TChildOf"], name: "List", isStub: true, parent: stubPkg },
  { id: map, kind: "interface", traits: ["TNamed", "TType", "TChildOf"], name: "Map", isStub: true, parent: stubPkg },
];

/** `Basket.lines`, typed `List<OrderLine>` as written. */
function field(typeExpr: TypeExpr | undefined, declaredType: string | undefined = list): Record<string, unknown> {
  const entity: Record<string, unknown> = {
    id: lines,
    kind: "attribute",
    traits: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor"],
    name: "lines",
    parent: basket,
    anchor: { file: "B.java", span: [2, 2] },
  };
  if (declaredType !== undefined) entity["declaredType"] = declaredType;
  if (typeExpr !== undefined) entity["typeExpr"] = typeExpr;
  return entity;
}

const LIST_OF_LINES: TypeExpr = { k: "named", type: list, args: [{ k: "named", type: line }] };

function model(extra: Record<string, unknown>[], schemaVersion = SCHEMA_VERSION): Model {
  return {
    schemaVersion,
    lang: "java",
    extractor: { name: "test", version: "0" },
    root: "demo",
    entities: [...ENTITIES, ...extra],
    edges: [],
  } as unknown as Model;
}

const entityLine = (m: Model, symbol: string): string =>
  [...encodeModel(m)].find((text) => text.startsWith('{"t":"e"') && text.includes(`"s":"${symbol}"`))!;

describe("the value (MM-7)", () => {
  const EVERY_FORM: TypeExpr[] = [
    { k: "named", type: list, args: [{ k: "named", type: line }] },
    { k: "primitive", name: "long" },
    { k: "array", of: { k: "primitive", name: "int" } },
    { k: "nullable", of: { k: "named", type: line } },
    { k: "function", params: [{ k: "variable", name: "T" }], returns: { k: "primitive", name: "boolean" } },
    { k: "union", of: [{ k: "named", type: line }, { k: "primitive", name: "null" }] },
    { k: "variable", name: "T" },
    { k: "literal", value: { k: "string", v: "acquis" } },
    { k: "unevaluated", source: "? extends Number" },
  ];

  it("is a closed tagged union of exactly the nine forms of PLAN §26.2 and MM-11", () => {
    expect([...TYPE_EXPR_FORMS]).toEqual(["named", "primitive", "array", "nullable", "function", "union", "variable", "literal", "unevaluated"]);
    expect(EVERY_FORM.map((expr) => expr.k)).toEqual([...TYPE_EXPR_FORMS]);
    for (const expr of EVERY_FORM) expect(TypeExpr.safeParse(expr).success, expr.k).toBe(true);
    expect(TypeExpr.safeParse({ k: "wildcard", bound: "Number" }).success).toBe(false);
  });

  it("keeps each form canonical: no empty argument list, no one-member union, no empty word", () => {
    expect(TypeExpr.safeParse({ k: "named", type: list }).success).toBe(true);
    expect(TypeExpr.safeParse({ k: "named", type: list, args: [] }).success).toBe(false);
    expect(TypeExpr.safeParse({ k: "union", of: [{ k: "variable", name: "T" }] }).success).toBe(false);
    expect(TypeExpr.safeParse({ k: "primitive", name: "" }).success).toBe(false);
    expect(TypeExpr.safeParse({ k: "variable", name: "" }).success).toBe(false);
    expect(TypeExpr.safeParse({ k: "unevaluated", source: "" }).success).toBe(false);
    // A function returning nothing writes no `returns`; one taking nothing, an empty list.
    expect(TypeExpr.safeParse({ k: "function", params: [] }).success).toBe(true);
  });

  it("writes a literal type's value as a scalar Literal: a string, canonical decimal text, a boolean (MM-11)", () => {
    for (const value of [{ k: "string", v: "" }, { k: "number", v: "-1.5" }, { k: "boolean", v: false }]) {
      expect(TypeExpr.safeParse({ k: "literal", value }).success, JSON.stringify(value)).toBe(true);
    }
    // `null` is the language's word for a type (a primitive); an enum member, a type,
    // an array or an unfolded expression is not a literal type's value.
    for (const value of [
      { k: "null" },
      { k: "enum", type: line, name: "A" },
      { k: "array", items: [] },
      { k: "unevaluated", source: "1n" },
      { k: "number", v: "0x10" },
    ]) {
      expect(TypeExpr.safeParse({ k: "literal", value }).success, JSON.stringify(value)).toBe(false);
    }
    expect(TypeExpr.safeParse({ k: "literal" }).success).toBe(false);
  });

  it("is the optional second key of TTypedEntity; declaredType is untouched", () => {
    expect(Object.keys(TRAITS.TTypedEntity.shape).sort()).toEqual(["declaredType", "typeExpr"]);
    expect(TRAITS.TTypedEntity.safeParse({}).success).toBe(true);
    expect(TRAITS.TTypedEntity.safeParse({ typeExpr: LIST_OF_LINES }).success).toBe(true);
    expect(TRAITS.TTypedEntity.safeParse({ typeExpr: { k: "named", type: 3 } }).success).toBe(false);
    expect(Entity.safeParse(field(LIST_OF_LINES)).success).toBe(true);
    expect(Entity.safeParse(field({ k: "array" } as unknown as TypeExpr)).success).toBe(false);
  });

  it("names every id inside it, in written order, with its path", () => {
    const fn: TypeExpr = {
      k: "function",
      params: [LIST_OF_LINES, { k: "array", of: { k: "nullable", of: { k: "named", type: map } } }],
      returns: { k: "union", of: [{ k: "named", type: basket }, { k: "unevaluated", source: "?" }] },
    };
    expect(typeExprReferences(fn, "x")).toEqual([
      { path: "x.params[0].type", id: list },
      { path: "x.params[0].args[0].type", id: line },
      { path: "x.params[1].of.of.type", id: map },
      { path: "x.returns.of[0].type", id: basket },
    ]);
  });
});

describe("closure reaches inside a type expression", () => {
  const missing = "java:com.acme.order/Missing";

  it("reports a dangling id at its path", () => {
    const dangling: TypeExpr = { k: "named", type: list, args: [{ k: "named", type: missing }] };
    const index = ENTITIES.length;
    expect(unknownReferences(parseModel(model([field(dangling)])))).toEqual([
      { path: `entities[${index}].typeExpr.args[0].type`, id: missing },
    ]);
    expect(unknownReferences(parseModel(model([field(LIST_OF_LINES)])))).toEqual([]);
  });

  it("makes a dangling id UNWRITABLE: the encoder has no surrogate to name it with", () => {
    const dangling: TypeExpr = { k: "array", of: { k: "named", type: missing } };
    expect(() => encodeModelToString(model([field(dangling)]))).toThrow(/typeExpr references an entity this model does not declare/);
  });

  it("makes a dangling surrogate UNREADABLE: the reader refuses it as closure", () => {
    const text = encodeModelToString(model([field(LIST_OF_LINES)]));
    const broken = text.replace(/"typeExpr":\{"k":"named","type":\d+/, '"typeExpr":{"k":"named","type":999');
    expect(broken).not.toBe(text);
    expect(() => decodeModel(broken.split("\n"))).toThrow(/typeExpr 999 resolves to no entity \(closure\)/);
  });
});

describe("the wire", () => {
  it("writes surrogates inside the tree, right after declaredType, keys in canonical order", () => {
    // Built with its keys in a scrambled order: the bytes must not care.
    const scrambled = { args: [{ type: line, k: "named" }], type: list, k: "named" } as unknown as TypeExpr;
    const text = entityLine(model([field(scrambled)]), "Basket.lines");
    expect(text).toBe(
      '{"t":"e","i":2,"k":0,"tr":[2,4,6,0,3],"m":0,"s":"Basket.lines","name":"lines","declaredType":5,' +
        '"typeExpr":{"k":"named","type":5,"args":[{"k":"named","type":3}]},"parent":1,"anchor":[0,2,2]}',
    );
    expect(EntityRec.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it("types the key on the record and on the trait, as surrogates only", () => {
    expect(Object.keys(WIRE_TRAITS.TTypedEntity.shape).sort()).toEqual(["declaredType", "typeExpr"]);
    expect(WireTypeExpr.safeParse({ k: "named", type: 3, args: [{ k: "primitive", name: "int" }] }).success).toBe(true);
    expect(WireTypeExpr.safeParse({ k: "named", type: list }).success).toBe(false);
  });

  it("writes a literal type's value with its keys in canonical order (MM-11)", () => {
    const scrambled = {
      of: [{ value: { v: "acquis", k: "string" }, k: "literal" }, { value: { v: "2", k: "number" }, k: "literal" }],
      k: "union",
    } as unknown as TypeExpr;
    const text = entityLine(model([field(scrambled, undefined)]), "Basket.lines");
    expect(text).toContain(
      '"typeExpr":{"k":"union","of":[{"k":"literal","value":{"k":"string","v":"acquis"}},{"k":"literal","value":{"k":"number","v":"2"}}]}',
    );
    expect(EntityRec.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it("round-trips every form, and an entity without one decodes without the key", () => {
    const fn: TypeExpr = {
      k: "function",
      params: [
        { k: "array", of: { k: "primitive", name: "int" } },
        { k: "variable", name: "T" },
        { k: "union", of: [{ k: "literal", value: { k: "boolean", v: true } }, { k: "literal", value: { k: "string", v: "é\"" } }] },
      ],
      returns: { k: "nullable", of: { k: "union", of: [LIST_OF_LINES, { k: "unevaluated", source: "Map<String, ?>" }] } },
    };
    const original = model([field(fn), { ...field(undefined, undefined), id: `${lines}2`, name: "lines2" }]);
    const back = decodeModel(encodeModelToString(original).split("\n"));
    const byId = new Map(back.entities.map((entity) => [entity.id, entity as Record<string, unknown>]));
    expect(byId.get(lines)!["typeExpr"]).toEqual(fn);
    expect(Object.hasOwn(byId.get(`${lines}2`)!, "typeExpr")).toBe(false);
  });
});

describe("the schema version (1.1.0 → 1.2.0, additive)", () => {
  // typeExpr arrived in 1.2.0; later, additive steps keep it (1.3.0: MM-9; 1.4.0: MM-10).
  it("is 1.2.0 or later", () => {
    const [major, minor] = SCHEMA_VERSION.split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(2);
  });

  it("still decodes a 1.1.0 and a 1.0.0 file, and keeps the version each states", () => {
    for (const version of ["1.1.0", "1.0.0"]) {
      const old = model([field(undefined)], version);
      const back = decodeModel(encodeModelToString(old).split("\n"));
      expect(back.schemaVersion).toBe(version);
      expect(back.entities).toEqual(expect.arrayContaining(old.entities.map((e) => expect.objectContaining(e))));
    }
  });

  // Every committed snapshot was written before MM-7 (1.1.0 or 1.0.0): re-encoding
  // each is the identity, so an entity with no typeExpr costs not one byte.
  const fixtures = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
  for (const lang of readdirSync(fixtures).sort()) {
    for (const name of ["model.jsonl", "model.metrics.jsonl"]) {
      const path = `${fixtures}${lang}/expected/${name}`;
      if (!existsSync(path)) continue;
      it(`re-encodes fixtures/${lang}/expected/${name} byte for byte`, () => {
        const text = readFileSync(path, "utf8");
        expect(encodeModelToString(decodeModel(text.split("\n")))).toBe(text);
      });
    }
  }
});

describe("the schema version (1.4.0 → 1.5.0, additive: MM-11)", () => {
  it("is 1.5.0 or later, the first to carry a literal type", () => {
    const [major, minor] = SCHEMA_VERSION.split(".").map(Number);
    expect(major).toBe(1);
    expect(minor).toBeGreaterThanOrEqual(5);
  });
});

describe("properties", () => {
  const pool = [basket, line, list, map] as const;
  const ids = fc.constantFrom(...pool);
  const word = fc.constantFrom("int", "T", "K", "délai", 'a"b');

  const { expr } = fc.letrec<{ expr: TypeExpr }>((tie) => ({
    expr: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      fc.record({ k: fc.constant("primitive" as const), name: word }),
      fc.record({ k: fc.constant("variable" as const), name: word }),
      fc.record({ k: fc.constant("unevaluated" as const), source: word }),
      fc
        .oneof(
          word.map((v) => ({ k: "string" as const, v })),
          fc.constantFrom("0", "-1", "2.5", "1e+21").map((v) => ({ k: "number" as const, v })),
          fc.boolean().map((v) => ({ k: "boolean" as const, v })),
        )
        .map((value): TypeExpr => ({ k: "literal", value })),
      fc
        .tuple(ids, fc.option(fc.array(tie("expr"), { minLength: 1, maxLength: 2 }), { nil: undefined }))
        .map(([type, args]): TypeExpr => (args === undefined ? { k: "named", type } : { k: "named", type, args })),
      tie("expr").map((of): TypeExpr => ({ k: "array", of })),
      tie("expr").map((of): TypeExpr => ({ k: "nullable", of })),
      fc
        .tuple(fc.array(tie("expr"), { maxLength: 2 }), fc.option(tie("expr"), { nil: undefined }))
        .map(([params, returns]): TypeExpr => (returns === undefined ? { k: "function", params } : { k: "function", params, returns })),
      fc.array(tie("expr"), { minLength: 2, maxLength: 3 }).map((of): TypeExpr => ({ k: "union", of })),
    ),
  }));

  it("every generated expression is a valid TypeExpr, its references drawn from the pool", () => {
    fc.assert(
      fc.property(expr, (value) => {
        expect(TypeExpr.safeParse(value).success).toBe(true);
        for (const ref of typeExprReferences(value)) expect(pool).toContain(ref.id);
      }),
    );
  });

  it("decode ∘ encode is the identity on a model carrying type expressions, and encode is its fixed point", () => {
    fc.assert(
      fc.property(fc.array(fc.option(expr, { nil: undefined }), { minLength: 1, maxLength: 4 }), (exprs) => {
        const fields: Record<string, unknown>[] = exprs.map((value, index) => ({ ...field(value, index % 2 === 0 ? list : undefined), id: `${lines}${index}`, name: `f${index}` }));
        for (const entity of fields) if (entity["typeExpr"] === undefined) delete entity["typeExpr"];
        const original = parseModel(model(fields));
        const text = encodeModelToString(original);
        const back = decodeModel(text.split("\n"));
        const sorted = (m: Model) => [...m.entities].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(sorted(back)).toEqual(sorted(original));
        expect(encodeModelToString(back)).toBe(text);
        expect(unknownReferences(back)).toEqual([]);
      }),
    );
  });
});
