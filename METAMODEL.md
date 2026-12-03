# Codegraph Metamodel Reference

Conceptual reference for the trait-based, multi-language code metamodel
(FamixNG lineage). Every concept is described with its **attributes** and its
**relations** to other concepts. The executable form of this document is
`@codegraph/core` (Zod schemas) and the generated `schemas/` contract;
if they ever disagree, the code is authoritative and this file has a bug.

Concept map:

```mermaid
graph TB
  subgraph Model["Model (one extraction run)"]
    E[Entity]
    ED[Edge]
  end
  P[Language Profile] -- "licenses kinds & trait\ncompositions, edge kinds" --> E
  P -- licenses --> ED
  T[Trait] -- "composes into\n(traits set)" --> E
  ED -- "from / to" --> E
  A[SourceAnchor] -- "evidence on" --> E
  A -- "evidence on" --> ED
  PR[Provenance] -- "qualifies" --> ED
  CF[CodeFile] -- "definedIn / anchors" --> E
  S[Stub] -- "degraded Entity\n(isStub = true)" --> E
```

---

## 1. Primitives

### 1.1 Identity — the natural key

**Identity is the structured key `(lang, module, symbol, disambiguator?)`**
(MM-1). It is compared **component-wise**, never by parsing a rendered string.
Uniqueness is per model union: no two entities share
`(lang, module, symbol, disambiguator)`.

| Component | Role |
|---|---|
| `lang` | language id, frozen per profile (`java`, `ts`, `clj`, …) |
| `module` | the owning module's path. A **module names itself here**, with an empty `symbol` |
| `symbol` | the path below the module — dots for nesting; empty only for a module, or for a nameless entity at module top level, which then carries a disambiguator (a TypeScript top-level arrow: `ts:src%2Fa.ts#3:15`) |
| `disambiguator` | optional: `file:line:column` for anonymous entities (lambdas, impl blocks), `param:`/`local:` markers for sub-members, `dir` for a directory module (MM-10: a module may carry one, so a directory and a stub module of the same path are two keys); absent when the symbol is already unique. For Java invocables the erased-FQN parameter list is part of `symbol`, not of this component (§10). The COLUMN is load-bearing: one line can start several nameless entities, and without it they collapse into one id — and a nested one then becomes its own parent |

A **rendered id** — `java:com.acme.order/OrderService.bill(com.acme.order.Order)`,
produced by core's `renderId` as `<lang>:<module>[/<symbol>][#<disambiguator>]` —
is a **display projection**: written into v1 files and shown to users, and
**never parsed**. v1 carries nothing else, so the analyzer compares those
strings as opaque tokens; from M6 the key travels structurally and comparison is
component-wise. Because the id is a projection it must not lose information, so
`/` and `#` are **reserved**: a `module` may contain neither, a `symbol` may not
contain `#`, and a present `disambiguator` is non-empty. Under those rules rendering is injective — two distinct keys can
never produce one id — which is the property that keeps an entity from silently
vanishing into another (the overload collision of §10, one level up).

*Why a module names itself rather than its parent:* the alternative renders the
package `java:com.acme.order` as `java:com.acme/order` and, worse, needs a
fabricated `java` module to place the stub package `java:java.util`, whose
parent no corpus declares — exactly the fabrication §6 exists to prevent.

Multi-declaration tolerant: one key may be declared in several places
(TypeScript declaration merging, C# partial classes).

**Canonical order** is sort by natural key, component by component, a missing
disambiguator before any present one. It belongs to the model, not to an
encoding: it is what makes snapshot diffs reviewable and extractor
cross-validation meaningful. It is deliberately *not* the same as sorting the
rendered ids as strings, where `/` and `.` are ordinary characters.

**Relations:** every reference between concepts (edge endpoints, `parent`,
`children`, `attachedTo`, `declaredType`, `candidates`, and the ids inside a
Literal or a TypeExpr, §1.6–§1.7) identifies an entity by its natural key. The v1 file format spells each of those as the rendered id
string (`EntityId` in core); an encoding is free to spell them otherwise — M6
uses file-scoped integer surrogates — as long as they resolve to the same key.
A surrogate is **not** identity and never crosses a file boundary.

### 1.2 SourceAnchor

The *evidence* concept: where in the source a fact was observed.

| Attribute | Type | Meaning |
|---|---|---|
| `file` | string | path of the CodeFile, relative to the analyzed root |
| `span` | `[int, int]` | `[startLine, endLine]`, 1-based, inclusive |

**Relations:** attached to Entities (via the `TSourceAnchor` trait) **and** to
Edges (directly). Anchors on edges are what make every dependency claim
auditable.

### 1.3 Provenance

Enum qualifying *how we know* an edge exists. Never mix facts and inferences.

| Value | Meaning | Examples |
|---|---|---|
| `declared` | written literally in the source | explicit `extends`, direct call |
| `derived` | computed by analysis | Go implicit interface satisfaction, TS structural conformance, Python protocols, Rust blanket impls, a Ruby receiver typed by its one assignment (`x = Foo.new; x.bar`) |
| `dynamic-candidate` | dispatch not statically resolvable; targets are guesses | multimethods, PHP `__call`, duck typing, `dyn Trait`, a Ruby call on an untyped receiver bound to what a trace saw it reach (`candidates`: every target observed) |
| `generated` | produced by macro/annotation expansion | Rust `#[derive]`, Lombok, Clojure macros, a Python class whose base is a `namedtuple(…)` call (it inherits `tuple`; no `class` writes it), Ruby `Struct.new` / `Data.define` (the class they produce inherits `Struct` / `Data`; no `class` writes it), a Ruby mixin the VM holds and no line writes (from a trace) |

**Relations:** mandatory attribute of every Edge. Analyses wanting facts only
filter on `declared`.

### 1.4 Space

TypeScript-family concept: which declaration space(s) an entity occupies.

| Value | Meaning |
|---|---|
| `type` | exists only at type-check time (TS `interface`, `type`) — dependencies on it are erased at runtime |
| `value` | exists at runtime |

An entity may occupy both (a TS `class`). Optional attribute; only meaningful
in profiles that declare it (TypeScript).

### 1.5 CodeFile

A source file. Not reified as a first-class entity in most profiles — it
appears as `anchor.file` values and in `TModule.definedIn`. It becomes an
explicit node only where a language has file-level dependencies (PHP
`FileInclude` edges).

A **directory** is not a CodeFile. Where the module is the file, the directory
a file is written in is a `directory` module (MM-10, contract 1.4.0): its path,
ending with `/` (`src/domain/`), is its one `definedIn` entry, and no anchor
names it.

### 1.6 Literal

A **written value**: what an annotation argument, a constant initializer, or a
default carries in the source — and, since contract 1.3.0 (MM-9), what a call
or throw site writes as an argument. A tagged union whose tags are a closed
core-owned vocabulary (MM-3):

| Form | Shape | Notes |
|---|---|---|
| `string` | `{k: "string", v: string}` | chars ride as one-character strings; the declared type keeps `'a'` and `"a"` apart |
| `number` | `{k: "number", v: string}` | the evaluated constant's **canonical decimal text** — lossless where JSON numbers are not (a Java `long`, a big decimal) |
| `boolean` | `{k: "boolean", v: boolean}` | |
| `null` | `{k: "null"}` | |
| `enum` | `{k: "enum", type: EntityId, name: string}` | a reference to the *type* plus the constant's simple name — a member is never fabricated to close a value (§6, verbatim) |
| `type` | `{k: "type", type: EntityId}` | `Foo.class` and kin. The written type use still emits its own `reference` edge — a value never replaces a dependency |
| `array` | `{k: "array", items: Literal[]}` | written order kept — a source fact, like parameter order |
| `annotation` | `{k: "annotation", type: EntityId, arguments: NamedArgument[]}` | a nested annotation value |
| `unevaluated` | `{k: "unevaluated", source: string}` | a written constant expression the extractor did not fold. The source text is still a fact — kept, and honest about what it is, mirroring stub degradation |
| `invocable` | `{k: "invocable", id: EntityId}` | (1.3.0) a **corpus** invocable written where a value goes — an inline lambda, arrow or function expression, or a function or method named there. A reference, like `type`: the entity exists and the value points at it, so a handler registered by value is a fact, not a guess from anchors. It names an entity carrying `TInvocable`, never a type, a variable or a stub (`siteViolations`) |
| `object` | `{k: "object", entries: NamedArgument[]}` | (1.3.0) a written object literal, its entries in written order, each named as written (a spread `...`, a computed name its bracketed text) |

`NamedArgument` is `{name: string, value: Literal}`; a language-implicit name
is normalized explicit (Java's `@Foo("x")` is `value = "x"`). A call site's
positional argument is named by its 0-based position as decimal text (`"0"`,
`"1"`): the position is what the site writes, the parameter's name a fact
about the callee — which a stub does not have, and an overload or a rest
parameter would make ambiguous.

Two rules:

- **A Literal is what is written, never runtime state.** Emitted only when the
  language fixes the value at the declaration — a literal, or an expression
  that folds from constants (Java: JLS compile-time constant expressions).
  Anything else is `unevaluated` or absent; nothing downstream may "run" one.
- **Ids inside values count for closure** (§8a): `enum.type`, `type.type` and
  nested annotation types resolve to a declared entity or a stub exactly like
  an edge endpoint — in the M6 encoding they are file-scoped surrogates, so a
  dangling one is unwritable.

**Relations:** carried by Entities via `TWithValue` (§3.6), by
`annotationUse` edges, and by `invocation` and `throws` edges (§4, MM-9).

### 1.7 TypeExpr

The **type a declaration writes**, as a tree: `List<OrderLine>`, `int[]`,
`String?`. `declaredType` (§3.4) keeps only the erased head, as a reference —
the raw `List`, nothing for a primitive or an array — so the written type was
not in the model before contract 1.2.0 (MM-7). A tagged union whose tags are a
closed core-owned vocabulary (MM-3), built as Literal is:

| Form | Shape | Notes |
|---|---|---|
| `named` | `{k: "named", type: EntityId, args?: TypeExpr[]}` | a declared type or a stub, with its written type arguments in order. `args` absent when none is written, never empty |
| `primitive` | `{k: "primitive", name: string}` | the language's own word: `int`, `long`, `boolean`, `char` |
| `array` | `{k: "array", of: TypeExpr}` | |
| `nullable` | `{k: "nullable", of: TypeExpr}` | where the language writes it (`T?`, `T \| null`); never inferred from an annotation |
| `function` | `{k: "function", params: TypeExpr[], returns?: TypeExpr}` | `returns` absent = the function returns no value |
| `union` | `{k: "union", of: TypeExpr[]}` | written alternatives, in written order; at least two |
| `variable` | `{k: "variable", name: string}` | a type parameter |
| `literal` | `{k: "literal", value: Literal}` | a literal type (`'acquis'`, `42`, `true`; contract 1.5.0, MM-11). The value is one of Literal's scalar forms (§1.6): `string`, `number` (canonical decimal text), `boolean`. `null` and `undefined` are `primitive` |
| `unevaluated` | `{k: "unevaluated", source: string}` | a written type the extractor did not structure (a wildcard, an intersection). The source text is still a fact, as for a Literal |

Three rules:

- **A type expression is what is written, never what is inferred.** No
  `typeExpr` on a `var`, on an untyped parameter. A `void` return carries none
  where the language writes every return (Java: absence says it); where a
  return may go unwritten (TypeScript), a written `void` is the `primitive`
  `void`, since absence there means "not written" (MM-11).
- **Ids inside count for closure** (§8a), exactly as a Literal's: a `named`
  type resolves to a declared entity or a stub, and in the M6 encoding it is a
  file-scoped surrogate, so a dangling one is unwritable. A type the extractor
  cannot name is `unevaluated`, never a fabricated id.
- **A value never replaces a dependency.** The `reference` edges a written type
  emits — its head, each of its arguments — are still emitted.

**Relations:** carried by Entities via `TTypedEntity.typeExpr` (§3.4).

---

## 2. Entity

The single node concept. There is **no entity class hierarchy**: an entity is a
kind plus a *sum of traits*, and each trait contributes attributes.

| Attribute | Type | Always present | Meaning |
|---|---|---|---|
| `id` | EntityId | yes | the natural key of §1.1, rendered — compared, never parsed |
| `kind` | string | yes | language-profile-defined classification (`class`, `method`, `function`, `namespace`, …) |
| `traits` | TraitName[] | yes | the capabilities this entity composes |
| `space` | Space[] | no | TS-family only, see §1.4 |
| *(trait keys)* | — | per trait | every trait in `traits` contributes its keys (§3) |

**Validity** (per the owning Language Profile, §5):
`required(kind) ⊆ traits ⊆ required(kind) ∪ optional(kind)`, and every declared
trait's keys are present and well-typed.

**Relations:**
- composed of **Traits** (§3);
- source or target of **Edges** (§4);
- classified and licensed by a **Language Profile** (§5);
- may be a **Stub** (§6).

---

## 3. Traits

A trait is a named micro-capability: a partial schema contributing zero or more
attributes to the entity that declares it. Composition is commutative and
associative; the trait vocabulary is closed and canonical (never renamed).

Traits marked *(marker)* contribute **no attributes**: they declare a
capability whose data lives in `edges[]` (edges are stored once, outgoing
direction only — see §4).

![The twenty traits around the entity that composes them, by family; a dashed box is a marker trait](website/assets/diagrams/traits-metamodel.svg)

The whole vocabulary on one sheet: an entity composes at most one of each
trait, a dashed box is a marker, and the three red dots are the composition of
§3.7. Generated by `website/scripts/traits-diagram.mjs` and pinned to
`schemas/` by its test; on the documentation site the same file is a map, each
box a link to its section.

### 3.1 Base

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TNamed` | `name: string` | Not universal: lambdas, closures, Rust impl blocks, Java constructors have no own name |
| `TSourceAnchor` | `anchor: SourceAnchor` | Evidence for the entity's declaration |
| `TComment` | `comments: string[]` | Attached documentation/comments |

### 3.2 Containment and attachment — two distinct relations

A strong design decision: *where an entity is written* (lexical containment)
and *what it semantically belongs to* (attachment) are different relations and
both are kept.

| Trait | Attributes contributed | Relation expressed |
|---|---|---|
| `TWithChildren` | `children: EntityId[]` **(v1 only, see below)** | lexical containment, downward |
| `TChildOf` | `parent: EntityId` | lexical containment, upward — the STORED direction |
| `TAttachedTo` | `attachedTo: EntityId` | semantic attachment. Required by: Go receiver methods, Rust `impl` blocks, C# extension methods, Clojure `extend-type`/`defmethod` |

Example where they diverge: a Go method with receiver `(o *Order)` is a
*child* of its file/package (where it is written) but *attached* to `Order`.

**`children` is an inverse index, not a fact** (MM-2). It is the exact inverse
of `parent`, and §4's rule — inverse views are derived in memory, never
serialized — has always applied to it; v1 carrying the key was an inherited
inconsistency (11.6MB of it on fineract). `TWithChildren` stays a declared
trait: it says an entity is a container, which is what §5's containment ≠
attachment distinction needs. Only the serialized key goes, in M6.

### 3.3 Modularity

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TModule` | `definedIn: string[]` (CodeFile paths; a directory's path ending with `/` for a `directory` module, MM-10), `isStub: boolean` | module↔file cardinality varies by language: 1-1 (JS/TS/Python: module *is* the file), 1-N (Java package, C#/Go/PHP namespace), N-N (Rust inline `mod`). Rust modules are hierarchical (crate = root); so are TypeScript's files, children of `directory` modules (MM-10). `isStub` mirrors `TType`'s: the import graph is module-level (§9), so an import of an external module needs an endpoint that exists — a stub module has `definedIn: []`, which is exactly what makes it external |

### 3.4 Types

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TType` | `isStub: boolean` | any type-like entity: class, interface, struct, enum, protocol, PHP/Rust trait |
| `TWithInheritances` | *(marker)* — see `Inheritance` edges | multiple inheritance = N edges (Python). Absent from Go/Rust profiles — that absence is profile information, not a gap |
| `TWithImplements` | *(marker)* — see `InterfaceImplementation` edges | |
| `TTypedEntity` | `declaredType?: EntityId`, `typeExpr?: TypeExpr` (§1.7) | both optional even when the trait is present: absent value in JS/Python/Clojure, C# `var`, inferred Go/TS/Rust. `declaredType` is the erased head, a reference; `typeExpr` (since contract 1.2.0, MM-7) the type as written, a tree. Neither replaces the other, and neither replaces the `reference` edges the written type emits |

### 3.5 Behavior

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TInvocable` | `signature: string` | signature is part of identity (Java/C# overloads, Go receivers) |
| `TWithParameters` | `parameters: EntityId[]` | ordered |
| `TWithLocalVariables` | `localVariables: EntityId[]` | |
| `TWithInvocations` | *(marker)* — see `Invocation` edges | outgoing only; incoming is derived by the analyzer, never stored |

An invocable that needs an instance — a Java instance method, a constructor —
carries the marker `TWithReceiver` (§3.6), as an instance field does.

### 3.6 Structure

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TStructural` | *(marker)* — value holder | attributes, variables, parameters, Clojure vars. Legal target of `Access` edges |
| `TWithAccesses` | *(marker)* — see `Access` edges | outgoing only |
| `TWithValue` | `value: Literal` (§1.6) | the entity's declaration-site constant value: a Java `static final` constant initializer, an annotation element's `default`, a TS enum member's value, a Clojure def'd constant. Optional wherever licensed — an attribute whose initializer is not a compile-time constant simply carries no value, and absence means "not constant", never "empty" |
| `TWithReceiver` | *(marker)* | the entity is evaluated against an instance of the type it is written in or attached to: a Java instance field, instance method, constructor. Since contract 1.2.0 (MM-8) |

**The receiver marker (MM-8).** Java's `attribute` kind has no word for
static: `Order.MAX_LINES` and `Order.channel` differ only by a constant value,
and an instance method and a static one only by what they may touch.
`TWithReceiver` says it, on the kinds a profile can decide it for, and is
licensed optional there. **In a profile that licenses it on a kind, absence
means "no receiver"** — a static member, an enum constant; in a profile that
does not, absence means nothing. A lambda never carries it: it is evaluated
against what it captures, not against an instance of its own. The `receiver`
of an `access` edge (§4) is its counterpart on the edge.

### 3.7 The composition that motivates the whole design

A Clojure var holding a function is simultaneously named, a value holder, and
invocable: `traits: [TNamed, TStructural, TInvocable]`. No tree-shaped
hierarchy can place it; trait composition expresses it directly.

### 3.8 Measures

| Trait | Attributes contributed | Notes |
|---|---|---|
| `TMetrics` | `metrics: Record<string, number>` | open map of **measured** finite numbers. Only a source reader writes it — the extractor, or a measuring pass over the extractor's model (`codegraph-metrics`, below): every value here required reading source no consumer sees. Optional on every kind that licenses it — a profile without measures is complete, not deficient |

Two rules give the map meaning:

- **Absence means "not measured", never zero.** A consumer may not default a
  missing key: "nothing measured this" and "measured as zero" are different
  statements, and only the second is a fact about the code (the city's metric
  sources already honor this — an unmeasured building is floored and counted,
  not zeroed).
- **Keys are canonical by documentation, not by schema.** Deliberately *not* a
  closed MM-3 vocabulary: a new measure must not wait on a core release.
  Validation checks the values (finite numbers); the canonical names below are
  what makes one key comparable across extractors — an extractor inventing a
  key documents it in its profile `notes`.

| Key | Unit | Definition |
|---|---|---|
| `sloc` | source lines | lines in the entity's own span that are neither blank nor comment-only |
| `cyclomatic` | branches + 1 | per invocable: 1 + count of decision points — `if`, loops, non-default `case` labels, `catch`, `?:`, short-circuit `&&`/`\|\|`, pattern guards. A lambda's branches belong to the lambda: it is its own invocable |

The **big-code-analysis pass** (`codegraph-metrics`, PLAN.md §18) adds the
keys below to every entity it can join to one of big-code-analysis's function
or class spaces, and never touches the two above. The definitions are
big-code-analysis 2.2's
([metrics](https://dekobon.github.io/big-code-analysis/metrics.html)); the
attribution is this model's. They come in two families, because a join does
not always pair one entity with one space:

- **Charged** — the entity's own code, plus every nested function the model
  does NOT name, and none that it does: `cyclomatic`'s lambda rule, so a
  `sum:` over a building counts each piece of code once. Present whenever the
  entity joined, including over several spaces (an Elixir function's clauses,
  a C# property's accessors).
- **Span** — over the entity's whole text, nested functions included (the
  `sloc` rule), so not additive: `sum:mi` means nothing. Present only when the
  entity IS one space.

| Key | Family | Unit | Definition |
|---|---|---|---|
| `cognitive` | charged | increments | cognitive complexity (Campbell, 2018): +1 per `if`, loop, `catch`, `case`, jump; plus the nesting level it sits at; +1 per run of `&&`/`\|\|` |
| `nexits` | charged | exits | `return`s and `throw`s |
| `abc.assignments` | charged | count | ABC (Fitzpatrick, 1997) A: stores into a variable — assignments, compound assignments, `++`/`--`, initialized declarations |
| `abc.branches` | charged | count | ABC B: calls, as big-code-analysis counts them per language |
| `abc.conditions` | charged | count | ABC C: comparisons, `?:`, `else`, `case`, `try`, `catch`, and each non-comparison operand of a `&&`/`\|\|` chain |
| `abc.magnitude` | charged | — | √(A² + B² + C²) of the three above |
| `lloc` | span | statements | logical lines |
| `cloc` | span | lines | lines holding a comment |
| `halstead.volume` | span | bits | N · log₂ n over the span's operators and operands (Halstead, 1977) |
| `halstead.difficulty` | span | — | (n₁ / 2) · (N₂ / n₂) |
| `halstead.effort` | span | — | difficulty · volume |
| `mi` | span | 0–100 | maintainability index, Visual Studio form: max(0, (171 − 5.2 ln V − 0.23 G − 16.2 ln L) · 100 / 171), V the volume, G big-code-analysis's cyclomatic summed over the span, L its line count. Absent when there is no volume |
| `npm` | span, types | methods | methods declared directly in the type that its language makes public |
| `npa` | span, types | attributes | public attributes declared directly in the type |

The **derived** counterpart: gross span length (`end − start + 1`) is
computable from `TSourceAnchor` alone and is not a measure (it is the city's
`loc` source); a module's size is a sum over its derived children. `sloc`
exists because blanks and comments are invisible downstream — the two claims
("how much is written here" vs "how much of it is code") are never conflated.

---

## 4. Edges (associations)

The single relationship concept. Every edge, regardless of kind, carries:

| Attribute | Type | Required | Meaning |
|---|---|---|---|
| `edge` | EdgeKind | yes | discriminant, see table below |
| `from` | EntityId | yes | source |
| `to` | EntityId | yes | primary target (best candidate if uncertain) |
| `provenance` | Provenance | yes | how we know (§1.3) |
| `anchor` | SourceAnchor | yes | where observed |
| `candidates` | EntityId[] | no | possible targets when dispatch is uncertain; non-empty iff resolution was ambiguous |
| `sourceFile` | string | no | disambiguates which declaration site produced the edge (C# partial classes, TS declaration merging) |

Rules:
- **Outgoing only, stored once.** All inverse views — callers of X, subtypes
  of Y, importers of M, and `children` (the inverse of `parent`, §3.2) — are
  derived in memory, never serialized. Only `parent` is a stored fact; v1 files
  still carry `children` and M6 drops the key (MM-2).
- **Closure:** `from` and `to` must resolve to a known entity or a stub —
  a tested property of every model.
- **No self-reference:** `from ≠ to`.

**The member of a stub (MM-6).** An `invocation`, `access` or `reference`
edge whose `to` is a stub may carry `member: string`: the name of the member
it reaches, as written at the site, in the spelling the language profile
states (Elixir `insert/2`, since arity is identity there; Java `save`, the
simple name). It is a string, never an id, so no entity is made for it (§6),
and it is legal nowhere else: on another kind core's schema refuses it, and on
an edge to a corpus entity the integrity rule does — a corpus member is an
entity, and the edge points at it. It is no part of any entity's identity but
it is part of the edge's: two calls on one line to two members of one stub are
two edges, ordered by member after provenance (absent first). A consumer reads
`edge.member`; `model.db` holds it in `edge.member` and the `dep` view;
`codegraph validate` counts `members named: N of M edges to stubs`.
Decision and evidence: `docs/model-metamodel.md` MM-6. Not to be confused with
the navigator's dependency `member`, which is the corpus entity a row reaches.

**The receiver of an access (MM-8).** An `access` edge may carry
`receiver: "self" | "other"`: `self` when the target is reached through the
accessor's own receiver, written (`this.lines`) or implied (`lines`); `other`
through any other expression (`other.lines`). It is absent when the target has
no receiver (a static field, a local) or when the extractor does not say. It is
legal on `access` only — core's schema refuses it elsewhere — and only when the
target is **not** a stub: a stub has no members (§6), so nothing in the model
says the field reached needs an instance; the integrity rule (`codegraph
validate`, rule `receiver`) reports one that is. Like `member`, it is part of
the edge: `this.lines = other.lines` is a `self` write and an `other` read at
one site — two facts — so it orders edges after `member`, absent first. A
consumer reads `edge.receiver`; `model.db` holds it in `edge.receiver` and the
`dep` view. Decision and evidence: `docs/model-metamodel.md` MM-8.

**What a call or throw site writes (MM-9).** An `invocation` or a `throws`
edge may carry two keys, both absent when the producer does not say:

- `arguments: NamedArgument[]` — the written arguments, in order, each a
  Literal (§1.6): a value the language fixes at the site, a corpus invocable
  passed as a value (`invocable`), a written object (`object`), else the
  bounded source text (`unevaluated`). On a `throws` edge, the arguments of the
  error constructed at the site (`throw new E("CODE", …)`); `[]` when it is
  constructed with none; ABSENT when the site constructs nothing (`throw err`,
  `throw make()`) — what is thrown was made elsewhere. When a producer states
  arguments is its profile's to say (the TypeScript one: §5 of
  `docs/typescript-extractor.md`); a present list is the whole list.
- `under: ControlConstruct[]` — the control constructs the site is written
  inside, within its own invocable, OUTERMOST first; never empty (a site under
  nothing carries no key). Each is `{k, branch?, anchor, source?, case?}`:

  | `k` | the site is written in | `source` (the test's text) |
  |---|---|---|
  | `if` | the `branch: "then"` or `"else"` of an `if` statement | the condition |
  | `conditional` | the `then`/`else` arm of a conditional expression | the condition |
  | `and` / `or` / `nullish` | the right operand of a short-circuit (`&&`, `\|\|`, `??` and their assignments) | the left operand |
  | `switch` | a clause; `case` is the case's text, absent for `default` | the discriminant |
  | `for` / `forOf` / `forIn` / `while` / `doWhile` | the body of the loop | the condition, or what it iterates (absent for `for (;;)`) |
  | `try` / `catch` / `finally` | that block | `catch`: its binding, when written |

  `anchor` is the test's (or the header's, or the clause's first line). Text is
  whitespace-collapsed and at most 200 code units, a cut one ending in `…`.
  **It says where the site is WRITTEN, not what was checked before it**: an
  early exit (`if (x === null) throw A;` and later code) puts the later code
  under nothing — that is data flow, which the model does not hold. The site's
  own test is not a construct it is under: a call in an `if`'s condition sits
  under that `if`'s enclosing constructs only.

Both are part of the edge, like `member`: two calls on one line differing
only in what they write are two edges, ordered after `receiver` by
`arguments` then `under` (absent first, then the JSON text of their wire
form). Ids inside `arguments` count for closure (§8a); `under` holds none.
`model.db` keeps both as JSON (`edge.arguments`, `edge.under`). Decision and
evidence: `docs/model-metamodel.md` MM-9.

![The edge in the middle: its eleven kinds in four families, its four provenance values, the entities at its ends, its anchor and the profile that licenses it](website/assets/diagrams/edges-metamodel.svg)

The relation on one sheet: an edge has exactly one kind, so at most one of a
family's, and exactly one provenance (§1.3), a dashed one an inference; the red
dot marks `import`, the first-class layer. Generated by
`website/scripts/edges-diagram.mjs` and pinned to `schemas/` by its test; on
the documentation site the same file is a map, each box a link to its section.

### Edge kinds

Eleven kinds, in four families by what an edge connects.

#### Modularity

| Kind | From → To | Extra attributes | Notes |
|---|---|---|---|
| `import` | Module → Module | | **First-class layer**: the only relation reliable ≈100% across all languages, hence the granularity for cross-language comparison. Rust has two levels (mod, crate) |
| `fileInclude` | CodeFile → CodeFile | | PHP `include`/`require` — the only file-to-file dependency in the metamodel |

#### Types

| Kind | From → To | Extra attributes | Notes |
|---|---|---|---|
| `inheritance` | Type → Type | | N edges for multiple inheritance (Python); optional MRO order left to profile notes |
| `interfaceImplementation` | Type → Type (interface/trait/protocol) | | `declared` (Java `implements`) or `derived` (Go, TS structural) depending on language. For Rust/Clojure the anchor is the reified impl block (§7) |
| `embedding` | Type → Type | | Go `struct { Base }` — neither inheritance nor attribute (method promotion); dedicated relation |
| `traitUsage` | Type → Trait (PHP), Type → mixin module (Ruby) | | PHP `use TraitX;`, Ruby `include`/`extend`/`prepend` — kept as a usage edge, never flattened into the class |

#### Behavior

| Kind | From → To | Extra attributes | Notes |
|---|---|---|---|
| `invocation` | Invocable → Invocable | `candidates`, `member` (to a stub), `arguments`, `under` | uncertain dispatch → `provenance: dynamic-candidate` + candidates list |
| `access` | Invocable → Structural | `isRead: bool`, `isWrite: bool`, `member` (to a stub), `receiver` (not to a stub) | field/variable reads and writes |
| `throws` | Invocable → Type (exception) | `arguments`, `under` | a written `throw` statement whose static exception type resolved; the anchor is the throw SITE — the evidence a guard clause leaves. A declared propagation clause (Java `throws E`) is a plain `reference`, not this. Distinct from `reference` so failure exits are selectable without reading the target's kind, which a stub target cannot answer |

#### References

| Kind | From → To | Extra attributes | Notes |
|---|---|---|---|
| `reference` | Entity → Type | `member` (to a stub) | type usage that is none of the above (declarations, generics, casts) |
| `annotationUse` | Entity → Type (annotation) | `arguments: NamedArgument[]` (§1.6) | a written annotation on any entity, with its arguments. Formerly a plain `reference`; the dedicated kind both carries the values and lets a consumer select annotation usages without guessing from the target's kind — which a stub target cannot answer |

**Relations:** edges connect Entities; are licensed per Language Profile
(a profile lists which edge kinds its extractor can emit); carry SourceAnchor
and Provenance.

---

## 5. Language Profile

A profile is **data, not code**: the contract stating what a given language's
extractor may produce. A profile must be *specifiable without being
implemented* (robustness test of the schema).

| Attribute | Type | Meaning |
|---|---|---|
| `lang` | string | language id, matches the EntityId prefix |
| `kinds` | `Record<kind, {required: TraitName[], optional: TraitName[]}>` | the licit trait compositions per entity kind |
| `edges` | EdgeKind[] | edge kinds this language can emit |
| `notes` | string[] | documented static-analysis blind spots (reflection, `Class.forName`, dynamic `require`, macros pre-expansion, …) |
| `lexicon` | `{keywords, conventional, technical?, fileKinds?, qualified?, interfacePrefix?}` | the language's words, for the vocabulary (§5.3): reserved words, names the language dictates, plumbing words, kinds whose name is a file path or a qualified path, C#'s interface marker |

**Validation** of an entity against its profile:
1. `kind` exists in the profile;
2. `required(kind) ⊆ entity.traits ⊆ required(kind) ∪ optional(kind)`
   (strict equality rejected — too brittle for `TComment`; free subset rejected
   — hides extractor bugs);
3. each declared trait's attributes are present and well-typed.

**Relations:** licenses Entities and Edges; cross-language analyses operate on
the **intersection** of the profiles involved (in practice: the `import` layer
plus whatever both profiles share).

### 5.1 Vocabularies are closed referential sets (MM-3)

Kinds, trait names, edge kinds and provenance values are **finite sets owned by
core**. The consequence, stated so encodings need not each invent it: an
encoding may represent a member **by reference** — an index into a dictionary, a
foreign key — as long as the reference resolves to a canonical name that core
validates. An unknown name is a hard error, never a passthrough.

This is what licenses the header dictionaries of the M6 JSONL encoding and the
lookup tables of the M7 store without either of them redefining the vocabulary.

### 5.2 Validity is a function of `(kind, trait set)` (MM-4)

The rule above reads only the kind and the *set* of traits — never the entity
carrying them. So a consumer may decide each distinct `(kind, trait set)` pair
**once** and share the verdict across every entity with that composition
(fineract: a few dozen pairs across 240 910 entities). Step 3 — the trait-key
check — still runs per entity, because the keys' *values* differ.

Two bounds on that licence, both load-bearing: a stub's exemption from the
lower bound (§6) is an entity-level fact, so it is part of what the verdict is
keyed on; and the verdict is per profile, since two profiles may name the same
kind under different rules. It is a **reader-side** optimisation and requires no
encoding support — trait sets are deliberately not a wire-level concept.

### 5.3 The lexicon: a language's words

The vocabulary (PLAN.md §20) splits every name into words — `OrderManagerRepository`
is `order`, `manager`, `repository` — and tags each one. Splitting is
**universal**: every character that is not a letter, a mark or a digit ends a
word, and so does a camel-case boundary, so sigils, separators and suffixes
(`@total`, `valid?`, `Order::Line`) need no data. What a language adds is the
lexicon, optional on a profile and present on every shipped one:

| Key | Meaning |
|---|---|
| `keywords` | the specification's **reserved** words, as the language spells them. A contextual keyword (`record`, `var`, TypeScript's `type`) is a legal identifier, often a domain word, and is not listed |
| `conventional` | whole identifiers the language or its runtime dictates — overrides, protocol members, operators (`toString`, `__init__`, `<=>`). Their words say nothing about the domain, so such a name contributes none |
| `technical` | plumbing words of the language beyond the vocabulary's shared list, spelled as the splitter yields them (lowercase letters and digits) |
| `fileKinds` | kinds whose name is a file path (TypeScript's `module`, Ruby's `file`): the extension is not a word |
| `qualified` | kinds the language names by a qualified path, each with the separator that ends the qualifier: a Java `package` by `.`, a Ruby `class` by `::`, every file kind by `/`. The words before the last separator name a container (`AcmeOrder::` of `AcmeOrder::Order`), so they weigh as incidental words — still counted, never dropped |
| `interfacePrefix` | `true` in C# alone: `IOrderService` names an interface `OrderService` |

`validateProfile` rejects an entry that could never do what its list says:
listed twice (`lexicon-duplicate`); a keyword with no letter or a name holding
whitespace, a technical entry the splitter cannot yield (`lexicon-not-a-word`);
a conventional name or technical word a keyword already claims
(`lexicon-keyword-overlap`); a file or qualified kind the profile does not
define (`lexicon-unknown-kind`); a separator that is empty or holds a letter, a
mark or a digit (`lexicon-not-a-separator`). The lexicon is not on the wire: `schemas/` is
unchanged by it.

---

## 6. Stub

Not a separate node type — an Entity with `isStub: true`, representing something
**external to the corpus** (JDK, npm packages, …). Exactly two traits contribute
`isStub`, so exactly two things are stubbable:

| Stub of | Trait | Shape | Why it must exist |
|---|---|---|---|
| a **type** | `TType` | `TNamed + TType`, optionally `TChildOf`; no children, no anchor | every corpus references types it does not declare |
| a **module** | `TModule` | `TNamed + TModule + TWithChildren`, `definedIn: []` | the import graph is module-level (§9), so `import java.util.List` points at the *package* `java:java.util` — with no module stub the first-class import layer could never satisfy closure (§11 invariant) |

A **member** (method, field) is deliberately *not* stubbable: an external member
folds up to its declaring type's stub. Fabricating a `class` named `bill(Order)`
to close an endpoint is the one thing stub synthesis exists to prevent — an
unresolvable member id is reported and left dangling instead.

What the fold loses is the member's **name**, and that one is kept (MM-6, §4):
an edge to a stub may say `member: "insert/2"`. The stub still has no member
entity and gains none — the string rides on the edge, so `Repo.insert/2` and
`Repo.get/2` are two edges to one stub, and `:ets.lookup` is told from
`:ets.delete` without fabricating either. Membership, closure and the stub's
shape above are unchanged.

### 6.1 Why a stub may carry a parent

The one non-degraded thing a stub type may hold is `TChildOf` — the external
**module** it belongs to — and a stub module lists such types in its `children`.
Two rules bound it, and both are extractor-side obligations:

1. **A stub's parent must itself be a stub.** Attributing an external type to a
   *corpus* module would make it read as internal to every module-level
   analysis. Where the parent cannot honestly be named — a static-analysis
   artefact invented inside the corpus's own package (§6, and the `noClasspath`
   note in the Java profile), or a primitive, which has no module at all — the
   stub stays **parentless** and is reported as unplaceable at module level.
2. **Only the extractor may derive it.** Ids are opaque to everything
   downstream (§1.1); the extractor owns the id scheme and already knows the
   package, so the knowledge is recorded here rather than re-derived by parsing.

Without this, an external type could not be folded to module level at all, and
the tempting workaround — treating such a stub as its own module — silently
changes the *granularity* of the result: classes, and even primitives, become
nodes of a module dependency graph.

- Edges *to* stubs are kept; the internal-only view is obtained by filtering
  stubs out at analysis time — uniformly, for types and modules alike.
- Membership is decided by a **whitelist of corpus-declared ids** built in a
  first pass — never by package/name prefix (Spoon in noClasspath mode invents
  plausible FQNs; prefix filters would launder them into facts).

---

## 7. Reified impl block (anonymous attachment entity)

Verified against Rust (and improving Clojure `extend-type`): a block like
`impl Display for Order` attaches to *two* entities and owns methods, so it is
reified as an anonymous entity:

- `traits: [TWithChildren, TAttachedTo, TSourceAnchor]` — **no `TNamed`**;
- `attachedTo` → the type (`Order`);
- the `interfaceImplementation` edge `Order → Display` takes the block as its
  `anchor`;
- its methods are its `children`.

---

## 8. Model and encodings

### 8a. The model — logical content

The unit of exchange between an extractor and the analyzer: the result of one
extraction run. Its content is format-independent.

| Attribute | Type | Meaning |
|---|---|---|
| `schemaVersion` | semver string | version of the interchange contract |
| `lang` | string | profile id of the extractor |
| `extractor` | `{name, version, ...flags}` | provenance of the model itself (e.g. `noClasspath: true`) |
| `root` | string | analyzed source root (anchors are relative to it) |
| `repository` | `{remote, commit, root, provider?}` | optional — where the analyzed root lives in a hosted repository (see below) |
| `entities` | Entity[] | all nodes, stubs included |
| `edges` | Edge[] | all relations, outgoing direction |

**`repository`** records provenance of the *corpus*, as facts:

| Field | Meaning |
|---|---|
| `remote` | normalized https clone URL (`https://github.com/google/gson` — never the ssh form, never trailing `.git`) |
| `commit` | the sha the corpus was extracted at — a permalink; a branch name moves and is not a fact |
| `root` | path of the analyzed root **relative to the repository root**. Anchors are relative to the *analyzed* root, which may sit below the repo root (gson: `gson/src/main/java`) — without this prefix no anchor can be projected back to a repo path |
| `provider` | `github` \| `gitlab`, only when the hostname does not say (self-hosted); consumers guess from the host otherwise |

The model stores these facts; the blob-URL of a particular host is a
**projection** consumers derive (§9), never serialized — a stored URL would
freeze one host's scheme into the interchange. The extractor copies the four
strings verbatim from its invocation (it has no git knowledge); the values are
supplied by whoever runs it, e.g. the CLI's snapshot orchestration, which
already knows the per-frame sha.

The integrity properties a model must satisfy, whatever encodes it:

- **closure** — every reference resolves to a declared entity or a stub (§4,
  §6), the ids inside `Literal` values and `TypeExpr` trees included (§1.6,
  §1.7);
- **member and receiver legality** — an edge's `member` only on an
  `invocation`, `access` or `reference` to a stub, its `receiver` only on an
  `access` to an entity that is not one (§4);
- **site legality** — `arguments` only on `annotationUse`, `invocation` and
  `throws`, `under` only on the last two and never empty, and an `invocable`
  value naming an entity that carries `TInvocable` (§1.6, §4);
- **no self-reference** — `from ≠ to` on every edge;
- **provenance set** on every edge, from the closed set of §1.3;
- **profile validity** for every entity (§5);
- **natural-key uniqueness** — no two entities share `(lang, module, symbol,
  disambiguator)` (§1.1);
- **canonical order** — entities and edges sorted by natural key (§1.1), so two
  runs over one corpus are diffable.

**Relations:** a model conforms to exactly one Language Profile; multi-language
analysis is the union of models (keys are globally unique thanks to the `lang`
component), queried through profile intersection.

### 8b. Encodings — how a model hits disk

A file **conforms to this metamodel iff its decoded content satisfies §8a**, so
several encodings may conform at once and each decides for itself how the
canonical order manifests physically and how references are spelled (integer
surrogates, rowids). The interchange is `model.jsonl`, specified by
[`schemas/`](schemas/README.md) — one JSON Schema per record type plus the
container contract — and designed in
[`docs/model-encoding.md`](docs/model-encoding.md), which also covers the
planned `model.db` analysis store: a derived, disposable cache, never the
contract.

**What the encoding decides, and what it therefore enforces.** Because a
reference is a surrogate into the file's own entity section, closure (§8a) is
not something a reader checks afterwards — a dangling reference is not
expressible. A producer that cannot close a reference must drop it and say so;
it cannot write it and hope. The same applies across models: each file is closed
on its own, so a reference to another language's entity is a stub (§6) that the
union merges by natural key.

---

## 9. Derived concepts (never serialized)

Computed by the analyzer from the stored model; listed here because they are
part of the conceptual vocabulary even though no encoding stores them:

| Concept | Derived from | Definition |
|---|---|---|
| Incoming indexes | all edges | callers-of, importers-of, subtypes-of, accessors-of — inverse of stored outgoing edges |
| Children index | `parent` | children-of — the inverse of the stored containment link (§3.2, MM-2) |
| Type-level dependency graph | all edge kinds | edges folded up to the containing `TType` entities |
| Module import graph | `import` edges | the cross-language comparison layer |
| Coupling metrics | folded graphs | fan-in/fan-out, afferent/efferent coupling, instability |
| Cycles | folded graphs | strongly connected components at module or type level |
| Tangle / minimum feedback set | folded graphs | per-SCC minimal weighted edge set whose removal leaves the component acyclic; tangle metric = feedback references / cyclic references |
| Internal view | `isStub` | model minus stubs and their edges |
| Facts-only view | `provenance` | model restricted to `declared` edges |
| Source links | `repository` + anchors | per-anchor host permalink — `{remote}/blob/{commit}/{root}/{file}#L{s}-L{e}` on GitHub, `{remote}/-/blob/{commit}/{root}/{file}#L{s}-{e}` on GitLab; template chosen by hostname, `provider` overriding |
| Framework roles | `annotationUse` edges + a framework profile (§9.1) | stereotype classification of types (`@Service`, `@RestController`, …) and identification of injection points |
| DI wiring | injection points + the interfaceImplementation inverse index | `dynamic-candidate` edges from a consumer to every corpus implementation of the injected interface — §1.3's definition verbatim: dispatch not statically resolvable, targets are guesses |

### 9.1 Framework profiles (data, consumed by the analyzer)

Mirror of §5's rule at the framework level: what an annotation *means*
(`@Autowired` marks an injection point, `@Service` a stereotype, `@Qualifier`
narrows candidates, `@Primary` wins a tie) is a declarative table — annotation
identity (simple name + declaring module) → role —
specifiable without being implemented, extensible to another framework (CDI,
Micronaut) without code. It lives in the analyzer: the extractor stays
framework-blind (it already emits the facts — a `reference` edge per written
annotation), and the wiring it licenses is derived in memory, never
serialized. Matching reads the referenced entity's `name` and parent chain —
never a parsed id — and must tolerate the target being a stub, which is the
normal case for a corpus whose framework jars are absent. Injection points and
roles are selected on `annotationUse` edges, and qualifier narrowing reads
their `arguments` (§1.6) — exact values, not guesswork.

A framework RULE that is not an annotation is data too: Spring 4.3+ treats the
sole constructor of a bean as an injection point with nothing written on it, so
the profile carries that as a flag rather than the analyzer as a branch. And a
meta-annotated stereotype is deliberately NOT followed: resolving `@MyService`
to the `@Service` it carries needs the annotation type's own declaration, which
is exactly what a stub does not have — so such a type is unclassified, honestly,
rather than classified by a guess.

---

## 10. Worked example (Java profile)

```json
{
  "id": "java:com.acme.order/OrderService.bill(com.acme.order.Order)",
  "kind": "method",
  "traits": ["TNamed", "TInvocable", "TWithParameters", "TWithLocalVariables",
             "TWithInvocations", "TWithAccesses", "TTypedEntity", "TChildOf",
             "TSourceAnchor"],
  "name": "bill",
  "signature": "bill(com.acme.order.Order)",
  "declaredType": "java:com.acme.billing/Invoice",
  "parent": "java:com.acme.order/OrderService",
  "anchor": { "file": "OrderService.java", "span": [15, 22] }
}
```

The `id` shown is the rendering of the natural key (§1.1)

| component | value |
|---|---|
| `lang` | `java` |
| `module` | `com.acme.order` |
| `symbol` | `OrderService.bill(com.acme.order.Order)` |
| `disambiguator` | *(absent — the symbol is already unique)* |

and it is the key, not the string, that decides whether two entities are the
same. The string is what a v1 file carries and what a report prints.

Note the id's parameter types: **erased fully-qualified names**, not simple
names. Simple names genuinely collide — `archive(java.util.List)` and
`archive(com.acme.order.legacy.List)` are legal Java overloads that both render
as `archive(List)`, so under simple names they would merge into a single id and
one method would vanish from the model with no error. Ids must be unique, so the
FQN form wins; the `signature` attribute keeps the same form. (The fixture
corpus contains exactly that overload pair as a regression case.)

Reading it through the metamodel: the entity is a `method` **kind** whose
**traits** license each attribute — `TNamed` brings `name`, `TInvocable` brings
`signature` (also serving as the id's disambiguator), `TTypedEntity` brings
`declaredType` (the return type, itself an EntityId), `TChildOf` brings
`parent`, `TSourceAnchor` brings `anchor`. `TWithParameters` and
`TWithLocalVariables` reference child entities; `TWithInvocations` and
`TWithAccesses` are markers announcing outgoing `invocation`/`access` edges:

```json
{
  "edge": "invocation",
  "from": "java:com.acme.order/OrderService.bill(com.acme.order.Order)",
  "to": "java:com.acme.order/TaxCalculator.apply(double)",
  "provenance": "declared",
  "anchor": { "file": "OrderService.java", "span": [19, 19] }
}
```

A fact (`declared`), with evidence (line 19), between two internal entities
(neither is a stub) — it will survive both the internal-only and the facts-only
filters of §9.
