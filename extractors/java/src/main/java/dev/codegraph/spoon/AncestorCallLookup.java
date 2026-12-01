package dev.codegraph.spoon;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Predicate;
import spoon.experimental.CtUnresolvedImport;
import spoon.reflect.code.CtExpression;
import spoon.reflect.code.CtInvocation;
import spoon.reflect.code.CtLocalVariable;
import spoon.reflect.code.CtSuperAccess;
import spoon.reflect.code.CtThisAccess;
import spoon.reflect.code.CtTypeAccess;
import spoon.reflect.code.CtVariableRead;
import spoon.reflect.declaration.CtAnnotation;
import spoon.reflect.declaration.CtCompilationUnit;
import spoon.reflect.declaration.CtElement;
import spoon.reflect.declaration.CtField;
import spoon.reflect.declaration.CtImport;
import spoon.reflect.declaration.CtImportKind;
import spoon.reflect.declaration.CtMethod;
import spoon.reflect.declaration.CtParameter;
import spoon.reflect.declaration.CtType;
import spoon.reflect.declaration.CtTypeMember;
import spoon.reflect.declaration.CtVariable;
import spoon.reflect.reference.CtExecutableReference;
import spoon.reflect.reference.CtTypeParameterReference;
import spoon.reflect.reference.CtTypeReference;

/**
 * The library type a call names when the method is inherited from it.
 *
 * <p>Without the library's jar, ECJ cannot see what a library supertype declares,
 * so {@code owners.save(owner)} on an {@code OwnerStore extends CrudStore<Owner, Integer>}
 * reaches Spoon with no declaring type and would be dropped. What is still decidable
 * is elimination: the receiver's static type is written in the corpus, nothing in the
 * corpus part of its supertype closure declares a method of that name, and exactly one
 * library type in that closure could answer. The call is then that type's — an
 * inference, never a fact: the edge is {@code derived}, and it names the type the
 * corpus WROTE ({@code CrudStore}), not whichever of its own ancestors really
 * declares the method, which only the jar could tell.
 *
 * <p>Receivers it reads: a variable whose declaration writes its type (a field, a
 * parameter, a local not declared {@code var}), {@code this}, {@code super}, and the
 * implicit {@code this} of an unqualified call. Anything else — a call's result, a
 * {@code var}, an inferred lambda parameter, an array element — is left dropped.
 */
final class AncestorCallLookup {

  /** {@code java.lang.Object} answers these, and ECJ binds them without help: never a candidate. */
  private static final String OBJECT_TYPE_ID = EntityIds.PREFIX + "java.lang/Object";

  private static final String LOMBOK_PACKAGE_PREFIX = "lombok.";

  /** What the lookup decided for a call that would otherwise be dropped. */
  sealed interface Outcome {
    /** The one library type that could answer; {@code typeId} is its erased id. */
    record Attributed(String typeId) implements Outcome {}

    /** Two or more library types could answer: dropped, under its own count. */
    record Ambiguous(List<String> typeIds) implements Outcome {}
  }

  private final Function<CtTypeReference<?>, Optional<String>> typeIdOf;
  private final Predicate<String> declares;

  /**
   * @param typeIdOf the id pass 3 gives a type reference (empty when it cannot name one)
   * @param declares whether the corpus declares an id (the whitelist's answer)
   */
  AncestorCallLookup(Function<CtTypeReference<?>, Optional<String>> typeIdOf, Predicate<String> declares) {
    this.typeIdOf = typeIdOf;
    this.declares = declares;
  }

  /** Empty unless the call has no declaring type and its receiver's closure decides it. */
  Optional<Outcome> resolve(CtInvocation<?> call) {
    CtExecutableReference<?> executable = call.getExecutable();
    if (executable == null || executable.getDeclaringType() != null || executable.isConstructor()) {
      return Optional.empty();
    }
    String name = executable.getSimpleName();
    if (name == null || name.isBlank()) {
      return Optional.empty();
    }
    Optional<List<CtTypeReference<?>>> scopes = scopesOf(call);
    if (scopes.isEmpty()) {
      return Optional.empty();
    }
    Closure closure = new Closure(name);
    for (CtTypeReference<?> scope : scopes.get()) {
      closure.visit(scope);
    }
    if (closure.unknowable || closure.corpusDeclares || closure.generatesMembers) {
      return Optional.empty();
    }
    int candidates = closure.candidates.size() + (closure.unnamedCandidate ? 1 : 0);
    if (candidates > 1) {
      return Optional.of(new Outcome.Ambiguous(List.copyOf(closure.candidates)));
    }
    // One candidate Spoon cannot name is no target: the call stays dropped as before.
    return candidates == 1 && !closure.unnamedCandidate
        ? Optional.of(new Outcome.Attributed(closure.candidates.first()))
        : Optional.empty();
  }

  /** The type references whose closures the call's name is looked up in; empty when the receiver is out of reach. */
  private Optional<List<CtTypeReference<?>>> scopesOf(CtInvocation<?> call) {
    CtExpression<?> receiver = call.getTarget();
    // CtSuperAccess is a CtVariableRead in Spoon's hierarchy: it is asked first.
    if (receiver instanceof CtVariableRead<?> read && !(receiver instanceof CtSuperAccess<?>)) {
      CtVariable<?> declaration = declarationOf(read);
      if (declaration == null || isInferred(declaration)) {
        return Optional.empty();
      }
      CtTypeReference<?> written = declaration.getType();
      return isCorpusType(written) ? Optional.of(List.of(written)) : Optional.empty();
    }
    if (receiver instanceof CtSuperAccess<?> access) {
      // super.m() starts at the superclass (Iface.super.m() at the interface):
      // the class's own override is not where the call lands. Spoon writes the
      // interface of Iface.super as the access's target, with no type.
      CtTypeReference<?> start =
          access.getTarget() instanceof CtTypeAccess<?> qualifier ? qualifier.getAccessedType() : access.getType();
      if (start == null) {
        CtType<?> enclosing = enclosingType(call);
        start = enclosing == null ? null : enclosing.getSuperclass();
      }
      return start == null ? Optional.empty() : Optional.of(List.of(start));
    }
    if (receiver instanceof CtThisAccess<?> access && !access.isImplicit()) {
      CtTypeReference<?> self = access.getType();
      if (self == null) {
        CtType<?> enclosing = enclosingType(call);
        self = enclosing == null ? null : enclosing.getReference();
      }
      return isCorpusType(self) ? Optional.of(List.of(self)) : Optional.empty();
    }
    if (receiver instanceof CtThisAccess<?> && !staticImportMayBind(call, call.getExecutable().getSimpleName())) {
      // No receiver written: JLS §15.12.1 looks through every enclosing class.
      List<CtTypeReference<?>> scopes = new ArrayList<>();
      for (CtType<?> type = enclosingType(call); type != null; type = enclosingType(type)) {
        scopes.add(type.getReference());
      }
      return scopes.isEmpty() ? Optional.empty() : Optional.of(scopes);
    }
    return Optional.empty();
  }

  /**
   * Whether a static import of the call's file may bind an unqualified name: an
   * on-demand one ({@code import static org.mockito.Mockito.*}) whatever it names,
   * a single one when it ends with that name. Its type's members are as invisible
   * as a library ancestor's, so a miss in the corpus no longer singles the ancestor out.
   */
  private static boolean staticImportMayBind(CtElement call, String name) {
    CtCompilationUnit unit;
    try {
      unit = call.getPosition().getCompilationUnit();
    } catch (RuntimeException e) {
      return true;
    }
    if (unit == null) {
      return true;
    }
    for (CtImport statement : unit.getImports()) {
      if (statement instanceof CtUnresolvedImport unresolved) {
        if (!unresolved.isStatic()) {
          continue;
        }
        String text = unresolved.getUnresolvedReference() == null ? "" : unresolved.getUnresolvedReference().trim();
        if (text.endsWith(".*") || text.endsWith("." + name)) {
          return true;
        }
        continue;
      }
      CtImportKind kind = statement.getImportKind();
      if (kind == CtImportKind.ALL_STATIC_MEMBERS) {
        return true;
      }
      if ((kind == CtImportKind.METHOD || kind == CtImportKind.FIELD)
          && statement.getReference() != null
          && name.equals(statement.getReference().getSimpleName())) {
        return true;
      }
    }
    return false;
  }

  private static CtType<?> enclosingType(CtElement element) {
    try {
      return element.getParent(CtType.class);
    } catch (RuntimeException e) {
      return null;
    }
  }

  private boolean isCorpusType(CtTypeReference<?> reference) {
    return reference != null
        && !(reference instanceof CtTypeParameterReference)
        && (isSource(declarationOf(reference)) || typeIdOf.apply(reference).filter(declares).isPresent());
  }

  /**
   * The walk over a supertype closure. Corpus types are read for a method of that
   * name; library types are the candidates.
   */
  private final class Closure {
    private final String name;
    private final Set<CtType<?>> visited = Collections.newSetFromMap(new IdentityHashMap<>());
    final TreeSet<String> candidates = new TreeSet<>();

    /** A corpus type whose declaration Spoon did not hand over: its members are unknown. */
    boolean unknowable;

    /** A corpus type of the closure declares a method of that name (private ones included). */
    boolean corpusDeclares;

    /** A library type that could answer but that Spoon cannot name: it still makes two. */
    boolean unnamedCandidate;

    /**
     * A corpus type of the closure carries a Lombok annotation (on itself or on a
     * member): it has members no source writes, so the corpus's silence about a
     * name proves nothing (fineract's {@code @Getter} fields).
     */
    boolean generatesMembers;

    Closure(String name) {
      this.name = name;
    }

    void visit(CtTypeReference<?> reference) {
      if (reference == null || reference instanceof CtTypeParameterReference) {
        return;
      }
      // A type whose declaration is corpus SOURCE is the corpus's, whatever its
      // id: an anonymous class, a local class, an enum constant body. It is
      // walked, never taken for a library candidate.
      CtType<?> declaration = declarationOf(reference);
      if (isSource(declaration)) {
        visitCorpus(declaration);
        return;
      }
      Optional<String> id = typeIdOf.apply(reference);
      if (id.isPresent() && declares.test(id.get())) {
        // Declared, yet Spoon hands over no source for it: its members are unknown.
        unknowable = true;
        return;
      }
      if (id.isPresent() && id.get().equals(OBJECT_TYPE_ID)) {
        return;
      }
      if (!couldAnswer(reference)) {
        return;
      }
      if (id.isPresent()) {
        candidates.add(id.get());
      } else {
        unnamedCandidate = true;
      }
    }

    private void visitCorpus(CtType<?> type) {
      if (!visited.add(type)) {
        return;
      }
      for (CtMethod<?> method : type.getMethods()) {
        if (name.equals(method.getSimpleName())) {
          corpusDeclares = true;
        }
      }
      if (carriesLombok(type)) {
        generatesMembers = true;
      }
      for (CtTypeReference<?> supertype : supertypesOf(type)) {
        visit(supertype);
      }
    }

    /**
     * A library type Spoon cannot see could declare anything. One it can see (the
     * JDK, from the platform reference) answers only for the names it has, its own
     * ancestors' included; a shadow that fails to list them is treated as unseen.
     */
    private boolean couldAnswer(CtTypeReference<?> reference) {
      CtType<?> visible = declarationOf(reference);
      if (visible == null) {
        return true;
      }
      try {
        for (CtMethod<?> method : visible.getAllMethods()) {
          if (name.equals(method.getSimpleName())) {
            return true;
          }
        }
        return false;
      } catch (RuntimeException e) {
        return true;
      }
    }
  }

  /** Built from an input file, not a shadow of a class on the classpath (the JDK). */
  private static boolean isSource(CtType<?> type) {
    if (type == null || type.isShadow()) {
      return false;
    }
    try {
      return type.getPosition() != null && type.getPosition().isValidPosition();
    } catch (RuntimeException e) {
      return false;
    }
  }

  /** A {@code lombok.*} annotation on the type or on one of its fields or methods. */
  private static boolean carriesLombok(CtType<?> type) {
    if (isLombok(type.getAnnotations())) {
      return true;
    }
    for (CtTypeMember member : type.getTypeMembers()) {
      if ((member instanceof CtField<?> || member instanceof CtMethod<?>) && isLombok(member.getAnnotations())) {
        return true;
      }
    }
    return false;
  }

  private static boolean isLombok(List<CtAnnotation<?>> annotations) {
    for (CtAnnotation<?> annotation : annotations) {
      CtTypeReference<?> annotationType = annotation.getAnnotationType();
      String qualified = annotationType == null ? null : annotationType.getQualifiedName();
      if (qualified != null && qualified.startsWith(LOMBOK_PACKAGE_PREFIX)) {
        return true;
      }
    }
    return false;
  }

  private static List<CtTypeReference<?>> supertypesOf(CtType<?> type) {
    List<CtTypeReference<?>> supertypes = new ArrayList<>();
    if (type.getSuperclass() != null) {
      supertypes.add(type.getSuperclass());
    }
    supertypes.addAll(type.getSuperInterfaces());
    return supertypes;
  }

  private static CtVariable<?> declarationOf(CtVariableRead<?> read) {
    try {
      return read.getVariable() == null ? null : read.getVariable().getDeclaration();
    } catch (RuntimeException e) {
      return null;
    }
  }

  /** {@code var x = …} and an untyped lambda parameter: the type is ECJ's inference, not written. */
  private static boolean isInferred(CtVariable<?> variable) {
    if (variable instanceof CtLocalVariable<?> local) {
      return local.isInferred();
    }
    if (variable instanceof CtParameter<?> parameter) {
      return parameter.isInferred();
    }
    return false;
  }

  private static CtType<?> declarationOf(CtTypeReference<?> reference) {
    try {
      return reference.getTypeDeclaration();
    } catch (RuntimeException e) {
      return null;
    }
  }
}
