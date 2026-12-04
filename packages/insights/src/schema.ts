import { z } from "zod";
import type { AnswerBlock } from "./spec.js";
import {
  DOMAIN_CONCEPTS,
  ENFORCEMENTS,
  EVENT_KINDS,
  FIELD_KINDS,
  INTERFACE_ROLES,
  OPERATION_OWNERS,
  PROMPT2_RULE_INPUT_ROLES,
  RULE_EFFECT_KINDS,
  RULE_INPUT_ROLES,
  RULE_KINDS,
  SERVICE_KINDS,
  SYNC_PATTERNS,
} from "./ddd.js";

/**
 * THE SIDE-CAR CONTRACT. One Zod definition per block yields the TypeScript
 * type, the runtime validator for what the model returns, and the JSON Schema
 * sent to the provider as the strict response format — the same rule core
 * applies to the interchange (CLAUDE.md, Stack).
 *
 * Every block follows the Specy metamodel's convention: a `name` (the
 * ubiquitous-language name the model proposes), a `description` (the prose
 * explanation) and — on the record, not the block — a `metadata` map. The
 * `satisfies` list is omitted: no requirements are input here.
 *
 * STRICT-COMPATIBLE BY CONSTRUCTION. Providers' strict structured output
 * requires every property to be required and no additional properties, so
 * "optional" is expressed as `.nullable()`, never `.optional()`; and no
 * numeric or string constraints are emitted — `confidence` is clamped on
 * receipt rather than constrained in the schema.
 *
 * ONE EXCEPTION, BY VERSION: `words` and the module's `glossary` arrived with
 * prompt 2, so a RECORD may lack them (explained under prompt 1, decoded and
 * re-encoded to its own bytes) while an ANSWER may not (`ANSWER_BLOCKS`).
 * An operation's `rules` (PLAN.md §30) likewise: a record may lack them — it
 * was explained before, templated, or asked with `--no-rules` — and the
 * default answer may not (`RULES_ANSWER_BLOCKS`). ABSENT IS NOT ASKED; an empty
 * list is asked, and none found.
 *
 * TWO SHAPES, TOLD APART BY THE RECORD (PLAN.md §31.3). Prompt 3 reshaped
 * every block: what the code model holds left it, a reference became an id
 * the prompt wrote. A record of prompt 3 says so with `prompt: "3"` after
 * `origin`; a record of before has no such key and keeps its prompt-2 shape
 * (`Prompt2OperationBlock`, …), decoded and re-encoded to its bytes. The store
 * keeps it until its unit is asked again: it is not a cache.
 */

/** Explain's side-car kind since prompt 3: a file that may hold a prompt-3 record. An older build refuses it by its kind. */
export const INSIGHTS_KIND = "codegraph.insights/2";
/** The kind of every explain side-car written before prompt 3: prompt-1 and prompt-2 records only, read as it was. */
export const INSIGHTS_KIND_1 = "codegraph.insights/1";
/** Every kind an explain side-car or store header may carry. */
export const INSIGHTS_KINDS = [INSIGHTS_KIND_1, INSIGHTS_KIND] as const;
export type InsightsKind = (typeof INSIGHTS_KINDS)[number];
/** Whether a header's kind is explain's, of either version. */
export const isInsightsKind = (kind: unknown): kind is InsightsKind => (INSIGHTS_KINDS as readonly unknown[]).includes(kind);
/** A walk's side-car (PLAN.md §22.4) — not `codegraph.walk/1`, which is a definition FILE's kind: two formats, two kinds. */
export const WALK_RECORDS_KIND = "codegraph.walkRecords/1";
/** The built-in walk's name: its store is `<model>.insights.db`, its kind `INSIGHTS_KIND`. */
export const EXPLAIN_WALK_NAME = "explain";
export const INSIGHTS_GENERATOR = "@codegraph/insights";
/** The vocabulary a side-car speaks (see ddd.ts). */
export const INSIGHTS_METAMODEL = "specy.domain/3";
/**
 * Explain's prompt version. Bump whenever explain's prompt or a block shape changes: every fingerprint of explain
 * includes it, and a record asked under "3" or later carries it (`prompt`). Explain's spec says it (`WalkSpec.prompt`).
 */
export const PROMPT_VERSION = "3";
/**
 * The engine's prompt version: what a walk's fingerprint hashes when its spec says none, and a walk's header carries.
 * Explain's moved to 3 with its blocks (PLAN.md §31.4); no walk's prompt moved, so no walk's store is asked again.
 */
export const WALK_PROMPT_VERSION = "2";

/** What every walk walks: the default of every selection, definition and flag. */
export const BASE_LEVELS = ["operation", "type", "module"] as const;
export type BaseLevel = (typeof BASE_LEVELS)[number];
/**
 * Every level a unit may have. A store encodes a level as its index here, so `directory` (M27d) is appended and every
 * stored row keeps its meaning. A walk walks it only when it names it (`collectUnits`'s `directories`).
 */
export const LEVELS = [...BASE_LEVELS, "directory"] as const;
export type Level = (typeof LEVELS)[number];

/**
 * A per-level record that keeps its bytes when serialized: the three base levels always, `directory` exactly when the
 * walk walks it (a store's stats: when it holds a directory record).
 */
export type ByLevel<T> = Readonly<Record<BaseLevel, T>> & { readonly directory?: T };

const name = z.string();
const description = z.string();
const confidence = z.number();

/** What a word of the code is about, as the model judged it in one unit (PLAN.md §20.3). */
export const WORD_CONCERNS = ["domain", "technical", "ambiguous"] as const;
export type WordConcern = (typeof WORD_CONCERNS)[number];

/** One word a unit's names spell, as THIS unit uses it: one entry per word, the words given, never chosen. */
export const WordEntry = z.object({
  /** As the splitter spelled it, lowercase. */
  word: z.string(),
  /** The identifiers of this unit it appears in. */
  in: z.array(z.string()),
  concern: z.enum(WORD_CONCERNS),
  /** A short label: what the word signifies here. */
  sense: z.string(),
  /** One sentence in this unit's context; an `ambiguous` word gives both senses. */
  meaning: z.string(),
  confidence,
});
export type WordEntry = z.infer<typeof WordEntry>;

/** A module's reconciliation of what its types said a word means. */
export const GlossaryEntry = z.object({
  word: z.string(),
  concern: z.enum(WORD_CONCERNS),
  sense: z.string(),
  meaning: z.string(),
  /** Its types disagree on the word. */
  polysemous: z.boolean(),
  /** The disagreeing types and their senses, when they do. */
  senses: z.array(z.object({ in: z.string(), sense: z.string() })),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntry>;

const words = z.array(WordEntry).optional();

/** What a rule does when its predicate holds, as the model ANSWERS it: one guarded step, as Specy's flow writes it (ddd.ts). */
const AnsweredEffect = z.object({
  kind: z.enum(RULE_EFFECT_KINDS),
  /** The variable or field written, the error raised, the callee, the event; `result` for a return. */
  target: z.string(),
  /** What is written or returned, in the code's own names; null when the kind has none. */
  value: z.string().nullable(),
});

/**
 * An effect as the RECORD holds it: the answer, and `matched`, restated by the engine from the operation's facts
 * (rules.ts) and never asked — true when they hold it, false when they could have and do not, null when no fact
 * could say.
 */
export const RuleEffect = AnsweredEffect.extend({ matched: z.boolean().nullable() });
export type RuleEffect = z.infer<typeof RuleEffect>;

/**
 * One conditional construct an operation holds ITSELF (PLAN.md §30.1): its
 * predicate over inputs and the effects it has. A language model's reading —
 * the code model holds no data flow — carried with the line that decides it.
 * The roles of its inputs are prompt 3's (`receiverField`, `argumentField`) or,
 * on a record of before, prompt 2's (`field`).
 */
const ruleOf = <E extends z.ZodType, R extends readonly [string, ...string[]]>(effect: E, roles: R) =>
  z.object({
    name,
    kind: z.enum(RULE_KINDS),
    /** The predicate, in domain words. */
    when: z.string(),
    /** The names the predicate reads, as written. */
    inputs: z.array(z.object({ name, role: z.enum(roles) })),
    effects: z.array(effect),
    /** The else arm; empty when there is none. */
    otherwise: z.array(effect),
    /** A name or literal on the deciding line, exactly as written. */
    token: z.string(),
    /** The deciding line. */
    at: z.object({ file: z.string(), line: z.number() }),
  });
export const Rule = ruleOf(RuleEffect, RULE_INPUT_ROLES);
export type Rule = z.infer<typeof Rule>;
/** A rule as prompt 2 recorded it: one `field` role. */
export const Prompt2Rule = ruleOf(RuleEffect, PROMPT2_RULE_INPUT_ROLES);
export type Prompt2Rule = z.infer<typeof Prompt2Rule>;
/** A rule as a store holds it: of either prompt. */
export type StoredRule = Rule | Prompt2Rule;
/** A rule as the model answers it: its effects carry no `matched`. */
const AnsweredRule = ruleOf(AnsweredEffect, RULE_INPUT_ROLES);
const Prompt2AnsweredRule = ruleOf(AnsweredEffect, PROMPT2_RULE_INPUT_ROLES);

/**
 * AN ENTITY REFERENCE (prompt 3): an id the prompt wrote, in the parentheses where IN-10 writes one, copied as it is
 * — or null when the thing was not shown. Beside a null reference, a `name` is the model's proposal for something
 * the code does not declare (a command that is only a handler's parameters). Checked on receipt by M31b, not here.
 */
const entity = z.string();
/** A field of the type, by its name as the prompt showed it. */
const field = z.string();
/** A line of the member's own shown source, by its file line number. */
const line = z.number();

/** Specy § Operation, prompt 3 (PLAN.md §31.3). */
export const OperationBlock = z.object({
  name,
  description,
  /** Read-only (no state mutation) or not. */
  safe: z.boolean(),
  idempotent: z.boolean().nullable(),
  /** The command this operation handles, when it is a command handler: the command's type when one was shown. */
  handles: z.object({ command: entity.nullable(), name }).nullable(),
  /** The events it emits; an exception thrown to reject a request is an error event. */
  emits: z.array(z.object({ event: entity.nullable(), name, kind: z.enum(EVENT_KINDS), at: line.nullable() })),
  /** The predicates it checks before acting, each with the reason a violation is refused with. */
  preconditions: z.array(z.object({ name, predicate: z.string(), violationReason: z.string(), at: line.nullable() })),
  /** External capabilities the operation needs (persistence, messaging, a gateway…), as SPIs: the port it reaches them through. */
  usesSpi: z.array(z.object({ port: entity.nullable(), name, capability: z.string() })),
  /** The conditional constructs it holds itself. Absent: not asked (see the head of this file). */
  rules: z.array(Rule).optional(),
  words,
  confidence,
});
export type OperationBlock = z.infer<typeof OperationBlock>;

/** Specy § Entity / Aggregate / Value Type / … — which concept a type realizes, prompt 3: what the model does not hold. */
export const TypeBlock = z.object({
  name,
  description,
  concept: z.enum(DOMAIN_CONCEPTS),
  eventKind: z.enum(EVENT_KINDS).nullable(),
  interfaceRole: z.enum(INTERFACE_ROLES).nullable(),
  syncPattern: z.enum(SYNC_PATTERNS).nullable(),
  /** The identity field, for entities. */
  identity: field.nullable(),
  /** An aggregate's: the entities and value types inside its boundary. */
  contains: z.array(entity),
  /** A repository's: the entity or aggregate it stores. */
  repositoryFor: entity.nullable(),
  /** An event's: the entity it is about. */
  about: entity.nullable(),
  /** A read-only entity's: the system that owns its state. */
  sourcedFrom: z.string().nullable(),
  /** `over`: the fields its predicate reads; `enforcedBy`: the operations that check it. */
  invariants: z.array(z.object({ name, predicate: z.string(), enforcement: z.enum(ENFORCEMENTS), over: z.array(field), enforcedBy: z.array(entity) })),
  stateMachine: z
    .object({
      /** The field whose value is the state. */
      field,
      states: z.array(z.string()),
      transitions: z.array(z.object({ from: z.string(), to: z.string(), operation: entity })),
    })
    .nullable(),
  words,
  confidence,
});
export type TypeBlock = z.infer<typeof TypeBlock>;

/** Specy § Module, prompt 3: a directory answers the same block. */
export const ModuleBlock = z.object({
  name,
  description,
  /** What the operations it holds directly, outside any type, form together; null when it holds none. */
  serviceKind: z.enum(SERVICE_KINDS).nullable(),
  boundedContextHint: z.object({ name, rationale: z.string() }).nullable(),
  /** For a module in a dependency cycle: why the group is inseparable, or how to split it. */
  sharedKernelHint: z.string().nullable(),
  ubiquitousLanguage: z.array(z.object({ term: z.string(), definition: z.string() })),
  words,
  /** Over the words its types spell; `ubiquitousLanguage` is the model's own terms. */
  glossary: z.array(GlossaryEntry).optional(),
  confidence,
});
export type ModuleBlock = z.infer<typeof ModuleBlock>;

/** Specy § Operation, as prompts 1 and 2 asked it: read on a record of before, asked no more. */
export const Prompt2OperationBlock = z.object({
  name,
  description,
  safe: z.boolean(),
  idempotent: z.boolean().nullable(),
  owner: z.enum(OPERATION_OWNERS),
  handlesCommand: z.string().nullable(),
  emits: z.array(z.object({ name, kind: z.enum(EVENT_KINDS) })),
  preconditions: z.array(z.object({ name, predicate: z.string(), violationReason: z.string() })),
  postconditions: z.array(z.object({ name, predicate: z.string() })),
  invariantsEnforced: z.array(z.string()),
  usesSpi: z.array(z.object({ name, capability: z.string() })),
  rules: z.array(Prompt2Rule).optional(),
  domainTerms: z.array(z.string()),
  words,
  confidence,
});
export type Prompt2OperationBlock = z.infer<typeof Prompt2OperationBlock>;

/** A type's block as prompts 1 and 2 asked it. */
export const Prompt2TypeBlock = z.object({
  name,
  description,
  concept: z.enum(DOMAIN_CONCEPTS),
  eventKind: z.enum(EVENT_KINDS).nullable(),
  interfaceRole: z.enum(INTERFACE_ROLES).nullable(),
  aggregateRoot: z.boolean().nullable(),
  containedIn: z.string().nullable(),
  syncPattern: z.enum(SYNC_PATTERNS).nullable(),
  identity: z.string().nullable(),
  fields: z.array(z.object({ name, type: z.string(), kind: z.enum(FIELD_KINDS) })),
  invariants: z.array(z.object({ name, predicate: z.string(), enforcement: z.enum(ENFORCEMENTS) })),
  stateMachine: z
    .object({
      states: z.array(z.string()),
      transitions: z.array(z.object({ from: z.string(), to: z.string(), operation: z.string() })),
    })
    .nullable(),
  relatesTo: z.array(z.object({ name, concept: z.enum(DOMAIN_CONCEPTS) })),
  exposes: z.array(z.string()),
  dependsOn: z.array(z.object({ name, role: z.enum(INTERFACE_ROLES) })),
  domainTerms: z.array(z.string()),
  words,
  confidence,
});
export type Prompt2TypeBlock = z.infer<typeof Prompt2TypeBlock>;

/** A module's (and a directory's) block as prompts 1 and 2 asked it. */
export const Prompt2ModuleBlock = z.object({
  name,
  description,
  apis: z.array(z.object({ name, operations: z.array(z.string()) })),
  spis: z.array(z.object({ name, capability: z.string() })),
  dependsOn: z.array(z.string()),
  concepts: z.array(z.object({ name, concept: z.enum(DOMAIN_CONCEPTS) })),
  boundedContextHint: z.object({ name, rationale: z.string() }).nullable(),
  sharedKernelHint: z.string().nullable(),
  ubiquitousLanguage: z.array(z.object({ term: z.string(), definition: z.string() })),
  words,
  glossary: z.array(GlossaryEntry).optional(),
  confidence,
});
export type Prompt2ModuleBlock = z.infer<typeof Prompt2ModuleBlock>;

/** A directory answers a module's block: a Specy Module made of the files and directories below it. Prompt 3's. */
export const BLOCKS = { operation: OperationBlock, type: TypeBlock, module: ModuleBlock, directory: ModuleBlock } as const;
/** The blocks a record of before holds. */
export const PROMPT2_BLOCKS = { operation: Prompt2OperationBlock, type: Prompt2TypeBlock, module: Prompt2ModuleBlock, directory: Prompt2ModuleBlock } as const;
/** Any explain block a record may hold, of either prompt. */
export type Block = OperationBlock | TypeBlock | ModuleBlock | Prompt2OperationBlock | Prompt2TypeBlock | Prompt2ModuleBlock;
export type BlockOf<L extends Level> = z.infer<(typeof BLOCKS)[L]>;

/**
 * What a model must answer without the rules (`--no-rules`): the blocks with every field prompt 2 added required,
 * and no `rules` key at all.
 */
export const ANSWER_BLOCKS = {
  operation: OperationBlock.omit({ rules: true }).required({ words: true }),
  type: TypeBlock.required({ words: true }),
  module: ModuleBlock.required({ words: true, glossary: true }),
  directory: ModuleBlock.required({ words: true, glossary: true }),
} as const;

/** What a model must answer by default (PLAN.md §30.1): `ANSWER_BLOCKS`, an operation's rules required. */
export const RULES_ANSWER_BLOCKS = {
  ...ANSWER_BLOCKS,
  operation: OperationBlock.required({ words: true }).extend({ rules: z.array(AnsweredRule) }),
} as const;

/** Prompt 2's answers, `--no-rules` and default: what was asked before prompt 3, kept for what pins it. */
export const PROMPT2_ANSWER_BLOCKS = {
  operation: Prompt2OperationBlock.omit({ rules: true }).required({ words: true }),
  type: Prompt2TypeBlock.required({ words: true }),
  module: Prompt2ModuleBlock.required({ words: true, glossary: true }),
  directory: Prompt2ModuleBlock.required({ words: true, glossary: true }),
} as const;
export const PROMPT2_RULES_ANSWER_BLOCKS = {
  ...PROMPT2_ANSWER_BLOCKS,
  operation: Prompt2OperationBlock.required({ words: true }).extend({ rules: z.array(Prompt2AnsweredRule) }),
} as const;

/** What the model returns for a unit whose members form a cycle: one block per member id. Any walk's block. */
export function cycleResponseSchema<B extends z.ZodType>(block: B) {
  return z.object({ members: z.array(z.object({ id: z.string(), block })) });
}

/** The cycle response of explain's blocks. */
export function sccResponseSchema<L extends Level>(level: L) {
  return cycleResponseSchema(ANSWER_BLOCKS[level]);
}

/**
 * The label a prompt quotes of an explain record (the type's concept, the module's context hint): one rule, whoever
 * asks — the explain spec's quote and the store's SQL projection both feed it. An operation has none since prompt 3:
 * its owner is its type's concept once the type is answered (PLAN.md §31.3), and a record of before that still
 * holds an `owner` is quoted as one of prompt 3 is, by its description alone.
 */
export function conceptLabel(level: Level, block: { concept?: string | undefined; context?: string | undefined }): string | undefined {
  switch (level) {
    case "operation":
      return undefined;
    case "type":
      return block.concept;
    case "module":
    case "directory":
      return block.context === undefined ? undefined : `context: ${block.context}`;
  }
}

/** What a reader's list shows of a record (`listLabel`): the keys it reads, as JSON values. */
export interface ListedBlock {
  /** A prompt-2 operation's owner. */
  readonly owner?: unknown;
  /** A prompt-3 operation's command handled, `{ command, name }` or null. */
  readonly handles?: unknown;
  readonly safe?: unknown;
  readonly concept?: unknown;
  /** A module's or directory's bounded-context hint's name. */
  readonly context?: unknown;
}

/**
 * The label a reader's LIST shows beside a record (`codegraph insights --level …`, the store's rows): a type's concept
 * and a module's context hint, as a prompt quotes them; an operation's — which a prompt no longer quotes (`conceptLabel`)
 * — the most a block holds without a model read: a prompt-3 operation's `handles <name>`, else `safe` or `unsafe`; a
 * record of before keeps the label it always had, `owned by <owner>` (none for `unknown`). One rule: the store's SQL
 * projection and a record held whole both feed it.
 */
export function listLabel(level: Level, block: ListedBlock): string | undefined {
  const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
  if (level !== "operation") return conceptLabel(level, { concept: text(block.concept), context: text(block.context) });
  const owner = text(block.owner);
  if (owner !== undefined) return owner === "unknown" ? undefined : `owned by ${owner}`;
  const handles = block.handles;
  if (handles !== null && typeof handles === "object" && typeof (handles as { name?: unknown }).name === "string") return `handles ${(handles as { name: string }).name}`;
  return block.safe === true ? "safe" : block.safe === false ? "unsafe" : undefined;
}

/** A block's `ListedBlock`, read whole (the in-memory side of `listLabel`; the store's SQL reads the same keys). */
export function listedOf(block: Readonly<Record<string, unknown>>): ListedBlock {
  const hint = block["boundedContextHint"];
  return {
    owner: block["owner"],
    handles: block["handles"],
    safe: block["safe"],
    concept: block["concept"],
    context: hint !== null && typeof hint === "object" ? (hint as { name?: unknown }).name : undefined,
  };
}

/**
 * Which prompt a stored block was asked under, read off the block: a prompt-3 block holds a key no block of before
 * holds (`handles`, `contains`, `serviceKind`), and each shape's schema refuses the other's. The store keeps no column
 * for it (version 4 moved no table), so a record read back takes its `prompt` from here.
 */
export function promptOfBlock(level: Level, block: unknown): "3" | undefined {
  if (block === null || typeof block !== "object") return undefined;
  const key = level === "operation" ? "handles" : level === "type" ? "contains" : "serviceKind";
  return Object.hasOwn(block, key) ? "3" : undefined;
}

/** The natural key (core's `NaturalKey`), carried so a re-extraction re-joins without parsing ids. */
export const RecordKey = z.object({
  lang: z.string(),
  module: z.string(),
  symbol: z.string(),
  disambiguator: z.string().optional(),
});
export type RecordKey = z.infer<typeof RecordKey>;

export const RecordUsage = z.object({
  promptTokens: z.int().nonnegative(),
  completionTokens: z.int().nonnegative(),
  cost: z.number().optional(),
});
export type RecordUsage = z.infer<typeof RecordUsage>;

export const ORIGINS = ["llm", "template"] as const;
export type Origin = (typeof ORIGINS)[number];

/**
 * One record shape per level. The KEY ORDER here is the order on the wire:
 * `encodeInsights` re-parses every record through this schema before
 * stringifying, so a record built in memory and one read back from disk
 * serialize to the same bytes. `prompt` sits after `origin`: absent on a
 * walk's record and on every explain record of before, `"3"` on one asked
 * under prompt 3 (PLAN.md §31.4).
 */
function recordShape<L extends Level, B extends z.ZodType, P extends z.ZodType>(level: L, block: B, prompt: P) {
  return z.object({
    t: z.literal("i"),
    /** The rendered entity id — compared as an opaque token, never parsed. */
    id: z.string().min(1),
    key: RecordKey.optional(),
    level: z.literal(level),
    kind: z.string(),
    name: z.string().optional(),
    /** The anchor file, root-relative. */
    file: z.string().optional(),
    /** Present when the unit sits in a dependency cycle: every member, sorted, this id included. */
    scc: z.array(z.string()).optional(),
    origin: z.enum(ORIGINS),
    /** The prompt the block was asked under, from prompt 3 on; absent before, and on a walk's record. */
    prompt,
    block,
    /** sha256 hex of everything the explanation was computed from — see fingerprint.ts. */
    fingerprint: z.string().length(64),
    model: z.string().optional(),
    usage: RecordUsage.optional(),
    /** The metamodel convention's free key/value map. */
    metadata: z.record(z.string(), z.string()).optional(),
  });
}

/** No `prompt` key: a record of before prompt 3, and a walk's. */
const NO_PROMPT = z.undefined().optional();
/** A record of prompt 3. */
const PROMPT_3 = z.literal("3");

/** Each level's explain record: the shape of prompt 3, or the one of before, told apart by `prompt`. */
export const InsightRecord = z.discriminatedUnion("level", [
  z.discriminatedUnion("prompt", [recordShape("operation", OperationBlock, PROMPT_3), recordShape("operation", Prompt2OperationBlock, NO_PROMPT)]),
  z.discriminatedUnion("prompt", [recordShape("type", TypeBlock, PROMPT_3), recordShape("type", Prompt2TypeBlock, NO_PROMPT)]),
  z.discriminatedUnion("prompt", [recordShape("module", ModuleBlock, PROMPT_3), recordShape("module", Prompt2ModuleBlock, NO_PROMPT)]),
  z.discriminatedUnion("prompt", [recordShape("directory", ModuleBlock, PROMPT_3), recordShape("directory", Prompt2ModuleBlock, NO_PROMPT)]),
]);
export type InsightRecord = z.infer<typeof InsightRecord>;
/** An explain record of prompt 3, and one of before. */
export type Prompt3Record = Extract<InsightRecord, { prompt: "3" }>;
export type Prompt2Record = Exclude<InsightRecord, { prompt: "3" }>;

/**
 * An explain record READ BACK from a store: the store keeps no column for `prompt` (version 4 moved no table), so it
 * is restated from the block (`promptOfBlock`) before the record schema reads it.
 */
export const StoredInsightRecord: z.ZodType<InsightRecord> = z.preprocess((row) => {
  if (row === null || typeof row !== "object") return row;
  const { level, block, prompt } = row as { level?: unknown; block?: unknown; prompt?: unknown };
  if (prompt !== undefined || !(LEVELS as readonly unknown[]).includes(level)) return row;
  const found = promptOfBlock(level as Level, block);
  if (found === undefined) return row;
  // Rebuilt in envelope order, so the record reads as one decoded from a side-car.
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "block") out["prompt"] = found;
    out[key] = value;
  }
  return out;
}, InsightRecord) as z.ZodType<InsightRecord>;

/** A record of ANY walk: explain's envelope, its block opaque. `InsightRecord` is explain's instance of it. */
export type WalkRecord = z.output<ReturnType<typeof recordShape<Level, z.ZodType<AnswerBlock>, z.ZodOptional<z.ZodString>>>>;

/** A walk's record schema: the same envelope, each level's block checked by the walk's own (compiled) schema, no `prompt`. */
export function walkRecordSchema(blocks: Readonly<Record<Level, z.ZodType<AnswerBlock>>>): z.ZodType<WalkRecord> {
  return z.discriminatedUnion("level", [
    recordShape("operation", blocks.operation, NO_PROMPT),
    recordShape("type", blocks.type, NO_PROMPT),
    recordShape("module", blocks.module, NO_PROMPT),
    recordShape("directory", blocks.directory, NO_PROMPT),
  ]);
}

/** Any JSON object, its keys in the order they were written: a block read back under no particular definition. */
export const STORED_BLOCK: z.ZodType<AnswerBlock> = z.record(z.string(), z.unknown());

/**
 * Why a unit has no record: `provider` — the call itself was refused or never
 * answered (credits, auth, rate limit, transport); `invalid-answer` — the model
 * answered twice and neither document validated; `error` — anything else.
 */
export const FAILURE_KINDS = ["provider", "invalid-answer", "error"] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

export const FailureReason = z.object({
  kind: z.enum(FAILURE_KINDS),
  /** The provider's or the validator's own words, verbatim. */
  message: z.string(),
  /** The HTTP status, when the provider gave one. */
  status: z.int().optional(),
  /** The client's verdict on asking again AT ONCE — a later run may well succeed (credits added). */
  retryable: z.boolean().optional(),
});
export type FailureReason = z.infer<typeof FailureReason>;

/**
 * A unit that was asked for and left WITHOUT a record. It carries no
 * timestamp — the body stays diffable — and it lives only until a run explains
 * the unit: `explain --retry-failed` reads these to know what to redo.
 */
export const FailureRecord = z.object({
  t: z.literal("f"),
  /** The unit id: its first member's rendered entity id — opaque, never parsed. */
  id: z.string().min(1),
  key: RecordKey.optional(),
  level: z.enum(LEVELS),
  /** Every entity the unit would have explained, sorted; more than one means a cycle. */
  members: z.array(z.string().min(1)).min(1),
  /** The model that was asked. */
  model: z.string(),
  reason: FailureReason,
  /** Consecutive runs that attempted this unit and failed. */
  attempts: z.int().positive(),
  /** Calls the last attempt made, and what they cost — spent for nothing. */
  calls: z.int().nonnegative(),
  usage: RecordUsage.optional(),
});
export type FailureRecord = z.infer<typeof FailureRecord>;

export const ViewDescriptorSchema =z.object({ name: z.string(), filters: z.array(z.string()) });

/**
 * Which walk wrote a file, and under which definition: `digest` is what tells a changed definition of the same name.
 * `answerDigest` (a defined walk's, `answerDigestOf`) is the shape of its blocks: another one is ANOTHER walk.
 */
export const WalkIdentity = z.object({
  name: z.string(),
  version: z.string(),
  digest: z.string(),
  answerDigest: z.string().optional(),
  /** A down walk's (PLAN.md §25.6): absent walking up, so every header written before keeps its bytes. */
  direction: z.literal("down").optional(),
});
export type WalkIdentity = z.infer<typeof WalkIdentity>;

/**
 * Which entries a boundaries file stood apart as operation units in the last run that WROTE (PLAN.md §31.6,
 * docs/insights.md IN-15): how many, and `entriesStamp`'s digest of their ids. Absent when none stood alone or no file
 * was read, so every header of before keeps its bytes; last in both headers for the same reason.
 */
export const EntriesStamp = z.object({ count: z.int().positive(), digest: z.string() });
export type EntriesStamp = z.infer<typeof EntriesStamp>;

export const InsightsHeader = z.object({
  t: z.literal("header"),
  /** `codegraph.insights/2` from the first run under prompt 3 that writes; a file of before keeps 1 (PLAN.md §31.4). */
  kind: z.enum(INSIGHTS_KINDS),
  /**
   * Only a CUSTOMIZED explain writes it (PLAN.md §22.4): explain's name and prompt version, and the digest of what it
   * added to explain's prompt. A plain explain writes none, so its header keeps its bytes; an older build strips it.
   */
  walk: WalkIdentity.extend({ name: z.literal(EXPLAIN_WALK_NAME) }).optional(),
  generatedBy: z.string(),
  promptVersion: z.string(),
  metamodel: z.string(),
  models: z.object({ leaf: z.string(), rollup: z.string() }),
  /** Which client served the calls (`openrouter`, `cloudflare`, …); absent on files written before it was recorded. */
  provider: z.string().optional(),
  depth: z.int().nonnegative(),
  source: z.object({
    paths: z.array(z.string()),
    langs: z.array(z.string()),
    view: ViewDescriptorSchema,
  }),
  entries: EntriesStamp.optional(),
});
export type InsightsHeader = z.infer<typeof InsightsHeader>;

/** A walk's header: explain's, less the Specy `metamodel` (a walk's vocabulary is its definition), plus the walk. */
export const WalkRecordsHeader = z.object({
  t: z.literal("header"),
  kind: z.literal(WALK_RECORDS_KIND),
  walk: WalkIdentity.extend({ answerDigest: z.string() }),
  generatedBy: z.string(),
  /** The engine's: every fingerprint hashes it, a walk's as explain's. */
  promptVersion: z.string(),
  models: z.object({ leaf: z.string(), rollup: z.string() }),
  provider: z.string().optional(),
  depth: z.int().nonnegative(),
  source: z.object({
    paths: z.array(z.string()),
    langs: z.array(z.string()),
    view: ViewDescriptorSchema,
  }),
  /** The engine's, as explain's: a walk's store says which entries stood alone too. */
  entries: EntriesStamp.optional(),
});
export type WalkRecordsHeader = z.infer<typeof WalkRecordsHeader>;

/** What a store's `meta` and a side-car's first line hold: explain's header or a walk's. */
export type StoreHeader = InsightsHeader | WalkRecordsHeader;

export const InsightsEof = z.object({
  t: z.literal("eof"),
  counts: z.object({
    records: z.int().nonnegative(),
    llm: z.int().nonnegative(),
    template: z.int().nonnegative(),
    reused: z.int().nonnegative(),
    failed: z.int().nonnegative(),
  }),
  usage: RecordUsage,
  /** ISO-8601; the ONLY timestamp in the file, so the body stays diffable. */
  generatedAt: z.string(),
});
export type InsightsEof = z.infer<typeof InsightsEof>;

export type JsonSchema = { [key: string]: unknown };

/**
 * Harden a generated schema for strict structured output: every object gets
 * `additionalProperties: false` and `required` = all of its properties,
 * constraint keywords the strict dialects reject are dropped, and the
 * document identifiers are removed. Deterministic: same input, same output.
 */
export function strictify(schema: JsonSchema): JsonSchema {
  const DROP = new Set(["$schema", "$id", "minimum", "maximum", "minLength", "maxLength", "pattern", "format"]);
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (DROP.has(key)) continue;
      out[key] = key === "properties" && value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, walk(v)]))
        : walk(value);
    }
    if (out["type"] === "object" && out["properties"] !== undefined) {
      out["additionalProperties"] = false;
      out["required"] = Object.keys(out["properties"] as Record<string, unknown>);
    }
    return out;
  };
  return walk(schema) as JsonSchema;
}

/** A response schema as it is sent: generated from its Zod definition, hardened for strict structured output. */
export function strictJsonSchema(zod: z.ZodType): JsonSchema {
  return strictify(z.toJSONSchema(zod, { target: "draft-2020-12", io: "output" }) as JsonSchema);
}

/** The JSON Schema for a level's explain block, or for the cycle response of that level. */
export function responseJsonSchema(level: Level, shape: "block" | "scc" = "block"): JsonSchema {
  return strictJsonSchema(shape === "block" ? ANSWER_BLOCKS[level] : sccResponseSchema(level));
}

/** The response schema's name, as the provider requires it (a-z, 0-9, `_`, `-`). */
export function responseSchemaName(level: Level, shape: "block" | "scc" = "block"): string {
  return shape === "block" ? `codegraph_${level}` : `codegraph_${level}_cycle`;
}

/** Bring a model's block into range without rejecting it: confidence is a hint, not a fact. */
export function clampConfidence<B extends { confidence: number }>(block: B): B {
  const c = Number.isFinite(block.confidence) ? Math.min(1, Math.max(0, block.confidence)) : 0;
  return c === block.confidence ? block : { ...block, confidence: c };
}
