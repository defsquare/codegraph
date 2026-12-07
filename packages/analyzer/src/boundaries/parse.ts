import { PROFILES } from "@codegraph/core";
import { compareIds } from "../order.js";

/**
 * BOUNDARY RULES (PLAN §25.2): `codegraph.boundaries/1`, the M23 stack table
 * generalised. Its six maps are the INBOUND half (where the outside comes in);
 * the OUTBOUND half says which stubs are which system, and per stub which
 * member has which effect. Rules are data: names and patterns, each with a
 * word of a closed vocabulary. Nothing here reads a file or a model.
 *
 * An M23 table IS a boundaries file: no `kind` key and the stack table's root
 * keys is read as `inbound` alone, so the five shipped tables parse unchanged.
 */

export const BOUNDARIES_KIND = "codegraph.boundaries/1";

/** The eight kinds of stimulus of M23c (`website/content/docs/discover/stimuli.md`, held equal by a test). */
export const STIMULUS_KINDS = [
  "inbound command",
  "inbound query",
  "inbound request",
  "external event",
  "internal event",
  "temporal",
  "lifecycle",
  "framework callback",
] as const;
export type StimulusKind = (typeof STIMULUS_KINDS)[number];

/** What a stub stands for, outside the code. */
export const SYSTEM_KINDS = [
  "database",
  "cache",
  "broker",
  "http api",
  "filesystem",
  "mail",
  "object storage",
  "other service",
] as const;
export type SystemKind = (typeof SYSTEM_KINDS)[number];

/** What a call of a member does to that system. */
export const EFFECTS = ["read", "write", "send", "receive"] as const;
export type Effect = (typeof EFFECTS)[number];

/**
 * The inbound maps, in the order a stack table spells them; `conventional` is a list and finds nothing.
 * `concepts` (M24g, BD-11) comes last in each half: rules over insights, matched on a projection of
 * explain's store, never on the code; no stack table holds it.
 *
 * `registrations` and `declarations` (BD-13) find a handler WIRED BY VALUE: an invocable a call site
 * hands over, read from the site's written arguments (MM-9). `registrations` is two levels deep, as
 * `outbound.effects` is — `{ target: { member glob: stimulus } }`, the target an external type or module
 * and the member the one called on it (`app.get(path, fn)`); `declarations` is `{ helper glob: stimulus }`,
 * the helper an operation of the code's own (`defineOperation({ …, handle: fn })`). No stack table holds
 * them: `entry-points.sql` reads no argument.
 */
export const INBOUND_MAPS = ["annotations", "supertypes", "types", "operations", "entries", "registrations", "declarations", "concepts"] as const;
export type InboundMap = (typeof INBOUND_MAPS)[number];
export const OUTBOUND_MAPS = ["modules", "types", "effects", "concepts"] as const;
export type OutboundMap = (typeof OUTBOUND_MAPS)[number];

/** The root keys of an M23 stack table (`plugin/references/stacks/*.json`). */
export const STACK_TABLE_KEYS = ["stack", "lang", "annotations", "supertypes", "types", "operations", "conventional", "entries"] as const;
const ROOT_KEYS = ["kind", "name", "lang", "proposal", "inbound", "outbound"] as const;

/** BD-10: the header `boundaries propose` writes, `{ "digest": sha256 hex }`. Checked, then ignored: no rule reads it. */
export const PROPOSAL_KEY = "proposal";
const INBOUND_KEYS = [...INBOUND_MAPS, "conventional", "pages"] as const;

/**
 * BD-14: what tells that an entry point ANSWERS A PERSON WITH A PAGE (`inbound.pages`). It classifies no
 * stimulus and finds no entry, so it is no rule of `rules`: {@link pageEntries} reads it over the entries the
 * rules found. No stack table holds it.
 */
export const PAGE_KEYS = ["calls", "annotations"] as const;
export interface PageCallRule {
  /** A pattern over the name of an external type or module, or of a container above it (`Context`, `hono`). */
  readonly target: string;
  /** Member GLOBS, over the member as written (`html`, `redirect`). */
  readonly members: readonly string[];
}
export interface PageAnnotationRule {
  /** The annotation's name, on the entry or on a container above it (`Controller`). */
  readonly name: string;
  /** Annotation names that take the page back: on the entry or above it (`ResponseBody`). */
  readonly unless: readonly string[];
}
export interface PageRules {
  readonly calls: readonly PageCallRule[];
  readonly annotations: readonly PageAnnotationRule[];
}

/**
 * A rule's stable name: `HALF.MAP:KEY`, and for the two maps that are two levels deep
 * `outbound.effects:STUB>MEMBER` and `inbound.registrations:TARGET>MEMBER`.
 * Split at the FIRST `:` (no half or map holds one) and, for those two, the
 * key at the first `>` (a stub's name holds none). `rule:NAME` selects by it.
 */
export type RuleName = string;

interface RuleBase {
  readonly name: RuleName;
  /** The key as written: a name, a GLOB, an id, or the stub key of an effect. */
  readonly key: string;
  /** One line a proposer wrote for a person; never evaluated. */
  readonly why: string | undefined;
}
export interface InboundRule extends RuleBase {
  readonly half: "inbound";
  readonly map: InboundMap;
  readonly kind: StimulusKind;
  /** A `registrations` rule's member GLOB, over the member as written (`get`, `use`); absent on every other map. */
  readonly member?: string;
}
export interface SystemRule extends RuleBase {
  readonly half: "outbound";
  /** `concepts`: the key is a concept label, matched on a corpus type, never on a stub. */
  readonly map: "modules" | "types" | "concepts";
  readonly kind: SystemKind;
}
export interface EffectRule extends RuleBase {
  readonly half: "outbound";
  readonly map: "effects";
  /** The member GLOB, over the member as written (`insert/2`, `save`). */
  readonly member: string;
  readonly kind: Effect;
}
export type BoundaryRule = InboundRule | SystemRule | EffectRule;

export interface Boundaries {
  readonly kind: typeof BOUNDARIES_KIND;
  /** `name`, or an M23 table's `stack`. */
  readonly name: string | undefined;
  readonly lang: string | undefined;
  /** True when the file was an M23 stack table, read as `inbound` alone. */
  readonly stackTable: boolean;
  /** Every rule, in file order: inbound maps, then modules, types, effects, concepts. */
  readonly rules: readonly BoundaryRule[];
  /** The names the language itself calls: left out of the no-caller layer unless `operations` names them. */
  readonly conventional: readonly string[];
  /** BD-14: absent when the file says nothing of pages. */
  readonly pages: PageRules | undefined;
}

export function ruleName(half: "inbound" | "outbound", map: string, key: string, member?: string): RuleName {
  return `${half}.${map}:${key}${member === undefined ? "" : `>${member}`}`;
}

/** The maps whose rules are named `KEY>MEMBER`. */
const TWO_LEVEL_MAPS: readonly string[] = ["effects", "registrations"];

export interface ParsedRuleName {
  readonly half: string;
  readonly map: string;
  readonly key: string;
  readonly member: string | undefined;
}

/** The inverse of {@link ruleName}; `undefined` for a text that is not one. */
export function parseRuleName(name: string): ParsedRuleName | undefined {
  const colon = name.indexOf(":");
  if (colon < 0) return undefined;
  const [half, map, ...rest] = name.slice(0, colon).split(".");
  if (half === undefined || map === undefined || rest.length > 0) return undefined;
  const key = name.slice(colon + 1);
  if (key === "") return undefined;
  if (!TWO_LEVEL_MAPS.includes(map)) return { half, map, key, member: undefined };
  const gt = key.indexOf(">");
  if (gt <= 0 || gt === key.length - 1) return undefined;
  return { half, map, key: key.slice(0, gt), member: key.slice(gt + 1) };
}

// ---------------------------------------------------------------------------
// Faults: all of them, each with its path, never the first only
// ---------------------------------------------------------------------------

export interface BoundariesIssue {
  /** Where the fault is (`inbound.types["*Controller"]`); "" for the document itself. */
  readonly path: string;
  readonly message: string;
  /** The words the faulty value was checked against; empty when none applies. */
  readonly valid: readonly string[];
}

export class BoundariesError extends Error {
  readonly issues: readonly BoundariesIssue[];

  constructor(issues: readonly BoundariesIssue[]) {
    super(issues.map((issue) => `${issue.path === "" ? "(boundaries)" : issue.path}: ${issue.message}`).join("\n"));
    this.name = "BoundariesError";
    this.issues = issues;
  }
}

type Issues = BoundariesIssue[];

const field = (path: string, name: string): string => (path === "" ? name : `${path}.${name}`);
const entry = (path: string, key: string): string => `${path}[${JSON.stringify(key)}]`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "string") return `the string ${JSON.stringify(value)}`;
  if (typeof value === "object") return "an object";
  return `the ${typeof value} ${String(value)}`;
}

function fault(issues: Issues, path: string, message: string, valid: readonly string[] = []): void {
  issues.push({ path, message, valid });
}

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, issues: Issues, hint = ""): void {
  for (const name of Object.keys(value)) {
    if (!allowed.includes(name)) fault(issues, field(path, name), `unknown key "${name}"${hint}; valid: ${allowed.join(", ")}`, allowed);
  }
}

function optionalText(value: unknown, path: string, issues: Issues): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value !== "") return value;
  fault(issues, path, `expected a non-empty string, got ${describeValue(value)}`);
  return undefined;
}

const LANGS: readonly string[] = Object.keys(PROFILES).sort(compareIds);

function langAt(value: unknown, path: string, issues: Issues): string | undefined {
  const lang = optionalText(value, path, issues);
  if (lang !== undefined && !LANGS.includes(lang)) fault(issues, path, `unknown lang "${lang}"; valid: ${LANGS.join(", ")}`, LANGS);
  return lang;
}

/** A value is a word of `vocabulary`, or `{ "kind": word, "why": line }`. */
function wordAt<W extends string>(value: unknown, vocabulary: readonly W[], what: string, path: string, issues: Issues): { readonly kind: W; readonly why: string | undefined } | undefined {
  const check = (word: unknown, at: string): W | undefined => {
    if (typeof word === "string" && (vocabulary as readonly string[]).includes(word)) return word as W;
    fault(
      issues,
      at,
      typeof word === "string" ? `unknown ${what} ${JSON.stringify(word)}; valid: ${vocabulary.join(", ")}` : `expected a ${what} (${vocabulary.join(", ")}), got ${describeValue(word)}`,
      vocabulary,
    );
    return undefined;
  };
  if (!isPlainObject(value)) {
    if (typeof value !== "string") {
      fault(issues, path, `expected a ${what} or { "kind": …, "why": … }, got ${describeValue(value)}`, vocabulary);
      return undefined;
    }
    const kind = check(value, path);
    return kind === undefined ? undefined : { kind, why: undefined };
  }
  unknownKeys(value, ["kind", "why"], path, issues);
  if (!Object.hasOwn(value, "kind")) {
    fault(issues, field(path, "kind"), `required; valid: ${vocabulary.join(", ")}`, vocabulary);
    return undefined;
  }
  const kind = check(value["kind"], field(path, "kind"));
  const why = optionalText(value["why"], field(path, "why"), issues);
  return kind === undefined ? undefined : { kind, why };
}

function mapAt(value: unknown, path: string, issues: Issues): readonly (readonly [string, unknown])[] {
  if (value === undefined) return [];
  if (!isPlainObject(value)) {
    fault(issues, path, `expected an object of rules { key: value }, got ${describeValue(value)}`);
    return [];
  }
  const entries = Object.entries(value);
  for (const [key] of entries) if (key === "") fault(issues, entry(path, key), "a rule's key must not be empty");
  return entries.filter(([key]) => key !== "");
}

/** Why a boundaries pattern is refused, or undefined: `*` alone is special (BD-4). Read by the contexts file too (PLAN §31.8). */
export function patternFault(key: string): string | undefined {
  return /[?[\]]/.test(key) ? `"${key}": only "*" is a wildcard in a boundaries pattern ("?", "[" and "]" are not)` : undefined;
}

/** A `types` key is a GLOB over the whole name where `*` alone is special: what `entry-points.sql` and the selectors agree on. */
function patternAt(key: string, path: string, issues: Issues): boolean {
  const why = patternFault(key);
  if (why !== undefined) {
    fault(issues, path, why);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Parse and check a boundaries file's JSON (or an M23 stack table's). Throws {@link BoundariesError} with every fault. */
export function parseBoundaries(json: unknown): Boundaries {
  const issues: Issues = [];
  if (!isPlainObject(json)) {
    throw new BoundariesError([{ path: "", message: `a boundaries file is a JSON object; got ${describeValue(json)}`, valid: [] }]);
  }
  const stackTable = !Object.hasOwn(json, "kind");
  let name: string | undefined;
  let lang: string | undefined;
  let inbound: unknown;
  let outbound: unknown;
  let inboundPath: string;
  if (stackTable) {
    unknownKeys(json, STACK_TABLE_KEYS, "", issues, ` (a file without "kind" is an M23 stack table; a boundaries file says "kind": "${BOUNDARIES_KIND}")`);
    name = optionalText(json["stack"], "stack", issues);
    lang = langAt(json["lang"], "lang", issues);
    inbound = Object.fromEntries(INBOUND_KEYS.filter((key) => (STACK_TABLE_KEYS as readonly string[]).includes(key) && Object.hasOwn(json, key)).map((key) => [key, json[key]]));
    inboundPath = "";
  } else {
    unknownKeys(json, ROOT_KEYS, "", issues);
    if (json["kind"] !== BOUNDARIES_KIND) {
      fault(issues, "kind", `expected "${BOUNDARIES_KIND}" (the only kind this build reads), got ${describeValue(json["kind"])}`, [BOUNDARIES_KIND]);
    }
    name = optionalText(json["name"], "name", issues);
    lang = langAt(json["lang"], "lang", issues);
    proposalAt(json[PROPOSAL_KEY], PROPOSAL_KEY, issues);
    inbound = json["inbound"];
    outbound = json["outbound"];
    inboundPath = "inbound";
  }

  const rules: BoundaryRule[] = [];
  const conventional = inboundAt(inbound, inboundPath, rules, issues);
  const pages = stackTable || !isPlainObject(inbound) ? undefined : pagesAt(inbound["pages"], field(inboundPath, "pages"), issues);
  outboundAt(outbound, "outbound", rules, issues);
  if (issues.length > 0) throw new BoundariesError(issues);
  return { kind: BOUNDARIES_KIND, name, lang, stackTable, rules, conventional, pages };
}

/** The text of a file: JSON first, then the rules. A syntax error is one fault at the document. */
export function parseBoundariesText(text: string): Boundaries {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new BoundariesError([{ path: "", message: `not JSON: ${(error as Error).message}`, valid: [] }]);
  }
  return parseBoundaries(json);
}

function proposalAt(value: unknown, path: string, issues: Issues): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    fault(issues, path, `expected the header a proposal writes, { "digest": … }, got ${describeValue(value)}`);
    return;
  }
  unknownKeys(value, ["digest"], path, issues);
  if (typeof value["digest"] !== "string" || !/^[0-9a-f]{64}$/u.test(value["digest"])) {
    fault(issues, field(path, "digest"), `expected a sha256 in lowercase hex, got ${describeValue(value["digest"])}`);
  }
}

function inboundAt(value: unknown, path: string, rules: BoundaryRule[], issues: Issues): readonly string[] {
  if (value === undefined) return [];
  if (!isPlainObject(value)) {
    fault(issues, path, `expected an object { ${INBOUND_KEYS.join(", ")} }, got ${describeValue(value)}`, INBOUND_KEYS);
    return [];
  }
  if (path !== "") unknownKeys(value, INBOUND_KEYS, path, issues);
  for (const map of INBOUND_MAPS) {
    const here = field(path, map);
    if (map === "registrations") {
      registrationsAt(value[map], here, rules, issues);
      continue;
    }
    for (const [key, raw] of mapAt(value[map], here, issues)) {
      const at = entry(here, key);
      if ((map === "types" || map === "declarations") && !patternAt(key, at, issues)) continue;
      const word = wordAt(raw, STIMULUS_KINDS, "kind of stimulus", at, issues);
      if (word !== undefined) rules.push({ name: ruleName("inbound", map, key), half: "inbound", map, key, kind: word.kind, why: word.why });
    }
  }
  return conventionalAt(value["conventional"], field(path, "conventional"), issues);
}

/** `{ target: { member glob: stimulus } }`: one rule per member, in file order — the first member glob that matches a call files it. */
function registrationsAt(value: unknown, path: string, rules: BoundaryRule[], issues: Issues): void {
  for (const [target, members] of mapAt(value, path, issues)) {
    const at = entry(path, target);
    if (!patternAt(target, at, issues)) continue;
    if (!isPlainObject(members)) {
      fault(issues, at, `expected an object { member glob: kind of stimulus }, got ${describeValue(members)}`);
      continue;
    }
    for (const [member, raw] of Object.entries(members)) {
      const memberAt = entry(at, member);
      if (member === "") {
        fault(issues, memberAt, "a member glob must not be empty");
        continue;
      }
      if (!patternAt(member, memberAt, issues)) continue;
      const word = wordAt(raw, STIMULUS_KINDS, "kind of stimulus", memberAt, issues);
      if (word !== undefined) {
        rules.push({ name: ruleName("inbound", "registrations", target, member), half: "inbound", map: "registrations", key: target, member, kind: word.kind, why: word.why });
      }
    }
  }
}

function conventionalAt(value: unknown, path: string, issues: Issues): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    fault(issues, path, `expected an array of names, got ${describeValue(value)}`);
    return [];
  }
  const names: string[] = [];
  value.forEach((name, i) => {
    if (typeof name === "string" && name !== "") names.push(name);
    else fault(issues, `${path}[${i}]`, `expected a non-empty name, got ${describeValue(name)}`);
  });
  return names;
}

/** A list of non-empty names or globs; `pattern` holds each to BD-4. */
function namesAt(value: unknown, path: string, what: string, pattern: boolean, issues: Issues): readonly string[] {
  if (!Array.isArray(value)) {
    fault(issues, path, `expected an array of ${what}, got ${describeValue(value)}`);
    return [];
  }
  const names: string[] = [];
  value.forEach((name, i) => {
    const at = `${path}[${i}]`;
    if (typeof name !== "string" || name === "") fault(issues, at, `expected a non-empty name, got ${describeValue(name)}`);
    else if (!pattern || patternAt(name, at, issues)) names.push(name);
  });
  return names;
}

/** `{ calls: { target: [member glob] }, annotations: { name: { unless: [name] } } }` (BD-14). */
function pagesAt(value: unknown, path: string, issues: Issues): PageRules | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    fault(issues, path, `expected an object { ${PAGE_KEYS.join(", ")} }, got ${describeValue(value)}`, PAGE_KEYS);
    return undefined;
  }
  unknownKeys(value, PAGE_KEYS, path, issues);
  const calls: PageCallRule[] = [];
  const callsPath = field(path, "calls");
  for (const [target, members] of mapAt(value["calls"], callsPath, issues)) {
    const at = entry(callsPath, target);
    if (!patternAt(target, at, issues)) continue;
    const globs = namesAt(members, at, "member globs", true, issues);
    if (Array.isArray(members) && members.length === 0) fault(issues, at, "names no member: a call rule lists the members that answer with a page");
    if (globs.length > 0) calls.push({ target, members: globs });
  }
  const annotations: PageAnnotationRule[] = [];
  const annotationsPath = field(path, "annotations");
  for (const [name, raw] of mapAt(value["annotations"], annotationsPath, issues)) {
    const at = entry(annotationsPath, name);
    if (!isPlainObject(raw)) {
      fault(issues, at, `expected an object { "unless": [annotation names] } (or {}), got ${describeValue(raw)}`);
      continue;
    }
    unknownKeys(raw, ["unless", "why"], at, issues);
    optionalText(raw["why"], field(at, "why"), issues);
    const unless = raw["unless"] === undefined ? [] : namesAt(raw["unless"], field(at, "unless"), "annotation names", false, issues);
    annotations.push({ name, unless });
  }
  return { calls, annotations };
}

function outboundAt(value: unknown, path: string, rules: BoundaryRule[], issues: Issues): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    fault(issues, path, `expected an object { ${OUTBOUND_MAPS.join(", ")} }, got ${describeValue(value)}`, OUTBOUND_MAPS);
    return;
  }
  unknownKeys(value, OUTBOUND_MAPS, path, issues);
  const stubKeys = new Set<string>();
  for (const map of ["modules", "types"] as const) {
    const here = field(path, map);
    for (const [key, raw] of mapAt(value[map], here, issues)) {
      const at = entry(here, key);
      stubKeys.add(key);
      if (!patternAt(key, at, issues)) continue;
      const word = wordAt(raw, SYSTEM_KINDS, "system kind", at, issues);
      if (word !== undefined) rules.push({ name: ruleName("outbound", map, key), half: "outbound", map, key, kind: word.kind, why: word.why });
    }
  }
  const here = field(path, "effects");
  for (const [stub, members] of mapAt(value["effects"], here, issues)) {
    const at = entry(here, stub);
    if (!stubKeys.has(stub)) {
      const valid = [...stubKeys];
      fault(issues, at, `"${stub}" is not a key of outbound.modules or outbound.types: an effect belongs to a stub a rule names${valid.length === 0 ? "" : `; valid: ${valid.join(", ")}`}`, valid);
      continue;
    }
    if (!isPlainObject(members)) {
      fault(issues, at, `expected an object { member glob: effect }, got ${describeValue(members)}`);
      continue;
    }
    for (const [member, raw] of Object.entries(members)) {
      const memberAt = entry(at, member);
      if (member === "") {
        fault(issues, memberAt, "a member glob must not be empty");
        continue;
      }
      if (!patternAt(member, memberAt, issues)) continue;
      const word = wordAt(raw, EFFECTS, "effect", memberAt, issues);
      if (word !== undefined) {
        rules.push({ name: ruleName("outbound", "effects", stub, member), half: "outbound", map: "effects", key: stub, member, kind: word.kind, why: word.why });
      }
    }
  }
  // A concept label is exact, as the store spells it: no pattern, and no effect (a concept row has no edge).
  const concepts = field(path, "concepts");
  for (const [label, raw] of mapAt(value["concepts"], concepts, issues)) {
    const word = wordAt(raw, SYSTEM_KINDS, "system kind", entry(concepts, label), issues);
    if (word !== undefined) rules.push({ name: ruleName("outbound", "concepts", label), half: "outbound", map: "concepts", key: label, kind: word.kind, why: word.why });
  }
}
