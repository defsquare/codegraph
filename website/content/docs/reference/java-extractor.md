---
title: Java extractor
linkTitle: Java extractor
weight: 9
---

`codegraph-java` 0.1.0 — the Spoon-based Java extractor. A separate Maven project in `extractors/java/`, running Spoon in **noClasspath mode**, so the sources need not compile and no dependency jars are needed. It emits [`model.jsonl`](/docs/reference/model-jsonl/) and nothing else: all trait, profile and validation logic lives in `@codegraph/core`.

The released form is a GraalVM native image that carries the Java API distilled from `ct.sym`, so the machine needs no JDK:

```bash
brew install defsquare/tap/codegraph-java     # macOS, Linux; or the release's codegraph-java-<platform>
codegraph-java --src <dir> --out model.jsonl
```

From a clone, the jar is the same extractor and takes the same flags; building and running it needs a JDK 17+ on `PATH` (non-interactive shells do not source sdkman):

```bash
export JAVA_HOME=$HOME/.sdkman/candidates/java/25.0.4-tem
export PATH=$JAVA_HOME/bin:$PATH
cd extractors/java && ./mvnw -B package     # `mvn` is not installed; use the wrapper
java -jar target/codegraph-java.jar --src <dir> --out model.jsonl
```

From the repo root, `./bin/codegraph-java` runs the same jar without the exports: it takes the first Java 17+ in `JAVA_HOME`, on `PATH` or under `~/.sdkman`.

## Synopsis

```
codegraph-java [--src <dir>…] [--out <file>]
```

## Options

| Option | Meaning | Default |
|---|---|---|
| `--src <dir>` | source root to analyze; repeatable | the current directory |
| `--out <file>` | where to write the model | `<current-dir>-codegraph.jsonl` |
| `--progress <m>` | `auto` (a bar on a terminal, silence when piped), `plain` (one line per phase, no control characters), or `none` | `auto` |
| `--no-progress` | same as `--progress none` | — |
| `--help` | print the help and exit | — |

### Repository provenance

Copied verbatim into the header; the extractor runs no git — whoever invokes it supplies the facts, as [`snapshots`](/docs/reference/cli/snapshots/) does.

| Option | Meaning |
|---|---|
| `--repo-remote <url>` | normalized https clone URL, no `.git` suffix |
| `--repo-commit <sha>` | the sha this tree is at — a permalink, not a branch |
| `--repo-root <path>` | the analyzed root RELATIVE to the repository root (default: empty — they are the same directory) |
| `--repo-provider <p>` | `github` \| `gitlab`, only when the hostname does not say |

## Streams

stdout carries one thing: the finished run's `source:` roots and `model:` file, absolute. Progress and the **resolution summary** — how many type references Spoon resolved in noClasspath mode, how many entities and stubs were emitted, how many edges, and the two counts of [the ancestor rule](#calls-to-a-method-inherited-from-a-library-type) — go to stderr, and progress never reaches a stream that is not a terminal unless asked for.

## The Java profile

The mapping the extractor must respect, rendered from `codegraph profiles --lang java`. `required(kind) ⊆ traits ⊆ required(kind) ∪ optional(kind)`.

| Kind | Required traits | Optional traits |
|---|---|---|
| `annotation` | `TNamed`, `TType`, `TWithChildren`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |
| `attribute` | `TNamed`, `TStructural`, `TTypedEntity`, `TChildOf`, `TSourceAnchor` | `TComment`, `TWithValue` |
| `class` | `TNamed`, `TType`, `TWithInheritances`, `TWithImplements`, `TWithChildren`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |
| `constructor` | `TInvocable`, `TWithChildren`, `TWithParameters`, `TWithLocalVariables`, `TWithInvocations`, `TWithAccesses`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |
| `enum` | `TNamed`, `TType`, `TWithImplements`, `TWithChildren`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |
| `interface` | `TNamed`, `TType`, `TWithInheritances`, `TWithChildren`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |
| `lambda` | `TInvocable`, `TWithChildren`, `TWithParameters`, `TWithLocalVariables`, `TWithInvocations`, `TWithAccesses`, `TChildOf`, `TSourceAnchor` | `TTypedEntity`, `TMetrics` |
| `localVariable` | `TNamed`, `TStructural`, `TTypedEntity`, `TChildOf` | `TSourceAnchor` |
| `method` | `TNamed`, `TInvocable`, `TWithChildren`, `TWithParameters`, `TWithLocalVariables`, `TWithInvocations`, `TWithAccesses`, `TTypedEntity`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics`, `TWithValue` |
| `package` | `TNamed`, `TModule`, `TWithChildren` | `TComment`, `TChildOf` |
| `parameter` | `TNamed`, `TStructural`, `TTypedEntity`, `TChildOf` | `TSourceAnchor` |
| `record` | `TNamed`, `TType`, `TWithImplements`, `TWithChildren`, `TChildOf`, `TSourceAnchor` | `TComment`, `TMetrics` |

**Edge kinds emitted:** `import` · `inheritance` · `interfaceImplementation` · `invocation` · `access` · `reference` · `annotationUse` · `throws`

| Java construct | Kind |
|---|---|
| package | `package` |
| class | `class` |
| interface | `interface` |
| enum | `enum` |
| record | `record` |
| annotation type | `annotation` |
| method | `method` |
| constructor | `constructor` — no `TNamed`, no `TTypedEntity` |
| lambda / anonymous class member owner | `lambda` — `TInvocable` without `TNamed` |
| field, enum constant | `attribute` |
| parameter | `parameter` |
| local variable | `localVariable` |

Ids for invocables carry **erased fully-qualified** parameter types: `…/OrderService.archive(java.util.List)` and `…/OrderService.archive(com.acme.order.legacy.List)` are different entities. Nameless entities are disambiguated by `file:line:column`.

## Stub discipline

Spoon in noClasspath mode **invents plausible fully-qualified names**. The rule:

1. Build a **whitelist of corpus-declared ids** in a first pass.
2. Anything referenced but not in the whitelist becomes a stub — `{kind: "class", traits: ["TNamed","TType"], isStub: true}` for a type, `{kind: "package", traits: ["TNamed","TModule","TWithChildren"], definedIn: [], isStub: true}` for a package.
3. **Never filter by package prefix.** Invented FQNs look exactly like real ones, and a prefix filter would launder them into facts.

Edges to stubs are kept; the internal-only view is the analyzer-side filter. `isStub` is contributed by `TModule` as well as `TType`, because the import graph is module-level: `import java.util.List` yields an edge to `java:java.util`, a package no corpus file declares.

A dangling **member** id is refused and reported, not stubbed: a `method` stub would need a degraded-member concept core does not have.

## The member on an edge to a stub

A stub has no members, so the edge names the one the site wrote: the optional `member` key (MM-6, contract 1.1.0), the **simple name**, with no parameter types — an external method's erased types need a classpath, and the extractor runs noClasspath. Only an edge to a stub carries one.

| Site | Edge | `member` |
|---|---|---|
| a method call on a stub type, a static call through a static import | `invocation` | the method: `lines.add(x)` → `add`, `asList(rows)` → `asList` |
| a method reference `Integer::parseInt` | `invocation` | `parseInt` |
| a field read or written, `System.out` | `access` | the field: `out` |
| a call or field read outside every invocable: a field initializer, an annotation argument | `reference` | `Logger.getLogger(…)` → `getLogger`, `@Retention(RetentionPolicy.RUNTIME)` → `RUNTIME` |
| a constructor call or reference: `new ArrayList<>()`, `super(…)`, `ArrayList::new` | `invocation` (`reference` outside an invocable) | none — the edge to the type says all the site wrote |
| a class literal `Foo.class` | `access` / `reference` | none — `class` is no member of `Foo` |
| a written type use, a supertype clause, an import, an annotation use, a `throw` | `reference`, `inheritance`, … | none |
| anything whose target is a corpus entity | any | none — the member is an entity there, and the edge points at it |

The member is part of the edge. `values.isEmpty() ? null : values.get(0)` is two invocations of the `List` stub (`get`, `isEmpty`) where it used to be one, and in the canonical order the member is the last tiebreak, the absent one first. A read and a write of ONE member at one site (`Counter.total = Counter.total + 1`, `Counter.hits++`) stay one `access` with both flags. `codegraph validate` prints the coverage: `members named: 21 of 62 edges to stubs` on the reference corpus, 723 of 1 164 on spring-petclinic before the ancestor rule.

A call to a method a corpus type inherits from a library one — `owners.save(owner)` on a Spring Data `JpaRepository` — has no declaring type in noClasspath. Where [the ancestor rule](#calls-to-a-method-inherited-from-a-library-type) charges it to the one library ancestor, the edge names the member like any other: `save`, `saveAndFlush`.

**Primitives, `void` and `<nulltype>` are not entities.** `declaredType` is omitted for them rather than letting `java:<unnamed>/int` be fabricated into a stub class named `int`. `TTypedEntity`'s value is optional even when the trait is declared, so omitting is legal and lossless.

See [Stubs](/docs/reference/metamodel/stubs/) and [Extracting without compiling](/docs/explanation/extracting-without-compiling/).

## Calls in a lambda whose interface is missing

ECJ types a lambda from its functional interface. When that interface is not on the classpath (`return cm -> …` returning a Spring or JCache type), it resolves **nothing** of the lambda's body, nested lambdas included: every call there reaches Spoon with no declaring type and no parameter types.

Up to and including 0.3.0 such calls were dropped as unidentifiable targets, so on spring-petclinic `cm -> cm.createCache("vets", cacheConfiguration())` left `cacheConfiguration()` with no caller and every call chain stopped at the lambda. An **unqualified** call in such a body is now resolved the way the language looks it up:

1. the innermost enclosing type that has a method of that name, declared or inherited from a corpus type;
2. among those methods, the one whose arity accepts the call (varargs included).

| Outcome | Edge |
|---|---|
| exactly one method fits, and every type consulted has all its supertypes in the corpus | `invocation`, `declared` |
| exactly one method fits, but a type consulted extends or implements a type outside the corpus | `invocation`, `derived` — that supertype may declare a same-arity overload, or the name itself |
| two overloads of the same arity; a name `java.lang.Object` declares; no enclosing type has the name | dropped, never guessed |

`this.m()`, `Outer.this.m()`, `super.m()` and method references in such a body are not resolved by this lookup (the ancestor rule below may still charge one to a library type); a type-qualified call with arguments (`Util.f(x)`) folds to an edge on its type; a call on a receiver (`cm.createCache(…)`) targets the receiver-named stub described in the profile notes.

## Calls to a method inherited from a library type

`OwnerRepository extends JpaRepository<Owner, Integer>` is a corpus interface; `JpaRepository` is a library type, a stub. Without its jar, ECJ cannot see what `JpaRepository` declares, so `this.owners.save(owner)` reaches Spoon with **no declaring type**. Before this rule such a call was dropped as an unidentifiable target: on spring-petclinic the five repository writes (`save`, `saveAndFlush`) had no edge, while the ten reads the interfaces redeclare (`findById`, `findPetTypes`…) resolved to the corpus methods.

Such a call is now charged to the library type by elimination, when **all** of these hold:

1. **The receiver's static type is a corpus type, and it is written.** A field, a parameter, or a local with an explicit type; `this.m()` (`Outer.this.m()` in `Outer` alone); `super.m()`, looked up from the superclass (`Iface.super.m()` from that interface), so the class's own override is no evidence against it; an unqualified `m()`, looked up through every enclosing class (JLS §15.12.1), the enclosing classes being the receiver. A type written in the corpus — an anonymous class, a local class, an enum constant body — is walked as corpus whatever its id, never taken for a library candidate: jMock's `new Expectations() {{ oneOf(x); }}` in a class that extends `TestCase` is ambiguous, not `TestCase`'s.
2. **Nothing in the corpus declares the name.** No corpus type of the receiver's supertype closure, itself included, declares a method of that name (an overload counts: the call may be the corpus's), and none carries a Lombok annotation, since it has members no source writes.
3. **Exactly one library type could answer.** A library type Spoon cannot see could declare anything. One it can see, the JDK, answers only for the names it has; `java.lang.Object` never answers.

| Outcome | Edge | Counted |
|---|---|---|
| one library type could answer | `invocation` (a `reference` outside every invocable) of its stub, `derived`, naming the method (`member: "save"`) | `ancestor-attributed` |
| two could answer (an interface with two library parents) | dropped | `ambiguous-ancestor` |
| none, a corpus type declares the name, a Lombok type in the closure, or the receiver is out of reach | dropped, as before | — |

The target is the type the corpus **wrote**, erased: `JpaRepository`, although `CrudRepository`, its own ancestor, really declares `save`. Only the jar could tell. An unqualified call in a file with a static on-demand import (`import static org.mockito.Mockito.*`), or with a single static import of that name, stays dropped: the import may bind the name, and it arrives exactly as an inherited call does. The rule only ever turns a drop into an edge: no edge that existed before changes.

```text
  ancestor-attributed : 5 (derived)
  ambiguous-ancestor  : 0 (dropped)
```

The two counts close the resolution summary on stderr. On spring-petclinic: 891 → 896 edges, 5 attributed, 0 ambiguous, and the ten reads byte-identical (13 and 0 with its tests). BroadleafCommerce: 383 attributed sites, mostly JUnit 3's `assertTrue` on `TestCase`, and 12 ambiguous. apache/fineract: 313 attributed and 1 103 ambiguous, after the Lombok condition, without which 2 319 generated getters (`getLoanProductRelatedDetail()`) were charged to Spring's `Persistable`.

**Not covered:** a read the corpus redeclares (it is already an edge to the corpus method); an interface with two library parents (ambiguous); a receiver whose type is not written (`var`, a call's result, an inferred lambda parameter, an array element); a method reference (`owners::save` already folds to the corpus interface).

**Explain re-asks these units.** A unit holding such a call has one fact more (`- JpaRepository of JpaRepository (external, derived)` in its prompt), so its prompt, its fingerprint and those of the type and module above it change, and their stored insights are asked again on the next `codegraph explain`.

## Measures emitted

Carried in the `TMetrics` map. See [Measures and literals](/docs/reference/metamodel/measures-literals/).

| Key | On | Definition |
|---|---|---|
| `sloc` | every type and invocable | lines of its own span that are neither blank nor comment-only, counted by a scanner that knows string and text-block literals, so a `"/*"` in the source does not swallow the rest of the file |
| `cyclomatic` | invocables only | 1 + `if` / `for` / foreach / `while` / `do` / non-default `case` label / `catch` / ternary / short-circuit `&&` and `\|\|` / switch pattern guard |

Purely syntactic, hence immune to the noClasspath resolution ceiling. A nested lambda or anonymous class does NOT contribute to its enclosing method: it is its own invocable and carries its own count. A type's complexity is therefore not stored — it is the sum over its members, which the consumer computes with `sum:cyclomatic`.

The [metrics pass](/docs/reference/metrics-pass/) adds cognitive complexity, Halstead, ABC, the maintainability index and more to the same map, joined on the anchors: Spoon starts a declaration after its annotations and tree-sitter at them, so most of a Spring corpus joins by that *leading* rule. A lambda, an implicit constructor and an annotation element carry none of its keys — big-code-analysis opens no space for them.

## Literal and annotation facts emitted

| Fact | Carried by | Notes |
|---|---|---|
| a written annotation with its arguments | an `annotationUse` edge, `arguments: NamedArgument[]` | the implicit `value =` is normalized explicit; an empty argument list is omitted on the wire and restored on read |
| a constant field initializer | `TWithValue` on the `attribute` | JLS compile-time constant expressions only |
| an annotation element `default` | `TWithValue` on the `method` | |
| a class literal in an argument | the `Literal` `{k:"type"}` **and** its own `reference` edge | a value never replaces a dependency |

A field that is `final` but whose initializer is CODE (`new StringBuilder()`) carries **nothing**: absence means "not constant". On commons-lang, `SAFE_MAX_ARRAY_LENGTH` (`static final`) states `2147483639`, while `SOFT_MAX_ARRAY_LENGTH` — the same `Integer.MAX_VALUE - 8` initializer, but not `final` — states nothing.

## Profile notes

The documented blind spots, verbatim from the profile.

- Measures (TMetrics, METAMODEL.md §3.8): `sloc` on every type and invocable — lines of its own span that are neither blank nor comment-only, counted by a scanner that knows string and text-block literals, so a `"/*"` in the source does not swallow the rest of the file. `cyclomatic` on invocables only: 1 + if / for / foreach / while / do / non-default case label / catch / ternary / short-circuit && and || / switch pattern guard. Purely syntactic, hence immune to the noClasspath resolution ceiling. A nested lambda or anonymous class does NOT contribute to its enclosing method: it is its own invocable and carries its own count. A type's complexity is therefore not stored — it is the sum over its members, which the consumer computes.
- A corpus is not a compilation unit. Spoon compiles every source root as a single JDT batch, so two Maven/Gradle modules that each declare the same fully-qualified name — legal, since neither module sees the other — collide as IProblem.DuplicateTypes. The extractor tolerates the collision rather than aborting (measured: one collision in a test helper aborted the extraction of a 4,972-file repository), but JDT keeps only the FIRST declaration it reached: the later file contributes no entity and no edge. Every dropped declaration is named on stderr, so a model of a multi-module corpus can legitimately be missing a type its sources contain.
- Spoon in noClasspath mode invents plausible fully-qualified names for unresolved types. Corpus membership is therefore decided by a whitelist of ids actually declared by the corpus (built in a first pass); anything else is emitted as an isStub entity. Never decide membership by package or name prefix — invented FQNs look exactly like real ones and a prefix filter would launder them into facts.
- Reflection is invisible: Class.forName, Method.invoke, proxies, Spring XML/annotation wiring, ServiceLoader/META-INF/services, and JNDI lookups produce no edge. The import/invocation graph of a reflection-heavy corpus is a lower bound.
- Lombok-generated members (getters, setters, @Builder, @Data constructors) are emitted with provenance "generated" when the expansion is visible to Spoon, and are missing entirely when it is not.
- An interface's `extends` list is emitted as inheritance edges between types; interfaceImplementation is reserved for a class/enum/record `implements` clause, always with provenance "declared".
- A `throws` edge is emitted per written `throw` statement whose static exception type resolves, anchored at the throw site — the evidence a guard clause (`if (x) throw new E(...)`) leaves in the model. A method's `throws` CLAUSE stays a plain reference edge: it declares propagation, not a failure exit of this body. A rethrow (`throw e;`) targets the caught variable's static type; a throw whose type Spoon cannot name is dropped and counted, like any unidentifiable target.
- Static and on-demand (`import x.y.*`) imports are folded to module-level import edges; the wildcard case names the package, not the individual types it brings in.
- Overloads are distinguished by the id's signature disambiguator, so an unresolved parameter type changes the id — a resolution failure shows up as a stub target, never as a merged entity.
- Java generics are erased in the model: type arguments are emitted as reference edges from the declaring entity, and declaredType carries the raw type.
- noClasspath resolution rate, measured (M2 audit): 100.0% on apache/commons-lang (263 files, 133478 type references, 0 unresolved) and 77.8% on spring-petclinic (30 files, 2189 references, 487 unresolved, all of them Spring and Jakarta types whose jars are absent). The rate is a property of the corpus's DEPENDENCY SURFACE, not of the extractor: commons-lang is self-contained and depends on nothing but the JDK, which resolves against the runner's own classpath. A jar that is not on the classpath cannot be resolved by any extractor, so a corpus with third-party dependencies has a structural ceiling well below 100% and a single cross-corpus target number is not meaningful. The stub discipline, not the resolution rate, is the property worth asserting.
- The resolution rate counts neither type variables nor `<nulltype>`: neither names anything that could have a declaration, so counting them measures the corpus's writing style. This is not cosmetic — `<nulltype>`, Spoon's static type for the `null` literal, was ALL 1466 of commons-lang's originally-reported unresolved references, making the headline number a function of how many `return null;` statements the corpus contains.
- In noClasspath Spoon promotes an unresolvable RECEIVER to a type in the enclosing package: `typeHint -> typeHint.with(...)` and `cm.setStatisticsEnabled(...)` produced stub classes named `typeHint` and `cm` inside the corpus's own package on spring-petclinic. They are correctly stubbed (membership is the declared-id whitelist), and they are why the whitelist exists — but the stub set of a real corpus therefore contains a tail of entities named after local variables, and a stub count is not a count of external types.
- A lambda whose functional interface is not on the classpath is a body ECJ never resolves, nested lambdas included: every call in it reaches Spoon with no declaring type and no parameter types (and its receivers become the stubs of the note above). Such calls used to be dropped, so `cm -> cm.createCache("vets", cacheConfiguration())` on spring-petclinic left `cacheConfiguration()` with no caller. An UNQUALIFIED call there is now resolved by the language's own lookup — the innermost enclosing type with a method of that name, declared or inherited from a corpus type, then the one method whose arity accepts the call — and is `declared` when every type the lookup consulted has all its supertypes in the corpus, `derived` when one does not (a supertype outside the corpus may declare a same-arity overload, or the name itself). Still unresolved here: two overloads of the same arity, a name `java.lang.Object` declares (`toString`, `equals`…), `this.m()`, `Outer.this.m()`, `super.m()` and method references — the ancestor rule (the next note) may still charge such a call to a library type; a type-qualified call with arguments (`Util.f(x)`) folds to its type.
- A call to a method a corpus type inherits from a LIBRARY type has no declaring type Spoon can name without the jar, so it was dropped: on spring-petclinic `owners.save(owner)` on `OwnerRepository extends JpaRepository<Owner, Integer>` left no edge, while the reads the interface redeclares resolved. It is now an `invocation` (a `reference` outside every invocable) of the stub of the one library ancestor that could answer, naming the method, with provenance `derived` — an inference by elimination, counted `ancestor-attributed` in the run's summary — when: the receiver's type is WRITTEN in the corpus (a field, a parameter, a local not declared `var`), or is `this` (`Outer.this` looks in `Outer` alone), `super` (from the superclass, `Iface.super` from that interface: the class's own override is no evidence against it) or the implicit `this` of an unqualified call (every enclosing class looked through, JLS §15.12.1); a type written in the corpus — an anonymous class, a local class, an enum constant body — is walked like any corpus type, whatever its id, and is never a candidate, so `new LibCallback() { … helper(); }` in a class extending `LibBase` is ambiguous; no corpus type of that type's supertype closure declares a method of that name; no corpus type there carries a Lombok annotation (it has members no source writes: on apache/fineract 2 319 getters were charged to `Persistable` before this condition); and exactly ONE library type there could answer — one Spoon can see (the JDK) only for a name it has, `java.lang.Object` never. The target is the type the corpus WROTE, erased (`JpaRepository`, though `CrudRepository` really declares `save`: only the jar could tell). With two that could answer, the call stays dropped and is counted `ambiguous-ancestor`; with none, dropped as before. An unqualified call in a file with a static on-demand import (`import static org.mockito.Mockito.*`), or a single static import of that name, stays dropped: the import may bind it. Not covered: a read the corpus redeclares (already an edge to the corpus method), an interface with two library parents (ambiguous), a receiver whose type is not written (`var`, a call's result, an inferred lambda parameter, an array element), a method reference. A unit holding such a call has one fact more, so its explain prompt and fingerprint change and its stored insight is re-asked. Measured: spring-petclinic 891 → 896 edges (5 attributed, 0 ambiguous; with its tests 13, 0), BroadleafCommerce 383 attributed sites and 12 ambiguous, apache/fineract 313 and 1 103; no edge that existed before moved.
- An array type is not an entity, and neither is its component where a member is concerned. `xs.length` and `int[]::new` declare their member on `int[]` / `Money[]`; folding that up names the component and states a fact the source never wrote. Such facts are dropped, not degraded — the dependency on the component is already carried by the written type reference that mentions it.
- An anonymous class has exactly one id, the `#file:line:column` form pass 1 declared. Spoon names it `Outer$N`, which renders as a plausible nested-type id in the corpus's own package; a reference resolved through that name gives one declared class two ids and launders the second into a stub. Type references must be resolved to their declaration before being named.
- Spoon materializes the implicit constructor of an anonymous class with synthetic parameters named `$anonymousN`. They are emitted (implicit members are, deliberately, so that `new Foo()` does not dangle), so the model contains a handful of parameter entities nobody wrote, carrying no anchor of their own — 5 of 15338 entities on commons-lang.
- The metrics pass (`codegraph-metrics`, PLAN.md §18) joins big-code-analysis spaces to entities on their anchors. Spoon starts a declaration AFTER its annotations and tree-sitter AT them; the pass bridges the two when nothing but annotation lines lies between (a LEADING join — most of a Spring corpus). It measures nothing on a lambda (big-code-analysis opens no space for one and charges its cognitive, exits and ABC to the enclosing method), on an implicit constructor (anchored on its class) or on an annotation element (no body): those carry none of the pass's keys.
- MM-6 (an edge's `member`, contract 1.1.0): an edge to a stub names the member the site wrote, by its SIMPLE name — no parameter types, since an external method's erased types need a classpath and the extractor runs noClasspath. A method call on a stub type is an `invocation` naming the method (`lines.add(x)` → `add`, a static call through a static import included: `asList`); a method reference `Integer::parseInt` names `parseInt`; a field read or written is an `access` naming the field (`System.out` → `out`), and a read and a write of one field at one site stay one access with both flags; written outside every invocable (a field initializer, an annotation argument) the call or the field read degrades to a `reference` that keeps the name (`Logger.getLogger(…)` → `getLogger`, `@Retention(RetentionPolicy.RUNTIME)` → `RUNTIME`). Named nowhere: a constructor call or reference (`new ArrayList<>()`, `super(…)`, `ArrayList::new` — the edge to the type says all the site wrote), a class literal (`Foo.class` is no member of Foo), a written type use, a supertype clause, and every edge to a corpus entity — its member is an entity, and the edge points at it. The member is part of the edge: `values.isEmpty() ? null : values.get(0)` is two invocations of `List`, where it was one. Measured on spring-petclinic: 723 of 1 164 edges to stubs named, 2 800 edges become 2 847 (42 sites split). A call to a member a corpus type INHERITS from a library one (`owners.save(owner)` on a Spring Data `JpaRepository`) has no declaring type in noClasspath; where the ancestor rule (the `ancestor-attributed` note) charges it to the one library ancestor, the edge names the member like any other (`save`, `saveAndFlush`): the five repository writes of spring-petclinic.

## The reference corpus

`fixtures/java/` is a small order-management corpus (13 files, ~250 lines) that exercises every extraction hazard, and the acceptance corpus for the extractor: the snapshot in `fixtures/java/expected/` is produced from that tree.

```bash
java -jar target/codegraph-java.jar --src ../../fixtures/java/src --out model.jsonl
```

**It does not compile, on purpose.** `javac` reports 12 errors, all in two files, and every one is `cannot find symbol` / `package does not exist` for a type the corpus deliberately never declares:

| Missing type | Where | Why it is missing |
|---|---|---|
| `com.megacorp.ledger.LedgerClient` | imported by `OrderService`, extended by `LedgerAdapter` | an external library that is not on the classpath — the ordinary legacy case |
| `com.acme.order.Invoice` | used by `OrderService.bill`, never imported | Spoon must *invent* this FQN from the enclosing package |
| `com.acme.order.adapter.AuditTrail` | used by `LedgerAdapter`, never imported | the same invention, in a *different* package, proving it follows the enclosing package |

What each file pins:

| File | Pins |
|---|---|
| `OrderService.java` | the id scheme's parameter-type rule (two `archive` overloads whose parameter types are `java.util.List` and `com.acme.order.legacy.List`); fabricated FQNs; member-level references into a stub type |
| `LedgerAdapter.java` | inheritance from an unresolvable external type, plus a second fabrication site in another package |
| `legacy/List.java` | recursion (`from == to`) and the simple-name collision partner |
| `Basket.java` | nested types invisible to `getAllTypes()`; an implicit default constructor with no valid source position; field read, write and compound assignment |
| `Order.java` | overloaded constructors with `this(…)`/`super(…)` delegation, and an access to an inherited field |
| `AbstractOrder.java` | `implements` between corpus types |
| `Discountable.java` | `interface extends interface` — an `inheritance` edge, not `interfaceImplementation` |
| `Money.java` | `record` implementing a corpus interface; the synthesised component field, accessor and canonical constructor |
| `Channel.java` | `enum` implementing a corpus interface; enum constants as `attribute` entities |
| `Audited.java` | the `annotation` kind, and an annotation use with an enum argument |
| `Notifications.java` | lambdas and an anonymous class — `TInvocable` without `TNamed`; members of an anonymous class |
| `Reporting.java` | three import forms (normal, on-demand, static); generic erasure, arrays, varargs |

Measured Spoon behaviour on this corpus (Spoon 11.5.0, `setNoClasspath(true)`, `setComplianceLevel(17)`, `setCommentEnabled(true)`):

- `getAllTypes()` returns 13 top-level types; `Basket.Line`, `Basket.Line.Discount` and `Basket.Cursor` are reachable only via `getNestedTypes()`.
- Exactly 4 references have `getTypeDeclaration() == null`: the three genuinely-missing types above and `<nulltype>`, Spoon's type for the `null` literal.
- 36 referenced types resolve, JDK types included — **resolvability is not corpus membership**, which is why the whitelist is the only membership test.
- 4 lambdas, 1 anonymous class, 9 implicit constructors with no valid position.

## Gotcha

Point `--src` at a single source root. A repository with several source roots for one package — main and test, or split across modules — confuses the resolver.
