# Scenarios — design record

`codegraph scenarios` answers, for one entry point, **which run of it does
each of its rules refuse, and which run passes it?** It is the phase BH-10
names as owed (`docs/behaviour.md`), planned in PLAN.md §32 in five steps.
The package is `@codegraph/scenarios`. Built so far: the first two steps.
The **targets** (M32a): which rules a scenario is to be written for, and what
the behaviour document says of the way to each (SC-1 to SC-8). The **join**
(M32b): which refusal of a domain model each of those rules is (SC-10 to
SC-14).

> **Status (M32b):** `targetsOf`, `joinOf`, `codegraph scenarios targets` and
> `codegraph scenarios join`. Nothing is synthesized, nothing is run (SC-9).

```bash
codegraph scenarios targets model.jsonl --boundaries FILE --entry ID|NAME
                  [--fail RULE]... [--pass RULE]... [--via facts|candidates|dispatch]
                  [--exclude SEL]... [--out FILE] [--json]
codegraph scenarios join    model.jsonl --boundaries FILE --entry ID|NAME
                  [--fail RULE]... [--pass RULE]...
                  ( --refusals FILE --twin FILE | [--insights FILE] [--contexts FILE] )
                  [--via facts|candidates|dispatch] [--exclude SEL]... [--out FILE] [--json]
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

- **M32b, the join**: built (SC-10 to SC-14). Owed from it: the back
  office's live figure (§32.10, "the 371 of §32.1 restated per command")
  needs the refusals document of its hand-made model, which the synthesis
  writes in M32c; and a hand-made model joined WITHOUT a twin document
  (SC-11).
- **M32c, the witness** (in the synthesis): the refusals of a model as data
  (the `codegraph.refusals/1` document of SC-12, written to what codegraph
  reads), `witness` with arguments that abide by the rules, the exchanges.
- **M32d, binding**: the read-back steps, `scenarios` in the document, the
  synthesis behind one port and its subprocess adapter; `scenarios write`.
- **M32e, the run**: the transport port, the verdicts; `scenarios run`.

## SC-10 · The join is a derivation, within the entry's command

`joinOf(behaviour, selection, input)` answers, for one entry and its
targets: **which refusal of the domain model is this raise site?** It returns
the targets document of SC-7 with two more members: `join` (its source, the
entry's command and what settled it, the findings) and, on each target,
`joined` (the refusals it is, each with what joined them). Without a join the
document is M32a's byte for byte: a property over generated inputs strips the
two members and compares.

It is a DERIVATION (`model.ts` marks it so, beside FACT, CANDIDATE and
READING) and is printed as one, with what joined each pair:

- **By equality alone.** A line, or a code. Never a name compared, never a
  message read, never a condition evaluated, never a value drawn.
- **By code, within the operation that handles the entry's command, and
  nowhere else.** A code that only another command's refusals carry does not
  join: the finding names that command, as information (PLAN.md §32.11, "a
  join by code that crosses commands").
- **By line, anywhere in the lowered model.** A line is the raise site's own
  address, so a precondition another operation keeps on it is the same rule,
  and is joined with `statedIn` naming that operation (SC-11).
- **Grouped by code first.** One code on several sites is the common case
  (46 of 57 entries of the back office): every site with the code joins the
  refusals that carry it, and `shared-code` says the wire tells them apart by
  their message alone.
- **One code, several refusals.** A precondition and a `not-in-state`
  refusal answering one code are both joined: a witness refused by either
  counts (§32.4).

The refusals and the findings come in one order whatever order the model
gives them (sorted by kind, name, code, place); shuffling the refusals
document changes no byte (a property).

## SC-11 · Two sources, and how each finds the entry's command

Both give the same neutral value, `ModelRefusals`: per command, the operation
that handles it and its refusals, each with an open `kind`, an optional
`name`, `text`, `code`, line (`at`) and `statedIn`.

**The lowered model, by line** (`refusalsOfDomain(model)`). The `DomainModel`
of `codegraph domain` (§31.7), in memory: nothing parsed. Only preconditions
are read, since nothing else the lowering writes keeps a throw-site line. A
precondition keeps the line of the throw site the reading named; one with
`unanchored-precondition` is carried with no line and can never join (it
shows as `model-only`, "the model keeps no line for it"). An operation is
named `Element.operation`, as the `.domain` text owns it. **The entry's
command** is the command `handles` names on the operation whose `entities`
hold the entry's id (`behaviour.ts` builds `handles` from the entry's reading,
or implies the command from the entry). On the fixture the behaviour
document's entry id is that operation's first entity: an entry a boundaries
rule names stands alone in the lowering, as in explain (IN-15). **The scope**
is the whole lowered model: a target joins every precondition whose kept line
is its place. One stated by an operation other than the handler carries
`statedIn` with that operation's name (the member a refusals document uses),
and the text prints `by line FILE:LINE, stated in X`. `model-only` still reads
the handler's preconditions alone.

*The reviewer's decision (M32b review), replacing the first brief's.* The
brief had a precondition of another operation on the rule's line named and
not joined. Seen against a real corpus that is wrong for a line: a line is an
exact address of the raise site, the target is on the entry's request path by
construction, and the cross-command hazard of PLAN.md §32.11 is about codes,
which several commands can share, not about lines. So the scope differs per
source: by code within the command's list, by line anywhere in the model.

**A refusals document, by code** (`parseRefusals` + `parseTwin`). Codegraph
reads no Specy grammar. **The entry's command** is the twin document's
`operations[<the name the entry declares>]` (BH-7): a command binding gives
the command, and its `operation` the handler when several operations handle
it. **The scope** is that handler's list in the refusals document: every
refusal trying the command can answer with, as the synthesis computes it,
whether the model states it in the handler or elsewhere (a reference
resolved: `not-found`; a value built from an argument: an invariant; an
operation the handler calls). `statedIn` says where, when it is not the
handler, and the text prints it beside the join.

**Narrower than PLAN.md §32.4, on purpose.** Codegraph does not apply the
twin document's regular expression to a refusal's text, nor restate the
twin's order for resolving a code (the binding's, then the one the reason
carries, then the kind's): the synthesis writes each code already resolved,
as its twin would answer it, and codegraph compares strings. And a refusals
document is joined through a twin document only (`--refusals` needs
`--twin`): §32.4's "without a twin document" case, a hand-made model whose
entry finds its command another way, is not built.

## SC-12 · The refusals document codegraph reads (to be written by the synthesis, M32c)

`codegraph.refusals/1`, JSON. Codegraph DEFINES it and reads it; Specy's
synthesis is to write it from a runnable `.domain` (PLAN.md §32.8, item 1).
Until then the fixture's (`fixtures/scenarios/refusals.json`) is written by
hand. Checked on receipt, strictly: every fault is collected with its JSON
path, and a malformed document is a usage error, never an empty join.

```json
{
  "kind": "codegraph.refusals/1",
  "commands": [
    {
      "command": "ShipOrder",
      "operation": "ship",
      "refusals": [
        { "kind": "precondition", "name": "isCompleted", "reason": "Only a completed order ships (ORDER_NOT_COMPLETED)", "code": "ORDER_NOT_COMPLETED" },
        { "kind": "not-found", "reason": "No Order with this id", "code": "ORDER_NOT_FOUND", "statedIn": "Order" }
      ]
    }
  ]
}
```

| Key | Required | What it is |
|---|---|---|
| `kind` | yes | `"codegraph.refusals/1"` |
| `commands` | yes | one entry per (command, handler); a pair given twice is a fault |
| `commands[].command` | yes | the command's name, as the twin document binds it |
| `commands[].operation` | yes | the operation that handles it, as the twin binding's `operation` names it when several handle one command |
| `commands[].refusals` | yes | EVERY refusal trying this command can answer with, as the synthesis computes it; may be empty |
| `refusals[].kind` | yes | the kind of rejection: an open text, the synthesis's vocabulary (`precondition`, `not-in-state`, `not-found`, `invariant`, …) |
| `refusals[].name` | no | the precondition's or the invariant's name |
| `refusals[].reason` | no | the reason the model gives |
| `refusals[].code` | no | the code the twin answers this refusal with, ALREADY RESOLVED. Without one, the refusal can never join (`model-only`, "it has no code to join by") |
| `refusals[].statedIn` | no | where the model states it when that is not the handling operation: an element's or an operation's name (`Order`, `Money`, `Order.state`); absent means the handler |

Any other key, at any level, is a fault. Every text is non-empty.

**What codegraph reads of a twin document**: `operations`, an object keyed by
operation id; each binding states exactly one of `command`, `read`, `list`,
`created`, `evaluate` or `unbound`, as a non-empty text, and a command
binding may name its handler in `operation`. Every other key of the document
and of a binding is tolerated, unread. A binding that states none or two, or
a kind that is not a text, is a fault (`parseTwin` restates the part of
Specy's `parseTwin` it needs; `created` is accepted as a view because the
twin's type lists it among them).

## SC-13 · The findings

Each finding is recomputable from the inputs and carries a sentence with what
a person needs to act.

| Finding | About | When |
|---|---|---|
| `no-command` | the entry | no command to join within: the twin binds the entry to a `view` (read, list, created, evaluate), leaves it `unbound`, has `no-binding` for its declared name (or the entry declares none); the refusals document holds no such command or handler (`not-in-refusals`); `several-operations` handle it and nothing names one; no lowered operation that handles a command holds the entry (`no-handler`). Its targets have no `joined` |
| `no-model-rule` | a selected target | its `joined` is empty: the rule has `no-code` (by code); no refusal of the command's handler carries its code (`code-not-carried`, naming the other commands whose refusals do); no precondition of the whole lowered model keeps its line (`no-refusal-on-line`, with nothing else to name) |
| `shared-code` | the entry | several request-path raise sites answer one code: each with its place and message, which is what tells them apart on the wire |
| `model-only` | the entry | a refusal of the command's handler that no rule within the entry's reach carries |
| `stored-only` | the entry | a refusal only `stored` rules carry (BH-5): not `model-only`, but no request triggers it |

`shared-code`, `model-only` and `stored-only` are about the whole entry,
whatever `--fail`/`--pass` selected; `no-model-rule` and `joined` follow the
selection. `stored-only` is not in §32.4's list: §32.4 says a refusal a
stored rule carries is not `model-only`, and the finding says so.
Findings come in one order: `no-command`; `no-model-rule` in flow order;
`shared-code` by code; `model-only`, then `stored-only`, each by refusal.

## SC-14 · The command

`codegraph scenarios join` takes the flags of `targets` and one source:
`--refusals FILE --twin FILE` (one without the other is a usage error that
says why), or neither, and then the model `codegraph domain` lowers, built by
the same function (`domainModelOf`) from the same `--boundaries`, the store
`--insights FILE` or `<model>.insights.db` opened read-only (none: it stops
with `domain`'s message), and `--contexts`. The two documents are refused
before any model is read.

The text prints the entry, its command (`command`, `settled`: the twin's
binding, or the lowered operation the entry is), how it joins (`by code` or
`by line`, marked `[derivation]`), then each target
in flow order with what it joined. The header line states the scope: by code
within the handler's refusals, by line any operation of the model.

```
rule 7  ORDER_ALREADY_COMPLETED  DomainError "The order is already completed"
  at       domain/order.ts:14 in Order.complete
  joined   not-in-state  by code ORDER_ALREADY_COMPLETED, stated in Order.state  [derivation]
           precondition notCompleted  by code ORDER_ALREADY_COMPLETED  [derivation]
```

then the findings, one line each. `--json` prints the document, `--out FILE`
also writes it; stderr says what was read and how many targets joined. The
fixture pins `complete_order` by code (text and JSON) and by line (text, from
a store built of `fixtures/scenarios/readings.json` with no provider).
