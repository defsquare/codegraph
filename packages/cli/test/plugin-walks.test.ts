import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import { CHECKS_METADATA, WALK_DEFINITION_KIND, definitionToJson, parseWalkDefinition, walkStorePathFor, type WalkRecord } from "@codegraph/insights";
import type { LlmRequest } from "@codegraph/llm";
import { parseInvocation } from "../src/args.js";
import { walkCommand } from "../src/commands/walk.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { readPlugin } from "./plugin-support.js";
import { machine, schemaAnswer, unitOf, type Machine } from "./walk-machine.js";

/**
 * THE SHIPPED WALKS (PLAN.md §25.4, M24d): `plugin/walks/*.json`, three
 * `codegraph.walk/1` definitions and the fictional boundaries file the
 * outbound one is run with. Each parses with the real parser and round-trips;
 * each plans on a fixture and asks at least one unit; each runs end to end on
 * the FAKE client, where a fabricated anchor is dropped and counted and a true
 * one kept; `insights --claims` lists what was kept. No provider is called.
 */

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const WALKS_DIR = join(REPO, "plugin/walks");
const FIXTURES = {
  java: { model: join(REPO, "fixtures/java/expected/model.jsonl"), src: join(REPO, "fixtures/java/src") },
  elixir: { model: join(REPO, "fixtures/elixir/expected/model.jsonl"), src: join(REPO, "fixtures/elixir/src") },
} as const;
type Fixture = keyof typeof FIXTURES;

const SPRING = resolve(REPO, "plugin/references/stacks/spring.json");
const PHOENIX = resolve(REPO, "plugin/references/stacks/phoenix.json");
const EXAMPLE = resolve(WALKS_DIR, "example.boundaries.json");
const walkPath = (name: string): string => resolve(WALKS_DIR, `${name}.json`);

/** Every JSON file of plugin/walks/ by name, read as JSON. */
const FILES = readdirSync(WALKS_DIR)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({ file, json: JSON.parse(readPlugin(`walks/${file}`)) as Record<string, unknown> }));
const DEFINITIONS = FILES.filter((entry) => entry.json["kind"] === WALK_DEFINITION_KIND);

/** How each shipped walk is run: the fixture, the boundaries file, and what it must ask. */
const RUNS = {
  "boundaries-audit": { fixture: "elixir", boundaries: PHOENIX, list: "wiring", mention: "token" },
  "entry-residue": { fixture: "java", boundaries: SPRING, list: "evidence", mention: "token" },
  "outbound-systems": { fixture: "elixir", boundaries: EXAMPLE, list: "crossings", mention: "call" },
  "process-state": { fixture: "elixir", boundaries: undefined, list: "keys", mention: "key" },
  rules: { fixture: "elixir", boundaries: PHOENIX, list: "rules", mention: "token" },
} as const satisfies Record<string, { fixture: Fixture; boundaries: string | undefined; list: string; mention: string }>;
type Shipped = keyof typeof RUNS;

function filesUnder(dir: string, into = new Map<string, string>()): Map<string, string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) filesUnder(path, into);
    else into.set(resolve(path), readFileSync(path, "utf8"));
  }
  return into;
}
const DISK = new Map<string, string>([
  ...filesUnder(FIXTURES.elixir.src),
  ...filesUnder(WALKS_DIR),
  [SPRING, readFileSync(SPRING, "utf8")],
  [PHOENIX, readFileSync(PHOENIX, "utf8")],
]);

let machines: Machine[] = [];
afterEach(() => {
  for (const m of machines) m.cleanup();
  machines = [];
});
function newMachine(respond?: (request: LlmRequest) => unknown): Machine {
  const m = machine({ files: DISK, ...(respond === undefined ? {} : { respond }) });
  machines.push(m);
  return m;
}

async function walk(m: Machine, fixture: Fixture, argv: readonly string[]) {
  const invocation = parseInvocation(["walk", FIXTURES[fixture].model, "--src", FIXTURES[fixture].src, "--no-cache", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "walk") throw new Error("not a walk invocation");
  const io = captureIo();
  const code = await walkCommand(invocation.options, io, m.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

const argvOf = (name: Shipped): string[] => {
  const run = RUNS[name];
  return ["--walk", walkPath(name), ...(run.boundaries === undefined ? [] : ["--boundaries", run.boundaries])];
};

interface Step {
  readonly id: string;
  readonly level: string;
  readonly status: string;
}

async function asked(name: Shipped): Promise<Step[]> {
  const { code, stdout, stderr } = await walk(newMachine(), RUNS[name].fixture, [...argvOf(name), "--dry-run", "--json"]);
  expect(code, stderr).toBe(EXIT.OK);
  return (JSON.parse(stdout) as { steps: Step[] }).steps.filter((step) => step.status === "llm");
}

describe("plugin/walks/: the files", () => {
  it("holds the five shipped walks and one boundaries file, nothing else of JSON", () => {
    expect(DEFINITIONS.map((entry) => entry.json["name"])).toEqual(["boundaries-audit", "entry-residue", "outbound-systems", "process-state", "rules"]);
    expect(DEFINITIONS.map((entry) => entry.file)).toEqual(["boundaries-audit.json", "entry-residue.json", "outbound-systems.json", "process-state.json", "rules.json"]);
    expect(FILES.filter((entry) => entry.json["kind"] !== WALK_DEFINITION_KIND).map((entry) => [entry.file, entry.json["kind"]])).toEqual([
      ["example.boundaries.json", "codegraph.boundaries/1"],
    ]);
  });

  it.each(DEFINITIONS.map((entry) => [entry.file, entry.json] as const))("%s parses with the real parser and round-trips through definitionToJson", (_file, json) => {
    const definition = parseWalkDefinition(json);
    expect(parseWalkDefinition(definitionToJson(definition))).toEqual(definition);
    expect(definitionToJson(parseWalkDefinition(definitionToJson(definition)))).toEqual(definitionToJson(definition));
  });

  it("only the two walks that name what an operation calls opt in to members", () => {
    expect(DEFINITIONS.filter((entry) => parseWalkDefinition(entry.json).context.members === true).map((entry) => entry.json["name"])).toEqual(["outbound-systems", "rules"]);
  });

  it("the example boundaries file parses, and holds an outbound half", () => {
    const boundaries = parseBoundaries(JSON.parse(readPlugin("walks/example.boundaries.json")));
    expect(boundaries.rules.some((rule) => rule.name.startsWith("outbound."))).toBe(true);
  });
});

describe("each shipped walk plans on a fixture and asks at least one unit (no provider)", () => {
  it("boundaries-audit on the Elixir fixture with phoenix.json: at most its sample per rule, the same on two runs", async () => {
    const steps = await asked("boundaries-audit");
    expect(steps.length).toBeGreaterThan(0);
    expect(await asked("boundaries-audit")).toEqual(steps);
  });

  it("entry-residue on the Java fixture with spring.json: the operations no rule classifies", async () => {
    const steps = await asked("entry-residue");
    expect(steps.length).toBeGreaterThan(0);
    expect(new Set(steps.map((step) => step.level))).toEqual(new Set(["operation"]));
  });

  it("outbound-systems on the Elixir fixture with the example file: the four operations that touch the ETS table", async () => {
    const steps = await asked("outbound-systems");
    expect(steps.map((step) => step.id).sort()).toEqual(
      ["available?#1", "handle_call#3", "handle_cast#2", "init#1"].map((op) => `ex:lib%2Facme_order%2Fstock.ex/AcmeOrder%2EStock.${op}`),
    );
  });

  it("process-state on the Elixir fixture: the GenServer, alone", async () => {
    const steps = await asked("process-state");
    expect(steps.map((step) => [step.level, step.id])).toEqual([["type", "ex:lib%2Facme_order%2Fstock.ex/AcmeOrder%2EStock"]]);
  });

  it("rules on the Elixir fixture with phoenix.json: operations only, from the entry points the table finds", async () => {
    const steps = await asked("rules");
    expect(steps.length).toBeGreaterThan(0);
    expect(new Set(steps.map((step) => step.level))).toEqual(new Set(["operation"]));
  });

  it("outbound-systems without a boundaries file is a usage error, not an empty walk", async () => {
    await expect(walk(newMachine(), "elixir", ["--walk", walkPath("outbound-systems"), "--dry-run"])).rejects.toThrow(/--boundaries/u);
  });
});

// ---------------------------------------------------------------------------
// One run each on the fake client: a true anchor kept, a fabricated one dropped
// ---------------------------------------------------------------------------

const FABRICATED_LINE = 99_999;

/** The numbered source lines a prompt shows: file, line, text. */
function shownLines(user: string): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  let file: string | undefined;
  for (const line of user.split("\n")) {
    const heading = /^Source \((.+):\d+-\d+(?:, middle elided)?\):$/u.exec(line);
    if (heading !== null) file = heading[1];
    const numbered = /^\s*(\d+) \| (.*)$/u.exec(line);
    if (numbered !== null && file !== undefined) out.push({ file, line: Number(numbered[1]), text: numbered[2]! });
  }
  return out;
}

/** A word to mention and the shown line that holds it: the member of a crossing when the prompt lists one, else a word of the first line. */
function truth(user: string): { word: string; file: string; line: number } | undefined {
  const lines = shownLines(user);
  const members = [...user.matchAll(/^- ([A-Za-z_][\w?!]*)(?:\/\d+)? of \S+ \(external\)$/gmu)].map((match) => match[1]!);
  for (const word of [...members, ...lines.flatMap((l) => l.text.match(/[A-Za-z_][\w?!]{2,}/gu) ?? [])]) {
    const at = lines.find((l) => l.text.includes(word));
    if (at !== undefined) return { word, file: at.file, line: at.line };
  }
  return undefined;
}

/** The schema's answer, its checked list replaced by one true item and one fabricated one (same word, a line never shown). */
function fabricating(name: Shipped): (request: LlmRequest) => unknown {
  const { list, mention } = RUNS[name];
  return (request) => {
    const said = truth(request.user);
    const patch = (block: Record<string, unknown>, id: string): Record<string, unknown> => {
      const [item] = (block[list] as Record<string, unknown>[] | undefined) ?? [];
      const items = said === undefined ? [] : [{ ...item, [mention]: said.word, at: { file: said.file, line: said.line } }, { ...item, [mention]: said.word, at: { file: said.file, line: FABRICATED_LINE } }];
      return { ...block, [list]: items, ...(name === "process-state" ? { initializedBy: id } : {}) };
    };
    const answer = schemaAnswer(request) as Record<string, unknown>;
    if (!request.schema.name.endsWith("_cycle")) return patch(answer, unitOf(request));
    return { members: (answer["members"] as { id: string; block: Record<string, unknown> }[]).map((m) => ({ id: m.id, block: patch(m.block, m.id) })) };
  };
}

const scratch = mkdtempSync(join(tmpdir(), "plugin-walks-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function fakeRun(name: Shipped) {
  const m = newMachine(fabricating(name));
  const { code, stderr } = await walk(m, RUNS[name].fixture, [...argvOf(name), "--yes"]);
  expect(code, stderr).toBe(EXIT.OK);
  const sidecar = m.disk.get(resolve(walkStorePathFor(FIXTURES[RUNS[name].fixture].model, name).replace(/\.db$/u, ".jsonl")));
  expect(sidecar, "the side-car of the run").toBeDefined();
  const records = sidecar!.trimEnd().split("\n").map((line) => JSON.parse(line) as { t: string }).filter((r): r is WalkRecord => r.t === "i");
  // The store, beside a stand-in model in a scratch directory: what `insights --claims` reads.
  const dir = mkdtempSync(join(scratch, `${name}-`));
  const model = join(dir, "model.jsonl");
  writeFileSync(model, "not a model\n");
  copyFileSync(m.storeFile(walkStorePathFor(FIXTURES[RUNS[name].fixture].model, name)), walkStorePathFor(model, name));
  return { m, records, model };
}

describe("each shipped walk on the fake client: a fabricated anchor is dropped and counted, a true one kept", () => {
  it.each(Object.keys(RUNS) as Shipped[])("%s", { timeout: 60_000 }, async (name) => {
    const { m, records, model } = await fakeRun(name);
    const { list, mention } = RUNS[name];
    expect(records.length).toBeGreaterThan(0);
    expect(m.requests.length).toBe(records.filter((r) => r.origin === "llm").length);
    for (const record of records) {
      // Every prompt of these walks shows its source: the true item is kept, the fabricated one dropped, and both counted.
      const items = record.block[list] as { at: { file: string; line: number } }[];
      expect(items, record.id).toHaveLength(1);
      expect(items[0]!.at.line, record.id).not.toBe(FABRICATED_LINE);
      expect(record.metadata?.[CHECKS_METADATA.dropped], record.id).toBe("1");
      expect(record.metadata?.[CHECKS_METADATA.lost(list)], record.id).toBe("1");
    }

    // `insights --claims` lists the kept claims, the fabricated item nowhere.
    const io = captureIo();
    expect(runSync(["insights", model, "--claims", "--json"], io), io.stderr()).toBe(EXIT.OK);
    const doc = JSON.parse(io.stdout()) as { walks: { name: string }[]; claims: { entity: string; field: string; value: unknown; checked: { lost: number } | null }[] };
    expect(doc.walks.map((w) => w.name)).toEqual([name]);
    const claims = doc.claims.filter((c) => c.field === list);
    expect(claims.length).toBe(records.length);
    for (const claim of claims) {
      const value = claim.value as Record<string, unknown>[];
      expect(JSON.stringify(value)).not.toContain(String(FABRICATED_LINE));
      expect(claim.checked?.lost, claim.entity).toBe(1);
      for (const item of value) expect(typeof item[mention]).toBe("string");
    }
  });
});

describe("outbound-systems opts in to members: its prompts name the member, explain's do not", () => {
  it("a crossing renders `lookup/2 of ets`, where explain renders the stub twice", async () => {
    const { m } = await fakeRun("outbound-systems");
    const available = m.requests.find((request) => unitOf(request).endsWith("AcmeOrder%2EStock.available?#1"));
    expect(available?.user).toContain("- lookup/2 of ets (external)");
    expect(available?.user).not.toContain("- ets of ets (external)");
  });
});
