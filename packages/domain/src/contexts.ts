import { patternFault } from "@codegraph/analyzer";
import { CLASSIFICATIONS, MAP_PATTERNS, type Classification, type MapPattern } from "./model.js";
import { isBareName } from "./names.js";

/**
 * THE CONTEXTS FILE, `codegraph.contexts/1` (PLAN.md §31.8): which modules
 * form each bounded context, the pattern each pair of contexts follows, and
 * the subdomains. A person's statements, so rules as data, read as a
 * boundaries file is read (BD-2): by hand, closed vocabularies, and EVERY
 * fault collected with its path before one is thrown. A module pattern is a
 * boundaries pattern (BD-4), checked by the analyzer's own `patternFault`.
 *
 * Pure: the CLI reads the file, this reads its JSON. Which module each
 * pattern names is the lowering's (it holds the graph): `lower.ts`.
 */

export const CONTEXTS_KIND = "codegraph.contexts/1";
/** The header `domain contexts` writes: the digest of the rest, so an edit by a person is told from its own text. */
export const CONTEXTS_PROPOSAL_KEY = "proposal";

export interface ContextsIssue {
  readonly path: string;
  readonly message: string;
  /** The valid words, where the fault is a word outside a closed vocabulary. */
  readonly valid: readonly string[];
  /** A module two contexts name, as the lowering finds it: the module and the two patterns, for a reader that resolves it. */
  readonly conflict?: { readonly module: string; readonly patterns: readonly { readonly context: string; readonly pattern: string }[] };
}

export class ContextsError extends Error {
  readonly issues: readonly ContextsIssue[];

  constructor(issues: readonly ContextsIssue[]) {
    super(issues.map((issue) => `${issue.path === "" ? "(contexts)" : issue.path}: ${issue.message}`).join("\n"));
    this.name = "ContextsError";
    this.issues = issues;
  }
}

export interface ContextEntry {
  readonly name: string;
  readonly shortname: string | undefined;
  /** Boundaries patterns over module names; at least one. */
  readonly modules: readonly string[];
}

export interface MapEntry {
  /** The two contexts: which one is downstream is the import graph's to say, not this order's. */
  readonly from: string;
  readonly to: string;
  readonly pattern: MapPattern;
}

export interface SubdomainEntry {
  readonly name: string;
  readonly classification: Classification;
  readonly contexts: readonly string[];
}

export interface ContextsFile {
  readonly organization: string | undefined;
  readonly contexts: readonly ContextEntry[];
  readonly map: readonly MapEntry[];
  readonly subdomains: readonly SubdomainEntry[];
  readonly proposal: { readonly digest: string } | undefined;
}

type Issues = ContextsIssue[];

const ROOT_KEYS = ["kind", "organization", "contexts", "map", "subdomains", CONTEXTS_PROPOSAL_KEY] as const;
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

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, issues: Issues): void {
  for (const name of Object.keys(value)) {
    if (!allowed.includes(name)) fault(issues, field(path, name), `unknown key "${name}"; valid: ${allowed.join(", ")}`, allowed);
  }
}

function text(value: unknown, path: string, issues: Issues): string | undefined {
  if (typeof value === "string" && value !== "") return value;
  fault(issues, path, `expected a non-empty string, got ${describeValue(value)}`);
  return undefined;
}

function word<W extends string>(value: unknown, vocabulary: readonly W[], what: string, path: string, issues: Issues): W | undefined {
  if (typeof value === "string" && (vocabulary as readonly string[]).includes(value)) return value as W;
  fault(
    issues,
    path,
    typeof value === "string" ? `unknown ${what} ${JSON.stringify(value)}; valid: ${vocabulary.join(", ")}` : `expected a ${what} (${vocabulary.join(", ")}), got ${describeValue(value)}`,
    vocabulary,
  );
  return undefined;
}

/** A name among the file's contexts: a map's two ends, a subdomain's contexts. */
function contextName(value: unknown, names: readonly string[], path: string, issues: Issues): string | undefined {
  if (typeof value === "string" && names.includes(value)) return value;
  fault(
    issues,
    path,
    typeof value === "string" ? `unknown context ${JSON.stringify(value)}; valid: ${names.join(", ")}` : `expected the name of a context (${names.join(", ")}), got ${describeValue(value)}`,
    names,
  );
  return undefined;
}

function contextsAt(value: unknown, path: string, issues: Issues): ContextEntry[] {
  if (!isPlainObject(value) || Object.keys(value).length === 0) {
    fault(issues, path, `expected an object of contexts { Name: { "shortname"?: …, "modules": [patterns] } } with one at least, got ${value === undefined ? "nothing" : describeValue(value)}`);
    return [];
  }
  const contexts: ContextEntry[] = [];
  const owner = new Map<string, string>();
  for (const [name, body] of Object.entries(value)) {
    const at = entry(path, name);
    if (name === "") {
      fault(issues, at, "a context's name must not be empty");
      continue;
    }
    if (!isPlainObject(body)) {
      fault(issues, at, `expected { "shortname"?: …, "modules": [patterns] }, got ${describeValue(body)}`);
      continue;
    }
    unknownKeys(body, ["shortname", "modules"], at, issues);
    let shortname: string | undefined;
    if (body["shortname"] !== undefined) {
      const short = text(body["shortname"], field(at, "shortname"), issues);
      if (short !== undefined && !isBareName(short, "identifier")) {
        fault(issues, field(at, "shortname"), `${JSON.stringify(short)}: a shortname is an identifier of domain.ebnf (letters and digits, a letter first, no keyword)`);
      } else shortname = short;
    }
    const raw = body["modules"];
    const modules: string[] = [];
    if (!Array.isArray(raw) || raw.length === 0) {
      fault(issues, field(at, "modules"), `expected an array of module patterns with one at least, got ${raw === undefined ? "nothing" : describeValue(raw)}`);
    } else {
      raw.forEach((item: unknown, index) => {
        const here = `${field(at, "modules")}[${index}]`;
        const pattern = text(item, here, issues);
        if (pattern === undefined) return;
        const why = patternFault(pattern);
        if (why !== undefined) return fault(issues, here, why);
        if (modules.includes(pattern)) return fault(issues, here, `"${pattern}" is written twice in this context`);
        const other = owner.get(pattern);
        if (other !== undefined) return fault(issues, here, `"${pattern}" is already a pattern of the context ${other}: a module belongs to one context`);
        owner.set(pattern, name);
        modules.push(pattern);
      });
    }
    contexts.push({ name, shortname, modules });
  }
  return contexts;
}

function mapAt(value: unknown, names: readonly string[], path: string, issues: Issues): MapEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    fault(issues, path, `expected an array of { "from", "to", "pattern" }, got ${describeValue(value)}`);
    return [];
  }
  const map: MapEntry[] = [];
  const pairs = new Map<string, number>();
  value.forEach((item: unknown, index) => {
    const at = `${path}[${index}]`;
    if (!isPlainObject(item)) return fault(issues, at, `expected { "from", "to", "pattern" }, got ${describeValue(item)}`);
    unknownKeys(item, ["from", "to", "pattern"], at, issues);
    const from = contextName(item["from"], names, field(at, "from"), issues);
    let to = contextName(item["to"], names, field(at, "to"), issues);
    if (from !== undefined && to !== undefined && from === to) {
      fault(issues, field(at, "to"), `a context has no map entry with itself (${from})`);
      to = undefined;
    }
    const pattern = word(item["pattern"], MAP_PATTERNS, "context-map pattern", field(at, "pattern"), issues);
    if (from === undefined || to === undefined) return;
    // One entry per pair: the position is the import graph's, so `from` and `to` in either order are the same pair.
    const pair = [from, to].sort().join("\u0000");
    const first = pairs.get(pair);
    if (first !== undefined) return fault(issues, at, `${from} and ${to} already have an entry, ${path}[${first}]: one pattern per pair of contexts`);
    pairs.set(pair, index);
    if (pattern !== undefined) map.push({ from, to, pattern });
  });
  return map;
}

function subdomainsAt(value: unknown, names: readonly string[], organization: boolean, path: string, issues: Issues): SubdomainEntry[] {
  if (value === undefined) return [];
  if (!isPlainObject(value)) {
    fault(issues, path, `expected an object of subdomains { Name: { "classification", "contexts" } }, got ${describeValue(value)}`);
    return [];
  }
  if (!organization && Object.keys(value).length > 0) fault(issues, path, 'a subdomain is declared by an organization (domain.ebnf, organizationDef): add "organization"');
  const subdomains: SubdomainEntry[] = [];
  for (const [name, body] of Object.entries(value)) {
    const at = entry(path, name);
    if (name === "") {
      fault(issues, at, "a subdomain's name must not be empty");
      continue;
    }
    if (!isPlainObject(body)) {
      fault(issues, at, `expected { "classification", "contexts" }, got ${describeValue(body)}`);
      continue;
    }
    unknownKeys(body, ["classification", "contexts"], at, issues);
    const classification = word(body["classification"], CLASSIFICATIONS, "classification", field(at, "classification"), issues);
    const raw = body["contexts"] ?? [];
    const contexts: string[] = [];
    if (!Array.isArray(raw)) fault(issues, field(at, "contexts"), `expected an array of context names, got ${describeValue(raw)}`);
    else {
      raw.forEach((item: unknown, index) => {
        const here = `${field(at, "contexts")}[${index}]`;
        const name = contextName(item, names, here, issues);
        if (name === undefined) return;
        if (contexts.includes(name)) return fault(issues, here, `${name} is listed twice`);
        contexts.push(name);
      });
    }
    if (classification !== undefined) subdomains.push({ name, classification, contexts });
  }
  return subdomains;
}

function proposalAt(value: unknown, path: string, issues: Issues): { digest: string } | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    fault(issues, path, `expected the header a proposal writes, { "digest": … }, got ${describeValue(value)}`);
    return undefined;
  }
  unknownKeys(value, ["digest"], path, issues);
  const digest = value["digest"];
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/u.test(digest)) {
    fault(issues, field(path, "digest"), `expected a sha256 in lowercase hex, got ${describeValue(digest)}`);
    return undefined;
  }
  return { digest };
}

/** Parse and check a contexts file's JSON. Throws {@link ContextsError} with every fault. */
export function parseContexts(json: unknown): ContextsFile {
  const issues: Issues = [];
  if (!isPlainObject(json)) {
    throw new ContextsError([{ path: "", message: `expected an object { "kind": "${CONTEXTS_KIND}", "contexts": … }, got ${describeValue(json)}`, valid: [] }]);
  }
  if (json["kind"] !== CONTEXTS_KIND) fault(issues, "kind", `expected "${CONTEXTS_KIND}", got ${json["kind"] === undefined ? "nothing" : describeValue(json["kind"])}`, [CONTEXTS_KIND]);
  unknownKeys(json, ROOT_KEYS, "", issues);
  const organization = json["organization"] === undefined ? undefined : text(json["organization"], "organization", issues);
  const contexts = contextsAt(json["contexts"], "contexts", issues);
  const names = contexts.map((context) => context.name);
  const map = mapAt(json["map"], names, "map", issues);
  const subdomains = subdomainsAt(json["subdomains"], names, organization !== undefined, "subdomains", issues);
  const proposal = proposalAt(json[CONTEXTS_PROPOSAL_KEY], CONTEXTS_PROPOSAL_KEY, issues);
  if (issues.length > 0) throw new ContextsError(issues);
  return { organization, contexts, map, subdomains, proposal };
}

/** {@link parseContexts} of a file's text; a text that is no JSON is one fault at the root. */
export function parseContextsText(source: string): ContextsFile {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch (error) {
    throw new ContextsError([{ path: "", message: `not JSON: ${(error as Error).message}`, valid: [] }]);
  }
  return parseContexts(json);
}
