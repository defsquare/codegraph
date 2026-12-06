import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { BehaviourDocument, BehaviourEntry } from "@codegraph/behaviour";
import { SCENARIOS_KIND, targetsOf, type ScenariosDocument } from "@codegraph/scenarios";
import { parseInvocation, SCENARIOS_SPEC, UsageError } from "../src/args.js";
import { usageOf } from "../src/commands/scenarios.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `codegraph scenarios targets` (PLAN.md §32.9, M32a). What is checked here is
 * the COMMAND's contract — the verb, the flags reaching the behaviour builder
 * and `targetsOf`, the text and the JSON (pinned as files beside the fixture),
 * `--out`, and the usage errors a selection turns into. The targets' rules are
 * `@codegraph/scenarios`' suite.
 *
 * `CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test scenarios` rewrites the pins; read the diff.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MODEL = join(ROOT, "fixtures/scenarios/expected/model.jsonl");
const BOUNDARIES = join(ROOT, "fixtures/scenarios/boundaries.json");
const BASE = ["targets", MODEL, "--boundaries", BOUNDARIES, "--exclude", "file:test/**"];

function scenarios(args: readonly string[]): { code: number; stdout: string; stderr: string; files: ReadonlyMap<string, string> } {
  const io = captureIo();
  const code = runSync(["scenarios", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr(), files: io.files() };
}

/** The committed pin, rewritten under CODEGRAPH_UPDATE_SNAPSHOTS. */
function pinned(name: string, actual: string): string {
  const path = join(ROOT, "fixtures/scenarios/expected", name);
  if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(path, actual, "utf8");
  expect(existsSync(path), `write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test scenarios`).toBe(true);
  return readFileSync(path, "utf8");
}

describe("scenarios targets: what it prints", () => {
  it("prints the targets as text, pinned, and what it read on stderr", () => {
    const { code, stdout, stderr } = scenarios([...BASE, "--entry", "complete_order"]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(pinned("complete_order.targets.txt", stdout));
    expect(stderr).toBe("via: dispatch; exclude: file:test/**\nscenarios: complete_order — 7 targets (1 candidate), 0 rules refused, 1 stored rule not asked.\n");
  });

  it("--json prints the codegraph.scenarios/1 document, pinned", () => {
    const { code, stdout } = scenarios([...BASE, "--entry", "complete_order", "--json"]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(pinned("complete_order.targets.json", stdout));
    const document = JSON.parse(stdout) as ScenariosDocument;
    expect(document.kind).toBe(SCENARIOS_KIND);
    expect(document.targets.map((target) => target.rule)).toEqual([1, 2, 5, 4, 7, 6, 8]);
  });

  it("is byte-identical across runs", () => {
    const args = [...BASE, "--entry", "complete_order"];
    expect(scenarios(args).stdout).toBe(scenarios(args).stdout);
    expect(scenarios([...args, "--json"]).stdout).toBe(scenarios([...args, "--json"]).stdout);
  });

  it("--out writes the document and leaves the text on stdout; with --json the two are the same bytes", () => {
    const text = scenarios([...BASE, "--entry", "complete_order", "--out", "/ws/targets.json"]);
    expect(text.stdout).toBe(scenarios([...BASE, "--entry", "complete_order"]).stdout);
    expect(text.stderr).toMatch(/wrote \d+ bytes to \/ws\/targets\.json\./u);
    const json = scenarios([...BASE, "--entry", "complete_order", "--json", "--out", "/ws/targets.json"]);
    expect(json.files.get("/ws/targets.json")).toBe(json.stdout);
    expect(text.files.get("/ws/targets.json")).toBe(json.stdout);
  });

  it("passes the selection through: a stored rule named is refused, the rest counted", () => {
    const { code, stdout } = scenarios([...BASE, "--entry", "complete_order", "--fail", "CORRUPT_ROW", "--pass", "INPUT_INVALID@app/service.ts:22", "--json"]);
    expect(code).toBe(EXIT.OK);
    const document = JSON.parse(stdout) as ScenariosDocument;
    expect(document.targets.map((target) => [target.rule, target.asked])).toEqual([[5, ["pass"]]]);
    expect(document.refused.map((refused) => [refused.rule, refused.reason])).toEqual([[9, "stored"]]);
    expect(document.stored).toBe(0);
  });

  it("passes --exclude and --via to the behaviour document: without the exclusion the test double is a target", () => {
    const all = JSON.parse(scenarios(["targets", MODEL, "--boundaries", BOUNDARIES, "--entry", "complete_order", "--json"]).stdout) as ScenariosDocument;
    expect(all.targets.some((target) => target.code === "FAKE_REFUSAL" && target.candidate === true)).toBe(true);
    const facts = JSON.parse(scenarios([...BASE, "--entry", "complete_order", "--via", "facts", "--json"]).stdout) as ScenariosDocument;
    expect(facts.targets.some((target) => target.candidate === true)).toBe(false);
    expect(facts.corpus.excluded).toEqual(["file:test/**"]);
  });
});

describe("scenarios targets: usage errors", () => {
  const refused = (args: readonly string[]): string => {
    const { code, stdout, stderr } = scenarios(args);
    expect([code, stdout]).toEqual([EXIT.USAGE, ""]);
    return stderr;
  };

  it("a missing or unknown verb lists the verbs there are: targets and join", () => {
    expect(refused([])).toContain("scenarios needs a verb");
    expect(refused([])).toContain("Verbs: targets, join.");
    for (const verb of ["write", "run", "nonsense"]) {
      const stderr = refused([verb, MODEL, "--boundaries", BOUNDARIES, "--entry", "complete_order"]);
      expect(stderr).toContain(`unknown scenarios verb '${verb}'`);
      expect(stderr).toContain("Verbs: targets, join.");
    }
  });

  it("needs --boundaries and --entry", () => {
    expect(refused(["targets", MODEL, "--entry", "complete_order"])).toContain("scenarios targets needs --boundaries FILE");
    expect(refused(["targets", MODEL, "--boundaries", BOUNDARIES])).toContain("scenarios targets needs --entry ID|NAME");
  });

  it("a selector that names no rule within reach lists the entry's codes", () => {
    const stderr = refused([...BASE, "--entry", "complete_order", "--fail", "CANCEL_FORBIDDEN"]);
    expect(stderr).toContain('--fail/--pass "CANCEL_FORBIDDEN" names no rule within reach of complete_order');
    expect(stderr).toContain("Codes within reach: AMOUNT_NEGATIVE, CORRUPT_ROW, INPUT_INVALID, MAIL_REJECTED, ORDER_ALREADY_COMPLETED, UNAUTHORIZED.");
  });

  it("an entry nobody answers to lists every entry; one two answer to lists both", () => {
    const none = refused([...BASE, "--entry", "complete"]);
    expect(none).toContain('--entry "complete": no entry has this id, name or label');
    expect(none).toContain("The entries (4), those that declare a name first:");
    expect(none).toContain("  complete_order  ts:app%2Froutes.ts/routes#11:13");
    const several = refused([...BASE, "--entry", "cancel_order"]);
    expect(several).toContain('--entry "cancel_order": 2 entries answer to it');
    expect(several).toContain("  cancel_order  ts:app%2Froutes-v2.ts/routesV2#10:13");
    expect(several).toContain("  cancel_order  ts:app%2Froutes.ts/routes#26:13");
    expect(scenarios([...BASE, "--entry", "ts:app%2Froutes.ts/routes#26:13"]).code).toBe(EXIT.OK);
  });

  it("a number that names no rule says a number holds for one --via and --exclude set; a code does not", () => {
    expect(refused([...BASE, "--entry", "complete_order", "--fail", "0"])).toContain("A number holds for one --via and --exclude set: rules are numbered over the whole document, so CODE@file:line is the selector that survives.");
    expect(refused([...BASE, "--entry", "complete_order", "--fail", "NOPE"])).not.toContain("A number holds");
  });

  it("an unknown entry among many lists at most 20, those that declare a name first, then says how many more", () => {
    const entry = (index: number, named: boolean): BehaviourEntry =>
      ({ id: `ts:m/e${index}`, label: named ? `op_${index}` : `GET /e${index}`, ...(named ? { declared: { name: `op_${index}` } } : {}), rules: [] }) as unknown as BehaviourEntry;
    // 30 entries, the named ones (every third) scattered: 10 named, 20 not.
    const entries = Array.from({ length: 30 }, (_, index) => entry(index, index % 3 === 2));
    const document = { kind: "codegraph.behaviour/1", corpus: { name: "c", producer: "p", excluded: [] }, entries, operations: {}, rules: [], structures: {}, unreached: [] } as unknown as BehaviourDocument;
    const result = targetsOf(document, { entry: "nothing", fail: [], pass: [] });
    if (!("error" in result)) throw new Error("expected an error");
    expect(result.error.kind === "no-entry" && result.error.candidates.length).toBe(30);
    const hint = usageOf(result.error, document).hint ?? "";
    const listed = hint.split("\n").filter((line) => line.startsWith("  "));
    expect(listed).toHaveLength(20);
    expect(listed.slice(0, 10).map((line) => line.trim().split(" ")[0])).toEqual(entries.filter((_, index) => index % 3 === 2).map((e) => e.label));
    expect(listed.slice(10).map((line) => line.trim().split("  ")[0])).toEqual(entries.filter((_, index) => index % 3 !== 2).slice(0, 10).map((e) => e.label));
    expect(hint.split("\n")[0]).toBe("The entries (30), those that declare a name first:");
    expect(hint.split("\n").at(-1)).toBe("… and 10 more: codegraph behaviour lists every entry.");
  });

  it("an unknown entry among few lists them all, with no line about more", () => {
    const hint = refused([...BASE, "--entry", "complete"]);
    expect(hint).not.toContain("more:");
  });

  it("refuses a --via it does not know and a selector it cannot read, by name", () => {
    expect(refused([...BASE, "--entry", "complete_order", "--via", "guesses"])).toContain("--via");
    expect(refused(["targets", MODEL, "--boundaries", BOUNDARIES, "--entry", "complete_order", "--exclude", "nonsense:x"])).toContain("--exclude");
  });

  it("parses the verb and the model, the model defaulted like boundaries'", () => {
    const invocation = parseInvocation(["scenarios", ...BASE, "--entry", "x", "--fail", "1", "--fail", "A", "--pass", "B"]);
    expect(invocation).toMatchObject({ kind: "run", command: "scenarios", options: { verb: "targets", models: [MODEL], entry: "x", fail: ["1", "A"], pass: ["B"], via: "dispatch", json: false } });
    expect(() => parseInvocation(["scenarios", "targets", MODEL, MODEL, "--boundaries", BOUNDARIES, "--entry", "x"])).toThrow(UsageError);
    expect(parseInvocation(["scenarios", "--help"])).toEqual({ kind: "help", command: SCENARIOS_SPEC });
  });
});
