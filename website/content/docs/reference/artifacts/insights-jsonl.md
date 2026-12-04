---
title: insights.jsonl
weight: 6
---

The side-car [`explain`](/docs/reference/cli/explain/) writes: one explanation record per operation, type and module, in the vocabulary of the Specy domain metamodel. It lives **beside** the model — `<model>.insights.jsonl` by default — and never inside it, so it can be regenerated, pointed at another model, or deleted without touching `model.jsonl` or `model.db`.

{{< callout type="info" >}}
This page is derived from the Zod schemas in `packages/insights/src/schema.ts` and the vocabularies in `packages/insights/src/ddd.ts`. Unlike the other artifact pages it carries no excerpt from a real run: producing one requires a model provider — an API key, or an installed Claude Code.
{{< /callout >}}

## File layout

```
header → i* → f* → eof
```

`f` lines are the units a run asked for and could not explain; a side-car with none has no `f` line. A reader that only wants explanations keeps the `t:"i"` lines.

Records are sorted by `(level, id)`, with `operation` before `type` before `module`, and are re-serialized through their Zod schema, so a record built in memory and one read back from disk are the same bytes. **The body carries no timestamp**; only the trailer does. Two runs with the same records are therefore diffable: what changed is what was re-explained.

The side-car is an export. A run works against a SQLite store beside it, `<model>.insights.db`, committing every finished unit as it arrives, and writes the side-car once, when the run ends, with the bytes the store exports — so an interrupted run resumes where it stopped, and `explain --export` writes the file again from the store. A side-car with no store beside it is imported by the first run that writes; one edited by hand is warned about and overwritten unless taken with `explain --import FILE`. Reading the side-car is strict.

## `header`

| Field | Type | Meaning |
|---|---|---|
| `t` | `"header"` | |
| `kind` | `"codegraph.insights/2"`, or `"codegraph.insights/1"` | `/2` from the first run under prompt 3 that writes: the file may hold records of both prompts, and a build older than prompt 3 refuses it by its kind. A file of before keeps `/1` and its bytes |
| `walk` | `{name, version, digest}`, optional | present only when explain was customized (`--instructions`, `--walk FILE`): `name` is `explain`, `version` the prompt version, `digest` the digest of the instructions; a plain explain's header has no such key |
| `generatedBy` | string | `@codegraph/insights` |
| `promptVersion` | string | bumped whenever the prompt or a block shape changes; every fingerprint includes it |
| `metamodel` | string | the vocabulary the blocks speak — `specy.domain/3` |
| `models` | `{leaf, rollup}` | the model slug used for operations, and for types and modules |
| `provider` | string | which adapter served the calls (`openrouter`, `cloudflare`, `claude-code`); absent on files written before it was recorded |
| `depth` | integer ≥ 0 | how many levels of dependency explanations each prompt carried |
| `source` | `{paths, langs, view}` | the models explained, their languages, and the view |
| `entries` | `{count, digest}`, optional | the entries of a boundaries file that stood alone as operation units in the last run that wrote: how many, and the sha256 of the JSON array of their ids sorted. Absent when none did (no file, or every entry a method), so every side-car of before keeps its bytes. A store or side-car that carries it refuses a run that reads no boundaries file; `--no-boundaries` folds them back and drops the key ([entry points as units](/docs/reference/cli/explain/#entry-points-as-units)) |

## `i` — one insight record

| Field | Type | Meaning |
|---|---|---|
| `t` | `"i"` | |
| `id` | non-empty string | the rendered entity id — compared as an opaque token, never parsed |
| `key` | `{lang, module, symbol, disambiguator?}` | the natural key, carried so a re-extraction re-joins without parsing ids |
| `level` | `"operation"` \| `"type"` \| `"module"` | the discriminant; decides which block shape follows |
| `kind` | string | the entity kind |
| `name` | string | |
| `file` | string | the anchor file, root-relative |
| `scc` | string[] | present when the unit sits in a dependency cycle: every member, sorted, this id included |
| `origin` | `"llm"` \| `"template"` | |
| `prompt` | `"3"`, optional | the prompt the block was asked under; absent on every record of before, whose block keeps its shape ([below](#blocks-of-before-prompt-3)) |
| `block` | `OperationBlock` \| `TypeBlock` \| `ModuleBlock` | the explanation itself |
| `fingerprint` | 64-char hex | sha256 of everything the explanation was computed from |
| `model` | string | the model slug that answered |
| `usage` | `{promptTokens, completionTokens, cost?}` | |
| `metadata` | `Record<string, string>` | the metamodel convention's free key/value map; holds what the checks removed on receipt ([below](#what-the-checks-removed-metadata)) |

## `f` — one failure record

A unit left **without** an insight record, and why. It exists exactly as long as the gap: a run that explains the unit drops it, a run that fails again replaces it with `attempts + 1`, a run that did not attempt the unit (`--scope`, `--max-calls`) carries it over. [`explain --retry-failed`](../../cli/explain/) takes its scope from these lines. Sorted like the records; no timestamp.

| Field | Type | Meaning |
|---|---|---|
| `t` | `"f"` | |
| `id` | string | the unit id — its first member's rendered entity id, opaque |
| `key` | `{lang, module, symbol, disambiguator?}` | that entity's natural key, when known |
| `level` | `operation` \| `type` \| `module` | |
| `members` | string[] | every entity the unit would have explained, sorted; more than one means a dependency cycle |
| `model` | string | the model that was asked |
| `reason.kind` | `provider` \| `invalid-answer` \| `error` | the call was refused or never answered · two answers in a row failed validation · anything else |
| `reason.message` | string | the provider's or the validator's own words, verbatim |
| `reason.status` | integer, optional | the HTTP status, when the provider gave one (`400` the prompt does not fit, `429` rate-limited after every back-off…). `401`/`402`/`403` also abort the run: only the unit that received it gets a record |
| `reason.retryable` | boolean, optional | the client's verdict on asking again *at once*; a later run may well succeed (credits added) |
| `attempts` | integer ≥ 1 | consecutive runs that attempted this unit and failed |
| `calls` | integer ≥ 0 | model calls the last attempt made |
| `usage` | `{promptTokens, completionTokens, cost?}`, optional | what those calls spent |

```json
{"t":"f","id":"java:org.broadleafcommerce.core.web.expression.checkout","key":{"lang":"java","module":"org.broadleafcommerce.core.web.expression.checkout","symbol":""},"level":"module","members":["java:org.broadleafcommerce.core.web.expression.checkout"],"model":"openai/gpt-5.6-luna","reason":{"kind":"provider","message":"This request requires more credits, or fewer max_tokens. …","status":402,"retryable":false},"attempts":1,"calls":0}
```

## `eof`

| Field | Type | Meaning |
|---|---|---|
| `t` | `"eof"` | |
| `counts` | `{records, llm, template, reused, failed}` | all integers ≥ 0; `failed` is the number of `f` lines |
| `usage` | `{promptTokens, completionTokens, cost?}` | the run's total |
| `generatedAt` | ISO-8601 string | the ONLY timestamp in the file |

## Blocks

Every block carries a `name` — the ubiquitous-language name the model proposes — a `description`, and a `confidence` number clamped to [0,1] on receipt. The blocks below are **prompt 3**'s, the record's `prompt: "3"`. A reference to another element is an **entity**: an id copied from the parentheses where the prompt wrote it, or `null` when the element was not shown; beside a null reference, `name` is the model's proposal for something the code does not declare. A **field** is a field name the type's prompt listed; a **line** a line of the operation's own numbered source. Each is checked on receipt: what fails is nulled or dropped, and counted in the record's `metadata` (below). What the code model holds — a type's fields and relations, a module's imports and APIs — is not asked.

### `OperationBlock`

| Field | Type |
|---|---|
| `name`, `description` | string |
| `safe` | boolean — read-only (no state mutation) or not |
| `idempotent` | boolean \| null |
| `handles` | `{command: entity \| null, name}` \| null — the command this operation handles, when it is a command handler |
| `emits` | `{event: entity \| null, name, kind, at: line \| null}[]` where `kind` is an `EVENT_KINDS` member; an exception thrown to reject a request is an `error` event |
| `preconditions` | `{name, predicate, violationReason, at: line \| null}[]` |
| `usesSpi` | `{port: entity \| null, name, capability}[]` — external capabilities the operation needs, and the interface it reaches them through |
| `rules` | `Rule[]`, optional — the [rules](/docs/reference/cli/explain/#rules) the operation holds. Absent: not asked (a templated member, a record from before, `--no-rules`); `[]`: asked, none found |
| `words` | `WordEntry[]` — the words of its name and its parameters' |
| `confidence` | number |

### `TypeBlock`

| Field | Type |
|---|---|
| `name`, `description` | string |
| `concept` | one of `DOMAIN_CONCEPTS` |
| `eventKind` | `EVENT_KINDS` member \| null |
| `interfaceRole` | `INTERFACE_ROLES` member \| null |
| `syncPattern` | `SYNC_PATTERNS` member \| null — a read-only entity's |
| `identity` | field \| null — the identity field, for entities |
| `contains` | entity[] — an aggregate's: the entities and value types inside its boundary |
| `repositoryFor` | entity \| null — a repository's: the entity or aggregate it stores |
| `about` | entity \| null — an event's: the entity it is about |
| `sourcedFrom` | string \| null — a read-only entity's: the system that owns its state |
| `invariants` | `{name, predicate, enforcement, over: field[], enforcedBy: entity[]}[]` where `enforcement` is an `ENFORCEMENTS` member |
| `stateMachine` | `{field, states, transitions: {from, to, operation: entity}[]}` \| null |
| `words` | `WordEntry[]` — the words of its name and its fields' |
| `confidence` | number |

### `ModuleBlock` (a module's, and a directory's)

| Field | Type |
|---|---|
| `name`, `description` | string |
| `serviceKind` | one of `SERVICE_KINDS` \| null — what the operations written directly in it, outside any type, form together; null when it holds none |
| `boundedContextHint` | `{name, rationale}` \| null |
| `sharedKernelHint` | string \| null — for a module in a dependency cycle: why the group is inseparable, or how to split it |
| `ubiquitousLanguage` | `{term, definition}[]` — terms the model proposes, in its own words |
| `words` | `WordEntry[]` — the words of its name |
| `glossary` | `GlossaryEntry[]` — its types' senses of the words they spell, reconciled (a directory's is empty) |
| `confidence` | number |

### What the checks removed: `metadata`

| Key | Value |
|---|---|
| `checks.dropped` | list items dropped on receipt (rules, `contains`, an invariant's `over` or `enforcedBy` names, transitions) |
| `checks.nulled` | values nulled on receipt (a reference, a line, `identity`, a state machine whose field the type does not hold) |
| `checks.field.NAME` | the kinds checked in that field: `entity`, `field`, `line`, or `anchor` for `rules` |
| `checks.field.NAME.lost` | what that field lost |

A field that lost nothing writes no key (the rules' keys are written on every operation asked its rules). A prompt-3 record with no `checks.field.*` key other than the rules' lost nothing; a record of before prompt 3 had its references never checked. [`codegraph insights --id`](/docs/reference/cli/insights/) says which, in words.

### Blocks of before prompt 3

A store and its side-car keep a record of prompt 1 or 2 — no `prompt` key — until a run replaces it, and decode it to its bytes. Its blocks:

- `OperationBlock` (prompt 2): `name`, `description`, `safe`, `idempotent`, `owner` (an `OPERATION_OWNERS` member), `handlesCommand` (string \| null), `emits` (`{name, kind}[]`), `preconditions` (`{name, predicate, violationReason}[]`), `postconditions` (`{name, predicate}[]`), `invariantsEnforced` (string[]), `usesSpi` (`{name, capability}[]`), `rules` (optional, the input role `field`), `domainTerms` (string[]), `words`, `confidence`.
- `TypeBlock` (prompt 2): `name`, `description`, `concept`, `eventKind`, `interfaceRole`, `aggregateRoot` (boolean \| null), `containedIn` (string \| null), `syncPattern`, `identity`, `fields` (`{name, type, kind}[]`, `kind` a `FIELD_KINDS` member), `invariants` (`{name, predicate, enforcement}[]`), `stateMachine` (`{states, transitions}` \| null), `relatesTo` (`{name, concept}[]`), `exposes` (string[]), `dependsOn` (`{name, role}[]`), `domainTerms`, `words`, `confidence`.
- `ModuleBlock` (prompt 2): `name`, `description`, `apis` (`{name, operations}[]`), `spis` (`{name, capability}[]`), `dependsOn` (string[]), `concepts` (`{name, concept}[]`), `boundedContextHint`, `sharedKernelHint`, `ubiquitousLanguage`, `words`, `glossary`, `confidence`.

A record of prompt 1 also lacks `words` and `glossary`.

### `WordEntry` and `GlossaryEntry`

`explain` asks each unit to define the words its names spell, split as [`codegraph vocabulary`](/docs/reference/cli/vocabulary/) splits them; short words, keywords and function words (`or`, `of`, `all`) are not asked. The words are given, never chosen: on receipt an entry for a word the prompt did not list is dropped, a word given twice keeps its first entry, and `in` is restated from the split. A record explained under prompt 1, and a templated one, has no `words`.

| `WordEntry` field | Type |
|---|---|
| `word` | string — as the splitter spelled it, lowercase |
| `in` | string[] — the identifiers of this unit it appears in |
| `concern` | one of `WORD_CONCERNS` — `ambiguous` when this unit uses it in two senses |
| `sense` | string — a short label: what the word signifies here |
| `meaning` | string — one sentence in this unit's context |
| `confidence` | number, clamped to [0,1] on receipt |

A module is shown what its types said of the words they spell, heaviest first, cut at `--terms N` (default 60), and reconciles those a type defined (a word they all left undefined is not asked):

| `GlossaryEntry` field | Type |
|---|---|
| `word`, `concern`, `sense`, `meaning` | as in `WordEntry`, at the module's altitude |
| `polysemous` | boolean — its types disagree on the word; a reader counts it only when `senses` holds two senses, case and spacing aside |
| `senses` | `{in, sense}[]` — the disagreeing types and their senses, when they do |

### `Rule`

One conditional construct an operation holds itself, as the model read it ([what is asked, and what is checked](/docs/reference/cli/explain/#rules)).

| Field | Type |
|---|---|
| `name` | string — the rule as the business would say it |
| `kind` | `guard` \| `branch` \| `loop` |
| `when` | string — the predicate, in domain words |
| `inputs` | `{name, role}[]` — `role` one of `parameter`, `receiverField` (a field of the object the operation runs on), `argumentField` (a field of an object passed in), `local`, `result`, `constant`; a record of before has `field` for either field |
| `effects` | `RuleEffect[]` — what happens when the predicate holds |
| `otherwise` | `RuleEffect[]` — the else arm; empty without one |
| `token` | string — a name or literal on the deciding line |
| `at` | `{file, line}` — that line; checked against the operation's own source before the rule is stored |

A `RuleEffect` is `{kind, target, value, matched}`: `kind` one of `write`, `raise`, `return`, `call`, `emit`; `target` and `value` in the code's own names (`value` may be `null`); `matched` is `true`, `false` or `null`, written by codegraph from the operation's facts and never by the model.

## Vocabularies

Closed enums, restated as literals in `ddd.ts` with the source cited.

| Vocabulary | Members |
|---|---|
| `DOMAIN_CONCEPTS` | `boundedContext`, `module`, `interface`, `operation`, `command`, `query`, `reaction`, `entity`, `readOnlyEntity`, `aggregate`, `stateMachine`, `repository`, `event`, `valueType`, `enum`, `domainService`, `applicationService`, `infrastructureService`, `invariant`, `precondition`, `postcondition`, `agreement`, `reconciliation`, `notDomain`, `unknown` |
| `EVENT_KINDS` | `internal`, `external`, `error`, `temporal` |
| `INTERFACE_ROLES` | `API`, `SPI` |
| `SERVICE_KINDS` | `domainService`, `applicationService`, `infrastructureService`, `repository`, `notDomain` |
| `OPERATION_OWNERS` | `entity`, `aggregate`, `domainService`, `applicationService`, `infrastructureService`, `repository`, `valueType`, `unknown` — a prompt-2 record's `owner` |
| `ENFORCEMENTS` | `rejection`, `compensation`, `alert` |
| `SYNC_PATTERNS` | `synchronous-query`, `asynchronous-projection` |
| `FIELD_KINDS` | `primitive`, `valueType`, `entityReference`, `enum`, `collection`, `unknown` — a prompt-2 record's `fields` |
| `WORD_CONCERNS` | `domain`, `technical`, `ambiguous` |

## Strict structured output

Providers' strict structured-output mode requires every property to be required and no additional properties, so "optional" is expressed as `.nullable()`, never `.optional()`, and no numeric or string constraints are emitted. `confidence` is clamped on receipt rather than constrained in the schema.

One exception, by version: `words` and `glossary` arrived with prompt 2, so a record may lack them — one explained under prompt 1 decodes and re-encodes to its own bytes — while an answer may not: the schema sent to the provider requires them, and an answer without them is asked again, then recorded as a failure.

## Fingerprints

Every record carries a sha256 over what it was computed from: the prompt version (explain's, `3`; a walk's, the engine's `2`), the model slug, the level, the source slices, the comments, the signatures, a digest of the facts shown, the words its prompt asked to define (and a module's glossary words), the **fingerprints of the units it depended on**, and the ids of dependencies that had no record. Merkle-style: change one leaf's source and exactly its transitive dependents and containers change.

The explanation text is deliberately **not** hashed — a non-deterministic answer must never cascade re-runs. A re-run plans `reuse` for every unit whose members' records match; `--force` overrides. Because a missing dependency is part of the fingerprint, a dependent explained while its callee had failed or was out of scope is redone once the callee exists.

## A walk's side-car

[`codegraph walk`](/docs/reference/cli/walk/) writes the same layout — `header → i* → f* → eof` — to `<model>.N.walk.jsonl`, N the walk's name, the export of its own store `<model>.N.walk.db`. Its header's kind is `codegraph.walkRecords/1` (the definition file's kind is `codegraph.walk/1`: two formats, two kinds), it carries no `metamodel`, and it carries `walk`:

| Field | Type | Meaning |
|---|---|---|
| `walk.name` | string | the walk's name; a store or side-car is only ever read by the walk of that name |
| `walk.version` | string | the definition's `version` |
| `walk.digest` | 64-char hex | the digest of the effective definition (flags folded in, defaults applied, keys sorted): a change is reported before a run, never refused |
| `walk.answerDigest` | 64-char hex | the digest of the answer schemas as sent: a store or side-car of this name under other answer fields is refused |
| `entries` | `{count, digest}`, optional | as in explain's header: the entries that stood alone in the last run that wrote, last in the header |

Record, failure and trailer lines are the envelopes above. The `block` is the walk's own: `answer`, the fields its [definition](/docs/reference/walk-definition/#the-field-grammar) declares by name, `description`, `confidence`; it is validated against the definition's compiled schema, not against the Specy blocks below. `decode → import → export` is the identity for a walk's side-car as for explain's.

```json
{"t":"header","kind":"codegraph.walkRecords/1","walk":{"name":"risk-review","version":"1","digest":"774bdb0ad59cbffd8cfdfe3a1630842915096912f7412e35af8dcc41da11c308","answerDigest":"56e34c47a3eac0f5417be6e8d9a0fbd39a299e97897e6dc4cd6861b1d71893ef"},"generatedBy":"@codegraph/insights","promptVersion":"2","models":{"leaf":"fake/leaf","rollup":"fake/rollup"},"provider":"openrouter","depth":1,"source":{"paths":["model.jsonl"],"langs":["java"],"view":{"name":"all","filters":[]}}}
```

(A header from a test run against the deterministic fake client, its `source.paths` shortened; no live walk has been recorded for this page.)

## Templated records

A getter, setter, `equals`/`hashCode`/`toString`/`compareTo`, or a field-assigning constructor is described by a template with `origin: "template"`, `prompt: "3"`, `handles` null, no event, precondition or port, `confidence` 1, no `words` and no model call — decided from facts only: no throw site, no corpus call, `cyclomatic ≤ 1`, and at most one field touched. Anything with a `throws` fact or a corpus call is never trivial, however short.
