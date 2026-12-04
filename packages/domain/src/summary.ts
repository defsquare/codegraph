import {
  ELEMENT_KINDS,
  FINDING_CODES,
  NOT_LOWERED_REASONS,
  type ContextDecl,
  type DomainSummary,
  type DomainType,
  type ElementKind,
  type Finding,
  type FindingCode,
  type Grounded,
  type NotLoweredReason,
} from "./model.js";

/**
 * What was lowered and what was not, counted from the model itself — so the
 * summary on stderr and the text on stdout cannot disagree — plus the tally of
 * what the lowering left out, by reason.
 */

export interface Tally {
  readonly notLowered: Partial<Record<NotLoweredReason, number>>;
  qualifiedNames: number;
  owners: DomainSummary["owners"];
  implied: DomainSummary["implied"];
}

function opaqueIn(type: DomainType): number {
  switch (type.k) {
    case "opaque":
      return 1;
    case "collection":
      return type.of.reduce((total, item) => total + opaqueIn(item), 0);
    default:
      return 0;
  }
}

export function summarize(contexts: readonly ContextDecl[], tally: Tally): DomainSummary {
  const elements: Partial<Record<ElementKind, number>> = {};
  const findings: Partial<Record<FindingCode, number>> = {};
  let modules = 0;
  let fields = 0;
  let references = 0;
  let answered = 0;
  let annotated = 0;
  let contained = 0;
  let enumValues = 0;
  let dependencies = 0;
  let opaqueTypes = 0;
  let operations = 0;
  let preconditions = 0;
  let emits = 0;
  let invariants = 0;
  let stateMachines = 0;
  const note = (node: Grounded): void => {
    for (const finding of node.findings as readonly Finding[]) findings[finding.code] = (findings[finding.code] ?? 0) + 1;
  };
  for (const context of contexts) {
    note(context);
    for (const module of context.modules) {
      modules += 1;
      note(module);
      dependencies += module.dependsOn.length;
      for (const element of module.elements) {
        elements[element.kind] = (elements[element.kind] ?? 0) + 1;
        note(element);
        for (const field of element.fields ?? []) {
          fields += 1;
          opaqueTypes += opaqueIn(field.type);
        }
        references += (element.references ?? []).length;
        if (element.identity !== undefined) {
          if (element.identity.from === "answer") answered += 1;
          else annotated += 1;
          opaqueTypes += opaqueIn(element.identity.type);
        }
        contained += element.contains.length;
        for (const item of element.contains) note(item);
        enumValues += element.values.length;
        for (const op of element.operations) {
          operations += 1;
          note(op);
          for (const item of op.preconditions) note(item);
          preconditions += op.preconditions.length;
          emits += op.emits.length;
        }
        for (const item of element.invariants) note(item);
        invariants += element.invariants.length;
        for (const machine of element.stateMachines) {
          note(machine);
          for (const transition of machine.transitions) note(transition);
        }
        stateMachines += element.stateMachines.length;
      }
    }
  }
  return {
    contexts: contexts.length,
    modules,
    elements,
    fields,
    references,
    identities: { answered, annotated },
    contained,
    enumValues,
    dependencies,
    opaqueTypes,
    findings,
    notLowered: { ...tally.notLowered },
    qualifiedNames: tally.qualifiedNames,
    owners: { ...tally.owners },
    operations,
    preconditions,
    emits,
    invariants,
    stateMachines,
    implied: { ...tally.implied },
  };
}

const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;

/** The summary as the lines `codegraph domain` will write on stderr. */
export function formatSummary(summary: DomainSummary): string[] {
  const kinds = ELEMENT_KINDS.filter((kind) => (summary.elements[kind] ?? 0) > 0)
    .map((kind) => `${summary.elements[kind]} ${kind}`)
    .join(", ");
  const lines = [
    `lowered: ${plural(summary.contexts, "context")}, ${plural(summary.modules, "module")} (${plural(summary.dependencies, "dependency", "dependencies")}), ` +
      `elements: ${kinds === "" ? "none" : kinds}.`,
    `structure: ${plural(summary.fields, "field")} (${summary.opaqueTypes} opaque), ${plural(summary.references, "reference")}, ` +
      `${summary.identities.answered} answered and ${summary.identities.annotated} annotated identities, ` +
      `${plural(summary.contained, "contained entity", "contained entities")}, ${plural(summary.enumValues, "enum value")}.`,
  ];
  lines.push(
    `behaviour: ${plural(summary.operations, "operation")} (owners: ${summary.owners["rule 1"]} by rule 1, ${summary.owners["rule 2"]} by rule 2, ` +
      `${summary.owners["rule 3"]} by rule 3, ${summary.owners["rule 4"]} by rule 4), ${plural(summary.preconditions, "precondition")}, ` +
      `${summary.emits} emits, ${plural(summary.invariants, "invariant")}, ${plural(summary.stateMachines, "state machine")}.`,
    `implied: ${plural(summary.implied.commands, "command")}, ${plural(summary.implied.queries, "query", "queries")}, ` +
      `${plural(summary.implied.errorEvents, "error event")}, ${plural(summary.implied.services, "service")} formed by a module.`,
  );
  const written = FINDING_CODES.filter((code) => (summary.findings[code] ?? 0) > 0).map((code) => `${summary.findings[code]} ${code}`);
  lines.push(`findings written: ${written.length === 0 ? "none" : written.join(", ")}.`);
  if (summary.qualifiedNames > 0) lines.push(`element names two structs share, printed with their module: ${summary.qualifiedNames}.`);
  for (const reason of NOT_LOWERED_REASONS) {
    const count = summary.notLowered[reason];
    if (count !== undefined && count > 0) lines.push(`not lowered — ${reason}: ${count}`);
  }
  return lines;
}
