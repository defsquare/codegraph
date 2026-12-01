import type { DataOpType, QName, Ref } from "./model.js";

/**
 * Canonical keys over NAMES: what the lowering dedups and orders by. None of
 * them reads an id, so the output's order is a function of the names the
 * model holds and of nothing a producer is free to choose (§26.9).
 */

/** UTF-16 code-unit order, the order every codegraph artifact uses. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** NUL separates segments: no name a model holds may make two QNames collide. */
export function qnameKey(name: QName): string {
  return `${name.module === null ? "\u0001" : name.module.join("\u0000")}\u0002${name.path.join("\u0000")}`;
}

export function refKey(ref: Ref): string {
  return `${ref.kind}\u0003${qnameKey(ref.name)}`;
}

/** A type's canonical text: equal exactly when the constructor trees are equal. */
export function typeKey(type: DataOpType): string {
  switch (type.k) {
    case "scalar":
      return type.name;
    case "array":
      return `array<${typeKey(type.of)}>`;
    case "nullable":
      return `${typeKey(type.of)}?`;
    case "ref":
      return [...(type.ref.name.module ?? []), ...type.ref.name.path].join(".");
    case "function":
      return `(${type.params.map(typeKey).join(", ")}) -> ${type.returns === undefined ? "void" : typeKey(type.returns)}`;
    case "opaque":
      return `opaque ${JSON.stringify(type.text)}`;
  }
}
