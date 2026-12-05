---
title: "walk"
weight: 9
---

Ask a question of every selected unit, bottom-up, with an LLM: a prompt or a walk definition, into its own store.

`walk` runs the engine [`explain`](/docs/reference/cli/explain/) runs on — the same units (operations, then types, then modules), the same cycle-condensed order, the same context packs, fingerprints, plan, confirmation and retry — with the question as a parameter: `--prompt TEXT` asks one task at every level, and `--walk FILE` reads a [walk definition](/docs/reference/walk-definition/) with a task per level, instructions, instructions for selected entities, and the fields each answer must carry. `--include`/`--exclude`, `--levels` and `--closure` choose which units are asked; the walk is still built over the whole model. Each walk has a name (`adhoc` unless given) and its own store, `<model>.NAME.walk.db`, with its export `<model>.NAME.walk.jsonl`: explain's store is never touched.

## Synopsis

```
codegraph walk [model.jsonl...] [--walk FILE|explain] [--prompt TEXT] [--prompt-file FILE] [--instructions TEXT|@FILE] [--name N] [--direction <up|down>] [--layering <nearest|all-callers>] [--max-dependents N] [--quotes NAME] [--print-definition] [--src DIR] [--out FILE] [--provider <auto|openrouter|cloudflare|claude-code>] [--claude-path FILE] [--model SLUG] [--rollup-model SLUG] [--depth N] [--max-calls N] [--max-tokens N] [--concurrency N] [--max-lines N] [--no-directories] [--max-scc N] [--include SEL] [--exclude SEL] [--levels LEVELS] [--closure <none|dependencies|containers|all>] [--roots SEL|entries|sources] [--max-depth N] [--via <facts|candidates|dispatch>] [--boundaries FILE] [--no-boundaries] [--insights FILE] [--framework <spring>] [--internal-only] [--declared-only] [--no-cache] [--dry-run] [--estimate] [--price-in USD] [--price-out USD] [--force] [--retry-failed] [--export] [--import FILE] [--yes] [--json]
```

## Arguments

| Argument | Meaning | Default |
|---|---|---|
| `<model.jsonl...>` | One or more model.jsonl paths, loaded together as ONE union (decision 5). With no path, the model the extractor writes in this directory. | `<current-dir>-codegraph.jsonl` |

## Options

| Option | Meaning | Default |
|---|---|---|
| `--walk FILE\|explain` | The walk to run: a `codegraph.walk/1` definition file, or `explain`, the built-in (explain's spec, store and defaults). Neither: the default definition (name adhoc), asking --prompt. | — |
| `--prompt TEXT` | The task asked of every unit, at every level (replaces the definition's `prompt.task`). | — |
| `--prompt-file FILE` | The same task, read from a file. | — |
| `--instructions TEXT\|@FILE` | Instructions added to every unit's system message, after the task (a definition's `prompt.instructions`); @FILE reads them from a file. Every unit asked under them is asked again when they change. | — |
| `--name N` | The walk's name (replaces the definition's name): its store is `<model>.N.walk.db`. A store is only ever opened by the walk that wrote it, so --name OTHER keeps two definitions' answers apart. `explain` and `insights` are reserved. | `adhoc` |
| `--direction <up\|down>` | up: a unit is asked after what it depends on; down: after the operations in reach that call it, shown [what reaches it](/docs/reference/walk-definition/#down-what-reaches-a-unit-first) (needs `--roots` and `--levels operation`). Replaces the definition's `direction`. A down walk is another walk: name it apart. | `up` |
| `--layering <nearest\|all-callers>` | A down walk's order: nearest (by distance from a root, quoting the callers nearer than itself) or all-callers (every caller in reach asked first and quoted). Replaces `layering`. | `nearest` |
| `--max-dependents N` | A down walk's cap: a unit called by more operations in reach quotes none of them. Replaces `context.maxDependents`. | `20` |
| `--quotes NAME` | Quote another walk's answers, read from its store (explain's `<model>.insights.db`, or `<model>.NAME.walk.db`), never written: its description of each unit and of its callees. Replaces `context.quotes`; a missing or empty store is refused before any plan. | — |
| `--print-definition` | Print the default walk definition as JSON — or, followed by `explain`, explain's — and stop: a file to start from. No model is read. | — |
| `--src DIR` | The source root the model's anchors are relative to. Defaults to the model's own `root`, resolved against the current directory. | — |
| `--out FILE` | The side-car to write (and to resume from). Its store is the same path with `.db`. | `<model>.N.walk.jsonl`, N the walk's name |
| `--provider <auto\|openrouter\|cloudflare\|claude-code>` | Where the model calls go: openrouter (OPENROUTER_API_KEY), cloudflare — Cloudflare AI Gateway's REST API (CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID, optional CLOUDFLARE_AI_GATEWAY_ID) — or claude-code, the local Claude Code CLI in headless mode (`claude -p`, Sonnet by default, no key). auto picks whichever is configured; with several, OpenRouter, then Cloudflare, then Claude Code. | `auto` |
| `--claude-path FILE` | The Claude Code binary. Under --provider auto it implies claude-code; with openrouter or cloudflare it is an error. Otherwise CLAUDE_CODE_PATH, then `claude` on PATH, then the known install locations; a path that does not exist is an error, never a fall-through. | — |
| `--model SLUG` | Model slug for operations (the leaves). Defaults per provider: `openai/gpt-5.6-luna` (author/model form) on openrouter and cloudflare, `sonnet` on claude-code — an alias Claude Code resolves to the latest Sonnet; a full id such as `claude-sonnet-5-5` pins the fingerprint. | per provider |
| `--rollup-model SLUG` | Model slug for types and modules; defaults to --model. | — |
| `--depth N` | How many levels of dependency answers a prompt carries. Replaces the definition's `context.depth`. | the definition's, `1` |
| `--max-calls N` | Stop planning model calls after this many; what runs is a dependency-consistent prefix. | — |
| `--max-tokens N` | Cap on the tokens one answer may use (reasoning included), every call alike. Omitted: 8 000 per unit a call answers (a cycle of n units: n × 8 000), measured on two corpora and one model — a reasoning model spends its reasoning inside it and may need more. An answer cut at the cap fails its unit (`--retry-failed` redoes it). The plan, the estimate and the question before a run say the cap in effect (`cap: …`). Does not apply to claude-code (the CLI has no output cap): typed, noted on stderr and ignored. | 8 000 per unit |
| `--concurrency N` | Model calls in flight at once. | `4` |
| `--max-lines N` | Source lines shown per unit before the middle is elided. Replaces the definition's `context.maxLines`. | the definition's, `200` |
| `--no-directories` | Do not show each prompt the directories above its unit (`context.directories: false`). Shown by default: adding or renaming a file then asks again every unit written below its directory. Replaces the definition's `context.directories`. See [directories](#directories). | shown |
| `--max-scc N` | Members of a dependency cycle asked in one call; larger cycles are chunked. | `12` |
| `--include SEL` | Ask only the units whose member — itself, its nearest type or its nearest module — matches this [selector term](/docs/reference/walk-definition/#selectors): `id:ID`, `kind:K`, `trait:T`, `lang:L`, `name:GLOB`, `module:GLOB`, `file:GLOB`, `edge:KIND[>TERM]`, `edge-in:KIND[<TERM]`, and with `--boundaries` `entry[:KIND]`, `outbound[:KIND]`, `rule:NAME`. Repeatable: several are any of them. The walk is still built over the whole model. | everything |
| `--exclude SEL` | Never ask a unit whose member (itself, its nearest type or module) matches this term; wins over --include. Repeatable. | nothing |
| `--levels LEVELS` | Comma-separated levels to ask: operation, type, module, directory. Unless given, the first three: a directory is asked only when named. | `operation,type,module` |
| `--closure <none\|dependencies\|containers\|all>` | Also ask what the selection leans on: dependencies (every unit it depends on, so each asked prompt sees its callees answered), containers (the type and module above it), all (both). | `none` |
| `--roots SEL\|entries\|sources` | Ask only the units within `--max-depth` breadth-first steps of these roots: a selector term (rule 1, as `--include`), `entries` (the `entry` term: the classified entry points, with `--boundaries`) or `sources` (the units nothing of their level depends on). Replaces the definition's `roots`. Types, modules and directories come in through `--closure containers`. See [reach](/docs/reference/walk-definition/#reach-what-lies-near-the-roots). | none |
| `--max-depth N` | With `--roots`: at most N steps from a root (0: the roots alone). Replaces `reach.maxDepth`. | the whole reach |
| `--via <facts\|candidates\|dispatch>` | With `--roots`: the inferences a step may take, each adding to the one before. Replaces `reach.via`. | `facts` |
| `--boundaries FILE` | The [boundaries file](/docs/reference/boundaries/) (or an M23 stack table) the `entry`, `outbound` and `rule` terms read, in `--include`, `--exclude`, `--roots` and the definition's selectors. A term without it is refused. Whether a selector reads it or not, each entry it classifies stands as an operation unit of its own, and a store built with it is run with it ([below](#entry-points-as-units)). Its rules enter the walk's digest when a selector reads them. | — |
| `--no-boundaries` | Read no boundaries file, on purpose: the entries the walk's store was built with standing alone fold back into the operations they are written in, which are asked again. Without it, a run that reads no file on such a store is refused. Not with `--boundaries`. | — |
| `--insights FILE` | The insights store whose type concepts the boundaries file's [`concepts` rules](/docs/reference/boundaries/#concepts-rules-over-insights) read, opened read-only; only with `--boundaries`, and read only when the file holds a `concepts` rule. With none, a selector naming a `concepts` rule is refused, and `entry` and `outbound` match the other rules alone. | `<model>.insights.db` beside the first model |
| `--framework <spring>` | Add a framework's stereotypes and entry points to the facts shown. | — |
| `--internal-only` | Drop stub (external) entities and every edge touching one. | — |
| `--declared-only` | Keep only `declared` facts; drop derived and dynamic-candidate edges. A selector's `edge` terms then see declared edges only. | — |
| `--no-cache` | Read the model.jsonl directly; never build or reuse a sibling model.db. | — |
| `--dry-run` | Print the plan — units, order, statuses, estimated tokens — and make no call. | — |
| `--estimate` | Print the token volume this run would send and receive (input and output, per level) and make no call. Add --price-in/--price-out for a cost. | — |
| `--price-in USD` | Input price in USD per million tokens, for the estimate's cost line. | — |
| `--price-out USD` | Output price in USD per million tokens, for the estimate's cost line. | — |
| `--force` | Ask every selected unit again, ignoring records whose fingerprint still matches. | — |
| `--retry-failed` | Redo only the units the walk's store records as failed, plus their direct dependents, which were answered without them; the selection is theirs, so no selection flag goes with it. Pass the same --model/--depth. | — |
| `--export` | Write the side-car from the walk's store (`<model>.N.walk.db`) and stop: no model is read, no call is made. | — |
| `--import FILE` | REPLACE the walk's store's records with those of one of its side-cars and stop. Asks first when the store holds records; --yes skips it. | — |
| `-y, --yes` | Run without asking. Otherwise a run that makes model calls prints its token estimate and waits for confirmation — which needs an interactive terminal. | — |
| `--json` | Print the same information as a machine-readable JSON object on stdout. | — |
| `-h, --help` | Show this help. | — |

**A flag replaces the definition's key, and the result is what is checked and recorded.** `--name`, `--prompt`/`--prompt-file`, `--instructions`, `--include` (one term is the selector, several are `{ "any": […] }`), `--exclude`, `--levels`, `--closure`, `--roots`, `--max-depth` (`reach.maxDepth`), `--via` (`reach.via`), `--depth`, `--max-lines`, `--direction`, `--layering`, `--max-dependents` (`context.maxDependents`), `--quotes` (`context.quotes`) and `--no-directories` (`context.directories: false`) are folded into the definition's JSON before it is parsed, so a fault names its flag (`name (from --name): …`) and the store records the effective definition's digest: `--walk FILE --closure all` is the same walk as the file with that key edited.

**`--walk explain`** runs the built-in on explain's store, with this command's JSON kinds and titles (`walk plan (explain)`). It takes `--instructions` and the selection flags, which customize explain as `codegraph explain` would, and refuses `--prompt`, `--prompt-file`, `--name`, `--direction`, `--layering`, `--max-dependents` and `--quotes`: explain walks up and quotes no other walk. `--terms` and `--scope` are `explain`'s own flags.

**`--retry-failed`** takes its selection from the store's failure records: a file's `select` is not read, and a selection flag is refused with it (`--retry-failed and --include both choose what to ask`). The task and the answer still apply, so the retried units hash as the failed run's.

## Files

| File | What it holds |
|---|---|
| `<model>.N.walk.db` | the walk's store, the working copy: every finished unit committed as it arrives. A SQLite file of the same schema as explain's store (version 4); not a cache — never rebuilt |
| `<model>.N.walk.jsonl` | its export, written when a run ends: a header of kind `codegraph.walkRecords/1`, then one record (`t:"i"`) per answered entity, the failures (`t:"f"`) and the trailer (`t:"eof"`), as in [insights.jsonl](/docs/reference/artifacts/insights-jsonl/) |

The header's `walk` is `{ name, version, digest, answerDigest }`, plus `direction: "down"` for a down walk: the definition's name and version, the digest of the effective definition, and the digest of the answer schemas as sent. **A store is only opened by the walk that wrote it.** A store of another name — explain's included — is refused with its bytes untouched, and so is a store of this name written under other answer fields, or walking the other way: every unit would be asked again anyway, and its records could never be exported beside the new ones. `--name OTHER` keeps both. A changed task, instructions or version is not refused: fingerprints decide what is asked again, and the run says so first, on the first line of a dry run or an estimate and before the confirmation's question:

```text
note: the definition changed since this store was written: these 68 units are asked again and their records REPLACED; --name OTHER keeps both.
```

Declined, nothing is written.

**Prompt 3.** One prompt version, `3`, for explain and for every walk: a walk's fingerprints hash it and its header says `"promptVersion": "3"`. A store a walk wrote under version 2 is asked again once, whole, on its next run — its records keep their bytes until then — and the plan, the estimate and the question before any call count the units it replaces (here the store of the walk `refs`, two entity fields and an anchor, over the Java fixture):

```text
  reasked: 65 of the 65 units to ask hold a record this run replaces (paid for before; on a store of an earlier prompt, every unit a model answered)
```

An operation level that asks for an `entity` field is also shown `## Types named` — the corpus types the operation's signature, field accesses, calls and throw sites name, each with its id — and each `entity` field's Evidence line says the id is copied from the parentheses, never composed, `null` when the entity was not shown ([checked fields](/docs/reference/walk-definition/)).

## JSON output

| `kind` | Printed by | Keys, in order |
|---|---|---|
| `codegraph.walkPlan/1` | `--dry-run --json` | `kind, walk, models, depth, estimates, steps[, price][, reach][, cone]` |
| `codegraph.walkEstimate/1` | `--estimate --json` | `kind, walk, models, depth, units, layers, calls, promptTokens, completionTokens, byLevel, byStatus[, directories][, priceIn, priceOut, cost], assumptions[, price][, reach][, cone]` |
| `codegraph.walkSummary/1` | a run with `--json` | `kind, walk, out, counts, usage, failures[, aborted]` |

`walk` is `{ name, version, digest }`; under `--walk explain` it appears only when explain is customized. `price` appears when the selection leaves a dependency unwalked: `{ closure, selected, added: { none, dependencies, containers, all }, asked, leftOut, notWalked: { unselected, unreached?, excluded, outsideLevels, trivial }, templated }`, each a count per level (`unreached`, with `--roots` only: past the bound or not reached). With `--roots`, `reach` is the price of each depth: `{ roots, via, maxDepth, rootUnits, deepest, depths: [{ maxDepth, whole, asked, reused, calls, promptTokens, completionTokens, cost? }] }` — one plan per bound, with no budget; `whole` marks the row past the bound, the whole reach; `cost` is there with both prices. A down walk's `cone` is what an edit re-asks: `{ layering, maxDependents, inReach, roots: [{ unit, units }], hubs }` — per root unit in reach, largest first, the units its edit re-asks (itself and every unit that quotes it, transitively), and the hubs, which quote none, so a cone stops above them; the text prints the same as `cone:` lines. When a prompt to send shows the directories section, `directories` is `{ prompts, promptTokens, reasked }` — in a plan, inside `estimates` — and a walk that names the level `directory` has a `directory` key in `byLevel` and in every count of `price`; neither appears otherwise. `assumptions` is `{ promptTokens, completionTokens, excluded }`, each in words: `completionTokens` names the measured figures below and what they were measured on. Under `--json`, the changed-definition notice goes to stderr, so stdout stays one document.

## Cost

Input tokens are estimated as explain's are: the rendered prompts at four characters per token, plus 250 a call on OpenRouter (the request's envelope and response schema, measured on explain's two live runs of prompt 3), and on Claude Code its scaffolding and the response schema. Output tokens are a figure per block asked for, by level: **operation 500, type 620**, the means of one live run of a defined walk — Spring PetClinic, `--provider claude-code` with `sonnet`, depth 1, a walk that declares no answer field, 83 calls (63 operations, 20 types). No module was asked on that run, so a module takes the type's figure, and so does a directory; nothing measured a declared field, so a field adds nothing to the estimate, though it adds to the answer. The estimate's `output ≈` line says all of this. Repair re-asks and rate-limit retries are not counted.

On that run, the estimate made beforehand was 12.4 % above the billed input (operations 21.6 % above, types 7.0 % below) and, with the 500 per block it then used at every level, 5.3 % below the billed output (operations 0.3 % above, types 19.3 % below). The present figures are that run's means, so they match its output by construction; one run, on one corpus, with one model and one question, is their whole basis.

## Directories

On a model whose files are written in directories (TypeScript, Python and Elixir; not Ruby, Java or C#), a walk uses them in two ways ([every key](/docs/reference/walk-definition/#directories-where-a-unit-is-written-and-a-level-of-their-own)). On a model without directories neither changes a byte.

- **The section *Where this is written*, on by default**, shows every prompt the directories above its unit, each with up to 40 of the names written directly in it. The plan and the estimate print what it adds before any call:

  ```text
  directories: shown in 91 prompts, ~12151 prompt tokens (in the totals); 0 of the units they ask hold a record and are asked again
  ```

  (the TypeScript fixture, `--prompt "Say what this is about." --estimate`: 86 329 input tokens against 74 142 with `--no-directories`). The line and the JSON key are absent when no prompt to send shows the section.
- **`--no-directories`** (`context.directories: false`) turns it off. The reason to: what the section shows is part of each unit's fingerprint, so adding, removing or renaming a file asks again every unit written below its directory, and what depends on them. `false` changes the walk's digest; `true` is the default spelled and does not.
- **A store keeps the choice it was filled with.** Switching asks again every unit that shows the section; on the TypeScript fixture, a store filled with the section and run with `--no-directories` opens with `note: the definition changed since this store was written: these 91 units are asked again and their records REPLACED; --name OTHER keeps both.`
- **Upgrading.** A walk store filled before this version, on a TypeScript, Python or Elixir model re-extracted with it, was filled without the section. Its first default run asks again nearly every unit: on the fixture, `91 of the units they ask hold a record and are asked again`. `--no-directories` keeps it whole (0 calls), and its first run prints once `note: the definition changed since this store was written: no unit it holds is asked again (the change moves no fingerprint); --name OTHER keeps both.`
- **`--levels operation,type,module,directory`** makes each directory a unit, asked after the files and directories written in it and shown their answers and its imports against its sibling directories. Nothing depends on a directory, so naming the level on a warm store plans the directories alone. A file that gives a directory task or directory fields must name the level (otherwise it is refused with `the level "directory" has units only when the walk names it: add "directory" to levels`); a `--levels` flag that leaves `directory` out drops them with it, so it still narrows such a file. A directory block takes the type's 620 output tokens, a borrowed figure: the one live run that asked directories (explain) got about twice its estimate per block.

## Entry points as units

Each entry point a boundaries file classifies is an operation unit of its own, wherever it is written, whether a selector reads the file or not. A walk's store records which, as explain's does ([entry points as units](/docs/reference/cli/explain/#entry-points-as-units)): its header and its side-car's carry `"entries": { "count", "digest" }` after a run that writes, absent when no entry stood alone. A run that reads no boundaries file on such a store is refused, exit `2`, the store untouched (*this store of the walk "N" (…) was built with …*); `--no-boundaries` folds the entries back on purpose and a run that writes removes the stamp; a file naming another set says so before any count. `--export` and `--import` carry the stamp with the records, and `codegraph insights --walk N` prints it.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`3` when the load was not clean, or when any unit failed to be answered: each such unit leaves a failure record in the store and the side-car, and `--retry-failed` redoes it. `2` for every refusal: a definition fault, an unknown selector term, a reserved name, a store of another walk or of other answer fields.

## Example

```console
$ codegraph walk fixtures/java/expected/model.jsonl --src fixtures/java/src --prompt "Which of these is audited, and what does the audit record?" --include 'edge:annotationUse>name:Audited' --dry-run
walk plan (adhoc): 77 units in 8 layers
  operation     57 units      2 calls ~1622 prompt tokens
  type          17 units      0 calls ~0 prompt tokens
  module         3 units      0 calls ~0 prompt tokens
  statuses: llm 2, template 0, reuse 0, skip-scope 75, skip-budget 0
  selection: 1 dependency of the selection is not walked (1 unselected); without a record, shown as NOT EXPLAINED
  --closure dependencies adds 2 units (operation 2, type 0, module 0)
  models: openai/gpt-5.6-luna (operations), openai/gpt-5.6-luna (types, modules); depth 1
  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call
  total: 2 calls, ~1622 prompt tokens in, ~1000 completion tokens out
```

The cache line and the per-unit lines are trimmed; the two `llm` lines are `Reporting.max(java.util.List)` and `Order.discount(int)`. `--dry-run` and `--estimate` need no key and no binary.

## See also

[Walk definitions and selectors](/docs/reference/walk-definition/) · [Ask your own question of the code](/docs/how-to/walk-your-question/) · [`explain`](/docs/reference/cli/explain/) · [`insights`](/docs/reference/cli/insights/) · [insights.jsonl](/docs/reference/artifacts/insights-jsonl/) · [CLI conventions](/docs/reference/cli/)
