import { ENTITY_REFERENCE_KEYS } from "./integrity.js";
import { SCHEMA_VERSION } from "./model.js";
import { MARKER_TRAITS } from "./traits.js";
import { TRAIT_NAMES } from "./names.js";
import { SECTION_ORDER, WIRE_TRAITS } from "./wire.js";

/**
 * The half of the contract JSON Schema cannot state: what a SEQUENCE of records
 * must satisfy. Generated from core's own tables rather than written by hand,
 * so the published rules cannot drift from the code that enforces them — the
 * trait/key table below IS `WIRE_TRAITS`, printed.
 */
export function containerContract(): string {
  return [
    header(),
    sections(),
    identity(),
    references(),
    traitKeys(),
    integrity(),
    determinism(),
    selfValidating(),
    commandLine(),
  ].join("\n");
}

function header(): string {
  return `# Codegraph interchange contract (\`model.jsonl\`, ${SCHEMA_VERSION})

**Generated from \`@codegraph/core\` — edit the source and re-run \`pnpm run gen:schemas\`, never these files.**

A model is one **JSONL** file: one JSON object per line, UTF-8, LF-terminated,
with the record type in the leading \`t\` key. Every line validates against the
per-record JSON Schema of its type:

${SECTION_ORDER.map((tag) => `- \`"t":"${tag}"\` → [\`${tag}.record.schema.json\`](${tag}.record.schema.json)`).join("\n")}

Those schemas are the whole of what a single line must be. This file states
everything that only the *sequence* can express — and an extractor must satisfy
both to conform.

Why JSONL rather than one JSON document: a model of a large corpus does not fit
in one. Apache Fineract produced a 559.5MB \`model.json\`, past the ~512MB ceiling
on a JavaScript string, so no reader could open it at any speed. Line-at-a-time
means neither writer nor reader ever holds the whole file.
`;
}

function sections(): string {
  return `
## 1. Section order

\`\`\`
header → f* → e* → x* → eof
\`\`\`

Contractual, so a reader is single-pass and never rewinds:

- exactly one \`header\`, and it is the **first** line;
- \`f\` records next, \`i\` ascending from 0 with no gaps;
- \`e\` records next, \`i\` ascending from 0 with no gaps — \`i\` **is** the entity's
  surrogate;
- \`x\` records next, in canonical order (§6);
- exactly one \`eof\`, and it is the **last** line.

A record of an earlier section appearing after a later one is an error, not a
thing to tolerate. Blank lines are ignored.
`;
}

function identity(): string {
  return `
## 2. Identity: the natural key

An entity is identified by \`(lang, module, symbol, disambiguator?)\` — \`lang\`
from the header, the rest from the record:

| record field | component |
|---|---|
| \`m\` | surrogate of the **module entity** this entity belongs to |
| \`s\` | the entity's own path below that module |
| \`d\` | optional disambiguator; absent when the symbol is already unique |

**A module names itself**: its \`m\` is its own \`i\`, and its \`s\` carries its full
module path. That is the only place a module path is written, so a reader
recovers any entity's module as \`entities[m].s\`. Because canonical order (§6)
puts a module before everything inside it, \`m ≤ i\` always — a reader never needs
lookahead to resolve it.

Since 1.4.0 a module may carry a \`d\`: a record whose \`m\` is its own \`i\` is a
module **whatever its \`d\`**, and any other record's \`m\` names the
**undisambiguated** module of its path. A directory (\`"s":"src%2Fdomain","d":"dir"\`)
is such a module: it may share its path with an undisambiguated one (a stub
\`assets\` beside the directory \`assets\`), it holds no keyed entity, and its
children are modules, linked by \`parent\`. A nameless entity written straight
in a module (\`"s":"","d":"12:3"\`) is not a module: its \`m\` is that module's.

**No rendered id string appears anywhere in the file.** A display form
(\`lang:module/symbol#disambiguator\`) may be produced for humans, but it is never
what two consumers compare, and never what is stored.

**Uniqueness**: no two entity records may share \`(m, s, d)\`.
`;
}

function references(): string {
  const rows = Object.entries(ENTITY_REFERENCE_KEYS)
    .map(([trait, spec]) => `| \`${spec.key}\` | ${trait} | ${spec.many ? "array of surrogates" : "surrogate"} |`)
    .join("\n");
  return `
## 3. References are surrogates

Every reference to an entity is its surrogate — the integer \`i\` of its record.

| key | contributed by | shape |
|---|---|---|
${rows}
| \`f\`, \`o\` | every edge record | surrogate |
| \`candidates\` | edge record | array of surrogates |

Two keys hold a TREE rather than a reference, and every id inside the tree is a
surrogate by the same rule: \`value\` (\`TWithValue\`, a \`$defs/Literal\`; its
\`enum\`, \`type\` and \`annotation\` forms name a type, and since 1.3.0 its
\`invocable\` form names an invocable in \`id\` and its \`object\` form nests
values) with an edge's \`arguments\`, and \`typeExpr\` (\`TTypedEntity\`, since
1.2.0, a \`$defs/TypeExpr\`; its \`named\` form names a type in \`type\`). Closure
reaches inside both: a surrogate in a tree that resolves to no entity is an
error like any other.

Surrogates are **file-scoped and not identity**: they are assigned by canonical
order, so they change whenever the model changes, and they must never be stored
outside the file that assigned them or compared across files. Joining two models
is done on natural keys (§2).

Paths are interned the same way: \`anchor\` is \`[fileRef, startLine, endLine]\`
(an edge's own, and since 1.3.0 that of each construct in its \`under\`,
\`$defs/ControlConstruct\`), \`definedIn\` is an array of file references, and
an edge's \`sourceFile\` is one.
Line numbers are 1-based and \`startLine ≤ endLine\`.

Since 1.4.0 a file-table row may name a **directory**: its \`path\` ends with \`/\`
(\`src/domain/\`). It is the one \`definedIn\` entry of a directory module, and
no anchor names it — a directory has no line. A reader that opens every row as
a file skips the rows ending with \`/\`.

Closed vocabularies are indices into the header's dictionaries: \`k\` into
\`dict.kinds\` on an entity and \`dict.edges\` on an edge, \`tr\` into \`dict.traits\`,
\`p\` into \`dict.provenance\`. **Indices are model-declared** — a model lists the
members it uses, in its own order — so extending the vocabulary in \`core\` never
renumbers an existing file. An index the header does not declare is an error.
`;
}

function traitKeys(): string {
  const rows = TRAIT_NAMES.map((trait) => {
    const keys = Object.keys(WIRE_TRAITS[trait].shape);
    const marker = MARKER_TRAITS.has(trait) ? " *(marker)*" : "";
    return `| \`${trait}\` | ${keys.length === 0 ? "—" : keys.map((key) => `\`${key}\``).join(", ")} |${marker}`;
  }).join("\n");
  return `
## 4. Trait keys

An entity record carries **exactly** the keys its declared traits contribute:
present when the trait is declared, absent when it is not. Optional-valued keys
(\`declaredType\`, \`typeExpr\`) may be absent even when their trait is declared.

| trait | keys on the wire | |
|---|---|---|
${rows}

This is the one rule the per-record schemas cannot state, because deciding it
means resolving \`tr\` through the header — which a line-at-a-time validator
cannot see. An extractor knows its own dictionary and must check it directly;
every reader enforces it on load.

Note \`TWithChildren\`: it contributes **no key**. \`children\` is the exact inverse
of \`parent\`, and inverse indexes are derived by the consumer, never serialized.
The trait remains, because "this entity is a container" is a fact about it.

A key no trait contributes is passed through untouched, so an extractor may
annotate its output without breaking conformance.
`;
}

function integrity(): string {
  return `
## 5. Integrity

A conforming file satisfies all of:

- **Closure** — every surrogate resolves: \`0 ≤ ref < eof.counts.entities\`.
  External entities are stubs, which are declared entities like any other; a
  reference to something no record declares is an error, not a stub.
- **No self-reference** — \`f ≠ o\` on every edge.
- **Provenance and anchor on every edge** — a dependency claim with no evidence,
  or of unknown fact/inference status, is not representable.
- **A member only where a stub has none** (since 1.1.0) — an edge's \`member\`,
  the name of the member it reaches as written at the site, is legal only on
  an \`invocation\`, \`access\` or \`reference\` edge whose \`o\` is a stub. A
  member of a corpus entity is an entity, and the edge points at it. The
  member is a string, never a reference: no entity is made for it.
- **A receiver only where a member needs an instance** (since 1.2.0) — an
  edge's \`receiver\` (\`"self"\` through the accessor's own receiver, written or
  implied; \`"other"\` through any other expression) is legal only on an
  \`access\` edge whose \`o\` is **not** a stub: a stub has no members, so the
  model holds nothing a receiver could be about.
- **What a site writes only where a site is** (since 1.3.0) — an edge's
  \`arguments\` is legal on \`annotationUse\` (where it is always meant, and
  omitted from the line when empty), \`invocation\` and \`throws\` (written as
  stated, \`[]\` included: \`throw new E()\` constructs with no argument, while
  \`throw err\` constructs nothing and carries no key); its \`under\` on
  \`invocation\` and \`throws\` only, never empty. A positional argument is named
  by its 0-based position as decimal text. An \`invocable\` value names an
  entity that carries \`TInvocable\` — never a type, a variable or a stub.
- **Counts** — \`eof.counts\` states how many \`f\`, \`e\` and \`x\` records were
  written. A reader that reaches end-of-input without an \`eof\`, or whose tallies
  disagree with it, must reject the file: that is how a truncated or killed run
  is caught.
`;
}

function determinism(): string {
  return `
## 6. Canonical order and determinism

Entities are sorted by natural key — \`lang\`, then \`module\`, then \`symbol\`, then
\`disambiguator\` with the absent one first — comparing by UTF-16 code unit. That
order **is** the surrogate assignment.

Edges follow, sorted by \`f\`, then \`o\`, then edge kind, then anchor
(file, start, end), then provenance, then \`member\`, then \`receiver\`, then
\`arguments\`, then \`under\` — each of the last four with the absent one first,
then by UTF-16 code units (the last two compared as the JSON text of their
line form). Within an edge record the keys are written \`t\`, \`k\`, \`f\`, \`o\`,
\`p\`, then \`member\`, \`candidates\`, \`arguments\`, \`under\`, \`isRead\`,
\`isWrite\`, \`receiver\`, \`sourceFile\`, \`anchor\` — each optional key only when
present. Inside a \`typeExpr\` the keys are written \`k\` first, then the form's
own in the order \`$defs/TypeExpr\` lists them; inside a construct of \`under\`,
\`k\`, \`branch\`, \`anchor\`, \`source\`, \`case\`; nothing inside a tree is sorted,
since written order is a fact.

File records are sorted by path; dictionary entries are sorted.

Consequence, and the reason all of the above is contractual: **two runs of one
extractor over one unchanged corpus produce byte-identical files.** Snapshot
diffs are reviewable and extractor cross-validation is meaningful only if that
holds.
`;
}

function selfValidating(): string {
  return `
## 7. Self-validating an extractor's output

1. Validate every line against the schema for its \`t\`.
2. Check the sequence: section order, dense \`i\`, one header, one \`eof\`.
3. Resolve \`k\`/\`tr\`/\`p\` against the header dictionaries.
4. Check trait keys (§4) using the dictionary you just resolved.
5. Check integrity (§5) and canonical order (§6).

Steps 1 and 3–5 need nothing but this directory. That is the bar for an
extractor in any language: emit conforming lines, and nothing else is asked of
you — no metamodel intelligence, no library, just JSON.
`;
}

function commandLine(): string {
  return `
## 8. The extractor command line

\`codegraph snapshots --extractor FILE\` drives an extractor as a process, once per
sampled revision, and never learns its language. Every extractor therefore
honours one flag shape and one exit-code set — the Java jar (\`java -jar\`) and
the C# binary alike:

\`\`\`
<extractor> [--src <dir>]… [--out <file>] [--progress auto|plain|none] [--no-progress]
            [--repo-remote <url>] [--repo-commit <sha>] [--repo-root <path>] [--repo-provider <p>]
            [--version] [--help]
\`\`\`

- \`--src\` is repeatable and defaults to the current directory; with several
  roots, anchors are relative to their deepest common ancestor, which becomes
  the header's \`root\`. \`--out\` defaults to \`<current-dir>-codegraph.jsonl\`.
- \`--repo-remote\`, \`--repo-commit\` and \`--repo-root\` go together and are copied
  **verbatim** into the header's \`repository\` (METAMODEL.md §8a); the extractor
  validates their shape and invents nothing. \`--repo-provider\` is optional and
  only for a hostname that does not say.
- \`stdout\` carries nothing but \`--help\`/\`--version\` output. Progress (only on a
  terminal under \`auto\`) and the resolution summary go to \`stderr\`, so a
  redirected run is byte-identical to a silent one.
- Exit codes: \`0\` success, \`1\` failure, \`2\` bad usage, \`3\` an extraction pass
  not implemented yet.
- Two runs over one unchanged corpus write the same bytes (§6) — on every OS.
`;
}
