import type {
  DataOpModel,
  DataOpType,
  LoweringSummary,
  NotDeclaredReason,
  OperationDecl,
} from "./model.js";
import { NOT_DECLARED_REASONS } from "./model.js";

/**
 * What was lowered and what was not, counted from the model itself — so the
 * summary on stderr and the text on stdout cannot disagree.
 */

export interface LoweringTally {
  readonly foldedInvocables: number;
  readonly unplacedInvocables: number;
  readonly skipped: Readonly<Record<string, number>>;
  readonly shadowedFields: number;
  readonly ambiguousOverloads: number;
}

function opaqueIn(type: DataOpType | undefined): { opaque: number; unknown: number } {
  if (type === undefined) return { opaque: 0, unknown: 0 };
  switch (type.k) {
    case "opaque":
      return { opaque: 1, unknown: type.text === "?" ? 1 : 0 };
    case "array":
    case "nullable":
      return opaqueIn(type.of);
    case "function": {
      const all = [...type.params, ...(type.returns === undefined ? [] : [type.returns])].map(opaqueIn);
      return all.reduce((sum, one) => ({ opaque: sum.opaque + one.opaque, unknown: sum.unknown + one.unknown }), { opaque: 0, unknown: 0 });
    }
    default:
      return { opaque: 0, unknown: 0 };
  }
}

export function summarize(model: Omit<DataOpModel, "summary">, tally: LoweringTally): LoweringSummary {
  const operations: OperationDecl[] = [];
  let structs = 0;
  let fields = 0;
  let flattenedFields = 0;
  let globals = 0;
  const types: (DataOpType | undefined)[] = [];
  let opaqueValues = 0;
  for (const module of model.modules) {
    operations.push(...module.operations);
    globals += module.globals.length;
    for (const global of module.globals) {
      types.push(global.type);
      if (global.value.k === "opaque") opaqueValues += 1;
    }
    for (const struct of module.structs) {
      structs += 1;
      fields += struct.fields.length;
      flattenedFields += struct.fields.filter((field) => field.inheritedFrom !== undefined).length;
      types.push(...struct.fields.map((field) => field.type));
      globals += struct.globals.length;
      for (const global of struct.globals) {
        types.push(global.type);
        if (global.value.k === "opaque") opaqueValues += 1;
      }
      operations.push(...struct.operations);
    }
  }
  for (const operation of operations) {
    types.push(...operation.params.map((param) => param.type));
    if (!operation.constructor) types.push(operation.returns);
  }
  const opaque = types.map(opaqueIn).reduce((sum, one) => ({ opaque: sum.opaque + one.opaque, unknown: sum.unknown + one.unknown }), { opaque: 0, unknown: 0 });

  const edgesNotDeclared: Partial<Record<NotDeclaredReason, number>> = {};
  let edgesDeclared = 0;
  for (const entry of model.ledger) {
    if ("declared" in entry.outcome) edgesDeclared += 1;
    else edgesNotDeclared[entry.outcome.notDeclared] = (edgesNotDeclared[entry.outcome.notDeclared] ?? 0) + 1;
  }
  const allExternals = [...model.externals, ...model.modules.flatMap((module) => module.externals)];
  return {
    modules: model.modules.length,
    structs,
    fields,
    flattenedFields,
    shadowedFields: tally.shadowedFields,
    globals,
    operations: operations.length,
    constructors: operations.filter((operation) => operation.constructor).length,
    entries: operations.filter((operation) => operation.entry === "firm").length,
    candidateEntries: operations.filter((operation) => operation.entry === "candidate").length,
    externalModules: allExternals.filter((decl) => decl.kind === "external-module").length,
    externalStructs: allExternals.filter((decl) => decl.kind === "external-struct").length,
    opaqueTypes: opaque.opaque,
    unknownTypes: opaque.unknown,
    opaqueValues,
    standaloneUnenclosed: operations.filter((operation) => operation.standalone === "unenclosed").length,
    standaloneEntries: operations.filter((operation) => operation.standalone === "entry").length,
    foldedInvocables: tally.foldedInvocables,
    unplacedInvocables: tally.unplacedInvocables,
    skipped: tally.skipped,
    edgesDeclared,
    edgesNotDeclared,
    blindSpots: operations.reduce((total, operation) => total + operation.findings.filter((finding) => finding.code === "blind-spot").length, 0),
    branching: operations.reduce((total, operation) => total + operation.findings.filter((finding) => finding.code === "branching").length, 0),
    ambiguousOverloads: tally.ambiguousOverloads,
  };
}

const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;

/** The summary as the lines `codegraph dataop` writes on stderr. */
export function formatSummary(summary: LoweringSummary): string[] {
  const lines = [
    `lowered: ${plural(summary.modules, "module")}, ${plural(summary.structs, "struct")} ` +
      `(${plural(summary.fields, "field")}, ${summary.flattenedFields} flattened from supertypes), ` +
      `${plural(summary.globals, "global")}, ${plural(summary.operations, "operation")} ` +
      `(${plural(summary.constructors, "constructor")}, ${plural(summary.entries, "entry", "entries")}, ${summary.candidateEntries} entry?), ` +
      `${plural(summary.externalModules, "external module")}, ${plural(summary.externalStructs, "external struct")}.`,
    `types: ${summary.opaqueTypes} opaque, of which ${summary.unknownTypes} unknown (opaque "?"); ${plural(summary.opaqueValues, "opaque initial value")}.`,
    `invocables: ${summary.standaloneUnenclosed + summary.standaloneEntries} nameless lowered as operations of their own ` +
      `(${summary.standaloneUnenclosed} enclosed by no invocable, ${summary.standaloneEntries} named entries by a boundaries rule), ` +
      `${summary.foldedInvocables} folded into their operation, ${summary.unplacedInvocables} with no operation above them.`,
    `edges (invocation, access, throws): ${summary.edgesDeclared} declared, ` +
      `${Object.values(summary.edgesNotDeclared).reduce((total, count) => total + (count ?? 0), 0)} not declared.`,
  ];
  for (const reason of NOT_DECLARED_REASONS) {
    const count = summary.edgesNotDeclared[reason];
    if (count !== undefined && count > 0) lines.push(`  not declared — ${reason}: ${count}`);
  }
  lines.push(`findings written: ${summary.branching} branching, ${summary.blindSpots} blind-spot.`);
  if (summary.shadowedFields > 0) lines.push(`fields shadowed by a subtype's field of the same name, not flattened: ${summary.shadowedFields}.`);
  if (summary.ambiguousOverloads > 0) {
    lines.push(`overloads whose parameter types print alike (references cannot tell them apart): ${summary.ambiguousOverloads}.`);
  }
  for (const [reason, count] of Object.entries(summary.skipped).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`not lowered — ${reason}: ${count}`);
  }
  return lines;
}
