---
title: "domain"
weight: 9
---

Write the model and explain's answers as a Specy domain model (.domain, observed): modules, concepts, fields, operations, events, commands, each with its basis and findings.

`domain` joins two sources and keeps them apart on every line. The code model states the structure: fields and their types, containment, calls, accesses, throw sites, annotations, imports. [`explain`](/docs/reference/cli/explain/)'s answers state what each type and operation is in the domain: its concept, its name in the domain's own words, its preconditions and invariants. The command calls no model and reads no source file: it lowers what the model and the store already hold, deterministically, and writes what it could not join as a finding.

## Synopsis

```
codegraph domain [model.jsonl...] [--out FILE] [--name NAME] [--boundaries FILE] [--insights FILE] [--level <module|directory>] [--depth N] [--scope SEL] [--min-confidence X]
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
| `--insights FILE` | Explain's store to read, opened read-only. Default: <model>.insights.db beside the first model; with none, the command stops. | — |
| `--level <module\|directory>` | What a domain module is: module, a code module; directory, the directory of its files (PLAN §28.3). A model whose extractor writes no directory prints the same text at both. | `module` |
| `--depth N` | With --level directory: fold to the directory N segments below the model root; a file written higher up folds to its own directory. Absent: each file's own directory. | — |
| `--scope SEL` | Lower only the modules this selector term matches, or that hold an entity it matches: id:ID, kind:K, trait:T, lang:L, name:GLOB, module:GLOB, file:GLOB, edge:KIND[>TERM], edge-in:KIND[<TERM], and with --boundaries entry[:KIND], outbound[:KIND], rule:NAME. Repeatable: several are any of them. | — |
| `--min-confidence X` | A concept answered below this confidence (0 to 1) is lowered with the finding candidate-concept. Default: 0.5. | `0.5` |

## What it reads, what it writes

**It reads** the model (the `.jsonl` itself, never `model.db`), explain's store (`<model>.insights.db` beside the first model, or `--insights FILE`) and, when given, the boundaries file. The store is opened **read-only**: checked before it is opened, so no file appears where there was none; a store a newer codegraph wrote, or a file that is no store, is refused with the store's own words. Of the store, each record [explain](/docs/reference/cli/explain/) wrote under its current prompt (prompt 3) is read, an operation's rules with it, a directory's record too.

**It writes** the `.domain` text on stdout, or to `--out FILE`, and nothing else. stderr carries the lines below, then the summary of what was lowered and what was not, by reason. The store's bytes do not move.

## What it says on stderr

| Line | When |
|---|---|
| `insights: <store> (read-only) — <N> readings of prompt 3.` | Always: which store was read, and how many of its records the lowering reads. |
| `note: <N> records of an earlier prompt were skipped, so their units have no reading here: <M> written by a model, which an explain run would ask again, and <T> templated, which it would rewrite with no call.` | When the store holds records of an earlier prompt. A clause whose count is zero is not printed: `…: 4 templated, which an explain run would rewrite with no call.` Those units are lowered as having no answer (counted in the summary); running `explain` again brings them to the current prompt. |
| `note: --boundaries <FILE> stands <N> entries apart and the store names no entries: explain was run without this file, so those entry points have no reading of their own (the summary counts them: entry point: no reading of its own).` | When the boundaries file makes entry points units of their own (handlers written inside another function) and the store was built without it; `the store was built with <M> other entries` when it was built with another file. Nothing is said when the two agree. |
| `no insights store at <store>: explain has not run on this model, and the domain model is lowered from its answers` | Without a store: the command stops, exit `2`, and prints nothing on stdout. |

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
// beyond domain.ebnf until Specy rules (PLAN.md §31.9): the level after a context's name, opaque "…" where its type language has no word, @"…" names, and these comments.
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
| `derived` | computed from facts: a reference's cardinality, an identity an annotation marks, an operation's owner by its writes or its signature |
| `claimed` | an answer of explain's whose references passed its checks: a concept, a description, an identity, a precondition, an event. Never a fact |
| `said` | a person's file (the contexts file, not built yet) |

**The findings**, one line each, written `// FINDING: <code>: <text>` after what they are about:

| Code | Written when |
|---|---|
| `candidate-concept` | a concept answered below `--min-confidence`, or against a fact (an enum answered something else, a value with an identity annotation, a contained entity no field holds) |
| `no-identity` | an entity, aggregate or command with no answered and no annotated identity |
| `unowned-operation` | an operation written in no type that no rule gives an owner |
| `misplaced-behaviour` | an operation owned by a service writes the fields of an entity |
| `safe-disagrees` | `safe` answered where the operation or what it reaches writes; `unsafe` where nothing is written and no call leaves the corpus |
| `implied-command` | a command no type declares, implied by an entry point the boundaries file classifies |
| `implied-query` | a query no type declares, implied by an entry point |
| `implied-event` | an error event no type declares, named by an operation's answer; the text says what evidences it: the throw site on its line, or none |
| `unraised-event` | an event type no operation emits or raises |
| `unanchored-precondition` | a precondition the answer gave no line |
| `unguarded-write` | an operation writes a field an invariant is over and is not among those that enforce it |
| `unevidenced-transition` | no rule of a transition's operation writes the state field |
| `unknown-state` | an answered state is no constant of the enum its field is typed by |
| `unqualified-dependency`, `mutual-dependency` | between contexts: not written until contexts are |

**Directories.** `--level directory` makes each domain module the directory of its files, through the same fold as [`analyze --level directory`](/docs/reference/cli/analyze/); `--depth N` folds to the directory N segments below the model root. A folded module is described by its directory's own explanation when `explain` was asked the directory level; else it has none, and the summary counts it. Where the extractor writes no directory (Java, C#…) the text is the same at both levels.

## Not there yet

- **One context per model.** Every module is in one context named after the model; a contexts file a person writes, and a context map, are planned.
- **Specy's grammar does not rule the level yet.** `observed`, `opaque "…"` in a predicate or a type, `@"…"` names and the basis after `// source:` are beyond `domain.ebnf`: the header lines of the file say which. `specy validate` refuses the file until Specy adopts them.
- Reactions, temporal events, agreements, postconditions and the steps of an operation (`creates`, `sets`, service calls) are not lowered.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`2` with no store, with a `--depth` given without `--level directory`, a `--name` that is no kebab-case model name, or a `--min-confidence` outside 0 to 1. `3` when the models did not load clean; the file is written all the same.

## See also

[`explain`](/docs/reference/cli/explain/) · [`insights`](/docs/reference/cli/insights/) · [Boundaries](/docs/reference/boundaries/) · [Step 6 · Domain](/docs/discover/domain/) · [CLI conventions](/docs/reference/cli/)
