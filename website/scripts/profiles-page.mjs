// Renders content/docs/reference/profiles.md from `codegraph profiles --lang <lang>`, one
// section per profile core ships, so the page never drifts from the CLI:
//   node website/scripts/profiles-page.mjs > website/content/docs/reference/profiles.md
// Needs the CLI built (pnpm -r build); runs bin/codegraph from the repository root.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kindHref } from "./edges-diagram.mjs";
import { traitHref } from "./traits-diagram.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Every trait the page names, and every edge kind a profile lists, links to its family's
// section of the traits or edges page — the section the diagram links it to (each
// diagram's test checks the result).
const TRAIT = new RegExp(`\\b(${[...traitHref.keys()].join("|")})\\b(\\.\\w+)?`, "g");
const linkTo = (hrefs, what) => (name) => {
  const href = hrefs.get(name);
  if (!href) throw new Error(`${name}: not ${what} of the closed vocabulary`);
  return "[`" + name + "`](" + href + ")";
};
const traitLink = linkTo(traitHref, "a trait");
const kindLink = linkTo(kindHref, "an edge kind");
const linkBare = (text) => text.replace(TRAIT, (name, trait) => `[${name}](${traitHref.get(trait)})`);
/** A note's trait names, linked: bare ones as they are written, a code span that is one trait (or `Trait.key`) whole. */
function linkTraits(note) {
  let out = "";
  let last = 0;
  // A code span closes on a backtick run as long as the one that opened it (``Repository`1``).
  for (const span of note.matchAll(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    const whole = /^(\w+)(\.\w+)?$/.exec(span[2].trim());
    out += linkBare(note.slice(last, span.index));
    out += whole && traitHref.has(whole[1]) ? `[${span[0]}](${traitHref.get(whole[1])})` : span[0];
    last = span.index + span[0].length;
  }
  return out + linkBare(note.slice(last));
}
const codegraph = (...args) => execFileSync(join(root, "bin", "codegraph"), args, { encoding: "utf8" });

const NAMES = { clj: "Clojure", csharp: "C#", ex: "Elixir", go: "Go", java: "Java", js: "JavaScript", php: "PHP", python: "Python", rb: "Ruby", rust: "Rust", ts: "TypeScript" };
const EXTRACTORS = [["java", "Java"], ["csharp", "C#"], ["ts", "TypeScript"], ["ex", "Elixir"], ["rb", "Ruby"], ["python", "Python"]];
const PAGE = { java: "java-extractor", csharp: "csharp-extractor", ts: "typescript-extractor", ex: "elixir-extractor", rb: "ruby-extractor", python: "python-extractor" };
// A code span whose text holds a backtick needs a double-backtick fence.
const FENCED = ["Repository`1", "System.Func`2<!!0,System.String>"];

const langs = codegraph("profiles").split("\n").slice(1).map((l) => l.split(/\s+/)[0]).filter((l) => l in NAMES);

function parse(text) {
  const lines = text.split("\n");
  const summary = /summary: (\d+) kinds, (\d+) edge kinds, (\d+) notes/.exec(lines.find((l) => l.startsWith("summary:")));
  const edges = lines.find((l) => l.startsWith("edge kinds:")).slice("edge kinds:".length).split(",").map((s) => s.trim());
  const multiplicity = lines.find((l) => l.startsWith("edge multiplicity:"))?.slice("edge multiplicity:".length).trim();
  const kinds = [];
  for (let i = lines.indexOf("kinds:") + 1; i < lines.length && lines[i] !== "lexicon:" && !lines[i].startsWith("notes:"); i++) {
    const kind = /^ {2}(\S+)$/.exec(lines[i]);
    if (kind) { kinds.push({ name: kind[1], required: [], optional: [] }); continue; }
    const traits = /^ {4}(required|optional)\s+(.*)$/.exec(lines[i]);
    if (traits) kinds.at(-1)[traits[1]] = traits[2].split(",").map((s) => s.trim()).filter(Boolean);
  }
  // `  keywords          a, b` … up to the blank line; absent rows stay absent.
  const lexicon = {};
  for (let i = lines.indexOf("lexicon:") + 1; i > 0 && i < lines.length && lines[i] !== ""; i++) {
    const row = /^ {2}(keywords|conventional|technical|file kinds|qualified|interface prefix)\s+(.*)$/.exec(lines[i]);
    if (row) lexicon[row[1]] = row[2] === "(none)" ? [] : row[2].split(", ");
  }
  const notes = [];
  for (let n = lines.indexOf("notes:") + 1; n < lines.length; n++) {
    const l = lines[n];
    if (l.startsWith("  - ")) notes.push(l.slice(4));
    else if (l.trim() !== "" && notes.length) notes[notes.length - 1] += "\n" + l;
  }
  return { counts: summary.slice(1).map(Number), edges, multiplicity, kinds, lexicon, notes: notes.map((note) => FENCED.reduce((s, f) => s.replaceAll("`" + f + "`", "``" + f + "``"), note)) };
}

const profiles = Object.fromEntries(langs.map((lang) => [lang, parse(codegraph("profiles", "--lang", lang))]));
const out = [];
out.push(`---
title: Language profiles
linkTitle: Language profiles
weight: 4
---

The profiles \`@codegraph/core\` ships: per entity kind, the traits an extractor must emit and the traits it may emit, plus the edge kinds the language can produce, the words the vocabulary reads of it, and the profile's documented blind spots.

{{< callout type="info" >}}
Generated content. Every table on this page is a rendering of \`codegraph profiles --json\`; run it for the machine-readable form.

\`\`\`bash
codegraph profiles --json          # all eleven profiles
codegraph profiles --lang java     # one profile, as text
\`\`\`
{{< /callout >}}

A profile licenses an entity by the rule \`required(kind) ⊆ traits ⊆ required(kind) ∪ optional(kind)\`. What a profile *is* — and why it is data rather than code — is on [Profiles](/docs/reference/metamodel/profiles/).

## Summary

| \`lang\` | Language | Kinds | Edge kinds | Notes |
|---|---|---|---|---|`);
for (const lang of langs) {
  const [k, e, n] = profiles[lang].counts;
  out.push(`| \`${lang}\` | ${NAMES[lang]} | ${k} | ${e} | ${n} |`);
}
const shipped = EXTRACTORS.map(([l]) => "`" + l + "`");
const pages = EXTRACTORS.map(([l, name]) => `[${name}](/docs/reference/${PAGE[l]}/)`);
out.push(`
A profile that is specified but has no shipped extractor is complete, not deficient: the profile is the contract an extractor is written against. Today ${shipped.slice(0, -1).join(", ")} and ${shipped.at(-1)} have one: see the ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)} extractor pages. Every shipped extractor's model can then be measured by the [metrics pass](/docs/reference/metrics-pass/).`);
for (const lang of langs) {
  const p = profiles[lang];
  out.push("", `## ${NAMES[lang]} — \`${lang}\``, "");
  if (lang === "ts") out.push("Declaration spaces: `abstractClass`, `arrowFunction`, `class`, `enum`, `function`, `interface`, `method`, `module`, `namespace`, `parameter`, `property`, `typeAlias`, `variable`.", "");
  out.push("**Edge kinds:** " + p.edges.map(kindLink).join(" · "), "");
  // Stated only where an extractor ships (`edgeMultiplicity`, MM-6).
  if (p.multiplicity === "set") out.push("**Edge multiplicity:** `set` — the extractor merges equal edges: two calls on one line to one target are one edge, unless they name different members.", "");
  if (p.multiplicity === "repeat") out.push("**Edge multiplicity:** `repeat` — one edge per occurrence: two calls on one line to one target are two equal edges.", "");
  out.push("| Kind | Required traits | Optional traits |", "|---|---|---|");
  const traits = (xs) => xs.map(traitLink).join(", ");
  for (const k of p.kinds) out.push(`| \`${k.name}\` | ${traits(k.required)} | ${traits(k.optional)} |`);
  const lx = p.lexicon;
  const words = (xs) => (xs.length === 0 ? "(none)" : xs.map((x) => "`" + x + "`").join(" · "));
  out.push("", "**Lexicon** — what the [vocabulary](/docs/reference/metamodel/profiles/#the-lexicon) reads of this language", "");
  out.push("- Reserved words: " + words(lx["keywords"]));
  out.push("- Conventional names: " + words(lx["conventional"]));
  if (lx["technical"]) out.push("- Technical words: " + words(lx["technical"]));
  if (lx["file kinds"]) out.push("- File kinds: " + words(lx["file kinds"]));
  // `  qualified         class ::, file /`: a kind, a space, its separator.
  const by = (entry) => entry.replace(/^(\S+) (.+)$/, "`$1` by `$2`");
  if (lx["qualified"]) out.push("- Qualified kinds: " + lx["qualified"].map(by).join(" · "));
  if (lx["interface prefix"]) out.push("- Interface prefix: a leading `I` before Upper + lower is a marker, not a word");
  out.push("", "**Notes**", "");
  for (const note of p.notes) out.push("- " + linkTraits(note));
}
process.stdout.write(out.join("\n") + "\n");
