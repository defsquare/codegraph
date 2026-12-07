# Lowering a model and its readings into a Specy domain model

`@codegraph/domain` prints a code model, joined with explain's answers, as a
Specy **domain model** (`.domain`): modules, and in them entities,
aggregates, values, enums, events, commands, queries, services, repositories
and interfaces, with their fields, references and identity, their
operations, preconditions, events, invariants and state machines. The text is
at Specy's `observed` conformance level (PLAN.md §31.9, ruled). The
design is PLAN.md §31.7; the target language is Specy's
`DOMAIN-METAMODEL.md` and `domain.ebnf`.

> **Status:** the package, structure (M31e) and behaviour (M31f: DM-13 to
> DM-21), the directory fold (DM-22), the command `codegraph domain`
> (DM-23), which hands the package explain's prompt-3 records, and the
> contexts (M31g): the file and its fold (DM-24), the map (DM-25), the
> proposal `codegraph domain contexts` (DM-26). M31j, two rulings of the
> owner: an entry point whose reading names no command or query implies one
> named after its operation (DM-16); a TypeScript `Promise<T>` is `T` (DM-3).

**The rule: each source answers what it is the authority for.** The code
model states structure; explain states which concept a type is, what it is
called and what it means, and refers to other types by an id its prompt
showed. The lowering joins the two, says on every line which of the two it
rests on, and writes what it could not join as a finding. It opens no store,
reads no source, calls no provider, and is a projection: nothing reads it
back.

## DM-1 · Inputs: a graph, readings, options

`lower(graph, readings, options) → DomainModel`; `print(model) → string`;
`formatSummary(model.summary) → string[]` (the lines `codegraph domain` will
write on stderr).

- **The readings** (`readings.ts`) are a projection of explain's prompt-3
  records, declared in this package so that it never imports
  `@codegraph/insights`: a `Map` from entity id to one reading, its `level`
  (`operation`, `type`, `module`, `directory`) and every field PLAN.md §31.3
  gives that level, with its nullability, plus `confidence` and `origin`
  (`template` for IN-7's templated members). An `entity` value is an id the
  unit's prompt wrote; a `field` is a field's NAME as the prompt showed it; a
  `line` is a line number. Ids are compared whole and never parsed. A later
  step pins these types to explain's block schema.
- **A readings document** is `{ "kind": "codegraph.readings/1", "readings":
  { <id>: <reading> } }`. `parseReadings` validates it by hand (the package
  may depend on core, the analyzer and dataop alone, so no zod) and collects
  every fault, each with its JSON path, before refusing. A key a reading does
  not declare is a fault.
- **Options.** `name`, the model's kebab-case name (as `.dataop`'s), from
  which the context takes its own (`order-service` → `OrderService`; default:
  the model root's last segment). `minConfidence` (default 0.5). `scope`, as
  `codegraph dataop` takes it. `level` (`module`, the default, or
  `directory`) and `depth`: DM-22. `boundaries`: DM-16. One slot is declared
  and refused until it is built: `contexts` (M31g).

## DM-2 · The Data & Operation model is the fact layer

`lower` first lowers the graph with `@codegraph/dataop` and builds on that
model: its structs have their inherited fields flattened in, its fields are
the members that need an instance (`TWithReceiver`), and each declaration
carries its entity, the join with the readings. The graph is read directly
only for what that model does not carry:

- **type expressions, again**, through this package's type table
  (`type-tables.ts`), because `.domain`'s type language tells `int`, `long`,
  `decimal`, dates and `uuid` apart where `.dataop` writes `number`;
- **enum constants**: the value holders of an enum kind with no receiver,
  typed by the enum or untyped, in declaration order;
- **annotations**, for identity (DM-5);
- **the import graph**, for a module's `depends on` (DM-7).

## DM-3 · What becomes what

| In the `.domain` | From |
|---|---|
| `context <Name> observed` | one, named after the model, holding every module printed (§31.8: without a contexts file) |
| `module` | a code module that holds at least one element; named by its name, quoted when dotted |
| `entity`, `aggregate`, `value`, `read-only entity`, `command`, `query` | a struct answered that concept (`valueType` → `value`, `readOnlyEntity` → `read-only entity`) |
| `event`, `error event`, `external event`, `temporal event` | a struct answered `event`, by its `eventKind` (`null` → `event`) |
| `domain service`, `application service`, `infrastructure service` | a struct answered that concept; or the service a module forms (`serviceKind`, DM-13 rule 4) |
| `repository X for Y`, `read-only repository` | a struct answered `repository`; `for` is `repositoryFor`; `read-only` when `Y` is a read-only entity |
| `api interface`, `spi interface` | a struct answered `interface`, by its `interfaceRole` |
| `enum` | a struct of an enum kind (`ENUM_KINDS`), its values the constants the model holds; no answer needed |
| `:: "…"` | the reading's `description` |

An element's name is its struct's path below its module (`Basket.Line`); two
elements of one name are both printed with their module, since a name is
unique in a context (Specy's rule 20). Modules sort by name; elements by kind
(`ELEMENT_KINDS` order), then name; fields keep the Data & Operation order
(own, then flattened); enum values keep declaration order. No order reads an
id.

**Fields and references** come from the struct's schema, for the kinds whose
grammar has a `fields` block:

- a field typed by an element of an entity kind (`entity`, `aggregate`,
  `read-only entity`) is a **reference**: `1..1`, `0..1` when the type
  expression is nullable or an optional, `0..n` for a list or a set of it;
  only `entity`, `aggregate` and `read-only entity` print `references`;
- any other field is a **field**, typed through the table: a primitive, a
  `list`/`set`/`map`, an element's name, or `opaque "…"` (DM-9) for what the
  language cannot say, including a corpus type the text does not declare; a
  nullable type is the `optional` constraint.
- **Asynchrony is no domain fact** (the owner's ruling, M31j): a wrapper the
  table marks `async`, TypeScript's `Promise` alone (the `<lib>` stub), is
  lowered and rendered as its one type argument wherever it is written, in a
  field, an identity, a parameter, a return or inside another type
  (`Promise<Order>` → `Order`, `Promise<Order | null>` as `Order | null` is,
  a `Promise<void>` return as no return, as `void` is). It is a row of the
  domain's table: `.dataop`'s has none, and its text keeps the wrapper. The
  summary counts, per wrapper, the positions printed without one
  (`printed without their asynchronous wrapper, …: N Promise.`). Java's
  `CompletableFuture`, C#'s `Task` and the like have no row.

## DM-4 · The basis, on every element and clause

Every element and clause is `Grounded`: the code entities it was lowered
from (never none), an evidence anchor, a basis, its findings. Printed after
it as `// source: path:start-end <basis>`, or `// basis: <basis>` where the
model anchors nothing (a Java package). A clause rests on the weakest of
what it was made from:

| Basis | On |
|---|---|
| `declared` | a module, an enum and its values, a field, a `depends on` item whose imports are all `declared` |
| `derived` | the context; a reference (its cardinality is computed from the type expression; the target's concept carries its own word); an identity marked by an annotation; a `depends on` item folded from non-`declared` imports; a command or query an entry point implies whose reading names none, named after its operation (DM-16) |
| `claimed` | every element whose kind is an answer, an answered identity, an aggregate's `entities` item, `for`, `about`, `sourced-from` |
| `said` | nothing yet: the contexts file (M31g) |

A description is always an answer: on an element whose own basis is not
`claimed` (an enum, a module) the line `// description: claimed` says so.
The `for` clause sits in the element's header and shares its anchor and
basis: the element's line covers it. A test walks the typed model and fails
on a node with no code entity or no basis.

## DM-5 · Identity

For `entity`, `aggregate`, `read-only entity` and `command` (the kinds whose
grammar requires one): the answered field, when it is a field of the struct
(own or flattened); else the field an identity annotation marks (the table's
`identityAnnotations`: JPA's and Spring Data's `Id`, EF Core's `Key`); else
nothing is printed and the finding `no-identity`. An answered name that is no
field of the struct is ignored and counted. The identity field leaves the
`fields` block.

## DM-6 · An aggregate's `entities`, `for`, `about`, `sourced-from`

- **`contains`** is kept for an aggregate, item by item, where the contained
  type is an element of kind `entity` (not the aggregate itself). Its
  evidence is the aggregate's first field whose written type names the
  contained struct (the composition field); with none, the item is still
  printed, anchored on the contained struct, with `candidate-concept`
  (PLAN.md §31.13: a reference that is real and wrong). Anything else is
  dropped and counted.
- **`repositoryFor`** and **`about`** are kept where the target is an element
  of an entity kind; else dropped and counted.
- **`sourcedFrom`** is printed as `sourced-from "…"` on a read-only entity.
- A reference the checks nulled prints nothing that depends on it: no
  `entities` block, no `for`, no `about`, no identity.

## DM-7 · Modules and `depends on`

A module's `depends on` is the import graph folded to code modules (a
directory is no module here): each module it imports that the text declares,
once, evidenced by the first import (by file, then line). An import to a
module the text does not print (a library, a module with no element) is
counted, per pair. A module that holds no element is not printed and is
counted.

## DM-8 · Findings

Written `// FINDING: <code>: <text>` after the evidence of what they are
about. The closed list is `FINDING_CODES`: §31.7's thirteen, and
`implied-query` and `implied-event` (DM-16); the structure writes two
(the behaviour's are DM-13 to DM-20):

- **`candidate-concept`**: a concept answered below `minConfidence` (the
  element is still printed); a `value` one of whose fields an identity
  annotation marks; an enum of the code answered another concept (the fact
  wins: it stays an enum); a contained entity no field of the aggregate
  holds.
- **`no-identity`**: DM-5.

`unqualified-dependency` and `mutual-dependency` are about contexts, and are
written only with a contexts file (DM-25).

## DM-9 · What the text prints at Specy's `observed` level

PLAN.md §31.9 asked Specy for three changes, and Specy ruled them into
`domain.ebnf` as the `observed` conformance level. The printer writes them in
one object (`ADDITIONS` in `print.ts`), and the header says so in one line:
`// written at Specy's observed conformance level, which adds: …`. Specy's
domain parser accepts a lowered file from its version 2.2.0 on: `specy
validate FILE` prints `OK, N finding(s)`, counting the findings it can
recompute, not the `// FINDING:` testimonies the file writes; an older Specy
refuses the word `observed`. §31.11's four properties (DM-11) stay
codegraph's own gate: Specy is not a dependency.

1. **The level** after the context's name: `context Src observed { … }`.
   Under it the clauses a strict model requires and the lowering cannot
   state (an entity's or a command's identity, a query's `reads-from` and
   `returns`, an external event's `from`, a temporal event's anchor, an SPI's
   `describes`, a repository's `for`, a compensating command) are left out;
   `no-identity` is written, a query's omission counted, the others being
   recomputable.
2. **`opaque "…"`**: a predicate as the answer words it, where the grammar
   wants an `expression` (a precondition, an invariant), always `claimed`;
   and, a second position for the owner to rule, a type the type language
   cannot hold, as the code writes it, names only, never an id
   (`opaque "java.lang.StringBuilder"`).
3. **The comments of `.dataop`**: `// source:` with the basis word after the
   anchor (`claimed` and `said` beside `derived`), and `// FINDING:`.

And a fourth, not in §31.9, which §31.11's lexical property presumes ("quoted
or bare"): **quoted names**, Specy's `quotedName = "@" , '"' , character ,
{ character } , '"'`. A name the code spells that fits no bare position
(`Basket.Line`, `com.acme.order`, `MAX_LINES`), or that is one of the
grammar's terminal words (`DOMAIN_KEYWORDS`: its 183 words, plus `observed`,
`strict` and `opaque`), is printed `@"…"` (`quoteName` in `names.ts`).
Renaming would invent a name. A quoted name has **no escape**, as a string
literal has none, and `character` excludes `"` and every control character
(and, in the EBNF's letter, every character outside ASCII, which the printer
keeps as the code writes it: no ASCII spelling exists without inventing one).
So one function, `spellingOf`, serves names and strings: `"` is printed `'`,
a run of line breaks, tabs or other control characters one space, a
backslash as it is. That print is lossy: `A"B` and `A'B` print one name. So
elements are told apart by their SPELLING, not their raw name: two that
print alike are qualified by their modules, as two elements of one name are
(`p.A'B`, `q.A'B`), and an implied element whose spelling another holds is
counted as a name taken.

## DM-10 · What is not lowered, counted by reason

`NOT_LOWERED_REASONS` is the closed list the summary counts: types answered
`notDomain` or `unknown`; a struct with no reading (an enum needs none); a
concept no struct lowers to (`stateMachine`, `invariant`, …); an interface
answered with no role; `enum` answered on what is no enum in the code; a
module with no element and no finding; a static member; the fields of a kind
with no `fields` block (services, repositories, interfaces); a reading of an
id the model does not hold, of a level not read (`directory`), or of an
entity no struct or module lowers from; the references DM-5 to DM-7 drop; and
the behaviour's, DM-21.

## DM-11 · Checking the output

No parser accepts the level yet, so properties stand in for one
(`packages/domain/test`), run on the toys and on two fixtures with
hand-written readings, each covering every module, type and operation unit
of the fixture's explain plan: `fixtures/java/readings.json`, and
`fixtures/typescript/readings.json`, lowered with a boundaries value
(`packages/domain/test/typescript.boundaries.json`: `Router.on` registers
inbound requests, `settle` is an inbound command):

1. **Lexical**: a test-side lexer and parser of the printed subset, written
   from `domain.ebnf` (and the additions), accept the text; every keyword is
   tried as every kind of name.
2. **Closure**: every type and module name the text references is declared
   in it, or is a primitive; every context a `map` entry names and every
   subdomain a `models` clause names is declared in it (DM-24).
3. **Realization**: every element and clause carries a code entity and a
   basis; an implied command carries its entry point. A node whose basis is
   `said` (the organization, a subdomain, a context or a map entry no import
   evidences: a person's file) may carry none.
4. **Agreement with the Data & Operation model**: every field printed is a
   field of the struct, every `raising` error is among the operation's
   `errors`, every owner by rule 2 is a write through a parameter that model
   declares on one of the owner's fields.

And: a model and readings whose ids are scrambled print the same text; a
nulled reference prints nothing that depends on it; two runs print the same
bytes; the package imports core, the analyzer and dataop only. The snapshots
are `fixtures/java/expected/model.domain` and
`fixtures/typescript/expected/model.domain`, byte for byte;
`CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures`
rewrites it.

## DM-12 · What the next steps need

- **`codegraph domain` (with M31a)**: open the store read-only, project each
  prompt-3 record to a reading (`level`, the block, `confidence`, `origin`),
  skip records of prompt 1 and 2 (they count as a unit with no reading), call
  `lower` with `name`, `scope`, `minConfidence` and `boundaries` (the parsed
  `--boundaries` file: `parseBoundaries`); print to `--out` or stdout,
  `formatSummary` to stderr. Setting a file's entries against a store's stamp
  (§31.6) is the CLI's: the lowering only counts an entry point with no
  reading. `--level module|directory` and `--depth N` map onto `level` and
  `depth` (DM-22); a depth at level module, or one that is not a whole number
  above 0, is a `DomainError` the CLI reports as a usage error.
- **M31g**: built, DM-24 to DM-26.

## DM-13 · The owner of an operation

`behaviour.ts` gives each operation of the Data & Operation model one owner,
by the first rule of §31.7 that decides, and counts per rule
(`summary.owners`):

1. **Written in a type** (dataop places it in that struct): the type's
   element, when the type was lowered. A type not lowered (`notDomain`,
   `unknown`, no reading) owns no operation and its operations are counted,
   not lowered: rules 2 to 4 are for an operation written in no type.
   Basis `declared`.
2. **Written in no type**: the one type lowered as an `entity`, `aggregate`
   or `value` whose fields it writes through a parameter (dataop's `param`
   writes; the parameter's written type names the type). Basis `derived`.
3. Else the one such type that is both its first parameter's written type
   and its return's (a nullable unwrapped). Basis `derived`.
4. Else the service its module forms: the module's reading's `serviceKind`
   (`domainService`, `applicationService`, `infrastructureService`,
   `repository`) gives one element of that kind, named after the module,
   whose description is the module's. Basis `claimed`. A module answered
   `notDomain` lowers none of its operations, counted.
5. Else not lowered, counted, and `unowned-operation` on its module (the
   module is printed when it holds a finding and no element).

An owner whose kind holds no operation (an enum, a command, a query, an
event) lowers none, counted. The owner's kind gives the operation's FORM:
`operation` (entity, aggregate, domain and application services: the full
body), `value` (a value's: a return is required, `void` when none),
`safe` (a read-only entity's), `signature` (infrastructure services,
repositories, interfaces: no body but conditions).

## DM-14 · Operations

One per explain unit: an operation of the Data & Operation model with a
reading of its own; one with none, or a templated accessor (`origin:
"template"`), is counted, not lowered.

- **A function written inside another operation** (a named nested function,
  a method of an anonymous class) is no domain operation (§31.6): what it
  writes, raises and calls counts for the operation that encloses it, and
  it is counted. An entry a boundaries rule names stands alone (IN-15).
- Printed by its code name, `name(param : Type, …) : Return`, typed through
  the table (an optional parameter or return as `opaque`), with the
  reading's description; a constructor is `new(…) : Owner`.
- `"Label" on Command`, the label the reading's `name`, when it handles a
  command (DM-16) and its form is the full one. A command named after the
  operation (DM-16) is handled the same way: the label is still the
  operation's own reading's `name`, the command's name the code's
  (`"Create owner" on @"OwnerController.processCreationForm"`).
- `safe`/`unsafe` and `idempotent` from the reading, `claimed`.
- Sorted by name, then label, then line.

## DM-15 · `safe`, against the writes the code model holds

The writes are the Data & Operation model's ledger: every `access` edge that
writes, its own and its local functions', but a local's and the instance a
constructor builds. `safe-disagrees` is written when `safe` was answered and
the operation, or an operation it reaches in the corpus through its firm
`depends on`, writes; and when `unsafe` was answered, nothing in that reach
writes and no call in it leaves the corpus (`uses`). A constructor is never
held to the second: it creates what it does not write.

`misplaced-behaviour` is written on an operation owned by a service that
writes a field of a type lowered as an entity kind.

## DM-16 · Preconditions, events, commands and queries

- **A precondition** is `precondition name { opaque "…" } rejects "…"
  [raising Event]`, `claimed`. On its line (`at`) the lowering joins the
  throw site the model holds there, else the guard rule of the reading on
  that line and the throw site, at or after it, of the type its `raise`
  effect names; the thrown type gives `raising` when it is lowered as an
  `error event` (else counted). Its evidence is that throw site, else the
  guard rule's line. With no line: `unanchored-precondition`, and no
  `raising`.
- **An emitted event** that references a type lowered as an event of any
  kind is an `emits` clause, its evidence the throw site on its line when
  there is one. One of kind `error` that names no event type implies an
  `error event` named by the answer, in the owner's module (one per name,
  shared by every operation that names it), `claimed`, anchored on the throw
  site on its line, else on the line the answer gave, else on the operation
  that implied it. It is not tightened to throw sites: a refusal is not
  always a throw (PLAN.md §31.1). It carries one `implied-event`, written by
  the first operation that implies it, saying what evidences it: `implied by
  the answer of OP: no type declares this event; the throw site at FILE:LINE
  evidences it`; or `…, and the model holds no throw site on the line the
  answer gave (FILE:LINE)`; or `…, and no line of the code evidences it (the
  answer gave none, or the check nulled it)`. Any other is counted.
- **`unraised-event`**: on an `event` or `error event` from a type that no
  `emits` and no `raising` names (an external or temporal event is raised
  elsewhere).
- **`handles`** naming a type lowered as a `command` writes the operation
  `"Label" on Command`. A command no type declares, which no entry point
  implies, is counted.
- **With `options.boundaries`**, each entry point of stimulus `inbound
  command`, `inbound request` or `inbound query` (`applyBoundaries`, its
  `concepts` rules evaluated on the readings' concepts) that has a reading
  of its own and handles no command type implies an element: a `command` for
  an inbound command, a `query` for an inbound query, and for an inbound
  request a command when its reach (facts) holds a write (the ledger's, or
  an outbound `write` effect) and a query when it holds none. Its fields are
  the entry's parameters (`declared`); its findings `implied-command` and
  `no-identity` on a command, `implied-query` on a query (a code of its own,
  added to §31.7's list); its entity the entry point. An entry with no
  reading of its own, or that is no operation of the model, is counted and
  implies nothing.
- **Its name.** The reading's `handles.name`, and the element is `claimed`
  (an implied element of that name and kind is shared, as before). Where the
  reading names none (`handles` null, or a name that says nothing, below),
  the element is **named after the operation's own code name** (`showOwner`,
  the owner's ruling, M31j): no model call, no name made up. It is
  `derived`, and its finding says `…, and its reading names none: the name
  is the operation's own`. The prompt asks `handles` of command handlers
  only, so a read endpoint answers null: on PetClinic 13 of 18 entry points,
  which implied nothing before. A code name is never shared with another
  element (it is no claim about it), so names are decided on the whole set
  of such entries at once, after every name a reading gave, and no order
  decides: each takes its code name, unless another such entry has the same
  spelling or an element (of the structure, or implied by a reading) holds
  it; then, as DM-3 qualifies two elements of one name, its owning type's
  name (`OwnerController.processCreationForm`), then its module before that
  (`com.acme.web.OwnerController.processCreationForm`; a function in no
  type: `module.name` directly). Every entry of a clashing spelling moves up
  together; one whose most qualified name still clashes (two overloads of
  one type) is counted under `implied element: its name is taken`. A code
  name that is a keyword or no bare name is quoted as any name is
  (`@"showOwner"`). The summary says who named them: `implied: 5 commands
  (3 named by the reading, 2 after their operation), …`, and how many are
  printed qualified.
- **A name that says nothing is no name.** A `handles.name` beside a null
  `command`, or an `emits[].name` beside a null `event`, that is empty,
  whitespace or one of `NOTHING_WORDS` (`none`, `null`, `n/a`, `nothing`,
  `unknown`; `names.ts`, compared trimmed and case-insensitive) is read as
  the null the prompt asked for, said badly: no element takes that name. An
  entry point's element is named after its operation, as above; an event is
  counted under `emits: no event, and a name that says nothing`.
  It holds for every store, answers of before included (seen on the first
  PetClinic run under prompt 3: `query @"none"`).
  The entries are also handed to dataop, so that a handler written inside a
  function stands alone, as explain's unit does.
- A query's `reads-from` and `returns` are never stated: counted.

## DM-17 · Invariants

From the type's reading, on an entity, aggregate, value or read-only entity
(elsewhere counted): `name { opaque "…" enforcement <strategy> }`,
`claimed`, anchored on the first guard rule of the operations it names
(`enforcedBy`), else on the type. An `enforcedBy` id the model does not hold
is counted. `unguarded-write`: an operation writes a field the invariant is
`over` and is not among those that enforce it (one finding per operation).
`compensation` is printed with no command, which the grammar requires, and a
comment says so.

## DM-18 · State machines

From the type's reading, on an entity or aggregate (elsewhere counted), its
field a field of the struct (else counted): `states { machine <field> {
state s … from --> to on op … } }`. A transition whose operation is not
lowered is counted. `unevidenced-transition`: no rule of the transition's
operation writes the state field (a `write` effect whose target is the
field). `unknown-state`: a state that is no constant of the enum the field
is typed by. No start state (`[*]`) is printed: the code does not say which.

## DM-19 · What the grammar cannot hold, kept in a comment

Each is printed as the unconditional clause the grammar has, or not at all,
and a comment keeps it (`ADDITIONS.unheld`):

- a signature (infrastructure service, repository, interface) has no
  `safe`/`unsafe` and no `emits`: `// safe idempotent, claimed: a signature
  holds no safety`, `// emits X, claimed: …`;
- a read-only entity's operation is `safe` or nothing: an `unsafe` answer
  and its `emits` go to a comment;
- `"Label" on Command` exists only in the full form: elsewhere `// handles
  X, claimed: …` (`derived` when the command is named after the operation,
  DM-16);
- `emits` has no guard: an event a rule emits only under a condition is
  printed `emits X` and `// when: <the rule's predicate>`;
- `enforcement compensation` with no compensating command.

## DM-20 · The basis of the behaviour

| Basis | On |
|---|---|
| `declared` | an operation owned by rule 1 |
| `derived` | an operation owned by rule 2 or 3; a command or query named after its entry point's operation (DM-16) |
| `claimed` | an operation owned by rule 4; `safe`; a precondition and its predicate; `emits`; an invariant; a state machine, its states and transitions; every other implied element (a service, a command or a query a reading names, an error event) |

An implied command's fields are `declared` (the entry's parameters).

## DM-21 · What the behaviour does not lower

Counted by reason: an operation with no reading, a templated accessor, a
local function, one written in a type not lowered, one whose owner holds no
operations, one in a module answered `notDomain`, one with no owner; an
emitted event no type declares, or whose name says nothing; a throw site that raises no error event; an
invariant on a kind with none, an `enforcedBy` the model lacks; a state
machine on a kind with none or over no field; a transition whose operation
is not lowered; a query's `reads-from` and `returns`; an entry point with no
reading, or that is no operation; an implied element whose name another
holds (for one named after its operation: when qualification does not free
it). Not lowered at all (§31.15): reactions,
temporal events, agreements and reconciliations, postconditions, `resolves`,
`creates`, `sets`, service calls.

## DM-22 · The directory fold: `level: "directory"`, `depth`

PLAN.md §31.7's first row: a domain module is a code module, or with
`level: "directory"` the directory of its file, the fold of §28.3. The
lowering asks the analyzer (`containingDirectory(graph, module, depth)`),
the function `analyze --level directory [--depth N]` folds with, and folds
nothing of its own:

- **Each code module goes to its directory**, `depth` directories below the
  root when given (an integer >= 1, checked by `checkFoldDepth`; a depth at
  level `module` is refused), else the file's own directory. A module under
  no directory (a file at the root, an ambient module, a Java package) folds
  to itself: on a model whose extractor writes no directory (Java, C#, …)
  the text at level `directory` is the text at level `module`, to the byte
  (a test). The header says when a printed module is a directory.
- **A folded module is named after its directory** (its `name`, quoted
  when needed), anchored on it (a directory has no anchor: `// basis:
  declared`), and holds the elements and the module findings of every
  file in it; its entities are the directory, then those files.
- **Its description** is the reading of the directory entity (level
  `directory`) when there is one: explaining directories is opt-in (§28,
  IN-16), so a folded module with none has no description, and the summary
  counts it (`folded module: its directory has no reading`). A directory
  reading is then read, not counted as a level the lowering does not read.
- **Its `depends on`** is the import graph folded the same way, a folded
  module's dependency on itself dropped, with DM-7's evidence and basis.
- **Owner rule 4** still reads the CODE module's `serviceKind`: the file is
  what explain asked, so a file that forms a service gives one service,
  named after the file, inside its folded module, as at level `module`.
- **Element names** stay unique in the context, so in a folded module too:
  two elements of one name, in two files of one directory or anywhere, are
  each printed qualified by their file's module name (`@"src/sales/a.ts.Foo"`,
  DM-3). No name is made up. The two snapshots are
  `fixtures/typescript/expected/model.directory.domain` (each file's own
  directory) and `model.directory-depth-2.domain` (`depth: 2`); the
  properties of §31.11, determinism and scrambled ids hold on both.

## DM-23 · `codegraph domain`, and the projection of explain's records

```
codegraph domain model.jsonl [--out FILE] [--name NAME] [--boundaries FILE] [--contexts FILE] [--insights FILE]
                 [--level module|directory] [--depth N] [--scope SEL]... [--min-confidence X]
codegraph domain contexts model.jsonl [--out FILE] [--insights FILE] [--level module|directory] [--depth N]
                 [--estimate | --dry-run] [--yes] [--provider P] [--model SLUG] [--json]   (DM-26)
```

`packages/cli/src/commands/domain.ts`; docs/cli.md has the flags.

- **The store** beside the model (`<model>.insights.db`), or `--insights
  FILE`, is opened READ-ONLY as `analyze` opens it for boundary `concepts`
  (BD-11): checked first, so no file is created; `query_only`; an older or
  foreign store refused with its words. Without one the command stops,
  exit 2: `no insights store at PATH: explain has not run on this model, and
  the domain model is lowered from its answers`. It writes nothing but
  `--out` (a test hashes the store before and after).
- **The projection** (`readingsFromRecords`): each record with `prompt:
  "3"` becomes a reading, `{ level, origin, …block }`, directory records
  included and an operation's rules with it; the readings then pass the
  lowering's own parser, so a block shape it does not declare is refused,
  not read half. A record of an earlier prompt is skipped and counted by
  its `origin`, in one line: `note: 139 records of an earlier prompt were
  skipped, so their units have no reading here: 106 written by a model,
  which an explain run would ask again, and 33 templated, which it would
  rewrite with no call.` A clause whose count is zero is not printed (`…: 4
  templated, which an explain run would rewrite with no call.`), and with
  none there is no note.
- **The boundaries file** (`readBoundaries`, as `dataop` reads one: a file or
  a stack table; no command resolves a bare stack name) becomes
  `options.boundaries`, its `concepts` rules read on the readings' type
  concepts. **The stamp** (§31.6): the entries the file stands apart on this
  model are computed by insights' own functions (`standaloneEntries`,
  `collectUnits`, `standaloneUnitIds`, `entriesStamp`), so the digest is the
  one a store's header holds. Equal, or none stood apart: nothing is said.
  Otherwise one line: `note: --boundaries FILE stands N entries apart and the
  store names no entries` (or `was built with M other entries`) `: explain
  was run without this file, so those entry points have no reading of their
  own (the summary counts them: entry point: no reading of its own).`
- `--level`, `--depth` (with `--level directory` alone), `--scope` (the
  analyzer's selectors, as `dataop`'s), `--min-confidence`, `--name`
  (kebab-case, checked); a `DomainError` is a usage error.
- **`--contexts FILE`** is read and checked before any model or store
  (`readContexts`): every fault, one line each with its path, exit 2. A
  module two contexts name is reported the same way, once the model is read.
- **Streams.** stdout carries the text, or `--out FILE` does; stderr says
  which store was read and how many readings it gave, the notes, then
  `formatSummary`.
- **The pin** (`packages/cli/test/domain-readings-pin.test.ts`): the
  readings' shape is data (`READING_BLOCKS`, `READING_ENVELOPE`,
  `RULE_SHAPE`), the validator walks it, and the CLI, which alone imports
  both packages, compares it with explain's Zod blocks (`BLOCKS`, `Rule`,
  `ORIGINS`) key by key, nullability, optionality and vocabularies, both
  ways; the keys not read are listed (none). Records drawn as insights' store
  suite draws them are projected and accepted.
- **End to end** (`packages/cli/test/domain.test.ts`): a store built from a
  fixture's readings (each turned back into a prompt-3 record, in a kind-2
  side-car imported with `explain --import`) prints the fixture's snapshot
  byte for byte, Java and TypeScript, the latter at both levels; a store of
  prompt 2 only lowers nothing that needs an answer; the stamp in its three
  cases.
- **The website page** is `website/content/docs/reference/cli/domain.md` (flags, streams, a real example on the Java fixture, the basis words and finding codes). `dataop` and `behaviour` still have none.

## DM-24 · The contexts file, and each module in one context

```json
{ "kind": "codegraph.contexts/1",
  "organization": "Acme",
  "contexts": { "Ordering": { "shortname": "ORD", "modules": ["packages/order/*"] },
                "Pricing":  { "shortname": "PRC", "modules": ["packages/pricing/*"] } },
  "map": [{ "from": "Ordering", "to": "Pricing", "pattern": "ACL" }],
  "subdomains": { "OrderTaking": { "classification": "core", "contexts": ["Ordering"] } } }
```

`fixtures/typescript/contexts.json` is this file. A person's statements,
rules as data as a boundaries file is (PLAN.md §31.8): `parseContexts`
(`packages/domain/src/contexts.ts`) reads the JSON by hand, collects EVERY
fault with its path and the valid words (BD-2), and throws them together
(`ContextsError`). `contexts` holds one context at least; `shortname` is
optional and an `identifier` of `domain.ebnf` (no keyword); `modules`, one
pattern at least. `map` and `subdomains` are optional; `subdomains` needs
`organization`, since `domain.ebnf` declares a subdomain inside
`organizationDef`. The closed vocabularies are `domain.ebnf`'s:
`upstreamPattern` `OHS`, `downstreamPattern` `CS | Conformist | ACL`,
`symmetricPattern` `SharedKernel | PublishedLanguage | Partnership |
SeparateWays`; `subdomainClassification` `core | supporting | generic`. A
pattern written twice, or in two contexts, a map entry naming an undeclared
context or itself, a second entry for one pair in either order: faults. The
header `proposal: { digest }` is the one `domain contexts` writes (DM-26).

**A module pattern is a boundaries pattern** (BD-4), compiled by the
analyzer's own `namePatternMatcher` and checked by its `patternFault`: `*`
crosses separators, `?` `[` `]` are refused. It is matched against each
module the lowering folds, the folded module itself (a directory's name)
and every code module in it.

**Each module into one context** (`assignContexts`, `context-map.ts`).
Every corpus module in the lowering's scope, printed or not, is matched.
One named by two contexts refuses the file; the fault names the module and
both patterns, and at `--level directory`, where the module is a directory
two of whose files two contexts name, says that the fold brought them
together (PLAN.md §31.13). Every such module is reported at once. A fold
fault carries the module and the two patterns as data (`conflict`), for a
reader that settles it (DM-26).

**A module no context names** goes into one more context, named after the
model as the default context is (`OrderService`), with the basis
`derived`; the header says so and the summary lists the modules. Leaving
them out would drop their elements and the imports that reach them; a
remainder keeps the text whole and says what the file did not decide. A
file that names a context after the model while some module is named by
none is refused: the two would be one name.

**A context whose patterns match nothing** is printed empty (`context
Returns observed { // basis: said }`), so the map and the subdomains that
name it stay closed, and listed in the summary; a pattern that matches
nothing, in a context that matches something, is listed too. Not a fault:
under `--scope`, or at another level, a pattern may rightly match nothing.

**What is printed.** With `organization`, the text is one
`organization Acme { … }` holding the subdomains first (`subdomain
OrderTaking core`), then the contexts; without it, the contexts at the top.
A context of the file is `said`; its header is `context Ordering (ORD)
observed {`, then `models OrderTaking` (the subdomains whose `contexts`
list it), then `map { … }` (DM-25), then its modules, all in
`boundedContextDef`'s order. Contexts by name, the remainder last. The
header's line becomes `// contexts: a contexts file's, said: …`, plus one
line naming the remainder when there is one. **Without a file nothing
moves**: every snapshot of before, byte for byte.

**What moves with a file.** A module's `depends on` keeps the modules of
its own context; an import between two contexts is the map's evidence
(DM-25), since `domain.ebnf`'s `depends on` names a module of the same
context.

## DM-25 · The map: the pattern is the file's, the position the graph's

The file states a pattern; which context is downstream is a fact
(`contextMap`, `context-map.ts`). The folded import graph between printed
modules (DM-7), lifted to contexts: **the context whose modules import the
other's is downstream**. Each entry is printed as `domain.ebnf` states it,
from the context that holds the position its pattern names: a downstream
pattern (`CS`, `Conformist`, `ACL`) in the downstream context,
`downstream Pricing : ACL`; `OHS` in the upstream one, `upstream Ordering :
OHS`; a symmetric pattern in the one that depends, `symmetric X :
SharedKernel`. Whether the file writes `from: Ordering` or `from: Pricing`
does not change the text.

- **The basis is the position's:** `declared` when every import evidencing
  it is, else `derived`, as DM-7's `depends on`; the evidence is the first
  of those imports (`// source: packages/order/src/order.ts:1-1 declared`).
  A line `// pattern: said` follows: the pattern is the person's.
- **No import between the two:** the entry is printed as the file states
  it, `from` declaring the position its pattern names, with the basis
  `said` and `// position: the file's, read from its "from"; no import
  between the two contexts tells one`. Counted (`map: … said: N with no
  import between the two`).
- **Imports both ways:** the graph tells no position either; printed the
  same way, `said`, its evidence the first import of either direction, and
  the finding **`mutual-dependency`** on the entry.
- **A dependency the file gives no entry:** **`unqualified-dependency`** on
  the context that depends, `Shipping depends on Ordering (first import at
  Parcel.java:3), and the contexts file states no pattern for the two`.
  Imports both ways and no entry: both findings, on the first of the two
  contexts by name.

The summary's line: `contexts file: 1 map entry (positions: 1 declared, 0
derived, 0 said: 0 with no import between the two, 0 with imports both
ways), 0 dependencies with no entry.`

## DM-26 · `codegraph domain contexts`: a model writes the file, the engine checks it

```
codegraph domain contexts model.jsonl [--out FILE] [--insights FILE] [--level module|directory] [--depth N]
                 [--estimate | --dry-run] [--yes] [--provider P] [--claude-path FILE] [--model SLUG]
                 [--max-tokens N] [--price-in USD --price-out USD] [--json]
```

`boundaries propose` (BD-10) in every way, for one call. **What the model is
shown** (`contextsCensus`, `packages/domain/src/propose.ts`) is what the
lowering already holds, with no contexts file, at the level asked: each
module it prints with its element count and description, the
`boundedContextHint` and `sharedKernelHint` of its own reading and of the
files folded into it; the folded imports between them; and the words two
modules use in two senses, `insights --polysemy`'s (`polysemyReport`, read
by the CLI from the store, opened read-only; at most 60, the most senses
first). The store is required, as for `codegraph domain`.

**The prompt** (`contextsRequest`): a system text (every module in exactly
one context; patterns over the listed names, `*` alone; the eight patterns
by position, the position read from imports and not from the answer; the
subdomains and their classification; fewer, larger contexts), then three
sections, `## Modules`, `## Imports between modules`, `## Words in two
senses`. The answer is the file as lists, under a strict schema
(`CONTEXTS_ANSWER_SCHEMA`: every key required, `organization` and
`shortname` nullable, `pattern` and `classification` enums). Output is
assumed at 1,500 tokens, not measured.

**The checks on receipt** (`receiveContexts`), each dropped item listed
with its reason (`CONTEXTS_DROP_REASONS`): a context named twice; a
shortname that is no identifier (nulled); a pattern with a wildcard the
boundaries do not have, or written twice, or in two contexts; then the file
is LOWERED, and a pattern that matches no module is dropped (`a module the
model does not hold` when it has no `*`, `matches no module` when it has
one); of two patterns that name one module, the broader (more module
entities matched) is dropped and the narrower kept, both when they are as
broad; a context left with no pattern goes, and the map entries and
subdomain entries that named it. The loop ends: each round drops a pattern.
What remains parses with no fault and lowers with no fault, or the answer
is refused and nothing is written (also when it is not the schema's shape,
or keeps no context).

**The file** is written with `kind` first, then the header `proposal: {
digest }` (`proposalDigest` of the rest, insights' own), then the rest; a
file at `--out` (default `<model>.contexts.json`) that a person wrote or
edited is left as it is, the proposal goes beside it as `FILE.proposed` and
the diff is on stdout (`writeDecision`, insights' own). `--estimate` and
`--dry-run` make no call; the estimate is printed on stderr and `[y/N]`
asked before the call; `--yes` skips it; no terminal refuses. The provider
is reached through `@codegraph/llm`'s client alone; every test runs on the
fake client (`packages/cli/test/domain-contexts.test.ts`).

## DM-27 · Page entries: what answers a person is no query and, alone, no command

Ruled by the owner on reading the two live models (PLAN §31.14, ruling 24):
a handler that returns HTML is the application's, not an operation of the
domain. DM-16 implies a command or a query from every inbound command,
request and query. An entry the boundaries file's `inbound.pages`
recognises (docs/boundaries.md BD-14) is treated apart:

- **No query.** A page entry whose stimulus is `inbound query`, or
  `inbound request` with no write in its reach, implies nothing: counted
  `entry point: answers with a page and writes nothing, no query implied`.
  Its reading's `handles.name` is not used.
- **A command only where the handler holds the write.** Its OWN code is the
  entry and whatever its reach (facts) holds inside the entry's home: the
  nearest type above it, else the nearest module (a TypeScript file). A
  write is the ledger's (DM-15) or an outbound `write` effect, as for any
  request. With one in its own code the command is implied as DM-16 implies
  it, and its `implied-command` finding says `a page handler (EVIDENCE)
  that holds the write itself`: the use case is written in the interface,
  which is what a person tightening the model wants to see. With none (the
  write is another type's operation, which the text already holds as that
  element's, or there is no write at all) nothing is implied: counted
  `entry point: answers with a page, no write in its own type or module`.
- **No new code.** Specy's list of finding codes is closed: the text of
  `implied-command` carries the difference, and
  `summary.implied.heldByPage` counts those commands.
- **The entry stays an operation** of the element that owns it (DM-13):
  only the implied element is withheld. An entry that handles a command a
  type declares is untouched.
- **The list.** `model.pages`, by entity id: the entity, its label, its
  anchor, the stimulus, the rule and its evidence, and the outcome
  (`command`, `no query`, `no write of its own`, `declared command`,
  `name taken`, `no reading`, `no operation`). A type an annotation
  made an entry is no handler and is not listed. The list is never printed
  in the text, which holds the domain alone: the summary prints one line,
  `page entries: N (…): …` by outcome, and `codegraph domain --pages
  FILE` writes it as a `codegraph.pages/1` document (`kind`, `model`,
  `boundaries`, `pages`: `entry`, `label`, `file`, `line`,
  `stimulus`, `rule`, `evidence`, `outcome`), which is where a model
  of the interface would start. `--pages` needs `--boundaries`.
- **A store call is a write only where the file says so.** On PetClinic the
  handlers call Spring Data's inherited `save`, a `derived` edge to a
  stub. With the outbound rule of BD-11's note (`save*` → `write`) the
  five form handlers keep their commands, each a page handler that holds
  the write itself, and the eleven that show a page imply nothing. Without
  it the only writes in reach are the entities' setters, another type's,
  and the five commands go too.
- **Measured** (2026-12-07, on the stores of M31i, nothing asked again).
  PetClinic, the Spring table as a boundaries file with
  `pages.annotations` and that outbound rule: 5 commands and 12 queries
  become 5 and 1. The TypeScript corpus with `Context.html` and
  `Context.redirect`: 132 commands and 77 queries become 74 and 61 (91
  page entries: 1 command held, 17 no query, 73 no write of its own); with
  Hono's JSX context added, 61 and 39 (128 page entries). Its API
  operations alone imply 55 and 11. Specy's validator accepts each text.
