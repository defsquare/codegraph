/**
 * THE SPECY DOMAIN VOCABULARY, restated as literals.
 *
 * Source of truth: the Specy domain metamodel
 * (`specy/skill/src/metamodels/DOMAIN-METAMODEL.md`, "Specy v3"). Every
 * value below is the camel-cased name of a section of that document, so the
 * skill that later turns a side-car into a `.domain` file maps records without
 * a translation table. The metamodel lives in another repository, so this file
 * cites it rather than importing it; `INSIGHTS_METAMODEL` in schema.ts names
 * the version a side-car speaks.
 *
 * Two values are ours, not Specy's, because an extracted corpus contains code
 * that has no place in a domain model: `notDomain` (DTO plumbing, configuration,
 * test helpers, framework glue) and `unknown` (the model could not decide).
 */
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

/** DOMAIN-METAMODEL.md § Event: the four subtypes. */
export const EVENT_KINDS = ["internal", "external", "error", "temporal"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** § Interface: driving (API) or driven (SPI) port. */
export const INTERFACE_ROLES = ["API", "SPI"] as const;
export type InterfaceRole = (typeof INTERFACE_ROLES)[number];

/**
 * § Operation: "owned by exactly one" of these. Prompt 2's `owner`, read on a record of before and asked no more:
 * prompt 3 leaves an operation's owner to its type's concept, once the type is answered (PLAN.md §31.3).
 */
export const OPERATION_OWNERS = [
  "entity",
  "aggregate",
  "domainService",
  "applicationService",
  "infrastructureService",
  "repository",
  "valueType",
  "unknown",
] as const;
export type OperationOwner = (typeof OPERATION_OWNERS)[number];

/** § Invariant: the declared enforcement strategy. */
export const ENFORCEMENTS = ["rejection", "compensation", "alert"] as const;
export type Enforcement = (typeof ENFORCEMENTS)[number];

/** § Read-only Entity: how a master-data copy stays in sync with its owner. */
export const SYNC_PATTERNS = ["synchronous-query", "asynchronous-projection"] as const;
export type SyncPattern = (typeof SYNC_PATTERNS)[number];

/** § Entity, "Structure": what a field's type is, in the metamodel's terms. Prompt 2's, on a record of before: the model holds the fields. */
export const FIELD_KINDS = ["primitive", "valueType", "entityReference", "enum", "collection", "unknown"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/**
 * What the operations a module holds directly, outside any type, form together (prompt 3, PLAN.md §31.3): a service
 * of § Domain Service, § Application Service or § Infrastructure Service, a repository, or no domain code. `null` in
 * the answer when the module holds none.
 */
export const SERVICE_KINDS = ["domainService", "applicationService", "infrastructureService", "repository", "notDomain"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/**
 * THE RULES OF AN OPERATION (PLAN.md §30.1) — ours, not the domain metamodel's:
 * what a conditional construct of the code decides, read by a language model.
 * The effects are the guarded steps of Specy's Data & Operation flow
 * (DATA-OPERATION-METAMODEL.md, "Level 2 — Flow": `write … when p`,
 * `raise … when p`), plus a call or an event made only under the condition.
 */
export const RULE_KINDS = ["guard", "branch", "loop"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/**
 * What a rule's predicate reads, by where the name comes from. Prompt 3 splits prompt 2's `field` in two (PLAN.md
 * §31.3): a field of the receiver makes a predicate over the state, P(state), an invariant's shape; a field of an
 * object passed in makes one over the arguments too, P(state, arguments), a precondition's.
 */
export const RULE_INPUT_ROLES = ["parameter", "receiverField", "argumentField", "local", "result", "constant"] as const;
export type RuleInputRole = (typeof RULE_INPUT_ROLES)[number];

/** Prompt 2's roles, on a record of before: `field` was either half. */
export const PROMPT2_RULE_INPUT_ROLES = ["parameter", "field", "local", "result", "constant"] as const;
export type Prompt2RuleInputRole = (typeof PROMPT2_RULE_INPUT_ROLES)[number];

/** What a rule does when its predicate holds. */
export const RULE_EFFECT_KINDS = ["write", "raise", "return", "call", "emit"] as const;
export type RuleEffectKind = (typeof RULE_EFFECT_KINDS)[number];

/** The meaning the prompt gives each word, kept beside the word (as `CONCEPT_DEFINITIONS`). */
export const RULE_KIND_DEFINITIONS: Readonly<Record<RuleKind, string>> = {
  guard: "the construct refuses: it throws, or returns an error early",
  branch: "the construct chooses between outcomes without refusing",
  loop: "the construct repeats over data; `when` says what it iterates and until when",
};
export const RULE_INPUT_ROLE_DEFINITIONS: Readonly<Record<RuleInputRole, string>> = {
  parameter: "an argument of the operation itself",
  receiverField: "a field of the receiver (`this`, `self`, the object the operation belongs to) or of an object reached from it",
  argumentField: "a field of an object passed in as an argument, or of an object reached from it",
  local: "a variable declared earlier in the operation",
  result: "what an earlier call returned",
  constant: "a constant or a literal",
};
export const RULE_EFFECT_KIND_DEFINITIONS: Readonly<Record<RuleEffectKind, string>> = {
  write: "`target` is the variable or field assigned, one that exists before the construct; `value` is what it is given",
  raise: "`target` is the error type thrown; `value` its code or message when the line writes one, else null",
  return: "`target` is `result`; `value` is what is returned",
  call: "`target` is the operation called only under the condition; `value` is null",
  emit: "`target` is the event published only under the condition; `value` is null",
};

export const SERVICE_KIND_DEFINITIONS: Readonly<Record<ServiceKind, string>> = {
  domainService: "domain operations spanning several entities or aggregates",
  applicationService: "use cases that orchestrate the domain for a caller, with no domain rule of their own",
  infrastructureService: "adapters to an external system, in the domain's language",
  repository: "storing and finding entities or aggregates",
  notDomain: "technical code with no domain meaning: configuration, wiring, helpers",
};

/**
 * One-line definitions the prompt hands the model, lifted from the metamodel's
 * section openings. Kept here, next to the vocabulary, so the words the model
 * is asked to use and the meaning it is given for them cannot drift apart.
 */
export const CONCEPT_DEFINITIONS: Readonly<Record<DomainConcept, string>> = {
  boundedContext:
    "a boundary within which the model and its language are consistent; interactions across it are asynchronous and no transaction spans it",
  module: "a unit of decomposition grouping related domain concepts behind APIs it exposes and SPIs it depends on",
  interface: "a named contract of operation signatures — an API (driving port, selects owned operations) or an SPI (driven port, defines what the domain needs)",
  operation: "a named unit of behavior with typed inputs and one typed output, safe (read-only) or unsafe (mutating), owned by exactly one artefact",
  command: "an inbound message expressing an intention to change state; handled by exactly one operation; succeeds with events or fails with an error event",
  query: "an inbound message requesting current state; safe and idempotent; reads through a repository",
  reaction: "the only way an event causes a command: a named rule with a trigger event, an optional guard over state, and the command it issues",
  entity: "a domain concept with a fixed identity and a lifecycle; equal by identity; owns operations that move it to its next state",
  readOnlyEntity: "master data whose state is owned by another context or system; observable here, never mutated locally",
  aggregate: "an entity that is the root of a cluster of entities and enforces the cluster's invariants; all changes pass through the root",
  stateMachine: "the explicit states and transitions of an entity's lifecycle; entity operations trigger transitions",
  repository: "the collection-like persistence port derived from an entity or aggregate root (store, getById, remove, search, findByX); never hand-authored, never mutates domain state",
  event: "a recorded, append-only fact: internal (raised by an operation), external (from an upstream context), error (an operation failure) or temporal (time reached)",
  valueType: "an immutable concept defined entirely by its attributes; equal by value; validated at construction; operations return new values",
  enum: "a closed, named set of values used to constrain a field; no identity, no lifecycle",
  domainService: "operations spanning several entities or aggregates where no single owner would be natural; may change several of them",
  applicationService: "an orchestrator interpreting requests from the presentation layer and delegating to the domain; use-case state only, no domain logic; technology-bound",
  infrastructureService: "an adapter exposing an external system's capabilities in the domain's language, behind an SPI; the Anti-Corruption Layer is one",
  invariant: "a named predicate over state that must hold at every observable point of a consistency boundary, with a declared enforcement (rejection, compensation, alert)",
  precondition: "a predicate over state-before and arguments that must hold before a behavior runs; violation is rejection with a stated reason",
  postcondition: "a predicate over state-before, state-after and arguments the behavior guarantees; a failure is a defect, never a domain outcome",
  agreement: "a truth spanning several aggregates that no single transaction can verify, maintained by a reconciliation",
  reconciliation: "the mechanism detecting an agreement's violation and issuing compensating commands, with an escalation chain that terminates",
  notDomain: "technical code with no domain meaning: DTO plumbing, configuration, serialization, framework glue, test helpers",
  unknown: "the code shown does not let you decide",
};
