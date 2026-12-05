---
title: "insights"
weight: 9
---

Query what `explain` — or a walk, --walk N — has written: a summary, a list, one explanation, the rules the operations hold, the words and their glossary, the run ledger; --claims, every walk's answers as claims.

`insights` opens one store and nothing else: not the model (its path only says *which* store), not the side-car, no provider. It writes nothing — the store is opened as a reader, a missing one is a usage error rather than a file that appears, and one a newer codegraph wrote, or a SQLite file that is not a store, is named and left alone. One question per invocation.

## Synopsis

```
codegraph insights [model.jsonl] [--store FILE] [--walk N] [--id ID] [--level <operation|type|module|directory>] [--concept NAME] [--min-confidence X] [--max-confidence X] [--limit N] [--word WORD] [--glossary MODULE_ID] [--polysemy] [--concerns] [--rules] [--kind <guard|branch|loop>] [--unmatched] [--failures] [--runs] [--claims] [--json]
```

## Arguments

| Argument | Meaning | Default |
|---|---|---|
| `<model.jsonl>` | The model whose insights store (`<model>.insights.db`, beside it) to read. The model itself is not opened. | `<current-dir>-codegraph.jsonl` |

## Options

| Option | Meaning | Default |
|---|---|---|
| `--store FILE` | Read this store instead of the one beside the model (explain --out FILE puts it at FILE with .db for .jsonl) — explain's or a walk's, as its header says, unless --walk names whose it must be. | — |
| `--walk N` | Read the store of the walk N (`<model>.N.walk.db`, beside the model) instead of explain's: its answers and fields, listed and shown as they are; a concept or words, which only explain asks for, are none. `explain` is the default. | `explain` |
| `--id ID` | Print ONE explanation in full — envelope with the record's prompt, what the checks removed on receipt, description, block — for this entity id, exactly as the model renders it. A prompt-3 block is printed field by field, a reference as its id; a record of before prompt 3 prints its block as JSON. An id that failed is answered with the reason (exit 3). | — |
| `--level <operation\|type\|module\|directory>` | List the records of one level. `directory` lists the directories a run that named the level asked ([directories](/docs/reference/cli/explain/#directories)); the summary counts them, `, N directories`, only when the store holds one. | — |
| `--concept NAME` | List the TYPES the model classified as this domain concept (aggregate, entity, valueType, repository…). | — |
| `--min-confidence X` | List records whose confidence is at least this (0 to 1). | — |
| `--max-confidence X` | List records whose confidence is at most this — what deserves a second look. | — |
| `--limit N` | Stop a list after N rows (side-car order: operations, types, modules, directories, by id). | — |
| `--word WORD` | List every explained entity whose names spell this word (split as 'codegraph vocabulary' splits names: lowercase), by module: the module's glossary entry, then the module, its types, its operations — each with the concern, confidence and sense the model gave the word there, and the identifiers it is in. One index lookup. | — |
| `--glossary MODULE_ID` | Print a module's glossary whole: each word its types spell, with the concern, sense and meaning the module reconciled from them, and the types' own senses where they disagree. | — |
| `--polysemy` | List the words a module flagged as meaning different things to its types, and the words two modules' glossaries define differently: every module's entry, side by side, the most senses first. | — |
| `--concerns` | Per module: how many distinct words its records define, and how many the model judged domain, technical, ambiguous. | — |
| `--rules` | List every rule explain's operations hold, one line each: the operation, the line that decides it, its kind, its name, its predicate, its effects and its else arm — each effect marked [matched] (the operation's facts hold that write, raise or call), [unmatched] (they could have and do not) or [unchecked] (no fact could say). A rule is a judgement, never a fact. [Rules](#rules). | — |
| `--kind <guard\|branch\|loop>` | With --rules: keep the rules of one kind. | — |
| `--unmatched` | With --rules: keep the rules one of whose effects, in either arm, the facts could have held and do not — what to read first. | — |
| `--failures` | List the units still owed an explanation, with the reason each one failed. | — |
| `--runs` | Print the run ledger, oldest first: when, which models, what each run explained and spent. | — |
| `--claims` | Print every walk's answers beside the model as CLAIMS (every `<model>.N.walk.db`; not explain's store): per entity, each declared field with its walk, the walk's version and definition digest, the model that answered and the confidence, and what a checked field (anchor, entity) lost. With `--id`, one entity's; `--json` is a `codegraph.claims/1` document. A claim is a judgement, never a fact. | — |
| `--json` | Print the same information as a machine-readable JSON object on stdout. | — |
| `-h, --help` | Show this help. | — |

## Which store

| Flags | Store read | Read as |
|---|---|---|
| none, or `--walk explain` | `<model>.insights.db` | explain's |
| `--walk N` | `<model>.N.walk.db` | the walk N's; another walk's store at that path is refused |
| `--store FILE` | FILE | whichever walk its header names (explain's for an explain store) |
| `--store FILE --walk N` | FILE | the walk N's; refused if FILE is another walk's, explain's included |

A refused store is named, with both walks, and left untouched; the exit code is `2`.

## One explanation, and the two prompts

A store holds records of prompt 3 and records of before it (prompt 1 or 2) until an `explain` run replaces the old ones. `--id` prints a prompt-3 record field by field — a reference as its id, the key to paste into another `--id` (`insights` opens no model to name it) — and says what the checks [removed on receipt](/docs/reference/cli/explain/#prompt-3-what-a-block-holds):

```console
$ codegraph insights model.jsonl --id 'java:com.acme.order/StockGuard.ensure(int)'
java:com.acme.order/StockGuard.ensure(int)
  operation (method) · confidence 0.85 · prompt 3
  com/acme/order/StockGuard.java · llm · hand/written
  checks: 1 removed on receipt: handles 1 (entity)

Refuses a negative quantity, then checks the stock.

name: Ensure the stock
safe: yes · idempotent: yes
handles: none
emits:
  - Basket empty · error · java:com.acme.order/EmptyBasketException · line 13
preconditions:
  - Quantity is not negative: quantity >= 0 · refused: negative quantity · line 12
uses SPI: none
rules:
  - guard: A negative quantity is refused · com/acme/order/StockGuard.java:12
    when the quantity is below zero; reads quantity (parameter)
    then raise EmptyBasketException "negative quantity" [matched]
words:
  - ensure (technical, 0.80): guard — To make sure a condition holds before going on.
```

```console
$ codegraph insights model.jsonl --id java:com.acme.order/Order
java:com.acme.order/Order
  type (class) · aggregate · confidence 0.70 · prompt 3
  com/acme/order/Order.java · llm · hand/written
  checks: 1 removed on receipt: contains 1 (entity)

A customer order, priced per channel, with a trail of what happened to it.

name: Order
identity: none
contains: java:com.acme.order/Money
repository for: none
about: none
invariants:
  - At most MAX_LINES lines (rejection): the order holds no more than MAX_LINES lines · over MAX_LINES, trail · enforced by java:com.acme.order/Order.discount(int)
state machine: on channel: WEB, SHOP
  - WEB → SHOP by java:com.acme.order/Order.channel()
words: none
```

A record of before prints its block as JSON, as it always did, its prompt and its unchecked references said:

```console
$ codegraph insights model.jsonl --id java:com.acme.order/Money | head -4
java:com.acme.order/Money
  type (class) · valueType · confidence 0.75 · prompt 2
  com/acme/order/Money.java · llm · hand/written
  checks: none — explained under prompt 2, before references were checked; 'codegraph explain' replaces it
```

(A scratch store over `fixtures/java`, its records written by hand and imported with `explain --import`: no model was called.) `checks:` reads `nothing removed on receipt` on a prompt-3 record that lost nothing, and `none — templated, no model answered` on a template. The summary counts the records per prompt, `prompts: 3 records of prompt 3, 1 from before it — 'codegraph explain' replaces it` (`prompts` in `--json`); it does not plan, it reads no model. A list labels an operation by what it `handles`, else `safe` or `unsafe`, and a record of before by its `owned by …`; a type by its concept, a module by its context hint.

## On a walk's store

A walk's records are read as they are stored, whatever answer fields its definition declares today — the reader holds no definition. The summary names the walk, its version and the first twelve characters of its definition digest; a list prints `id`, level, confidence and the description's first line (there is no concept column); `--id` prints the block field by field, in stored order — `answer:` first, `description:` last, a list one `- item` per line, and `—` for `null`, `""`, `[]` and `{}`; `--failures` and `--runs` read as on explain's store, in the walk's words.

`--concept`, `--word`, `--glossary`, `--polysemy`, `--concerns` and `--rules` ask for what only explain writes (a walk's own field named `rules` is read with `--id` and `--claims`). On a walk's store they answer **none**: exit `0`, nothing on stdout, the reason on stderr — and under `--json` one document of kind `codegraph.insightsNone/1` — rather than an empty list a reader could take for "no such concept".

```console
$ codegraph insights model.jsonl --walk risk-review --concept aggregate
none: a walk's blocks carry no concept — the walk "risk-review" answers its own fields; explain's concepts are read by 'codegraph insights --concept …' without --walk.
$ codegraph insights model.jsonl --walk risk-review --word order --json
{"kind":"codegraph.insightsNone/1","walk":"risk-review","asked":"--word","none":"a walk's blocks carry no words"}
```

A walk that has not run yet has no store:

```console
$ codegraph insights fixtures/java/expected/model.jsonl --walk audit
codegraph: no store of the walk "audit" at fixtures/java/expected/model.audit.walk.db
'codegraph walk <model.jsonl> --name audit' (or a --walk FILE naming it) creates it. Pass --store FILE if it is elsewhere.
```

## Rules

`--rules` lists the [rules](/docs/reference/cli/explain/#rules) explain asked of each operation, from explain's store. One tab-separated line per rule, in side-car order then in the order the operation holds them: the operation's id, `file:line`, the kind, the name, the predicate, the effects, and the else arm (`else: …`, an empty cell without one). An answer's tab or newline is written as a space, so a line is always seven cells.

```console
$ codegraph insights model.jsonl --rules
java:com.acme.order/Order.place()	src/Order.java:12	guard	An empty order is refused	the order has no line	raise EmptyOrder "empty" [matched]	
java:com.acme.order/Order.place()	src/Order.java:20	branch	Loyal customers get a discount	the customer is loyal	write total = total * 0.9 [matched]	else: write this.count = 0 [unmatched]
java:com.acme.order/Order.settle()	src/Order.java:31	loop	Every line is billed	for each line of the order	call ledger.post [unchecked]; return sum [unchecked]	
3 rules in 2 operations (1 guard, 1 branch, 1 loop); 3 operations were asked, 1 holds none.
  [matched]: the operation's facts hold that write, raise or call
  [unmatched]: they could have and do not — an extractor may have missed the site, the rule is not thereby wrong
  [unchecked]: no fact could say (a return, an emit, a language whose extractor writes no such edge, a call into unresolved code)
note: 1 operation was explained without its rules (before rules were asked, or with --no-rules): 'codegraph explain' asks it again.
```

The rules are on stdout; the count, the legend and the note are on stderr, where a pipe does not read them.

| Mark | The effect's `matched` | Meaning |
|---|---|---|
| `[matched]` | `true` | the operation's facts hold it: a write to that field, a throw of that type, a call to that callee |
| `[unmatched]` | `false` | the language's extractor writes such sites and none matches |
| `[unchecked]` | `null` | no fact could say: a `return`, an `emit`, a local or a parameter, a call into an external type, a language whose extractor writes no such edge |

`[unmatched]` is a reason to read the source, not a verdict: an extractor may have missed the site. `--unmatched` keeps the rules with one such effect, in either arm; `--kind` keeps one kind; the two combine. A question that matches nothing prints nothing and says `no rule matches.` on stderr.

Three states of an operation, kept apart:

- **asked, with rules** — listed;
- **asked, none found** — its record holds `rules: []`; counted in *N operations were asked, K hold none*;
- **not asked** — its record holds no `rules` key: a templated member (never counted: no model judged it), or an operation a model explained before rules were asked or with `--no-rules`. The note, the summary (`N operations explained without their rules …`) and `--id` on such a record (`rules: not asked — …`) say so: a default `codegraph explain` asks them again.

The summary adds `rules: R held by K of the N operations asked` once an operation was asked. `--id` on an operation prints its rules with the rest of its block, each effect with its `matched`.

`--rules --json` is one `codegraph.insightsRules/1` document: `operations` (each `id`, `name`, `file`, `model` and its `rules` as stored, filtered as asked), `counts` over what is listed (`operations`, `rules`, `byKind`, `effects` by `matched`, `unmatched`, `unchecked`), and — whatever the filter — `asked`, `holding` (the asked operations with at least one rule) and `withoutRules`. The summary's JSON carries `rules: { rules, operations, asked, withoutRules }`.

## Claims

`--claims` reads every walk's store beside the model — each `<model>.N.walk.db` whose `N` is a walk name, as the walk `N`'s — and nothing else: not explain's `<model>.insights.db` (its Specy blocks are explanations, not claims), not the model, not a side-car. Each store is opened as a reader; one that is another walk's, older than this build or not a store refuses the whole answer, named, with exit `2` — a consumer never takes a partial list for the whole. `--id ID` keeps one entity's claims; it does not combine with `--walk`, `--store` or another question.

A **claim** is one declared answer field of one record — never the block's own `answer`, `description` or `confidence`. A field the walk checked ([anchor or entity](/docs/reference/walk-definition/#checked-fields-anchor-and-entity)) says so, with what the check removed:

```console
$ codegraph insights model.jsonl --claims --id 'java:com.acme.order/Order'
claims: 4 claims from 2 walks beside model.jsonl (process-state v3, definition 3f2a…; risk v1, definition 9c41…) — what a model answered, never a fact
java:com.acme.order/Order (type class)
  process-state v3 · opus · confidence 0.80
    keys: [{"at":{"file":"src/Order.java","line":12},"key":"lines"}]  [checked: anchor; 1 dropped]
    owner: —  [checked: entity; nulled]
    shape: record
  risk v1 · sonnet · confidence 0.90
    level: —
```

`--json` prints one `codegraph.claims/1` document: `kind`, `model`, `id` (or `null`), `walks` (by name: `name`, `version`, `digest`, `answerDigest`, `store`, `models`, `provider`, `records`) and `claims`, flat, by entity then walk then field order, each with every key present: `entity`, `level`, `kind`, `name`, `file`, `walk`, `version`, `digest`, `model`, `confidence`, `field`, `value`, `checked` (`null`, or `{ "kinds": ["anchor"], "lost": 1 }`). A passed check proves that the line was shown and holds the name, never that it means what the claim says; no command writes a claim into `model.jsonl`.

## JSON output

`--json` makes each answer one kind-tagged document: `codegraph.insightsSummary/1` (on a walk's store with `walk` right after `kind`), `…List/1`, `…Word/1`, `…Glossary/1`, `…Polysemy/1`, `…Concerns/1`, `…Rules/1`, `…Failures/1`, `…Runs/1`, `codegraph.claims/1` (`--claims`), and `codegraph.insightsNone/1` for a question a walk's store cannot answer. `--id --json` is the record exactly as the side-car carries it.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`3` when `--id` names a unit that was asked for and failed: the answer is its reason. An id the store has never heard of, a missing store and a refused store are usage errors (`2`).

## See also

[`explain`](/docs/reference/cli/explain/) · [`walk`](/docs/reference/cli/walk/) · [insights.jsonl](/docs/reference/artifacts/insights-jsonl/) · [CLI conventions](/docs/reference/cli/)
