---
title: Estimate, cap and scope an explain run
linkTitle: Explain cost
weight: 11
---

`explain` costs money and needs a network — it and [`walk`](/docs/reference/cli/walk/),
which runs on the same engine, are the only commands that do. Everything here is
about knowing what a run will cost before you start it, and bounding it once you
do; every flag below but `--scope` works on `walk` as well.

**Before you start:** a `model.jsonl` and the source tree its anchors point into.
No API key is needed for `--dry-run` or `--estimate`.

## See the plan without calling anything

```bash
codegraph explain model.jsonl --src fixtures/java/src --dry-run
```

```text
explain plan: 77 units in 8 layers
  operation     57 units     48 calls ~133542 prompt tokens
  type          17 units     17 calls ~40234 prompt tokens
  module         3 units      3 calls ~6106 prompt tokens
  statuses: llm 68, template 9, reuse 0, skip-scope 0, skip-budget 0
  rules: asked of 48 operations, ~9 expected (48 measured, 0 assumed), ~1305 completion tokens (in the totals); 0 of them hold a record and are asked again
  models: openai/gpt-5.6-luna (operations), openai/gpt-5.6-luna (types, modules); depth 1
  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call
  total: 68 calls, ~179882 prompt tokens in, ~50725 completion tokens out

llm         L0 operation java:com.acme.order.adapter/LedgerAdapter.<init>() calls=1 ~2723tok
template    L0 operation java:com.acme.order.legacy/List.head()
```

The `rules:` line is what asking each operation [the rules it holds](/docs/reference/cli/explain/#rules) adds: on by default,
`--no-rules` plans the run without them.

77 units, 68 calls: nine are `template`. A getter, a setter,
`equals`/`hashCode`/`toString`/`compareTo` or a field-assigning constructor is
described from facts alone and never sent to a model.

## Price it

```bash
codegraph explain model.jsonl --src fixtures/java/src \
  --estimate --price-in 0.10 --price-out 0.60
```

```text
  level        calls   input tokens  output tokens
  operation       48        133 542         36 360
  type            17         40 234         10 240
  module           3          6 106          4 125
  total           68        179 882         50 725

  cost at $0.1/M in, $0.6/M out: $0.0484
  input ≈ rendered prompts at 4 characters per token, plus 250 per call that openrouter adds to every prompt; output ≈ measured on a live run: operation 645, type 385, module 660 tokens per block asked for, plus 65 per word and 50 per glossary entry asked to define; plus 145 per rule an operation is expected to answer (its cyclomatic complexity less one where measured, 1 where not); fitted on two live runs of prompt 3 (gpt-5.6-luna through OpenRouter, reasoning included; a Java application, a TypeScript corpus), not measured again for sonnet through claude-code.
  not included: repair re-asks, rate-limit retries. Records already in the side-car are reused, not re-sent.
```

Prices are USD per million tokens; without them you still get the volumes.
Take the figure as a floor: repair re-asks and rate-limit retries are not in it.

## Bound the run

```bash
codegraph explain model.jsonl --src src/main/java --max-calls 50
```

`--max-calls N` stops *planning* calls after N, and what runs is always a
dependency-consistent prefix — never a half-explained unit whose dependencies
were skipped.

```bash
codegraph explain model.jsonl --src src/main/java --scope java:com.acme.order.legacy
```

`--scope` takes comma-separated module or type ids and explains only the units
whose member, nearest type or nearest module is one of them — a sub-package is
not reached through its parent. Dependencies outside the scope are reused when
they already have a record and are never called. The estimate follows the scope:

```text
  calls: 3 (template 9, reuse 0, skipped 65)
  total            3          4 884          2 505
```

`--scope a,b` is `--include id:a --include id:b`. The other selection flags take
[selector terms](/docs/reference/walk-definition/#selectors) — a sub-tree, a file
glob, an edge — and say what they leave out:

```bash
codegraph explain fixtures/java/expected/model.jsonl --src fixtures/java/src \
  --exclude 'file:**/legacy/**' --levels operation,type --estimate
```

```text
  calls: 63 (template 9, reuse 0, skipped 5)
  selection: 1 dependency of the selection is not walked (1 excluded); without a record, shown as NOT EXPLAINED
```

`--include` and `--exclude` repeat, `--exclude` wins, `--levels` keeps the levels
named, and `--closure dependencies` asks what the selection depends on as well.
The `selection:` line counts the dependencies left out — each reaches its
dependents' prompts as NOT EXPLAINED — and, when there are some, what the next
`--closure` would add.

**Combine them:** scope to one package, estimate, then run. That is the cheapest
way to see whether the output is worth paying for on the rest of the corpus.

**What one call may cost.** Every call carries an output cap, and the plan says
which (`cap: …`). By default it is 8 000 completion tokens per unit the call
answers — a cycle of n units asked together gets n × 8 000. On two live runs
(4 275 calls, `openai/gpt-5.6-luna`) no answer passed 4 421 tokens except a
handful of runaway loops, which a cap stops early and `--retry-failed` redoes.
A prepaid account reserves each call's cap while it is in flight, so the cap is
also what keeps a low balance from refusing calls (`402`). `--max-tokens N`
sets one cap for every call instead: raise it for a reasoning model, which
spends its reasoning inside the cap, or for a walk that asks long answers. The
cap is in no fingerprint: changing it asks nothing again. It does not apply to
`--provider claude-code`, which has no output cap.

## Directories: what they add, and when to turn them off

On a model whose files are written in directories (TypeScript, Python and Elixir),
every prompt whose unit is written under a directory shows, by default, the
directories above it with the names written in each. A model without
directories (Ruby, Java, C#) is not touched. Each directory can also be asked as a
unit of its own, when you name the level. Both are priced before any call:

```bash
codegraph explain fixtures/typescript/expected/model.jsonl --src fixtures/typescript/src \
  --levels operation,type,module,directory --estimate --price-in 0.10 --price-out 0.60
```

```text
  units: 107 (operation 51, type 23, module 25, directory 8) in 11 layers
  calls: 104 (template 3, reuse 0, skipped 0)
  directories: shown in 97 prompts, ~12652 prompt tokens (in the totals); 0 of the units they ask hold a record and are asked again
  rules: asked of 48 operations, ~13 expected (48 measured, 0 assumed), ~1885 completion tokens (in the totals); 0 of them hold a record and are asked again
  models: openai/gpt-5.6-luna (operations), openai/gpt-5.6-luna (types, modules, directories); depth 1
  cap: 8 000 completion tokens per unit a call answers (the default; a cycle of n units: n × 8 000); --max-tokens N sets one per call

  level        calls   input tokens  output tokens
  operation       48        139 633         37 785
  type            23         53 051         12 105
  module          25         52 855         20 900
  directory        8         16 362          4 760
  total          104        261 901         75 550

  cost at $0.1/M in, $0.6/M out: $0.0715
```

**The section costs on every run, not once.** It adds input tokens (on this
fixture, without the level and with `--no-rules`: 193 171 against 180 976
with `--no-directories`, for the same 96 calls), and what it shows is part of each fingerprint: adding,
removing or renaming a file asks again every unit written below its directory,
and what depends on them. On a codebase whose files move between runs,
`--no-directories` turns it off. Choose once per store: a store keeps the
choice it was filled with, and switching asks again every unit that shows the
section. The estimate's `K of the units they ask hold a record` counts that
re-ask before you pay for it.

**Upgrading a store.** A store filled before this version, on a TypeScript,
Python or Elixir model re-extracted with it, was filled without the section: its first plain
run asks nearly every unit again, and `K` says how many. To keep it as it is,
run it with `--no-directories`: nothing is asked again, and the first such run
prints, once,

```text
note: the definition changed since this store was written: no unit it holds is asked again (the change moves no fingerprint); --out FILE keeps both.
```

**Name the level `directory`** when a directory's name says something its
files do not (`domain`, `billing`): each directory is asked once, after the
files and directories written in it, and nothing else is asked again —
nothing depends on a directory, so on a store already filled the level costs
its own calls alone (8 here). Its output is priced at prompt 2's module figure,
530 tokens a block, plus its words, a borrowed figure: on the one live run that asked
directories, two blocks came back at 1 275 and 1 301 tokens against the 650
estimated. Count on about twice the estimate for that row.

## Choose a provider

| Provider | What it needs |
|---|---|
| OpenRouter | `OPENROUTER_API_KEY` |
| Cloudflare AI Gateway | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, optional `CLOUDFLARE_AI_GATEWAY_ID` |
| Claude Code | an installed and logged-in Claude Code; no key; `--claude-path FILE` or `CLAUDE_CODE_PATH` when it is not on `PATH`. On Windows an npm-global `claude.cmd` is found but cannot be run (Node refuses `.cmd` without a shell: `EINVAL`); point `--claude-path` at the native installer's `%USERPROFILE%\.local\bin\claude.exe` |

`--provider auto` (the default) picks the one that is configured; with several
it takes OpenRouter, then Cloudflare, then Claude Code — an exported key is a
deliberate act, an installed CLI is ambient, so the CLI never overrides a key.
`--provider openrouter`, `--provider cloudflare` or `--provider claude-code`
forces one. The Cloudflare token needs the AI Gateway Run permission, and
without `CLOUDFLARE_AI_GATEWAY_ID` the account's default gateway is used. Claude
Code runs in headless mode (`claude -p`), one process per call, Sonnet by
default (`--model sonnet`); it spends the subscription — the cost the run
reports is the CLI's `total_cost_usd` at list price — and `--max-tokens` does
not apply. Every `claude -p` prompt carries Claude Code's own scaffolding and
the response schema, so its estimate adds 1 850 tokens a call plus the schema
and says so (`plus 1 850 per call and the response schema that claude-code
adds to every prompt`): on the Java fixture that is 338 526 input tokens
against 179 882 on OpenRouter, for the same 68 calls. OpenRouter's estimate
adds 250 tokens a call, the request's envelope and response schema measured on
two live runs; Cloudflare's adds nothing, unmeasured (162 882 there). The fingerprint carries the slug as requested (`sonnet`) and each
record's `model` the id that served (`claude-sonnet-5-5`), so a new Sonnet
behind the alias does not re-explain what was explained; a full id in `--model`
does. `--claude-path` implies `--provider claude-code` under `auto` and is
refused with a key provider.

With nothing configured, the command refuses before it does any work:

```text
codegraph: OPENROUTER_API_KEY is not set (no provider configured), and this run needs 1 model call
```

Model slugs are the same `author/model` form on both key providers, so switching
between them leaves every fingerprint — and every reusable record — intact.
Claude Code names models its own way (`sonnet`, `claude-sonnet-5-5`), so moving
to or from it re-explains what the new slug covers.

## Pick models per level

```bash
codegraph explain model.jsonl --src src/main/java \
  --model a/cheap-model --rollup-model a/stronger-model
```

`--model` explains the leaves (operations), `--rollup-model` the types and
modules; it defaults to `--model`. A cheap model for the many leaf calls and a
stronger one for the few roll-ups is the intended split.

## Control the request rate

`--concurrency N` (default 4) is how many calls are in flight at once. A
rate-limited account is better served by `--concurrency 1` — OpenRouter allows
new accounts 20 requests a minute. On a 429 the client obeys the provider's
`Retry-After` before retrying.

## Re-run only what changed

Explanations go to `<model>.insights.db` beside the model, every finished unit
committed as it arrives, and to its export `<model>.insights.jsonl`, written when
the run ends — never into `model.jsonl` or `model.db`. An interrupted run
resumes where it stopped.

A re-run reuses every unit whose fingerprint still matches. Because the
fingerprint covers the unit's inputs *and* its dependencies' fingerprints,
changing one method's source re-explains exactly its transitive dependents and
containers. Explanation text is deliberately not hashed, so a differently-worded
answer never cascades. Nor does a change to the words a unit is asked to define:
it re-explains that unit, and the module above it when it is a type, never its
callers.

```bash
codegraph explain model.jsonl --src src/main/java --force
```

`--force` re-explains everything, ignoring matching fingerprints. Use it when the
prompt or the model changed in a way the fingerprint does not see.

`--instructions TEXT` (or `@FILE`) adds a paragraph to every prompt. It is part
of every fingerprint it reaches, so it re-explains every unit a model is asked
about — the templated ones stay as they are — and on a store that already holds
explanations, the plan's first line says how many records that replaces before
anything is spent.

{{< callout type="info" >}}
`--dry-run` and `--estimate` make no call and need no key, so they are safe in
CI. `--json` prints the same information as a machine-readable object.
{{< /callout >}}

## Related

- [Explaining a package with a language model](/docs/tutorials/explain/)
- [Ask your own question of the code](/docs/how-to/walk-your-question/)
- [`codegraph explain`](/docs/reference/cli/explain/)
- [Environment variables](/docs/reference/environment/)
- [Explaining bottom-up](/docs/explanation/explaining-bottom-up/)
