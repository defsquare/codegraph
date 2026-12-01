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
