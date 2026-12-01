package dev.codegraph.spoon;

import spoon.reflect.CtModel;
import spoon.reflect.reference.CtArrayTypeReference;
import spoon.reflect.reference.CtTypeParameterReference;
import spoon.reflect.reference.CtTypeReference;
import spoon.reflect.visitor.filter.TypeFilter;
import spoon.support.SpoonClassNotFoundException;

/**
 * The stderr RESOLUTION SUMMARY required by PLAN.md §5.3, and the number M2 is
 * judged on: the share of type references Spoon could resolve in noClasspath
 * mode (target ≥ ~85% on a real corpus).
 *
 * <p>Resolvability is measured as {@code getTypeDeclaration() != null}. That is
 * the practical signal, not corpus membership: it is also true for JDK types on
 * the classpath. Membership is {@link CorpusWhitelist}'s job and nothing else's.
 *
 * @param totalTypeReferences every {@link CtTypeReference} in the model, type
 *     variables and {@code <nulltype>} excluded — neither is a resolution
 *     question (see {@link #measure})
 * @param resolvedTypeReferences those with a reachable declaration
 * @param entityCount entities written, stubs included
 * @param stubCount entities with {@code isStub: true}
 * @param edgeCount edges written
 * @param droppedSelfEdges edges dropped because {@code from == to} (METAMODEL.md §4)
 * @param ancestorAttributedCalls call sites charged to the one library ancestor
 *     that could answer ({@code derived}; {@link AncestorCallLookup})
 * @param ambiguousAncestorCalls call sites dropped because two library ancestors could answer
 */
public record ResolutionStats(
    long totalTypeReferences,
    long resolvedTypeReferences,
    int entityCount,
    int stubCount,
    int edgeCount,
    int droppedSelfEdges,
    int ancestorAttributedCalls,
    int ambiguousAncestorCalls) {

  /** Spoon's static type for the {@code null} literal — a pseudo-type, not a type. */
  private static final String NULL_TYPE = "<nulltype>";

  /**
   * Counts type references over the whole model; the pass is read-only.
   *
   * <p>Two kinds of reference are excluded, for one reason: they name nothing
   * that could ever have a declaration, so counting them measures the corpus's
   * writing style rather than what the extractor could see. A type variable is
   * the long-standing case. {@code <nulltype>} is the other, found by auditing a
   * real corpus: on apache/commons-lang it was <b>all 1466</b> of the references
   * previously reported unresolved, so the headline rate was a function of how
   * many {@code return null;} statements the corpus contains. The extractor
   * already refuses to make either one an entity; the metric must agree with it.
   */
  public static ResolutionStats measure(CtModel model) {
    long total = 0;
    long resolved = 0;
    for (CtTypeReference<?> reference :
        model.getElements(new TypeFilter<CtTypeReference<?>>(CtTypeReference.class))) {
      if (reference instanceof CtTypeParameterReference
          || NULL_TYPE.equals(reference.getSimpleName())) {
        continue;
      }
      total++;
      if (resolves(reference)) {
        resolved++;
      }
    }
    return new ResolutionStats(total, resolved, 0, 0, 0, 0, 0, 0);
  }

  /**
   * {@code getTypeDeclaration() != null}, except that an array is answered from its
   * element type: Spoon would build the array's {@code Class} reflectively, which a
   * native image cannot do for an array class it did not compile in ({@code
   * float[][]}). Same answer as Spoon on a JVM — {@code ArrayResolutionTest} holds it.
   */
  static boolean resolves(CtTypeReference<?> reference) {
    if (!(reference instanceof CtArrayTypeReference<?> array)) {
      try {
        return reference.getTypeDeclaration() != null;
      } catch (RuntimeException e) {
        // Spoon failing to build a shadow (Thread.State in a native image) is a
        // reference it could not resolve — EdgeExtractor already reads it that way.
        return false;
      }
    }
    if (array.getFactory().Type().get(array.getQualifiedName()) != null) {
      return true;
    }
    try {
      array.getArrayType().getActualClass();
      return true;
    } catch (SpoonClassNotFoundException e) {
      return false;
    }
  }

  public ResolutionStats withOutput(int entityCount, int stubCount, int edgeCount, int droppedSelfEdges) {
    return new ResolutionStats(
        totalTypeReferences,
        resolvedTypeReferences,
        entityCount,
        stubCount,
        edgeCount,
        droppedSelfEdges,
        ancestorAttributedCalls,
        ambiguousAncestorCalls);
  }

  public ResolutionStats withAncestorCalls(int attributed, int ambiguous) {
    return new ResolutionStats(
        totalTypeReferences,
        resolvedTypeReferences,
        entityCount,
        stubCount,
        edgeCount,
        droppedSelfEdges,
        attributed,
        ambiguous);
  }

  public long unresolvedTypeReferences() {
    return totalTypeReferences - resolvedTypeReferences;
  }

  public double resolutionRate() {
    return totalTypeReferences == 0 ? 1.0 : (double) resolvedTypeReferences / totalTypeReferences;
  }

  /** Human-readable, one fact per line — this is what lands on stderr. */
  public String summary() {
    return """
        RESOLUTION SUMMARY
          type references : %d
          resolved        : %d
          unresolved      : %d
          resolution rate : %.1f%%
          entities        : %d (stubs: %d)
          edges           : %d (self-edges dropped: %d)
          ancestor-attributed : %d (derived)
          ambiguous-ancestor  : %d (dropped)"""
        .formatted(
            totalTypeReferences,
            resolvedTypeReferences,
            unresolvedTypeReferences(),
            resolutionRate() * 100.0,
            entityCount,
            stubCount,
            edgeCount,
            droppedSelfEdges,
            ancestorAttributedCalls,
            ambiguousAncestorCalls);
  }
}
