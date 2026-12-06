# `codegraph` — command reference

Every command prints its own options with `codegraph <command> --help`; this
page is the same information in one place, with the conventions the commands
share. Task-oriented walkthroughs live in the [README](../README.md).

## Conventions every command follows

- **Models load as a union.** Every analysis command takes one or more
  `model.jsonl` paths and loads them as a single graph, so multi-language
  analysis is just a longer argument list. With no path at all, a command
  standing in a directory the extractor has run on reads that directory's
  `<current-dir>-codegraph.jsonl`.
- **stdout is the artifact; stderr is everything human.** Warnings, fold
  diagnostics and summaries never touch stdout, so a redirect always yields a
  clean file. There is no ANSI colour, and identical inputs give byte-identical
  output.
- **Two views on every graph.** `--internal-only` drops stub (external)
  entities and every edge touching one; `--declared-only` keeps only `declared`
  facts and drops derived and dynamic-candidate edges. Every report names the
  view it was computed under, because a coupling number without its view is
  not a fact.
- **Exit codes** distinguish a broken tool from a broken model: `0` success,
  `1` an internal bug in codegraph, `2` a usage error, `3` findings (the tool
  worked; the input did not). A CI job gating on model quality checks for `3`.
- **`--json`** prints the same information as a machine-readable object.
- **A sibling `model.db`** (the SQLite analysis store) is built on first use and
  reused afterwards by `analyze`, `export`, `navigator`, `vocabulary`,
  `domain-facts`, `serve`, `explain` and `walk`; on those, `--no-cache` reads
  the JSONL directly.

## Synopsis

```
codegraph validate model.jsonl [--json]

codegraph analyze  [model.jsonl] [--report deps|cycles|coupling|wiring]   # default: deps
                   [--level module|type|directory [--depth N]]
                   [--internal-only] [--declared-only] [--json] [--top N]
codegraph analyze  [model.jsonl] --report flow --from ID|entries [--boundaries FILE]
                   [--via facts|candidates|dispatch] [--max-depth N] [--exclude SEL]…
                   [--show-accessors] [--json | --format mermaid]
                   # the ordered call tree behind an entry point (docs/boundaries.md BD-12)

codegraph export   model.jsonl --format dot|json|csv|plantuml
                   [--level module|type|directory [--depth N]]
                   [--internal-only] [--declared-only] [--out FILE]

codegraph import   model.jsonl [--out FILE] [--at SHA [--time T]] [--json]
                   # build the SQLite analysis store (model.db) beside a model;
                   # --at appends the model as a snapshot of the TEMPORAL store

codegraph query    model.jsonl ["SELECT …"] [--file FILE] [--param NAME=VALUE]… [--param-file NAME=FILE]…
                   [--limit N | --all] [--json | --csv]
                   # ONE read-only SQL statement over the store, with the node
                   # and dep views; no sqlite3 needed
codegraph query    --views          # the SQL of the two views, for another client

codegraph serve    [model.jsonl] [--port N] [--host ADDR] [--name STR]
                   [--height METRIC] [--height-scale linear|sqrt|log]
                   [--footprint METRIC] [--footprint-scale linear|sqrt|log]
                   [--carry M1,M2] [--framework spring] [--history-metrics FILE]
                   [--internal-only] [--declared-only] [--no-cache]
                   # one page: the navigator, with the 3D city as a tab
codegraph serve    --app [--data-dir DIR] [--extractors FILE] [--port N] [--host ADDR]
                   [city flags as above]
                   # the desktop app's daemon: no model on argv, folders open
                   # through POST /jobs under a per-launch token; exits with stdin

codegraph city     [model.jsonl] [--layout] [--out FILE]
                   [--height METRIC] [--height-scale linear|sqrt|log]
                   [--footprint METRIC] [--footprint-scale linear|sqrt|log]
                   [--carry M1,M2] [--name STR] [--framework spring]
                   [--history-metrics FILE] [--internal-only] [--declared-only]

codegraph navigator [model.jsonl] [--out FILE]
                   [--name STR] [--internal-only] [--declared-only]

codegraph vocabulary [model.jsonl] [--level corpus|directory|module|type] [--scope ID]
                   [--top N] [--class domain|technical|keyword|short|all]
                   [--weights KEY=N,…] [--technical FILE] [--drift FILE]
                   [--drift-insights [--insights FILE]]
                   [--out FILE] [--svg FILE] [--json] [--internal-only]
                   [--declared-only]

codegraph domain-facts [model.jsonl] [--framework spring] [--out FILE]
                   [--internal-only] [--declared-only]

codegraph dataop   [model.jsonl] [--out FILE] [--name NAME]
                   [--boundaries FILE] [--scope SEL]...
                   # the model as a Specy Data & Operation model (.dataop,
                   # observed); what was not lowered is counted on stderr

codegraph domain   [model.jsonl] [--out FILE] [--name NAME] [--boundaries FILE]
                   [--contexts FILE] [--insights FILE] [--level module|directory]
                   [--depth N] [--scope SEL]... [--min-confidence X]
                   # the model and explain's answers as a Specy domain model
                   # (.domain, observed); reads the store read-only

codegraph domain contexts [model.jsonl] [--out FILE] [--insights FILE]
                   [--level module|directory] [--depth N] [--estimate | --dry-run]
                   [--yes] [--provider P] [--model SLUG] [--json]
                   # a model writes the contexts file in one call, checked on
                   # receipt; a file a person edited is never replaced

codegraph behaviour [model.jsonl] --boundaries FILE [--out FILE] [--html FILE]
                   [--via facts|candidates|dispatch] [--exclude SEL]...
                   # every entry point with its flow, its rules, its structures
                   # and its exits (codegraph.behaviour/1), and a page to browse it

codegraph scenarios targets [model.jsonl] --boundaries FILE --entry ID|NAME
                   [--fail RULE]... [--pass RULE]... [--via facts|candidates|dispatch]
                   [--exclude SEL]... [--out FILE] [--json]
                   # one entry's rules on its request path, in flow order, each
                   # with its path and conditions (codegraph.scenarios/1)

codegraph scenarios join [model.jsonl] --boundaries FILE --entry ID|NAME
                   [--fail RULE]... [--pass RULE]...
                   (--refusals FILE --twin FILE | [--insights FILE] [--contexts FILE])
                   [--via facts|candidates|dispatch] [--exclude SEL]... [--out FILE] [--json]
                   # the same targets, each joined to the refusals of the entry's
                   # command in a domain model: by code or by line, with findings

codegraph explain  [model.jsonl] [--src DIR] [--out FILE] [--dry-run]
                   [--estimate [--price-in USD --price-out USD]]
                   [--provider auto|openrouter|cloudflare|claude-code]
                   [--claude-path FILE]
                   [--model SLUG] [--rollup-model SLUG] [--depth N]
                   [--max-calls N] [--max-tokens N] [--scope IDS]
                   [--include SEL]... [--exclude SEL]... [--levels LEVELS]
                   [--closure none|dependencies|containers|all]
                   [--boundaries FILE | --no-boundaries]
                   [--instructions TEXT|@FILE] [--walk FILE] [--no-directories]
                   [--no-rules] [--concurrency N]
                   [--max-lines N] [--max-scc N] [--terms N] [--force] [--retry-failed]
                   [--export | --import FILE] [--yes] [--json]
                   [--framework spring] [--internal-only] [--declared-only]

codegraph walk     [model.jsonl] [--walk FILE|explain] [--prompt TEXT | --prompt-file FILE]
                   [--instructions TEXT|@FILE] [--name N]
                   [--include SEL]... [--exclude SEL]... [--levels LEVELS]
                   [--closure none|dependencies|containers|all]
                   [every run flag of explain but --scope and --terms]
codegraph walk     --print-definition [explain]
                   # a codegraph.walk/1 file to start from; no model read

codegraph insights [model.jsonl] [--store FILE] [--walk N] [--json]
                   [--id ID | --failures | --runs |
                    --word WORD | --glossary MODULE_ID | --polysemy | --concerns |
                    --rules [--kind guard|branch|loop] [--unmatched] |
                    --level operation|type|module|directory --concept NAME
                    --min-confidence X --max-confidence X --limit N]

codegraph scm      [repo] [--since DATE] [--out FILE] [--json]

codegraph snapshots [repo] --jar FILE (--every N | --tags)
                   [--store FILE] [--src DIR] [--json]

codegraph history  [history.jsonl] [--top N] [--json]
                   [--report summary|hotspots|authors|coupling|hidden|deadweight]
                   [--min-support N] [--min-confidence PCT] [--model FILE]
                   [--rank classic|branchy|tangled|fragile]
                   [--serve [--port N] [--host ADDR]] [--city FILE]

codegraph timeline java:com.acme/Basket [--store FILE] [--json]

codegraph replay   [--store FILE] [--name STR] [--history FILE] [--out FILE]
                   [--serve [--port N] [--host ADDR]]

codegraph profiles [--lang java] [--json]
```

## Commands

### `validate`
Checks one or more models against their language profile and the graph
invariants: closure (no reference to an unknown id), no self-reference,
provenance vocabulary, the `candidates` rule, anchors, and conflicting
redeclaration. Exit `3` means the model has findings. This is the conformance
gate an extractor must pass; the same check runs in the property suite and CI.

### `analyze`
Reports over the loaded graph, folded to `--level module` (default), `type` or
`directory` (below):

| `--report` | What it answers |
|---|---|
| `deps` | who depends on whom, with the number of base edges folded into each arrow |
| `cycles` | strongly connected components, each with its Structure101-style tangle score and the minimum feedback set — the cheapest cut that leaves the graph acyclic; exit `3` when any exist |
| `coupling` | afferent/efferent coupling (Ca/Ce), instability, per module or type |
| `wiring` | framework injection points and their corpus candidates, from the Spring profile; an inference, labelled as one |
| `flow` | the ORDERED call tree behind `--from ID` (an invocable, nameless included) or every classified entry (`--from entries`, needs `--boundaries`): calls, raises and — with `--boundaries FILE` — exits in anchor order, each invocable expanded once (later: a ref). `--via` as reach, every inferred step marked; `--max-depth N` cuts the unbounded tree; `--exclude SEL` (repeatable) keeps a flow out of what a selector matches, counted; getters with nothing beneath are hidden and counted unless `--show-accessors`; `--json`, or `--format mermaid` for one flow as a sequence diagram. Reads the base graph: `--level`, `--depth`, `--internal-only`, `--declared-only`, `--top` are refused. docs/boundaries.md BD-12 |

#### The directory level

`--level directory` folds every entity to the directory its file is written
in (PLAN §28.3). A directory is a module whose `definedIn` names a directory
row of the file table; the extractor writes one for every directory between
the model root and a corpus file. `--depth N` folds to the ancestor directory
N segments below the root instead, and a file written higher up than that
folds to its own directory. A file at the root folds to its own module and a
stub folds to its stub module, as at module level.

| `--report` | What it folds at `--level directory` |
|---|---|
| `deps` | the import edges alone (`layer: import edges only, directory -> directory`). A directory is a coarser module, and at module level `deps` is the import graph |
| `coupling`, `cycles` | every edge kind, as at the other levels |
| `wiring` | the base graph, whatever the level, as before |

An import between two files of one directory becomes a self-loop. `deps`
prints it with `(self)` and `--json` sets `selfLoop: true`, as at type level;
`coupling` leaves self-loops out of Ca and Ce; `cycles` lists them under
"self-dependencies after folding", never as a cycle.

The header states `level:  directory`, and `depth:  N` on the next line when
`--depth` is given (`"depth": N` in `--json`). Without `--depth` that line and
that key are absent, so every report at `--level module` or `type` keeps its
bytes. `--depth` is a usage error (exit `2`) when its value is not a whole
number >= 1, when `--level directory` is not given, and with the reports that
read the base graph (`entrypoints`, `outbound`, `reach`, `flow`), as `--level`
is.

On the TypeScript fixture (extracted with `--src fixtures/typescript/src`),
`--depth 1` gives the two top directories, `legacy` and `packages`, beside
the three stub modules and the ambient `declare module "legacy-lib"` block,
which is under no directory:

```console
$ codegraph analyze fixtures/typescript/expected/model.jsonl --report deps --level directory --depth 1 --no-cache
cache: not used — disabled by --no-cache. Reading the model.
fold(directory): 22 base edges aggregated into 4; 0 dropped (an endpoint has no directory container in this view); 0 entities unplaceable.
codegraph analyze — deps
models: fixtures/typescript/expected/model.jsonl
level:  directory
depth:  1 (segments below the model root)
view:   all (nothing filtered — stubs and inferred edges included)
layer:  import edges only, directory -> directory

nodes: 6
edges: 4 aggregated dependencies, ranked by weight descending (base edges aggregated), ties by (from, to)

nodes
  ts:<lib>               module     members=14  external (stub)
  ts:<unresolved>        module     members=2  external (stub)
  ts:@megacorp%2Fledger  module     members=1  external (stub)
  ts:legacy#dir          directory  members=11
  ts:legacy-lib          module     members=7
  ts:packages#dir        directory  members=182

dependencies
  legend: '->' a declared fact · '~>' carries a derived or dynamic-candidate inference
  ts:packages#dir -> ts:packages#dir        weight=19  kinds=import  provenance=declared  (self)
  ts:legacy#dir   -> ts:legacy#dir          weight=1  kinds=import  provenance=declared  (self)
  ts:packages#dir -> ts:@megacorp%2Fledger  weight=1  kinds=import  provenance=declared
  ts:packages#dir -> ts:legacy-lib          weight=1  kinds=import  provenance=declared
```

Without `--depth` the same report has nine nodes: the five directories that
hold a file directly (`legacy`, `packages/order/src`, `packages/order/src/legacy`,
`packages/order/src/ui`, `packages/pricing/src`) and the same four modules. A
directory that holds no file at the chosen depth is not a node.

Two limits:

- The TypeScript, Python and Elixir extractors write directories; the Ruby,
  Java and C# ones do not. Java and C# models have packages and namespaces,
  which nest already, and a Ruby model files only: on a model without
  directories `--level directory` gives the module fold's nodes and edges.
- The root is not an entity, and a directory's key is its path from the root.
  A model extracted with `--src src` and one extracted with `--src .` hold
  different directories: in the second, `src` is one, and every depth counts
  one more segment.

### `export`
The folded graph as `dot`, `json`, `csv` or `plantuml`. Every rendering keeps
the fact/inference distinction visible: in DOT and PlantUML a solid edge means
every folded base edge is `declared`, a dashed one contains an inference; stub
nodes are dashed and grey (`<<stub>>` in PlantUML). At `--level module` the
PlantUML element is `package`; at `type` it is `class` — the element follows
what the node *is*, and the title carries level and view.
`--level directory [--depth N]` is as for `analyze`; the exported graph is the
whole fold, every edge kind, the one `coupling` and `cycles` read. A directory
is a PlantUML `package` with the stereotype `<<directory>>`, and the depth is
stated where the level is: the PlantUML title, the DOT comment, and the CSV
`level` cell (`directory (depth 1)`).

### `import`
Builds `model.db`, the SQLite analysis store, beside a `model.jsonl`. The store
is a derived, disposable cache — never the contract — that lets repeat runs
skip parsing and lets you query the graph yourself
([SQL cookbook](sql-cookbook.md)). With `--at SHA` the model is appended as a
snapshot: revisions accumulate in one store, keyed by the natural key across
time, and `timeline` and `replay` read them.

### `query`
Runs one SQL statement over a model's store and prints its rows — the SQLite
that builds the store is in the binary, so no `sqlite3` is needed
([SQL cookbook](sql-cookbook.md) for the schema and the recipes). The model
comes first and is required; the statement follows it, quoted, or comes from
`--file`. A `model.db` is accepted in place of the model. The two helper
views, `node` (one row per entity, with the rendered id every report prints)
and `dep` (one row per edge, its names resolved), are created for every run;
`query --views` prints their SQL for another client.

```bash
codegraph query app.jsonl "SELECT kind, count(*) AS n FROM node GROUP BY kind ORDER BY n DESC"
codegraph query app.jsonl --file reach.sql --param id='java:com.acme.order/Order.discount(int)' --json
```

**It never writes**, and that is held twice: the store is opened read-only,
and the text must be ONE statement beginning with `SELECT`, `WITH`, `VALUES`
or `EXPLAIN`. The second rule is not redundant — a read-only SQLite handle
still executes `VACUUM INTO 'file'`, which writes a copy of the database
anywhere on disk — and a second statement after a `;` is refused rather than
silently ignored, which is what SQLite itself would do with it.

**Parameters are bound, never pasted into the text:** `--param NAME=VALUE`
binds `:NAME`, so an id with parentheses, commas or quotes needs no escaping.
A value that is a whole or decimal number is bound as a number, anything else
as text. A parameter the statement names and nobody gave is an error, not a
NULL: SQLite would bind NULL, return no row, and that would read as "there
are none".

**One statement builds on another's saved rows:** `--param-file NAME=FILE`
binds `:NAME` to the whole text of a file, always as text. With a result saved
by `--json`, `json_each(:NAME, '$.rows')` gives one row per saved row, each an
array: `json_extract(r.value, '$[0]')` is its first column. So a list of ids
is never retyped on a command line, and what a result was computed from is a
file that can be opened. One name is bound once: by `--param` or by
`--param-file`.

The rows go to stdout as an aligned table, as CSV (`--csv`) or as a
`codegraph.queryResult/1` document (`--json`: `columns`, `rows` as arrays,
`total`, `truncated`). At most 50 are printed unless `--limit N` or `--all`
says otherwise; which store answered and how many rows there were — "0 rows."
included — go to stderr. Every refusal, SQLite's own included, is a usage
error (exit 2) carrying SQLite's message; a file that is not a model is a
finding (exit 3), as everywhere.

`query` is what the discovery skills of the Claude Code plugin run
(`plugin/`, PLAN.md §24): each step's statements are files in
`plugin/queries/`, run with `--file` and `--param`, their `--json` rows saved
in the walk's workspace and handed to the next statement with `--param-file`.
The guide's preflight runs `query --views` to find out whether the
`codegraph` it found is recent enough for the steps.

### `serve`
Opens the model browser on port 4177 (every interface unless `--host` narrows
it): ONE page over the model, built from one graph under one view. Its tabs:
**Navigate** — a searchable, virtualized tree (modules → types → members) and,
for the selection, incoming and outgoing dependencies classified by role, with
the member that carries each, its provenance and its source anchor; **City** —
the 3D code city, full-width, where a selected building's panel offers *Open
in navigator* and lands on that type's Navigate entry with its dependencies;
**Graph** (Cytoscape), **Cycles** (the precomputed tangle report),
**Coupling** (ranked metrics) and **Vocabulary** — the words of the selected
scope's names (the corpus until a module or a type is selected; a member
shows its type) as the cloud `vocabulary --svg` draws, measured in the page's
font, and as a table of weight, occurrences, carriers and spread, with class
chips and a top-N slider. The city's channels are the `city` flags below, so
the page's city is exactly the artifact `city` would write. The server hands
out `/navigator.json`, `/city.json` and `/vocabulary.json` (the vocabulary
under its default weights and technical list); stdout stays empty.

Clicking a word on the Vocabulary tab lists **the names that carry it** in
that scope, heaviest first, each one click from its node in Navigate (a
member reveals its type). The artifact counts and never lists, so this is the
server's second lookup, `/carriers.json?term=WORD[&scope=ID][&class=CLASS][&limit=N]`,
answered from the model it holds: the row's weight, occurrences and carriers,
and the first `limit` (200) of them, whose weights add up to the row. An
unknown scope or term is `404`; a request with no term, a class that is none
or a text the scope speaks as two terms (`class` then chooses) is `400`.

When `explain` has been run, a selected type or module also shows **what the
model wrote about it** — the description, the domain concept, the model and
its claimed confidence, and the structured block on demand — marked as an LLM
inference in the same colour and badge family as a `derived` dependency, never
as an extracted fact. That comes from the server's one route that is not an
artifact, `/insight.json?id=…`, looked up in `<model>.insights.db` beside the
first model (or `--insights FILE`) when asked for. With no store the route
answers 404 and the page looks exactly as it did.

`--insights FILE` may also name a walk's store (`<model>.N.walk.db`, written by
`walk`): the server reads whichever walk the store's header names, and the
panel shows that walk's answer in the same inference frame — the badge "LLM
answer", the walk's name, the model and its confidence, then the answer, every
declared field by its name, and the description. On a walk's store
`/insight.json` answers with one more key, `walk` (the walk's name), right
after `status` — on `explained`, `failed` and `unknown` alike, and never on
explain's answers, whose keys are unchanged — and `/glossary.json` answers
`no-store`. One store per page: explain's or one walk's.

Over the same store, a clicked word on the Vocabulary tab also shows **what
the explanations under that scope said it means**: each module's
reconciliation (and the types that disagree on it), then each explained
entity's entry — its concern, sense and confidence, and the identifiers the
word is in — in the same inference colour and badge, each one click from its
node (an operation reveals its type). That is the server's third lookup,
`/glossary.json?term=WORD[&scope=ID][&limit=N]`: the entries of the entities
the model folds under the scope, as the carriers are, from the store's word
index; the first `limit` (200) of each list, and their totals. An unknown
scope is `404`, and so is having no store (the tab then shows nothing); no
term, or a limit that is no whole number, is `400`. Navigate's explanation
panel shows the same words for a selected type or module, with their
meaning, in its structured block.

**`--app`** is the same page as the daemon behind the desktop app (and the
development loop for it: run it from a checkout, open the URL in a browser).
No model on argv. It binds `127.0.0.1:0` unless `--host`/`--port` say
otherwise, prints exactly one JSON line on stdout — `{"port":N,"token":"…"}`
— and serves every route under `/<token>/`: the page, `app` (the registry
and the current project), `recent`, `navigator.json`, `city.json`,
`vocabulary.json` (no `carriers.json` or `glossary.json`: the daemon holds no
model or store between jobs, and the tab shows the counts without the names),
`POST jobs` with `{"src": DIR-or-model.jsonl, "extractor"?: NAME}` and the
`jobs/current` event stream (`started`, `phase`, `progress` — the
extractor's own stderr lines — `done`, `failed`; `idle` when nothing runs).
Anything outside the token is `404`; a request whose `Origin` is not the
page's own is `403`. One job at a time (`409` while one runs); a folder
several registered extractors claim is a `422` question the page asks, never
a guess; a `model.jsonl` opens with no extractor at all. `--extractors FILE`
is the registry, a JSON list of `{ name, path, extensions: [".java"],
launch?: exec|java|node, env? }` — the daemon runs an entry under the
extractor command-line contract and never names a language; without it only
`model.jsonl` files open. `--data-dir DIR` (default: the OS application-data
directory, `codegraph/` under it) holds each opened folder's `model.jsonl`,
its `model.db` cache, the two artifacts and a `project.json`, plus
`recent.json`; reopening a folder whose claimed files have not changed (path,
size, mtime) skips the extractor, and the build too when the flags have not.
The process exits when stdin reaches EOF or on SIGTERM, killing a running
extractor — the shell holds stdin open and closes it on window close.

**The single-executable image.** `./build.sh --ts --sea` folds the CLI, the
daemon and both frontends into one Node single-executable,
`packages/cli/dist-sea/<rid>/codegraph`, for the platform that builds it —
the desktop app's backend and a `codegraph` that needs no Node installed.
Every command above works from it unchanged; `serve` and `serve --app` serve
the page from the image's own assets. A `.js` extractor (`snapshots
--extractor`, a registry entry with `launch: node`) then runs under the
`node` on PATH, since the image is not one. Its gates —
`scripts/sea-smoke.mjs`, run by `test.sh` and CI on every platform — are
`--version`, `analyze` byte-identical to the ESM build, `serve --app`
answering the page, `walk` (both `--print-definition`s and a dry run over the
Java fixture) answering as the ESM build does, and `insights --walk` reading a
walk's store (summary and `--id`) as the ESM build does.

### `city`
Writes the code-city artifact (`city.json`): modules as districts (nested when
the model declares package containment), types as buildings whose height and
footprint follow the chosen metrics, type dependencies as roof-to-roof arcs.
`--layout` adds placement (the viewer needs it). Built-in
metrics: `degree`, `fanIn`, `fanOut`, `fields`, `loc`, `members`, `methods`,
`one`; open forms `attribute:<key>` and `sum:<key>` reach any measure the
extractor emitted (`--height sum:cyclomatic` builds the complexity city).
With the change-history side-car `codegraph-metrics --history` writes beside
the model (or `--history-metrics FILE`), `history:<measure>` reads the type's
own blame and `history-file:<measure>` its file's history
(`--height history-file:churn_recent`; docs/metrics.md §4).
`vocabulary:<word>` is the word's weight in the names of the type and its
members — the Vocabulary tab's type scope, under the default weights — so
`--height vocabulary:order` shows where `order` lives. A type whose names
never say the word weighs 0; a stub, whose names the vocabulary never reads,
is unmeasured; a word no name in the view says is a usage error.
Unmeasured metrics are drawn at the channel minimum and labelled unmeasured.

### `navigator`
Writes the navigator artifact (`navigator.json`): the tree, one classified
dependency row per base edge, and the cycle/coupling reports. Type and module
nodes carry their entity id, which is how the city's buildings address them.

### `vocabulary`
The words the model's names are made of (never source): each `TNamed`
entity's name split into words, classed `domain`, `technical`, `keyword` or
`short`, and weighted by the role of what carries it. A type's or module's
name weighs 8, an attribute's 4, an operation's 3, a parameter's or local's
1, and the qualifier of a qualified name (`com.acme` of `com.acme.order`) 1.
No flag prints the corpus's 40 heaviest domain words; `--level
directory|module|type` one block per scope, ranked by distinct terms (the
cognitive-load report), a directory's words being every name below it;
`--scope ID` one directory, module or type, or an operation counted on demand.
`--weights` and `--technical FILE` change the scheme, and the header says
which one counted. `--drift FILE` compares with a glossary, one business term
per line: the terms no scope of `--level` says (exit `3`), the ones it says
and where, and the domain words no term contains. `--drift-insights` sets the
classes against what `explain` judged (M19c): it reads the insights store beside
the first model (`--insights FILE` names another), classes each word a model
defined as the list does in that entity's language, and lists the technical
words a model called domain somewhere, then the domain words it called
technical, the most judgements against first (`--top N` per list, 40 by
default), each with the judgements against it, surest first: confidence,
sense, and the identifiers in which entity (five per word, and how many more:
`--json` lists every one). With `--drift FILE` it adds the business terms against both: each
word's class and the model's concerns, and why the term drifts (`list`,
`model`). The judgements are inferences and never set the exit code; `--drift`
still exits `3` on a term the corpus never says. `--scope`, `--level`,
`--class` and `--svg` do not apply to it; records of entities the model or the
view does not have, and records explained under prompt 1, are counted on stderr.
`--json` gives `report: "drift-insights"`. `--out FILE` writes the
`vocabulary.json` artifact (`codegraph.vocabulary/1`) beside the report.
`--svg FILE` draws the cloud of the one scope reported — the corpus, or
`--scope`'s — from the words `--class` and `--top` pick: size on the square
root of the weight, colour by class and nothing else, a legend stating the
scope, weights, view and technical list, the same bytes on every run.
[`vocabulary-broadleaf.svg`](vocabulary-broadleaf.svg) is BroadleafCommerce's,
drawn with `--top 80`. One word across the city is the `city` metric
`vocabulary:<word>` (above):
[`vocabulary-city-broadleaf.png`](vocabulary-city-broadleaf.png) is
BroadleafCommerce's city with `--height vocabulary:order`. Design record: [vocabulary.md](vocabulary.md).

### `domain-facts`
One JSON artifact (`codegraph.domainFacts/1`) with one dossier per corpus
type, every fact the model holds about it pre-joined: annotations with their
written arguments, fields joined to their declared types, operations with
their invocations, accesses and throw sites. A module's summary lists, under
`operations`, the invocables written in it outside any type and any other
invocable (a module's functions; absent when there are none, so a Java model's
artifact is unchanged; docs/analyzer.md AN-12c). `--framework spring` adds the one
inference layer (stereotypes, entry points, injection candidates), labelled as
such. Deterministic: two runs over one model are byte-identical.

### `behaviour`
What the code does when the outside calls it (docs/behaviour.md). For every
entry point the boundaries file classifies — `--boundaries` is required:
nothing else says what an entry point is — the document holds the ordered
steps of each operation within reach (calls, raises, exits), the raise sites
as rules with what each writes and the conditions it is written under, the
structures the request side names, and the systems reached. `--out` writes
the JSON (`codegraph.behaviour/1`; stdout without it, unless `--html` is
given), `--html` one self-contained page that carries the document and
fetches nothing. `--via` is the flow's (default `dispatch`: a call through a
declaration continues into every implementation, each marked a candidate);
`--exclude SEL` (repeatable) keeps flows out of test code and test doubles,
and the document lists the terms. What it holds is counted on stderr. It reads
no source file: a route, an error code and a condition are there only when the
model's extractor wrote them on the edge (MM-9: TypeScript today).

### `scenarios`
For each rule of an entry point, a run it refuses and a run that succeeds
(docs/scenarios.md, PLAN.md §32). Two verbs are built: `targets` and `join`.
A missing or unknown verb is a usage error that lists them; `write` and `run`
come later.

`scenarios targets` builds the behaviour document exactly as `behaviour`
does (`--boundaries` required, `--via` and `--exclude` the same, same
defaults), then reads one entry's targets off it: `--entry` is the entry's
id, the name it declares or its label, exactly; none, or several, is a usage
error that lists the candidates (for none, at most 20, those that declare a
name first). A target is a rule on the entry's request
path (BH-5), in flow order, with its path from the entry, the conditions a
run must pass on the way (`outer`), the site's own condition (`own`, a
reading), the request rules met before it (`before`, a reading), and how many
request-side calls enter its operation. A path through a dispatch candidate
is marked `candidate`, not refused. `--fail RULE` and `--pass RULE`
(repeatable) select rules: a rule number, a code (every rule within reach
that carries it) or `CODE@file:line`; with neither, every request-path rule,
both ways. A number holds for one `--via` and one set of `--exclude`: rules
are numbered by file and line over the whole document, so leaving a
directory out renumbers them; `CODE@file:line` survives. A selector naming no rule within reach is a usage error that lists
the entry's codes; one naming a `stored` rule is listed under `refused`, and
the stored rules nobody named are counted. Text on stdout by default,
`--json` the `codegraph.scenarios/1` document; `--out FILE` also writes the
document. Two runs are byte-identical.

`scenarios join` reads the same targets (same flags, same selection) and joins
each to the refusals of the entry's command in a domain model (SC-10 to
SC-14). A DERIVATION, printed with what joined each pair. Two sources:

- `--refusals FILE --twin FILE`: a `codegraph.refusals/1` document (SC-12), to
  be written by Specy's synthesis, joined BY CODE; the entry's command is the
  twin document's binding of the name the entry declares. One without the
  other is a usage error that says why. Both are checked before any model is
  read; a fault is a usage error listing every fault with its JSON path.
- neither: the model `codegraph domain` lowers (the same function, the same
  `--boundaries`, `--contexts`, and `--insights` or `<model>.insights.db`,
  read-only; no store stops with `domain`'s message), joined BY LINE: a
  precondition's throw-site line against the rule's place, any operation of
  the model (one other than the handler is printed `stated in` it), where the
  join by code stays within the handler's refusals. `--insights` or
  `--contexts` beside `--refusals` is a usage error; so is any of the four on
  `targets`.

The text prints the entry, its command and what settled it, each target in
flow order with what it joined (`by code CODE`, `by line FILE:LINE`, and
where the model states the refusal when that is not the handler), then the
findings (`no-command`, `no-model-rule`, `shared-code`, `model-only`,
`stored-only`). `--json` prints the document with its `join`, `--out` writes
it besides. What was read and how many targets joined go to stderr. Exit 0,
3 when the models are not clean, 2 for a usage error.

### `dataop`
The model lowered into a Specy Data & Operation model (`.dataop`) at the
`observed` level (PLAN.md §26): corpus modules become `module`s, named types
`struct`s (a nested one keeps its path as one quoted name, `@"Basket.Line"`),
fields with a receiver the `schema` (the fields of corpus supertypes flattened
in, each with its own `// source:`, a `// NOTE:` naming the supertypes),
fields without one and module-level values `global`s, invocables
`operation`s (a constructor `operation new(…): Struct on module`; a lambda's
edges folded into the operation it is written in; a nameless invocable that
nothing invocable encloses, such as an arrow bound to a module-level `const`,
or that `--boundaries` names an entry, is an operation of its own, named after
the declarations it is written in and the line it starts on,
`@"createApp#12"`; docs/dataop.md §2.1). An operation's clauses come
from one edge kind each: `errors` from `throws`, `depends on` from calls into
the model (`?` for a `dynamic-candidate` and every candidate), `uses` from
calls into a stub, `reads`/`writes` from accesses (`_.field` through the
receiver, `param.field` for a write through the one parameter typed by the
field's owner). Libraries and the modules `--scope` leaves out are
`external`. Where the model holds no fact the text says `opaque`, `?` or a
finding (`branching` above cyclomatic 1, `blind-spot` for a write the rules
cannot attribute) and never guesses; flows, contracts, states, descriptions,
lineage and domain links are not written. The header comment says, per
language, whether `TWithReceiver` is read as a fact (Java at contract 1.2.0)
or the fallback holds (every field a schema field, every method attached),
and whether the language's type table is empty (every language but Java).
`--boundaries FILE` (a `codegraph.boundaries/1` file or a stack table) marks
the entry inventory's operations `entry`, or `entry?` for a row it inferred
(an uncalled operation an `operations` rule names, a `concept`); an entry the
inventory names that is no operation of the text is counted on stderr by why
(not declared by the model, no invocable, outside the scope). An uncalled
operation that no rule names is not marked: that nothing calls it is a
position in the graph, which is not what the mark means, and stderr counts
those rows; `--scope SEL` (repeatable, any of them) lowers only
the modules it matches or that hold a match; `--name` names the model
(default: the last segment of the model's root, kebab-case). stderr counts
what was lowered and what was not: opaque types, the nameless invocables
lowered as operations (enclosed by nothing, named entries), folded, or with
nothing above them, and every
`invocation`, `access` and `throws` edge not declared, by reason. Two runs
print the same bytes. It reads the `.jsonl`, never `model.db`.

### `domain`
The model and explain's answers lowered into a Specy domain model (`.domain`)
at an `observed` level (PLAN.md §31.7, §31.10; docs/domain.md): modules, the
concept each type was answered (entity, aggregate, value, services,
repository, events, command, query, interfaces) with its fields, references
and identity, enums, operations in their owner (five rules, the first that
decides), `safe`, preconditions joined to the throw sites, `emits`,
invariants and state machines, each element and clause with its
`// source: file:lines <basis>` (`declared`, `derived`, `claimed`) and its
`// FINDING:` lines. It opens explain's store (`<model>.insights.db`, or
`--insights FILE`) READ-ONLY and writes nothing but `--out`; with no store it
stops (exit 2) and says that explain has not run. Each record of prompt 3 is
a reading; a record of an earlier prompt is skipped, and a `note:` counts them
by origin: those a model wrote, which an explain run would ask again (and pay
for), and the templated ones, which it would rewrite with no call. `--boundaries FILE` (a
`codegraph.boundaries/1` file or a stack table, read as `dataop` reads it)
gives the commands and queries its inbound entry points imply, and its
entries are set against the store's stamp: when the store was built with
other entries, or with none while the file stands some apart, a `note:` says
that explain was run without this file and that those entry points have no
reading of their own. `--level directory [--depth N]` makes each domain
module the directory of its files (a model with no directory prints the same
text); `--scope SEL` lowers only the modules it matches; `--min-confidence X`
(default 0.5) is the floor below which a concept is written with
`candidate-concept`; `--name` names the model, the context taking it in
PascalCase. stdout carries the text; stderr the notes and the summary (what
was lowered, owners by rule, findings by code, what was not lowered by
reason). Two runs print the same bytes.
`--contexts FILE` reads a `codegraph.contexts/1` file (docs/domain.md DM-24),
checked before any model or store, every fault listed with its path: each
module goes into the one context whose patterns (boundaries patterns, BD-4)
name it, and a module two contexts name refuses the file, also when the
directory fold brings two contexts' files into one module; the modules no
context names go into one more context named after the model, listed on
stderr. The text then holds the `organization` with its `subdomain`s, each
`context Name (SHORT) observed` with `models` and its `map`: the pattern is
the file's (`said`), the position the folded import graph's, the context
that depends being downstream; `unqualified-dependency` and
`mutual-dependency` are written where the file states no pattern or the two
import each other (DM-25). Without the flag, one context named after the
model, as before.
`domain contexts [model.jsonl]` has a model write that file in ONE call,
from the modules the lowering prints, their descriptions and their
bounded-context and shared-kernel hints (the store, read-only), the folded
imports and the words two modules use in two senses (DM-26). It is
`boundaries propose` for one call: `--estimate` and `--dry-run` make none,
the estimate and `[y/N]` come first (`--yes` skips it, no terminal refuses),
the provider flags are explain's; the answer is checked on receipt (a
pattern naming a module the model does not hold or matching nothing is
dropped, of two patterns naming one module the broader is dropped, a
context left empty goes) and the file that remains parses and lowers with no
fault; it is written to `--out` (default `<model>.contexts.json`) with a
`proposal` header, and a file there that a person wrote or edited is left
as it is: the proposal goes to `FILE.proposed` and the diff to stdout. Each
form refuses the other's flags.

### `explain`
Walks the graph bottom-up — leaf operations, then callers, then owning types,
then modules — and asks a language model to explain each unit, feeding every
prompt the explanations already written for the unit's dependencies. Output is
the side-car `<model>.insights.jsonl`; `model.jsonl` is never touched. The
working copy is a SQLite store beside it, `<model>.insights.db` — every
finished unit is committed as it arrives, so a killed run loses nothing it paid
for, and the side-car is that store's export, written when a run ends. The
store is **not a cache** (unlike `model.db` it is never rebuilt: a newer or
foreign one is a usage error, and there is no fallback without SQLite); a
side-car with no store beside it is imported by the first run that writes, and
one edited by hand is warned about and overwritten unless taken with
`--import FILE` (replaces the store's records; asks, or `--yes`). `--export`
writes the side-car from the store and stops — after an interrupted run, or a
deleted file. Neither flag reads the model or needs a key. Both carry the
header's `entries` stamp with the records (below), so a store imported from a
stamped side-car is run with its boundaries file too.
Mutually dependent units (a cycle) are explained as one unit. Re-runs redo
only what changed (Merkle fingerprints over inputs, never over explanation
text). The model calls go through one of three adapters of one port
(`LlmClient`, in `@codegraph/llm`): `--provider openrouter` needs
`OPENROUTER_API_KEY`; `--provider cloudflare` (AI Gateway) needs
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` [+ `CLOUDFLARE_AI_GATEWAY_ID`];
`--provider claude-code` needs an installed and logged-in Claude Code and no
key — it runs the CLI in headless mode (`claude -p`), one process per call, so
`--concurrency N` is N processes and `--max-tokens` does not apply (the CLI has
no output cap; the flag is noted and ignored). The binary is `--claude-path
FILE` (which implies `claude-code` under `auto`, and is refused with a key
provider), else `CLAUDE_CODE_PATH`, else `claude` on `PATH`, else the known
install locations; naming one that does not exist is an error, never a
fall-through.
On Windows, an npm-global `claude.cmd` is found but cannot run (the adapter
spawns without a shell, and Node refuses `.cmd`/`.bat` there: `EINVAL`); use
the native installer's `claude.exe` (`%USERPROFILE%\.local\bin\claude.exe`),
with `--claude-path` if needed.
`auto` (the default) takes the one that is configured, and with several
OpenRouter, then Cloudflare, then Claude Code: a key is deliberate, an
installed CLI is ambient. `--dry-run` and `--estimate` need none of it. A
fourth adapter, the Anthropic API with an API key, is a named slot for later
(PLAN.md §21.6). `--model SLUG` overrides the model for every unit; it defaults
per provider: `openai/gpt-5.6-luna` (`author/model` form) on OpenRouter and
Cloudflare, `sonnet` on Claude Code — an alias the CLI resolves to the latest
Sonnet. The fingerprint carries the slug as requested (`sonnet`), each
record's `model` the id that served (`claude-sonnet-5-5`): a new Sonnet
behind the alias does not re-explain what was explained; a full id in
`--model` does. The trailer's cost on Claude Code is the CLI's
`total_cost_usd` at list price — a subscription is billed by its plan.
`--rollup-model SLUG` overrides it again for types and modules. The slug is
part of each record's fingerprint, so a new model re-explains what it covers.
A run that makes model calls first prints its token estimate on
stderr and asks `[y/N]`; `--yes` (`-y`) skips the question, and without an
interactive terminal it is required. A unit that could not be explained exits
`3` and leaves a failure record (`t:"f"`: entity, reason, HTTP status) in the
side-car; `--retry-failed` redoes just those units and their direct
dependents. A `401`/`402`/`403` aborts the run instead of failing every
remaining unit the same way; `--max-tokens N` caps what one answer may cost,
which on a prepaid account is what keeps a low balance from refusing every call.
Each unit is also asked for the meaning of the words its names spell (`words`:
its own name, an operation's parameters, a type's fields, split as `vocabulary`
splits them), and a module reconciles what its types said into a `glossary`
of its heaviest `--terms N` words (default 60) that a type defined. Design record: [insights.md](insights.md).

`explain` is the built-in walk of the engine `walk` runs on (below), and takes
its selection and its instructions the same way, without changing its question,
its blocks or its store. `--include SEL` / `--exclude SEL` (repeatable, one
selector term each, any of them; exclude wins), `--levels a,b` and `--closure
none|dependencies|containers|all` choose the units asked; `--scope a,b` is
`--include id:a --include id:b` — a unit is explained when its member, its
nearest type or its nearest module is one of the ids, so a sub-package is not
reached through its parent (`--include 'module:com.acme.order**'` is the
sub-tree) — and keeps its own check that each id exists. `--instructions
TEXT|@FILE` appends a paragraph to every system message. `--levels` names
`operation`, `type`, `module` and `directory`; unless given it is the first
three, and a directory is a unit only when the level is named: asked after the
files and directories written in it, it answers a module's block with an empty
glossary. By default every prompt whose unit is written under a directory
shows the directories above it, with the names written directly in each
(`context.directories`); the plan and the estimate then print `directories:
shown in N prompts, ~T prompt tokens (in the totals); K of the units they ask
hold a record and are asked again`, a line absent when no prompt to send shows
the section (a model without directories, Ruby's, Java's or C#'s, moves not
a byte).
`--no-directories` turns the section off: adding, removing or renaming a file
asks again every unit written below its directory, and what depends on them,
which a codebase whose files move may not want to pay. A store keeps the
choice it was filled with, either way: switching asks again every unit that
shows the section. **Upgrading:** a store filled before this version, on a
model that now holds directories (a TypeScript, Python or Elixir model
re-extracted), is asked
again for nearly every unit on its first default run (`K of the units they
ask hold a record`); `--no-directories` keeps it whole, at the cost of one
`note: the definition changed since this store was written: no unit it holds
is asked again (the change moves no fingerprint); --out FILE keeps both.`
(insights.md IN-16).

**Rules (PLAN.md §30).** By default every operation that is asked is also
asked the rules it holds itself: one item of `rules` per conditional
construct (an `if`, a conditional expression, a `switch` clause, a loop, an
early exit), with its `kind` (`guard`, `branch`, `loop`), the predicate
(`when`) over the `inputs` it reads, its `effects` (`write`, `raise`,
`return`, `call`, `emit`, each with a `target` and a `value`), the effects of
the else arm (`otherwise`) and the line that decides it (`token`, `at`). The
operation's source is then shown with its file line numbers. A rule is the
model's reading, never a fact of the code model. **What is kept is checked on
receipt:** a rule whose `at` is not a line of that operation's own shown
source, or whose line does not hold `token`, is dropped, and the record's
metadata counts it (`checks.field.rules.lost`). Each effect then carries
`matched`, written by codegraph from the operation's facts and never asked of
the model: `true` when they hold it (a `write` to a field it writes, a `raise`
of a type it throws, a `call` to a callee it invokes), `false` when the
language's extractor writes such sites and none matches, `null` when no fact
could say (a local, a parameter, a call into an external type, a `return`, an
`emit`). Nothing is dropped on `false`: an extractor may have missed the
site. Where the model holds `under` (the TypeScript extractor), the metadata
also counts the conditional constructs the operation's sites are written
under and the kept rules that sit on one (`rules.under.constructs`,
`rules.under.matched`). A check proves the line and the name, never that the
effect happens under that condition. In a record, `rules` absent
means not asked (a templated member, a record from before, `--no-rules`); an
empty list means asked, and none found. `--no-rules` asks the question as it
was: the plan, every fingerprint, every prompt and every response schema of
before, and a header that says so (`answer: { rules: false }` in its `walk`
digest). **What they cost:** the plan and the estimate print `rules: asked of
N operations, ~R expected (M measured, U assumed), ~T completion tokens (in
the totals); K of them hold a record and are asked again`, a line absent when
no prompt to send asks a rule (and under `--no-rules`); `--json` carries it
as `rules` (`estimates.rules` in a plan). An operation is expected to answer
its cyclomatic complexity less one where the metrics pass measured it, 1
where it did not, at 145 output tokens a rule: the count was set on the two
live runs of M30e (docs/insights.md IN-17, "Measured"), the figure refitted
with the others on two live runs of prompt 3 (IN-9), and the estimate says
so.
**Upgrading:** a store filled before this version asks its asked
operations again on its first default run, and nothing above them: a type,
a module and a directory quote an operation's description and owner, never
its rules. A file handed to `--walk` turns the rules off with
`answer: { rules: false }`.

`--walk FILE` reads a
`codegraph.walk/1` file that may set `select`, `exclude`, `levels`, `closure`,
`context`, `prompt.instructions`, `prompt.entities` (instructions for the
members a selector selects) and `answer.rules`, and is refused for `prompt.task`,
any other `answer` key, `trivial`, another name or version; a flag replaces the file's key. Trivial
members stay templated whatever the selection. A customized run keeps kind
`codegraph.insights/2` and `<model>.insights.db`; its header gains `walk: {
name: "explain", version: "3", digest }` (the digest over the instructions,
and `context: { directories: false }` under `--no-directories`; a plain
explain, the section shown, writes no `walk` key),
and a unit no instruction reaches keeps its fingerprint. When the store already
holds records and the customization changed, the plan's first line (stderr
under `--json`, and before the confirmation's question) says how many units are
asked again and their records replaced. The plan and the estimate print what a
selection leaves unwalked (`selection: N dependencies of the selection are not
walked (…); without a record, shown as NOT EXPLAINED`) and what the next `--closure` would add.
`--retry-failed` meets neither `--scope` nor a selection flag. Explain's JSON
kinds and their keys are unchanged, but for `directories` after `byStatus` in
the estimate when a prompt to send shows the section, and the `directory`
keys of a walk that names the level.

### `walk`
Asks a question of the user's of every selected unit, bottom-up, on the engine
`explain` runs on — the same units, cycle-condensed order, context packs,
fingerprints, plan, confirmation, store discipline and retry. The question is
`--prompt TEXT` (or `--prompt-file FILE`: one task at every level) or a
`codegraph.walk/1` definition, `--walk FILE`: a task per level, instructions
for every prompt and for the members a selector selects, and the fields each
answer carries in a closed grammar (`"string"`, `"number"`, `"boolean"`,
`"string[]"`, `{ "enum": […] }`, `{ "list": { … } }`, each object form
optionally `"nullable": true`). Every answer also carries `answer`, a
`description` of at most 60 words — the line the units above it are shown —
and `confidence`. Neither flag: the default definition (name `adhoc`, a neutral
task). `walk --print-definition` prints it with every key spelled, and
`walk --print-definition explain` prints explain's; neither reads a model.
One prompt version, `3`, is explain's and every walk's: a walk's store written
under version 2 is asked again once on its next run, and the plan, the
estimate and the question count it first (`reasked: N of the N units to ask
hold a record this run replaces …`). An operation level that asks for an
`entity` field is shown `## Types named`, as explain's operations are.

`--include SEL` / `--exclude SEL` take one selector term each, repeatable —
`id:ID`, `kind:K`, `trait:T`, `lang:L`, `name:GLOB`, `module:GLOB`,
`file:GLOB`, `edge:KIND[>TERM]`, `edge-in:KIND[<TERM]` — and a unit is asked
when its member, its nearest type or its nearest module matches an include and
none matches an exclude. `--levels`, `--no-directories` (`context.directories: false`; on a walk
store the first such run prints the notice below with `--name OTHER keeps
both`) and `--closure` are as for `explain`; a
definition's `trivial` is `skip` by default, so trivial members are not asked
(and are shown NOT EXPLAINED to their dependents) unless it says `ask`. The
walk is built over the whole model whatever the selection. `--name N`,
`--instructions`, `--depth` and `--max-lines` replace the definition's keys;
every flag is folded into the definition before it is parsed, so a fault names
its flag (`name (from --name): …`) and the digest is the effective
definition's. `--walk explain` runs explain itself under walk's JSON kinds, on
explain's store; it refuses `--prompt`, `--prompt-file` and `--name`.
`--retry-failed` takes its selection from the failure records and refuses
every selection flag.

The operation units (explain's and every walk's) are a type's direct members,
every invocable written in a module outside any type and any other invocable
(a function, an arrow held by a variable, a nameless callback), and — when
`--boundaries FILE` is given — every entry the file classifies, wherever it is
written (a handler passed inside a registering function): docs/insights.md
IN-15. A file no selector reads is still read for those entries, said as
`note: --boundaries FILE is read for its entries alone: no selector uses entry,
outbound or rule.` (or `… is not read: …` when it stands nothing apart). The
plan, the estimate and the confirmation open with `note: N entries of the
boundaries file stand as operation units of their own, …` when the file stands
some apart, and with `note: N units holding a record are asked again and their
records REPLACED: they call, or sit above, one of the K operation units this
store holds no record of …` when a store written before those units meets
them.

A store says which entries it was built with (PLAN.md §31.6): a run that
writes and stands entries apart records `"entries": { "count", "digest" }` in
the header of the store and of its side-car — absent when none stood alone, so
a store of before keeps its bytes — and `codegraph insights` prints it. On a
store that names entries, a plan, an estimate or a run that reads no boundaries
file is refused (exit 2, the store untouched: `… was built with N entries of a
boundaries file standing alone as operation units, and this run reads no
boundaries file`, and the hint names `--boundaries FILE` and `--no-boundaries`).
`--no-boundaries` (refused with `--boundaries`) reads no file on purpose: the
plan opens with `note: --no-boundaries: the N entries this store was built with
standing alone fold back into the operations they are written in: K units
holding a record are asked again and their records REPLACED …`, and a run that
writes removes the stamp. A file naming another set, or none, opens the plan
with `note: this store was built with N entries …; this run's file names M, a
different set: …`. Every other run flag is explain's (`--src`, `--out`,
`--provider`, `--claude-path`, `--model`, `--rollup-model`, `--max-calls`,
`--max-tokens`, `--concurrency`, `--max-scc`, the view flags, `--no-cache`,
`--dry-run`, `--estimate` and its prices, `--force`, `--export`, `--import`,
`--yes`, `--json`) through one shared option table.

A walk named N works against `<model>.N.walk.db` and exports
`<model>.N.walk.jsonl` (`--out FILE`: the side-car at FILE, the store beside it
with `.db`), header kind `codegraph.walkRecords/1` with `walk: { name, version,
digest, answerDigest }`. A store is opened only by the walk that wrote it: one
of another name, explain's included, is refused with its bytes untouched, and
so is one of this name written under other answer fields (`--name OTHER` keeps
both). A changed task, instructions, version or selection is not refused: the
first line of the plan, of the estimate and of the confirmation says `note: the
definition changed since this store was written: these N units are asked again
and their records REPLACED; --name OTHER keeps both.` — declined, nothing is
written. `--json` prints `codegraph.walkPlan/1` (`kind, walk, models, depth,
estimates, steps[, price]`), `codegraph.walkEstimate/1` (`kind, walk, models,
depth, units, layers, calls, promptTokens, completionTokens, byLevel,
byStatus[, directories][, priceIn, priceOut, cost], assumptions[, price]`) or
`codegraph.walkSummary/1` (`kind, walk, out, counts, usage, failures[,
aborted]`); `walk` is `{ name, version, digest }`, `price` the selection's
price per level. The output-token figure is measured, per block asked for:
operation 500, type 620 — the means of one live run (Spring PetClinic, `sonnet`
through Claude Code, a walk declaring no field); a module and a directory,
never measured, take the type's figure (the one live run that asked
directories, under explain, got about twice the 650 estimated per block:
insights.md IN-16), and a declared field adds nothing to the estimate,
though it adds to the answer. The estimate's `output ≈` line and
`assumptions.completionTokens` say so. Exit codes are explain's: `3` when a unit failed or the load was not
clean, `2` for every refusal. Reference: [insights.md](insights.md) IN-9.

### `insights`
Asks the insights store what `explain` — or a walk — has written, and opens
nothing else: not the model (its path only says *which* store; `--store FILE`
names one directly), not the side-car, no provider. `--walk N` reads the walk
N's store, `<model>.N.walk.db`; `--store FILE` alone reads whichever walk's
store the file's header names, and with `--walk N` the file must be N's
(another walk's store is refused, untouched). No flag, or `--walk explain`, is
explain's store and explain's output, byte for byte. Any question over tens of thousands
of records is an index lookup, a fraction of a second. One question per
invocation:

- no flag — the summary: records by level, explained vs templated, the models
  and provider, types by domain concept, what is owed, what these records cost
  (from their own usage, so it survives an import) and the run ledger's total;
  once an operation was asked its rules, `rules: R held by K of the N
  operations asked`, and whenever some were not, `N operations explained
  without their rules (before rules were asked, or with --no-rules):
  'codegraph explain' asks them again, --no-rules keeps them`; and the
  records per prompt, `prompts: N records of prompt 3, M from before it —
  'codegraph explain' replaces those M` (docs/insights.md IN-18);
- `--level operation|type|module|directory`, `--concept NAME` (types: `aggregate`,
  `entity`, `valueType`, `repository`…), `--min-confidence X` /
  `--max-confidence X` (what deserves a second look), `--limit N` — a list,
  one tab-separated line per record: id, label, confidence, the
  description's first line. The label is a type's concept, a module's
  context hint, a prompt-3 operation's `handles <name>` (else `safe` or
  `unsafe`), a record of before's `owned by <owner>`. Made for `cut`, `sort`
  and a spreadsheet;
- `--id ID` — one explanation whole: envelope with the record's prompt, what
  the checks removed on receipt (`checks: 1 removed on receipt: emits 1
  (entity, line)`, `nothing removed`, or for a record of before prompt 3
  that its references were never checked), description, block. A prompt-3
  block is printed field by field, a reference as its id (the join key for
  another `--id`); a record of before prints its block as JSON. An
  operation's rules are among it, each effect with its `matched`; `rules: not
  asked — …` on an operation a model explained without them. An id that
  was asked for and **failed** is answered with the reason, exit `3`; an id the
  store has never heard of is a usage error;
- `--word WORD` — every explained entity whose names spell the word (looked up
  lowercase, as `vocabulary` splits names), grouped by module: one
  tab-separated line per entry — the module, `glossary` or the entity's level,
  the id, the concern, the confidence, the sense, and the identifiers the word
  is in. Each module's own glossary entry comes first (its last cell lists the
  types' senses when the module flagged the word polysemous and they are two
  senses at least, case and spacing aside), then the module, its types, its
  operations. A record is placed by its natural key; one without a key is
  under `-`. The meaning is not shown: `--glossary` and `--id` show it;
- `--glossary MODULE_ID` — a module's glossary whole, one line per word: the
  word, the concern, sense and meaning the module reconciled from its types,
  and the types' senses where they disagree;
- `--polysemy` — the words a module flagged, its types giving two senses at
  least (a flag over one sense is not counted), and the words two modules'
  glossaries define differently (in concern or sense, case and spacing aside):
  every module's entry for each, side by side, the most senses first. No
  model call judges them across the corpus: a human does;
- `--concerns` — per module: how many distinct words its records define, and
  how many the model called `domain`, `technical` and `ambiguous` (a word two
  units judged differently counts under both), the most-worded module first;
- `--rules` — every rule explain's operations hold (PLAN.md §30,
  docs/insights.md IN-17), one tab-separated line each, in side-car order
  then block order: the operation's id, `file:line`, the kind, the name, the
  predicate, the effects, and the else arm (`else: …`, an empty cell without
  one). Each effect reads `write total = total * 0.9`, `raise EmptyOrder
  "empty"`, `return sum` or `call ledger.post`, then what the facts said of
  it: `[matched]` (the operation's facts hold that write, raise or call),
  `[unmatched]` (they could have and do not — an extractor may have missed
  the site, the rule is not thereby wrong) or `[unchecked]` (no fact could
  say). `--kind guard|branch|loop` keeps one kind, `--unmatched` the rules
  with an unmatched effect in either arm: both narrow `--rules` and are a
  usage error without it. On stderr: the count (`3 rules in 2 operations (1
  guard, 1 branch, 1 loop); 3 operations were asked, 1 holds none.`), the
  legend of the three marks, and a note counting the operations a model
  explained without their rules (before rules were asked, or with
  `--no-rules`), which a default `explain` asks again. A templated member
  was not asked and is never counted;
- `--failures` — the units still owed, with the reason each failed;
- `--runs` — the ledger, oldest first: when, which models, what each run
  explained and spent.

On a walk's store the summary names the walk, its version and its definition
digest; a list prints id, level, confidence and the description's first line;
`--id` prints the block field by field in stored order (`answer:` first,
`description:` last, a list one `- item` per line, `—` for `null` or an empty
value); `--failures` and `--runs` are as above. The records are read as stored,
whatever answer fields the walk's definition declares today. `--concept`,
`--word`, `--glossary`, `--polysemy`, `--concerns` and `--rules` ask for what
only explain writes (a field a walk names `rules` is its own: `--id` and
`--claims` read it), and answer **none**: exit `0`, nothing on stdout, the reason on stderr
(`none: a walk's blocks carry no concept — the walk "N" answers its own fields;
…`), and under `--json` one document
`{"kind":"codegraph.insightsNone/1","walk":"N","asked":"--word","none":"a walk's blocks carry no words"}`.

`--json` makes each answer one kind-tagged document (`codegraph.insightsSummary/1`
— on a walk's store with `walk` right after `kind` —, `…List/1`, `…Word/1`,
`…Glossary/1`, `…Polysemy/1`, `…Concerns/1`, `…Rules/1`, `…Failures/1`, `…Runs/1`,
`codegraph.insightsNone/1`; `--id --json` is the record exactly as the side-car
carries it).
A record a model explained under prompt 1 defines no words, so the word
answers cannot see it: they say on stderr how many such records there are,
the summary counts them, `--id` says so on the record, and `--glossary` on
such a module says why it has none. The next `explain` re-explains them.
`--rules --json` holds `operations` (each with its `rules` as stored, filtered
as asked), `counts` over what is listed (`operations`, `rules`, `byKind`,
`effects` by `matched`, `unmatched`, `unchecked`) and, whatever the filter,
`asked`, `holding` and `withoutRules`; the summary's JSON carries `rules: {
rules, operations, asked, withoutRules }`. The command writes nothing: the store is opened as a
reader, a missing one is a usage error rather than a file that appears, and one
written by a newer codegraph — or a SQLite file that is not an insights store —
is named and left alone. One an older build wrote is refused and left alone too:
any `codegraph explain` on it migrates it, `--dry-run` included, which calls no
model.

### `scm`
Mines a repository's git history into a deterministic `history.jsonl`:
repo-scoped, language-agnostic, one `git log` pass, rename chains resolved so
one surrogate names one file lineage. Author identity is the `Name <email>`
pair, `.mailmap` applied when present.

### `snapshots`
Extracts a repository at sampled revisions (`--every N` commits or `--tags`),
each in a throwaway `git worktree`, with the given extractor jar, and appends
each frame to the temporal store. Resumable: revisions already held are
skipped; failed frames are isolated and reported with exit `3`.

### `history`
Reports over a mined history: `summary`, `hotspots` (churn), `authors`,
`coupling` (co-change), and two joins with a model (`--model`): `hidden` —
co-change the declared graph cannot explain — and `deadweight` — declared
dependencies history never exercised. `--serve` opens the file-level city
replay, a Gource-style timeline over the commits.

`hotspots` and `summary` join a model too, but only when `--model` names one;
without it they are the history's own reports, whatever sits in the directory.

- `--report hotspots --model FILE` is effort times complexity. Each file the
  history and the model both know gains its source lines (`SLOC`, counted
  once: a nested type is inside the type around it), its cyclomatic complexity
  summed over its operations, the size of its dependency cycle (`CYCLE`, on
  declared dependencies folded to files; 0 when it is in none) and its rank in
  four families: `classic` (revisions × lines), `branchy` (revisions ×
  cyclomatic), `tangled` (revisions, for a file in a cycle), `fragile`
  (revisions × fix density, which is the fixes). `--rank` chooses the order
  (default `branchy`). A score of 0 is not ranked: `-` in the table, `null`
  in the JSON, as is a measure nothing in the file carries. Each row also
  says who holds the file WITHOUT A NAME: `ownerShare` (the main author's
  share of the lines added), `ownerRank` (that author's row in `--report
  authors`, from 1 — two files with one rank have one owner; the table prints
  both as `75% #2`) and, in the JSON, `ownerLastSeen`, the day that author
  last committed anywhere in the history. The names are `--report authors`'
  to give. stderr says how many
  history files found no counterpart in the model.
- `--report summary --model FILE` adds `cross-module`: of the commits that
  touch the model, the share that touch two or more of its top-level
  directories (the first path segment below the directory all its files
  share). Commits over 30 files are left out and counted on stderr.

A `--model` that is readable and is not a model is a finding, exit `3`, for
every report that reads one: no report is printed over an empty join.

### `timeline`
One entity's life across a temporal store: when it appeared, when it was last
seen, its LOC series per revision (derived at query time, never stored).

### `replay`
The temporal store as one laid-out city whose timeline scrubs the sampled
revisions: a frozen union layout, buildings rising at birth and sinking at
death, change heat and age as colour. `--history` joins ownership (an owner
colour mode) and co-change arcs, drawn dashed so they never pass for declared
facts.

### `profiles`
Prints the language profiles core ships — the per-kind required and optional
trait sets an extractor must respect, the edge kinds, the lexicon the
vocabulary reads (reserved words, conventional names, technical words, file
kinds, qualified kinds and their separators), and the notes. `--lang L` prints one profile in full; `--json` prints
the data as `{kind: "codegraph.profiles/1", profiles[]}`.

## The Java extractor

```bash
cd extractors/java && ./mvnw -B package
java -jar target/codegraph-java.jar --src <dir> --out model.jsonl
java -jar target/codegraph-java.jar    # defaults: the current directory,
                                       # into <current-dir>-codegraph.jsonl
```

From the repo root, `./bin/codegraph-java` runs the same jar with the same
flags, on the first Java 17+ in `JAVA_HOME`, on `PATH` or under `~/.sdkman`.

Spoon runs in noClasspath mode, so the sources need not compile and no
dependency jars are needed. What cannot be resolved becomes a stub with its
edges kept, so the picture is honest about its gaps. `--src` is repeatable:
one run over several roots resolves across them, which two separate models
unioned afterwards cannot. What the resolver cannot take is the *same package*
declared under several roots at once (main and test sources of one module,
or one package split across modules): pass those roots one at a time, or
exclude the test root.
