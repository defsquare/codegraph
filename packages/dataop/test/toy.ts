import type { Edge, Entity, Literal, Model, TypeExpr } from "@codegraph/core";
import { buildGraph, loadModels, type CodeGraph } from "@codegraph/analyzer";
import { lower, print, type DataOpModel, type LowerOptions } from "../src/index.js";

/**
 * Hand-built graphs, written as an extractor would write them: the lowering is
 * developed against these, not against a fixture another step regenerates.
 */

export interface ToyModel {
  readonly lang?: string;
  readonly schemaVersion?: string;
  readonly root?: string;
  readonly entities: readonly Entity[];
  readonly edges?: readonly Edge[];
}

export function modelOf(toy: ToyModel): Model {
  return {
    schemaVersion: toy.schemaVersion ?? "1.2.0",
    lang: toy.lang ?? "java",
    extractor: { name: "toy", version: "0.0.0" },
    root: toy.root ?? "toy/order-service",
    entities: [...toy.entities],
    edges: [...(toy.edges ?? [])],
  };
}

export function graphOf(...toys: readonly ToyModel[]): CodeGraph {
  return buildGraph(loadModels(toys.map(modelOf), { sources: toys.map((_, i) => `toy-${i}`) }).union);
}

/** Lower and print a toy model in one step. */
export function lowered(toy: ToyModel, options: LowerOptions = {}): { model: DataOpModel; text: string } {
  const model = lower(graphOf(toy), options);
  return { model, text: print(model) };
}

const anchorAt = (line: number, file = "T.java"): { anchor: { file: string; span: [number, number] } } => ({
  anchor: { file, span: [line, line] },
});

interface Common {
  readonly stub?: boolean;
  readonly kind?: string;
  readonly line?: number;
  readonly file?: string;
}

export function pkg(id: string, name: string, options: Common & { readonly parent?: string } = {}): Entity {
  return {
    id,
    kind: options.kind ?? "package",
    traits: ["TNamed", "TModule", "TWithChildren", ...(options.parent === undefined ? [] : ["TChildOf"])],
    name,
    isStub: options.stub ?? false,
    definedIn: [],
    ...(options.parent === undefined ? {} : { parent: options.parent }),
  } as Entity;
}

export function type(id: string, name: string | undefined, parent: string | undefined, options: Common = {}): Entity {
  const traits = ["TType", "TWithChildren"];
  if (name !== undefined) traits.push("TNamed");
  if (parent !== undefined) traits.push("TChildOf");
  if (options.stub !== true) traits.push("TSourceAnchor");
  return {
    id,
    kind: options.kind ?? "class",
    traits,
    ...(name === undefined ? {} : { name }),
    isStub: options.stub ?? false,
    ...(parent === undefined ? {} : { parent }),
    ...(options.stub === true ? {} : anchorAt(options.line ?? 1, options.file)),
  } as Entity;
}

interface Typed {
  readonly typeExpr?: TypeExpr;
  readonly declaredType?: string;
}

export function field(
  id: string,
  name: string,
  parent: string,
  options: Common & Typed & { readonly receiver?: boolean; readonly value?: Literal } = {},
): Entity {
  const traits = ["TNamed", "TStructural", "TChildOf", "TTypedEntity", "TSourceAnchor"];
  if (options.receiver === true) traits.push("TWithReceiver");
  if (options.value !== undefined) traits.push("TWithValue");
  return {
    id,
    kind: options.kind ?? "attribute",
    traits,
    name,
    parent,
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.typeExpr === undefined ? {} : { typeExpr: options.typeExpr }),
    ...(options.value === undefined ? {} : { value: options.value }),
    ...anchorAt(options.line ?? 1, options.file),
  } as Entity;
}

export function param(id: string, name: string | undefined, parent: string, options: Typed = {}): Entity {
  const traits = ["TStructural", "TChildOf", "TTypedEntity"];
  if (name !== undefined) traits.push("TNamed");
  return {
    id,
    kind: "parameter",
    traits,
    ...(name === undefined ? {} : { name }),
    parent,
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.typeExpr === undefined ? {} : { typeExpr: options.typeExpr }),
  } as Entity;
}

export function method(
  id: string,
  name: string | undefined,
  parent: string,
  options: Common &
    Typed & {
      readonly params?: readonly string[];
      readonly receiver?: boolean;
      readonly attachedTo?: string;
      readonly cyclomatic?: number;
    } = {},
): Entity {
  const traits = ["TInvocable", "TWithParameters", "TChildOf", "TSourceAnchor", "TTypedEntity"];
  if (name !== undefined) traits.push("TNamed");
  if (options.receiver === true) traits.push("TWithReceiver");
  if (options.attachedTo !== undefined) traits.push("TAttachedTo");
  if (options.cyclomatic !== undefined) traits.push("TMetrics");
  return {
    id,
    kind: options.kind ?? (name === undefined ? "constructor" : "method"),
    traits,
    ...(name === undefined ? {} : { name }),
    parent,
    signature: `${name ?? "<init>"}()`,
    parameters: [...(options.params ?? [])],
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.typeExpr === undefined ? {} : { typeExpr: options.typeExpr }),
    ...(options.attachedTo === undefined ? {} : { attachedTo: options.attachedTo }),
    ...(options.cyclomatic === undefined ? {} : { metrics: { cyclomatic: options.cyclomatic } }),
    ...anchorAt(options.line ?? 1, options.file),
  } as Entity;
}

export function lambda(
  id: string,
  parent: string,
  options: Common & { readonly params?: readonly string[]; readonly endLine?: number } = {},
): Entity {
  const line = options.line ?? 1;
  return {
    id,
    kind: options.kind ?? "lambda",
    traits: ["TInvocable", "TWithParameters", "TChildOf", "TSourceAnchor"],
    parent,
    signature: "lambda()",
    parameters: [...(options.params ?? [])],
    anchor: { file: options.file ?? "T.java", span: [line, options.endLine ?? line] },
  } as Entity;
}

export function edge(
  kind: Edge["edge"],
  from: string,
  to: string,
  extra: Record<string, unknown> = {},
): Edge {
  const base = { edge: kind, from, to, provenance: "declared", anchor: { file: "T.java", span: [1, 1] } };
  const access = kind === "access" ? { isRead: true, isWrite: false } : {};
  const annotation = kind === "annotationUse" ? { arguments: [] } : {};
  return { ...base, ...access, ...annotation, ...extra } as Edge;
}

/** The Java standard library stubs the type table names. */
export function javaStubs(): Entity[] {
  return [
    pkg("java:java.lang", "java.lang", { stub: true }),
    pkg("java:java.util", "java.util", { stub: true }),
    type("java:java.lang/String", "String", "java:java.lang", { stub: true }),
    type("java:java.lang/Integer", "Integer", "java:java.lang", { stub: true }),
    type("java:java.lang/Boolean", "Boolean", "java:java.lang", { stub: true }),
    type("java:java.util/List", "List", "java:java.util", { stub: true }),
    type("java:java.util/Optional", "Optional", "java:java.util", { stub: true }),
    type("java:java.util/Map", "Map", "java:java.util", { stub: true }),
  ];
}
