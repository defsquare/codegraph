import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parseReadings } from "@codegraph/domain";
import type { ScenariosDocument } from "@codegraph/scenarios";
import { parseInvocation } from "../src/args.js";
import { noStoreError } from "../src/commands/domain.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { importSidecar, kindsOf, recordsFromReadings, scratchModel, sidecarOf } from "./domain-store.js";

/**
 * `codegraph scenarios join` (PLAN.md §32.4, M32b). The COMMAND's contract: the two sources and the flags that
 * choose them, the text and the JSON (pinned beside the fixture), the documents refused on receipt, and the
 * lowered model built end to end from a store of the fixture's readings, with no provider. What a join is, is
 * `@codegraph/scenarios`' suite.
 *
 * `CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test scenarios` rewrites the pins; read the diff.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURE = join(ROOT, "fixtures/scenarios");
const MODEL = join(FIXTURE, "expected/model.jsonl");
const BOUNDARIES = join(FIXTURE, "boundaries.json");
const REFUSALS = join(FIXTURE, "refusals.json");
const TWIN = join(FIXTURE, "twin.json");
const BASE = ["join", MODEL, "--boundaries", BOUNDARIES, "--exclude", "file:test/**", "--entry", "complete_order"];
const BY_CODE = [...BASE, "--refusals", REFUSALS, "--twin", TWIN];

function scenarios(args: readonly string[]): { code: number; stdout: string; stderr: string; files: ReadonlyMap<string, string> } {
  const io = captureIo();
  const code = runSync(["scenarios", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr(), files: io.files() };
}

function pinned(name: string, actual: string): string {
  const path = join(FIXTURE, "expected", name);
  if (process.env["CODEGRAPH_UPDATE_SNAPSHOTS"] !== undefined) writeFileSync(path, actual, "utf8");
  expect(existsSync(path), `write it: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test scenarios`).toBe(true);
  return readFileSync(path, "utf8");
}

const refused = (args: readonly string[]): string => {
  const { code, stdout, stderr } = scenarios(args);
  expect([code, stdout]).toEqual([EXIT.USAGE, ""]);
  return stderr;
};

const scratch = (name: string, text: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "codegraph-join-")), name);
  writeFileSync(path, text);
  return path;
};

describe("scenarios join: a refusals document, through the twin document", () => {
  it("prints the entry's command, each target with what it joined and by what, and the findings, pinned", () => {
    const { code, stdout, stderr } = scenarios(BY_CODE);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(pinned("complete_order.join.txt", stdout));
    expect(stderr).toBe(
      "via: dispatch; exclude: file:test/**\n" +
        `join: the refusals document ${REFUSALS}, through the twin document ${TWIN}\n` +
        "join: complete_order — CompleteOrder, by code; 5 of 7 targets joined; 5 findings.\n",
    );
  });

  it("--json prints the codegraph.scenarios/1 document with its join, pinned; --out writes the same bytes", () => {
    const { code, stdout } = scenarios([...BY_CODE, "--json", "--out", "/ws/join.json"]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(pinned("complete_order.join.json", stdout));
    const document = JSON.parse(stdout) as ScenariosDocument;
    expect(document.join?.command?.name).toBe("CompleteOrder");
    expect(scenarios([...BY_CODE, "--out", "/ws/join.json"]).files.get("/ws/join.json")).toBe(stdout);
  });

  it("is byte-identical across runs", () => {
    expect(scenarios(BY_CODE).stdout).toBe(scenarios(BY_CODE).stdout);
    expect(scenarios([...BY_CODE, "--json"]).stdout).toBe(scenarios([...BY_CODE, "--json"]).stdout);
  });

  it("leaves targets' output as it was: no join member in its document", () => {
    const targets = scenarios(["targets", MODEL, "--boundaries", BOUNDARIES, "--exclude", "file:test/**", "--entry", "complete_order", "--json"]).stdout;
    expect(targets).toBe(readFileSync(join(FIXTURE, "expected/complete_order.targets.json"), "utf8"));
    expect(targets).not.toContain('"join"');
    expect(targets).not.toContain('"joined"');
  });

  it("an entry with no command still lists its targets, each not joined", () => {
    const { code, stdout } = scenarios(["join", MODEL, "--boundaries", BOUNDARIES, "--entry", "ts:app%2Froutes.ts/routes#26:13", "--refusals", REFUSALS, "--twin", TWIN]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toContain("  command  none: see no-command below\n");
    expect(stdout).toContain("  joined   not joined: the entry has no command\n");
    expect(stdout).toContain('  no-command  the twin document leaves "cancel_order" unbound: "cancelling is not in the model yet"\n');
  });
});

describe("scenarios join: usage errors", () => {
  it("--refusals without --twin, and --twin without --refusals, each say why", () => {
    const one = refused([...BASE, "--refusals", REFUSALS]);
    expect(one).toContain("--refusals needs --twin FILE");
    expect(one).toContain("joined through the twin document that binds the name the entry declares to a command");
    const other = refused([...BASE, "--twin", TWIN]);
    expect(other).toContain("--twin needs --refusals FILE");
    expect(other).toContain("The twin document gives the entry's command");
  });

  it("refuses the lowered model's inputs beside --refusals, and the join's flags on targets", () => {
    expect(refused([...BY_CODE, "--insights", "x.db"])).toContain("--insights is read to lower the domain model, which --refusals replaces");
    expect(refused(["targets", MODEL, "--boundaries", BOUNDARIES, "--entry", "complete_order", "--twin", TWIN])).toContain("--twin is a flag of 'scenarios join', not of 'scenarios targets'");
  });

  it("a malformed refusals document is refused with every fault and its path, before any model is read", () => {
    const path = scratch("refusals.json", JSON.stringify({ kind: "codegraph.refusals/1", commands: [{ command: "CompleteOrder", operation: "", refusals: [{ code: "X" }] }] }));
    const stderr = refused([...BASE, "--refusals", path, "--twin", TWIN]);
    expect(stderr).toContain(`--refusals ${path}: 2 faults\n`);
    expect(stderr).toContain("  $.commands[0].operation: expected the name of the operation that handles it, a non-empty text\n");
    expect(stderr).toContain("  $.commands[0].refusals[0].kind: expected the kind of rejection");
    expect(refused([...BASE, "--refusals", join(FIXTURE, "nothing.json"), "--twin", TWIN])).toContain("nothing.json: no such file");
    expect(refused([...BASE, "--refusals", scratch("bad.json", "{"), "--twin", TWIN])).toContain("not JSON");
  });

  it("a malformed twin document is refused with what is wrong", () => {
    const path = scratch("twin.json", JSON.stringify({ operations: { complete_order: { command: "CompleteOrder", read: "Order" } } }));
    const stderr = refused([...BASE, "--refusals", REFUSALS, "--twin", path]);
    expect(stderr).toContain(`--twin ${path}: 1 fault\n`);
    expect(stderr).toContain('$.operations["complete_order"]: states command and read of command, read, list, created, evaluate, unbound: exactly one is expected');
  });

  it("parses the verb and the flags", () => {
    expect(parseInvocation(["scenarios", ...BY_CODE])).toMatchObject({
      kind: "run",
      command: "scenarios",
      options: { verb: "join", models: [MODEL], entry: "complete_order", refusals: REFUSALS, twin: TWIN, insights: undefined, contexts: undefined },
    });
  });
});

describe("scenarios join: the lowered model, end to end on a store of the fixture's readings", () => {
  let model: string;
  beforeAll(async () => {
    const made = scratchModel("scenarios");
    model = made.model;
    const readings = parseReadings(JSON.parse(readFileSync(join(FIXTURE, "readings.json"), "utf8")));
    await importSidecar(model, sidecarOf(recordsFromReadings(readings, kindsOf(model)), "ts"));
  });
  const lowered = (): string[] => ["join", model, "--boundaries", BOUNDARIES, "--exclude", "file:test/**", "--entry", "complete_order"];
  const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

  it("joins by line, pinned, and says where the model came from", () => {
    const { code, stdout, stderr } = scenarios(lowered());
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe(pinned("complete_order.join-lowered.txt", stdout));
    expect(stderr).toContain(`join: the domain model lowered from ${join(model, "..", "model.insights.db")} (read-only)\n`);
    expect(stderr).toContain("join: complete_order — CompleteOrder, by line; 3 of 7 targets joined; 6 findings.\n");
    const document = JSON.parse(scenarios([...lowered(), "--json"]).stdout) as ScenariosDocument;
    expect(document.join?.source).toBe("lowered");
    expect(document.targets.find((target) => target.rule === 1)?.joined).toEqual([{ by: "line", kind: "precondition", name: "signedIn", at: { file: "app/routes.ts", line: 13 }, text: "Sign in first" }]);
  });

  it("reads the store read-only, and leaves nothing beside it", () => {
    const db = join(model, "..", "model.insights.db");
    const before = { db: sha256(db), files: readdirSync(join(model, "..")).sort() };
    scenarios(lowered());
    expect(sha256(db)).toBe(before.db);
    expect(readdirSync(join(model, "..")).sort()).toEqual(before.files);
  });

  it("with no store, stops with the message codegraph domain gives", () => {
    const bare = scratchModel("scenarios").model;
    const stderr = refused(["join", bare, "--boundaries", BOUNDARIES, "--entry", "complete_order"]);
    expect(stderr).toContain(noStoreError(join(bare, "..", "model.insights.db"), false).message);
  });
});
