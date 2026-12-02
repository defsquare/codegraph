# Boundaries — design record

`codegraph.boundaries/1` (PLAN.md §25.2, M24b) says where the outside comes
into the code and where the code goes out: rules that are data, applied by
`@codegraph/analyzer` (`src/boundaries/`), printed by three `analyze`
reports. The file format and the reports are documented for users in
`website/content/docs/reference/boundaries.md`; this record keeps the
decisions and why each was taken.

## BD-1 · The stack table, generalised, and still read as written

The six maps of an M23 stack table (`plugin/references/stacks/*.json`) are
the INBOUND half; an OUTBOUND half (`modules`, `types`, `effects`) is added.
A file with no `kind` and only a stack table's root keys is read as `inbound`
alone, `stack` as its name: the five shipped tables parse unchanged, and the
plugin, its queries and its skills are not touched. A key no stack table has
in a file without `kind` is a fault that names the missing `kind`, so an
outbound half written without it is never silently dropped.

## BD-2 · Closed vocabularies, every fault at once

The eight kinds of stimulus (held equal to the Stimuli page's table), the
eight system kinds and the four effects are exported constants. A value is a
word or `{ kind, why }`. Parsing is by hand, as the selectors are (the
analyzer takes no Zod for this), and collects EVERY fault with its path
(`outbound.effects["Ecto.Repo"]["insert*"]`) and the valid words, as a walk
definition does. The CLI reads the file and checks it before it opens a model:
a faulty file costs no import.

## BD-3 · One implementation of the inventory, held to the SQL

`applyBoundaries(graph, boundaries)` is a second implementation of
`entry-points.sql` over a `CodeGraph`, so that the reports run on a model read
from `model.jsonl` as well as from the store. It reproduces the statement row
for row — one row per annotation USE, per (supertype entity, type below)
pair, per layer — and its order. `boundaries-oracle.test.ts` holds the two
equal, in order, on the five fixtures with a stack table, the page's own
table, and two cases the shipped tables do not reach (an `entries` id a
stronger layer finds; dotted Elixir names under a `types` pattern). Eight
deliberate breaks of a rule were run against the tests; each turns at least
one red, three of them only since the two extra cases and the analyzer's
uncalled-constructor case were added. On PetClinic the 55 rows of the statement and of the report are
equal, in order.

## BD-4 · Matching through the selectors, where results stay the same

- `types`, and the outbound `modules` and `types`, compile to the selectors'
  `name` term. A boundaries `*` crosses the name's separators (SQLite's GLOB,
  which the statement uses): `*Controller` matches `MyAppWeb.PageController`.
  The selectors' `*` stays in one segment, so each `*` is handed to them as
  `**`. `?`, `[` and `]` are refused rather than given a second meaning.
- `annotations`, `supertypes`, `operations` and `conventional` are names
  compared exactly, as the statement compares them: an index by name, no
  pattern.
- A member pattern goes through `memberMatcher`, the member test of the
  selectors' edge term, exported for this.

## BD-5 · Rules have names, and every rule is counted

A rule's name is `HALF.MAP:KEY` (`inbound.types:*Controller`), and an effect's
`outbound.effects:STUB>MEMBER`; `parseRuleName` inverts it. Every row carries
the rule that found it (an unclassified row carries none, since no rule
classified it), and the result lists every rule of the file in file order with
`matched` (rows before layer precedence) and `rows` (rows that carry it).
That makes the next two steps thin: a selector term `rule:NAME` is
`result.rowsOf(name)`, and a proposed rule that finds nothing is a rule whose
`rows` is 0.

## BD-6 · Outbound: which stub, which edge, which effect

- `types` names the stub's type: the stub, or the nearest type above it.
  `modules` names the stub or ANY container above it. In Elixir a module is a
  `TType` and the file its `TModule`, so the selectors' `module` term (the
  nearest `TModule`) would match `<otp>`, never `Ecto.Repo`; a person's
  "module" is the chain.
- `types` rules first, then `modules`, each in file order: the first match
  files the edge, one row per edge.
- The rows are `invocation` and `access` edges, the two kinds the slice
  walks: what runs. A `reference` names a member without calling it.
- The effect is the first member pattern of the matching rule's key, in file
  order. None is said: `no member` or `no effect rule`.

## BD-7 · Reach: three inferences, cumulative, breadth-first

`reach(graph, seeds, { via, maxDepth })` walks `facts`, `candidates` or
`dispatch`, each including the one before, as the Stimuli page states them.
`facts` is `reach.sql` with `candidates=0`, `dispatch` with `candidates=1`;
`candidates` alone is the statement without its dispatch arm, which the
oracle test cuts out of the shipped text. From several seeds a unit's depth is
its distance from the nearest one (a property, on random graphs). The step
lists are built once per graph and inference. `--from entries` seeds the
classified entry points that are operations, as `chains.sql` does.

## BD-8 · Never stored

No rule result enters `model.jsonl`, `model.db` or a side-car: the reports
recompute them. The CLI reads the base graph (`AnalysisSource.graph()`), so
the cached store and the `.jsonl` print the same bytes.

## BD-9 · Selector terms over a boundaries file (M24c)

`entry`, `entry:KIND`, `outbound`, `outbound:KIND` and `rule:NAME` are
selector terms (`src/selectors.ts`) that match what `applyBoundaries` found,
so a walk, and later a report or the city, can name "the entry points" or
"what reads the database" in the selector language, composed with every
other term and with `all`/`any`/`not`.

| text | JSON | matches |
|---|---|---|
| `entry` | `{ "entry": {} }` | an entity of the inventory a rule classified (a row with a stimulus) |
| `entry:inbound request` | `{ "entry": { "kind": "inbound request" } }` | the rows of one stimulus kind |
| `entry:unclassified` | `{ "entry": { "kind": "unclassified" } }` | the rows no rule classifies (layer `no caller`, no stimulus) |
| `outbound` | `{ "outbound": {} }` | a corpus entity that writes an edge crossing to a stub a rule names: an outbound row's `from` |
| `outbound:database` | `{ "outbound": { "kind": "database" } }` | the same, for one system kind |
| `rule:inbound.types:*Controller` | `{ "rule": "inbound.types:*Controller" }` | what one rule found: an inbound rule's entries, an outbound or effect rule's crossing entities |

- **Spelling.** A kind is written as the vocabulary spells it, spaces
  included, after the colon — the way `name:` takes its glob verbatim; on a
  command line the whole term is one quoted word (`--include 'entry:inbound
  request'`), and an unknown kind's fault lists the valid ones as whole terms
  and says so. `entry` and `outbound` also stand bare: the only terms with no
  colon. `rule:` takes the WHOLE remainder as the name — a rule name holds `:`,
  `>`, `*` and dots (`outbound.effects:Ecto.Repo>insert*`) — so it parses
  nested too (`edge:invocation>rule:…`, where `edge` splits at its first `>`
  and the nested term is read whole); a property holds generated names.
- **`unclassified` is no kind of stimulus.** Every stimulus kind is two words
  or `temporal`/`lifecycle`; a test pins that `STIMULUS_KINDS` never holds
  `unclassified`, so the spelling cannot collide.
- **Pure, and never silently empty.** Parsing needs no file. Compiling takes
  the applied result in an optional context (`compileSelector(sel, graph,
  view, { boundaries })`); without it a boundary term is an error that says
  `--boundaries FILE` is missing (code `no-boundaries`), inside `not` too —
  the complement of nothing would be everything. A `rule:` the file does not
  hold is `unknown-rule`, listing the file's rules; one it holds that found
  nothing is valid and selects nothing. `checkBoundaryTerms(sel, boundaries)`
  is the same check against a parsed file, before any graph: the CLI refuses
  a faulty selector before it reads a model.
- **The base graph.** The rules are applied to the base graph, as the
  reports apply them, and the terms then match inside the view, as every term
  does: a stub the view drops matches nothing.
- **Where the file comes from.** `--boundaries FILE` on `walk` and `explain`,
  the only commands that take selectors; `analyze` already had it for its
  reports. A walk definition names no file (none does today). A definition
  whose selectors read the file hashes its rules into the definition digest
  (insights IN-11).

## BD-10 · `boundaries propose`: a model writes the rules, the engine checks them (M24e)

`codegraph boundaries propose MODEL` (PLAN.md §25.3) shows a model censuses of
the graph, never code, and writes the `codegraph.boundaries/1` file it
answers. `propose.ts` in `@codegraph/insights` is pure: the call is injected
(a `Completer`), the CLI reads and writes the file and wires `@codegraph/llm`.

- **The censuses** (`boundaryCensus`), each bounded and ordered by count, then
  name, the rest counted as omitted: annotations by use (40), supertypes by
  the uncalled operations below them (40), names of uncalled operations (60),
  the types that hold them (40) and their `*Suffix` (30), stub types by the
  invocation and access edges reaching them (40) with their MM-6 members
  (12 each) and containers (20), and file paths whose name says wiring (30).
  Each count is what a rule on that name alone would find, before
  precedence. A model of several languages is refused: a file has one `lang`.
- **Two calls per language**, one per half, each with its own strict schema:
  lists of `{ key, kind, why }`, the kind an enum of the analyzer's
  vocabularies. A strict schema has no free-keyed map, so the file's maps are
  built from the lists; `entries` is never proposed (a person writes it).
  `--estimate` and `--dry-run` make no call; a run states the estimate and
  asks, as a walk does.
- **Check 1, the names are given.** An exact key not shown by its census, a
  pattern that matches no shown name (`inbound.types` against the shown type
  names and suffixes; `outbound.types` against stub types; `outbound.modules`
  against those and their containers; an effect's member against the shown
  members of the stubs its key names), a key that is not a pattern, a
  duplicate, an effect whose stub no kept system rule names: dropped, each
  listed with its reason. A `conventional` name must be a shown operation
  name.
- **Check 2, every rule is run.** `applyBoundaries` on the kept rules: a rule
  with no row (`rows` 0, so one an earlier layer shadows whole) is dropped
  and listed; dropping one cannot move another's rows. An `operations` or
  `types` rule whose `matched` exceeds `broadShare` (0.25) of the uncalled
  operations is kept and flagged broad, printed as unaudited.
- **Check 3, a person's file is never overwritten.** The header
  `"proposal": { "digest" }` holds sha256 of the document without its header,
  `JSON.stringify` in file order: reformatting moves nothing, a key, a word,
  a `why` or an order does. A file at the path that has no header, does not
  digest to its own, or is not JSON is left alone: the proposal is written
  beside it as `FILE.proposed`, and the unified diff is printed.
  `parseBoundaries` checks the header's shape and no rule reads it; a stack
  table has none.
- **The audit is a walk**, `plugin/walks/boundaries-audit.json`, asked blind
  (the prompt names no rule) of 5 rows per inbound rule (`sample`, insights
  IN-14): an entry point or not, of which kind, and the checked line that
  wires it. `codegraph boundaries audit MODEL --boundaries FILE` reads its
  store over the same sample as a precision per rule (yes over yes and no;
  unsure apart) and lists a rule under the threshold (0.8) for removal.
  Nothing is rewritten.

## BD-11 · Rules over insights: `concepts` (M24g)

`inbound.concepts` and `outbound.concepts` (PLAN §25.3, last bullet) map a
concept label to a stimulus kind or a system kind. The label is the `concept`
of an explain TYPE record (`TypeBlock.concept`, the closed vocabulary
`DOMAIN_CONCEPTS` of `@codegraph/insights`, camel-cased: `repository`,
`applicationService`), compared exactly.

- **The analyzer reads no store.** `applyBoundaries(graph, file, { concepts })`
  takes a `ConceptProjection`, a `ReadonlyMap<EntityId, string>`: no store type
  crosses. Without it a concepts rule is NOT EVALUATED: no row, and its count
  carries `evaluated: false`, so "not asked" is never read as "found nothing".
  A projection handed to a file without concepts rules changes nothing.
- **The analyzer takes any non-empty label; the CLI refuses one the
  vocabulary cannot hold**, naming the valid ones (BD-2: never a row nobody can
  file). A label is exact: no pattern, and no `effects` on it (a concept row
  has no edge, so no member).
- **Inbound: the uncalled operations, in a layer of its own, last.** A
  concepts rule classifies the UNCALLED operations of a labelled type, as
  `supertypes` and `types` rules do: one meaning of "entry" for every
  type-level inbound rule (lead's ruling, 2026-11-28). The first build took
  every operation of the type, called or not; on PetClinic that made six
  controller helpers, each called inside the corpus, entries: false positives.
  Now, on PetClinic, `applicationService` matches the controllers' 25 uncalled
  operations and adds no row, their annotations classifying them first: the rule
  earns its keep where a framework wires by convention and no annotation or
  supertype says so. The layer `concept` comes after `no caller` and yields only
  to a row a rule CLASSIFIED. An uncalled operation no structural rule
  classifies therefore has two rows in the inventory: its unclassified
  `no caller` row, kept as it was, and the `concept` row that classifies it —
  so a report with the store equals the one without plus the concept rows, in
  the same relative order (a property over the five fixtures, with random
  projections). The entity counts as classified: the selector terms `entry` and
  `entry:KIND` match it, `entry:unclassified` does not, and the text report says
  how many unclassified rows a concepts rule classifies.
- **Outbound: a type, not an edge.** A corpus type whose label an
  `outbound.concepts` rule names is one row, after every edge row, by type:
  `stub`, `member`, `effect`, `edge` and `provenance` null, `missing` `no edge`,
  `from` the type, `anchor` the type's own (a type without one gets no row). It
  is filed whether or not an edge row exists for it. It was built for a Spring
  Data interface whose inherited `save` left no edge (§25.7, M24a Java). Since
  the Java ancestor rule (§25.7, its follow-up bullet) that `save` IS an edge: a
  `derived` invocation of the `JpaRepository` stub naming `save`, which an
  `outbound.modules` rule on `org.springframework.data.jpa.repository` with an
  `effects` rule `save*` → `write` files as a write (five rows on PetClinic).
  The concepts row still answers what no edge says: the reads the interface
  redeclares are calls into the code, and a repository nothing calls has no
  edge at all.
- **The CLI's reader is M16c's.** Only when the file holds a concepts rule, the
  CLI opens `<model>.insights.db` beside the first model (`--insights FILE` on
  `analyze`, `walk` and `explain` names another): `existsSync` first, an ordinary
  connection under `query_only`, no migration, `query({ level: "type" })` (the
  indexed column, never a block), closed at once. A store missing or refused at
  the default path leaves the rules not evaluated, with the reason in the header,
  the rules lines and `--json` (`insights`, and `evaluated` on each concepts
  rule); named with `--insights`, it is a usage error. A walk whose selector
  names a concepts rule that cannot be evaluated is refused (its complement
  would ask everything); `entry` and `outbound` then read the other rules, and a
  note says so.
- **A claim never becomes a fact** (§25.4). Nothing writes the store, the model
  or the file; the rows are never stored (BD-8). A file without concepts rules
  never opens a store and prints the same bytes as before.

## BD-12 · Flow: the ordered call tree behind an entry point (M26)

`flows(graph, starts, { via, maxDepth, boundaries, exclude, showAccessors })`
(`src/flow/`) answers what reach (BD-7) cannot: the ORDER of what runs behind
one invocable — first this, then that, refused here — the tree a sequence
diagram is drawn from. `analyze MODEL --report flow --from ID|entries
[--boundaries FILE] [--via …] [--max-depth N] [--exclude SEL]…
[--show-accessors] [--json | --format mermaid]` prints it. Like every rule
result it is never stored (BD-8). **It has no SQL twin**: BD-3 and BD-7 hold
the inventory and the slice equal to `entry-points.sql` and `reach.sql`; an
ordered tree with "expanded once" and inference marks is not a statement worth
keeping in the plugin's SQL, so the flow is held by its own properties instead
(below), and every call step it draws lies inside `reach` of the same start and
inference (a property).

- **A unit's sites.** The edges the invocable writes, and those written by the
  nameless invocables inside it (lambdas, arrow functions; found through its
  children, local variables included, stopping at a type and at a named
  invocable) that do not stand on their own: the common rule's S1/S2 — an
  entity an inbound rule classifies (`inbound.entries` today) is never folded
  into its parent. **One refinement of the shared rule:** a nameless invocable
  that an `invocation` edge targets (`const presentAt = (…) => …` then
  `presentAt(…)`) is a CALL, expanded where it is called, not folded where it is
  written: its body runs at the call. Without a boundaries file only S1 holds,
  so the 144 Hono handlers written inside `createAdminApp` would fold into it.
- **Steps.** An `invocation` — or an `access` that reaches an invocable, which
  is how TypeScript reads a getter — of a corpus invocable is a `call`; a
  `throws` is a `raise`; an `invocation` or `access` to a stub that an outbound
  rule files is an `exit` carrying exactly what `--report outbound` says of that
  edge (system, stub, member, effect or why none, rule, effect rule). A call to a
  stub no rule names is counted (`external`), not drawn. `throw new E(…)` writes
  an invocation of `E`'s constructor at the throw's own anchor: it is folded into
  the raise (`constructor`), counted, so a refusal reads as one step.
- **Order.** An anchor holds a file and a LINE span — no column. A site ends
  where its expression ends, so a unit's sites are ordered by the end line, then
  the later start first: an argument runs before the call that takes it
  (`completeSession(…, ids.ulid(), …)` written over five lines puts `ulid` first;
  `db.batch([db.prepare(…)…])` puts the prepares first), and a chained call after
  the one it is chained on. On one line a raise comes after the calls; other
  ties keep the model's edge order, which is deterministic but says nothing of
  the source (`prepare`, `bind`, `first` on one line are not ordered by it). The
  text prints a multi-line site as `file:start-end` so the order can be read.
- **Inferences, never mixed with facts.** `facts` admits declared edges;
  `candidates` the others (each step marked `via: { inference: "candidates",
  through: null }`) and an edge's `candidates` (`through` the edge's target);
  `dispatch` adds, after the fact step of a call to a member, one sibling step
  per operation below it — `dispatchSteps(graph)`, the dispatch arm of BD-7 now
  exported and read by both reach and the flow, so there is one rule — marked
  `via: { inference: "dispatch", through: member }`, at the call's depth. A
  dispatched step is not dispatched again (the arm is already transitive).
  Keeping the steps whose `via` is null keeps exactly the facts; `facts ⊆
  candidates ⊆ dispatch` as step sets is a property.
- **Once per flow, and the bound.** An invocable expanded once is a `ref`
  afterwards (recursion ends there; the start is expanded already). `maxDepth`
  cuts the UNBOUNDED tree: steps deeper than N are dropped and a call at depth N
  with steps beneath becomes a `cut` (a property: the bounded flow is a
  prefix-cut of the unbounded one). The price: a `ref` above the bound may point
  at an expansion below it — the bound never moves an expansion, so a deeper
  read of the same flow only adds lines.
- **Leaving things out.** `--exclude SEL` takes the selectors (BD-9 terms
  included) and matches the ENTITY itself; it applies to what a flow may enter —
  call targets and dispatch or candidate alternatives — and to the starts of
  `--from entries` (listed, not drawn). An excluded alternative is counted on
  the call it would have followed (`excluded: n`, "(+2 excluded)"), and every
  flow lists what it kept out by id: dropped and listed. On the trainings back
  office `file:**/__fakes__/**`, `file:**/*.test.*` and `file:test/**` keep 28
  calls out of the complete-session flow (the `InMemory…` repositories) and 2632
  out of the 201 entries.
- **Accessors.** A step reached through an `access` edge — the language reads
  the invocable as a property: a getter or setter — whose own sites hold no
  call, raise or exit, and that dispatches nowhere, is hidden by default and
  counted (`accessors`); `--show-accessors` shows them. The rule reads model
  facts only (the edge kind and the target's sites; no source, no measure, no
  `@codegraph/insights`). Default hidden because such a step is a field read in
  the source, it has nothing beneath it to lose, and showing it floods the tree:
  143 of them in the complete-session flow (`Session.cohort`, `Slug.value`…),
  3860 over the 201 entries. A getter with a step beneath (`Session.dayDates`)
  stays. The rule reads the getter's own sites, not what hiding left of them.
- **Names.** Labels are display only (the JSON carries ids, invariant 7): a
  member is its owner's label and its name (`Session.complete`), a module-level
  function its name, a nameless invocable the variable it is assigned to
  (`completeSessionOp`), its type's constructor (`Money.constructor`), or its
  parent's label, kind and line (`createAdminApp/arrowFunction@1908`).
- **The sequence diagram.** `flowToMermaid(graph, flow)`: a participant is the
  nearest type at or above an invocable, else its module named as the model
  names it (a path in TypeScript); a stub an exit reaches is a participant with
  its system kind. A fact is `->>`, an inferred step `--)` with `[dispatch]`,
  `[candidate]` or its provenance; the alternatives of one call sit in an `alt`
  block naming the member; a raise is a note over the raising participant;
  `(above)` and `(cut)` mark a ref and a cut. `#`, `;`, `<`, `>` are written as
  entity codes. One flow per diagram, so `--format mermaid` needs `--from ID`.
- **JSON.** `codegraph.analyze/1`, `report: "flow"`, the options it ran under,
  then per flow `entry`, `label`, `anchor`, `cut`, `counts`, `excluded` and a
  tree of steps: `kind` (`call | raise | exit | ref | cut`), `depth`, `to`,
  `label`, `site` (the invocable that writes the edge — the unit or a lambda
  folded into it), `edge`, `provenance`, `via`, `anchor`, then the kind's keys
  (`steps` and `excluded` on the call family, `constructor` on a raise, the
  outbound fields on an exit). `arguments` and `guard` are reserved in the
  type for the call-site facts and never written here: no source is read.
- **Measured** on the trainings model (27 315 entities, 61 711 edges): the
  201 entries on `dispatch` with the three exclusions in 2 s, 34 732 steps,
  byte-identical on a second run (text and JSON).
