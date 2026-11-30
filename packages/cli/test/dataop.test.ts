import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `codegraph dataop` (PLAN.md §26.5). What is checked here is the COMMAND's
 * contract — stream purity, exit codes, the flags reaching the lowering — not
 * the lowering's rules, which are `@codegraph/dataop`'s suite (its three
 * properties run on every fixture there). Nothing pins a count of the Java
 * fixture, which another step regenerates.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const JAVA = join(ROOT, "fixtures/java/expected/model.jsonl");
const PYTHON = join(ROOT, "fixtures/python/expected/model.jsonl");
const scratch = mkdtempSync(join(tmpdir(), "codegraph-dataop-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function dataop(args: readonly string[]): { code: number; stdout: string; stderr: string; files: ReadonlyMap<string, string> } {
  const io = captureIo();
  const code = runSync(["dataop", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr(), files: io.files() };
}

describe("dataop: the artifact", () => {
  it("writes the .dataop text on stdout and the summary on stderr", () => {
    const { code, stdout, stderr } = dataop([JAVA]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toMatch(/^\/\/ A Data & Operation model lowered by codegraph/u);
    expect(stdout).toContain("\nmodel src observed {\n");
    expect(stdout).toContain("  module com.acme.order {\n");
    expect(stdout.endsWith("}\n")).toBe(true);
    expect(stdout).not.toMatch(/^lowered: /mu);
    expect(stderr).toMatch(/^lowered: \d+ modules?, \d+ structs?/mu);
    expect(stderr).toMatch(/^edges \(invocation, access, throws\): \d+ declared, \d+ not declared\.$/mu);
    expect(stderr).not.toContain("model src observed");
  });

  it("is byte-identical across runs", () => {
    expect(dataop([JAVA]).stdout).toBe(dataop([JAVA]).stdout);
  });

  it("lowers another language, stating its fallback in the header", () => {
    const { code, stdout } = dataop([PYTHON]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toContain("// receivers (python, contract");
    expect(stdout).toContain("the profile licenses TWithReceiver on no kind");
  });
});

describe("dataop: flags", () => {
  it("--out writes the file and confirms on stderr, leaving stdout empty", () => {
    const path = join(scratch, "model.dataop");
    const { code, stdout, stderr, files } = dataop([JAVA, "--out", path]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe("");
    expect(stderr).toContain(`bytes to ${path}`);
    expect(files.get(path)).toBe(dataop([JAVA]).stdout);
  });

  it("--name names the model; a name the grammar refuses is a usage error", () => {
    expect(dataop([JAVA, "--name", "order-service"]).stdout).toContain("\nmodel order-service observed {\n");
    const bad = dataop([JAVA, "--name", "Order Service"]);
    expect(bad.code).toBe(EXIT.USAGE);
    expect(bad.stdout).toBe("");
    expect(bad.stderr).toContain("not a model name");
  });

  it("--scope lowers the modules it selects; what falls outside is external", () => {
    const { code, stdout } = dataop([JAVA, "--scope", "module:com.acme.order.adapter"]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toContain("  module com.acme.order.adapter {\n");
    expect(stdout).not.toContain("  module com.acme.order {\n");
  });

  it("--scope that selects nothing, or a term that does not parse, is a usage error", () => {
    expect(dataop([JAVA, "--scope", "module:no.such.module"]).code).toBe(EXIT.USAGE);
    const bad = dataop([JAVA, "--scope", "colour:blue"]);
    expect(bad.code).toBe(EXIT.USAGE);
    expect(bad.stderr).toContain("--scope");
  });

  it("--boundaries marks the entry inventory's operations `entry`, and none are marked without it", () => {
    const table = join(scratch, "stack.json");
    writeFileSync(table, JSON.stringify({ annotations: { Audited: "inbound command" } }), "utf8");
    const { code, stdout, stderr } = dataop([JAVA, "--boundaries", table]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toMatch(/entry operation discount\(/u);
    expect(stderr).toMatch(/^boundaries: .* — \d+ entry rows?(, \d+ uncalled and named by no rule \(not marked\))?\.$/mu);
    expect(dataop([JAVA]).stdout).not.toContain("entry operation");
  });

  it("--boundaries writes an uncalled operation a rule NAMES `entry?`, a rule read at the declaration `entry`", () => {
    const table = join(scratch, "inferred.json");
    // An `operations` rule names an uncalled operation: found by its name and its position in the graph, not by a rule at the declaration.
    writeFileSync(table, JSON.stringify({ annotations: { Audited: "inbound command" }, operations: { bill: "inbound command" } }), "utf8");
    const { code, stdout } = dataop([JAVA, "--boundaries", table]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toMatch(/\n {6}entry operation discount\(/u);
    expect(stdout).toMatch(/\n {6}entry\? operation bill\(/u);
    // The one named row and no other: the rest of the uncalled operations stay unmarked.
    expect(stdout.match(/entry\? operation /gu)).toHaveLength(1);
  });

  it("--boundaries leaves an uncalled operation no rule names unmarked: a position in the graph is not an entry", () => {
    const table = join(scratch, "residue.json");
    // No `operations` rule: every `no caller` row is the unclassified residue (stimulus null).
    writeFileSync(table, JSON.stringify({ annotations: { Audited: "inbound command" } }), "utf8");
    const { code, stdout, stderr } = dataop([JAVA, "--boundaries", table]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toMatch(/\n {6}entry operation discount\(/u);
    expect(stdout).not.toMatch(/entry\? operation /u);
    expect(stderr).toMatch(/^boundaries: .* — \d+ entry rows?, \d+ uncalled and named by no rule \(not marked\)\.$/mu);
  });

  it("refuses an unreadable boundaries file before reading the model", () => {
    const { code, stderr } = dataop([JAVA, "--boundaries", join(scratch, "missing.json")]);
    expect(code).toBe(EXIT.USAGE);
    expect(stderr).toContain("--boundaries");
  });
});

describe("dataop: through the real dispatcher", () => {
  it("appears in the global help, and has its own", () => {
    const io = captureIo();
    expect(runSync(["--help"], io)).toBe(EXIT.OK);
    expect(io.stdout()).toContain("dataop");
    const own = captureIo();
    expect(runSync(["dataop", "--help"], own)).toBe(EXIT.OK);
    for (const flag of ["--out", "--name", "--boundaries", "--scope"]) expect(own.stdout()).toContain(flag);
  });
});
