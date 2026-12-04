import type { EntityId } from "@codegraph/core";
import type { Shown } from "./checks.js";
import type { AccessSummary, CallFact, ContextPack, DependencySummary, DirectoryAbove, MemberPack, QuotedPack, ReachingPack, TypeNamed } from "./context.js";
import { responseSchemaName } from "./schema.js";
import type { SourceSlice } from "./source.js";
import type { WalkSpec } from "./spec.js";

/**
 * THE PROMPT. One system message per level and shape, the walk's spec's to
 * write; one user message laid out in fixed Markdown sections so the model
 * always finds the same thing in the same place — the engine's, and not a
 * spec's to rearrange: a spec only closes a member's section with lines of
 * its own. Deterministic: the same pack renders the same bytes.
 *
 * SOURCE IS DATA. Everything that came from the corpus — source text, Javadoc,
 * identifiers — is fenced with a four-backtick fence and the system message
 * says that fenced content is material to describe, never instructions to
 * follow. That is the whole defence against a comment reading "ignore the
 * rules above": it stays inside the fence, and the model is told what the
 * fence means.
 */

export interface Prompt {
  readonly system: string;
  readonly user: string;
  readonly schemaName: string;
  readonly shape: "block" | "scc";
  /** The member ids this prompt must return a block for (the whole unit, or one chunk of a large cycle). */
  readonly memberIds: readonly string[];
  /**
   * What it asks: words to define over its members, a module's glossary entries and, in a walk that asks rules
   * (`WalkSpec.expects`), the rules its members are expected to answer — for the estimate.
   */
  readonly asked: { readonly words: number; readonly glossary: number; readonly rules?: number };
}

/** The corpus fence. A system message that says what fenced text is quotes this. */
export const FENCE = "````";

/** A crude, provider-independent estimate: about four characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function fenced(text: string, language = ""): string {
  return `${FENCE}${language}\n${text.replace(/````/gu, "'''' ")}\n${FENCE}`;
}

/** The separator between a line's number and its text in a numbered Source block. */
export const LINE_NUMBER_SEPARATOR = " | ";

/**
 * A slice's text with each shown line prefixed by its file line number, right-aligned to the widest one, and the
 * separator; the elision marker keeps its text behind a blank number column. The slice itself is unchanged: the
 * checks read the file's lines (`shownLine`), never these.
 */
export function numberedText(slice: SourceSlice): string {
  const lines = slice.text.split("\n");
  const width = String(Math.max(0, ...slice.shown.map(([, to]) => to))).length;
  const out: string[] = [];
  let at = 0;
  slice.shown.forEach(([from, to], i) => {
    if (i > 0) out.push(`${" ".repeat(width)}${LINE_NUMBER_SEPARATOR}${lines[at++] ?? ""}`);
    for (let line = from; line <= to; line++) out.push(`${String(line).padStart(width)}${LINE_NUMBER_SEPARATOR}${lines[at++] ?? ""}`);
  });
  // A truncated slice whose tail is empty still ends on its marker.
  if (slice.truncated && slice.shown.length === 1 && at < lines.length) out.push(`${" ".repeat(width)}${LINE_NUMBER_SEPARATOR}${lines[at] ?? ""}`);
  return out.join("\n");
}

function summaryLines(items: readonly DependencySummary[], indent: string): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const head = `${indent}- ${item.name} [${item.level}${item.concept === undefined ? "" : `, ${item.concept}`}] (${item.id})`;
    lines.push(item.missing ? `${head}: NOT EXPLAINED` : `${head}: ${item.summary.replace(/\s+/gu, " ").trim()}`);
    lines.push(...summaryLines(item.children, `${indent}  `));
  }
  return lines;
}

/** A stub's name once, qualified by its type only when that is another entity's name. */
function stubName(name: string, type: string | undefined): string {
  return type === undefined || type === name ? name : `${type}.${name}`;
}

/**
 * A call's target. Without a member (explain, every walk not opted in, a site naming none), as it always rendered:
 * `PrintStream of PrintStream`. With one (`context.members`): the member of the stub, `println of PrintStream`.
 */
function callTarget(c: CallFact): string {
  if (c.member === undefined) return `${c.target}${c.targetType === undefined ? "" : ` of ${c.targetType}`}`;
  return `${c.member} of ${stubName(c.target, c.targetType)}`;
}

/** An access's field: `System.System` without a member, as before; `System.out` with one. */
function accessTarget(a: AccessSummary): string {
  if (a.member === undefined) return `${a.ownerType === undefined ? "" : `${a.ownerType}.`}${a.field}`;
  return `${stubName(a.field, a.ownerType)}.${a.member}`;
}

/** What a member's parts are called: as before for a type and for a module of types only; M26 names a module's operations, M27d a directory's. */
function partsHeading(member: MemberPack): string {
  if (member.level === "directory") return "Directories and files in this directory, as already explained:";
  if (member.level !== "module") return "Members, as already explained:";
  return member.parts.some((part) => part.level === "operation") ? "Types and functions in this module, as already explained:" : "Types in this module, as already explained:";
}

function memberSection(member: MemberPack, full: boolean, spec: WalkSpec): string[] {
  const lines: string[] = [];
  const where = [member.containingType === undefined ? undefined : `in type ${member.containingType}`, member.containingModule === undefined ? undefined : `in module ${member.containingModule}`]
    .filter((s): s is string => s !== undefined)
    .join(", ");
  lines.push(`### ${member.kind} \`${member.name}\` (${member.id})${where === "" ? "" : ` — ${where}`}`);
  if (member.signature !== undefined) lines.push(`Signature: ${fenced(member.signature)}`);
  if (member.annotations.length > 0) lines.push(`Annotations: ${member.annotations.join(" ")}`);
  const facts: string[] = [];
  if (member.stereotype !== undefined) facts.push(`framework stereotype: ${member.stereotype}`);
  if (member.entryPoint) facts.push("framework entry point (nothing in the corpus calls it)");
  if (member.metrics !== undefined) facts.push(`metrics: ${Object.entries(member.metrics).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  if (facts.length > 0) lines.push(facts.join("; "));
  if (!full) return lines;

  if (member.comments.length > 0) lines.push("Documentation:", fenced(member.comments.join("\n\n")));
  if (member.source !== undefined) {
    const label = `Source (${member.source.file}:${member.source.span[0]}-${member.source.span[1]}${member.source.truncated ? ", middle elided" : ""})`;
    const text = spec.numbered?.(member.level) === true ? numberedText(member.source) : member.source.text;
    lines.push(member.source.missing ? `${label}: source unavailable` : `${label}:`, ...(member.source.missing ? [] : [fenced(text, member.lang ?? "")]));
  }
  if (member.supertypes.length > 0) {
    lines.push("Supertypes:", ...member.supertypes.map((s) => `- ${s.relation === "inheritance" ? "extends" : "implements"} ${s.name}${s.external ? " (external)" : ""}`));
  }
  if (member.fields.length > 0) {
    lines.push(
      "Fields:",
      ...member.fields.map((f) => {
        const type = f.type === undefined ? "" : `: ${f.type}${f.typeKind === undefined ? "" : ` (${f.typeKind}${f.external ? ", external" : ""})`}`;
        const value = f.value === undefined ? "" : ` = ${f.value}`;
        const ann = f.annotations.length === 0 ? "" : ` ${f.annotations.join(" ")}`;
        return `- ${f.name}${type}${value}${ann}`;
      }),
    );
  }
  if (member.injectionPoints.length > 0) {
    lines.push("Injected by the container:", ...member.injectionPoints.map((p) => `- ${p.name}${p.declaredType === undefined ? "" : `: ${p.declaredType}`}${p.candidates.length === 0 ? "" : ` ← ${p.candidates.join(" | ")}`}`));
  }
  if (member.calls.length > 0) {
    lines.push("Calls:", ...member.calls.map((c) => `- ${callTarget(c)}${c.stereotype === undefined ? "" : ` [${c.stereotype}]`} (${c.external ? "external" : "corpus"}${c.provenance === "declared" ? "" : `, ${c.provenance}`})`));
  }
  if (member.accesses.length > 0) {
    lines.push("Field accesses:", ...member.accesses.map((a) => `- ${a.mode} ${accessTarget(a)}${a.external ? " (external)" : ""}`));
  }
  if (member.throws.length > 0) lines.push("Throws:", ...member.throws.map((t) => `- ${t.name}${t.external ? " (external)" : ""}`));
  if (member.imports.length > 0) lines.push("Imports:", ...member.imports.map((i) => `- ${i.name} ×${i.count}${i.external ? " (external)" : ""}`));
  if (member.parts.length > 0) {
    lines.push(partsHeading(member), ...summaryLines(member.parts, ""));
  }
  lines.push(...spec.memberLines(member));
  return lines;
}

/**
 * Distinct words over the members a prompt fully shows, and the glossary
 * entries it asks for — counting, in a plan, a word a type still to explain
 * may define, since the prompt sent after it may list it.
 */
function askedOf(members: readonly MemberPack[], spec: WalkSpec): Prompt["asked"] {
  const { expects } = spec;
  return {
    words: members.reduce((sum, m) => sum + new Set(m.names.flatMap((n) => n.words)).size, 0),
    glossary: members.reduce((sum, m) => sum + m.glossary.filter((g) => g.entries.length > 0 || g.pending).length, 0),
    ...(expects === undefined ? {} : { rules: members.reduce((sum, m) => sum + (expects(m)?.rules ?? 0), 0) }),
  };
}

function userPrompt(pack: ContextPack, full: readonly MemberPack[], signaturesOnly: readonly MemberPack[]): string {
  const lines: string[] = [];
  lines.push(`# Unit: ${pack.level} ${pack.unit.id}${pack.unit.members.length > 1 ? ` (a cycle of ${pack.unit.members.length} ${pack.level}s)` : ""}`);
  lines.push("");
  lines.push(full.length > 1 || signaturesOnly.length > 0 ? "## Cycle members" : "## The unit");
  if (full.length > 1 || signaturesOnly.length > 0) {
    lines.push(`Return one entry per id: ${full.map((m) => m.id).join(", ")}.`);
    lines.push("");
  }
  for (const member of full) lines.push(...memberSection(member, true, pack.spec), "");
  if (signaturesOnly.length > 0) {
    lines.push("## Other members of this cycle (signatures only, explained separately)");
    for (const member of signaturesOnly) lines.push(...memberSection(member, false, pack.spec));
    lines.push("");
  }
  const named = typesNamedBy(full);
  if (named.length > 0) lines.push(...typesNamedSection(named, full.length), "");
  if (pack.directories !== undefined) lines.push(...directoriesSection(pack.directories), "");
  if (pack.reaching !== undefined) lines.push(...reachingSection(pack.reaching), "");
  lines.push("## What the dependencies do");
  // A directory is ordered by what is written in it alone: its imports are facts, so "no dependencies" would contradict them.
  const none = pack.level === "directory" ? NO_DIRECTORY_DEPENDENCIES : "(no dependencies inside the corpus)";
  lines.push(pack.dependencies.length === 0 ? none : summaryLines(pack.dependencies, "").join("\n"));
  lines.push("");
  if (pack.quoted !== undefined) lines.push(...quotedSection(pack.quoted), "");
  return lines.join("\n");
}

/** What a directory unit's prompt says where another level's says it has no dependency in the corpus (M27d). */
export const NO_DIRECTORY_DEPENDENCIES = "(a directory is shown by what is written in it; what the code below it imports is listed under Imports)";

/** The heading a prompt shows the directories above its unit under (`context.directories`, M27d). */
export const DIRECTORIES_HEADING = "## Where this is written";

/** Each directory above the unit, outermost first, with what is written directly in it; names unfenced, as a summary line's. */
export function directoriesSection(directories: readonly DirectoryAbove[]): string[] {
  return [
    DIRECTORIES_HEADING,
    "Each directory above this unit, outermost first, with the names written directly in it (a trailing / is a directory):",
    ...directories.map((d) => `- \`${d.name}\` (${d.id}): ${d.holds.join(", ")}${d.more === 0 ? "" : ` (+${d.more} more)`}`),
  ];
}

/** The heading an operation's prompt lists the corpus types it names under (prompt 3, `WalkSpec.namesTypes`). */
export const TYPES_NAMED_HEADING = "## Types named";

/** The types the fully shown members name, each once, sorted by id. */
function typesNamedBy(members: readonly MemberPack[]): TypeNamed[] {
  const byId = new Map<string, TypeNamed>();
  for (const member of members) for (const type of member.typesNamed ?? []) byId.set(type.id, type);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Each type by name and id, nothing else of it: an operation is asked before its types (PLAN.md §31.3). */
export function typesNamedSection(types: readonly TypeNamed[], members: number): string[] {
  const whose = members > 1 ? "these operations'" : "this operation's";
  return [
    TYPES_NAMED_HEADING,
    `The corpus types ${whose} signature, field accesses, calls and throw sites name, each with its id (not yet explained; refer to one by its id):`,
    ...types.map((type) => `- ${type.name} (${type.id})`),
  ];
}

/** The heading a down walk's prompt shows what reaches its unit under. */
export const REACHING_HEADING = "## What reaches this";

/** A down walk's section (PLAN.md §25.6): the dependents answered, the chain to the nearest root, the rest by signature. */
function reachingSection(reaching: ReachingPack): string[] {
  const lines = [REACHING_HEADING];
  if (reaching.hub !== undefined) {
    const { dependents, entries, max } = reaching.hub;
    lines.push(`Reached from ${dependents} operations, under ${entries} entr${entries === 1 ? "y" : "ies"}: more than this walk quotes (${max}), so none is shown.`);
    return lines;
  }
  if (reaching.dependents.length === 0 && reaching.also.length === 0) lines.push(reaching.root ? "(a root of this walk: no operation in reach calls it)" : "(no operation in reach calls it)");
  if (reaching.dependents.length > 0) lines.push(...summaryLines(reaching.dependents, ""));
  if (reaching.chain.length > 0) lines.push("Farther up, on the way from the nearest root (root first):", ...summaryLines(reaching.chain, ""));
  if (reaching.also.length > 0) {
    lines.push(
      "Also reached from (not answered before this unit; by signature):",
      ...reaching.also.map((d) => `- ${d.name} [operation] (${d.id})${d.signature === undefined ? "" : `: ${fenced(d.signature)}`}`),
    );
  }
  return lines;
}

/** What another walk answered of the unit and, going up, of its callees. */
function quotedSection(quoted: QuotedPack): string[] {
  return [`## What the walk \`${quoted.walk}\` says`, ...summaryLines([...quoted.members, ...quoted.callees], "")];
}

function idsOf(items: readonly DependencySummary[], into: Set<EntityId>): void {
  for (const item of items) {
    into.add(item.id);
    idsOf(item.children, into);
  }
}

/**
 * What a prompt rendered by `renderPrompts` shows, as `keep` checks it (checks.ts): the source slices of the members it
 * shows in full (`memberIds`), every id it writes — each member's, full or by signature, its full members' parts, the
 * types they name and the dependencies, nested — and the field names each full member's Fields list shows. It reads
 * the pack as `userPrompt` lays it out, and renders nothing.
 */
export function shownBy(pack: ContextPack, prompt: Pick<Prompt, "memberIds">): Shown {
  const full = new Set(prompt.memberIds);
  const ids = new Set<EntityId>();
  const slices: SourceSlice[] = [];
  const fields = new Map<EntityId, readonly string[]>();
  for (const member of pack.members) {
    ids.add(member.id);
    if (!full.has(member.id)) continue;
    if (member.source !== undefined && !member.source.missing) slices.push(member.source);
    idsOf(member.parts, ids);
    for (const type of member.typesNamed ?? []) ids.add(type.id);
    if (member.fields.length > 0) fields.set(member.id, member.fields.map((f) => f.name));
  }
  idsOf(pack.dependencies, ids);
  if (pack.reaching !== undefined) {
    idsOf(pack.reaching.dependents, ids);
    idsOf(pack.reaching.chain, ids);
    for (const listed of pack.reaching.also) ids.add(listed.id);
  }
  if (pack.quoted !== undefined) idsOf([...pack.quoted.members, ...pack.quoted.callees], ids);
  for (const directory of pack.directories ?? []) ids.add(directory.id);
  return { level: pack.level, slices, ids, fields };
}

/**
 * One prompt per unit — or, for a cycle larger than `maxScc`, one per chunk of
 * `maxScc` members, each seeing the other members' signatures only. Deterministic.
 */
export function renderPrompts(pack: ContextPack, maxScc: number): Prompt[] {
  const members = pack.members;
  if (members.length <= Math.max(1, maxScc)) {
    const shape = members.length > 1 ? "scc" : "block";
    return [
      {
        system: pack.spec.system(pack.level, shape),
        user: userPrompt(pack, members, []),
        schemaName: responseSchemaName(pack.level, shape),
        shape,
        memberIds: members.map((m) => m.id),
        asked: askedOf(members, pack.spec),
      },
    ];
  }
  const prompts: Prompt[] = [];
  const size = Math.max(1, maxScc);
  for (let start = 0; start < members.length; start += size) {
    const chunk = members.slice(start, start + size);
    const rest = [...members.slice(0, start), ...members.slice(start + size)];
    prompts.push({
      system: pack.spec.system(pack.level, "scc"),
      user: userPrompt(pack, chunk, rest),
      schemaName: responseSchemaName(pack.level, "scc"),
      shape: "scc",
      memberIds: chunk.map((m) => m.id),
      asked: askedOf(chunk, pack.spec),
    });
  }
  return prompts;
}
