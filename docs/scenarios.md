# Scenarios — design record

`codegraph scenarios` answers, for one entry point, **which run of it does
each of its rules refuse, and which run passes it?** It is the phase BH-10
names as owed (`docs/behaviour.md`), planned in PLAN.md §32 in five steps.
The package is `@codegraph/scenarios`. Built so far: the first step, the
**targets** (M32a): which rules a scenario is to be written for, and what the
behaviour document says of the way to each.

> **Status (M32a):** `targetsOf` and `codegraph scenarios targets`. Nothing is
> joined to a `.domain`, nothing is synthesized, nothing is run (SC-9).

```bash
codegraph scenarios targets model.jsonl --boundaries FILE --entry ID|NAME
                  [--fail RULE]... [--pass RULE]... [--via facts|candidates|dispatch]
                  [--exclude SEL]... [--out FILE] [--json]
```

## SC-1 · Read off the behaviour document, and nothing else

`targetsOf(document, selection)` reads a `codegraph.behaviour/1` document:
no model, no source, no `.domain`. The command builds that document exactly
as `codegraph behaviour` does (one function, the same `--via` and `--exclude`
and their defaults), so what a target says is what the behaviour page shows.
The package imports `@codegraph/behaviour`, the analyzer and core, and
nothing of Node: no file, no process, no network (a test). The synthesis and
the transport of later steps will come through ports.

## SC-2 · A target is a rule on the request path, in flow order

A rule (BH-4) is a target of an entry when BH-5 files it under `request`:
some path from the entry reaches its raise step without passing below an
operation that itself crosses to storage. That reading is not restated here.
The behaviour package exports the walk it reads `where` with (`reachOf`, over
any table of own steps, with a visitor that sees each step and the call steps
taken to it), and `targetsOf` calls it on the document's operations. A
property ties the two: on the fixture and on random graphs built through
`buildBehaviour`, the rules `targetsOf` finds a path for are exactly the
entry's rules whose `where` is `request`.

**Flow order** is the order of the walk: depth first, own steps in source
order, following `call` steps. An operation reached below storage first and
from the request later is walked again when that is learnt, so a rule's
**path** is the first request-side path of the walk to it, and the targets
come in the order of those first request-side meetings. A rule both stored
data and the request can reach is a target, with its request path.

Each target holds the rule as the document does (number, operation, error,
code, message, place), and:

- **`path`**: the call steps from the entry; the last enters the operation
  whose steps hold the raise. Empty: the entry's own steps hold it.
- **`outer`**: the constructs a run passes to reach the site, outermost
  first: the `under` of every call step of the path, then the rule's own
  `under` but its last. Each carries its file: a behaviour `Condition` holds
  a line only, and a call step's conditions are in the calling operation's
  file.
- **`entered`**: how many call steps of the request side call the operation
  that holds the raise. More than one: several ways in (a value object's
  constructor called for two arguments). A call written in an operation that
  crosses to storage is not on the request side.

## SC-3 · Two readings, each marked, each wrong somewhere

- **`own`**: the innermost construct the site is written under is the rule's
  own condition, the one a scenario flips. Wrong where the innermost
  construct is not the site's own test — a loop written around one `if`, a
  `try` — and blind to a guard clause that returned earlier, which is no
  construct at all. Absent for a site written under nothing.
- **`before`**: the request-path rules met earlier in the walk, selected or
  not: source order read as evaluation order. Wrong where a loop, an early
  return or two exclusive branches reorder: a rule listed may never run
  before this one. It helps a person read a `blocked` verdict and the join
  order its findings (§32.4); the witness never reads it.

Both are named READING in `model.ts` beside their field, as the behaviour
document's readings are; the text output marks them `[reading]`.

## SC-4 · A candidate path is marked, not refused

A path with a step dispatch chose (`via`) or whose edge is an inference
(`inferred`) makes its target a **candidate**. It is not refused: a codebase
whose handlers sit behind an interface would lose every rule. A test double
dispatch reached is left out the way `codegraph behaviour` leaves it out,
with `--exclude`; one the exclusions miss shows as a candidate target whose
place is in test code.

## SC-5 · The selection

`--fail RULE` and `--pass RULE`, each repeatable, select rules within the
entry's reach (its `rules`, request or stored):

- a **number**: that rule;
- a **code**: every rule within reach that carries it;
- **`CODE@file:line`**: the rule of that code raised at that place.

**A number holds for one `--via` and one set of `--exclude`.** Rules are
numbered by file and line over the whole document (BH-4), so another `--via`
or leaving a directory out renumbers them; `CODE@file:line` is the selector
that survives. The usage error for a number that names no rule says so.

A rule named both ways is asked both ways (`asked`: `fail` then `pass`).
With no selector at all, every request-path rule is asked both ways. Targets
stay in flow order whatever order the selectors came in.

## SC-6 · What is refused, and what is an error

- A selector that names no rule within the entry's reach is an **error**:
  the command line words it as a usage error that lists the entry's codes.
- A selector that names a **`stored`** rule is not an error: the rule is
  listed under `refused` with the reason `stored`, since no request triggers
  it (BH-5). It is also where BH-5's known wrong case would show: a
  transaction script that validates after reading.
- The stored rules no selector named are **counted** (`stored`), never
  listed.
- The **entry** is found by its id, the name it declares (`declared.name`) or
  its label, exactly. None, or several, is an error that lists the
  candidates: every entry for none, the ones that answered for several. The
  command prints at most 20 of the first list (those that declare a name
  first, each group in the document's order) and says how many more there
  are; `codegraph behaviour` lists every entry.

`targetsOf` returns errors as values (`{ error }`), never throws them.

## SC-7 · The document

`codegraph.scenarios/1`: the corpus as the behaviour document names it, the
entry (id, label, verb, route, what it declares, place), `targets` in flow
order, `refused` by rule number, and the `stored` count. From M32d it gains
`scenarios`. Never stored, never read back by codegraph (only `scenarios run`
will read it). Two runs are byte-identical and the order of the model's
records changes no byte (a property over shuffled records).

## SC-8 · The command

`codegraph scenarios targets` prints, per target in flow order: the number,
the code (or `(no code)`), the error and message, what was asked, the place
and its operation, `own`, `outer`, the path (a candidate step as
`X via Declaration`), `before` and `entered`; then the refused rules and the
stored count. `--json` prints the document instead; `--out FILE` also writes
it. What was read is counted on stderr. Exit 0, 3 when the models are not
clean (as `behaviour`), 2 for a usage error.

The fixture is `fixtures/scenarios`: a TypeScript corpus written for this
step, its README drawing the flow of its one rich entry; the text and the
JSON of `complete_order` are pinned beside it.

## SC-9 · Owed

The rest of PLAN.md §32, in order:

- **M32b, the join**: entry to command, rule to the model's refusals (by
  line, then by code), the findings `no-command`, `no-model-rule`,
  `shared-code`, `model-only`.
- **M32c, the witness** (in the synthesis): the refusals of a model as data,
  `witness` with arguments that abide by the rules, the exchanges.
- **M32d, binding**: the read-back steps, `scenarios` in the document, the
  synthesis behind one port and its subprocess adapter; `scenarios write`.
- **M32e, the run**: the transport port, the verdicts; `scenarios run`.
