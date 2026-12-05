import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CLASSIFICATIONS, CONTEXTS_KIND, MAP_PATTERNS, parseContexts } from "@codegraph/domain";
import { parseInvocation } from "../src/args.js";
import { REPO_ROOT, commandLines, fences, readDoc } from "./plugin-support.js";

/**
 * THE CONTEXTS DOCUMENTATION IS CHECKED (PLAN.md §31.8), as the boundaries
 * documentation is (docs-boundaries.test.ts): every fenced ```json block of
 * `README.md`, `docs/**` and `website/content/**` whose `kind` is
 * `codegraph.contexts/1` parses; the reference page's two vocabulary tables are
 * the package's constants; each `codegraph` command in its ```bash blocks is
 * accepted by the parser the CLI uses; the fixture's file is the page's example.
 */

const SOURCES = ["README.md", "docs", "website/content"];
const PAGE_PATH = "reference/contexts.md";
const PAGE = readDoc(PAGE_PATH);

function markdownFiles(path: string): string[] {
  if (statSync(path).isFile()) return path.endsWith(".md") ? [path] : [];
  return readdirSync(path)
    .sort()
    .flatMap((entry) => markdownFiles(join(path, entry)));
}

const EXAMPLES = SOURCES.flatMap((source) => markdownFiles(join(REPO_ROOT, source))).flatMap((file) =>
  fences(readFileSync(file, "utf8"))
    .filter((fence) => fence.lang === "json" && fence.text.includes(CONTEXTS_KIND))
    .map((fence) => ({ where: `${relative(REPO_ROOT, file)}:${fence.line}`, text: fence.text })),
);

/** The first column of the one-column table headed `| TITLE |`. */
function column(title: string): string[] {
  const start = PAGE.indexOf(`| ${title} |\n|---|`);
  expect(start, title).toBeGreaterThan(0);
  const rows: string[] = [];
  for (const line of PAGE.slice(start).split("\n").slice(2)) {
    const cell = /^\| `([^`]+)` \|$/u.exec(line);
    if (cell === null) break;
    rows.push(cell[1]!);
  }
  return rows;
}

describe("the contexts examples of the documentation", () => {
  it("are found: the reference page's and docs/domain.md's", () => {
    expect(EXAMPLES.filter((example) => example.where.includes(PAGE_PATH)).length).toBeGreaterThanOrEqual(1);
    expect(EXAMPLES.filter((example) => example.where.startsWith("docs/domain.md")).length).toBeGreaterThanOrEqual(1);
  });

  it.each(EXAMPLES.map((example) => [example.where, example.text] as const))("%s parses", (_where, text) => {
    expect(parseContexts(JSON.parse(text)).contexts.length).toBeGreaterThan(0);
  });

  it("the page's complete example is the fixture's file", () => {
    const fixture = JSON.parse(readFileSync(join(REPO_ROOT, "fixtures/typescript/contexts.json"), "utf8")) as unknown;
    const page = EXAMPLES.find((example) => example.where.includes(PAGE_PATH));
    expect(JSON.parse(page!.text)).toEqual(fixture);
  });
});

describe("the reference page", () => {
  it("lists the package's vocabularies, word for word and in order", () => {
    expect(column("Pattern")).toEqual(MAP_PATTERNS);
    expect(column("Classification")).toEqual(CLASSIFICATIONS);
  });

  it("writes only commands the CLI accepts", () => {
    const lines = commandLines(PAGE_PATH, PAGE).filter((line) => line.words[0] === "codegraph");
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) expect(() => parseInvocation(line.words.slice(1)), line.at).not.toThrow();
  });
});
