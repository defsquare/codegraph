package dev.codegraph.spoon;

import dev.codegraph.spoon.model.TypeExpr;
import java.util.ArrayList;
import java.util.List;
import spoon.reflect.declaration.CtElement;
import spoon.reflect.reference.CtArrayTypeReference;
import spoon.reflect.reference.CtIntersectionTypeReference;
import spoon.reflect.reference.CtTypeParameterReference;
import spoon.reflect.reference.CtTypeReference;
import spoon.reflect.reference.CtWildcardReference;

/**
 * A written Spoon type reference → its type expression (MM-7). Stateless.
 *
 * <p>The forms: a primitive by its keyword; an array (nested, so
 * {@code int[][]} is an array of an array); a type parameter as a
 * {@code variable}; a class or interface as {@code named}, its id the one
 * {@link EntityIds#forTypeReference} gives {@code declaredType} and edges, and
 * its written arguments in order. A wildcard, an intersection and anything
 * Spoon cannot name ride as {@code unevaluated} with their source text. The
 * caller decides whether a type was written at all ({@code var}, an implicit
 * lambda parameter and {@code void} were not); ids are closed later, once the
 * stubs exist ({@link dev.codegraph.spoon.model.Entity#withTypeExprClosedOver}).
 */
final class TypeExprs {

  private static final String UNNAMEABLE_TYPE_ID = EntityIds.forTypeReference(null);

  private TypeExprs() {}

  /** Null for {@code void} and for no reference at all. */
  static TypeExpr of(CtTypeReference<?> reference) {
    if (reference == null || "void".equals(reference.getSimpleName())) {
      return null;
    }
    return expression(reference, 0);
  }

  /**
   * A varargs parameter: {@code String... rows} is a {@code String[]}. Spoon
   * hands back the array form, but the component alone has been seen too
   * (the same guard {@link EntityIds} keeps for signatures).
   */
  static TypeExpr ofVarargs(CtTypeReference<?> reference) {
    TypeExpr expr = of(reference);
    if (expr == null || reference instanceof CtArrayTypeReference<?>) {
      return expr;
    }
    return new TypeExpr.Array(expr);
  }

  private static TypeExpr expression(CtTypeReference<?> reference, int depth) {
    if (depth > 32) {
      return unevaluated(reference);
    }
    if (reference instanceof CtArrayTypeReference<?> array) {
      CtTypeReference<?> component = array.getComponentType();
      return component == null
          ? unevaluated(reference)
          : new TypeExpr.Array(expression(component, depth + 1));
    }
    // A wildcard IS a CtTypeParameterReference in Spoon: test it first.
    if (reference instanceof CtWildcardReference || reference instanceof CtIntersectionTypeReference<?>) {
      return unevaluated(reference);
    }
    if (reference instanceof CtTypeParameterReference parameter) {
      String name = parameter.getSimpleName();
      return name == null || name.isBlank() ? unevaluated(reference) : new TypeExpr.Variable(name);
    }
    if (reference.isPrimitive()) {
      return new TypeExpr.Primitive(reference.getSimpleName());
    }
    String id;
    try {
      id = EntityIds.forTypeReference(reference);
    } catch (RuntimeException unnameable) {
      return unevaluated(reference);
    }
    if (UNNAMEABLE_TYPE_ID.equals(id) || hasWrittenOuterArguments(reference)) {
      return unevaluated(reference);
    }
    List<TypeExpr> args = new ArrayList<>();
    for (CtTypeReference<?> argument : reference.getActualTypeArguments()) {
      // A diamond's arguments are inferred, never written.
      if (argument.isImplicit()) {
        return new TypeExpr.Named(id, null, sourceOf(reference));
      }
      args.add(expression(argument, depth + 1));
    }
    return new TypeExpr.Named(id, args, sourceOf(reference));
  }

  /**
   * {@code Outer<String>.Inner}: the arguments belong to the outer type, which a
   * {@code named} node cannot hold, so the whole use is kept as text.
   */
  private static boolean hasWrittenOuterArguments(CtTypeReference<?> reference) {
    for (CtTypeReference<?> outer = reference.getDeclaringType();
        outer != null;
        outer = outer.getDeclaringType()) {
      if (!outer.getActualTypeArguments().isEmpty()) {
        return true;
      }
    }
    return false;
  }

  private static TypeExpr unevaluated(CtTypeReference<?> reference) {
    return new TypeExpr.Unevaluated(sourceOf(reference));
  }

  /**
   * The text as written, whitespace runs folded to one space (a type split over
   * lines is one type); Spoon's printing when the reference has no position.
   */
  static String sourceOf(CtElement element) {
    String text = null;
    try {
      if (element.getPosition() != null && element.getPosition().isValidPosition()) {
        String source = element.getPosition().getCompilationUnit().getOriginalSourceCode();
        int start = element.getPosition().getSourceStart();
        int end = element.getPosition().getSourceEnd();
        if (source != null && start >= 0 && end >= start && end < source.length()) {
          text = source.substring(start, end + 1);
        }
      }
      if (text == null || text.isBlank()) {
        text = element.toString();
      }
    } catch (RuntimeException unprintable) {
      text = null;
    }
    if (text == null || text.isBlank()) {
      return "?";
    }
    return text.strip().replaceAll("\\s+", " ");
  }
}
