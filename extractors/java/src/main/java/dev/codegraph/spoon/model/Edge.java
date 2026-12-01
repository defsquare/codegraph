package dev.codegraph.spoon.model;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonPropertyOrder;
import java.util.Comparator;
import java.util.List;

/**
 * A relation, stored once and in the outgoing direction only (METAMODEL.md §4).
 * Inverse views (callers-of, subtypes-of, importers-of) are derived by the
 * analyzer and never serialized.
 *
 * <p>Every edge carries {@code provenance} (never mix facts and inferences) and
 * an {@code anchor} (evidence). Both are required by the schema — there is no
 * factory here that lets you omit either.
 *
 * <p>Factories exist only for the six kinds the Java profile licenses. {@code
 * isRead}/{@code isWrite} are reachable only through {@link #access}, which is
 * the only kind whose schema variant requires them.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonPropertyOrder({"edge", "from", "to", "provenance", "member", "anchor", "candidates", "arguments", "isRead", "isWrite", "receiver", "sourceFile"})
public record Edge(
    EdgeKind edge,
    String from,
    String to,
    Provenance provenance,
    SourceAnchor anchor,
    /**
     * MM-6: the member of a STUB the site wrote, by its simple name ({@code save},
     * {@code out}); null when the site names none or the target is a corpus
     * entity. Part of the edge's identity, so two members at one site are two
     * edges. Set only through {@link #naming}.
     */
    String member,
    List<String> candidates,
    /** annotationUse only: the written arguments, in written order (§1.6). */
    List<NamedArgument> arguments,
    @JsonProperty("isRead") Boolean isRead,
    @JsonProperty("isWrite") Boolean isWrite,
    /**
     * MM-8, access only: {@code self} when the field is reached through the
     * accessor's own receiver, {@code other} through any other expression;
     * null when the target has no receiver (static) or is a stub. Part of the
     * edge's identity: {@code this.x = other.x} is two accesses. Set only
     * through {@link #through}.
     */
    String receiver,
    String sourceFile) {

  public Edge {
    requireText(from, "edge from");
    requireText(to, "edge to");
    if (edge == null) {
      throw new IllegalArgumentException("edge kind is required");
    }
    if (provenance == null) {
      throw new IllegalArgumentException("provenance is required on every edge");
    }
    if (anchor == null) {
      throw new IllegalArgumentException("an anchor is required on every edge (evidence)");
    }
    if (member != null) {
      requireText(member, "edge member");
      if (!MEMBER_KINDS.contains(edge)) {
        throw new IllegalArgumentException("only invocation, access and reference name a member (MM-6), not " + edge);
      }
    }
    if (receiver != null) {
      if (edge != EdgeKind.ACCESS) {
        throw new IllegalArgumentException("only an access names a receiver (MM-8), not " + edge);
      }
      if (!SELF.equals(receiver) && !OTHER.equals(receiver)) {
        throw new IllegalArgumentException("a receiver is self or other, not " + receiver);
      }
    }
    candidates = candidates == null ? null : List.copyOf(candidates);
    arguments = arguments == null ? null : List.copyOf(arguments);
    if ((edge == EdgeKind.ANNOTATION_USE) != (arguments != null)) {
      throw new IllegalArgumentException(
          "an annotationUse edge carries an argument list (possibly empty) and no other kind does");
    }
  }

  /** Module → Module. The first-class, cross-language comparable layer. */
  public static Edge importEdge(String from, String to, Provenance provenance, SourceAnchor anchor) {
    return new Edge(EdgeKind.IMPORT, from, to, provenance, anchor, null, null, null, null, null, null, null);
  }

  /** Type → Type: {@code extends} (classes and interfaces alike). */
  public static Edge inheritance(String from, String to, Provenance provenance, SourceAnchor anchor) {
    return new Edge(EdgeKind.INHERITANCE, from, to, provenance, anchor, null, null, null, null, null, null, null);
  }

  /** Type → interface: a class/enum/record {@code implements} clause. */
  public static Edge interfaceImplementation(
      String from, String to, Provenance provenance, SourceAnchor anchor) {
    return new Edge(EdgeKind.INTERFACE_IMPLEMENTATION, from, to, provenance, anchor, null, null, null, null, null, null, null);
  }

  /**
   * Invocable → Invocable. {@code candidates} is non-empty only when dispatch
   * was genuinely ambiguous, and such an edge belongs with provenance
   * {@link Provenance#DYNAMIC_CANDIDATE}.
   */
  public static Edge invocation(
      String from, String to, Provenance provenance, SourceAnchor anchor, List<String> candidates) {
    List<String> cands = (candidates == null || candidates.isEmpty()) ? null : candidates;
    return new Edge(EdgeKind.INVOCATION, from, to, provenance, anchor, null, cands, null, null, null, null, null);
  }

  /** Invocable → Structural. At least one of read/write must be true. */
  public static Edge access(
      String from,
      String to,
      Provenance provenance,
      SourceAnchor anchor,
      boolean isRead,
      boolean isWrite) {
    if (!isRead && !isWrite) {
      throw new IllegalArgumentException("an access that is neither a read nor a write is not an access");
    }
    return new Edge(EdgeKind.ACCESS, from, to, provenance, anchor, null, null, null, isRead, isWrite, null, null);
  }

  /**
   * Entity → annotation Type: a WRITTEN annotation, with its arguments (§1.6).
   * A kind of its own rather than a `reference` because it carries the values,
   * and because a consumer must be able to select annotation usages without
   * inspecting the target's kind — which a stub target cannot answer.
   */
  public static Edge annotationUse(
      String from, String to, Provenance provenance, SourceAnchor anchor, List<NamedArgument> arguments) {
    return new Edge(
        EdgeKind.ANNOTATION_USE, from, to, provenance, anchor, null, null,
        arguments == null ? List.of() : arguments, null, null, null, null);
  }

  /** Entity → Type: a type usage that is none of the above (casts, generics, annotations). */
  public static Edge reference(String from, String to, Provenance provenance, SourceAnchor anchor) {
    return new Edge(EdgeKind.REFERENCE, from, to, provenance, anchor, null, null, null, null, null, null, null);
  }

  /**
   * Invocable → Type (exception): a written {@code throw} statement, anchored at
   * the throw SITE — the evidence a guard clause leaves. A {@code throws} CLAUSE
   * declares propagation and stays a plain {@link #reference}.
   */
  public static Edge throwsEdge(String from, String to, Provenance provenance, SourceAnchor anchor) {
    return new Edge(EdgeKind.THROWS, from, to, provenance, anchor, null, null, null, null, null, null, null);
  }

  /** The kinds MM-6 lets name a member; core's {@code Edge} schema refuses it on the others. */
  public static final java.util.Set<EdgeKind> MEMBER_KINDS =
      java.util.EnumSet.of(EdgeKind.INVOCATION, EdgeKind.ACCESS, EdgeKind.REFERENCE);

  /**
   * This edge, naming the member of its target the site wrote (MM-6). The
   * caller guarantees the target is a STUB: a member of a corpus type is an
   * entity, and the edge already points at it. A null member returns the edge
   * unchanged.
   */
  public Edge naming(String member) {
    if (member == null) {
      return this;
    }
    return new Edge(edge, from, to, provenance, anchor, member, candidates, arguments, isRead, isWrite, receiver, sourceFile);
  }

  /** MM-8's two values. */
  public static final String SELF = "self";

  public static final String OTHER = "other";

  /**
   * This access, saying through which receiver its field was reached (MM-8).
   * The caller guarantees the target is a corpus field with a receiver; a null
   * receiver returns the edge unchanged.
   */
  public Edge through(String receiver) {
    if (receiver == null) {
      return this;
    }
    return new Edge(edge, from, to, provenance, anchor, member, candidates, arguments, isRead, isWrite, receiver, sourceFile);
  }

  /**
   * METAMODEL.md §4: {@code from ≠ to}. Java has legal self-reference (recursion,
   * a class referencing itself), so the extractor DROPS such edges rather than
   * failing — hence a predicate here instead of a constructor check.
   */
  public boolean selfReference() {
    return from.equals(to);
  }

  /**
   * Deterministic order: (edge, from, to, anchor.file, anchor.span[0]). Two runs
   * over the same corpus must produce byte-identical output, so no HashMap or
   * HashSet iteration order may survive into the written model.
   */
  /**
   * MM-6's tiebreak, the last one: the absent member first, so an edge naming
   * none never moves, then UTF-16 code units — what {@link String#compareTo}
   * compares, and what core's {@code compareText} compares.
   */
  /** Also MM-8's tiebreak after it: absent first, then {@code other} before {@code self}. */
  public static final Comparator<String> MEMBER_ORDER = Comparator.nullsFirst(Comparator.naturalOrder());

  public static final Comparator<Edge> DETERMINISTIC_ORDER =
      Comparator.comparing((Edge e) -> e.edge().json())
          .thenComparing(Edge::from)
          .thenComparing(Edge::to)
          .thenComparing(e -> e.anchor().file())
          .thenComparingInt(e -> e.anchor().startLine())
          .thenComparingInt(e -> e.anchor().endLine())
          .thenComparing(e -> e.provenance().json())
          .thenComparing(Edge::member, MEMBER_ORDER)
          .thenComparing(Edge::receiver, MEMBER_ORDER);

  private static void requireText(String value, String what) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(what + " must be non-blank");
    }
  }
}
