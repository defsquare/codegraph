# Model v2 — metamodel changes (format-independent)

Status: **accepted 2026-08-20 — shipped as M5 (PLAN.md §9.1)**. Companion doc:
[`model-encoding.md`](model-encoding.md) — the physical file formats.
Everything in THIS doc must hold for *any* encoding (JSONL, SQLite, or a
future one); nothing in it mentions bytes, records, or tables.

## MM-1 Identity is a structured key, not an opaque string

Invariant 7 currently reads "Ids are opaque strings
(`lang:module/symbol#disambiguator`) — the analyzer compares them, never
parses them." Restate as:

> **Identity is the structured key `(lang, module, symbol, disambiguator?)`.**
> Consumers compare it component-wise and never parse a rendered string.
> A rendered id (`java:com.acme.order/OrderService.bill(...)`) is a
> display-only projection produced by `core`'s `renderId`, never stored,
> never compared.

- `module` is a reference to the containing module entity. **Amended when
  implemented (M5): a module's own key names ITSELF here, with an empty
  `symbol`** — not its parent. The parent form renders `java:com.acme.order`
  as `java:com.acme/order`, breaking the frozen id scheme, and would need a
  fabricated `java` module to place the stub package `java:java.util`, whose
  parent no corpus declares (METAMODEL §6). In M6 a package record's `m`
  surrogate therefore points at its own row.
- `symbol` is the path below the module — dots for nesting, existing lambda
  markers unchanged.
- `disambiguator` is optional; for Java invocables it is the erased-FQN
  parameter list. The M2 collision rule (erased FQNs, not simple names)
  carries over verbatim.
- Uniqueness: no two entities in a model share `(module, symbol, disambiguator)`.
- **Added in M5**: `/` and `#` are reserved in the components (`module` may
  contain neither, `symbol` may not contain `#`, a present `disambiguator` is
  non-empty) so that rendering is *injective*. Without that, two distinct keys
  can render as one id and one entity silently absorbs the other; `renderId`
  validates and throws rather than emitting a lossy id.
- Cross-model joins (multi-language analyses, stub-whitelist membership,
  snapshot comparison) operate on this tuple. Any encoding-level shorthand
  (integer surrogates, rowids) is **explicitly not identity** and never
  crosses a file boundary.

## MM-2 `children` leaves the interchange model

`children` is the exact inverse of `parent`. Invariant 4 already mandates
"outgoing edges only — inverse indexes are derived in memory, never
serialized"; v1 serializing `children` was an inherited inconsistency.

- `TWithChildren` remains a declared trait — invariant 5 (containment ≠
  attachment) is untouched; only the *serialized key* disappears.
- The analyzer derives the children index on load, exactly as it already
  derives incoming invocations, subtypes, and importers.
- Invariant 4 wording extends to name `parent`/`children` explicitly.

## MM-3 Vocabularies are closed, enumerable referential data

Kinds, trait names, edge kinds, and provenance values are finite sets owned
by `core` (this is already invariant "core owns the vocabulary" + "profiles
are data"). Formalize the consequence:

> Every vocabulary is a **closed referential set**: an encoding may represent
> members by reference (index, foreign key) as long as the reference resolves
> to a canonical name that `core` validates. Unknown names are a hard error.

This is what licenses dictionary/lookup-table encodings without each format
inventing its own vocabulary story.

## MM-4 Profile validity is a function of `(kind, trait set)`

Validation (`required ⊆ traits ⊆ required ∪ optional`) depends only on the
kind and the *set* of traits — not on the entity carrying them. Stated as a
metamodel fact, any consumer may validate each distinct `(kind, traitset)`
pair once and share the verdict across all entities carrying it. (Fineract:
a few dozen distinct pairs across 240,910 entities.) Trait-*key* presence
checks still run per entity — the keys' values differ per entity.

This licenses **reader-side memoization only** — a validator caches verdicts
keyed on `(kind, sorted trait list)`. It requires no encoding support: trait
sets are deliberately NOT a wire-level concept (see the encoding doc's
"considered and dropped" note).

## MM-5 Model vs. encoding separation (METAMODEL.md §8 rewrite)

§8 currently *is* the JSON file description. Split it:

- **§8a The model** — the logical content: header facts (schemaVersion, lang,
  extractor provenance, root), the entity set, the edge set, and the
  integrity properties (closure, `from !== to`, provenance set, profile
  validity, natural-key uniqueness, deterministic canonical order defined as
  sort by natural key).
- **§8b Encodings** — points at `docs/model-encoding.md`. A file conforms
  to the metamodel iff its decoded content satisfies §8a; several encodings
  may conform simultaneously.

Canonical order belongs to the *model* (it is what makes extractor
cross-validation and snapshot diffs meaningful), even though each encoding
decides how order manifests physically.

## MM-6 An edge to a stub names the member it reaches

Status: **accepted 2026-11-26, core shipped in M24a (PLAN.md §25.1)**.

A stub has no members (METAMODEL §6): `Repo.insert/2` and `Repo.get/2` fold
into the same edge to the same stub, and a read cannot be told from a write on
any storage API. The member's name is a written fact the fold threw away.

- **The attribute.** An edge gains an optional `member: string` — the member's
  name as written at the site, in the spelling the language profile states. A
  string, never an id: no entity is fabricated, §6 stands as written, closure
  is untouched.
- **Where it is legal.** On `invocation`, `access` and `reference`, and only
  when `to` is a stub. Core's `Edge` schema refuses it on the other eight
  kinds; `memberViolations` (and `codegraph validate`, rule `member`) reports
  one on an edge to a corpus entity — a member of a corpus type is an entity,
  and the edge already points at it.
- **Not identity — but part of the edge.** The member takes no part in any
  entity's natural key. It does take part in an edge's: two calls on one line
  to two members of one stub are two edges, and stay two.
- **Coverage is stated.** `validate` prints `members named: N of M edges to
  stubs`, M counting the `invocation`, `access` and `reference` edges whose
  target is a stub.

### The decision, from each encoder's code (written before any extractor change)

Line numbers are those of `feat/m24-boundaries`, before this change.

**1. Who merges edges today.** Four producers fold two edges with equal
(from, to, kind, anchor, provenance), and a member must join each one's key:

| Producer | Where | Key today | With MM-6 |
|---|---|---|---|
| Java | `extractors/java/.../spoon/EdgeExtractor.java:155` `LinkedHashSet<Edge>`; `Edge` is a record (`model/Edge.java:24`), equal on every component | the whole edge | joins the key once `member` is a record component |
| Java, accesses | `EdgeExtractor.java:1155`, `:1232` `AccessKey(from, to, provenance, anchor)` — a read and a write at one site merge into one edge with both flags | from, to, provenance, anchor | **`member` must be added to `AccessKey`**, or `:ets.lookup`/`:ets.insert`-style accesses on one line merge |
| C# | `extractors/csharp/.../EdgeExtractor.cs:21`, `:387` `seen` tuple | kind, from, to, file, start, end, provenance, isRead, isWrite | **`member` must be added to the tuple** — it is a hand-listed key |
| Ruby | `extractors/ruby/src/extraction.rs:228`, `:334` `HashSet<Edge>` over `codegraph_model::Edge` (`#[derive(Hash, Eq)]`, `extractors/model-rs/src/model.rs:182`) | the whole edge | joins automatically: `member` is a field of that struct |
| Python | `extractors/python/src/extraction.rs:332` `push_edge` (hash bucket + `==` on the same struct) | the whole edge | joins automatically |
| TypeScript | `extractors/typescript/src/edges.ts:510` `push` | none — no merge | nothing to do |
| Elixir | `extractors/elixir/lib/codegraph_elixir/extraction.ex:155` `close` | none — no merge | nothing to do |
| core encoder | `packages/core/src/jsonl.ts` `encodeModel` | none — no merge | nothing to do |

Measured on the snapshots: `fixtures/elixir` holds 7 edge lines that repeat
another byte for byte and `fixtures/typescript` 3 — the two producers that do
not merge; Java, C#, Ruby and Python hold none. Naming members does not
remove them: all 7 of Elixir's are edges to CORPUS entities (three
`%__MODULE__{}` on one line of `money.ex`, a module written twice in a child
spec), which never carry a member, and they repeat after M24a as before. The
split MM-6 makes shows on a real corpus: Elixir's own `lib` holds 732 groups
of edge lines equal on everything but `member`; most are now distinct, and two
calls of one member on one line (`:lists.reverse/1` twice) still repeat. The
analyzer and `model.db` merge nothing (one row per
record, `store/schema.ts`). The metrics pass copies every non-entity line
byte for byte (`extractors/metrics/src/model.rs:256`), proven for a member by
`copies_an_edge_naming_a_member_byte_for_byte`.

**2. Canonical order.** Every writer sorts edges by `f`, `o`, kind, anchor
(file, start, end), provenance — core `jsonl.ts:251`, model-rs
`writer.rs:265`, the TypeScript writer `writer.ts:154`, Elixir `writer.ex:163`,
Java `Edge.java:139` and C# `JsonlWriter.cs:141`. Two edges that differ only in
`member` tie on all of it, and a stable sort would leave them in the
producer's order. So **`member` is the last tiebreak, the absent one first,
then UTF-16 code units** — an edge without one compares as before and never
moves. On the record it is written **first among the optional keys**, right
after `p` (`EDGE_KEY_ORDER = member, candidates, arguments, isRead, isWrite,
sourceFile, anchor`), since it qualifies `o`. An edge without one writes no key,
so its bytes are unchanged: every committed fixture re-encodes byte for byte
through core (`packages/core/test/member.test.ts`).

**3. The schema version.** Core's `SCHEMA_VERSION` (`packages/core/src/model.ts`)
is 1.1.0. Nothing compares versions: the header schema takes any non-empty
string (`wire.ts` `HeaderRec`), no reader tests it, and each extractor writes
its own constant — Java `Model.java:26`, C# `JsonlWriter.cs:14`, TypeScript
`writer.ts:12`, Elixir `writer.ex:13` — so bumping core changes no fixture. A
1.0.0 file decodes and keeps the version it states. Each extractor moves to
1.1.0 in the change that makes it name members. The shared Rust writer states
the version of what it writes: 1.1.0 when an edge names a member, else 1.0.0
(`extractors/model-rs/src/writer.rs`), so Ruby and Python move independently.
Core's own published schemas carry 1.1.0 in their `$id`.

### Spelling, per language (for the extractor steps)

The profile states it; until an extractor names members, its profile note
says so. Recommended: Elixir and Erlang `name/arity` (`insert/2`,
`:ets.lookup` → `lookup/2`) — arity is identity there; Java and C# the simple
name (`save`), since an external method's erased parameter types need a
classpath; TypeScript the property name; Ruby the method name as written
(`find_by`, `save!`); Python the attribute name. A field read or written is
`access` with the field's simple name.

As built, the extractors refined it (each profile's note states the whole
rule):

- **Elixir**: `name/arity` everywhere, a stub struct's field by its name.
- **Java**: the simple name. A constructor call or reference, `super(…)` and a
  class literal name none: `Foo.class` comes to the extractor as a read of a
  field named `class`, which is no member of `Foo`.
- **TypeScript**: the property name. A member inside a namespace is its dotted
  path below the stub (`util.format`); a module's member is the name the module
  exports it under (`default` for a default export). A call or construct
  signature, `new T()` and a type reference name none.
- **C#**: the simple name, no type arguments. A constructor, a delegate called
  by its variable's name, an indexer and a user-defined operator name none: the
  site writes no member name. An unbound receiver names the one name written
  right after it (`JsonConvert.SerializeObject(x)` without its package).
- **Ruby**: the method as written, punctuation kept (`save!`, `[]`, `name=`).
  `Foo.new` names `new`, an ordinary method written at the site; `super` names
  the enclosing `def`. A constant read names none.
- **Python**: the attribute path below the stub, dotted (`environ.get`,
  `objects.filter`); a `from` import by the module's own name. A class called,
  an annotation and what a call returns name none.

### Whether a producer merges is a profile datum (added with the Java step)

Naming members has a second effect on the four producers that merge: an edge
that covered two members at one site becomes two. On the Java fixture
`values.isEmpty() ? null : values.get(0)` was one invocation edge to
`java.util/List` and is now two (188 → 189 edges); on PetClinic 42 edges split
(2 800 → 2 847). On Elixir and TypeScript nothing splits: there were already
two edges, and the member only tells them apart.

A consumer that must see what it saw before MM-6 has to know which case it is
in, and nothing in a model file says so. The fact is therefore stated once, in
core: `Profile.edgeMultiplicity`, `"set"` (Java, C#, Ruby, Python: equal edges
are one) or `"repeat"` (Elixir, TypeScript: one edge per occurrence), absent
where no extractor ships. `packages/core/test/edge-multiplicity.test.ts` pins
each value to its committed snapshot.

Its first reader is the insights pack (`collectUnits`,
`packages/insights/src/units.ts`). A walk's prompt renders one line per
invocation fact and never the member, so a split edge would add a line and
move a fingerprint a user paid for. The pack drops `member` from every fact
and, for a `set` producer, keeps one fact where naming members made several.
An extractor upgrade then re-asks nothing on that account. Every other
consumer counts edges as they are: fold weights, view sizes and `dep` rows per
external module grow by the number of splits.

## MM-7 A typed entity carries its type expression

Status: **accepted 2026-11-30, core shipped in M25a (PLAN.md §26.2)**.

Measured on `fixtures/java` before this change: a primitive-typed field
(`Money.cents`) has no `declaredType` at all; `Basket.lines` is the raw `List`,
its argument a separate `reference` edge; an array is its component. So
`List<OrderLine>`, `int[]` and `T?` could not be written from the model, and
the written text of a type the extractor cannot structure was not kept.

- **The attribute.** `TTypedEntity` gains an optional `typeExpr: TypeExpr`
  (METAMODEL §1.7). `declaredType` is unchanged, in meaning and in bytes: the
  erased head, a reference.
- **The value.** A closed tagged union, core-owned, built as `Literal` is:
  `named` (a type or a stub, `args?` its written arguments), `primitive`,
  `array`, `nullable`, `function` (`params`, `returns?`), `union`, `variable`,
  `unevaluated` (the written text). Two canonical-form bounds the schema states
  as plain JSON Schema: a present `args` is non-empty, and a `union` has at
  least two members — one spelling per written type.
- **What is written, never what is inferred.** No `typeExpr` on a `var`, an
  untyped parameter or a `void` return; `nullable` only where the language
  writes it.
- **Closure reaches inside.** The `named` ids count as an edge endpoint does
  (`typeExprReferences`, walked by `unknownReferences`), and on the wire they
  are surrogates, so a dangling one is unwritable (the encoder has no surrogate
  for it) and unreadable (the reader refuses a surrogate past the entity count).
  A type the extractor cannot name is `unevaluated`, never a fabricated id.
- **A value never replaces a dependency.** The `reference` edges a written type
  emits are still emitted.

### As built (M25a)

- `packages/core/src/type-expr.ts`: `TypeExpr` (the type and its Zod schema,
  published as `$defs/TypeExpr` in `schemas/e.record.schema.json`),
  `TYPE_EXPR_FORMS`, `typeExprReferences`, and `mapTypeExpr` — the ONE walk the
  encoder (ids → surrogates) and the decoder (surrogates → ids) both use, so
  they cannot disagree on which positions hold a reference, and which writes
  each node's keys in one order (`k`, then the form's keys as the table lists
  them) whatever order the producer built it in. `WireTypeExpr` is the same
  schema over surrogates (`wire.ts`).
- On the entity record `typeExpr` is written right after `declaredType`; an
  entity without one writes the bytes it wrote before.
- `model.db`: `entity.type_expr`, the JSON tree with its surrogates, like
  `entity.value`.

## MM-8 A member that needs an instance says so

Status: **accepted 2026-11-30, core shipped in M25a (PLAN.md §26.3)**.

Java's `attribute` kind has no word for static: `Order.MAX_LINES` and
`Order.channel` differ only by a constant value. And an `access` edge does not
say whether the field was reached through the receiver: `this.lines` and
`other.lines` were one edge.

- **The trait.** `TWithReceiver`, a marker: the entity is evaluated against an
  instance of the type it is written in or attached to. Licensed, OPTIONAL, on
  the kinds a profile can decide it for — Java: `attribute`, `method`,
  `constructor`. Optional so that a model written by an extractor that predates
  it stays profile-valid. In a profile that licenses it on a kind, absence
  means "no receiver"; in a profile that does not, absence means nothing. The
  Java profile note scopes the first reading to a model whose header states
  contract 1.2.0 or later.
- **The edge.** `access` gains an optional `receiver: "self" | "other"`: `self`
  through the accessor's own receiver, written or implied; `other` through any
  other expression. Absent when the target has no receiver or the extractor
  does not say. Core's `Edge` schema refuses it on the other ten kinds;
  `receiverViolations` (and `codegraph validate`, rule `receiver`, codes
  `receiver-kind` and `receiver-target-stub`) reports one on an edge to a stub.

### The decision, from each encoder's code

**Canonical order: `receiver` joins it, as `member` did, and sorts after it.**
Every writer sorts edges by `f`, `o`, kind, anchor (file, start, end),
provenance, `member` (MM-6). `this.lines = other.lines` is a `self` write and
an `other` read of one field from one operation on one line: with `isRead`/
`isWrite` not in the order, the two edges tie on all of it, and a stable sort
would leave them in the producer's order — two runs, two byte sequences. So
`receiver` is the last tiebreak, the absent one first, then UTF-16 code units
(`other` before `self`); an edge without one compares as before and never
moves. Core's `jsonl.ts` states it as one rule for both optional keys
(`compareOptional`).

**On the record** it is written after `isRead`, `isWrite`, the flags it
qualifies: `EDGE_KEY_ORDER = member, candidates, arguments, isRead, isWrite,
receiver, sourceFile, anchor`.

**Merge keys.** The core encoder, the analyzer and `model.db` merge nothing.
Of the producers that merge (MM-6's table), only Java will write a receiver in
this phase, and it merges twice: its `Edge` record (equal on every component,
so `receiver` joins once it is a component) and `AccessKey(from, to, member,
provenance, anchor)` (`EdgeExtractor.java:1198`), which folds a read and a
write at one site into one edge with both flags — **`receiver` must be added
to `AccessKey`** (M25b), or a `self` write and an `other` read at one site
fold into one edge naming one receiver. The other extractors emit no receiver
and need nothing.

**Version.** Both MM-7 and MM-8 are one additive step: `SCHEMA_VERSION`
1.1.0 → 1.2.0. A 1.1.0 or 1.0.0 file decodes unchanged and keeps the version it
states; every committed fixture re-encodes byte for byte
(`packages/core/test/type-expr.test.ts`). No extractor writes 1.2.0 yet. The
trait dictionary and the record schemas grow by one name and three optional
keys; `model.db` goes to version 6 (`entity.type_expr`, `edge.receiver`, the
`receiver` column of the `dep` view), so an older cache is regenerated.

## MM-9 A call site and a throw site carry what they write

Status: **accepted 2026-12-02, core and the TypeScript extractor shipped in
M26** (contract 1.3.0).

A trial on a real TypeScript back office (Hono on Cloudflare Workers, 695
files) found the model keeping where a call goes and dropping what the site
writes: `app.get('/admin/programs/:slug', async (c) => …)` was an edge to the
callable TYPE `hono/HandlerInterface` with no member, no route and no handler;
`throw new PreconditionViolation('SESSION_NOT_FOUND', …)` kept the class and
lost the code and the `if` it sits under. Entry points were found by anchor
containment (an arrow whose lines fall inside a registration call) — a guess.

### 1. A callable property of a stub is a member (MM-6, unchanged rule)

`get` in `app.get(…)` is a PROPERTY of `Hono` whose type has call signatures.
The extractor followed the resolved signature to that type. MM-6 says an edge
to a stub names "the member it reaches, as written at the site": the site
reaches the property `get` of the app, exactly as `xs.push(…)` reaches the
method `push` of `Array`. So a call whose callee is a property access naming
an external PROPERTY folds like any external member — to the type DECLARING
it, naming it: `invocation → hono/Hono`, `member: "get"`; `c.html(…)` →
`hono/Context` `html`, `c.get('user')` → `Context` `get` (it was `Get`). The
property's callable type is a fact about the stub's member, not about the site,
and is no longer the target; on trainings 11 such type stubs disappear
(178 → 167 stubs). A corpus property is unchanged (its own entity, or the arrow
it is bound to), and a variable of callable type stays as MM-6 left it.

### 2. `arguments` on `invocation` and `throws`

The key already existed, required, on `annotationUse`. It becomes OPTIONAL on
`invocation` and `throws` (refused elsewhere by the `Edge` schema). Absent =
the producer does not say; present = the whole written list.

- **Names.** `NamedArgument.name` is required. A positional argument is named
  by its 0-based position as decimal text. Not the parameter's name: that is a
  fact about the callee, unknown for a stub without an install, varying with
  the overload chosen, and repeated by a rest parameter (`...handlers`). A
  decorator keeps its parameter-named arguments (unchanged).
- **Two new Literal forms** (MM-3, core-owned). `invocable` (`{k, id}`) — a
  corpus invocable written or named where a value goes. Without it a handler
  registered by value is not a fact. It is a REFERENCE like `type`: closure
  reaches it, the wire writes a surrogate, `siteViolations` checks it
  names an entity carrying `TInvocable`. Only corpus invocables: an external
  function passed by name stays `unevaluated` (its `reference` edge already
  names it, MM-6). `object` (`{k, entries: NamedArgument[]}`) — a written
  object literal. Needed because the 57 API operations of the trial register
  their handler as the `handle` PROPERTY of an object handed to a corpus
  helper (`defineOperation({ name, method, path, input, handle })`): without
  it the object is one `unevaluated` text and the handler is again found by
  containment.
- **When a call carries them** (the TypeScript rule; another producer states
  its own). To a STUB, when at least one argument says more than its text — a
  literal, an invocable, an object or array holding one: the site is the only
  place the model can say what was asked of the outside world (a route, a SQL
  text, a header name). To a CORPUS entity, when one holds an invocable (a
  registration by value, which no other fact states) or the site is a `new`
  with one informative argument (a construction makes a value from what is
  written: `new PreconditionViolation('CODE', …)` in a factory); an ordinary
  call's values flow into code the model holds whole. `unevaluated` text is
  whitespace-collapsed and at most 200 code units (`…` when cut).
- **A throw** carries the arguments of the error it CONSTRUCTS:
  `throw new E(…)` its list, `[]` for `new E()`; `throw err` and
  `throw make(…)` construct nothing at the site and carry no key — the
  invocation edge to `make` carries that call's own facts.

Measured on trainings (sources /home/jeremie/trainings/src, tests included —
the extractor has no exclude): every argument on every invocation would add
2.13 MB (+19.6%), 1.63 MB of it in test files (`it('…', () => …)`,
`expect(…).toBe(…)`); the rule above adds 1.48 MB. What it leaves out is the
ordinary corpus calls whose arguments are only literals: 0.65 MB, 0.56 MB of
it in test files.

### 3. `under`: the constructs a site is written inside

A new optional key on `invocation` and `throws`: `ControlConstruct[]`,
outermost first, within the site's own invocable (the walk stops at an
invocable, a class body, a field initializer, a module). Never empty — a
site under nothing carries no key, the rule `args` follows in a `TypeExpr`.
The vocabulary is closed (`CONTROL_CONSTRUCT_KINDS`): `if` and `conditional`
with `branch: then|else`; `and`, `or`, `nullish` for the right operand of a
short circuit; `switch` with the clause's `case` text (absent for `default`);
`for`, `forOf`, `forIn`, `while`, `doWhile` for a loop's body; `try`, `catch`,
`finally`. Each has the anchor of its test (or header, or the clause's first
line) and that test's text, bounded like an argument's.

**It is syntax, not data flow.** It answers "where is this written", which is
evidence; it never answers "what holds when this runs". An early-exit guard
(`if (x === null) throw A;` followed by code) puts the later code under
nothing, and a site in an `if`'s own condition is not under that `if`. A
consumer that wants "the throw happens when …" reads the throw's chain; one
that wants the preconditions of later code needs a flow analysis the model
does not hold. Optional chaining (`a?.b()`) is not a construct here.

### 4. The encoding

- Wire: `arguments` as before (annotationUse omits an empty list; invocation
  and throws write it as stated, `[]` included); `under` with each anchor
  interned (`[fileRef, start, end]`) and its keys in one order (`k`,
  `branch`, `anchor`, `source`, `case`). Record key order: `member,
  candidates, arguments, under, isRead, isWrite, receiver, sourceFile,
  anchor`.
- Canonical order: after `receiver`, by `arguments` then `under`, absent
  first, then the JSON text of the wire form — `get('/a', f); get('/b', g)`
  on one line are two edges in one order, as MM-6 made two members two edges.
- Version: 1.2.0 → **1.3.0**, additive. A reader accepts any version: a
  1.2.0, 1.1.0 or 1.0.0 file decodes unchanged. An OLDER reader handed a 1.3.0
  file keeps `under` as an extension key (the record is loose) and drops a
  call site's `arguments` on decode; it REFUSES a line whose arguments hold an
  `invocable` or `object` value — a tag outside its closed vocabulary, the
  rule an unknown dictionary index follows. `schemas/` publishes
  `$defs/ControlConstruct` and the two forms.
- `model.db`: `edge.under` (JSON) beside `edge.arguments`, which now also holds
  a site's list; `dbVersion` 7, so an older cache is regenerated (a store
  holding revisions is refused, as at 6). The `dep` view is unchanged; join
  `edge` on `dep.ref = edge.id`.
- Legality: the `Edge` parser refuses `under` on the nine other kinds (as it
  refuses `member` and `receiver`); `arguments` it STRIPS there rather than
  refuses — declaring it `never` on every kind made a consumer's
  `{ …, arguments: [] } as Edge` cast incomparable (`packages/dataop/test/toy.ts`).
  `siteViolations` reports either key read off the wire on the wrong kind, and
  an `invocable` value naming no `TInvocable`: conformance rule `site`, codes
  `arguments-kind`, `under-kind`, `argument-not-invocable`.

### 5. As built (M26), on trainings

10 885 262 → 12 741 032 bytes (+17.1%: `arguments` 1.48 MB, `under` 0.36 MB),
61 711 edges before and after (nothing merged, nothing added). Edge phase
3.5–4.2 s → 4.0–5.3 s on a shared host, wall 13.5–16.2 s → 14.0–16.6 s.
All 175 Hono registrations outside tests name their member (`get` 67,
`post` 77, `use` 23, `delete` 5, `on` 2, `all` 1); 148 handler references
are read off the edges (140 distinct invocables), against the 144 found by
containment: 7 of those are callbacks handed to a corpus helper that BUILDS
the handler (`emailSendRoute('convention', async (…) => …)`, whose argument
the registration keeps as text and the helper's own edge keeps as an
`invocable`), and 11 references containment could not see are middlewares
passed by name (`app.use('*', referrerPolicy)`). The 57 `defineOperation`
edges each carry `name`, `method`, `path` and the `handle` invocable — the
same 57 handlers. Of 372 throw edges outside tests, 305 carry arguments,
288 a string first, 143 distinct; 366 carry `under`, 362 with an `if`
innermost.

## MM-10 A directory is a module with a disambiguator

Status: **accepted 2026-12-02, core and the TypeScript extractor shipped in
M27a** (PLAN.md §28.1, contract 1.4.0).

Where the module is the file (TypeScript, Python, Ruby, Elixir), nothing in a
model said that two files share a directory: on a 1,934-file back office,
2,057 modules and no `parent`. The path is in each key, where a person can
read it and no query can use it.

- **The entity.** A kind `directory`: `TNamed`, `TModule`, `TWithChildren`
  required, `TChildOf` optional. No `TSourceAnchor` (a directory has no line),
  no `TMetrics`, no `space`. One per directory between the model root and a
  non-stub corpus file, whether or not it holds a file directly; none for the
  root. Read off the file system, never off a name.
- **The key.** `(lang, <path>, "", "dir")`, rendered `ts:src%2Fdomain#dir`. The
  disambiguator keeps it apart from a stub module keyed by the same text (an
  unresolved `import "assets"` is the module `assets`). Its `name` is the path
  from the root (`src/domain`), as a file module's is.
- **Containment.** Its `parent` is the directory above, absent directly under
  the root. The file kind gains an optional `TChildOf`: a corpus file's
  `parent` is its directory. Stub modules, ambient `declare module` blocks and
  files at the root stay flat. No key of a file moves.
- **The file table.** The directory's path, ending with `/` (`src/domain/`), is
  one `f` row and its single `definedIn` entry. `definedIn` stays non-empty for
  everything the corpus holds; an empty one still means "external". The `/`
  tells a directory from a file with no extension (`Makefile`), and no anchor
  names such a row.

```
{"t":"f","i":3,"path":"src/domain/"}
{"t":"e","i":7,"k":0,"tr":[0,1,2,3],"m":7,"s":"src%2Fdomain","d":"dir","name":"src/domain","isStub":false,"parent":4,"definedIn":[3]}
```

### The encoding

- The rule restated: a record whose `m` is its own `i` is a module, **whatever
  its `d`**; any other record's `m` names the **undisambiguated** module of its
  path. A directory therefore holds no keyed entity; its children are modules,
  linked by `parent`.
- The encoder decides "is a module" as: empty symbol, and either no
  disambiguator or `TModule` among the traits (`packages/core/src/jsonl.ts`,
  step 3). A nameless function written at the top of a file, `(P, "", "12:3")`,
  has the shape and no `TModule`: its `m` stays its file's. The decoder needed
  no change: it always read `m === i` as "a module", keeping `d`.
- Version: 1.3.0 → **1.4.0**, additive. A reader accepts any version, so a 1.3.0
  to 1.0.0 file decodes unchanged. An OLDER reader decodes a 1.4.0 file
  correctly (its decoder had the rule above); an older ENCODER cannot write a
  directory back (it files it under the stub of its path, or refuses it when
  there is none). A reader that opens every file-table row as a file must skip
  the rows ending with `/`.
- `model.db` gains no table and no column, and `dbVersion` stays 7: the store
  copies `m`, `s`, `d` and the file table as the wire writes them.

## MM-11 A type expression may be a literal type

Status: **accepted 2026-12-03, core and the TypeScript extractor shipped in
M28** (PLAN.md §29, contract 1.5.0).

MM-7's eight forms could not say `type AcquisitionLevel = 'acquis' |
'en_cours' | 'non_acquis'`: a literal type is neither a `primitive` nor a
`named` type, so the union's members would have been `unevaluated` text — the
enumeration a TypeScript domain model writes most, kept only as a string.

- **The form.** `{k: "literal", value: Literal}`, the ninth of METAMODEL §1.7.
  The value is one of the value door's scalar forms (§1.6), so a literal type
  and a literal value are spelled alike: `string`, `number` (canonical decimal
  text: `0x10` is `"16"`), `boolean`. `null` and `undefined` stay `primitive`
  (the language's word for a type, and what `nullable` folds); a bigint
  literal, an enum member used as a type and a template literal type are
  `unevaluated` — a later form may structure them.
- **No id inside.** A literal holds no reference: closure and the surrogate
  walk (`typeExprReferences`, `mapTypeExpr`) pass over it; the encoder writes
  `{"k":"literal","value":{"k":"string","v":"acquis"}}`, keys in canonical
  order whatever order the producer built them in.
- **`void`, restated.** MM-7's "no `typeExpr` on a `void` return" holds where
  the language writes every return (Java). Where a return may go unwritten
  (TypeScript), absence means "not written", so a WRITTEN `void` on a
  declaration is `{k: "primitive", name: "void"}`. Inside a function TYPE,
  `=> void` is core's own "returns no value": `returns` absent.
- **Version.** 1.4.0 → **1.5.0**, additive: a 1.4.0 to 1.0.0 file decodes
  unchanged. An OLDER reader refuses a `literal` node (its schema does not
  know the tag); a file that holds none decodes there unchanged. `model.db`
  gains no column (`entity.type_expr` is the JSON tree) and `dbVersion` stays.

### As built (M28a)

- `packages/core/src/literal.ts` exports `SCALAR_LITERAL_FORMS` and
  `canonicalScalar`; `type-expr.ts` adds the form to `TYPE_EXPR_FORMS`, the
  schema (`$defs/TypeExpr` in `schemas/e.record.schema.json`) and
  `mapTypeExpr`. The value's schema is the same three objects Literal uses, so
  a number's canonical-decimal rule is stated once.
- `@codegraph/dataop` prints a literal inside `opaque "…"` as the type writes
  it (`'acquis' | 'en_cours'`, `-2`, `true`): `.dataop` has no literal type.

## Task list (metamodel track)

- [x] METAMODEL.md: restate identity as the natural key (MM-1, §1.1), extend the
      outgoing-only rule to name `parent`/`children` (MM-2, §4), add MM-3/MM-4
      as §5.1/§5.2, split §8 into 8a/8b (MM-5). CLAUDE.md invariants 4 and 7
      restated to match.
- [x] `core`: natural-key type + `renderId` (`packages/core/src/identity.ts`),
      canonical order, uniqueness helper, memoized profile verdicts.
- [x] `core`: uniqueness restated over the structured key
      (`duplicateNaturalKeys`), with rendering injectivity as the bridge that
      makes v1's rendered-id uniqueness a *consequence* of it.
- [x] Property suite: natural-key uniqueness, injectivity, and canonical order
      as a total order, generatively (`packages/core/test/properties.test.ts`).
- [x] PLAN.md §9.1/§24/§25 (milestones/decisions): decisions recorded.

Done in M6 (PLAN.md §9.2), as planned: the `children` key is gone from `Entity`,
the `TRAITS` table and the wire — the trait declaration stays — and closure,
determinism and self-reference are reformulated over surrogates.
