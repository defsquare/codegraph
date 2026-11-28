import fc from "fast-check";
import type { Edge, Entity } from "@codegraph/core";
import { applyBoundaries, buildGraph, loadModels, parseBoundaries, type CodeGraph } from "@codegraph/analyzer";
import { describe, expect, it } from "vitest";
import {
  boundaryCensus,
  proposalDigest,
  proposeBoundaries,
  receiveProposal,
  unifiedDiff,
  writeDecision,
  type InboundAnswer,
  type OutboundAnswer,
} from "../src/propose.js";
import type { Completer } from "../src/run.js";

/**
 * THE THREE CHECKS ON RECEIPT (PLAN.md §25.3, BD-10), each a property: the
 * names are given, not chosen; every rule is run; a person's file is never
 * overwritten. On a hand-built corpus whose census is known line by line.
 */

const at = (line: number) => ({ file: "src/app/Accounts.java", span: [line, line] as [number, number] });
function entity(id: string, kind: string, traits: readonly string[], extra: Record<string, unknown> = {}): Entity {
  return { id, kind, traits: [...traits], name: id.split("/").pop()!.split(".").pop()!, anchor: at(1), ...extra } as unknown as Entity;
}
const moduleOf = (id: string, isStub = false): Entity => entity(id, "package", ["TNamed", "TModule", "TWithChildren"], { name: id.slice("java:".length), isStub, definedIn: isStub ? [] : ["T.java"] });
const typeOf = (id: string, parent: string | undefined, isStub = false): Entity =>
  entity(id, "class", parent === undefined ? ["TNamed", "TType"] : ["TNamed", "TType", "TChildOf"], { isStub, ...(parent === undefined ? {} : { parent }) });
const operationOf = (id: string, parent: string): Entity => entity(id, "method", ["TNamed", "TChildOf", "TInvocable", "TWithInvocations"], { parent, signature: id });
const call = (from: string, to: string, line: number, member?: string): Edge =>
  ({ edge: "invocation", from, to, provenance: "declared", anchor: at(line), ...(member === undefined ? {} : { member }) }) as Edge;

const APP = "java:app";
const ACCOUNTS = `${APP}/Accounts`;
const JOB = `${APP}/ReportJob`;
const REPO = "java:Ecto.Repo";
const SWOOSH = "java:Swoosh";
const EMAIL = `${SWOOSH}/Swoosh.Email`;
const LOGGER = "java:Logger";
const SCHEDULED = "java:Scheduled";

function toy(): CodeGraph {
  const entities = [
    moduleOf(APP),
    typeOf(ACCOUNTS, APP),
    ...["create", "fetch", "list", "notify"].map((name) => operationOf(`${ACCOUNTS}.${name}`, ACCOUNTS)),
    typeOf(JOB, APP),
    operationOf(`${JOB}.perform`, JOB),
    operationOf(`${JOB}.helper`, JOB),
    { ...typeOf(REPO, undefined, true), name: "Ecto.Repo" } as Entity,
    moduleOf(SWOOSH, true),
    { ...typeOf(EMAIL, SWOOSH, true), name: "Swoosh.Email" } as Entity,
    { ...typeOf(LOGGER, undefined, true), name: "Logger" } as Entity,
    { ...typeOf(SCHEDULED, undefined, true), name: "Scheduled" } as Entity,
  ];
  const edges = [
    call(`${ACCOUNTS}.create`, REPO, 3, "insert/2"),
    call(`${ACCOUNTS}.fetch`, REPO, 7, "get/2"),
    call(`${ACCOUNTS}.fetch`, LOGGER, 8, "info/1"),
    call(`${ACCOUNTS}.list`, REPO, 11, "all/1"),
    call(`${ACCOUNTS}.notify`, EMAIL, 15, "deliver/1"),
    call(`${JOB}.perform`, `${JOB}.helper`, 20),
    { edge: "annotationUse", from: `${JOB}.perform`, to: SCHEDULED, provenance: "declared", anchor: at(19), arguments: [] } as Edge,
  ];
  return buildGraph(loadModels({ schemaVersion: "1.1.0", lang: "java", extractor: { name: "test", version: "0" }, root: "toy", entities, edges }, { sources: ["toy"] }).union);
}

const graph = toy();
const census = boundaryCensus(graph);

const NO_INBOUND: InboundAnswer = { annotations: [], supertypes: [], types: [], operations: [], conventional: [] };
const NO_OUTBOUND: OutboundAnswer = { modules: [], types: [], effects: [] };
const r = <K extends string>(key: string, kind: K, why = `because ${key}`) => ({ key, kind, why });

describe("the toy's census", () => {
  it("is what the checks are measured against", () => {
    expect(census.uncalled).toBe(5);
    expect(census.annotations.shown).toEqual([{ name: "Scheduled", count: 1 }]);
    expect(census.operations.shown.map((entry) => entry.name)).toEqual(["create", "fetch", "list", "notify", "perform"]);
    expect(census.types.shown).toEqual([{ name: "Accounts", count: 4 }, { name: "ReportJob", count: 1 }]);
    expect(census.suffixes.shown).toEqual([{ name: "*Accounts", count: 4 }, { name: "*Job", count: 1 }]);
    expect(census.stubs.shown.map((stub) => `${stub.name} ${stub.count} ${stub.members.shown.map((m) => m.name).join(",")}`)).toEqual([
      "Ecto.Repo 3 all/1,get/2,insert/2",
      "Logger 1 info/1",
      "Swoosh.Email 1 deliver/1",
    ]);
    expect(census.modules.shown).toEqual([{ name: "Swoosh", count: 1 }]);
  });
});

describe("check 1: the names are given, not chosen", () => {
  it("a key the census did not show is dropped and listed; one it showed is kept", () => {
    const proposal = receiveProposal(graph, census, {
      inbound: { ...NO_INBOUND, annotations: [r("Scheduled", "temporal"), r("GetMapping", "inbound query")], operations: [r("handle_info", "internal event")], conventional: ["toString", "list"] },
      outbound: NO_OUTBOUND,
    });
    expect(proposal.kept.map((rule) => rule.rule)).toEqual(["inbound.annotations:Scheduled"]);
    expect(proposal.dropped).toEqual([
      { rule: "inbound.annotations:GetMapping", reason: "not in the census" },
      { rule: "inbound.operations:handle_info", reason: "not in the census" },
    ]);
    expect(proposal.conventional).toEqual({ kept: ["list"], dropped: ["toString"] });
  });

  it("a pattern that matches no census name is dropped and listed, and so is one that is not a pattern", () => {
    const proposal = receiveProposal(graph, census, {
      inbound: { ...NO_INBOUND, types: [r("*Job", "temporal"), r("*Controller", "inbound request"), r("Foo?", "temporal")] },
      outbound: { modules: [r("Swoosh", "mail"), r("Kafka.*", "broker")], types: [r("Ecto.*", "database")], effects: [{ stub: "Ecto.*", member: "insert*", kind: "write", why: "" }, { stub: "Ecto.*", member: "delete*", kind: "write", why: "" }] },
    });
    expect(proposal.kept.map((rule) => rule.rule)).toEqual(["inbound.types:*Job", "outbound.modules:Swoosh", "outbound.types:Ecto.*", "outbound.effects:Ecto.*>insert*"]);
    expect(proposal.dropped).toEqual([
      { rule: "inbound.types:*Controller", reason: "matches no census name" },
      { rule: "inbound.types:Foo?", reason: "not a pattern" },
      { rule: "outbound.modules:Kafka.*", reason: "matches no census name" },
      { rule: "outbound.effects:Ecto.*>delete*", reason: "matches no census name" },
    ]);
  });

  it("an effect on a stub no system rule of the answer names is dropped", () => {
    const proposal = receiveProposal(graph, census, { inbound: NO_INBOUND, outbound: { ...NO_OUTBOUND, effects: [{ stub: "Logger", member: "info/1", kind: "send", why: "" }] } });
    expect(proposal.dropped).toEqual([{ rule: "outbound.effects:Logger>info/1", reason: "no system rule" }]);
  });

  it("every kept key is a census name or matches one; every key not kept is listed (property)", () => {
    const shown = [...census.annotations.shown, ...census.operations.shown].map((entry) => entry.name);
    const key = fc.oneof(fc.constantFrom(...shown, "*Job", "*Accounts", "Accounts"), fc.string({ minLength: 1, maxLength: 8 }));
    fc.assert(
      fc.property(fc.array(key, { maxLength: 6 }), fc.array(key, { maxLength: 6 }), fc.array(key, { maxLength: 6 }), (annotations, operations, types) => {
        const proposal = receiveProposal(graph, census, {
          inbound: { ...NO_INBOUND, annotations: annotations.map((k) => r(k, "temporal")), operations: operations.map((k) => r(k, "lifecycle")), types: types.map((k) => r(k, "inbound request")) },
          outbound: NO_OUTBOUND,
        });
        const kept = new Set(proposal.kept.map((rule) => rule.rule));
        const listed = new Set(proposal.dropped.map((rule) => rule.rule));
        const given = [
          ...annotations.map((k) => `inbound.annotations:${k}`),
          ...operations.map((k) => `inbound.operations:${k}`),
          ...types.map((k) => `inbound.types:${k}`),
        ];
        for (const name of given) expect(kept.has(name) || listed.has(name), name).toBe(true);
        for (const rule of proposal.kept) {
          const [map, k] = [rule.rule.slice("inbound.".length, rule.rule.indexOf(":")), rule.rule.slice(rule.rule.indexOf(":") + 1)];
          if (map !== "types") expect(shown, rule.rule).toContain(k);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("check 2: every rule is run", () => {
  it("a rule with no row is dropped and listed: an operation an annotation already took", () => {
    const proposal = receiveProposal(graph, census, {
      inbound: { ...NO_INBOUND, annotations: [r("Scheduled", "temporal")], operations: [r("perform", "internal event")] },
      outbound: { modules: [r("Ecto.*", "database")], types: [r("Ecto.Repo", "database")], effects: [] },
    });
    expect(proposal.kept.map((rule) => [rule.rule, rule.rows])).toEqual([
      ["inbound.annotations:Scheduled", 1],
      ["outbound.types:Ecto.Repo", 3],
    ]);
    expect(proposal.dropped).toEqual([
      { rule: "inbound.operations:perform", reason: "no rows" },
      { rule: "outbound.modules:Ecto.*", reason: "no rows" },
    ]);
  });

  it("a types or operations rule over the stated share of the uncalled operations is kept and flagged broad", () => {
    const proposal = receiveProposal(graph, census, { inbound: { ...NO_INBOUND, types: [r("Accounts", "inbound request"), r("*Job", "temporal")] }, outbound: NO_OUTBOUND });
    expect(proposal.broadShare).toBe(0.25);
    expect(proposal.kept.map((rule) => [rule.rule, rule.matched, rule.broad])).toEqual([
      ["inbound.types:Accounts", 4, true],
      ["inbound.types:*Job", 1, false],
    ]);
    const lax = receiveProposal(graph, census, { inbound: { ...NO_INBOUND, types: [r("Accounts", "inbound request")] }, outbound: NO_OUTBOUND }, { broadShare: 0.9 });
    expect(lax.kept[0]!.broad).toBe(false);
  });

  it("the file keeps exactly the rules that find rows, and running it finds the same rows (property)", () => {
    const stubKey = fc.constantFrom("Ecto.Repo", "Ecto.*", "Swoosh", "Swoosh.*", "Logger", "*");
    const member = fc.constantFrom("insert*", "get/2", "all/1", "deliver/1", "info/1", "*");
    fc.assert(
      fc.property(
        fc.array(stubKey, { maxLength: 4 }),
        fc.array(stubKey, { maxLength: 4 }),
        fc.array(fc.tuple(stubKey, member), { maxLength: 6 }),
        fc.subarray(["create", "fetch", "list", "notify", "perform"]),
        fc.boolean(),
        (modules, types, effects, operations, annotated) => {
          const proposal = receiveProposal(graph, census, {
            inbound: { ...NO_INBOUND, annotations: annotated ? [r("Scheduled", "temporal")] : [], operations: operations.map((k) => r(k, "lifecycle")) },
            outbound: { modules: modules.map((k) => r(k, "database")), types: types.map((k) => r(k, "cache")), effects: effects.map(([stub, m]) => ({ stub, member: m, kind: "read" as const, why: "" })) },
          });
          const result = applyBoundaries(graph, parseBoundaries(proposal.document));
          expect(result.rules.map((count) => [count.rule.name, count.rows])).toEqual(proposal.kept.map((rule) => [rule.rule, rule.rows]));
          for (const count of result.rules) expect(count.rows, count.rule.name).toBeGreaterThan(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("the file", () => {
  const answers = {
    inbound: { ...NO_INBOUND, annotations: [r("Scheduled", "temporal", "Spring runs a @Scheduled method on its timer")], operations: [r("create", "inbound command")], conventional: ["list"] },
    outbound: { modules: [r("Swoosh", "mail")], types: [r("Ecto.Repo", "database")], effects: [{ stub: "Ecto.Repo", member: "insert*", kind: "write" as const, why: "Repo.insert/2 writes a row" }, { stub: "Ecto.Repo", member: "get*", kind: "read" as const, why: "  " }] },
  };

  it("parses with parseBoundaries, carries the digest of itself without its header, and keeps every why on one line", () => {
    const proposal = receiveProposal(graph, census, answers, { name: "toy" });
    const json = JSON.parse(proposal.text) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(["kind", "name", "lang", "proposal", "inbound", "outbound"]);
    expect(json["proposal"]).toEqual({ digest: proposal.digest });
    expect(proposalDigest(json)).toBe(proposal.digest);
    const parsed = parseBoundaries(json);
    expect(parsed.rules.map((rule) => [rule.name, rule.kind, rule.why])).toEqual([
      ["inbound.annotations:Scheduled", "temporal", "Spring runs a @Scheduled method on its timer"],
      ["inbound.operations:create", "inbound command", "because create"],
      ["outbound.modules:Swoosh", "mail", "because Swoosh"],
      ["outbound.types:Ecto.Repo", "database", "because Ecto.Repo"],
      ["outbound.effects:Ecto.Repo>insert*", "write", "Repo.insert/2 writes a row"],
      ["outbound.effects:Ecto.Repo>get*", "read", undefined],
    ]);
    expect(parsed.conventional).toEqual(["list"]);
  });

  it("the same inputs and the same answers give byte-identical files", async () => {
    const complete: Completer = (request) => Promise.resolve({ json: request.schemaName.endsWith("inbound") ? answers.inbound : answers.outbound, model: "fake" });
    const [a, b] = await Promise.all([proposeBoundaries(toy(), complete, { model: "fake" }), proposeBoundaries(toy(), complete, { model: "fake" })]);
    expect(a.text).toBe(b.text);
    expect(a.text).toBe(receiveProposal(graph, census, answers).text);
    expect(a.models).toEqual(["fake", "fake"]);
  });
});

describe("check 3: a person's file is never overwritten", () => {
  const proposal = receiveProposal(graph, census, {
    inbound: { ...NO_INBOUND, annotations: [r("Scheduled", "temporal")] },
    outbound: { ...NO_OUTBOUND, types: [r("Ecto.Repo", "database")] },
  });
  const next = receiveProposal(graph, census, { inbound: { ...NO_INBOUND, annotations: [r("Scheduled", "temporal")], operations: [r("create", "inbound command")] }, outbound: NO_OUTBOUND });

  it("no file, or the last proposal untouched (reformatted included): written", () => {
    expect(writeDecision(undefined, next.text)).toEqual({ action: "write", previous: "none" });
    expect(writeDecision(proposal.text, next.text)).toEqual({ action: "write", previous: "proposal" });
    expect(writeDecision(JSON.stringify(JSON.parse(proposal.text)), next.text)).toEqual({ action: "write", previous: "proposal" });
  });

  it("a hand-edited file, one with no header, one that is not JSON: the proposal goes beside it, with a diff", () => {
    const edited = proposal.text.replace('"temporal"', '"lifecycle"');
    const decision = writeDecision(edited, next.text, { from: "b.json", to: "b.json.proposed" });
    expect(decision).toMatchObject({ action: "beside", why: "edited" });
    const diff = (decision as { diff: string }).diff;
    expect(diff.split("\n").slice(0, 2)).toEqual(["--- b.json", "+++ b.json.proposed"]);
    expect(diff).toContain('-        "kind": "lifecycle",\n+        "kind": "temporal",');
    expect(diff).toContain('+      "create": {');
    const bare = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(proposal.text) as object).filter(([key]) => key !== "proposal")));
    expect(writeDecision(bare, next.text)).toMatchObject({ action: "beside", why: "no header" });
    expect(writeDecision("{", next.text)).toMatchObject({ action: "beside", why: "not JSON" });
  });

  it("any change of a rule's key, word, why or order is an edit (property)", () => {
    const json = JSON.parse(proposal.text) as { inbound: { annotations: Record<string, unknown> } };
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 12 }), fc.constantFrom("key", "why", "add"), (text, what) => {
        const copy = structuredClone(json);
        const annotations = copy.inbound.annotations;
        if (what === "key") copy.inbound.annotations = { [`Scheduled${text}`]: annotations["Scheduled"] };
        else if (what === "why") annotations["Scheduled"] = { kind: "temporal", why: text };
        else copy.inbound.annotations = { [`X${text}`]: "temporal", ...annotations };
        expect(writeDecision(JSON.stringify(copy, null, 2), next.text).action).toBe("beside");
      }),
      { numRuns: 100 },
    );
  });

  it("the diff is a unified diff: applying it to the old text gives the new one (property)", () => {
    const lines = fc.array(fc.constantFrom("a", "b", "c", "d", "e"), { maxLength: 30 });
    fc.assert(
      fc.property(lines, lines, (left, right) => {
        const [a, b] = [left.join("\n"), right.join("\n")];
        expect(applyUnified(a, unifiedDiff(a, b, { from: "a", to: "b" }))).toBe(b);
      }),
      { numRuns: 300 },
    );
  });
});

/** A minimal `patch`, for the property: hunks applied in order on the old lines. */
function applyUnified(text: string, diff: string): string {
  if (diff === "") return text;
  const old = text.split("\n");
  const out: string[] = [];
  let cursor = 0;
  const lines = diff.split("\n").slice(2, -1);
  for (let i = 0; i < lines.length; ) {
    const header = /^@@ -(\d+),(\d+) \+\d+,\d+ @@$/u.exec(lines[i]!);
    if (header === null) throw new Error(`not a hunk header: ${lines[i]}`);
    const start = Number(header[2]) === 0 ? Number(header[1]) : Number(header[1]) - 1;
    while (cursor < start) out.push(old[cursor++]!);
    for (i += 1; i < lines.length && !lines[i]!.startsWith("@@"); i += 1) {
      const line = lines[i]!;
      if (line.startsWith("+")) out.push(line.slice(1));
      else {
        expect(old[cursor]).toBe(line.slice(1));
        if (line.startsWith(" ")) out.push(old[cursor]!);
        cursor += 1;
      }
    }
  }
  while (cursor < old.length) out.push(old[cursor++]!);
  return out.join("\n");
}
