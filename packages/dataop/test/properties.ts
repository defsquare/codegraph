import type { Edge, EntityId } from "@codegraph/core";
import { containingModule, type CodeGraph } from "@codegraph/analyzer";
import type { DataOpModel, DataOpType, EdgeClause, OperationDecl, QName, StructDecl } from "../src/index.js";
import { balanced, lex, parse } from "./grammar.js";

/**
 * The three properties that stand in for a parser (PLAN.md §26.6), as
 * functions returning the violations they find — empty means the property
 * holds. They read the graph and the model value; none of them reuses the
 * lowering's own code paths.
 */

/** Lexical: every token lexes, braces balance, and the text parses — so no name a keyword or non-bare is printed bare. */
export function lexicalViolations(text: string): string[] {
  try {
    const tokens = lex(text);
    if (!balanced(tokens)) return ["braces or parentheses do not balance"];
    parse(text);
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

const key = (segments: readonly string[]): string => segments.join("\u0000");
const abs = (name: QName): string => key([...(name.module ?? []), ...name.path]);

/** Closure (Specy's rule 9): every reference resolves to a declaration or a printed external. */
export function closureViolations(model: DataOpModel): string[] {
  const structs = new Map<string, StructDecl>();
  const externalStructs = new Set<string>();
  const externalModules = new Set<string>();
  const modules = new Set<string>();
  const operations = new Map<string, OperationDecl[]>();
  const globals = new Set<string>();
  const addOperation = (path: readonly string[], op: OperationDecl): void => {
    const list = operations.get(key(path));
    if (list === undefined) operations.set(key(path), [op]);
    else list.push(op);
  };
  for (const decl of model.externals) (decl.kind === "external-module" ? externalModules : externalStructs).add(abs(decl.name));
  for (const module of model.modules) {
    modules.add(key(module.segments));
    for (const decl of module.externals) (decl.kind === "external-module" ? externalModules : externalStructs).add(abs(decl.name));
    for (const global of module.globals) globals.add(key([...module.segments, global.name]));
    for (const op of module.operations) addOperation([...module.segments, op.name], op);
    for (const struct of module.structs) {
      structs.set(key([...module.segments, struct.name]), struct);
      for (const global of struct.globals) globals.add(key([...module.segments, struct.name, global.name]));
      for (const op of struct.operations) addOperation([...module.segments, struct.name, op.name], op);
    }
  }

  const out: string[] = [];
  const where = (at: string, what: string): void => {
    out.push(`${at}: ${what}`);
  };
  const checkType = (type: DataOpType | undefined, at: string): void => {
    if (type === undefined) return;
    switch (type.k) {
      case "ref": {
        const name = abs(type.ref.name);
        const known = type.ref.kind === "struct" ? structs.has(name) : type.ref.kind === "external-struct" ? externalStructs.has(name) : false;
        if (!known) where(at, `type ${name.replaceAll("\u0000", ".")} (${type.ref.kind}) is not declared`);
        return;
      }
      case "array":
      case "nullable":
        checkType(type.of, at);
        return;
      case "function":
        type.params.forEach((param) => checkType(param, at));
        checkType(type.returns, at);
        return;
      default:
        return;
    }
  };

  for (const decl of [...model.externals, ...model.modules.flatMap((module) => module.externals)]) {
    if (decl.kind === "external-struct" && decl.name.module !== null) {
      const module = key(decl.name.module);
      if (!externalModules.has(module) && !modules.has(module)) where(`external struct ${abs(decl.name)}`, "its module is not declared");
    }
  }

  // A nameless invocable lowered as an operation has no name of its own to tell it from its neighbours: its must be unique.
  const checkStandaloneNames = (ops: readonly OperationDecl[], at: string): void => {
    for (const op of ops) {
      if (op.standalone !== undefined && ops.filter((other) => other.name === op.name).length > 1) where(`${at}.${op.name}`, "a nameless operation's name is not unique in its container");
    }
  };
  for (const module of model.modules) {
    checkStandaloneNames(module.operations, module.segments.join("."));
    for (const struct of module.structs) checkStandaloneNames(struct.operations, `${module.segments.join(".")}.${struct.name}`);
  }

  const checkOperation = (op: OperationDecl, at: string, enclosing: StructDecl | undefined): void => {
    op.params.forEach((param) => checkType(param.type, `${at}(${param.name})`));
    checkType(op.returns, at);
    if (op.on !== undefined && op.on !== "module" && !structs.has(abs(op.on))) where(at, `on ${abs(op.on)}: not a struct of the model (rule 14)`);
    if (op.on === "module" && enclosing === undefined) where(at, "on module at module level (rule 14)");
    const receiver = op.on === undefined ? enclosing : op.on === "module" ? undefined : structs.get(abs(op.on));
    for (const error of op.errors) {
      const name = abs(error.payload.name);
      if (!structs.has(name) && !externalStructs.has(name)) where(at, `error payload ${name} is not declared`);
    }
    for (const item of op.dependsOn) {
      const targets = operations.get(abs(item.ref));
      if (targets === undefined) where(at, `depends on ${abs(item.ref)}: no such operation`);
      else if (targets.length > 1 && item.disambiguator === undefined) where(at, `depends on ${abs(item.ref)}: overloaded, no disambiguator (rule 8)`);
      item.disambiguator?.forEach((type) => checkType(type, at));
    }
    for (const item of op.uses) {
      const name = abs(item.ref.name);
      if (!(item.ref.kind === "external-struct" ? externalStructs : externalModules).has(name)) where(at, `uses ${name}: not an external declaration (rule 26)`);
    }
    for (const item of [...op.reads, ...op.writes]) {
      if (item.k === "global" && !globals.has(abs(item.ref))) where(at, `access ${abs(item.ref)}: no such global`);
      if (item.k === "self") {
        if (receiver === undefined) where(at, `_.${item.field} in an operation attached to nothing (rule 14)`);
        else if (!receiver.fields.some((field) => field.name === item.field)) where(at, `_.${item.field}: not a field of ${receiver.name}`);
      }
      if (item.k === "param") {
        const param = op.params.find((candidate) => candidate.name === item.param);
        const type = param?.type;
        const struct = type?.k === "ref" && type.ref.kind === "struct" ? structs.get(abs(type.ref.name)) : undefined;
        if (struct === undefined) where(at, `${item.param}.${item.field}: the parameter is not typed by a struct of the model (rule 27)`);
        else if (!struct.fields.some((field) => field.name === item.field)) where(at, `${item.param}.${item.field}: not a field of ${struct.name}`);
      }
    }
  };

  for (const module of model.modules) {
    const at = module.segments.join(".");
    module.globals.forEach((global) => checkType(global.type, `${at}.${global.name}`));
    module.operations.forEach((op) => checkOperation(op, `${at}.${op.name}`, undefined));
    for (const struct of module.structs) {
      struct.fields.forEach((field) => checkType(field.type, `${at}.${struct.name}.${field.name}`));
      struct.globals.forEach((global) => checkType(global.type, `${at}.${struct.name}.${global.name}`));
      struct.operations.forEach((op) => checkOperation(op, `${at}.${struct.name}.${op.name}`, struct));
    }
  }
  return out;
}

const CLAUSE_EDGE: Readonly<Record<EdgeClause, Edge["edge"]>> = {
  errors: "throws",
  "depends on": "invocation",
  uses: "invocation",
  reads: "access",
  writes: "access",
};

/**
 * Agreement with the graph: every clause item is backed by an edge of the
 * right kind from the operation or something folded into it, and every edge of
 * the three kinds leaving a lowered declaration is declared or counted — once.
 */
export function agreementViolations(graph: CodeGraph, model: DataOpModel): string[] {
  const out: string[] = [];
  const operations = new Map<EntityId, OperationDecl>();
  for (const module of model.modules) {
    for (const op of module.operations) operations.set(op.entity, op);
    for (const struct of module.structs) for (const op of struct.operations) operations.set(op.entity, op);
  }
  const loweredModules = new Set(model.modules.map((module) => module.entity));

  // Both ways: the edges the model must account for, computed here from the graph alone.
  const expected = graph.edges.filter((edge) => {
    if (edge.edge !== "invocation" && edge.edge !== "access" && edge.edge !== "throws") return false;
    const from = graph.entity(edge.from);
    if (from === undefined || graph.isStub(edge.from)) return false;
    const module = containingModule(graph, edge.from);
    return module === undefined || loweredModules.has(module);
  });
  const seen = new Map<Edge, number>();
  for (const entry of model.ledger) seen.set(entry.edge, (seen.get(entry.edge) ?? 0) + 1);
  for (const edge of expected) {
    const count = seen.get(edge) ?? 0;
    if (count !== 1) out.push(`${edge.edge} ${edge.from} -> ${edge.to}: in the ledger ${count} times`);
  }
  if (model.ledger.length !== expected.length) out.push(`ledger holds ${model.ledger.length} edges, the graph ${expected.length}`);
  const counted = Object.values(model.summary.edgesNotDeclared).reduce((total, count) => total + (count ?? 0), 0);
  if (model.summary.edgesDeclared + counted !== expected.length) {
    out.push(`summary counts ${model.summary.edgesDeclared} + ${counted}, the graph ${expected.length}`);
  }

  const within = (id: EntityId, op: OperationDecl): boolean => {
    if (op.sources.includes(id)) return true;
    const seenIds = new Set<EntityId>();
    for (let cursor = graph.parentOf(id); cursor !== undefined && !seenIds.has(cursor); cursor = graph.parentOf(cursor)) {
      seenIds.add(cursor);
      if (op.sources.includes(cursor)) return true;
    }
    return false;
  };
  /** The nearest self-or-ancestor of an entity that the model declares as an operation: what its edges belong to. */
  const nearest = (id: EntityId): EntityId | undefined => {
    const seenIds = new Set<EntityId>();
    for (let cursor: EntityId | undefined = id; cursor !== undefined && !seenIds.has(cursor); cursor = graph.parentOf(cursor)) {
      seenIds.add(cursor);
      if (operations.has(cursor)) return cursor;
    }
    return undefined;
  };
  for (const entry of model.ledger) {
    if (!("declared" in entry.outcome)) continue;
    const op = entry.operation === undefined ? undefined : operations.get(entry.operation);
    if (op === undefined) out.push(`declared edge ${entry.edge.from} -> ${entry.edge.to} is charged to no operation of the model`);
    else if (!within(entry.edge.from, op)) out.push(`edge from ${entry.edge.from} charged to ${op.name}, which neither is nor folds it`);
    else if (nearest(entry.edge.from) !== op.entity) out.push(`edge from ${entry.edge.from} charged to ${op.name}, past the nearest operation above it`);
    for (const clause of entry.outcome.declared) if (CLAUSE_EDGE[clause] !== entry.edge.edge) out.push(`a ${entry.edge.edge} edge declared a ${clause} item`);
  }

  for (const op of operations.values()) {
    const backing = (clause: EdgeClause): Edge[] =>
      model.ledger
        .filter((entry) => entry.operation === op.entity && "declared" in entry.outcome && entry.outcome.declared.includes(clause))
        .map((entry) => entry.edge);
    const clauses: [EdgeClause, readonly unknown[]][] = [
      ["errors", op.errors],
      ["depends on", op.dependsOn],
      ["uses", op.uses],
      ["reads", op.reads],
      ["writes", op.writes],
    ];
    for (const [clause, items] of clauses) {
      if (items.length > 0 && backing(clause).length === 0) out.push(`${op.name}: ${clause} has items and no edge behind them`);
    }
    for (const item of op.dependsOn) {
      const ok = backing("depends on").some((edge) => edge.to === item.target || (edge.candidates ?? []).includes(item.target));
      if (!ok) out.push(`${op.name}: depends on ${item.ref.path.join(".")} has no invocation to ${item.target}`);
    }
    for (const [clause, items] of [["reads", op.reads], ["writes", op.writes]] as const) {
      for (const item of items) {
        if (!backing(clause).some((edge) => edge.to === item.target)) out.push(`${op.name}: ${clause} item has no access to ${item.target}`);
      }
    }
  }
  return out;
}
