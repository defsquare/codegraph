import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * `.gitignore` files as git reads them (gitignore(5)), so the corpus is what
 * the repository tracks rather than what a build or a generator left behind.
 * Written here rather than taken from a package: the extractor's one runtime
 * dependency is `typescript`. Not read: `.git/info/exclude`, `core.excludesFile`.
 * Paths are absolute and `/`-separated, the form `paths.ts` compares in.
 */

export interface GitignoreRule {
  /** Tested against the path relative to the file's directory. */
  readonly pattern: RegExp;
  readonly negated: boolean;
  readonly directoryOnly: boolean;
}

export interface GitignoreFile {
  /** The directory the file sits in: its patterns are relative to it. */
  readonly base: string;
  readonly rules: readonly GitignoreRule[];
}

export function compileGitignore(text: string, base: string): GitignoreFile {
  const rules: GitignoreRule[] = [];
  for (const line of text.split("\n")) {
    const rule = compileLine(line);
    if (rule !== undefined) rules.push(rule);
  }
  return { base, rules };
}

/** The `.gitignore` of a directory, if it has one with at least one rule. */
export function readGitignore(directory: string): GitignoreFile | undefined {
  const path = `${directory}/.gitignore`;
  if (!existsSync(path)) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  const file = compileGitignore(text, directory);
  return file.rules.length === 0 ? undefined : file;
}

/**
 * The `.gitignore` files ABOVE a root that git would apply to it: from the
 * repository top (the nearest directory holding `.git`) down to the root's
 * parent. Outside a repository there are none — nothing above says what is tracked.
 */
export function ancestorGitignores(root: string): GitignoreFile[] {
  const chain: string[] = [];
  let directory = root;
  for (;;) {
    if (existsSync(`${directory === "/" ? "" : directory}/.git`)) break;
    const parent = dirname(directory);
    if (parent === directory) return [];
    chain.push(parent);
    directory = parent;
  }
  const files: GitignoreFile[] = [];
  for (const ancestor of chain.reverse()) {
    const file = readGitignore(ancestor);
    if (file !== undefined) files.push(file);
  }
  return files;
}

/** The files in force at one point of the walk, outermost first. Immutable: a subtree gets its own. */
export class IgnoreStack {
  private constructor(private readonly files: readonly GitignoreFile[]) {}

  static empty(): IgnoreStack {
    return new IgnoreStack([]);
  }

  with(file: GitignoreFile | undefined): IgnoreStack {
    return file === undefined ? this : new IgnoreStack([...this.files, file]);
  }

  /** The deepest file decides, and within it the last matching line: `!` re-includes. */
  ignored(path: string, isDirectory: boolean): boolean {
    for (let f = this.files.length - 1; f >= 0; f -= 1) {
      const file = this.files[f] as GitignoreFile;
      const prefix = file.base.endsWith("/") ? file.base : `${file.base}/`;
      if (!path.startsWith(prefix)) continue;
      const relative = path.slice(prefix.length);
      for (let r = file.rules.length - 1; r >= 0; r -= 1) {
        const rule = file.rules[r] as GitignoreRule;
        if (rule.directoryOnly && !isDirectory) continue;
        if (rule.pattern.test(relative)) return !rule.negated;
      }
    }
    return false;
  }
}

// ------------------------------------------------------------ patterns ----

function compileLine(raw: string): GitignoreRule | undefined {
  let line = stripTrailingSpaces(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
  if (line === "" || line.startsWith("#")) return undefined;
  let negated = false;
  if (line.startsWith("!")) {
    negated = true;
    line = line.slice(1);
  }
  let directoryOnly = false;
  while (line.endsWith("/")) {
    directoryOnly = true;
    line = line.slice(0, -1);
  }
  if (line === "") return undefined;
  // A slash at the start or in the middle anchors to the file's directory;
  // without one the pattern names an entry at any depth below it.
  const anchored = line.includes("/");
  if (line.startsWith("/")) line = line.slice(1);
  const body = translate(line);
  return { pattern: new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`), negated, directoryOnly };
}

/** Trailing spaces go unless backslash-escaped (`a\ ` keeps one). */
function stripTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let backslashes = 0;
    while (end - 2 - backslashes >= 0 && line[end - 2 - backslashes] === "\\") backslashes += 1;
    if (backslashes % 2 === 1) break;
    end -= 1;
  }
  return line.slice(0, end);
}

/** A glob to a regex body: `*` and `?` stop at `/`, `**` spans directories only between slashes. */
function translate(glob: string): string {
  let out = "";
  let i = 0;
  while (i < glob.length) {
    const char = glob[i] as string;
    if (i === 0 && glob.startsWith("**/")) {
      out += "(?:.*/)?";
      i += 3;
    } else if (glob.startsWith("/**/", i)) {
      out += "/(?:.*/)?";
      i += 4;
    } else if (glob.startsWith("/**", i) && i + 3 === glob.length) {
      out += "/.*";
      i += 3;
    } else if (glob.startsWith("**", i)) {
      out += "[^/]*";
      i += 2;
    } else if (char === "*") {
      out += "[^/]*";
      i += 1;
    } else if (char === "?") {
      out += "[^/]";
      i += 1;
    } else if (char === "\\" && i + 1 < glob.length) {
      out += escape(glob[i + 1] as string);
      i += 2;
    } else if (char === "[") {
      const parsed = characterClass(glob, i);
      out += parsed.regex;
      i = parsed.next;
    } else {
      out += escape(char);
      i += 1;
    }
  }
  return out;
}

/** `[a-z]`, `[!x]` / `[^x]`, `[]x]`; an unclosed `[` is a literal bracket. Never matches `/`. */
function characterClass(glob: string, start: number): { regex: string; next: number } {
  let i = start + 1;
  let negated = false;
  if (glob[i] === "!" || glob[i] === "^") {
    negated = true;
    i += 1;
  }
  let content = "";
  let first = true;
  while (i < glob.length && (glob[i] !== "]" || first)) {
    const char = glob[i] as string;
    if (char === "\\" && i + 1 < glob.length) {
      content += `\\${glob[i + 1] as string}`;
      i += 2;
    } else {
      content += char === "-" ? "-" : char.replace(/[\\\]^[]/g, "\\$&");
      i += 1;
    }
    first = false;
  }
  if (i >= glob.length) return { regex: "\\[", next: start + 1 };
  return { regex: negated ? `[^/${content}]` : `(?!/)[${content}]`, next: i + 1 };
}

function escape(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
