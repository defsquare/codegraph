import {
  ELEMENT_KINDS,
  FINDING_CODES,
  NOT_LOWERED_REASONS,
  PAGE_OUTCOMES,
  type ContextDecl,
  type ContextsReport,
  type DomainSummary,
  type DomainType,
  type ElementKind,
  type Finding,
  type FindingCode,
  type Grounded,
  type NotLoweredReason,
  type PageEntry,
  type PageOutcome,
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
  pages: readonly PageEntry[];
  readonly unwrapped: Record<string, number>;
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

export function summarize(contexts: readonly ContextDecl[], tally: Tally, contextsFile: ContextsReport | undefined = undefined): DomainSummary {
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
    for (const relation of context.map) note(relation);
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
    implied: { ...tally.implied, afterOperation: { ...tally.implied.afterOperation } },
    pages: pageCounts(tally.pages),
    unwrapped: { ...tally.unwrapped },
    contextsFile,
  };
}

function pageCounts(pages: readonly PageEntry[]): Partial<Record<PageOutcome, number>> {
  const counts: Partial<Record<PageOutcome, number>> = {};
  for (const outcome of PAGE_OUTCOMES) {
    const count = pages.filter((page) => page.outcome === outcome).length;
    if (count > 0) counts[outcome] = count;
  }
  return counts;
}

/** What each outcome says of `count` page entries, the verb agreeing with it. */
const PAGE_PHRASES: Readonly<Record<PageOutcome, (one: boolean) => string>> = {
  command: (one) => (one ? "implies a command it holds itself" : "imply a command they hold themselves"),
  "no query": (one) => (one ? "writes nothing and implies no query" : "write nothing and imply no query"),
  "no write of its own": (one) => (one ? "holds no write in its own type or module and implies no command" : "hold no write in their own type or module and imply no command"),
  "declared command": (one) => (one ? "handles a command a type declares" : "handle a command a type declares"),
  "name taken": (one) => (one ? "implies a command whose name is taken" : "imply a command whose name is taken"),
  "no reading": (one) => (one ? "has no reading of its own" : "have no reading of their own"),
  "no operation": (one) => (one ? "is no operation of the model" : "are no operation of the model"),
};

const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;

/** Who named the implied commands or queries: a reading, or the entry point's operation, its own code name (M31j). */
const namedBy = (total: number, afterOperation: number): string =>
  total === 0 ? "" : ` (${total - afterOperation} named by the reading, ${afterOperation} after their operation)`;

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
    `implied: ${plural(summary.implied.commands, "command")}${namedBy(summary.implied.commands, summary.implied.afterOperation.commands)}, ` +
      `${plural(summary.implied.queries, "query", "queries")}${namedBy(summary.implied.queries, summary.implied.afterOperation.queries)}, ` +
      `${plural(summary.implied.errorEvents, "error event")}, ${plural(summary.implied.services, "service")} formed by a module.`,
  );
  if (summary.implied.afterOperation.qualified > 0) {
    lines.push(`implied names an operation's code name shares, printed with its type or module: ${summary.implied.afterOperation.qualified}.`);
  }
  const pages = PAGE_OUTCOMES.filter((outcome) => (summary.pages[outcome] ?? 0) > 0);
  if (pages.length > 0) {
    const total = pages.reduce((sum, outcome) => sum + (summary.pages[outcome] ?? 0), 0);
    const parts = pages.map((outcome) => `${summary.pages[outcome]} ${PAGE_PHRASES[outcome](summary.pages[outcome] === 1)}`);
    lines.push(`page entries: ${total} (${total === 1 ? "it answers" : "they answer"} a person with a page): ${parts.join(", ")}.`);
  }
  if (summary.contextsFile !== undefined) lines.push(...contextsLines(summary.contextsFile));
  const written = FINDING_CODES.filter((code) => (summary.findings[code] ?? 0) > 0).map((code) => `${summary.findings[code]} ${code}`);
  lines.push(`findings written: ${written.length === 0 ? "none" : written.join(", ")}.`);
  const unwrapped = Object.keys(summary.unwrapped).sort().map((name) => `${summary.unwrapped[name]} ${name}`);
  if (unwrapped.length > 0) lines.push(`printed without their asynchronous wrapper, asynchrony being no domain fact: ${unwrapped.join(", ")}.`);
  if (summary.qualifiedNames > 0) lines.push(`element names two structs share, printed with their module: ${summary.qualifiedNames}.`);
  for (const reason of NOT_LOWERED_REASONS) {
    const count = summary.notLowered[reason];
    if (count !== undefined && count > 0) lines.push(`not lowered — ${reason}: ${count}`);
  }
  return lines;
}

/** What a contexts file left unsaid or unmatched (DM-24, DM-25): listed, never refused. */
function contextsLines(report: ContextsReport): string[] {
  const { map } = report;
  const lines = [
    `contexts file: ${plural(map.entries, "map entry", "map entries")} (positions: ${map.declared} declared, ${map.derived} derived, ${map.said} said: ` +
      `${map.noDependency} with no import between the two, ${map.mutual} with imports both ways), ${plural(report.unqualified, "dependency", "dependencies")} with no entry.`,
  ];
  if (report.remainder !== undefined) {
    lines.push(`contexts file: ${plural(report.unnamed.length, "module")} no context names, in ${report.remainder}: ${report.unnamed.join(", ")}`);
  }
  for (const name of report.emptyContexts) lines.push(`contexts file: the context ${name} names no module the lowering reads; printed empty.`);
  for (const item of report.emptyPatterns) {
    if (!report.emptyContexts.includes(item.context)) lines.push(`contexts file: the pattern "${item.pattern}" of ${item.context} matches no module the lowering reads.`);
  }
  if (report.unmodelled.length > 0) lines.push(`contexts file: models no subdomain, where the organization declares some: ${report.unmodelled.join(", ")}`);
  return lines;
}
