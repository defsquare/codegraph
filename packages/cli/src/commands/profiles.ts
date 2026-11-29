import { compareIds, toJsonString } from "@codegraph/analyzer";
import { PROFILES, getProfile, type Lexicon, type Profile } from "@codegraph/core";
import type { ProfilesOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, outLines, type IoSink } from "../io.js";

/**
 * M4 SEAM — `codegraph profiles [--lang java] [--json]`.
 *
 * The contract this implementation must honour:
 *  - Read `PROFILES` / `getProfile(lang)` from `@codegraph/core`. Profiles are
 *    DATA (CLAUDE.md invariant 8): print them, never synthesize one.
 *  - No `--lang`: list every shipped profile. With `--lang`: print that
 *    profile's kinds (required/optional traits), edge kinds, spaces, lexicon
 *    and notes.
 *  - An unknown `--lang` is a USAGE error (exit 2) naming the languages that do
 *    exist — no model was involved, so it cannot be a finding.
 *  - `--json` prints the profile data on stdout; deterministic key and array
 *    order. The artifact is ALWAYS the object `{kind, profiles[]}` — decision 8
 *    specifies an object, and every other command stamps a `kind`, so a bare
 *    top-level array here would be the one artifact a consumer could not
 *    identify or version. `--lang` is a filter over `profiles`, not a second
 *    shape: one command emits one shape whatever its flags.
 *  - This command reads no model, so its only success code is `EXIT.OK`.
 *
 * WHO READS THIS: an extractor author deciding what their language's contract
 * IS, and an analyst deciding whether to trust a number. Both are served by
 * completeness, not brevity — which is why `--lang` prints every kind with its
 * full trait composition and every `note` VERBATIM. The notes are the
 * documented static-analysis blind spots (reflection, macros, `any`-typed
 * receivers); a truncated blind spot is worse than none, because it reads as
 * the whole list.
 *
 * Notes are printed UNWRAPPED, one per line. They are long, but a terminal
 * soft-wraps them for free while a hard wrap would break `grep 'Reflection is
 * invisible'` and turn every note edit into a re-flowed diff. Output here is a
 * data artifact first (decision 3) and prose second.
 */
export function profilesCommand(options: ProfilesOptions, io: IoSink): ExitCode {
  const profiles = shippedProfiles();

  if (options.lang === undefined) {
    if (options.json) {
      io.out(profilesArtifact(profiles));
    } else {
      outLines(io, summaryLines(profiles));
      // Human, therefore stderr: the table above must survive `| column -t`
      // and a redirect with nothing appended to it.
      errLine(
        io,
        `${profiles.length} profiles. Run 'codegraph profiles --lang <lang>' for one language's full spec.`,
      );
    }
    return EXIT.OK;
  }

  const profile = getProfile(options.lang);
  if (profile === undefined) {
    // A language core does not ship is a mistake in the INVOCATION, not a
    // finding: no model was read, so there is nothing to have findings about.
    throw new UsageError(
      `unknown language '${options.lang}'`,
      `Profiles core ships: ${profiles.map((p) => p.lang).join(", ")}.`,
    );
  }

  if (options.json) io.out(profilesArtifact([profile]));
  else outLines(io, specLines(profile));
  return EXIT.OK;
}

/** The `--json` artifact: one identifiable, versionable shape for both forms. */
function profilesArtifact(profiles: readonly Profile[]): string {
  return toJsonString({
    kind: "codegraph.profiles/1",
    profiles: profiles.map(canonicalProfile),
  });
}

/** Every shipped profile, ordered by lang — never by `PROFILES` iteration order. */
function shippedProfiles(): readonly Profile[] {
  return [...Object.values(PROFILES)].sort((a, b) => compareIds(a.lang, b.lang));
}

function countOf(record: Readonly<Record<string, unknown>>): number {
  return Object.keys(record).length;
}

function sortedKinds(record: Readonly<Record<string, unknown>>): readonly string[] {
  return Object.keys(record).sort(compareIds);
}

/** `TNamed, TType, TChildOf` — or an explicit `(none)`, never an empty column. */
function list(values: readonly string[]): string {
  return values.length === 0 ? "(none)" : values.join(", ");
}

function padEnd(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function padStart(text: string, width: number): string {
  return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

/**
 * The index: one line per profile, aligned so the counts can be read down the
 * column and the edge vocabularies compared at a glance. `edges` prints in the
 * order the profile declares it — that order is data too, and re-sorting it
 * would show a contract the profile does not state.
 */
function summaryLines(profiles: readonly Profile[]): readonly string[] {
  const rows = profiles.map((profile) => ({
    lang: profile.lang,
    kinds: String(countOf(profile.kinds)),
    notes: String(profile.notes?.length ?? 0),
    edges: list([...profile.edges]),
  }));

  const header = { lang: "lang", kinds: "kinds", notes: "notes", edges: "edge kinds" };
  const langWidth = Math.max(...rows.map((row) => row.lang.length), header.lang.length);
  const kindsWidth = Math.max(...rows.map((row) => row.kinds.length), header.kinds.length);
  const notesWidth = Math.max(...rows.map((row) => row.notes.length), header.notes.length);

  const render = (row: { lang: string; kinds: string; notes: string; edges: string }): string =>
    [
      padEnd(row.lang, langWidth),
      padStart(row.kinds, kindsWidth),
      padStart(row.notes, notesWidth),
      row.edges,
    ].join("  ");

  return [render(header), ...rows.map(render)];
}

/**
 * The full spec for one language: every kind with its licit trait composition,
 * the licensed edge kinds, the declaration spaces where the profile declares
 * any, the lexicon, and the notes in full.
 *
 * Kinds are printed in sorted order so the same profile always renders the same
 * bytes and two languages can be diffed against each other; trait lists print
 * as declared, because `required ⊆ traits ⊆ required ∪ optional` says nothing
 * about order and the authored grouping is the more readable one.
 */
function specLines(profile: Profile): readonly string[] {
  const lines: string[] = [];
  const noteCount = profile.notes?.length ?? 0;

  lines.push(`profile: ${profile.lang}`);
  lines.push(
    `summary: ${countOf(profile.kinds)} kinds, ${profile.edges.length} edge kinds, ${noteCount} notes`,
  );
  lines.push("");
  lines.push(`edge kinds: ${list([...profile.edges])}`);
  // Absent where no extractor ships: the line is omitted, never defaulted.
  if (profile.edgeMultiplicity !== undefined) lines.push(`edge multiplicity: ${profile.edgeMultiplicity}`);
  lines.push("");
  lines.push("kinds:");

  for (const kind of sortedKinds(profile.kinds)) {
    const spec = profile.kinds[kind];
    if (spec === undefined) continue;
    lines.push(`  ${kind}`);
    lines.push(`    required  ${list([...spec.required])}`);
    lines.push(`    optional  ${list([...spec.optional])}`);
    // Only the TypeScript family declares `space` (METAMODEL.md §1.4); its
    // absence is the profile stating that the language has no type/value split,
    // so nothing is printed rather than an empty or invented line.
    const spaces = profile.space?.[kind];
    if (spaces !== undefined) lines.push(`    space     ${list([...spaces])}`);
  }

  lines.push("");
  lines.push(...lexiconLines(profile.lexicon));

  lines.push("");
  lines.push("notes:");
  if (noteCount === 0) {
    lines.push("  (none)");
  } else {
    for (const note of profile.notes ?? []) lines.push(`  - ${note}`);
  }

  return lines;
}

/**
 * The words the vocabulary splitter reads (PLAN.md §20.1), every entry, in the
 * order the profile declares it: a reader asking why `newOrder` gave no `new`
 * looks for `new` here. Between the kinds and the notes, because the notes stay
 * last — a reader of this text (the website's page) takes all that follows
 * `notes:` as notes. The optional rows print only where the profile declares them.
 */
function lexiconLines(lexicon: Lexicon | undefined): readonly string[] {
  if (lexicon === undefined) return ["lexicon:", "  (none)"];
  const lines = [
    "lexicon:",
    `  keywords          ${list([...lexicon.keywords])}`,
    `  conventional      ${list([...lexicon.conventional])}`,
  ];
  if (lexicon.technical !== undefined) lines.push(`  technical         ${list([...lexicon.technical])}`);
  if (lexicon.fileKinds !== undefined) lines.push(`  file kinds        ${list([...lexicon.fileKinds])}`);
  if (lexicon.qualified !== undefined) {
    const kinds = Object.entries(lexicon.qualified).map(([kind, separator]) => `${kind} ${separator}`);
    lines.push(`  qualified         ${list(kinds)}`);
  }
  if (lexicon.interfacePrefix === true) lines.push("  interface prefix  yes");
  return lines;
}

/**
 * The profile as JSON: the same data, with a canonical key and kind order so
 * that identical inputs produce byte-identical stdout (decision 6). Nothing is
 * added, renamed or defaulted — `space`, `notes` and `lexicon` stay absent where
 * the profile omits them, because their absence is itself profile information.
 */
function canonicalProfile(profile: Profile): Record<string, unknown> {
  const kinds: Record<string, unknown> = {};
  for (const kind of sortedKinds(profile.kinds)) {
    const spec = profile.kinds[kind];
    if (spec === undefined) continue;
    kinds[kind] = { required: spec.required, optional: spec.optional };
  }

  const out: Record<string, unknown> = {
    lang: profile.lang,
    kinds,
    edges: profile.edges,
  };

  if (profile.space !== undefined) {
    const space: Record<string, unknown> = {};
    for (const kind of sortedKinds(profile.space)) {
      const spaces = profile.space[kind];
      if (spaces !== undefined) space[kind] = spaces;
    }
    out["space"] = space;
  }
  if (profile.notes !== undefined) out["notes"] = profile.notes;
  if (profile.lexicon !== undefined) out["lexicon"] = canonicalLexicon(profile.lexicon);
  if (profile.edgeMultiplicity !== undefined) out["edgeMultiplicity"] = profile.edgeMultiplicity;

  return out;
}

/** The lexicon's keys in one fixed order; an absent key stays absent, never `[]` or `false`. */
function canonicalLexicon(lexicon: Lexicon): Record<string, unknown> {
  const out: Record<string, unknown> = {
    keywords: lexicon.keywords,
    conventional: lexicon.conventional,
  };
  if (lexicon.technical !== undefined) out["technical"] = lexicon.technical;
  if (lexicon.fileKinds !== undefined) out["fileKinds"] = lexicon.fileKinds;
  if (lexicon.qualified !== undefined) out["qualified"] = lexicon.qualified;
  if (lexicon.interfacePrefix !== undefined) out["interfacePrefix"] = lexicon.interfacePrefix;
  return out;
}
