import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readModelFileSync } from "@codegraph/core";
import { applyBoundaries, buildGraph, entrySeeds, flows, flowToMermaid, loadModels, parseBoundaries, parseTerm } from "@codegraph/analyzer";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `analyze --report flow` (docs/boundaries.md BD-12): the CLI is a shell over the analyzer's `flows`. What it
 * owns, and what is tested here: the flags the report reads (any other is refused), the optional file, the
 * three forms (text, `--json`, `--format mermaid`), the same bytes from the `.jsonl` and from the store.
 * The tree itself is the analyzer's, held by its own examples and properties (analyzer/test/flow.test.ts).
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-analyze-flow-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function run(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(["analyze", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

const JAVA = join(scratch, "java.jsonl");
copyFileSync(join(ROOT, "fixtures/java/expected/model.jsonl"), JAVA);
const TABLE = {
  kind: "codegraph.boundaries/1",
  name: "acme",
  inbound: { annotations: { Audited: "inbound command" }, types: { "*Service": "inbound command" } },
  outbound: { modules: { "com.megacorp.ledger": "http api" } },
};
const FILE = join(scratch, "acme.json");
writeFileSync(FILE, JSON.stringify(TABLE), "utf8");
const ID = "java:com.acme.order/Order.discount(int)";

const graph = buildGraph(loadModels(readModelFileSync(JAVA)).union);
const applied = applyBoundaries(graph, parseBoundaries(TABLE));

describe("the flags --report flow reads", () => {
  it.each([
    [["--report", "flow"], "--report flow needs --from entries|ID"],
    [["--report", "flow", "--from", "entries"], "--report flow --from entries needs --boundaries FILE"],
    [["--report", "flow", "--from", ID, "--level", "type"], "--level does not apply with --report flow"],
    [["--report", "flow", "--from", ID, "--declared-only"], "--declared-only does not apply with --report flow"],
    [["--report", "flow", "--from", ID, "--format", "mermaid", "--json"], "--format mermaid and --json are two forms of the same flow"],
    [["--report", "flow", "--boundaries", FILE, "--from", "entries", "--format", "mermaid"], "--format mermaid draws one flow"],
    [["--report", "flow", "--from", ID, "--format", "svg"], "invalid value 'svg' for --format"],
    [["--report", "reach", "--boundaries", FILE, "--from", ID, "--exclude", "file:x"], "--exclude does not apply with --report reach"],
    [["--report", "deps", "--show-accessors"], "--show-accessors does not apply with --report deps"],
    [["--report", "flow", "--from", ID, "--exclude", "kind:"], "--exclude"],
    [["--report", "flow", "--from", ID, "--exclude", "entry"], "--boundaries FILE"],
    [["--report", "flow", "--from", "java:nowhere"], "--from java:nowhere: the model declares no entity with this id"],
    [["--report", "flow", "--from", "java:com.acme.order/Order"], "not an invocable"],
    [["--report", "flow", "--from", ID, "--exclude", `id:${ID}`], "an --exclude term matches it"],
  ])("%j is refused: %s", (args, message) => {
    const result = run([JAVA, ...args]);
    expect(result.code).toBe(EXIT.USAGE);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
  });
});

describe("--report flow", () => {
  it("--json: the analyzer's tree, kind-tagged steps, the options it ran under", () => {
    for (const via of ["facts", "candidates", "dispatch"] as const) {
      const result = run([JAVA, "--report", "flow", "--boundaries", FILE, "--from", ID, "--via", via, "--max-depth", "2", "--exclude", "name:times*", "--json", "--no-cache"]);
      expect(result.code).toBe(EXIT.OK);
      const payload = JSON.parse(result.stdout) as Record<string, unknown> & { flows: { entry: string; counts: unknown; steps: unknown[] }[] };
      expect(payload).toMatchObject({ kind: "codegraph.analyze/1", report: "flow", from: ID, via, maxDepth: 2, showAccessors: false, exclude: ["name:times*"] });
      const expected = flows(graph, [ID], { via, maxDepth: 2, boundaries: applied, exclude: [parseTerm("name:times*")] }).flows[0]!;
      expect(payload.flows[0]!.counts).toEqual(expected.counts);
      const strip = (steps: readonly unknown[]): unknown[] =>
        steps.map((step) => {
          const { label: _label, ...rest } = step as Record<string, unknown> & { steps?: unknown[] };
          return rest.steps === undefined ? rest : { ...rest, steps: strip(rest.steps) };
        });
      expect(strip(payload.flows[0]!.steps)).toEqual(JSON.parse(JSON.stringify(expected.steps)));
    }
  });

  it("the text: a header saying what it read, one step per line, the counts", () => {
    const result = run([JAVA, "--report", "flow", "--boundaries", FILE, "--from", ID, "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.stdout).toContain("codegraph analyze — flow\n");
    expect(result.stdout).toContain(`from: ${ID}\n`);
    expect(result.stdout).toContain("via: facts — declared calls, raises and exits\n");
    expect(result.stdout).toContain("exclude: nothing\n");
    expect(result.stdout).toMatch(/^flow java:com\.acme\.order\/Order\.discount\(int\) — Order\.discount /m);
    expect(result.stdout).toContain("\n  => http api LedgerClient.AUDIT_TAG (no effect rule)  com/acme/order/Order.java:29\n  -> Money.times  com/acme/order/Order.java:33\n    -> Money.constructor  com/acme/order/Money.java:11\n");
    expect(result.stdout).toMatch(/^ {2}steps: \d+ — \d+ calls, /m);
    expect(result.stdout).toMatch(/\ntotal: 1 flow, \d+ steps\n$/);
  });

  it("without a boundaries file: no exit, said in the header", () => {
    const result = run([JAVA, "--report", "flow", "--from", ID, "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.stdout).toContain("boundaries: none — no exit is named");
  });

  it("from the entries: one flow per classified entry that is an invocable", () => {
    const result = run([JAVA, "--report", "flow", "--boundaries", FILE, "--from", "entries", "--json", "--no-cache"]);
    const payload = JSON.parse(result.stdout) as { flows: { entry: string }[] };
    expect(payload.flows.map((flow) => flow.entry)).toEqual([...entrySeeds(graph, applied)]);
    expect(payload.flows.length).toBeGreaterThan(0);
  });

  it("--format mermaid: the analyzer's diagram", () => {
    const result = run([JAVA, "--report", "flow", "--boundaries", FILE, "--from", ID, "--via", "dispatch", "--format", "mermaid", "--no-cache"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.stdout).toBe(flowToMermaid(graph, flows(graph, [ID], { via: "dispatch", boundaries: applied }).flows[0]!));
    expect(result.stdout.startsWith("sequenceDiagram\n")).toBe(true);
  });

  it("the same bytes from the .jsonl and from the store", () => {
    const args = [JAVA, "--report", "flow", "--boundaries", FILE, "--from", "entries", "--via", "dispatch"];
    const fromModel = run([...args, "--no-cache"]).stdout;
    run(args);
    expect(run(args).stdout).toBe(fromModel);
    expect(readFileSync(FILE, "utf8")).toBe(JSON.stringify(TABLE));
  });
});

describe("flow: what a site writes (MM-9)", () => {
  const TS = join(ROOT, "fixtures/typescript/expected/model.jsonl");
  const SETTLE = "ts:packages%2Forder%2Fsrc%2Froutes.ts/settle";

  it("prints a raise with the arguments of its throw and the conditions it is written under", () => {
    const { code, stdout } = run([TS, "--report", "flow", "--from", SETTLE]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toContain('  ! raise OrderError("ORDER_WITHOUT_REFERENCE")  [for of orders > if order.reference === ""]  packages/order/src/routes.ts:33');
    expect(stdout).toContain('  ! raise OrderError("REFERENCE_TOO_SHORT")  [for of orders > if not (order.reference === "") > if mode === "strict" > switch order.reference.length case 1]  packages/order/src/routes.ts:37');
    expect(stdout).toContain("[…]: the control constructs a site is written under, outermost first");
  });

  it("prints a call's conditions and not its arguments; the JSON holds both as the edge states them", () => {
    const { stdout } = run([TS, "--report", "flow", "--from", SETTLE]);
    expect(stdout).toContain('-> label  [for of orders > if not (order.reference === "") > if mode === "strict" > switch order.reference.length default]  packages/order/src/routes.ts:39');
    const json = JSON.parse(run([TS, "--report", "flow", "--from", SETTLE, "--json"]).stdout) as { flows: { steps: { kind: string; arguments?: unknown; under?: { k: string }[] }[] }[] };
    const raise = json.flows[0]!.steps.find((step) => step.kind === "raise")!;
    expect(raise.arguments).toEqual([{ name: "0", value: { k: "string", v: "ORDER_WITHOUT_REFERENCE" } }]);
    expect(raise.under!.map((construct) => construct.k)).toEqual(["forOf", "if"]);
  });

  it("a model that states neither prints as before: no bracket, no key", () => {
    const { stdout } = run([JAVA, "--report", "flow", "--from", ID]);
    expect(stdout).not.toMatch(/\[(?:if|for|while|switch|try)/u);
    const json = run([JAVA, "--report", "flow", "--from", ID, "--json"]).stdout;
    expect(json).not.toContain('"under"');
    expect(json).not.toContain('"arguments"');
  });
});
