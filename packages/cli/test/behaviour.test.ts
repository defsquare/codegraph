import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BEHAVIOUR_KIND, type BehaviourDocument } from "@codegraph/behaviour";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * `codegraph behaviour` (PLAN.md §27). What is checked here is the COMMAND's
 * contract — the document on stdout or in `--out`, the page in `--html`, the
 * counts on stderr, the flags reaching the builder — not the builder's rules,
 * which are `@codegraph/behaviour`'s suite.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ELIXIR = join(ROOT, "fixtures/elixir/expected/model.jsonl");
const PHOENIX = join(ROOT, "plugin/references/stacks/phoenix.json");

function behaviour(args: readonly string[]): { code: number; stdout: string; stderr: string; files: ReadonlyMap<string, string> } {
  const io = captureIo();
  const code = runSync(["behaviour", ...args], io);
  return { code, stdout: io.stdout(), stderr: io.stderr(), files: io.files() };
}

describe("behaviour: the document", () => {
  it("writes the document on stdout and what it holds on stderr", () => {
    const { code, stdout, stderr } = behaviour([ELIXIR, "--boundaries", PHOENIX]);
    expect(code).toBe(EXIT.OK);
    const document = JSON.parse(stdout) as BehaviourDocument;
    expect(document.kind).toBe(BEHAVIOUR_KIND);
    expect(document.entries.length).toBeGreaterThan(0);
    expect(document.corpus.producer).toMatch(/^codegraph-elixir \d/u);
    for (const entry of document.entries) expect(document.operations[entry.id], entry.id).toBeDefined();
    expect(stderr).toMatch(/^behaviour: \d+ entry points?, \d+ operations?, \d+ rules? \(\d+ on a request path\), \d+ structures?; \d+ raise sites? no entry point reaches\.$/mu);
    expect(stderr).toContain("via: dispatch");
    expect(stdout).not.toContain("behaviour: ");
  });

  it("is byte-identical across runs", () => {
    expect(behaviour([ELIXIR, "--boundaries", PHOENIX]).stdout).toBe(behaviour([ELIXIR, "--boundaries", PHOENIX]).stdout);
  });

  it("--out and --html write the document and the page that carries it, leaving stdout empty", () => {
    const { code, stdout, stderr, files } = behaviour([ELIXIR, "--boundaries", PHOENIX, "--out", "/ws/behaviour.json", "--html", "/ws/behaviour.html"]);
    expect(code).toBe(EXIT.OK);
    expect(stdout).toBe("");
    const document = JSON.parse(files.get("/ws/behaviour.json")!) as BehaviourDocument;
    const page = files.get("/ws/behaviour.html")!;
    expect(page.startsWith("<!DOCTYPE html>")).toBe(true);
    const carried = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/u.exec(page)![1]!;
    expect(JSON.parse(carried)).toEqual(document);
    expect(stderr).toMatch(/wrote \d+ bytes to \/ws\/behaviour\.json\./u);
    expect(stderr).toMatch(/wrote \d+ bytes to \/ws\/behaviour\.html\./u);
  });

  it("--html alone writes the page and prints no document", () => {
    const { stdout, files } = behaviour([ELIXIR, "--boundaries", PHOENIX, "--html", "/ws/page.html"]);
    expect(stdout).toBe("");
    expect([...files.keys()]).toEqual(["/ws/page.html"]);
  });
});

describe("behaviour: flags", () => {
  it("--exclude keeps flows out of what it names, and the document says so", () => {
    const { stdout } = behaviour([ELIXIR, "--boundaries", PHOENIX, "--exclude", "file:**/stock.ex", "--exclude", "name:Nothing"]);
    expect((JSON.parse(stdout) as BehaviourDocument).corpus.excluded).toEqual(["file:**/stock.ex", "name:Nothing"]);
  });

  it("--via facts stops at what is written", () => {
    const { code, stderr } = behaviour([ELIXIR, "--boundaries", PHOENIX, "--via", "facts"]);
    expect(code).toBe(EXIT.OK);
    expect(stderr).toContain("via: facts");
  });

  it("is refused without a boundaries file: nothing else says what an entry point is", () => {
    const { code, stdout, stderr } = behaviour([ELIXIR]);
    expect(code).toBe(EXIT.USAGE);
    expect(stdout).toBe("");
    expect(stderr).toContain("behaviour needs --boundaries FILE");
  });

  it("refuses a --via it does not know and a selector it cannot read, by name", () => {
    const via = behaviour([ELIXIR, "--boundaries", PHOENIX, "--via", "guesses"]);
    expect([via.code, via.stdout]).toEqual([EXIT.USAGE, ""]);
    expect(via.stderr).toContain("--via");
    const exclude = behaviour([ELIXIR, "--boundaries", PHOENIX, "--exclude", "nonsense:x"]);
    expect([exclude.code, exclude.stdout]).toEqual([EXIT.USAGE, ""]);
    expect(exclude.stderr).toContain("--exclude");
  });
});
