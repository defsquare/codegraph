import type { EntityId } from "@codegraph/core";

/**
 * THE READINGS (PLAN.md §31.3, §31.7): what the lowering reads of explain's
 * prompt-3 records, declared HERE rather than imported, so this package never
 * depends on `@codegraph/insights` (a later step pins these types to explain's
 * block schema, as BD-11 pins boundary `concepts`).
 *
 * One reading per unit, keyed by its entity id. An id is an opaque handle: it
 * is compared whole, never parsed. Every field of §31.3 is declared, with its
 * nullability, for the three levels, including those only the behaviour step
 * (M31f) reads. An `entity` value is an id the unit's prompt wrote; a `field`
 * is the NAME of a field of the type as its prompt showed it; a `line` is a
 * line of the member's own shown source.
 */

/** DOMAIN-METAMODEL.md, as explain's vocabulary restates it (`packages/insights/src/ddd.ts`). */
export const DOMAIN_CONCEPTS = [
  "boundedContext",
  "module",
  "interface",
  "operation",
  "command",
  "query",
  "reaction",
  "entity",
  "readOnlyEntity",
  "aggregate",
  "stateMachine",
  "repository",
  "event",
  "valueType",
  "enum",
  "domainService",
  "applicationService",
  "infrastructureService",
  "invariant",
  "precondition",
  "postcondition",
  "agreement",
  "reconciliation",
  "notDomain",
  "unknown",
] as const;
export type DomainConcept = (typeof DOMAIN_CONCEPTS)[number];

export const EVENT_KINDS = ["internal", "external", "error", "temporal"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const INTERFACE_ROLES = ["API", "SPI"] as const;
export type InterfaceRole = (typeof INTERFACE_ROLES)[number];

export const SYNC_PATTERNS = ["synchronous-query", "asynchronous-projection"] as const;
export type SyncPattern = (typeof SYNC_PATTERNS)[number];

export const ENFORCEMENTS = ["rejection", "compensation", "alert"] as const;
export type Enforcement = (typeof ENFORCEMENTS)[number];

/** What the operations written directly in a module, outside any type, form together (§31.3). */
export const SERVICE_KINDS = ["domainService", "applicationService", "infrastructureService", "repository", "notDomain"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

export const WORD_CONCERNS = ["domain", "technical", "ambiguous"] as const;
export type WordConcern = (typeof WORD_CONCERNS)[number];

export const RULE_KINDS = ["guard", "branch", "loop"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** §31.3: a rule's `field` role split into the receiver's and an argument's. */
export const RULE_INPUT_ROLES = ["parameter", "receiverField", "argumentField", "local", "result", "constant"] as const;
export type RuleInputRole = (typeof RULE_INPUT_ROLES)[number];

export const RULE_EFFECT_KINDS = ["write", "raise", "return", "call", "emit"] as const;
export type RuleEffectKind = (typeof RULE_EFFECT_KINDS)[number];

export const ORIGINS = ["llm", "template"] as const;
export type Origin = (typeof ORIGINS)[number];

export interface WordReading {
  readonly word: string;
  readonly in: readonly string[];
  readonly concern: WordConcern;
  readonly sense: string;
  readonly meaning: string;
  readonly confidence: number;
}

export interface GlossaryReading {
  readonly word: string;
  readonly concern: WordConcern;
  readonly sense: string;
  readonly meaning: string;
  readonly polysemous: boolean;
  readonly senses: readonly { readonly in: string; readonly sense: string }[];
}

export interface RuleEffectReading {
  readonly kind: RuleEffectKind;
  readonly target: string;
  readonly value: string | null;
  /** Restated by explain from the facts: true, false, or null when no fact could say. */
  readonly matched: boolean | null;
}

export interface RuleReading {
  readonly name: string;
  readonly kind: RuleKind;
  readonly when: string;
  readonly inputs: readonly { readonly name: string; readonly role: RuleInputRole }[];
  readonly effects: readonly RuleEffectReading[];
  readonly otherwise: readonly RuleEffectReading[];
  readonly token: string;
  readonly at: { readonly file: string; readonly line: number };
}

/** Fields every reading carries: how sure the model was, and whether a model answered at all (IN-7). */
interface ReadingBase {
  readonly name: string;
  readonly description: string;
  readonly confidence: number;
  /** `template`: a templated member (IN-7), answered with no call. Absent: `llm`. */
  readonly origin?: Origin | undefined;
  readonly words?: readonly WordReading[] | undefined;
}

export interface OperationReading extends ReadingBase {
  readonly level: "operation";
  readonly safe: boolean;
  readonly idempotent: boolean | null;
  readonly handles: { readonly command: EntityId | null; readonly name: string } | null;
  readonly emits: readonly {
    readonly event: EntityId | null;
    readonly name: string;
    readonly kind: EventKind;
    readonly at: number | null;
  }[];
  readonly preconditions: readonly {
    readonly name: string;
    readonly predicate: string;
    readonly violationReason: string;
    readonly at: number | null;
  }[];
  readonly usesSpi: readonly { readonly port: EntityId | null; readonly name: string; readonly capability: string }[];
  /** Absent: not asked (`--no-rules`); empty: none found. */
  readonly rules?: readonly RuleReading[] | undefined;
}

export interface InvariantReading {
  readonly name: string;
  readonly predicate: string;
  readonly enforcement: Enforcement;
  /** Field names its predicate reads. */
  readonly over: readonly string[];
  /** The operations that enforce it. */
  readonly enforcedBy: readonly EntityId[];
}

export interface StateMachineReading {
  /** The field that holds the state (a machine whose field fails its check is dropped whole, M31a). */
  readonly field: string;
  readonly states: readonly string[];
  readonly transitions: readonly { readonly from: string; readonly to: string; readonly operation: EntityId }[];
}

export interface TypeReading extends ReadingBase {
  readonly level: "type";
  readonly concept: DomainConcept;
  readonly eventKind: EventKind | null;
  readonly interfaceRole: InterfaceRole | null;
  readonly syncPattern: SyncPattern | null;
  /** The identity field's name. */
  readonly identity: string | null;
  /** An aggregate's: the entities in its boundary. */
  readonly contains: readonly EntityId[];
  /** A repository's. */
  readonly repositoryFor: EntityId | null;
  /** An event's. */
  readonly about: EntityId | null;
  /** A read-only entity's: the system that owns it. */
  readonly sourcedFrom: string | null;
  readonly invariants: readonly InvariantReading[];
  readonly stateMachine: StateMachineReading | null;
}

export interface ModuleReading extends ReadingBase {
  readonly level: "module" | "directory";
  readonly serviceKind: ServiceKind | null;
  readonly boundedContextHint: { readonly name: string; readonly rationale: string } | null;
  readonly sharedKernelHint: string | null;
  readonly ubiquitousLanguage: readonly { readonly term: string; readonly definition: string }[];
  readonly glossary?: readonly GlossaryReading[] | undefined;
}

export type Reading = OperationReading | TypeReading | ModuleReading;

/** The readings the lowering is handed: one per unit id. */
export type Readings = ReadonlyMap<EntityId, Reading>;

/** The JSON document a file of readings holds (`fixtures/java/readings.json`). */
export const READINGS_KIND = "codegraph.readings/1";

/** A readings document that does not conform, with every fault found (each with its JSON path). */
export class ReadingsError extends Error {
  constructor(readonly faults: readonly string[]) {
    super(`not a ${READINGS_KIND} document:\n${faults.map((fault) => `  ${fault}`).join("\n")}`);
    this.name = "ReadingsError";
  }
}

// ---------------------------------------------------------------------------
// The validator: hand-written, since this package may depend on core, the
// analyzer and dataop alone. It collects every fault before refusing.
// ---------------------------------------------------------------------------

type Check = (value: unknown, path: string, faults: string[]) => void;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const str: Check = (value, path, faults) => {
  if (typeof value !== "string") faults.push(`${path}: expected a string`);
};
const num: Check = (value, path, faults) => {
  if (typeof value !== "number" || !Number.isFinite(value)) faults.push(`${path}: expected a number`);
};
const bool: Check = (value, path, faults) => {
  if (typeof value !== "boolean") faults.push(`${path}: expected a boolean`);
};
const oneOf =
  (values: readonly string[]): Check =>
  (value, path, faults) => {
    if (typeof value !== "string" || !values.includes(value)) faults.push(`${path}: expected one of ${values.join(", ")}`);
  };
const nullable =
  (check: Check): Check =>
  (value, path, faults) => {
    if (value !== null) check(value, path, faults);
  };
const optional =
  (check: Check): Check =>
  (value, path, faults) => {
    if (value !== undefined) check(value, path, faults);
  };
const list =
  (check: Check): Check =>
  (value, path, faults) => {
    if (!Array.isArray(value)) {
      faults.push(`${path}: expected an array`);
      return;
    }
    value.forEach((item, index) => check(item, `${path}[${index}]`, faults));
  };
const object =
  (shape: Readonly<Record<string, Check>>): Check =>
  (value, path, faults) => {
    if (!isObject(value)) {
      faults.push(`${path}: expected an object`);
      return;
    }
    for (const [key, check] of Object.entries(shape)) check(value[key], `${path}.${key}`, faults);
    for (const key of Object.keys(value)) if (!Object.hasOwn(shape, key)) faults.push(`${path}.${key}: not a field of this reading`);
  };

const word = object({ word: str, in: list(str), concern: oneOf(WORD_CONCERNS), sense: str, meaning: str, confidence: num });
const effect = object({ kind: oneOf(RULE_EFFECT_KINDS), target: str, value: nullable(str), matched: nullable(bool) });
const rule = object({
  name: str,
  kind: oneOf(RULE_KINDS),
  when: str,
  inputs: list(object({ name: str, role: oneOf(RULE_INPUT_ROLES) })),
  effects: list(effect),
  otherwise: list(effect),
  token: str,
  at: object({ file: str, line: num }),
});
const base = {
  name: str,
  description: str,
  confidence: num,
  origin: optional(oneOf(ORIGINS)),
  words: optional(list(word)),
};
const SHAPES: Readonly<Record<Reading["level"], Check>> = {
  operation: object({
    level: str,
    ...base,
    safe: bool,
    idempotent: nullable(bool),
    handles: nullable(object({ command: nullable(str), name: str })),
    emits: list(object({ event: nullable(str), name: str, kind: oneOf(EVENT_KINDS), at: nullable(num) })),
    preconditions: list(object({ name: str, predicate: str, violationReason: str, at: nullable(num) })),
    usesSpi: list(object({ port: nullable(str), name: str, capability: str })),
    rules: optional(list(rule)),
  }),
  type: object({
    level: str,
    ...base,
    concept: oneOf(DOMAIN_CONCEPTS),
    eventKind: nullable(oneOf(EVENT_KINDS)),
    interfaceRole: nullable(oneOf(INTERFACE_ROLES)),
    syncPattern: nullable(oneOf(SYNC_PATTERNS)),
    identity: nullable(str),
    contains: list(str),
    repositoryFor: nullable(str),
    about: nullable(str),
    sourcedFrom: nullable(str),
    invariants: list(
      object({ name: str, predicate: str, enforcement: oneOf(ENFORCEMENTS), over: list(str), enforcedBy: list(str) }),
    ),
    stateMachine: nullable(
      object({ field: str, states: list(str), transitions: list(object({ from: str, to: str, operation: str })) }),
    ),
  }),
  module: moduleShape(),
  directory: moduleShape(),
};
function moduleShape(): Check {
  return object({
    level: str,
    ...base,
    serviceKind: nullable(oneOf(SERVICE_KINDS)),
    boundedContextHint: nullable(object({ name: str, rationale: str })),
    sharedKernelHint: nullable(str),
    ubiquitousLanguage: list(object({ term: str, definition: str })),
    glossary: optional(
      list(
        object({
          word: str,
          concern: oneOf(WORD_CONCERNS),
          sense: str,
          meaning: str,
          polysemous: bool,
          senses: list(object({ in: str, sense: str })),
        }),
      ),
    ),
  });
}

/**
 * A `codegraph.readings/1` document → {@link Readings}: `{ kind, readings: { <id>: <reading> } }`.
 * Every fault is collected, each with its path, before the document is refused.
 */
export function parseReadings(document: unknown): Readings {
  const faults: string[] = [];
  if (!isObject(document)) throw new ReadingsError(["$: expected an object"]);
  if (document["kind"] !== READINGS_KIND) faults.push(`$.kind: expected "${READINGS_KIND}"`);
  for (const key of Object.keys(document)) if (key !== "kind" && key !== "readings") faults.push(`$.${key}: not a field of the document`);
  const entries = document["readings"];
  const out = new Map<EntityId, Reading>();
  if (!isObject(entries)) faults.push("$.readings: expected an object keyed by entity id");
  else {
    for (const [id, reading] of Object.entries(entries)) {
      const path = `$.readings[${JSON.stringify(id)}]`;
      const level = isObject(reading) ? reading["level"] : undefined;
      if (typeof level !== "string" || !Object.hasOwn(SHAPES, level)) {
        faults.push(`${path}.level: expected one of ${Object.keys(SHAPES).join(", ")}`);
        continue;
      }
      const before = faults.length;
      (SHAPES[level as Reading["level"]] as Check)(reading, path, faults);
      if (faults.length === before) out.set(id, reading as Reading);
    }
  }
  if (faults.length > 0) throw new ReadingsError(faults);
  return out;
}

/** The inverse of {@link parseReadings}, keys in code-unit order: what a test writes and reads back. */
export function readingsDocument(readings: Readings): { kind: string; readings: Record<string, Reading> } {
  const sorted = [...readings.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { kind: READINGS_KIND, readings: Object.fromEntries(sorted.map((id) => [id, readings.get(id) as Reading])) };
}
