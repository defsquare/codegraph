---
title: "analyze"
weight: 2
---

Report dependencies, cycles, coupling, framework wiring, the entry points, outbound calls and reach a [boundaries file](/docs/reference/boundaries/) finds, or the ordered flow of calls behind an entry.

## Synopsis

```
codegraph analyze [model.jsonl...] [--report <deps|cycles|coupling|wiring|entrypoints|outbound|reach|flow>] [--boundaries FILE] [--insights FILE] [--from entries|ID] [--via <facts|candidates|dispatch>] [--max-depth N] [--exclude SEL] [--show-accessors] [--format <text|mermaid>] [--level <type|module|directory>] [--depth N] [--internal-only] [--declared-only] [--no-cache] [--top N] [--json]
```

## Arguments

| Argument | Meaning | Default |
|---|---|---|
| `<model.jsonl...>` | One or more model.jsonl paths, loaded together as ONE union (decision 5). With no path, the model the extractor writes in this directory. | `<current-dir>-codegraph.jsonl` |

## Options

| Option | Meaning | Default |
|---|---|---|
| `--report <deps\|cycles\|coupling\|wiring\|entrypoints\|outbound\|reach\|flow>` | Which analysis to run. | `deps` |
| `--boundaries FILE` | The `codegraph.boundaries/1` file (or an M23 stack table) `entrypoints`, `outbound` and `reach` apply; required by those three. `flow` reads it for its exits and its entries: required with `--from entries`, optional with one id. Refused by the others. | — |
| `--insights FILE` | The insights store whose type concepts the file's [`concepts` rules](/docs/reference/boundaries/#concepts-rules-over-insights) read, opened read-only; missing or refused there, a usage error. Read only when the file holds a `concepts` rule. | `<model>.insights.db` beside the first model; none there: those rules are not evaluated, and the report says why |
| `--from entries\|ID` | `reach`, `flow`: walk from every classified entry point, or from one entity id (`flow`: an invocable, nameless included). Required by both. | — |
| `--via <facts\|candidates\|dispatch>` | `reach`, `flow`: the inferences the walk takes, each adding to the one before. `flow` marks every step one admitted. | `facts` |
| `--max-depth N` | `reach`: stop N hops from the start. `flow`: nest N calls deep at most; a call cut there says so. | no bound |
| `--exclude SEL` | `flow`: never enter an invocable this selector term matches (`file:GLOB`, `name:GLOB`, `module:GLOB`, …). Repeatable: any of them. What it kept out is counted. | — |
| `--show-accessors` | `flow`: show the getters and setters with no step beneath them. | hidden and counted |
| `--format <text\|mermaid>` | `flow`: the tree as text, or one flow (`--from ID`) as a Mermaid sequence diagram. | `text` |
| `--level <type\|module\|directory>` | Fold the graph to this level before reporting. `directory`: every entity folds to the directory its file is written in (a model whose extractor writes no directory folds as at module level). | `module` |
| `--depth N` | With `--level directory`: fold to the directory N segments below the model root; a file written higher up folds to its own directory. Refused at any other level. | each file's own directory |
| `--internal-only` | Drop stub (external) entities and every edge touching one. | — |
| `--declared-only` | Keep only `declared` facts; drop derived and dynamic-candidate edges. | — |
| `--no-cache` | Read the model.jsonl directly; never build or reuse a sibling model.db. | — |
| `--top N` | Show only the N highest-ranked rows. | — |
| `--json` | Print the same information as a machine-readable JSON object on stdout. | — |
| `-h, --help` | Show this help. | — |

The boundary reports and `flow` read the base graph, never a fold: `--level`, `--depth`, `--internal-only`, `--declared-only` and `--top` are refused with them, as `--from`, `--via` and `--max-depth` are with any report but `reach` and `flow`, and `--exclude`, `--show-accessors` and `--format` with any but `flow`. What each prints, and the file they read: [Boundaries](/docs/reference/boundaries/).

## The directory level

`--level directory` folds every entity to the directory its file is written in. The extractor writes a directory for every one between the model root and a corpus file. `--depth N` folds to the ancestor directory N segments below the root instead; a file written higher up folds to its own directory. A file at the root folds to its own module and a stub to its stub module, as at module level. A directory that holds no file at the chosen depth is not a node.

| `--report` | What it folds at `--level directory` |
|---|---|
| `deps` | the import edges alone (`layer: import edges only, directory -> directory`): a directory is a coarser module, and at module level `deps` is the import graph |
| `coupling`, `cycles` | every edge kind, as at the other levels |
| `wiring` | the base graph, whatever the level |

An import between two files of one directory is a self-loop: `deps` prints it with `(self)` and `--json` sets `selfLoop: true`; `coupling` leaves it out of Ca and Ce; `cycles` lists it under "self-dependencies after folding". With `--depth`, the header carries a `depth:` line and `--json` a `depth` key; without it, neither.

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

Two limits. The TypeScript, Python and Elixir extractors write directories; the Ruby, Java and C# ones do not (Java and C# models have packages and namespaces instead), and on a model without directories `--level directory` gives the module fold. The root is not an entity and a directory's key is its path from the root, so a model extracted with `--src src` and one extracted with `--src .` hold different directories.

## Exit codes

`0` ok · `1` internal error (a bug) · `2` usage error · `3` findings.

`3` when the load was not clean, and — for `--report cycles` — whenever any strongly connected component exists. A CI job gating on cycles checks for exactly this code.

## Example

```console
$ codegraph analyze fixtures/java/expected/model.jsonl --report cycles --level type
cache: fixtures/java/expected/model.db
fold(type): 177 base edges aggregated into 78; 11 dropped (an endpoint has no type container in this view); 10 entities unplaceable.
2 dependency cycle(s) at type level under view all — exiting 3 (findings).
codegraph analyze — cycles
models: fixtures/java/expected/model.jsonl
level:  type
view:   all (nothing filtered — stubs and inferred edges included)
layer:  every edge kind folded to type level

cycles: 2 strongly connected components, ranked by component size descending, ties by weight then first member
tangle: 40.0% overall — feedback weight 2 of 5 cyclic references (minimum feedback set)
self-dependencies after folding: 12
```

Trimmed after the summary block; the component listing follows.

## See also

[Exit codes](/docs/reference/exit-codes/) · [model.db](/docs/reference/model-db/) · [CLI conventions](/docs/reference/cli/)
