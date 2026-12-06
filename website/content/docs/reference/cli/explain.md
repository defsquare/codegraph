---
title: "explain"
weight: 9
---

Explain every operation, type and module with an LLM, bottom-up, into a side-car.

## Synopsis

```
codegraph explain [model.jsonl...] [--src DIR] [--out FILE] [--provider <auto|openrouter|cloudflare|claude-code>] [--claude-path FILE] [--model SLUG] [--rollup-model SLUG] [--depth N] [--max-calls N] [--max-tokens N] [--concurrency N] [--max-lines N] [--no-directories] [--max-scc N] [--terms N] [--no-rules] [--scope IDS] [--include SEL] [--exclude SEL] [--levels LEVELS] [--closure <none|dependencies|containers|all>] [--roots SEL|entries|sources] [--max-depth N] [--via <facts|candidates|dispatch>] [--boundaries FILE] [--no-boundaries] [--insights FILE] [--instructions TEXT|@FILE] [--walk FILE] [--framework <spring>] [--internal-only] [--declared-only] [--no-cache] [--dry-run] [--estimate] [--price-in USD] [--price-out USD] [--force] [--retry-failed] [--export] [--import FILE] [--yes] [--json]
```

## Arguments

| Argument | Meaning | Default |
|---|---|---|
| `<model.jsonl...>` | One or more model.jsonl paths, loaded together as ONE union (decision 5). With no path, the model the extractor writes in this directory. | `<current-dir>-codegraph.jsonl` |

## Options

| Option | Meaning | Default |
|---|---|---|
| `--src DIR` | The source root the model's anchors are relative to. Defaults to the model's own `root`, resolved against the current directory. | — |
| `--out FILE` | The side-car to write (and to resume from). Defaults to <model>.insights.jsonl. | — |
| `--provider <auto\|openrouter\|cloudflare\|claude-code>` | Where the model calls go: openrouter (OPENROUTER_API_KEY), cloudflare — Cloudflare AI Gateway's REST API (CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID, optional CLOUDFLARE_AI_GATEWAY_ID) — or claude-code, the local Claude Code CLI in headless mode (`claude -p`, Sonnet by default, no key). auto picks whichever is configured; with several, OpenRouter, then Cloudflare, then Claude Code. | `auto` |
| `--claude-path FILE` | The Claude Code binary. Under `--provider auto` it implies claude-code; with openrouter or cloudflare it is an error. Otherwise CLAUDE_CODE_PATH, then `claude` on PATH, then the known install locations; a path that does not exist is an error, never a fall-through. | — |
| `--model SLUG` | Model slug for operations (the leaves). Defaults per provider: `openai/gpt-5.6-luna` (author/model form) on openrouter and cloudflare, `sonnet` on claude-code — an alias Claude Code resolves to the latest Sonnet, so a full id such as `claude-sonnet-5-5` pins the fingerprint. | per provider |
| `--rollup-model SLUG` | Model slug for types and modules; defaults to --model. | — |
| `--depth N` | How many levels of dependency explanations a prompt carries. | `1` |
| `--max-calls N` | Stop planning model calls after this many; what runs is a dependency-consistent prefix. | — |
| `--concurrency N` | Model calls in flight at once. | `4` |
| `--max-lines N` | Source lines shown per unit before the middle is elided. | `200` |
| `--no-directories` | Do not show each prompt the directories above its unit (`context.directories: false`). Shown by default: adding or renaming a file then asks again every unit written below its directory. See [directories](#directories). | shown |
| `--max-scc N` | Members of a dependency cycle explained in one call; larger cycles are chunked. | `12` |
| `--terms N` | Words a module's glossary reconciles: the heaviest N its types define. | `60` |
| `--no-rules` | Do not ask an operation the rules it holds (`answer.rules: false`): the question as it was before rules were asked. Asked by default: each branch, loop and guard as a predicate over its inputs with its effects. A store explained before then asks its operations again, and nothing above them. [Rules](#rules). | — |
| `--scope IDS` | Comma-separated module or type ids: explain only units inside them (dependencies outside are reused when already explained, never called). | — |
| `--include SEL` | Ask only the units whose member — itself, its nearest type or its nearest module — matches this [selector term](/docs/reference/walk-definition/#selectors): id:ID, kind:K, trait:T, lang:L, name:GLOB, module:GLOB, file:GLOB, edge:KIND[>TERM], edge-in:KIND[<TERM], and with --boundaries entry[:KIND], outbound[:KIND], rule:NAME. Repeatable: several are any of them. The walk is still built over the whole model. | — |
| `--exclude SEL` | Never ask a unit whose member (itself, its nearest type or module) matches this term; wins over --include. Repeatable. | — |
| `--levels LEVELS` | Comma-separated levels to ask: operation, type, module, directory. Unless given, the first three: a directory is asked only when named. | `operation,type,module` |
| `--closure <none\|dependencies\|containers\|all>` | Also ask what the selection leans on: dependencies (every unit it depends on, so each asked prompt sees its callees answered), containers (the type and module above it), all (both). none unless given. | — |
| `--roots SEL\|entries\|sources` | Ask only the units within `--max-depth` breadth-first steps of these roots: a selector term (rule 1, as `--include`), `entries` (the `entry` term: the classified entry points, with `--boundaries`) or `sources` (the units nothing of their level depends on). Replaces the `--walk` file's `roots`. Types, modules and directories come in through `--closure containers`. See [reach](/docs/reference/walk-definition/#reach-what-lies-near-the-roots). | none |
| `--max-depth N` | With `--roots`: at most N steps from a root (0: the roots alone). Replaces the file's `reach.maxDepth`. | the whole reach |
| `--via <facts\|candidates\|dispatch>` | With `--roots`: the inferences a step may take, each adding to the one before. Replaces the file's `reach.via`. | `facts` |
| `--boundaries FILE` | The [boundaries file](/docs/reference/boundaries/) (or an M23 stack table) the `entry`, `outbound` and `rule` terms read, in `--include`, `--exclude`, `--roots` and the definition's selectors. A term without it is refused. Whether a selector reads it or not, each entry it classifies stands as an operation unit of its own, and a store built with it is run with it: [entry points as units](#entry-points-as-units). Its rules enter the walk's digest when a selector reads them. | — |
| `--no-boundaries` | Read no boundaries file, on purpose: the entries a store was built with standing alone fold back into the operations they are written in, which are asked again. Without it, a run that reads no file on such a store is refused. Not with `--boundaries`. | — |
| `--insights FILE` | The insights store whose type concepts the boundaries file's [`concepts` rules](/docs/reference/boundaries/#concepts-rules-over-insights) read, opened read-only; only with `--boundaries`, and read only when the file holds a `concepts` rule. With none, a selector naming a `concepts` rule is refused, and `entry` and `outbound` match the other rules alone. | `<model>.insights.db` beside the first model |
| `--instructions TEXT\|@FILE` | Instructions added to every unit's system message, after the task (a definition's prompt.instructions); @FILE reads them from a file. Every unit asked under them is asked again when they change. | — |
| `--walk FILE` | A codegraph.walk/1 file customizing explain: select, exclude, roots, reach, levels, closure, context, prompt.instructions, prompt.entities and answer.rules: false (never prompt.task, another answer key, trivial, another name or version: explain's answer is the Specy blocks). A flag replaces the file's key. `codegraph walk --print-definition explain` prints one. | — |
| `--framework <spring>` | Add a framework's stereotypes and entry points to the facts shown. | — |
| `--internal-only` | Drop stub (external) entities and every edge touching one. | — |
| `--declared-only` | Keep only `declared` facts; drop derived and dynamic-candidate edges. | — |
| `--no-cache` | Read the model.jsonl directly; never build or reuse a sibling model.db. | — |
| `--dry-run` | Print the plan — units, order, statuses, estimated tokens — and make no call. | — |
| `--estimate` | Print the token volume this run would send and receive (input and output, per level) and make no call. Add --price-in/--price-out for a cost. | — |
| `--price-in USD` | Input price in USD per million tokens, for --estimate's cost line. | — |
| `--price-out USD` | Output price in USD per million tokens, for --estimate's cost line. | — |
| `--max-tokens N` | Cap on the tokens one answer may use (reasoning included), every call alike. Omitted: 8 000 per unit a call answers (a cycle of n units: n × 8 000), measured on two corpora and one model — a reasoning model spends its reasoning inside it and may need more. An answer cut at the cap fails its unit (`--retry-failed` redoes it). The plan, the estimate and the question before a run say the cap in effect (`cap: …`). Does not apply to claude-code (the CLI has no output cap): typed, noted on stderr and ignored. | 8 000 per unit |
| `--force` | Re-explain every unit, ignoring records whose fingerprint still matches. | — |
| `--retry-failed` | Redo only the units the side-car records as failed (its `t:"f"` lines, each with the reason), plus their direct dependents, which were explained without them. Everything else is reused or left alone. Pass the same --model/--depth as the run that failed. | — |
| `--export` | Write the side-car from the insights store (<model>.insights.db) and stop: no model is read, no call is made. Every run ends with this export; use it after an interrupted one. | — |
| `--import FILE` | REPLACE the insights store's records with those of a side-car (one edited by hand, or one from another machine) and stop. Asks first when the store holds records; --yes skips it. | — |
| `-y, --yes` | Run without asking. Otherwise a run that makes model calls prints its token estimate and waits for confirmation — which needs an interactive terminal. | — |
| `--json` | Print the same information as a machine-readable JSON object on stdout. | — |
| `-h, --help` | Show this help. | — |

## Customizing explain

`explain` runs on the engine [`walk`](/docs/reference/cli/walk/) runs on, with its own question — the Specy domain blocks — its own store and its own JSON kinds. Four kinds of flag narrow or extend it without changing that question:

- **What is asked.** `--include`, `--exclude`, `--levels` and `--closure` select units as a walk does ([what a selection means for the walk](/docs/reference/walk-definition/#what-a-selection-means-for-the-walk)). `--scope a,b` is `--include id:a --include id:b`: a unit is explained when its member, its nearest type or its nearest module is one of the ids — a sub-package is not reached through its parent, so a sub-tree is `--include 'module:com.acme.order**'`. `--scope` keeps its own check that every id exists. Trivial members stay templated whatever the selection. `--roots` with `--max-depth` asks only what lies near the roots, and the dry run and the estimate price each depth ([reach](/docs/reference/walk-definition/#reach-what-lies-near-the-roots)); `--boundaries FILE` gives the `entry`, `outbound` and `rule` terms their file. None of it enters explain's header: a customized explain's digest is over its instructions, and `--no-directories` when given.
- **What every prompt adds.** `--instructions TEXT` (or `@FILE`) is appended to every system message under `## Instructions`.
- **Rules.** Each operation asked is also asked the rules it holds, unless `--no-rules`: [below](#rules).
- **Directories.** The section *Where this is written*, shown unless `--no-directories`, and the level `directory`, asked only when named: [below](#directories).
- **A file.** `--walk FILE` reads a [walk definition](/docs/reference/walk-definition/#customizing-explain-with-a-file) restricted to the selection, the context, `prompt.instructions` and `prompt.entities`; a task or answer fields are refused. A flag replaces the file's key.
- **Neither retries.** `--retry-failed` takes its scope from the failure records, so it is refused with `--scope` or any selection flag.

A customized explain keeps `codegraph.insights/2` and `<model>.insights.db`; the header records `walk: { name: "explain", version: "3", digest }`, and a unit no instruction reaches keeps its fingerprint, so its record is reused. When the instructions change, the plan's first line says how many records the run replaces, before anything is spent. With none of these flags, `explain` plans, prompts and records exactly the bytes it did before they existed, but for the section *Where this is written* on a model with directories ([below](#directories)).

## Directories

On a model whose files are written in directories (TypeScript, Python and Elixir), explain uses them in two ways. On a model without directories (Ruby, Java, C#) neither changes a byte.

- **The section *Where this is written*, on by default.** Every prompt whose unit is written under a directory shows each directory above it, outermost first, with up to 40 of the names written directly in it. The plan and the estimate print what it adds, `directories: shown in N prompts, ~T prompt tokens (in the totals); K of the units they ask hold a record and are asked again`, and the JSON carries `directories: { prompts, promptTokens, reasked }`; both are absent when no prompt to send shows the section.
- **`--no-directories` turns it off** (`"context": { "directories": false }` in a `--walk` file). The reason to: what the section shows is part of each unit's fingerprint, so adding, removing or renaming a file asks again every unit written below its directory, and what depends on them. Explain with the section off is a customized explain: its header records `walk`, with the option in its digest.
- **A store keeps the choice it was filled with.** Run a store filled with the section with it, and one filled without it with `--no-directories`: switching asks again every unit that shows the section.
- **Upgrading.** A store filled before this version, on a TypeScript, Python or Elixir model re-extracted with it, was filled without the section: its first plain run asks again nearly every unit, and the estimate says so (`K of the units they ask hold a record and are asked again`) before any call. `--no-directories` keeps it whole: no fingerprint moves, and the first such run prints once `note: the definition changed since this store was written: no unit it holds is asked again (the change moves no fingerprint); --out FILE keeps both.`
- **The level `directory`, off unless named.** `--levels operation,type,module,directory` asks each directory after the files and directories written in it, shown their explanations and the directory's imports against its sibling directories. A directory answers a module's block, with an empty glossary. Nothing depends on a directory, so naming the level re-asks nothing a store already holds: on a warm store it plans the directories alone. The estimate prices a directory block at the module's 530 output tokens plus its words, a borrowed figure: on the one live run that asked directories, two blocks came back at about twice the 650 estimated.

```console
$ codegraph explain fixtures/typescript/expected/model.jsonl --src fixtures/typescript/src --levels operation,type,module,directory --dry-run
explain plan: 107 units in 11 layers
  operation     51 units     48 calls ~139633 prompt tokens
  type          23 units     23 calls ~53051 prompt tokens
  module        25 units     25 calls ~52855 prompt tokens
  directory      8 units      8 calls ~16362 prompt tokens
  statuses: llm 104, template 3, reuse 0, skip-scope 0, skip-budget 0
  directories: shown in 97 prompts, ~12652 prompt tokens (in the totals); 0 of the units they ask hold a record and are asked again
  rules: asked of 48 operations, ~13 expected (48 measured, 0 assumed), ~1885 completion tokens (in the totals); 0 of them hold a record and are asked again
  models: openai/gpt-5.6-luna (operations), openai/gpt-5.6-luna (types, modules, directories); depth 1
  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call
  total: 104 calls, ~261901 prompt tokens in, ~75550 completion tokens out
```

The cache line and the per-unit lines are trimmed; the last unit asked is `ts:packages#dir`. The definition keys are in [Walk definitions](/docs/reference/walk-definition/#directories-where-a-unit-is-written-and-a-level-of-their-own).

## Rules

By default every operation that is asked is also asked the **rules** it holds itself: one item of `rules` per conditional construct of its own source — an `if`, a conditional expression, a `switch` clause, a loop, an early exit — and never those of the operations it calls. The operation's source is then shown with its file line numbers, so a rule can cite its line.

| Field | What it holds |
|---|---|
| `name` | the rule as the business would say it |
| `kind` | `guard` (rejects or exits early), `branch` (chooses between outcomes), `loop` (repeats per element or while a condition holds) |
| `when` | the predicate, in domain words |
| `inputs` | every name the predicate reads, each with its `role`: `parameter`, `receiverField` (a field of the object the operation runs on), `argumentField` (a field of an object passed in), `local`, `result`, `constant`; a record of before prompt 3 has `field` for either |
| `effects` | what happens when the predicate holds: `write`, `raise`, `return`, `call`, `emit`, each with a `target` and a `value` |
| `otherwise` | the effects of the else arm; empty without one |
| `token`, `at` | a name or literal on the line that decides the rule, and that line (`file`, `line`) |

A guard is also a precondition: it is given under `preconditions` with its violation reason, and under `rules` with its line and its effect.

**Checked on receipt.** A rule is the model's reading, never a fact of the code model, so codegraph checks what it can before storing it:

- a rule whose `at` is not a line of that operation's own shown source, or whose line does not hold `token`, is **dropped**; the record's metadata counts it (`checks.field.rules.lost`);
- each effect then carries **`matched`**, written by codegraph from the operation's facts and never asked of the model: `true` when they hold it (a `write` to a field the operation writes, a `raise` of a type it throws, a `call` to a callee it invokes); `false` when the language's extractor writes such sites and none matches; `null` when no fact could say (a local, a parameter, a call into an external type, a `return`, an `emit`). Nothing is dropped on `false`: an extractor may have missed the site;
- where the model holds the control construct each call and throw is written under (the TypeScript extractor), the metadata also counts those constructs and the kept rules that sit on one (`rules.under.constructs`, `rules.under.matched`).

The checks prove the line and the name. They do not prove that the effect happens under that condition.

**In a record**, `rules` absent means *not asked* — a templated member, a record from before, a `--no-rules` run — and an empty list means *asked, and none found*. [`insights --rules`](/docs/reference/cli/insights/#rules) lists them.

**What they cost.** The plan and the estimate print one line, absent when no prompt to send asks a rule:

```text
  rules: asked of 48 operations, ~9 expected (48 measured, 0 assumed), ~1305 completion tokens (in the totals); 0 of them hold a record and are asked again
```

An operation is expected to answer its cyclomatic complexity less one where the [metrics pass](/docs/reference/metrics-pass/) measured it, 1 where it did not, at 145 output tokens a rule, fitted with the other output figures on two live runs of prompt 3 (below, *What the estimate rests on*). The expected count was set on two earlier runs, where the operations asked answered 57 rules for 60 expected and 78 for 74. Another model writes rules of another length: read the figure as that model's. `--json` carries the line as `rules` (`estimates.rules` in a plan).

**`--no-rules`** asks the question as it was: the plan, every fingerprint, every prompt and every response schema of before. A `--walk` file says the same with `"answer": { "rules": false }`, and the store's header records it.

**Upgrading.** Under prompt 3 (below) every unit a model explained is asked again once, whatever `--no-rules` says.

**Older versions of codegraph.** A store this version has opened for a run is at store version 4, and a codegraph from before prompt 3 refuses it (*written by a newer codegraph … left untouched*): it would otherwise read a prompt-3 block with the shape of before. The other way costs nothing: `insights`, `serve` and `--insights FILE` read a store an earlier version wrote as it is. A side-car this version writes is of kind `codegraph.insights/2`, which an older codegraph refuses by its kind.

## Prompt 3: what a block holds

Since prompt 3 each block asks the language model only what it is the authority for — what a thing means, which concept it is — and refers to another element by the **id** its prompt wrote, or `null` when the element was not shown. What the code model holds (a type's fields and relations, a module's imports and APIs) is no longer asked.

- **An operation**: `safe`, `idempotent`, `handles` (the command it handles: the command's type id when one was shown, and a name), `emits` (each event's type id, name, kind and the line that emits or throws it), `preconditions` (each with its violation reason and line), `usesSpi` (each capability with the port it goes through), its `rules`. Its prompt lists **Types named**: the corpus types its signature, field accesses, calls and throw sites name, each by id, since an operation is asked before its types.
- **A type**: its `concept`, `identity` (a field it holds), what an aggregate `contains`, what a repository is `for`, what an event is `about`, what a read-only entity is `sourcedFrom`, its invariants with the fields they are `over` and the operations that enforce them, its state machine on a field.
- **A module, a directory**: its `serviceKind` (what the operations written outside any type form together), a bounded-context hint, the ubiquitous language.

**Checked on receipt.** An id the prompt never wrote, a field the type does not hold, a line the operation's own source did not show: each is nulled, or its list item dropped, and counted in the record's metadata (`checks.field.NAME.lost`). [`insights --id`](/docs/reference/cli/insights/) says what was removed, in words. The [side-car reference](/docs/reference/artifacts/insights-jsonl/#blocks) has every field.

**A store of before.** A record explained before prompt 3 keeps its shape (an operation's `owner`, a type's `fields`…) and its bytes until a run replaces it. The first run under prompt 3 asks every unit a model explained again, once; the plan, the estimate and the question before any call count them:

```text
  reasked: 106 of the 106 units to ask hold a record this run replaces (paid for before; on a store of an earlier prompt, every unit a model explained)
```

(Spring PetClinic's store of prompt 2, planned with `--estimate`.) Prompt 2 cannot be asked again.

**What the estimate rests on.** Its output figures — operation 645, type 385, module 660 tokens a block, 65 a word and 50 a glossary entry asked, 145 a rule expected — are one fit on two live runs of prompt 3 (`openai/gpt-5.6-luna` through OpenRouter, reasoning included): a TypeScript corpus of 4,169 calls, whose output they give to 0.02%, and Spring PetClinic's 106 calls, to +3.8%. A directory block keeps the module figure of prompt 2 (530), never measured. Its input adds 250 tokens a call on OpenRouter (the request's envelope and response schema, measured on the same runs; nothing on Cloudflare, unmeasured). Sonnet through `claude-code` was not measured again. A completion can run to the model's limit: 9 of those 4,275 calls did; `--max-tokens` bounds it, and `--retry-failed` answered all nine.

## Entry points as units

An entry point a boundaries file classifies is asked on its own, as an operation unit, wherever it is written: a Hono handler passed inside the function that registers it is otherwise part of that function, and what explain says of it, it says of the function. A file no selector reads is read for that alone (`note: --boundaries F is read for its entries alone …`). Where every entry point is a method (Spring), each is a unit already, and the file moves nothing.

- **A store says which entries it was built with.** A run that writes records them in the store's header and its side-car's: `"entries": { "count": N, "digest": "…" }`, the digest of their ids sorted. The key is absent when no entry stood alone, so a store of before keeps its bytes. `codegraph insights` prints it (`entries: N standing alone as operation units, from a boundaries file (set …)`).
- **A store built with a file is run with it.** A plan, an estimate or a run that reads no boundaries file on a store that names entries is refused, exit `2`, the store and its side-car untouched: *this insights store (…) was built with N entries of a boundaries file standing alone as operation units, and this run reads no boundaries file*. Pass the file again, or `--no-boundaries`.
- **`--no-boundaries`** folds them back on purpose: the plan opens with `note: --no-boundaries: the N entries this store was built with standing alone fold back into the operations they are written in: K units holding a record are asked again and their records REPLACED`, and a run that writes removes the stamp.
- **Another file, another set.** When the file names other entries, or none, the plan and the estimate open with `note: this store was built with N entries …; this run's file names M, a different set: K units holding a record are asked again and their records REPLACED`, before any count, and the run that writes records the new set.
- **The side-car carries the stamp.** `--export` writes it in the header; `--import FILE` takes it with the records, so a store imported from a stamped side-car is run with its file too. A side-car alone (no store yet) is refused the same way.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`3` when the load was not clean, or when any unit failed to be explained. Each such unit leaves a [failure record](../../artifacts/insights-jsonl/#f--one-failure-record) in the side-car — entity, reason, HTTP status — and once the cause is dealt with (credits, rate limit, a larger model), the same command with `--retry-failed` redoes just those. With no failure on record it makes no call and exits `0`.

A `401`, `402` or `403` is about the account, not the unit: the run **aborts** — no further call is made, the side-car is still written — and the units it never reached are reported as *not attempted*, without a failure record. Run the same command again (without `--retry-failed`) to redo the failures and resume the rest.

## Example

```console
$ codegraph explain fixtures/java/expected/model.jsonl --src fixtures/java/src --dry-run
cache: fixtures/java/expected/model.db
explain plan: 77 units in 8 layers
  operation     57 units     48 calls ~133542 prompt tokens
  type          17 units     17 calls ~40234 prompt tokens
  module         3 units      3 calls ~6106 prompt tokens
  statuses: llm 68, template 9, reuse 0, skip-scope 0, skip-budget 0
  rules: asked of 48 operations, ~9 expected (48 measured, 0 assumed), ~1305 completion tokens (in the totals); 0 of them hold a record and are asked again
  models: openai/gpt-5.6-luna (operations), openai/gpt-5.6-luna (types, modules); depth 1
  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call
  total: 68 calls, ~179882 prompt tokens in, ~50725 completion tokens out
```

Trimmed after the plan summary; one line per unit follows. `--dry-run` needs no API key and no binary; its `models:` line shows the default the resolved provider would run (`sonnet` when `auto` lands on an installed Claude Code).

## See also

[insights.jsonl](/docs/reference/artifacts/insights-jsonl/) · [`walk`](/docs/reference/cli/walk/) · [Walk definitions and selectors](/docs/reference/walk-definition/) · [`insights`](/docs/reference/cli/insights/) · [`domain`](/docs/reference/cli/domain/) · [Environment variables](/docs/reference/environment/) · [CLI conventions](/docs/reference/cli/)
