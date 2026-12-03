# Lowering a model into a Specy Data & Operation model

`codegraph dataop` prints a model as a Specy **Data & Operation model**
(`.dataop`): what data exists, what operations exist over it, and what each
operation depends on, reads, writes and raises. The text is at Specy's
`observed` conformance level, the one its metamodel reserves for a model
"lowered from a code graph". The design is PLAN.md §26; the target language is
Specy's `DATA-OPERATION-METAMODEL.md` and `data-operation.ebnf`.

> **Status (M25):** the lowering and the command, for every extractor's model.
> Type expressions and receivers are emitted by the Java extractor only; the
> other languages lower through the fallback stated below. Flows, contracts,
> states, descriptions and lineage are not written (§5).

The lowering states what the model holds and nothing else. Where the model
does not hold a fact, the text says so in the form Specy gives it (`opaque`,
`?`, a `// FINDING:`), and never guesses. It is a projection: nothing reads it
back, and nothing of it enters `model.jsonl`.

## 1. Running it

```bash
./bin/codegraph-java --src src/main/java --out model.jsonl
./bin/codegraph dataop model.jsonl --out model.dataop
./bin/codegraph dataop model.jsonl --name petclinic --boundaries plugin/references/stacks/spring.json
./bin/codegraph dataop model.jsonl --scope 'module:org.acme.billing'   # one module; the rest becomes external
```

- `--out FILE` writes the text there; without it, stdout carries the text and
  nothing else.
- `--name NAME` names the model (default: the last segment of the model's
  root, kebab-case).
- `--boundaries FILE` takes a `codegraph.boundaries/1` file or a stack table
  (docs/boundaries.md) and marks entry points (§3).
- `--scope SEL` (repeatable) lowers only the modules a selector matches; every
  corpus declaration outside it becomes an `external` one.

stderr carries a summary: what was lowered, how many types are `opaque`, how
many nameless invocables were lowered as operations of their own (§2.1), by
which rule, how many were folded and how many have nothing above them, and
every `invocation`, `access` and
`throws` edge that was not declared, by reason. The command reads the
`.jsonl`, never `model.db`: the contract version in the header decides how a
missing receiver marker is read (§4).

## 2. What becomes what

| In the model | In the `.dataop` |
|---|---|
| a module the corpus declares | `module` |
| a stub module or type the text references | `external module`, `external struct` |
| a named type | `struct`; a nested type keeps its path as one quoted name (`@"Basket.Line"`) |
| a field with a receiver | a schema field; the fields of corpus supertypes are flattened in, each with its own anchor, and a `// NOTE:` names the supertypes |
| a field without a receiver (static, an enum constant) | a `global` written in the struct; its initial value is the constant when the model holds one, `opaque` otherwise |
| a named invocable | an `operation`, nested where it is written: attached to the struct with a receiver, `on module` without |
| a constructor | `operation new(…): Struct on module` |
| a nameless invocable (lambda, arrow, function expression) nothing invocable encloses | an `operation` of its own (§2.1), named `@"<path>#<line>"`: on its module, or in its struct (attached when written in a schema field's initializer, `on module` in a global's) |
| a nameless invocable a boundaries rule names an entry | an `operation` of its own wherever it is written, marked (§3) |
| any other lambda or anonymous invocable | nothing of its own: its edges fold into the nearest operation above it |

And per operation, one clause per edge kind:

| Clause | From |
|---|---|
| `errors` | `throws` edges: the operation's own raise sites |
| `depends on` | `invocation` to a corpus operation; a `dynamic-candidate` and each of its `candidates` are written `?` |
| `uses` | `invocation` to a stub: the external struct or module called into |
| `reads`, `writes` | `access` edges: a global by its path, `_.field` through the receiver, `param.field` for a write on the one parameter typed by the field's owner |

Types come from the type expression (METAMODEL.md §1.7) through a table per
language, held as data: which primitives and stubs are `string`, `number` or
`boolean`, which generic stubs are a sequence (`array<T>`) or an optional
(`T?`). A type the closed language cannot say is `opaque "…"` with the
expression rendered. Without a type expression, the erased `declaredType` is
printed, since it is all the model knows.

A name is printed as the code spells it: bare when it is letters, digits and
`_`, quoted (`@"model"`, `@"src/a.ts"`) when it is not or when it is a keyword
of the grammar. The one name the code does not spell is a nameless operation's
(§2.1), and it is always quoted.

### 2.1 Nameless invocables that stand on their own (M26)

An entry point is often written without a name: a Hono handler passed to
`app.get(path, (c) => …)` inside `createAdminApp`, the `handle` arrow of an
object literal bound to a module-level `const`. Folding each into "the nearest
named operation" charged every request of an app to the one function that
registers them, and left the second kind with nothing above it, so its calls
were declared nowhere. The rule, shared with the insights walk:

- **S1** — a nameless invocable that nothing invocable encloses below its
  module (it sits in the module, a type, a variable or a property) is an
  operation of its own. In TypeScript this is every arrow bound to a `const`:
  the extractor writes the variable (a `global`) and, as its child, the arrow
  (the operation); a call through the variable lands on the arrow, so it is
  now a `depends on` rather than a "target is a nameless invocable".
- **S2** — a nameless invocable the boundaries' entry inventory names
  (`inbound.entries` today) is an operation of its own even inside a named
  one; its edges, and those of every nameless invocable written in it, are no
  longer the enclosing function's.
- A nameless invocable inside a standalone one folds into it, as into any
  operation. S1 never marks anything: only a rule does (§3).

**The name** is the names of the declarations it is written in, below its
struct or module, then `#` and the line it starts on: `createAdminApp#1908`,
`completeSessionOp#785`, `byStart#246`, `#23` for an arrow written directly in
a module or (Java) directly in a class. When several start on one line of one
container each takes a rank, `#8.1`, `#8.2`, ordered by their last line, kind,
parameters and edges by their targets' names. The model's id ends in
`#line:column` and its `// source:` anchor is printed, so a reader traces it
either way. Rejected: the id's own tail (`…#785:11`): the lowering never
parses an id, and a model whose ids are scrambled must print the same text
(§6); the variable's name alone (`completeSessionOp`): it is already the
global's, and the arrow is not the variable's value there (it is a property
of the object handed to `defineOperation`), while the model cannot tell the
two cases apart; an ordinal (`createAdminApp#3`): it says nothing of where
to look and shifts when a sibling is added; a route or a property name: the
model holds neither.

**Where it runs.** In a struct, a standalone operation written in the
initializer of a schema field (one with a receiver, or any field under the
fallback of §4) runs on the instance and is attached; one in a global's
initializer is `on module`; one written directly in the type follows the
rules for any member (the Java extractor parents a field initializer's lambda
to the class, so it is attached by the fallback). Its parameters and return
come from the entity as for any operation.

What is still counted rather than declared: a nameless invocable inside a
nameless type with no operation above it, and the edges a module-level
variable or property writes itself (its initializer calls `defineOperation`,
`z.object`): no invocable writes them.

## 3. Entries

With `--boundaries`, an operation the entry inventory finds by a rule read at
its declaration (an annotation, a supertype, a type-name pattern, a rule by
hand) is marked `entry`. One the inventory inferred (an uncalled operation an
`operations` rule names, such as `main`; a concept label) is marked `entry?`.
An uncalled operation that no rule names is **not** marked: that nothing calls
it is a position in the graph, which Specy says the mark does not mean. stderr
counts those rows.

The marks apply to a nameless invocable the same way (§2.1, S2): `inbound.entries`
is a rule by hand, read at the declaration, so its rows are `entry`. Every
entry the inventory names that is not an operation of the text is counted on
stderr by why: the model does not declare it, it is no invocable (an
annotation rule's class), it is outside `--scope` or every module, or it sits
inside a nameless type.

## 4. When the model does not say

- **No receiver marker.** `TWithReceiver` is read as a fact, and its absence
  as "no receiver", only in a model whose header states contract 1.2.0 or
  later and on a kind whose profile licenses the marker. Anywhere else, every
  field of a type is a schema field, every method is attached, and an access
  to a field of the operation's own struct reads as `_`. The first comment
  lines of the output say which reading each language took.
- **No type table.** Java and TypeScript (M28) have one; every other
  language's table is empty: a named type prints as a struct reference, a
  primitive as `opaque`, and the header says so. TypeScript's: `string`,
  `number`, `bigint` (a number), `boolean`; `<lib>`'s `Array`,
  `ReadonlyArray`, `Set`, `ReadonlySet` of one argument are `array<T>`; a
  written `void` return is no return. A literal type (MM-11) has no `.dataop`
  form: it prints inside `opaque "…"` as the type writes it
  (`'acquis' | 'en_cours'`).
- **Nothing inferred.** A declaration that writes no type has no type
  expression: it prints its `declaredType` when the checker's type names one
  declaration, else `opaque "?"`. PLAN.md §29 plans an inferred type for it.
- **A write that cannot be attributed** (through another instance, with no
  single parameter typed by the field's owner) is not declared; a
  `// FINDING: blind-spot:` says so.
- **A body that branches** gets `// FINDING: branching: cyclomatic N`, since a
  flow could not show it.
- **A call the model does not hold** cannot be printed. On Spring PetClinic,
  `this.owners.save(owner)` is such a call: `save` is declared by a Spring
  Data interface that is not on the extractor's classpath, the extractor drops
  the site, and the controller's operation shows the read of `owners` and no
  call. This is the extractor's limit (the `java` profile's notes), not a
  choice of the lowering.

## 5. What is not lowered

States, contracts (`requires`, `ensures`), flows, `::` descriptions, lineage
and domain links. A flow needs the names bound to results and the arguments
passed, which a dependency graph does not hold. They are for a walk to write,
with these clauses as context (PLAN.md §26.7, §26.10).

## 6. Checking the output

Specy has no `.dataop` parser yet. Three properties stand in for one, run on
every fixture model (`packages/dataop/test`): every token is legal and every
name that needs quoting is quoted; every reference resolves to a declaration
or a printed external; every clause item is backed by an edge, and every edge
is declared or counted. `fixtures/java/expected/model.dataop` is the committed
snapshot; `CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/dataop test fixtures`
rewrites it.
