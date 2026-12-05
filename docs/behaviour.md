# Behaviour — design record

`codegraph behaviour` answers one question of a codebase: **what does it do
when the outside calls it?** For every entry point a boundaries file
classifies, it gives the ordered flow of calls behind it, the places where it
can refuse, the structures it names and the systems it reaches — as one JSON
document (`codegraph.behaviour/1`) and one HTML page to browse it. The package
is `@codegraph/behaviour` (`buildBehaviour`, `renderPage`); the design is
PLAN.md §27; the skill that drives it is `plugin/skills/behaviour/`.

> **Status (M26):** the document, the page and the command, on every
> extractor's model. A rule's code, message and conditions, and an entry's
> route, need the call-site facts of MM-9, which the TypeScript extractor
> alone writes today: on another language a rule is an error type at a file
> and a line. Claims of the `rules` walk are not read into the document yet
> (BH-10).

```bash
codegraph behaviour model.jsonl --boundaries FILE [--out behaviour.json] [--html behaviour.html]
                    [--via facts|candidates|dispatch] [--exclude SEL]...
```

## BH-1 · A function of the model and the rules, never stored

`buildBehaviour(graph, boundaries, { name, producer, exclude, via })` is the
flows of BD-12 from every classified entry, turned over: the flow is a tree
per entry, the document is a table of operations. Nothing of it enters
`model.jsonl` or a store, and nothing reads it back (as BD-8). It reads no
source file: what the model does not hold, the document does not say. Two runs
over one model and one file are byte-identical; the order of the model's
entities and edges does not change it (a test).

## BH-2 · An operation's own steps, once

An operation reached from fifty entries would be expanded fifty times in fifty
trees. The document holds each operation once, with its OWN steps in source
order — `call` (to another operation of the table), `raise` (a rule), `exit`
(a crossing) — and an entry is an id into the table. The page follows the
calls. On a back office of 208 entries the table holds 912 operations in 3 MB
of JSON; the trees hold 8,435, each operation nine times on average.

A call that dispatch (BD-7) continued through a declaration is written as its
CANDIDATES, each with `via` (the member it went through); the declaration
itself, which has no body, is not a step. A step whose edge is not `declared`
is `inferred`. Consecutive exits to one system are one `exit` step with its
effects, members and site count: three `prepare`/`bind`/`first` lines are one
read of the database to a reader.

## BH-3 · Quiet operations are left out, and counted

An operation with no step of its own, a cyclomatic complexity of 1 or none,
that is not an entry, tells a reader nothing: a getter, a mapper, a
constructor. It is removed, to a fixpoint (removing one can empty its caller),
and each operation counts the calls it lost (`elided`). The measure is the
model's (`TMetrics`); a model without measures keeps an operation that might
branch.

## BH-4 · A rule is a raise site

As far as a graph can state a business rule, it is a place where the code
refuses: a `throws` edge. A rule holds the error type, the arguments the site
writes, the constructs it is written under (MM-9), its place, and the nearest
named operation. Two READINGS, each marked as one in `model.ts`: the `code` is
the first string argument made of capitals, digits and underscores
(`SESSION_ALREADY_COMPLETED`), the `message` the first other string. Rules are
numbered by file and line, so a number is stable while the code is.

What this does not see: a decision that raises nothing — a branch that
returns early, a computation, a state change. The page marks an operation
that branches with its cyclomatic complexity; the `rules` walk
(`plugin/walks/rules.json`) asks a model for those, as claims.

## BH-5 · On the request path, or on stored data — a reading

An entry of a system with a repository reaches every invariant of every value
object the repository rebuilds: 20 of the 25 rules within reach of "complete a
session" guard the rows read back, and no request can trigger them. The
document sorts an entry's rules: `stored` when EVERY path from the entry to
the rule passes below an operation that itself crosses to a storage system
(`STORAGE_KINDS`: database, cache, object storage, filesystem), `request`
otherwise. It is a reading, named `where`, and it is wrong in one known case:
a transaction script that queries and then validates the request in the same
function files that validation under `stored`.

## BH-6 · Structures: what the request side names

The corpus types the request-side operations of an entry take as parameters,
call into or reference — not the type that owns the operation, not what is
only reached below storage. Each with the fields the model holds. The
structures of a `.dataop` (docs/dataop.md) are the same types with resolved
type expressions; the page links neither to the other yet.

## BH-7 · What an entry is called

A handler wired by value has no name. The entry row of BD-13 carries what the
site that made it an entry wrote, and the document names it from that alone:
a registration's member is its `verb` and its first string its `route`
(`get /admin/programs/:slug`); a declaration's string entries are `declared`,
of which `method` and `path` are the verb and route and `name` the label
(`complete_session`). An entry found any other way keeps the flow's label
(BD-12) and has none of the three.

## BH-8 · The page: one file, nothing fetched, nothing built

`renderPage(document)` returns one HTML document: an inline style, the
document as JSON in a `<script type="application/json">`, and one plain script
that draws it. No framework, no bundle step, no network: the page is opened
from a file and can be attached to an email. The JSON is embedded with `<`
written `<` and U+2028/U+2029 escaped, so no string of a codebase can
close the element; the script builds the DOM with `createElement` and
`textContent`, never `innerHTML` (a test holds a hostile document). The view
state is the URL's hash, so a view can be linked.

An entry's view: its rules (request first), its flow as a tree with a depth
control, the same flow as a sequence diagram drawn in SVG (a participant per
type or module, a system per exit), its structures, its exits. Rules and
structures have lists of their own, each rule with every entry that reaches
it. It is not `navigator` (M9), which browses the graph: this page has one
question and no graph view.

## BH-9 · What no entry reaches

The raise sites of the corpus, outside what `--exclude` names, that no flow
reached are listed (`unreached`). Each is a question: an entry point no rule
classifies, dead code, or a call the model could not resolve.

## BH-10 · Owed

- The claims of the `rules` walk, read from the insights store and shown
  apart from the facts.
- A link from a structure to its `.dataop` struct.
- Scenarios: one per rule on the request path, with the state that makes its
  condition hold (Specy's synthesis). The document is what they are written
  from; nothing here writes them.
- Begun in `docs/scenarios.md`: `codegraph scenarios targets` reads one
  entry's rules off this document, with BH-5's walk exported as `reachOf`.
