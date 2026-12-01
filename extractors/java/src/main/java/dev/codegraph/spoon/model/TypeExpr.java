package dev.codegraph.spoon.model;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * The type a declaration WRITES (METAMODEL.md §1.7, MM-7), as a tree:
 * {@code List<Line>} is a {@code named} List with one argument, where
 * {@code declaredType} keeps only the erased head.
 *
 * <p><b>Written, never inferred.</b> No expression on a {@code var}, an
 * implicitly typed lambda parameter, a {@code void} return or a constructor.
 * A written type this extractor does not structure (a wildcard, an
 * intersection) is {@link Unevaluated}, its source text kept.
 *
 * <p>Ids inside count for closure as an edge endpoint does, and the writer
 * turns them into surrogates. {@link #closedOver} is how a {@link Named} whose
 * target no entity declares degrades to its own source text instead of
 * dangling. The tag set is core's; Java writes five of its eight forms
 * ({@code nullable}, {@code function} and {@code union} are not Java syntax).
 */
public sealed interface TypeExpr {

  /** The tag written as `k`. */
  String k();

  /** Every entity id this expression points at, in written order. */
  List<String> references();

  /**
   * This expression with every {@link Named} whose target {@code declared}
   * refuses replaced by an {@link Unevaluated} of its written text — the node,
   * not the whole tree, so what did close is kept.
   */
  TypeExpr closedOver(Predicate<String> declared);

  /**
   * {@code source} is the node's written text, kept only to degrade it when its
   * target does not close; it is never written.
   */
  record Named(String type, List<TypeExpr> args, String source) implements TypeExpr {
    public Named {
      if (type == null || type.isBlank()) {
        throw new IllegalArgumentException("a named type expression needs a target id");
      }
      // Canonical form: a raw use writes no list at all, never an empty one.
      args = args == null || args.isEmpty() ? null : List.copyOf(args);
    }

    @Override
    public String k() {
      return "named";
    }

    @Override
    public List<String> references() {
      List<String> out = new ArrayList<>();
      out.add(type);
      if (args != null) {
        for (TypeExpr arg : args) {
          out.addAll(arg.references());
        }
      }
      return List.copyOf(out);
    }

    @Override
    public TypeExpr closedOver(Predicate<String> declared) {
      if (!declared.test(type)) {
        return new Unevaluated(source);
      }
      if (args == null) {
        return this;
      }
      List<TypeExpr> closed = new ArrayList<>(args.size());
      boolean changed = false;
      for (TypeExpr arg : args) {
        TypeExpr closedArg = arg.closedOver(declared);
        changed |= closedArg != arg;
        closed.add(closedArg);
      }
      // Identity when nothing moved: the caller counts what was degraded.
      return changed ? new Named(type, closed, source) : this;
    }
  }

  /** {@code int}, {@code long}, {@code boolean}: the language's own word. */
  record Primitive(String name) implements TypeExpr {
    @Override
    public String k() {
      return "primitive";
    }

    @Override
    public List<String> references() {
      return List.of();
    }

    @Override
    public TypeExpr closedOver(Predicate<String> declared) {
      return this;
    }
  }

  /** {@code T[]}, a varargs parameter included; {@code int[][]} nests. */
  record Array(TypeExpr of) implements TypeExpr {
    @Override
    public String k() {
      return "array";
    }

    @Override
    public List<String> references() {
      return of.references();
    }

    @Override
    public TypeExpr closedOver(Predicate<String> declared) {
      TypeExpr closed = of.closedOver(declared);
      return closed == of ? this : new Array(closed);
    }
  }

  /** A type parameter, by the name it is written with. */
  record Variable(String name) implements TypeExpr {
    @Override
    public String k() {
      return "variable";
    }

    @Override
    public List<String> references() {
      return List.of();
    }

    @Override
    public TypeExpr closedOver(Predicate<String> declared) {
      return this;
    }
  }

  /** A written type not structured here; the text is still a fact. */
  record Unevaluated(String source) implements TypeExpr {
    public Unevaluated {
      if (source == null || source.isBlank()) {
        throw new IllegalArgumentException("an unevaluated type expression keeps its source text");
      }
    }

    @Override
    public String k() {
      return "unevaluated";
    }

    @Override
    public List<String> references() {
      return List.of();
    }

    @Override
    public TypeExpr closedOver(Predicate<String> declared) {
      return this;
    }
  }
}
