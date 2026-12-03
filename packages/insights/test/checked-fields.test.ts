import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadSqlite } from "@codegraph/analyzer";
import { CHECKS_METADATA, checkBlock, nothingShown, type Shown } from "../src/checks.js";
import {
  EVIDENCE_RULE,
  WALK_DEFINITION_KIND,
  WalkDefinitionError,
  compileDefinition,
  definitionDigest,
  definitionToJson,
  parseWalkDefinition,
  type FieldDeclaration,
} from "../src/definition.js";
import { answerDigestOf, walkRecords } from "../src/format.js";
import { planRun } from "../src/plan.js";
import { renderPrompts, shownBy } from "../src/prompt.js";
import { contextPackFor } from "../src/context.js";
import { memoryBook } from "../src/records.js";
import { executeRun, type Completer, type CompletionRequest } from "../src/run.js";
import { BASE_LEVELS, INSIGHTS_GENERATOR, PROMPT_VERSION, WALK_RECORDS_KIND, strictJsonSchema, type WalkRecord, type WalkRecordsHeader } from "../src/schema.js";
import { resolveSelection } from "../src/selection.js";
import { decodeRecords, encodeRecordsToString } from "../src/sidecar.js";
import { shownLine } from "../src/source.js";
import type { SourceSlice } from "../src/source.js";
import { sqliteInsightsStore } from "../src/store-sqlite.js";
import { RUN_OPTIONS, WALK_OPTIONS, fieldNameArb, javaWalk, unitIdOf, valueArb } from "./definition-fixture.js";

/**
 * CHECKED FIELDS (PLAN.md §25.4, M24d): `anchor` and `entity` in the closed
 * grammar, checked in `keep` against what the prompt showed — a list item that
 * fails is dropped, a block field that fails is nulled, the record's metadata
 * counts both — and a definition that uses neither keeps every byte it had.
 */

const K = { kind: WALK_DEFINITION_KIND } as const;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const systemsDigest = (json: unknown): string => {
  const compiled = compileDefinition(parseWalkDefinition(json));
  return sha256(BASE_LEVELS.flatMap((level) => [compiled.system(level, "block"), compiled.system(level, "scc")]).join("\u0000"));
};

/** Two definitions from before M24d, with what they digested to on the build before it (measured, then pinned). */
const BEFORE = [
  {
    json: K,
    digest: "7bc5c9432192d21238160c9afc414e9d16ee48cbb28b66dc7afc0ccee8818304",
    answer: "dfe8791e5af07710628167f9486a504d68fda8606a8a4bc64815d629d88414eb",
    systems: "9e1ca5bb83eeba440ea2f548d2d435637c6576969d0a2bc8ebb805f2c6970f37",
  },
  {
    json: {
      ...K,
      name: "risk",
      answer: {
        label: "owner",
        fields: {
          operation: { owner: "string", risky: "boolean", notes: "string[]", score: { type: "number", nullable: true } },
          type: { level: { enum: ["low", "high"], nullable: true } },
          module: { area: { list: { name: "string", weight: "number", tier: { enum: ["a", "b"] } }, nullable: true } },
        },
      },
    },
    digest: "b7e8b9ef1d5515af75cf94aeec0021326b934cee0385e9cafcfbf079b91e1d77",
    answer: "57b57bfade158900d1ede1d81c120c307763d08e81a0f20f7d8524cc2b5b8148",
    systems: "9e1ca5bb83eeba440ea2f548d2d435637c6576969d0a2bc8ebb805f2c6970f37",
  },
] as const;

describe("compatibility: a definition that uses neither checked type keeps its bytes", () => {
  it.each(BEFORE.map((b, i) => [i, b] as const))("definition %i: its digest, its answer digest, its six system messages", (_i, before) => {
    const compiled = compileDefinition(parseWalkDefinition(before.json));
    expect(definitionDigest(compiled.definition)).toBe(before.digest);
    expect(answerDigestOf(compiled.answer)).toBe(before.answer);
    expect(systemsDigest(before.json)).toBe(before.systems);
  });

  it("a checked field is another answer, so another walk: its answer digest differs, and only its level's system message moves", () => {
    const plain = { ...K, answer: { fields: { operation: { name: "string" } } } };
    const checked = { ...K, answer: { fields: { operation: { name: "string", where: { anchor: { mentions: "name" } } } } } };
    const a = compileDefinition(parseWalkDefinition(plain));
    const b = compileDefinition(parseWalkDefinition(checked));
    expect(answerDigestOf(b.answer)).not.toBe(answerDigestOf(a.answer));
    expect(b.system("operation", "block")).not.toBe(a.system("operation", "block"));
    expect(b.system("type", "block")).toBe(a.system("type", "block"));
    expect(b.system("module", "scc")).toBe(a.system("module", "scc"));
  });
});

const CHECKED = {
  ...K,
  name: "claims",
  levels: ["operation"],
  answer: {
    fields: {
      operation: {
        name: "string",
        where: { anchor: { mentions: "name" } },
        owner: "entity",
        calls: { list: { target: "entity", at: "anchor" } },
        keys: { list: { key: "string", at: { anchor: { mentions: "key" } }, note: { type: "entity", nullable: true } } },
      },
    },
  },
};

describe("the grammar: anchor and entity, as a field and as a list item", () => {
  it("parses every spelling to one resolved type; a block field is nullable, an item field as declared", () => {
    const fields = parseWalkDefinition(CHECKED).answer.fields.operation;
    const byName = new Map(fields.map((f) => [f.name, f.type]));
    expect(byName.get("where")).toEqual({ kind: "anchor", mentions: "name", nullable: true });
    expect(byName.get("owner")).toEqual({ kind: "entity", nullable: true });
    expect(byName.get("calls")).toEqual({
      kind: "list",
      nullable: false,
      fields: [
        { name: "at", type: { kind: "anchor", mentions: undefined, nullable: false } },
        { name: "target", type: { kind: "entity", nullable: false } },
      ],
    });
    for (const spelling of ["anchor", { type: "anchor" }, { type: "anchor", nullable: true }, { anchor: {} }, { anchor: {}, nullable: true }]) {
      const parsed = parseWalkDefinition({ ...K, answer: { fields: { type: { at: spelling } } } });
      expect(parsed.answer.fields.type, JSON.stringify(spelling)).toEqual([{ name: "at", type: { kind: "anchor", mentions: undefined, nullable: true } }]);
      // The canonical spelling of a block anchor says nothing of nullable: it is always so.
      expect(definitionToJson(parsed).answer, JSON.stringify(spelling)).toEqual({ fields: { operation: {}, type: { at: "anchor" }, module: {} } });
    }
  });

  it("the canonical form parses back to itself, and a mention edit moves the definition digest (not the answer digest)", () => {
    const canonical = definitionToJson(parseWalkDefinition(CHECKED));
    expect(definitionToJson(parseWalkDefinition(canonical))).toEqual(canonical);
    expect((canonical["answer"] as { fields: { operation: Record<string, unknown> } }).fields.operation).toEqual({
      calls: { list: { at: "anchor", target: "entity" } },
      keys: { list: { at: { anchor: { mentions: "key" } }, key: "string", note: { type: "entity", nullable: true } } },
      name: "string",
      owner: "entity",
      where: { anchor: { mentions: "name" } },
    });
    const unmentioned = structuredClone(CHECKED) as typeof CHECKED;
    (unmentioned.answer.fields.operation as Record<string, unknown>)["where"] = "anchor";
    const a = compileDefinition(parseWalkDefinition(CHECKED));
    const b = compileDefinition(parseWalkDefinition(unmentioned));
    expect(b.digest).not.toBe(a.digest);
    expect(answerDigestOf(b.answer)).toBe(answerDigestOf(a.answer));
    // ... but the system message names the mention, so every unit of that level is asked again.
    expect(b.system("operation", "block")).not.toBe(a.system("operation", "block"));
  });

  it("compiles an anchor to { file, line } (an integer), an entity to a string; strict, every key required", () => {
    const schema = strictJsonSchema(compileDefinition(parseWalkDefinition(CHECKED)).answer.operation);
    const properties = schema["properties"] as Record<string, unknown>;
    expect(properties["where"]).toEqual({
      anyOf: [{ type: "object", properties: { file: { type: "string" }, line: { type: "integer" } }, required: ["file", "line"], additionalProperties: false }, { type: "null" }],
    });
    expect(properties["owner"]).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect((properties["calls"] as { items: unknown }).items).toEqual({
      type: "object",
      properties: { at: { type: "object", properties: { file: { type: "string" }, line: { type: "integer" } }, required: ["file", "line"], additionalProperties: false }, target: { type: "string" } },
      required: ["at", "target"],
      additionalProperties: false,
    });
  });

  it("refuses, with the path: a block field saying nullable false, a mention of nothing or of a non-text, a checked label, an unknown anchor key", () => {
    const fault = (fields: Record<string, unknown>, label?: string): string[] => {
      try {
        parseWalkDefinition({ ...K, answer: { ...(label === undefined ? {} : { label }), fields: { operation: fields } } });
        return [];
      } catch (error) {
        if (!(error instanceof WalkDefinitionError)) throw error;
        return error.issues.map((issue) => `${issue.path}: ${issue.message}`);
      }
    };
    expect(fault({ at: { type: "anchor", nullable: false } })).toEqual([
      "answer.fields.operation.at.nullable: a checked field (anchor, entity) outside a list is nullable: it is set to null when the prompt did not show what it names, so it may not say false",
    ]);
    expect(fault({ who: { type: "entity", nullable: false } })[0]).toMatch(/^answer\.fields\.operation\.who\.nullable: /u);
    // In a list, false is the default and an item that fails is dropped: nothing to refuse.
    expect(fault({ items: { list: { at: { type: "anchor", nullable: false } } } })).toEqual([]);
    expect(fault({ at: { anchor: { mentions: "nope" } }, name: "string", kind: { enum: ["a"] } })).toEqual([
      'answer.fields.operation.at.anchor.mentions: names no sibling field ("nope"): mentions names a string or enum field of the same level; valid: kind, name',
    ]);
    expect(fault({ at: { anchor: { mentions: "count" } }, count: "number" })).toEqual([
      'answer.fields.operation.at.anchor.mentions: "count" is a number: the anchored line must hold a text, so mentions names a string or enum field; this level declares none',
    ]);
    // Inside a list, the sibling is the item's: a block field of that name does not count.
    expect(fault({ key: "string", items: { list: { at: { anchor: { mentions: "key" } } } } })).toEqual([
      'answer.fields.operation.items.list.at.anchor.mentions: names no sibling field ("key"): mentions names a string or enum field of the same list item; this item declares none',
    ]);
    expect(fault({ at: { anchor: { mention: "x" } } })).toEqual(['answer.fields.operation.at.anchor.mention: unknown key "mention"; valid keys: mentions']);
    expect(fault({ at: { anchor: "x" } })).toEqual(['answer.fields.operation.at.anchor: expected an object { "mentions"?: "field" }, got the string "x"']);
    expect(fault({ who: "entity" }, "who")).toEqual(['answer.label: "who" is a entity at operation: a label is a scalar (string, number, boolean or enum), shown beside a dependency\'s description']);
    expect(fault({ at: "anchor[]" })[0]).toMatch(/^answer\.fields\.operation\.at: unknown field type "anchor\[\]"/u);
  });

  it("the system message of a level declaring a checked field states each check, in field order; other levels keep theirs", () => {
    const compiled = compileDefinition(parseWalkDefinition(CHECKED));
    const system = compiled.system("operation", "block");
    const evidence = system.slice(system.indexOf("## Evidence\n"), system.indexOf("\n", system.indexOf(EVIDENCE_RULE)));
    expect(evidence).toBe(`## Evidence\n${EVIDENCE_RULE}`);
    const rules = system.split("\n").filter((line) => line.startsWith("- `"));
    expect(rules.map((line) => line.slice(0, line.indexOf(":"))).join(" ")).toBe("- `calls[].at` - `calls[].target` - `keys[].at` - `keys[].note` - `owner` - `where`");
    expect(rules.find((line) => line.startsWith("- `keys[].at`"))).toContain("That line must contain the text of `keys[].key`, as written.");
    expect(rules.find((line) => line.startsWith("- `where`"))).toContain("That line must contain the text of `name`, as written.");
    expect(rules.find((line) => line.startsWith("- `calls[].at`"))).not.toContain("must contain");
    expect(compiled.system("operation", "scc")).toContain("## Evidence\n");
    expect(compiled.system("type", "block")).not.toContain("## Evidence");
  });
});

// ---------------------------------------------------------------------------
// keep: the checks themselves, on a slice of known lines
// ---------------------------------------------------------------------------

const SLICE: SourceSlice = {
  file: "src/Order.java",
  span: [10, 60],
  text: ["line 10 total", "line 11 discount(int)", "// … 39 lines elided …", "line 51 place", "line 52 }"].join("\n"),
  truncated: true,
  missing: false,
  shown: [[10, 11], [51, 52]],
};
const SHOWN: Shown = { level: "operation", slices: [SLICE], ids: new Set(["java:a/Order", "java:a/Order.place()"]) };
const FIELDS: readonly FieldDeclaration[] = parseWalkDefinition(CHECKED).answer.fields.operation;
const at = (line: number, file = SLICE.file) => ({ file, line });

describe("keep checks each anchor and entity against what the prompt showed", () => {
  it("passes what was shown, keeps the block, and states the checks with no loss", () => {
    const block = {
      answer: "A.", name: "discount", where: at(11), owner: "java:a/Order",
      calls: [{ target: "java:a/Order.place()", at: at(51) }],
      keys: [{ key: "total", at: at(10), note: null }],
      description: "D.", confidence: 0.5,
    };
    const kept = checkBlock(block, FIELDS, SHOWN);
    expect(kept.block).toEqual(block);
    expect(kept.metadata).toEqual({
      [CHECKS_METADATA.dropped]: "0",
      [CHECKS_METADATA.field("calls")]: "anchor,entity",
      [CHECKS_METADATA.lost("calls")]: "0",
      [CHECKS_METADATA.field("keys")]: "anchor,entity",
      [CHECKS_METADATA.lost("keys")]: "0",
      [CHECKS_METADATA.field("owner")]: "entity",
      [CHECKS_METADATA.lost("owner")]: "0",
      [CHECKS_METADATA.field("where")]: "anchor",
      [CHECKS_METADATA.lost("where")]: "0",
      [CHECKS_METADATA.nulled]: "0",
    });
    expect(Object.keys(kept.metadata ?? {})).toEqual(Object.keys(kept.metadata ?? {}).sort());
  });

  it("nulls a block field and drops a list item that fails, and counts each", () => {
    const block = {
      answer: "A.", name: "discount",
      // A line the prompt never showed: inside the elided middle.
      where: at(30),
      // An id the prompt never wrote.
      owner: "java:nowhere/Invented",
      calls: [
        { target: "java:a/Order", at: at(52) },
        { target: "java:nowhere/Invented", at: at(52) },
        { target: "java:a/Order", at: at(52, "src/Other.java") },
        { target: "java:a/Order", at: at(9) },
      ],
      keys: [
        { key: "total", at: at(10), note: "java:a/Order" },
        // A shown line that does not mention the key: the invented name.
        { key: "subtotal", at: at(10), note: null },
        { key: "place", at: at(51), note: "java:nowhere/Invented" },
        { key: "  ", at: at(51), note: null },
      ],
      description: "D.", confidence: 0.5,
    };
    const kept = checkBlock(block, FIELDS, SHOWN);
    expect(kept.block).toEqual({
      ...block, where: null, owner: null,
      calls: [{ target: "java:a/Order", at: at(52) }],
      keys: [{ key: "total", at: at(10), note: "java:a/Order" }],
    });
    expect(kept.metadata).toMatchObject({
      [CHECKS_METADATA.dropped]: "6", [CHECKS_METADATA.nulled]: "2",
      [CHECKS_METADATA.lost("calls")]: "3", [CHECKS_METADATA.lost("keys")]: "3", [CHECKS_METADATA.lost("owner")]: "1", [CHECKS_METADATA.lost("where")]: "1",
    });
  });

  it("a mention is checked on the line itself; null claims nothing; a malformed anchor fails", () => {
    const one = (where: unknown, name: unknown) => checkBlock({ answer: "", name, where, owner: null, calls: [], keys: [], description: "", confidence: 1 }, FIELDS, SHOWN).block["where"];
    expect(one(at(11), "discount")).toEqual(at(11));
    expect(one(at(11), "discount(int)")).toEqual(at(11));
    expect(one(at(11), "Discount")).toBeNull();
    expect(one(at(10), "discount")).toBeNull();
    expect(one(at(11), "")).toBeNull();
    expect(one(null, "discount")).toBeNull();
    expect(one({ file: SLICE.file, line: 11.5 }, "discount")).toBeNull();
    // A slice of a missing file shows no line, whatever its span.
    const missing: Shown = { ...SHOWN, slices: [{ ...SLICE, missing: true, text: "", shown: [] }] };
    expect(checkBlock({ answer: "", name: "x", where: at(10), owner: null, calls: [], keys: [], description: "", confidence: 1 }, FIELDS, missing).block["where"]).toBeNull();
  });

  it("a prompt that showed nothing fails every anchor and entity; a level with no checked field is untouched and states nothing", () => {
    const block = { answer: "", name: "x", where: at(10), owner: "java:a/Order", calls: [{ target: "java:a/Order", at: at(10) }], keys: [], description: "", confidence: 1 };
    expect(checkBlock(block, FIELDS, nothingShown("operation")).block).toEqual({ ...block, where: null, owner: null, calls: [] });
    const plain = { answer: "", name: "x", description: "", confidence: 1 };
    expect(checkBlock(plain, [{ name: "name", type: { kind: "string", nullable: false } }], nothingShown("type"))).toEqual({ block: plain, metadata: undefined });
  });
});

// ---------------------------------------------------------------------------
// End to end: a fabricating completer on the Java fixture
// ---------------------------------------------------------------------------

/** The member sections of a prompt, each with the first Source heading it shows (file, first line) and that line's text. */
function sourcesOf(user: string): { file: string; first: number; last: number; text: string }[] {
  const out: { file: string; first: number; last: number; text: string }[] = [];
  const heading = /^Source \((.+):(\d+)-(\d+)(?:, middle elided)?\):$/gmu;
  for (const match of user.matchAll(heading)) {
    const after = user.slice((match.index ?? 0) + match[0].length + 1);
    const firstLine = after.split("\n")[1] ?? "";
    out.push({ file: match[1] as string, first: Number(match[2]), last: Number(match[3]), text: firstLine });
  }
  return out;
}

/** The longest identifier of a line: a name the line holds. */
const nameOn = (line: string): string | undefined => [...line.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/gu)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0];

type Case = "true" | "fabricated line" | "unmentioned" | "foreign entity";
const CASES: readonly Case[] = ["true", "fabricated line", "unmentioned", "foreign entity"];

/** What it said of each member, and what keep must leave of it. */
interface Said {
  readonly case: Case;
  readonly sent: Record<string, unknown>;
  readonly kept: Record<string, unknown>;
  readonly dropped: number;
  readonly nulled: number;
}

/** A completer that answers from the prompt's own source, true or falsified by a rotating case, and remembers which. */
function fabricating(): Completer & { said: Map<string, Said>; requests: CompletionRequest[] } {
  const said = new Map<string, Said>();
  const requests: CompletionRequest[] = [];
  let turn = 0;
  const blockFor = (member: string, user: string): Record<string, unknown> => {
    const source = sourcesOf(user)[0];
    const kase = CASES[turn++ % CASES.length] as Case;
    const name = source === undefined ? undefined : nameOn(source.text);
    const truth = source === undefined || name === undefined ? null : { file: source.file, line: source.first };
    const never = source === undefined ? { file: "Nowhere.java", line: 1 } : { file: source.file, line: source.last + 1000 };
    const where = kase === "fabricated line" ? never : truth;
    const sentName = kase === "unmentioned" ? "NoSuchNameOnThatLine" : (name ?? "none");
    const owner = kase === "foreign entity" ? "java:nowhere/Invented" : member;
    const calls = [
      { target: member, at: truth ?? never },
      { target: "java:nowhere/Invented", at: truth ?? never },
      { target: member, at: never },
    ];
    const sent = { answer: `About ${member}.`, calls, keys: [], name: sentName, owner, where, description: `D ${member}.`, confidence: 0.5 };
    const whereKept = where === null || where === never || kase === "unmentioned" ? null : where;
    const ownerKept = kase === "foreign entity" ? null : owner;
    const callsKept = truth === null ? [] : [calls[0]];
    const kept = { ...sent, where: whereKept, owner: ownerKept, calls: callsKept };
    const nulled = (where !== null && whereKept === null ? 1 : 0) + (ownerKept === null ? 1 : 0);
    said.set(member, { case: kase, sent, kept, dropped: calls.length - callsKept.length, nulled });
    return sent;
  };
  const complete = (async (request: CompletionRequest) => {
    requests.push(request);
    const id = unitIdOf(request);
    if (!request.schemaName.endsWith("_cycle")) return { json: blockFor(id, request.user), model: "fake-model", usage: { promptTokens: 10, completionTokens: 2 } };
    const members = /Return one entry per id: (.+)\.$/mu.exec(request.user)?.[1]?.split(", ") ?? [id];
    return { json: { members: members.map((member) => ({ id: member, block: blockFor(member, request.user) })) }, model: "fake-model", usage: { promptTokens: 10, completionTokens: 2 } };
  }) as Completer & { said: Map<string, Said>; requests: CompletionRequest[] };
  complete.said = said;
  complete.requests = requests;
  return complete;
}

const RUN_DEFINITION = {
  ...K,
  name: "claims",
  levels: ["operation"],
  answer: { fields: { operation: { name: "string", where: { anchor: { mentions: "name" } }, owner: "entity", calls: { list: { target: "entity", at: "anchor" } }, keys: { list: { key: "string", at: { anchor: { mentions: "key" } } } } } } },
};

async function runChecked(maxScc = RUN_OPTIONS.maxScc) {
  const { walk, base, entityEnv } = javaWalk();
  const compiled = compileDefinition(parseWalkDefinition(RUN_DEFINITION));
  const spec = compiled.spec(entityEnv);
  const env = { ...base, spec };
  const inScope = resolveSelection(compiled.selection, { ...entityEnv, spec }).inScope;
  const plan = planRun(walk, new Map(), env, { ...WALK_OPTIONS, maxScc, inScope });
  const completer = fabricating();
  const result = await executeRun(plan, env, new Map(), completer, { ...RUN_OPTIONS, maxScc }, { concurrency: 1 });
  return { walk, env, plan, result, completer };
}

describe("a run with a fabricating completer: each fabrication dropped or nulled, and counted", () => {
  it("on every operation of the Java fixture, a fabricated line, an unmentioned name and a foreign id, in turn", { timeout: 60_000 }, async () => {
    const { result, completer } = await runChecked();
    expect(result.failures).toEqual([]);
    const records = result.records as unknown as WalkRecord[];
    expect(records.length).toBe(completer.said.size);
    const seen = new Set<Case>();
    for (const record of records) {
      const said = completer.said.get(record.id);
      expect(said, record.id).toBeDefined();
      if (said === undefined) continue;
      seen.add(said.case);
      expect(record.block, `${record.id} (${said.case})`).toEqual(said.kept);
      expect(record.metadata?.[CHECKS_METADATA.dropped], record.id).toBe(String(said.dropped));
      expect(record.metadata?.[CHECKS_METADATA.nulled], record.id).toBe(String(said.nulled));
    }
    expect([...seen].sort()).toEqual([...CASES].sort());
    // The truth survives: some records keep an anchor that mentions their name, and an item.
    expect(records.some((r) => r.block["where"] !== null && (r.block["calls"] as unknown[]).length === 1)).toBe(true);
  });

  it("a cycle cut in chunks shows each prompt only its chunk's sources: what the chunk did not show fails", { timeout: 60_000 }, async () => {
    const { walk, env, plan } = await runChecked();
    const cycle = walk.units.find((unit) => unit.members.length > 1);
    expect(cycle, "the Java fixture has a cycle").toBeDefined();
    if (cycle === undefined) return;
    const pack = contextPackFor(cycle, { ...env, records: memoryBook([], env.spec), depth: 1, maxLines: 200, terms: 60 });
    const whole = renderPrompts(pack, 12);
    const chunks = renderPrompts(pack, 1);
    expect(whole).toHaveLength(1);
    expect(chunks).toHaveLength(cycle.members.length);
    let refused = 0;
    const all = shownBy(pack, whole[0] ?? { memberIds: [] });
    expect(all.slices.length).toBe(pack.members.filter((m) => m.source !== undefined && !m.source.missing).length);
    for (const chunk of chunks) {
      const shown = shownBy(pack, chunk);
      // A chunk shows its own member's source alone, but writes every member's id.
      expect(shown.slices).toEqual(pack.members.filter((m) => chunk.memberIds.includes(m.id) && m.source !== undefined && !m.source.missing).map((m) => m.source));
      for (const member of cycle.members) expect(shown.ids.has(member)).toBe(true);
      for (const slice of shown.slices) expect(chunk.user).toContain(`Source (${slice.file}:${slice.span[0]}-${slice.span[1]}`);
      // An anchor on another member's first line: shown by the whole prompt, not by this chunk (unless the two share it).
      for (const other of pack.members) {
        const slice = other.source;
        if (slice === undefined || slice.missing || slice.shown.length === 0) continue;
        const anchor = { file: slice.file, line: slice.shown[0]?.[0] ?? 0 };
        const fields: readonly FieldDeclaration[] = [{ name: "at", type: { kind: "anchor", mentions: undefined, nullable: true } }];
        const inChunk = shown.slices.some((s) => s.file === anchor.file && s.shown.some(([from, to]) => anchor.line >= from && anchor.line <= to));
        expect(checkBlock({ at: anchor }, fields, all).block["at"]).toEqual(anchor);
        expect(checkBlock({ at: anchor }, fields, shown).block["at"], `${chunk.memberIds.join()} → ${other.id}`).toEqual(inChunk ? anchor : null);
        if (!inChunk) refused += 1;
      }
    }
    expect(refused).toBeGreaterThan(0);
    expect(plan.steps.some((step) => step.unit.id === cycle.id)).toBe(true);
  });

  it("every id shownBy collects is written in the prompt, and every id in parentheses of the prompt is collected", { timeout: 60_000 }, async () => {
    const { walk, env } = await runChecked();
    const book = memoryBook([], env.spec);
    for (const unit of walk.units.slice(0, 80)) {
      const pack = contextPackFor(unit, { ...env, records: book, depth: 2, maxLines: 200, terms: 60 });
      for (const prompt of renderPrompts(pack, 12)) {
        const shown = shownBy(pack, prompt);
        for (const id of shown.ids) expect(prompt.user, `${unit.id}: ${id}`).toContain(`(${id})`);
        for (const slice of shown.slices) expect(prompt.user).toContain(`Source (${slice.file}:${slice.span[0]}-${slice.span[1]}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The side-car and the store keep a checked record's bytes
// ---------------------------------------------------------------------------

const exportOf = (store: { export(): Iterable<string> }): string => `${[...store.export()].join("\n")}\n`;

function sidecarOf(json: unknown, records: readonly WalkRecord[]) {
  const compiled = compileDefinition(parseWalkDefinition(json));
  const format = walkRecords(compiled);
  const header: WalkRecordsHeader = {
    t: "header", kind: WALK_RECORDS_KIND,
    walk: { name: compiled.name, version: compiled.version, digest: compiled.digest, answerDigest: answerDigestOf(compiled.answer) },
    generatedBy: INSIGHTS_GENERATOR, promptVersion: PROMPT_VERSION, models: { leaf: "fake-model", rollup: "fake-model" }, depth: 1,
    source: { paths: ["model.jsonl"], langs: ["java"], view: { name: "all", filters: [] } },
  };
  const eof = { t: "eof" as const, counts: { records: records.length, llm: records.length, template: 0, reused: 0, failed: 0 }, usage: { promptTokens: 1, completionTokens: 1 }, generatedAt: "2026-11-27T00:00:00.000Z" };
  return { compiled, format, sidecar: encodeRecordsToString(format, header, records, eof, []) };
}

function roundTrip(format: ReturnType<typeof walkRecords>, sidecar: string): string {
  const store = sqliteInsightsStore(loadSqlite().open(":memory:"), { format });
  try {
    store.importFile(decodeRecords(format, sidecar));
    return exportOf(store);
  } finally {
    store.close();
  }
}

describe("decode → import → export is the identity for records holding checked fields", () => {
  it("the fabricating run's own records: anchors, entities, nulls, dropped items and the checks metadata", { timeout: 60_000 }, async () => {
    const { result } = await runChecked();
    const records = result.records as unknown as WalkRecord[];
    expect(records.every((r) => r.metadata?.[CHECKS_METADATA.dropped] !== undefined)).toBe(true);
    const { format, sidecar } = sidecarOf(RUN_DEFINITION, records);
    expect(roundTrip(format, sidecar)).toBe(sidecar);
  });

  it("over generated definitions with a mention per anchor, and generated values", () => {
    // A block of one text field and anchors mentioning it, and a list whose items do the same.
    const definitionArb = fc
      .record({ text: fieldNameArb, anchors: fc.uniqueArray(fieldNameArb, { minLength: 1, maxLength: 3 }), entity: fc.boolean(), itemNullable: fc.boolean() })
      .filter(({ text, anchors }) => !anchors.includes(text) && !anchors.includes("items"))
      .map(({ text, anchors, entity, itemNullable }) => ({
        ...K,
        name: "generated",
        answer: {
          fields: {
            operation: {
              [text]: "string",
              ...Object.fromEntries(anchors.map((name) => [name, { anchor: { mentions: text } }])),
              ...(entity ? { items: { list: { key: { enum: ["a", "b"] }, at: { anchor: { mentions: "key" }, ...(itemNullable ? { nullable: true } : {}) }, who: "entity" } } } : {}),
            },
          },
        },
      }));
    const caseArb = definitionArb.chain((json) => {
      const compiled = compileDefinition(parseWalkDefinition(json));
      const fields = Object.fromEntries(compiled.definition.answer.fields.operation.map((field) => [field.name, valueArb(field.type)]));
      const block = fc.record({ answer: fc.string(), ...fields, description: fc.string(), confidence: fc.double({ noNaN: true, noDefaultInfinity: true }).map((x) => x + 0) });
      const metadata = fc.option(fc.dictionary(fc.constantFrom(CHECKS_METADATA.dropped, CHECKS_METADATA.nulled, CHECKS_METADATA.field("x")), fc.nat().map(String)), { nil: undefined });
      return fc.tuple(fc.constant(json), fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 5 }).chain((ids) =>
        fc.tuple(...ids.map((id) => fc.tuple(block, metadata).map(([b, m]) => ({ t: "i", id, level: "operation", kind: "method", origin: "llm", block: b, fingerprint: "a".repeat(64), ...(m === undefined ? {} : { metadata: m }) }) as WalkRecord))),
      ));
    });
    fc.assert(
      fc.property(caseArb, ([json, records]) => {
        const { format, sidecar } = sidecarOf(json, records);
        expect(roundTrip(format, sidecar)).toBe(sidecar);
      }),
      { numRuns: 80 },
    );
  });
});

// ---------------------------------------------------------------------------
// Numbered source: a level that declares an anchor shows each line's file number
// ---------------------------------------------------------------------------

/** A line of a numbered Source block: right-aligned number, " | ", the file's text; the elision marker has no number. */
const NUMBERED = /^( *)(\d+) \| (.*)$/u;

/** The fenced blocks after each Source heading of a prompt, with the heading's file and range. */
function sourceBlocks(user: string): { file: string; first: number; last: number; lines: string[] }[] {
  const out: { file: string; first: number; last: number; lines: string[] }[] = [];
  for (const match of user.matchAll(/^Source \((.+):(\d+)-(\d+)(?:, middle elided)?\):\n````[^\n]*\n([\s\S]*?)\n````$/gmu)) {
    out.push({ file: match[1] as string, first: Number(match[2]), last: Number(match[3]), lines: (match[4] as string).split("\n") });
  }
  return out;
}

const MIXED = {
  ...K,
  name: "numbered",
  answer: {
    fields: {
      operation: { name: "string", where: { anchor: { mentions: "name" } } },
      type: { owner: "entity", note: "string" },
      module: { keys: { list: { key: "string", at: "anchor" } } },
    },
  },
};
const PLAIN = { ...K, name: "numbered", answer: { fields: { operation: { name: "string", where: "string" }, type: { owner: "string", note: "string" }, module: { keys: { list: { key: "string", at: "string" } } } } } };

function promptsOf(json: unknown, maxLines = 200) {
  const { walk, base, entityEnv } = javaWalk();
  const spec = compileDefinition(parseWalkDefinition(json)).spec(entityEnv);
  const env = { ...base, spec, records: memoryBook([], spec), depth: 1, maxLines, terms: 60 };
  return walk.units.map((unit) => ({ unit, prompts: renderPrompts(contextPackFor(unit, env), 12), pack: contextPackFor(unit, env) }));
}

describe("a level declaring an anchor numbers its source lines; every other level keeps its bytes", () => {
  it("each shown line carries its file line number, right-aligned, and its text is the file's; the Evidence says line is that number", () => {
    let checked = 0;
    for (const { unit, prompts, pack } of promptsOf(MIXED)) {
      if (unit.level !== "operation") continue;
      for (const prompt of prompts) {
        expect(prompt.system).toContain("`line` the number printed before that line in its Source block");
        expect(prompt.system).not.toMatch(/count/iu);
        for (const block of sourceBlocks(prompt.user)) {
          const slice = pack.members.find((m) => m.source?.file === block.file && m.source.span[0] === block.first)?.source;
          expect(slice, block.file).toBeDefined();
          if (slice === undefined) continue;
          const width = String(Math.max(...slice.shown.map(([, to]) => to))).length;
          const numbered = block.lines.map((line) => NUMBERED.exec(line)).filter((m) => m !== null);
          expect(numbered.length).toBe(slice.shown.reduce((n, [from, to]) => n + to - from + 1, 0));
          for (const m of numbered) {
            expect((m[1] as string).length + (m[2] as string).length).toBe(width);
            expect(m[3]).toBe(shownLine(slice, Number(m[2])));
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("an elided slice keeps its marker, unnumbered, and the numbering resumes at the real line", () => {
    let elided = 0;
    for (const { unit, prompts, pack } of promptsOf(MIXED, 8)) {
      if (unit.level !== "operation") continue;
      for (const prompt of prompts) {
        for (const block of sourceBlocks(prompt.user)) {
          const slice = pack.members.find((m) => m.source?.file === block.file && m.source.span[0] === block.first)?.source;
          if (slice === undefined || !slice.truncated) continue;
          elided += 1;
          const width = String(Math.max(...slice.shown.map(([, to]) => to))).length;
          const [[, headEnd], [tailStart]] = slice.shown as [[number, number], [number, number]];
          const at = block.lines.findIndex((line) => line.includes("lines elided"));
          expect(block.lines[at]).toMatch(new RegExp(`^ {${width}} \\| // … \\d+ lines elided …$`, "u"));
          expect(NUMBERED.exec(block.lines[at - 1] ?? "")?.[2]).toBe(String(headEnd));
          expect(NUMBERED.exec(block.lines[at + 1] ?? "")?.[2]).toBe(String(tailStart));
        }
      }
    }
    expect(elided).toBeGreaterThan(0);
  });

  it("a level with no anchor (an entity-only level, a plain level) renders exactly what the same definition without checked fields renders", () => {
    const mixed = promptsOf(MIXED);
    const plain = promptsOf(PLAIN);
    let compared = 0;
    mixed.forEach(({ unit, prompts }, i) => {
      if (unit.level !== "type") return;
      expect(prompts.map((p) => p.user), unit.id).toEqual((plain[i]?.prompts ?? []).map((p) => p.user));
      compared += 1;
    });
    expect(compared).toBeGreaterThan(0);
    // An entity-only level shows no numbered line.
    for (const { unit, prompts } of mixed) if (unit.level === "type") for (const p of prompts) for (const b of sourceBlocks(p.user)) expect(b.lines.some((l) => NUMBERED.test(l))).toBe(false);
  });

  it("a mention reads the file's line, never its number: a key named after the line number does not pass", () => {
    const slice: SourceSlice = { file: "A.java", span: [12, 13], text: "alpha\nbeta", truncated: false, missing: false, shown: [[12, 13]] };
    const shown: Shown = { level: "operation", slices: [slice], ids: new Set() };
    const fields: readonly FieldDeclaration[] = parseWalkDefinition({ ...K, answer: { fields: { operation: { name: "string", where: { anchor: { mentions: "name" } } } } } }).answer.fields.operation;
    const where = { file: "A.java", line: 12 };
    expect(checkBlock({ name: "12", where }, fields, shown).block["where"]).toBeNull();
    expect(checkBlock({ name: "|", where }, fields, shown).block["where"]).toBeNull();
    expect(checkBlock({ name: "alpha", where }, fields, shown).block["where"]).toEqual(where);
  });

  it("the estimate is priced from the numbered prompt: a plan's tokens are those of the prompts it renders, numbers included", () => {
    const { walk, base, entityEnv } = javaWalk();
    const compiled = compileDefinition(parseWalkDefinition(MIXED));
    const spec = compiled.spec(entityEnv);
    const plan = planRun(walk, new Map(), { ...base, spec }, WALK_OPTIONS);
    const rendered = new Map(promptsOf(MIXED).map(({ unit, prompts }) => [unit.id, prompts]));
    let numbered = 0;
    for (const step of plan.steps) {
      if (step.status !== "llm") continue;
      const prompts = rendered.get(step.unit.id) ?? [];
      expect(step.promptTokens, step.unit.id).toBe(prompts.reduce((n, p) => n + Math.ceil(p.system.length / 4) + Math.ceil(p.user.length / 4), 0));
      if (prompts.some((p) => p.user.split("\n").some((line) => NUMBERED.test(line)))) numbered += 1;
    }
    expect(numbered).toBeGreaterThan(0);
  });
});
