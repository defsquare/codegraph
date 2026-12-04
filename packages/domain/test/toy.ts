import type { Edge, Entity, Literal, Model, TypeExpr } from "@codegraph/core";
import { buildGraph, loadModels, type CodeGraph } from "@codegraph/analyzer";
import {
  lower,
  print,
  type DomainModel,
  type LowerOptions,
  type ModuleReading,
  type OperationReading,
  type Reading,
  type Readings,
  type TypeReading,
} from "../src/index.js";

/**
 * Hand-built graphs and readings, written as an extractor and explain would
 * write them: each row of PLAN.md §31.7 is pinned on one of these.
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

export function graphOf(toy: ToyModel): CodeGraph {
  return buildGraph(loadModels(modelOf(toy), { sources: ["toy"] }).union);
}

export function readingsOf(entries: Readonly<Record<string, Reading>>): Readings {
  return new Map(Object.entries(entries));
}

/** Lower and print a toy model in one step. */
export function lowered(
  toy: ToyModel,
  readings: Readonly<Record<string, Reading>> = {},
  options: LowerOptions = {},
): { model: DomainModel; text: string } {
  const model = lower(graphOf(toy), readingsOf(readings), options);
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

export function pkg(id: string, name: string, options: Common & { readonly parent?: string; readonly definedIn?: readonly string[] } = {}): Entity {
  return {
    id,
    kind: options.kind ?? "package",
    traits: ["TNamed", "TModule", "TWithChildren", ...(options.parent === undefined ? [] : ["TChildOf"])],
    name,
    isStub: options.stub ?? false,
    definedIn: [...(options.definedIn ?? [])],
    ...(options.parent === undefined ? {} : { parent: options.parent }),
  } as Entity;
}

export function type(id: string, name: string, parent: string, options: Common = {}): Entity {
  const traits = ["TType", "TWithChildren", "TNamed", "TChildOf"];
  if (options.stub !== true) traits.push("TSourceAnchor");
  return {
    id,
    kind: options.kind ?? "class",
    traits,
    name,
    isStub: options.stub ?? false,
    parent,
    ...(options.stub === true ? {} : anchorAt(options.line ?? 1, options.file)),
  } as Entity;
}

export function field(
  id: string,
  name: string,
  parent: string,
  options: Common & { readonly typeExpr?: TypeExpr; readonly declaredType?: string; readonly receiver?: boolean; readonly value?: Literal } = {},
): Entity {
  const traits = ["TNamed", "TStructural", "TChildOf", "TTypedEntity", "TSourceAnchor"];
  if (options.receiver !== false) traits.push("TWithReceiver");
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

export function method(
  id: string,
  name: string,
  parent: string,
  options: Common & { readonly params?: readonly string[]; readonly typeExpr?: TypeExpr; readonly receiver?: boolean; readonly endLine?: number } = {},
): Entity {
  const line = options.line ?? 1;
  return {
    id,
    kind: options.kind ?? "method",
    traits: ["TInvocable", "TWithParameters", "TChildOf", "TSourceAnchor", "TNamed", "TTypedEntity", ...(options.receiver === false ? [] : ["TWithReceiver"])],
    name,
    parent,
    signature: `${name}()`,
    parameters: [...(options.params ?? [])],
    ...(options.typeExpr === undefined ? {} : { typeExpr: options.typeExpr }),
    anchor: { file: options.file ?? "T.java", span: [line, options.endLine ?? line] },
  } as Entity;
}

export function param(id: string, name: string, parent: string, typeExpr?: TypeExpr): Entity {
  return {
    id,
    kind: "parameter",
    traits: ["TNamed", "TStructural", "TChildOf", "TTypedEntity"],
    name,
    parent,
    ...(typeExpr === undefined ? {} : { typeExpr }),
  } as Entity;
}

/** An operation reading with every field of §31.3 empty, then what the test sets. */
export function operationReading(extra: Partial<OperationReading> = {}): OperationReading {
  return {
    level: "operation",
    name: "an operation",
    description: "does something",
    safe: true,
    idempotent: null,
    handles: null,
    emits: [],
    preconditions: [],
    usesSpi: [],
    rules: [],
    confidence: 0.9,
    ...extra,
  };
}

export function edge(kind: Edge["edge"], from: string, to: string, extra: Record<string, unknown> = {}): Edge {
  const base = { edge: kind, from, to, provenance: "declared", anchor: { file: "T.java", span: [1, 1] } };
  const access = kind === "access" ? { isRead: true, isWrite: false } : {};
  const annotation = kind === "annotationUse" ? { arguments: [] } : {};
  return { ...base, ...access, ...annotation, ...extra } as Edge;
}

export const named = (id: string, args?: TypeExpr[]): TypeExpr => (args === undefined ? { k: "named", type: id } : { k: "named", type: id, args });
export const primitive = (name: string): TypeExpr => ({ k: "primitive", name });

/** A type reading with every field of §31.3 empty, then what the test sets. */
export function typeReading(concept: TypeReading["concept"], extra: Partial<TypeReading> = {}): TypeReading {
  return {
    level: "type",
    name: extra.name ?? "a type",
    description: extra.description ?? `a ${concept}`,
    concept,
    eventKind: null,
    interfaceRole: null,
    syncPattern: null,
    identity: null,
    contains: [],
    repositoryFor: null,
    about: null,
    sourcedFrom: null,
    invariants: [],
    stateMachine: null,
    confidence: 0.9,
    ...extra,
  };
}

export function moduleReading(extra: Partial<ModuleReading> = {}): ModuleReading {
  return {
    level: "module",
    name: "a module",
    description: "a module",
    serviceKind: null,
    boundedContextHint: null,
    sharedKernelHint: null,
    ubiquitousLanguage: [],
    confidence: 0.9,
    ...extra,
  };
}

/** The Java standard library stubs the type table names. */
export function javaStubs(): Entity[] {
  return [
    pkg("java:java.lang", "java.lang", { stub: true }),
    pkg("java:java.util", "java.util", { stub: true }),
    pkg("java:jakarta.persistence", "jakarta.persistence", { stub: true }),
    type("java:java.lang/String", "String", "java:java.lang", { stub: true }),
    type("java:java.lang/StringBuilder", "StringBuilder", "java:java.lang", { stub: true }),
    type("java:java.util/List", "List", "java:java.util", { stub: true }),
    type("java:java.util/Set", "Set", "java:java.util", { stub: true }),
    type("java:java.util/Optional", "Optional", "java:java.util", { stub: true }),
    type("java:java.util/UUID", "UUID", "java:java.util", { stub: true }),
    type("java:jakarta.persistence/Id", "Id", "java:jakarta.persistence", { stub: true, kind: "annotation" }),
  ];
}
