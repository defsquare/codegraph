import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNDARIES_KIND, EFFECTS, STIMULUS_KINDS, SYSTEM_KINDS, parseBoundaries, parseRuleName } from "@codegraph/analyzer";
import { DOMAIN_CONCEPTS } from "@codegraph/insights";
import { REPORTS, parseInvocation } from "../src/args.js";
import { REPO_ROOT, commandLines, fences, readDoc } from "./plugin-support.js";

/**
 * THE BOUNDARIES DOCUMENTATION IS CHECKED (PLAN §25.2, M24b).
 *
 * A `codegraph.boundaries/1` example that stopped matching the parser still
 * looks like a file; a vocabulary table that lost a word still reads as
 * complete. So: every fenced ```json block of `README.md`, `docs/**` and
 * `website/content/**` whose `kind` is `codegraph.boundaries/1` parses; the
 * reference page's three vocabulary tables are the analyzer's constants; each
 * rule name it shows parses; each `codegraph analyze` command in its ```bash
 * blocks is accepted by the parser the CLI uses.
 */

const SOURCES = ["README.md", "docs", "website/content"];
const PAGE_PATH = "reference/boundaries.md";
const PAGE = readDoc(PAGE_PATH);

function markdownFiles(path: string): string[] {
  if (statSync(path).isFile()) return path.endsWith(".md") ? [path] : [];
  return readdirSync(path)
    .sort()
    .flatMap((entry) => markdownFiles(join(path, entry)));
}

const EXAMPLES = SOURCES.flatMap((source) => markdownFiles(join(REPO_ROOT, source))).flatMap((file) =>
  fences(readFileSync(file, "utf8"))
    .filter((fence) => fence.lang === "json" && fence.text.includes(BOUNDARIES_KIND))
    .map((fence) => ({ where: `${relative(REPO_ROOT, file)}:${fence.line}`, text: fence.text })),
);

/** The first column of the one-column table headed `| TITLE |`. */
function column(title: string): string[] {
  const start = PAGE.indexOf(`| ${title} |\n|---|`);
  expect(start, title).toBeGreaterThan(0);
  const rows: string[] = [];
  for (const line of PAGE.slice(start).split("\n").slice(2)) {
    const cell = /^\| `([^`]+)` \|$/.exec(line);
    if (cell === null) break;
    rows.push(cell[1]!);
  }
  return rows;
}

describe("the boundaries examples of the documentation", () => {
  it("are found: the reference page's four at least", () => {
    expect(EXAMPLES.filter((example) => example.where.includes(PAGE_PATH)).length).toBeGreaterThanOrEqual(3);
  });

  it.each(EXAMPLES.map((example) => [example.where, example.text] as const))("%s parses", (_where, text) => {
    const boundaries = parseBoundaries(JSON.parse(text));
    expect(boundaries.rules.length).toBeGreaterThan(0);
  });
});

describe("the reference page", () => {
  it("lists the analyzer's vocabularies, word for word and in order", () => {
    expect(column("Stimulus")).toEqual(STIMULUS_KINDS);
    expect(column("System")).toEqual(SYSTEM_KINDS);
    expect(column("Effect")).toEqual(EFFECTS);
  });

  it("shows rule names that parse back", () => {
    const names = [...PAGE.matchAll(/`((?:inbound|outbound)\.[a-z]+:[^`]+)`/g)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) expect(parseRuleName(name), name).toBeDefined();
  });

  it("writes only commands the CLI accepts", () => {
    const lines = commandLines(PAGE_PATH, PAGE).filter((line) => line.words[0] === "codegraph");
    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const line of lines) expect(() => parseInvocation(line.words.slice(1)), line.at).not.toThrow();
  });

  it("lists the concepts a concepts rule takes: explain's type vocabulary, word for word and in order", () => {
    const listed = /a type record takes — (.+?) — compared exactly/su.exec(PAGE)?.[1];
    expect(listed).toBeDefined();
    expect([...listed!.matchAll(/`([^`]+)`/gu)].map((match) => match[1])).toEqual(DOMAIN_CONCEPTS);
  });

  it("the analyze page names every report", () => {
    expect(readDoc("reference/cli/analyze.md")).toContain(`--report <${REPORTS.join("|")}>`);
  });
});
