# Lowering a model and its readings into a Specy domain model

`@codegraph/domain` prints a code model, joined with explain's answers, as a
Specy **domain model** (`.domain`): modules, and in them entities,
aggregates, values, enums, events, commands, queries, services, repositories
and interfaces, with their fields, references and identity. The text is at an
`observed` level that Specy has not ruled yet (PLAN.md §31.9). The design is
PLAN.md §31.7; the target language is Specy's `DOMAIN-METAMODEL.md` and
`domain.ebnf`.

> **Status (M31e):** the package, structure only. Behaviour (operations and
> their owner, preconditions, invariants, state machines, commands and
> queries from entry points, events emitted) is M31f; a contexts file is
> M31g; `codegraph domain`, which hands the package explain's prompt-3
> records, waits for M31a. Nothing in the CLI calls the package yet.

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
  `codegraph dataop` takes it. Two slots are declared and refused until they
  are built: `level: "directory"` (the fold of §28, the CLI step) and
  `contexts` (M31g).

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
| `domain service`, `application service`, `infrastructure service` | a struct answered that concept, with an empty `operations { }` until M31f |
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

## DM-4 · The basis, on every element and clause

Every element and clause is `Grounded`: the code entities it was lowered
from (never none), an evidence anchor, a basis, its findings. Printed after
it as `// source: path:start-end <basis>`, or `// basis: <basis>` where the
model anchors nothing (a Java package). A clause rests on the weakest of
what it was made from:

| Basis | On |
|---|---|
| `declared` | a module, an enum and its values, a field, a `depends on` item whose imports are all `declared` |
| `derived` | the context; a reference (its cardinality is computed from the type expression; the target's concept carries its own word); an identity marked by an annotation; a `depends on` item folded from non-`declared` imports |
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
about. The closed list of §31.7 is `FINDING_CODES`; this step writes two:

- **`candidate-concept`**: a concept answered below `minConfidence` (the
  element is still printed); a `value` one of whose fields an identity
  annotation marks; an enum of the code answered another concept (the fact
  wins: it stays an enum); a contained entity no field of the aggregate
  holds.
- **`no-identity`**: DM-5.

The other eleven codes are M31f's (owners, `safe`, commands, events,
preconditions, invariants, state machines) and M31g's (dependencies between
contexts).

## DM-9 · What the text prints beyond `domain.ebnf`, until Specy rules

PLAN.md §31.9 asks Specy for three changes; the printer writes them, in one
object (`ADDITIONS` in `print.ts`), so a ruling changes one place:

1. **The level** after the context's name: `context Src observed { … }`.
   Under it the clauses a strict model requires and the lowering cannot
   state (an entity's identity, a query's `reads-from` and `returns`, an
   external event's `from`, a temporal event's anchor, an SPI's `describes`,
   a repository's `for`) are left out; only `no-identity` is written, the
   others being recomputable.
2. **`opaque "…"`**, here as a field type: the type as the code writes it,
   names only, never an id (`opaque "java.lang.StringBuilder"`). In this step
   no predicate is printed, so `opaque` stands only where `domain.ebnf`
   wants a `fieldType`. §31.9 asks for it where an expression is expected;
   this is the same addition in a second position, for the owner to rule.
3. **The comments of `.dataop`**: `// source:` with the basis word after the
   anchor (`claimed` and `said` beside `derived`), and `// FINDING:`.

And a fourth, not in §31.9, which §31.11's lexical property presumes ("quoted
or bare"): **quoted names**. `domain.ebnf` has no quoted name: a `typeName` is
PascalCase, an `identifier` ASCII letters and digits. A name the code spells
that fits neither position (`Basket.Line`, `com.acme.order`, `MAX_LINES`), or
that is one of the grammar's terminal words (`DOMAIN_KEYWORDS`: its 183
words, plus `observed`, `strict` and `opaque`), is printed `@"…"` with `.dataop`'s two
escapes (`quoteName` in `names.ts`). Renaming would invent a name. A string
literal of `domain.ebnf` has no escape and no `"`: a description's `"` is
printed `'`, a line break a space.

## DM-10 · What is not lowered, counted by reason

`NOT_LOWERED_REASONS` is the closed list the summary counts: types answered
`notDomain` or `unknown`; a struct with no reading (an enum needs none); a
concept no struct lowers to (`stateMachine`, `invariant`, …); an interface
answered with no role; `enum` answered on what is no enum in the code; a
module with no element; every operation (templated accessors apart from the
rest: M31f lowers behaviour); a static member; the fields of a kind with no
`fields` block (services, repositories, interfaces); a reading of an id the
model does not hold, of a level not read (`directory`), or of an entity no
struct or module lowers from; and the references DM-5 to DM-7 drop.

## DM-11 · Checking the output

No parser accepts the level yet, so properties stand in for one
(`packages/domain/test`), run on the toys and on `fixtures/java` with its
hand-written readings (`fixtures/java/readings.json`, every module, type and
operation unit of the explain plan):

1. **Lexical**: a test-side lexer and parser of the printed subset, written
   from `domain.ebnf` (and the additions), accept the text; every keyword is
   tried as every kind of name.
2. **Closure**: every type and module name the text references is declared
   in it, or is a primitive.
3. **Realization**: every element and clause carries a code entity and a
   basis.

And: a model and readings whose ids are scrambled print the same text; a
nulled reference prints nothing that depends on it; two runs print the same
bytes; the package imports core, the analyzer and dataop only. The snapshot
is `fixtures/java/expected/model.domain`, byte for byte;
`CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test fixtures`
rewrites it.

## DM-12 · What the next steps need

- **`codegraph domain` (with M31a)**: open the store read-only, project each
  prompt-3 record to a reading (`level`, the block, `confidence`, `origin`),
  skip records of prompt 1 and 2 (they count as a unit with no reading), call
  `lower` with `name`, `scope`, `minConfidence`; print to `--out` or stdout,
  `formatSummary` to stderr. `--level directory` needs the fold in `lower`
  (the option is declared and refused).
- **M31f**: the readings already carry every operation field and the
  type's `invariants` and `stateMachine`; `KINDS_WITH_OPERATIONS` services
  print an empty `operations { }` that M31f fills; the eleven other finding
  codes are declared.
- **M31g**: `options.contexts` is the slot.
