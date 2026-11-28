import {
  EDGE_KINDS,
  PROFILES,
  TRAIT_NAMES,
  getProfile,
  type Edge,
  type EdgeKind,
  type Entity,
  type EntityId,
  type TraitName,
} from "@codegraph/core";
import type { BoundaryResult } from "./boundaries/apply.js";
import { STIMULUS_KINDS, SYSTEM_KINDS, parseRuleName, type Boundaries, type RuleName, type StimulusKind, type SystemKind } from "./boundaries/parse.js";
import { folderFor } from "./fold.js";
import { entityName, type CodeGraph } from "./graph.js";
import { compareIds } from "./order.js";
import { identityView, includesEdge, type View, type ViewDescriptor } from "./views.js";

/**
 * SELECTORS (PLAN §22.3): which entities a filter names. One AST, two surface
 * forms — a TERM of text (`edge:annotationUse>name:Audited`, one flag value)
 * and JSON (`{ "any": [...] }`, what a definition file embeds). The vocabulary
 * is core's: an unknown kind, trait, edge kind or language is an error that
 * lists the valid names, never a silent empty match.
 *
 * A selector matches the ENTITY ITSELF. Nothing is folded: a type does not
 * "have" its methods' invocations, and a module does not contain its types
 * here — what a filter means for a walk (the nearest-container rule) is the
 * caller's business.
 *
 * THREE TERMS READ A BOUNDARIES FILE (PLAN §25.2, `docs/boundaries.md` BD-9):
 * `entry[:KIND]`, `outbound[:KIND]`, `rule:NAME` match what `applyBoundaries`
 * found. Parsing needs no file; compiling takes the applied result in its
 * context, and without one such a term is an error, never an empty match.
 */

/** The terms that read a boundaries file: `entry` and `outbound` stand alone too, or take a kind after `:`. */
export const BOUNDARY_TERMS = ["entry", "outbound", "rule"] as const;
export type BoundaryTerm = (typeof BOUNDARY_TERMS)[number];

/** The text prefixes, closed. A term is `PREFIX:PAYLOAD`; `entry` and `outbound` may also be written bare. */
export const SELECTOR_TERMS = ["id", "kind", "trait", "lang", "name", "module", "file", "edge", "edge-in", ...BOUNDARY_TERMS] as const;
export type SelectorTerm = (typeof SELECTOR_TERMS)[number];

/**
 * `entry:unclassified`: the inventory's rows no rule classifies (layer `no caller`, no stimulus). Not a kind of
 * stimulus — the vocabulary holds none of one word, and a test pins that it never will hold this one.
 */
export const UNCLASSIFIED_ENTRY = "unclassified";
export type EntryKind = StimulusKind | typeof UNCLASSIFIED_ENTRY;

/** The keys of a JSON selector node, closed: one per node. */
const JSON_KEYS = ["id", "kind", "trait", "lang", "name", "module", "file", "edge", "edgeIn", "entry", "outbound", "rule", "all", "any", "not"] as const;

export interface IdSelector {
  readonly type: "id";
  /** A rendered id, compared as an opaque token — never parsed (CLAUDE.md invariant 7). */
  readonly id: EntityId;
}
export interface KindSelector {
  readonly type: "kind";
  readonly kind: string;
}
export interface TraitSelector {
  readonly type: "trait";
  readonly trait: TraitName;
}
export interface LangSelector {
  readonly type: "lang";
  readonly lang: string;
}
/** `*` matches within one segment, `**` across segments; nothing else is special. */
export interface GlobSelector {
  readonly type: "name" | "module" | "file";
  readonly glob: string;
}
/**
 * The entity WRITES an edge of `kind` (to an entity matching `to`). `member`
 * (MM-6, JSON form only) is a glob over the member of a stub the edge names,
 * one segment: `insert*` matches `insert/2`; an edge naming none never matches.
 */
export interface EdgeSelector {
  readonly type: "edge";
  readonly kind: EdgeKind;
  readonly to?: Selector;
  readonly member?: string;
}
/** An edge of `kind` points AT the entity (from an entity matching `from`); `member` as above. */
export interface EdgeInSelector {
  readonly type: "edgeIn";
  readonly kind: EdgeKind;
  readonly from?: Selector;
  readonly member?: string;
}
/** An entity of the entry inventory a rule classified (`kind` undefined), of one stimulus kind, or one no rule classifies. */
export interface EntrySelector {
  readonly type: "entry";
  readonly kind?: EntryKind;
}
/** A corpus entity that writes an edge crossing to a stub a rule names (an outbound row's `from`), of any or one system kind. */
export interface OutboundSelector {
  readonly type: "outbound";
  readonly kind?: SystemKind;
}
/** What one rule found: an inbound rule's entries, an outbound or effect rule's crossing entities. */
export interface RuleSelector {
  readonly type: "rule";
  readonly name: RuleName;
}
export interface AllSelector {
  readonly type: "all";
  readonly of: readonly Selector[];
}
export interface AnySelector {
  readonly type: "any";
  readonly of: readonly Selector[];
}
export interface NotSelector {
  readonly type: "not";
  readonly of: Selector;
}

export type Selector =
  | IdSelector
  | KindSelector
  | TraitSelector
  | LangSelector
  | GlobSelector
  | EdgeSelector
  | EdgeInSelector
  | EntrySelector
  | OutboundSelector
  | RuleSelector
  | AllSelector
  | AnySelector
  | NotSelector;

/** The JSON form, as `selectorToJson` writes it and `parseSelector` reads it. */
export type SelectorJson =
  | { readonly id: string }
  | { readonly kind: string }
  | { readonly trait: string }
  | { readonly lang: string }
  | { readonly name: string }
  | { readonly module: string }
  | { readonly file: string }
  | { readonly edge: { readonly kind: string; readonly to?: SelectorJson; readonly member?: string } }
  | { readonly edgeIn: { readonly kind: string; readonly from?: SelectorJson; readonly member?: string } }
  | { readonly entry: { readonly kind?: string } }
  | { readonly outbound: { readonly kind?: string } }
  | { readonly rule: string }
  | { readonly all: readonly SelectorJson[] }
  | { readonly any: readonly SelectorJson[] }
  | { readonly not: SelectorJson };

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The closed set of fault codes. Consumers match on these, not on messages. */
export const SELECTOR_ERROR_CODES = [
  "unknown-term",
  "empty",
  "unknown-kind",
  "unknown-trait",
  "unknown-edge-kind",
  "unknown-lang",
  "not-an-object",
  "one-key",
  "unknown-key",
  "missing-key",
  "wrong-type",
  "unknown-stimulus",
  "unknown-system",
  "unknown-rule",
  "no-boundaries",
] as const;
export type SelectorErrorCode = (typeof SELECTOR_ERROR_CODES)[number];

export class SelectorError extends Error {
  readonly code: SelectorErrorCode;
  /** Where in the JSON the fault is (`any[1].edge.kind`); `""` at the root and for a text term. */
  readonly path: string;
  /** The vocabulary the faulty value was checked against; empty when none applies. */
  readonly valid: readonly string[];

  constructor(code: SelectorErrorCode, message: string, path = "", valid: readonly string[] = []) {
    super(message);
    this.name = "SelectorError";
    this.code = code;
    this.path = path;
    this.valid = valid;
  }
}

// ---------------------------------------------------------------------------
// Vocabulary — core's, never restated
// ---------------------------------------------------------------------------

/** Every kind some profile declares: a selector does not know its model's language when parsed. */
const KINDS: readonly string[] = [
  ...new Set(Object.values(PROFILES).flatMap((profile) => Object.keys(profile.kinds))),
].sort(compareIds);
const LANGS: readonly string[] = Object.keys(PROFILES).sort(compareIds);

const KIND_SET: ReadonlySet<string> = new Set(KINDS);
const LANG_SET: ReadonlySet<string> = new Set(LANGS);
const TRAIT_SET: ReadonlySet<string> = new Set(TRAIT_NAMES);
const EDGE_SET: ReadonlySet<string> = new Set(EDGE_KINDS);
const TERM_SET: ReadonlySet<string> = new Set(SELECTOR_TERMS);

/** `where` names the fault's place: the JSON path, or the text term it sits in. */
function checkName<T extends string>(
  value: string,
  set: ReadonlySet<string>,
  valid: readonly string[],
  code: SelectorErrorCode,
  what: string,
  where: string,
  path: string,
  hint = "",
): T {
  if (set.has(value)) return value as T;
  throw new SelectorError(code, `${where}: unknown ${what} "${value}"${hint}; valid: ${valid.join(", ")}`, path, valid);
}

const checkKind = (v: string, where: string, path = ""): string =>
  checkName(v, KIND_SET, KINDS, "unknown-kind", "kind", where, path);
const checkTrait = (v: string, where: string, path = ""): TraitName =>
  checkName<TraitName>(v, TRAIT_SET, TRAIT_NAMES, "unknown-trait", "trait", where, path);
const checkLang = (v: string, where: string, path = ""): string =>
  checkName(v, LANG_SET, LANGS, "unknown-lang", "lang", where, path);
const checkEdgeKind = (v: string, where: string, path = "", hint = ""): EdgeKind =>
  checkName<EdgeKind>(v, EDGE_SET, EDGE_KINDS, "unknown-edge-kind", "edge kind", where, path, hint);

const ENTRY_KINDS: readonly EntryKind[] = [...STIMULUS_KINDS, UNCLASSIFIED_ENTRY];
const ENTRY_SET: ReadonlySet<string> = new Set(ENTRY_KINDS);
const SYSTEM_SET: ReadonlySet<string> = new Set(SYSTEM_KINDS);

/** A kind with a space is written as is after the colon; on a command line the whole term is one quoted word. */
const SPACED_KIND_HINT = " (a kind is written as the vocabulary spells it, spaces included: quote the whole term on a command line, --include 'entry:inbound request')";

/** `text`: the fault sits in a text term, so the valid spellings are whole terms (`entry:inbound request`). */
function checkBoundaryKind<T extends string>(term: "entry" | "outbound", value: string, where: string, path: string, text: boolean): T {
  const [set, valid, code, what] =
    term === "entry"
      ? ([ENTRY_SET, ENTRY_KINDS, "unknown-stimulus", "kind of stimulus"] as const)
      : ([SYSTEM_SET, SYSTEM_KINDS, "unknown-system", "system kind"] as const);
  if (set.has(value)) return value as T;
  const spelled = text ? valid.map((kind) => `${term}:${kind}`) : valid;
  throw new SelectorError(code, `${where}: unknown ${what} "${value}"${text ? SPACED_KIND_HINT : ""}; valid: ${spelled.join(", ")}`, path, valid);
}

/** A rule name has the shape `HALF.MAP:KEY` (an effect `outbound.effects:STUB>MEMBER`); whether the file holds it is the compiler's to say. */
function checkRuleShape(name: string, where: string, path: string): RuleName {
  if (parseRuleName(name) !== undefined) return name;
  throw new SelectorError(
    "unknown-rule",
    `${where}: "${name}" is not a rule name: a rule is named HALF.MAP:KEY (inbound.types:*Controller), an effect outbound.effects:STUB>MEMBER, as 'codegraph analyze --report entrypoints|outbound' prints them`,
    path,
  );
}

// ---------------------------------------------------------------------------
// Text form
// ---------------------------------------------------------------------------

/**
 * One term of text: `PREFIX:PAYLOAD`, split at the FIRST `:` (no prefix holds
 * one). `id:` and the glob payloads run verbatim to the end. `edge:KIND>TERM`
 * splits at the first `>` and `edge-in:KIND<TERM` at the first `<` — no edge
 * kind holds either — and the nested TERM is parsed whole, so it may nest again.
 * `entry` and `outbound` stand alone or take a kind, written as the vocabulary
 * spells it (`entry:inbound request`); `rule:` takes the WHOLE remainder as the
 * rule's name, whose `:`, `>`, `*` and dots are its own.
 */
export function parseTerm(text: string): Selector {
  return parseTermIn(text, `"${text}"`);
}

function parseTermIn(text: string, where: string): Selector {
  if (text === "entry" || text === "outbound") return { type: text };
  const colon = text.indexOf(":");
  const prefix = colon < 0 ? text : text.slice(0, colon);
  if (colon < 0 || !TERM_SET.has(prefix)) {
    const terms = [...SELECTOR_TERMS.map((term) => `${term}:`), "entry", "outbound"];
    throw new SelectorError(
      "unknown-term",
      `${where}: ${colon < 0 ? "a term is PREFIX:VALUE" : `unknown term "${prefix}:"`}; valid: ${terms.join(", ")}`,
      "",
      terms,
    );
  }
  const payload = text.slice(colon + 1);
  if (payload === "") throw new SelectorError("empty", `${where}: "${prefix}:" needs a value`);
  switch (prefix as SelectorTerm) {
    case "id":
      return { type: "id", id: payload };
    case "kind":
      return { type: "kind", kind: checkKind(payload, where) };
    case "trait":
      return { type: "trait", trait: checkTrait(payload, where) };
    case "lang":
      return { type: "lang", lang: checkLang(payload, where) };
    case "name":
    case "module":
    case "file":
      return { type: prefix as GlobSelector["type"], glob: payload };
    case "edge": {
      const [kindText, nested] = splitAt(payload, ">");
      const hint = kindText.includes("<") ? ' (an incoming edge is "edge-in:KIND<TERM")' : "";
      const kind = checkEdgeKind(kindText, where, "", hint);
      if (nested === undefined) return { type: "edge", kind };
      if (nested === "") throw new SelectorError("empty", `${where}: "edge:${kind}>" needs a term after ">"`);
      return { type: "edge", kind, to: parseTermIn(nested, where) };
    }
    case "edge-in": {
      const [kindText, nested] = splitAt(payload, "<");
      const hint = kindText.includes(">") ? ' (an outgoing edge is "edge:KIND>TERM")' : "";
      const kind = checkEdgeKind(kindText, where, "", hint);
      if (nested === undefined) return { type: "edgeIn", kind };
      if (nested === "") throw new SelectorError("empty", `${where}: "edge-in:${kind}<" needs a term after "<"`);
      return { type: "edgeIn", kind, from: parseTermIn(nested, where) };
    }
    case "entry":
      return { type: "entry", kind: checkBoundaryKind<EntryKind>("entry", payload, where, "", true) };
    case "outbound":
      return { type: "outbound", kind: checkBoundaryKind<SystemKind>("outbound", payload, where, "", true) };
    case "rule":
      return { type: "rule", name: checkRuleShape(payload, where, "") };
  }
}

function splitAt(text: string, separator: string): readonly [string, string | undefined] {
  const at = text.indexOf(separator);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

/** The text of a selector, or `undefined` when it has none (all/any/not, at any depth). */
export function formatTerm(selector: Selector): string | undefined {
  switch (selector.type) {
    case "id":
      return `id:${selector.id}`;
    case "kind":
      return `kind:${selector.kind}`;
    case "trait":
      return `trait:${selector.trait}`;
    case "lang":
      return `lang:${selector.lang}`;
    case "name":
    case "module":
    case "file":
      return `${selector.type}:${selector.glob}`;
    case "edge": {
      // The text term stays `edge:KIND>TERM`: a member has no text form.
      if (selector.member !== undefined) return undefined;
      if (selector.to === undefined) return `edge:${selector.kind}`;
      const to = formatTerm(selector.to);
      return to === undefined ? undefined : `edge:${selector.kind}>${to}`;
    }
    case "edgeIn": {
      if (selector.member !== undefined) return undefined;
      if (selector.from === undefined) return `edge-in:${selector.kind}`;
      const from = formatTerm(selector.from);
      return from === undefined ? undefined : `edge-in:${selector.kind}<${from}`;
    }
    case "entry":
    case "outbound":
      return selector.kind === undefined ? selector.type : `${selector.type}:${selector.kind}`;
    case "rule":
      return `rule:${selector.name}`;
    case "all":
    case "any":
    case "not":
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// JSON form
// ---------------------------------------------------------------------------

export function selectorToJson(selector: Selector): SelectorJson {
  switch (selector.type) {
    case "id":
      return { id: selector.id };
    case "kind":
      return { kind: selector.kind };
    case "trait":
      return { trait: selector.trait };
    case "lang":
      return { lang: selector.lang };
    case "name":
      return { name: selector.glob };
    case "module":
      return { module: selector.glob };
    case "file":
      return { file: selector.glob };
    case "edge":
      return {
        edge: {
          kind: selector.kind,
          ...(selector.to === undefined ? {} : { to: selectorToJson(selector.to) }),
          ...(selector.member === undefined ? {} : { member: selector.member }),
        },
      };
    case "edgeIn":
      return {
        edgeIn: {
          kind: selector.kind,
          ...(selector.from === undefined ? {} : { from: selectorToJson(selector.from) }),
          ...(selector.member === undefined ? {} : { member: selector.member }),
        },
      };
    case "entry":
      return { entry: selector.kind === undefined ? {} : { kind: selector.kind } };
    case "outbound":
      return { outbound: selector.kind === undefined ? {} : { kind: selector.kind } };
    case "rule":
      return { rule: selector.name };
    case "all":
      return { all: selector.of.map(selectorToJson) };
    case "any":
      return { any: selector.of.map(selectorToJson) };
    case "not":
      return { not: selectorToJson(selector.of) };
  }
}

export interface ParseSelectorOptions {
  /** The selector's own place in an enclosing document (`select`), prefixed to every fault's path. */
  readonly path?: string;
}

/** Validate a JSON selector by hand (no zod here); a fault names its path. */
export function parseSelector(json: unknown, options: ParseSelectorOptions = {}): Selector {
  return parseNode(json, options.path ?? "");
}

const key = (path: string, name: string): string => (path === "" ? name : `${path}.${name}`);
const at = (path: string): string => (path === "" ? "selector" : path);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "string" ? `the string ${JSON.stringify(value)}` : `a ${typeof value}`;
}

function parseNode(json: unknown, path: string): Selector {
  if (!isPlainObject(json)) {
    throw new SelectorError(
      "not-an-object",
      `${at(path)}: a selector is an object with one key (${JSON_KEYS.join(", ")}); got ${describeValue(json)}`,
      path,
      JSON_KEYS,
    );
  }
  const keys = Object.keys(json);
  if (keys.length !== 1) {
    throw new SelectorError(
      "one-key",
      `${at(path)}: a selector has exactly one key (${JSON_KEYS.join(", ")}); got ${keys.length}${keys.length === 0 ? "" : ` (${keys.join(", ")})`}`,
      path,
      JSON_KEYS,
    );
  }
  const name = keys[0] as string;
  const value = json[name];
  const here = key(path, name);
  switch (name) {
    case "id":
      return { type: "id", id: stringAt(value, here) };
    case "kind":
      return { type: "kind", kind: checkKind(stringAt(value, here), here, here) };
    case "trait":
      return { type: "trait", trait: checkTrait(stringAt(value, here), here, here) };
    case "lang":
      return { type: "lang", lang: checkLang(stringAt(value, here), here, here) };
    case "name":
    case "module":
    case "file":
      return { type: name, glob: stringAt(value, here) };
    case "edge": {
      const { kind, nested, member } = edgeAt(value, here, "to");
      return { type: "edge", kind, ...(nested === undefined ? {} : { to: nested }), ...(member === undefined ? {} : { member }) };
    }
    case "edgeIn": {
      const { kind, nested, member } = edgeAt(value, here, "from");
      return { type: "edgeIn", kind, ...(nested === undefined ? {} : { from: nested }), ...(member === undefined ? {} : { member }) };
    }
    case "entry":
    case "outbound": {
      const kind = boundaryKindAt(name, value, here);
      return name === "entry"
        ? { type: "entry", ...(kind === undefined ? {} : { kind: kind as EntryKind }) }
        : { type: "outbound", ...(kind === undefined ? {} : { kind: kind as SystemKind }) };
    }
    case "rule":
      return { type: "rule", name: checkRuleShape(stringAt(value, here), here, here) };
    case "all":
    case "any":
      return { type: name, of: arrayAt(value, here).map((member, i) => parseNode(member, `${here}[${i}]`)) };
    case "not":
      return { type: "not", of: parseNode(value, here) };
    default:
      throw new SelectorError(
        "unknown-key",
        `${at(path)}: unknown selector key "${name}"; valid: ${JSON_KEYS.join(", ")}`,
        path,
        JSON_KEYS,
      );
  }
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new SelectorError("wrong-type", `${path}: expected a string, got ${describeValue(value)}`, path);
  }
  if (value === "") throw new SelectorError("empty", `${path}: must not be empty`, path);
  return value;
}

function arrayAt(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new SelectorError("wrong-type", `${path}: expected an array of selectors, got ${describeValue(value)}`, path);
  }
  return value;
}

/** `{}` or `{ kind }` for `entry` and `outbound` — no other key; the kind checked against its vocabulary. */
function boundaryKindAt(term: "entry" | "outbound", value: unknown, path: string): string | undefined {
  if (!isPlainObject(value)) {
    throw new SelectorError("wrong-type", `${path}: expected an object, {} or { kind }, got ${describeValue(value)}`, path, ["kind"]);
  }
  for (const name of Object.keys(value)) {
    if (name !== "kind") {
      const here = key(path, name);
      throw new SelectorError("unknown-key", `${here}: unknown key "${name}"; valid: kind`, here, ["kind"]);
    }
  }
  if (!Object.hasOwn(value, "kind")) return undefined;
  const kindPath = key(path, "kind");
  return checkBoundaryKind(term, stringAt(value["kind"], kindPath), kindPath, kindPath, false);
}

/** `{ kind, to?, member? }` for `edge`, `{ kind, from?, member? }` for `edgeIn` — no other key. */
function edgeAt(
  value: unknown,
  path: string,
  nestedKey: "to" | "from",
): { readonly kind: EdgeKind; readonly nested: Selector | undefined; readonly member: string | undefined } {
  const allowed = ["kind", nestedKey, "member"];
  if (!isPlainObject(value)) {
    throw new SelectorError(
      "wrong-type",
      `${path}: expected an object { ${allowed.join(", ")} }, got ${describeValue(value)}`,
      path,
      allowed,
    );
  }
  for (const name of Object.keys(value)) {
    if (!allowed.includes(name)) {
      const here = key(path, name);
      throw new SelectorError("unknown-key", `${here}: unknown key "${name}"; valid: ${allowed.join(", ")}`, here, allowed);
    }
  }
  const kindPath = key(path, "kind");
  if (!Object.hasOwn(value, "kind")) {
    throw new SelectorError("missing-key", `${kindPath}: required; valid: ${EDGE_KINDS.join(", ")}`, kindPath, EDGE_KINDS);
  }
  const kind = checkEdgeKind(stringAt(value["kind"], kindPath), kindPath, kindPath);
  const nested = Object.hasOwn(value, nestedKey) ? parseNode(value[nestedKey], key(path, nestedKey)) : undefined;
  const member = Object.hasOwn(value, "member") ? stringAt(value["member"], key(path, "member")) : undefined;
  return { kind, nested, member };
}

// ---------------------------------------------------------------------------
// Globs
// ---------------------------------------------------------------------------

const REGEX_SYNTAX = /[.*+?^${}()|[\]\\/]/g;
const escapeRegex = (text: string): string => text.replace(REGEX_SYNTAX, "\\$&");

type GlobToken = { readonly star: 1 | 2 } | { readonly text: string };

function tokenize(glob: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (const run of glob.match(/\*+|[^*]+/g) ?? []) {
    tokens.push(run.startsWith("*") ? { star: run.length === 1 ? 1 : 2 } : { text: run });
  }
  return tokens;
}

/**
 * The whole text must match. With no separator the text is one segment, so
 * `*` and `**` coincide. A `**` that fills whole segments (between two
 * separators, or before one at the start) also stands for NO segment, as a
 * shell globstar does: `a/STARSTAR/b` matches `a/b`.
 */
function globRegex(glob: string, separator: string): RegExp {
  const sep = escapeRegex(separator);
  const inSegment = separator === "" ? "[\\s\\S]*" : `(?:(?!${sep})[\\s\\S])*`;
  const tokens = tokenize(glob);
  let source = "";
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as GlobToken;
    if ("text" in token) {
      source += escapeRegex(token.text);
      continue;
    }
    if (token.star === 1) {
      source += inSegment;
      continue;
    }
    const previous = tokens[i - 1];
    const next = tokens[i + 1];
    const startsSegment = previous === undefined || ("text" in previous && previous.text.endsWith(separator));
    if (separator !== "" && startsSegment && next !== undefined && "text" in next && next.text.startsWith(separator)) {
      source += `(?:[\\s\\S]*${sep})?`;
      tokens[i + 1] = { text: next.text.slice(separator.length) };
    } else {
      source += "[\\s\\S]*";
    }
  }
  return new RegExp(`^${source}$`);
}

/** One glob, compiled once per separator it meets. */
class Glob {
  private readonly compiled = new Map<string, RegExp>();
  constructor(private readonly glob: string) {}

  test(text: string, separator: string): boolean {
    let regex = this.compiled.get(separator);
    if (regex === undefined) {
      regex = globRegex(this.glob, separator);
      this.compiled.set(separator, regex);
    }
    return regex.test(text);
  }
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

/** A compiled selector over one graph and one view. */
export interface SelectorMatcher {
  readonly selector: Selector;
  /** The view edges were read through: a match set without its view is not a fact. */
  readonly view: ViewDescriptor;
  /** False for an id the graph does not declare or the view drops. */
  matches(id: EntityId): boolean;
  /** Every match, in `compareIds` order. */
  matchingIds(): readonly EntityId[];
}

/** Every node is evaluated on an entity the graph declares and the view keeps. */
type Matcher = (id: EntityId, entity: Entity) => boolean;

/** The language of the model that declares each id — first declaration wins, as in `buildGraph`. */
const LANGS_BY_GRAPH = new WeakMap<CodeGraph, ReadonlyMap<EntityId, string>>();

function langsOf(graph: CodeGraph): ReadonlyMap<EntityId, string> {
  const cached = LANGS_BY_GRAPH.get(graph);
  if (cached !== undefined) return cached;
  const langs = new Map<EntityId, string>();
  for (const model of graph.union.models) {
    for (const entity of model.entities) if (!langs.has(entity.id)) langs.set(entity.id, model.lang);
  }
  LANGS_BY_GRAPH.set(graph, langs);
  return langs;
}

function anchorFile(entity: Entity): string | undefined {
  const anchor = (entity as Record<string, unknown>)["anchor"];
  if (typeof anchor !== "object" || anchor === null) return undefined;
  const file = (anchor as Record<string, unknown>)["file"];
  return typeof file === "string" ? file : undefined;
}

/** What a selector may read beyond its graph and view. */
export interface SelectorContext {
  /** `applyBoundaries(graph, file)` of the SAME graph: what `entry`, `outbound` and `rule` match. */
  readonly boundaries?: BoundaryResult;
}

/** Whether the selector holds an `entry`, `outbound` or `rule` term at any depth: it then needs a boundaries file. */
export function usesBoundaries(selector: Selector): boolean {
  switch (selector.type) {
    case "entry":
    case "outbound":
    case "rule":
      return true;
    case "edge":
      return selector.to !== undefined && usesBoundaries(selector.to);
    case "edgeIn":
      return selector.from !== undefined && usesBoundaries(selector.from);
    case "all":
    case "any":
      return selector.of.some(usesBoundaries);
    case "not":
      return usesBoundaries(selector.of);
    default:
      return false;
  }
}

/**
 * The boundary terms checked against a parsed file, before any graph: none
 * without a file (the error names `--boundaries FILE`), and every `rule:` a rule
 * the file holds — one that found nothing is valid and selects nothing.
 */
export function checkBoundaryTerms(selector: Selector, boundaries: Boundaries | undefined): void {
  const walk = (node: Selector): void => {
    switch (node.type) {
      case "entry":
      case "outbound":
      case "rule": {
        const term = formatTerm(node) ?? node.type;
        if (boundaries === undefined) {
          throw new SelectorError(
            "no-boundaries",
            `"${term}": ${node.type === "rule" ? "a rule" : `the ${node.type} term`} reads a boundaries file, and none was given: pass --boundaries FILE (a codegraph.boundaries/1 file or an M23 stack table)`,
          );
        }
        if (node.type === "rule" && !boundaries.rules.some((rule) => rule.name === node.name)) {
          const valid = boundaries.rules.map((rule) => rule.name);
          throw new SelectorError("unknown-rule", `"${term}": the boundaries file holds no rule "${node.name}"; valid: ${valid.length === 0 ? "(none: the file holds no rule)" : valid.join(", ")}`, "", valid);
        }
        return;
      }
      case "edge":
        if (node.to !== undefined) walk(node.to);
        return;
      case "edgeIn":
        if (node.from !== undefined) walk(node.from);
        return;
      case "all":
      case "any":
        node.of.forEach(walk);
        return;
      case "not":
        walk(node.of);
        return;
      default:
        return;
    }
  };
  walk(selector);
}

/** The entities each boundary term matches, from the applied result; computed once per result. */
interface BoundaryIndex {
  readonly entries: ReadonlyMap<EntryKind | "*", ReadonlySet<EntityId>>;
  readonly outbound: ReadonlyMap<SystemKind | "*", ReadonlySet<EntityId>>;
  rule(name: RuleName): ReadonlySet<EntityId>;
}

const BOUNDARY_INDEXES = new WeakMap<BoundaryResult, BoundaryIndex>();

function boundaryIndexOf(result: BoundaryResult): BoundaryIndex {
  const cached = BOUNDARY_INDEXES.get(result);
  if (cached !== undefined) return cached;
  const add = <K>(map: Map<K, Set<EntityId>>, key: K, id: EntityId): void => {
    const set = map.get(key);
    if (set === undefined) map.set(key, new Set([id]));
    else set.add(id);
  };
  const entries = new Map<EntryKind | "*", Set<EntityId>>();
  for (const row of result.entries) {
    if (row.stimulus === null) add(entries, UNCLASSIFIED_ENTRY, row.entry);
    else {
      add(entries, "*", row.entry);
      add(entries, row.stimulus, row.entry);
    }
  }
  // A concept row classifies an entity whose unclassified `no caller` row the report keeps: classified wins here.
  const classified = entries.get("*");
  const unclassified = entries.get(UNCLASSIFIED_ENTRY);
  if (classified !== undefined && unclassified !== undefined) for (const id of classified) unclassified.delete(id);
  const outbound = new Map<SystemKind | "*", Set<EntityId>>();
  for (const row of result.outbound) {
    add(outbound, "*", row.from);
    add(outbound, row.system, row.from);
  }
  const rules = new Map<RuleName, ReadonlySet<EntityId>>();
  const index: BoundaryIndex = {
    entries,
    outbound,
    rule: (name) => {
      let found = rules.get(name);
      if (found === undefined) {
        const rows = result.rowsOf(name);
        rules.set(name, (found = new Set([...rows.entries.map((row) => row.entry), ...rows.outbound.map((row) => row.from)])));
      }
      return found;
    },
  };
  BOUNDARY_INDEXES.set(result, index);
  return index;
}

const NONE: ReadonlySet<EntityId> = new Set();

/**
 * Compile once, evaluate per entity. A selector matches within the view's
 * projection (`projectView`): an entity the view drops matches nothing, and an
 * edge term sees only what `includesEdge` keeps, read from `outgoing` or the
 * derived `incoming`. Edge nodes memoize per id, so nesting stays linear.
 * A boundary term matches the rows `context.boundaries` holds — applied to the
 * base graph, as the reports apply it — and is an error without them.
 */
export function compileSelector(selector: Selector, graph: CodeGraph, view: View = identityView, context: SelectorContext = {}): SelectorMatcher {
  validate(selector);
  checkBoundaryTerms(selector, context.boundaries?.boundaries);
  const folder = folderFor(graph);
  const boundaryIndex = (): BoundaryIndex => boundaryIndexOf(context.boundaries as BoundaryResult);

  /** The qualifier separator core's profile states for this entity's kind; none = one segment. */
  const separatorOf = (id: EntityId, entity: Entity): string => {
    const lang = langsOf(graph).get(id);
    const qualified = lang === undefined ? undefined : getProfile(lang)?.lexicon?.qualified;
    return qualified !== undefined && Object.hasOwn(qualified, entity.kind) ? (qualified[entity.kind] ?? "") : "";
  };

  const keeps = (entity: Entity): boolean => view.entity(entity, graph);

  const compile = (node: Selector): Matcher => {
    switch (node.type) {
      case "id": {
        const wanted = node.id;
        return (id) => id === wanted;
      }
      case "kind": {
        const kind = node.kind;
        return (_id, entity) => entity.kind === kind;
      }
      case "trait": {
        const trait = node.trait;
        return (_id, entity) => entity.traits.includes(trait);
      }
      case "lang": {
        const lang = node.lang;
        return (id) => langsOf(graph).get(id) === lang;
      }
      case "name": {
        const glob = new Glob(node.glob);
        return (id, entity) => {
          const name = entityName(entity);
          return name !== undefined && glob.test(name, separatorOf(id, entity));
        };
      }
      case "module": {
        const glob = new Glob(node.glob);
        const byModule = new Map<EntityId, boolean>();
        return (id) => {
          const module = folder.containingModule(id);
          if (module === undefined) return false;
          let hit = byModule.get(module);
          if (hit === undefined) {
            const entity = graph.entity(module);
            const name = entity === undefined ? undefined : entityName(entity);
            hit = entity !== undefined && name !== undefined && glob.test(name, separatorOf(module, entity));
            byModule.set(module, hit);
          }
          return hit;
        };
      }
      case "file": {
        const glob = new Glob(node.glob);
        return (_id, entity) => {
          const file = anchorFile(entity);
          return file !== undefined && glob.test(file, "/");
        };
      }
      case "edge": {
        const kind = node.kind;
        const to = node.to === undefined ? undefined : compile(node.to);
        const named = memberTest(node.member);
        return memoize((id) => {
          for (const edge of graph.outgoing(id)) {
            if (edge.edge !== kind || !named(edge) || !includesEdge(view, graph, edge)) continue;
            if (to === undefined) return true;
            const target = graph.entity(edge.to);
            if (target !== undefined && to(edge.to, target)) return true;
          }
          return false;
        });
      }
      case "edgeIn": {
        const kind = node.kind;
        const from = node.from === undefined ? undefined : compile(node.from);
        const named = memberTest(node.member);
        return memoize((id) => {
          for (const edge of graph.incoming(id)) {
            if (edge.edge !== kind || !named(edge) || !includesEdge(view, graph, edge)) continue;
            if (from === undefined) return true;
            const source = graph.entity(edge.from);
            if (source !== undefined && from(edge.from, source)) return true;
          }
          return false;
        });
      }
      case "entry": {
        const ids = boundaryIndex().entries.get(node.kind ?? "*") ?? NONE;
        return (id) => ids.has(id);
      }
      case "outbound": {
        const ids = boundaryIndex().outbound.get(node.kind ?? "*") ?? NONE;
        return (id) => ids.has(id);
      }
      case "rule": {
        const ids = boundaryIndex().rule(node.name);
        return (id) => ids.has(id);
      }
      case "all": {
        const members = node.of.map(compile);
        return (id, entity) => members.every((member) => member(id, entity));
      }
      case "any": {
        const members = node.of.map(compile);
        return (id, entity) => members.some((member) => member(id, entity));
      }
      case "not": {
        const inner = compile(node.of);
        return (id, entity) => !inner(id, entity);
      }
    }
  };

  const root = compile(selector);
  let all: readonly EntityId[] | undefined;
  const matches = (id: EntityId): boolean => {
    const entity = graph.entity(id);
    return entity !== undefined && keeps(entity) && root(id, entity);
  };
  return {
    selector,
    view: view.descriptor,
    matches,
    matchingIds: () => (all ??= Object.freeze(graph.ids().filter(matches))),
  };
}

/** MM-6: no glob keeps every edge; a glob keeps the edges whose member it matches, as one segment. */
function memberTest(glob: string | undefined): (edge: Edge) => boolean {
  if (glob === undefined) return () => true;
  const compiled = new Glob(glob);
  return (edge) => edge.member !== undefined && compiled.test(edge.member, "");
}

/** The member test of an edge term, compiled once, on its own: `insert*` matches `insert/2`; one segment, whole text. */
export function memberMatcher(glob: string): (member: string) => boolean {
  if (glob === "") throw new SelectorError("empty", "selector: a member glob must not be empty");
  const compiled = new Glob(glob);
  return (member) => compiled.test(member, "");
}

function memoize(evaluate:(id: EntityId) => boolean): Matcher {
  const memo = new Map<EntityId, boolean>();
  return (id) => {
    let hit = memo.get(id);
    if (hit === undefined) {
      hit = evaluate(id);
      memo.set(id, hit);
    }
    return hit;
  };
}

/** A hand-built AST gets the parser's vocabulary check, so it cannot match nothing silently. */
function validate(selector: Selector): void {
  const where = "selector";
  switch (selector.type) {
    case "kind":
      checkKind(selector.kind, where);
      return;
    case "trait":
      checkTrait(selector.trait, where);
      return;
    case "lang":
      checkLang(selector.lang, where);
      return;
    case "id":
      if (selector.id === "") throw new SelectorError("empty", `${where}: an id must not be empty`);
      return;
    case "name":
    case "module":
    case "file":
      if (selector.glob === "") throw new SelectorError("empty", `${where}: a ${selector.type} glob must not be empty`);
      return;
    case "edge":
      checkEdgeKind(selector.kind, where);
      if (selector.member === "") throw new SelectorError("empty", `${where}: a member glob must not be empty`);
      if (selector.to !== undefined) validate(selector.to);
      return;
    case "edgeIn":
      checkEdgeKind(selector.kind, where);
      if (selector.member === "") throw new SelectorError("empty", `${where}: a member glob must not be empty`);
      if (selector.from !== undefined) validate(selector.from);
      return;
    case "entry":
      if (selector.kind !== undefined) checkBoundaryKind("entry", selector.kind, where, "", false);
      return;
    case "outbound":
      if (selector.kind !== undefined) checkBoundaryKind("outbound", selector.kind, where, "", false);
      return;
    case "rule":
      checkRuleShape(selector.name, where, "");
      return;
    case "all":
    case "any":
      selector.of.forEach(validate);
      return;
    case "not":
      validate(selector.of);
      return;
    default: {
      // Reachable only from untyped callers: a tag the AST does not have.
      const unknown: never = selector;
      const tag = (unknown as { readonly type?: unknown }).type;
      throw new SelectorError("unknown-key", `${where}: unknown selector type ${JSON.stringify(tag)}`);
    }
  }
}
