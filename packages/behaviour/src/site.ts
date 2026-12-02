import type { Edge, EntityId } from "@codegraph/core";
import { entityName, flowLabel, type CodeGraph } from "@codegraph/analyzer";
import type { Condition } from "./model.js";

/**
 * WHAT A SITE WRITES (MM-9), as the document shows it: the arguments of a
 * call or a raise as text, and the control constructs it is written under.
 * Read from the edge and nowhere else: a model whose extractor does not say
 * gives no argument and no condition, never a guess from the source.
 */

/** A written value, as core's `Literal` (§1.6), read structurally so an older model's edge is simply one without. */
interface WrittenValue {
  readonly k: string;
  readonly v?: string | boolean;
  readonly source?: string;
  readonly type?: EntityId;
  readonly name?: string;
  readonly id?: EntityId;
  readonly items?: readonly WrittenValue[];
  readonly entries?: readonly { readonly name: string; readonly value: WrittenValue }[];
  readonly arguments?: readonly { readonly name: string; readonly value: WrittenValue }[];
}

export interface WrittenArgument {
  /** The argument as text, whatever it is. */
  readonly text: string;
  /** Its value when it is a written string. */
  readonly string?: string;
}

const nameOf = (graph: CodeGraph, id: EntityId | undefined): string => {
  const entity = id === undefined ? undefined : graph.entity(id);
  return (entity === undefined ? undefined : entityName(entity)) ?? id ?? "?";
};

function textOf(graph: CodeGraph, value: WrittenValue): string {
  switch (value.k) {
    case "string":
    case "number":
    case "boolean":
      return String(value.v);
    case "null":
      return "null";
    case "enum":
      return `${nameOf(graph, value.type)}.${value.name ?? "?"}`;
    case "type":
      return nameOf(graph, value.type);
    case "invocable":
      return value.id === undefined ? "?" : flowLabel(graph, value.id);
    case "array":
      return `[${(value.items ?? []).map((item) => textOf(graph, item)).join(", ")}]`;
    case "object":
      return `{ ${(value.entries ?? []).map((entry) => `${entry.name}: ${textOf(graph, entry.value)}`).join(", ")} }`;
    case "annotation":
      return `@${nameOf(graph, value.type)}`;
    default:
      return value.source ?? "?";
  }
}

/** The arguments an edge's site writes, in written order; none when the model does not say. */
export function writtenArguments(graph: CodeGraph, edge: Edge | undefined): WrittenArgument[] {
  const written = (edge as { readonly arguments?: readonly { readonly name: string; readonly value: WrittenValue }[] } | undefined)?.arguments ?? [];
  return written.map((argument) => ({ text: textOf(graph, argument.value), ...(argument.value.k === "string" && typeof argument.value.v === "string" ? { string: argument.value.v } : {}) }));
}

/** The constructs an edge's site is written under, outermost first; none when the model does not say. */
export function conditionsOf(edge: Edge | undefined): Condition[] {
  const under =
    (edge as { readonly under?: readonly { readonly k: string; readonly source?: string; readonly branch?: "then" | "else"; readonly case?: string; readonly anchor: { readonly span: readonly [number, number] } }[] } | undefined)?.under ?? [];
  return under.map((construct) => ({
    k: construct.k,
    ...(construct.source === undefined ? {} : { source: construct.source }),
    ...(construct.branch === undefined ? {} : { branch: construct.branch }),
    ...(construct.case === undefined ? {} : { case: construct.case }),
    line: construct.anchor.span[0],
  }));
}
