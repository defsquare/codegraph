package dev.codegraph.spoon;

import dev.codegraph.spoon.model.Edge;
import dev.codegraph.spoon.model.Provenance;
import dev.codegraph.spoon.model.SourceAnchor;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Supplier;
import spoon.experimental.CtUnresolvedImport;
import spoon.reflect.CtModel;
import spoon.reflect.code.CtAbstractInvocation;
import spoon.reflect.code.CtAssignment;
import spoon.reflect.code.CtExecutableReferenceExpression;
import spoon.reflect.code.CtFieldAccess;
import spoon.reflect.code.CtFieldWrite;
import spoon.reflect.code.CtInvocation;
import spoon.reflect.code.CtLambda;
import spoon.reflect.code.CtLocalVariable;
import spoon.reflect.code.CtNewClass;
import spoon.reflect.code.CtOperatorAssignment;
import spoon.reflect.code.CtExpression;
import spoon.reflect.code.CtSuperAccess;
import spoon.reflect.code.CtThisAccess;
import spoon.reflect.code.CtThrow;
import spoon.reflect.code.CtUnaryOperator;
import spoon.reflect.code.UnaryOperatorKind;
import spoon.reflect.declaration.CtAnnotation;
import spoon.reflect.declaration.CtAnnotationType;
import spoon.reflect.declaration.CtClass;
import spoon.reflect.declaration.CtCompilationUnit;
import spoon.reflect.declaration.CtConstructor;
import spoon.reflect.declaration.CtElement;
import spoon.reflect.declaration.CtEnum;
import spoon.reflect.declaration.CtExecutable;
import spoon.reflect.declaration.CtField;
import spoon.reflect.declaration.CtImport;
import spoon.reflect.declaration.CtInterface;
import spoon.reflect.declaration.CtMethod;
import spoon.reflect.declaration.CtPackage;
import spoon.reflect.declaration.CtRecord;
import spoon.reflect.declaration.CtParameter;
import spoon.reflect.declaration.CtType;
import spoon.reflect.declaration.CtTypeParameter;
import spoon.reflect.reference.CtArrayTypeReference;
import spoon.reflect.reference.CtExecutableReference;
import spoon.reflect.reference.CtFieldReference;
import spoon.reflect.reference.CtPackageReference;
import spoon.reflect.reference.CtTypeMemberWildcardImportReference;
import spoon.reflect.reference.CtTypeParameterReference;
import spoon.reflect.reference.CtTypeReference;
import spoon.reflect.reference.CtWildcardReference;
import spoon.reflect.visitor.filter.TypeFilter;

/**
 * PASS 3 — every relation the corpus states, in the outgoing direction only.
 *
 * <p>The Java profile licenses six edge kinds and {@link Edge} has a factory for
 * each: {@code import}, {@code inheritance}, {@code interfaceImplementation},
 * {@code invocation}, {@code access} (with {@code isRead}/{@code isWrite}) and
 * {@code reference}. Inverse views are never emitted — the analyzer derives them.
 *
 * <p>Rules this pass holds to:
 * <ul>
 *   <li><b>Provenance is a claim about knowledge, not a formality.</b>
 *       {@code declared} means the source says so (an {@code implements} clause,
 *       a call whose target resolved). An inference is {@code derived}; an
 *       uncertain dispatch is {@code dynamic-candidate} and carries
 *       {@code candidates}. Lombok-visible members are {@code generated}.
 *   <li><b>Every edge needs an anchor.</b> Use {@link Anchors#orEnclosing} when
 *       the element itself has no valid position; if nothing up the chain has
 *       one, drop the fact rather than invent evidence.
 *   <li><b>Self-edges are dropped</b> ({@code from == to}, METAMODEL.md §4).
 *       Recursion is legal Java, so this is a filter, not an error — {@code Main}
 *       drops them and reports the count, but dropping them here is better.
 *   <li><b>DECISION — edges to members of external types target the declaring
 *       type's stub id.</b> A stub is a TType entity (METAMODEL.md §6); a
 *       degraded {@code method} stub is not representable, since only TType
 *       stubs are exempt from the profile's required-trait rule. So an
 *       invocation of {@code java.util.List.add} becomes an edge to the stub
 *       {@code java:java.util/List}: the type-level dependency survives (that is
 *       what analyses fold to anyway) and no fabricated member entity claims to
 *       exist. Whether the target type is external is decided by
 *       {@link CorpusWhitelist#declares}, never by a package prefix.
 *   <li><b>MM-6 — such an edge names the member the site wrote.</b> A method
 *       call, a method reference and a field read or written on a stub carry
 *       {@code member}: the simple name ({@code add}, {@code out}), on the
 *       invocation, the access, or the reference a field initializer degrades
 *       to. A constructor call names none. An edge to a corpus entity never
 *       does: the member is an entity there, and the edge points at it.
 * </ul>
 *
 * <p><b>Every id this pass emits — {@code from}, {@code to} and every candidate —
 * is either whitelisted or a plain type id.</b> Pass 4 turns whatever pass 3
 * referenced but pass 2 did not declare into a {@code TType} stub, so pointing an
 * edge at a member id nobody declares does not produce a dangling reference: it
 * produces a fabricated {@code class} entity named {@code bill(Order)}. That is
 * why an unresolved member is folded up to its declaring type instead
 * ({@link #targetOf}), and why {@code from} is resolved by walking outward to the
 * nearest ancestor the whitelist actually declares ({@link #ownerOf}).
 *
 * <p>Facts this pass deliberately does not state, each because the alternative
 * would be a fabrication:
 * <ul>
 *   <li><b>Implicit elements.</b> Spoon materializes {@code super()} calls,
 *       {@code this} accesses and default constructors that nobody wrote; they
 *       carry no position. They are skipped unless they are a visible Lombok
 *       expansion, which is the one case where an unwritten member is a real
 *       member — those become {@link Provenance#GENERATED}.
 *   <li><b>Inferred expression types.</b> Every Spoon expression carries a type
 *       reference (the {@code int} of {@code x += 2}), indistinguishable in the
 *       tree from a written one except by its lack of a source position. A
 *       {@code reference} edge is claimed only for a type reference that has
 *       one — evidence is the criterion.
 *   <li><b>Unidentifiable targets.</b> A call whose declaring type Spoon cannot
 *       name at all yields {@code java:&lt;unnamed&gt;/&lt;unknown&gt;}; an edge there
 *       would create one junk node that every unresolved call in the corpus
 *       points at, silently inflating coupling metrics. Dropped and counted
 *       ({@link #droppedUnidentifiedTargets()}) — except an unqualified call in
 *       a lambda ECJ could not type, which {@link UnboundCallLookup} names by
 *       the language's own lookup when exactly one corpus method fits, and a
 *       call to a method inherited from a library type, which
 *       {@link AncestorCallLookup} charges to the one library ancestor that could
 *       answer ({@code derived}; with two, dropped and counted apart).
 * </ul>
 */
public final class EdgeExtractor {

  /**
   * What {@link EntityIds#forTypeReference} produces for a type it cannot name.
   * An edge to it states nothing, so such edges are dropped (and counted).
   */
  static final String UNKNOWN_TYPE_ID = EntityIds.PREFIX + EntityIds.UNNAMED_PACKAGE + "/<unknown>";

  private static final String LOMBOK_PACKAGE_PREFIX = "lombok.";

  /**
   * Total order. {@link Edge#DETERMINISTIC_ORDER} is the contract's order; the
   * tie-breakers exist so that no pair of emitted edges can be left to Spoon's
   * traversal order, which is set-backed in places (imports come out shuffled).
   */
  private static final Comparator<Edge> TOTAL_ORDER =
      Edge.DETERMINISTIC_ORDER
          .thenComparing(e -> e.candidates() == null ? "" : String.join(",", e.candidates()))
          .thenComparing(e -> String.valueOf(e.isRead()))
          .thenComparing(e -> String.valueOf(e.isWrite()))
          .thenComparing(e -> String.valueOf(e.receiver()));

  /** Spoon expressions → values (§1.6); stateless apart from its evaluator. */
  private final Literals literals = new Literals();

  private final CorpusWhitelist whitelist;
  private final Anchors anchors;

  /** Unqualified calls in a body ECJ never resolved; membership is the whitelist's answer. */
  private final UnboundCallLookup unboundCalls;

  /** Calls to a method a corpus type inherits from its one library ancestor. */
  private final AncestorCallLookup ancestorCalls;

  // Per-run state, reset by every extract() call.
  private final Set<Edge> edges = new LinkedHashSet<>();
  private final Map<AccessKey, boolean[]> accesses = new LinkedHashMap<>();
  private final Map<String, Set<String>> directSubtypes = new TreeMap<>();
  private final Map<String, Set<String>> transitiveSubtypes = new TreeMap<>();
  private int droppedSelfReferences;
  private int droppedUnidentifiedTargets;
  private int droppedUnanchoredFacts;
  private int ancestorAttributedCalls;
  private int ambiguousAncestorCalls;

  public EdgeExtractor(CorpusWhitelist whitelist, Anchors anchors) {
    this.whitelist = whitelist;
    this.anchors = anchors;
    this.unboundCalls =
        new UnboundCallLookup(reference -> typeIdOfReference(reference).filter(whitelist::declares).isPresent());
    this.ancestorCalls =
        new AncestorCallLookup(
            reference -> typeIdOfReference(reference).filter(id -> !UNKNOWN_TYPE_ID.equals(id)), whitelist::declares);
  }

  public CorpusWhitelist whitelist() {
    return whitelist;
  }

  public Anchors anchors() {
    return anchors;
  }

  /**
   * PASS 3. The ids this pass targets are what pass 4 turns into stubs, so a
   * target invented here becomes a stub entity that should not exist.
   */
  public List<Edge> extract(CtModel model) {
    return extract(model, Progress.none());
  }

  /**
   * PASS 3, reporting one step per emitter. The unit is the emitter, not the
   * edge: each one sweeps the whole model with its own filter, and there is no
   * count of what it will find until it has found it.
   */
  public List<Edge> extract(CtModel model, Progress progress) {
    reset();
    List<DeclaredType> types = corpusTypes(model);
    indexSubtypes(types);

    try (Progress.Phase phase = progress.phase("edges", EMITTERS, "relation kinds")) {
      emit(phase, "imports", () -> emitImports(types));
      emit(phase, "supertypes", () -> emitSupertypes(types));
      emit(phase, "invocations", () -> emitInvocations(model));
      emit(phase, "method refs", () -> emitMethodReferences(model));
      emit(phase, "accesses", () -> emitAccesses(model));
      emit(phase, "annotations", () -> emitAnnotations(model));
      emit(phase, "throw sites", () -> emitThrows(model));
      emit(phase, "type refs", () -> emitTypeReferences(model));
    }

    return assemble();
  }

  /** Kept beside the emitter calls above: the two must agree or the bar lies. */
  private static final int EMITTERS = 8;

  private static void emit(Progress.Phase phase, String what, Runnable emitter) {
    phase.detail(what);
    emitter.run();
    phase.step();
  }

  // -------------------------------------------------------------- statistics

  /** Recursion and self-referencing declarations, dropped per METAMODEL.md §4. */
  public int droppedSelfReferences() {
    return droppedSelfReferences;
  }

  /** Facts whose target Spoon could not name at all — see the class javadoc. */
  public int droppedUnidentifiedTargets() {
    return droppedUnidentifiedTargets;
  }

  /** Facts dropped for lack of evidence: nothing up the tree carried a position. */
  public int droppedUnanchoredFacts() {
    return droppedUnanchoredFacts;
  }

  /** Call sites charged to the one library ancestor that could answer ({@code derived}). */
  public int ancestorAttributedCalls() {
    return ancestorAttributedCalls;
  }

  /** Call sites dropped because two library ancestors could answer; not in {@link #droppedUnidentifiedTargets()}. */
  public int ambiguousAncestorCalls() {
    return ambiguousAncestorCalls;
  }

  // ------------------------------------------------------------------ import

  /**
   * Module → module, the layer that is comparable across languages
   * (CLAUDE.md invariant 9). {@code from} is the file's own package, which the
   * corpus declares by containing the file — it is emitted whether or not the
   * whitelist happens to list packages, because losing the import layer to a
   * pass-1 omission would be worse than a stub package node.
   */
  private void emitImports(List<DeclaredType> types) {
    Set<CtCompilationUnit> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (DeclaredType declared : types) {
      if (!declared.type().isTopLevel()) {
        continue;
      }
      CtCompilationUnit unit = compilationUnitOf(declared.type());
      if (unit == null || !seen.add(unit)) {
        continue;
      }
      String from = EntityIds.forPackage(unit.getDeclaredPackage());
      for (CtImport statement : unit.getImports()) {
        emitImport(from, statement);
      }
    }
  }

  private void emitImport(String from, CtImport statement) {
    if (statement == null || statement.isImplicit()) {
      return;
    }
    Optional<SourceAnchor> anchor = anchors.orEnclosing(statement);
    if (anchor.isEmpty()) {
      droppedUnanchoredFacts++;
      return;
    }
    importTarget(statement).ifPresent(target -> add(Edge.importEdge(from, target.id(), target.provenance(), anchor.get())));
  }

  /**
   * The package an import statement points at.
   *
   * <p>Spoon resolves an import only when the imported type is on the classpath
   * or in the corpus; everything else — i.e. every third-party dependency in a
   * noClasspath run — arrives as a {@link CtUnresolvedImport} with a null
   * reference and only its source text. Splitting that text at the last segment
   * recovers the package for {@code a.b.C}, but {@code a.b.Outer.Inner} splits
   * one segment too late, so the package boundary is inferred, not read: those
   * edges are {@code derived}, and only the resolved ones are {@code declared}.
   */
  private Optional<ImportTarget> importTarget(CtImport statement) {
    if (statement instanceof CtUnresolvedImport unresolved) {
      return unresolvedImportTarget(unresolved);
    }
    return switch (statement.getImportKind()) {
      case TYPE ->
          statement.getReference() instanceof CtTypeReference<?> type
              ? packageOfType(type).map(id -> new ImportTarget(id, Provenance.DECLARED))
              : Optional.empty();
      case ALL_TYPES ->
          statement.getReference() instanceof CtPackageReference pkg
              ? Optional.of(new ImportTarget(EntityIds.forPackageName(pkg.getQualifiedName()), Provenance.DECLARED))
              : Optional.empty();
      case METHOD ->
          statement.getReference() instanceof CtExecutableReference<?> executable
              ? packageOfType(executable.getDeclaringType()).map(id -> new ImportTarget(id, Provenance.DECLARED))
              : Optional.empty();
      case FIELD ->
          statement.getReference() instanceof CtFieldReference<?> field
              ? packageOfType(field.getDeclaringType()).map(id -> new ImportTarget(id, Provenance.DECLARED))
              : Optional.empty();
      case ALL_STATIC_MEMBERS ->
          statement.getReference() instanceof CtTypeMemberWildcardImportReference wildcard
              ? packageOfType(wildcard.getTypeReference()).map(id -> new ImportTarget(id, Provenance.DECLARED))
              : Optional.empty();
      // UNRESOLVED is handled above; anything else Spoon may add is not a
      // module-level dependency this extractor knows how to state.
      default -> Optional.empty();
    };
  }

  private Optional<ImportTarget> unresolvedImportTarget(CtUnresolvedImport statement) {
    String text = statement.getUnresolvedReference();
    if (text == null || text.isBlank()) {
      return Optional.empty();
    }
    String name = text.trim();
    boolean onDemand = name.endsWith(".*");
    if (onDemand) {
      name = name.substring(0, name.length() - 2);
    }
    // static single-member imports name a member of a type of a package: two
    // segments to drop; a static on-demand import and a plain type import, one.
    int drop = statement.isStatic() ? (onDemand ? 1 : 2) : (onDemand ? 0 : 1);
    List<String> segments = new ArrayList<>(List.of(name.split("\\.")));
    if (segments.size() <= drop) {
      return Optional.empty();
    }
    String packageName = String.join(".", segments.subList(0, segments.size() - drop));
    if (packageName.isBlank()) {
      return Optional.empty();
    }
    return Optional.of(new ImportTarget(EntityIds.forPackageName(packageName), Provenance.DERIVED));
  }

  private Optional<String> packageOfType(CtTypeReference<?> type) {
    if (type == null) {
      return Optional.empty();
    }
    return safe(() -> EntityIds.forTypeReference(type))
        .filter(id -> !UNKNOWN_TYPE_ID.equals(id))
        .map(EntityIds::packageIdOfTypeId);
  }

  // --------------------------------------------- inheritance / implementation

  /**
   * {@code extends} and {@code implements}, keyed off the kind rather than a
   * class/interface family: an interface's {@code extends} list is inheritance
   * between types, a class/enum/record's {@code implements} list is
   * interfaceImplementation (the Java profile's note, and the reason
   * {@code interface} carries no TWithImplements).
   *
   * <p>An anonymous class states its supertype through {@code new X() {…}}, but
   * its entity kind is {@code lambda}, which carries neither TWithInheritances
   * nor TWithImplements — the marker traits announce the edges an entity may
   * have. So its supertype is recorded as a {@code reference}, which every kind
   * may carry, rather than as an inheritance claim the profile does not license.
   */
  private void emitSupertypes(List<DeclaredType> types) {
    for (DeclaredType declared : types) {
      CtType<?> type = declared.type();
      String from = declared.id();
      boolean anonymous = isAnonymous(type);

      CtTypeReference<?> superclass = type.getSuperclass();
      if (superclass != null && (!superclass.isImplicit() || anonymous) && declaresItsSuperclass(type)) {
        supertypeId(superclass)
            .ifPresent(
                to ->
                    supertypeAnchor(superclass, type)
                        .ifPresent(
                            anchor ->
                                add(
                                    anonymous
                                        ? Edge.reference(from, to, Provenance.DECLARED, anchor)
                                        : Edge.inheritance(from, to, Provenance.DECLARED, anchor))));
      }

      for (CtTypeReference<?> implemented : type.getSuperInterfaces()) {
        // An anonymous class has no written header, so Spoon marks the supertype
        // it gets from `new Runnable() {…}` implicit — but that supertype IS
        // written, at the instantiation, and it is the only thing that says what
        // the class is.
        if (implemented == null
            || (implemented.isImplicit() && !anonymous)
            || type instanceof CtAnnotationType<?>) {
          continue;
        }
        supertypeId(implemented)
            .ifPresent(
                to ->
                    supertypeAnchor(implemented, type)
                        .ifPresent(
                            anchor -> {
                              if (anonymous) {
                                add(Edge.reference(from, to, Provenance.DECLARED, anchor));
                              } else if (type instanceof CtInterface<?>) {
                                add(Edge.inheritance(from, to, Provenance.DECLARED, anchor));
                              } else {
                                add(Edge.interfaceImplementation(from, to, Provenance.DECLARED, anchor));
                              }
                            }));
      }
    }
  }

  /**
   * An enum's {@code java.lang.Enum} superclass and a record's
   * {@code java.lang.Record} are supplied by the language, not written by the
   * author — Spoon reports them at the declaration's own position, so only the
   * kind tells them apart from a real {@code extends}. The Java profile agrees:
   * {@code enum} and {@code record} carry no TWithInheritances, and an
   * {@code annotation} carries neither marker.
   */
  private static boolean declaresItsSuperclass(CtType<?> type) {
    return !(type instanceof CtEnum<?>)
        && !(type instanceof CtRecord)
        && !(type instanceof CtAnnotationType<?>);
  }

  private Optional<String> supertypeId(CtTypeReference<?> reference) {
    return safe(() -> EntityIds.forTypeReference(reference)).filter(id -> !UNKNOWN_TYPE_ID.equals(id));
  }

  /** The extends/implements clause when it has a position, else the declaration. */
  private Optional<SourceAnchor> supertypeAnchor(CtTypeReference<?> reference, CtType<?> type) {
    Optional<SourceAnchor> anchor = anchors.of(reference).or(() -> anchors.orEnclosing(type));
    if (anchor.isEmpty()) {
      droppedUnanchoredFacts++;
    }
    return anchor;
  }

  // -------------------------------------------------------------- invocation

  private void emitInvocations(CtModel model) {
    for (CtAbstractInvocation<?> invocation :
        model.getElements(new TypeFilter<CtAbstractInvocation<?>>(CtAbstractInvocation.class))) {
      CtElement site = invocation;
      Optional<Provenance> provenance = provenanceOf(site);
      if (provenance.isEmpty()) {
        continue;
      }
      CtClass<?> anonymous =
          invocation instanceof CtNewClass<?> newClass ? newClass.getAnonymousClass() : null;
      if (anonymous != null) {
        emitAnonymousInstantiation(site, anonymous, provenance.get());
        continue;
      }
      Optional<UnboundCallLookup.Resolution> unbound =
          invocation instanceof CtInvocation<?> call ? unboundCalls.resolve(call) : Optional.empty();
      if (unbound.isPresent()) {
        emitUnboundCall(site, unbound.get(), provenance.get());
        continue;
      }
      Optional<AncestorCallLookup.Outcome> inherited =
          invocation instanceof CtInvocation<?> call ? ancestorCalls.resolve(call) : Optional.empty();
      if (inherited.isPresent()) {
        emitInheritedCall(site, invocation.getExecutable(), inherited.get());
        continue;
      }
      emitCall(site, invocation.getExecutable(), provenance.get());
    }
  }

  /**
   * A call with no declaring type, decided by {@link AncestorCallLookup}: the one
   * library ancestor's stub, naming the method, {@code derived} — or, with two
   * that could answer, dropped and counted apart. Only ever a drop turned into an
   * edge: a call with no declaring type had no edge before.
   */
  private void emitInheritedCall(
      CtElement site, CtExecutableReference<?> executable, AncestorCallLookup.Outcome outcome) {
    if (outcome instanceof AncestorCallLookup.Outcome.Ambiguous) {
      ambiguousAncestorCalls++;
      return;
    }
    String typeId = ((AncestorCallLookup.Outcome.Attributed) outcome).typeId();
    Optional<SourceAnchor> anchor = anchorOf(site);
    Optional<Owner> owner = invocableOwnerOf(site);
    if (anchor.isEmpty() || owner.isEmpty()) {
      return;
    }
    ancestorAttributedCalls++;
    emitTypeLevelCall(
        owner.get(), typeId, stubMember(typeId, executable.getSimpleName()), Provenance.DERIVED, anchor.get());
  }

  /**
   * An unqualified call ECJ never bound, resolved by {@link UnboundCallLookup} to
   * the corpus method it names — under the id pass 2 declared for it. A lookup
   * that could not see every member is an inference, and the edge says so.
   */
  private void emitUnboundCall(CtElement site, UnboundCallLookup.Resolution resolution, Provenance provenance) {
    CtMethod<?> method = resolution.method();
    Optional<String> type = typeIdOf(method.getDeclaringType());
    Optional<String> member = type.flatMap(owner -> safe(() -> EntityIds.forMethodIn(owner, method)));
    if (member.isEmpty()) {
      droppedUnidentifiedTargets++;
      return;
    }
    Target target = new Target(member.get(), type.get(), method.getSimpleName());
    emitCallTo(
        site,
        target,
        () -> candidatesFor(method, target),
        resolution.complete() ? provenance : Provenance.DERIVED);
  }

  /** {@code Foo::bar} names a call site as surely as {@code foo.bar()} does. */
  private void emitMethodReferences(CtModel model) {
    for (CtExecutableReferenceExpression<?, ?> expression :
        model.getElements(
            new TypeFilter<CtExecutableReferenceExpression<?, ?>>(CtExecutableReferenceExpression.class))) {
      provenanceOf(expression)
          .ifPresent(provenance -> emitCall(expression, expression.getExecutable(), provenance));
    }
  }

  private void emitCall(CtElement site, CtExecutableReference<?> executable, Provenance provenance) {
    if (executable == null) {
      return;
    }
    Optional<Target> target = targetOf(executable);
    if (target.isEmpty()) {
      droppedUnidentifiedTargets++;
      return;
    }
    emitCallTo(site, target.get(), () -> candidatesFor(executable, target.get()), provenance);
  }

  private void emitCallTo(
      CtElement site, Target target, Supplier<List<String>> dispatchCandidates, Provenance provenance) {
    Optional<SourceAnchor> anchor = anchorOf(site);
    if (anchor.isEmpty()) {
      return;
    }
    Optional<Owner> owner = invocableOwnerOf(site);
    if (owner.isEmpty()) {
      return;
    }

    String member = target.memberId();
    if (!whitelist.declares(member)) {
      // The member is external (or was never resolved): fold the fact up to its
      // declaring type, the only granularity a stub can honestly represent —
      // naming the member the site wrote when that type is a stub (MM-6).
      emitTypeLevelCall(
          owner.get(), target.typeId(), stubMember(target.typeId(), target.simpleName()), provenance, anchor.get());
      return;
    }
    if (owner.get().kind() != OwnerKind.INVOCABLE) {
      // A corpus member, so a corpus type: its member is an entity, never a name.
      emitTypeLevelCall(owner.get(), target.typeId(), null, provenance, anchor.get());
      return;
    }

    List<String> candidates = dispatchCandidates.get();
    Provenance effective = candidates.isEmpty() ? provenance : Provenance.DYNAMIC_CANDIDATE;
    add(Edge.invocation(owner.get().id(), member, effective, anchor.get(), candidates));
  }

  /**
   * A call whose target member is not a corpus entity, or that is written
   * outside any invocable (a field initializer, a static block): the dependency
   * on the type is the part that is still true, and {@code reference} is the
   * kind that states exactly that. {@code member} is what {@link #stubMember}
   * answered: the method's simple name when the type is a stub, else null.
   */
  private void emitTypeLevelCall(
      Owner owner, String typeId, String member, Provenance provenance, SourceAnchor anchor) {
    if (UNKNOWN_TYPE_ID.equals(typeId)) {
      droppedUnidentifiedTargets++;
      return;
    }
    if (owner.kind() == OwnerKind.INVOCABLE) {
      add(Edge.invocation(owner.id(), typeId, provenance, anchor, List.of()).naming(member));
    } else {
      add(Edge.reference(owner.id(), typeId, provenance, anchor).naming(member));
    }
  }

  /**
   * MM-6: the member an edge to {@code typeId} names — {@code simpleName} when
   * the type is a stub (pass 4 stubs exactly the ids the whitelist does not
   * declare), null when it is a corpus type, whose members are entities. The
   * simple name, never a signature: an external method's erased parameter
   * types need a classpath, and this extractor runs noClasspath.
   */
  private String stubMember(String typeId, String simpleName) {
    if (simpleName == null || simpleName.isBlank() || whitelist.declares(typeId)) {
      return null;
    }
    return simpleName;
  }

  /** {@code new Runnable() {…}} instantiates the anonymous class, which is an entity. */
  private void emitAnonymousInstantiation(CtElement site, CtClass<?> anonymous, Provenance provenance) {
    Optional<String> target = typeIdOf(anonymous).filter(whitelist::declares);
    if (target.isEmpty()) {
      // Its supertype reference already carries the dependency; inventing an id
      // for a class pass 2 did not declare would fabricate a stub.
      return;
    }
    Optional<SourceAnchor> anchor = anchorOf(site);
    Optional<Owner> owner = invocableOwnerOf(site);
    if (anchor.isEmpty() || owner.isEmpty() || owner.get().kind() != OwnerKind.INVOCABLE) {
      return;
    }
    add(Edge.invocation(owner.get().id(), target.get(), provenance, anchor.get(), List.of()));
  }

  /**
   * The corpus-declared overrides of the call's target.
   *
   * <p>METAMODEL.md §4: {@code candidates} is non-empty iff resolution was
   * ambiguous. Dispatch is ambiguous exactly when the corpus declares an
   * override of the target signature in a subtype — the static target then names
   * one of several bodies that may run. Constructors and static calls are never
   * dispatched, and a {@code private} or {@code final} method cannot be
   * overridden, so those resolve to one executable and carry no candidates.
   */
  private List<String> candidatesFor(CtExecutableReference<?> executable, Target target) {
    if (executable.isConstructor() || executable.isStatic()) {
      return List.of();
    }
    return candidatesFor(safeDeclaration(executable), target);
  }

  /** The same, from the declaration itself — what an unbound call resolves to. */
  private List<String> candidatesFor(CtExecutable<?> declaration, Target target) {
    if (declaration instanceof CtMethod<?> method
        && (method.isPrivate() || method.isFinal() || method.isStatic())) {
      return List.of();
    }
    String signature = memberSuffix(target);
    if (signature == null) {
      return List.of();
    }
    Set<String> overrides = new TreeSet<>();
    for (String subtype : subtypesOf(target.typeId())) {
      String candidate = subtype + "." + signature;
      if (whitelist.declares(candidate)) {
        overrides.add(candidate);
      }
    }
    if (overrides.isEmpty()) {
      return List.of();
    }
    // The static target itself is a candidate unless it is known to be abstract:
    // an abstract declaration is a name, never a body that runs.
    boolean abstractTarget = declaration instanceof CtMethod<?> method && method.isAbstract();
    if (!abstractTarget) {
      overrides.add(target.memberId());
    }
    return List.copyOf(overrides);
  }

  /** {@code java:p/T.bill(p.Order)} minus its owner type: {@code bill(p.Order)}. */
  private static String memberSuffix(Target target) {
    String prefix = target.typeId() + ".";
    return target.memberId().startsWith(prefix) ? target.memberId().substring(prefix.length()) : null;
  }

  // ------------------------------------------------------------------ access

  private void emitAccesses(CtModel model) {
    for (CtFieldAccess<?> access :
        model.getElements(new TypeFilter<CtFieldAccess<?>>(CtFieldAccess.class))) {
      Optional<Provenance> provenance = provenanceOf(access);
      if (provenance.isEmpty()) {
        continue;
      }
      CtFieldReference<?> field = access.getVariable();
      if (field == null) {
        continue;
      }
      if (isArrayOwned(field.getDeclaringType())) {
        // `xs.length`: the field belongs to the array type, not to its component.
        // Attributing it to the component invented an access on `java.lang.String`
        // and a stub class named `boolean` (measured on commons-lang: 426 edges).
        droppedUnidentifiedTargets++;
        continue;
      }
      Optional<String> ownerType = typeIdOfReference(field.getDeclaringType());
      Optional<String> member =
          ownerType.flatMap(owner -> safe(() -> EntityIds.forFieldReferenceIn(owner, field)));
      if (member.isEmpty()) {
        droppedUnidentifiedTargets++;
        continue;
      }
      Optional<SourceAnchor> anchor = anchorOf(access);
      Optional<Owner> owner = invocableOwnerOf(access);
      if (anchor.isEmpty() || owner.isEmpty()) {
        continue;
      }

      boolean write = access instanceof CtFieldWrite<?>;
      boolean read = !write || readsWhileWriting(access);
      if (!whitelist.declares(member.get()) || owner.get().kind() != OwnerKind.INVOCABLE) {
        // Same rule as calls: an external field folds up to its declaring type,
        // where a stub can exist; an access outside any invocable is a reference.
        // On a stub the field's simple name is kept (MM-6): `System.out`. A
        // class literal `Foo.class` reaches here as a read of a field named
        // `class`; it is no member of Foo, so it names none — `class` is a
        // keyword, so no real field carries that name.
        String typeId = ownerType.orElse(UNKNOWN_TYPE_ID);
        String name =
            stubMember(typeId, safe(field::getSimpleName).filter(n -> !n.equals("class")).orElse(null));
        if (UNKNOWN_TYPE_ID.equals(typeId)) {
          droppedUnidentifiedTargets++;
        } else if (owner.get().kind() == OwnerKind.INVOCABLE) {
          addAccess(owner.get().id(), typeId, name, null, provenance.get(), anchor.get(), read, write);
        } else {
          add(Edge.reference(owner.get().id(), typeId, provenance.get(), anchor.get()).naming(name));
        }
        continue;
      }
      addAccess(
          owner.get().id(), member.get(), null, receiverOf(access, field), provenance.get(), anchor.get(), read, write);
    }
  }

  /**
   * MM-8: {@code self} when the field is reached through the accessor's own
   * {@code this} — written, implied, or {@code super.x} — and {@code other}
   * through any other expression; null when the field has no receiver.
   *
   * <p>"Own" is the innermost type the access is written in, anonymous classes
   * included. A lambda is no type, so its {@code this.x} is its enclosing
   * method's ({@code self}); an inner or anonymous class reaching a field of
   * its OUTER instance ({@code lines} in {@code Basket.Cursor}, implied
   * {@code Basket.this.lines}) goes through another object: {@code other}.
   */
  private static String receiverOf(CtFieldAccess<?> access, CtFieldReference<?> field) {
    CtField<?> declaration;
    try {
      declaration = field.getFieldDeclaration();
    } catch (RuntimeException e) {
      return null;
    }
    if (!Receivers.of(declaration)) {
      return null;
    }
    CtExpression<?> target = access.getTarget();
    if (target instanceof CtSuperAccess<?>) {
      return Edge.SELF;
    }
    if (target instanceof CtThisAccess<?> self) {
      CtType<?> own = access.getParent(CtType.class);
      CtTypeReference<?> through = self.getType();
      if (own == null || through == null) {
        return null;
      }
      CtType<?> reached = safeTypeDeclaration(through);
      if (reached != null) {
        return reached == own ? Edge.SELF : Edge.OTHER;
      }
      return through.getQualifiedName().equals(own.getQualifiedName()) ? Edge.SELF : Edge.OTHER;
    }
    // No target at all is a tree Spoon could not complete: say nothing.
    return target == null ? null : Edge.OTHER;
  }

  /** {@code x += 1} and {@code x++} read the field they write; {@code x = 1} does not. */
  private static boolean readsWhileWriting(CtFieldAccess<?> access) {
    CtElement parent = parentOf(access);
    if (parent instanceof CtOperatorAssignment<?, ?> assignment) {
      return assignment.getAssigned() == access;
    }
    if (parent instanceof CtUnaryOperator<?> unary) {
      UnaryOperatorKind kind = unary.getKind();
      return kind == UnaryOperatorKind.PREINC
          || kind == UnaryOperatorKind.PREDEC
          || kind == UnaryOperatorKind.POSTINC
          || kind == UnaryOperatorKind.POSTDEC;
    }
    if (parent instanceof CtAssignment<?, ?> assignment) {
      return assignment.getAssigned() != access;
    }
    return true;
  }

  // --------------------------------------------------------------- reference

  /**
   * Annotations are type usages whose type reference carries no position of its
   * own (measured), so they are read from the annotation element instead of the
   * written-reference walk, which would drop them.
   */
  private void emitAnnotations(CtModel model) {
    for (CtAnnotation<?> annotation :
        model.getElements(new TypeFilter<CtAnnotation<?>>(CtAnnotation.class))) {
      Optional<Provenance> provenance = provenanceOf(annotation);
      if (provenance.isEmpty()) {
        continue;
      }
      Optional<String> target =
          safe(() -> EntityIds.forTypeReference(annotation.getAnnotationType()))
              .filter(id -> !UNKNOWN_TYPE_ID.equals(id));
      Optional<SourceAnchor> anchor = anchorOf(annotation);
      Optional<Owner> owner = ownerOf(annotation);
      if (target.isEmpty() || anchor.isEmpty() || owner.isEmpty()) {
        continue;
      }
      // M10c: an annotation use is its own kind, and it CARRIES its arguments.
      // The written type reference inside an argument (`@Foo(Bar.class)`) still
      // reaches the reference pass on its own — a value never replaces a
      // dependency.
      add(
          Edge.annotationUse(
              owner.get().id(),
              target.get(),
              provenance.get(),
              anchor.get(),
              literals.argumentsOf(annotation)));
    }
  }

  /**
   * A written {@code throw} statement is a failure exit of the enclosing
   * invocable — the evidence a guard clause ({@code if (x) throw new E(...)})
   * leaves in the model. The target is the thrown expression's STATIC type
   * (a rethrown {@code throw e;} targets the caught variable's type), resolved
   * to its declaration exactly like a type reference, so an external exception
   * folds to its stub type id. The {@code throws} CLAUSE on a signature is
   * deliberately not this: it declares propagation, and its written type use
   * already reaches the reference pass.
   */
  private void emitThrows(CtModel model) {
    for (CtThrow site : model.getElements(new TypeFilter<CtThrow>(CtThrow.class))) {
      Optional<Provenance> provenance = provenanceOf(site);
      if (provenance.isEmpty()) {
        continue;
      }
      CtTypeReference<?> thrown =
          site.getThrownExpression() == null ? null : site.getThrownExpression().getType();
      Optional<String> target =
          typeIdOfReference(thrown).filter(id -> !UNKNOWN_TYPE_ID.equals(id));
      if (target.isEmpty()) {
        droppedUnidentifiedTargets++;
        continue;
      }
      Optional<SourceAnchor> anchor = anchorOf(site);
      Optional<Owner> owner = invocableOwnerOf(site);
      if (anchor.isEmpty() || owner.isEmpty() || owner.get().kind() != OwnerKind.INVOCABLE) {
        // A throw outside every invocable (a field initializer cannot hold one,
        // but a static block can): the metamodel's throws edge is Invocable →
        // Type, so the fact degrades to the reference the type use already is.
        continue;
      }
      add(Edge.throwsEdge(owner.get().id(), target.get(), provenance.get(), anchor.get()));
    }
  }

  /**
   * Type usages that no other kind covers: declarations, generic arguments,
   * casts, {@code instanceof}, {@code throws}, type-parameter bounds,
   * {@code X.class}. A reference is claimed only for a type reference that was
   * WRITTEN — one carrying its own source position — because Spoon's tree also
   * holds the inferred type of every expression, which nobody wrote and which
   * would otherwise be reported as a dependency.
   */
  private void emitTypeReferences(CtModel model) {
    for (CtTypeReference<?> reference :
        model.getElements(new TypeFilter<CtTypeReference<?>>(CtTypeReference.class))) {
      if (!isWrittenTypeUse(reference)) {
        continue;
      }
      Optional<Provenance> provenance = provenanceOf(reference);
      if (provenance.isEmpty()) {
        continue;
      }
      Optional<String> target =
          typeIdOfReference(reference).filter(id -> !UNKNOWN_TYPE_ID.equals(id));
      Optional<SourceAnchor> anchor = anchorOf(reference);
      Optional<Owner> owner = ownerOf(reference);
      if (target.isEmpty() || anchor.isEmpty() || owner.isEmpty()) {
        continue;
      }
      add(Edge.reference(owner.get().id(), target.get(), provenance.get(), anchor.get()));
    }
  }

  private static boolean isWrittenTypeUse(CtTypeReference<?> reference) {
    if (reference.getPosition() == null || !reference.getPosition().isValidPosition()) {
      return false;
    }
    CtTypeReference<?> element = elementTypeOf(reference);
    if (element == null
        || element.isPrimitive()
        || element instanceof CtTypeParameterReference
        || element instanceof CtWildcardReference) {
      // A primitive is not an entity; a type variable and a wildcard erase to
      // types the source never named.
      return false;
    }
    CtElement parent = parentOf(reference);
    if (parent instanceof CtExecutableReference<?> || parent instanceof CtFieldReference<?>) {
      return false; // the invocation / access edge already states this dependency
    }
    if (parent instanceof CtImport) {
      return false; // the import edge states it, at module granularity
    }
    return !isSupertypeClause(reference, parent);
  }

  /** extends/implements clauses belong to inheritance and interfaceImplementation. */
  private static boolean isSupertypeClause(CtTypeReference<?> reference, CtElement parent) {
    if (!(parent instanceof CtType<?> type)) {
      return false;
    }
    if (reference == type.getSuperclass()) {
      return true;
    }
    for (CtTypeReference<?> implemented : type.getSuperInterfaces()) {
      if (reference == implemented) {
        return true;
      }
    }
    return false;
  }

  private static CtTypeReference<?> elementTypeOf(CtTypeReference<?> reference) {
    CtTypeReference<?> current = reference;
    for (int guard = 0; guard < 64 && current instanceof CtArrayTypeReference<?> array; guard++) {
      current = array.getComponentType();
    }
    return current;
  }

  // ------------------------------------------------------------------- owner

  /**
   * The entity a fact belongs to: the innermost enclosing element the corpus
   * DECLARES. Walking outward rather than naming the innermost element outright
   * is what keeps {@code from} closed over pass 2's output — a method of an
   * anonymous class, say, resolves to the anonymous class when pass 2 emitted
   * only the class. If nothing on the path is whitelisted, the innermost
   * enclosing type is used, so a whitelist that under-reports degrades the
   * granularity of an edge instead of fabricating an entity for it.
   */
  /**
   * The invocable a call or an access belongs to (METAMODEL.md §4: invocation is
   * Invocable → Invocable, access is Invocable → Structural). This is NOT the
   * innermost declared element: {@code List<Order> l = find();} is written
   * inside a local variable, but the call is the method's, not the variable's.
   * Only code written outside every invocable — a field initializer, a static
   * block — has no invocable to belong to, and then the enclosing declaration
   * answers and the fact degrades to a {@code reference}.
   */
  private Optional<Owner> invocableOwnerOf(CtElement element) {
    CtElement current = element;
    for (int guard = 0; current != null && guard < 128; guard++) {
      Optional<Owner> candidate = ownerCandidate(current);
      if (candidate.isPresent()
          && candidate.get().kind() == OwnerKind.INVOCABLE
          && whitelist.declares(candidate.get().id())) {
        return candidate;
      }
      current = parentOf(current);
    }
    return ownerOf(element);
  }

  private Optional<Owner> ownerOf(CtElement element) {
    Owner coarse = null;
    CtElement current = element;
    for (int guard = 0; current != null && guard < 128; guard++) {
      Optional<Owner> candidate = ownerCandidate(current);
      if (candidate.isPresent()) {
        if (whitelist.declares(candidate.get().id())) {
          return candidate;
        }
        if (coarse == null
            && (candidate.get().kind() == OwnerKind.TYPE || candidate.get().kind() == OwnerKind.PACKAGE)) {
          coarse = candidate.get();
        }
      }
      current = parentOf(current);
    }
    return Optional.ofNullable(coarse);
  }

  private Optional<Owner> ownerCandidate(CtElement element) {
    if (element instanceof CtLambda<?> lambda) {
      return lambdaId(lambda).map(id -> new Owner(id, OwnerKind.INVOCABLE));
    }
    if (element instanceof CtMethod<?> method) {
      return typeIdOf(method.getDeclaringType())
          .flatMap(owner -> safe(() -> EntityIds.forMethodIn(owner, method)))
          .map(id -> new Owner(id, OwnerKind.INVOCABLE));
    }
    if (element instanceof CtConstructor<?> constructor) {
      return typeIdOf(constructor.getDeclaringType())
          .flatMap(owner -> safe(() -> EntityIds.forConstructorIn(owner, constructor)))
          .map(id -> new Owner(id, OwnerKind.INVOCABLE));
    }
    if (element instanceof CtParameter<?> parameter) {
      return executableIdOf(parentOf(parameter))
          .flatMap(owner -> safe(() -> EntityIds.forParameterOf(owner, parameter.getSimpleName())))
          .map(id -> new Owner(id, OwnerKind.MEMBER));
    }
    if (element instanceof CtLocalVariable<?> local) {
      return executableIdOf(local.getParent(CtExecutable.class))
          .flatMap(
              owner ->
                  safe(
                      () ->
                          EntityIds.forLocalVariableOf(
                              owner, local.getSimpleName(), local.getPosition().getLine())))
          .map(id -> new Owner(id, OwnerKind.MEMBER));
    }
    if (element instanceof CtField<?> field) {
      return typeIdOf(field.getDeclaringType())
          .flatMap(owner -> safe(() -> EntityIds.forFieldIn(owner, field)))
          .map(id -> new Owner(id, OwnerKind.MEMBER));
    }
    if (element instanceof CtType<?> type) {
      return typeIdOf(type).map(id -> new Owner(id, OwnerKind.TYPE));
    }
    if (element instanceof CtPackage pkg) {
      return safe(() -> EntityIds.forPackage(pkg)).map(id -> new Owner(id, OwnerKind.PACKAGE));
    }
    // Static and instance initializer blocks have no entity kind in the Java
    // profile: the walk continues to the type that owns them.
    return Optional.empty();
  }

  private Optional<String> executableIdOf(CtElement element) {
    if (element == null) {
      return Optional.empty();
    }
    return ownerCandidate(element).filter(o -> o.kind() == OwnerKind.INVOCABLE).map(Owner::id);
  }

  /** Anonymous classes are identified by (file, line); named ones by their name. */
  private Optional<String> typeIdOf(CtType<?> type) {
    if (type == null || type instanceof CtTypeParameter) {
      return Optional.empty();
    }
    if (isAnonymous(type)) {
      String file = anchors.relativeFile(type);
      return file == null
          ? Optional.empty()
          : safe(() -> EntityIds.forAnonymousClass((CtClass<?>) type, file));
    }
    return safe(() -> EntityIds.forType(type));
  }

  private Optional<String> lambdaId(CtLambda<?> lambda) {
    String file = anchors.relativeFile(lambda);
    return file == null ? Optional.empty() : safe(() -> EntityIds.forLambda(lambda, file));
  }

  // ------------------------------------------------------------- provenance

  /**
   * {@code declared} for anything written in the source, {@code generated} for a
   * visible Lombok expansion, empty for the rest of what Spoon materializes.
   *
   * <p>Spoon marks as implicit both what a generator produced and what the
   * language implies (an inserted {@code super()}, a {@code this} target). Only
   * the first is a member the corpus really has, and the Java profile says so:
   * Lombok expansions are {@code generated} when visible and simply absent when
   * not. The discriminator is a {@code lombok.*} annotation on the enclosing
   * type; without it, an implicit element is a Spoon artifact and states nothing.
   */
  private static Optional<Provenance> provenanceOf(CtElement element) {
    boolean implicit = false;
    CtElement current = element;
    for (int guard = 0; current != null && guard < 128; guard++) {
      if (current.isImplicit()) {
        implicit = true;
      }
      if (current instanceof CtType<?> type && !(current instanceof CtTypeParameter)) {
        if (!implicit) {
          return Optional.of(Provenance.DECLARED);
        }
        return isLombokAnnotated(type) ? Optional.of(Provenance.GENERATED) : Optional.empty();
      }
      current = parentOf(current);
    }
    return implicit ? Optional.empty() : Optional.of(Provenance.DECLARED);
  }

  private static boolean isLombokAnnotated(CtType<?> type) {
    for (CtAnnotation<?> annotation : type.getAnnotations()) {
      CtTypeReference<?> annotationType = annotation.getAnnotationType();
      String name = annotationType == null ? null : annotationType.getQualifiedName();
      if (name != null && name.startsWith(LOMBOK_PACKAGE_PREFIX)) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- plumbing

  private void reset() {
    edges.clear();
    accesses.clear();
    directSubtypes.clear();
    transitiveSubtypes.clear();
    droppedSelfReferences = 0;
    droppedUnidentifiedTargets = 0;
    droppedUnanchoredFacts = 0;
    ancestorAttributedCalls = 0;
    ambiguousAncestorCalls = 0;
  }

  /**
   * Every type the corpus declares — nested, local and anonymous included.
   * {@code getAllTypes()} returns only top-level ones (measured), and the
   * element walk additionally turns up {@link CtTypeParameter}s, which are not
   * types the corpus declares.
   */
  private List<DeclaredType> corpusTypes(CtModel model) {
    List<DeclaredType> declared = new ArrayList<>();
    for (CtType<?> type : model.getElements(new TypeFilter<CtType<?>>(CtType.class))) {
      typeIdOf(type).ifPresent(id -> declared.add(new DeclaredType(id, type)));
    }
    declared.sort(Comparator.comparing(DeclaredType::id));
    return declared;
  }

  private void indexSubtypes(List<DeclaredType> types) {
    for (DeclaredType declared : types) {
      CtTypeReference<?> superclass = declared.type().getSuperclass();
      if (superclass != null) {
        supertypeId(superclass)
            .ifPresent(id -> directSubtypes.computeIfAbsent(id, k -> new TreeSet<>()).add(declared.id()));
      }
      for (CtTypeReference<?> implemented : declared.type().getSuperInterfaces()) {
        if (implemented != null) {
          supertypeId(implemented)
              .ifPresent(id -> directSubtypes.computeIfAbsent(id, k -> new TreeSet<>()).add(declared.id()));
        }
      }
    }
  }

  /** Transitive corpus subtypes of a type id, memoized; sorted, never null. */
  private Set<String> subtypesOf(String typeId) {
    Set<String> memoized = transitiveSubtypes.get(typeId);
    if (memoized != null) {
      return memoized;
    }
    Set<String> result = new TreeSet<>();
    Set<String> visited = new TreeSet<>();
    List<String> queue = new ArrayList<>(directSubtypes.getOrDefault(typeId, Set.of()));
    while (!queue.isEmpty()) {
      String current = queue.remove(queue.size() - 1);
      if (!visited.add(current)) {
        continue;
      }
      result.add(current);
      queue.addAll(directSubtypes.getOrDefault(current, Set.of()));
    }
    Set<String> immutable = Set.copyOf(result);
    transitiveSubtypes.put(typeId, immutable);
    return immutable;
  }

  private Optional<Target> targetOf(CtExecutableReference<?> executable) {
    CtTypeReference<?> declaring = executable.getDeclaringType();
    if (isArrayOwned(declaring)) {
      // `String[]::new` and `int[]::new` declare their executable on the ARRAY
      // type. Folding that up would name the component type and claim the corpus
      // calls a member of `java.lang.String` (or of a fabricated class `int`).
      return Optional.empty();
    }
    String type = typeIdOfReference(declaring).orElse(UNKNOWN_TYPE_ID);
    Optional<String> member = safe(() -> EntityIds.forExecutableReferenceIn(type, executable));
    if (member.isEmpty()) {
      return Optional.empty();
    }
    // A constructor names no member (MM-6 in the Java profile): `new ArrayList<>()`
    // and `ArrayList::new` already say all they wrote with the edge to the type.
    String simpleName = executable.isConstructor() ? null : safe(executable::getSimpleName).orElse(null);
    return Optional.of(new Target(member.get(), type, simpleName));
  }

  /**
   * An array type owns {@code length} and the {@code T[]::new} constructor, and
   * an array is not an entity in any profile. Neither the array nor its component
   * type can honestly receive the fact, so it is dropped: the dependency on the
   * component is already stated by the written type reference that mentions it.
   */
  private static boolean isArrayOwned(CtTypeReference<?> declaringType) {
    return declaringType instanceof CtArrayTypeReference<?>;
  }

  /**
   * Type id of a REFERENCE, honouring the corpus's id for anonymous classes.
   * Spoon names an anonymous class {@code Outer$N}, which {@link EntityIds}
   * renders {@code java:pkg/Outer.N} — but pass 2 declared that same class as
   * {@code java:pkg/Outer#file:line}. Left alone, one declared class gets two
   * ids and the second is laundered into a stub bearing the corpus's own package.
   */
  private Optional<String> typeIdOfReference(CtTypeReference<?> reference) {
    if (reference == null) {
      return Optional.empty();
    }
    CtType<?> declaration = safeTypeDeclaration(reference);
    if (declaration != null && isAnonymous(declaration)) {
      return typeIdOf(declaration);
    }
    return safe(() -> EntityIds.forTypeReference(reference));
  }

  /** An array is never an anonymous class, and resolving one would build its Class (see {@link ResolutionStats#resolves}). */
  private static CtType<?> safeTypeDeclaration(CtTypeReference<?> reference) {
    if (reference instanceof CtArrayTypeReference<?>) {
      return null;
    }
    try {
      return reference.getTypeDeclaration();
    } catch (RuntimeException e) {
      return null;
    }
  }

  private Optional<SourceAnchor> anchorOf(CtElement element) {
    Optional<SourceAnchor> anchor = anchors.orEnclosing(element);
    if (anchor.isEmpty()) {
      droppedUnanchoredFacts++;
    }
    return anchor;
  }

  private void add(Edge edge) {
    if (edge.selfReference()) {
      droppedSelfReferences++;
      return;
    }
    edges.add(edge);
  }

  /**
   * Accesses are merged per (from, to, member, provenance, anchor): {@code x = x + 1}
   * writes and reads the same field on the same line, and the metamodel says
   * that with two booleans on one edge rather than with two edges. The member
   * is in the key (MM-6): {@code System.out} and {@code System.err} at one site
   * are two accesses to the one stub, never one.
   */
  private void addAccess(
      String from,
      String to,
      String member,
      String receiver,
      Provenance provenance,
      SourceAnchor anchor,
      boolean read,
      boolean write) {
    if (from.equals(to)) {
      droppedSelfReferences++;
      return;
    }
    boolean[] flags =
        accesses.computeIfAbsent(
            new AccessKey(from, to, member, receiver, provenance, anchor), key -> new boolean[2]);
    flags[0] |= read;
    flags[1] |= write;
  }

  private List<Edge> assemble() {
    List<Edge> all = new ArrayList<>(edges.size() + accesses.size());
    all.addAll(edges);
    for (Map.Entry<AccessKey, boolean[]> entry : accesses.entrySet()) {
      AccessKey key = entry.getKey();
      boolean write = entry.getValue()[1];
      // An access is a read unless it is exclusively a write; Edge rejects an
      // access that claims to be neither.
      boolean read = entry.getValue()[0] || !write;
      all.add(Edge.access(key.from(), key.to(), key.provenance(), key.anchor(), read, write).naming(key.member()).through(key.receiver()));
    }
    all.sort(TOTAL_ORDER);
    return List.copyOf(all);
  }

  private static boolean isAnonymous(CtType<?> type) {
    return type instanceof CtClass<?> clazz && clazz.isAnonymous();
  }

  private static CtCompilationUnit compilationUnitOf(CtType<?> type) {
    if (type.getPosition() == null || !type.getPosition().isValidPosition()) {
      return null;
    }
    return type.getPosition().getCompilationUnit();
  }

  private static CtElement parentOf(CtElement element) {
    try {
      return element.isParentInitialized() ? element.getParent() : null;
    } catch (RuntimeException e) {
      return null;
    }
  }

  private static CtExecutable<?> safeDeclaration(CtExecutableReference<?> executable) {
    try {
      return executable.getExecutableDeclaration();
    } catch (RuntimeException e) {
      return null;
    }
  }

  /**
   * {@link EntityIds} rejects what it cannot identify — an element with no
   * position, a nameless type — by throwing. Spoon hands us exactly such
   * elements in noClasspath mode, and a fact we cannot name is a fact we do not
   * state.
   */
  private static Optional<String> safe(Supplier<String> supplier) {
    try {
      String value = supplier.get();
      return value == null || value.isBlank() ? Optional.empty() : Optional.of(value);
    } catch (RuntimeException e) {
      return Optional.empty();
    }
  }

  private enum OwnerKind {
    INVOCABLE,
    TYPE,
    PACKAGE,
    MEMBER
  }

  private record Owner(String id, OwnerKind kind) {}

  /** {@code simpleName}: the method as written ({@code save}); null for a constructor. */
  private record Target(String memberId, String typeId, String simpleName) {}

  private record ImportTarget(String id, Provenance provenance) {}

  private record DeclaredType(String id, CtType<?> type) {}

  /** {@code member} is null on an access to a corpus field and on a stub field Spoon could not name. */
  /** {@code receiver} too (MM-8): a self write and an other read at one site are two accesses. */
  private record AccessKey(
      String from, String to, String member, String receiver, Provenance provenance, SourceAnchor anchor) {}
}
