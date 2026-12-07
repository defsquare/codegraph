---
title: "domain"
weight: 9
---

Write the model and explain's answers as a Specy domain model (.domain, observed): modules, concepts, fields, operations, events, commands, each with its basis and findings. `domain contexts`: a model proposes the contexts file, in one call.

`domain` joins two sources and keeps them apart on every line. The code model states the structure: fields and their types, containment, calls, accesses, throw sites, annotations, imports. [`explain`](/docs/reference/cli/explain/)'s answers state what each type and operation is in the domain: its concept, its name in the domain's own words, its preconditions and invariants. The command calls no model and reads no source file: it lowers what the model and the store already hold, deterministically, and writes what it could not join as a finding.

## Synopsis

```
codegraph domain [model.jsonl...] [--out FILE] [--name NAME] [--boundaries FILE] [--pages FILE] [--contexts FILE] [--insights FILE] [--level <module|directory>] [--depth N] [--scope SEL] [--min-confidence X]
codegraph domain contexts [model.jsonl] [--out FILE] [--insights FILE] [--level <module|directory>] [--depth N] [--estimate | --dry-run] [--yes] [--provider P] [--model SLUG] [--json]
```

## Arguments

| Argument | Meaning | Default |
|---|---|---|
| `<model.jsonl...>` | One or more model.jsonl paths, loaded together as ONE union (decision 5). With no path, the model the extractor writes in this directory. | `<current-dir>-codegraph.jsonl` |

## Options

| Option | Meaning | Default |
|---|---|---|
| `--out FILE` | Write the .domain text to this file instead of stdout. | — |
| `--name NAME` | The model's name, kebab-case, from which the context takes its own (order-service: context OrderService). Default: the last segment of the first model's root, made kebab-case. | — |
| `--boundaries FILE` | A codegraph.boundaries/1 file (or an M23 stack table such as plugin/references/stacks/spring.json): its inbound commands, requests and queries with no command type give implied commands and queries, and its entries are set against the store's stamp. Without it, only the types and the answers speak. | — |
| `--pages FILE` | Write the [page entries](#page-entries) to this file, a `codegraph.pages/1` JSON document: each entry point the boundaries file's `inbound.pages` recognises, what recognised it and what the lowering made of it. Needs `--boundaries`. | — |
| `--contexts FILE` | A [codegraph.contexts/1 file](/docs/reference/contexts/): the modules of each bounded context (boundaries patterns), the map's patterns, the organization and its subdomains. A module two contexts name refuses the file; the modules none names go into one context named after the model. Without it, one context named after the model holds every module. | — |
| `--insights FILE` | Explain's store to read, opened read-only. Default: <model>.insights.db beside the first model; with none, the command stops. | — |
| `--level <module\|directory>` | What a domain module is: module, a code module; directory, the directory of its files (PLAN §28.3). A model whose extractor writes no directory prints the same text at both. | `module` |
| `--depth N` | With --level directory: fold to the directory N segments below the model root; a file written higher up folds to its own directory. Absent: each file's own directory. | — |
| `--scope SEL` | Lower only the modules this selector term matches, or that hold an entity it matches: id:ID, kind:K, trait:T, lang:L, name:GLOB, module:GLOB, file:GLOB, edge:KIND[>TERM], edge-in:KIND[<TERM], and with --boundaries entry[:KIND], outbound[:KIND], rule:NAME. Repeatable: several are any of them. | — |
| `--min-confidence X` | A concept answered below this confidence (0 to 1) is lowered with the finding candidate-concept. Default: 0.5. | `0.5` |

## What it reads, what it writes

**It reads** the model (the `.jsonl` itself, never `model.db`), explain's store (`<model>.insights.db` beside the first model, or `--insights FILE`) and, when given, the boundaries file and the contexts file, each checked before the model is read. The store is opened **read-only**: checked before it is opened, so no file appears where there was none; a store a newer codegraph wrote, or a file that is no store, is refused with the store's own words. Of the store, each record [explain](/docs/reference/cli/explain/) wrote under its current prompt (prompt 3) is read, an operation's rules with it, a directory's record too.

**It writes** the `.domain` text on stdout, or to `--out FILE`, and nothing else. stderr carries the lines below, then the summary of what was lowered and what was not, by reason. The store's bytes do not move.

## What it says on stderr

| Line | When |
|---|---|
| `insights: <store> (read-only) — <N> readings of prompt 3.` | Always: which store was read, and how many of its records the lowering reads. |
| `note: <N> records of an earlier prompt were skipped, so their units have no reading here: <M> written by a model, which an explain run would ask again, and <T> templated, which it would rewrite with no call.` | When the store holds records of an earlier prompt. A clause whose count is zero is not printed: `…: 4 templated, which an explain run would rewrite with no call.` Those units are lowered as having no answer (counted in the summary); running `explain` again brings them to the current prompt. |
| `note: --boundaries <FILE> stands <N> entries apart and the store names no entries: explain was run without this file, so those entry points have no reading of their own (the summary counts them: entry point: no reading of its own).` | When the boundaries file makes entry points units of their own (handlers written inside another function) and the store was built without it; `the store was built with <M> other entries` when it was built with another file. Nothing is said when the two agree. |
| `no insights store at <store>: explain has not run on this model, and the domain model is lowered from its answers` | Without a store: the command stops, exit `2`, and prints nothing on stdout. |
| `contexts file: <N> map entries (positions: <D> declared, <V> derived, <S> said: …), <U> dependencies with no entry.` | With `--contexts`, in the summary; then the modules no context names (and the context, named after the model, that holds them), the contexts and patterns that match no module, the contexts that model no subdomain. |
| `--contexts <FILE>: <N> faults` | A faulty file, every fault on a line of its own with its path, or a module two contexts name: exit `2`. |

## Example

The Java fixture, with a store holding its hand-written readings (`fixtures/java/readings.json`) as explain's records (as the command's own tests build it, imported with `codegraph explain model.jsonl --import FILE --yes`):

```console
$ codegraph domain model.jsonl --out model.domain
insights: model.insights.db (read-only) — 79 readings of prompt 3.
lowered: 1 context, 2 modules (0 dependencies), elements: 1 enum, 2 value, 2 entity, 1 aggregate, 1 error event, 1 domain service, 1 application service, 1 infrastructure service, 1 repository, 1 api interface.
structure: 8 fields (1 opaque), 1 reference, 1 answered and 0 annotated identities, 1 contained entity, 3 enum values.
behaviour: 30 operations (owners: 30 by rule 1, 0 by rule 2, 0 by rule 3, 0 by rule 4), 1 precondition, 1 emits, 1 invariant, 0 state machines.
implied: 0 commands, 0 queries, 0 error events, 0 services formed by a module.
findings written: 2 candidate-concept, 2 no-identity.
not lowered — type answered notDomain: 4
not lowered — type answered unknown: 2
not lowered — operation: templated accessor: 9
not lowered — operation: written in a type not lowered: 15
…
```

Trimmed: the summary lists every reason with a count. An excerpt of `model.domain` — the head of the file, then a service whose operation's precondition is joined to the throw site on its line:

```
// A domain model lowered by codegraph from a code graph and explain's readings (observed, PLAN.md §31.7).
// basis, after each anchor: declared, a fact of the code model; derived, computed from facts; claimed, an answer whose references passed their checks; said, a person's file.
// written at Specy's observed conformance level, which adds: the level word after a context's name and shortname, opaque "..." where the code holds no word of the type or expression language, @"..." names, and the source, basis and finding comments.
// contexts: no contexts file was given, so one context, named after the model, holds every module.
// a concept answered below confidence 0.5 is written with the finding candidate-concept.
// not lowered: reactions, temporal events, agreements, postconditions, resolves/creates/sets/service calls (PLAN.md §31.15).

context Src observed {
  // basis: derived

  module @"com.acme.order" :: "Orders, baskets and money, and the services that bill, guard and notify around them." {
    // basis: declared
    // description: claimed

    enum Channel :: "Where an order came from: the web, the phone or a store." {
      // source: com/acme/order/Channel.java:4-13 declared
      // description: claimed
      WEB
        // source: com/acme/order/Channel.java:5-5 declared
…
    domain service StockGuard :: "Refuses a quantity before stock is taken." {
      // source: com/acme/order/StockGuard.java:9-24 claimed
      // FINDING: candidate-concept: answered domainService with confidence 0.45, below 0.5
      operations {
…
        ensure(quantity : int) :: "Refuses a negative quantity, then has the quantity checked, rethrowing its refusal." {
          // source: com/acme/order/StockGuard.java:11-20 declared
          // description: claimed
          safe idempotent
            // source: com/acme/order/StockGuard.java:11-20 claimed
          precondition quantityNotNegative { opaque "the quantity is zero or more" } rejects "negative quantity" raising EmptyBasketException
            // source: com/acme/order/StockGuard.java:13-13 claimed
          emits EmptyBasketException
            // source: com/acme/order/StockGuard.java:13-13 claimed
        }
```

## Reading the file

**Observed.** The file is at an `observed` level: what the code and the answers hold, and nothing invented to satisfy the grammar. A clause the strict grammar requires and the lowering cannot state (an entity's identity, a query's `reads-from`) is left out and said by a finding or counted. It is the starting point a person, or Specy's `domain-extract-from-code` skill, tightens into a strict model with a domain expert: confirm or correct each `claimed` element, resolve each finding, and write each `opaque "…"` predicate as an expression.

**The basis.** Every element and clause is followed by `// source: file:lines <basis>`, or `// basis: <basis>` where the model anchors nothing (a Java package):

| Basis | Means |
|---|---|
| `declared` | a fact of the code model: a field, an enum value, an operation written in its type, an import |
| `derived` | computed from facts: a reference's cardinality, an identity an annotation marks, an operation's owner by its writes or its signature, a command or query named after its entry point's operation |
| `claimed` | an answer of explain's whose references passed its checks: a concept, a description, an identity, a precondition, an event. Never a fact |
| `said` | a person's file: the contexts file's contexts, subdomains and map patterns; a map entry no import places |

**The findings**, one line each, written `// FINDING: <code>: <text>` after what they are about:

| Code | Written when |
|---|---|
| `candidate-concept` | a concept answered below `--min-confidence`, or against a fact (an enum answered something else, a value with an identity annotation, a contained entity no field holds) |
| `no-identity` | an entity, aggregate or command with no answered and no annotated identity |
| `unowned-operation` | an operation written in no type that no rule gives an owner |
| `misplaced-behaviour` | an operation owned by a service writes the fields of an entity |
| `safe-disagrees` | `safe` answered where the operation or what it reaches writes; `unsafe` where nothing is written and no call leaves the corpus |
| `implied-command` | a command no type declares, implied by an entry point the boundaries file classifies; named by the entry's answer (`claimed`), or, where the answer names none, after the operation's own code name (`derived`) |
| `implied-query` | a query no type declares, implied by an entry point; named as an implied command is |
| `implied-event` | an error event no type declares, named by an operation's answer; the text says what evidences it: the throw site on its line, or none |
| `unraised-event` | an event type no operation emits or raises |
| `unanchored-precondition` | a precondition the answer gave no line |
| `unguarded-write` | an operation writes a field an invariant is over and is not among those that enforce it |
| `unevidenced-transition` | no rule of a transition's operation writes the state field |
| `unknown-state` | an answered state is no constant of the enum its field is typed by |
| `unqualified-dependency` | with `--contexts`: one context imports another and the file states no pattern for the two |
| `mutual-dependency` | with `--contexts`: two contexts import each other, so the imports tell no position |

**Commands and queries from the entry points.** With `--boundaries`, each inbound command, request or query that handles no command type implies a `command` (an inbound request whose reach writes) or a `query` (one whose reach writes nothing), its fields the entry's parameters. Its name is the one the entry's answer gives in `handles`. Explain asks `handles` of command handlers only, so a read endpoint usually answers none: the element is then named after the operation's own code name (`query @"showOwner"`), `derived`, never a name made up. Two entries of one code name, or a code name another element holds, are printed qualified by their type (`@"OwnerController.processCreationForm"`), then their module; one that qualification does not set apart (two overloads of one type) is counted, not printed. The summary's `implied:` line says how many were named by the answer and how many after their operation.

### Page entries

A handler that answers a person with a page is the application's, not an operation of the domain. Where the boundaries file names what tells one ([`inbound.pages`](/docs/reference/boundaries/#pages-entries-that-answer-a-person)), such an entry is treated apart:

- **It implies no query.** The summary counts it under `entry point: answers with a page and writes nothing, no query implied`.
- **It implies a command only where it holds the write itself:** a write written in the entry's own type, or, for a function, in its own module. The command's `implied-command` finding then says `a page handler (…) that holds the write itself`: the use case is written in the interface. Where the write is another type's operation, the text already holds it as that element's, and nothing is implied: `entry point: answers with a page, no write in its own type or module`.
- **A call to a store is a write only where the file says so**, with an `outbound` rule and an `effects` rule (Spring Data: `save*` is a `write`). Without one, a handler that only calls `save` holds no write the model can see.

The entry stays an operation of the service that owns it. The summary prints `page entries: N (…)` by outcome, and `--pages FILE` writes the list, which the text never holds:

```json
{
  "kind": "codegraph.pages/1",
  "model": "petclinic",
  "boundaries": "spring.boundaries.json",
  "pages": [
    { "entry": "java:…/OwnerController.initCreationForm()", "label": "OwnerController.initCreationForm", "file": "…/OwnerController.java", "line": 73,
      "stimulus": "inbound query", "rule": "inbound.pages.annotations:Controller", "evidence": "@Controller", "outcome": "no query" }
  ]
}
```

`outcome` is one of `command`, `no query`, `no write of its own`, `declared command` (it handles a command a type declares), `name taken`, `no reading`, `no operation`.

**Types.** A TypeScript `Promise<T>` is printed as `T` wherever it is written (a field, a parameter, a return): asynchrony is no domain fact. `Promise<void>` returns nothing, as `void` does. The summary counts the types printed without their wrapper. Other languages' wrappers (`CompletableFuture`, `Task`) are printed as the code writes them.

**Directories.** `--level directory` makes each domain module the directory of its files, through the same fold as [`analyze --level directory`](/docs/reference/cli/analyze/); `--depth N` folds to the directory N segments below the model root. A folded module is described by its directory's own explanation when `explain` was asked the directory level; else it has none, and the summary counts it. Where the extractor writes no directory (Java, C#…) the text is the same at both levels.

## Contexts

`--contexts FILE` splits the modules into the bounded contexts a [contexts file](/docs/reference/contexts/) names: each module in exactly one, the rest in one more named after the model. With an `organization`, the text is one `organization` block holding the `subdomain`s, then each `context Name (SHORT) observed` with its `models` and its `map`. A map entry's **pattern** is the file's (`said`); its **position** is the code's: the context whose modules import the other's is downstream, so `downstream Pricing : ACL` is printed in Ordering whichever the file writes first, its evidence the first import. The TypeScript fixture, `--contexts fixtures/typescript/contexts.json`:

```
organization Acme {
  // basis: said
  subdomain OrderTaking core
    // basis: said
  subdomain PriceSetting supporting
    // basis: said

  context Ordering (ORD) observed {
    // basis: said
    models OrderTaking
    map {
      downstream Pricing : ACL
        // source: packages/order/src/order.ts:1-1 declared
        // pattern: said
    }
…
```

An import between two contexts leaves the modules' `depends on`: the map holds it.

## domain contexts

`codegraph domain contexts [model.jsonl]` has a model write the contexts file in **one call**, as [`boundaries propose`](/docs/reference/cli/boundaries/) writes a boundaries file. What the model is shown is what `domain` already holds: the modules it prints (at `--level`), their descriptions and their bounded-context and shared-kernel hints from explain's store (read-only, required), the imports between them, and the words two modules use in two senses (`insights --polysemy`'s).

| Option | Meaning | Default |
|---|---|---|
| `--out FILE` | The contexts file to write. A file a person wrote or edited is never replaced: the proposal goes beside it as `FILE.proposed`, and the diff is on stdout. | `<model>.contexts.json` |
| `--estimate` | Print the call and the token volume it would move, and make no call. | — |
| `--dry-run` | Print the prompt as it would be sent, and make no call. | — |
| `--yes` | Skip the `[y/N]` question; required without a terminal. | — |
| `--provider`, `--claude-path`, `--model`, `--price-in`, `--price-out` | As [`explain`](/docs/reference/cli/explain/)'s. | `auto` |
| `--max-tokens N` | Cap on the tokens the answer may use. Omitted, none: `explain`'s per-unit default does not apply to this single call. | — |
| `--json` | The estimate, the plan or the outcome as one JSON object on stdout. | — |

The lowering's own flags (`--boundaries`, `--pages`, `--contexts`, `--scope`, `--min-confidence`) are refused here, and the proposal's on `domain`.

```console
$ codegraph domain contexts model.jsonl --estimate --price-in 0.10 --price-out 0.60
domain contexts: 1 model call; writes model.contexts.json
  census: 13 modules (1 bounded-context hint), 12 imports between them, 0 words in two senses
  model: openai/gpt-5.6-luna (openrouter)

    input tokens  output tokens
           1 194          1 500

  cost at $0.1/M in, $0.6/M out: $0.0010
  input ≈ system, census and schema at 4 characters per token; output ≈ 1500, assumed, not measured.
```

**Checked on receipt.** A pattern that names a module the model does not hold, or matches nothing, is dropped; of two patterns that name one module, the broader is dropped and the narrower kept; a context left with no pattern goes, and the map and subdomain entries that named it; a shortname that is no identifier is left out. Each is listed on stderr with its reason. The file that remains parses and lowers with no fault, or nothing is written. Read it, edit it, then pass it to `domain --contexts`.

## Not there yet

- **Specy reads it from its parser 2.2.0 on.** The file is written at Specy's `observed` conformance level (`observed`, `opaque "…"` in a predicate or a type, `@"…"` names, the basis after `// source:`): from Specy's parser 2.2.0, `specy validate FILE` prints `OK, N finding(s)`, counting the findings it recomputes, not the `// FINDING:` lines the file writes; an older Specy refuses the word `observed`.
- Reactions, temporal events, agreements, postconditions and the steps of an operation (`creates`, `sets`, service calls) are not lowered.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`2` with no store, with a `--depth` given without `--level directory`, a `--name` that is no kebab-case model name, a `--min-confidence` outside 0 to 1, a faulty contexts file or one that puts a module in two contexts; for `domain contexts`, without a provider configured, or without `--yes` and no terminal. `3` when the models did not load clean; the file is written all the same.

## See also

[`explain`](/docs/reference/cli/explain/) · [`insights`](/docs/reference/cli/insights/) · [Boundaries](/docs/reference/boundaries/) · [Contexts](/docs/reference/contexts/) · [Step 6 · Domain](/docs/discover/domain/) · [CLI conventions](/docs/reference/cli/)
