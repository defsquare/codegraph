import type { TraitName } from "../names.js";
import type { Profile } from "../profile.js";

/**
 * Java profile (PLAN.md §5.1). Trait sets are per-kind rather than per-family:
 * an interface cannot implement, an enum/record/annotation cannot extend, so
 * those markers are absent from the kinds that cannot carry the corresponding
 * edges — the absence is profile information (METAMODEL.md §3.4).
 */
export const javaProfile: Profile = {
  lang: "java",

  kinds: {
    // To the JLS a package is a flat namespace, but the source tree nests them,
    // and Spoon models that structure. TChildOf is optional and, when present,
    // points at the nearest ANCESTOR package that itself holds corpus types —
    // walked structurally, never derived from the dotted name, so a pure
    // namespace prefix (`com`, `org.apache`) is never invented as a container.
    // Stub packages stay flat: their ancestry is not in the corpus.
    package: {
      required: ["TNamed", "TModule", "TWithChildren"],
      optional: ["TComment", "TChildOf"],
    },

    class: {
      required: [
        "TNamed",
        "TType",
        "TWithInheritances",
        "TWithImplements",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics"],
    },

    // `interface X extends Y, Z` is an inheritance edge between types; an
    // interface never implements.
    interface: {
      required: [
        "TNamed",
        "TType",
        "TWithInheritances",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics"],
    },

    enum: {
      required: [
        "TNamed",
        "TType",
        "TWithImplements",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics"],
    },

    record: {
      required: [
        "TNamed",
        "TType",
        "TWithImplements",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics"],
    },

    annotation: {
      required: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TMetrics"],
    },

    // TWithChildren: a method lexically contains its parameters and locals, and
    // they declare it as their parent. Both directions of §3.2 must be licensed
    // by the same profile or the model states a containment its own contract
    // does not allow.
    method: {
      required: [
        "TNamed",
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TTypedEntity",
        "TChildOf",
        "TSourceAnchor",
      ],
      // TWithValue on a METHOD is the annotation-element `default` — the one
      // place Java writes a value on something invocable. TWithReceiver (MM-8):
      // an instance method; a static one does not carry it.
      optional: ["TComment", "TMetrics", "TWithValue", "TWithReceiver"],
    },

    // No TNamed (a constructor has no own name) and no TTypedEntity (it has no
    // return type); the id's disambiguator is the signature.
    // `constructor` is the one kind name TypeScript will not contextually type
    // from an index signature (Object.prototype shadows it), hence `satisfies`.
    constructor: {
      required: [
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ] satisfies readonly TraitName[],
      // TWithReceiver (MM-8): a constructor initializes an instance.
      optional: ["TComment", "TMetrics", "TWithReceiver"] satisfies readonly TraitName[],
    },

    // Lambdas and anonymous classes: invocable but nameless; the id's
    // disambiguator is `(file, line, column)`.
    lambda: {
      required: [
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TTypedEntity", "TMetrics"],
    },

    // TWithValue: a `static final` compile-time constant's initializer (§1.6).
    // Optional and often absent — an initializer that is not constant carries
    // no value at all, which is not the same claim as an empty one.
    // TWithReceiver (MM-8): an instance field; a static field and an enum
    // constant do not carry it. Optional, so a model written before contract
    // 1.2.0 stays valid.
    attribute: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TWithValue", "TWithReceiver"],
    },

    parameter: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf"],
      optional: ["TSourceAnchor"],
    },

    localVariable: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf"],
      optional: ["TSourceAnchor"],
    },
  },

  // EdgeExtractor.java: a LinkedHashSet<Edge> over the record, and AccessKey for accesses.
  edgeMultiplicity: "set",
  edges: [
    "import",
    "inheritance",
    "interfaceImplementation",
    "invocation",
    "access",
    "reference",
    "annotationUse",
    "throws",
  ],

  notes: [
    "Measures (TMetrics, METAMODEL.md §3.8): `sloc` on every type and invocable — lines of its own span that are neither blank nor comment-only, counted by a scanner that knows string and text-block literals, so a `\"/*\"` in the source does not swallow the rest of the file. `cyclomatic` on invocables only: 1 + if / for / foreach / while / do / non-default case label / catch / ternary / short-circuit && and || / switch pattern guard. Purely syntactic, hence immune to the noClasspath resolution ceiling. A nested lambda or anonymous class does NOT contribute to its enclosing method: it is its own invocable and carries its own count. A type's complexity is therefore not stored — it is the sum over its members, which the consumer computes.",
    "A corpus is not a compilation unit. Spoon compiles every source root as a single JDT batch, so two Maven/Gradle modules that each declare the same fully-qualified name — legal, since neither module sees the other — collide as IProblem.DuplicateTypes. The extractor tolerates the collision rather than aborting (measured: one collision in a test helper aborted the extraction of a 4,972-file repository), but JDT keeps only the FIRST declaration it reached: the later file contributes no entity and no edge. Every dropped declaration is named on stderr, so a model of a multi-module corpus can legitimately be missing a type its sources contain.",
    "Spoon in noClasspath mode invents plausible fully-qualified names for unresolved types. Corpus membership is therefore decided by a whitelist of ids actually declared by the corpus (built in a first pass); anything else is emitted as an isStub entity. Never decide membership by package or name prefix — invented FQNs look exactly like real ones and a prefix filter would launder them into facts.",
    "Reflection is invisible: Class.forName, Method.invoke, proxies, Spring XML/annotation wiring, ServiceLoader/META-INF/services, and JNDI lookups produce no edge. The import/invocation graph of a reflection-heavy corpus is a lower bound.",
    "Lombok-generated members (getters, setters, @Builder, @Data constructors) are emitted with provenance \"generated\" when the expansion is visible to Spoon, and are missing entirely when it is not.",
    "An interface's `extends` list is emitted as inheritance edges between types; interfaceImplementation is reserved for a class/enum/record `implements` clause, always with provenance \"declared\".",
    "A `throws` edge is emitted per written `throw` statement whose static exception type resolves, anchored at the throw site — the evidence a guard clause (`if (x) throw new E(...)`) leaves in the model. A method's `throws` CLAUSE stays a plain reference edge: it declares propagation, not a failure exit of this body. A rethrow (`throw e;`) targets the caught variable's static type; a throw whose type Spoon cannot name is dropped and counted, like any unidentifiable target.",
    "Static and on-demand (`import x.y.*`) imports are folded to module-level import edges; the wildcard case names the package, not the individual types it brings in.",
    "Overloads are distinguished by the id's signature disambiguator, so an unresolved parameter type changes the id — a resolution failure shows up as a stub target, never as a merged entity.",
    "Java generics are erased in an id and in `declaredType`, which carries the raw type; type arguments are still emitted as reference edges from the declaring entity. What the source WROTE is `typeExpr` (MM-7, contract 1.2.0), on every field, parameter, local variable, method return, record component and explicitly typed lambda parameter: `List<Line>` a `named` List with its argument, `int` a `primitive`, `int[]` an `array` of one (a varargs parameter too, nested for `int[][]`), a type parameter `T` a `variable`. A wildcard (`? extends Order`, `?`), an intersection, an outer type's arguments (`Outer<A>.Inner`) and a type Spoon cannot name are `unevaluated`, with their source text (whitespace folded). None on what is not written: `var`, an implicitly typed lambda parameter, a `void` return, a constructor; a record's implicit members carry their component's written type. A `named` target is the same id `declaredType` and the edges use; one that no entity declares — not even a stub, since the type expression never makes one — is kept as `unevaluated` text, never as a fabricated id. Java writes no `nullable` (an annotation is not inferred into one), no `function` and no `union`.",
    "noClasspath resolution rate, measured (M2 audit): 100.0% on apache/commons-lang (263 files, 133478 type references, 0 unresolved) and 77.8% on spring-petclinic (30 files, 2189 references, 487 unresolved, all of them Spring and Jakarta types whose jars are absent). The rate is a property of the corpus's DEPENDENCY SURFACE, not of the extractor: commons-lang is self-contained and depends on nothing but the JDK, which resolves against the runner's own classpath. A jar that is not on the classpath cannot be resolved by any extractor, so a corpus with third-party dependencies has a structural ceiling well below 100% and a single cross-corpus target number is not meaningful. The stub discipline, not the resolution rate, is the property worth asserting.",
    "The resolution rate counts neither type variables nor `<nulltype>`: neither names anything that could have a declaration, so counting them measures the corpus's writing style. This is not cosmetic — `<nulltype>`, Spoon's static type for the `null` literal, was ALL 1466 of commons-lang's originally-reported unresolved references, making the headline number a function of how many `return null;` statements the corpus contains.",
    "In noClasspath Spoon promotes an unresolvable RECEIVER to a type in the enclosing package: `typeHint -> typeHint.with(...)` and `cm.setStatisticsEnabled(...)` produced stub classes named `typeHint` and `cm` inside the corpus's own package on spring-petclinic. They are correctly stubbed (membership is the declared-id whitelist), and they are why the whitelist exists — but the stub set of a real corpus therefore contains a tail of entities named after local variables, and a stub count is not a count of external types.",
    "A lambda whose functional interface is not on the classpath is a body ECJ never resolves, nested lambdas included: every call in it reaches Spoon with no declaring type and no parameter types (and its receivers become the stubs of the note above). Such calls used to be dropped, so `cm -> cm.createCache(\"vets\", cacheConfiguration())` on spring-petclinic left `cacheConfiguration()` with no caller. An UNQUALIFIED call there is now resolved by the language's own lookup — the innermost enclosing type with a method of that name, declared or inherited from a corpus type, then the one method whose arity accepts the call — and is `declared` when every type the lookup consulted has all its supertypes in the corpus, `derived` when one does not (a supertype outside the corpus may declare a same-arity overload, or the name itself). Still unresolved here: two overloads of the same arity, a name `java.lang.Object` declares (`toString`, `equals`…), `this.m()`, `Outer.this.m()`, `super.m()` and method references — the ancestor rule (the next note) may still charge such a call to a library type; a type-qualified call with arguments (`Util.f(x)`) folds to its type.",
    "A call to a method a corpus type inherits from a LIBRARY type has no declaring type Spoon can name without the jar, so it was dropped: on spring-petclinic `owners.save(owner)` on `OwnerRepository extends JpaRepository<Owner, Integer>` left no edge, while the reads the interface redeclares resolved. It is now an `invocation` (a `reference` outside every invocable) of the stub of the one library ancestor that could answer, naming the method, with provenance `derived` — an inference by elimination, counted `ancestor-attributed` in the run's summary — when: the receiver's type is WRITTEN in the corpus (a field, a parameter, a local not declared `var`), or is `this` (`Outer.this` looks in `Outer` alone), `super` (from the superclass, `Iface.super` from that interface: the class's own override is no evidence against it) or the implicit `this` of an unqualified call (every enclosing class looked through, JLS §15.12.1); a type written in the corpus — an anonymous class, a local class, an enum constant body — is walked like any corpus type, whatever its id, and is never a candidate, so `new LibCallback() { … helper(); }` in a class extending `LibBase` is ambiguous; no corpus type of that type's supertype closure declares a method of that name; no corpus type there carries a Lombok annotation (it has members no source writes: on apache/fineract 2 319 getters were charged to `Persistable` before this condition); and exactly ONE library type there could answer — one Spoon can see (the JDK) only for a name it has, `java.lang.Object` never. The target is the type the corpus WROTE, erased (`JpaRepository`, though `CrudRepository` really declares `save`: only the jar could tell). With two that could answer, the call stays dropped and is counted `ambiguous-ancestor`; with none, dropped as before. An unqualified call in a file with a static on-demand import (`import static org.mockito.Mockito.*`), or a single static import of that name, stays dropped: the import may bind it. Not covered: a read the corpus redeclares (already an edge to the corpus method), an interface with two library parents (ambiguous), a receiver whose type is not written (`var`, a call's result, an inferred lambda parameter, an array element), a method reference. A unit holding such a call has one fact more, so its explain prompt and fingerprint change and its stored insight is re-asked. Measured: spring-petclinic 891 → 896 edges (5 attributed, 0 ambiguous; with its tests 13, 0), BroadleafCommerce 383 attributed sites and 12 ambiguous, apache/fineract 313 and 1 103; no edge that existed before moved.",
    "An array type is not an entity, and neither is its component where a member is concerned. `xs.length` and `int[]::new` declare their member on `int[]` / `Money[]`; folding that up names the component and states a fact the source never wrote. Such facts are dropped, not degraded — the dependency on the component is already carried by the written type reference that mentions it.",
    "An anonymous class has exactly one id, the `#file:line:column` form pass 1 declared. Spoon names it `Outer$N`, which renders as a plausible nested-type id in the corpus's own package; a reference resolved through that name gives one declared class two ids and launders the second into a stub. Type references must be resolved to their declaration before being named.",
    "Spoon materializes the implicit constructor of an anonymous class with synthetic parameters named `$anonymousN`. They are emitted (implicit members are, deliberately, so that `new Foo()` does not dangle), so the model contains a handful of parameter entities nobody wrote, carrying no anchor of their own — 5 of 15338 entities on commons-lang.",
    "The metrics pass (`codegraph-metrics`, PLAN.md §18) joins big-code-analysis spaces to entities on their anchors. Spoon starts a declaration AFTER its annotations and tree-sitter AT them; the pass bridges the two when nothing but annotation lines lies between (a LEADING join — most of a Spring corpus). It measures nothing on a lambda (big-code-analysis opens no space for one and charges its cognitive, exits and ABC to the enclosing method), on an implicit constructor (anchored on its class) or on an annotation element (no body): those carry none of the pass's keys.",
    "MM-6 (an edge's `member`, contract 1.1.0): an edge to a stub names the member the site wrote, by its SIMPLE name — no parameter types, since an external method's erased types need a classpath and the extractor runs noClasspath. A method call on a stub type is an `invocation` naming the method (`lines.add(x)` → `add`, a static call through a static import included: `asList`); a method reference `Integer::parseInt` names `parseInt`; a field read or written is an `access` naming the field (`System.out` → `out`), and a read and a write of one field at one site stay one access with both flags; written outside every invocable (a field initializer, an annotation argument) the call or the field read degrades to a `reference` that keeps the name (`Logger.getLogger(…)` → `getLogger`, `@Retention(RetentionPolicy.RUNTIME)` → `RUNTIME`). Named nowhere: a constructor call or reference (`new ArrayList<>()`, `super(…)`, `ArrayList::new` — the edge to the type says all the site wrote), a class literal (`Foo.class` is no member of Foo), a written type use, a supertype clause, and every edge to a corpus entity — its member is an entity, and the edge points at it. The member is part of the edge: `values.isEmpty() ? null : values.get(0)` is two invocations of `List`, where it was one. Measured on spring-petclinic: 723 of 1 164 edges to stubs named, 2 800 edges become 2 847 (42 sites split). A call to a member a corpus type INHERITS from a library one (`owners.save(owner)` on a Spring Data `JpaRepository`) has no declaring type in noClasspath; where the ancestor rule (the `ancestor-attributed` note) charges it to the one library ancestor, the edge names the member like any other (`save`, `saveAndFlush`): the five repository writes of spring-petclinic.",
    "MM-7 and MM-8 (contract 1.2.0, emitted since M25b): the profile licenses `TWithReceiver`, optional, on `attribute`, `method` and `constructor`. It is carried by an instance field (a record component included), an instance method (abstract and default interface methods included, and an annotation element: it is read on an annotation instance, `audited.value()`) and every constructor; not by a static field or method, an enum constant, an interface or annotation-type field (implicitly static), a lambda or anonymous class, a parameter or a local variable. On those three kinds the absence of `TWithReceiver` means \"no receiver\", in a model whose header states contract 1.2.0 or later; a model written before carries the marker nowhere, and there its absence says nothing. An `access` to a corpus field with a receiver states `receiver`: `self` when reached through the accessor's own `this` — written, implied (`lines`), through `super.x`, or inherited — where \"own\" is the innermost type the access is written in, so a lambda's `this.x` is `self` (a lambda has no receiver of its own); `other` through any other expression (`order.lines`), including an inner, local or anonymous class reaching its OUTER instance (`lines` in `Basket.Cursor`, implied `Basket.this.lines`). Absent on an access to a static field or to a stub. A self and an other access at one site are two edges. Measured on spring-petclinic: 460 of 590 typed entities carry a `typeExpr` (400 `named`, 53 `primitive`, 5 `array`, 2 `variable` at the top; 5 `unevaluated` nodes, all `?`), 289 entities `TWithReceiver`, and of 371 accesses 183 are `self`, 46 `other` (mostly `@Nested` test classes reading their outer class's fields) and 142 state none.",
  ],

  lexicon: {
    // JLS 21 §3.9 (reserved keywords) and §3.10.3/§3.10.8 (the literals `true`, `false`, `null`).
    // `_` is a keyword too, with no letter to match. Contextual keywords (`record`, `var`,
    // `yield`, `sealed`, `permits`, `when`, the module words) are identifiers.
    keywords: [
      "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const",
      "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally",
      "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface",
      "long", "native", "new", "package", "private", "protected", "public", "return", "short",
      "static", "strictfp", "super", "switch", "synchronized", "this", "throw", "throws",
      "transient", "try", "void", "volatile", "while", "true", "false", "null",
    ],
    // `java.lang.Object`'s overrides, the entry point, and the
    // `Comparable`/`Iterable`/`Serializable` contracts.
    conventional: [
      "toString", "equals", "hashCode", "clone", "finalize", "main", "compareTo", "iterator",
      "hasNext", "valueOf", "serialVersionUID", "readObject", "writeObject", "readObjectNoData",
      "readResolve", "writeReplace",
    ],
    technical: [
      "annotation", "bean", "beans", "ejb", "jaxb", "jdbc", "jndi", "jpa", "pojo", "servlet",
    ],
    qualified: { package: "." },
  },
};
