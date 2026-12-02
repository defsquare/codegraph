import type { ControlConstruct, EntityId, Literal, NamedArgument, SourceAnchor } from "@codegraph/core";
import { isOperation } from "../boundaries/structure.js";
import { entityName, hasTrait, type CodeGraph } from "../graph.js";

/**
 * How a flow names what it shows, from the model's NAMES only (an id is never parsed, invariant 7): a member is
 * its owner's label and its name (`Session.complete`), a module-level function its name, a nameless invocable
 * the variable it is assigned to, or the constructor of its type, or its parent's label, kind and line
 * (`createAdminApp/arrowFunction@1908`). Display only: the JSON carries ids.
 */
export function flowLabel(graph: CodeGraph, id: EntityId): string {
  return labelOf(graph, id, new Set());
}

function labelOf(graph: CodeGraph, id: EntityId, seen: Set<EntityId>): string {
  const entity = graph.entity(id);
  if (entity === undefined || seen.has(id)) return id;
  seen.add(id);
  const name = entityName(entity);
  const parentId = graph.parentOf(id);
  const parent = parentId === undefined ? undefined : graph.entity(parentId);
  const above = parent === undefined || hasTrait(parent, "TModule") ? undefined : labelOf(graph, parentId as EntityId, seen);
  if (name !== undefined) return above === undefined ? name : `${above}.${name}`;
  if (parent !== undefined && hasTrait(parent, "TType") && above !== undefined) return `${above}.${entity.kind}`;
  if (parent !== undefined && above !== undefined && entityName(parent) !== undefined && !isOperation(parent)) return above;
  const line = (entity as { readonly anchor?: SourceAnchor }).anchor?.span[0];
  const here = line === undefined ? entity.kind : `${entity.kind}@${line}`;
  return above === undefined ? here : `${above}/${here}`;
}

/**
 * The participant of a sequence diagram an entity belongs to: the nearest type at or above it, else its module,
 * else itself. A module-level function's participant is its module, named as the model names it (a path in
 * TypeScript and Python, a package in Java).
 */
export function flowParticipant(graph: CodeGraph, id: EntityId): EntityId {
  let module: EntityId | undefined;
  const seen = new Set<EntityId>();
  for (let cursor: EntityId | undefined = id; cursor !== undefined && !seen.has(cursor); cursor = graph.parentOf(cursor)) {
    seen.add(cursor);
    const entity = graph.entity(cursor);
    if (entity === undefined) break;
    if (hasTrait(entity, "TType")) return cursor;
    if (module === undefined && hasTrait(entity, "TModule")) module = cursor;
  }
  return module ?? id;
}

/**
 * The control constructs a site is written under (MM-9), outermost first, as one line: each by its keyword and
 * the text the model holds for it. The `else` side of a test reads as its negation; a clause of a `switch`
 * names its case, `default` when it has none. Display only: the JSON carries the constructs.
 */
export function flowUnder(under: readonly ControlConstruct[]): string {
  return under.map(constructText).join(" > ");
}

function constructText(construct: ControlConstruct): string {
  const text = "source" in construct && construct.source !== undefined ? construct.source : "";
  const after = (word: string): string => (text === "" ? word : `${word} ${text}`);
  switch (construct.k) {
    case "if":
    case "conditional":
      return construct.branch === "then" ? `if ${text}` : `if not (${text})`;
    case "and":
      return `${text} &&`;
    case "or":
      return `${text} ||`;
    case "nullish":
      return `${text} ??`;
    case "switch":
      return `switch ${text} ${construct.case === undefined ? "default" : `case ${construct.case}`}`;
    case "for":
      return after("for");
    case "forOf":
      return after("for of");
    case "forIn":
      return after("for in");
    case "while":
      return after("while");
    case "doWhile":
      return after("do while");
    case "try":
      return "try";
    case "catch":
      return after("catch");
    case "finally":
      return "finally";
  }
}

/** A site's written arguments (MM-9) as text, in written order: a string between quotes, an invocable by its label. */
export function flowArguments(graph: CodeGraph, args: readonly NamedArgument[]): string {
  return args.map((argument) => literalText(graph, argument.value)).join(", ");
}

function literalText(graph: CodeGraph, value: Literal): string {
  const nameOf = (id: EntityId): string => {
    const entity = graph.entity(id);
    return (entity === undefined ? undefined : (entityName(entity) as string | undefined)) ?? id;
  };
  switch (value.k) {
    case "string":
      return JSON.stringify(value.v);
    case "number":
    case "boolean":
      return String(value.v);
    case "null":
      return "null";
    case "enum":
      return `${nameOf(value.type)}.${value.name}`;
    case "type":
      return nameOf(value.type);
    case "invocable":
      return flowLabel(graph, value.id);
    case "array":
      return `[${value.items.map((item) => literalText(graph, item)).join(", ")}]`;
    case "object":
      return value.entries.length === 0 ? "{}" : `{ ${value.entries.map((entry) => `${entry.name}: ${literalText(graph, entry.value)}`).join(", ")} }`;
    case "annotation":
      return `@${nameOf(value.type)}`;
    case "unevaluated":
      return value.source;
  }
}
