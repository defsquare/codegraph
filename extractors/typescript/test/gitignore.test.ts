import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extract } from "../src/extraction.js";
import { compileGitignore, IgnoreStack } from "../src/gitignore.js";
import { VERSION } from "../src/main.js";
import { renderKey } from "../src/model/keys.js";
import { parseOptions } from "../src/options.js";
import { Progress } from "../src/progress.js";

/** One `.gitignore` at `/r`, asked about a path relative to it. */
function ignored(lines: string, path: string, isDirectory = false): boolean {
  return IgnoreStack.empty().with(compileGitignore(lines, "/r")).ignored(`/r/${path}`, isDirectory);
}

describe("gitignore patterns (git's rules)", () => {
  it("a slash-free pattern matches a name at any depth", () => {
    expect(ignored("generated", "generated", true)).toBe(true);
    expect(ignored("generated", "a/b/generated", true)).toBe(true);
    expect(ignored("*.gen.ts", "src/deep/x.gen.ts")).toBe(true);
    expect(ignored("*.gen.ts", "src/x.ts")).toBe(false);
  });

  it("a leading or middle slash anchors the pattern to the .gitignore's directory", () => {
    expect(ignored("/build", "build", true)).toBe(true);
    expect(ignored("/build", "src/build", true)).toBe(false);
    expect(ignored("src/gen", "src/gen", true)).toBe(true);
    expect(ignored("src/gen", "lib/src/gen", true)).toBe(false);
  });

  it("a trailing slash matches directories only", () => {
    expect(ignored("out/", "out", true)).toBe(true);
    expect(ignored("out/", "out")).toBe(false);
  });

  it("* and ? never cross a slash; ** does", () => {
    expect(ignored("src/*.ts", "src/a.ts")).toBe(true);
    expect(ignored("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(ignored("a?.ts", "ab.ts")).toBe(true);
    expect(ignored("a?.ts", "a/.ts")).toBe(false);
    expect(ignored("**/fixtures", "x/y/fixtures", true)).toBe(true);
    expect(ignored("**/fixtures", "fixtures", true)).toBe(true);
    expect(ignored("a/**/b", "a/b", true)).toBe(true);
    expect(ignored("a/**/b", "a/x/y/b", true)).toBe(true);
    expect(ignored("vendor/**", "vendor/x/y.ts")).toBe(true);
    expect(ignored("vendor/**", "vendor", true)).toBe(false);
  });

  it("character classes, ranges and their negation", () => {
    expect(ignored("v[0-9].ts", "v3.ts")).toBe(true);
    expect(ignored("v[0-9].ts", "vx.ts")).toBe(false);
    expect(ignored("v[!0-9].ts", "vx.ts")).toBe(true);
    expect(ignored("v[^0-9].ts", "v3.ts")).toBe(false);
  });

  it("the last matching line wins, ! re-includes, comments and blanks are nothing", () => {
    expect(ignored("*.ts\n!keep.ts", "keep.ts")).toBe(false);
    expect(ignored("*.ts\n!keep.ts", "drop.ts")).toBe(true);
    expect(ignored("!keep.ts\n*.ts", "keep.ts")).toBe(true);
    expect(ignored("# a comment\n\n   \n", "a.ts")).toBe(false);
    expect(ignored("\\#literal.ts", "#literal.ts")).toBe(true);
    expect(ignored("\\!bang.ts", "!bang.ts")).toBe(true);
  });

  it("trailing spaces are dropped unless escaped; regex characters are literal", () => {
    expect(ignored("a.ts   ", "a.ts")).toBe(true);
    expect(ignored("a.ts\\ ", "a.ts ")).toBe(true);
    expect(ignored("a+b(1).ts", "a+b(1).ts")).toBe(true);
    expect(ignored("a.ts", "aXts")).toBe(false);
  });

  it("a deeper .gitignore overrides a shallower one; a path outside a base is not its business", () => {
    const stack = IgnoreStack.empty()
      .with(compileGitignore("*.gen.ts", "/r"))
      .with(compileGitignore("!keep.gen.ts", "/r/pkg"));
    expect(stack.ignored("/r/pkg/keep.gen.ts", false)).toBe(false);
    expect(stack.ignored("/r/pkg/x.gen.ts", false)).toBe(true);
    expect(stack.ignored("/r/keep.gen.ts", false)).toBe(true);
    expect(IgnoreStack.empty().with(compileGitignore("*", "/r/pkg")).ignored("/r/other.ts", false)).toBe(false);
  });
});

// ------------------------------------------------------- end to end ----

const scratch = mkdtempSync(join(tmpdir(), "codegraph-ts-gitignore-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function write(path: string, text: string): void {
  const full = join(scratch, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
}

// A repository whose top-level .gitignore applies to the root `app` below it.
mkdirSync(join(scratch, "repo", ".git"), { recursive: true });
write("repo/.gitignore", "generated/\n*.local.ts\n");
write("repo/app/tsconfig.json", JSON.stringify({ compilerOptions: { types: [] } }));
write("repo/app/.gitignore", "/scratch\n!keep.local.ts\n");
write("repo/app/src/main.ts", 'import { Api } from "../generated/api.js";\nexport class Main { api?: Api; }\n');
write("repo/app/src/keep.local.ts", "export const keep = 1;\n");
write("repo/app/src/drop.local.ts", "export const drop = 1;\n");
write("repo/app/generated/api.ts", "export class Api {}\n");
write("repo/app/scratch/tmp.ts", "export const tmp = 1;\n");
write("repo/app/src/scratch/kept.ts", "export const kept = 1;\n");
write("repo/app/lib/.gitignore", "*\n!.gitignore\n");
write("repo/app/lib/hidden.ts", "export const hidden = 1;\n");

function run(gitignore: boolean): { files: string[]; entities: string[]; edges: string[]; gitignored: number } {
  const { model, corpus } = extract(
    {
      sources: ["app"],
      cwd: join(scratch, "repo"),
      repository: undefined,
      tsconfig: undefined,
      allowJs: false,
      ignoreNodeModules: false,
      gitignore,
    },
    Progress.silent(),
    VERSION,
  );
  return {
    files: corpus.files.map((file) => corpus.relative(file)),
    entities: model.entities.map((entity) => renderKey(entity.key)),
    edges: model.edges.map((edge) => `${edge.kind} ${renderKey(edge.from)} -> ${renderKey(edge.to)}`),
    gitignored: corpus.gitignored,
  };
}

describe("the walk honours .gitignore files", () => {
  it("drops what the root's, a nested and the repository's .gitignore exclude, keeps what ! re-includes", () => {
    const { files, gitignored } = run(true);
    expect(files).toEqual(["src/keep.local.ts", "src/main.ts", "src/scratch/kept.ts"]);
    // generated/, scratch/, src/drop.local.ts, lib/hidden.ts
    expect(gitignored).toBe(4);
  });

  it("keeps an import of an excluded file, closed on an outside stub module", () => {
    const { entities, edges } = run(true);
    expect(entities).toContain("ts:generated%2Fapi.ts");
    expect(edges).toContain("import ts:src%2Fmain.ts -> ts:generated%2Fapi.ts");
  });

  it("--no-gitignore walks everything again", () => {
    const { files, gitignored } = run(false);
    expect(files).toEqual([
      "generated/api.ts",
      "lib/hidden.ts",
      "scratch/tmp.ts",
      "src/drop.local.ts",
      "src/keep.local.ts",
      "src/main.ts",
      "src/scratch/kept.ts",
    ]);
    expect(gitignored).toBe(0);
  });

  it("stops at the repository top: a .gitignore above .git is not read", () => {
    write("outer/.gitignore", "*.ts\n");
    mkdirSync(join(scratch, "outer", "inner", ".git"), { recursive: true });
    write("outer/inner/src/a.ts", "export const a = 1;\n");
    const { corpus } = extract(
      { sources: ["inner"], cwd: join(scratch, "outer"), repository: undefined, tsconfig: "none", allowJs: false, ignoreNodeModules: false },
      Progress.silent(),
      VERSION,
    );
    expect(corpus.files.map((file) => corpus.relative(file))).toEqual(["src/a.ts"]);
  });
});

describe("--no-gitignore", () => {
  it("is parsed, and honouring .gitignore is the default", () => {
    expect(parseOptions([], "/x").gitignore).toBe(true);
    expect(parseOptions(["--no-gitignore"], "/x").gitignore).toBe(false);
  });
});
