package dev.codegraph.spoon;

import spoon.reflect.declaration.CtAnnotationType;
import spoon.reflect.declaration.CtEnumValue;
import spoon.reflect.declaration.CtField;
import spoon.reflect.declaration.CtInterface;
import spoon.reflect.declaration.CtMethod;

/**
 * MM-8's one question, asked of a declaration: is it evaluated against an
 * instance of the type it is written in? Pass 2 answers it to put
 * {@code TWithReceiver} on an entity and pass 3 to decide whether an access to
 * that entity names a receiver, so the two cannot disagree.
 *
 * <p>Rulings: an annotation element ({@code String value()}) HAS a receiver — it
 * is an abstract method of the annotation interface, read on an annotation
 * instance ({@code audited.value()}). A field of an interface or of an
 * annotation type has none: it is implicitly static (JLS §9.3), written or not.
 * An enum constant has none.
 */
final class Receivers {

  private Receivers() {}

  static boolean of(CtField<?> field) {
    if (field == null || field instanceof CtEnumValue<?> || field.isStatic()) {
      return false;
    }
    return !(field.getDeclaringType() instanceof CtInterface<?>)
        && !(field.getDeclaringType() instanceof CtAnnotationType<?>);
  }

  static boolean of(CtMethod<?> method) {
    return method != null && !method.isStatic();
  }
}
