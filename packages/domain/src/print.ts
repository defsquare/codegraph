import type {
  ContextDecl,
  DomainModel,
  DomainType,
  ElementDecl,
  Evidence,
  Finding,
  Grounded,
  InvariantDecl,
  Level,
  ModuleDecl,
  OperationDecl,
  StateMachineDecl,
} from "./model.js";
import { KINDS_WITH_OPERATIONS } from "./model.js";
import { isBareName, printName, printString } from "./names.js";

/**
 * THE PRINTER: a {@link DomainModel} → `.domain` text, in the clause order of
 * `domain.ebnf`'s productions. It decides nothing the lowering did not: it
 * quotes names and lays out comments, which the grammar lets stand between any
 * two tokens. Pure, and deterministic to the byte.
 */

/**
 * WHAT SPECY HAS NOT RULED YET (PLAN.md §31.9), in ONE place so a ruling
 * changes one object: the level after a context's name, `opaque "…"` where the
 * type language has no word, and the evidence and finding comments of
 * `.dataop`, with the basis word after the anchor. (The fourth, a quoted name,
 * is `quoteName` in names.ts.)
 */
export const ADDITIONS = {
  /** 1. `context Ordering observed { … }`. */
  level: (name: string, level: Level): string => `context ${printName(name, "type")} ${level}`,
  /** 2. A type the language cannot hold, as the code writes it. */
  opaque: (text: string): string => `opaque ${printString(text)}`,
  /** 3. `// source: path:start-end <basis>`; with no anchor, the basis alone. */
  evidence: (evidence: Evidence): string =>
    evidence.anchor === undefined
      ? `// basis: ${evidence.basis}`
      : `// source: ${evidence.anchor.file}:${evidence.anchor.span[0]}-${evidence.anchor.span[1]} ${evidence.basis}`,
  /** 3. `// FINDING: <code>: <text>`, after what it is about. */
  finding: (finding: Finding): string => `// FINDING: ${finding.code}: ${finding.text.replace(/[\r\n]+/gu, " ")}`,
  /** 3. On an element whose own basis is not `claimed`: its description is an answer all the same. */
  claimedDescription: "// description: claimed",
  /** 2. A predicate the answer words in a sentence, where the grammar wants an expression. */
  predicate: (text: string): string => `opaque ${printString(text)}`,
  /** What the grammar cannot hold where the lowering has it: kept, in a comment, with its basis. */
  unheld: (what: string, why: string): string => `// ${what.replace(/[\r\n]+/gu, " ")}: ${why.replace(/[\r\n]+/gu, " ")}`,
} as const;

/** Said once, in the header: the four words of the basis. */
export const BASIS_SENTENCE =
  "basis, after each anchor: declared, a fact of the code model; derived, computed from facts; claimed, an answer whose references passed their checks; said, a person's file.";

/** Said once, in the header: what this text prints that `domain.ebnf` does not have yet. */
export const ADDITIONS_SENTENCE =
  'beyond domain.ebnf until Specy rules (PLAN.md §31.9): the level after a context\'s name, opaque "…" where its type language has no word, @"…" names, and these comments.';

const indent = (lines: readonly string[], by = "  "): string[] => lines.map((line) => (line === "" ? "" : `${by}${line}`));

const grounded = (node: Grounded): string[] => [ADDITIONS.evidence(node.evidence), ...node.findings.map(ADDITIONS.finding)];

export function printType(type: DomainType): string {
  switch (type.k) {
    case "primitive":
      return type.name;
    case "collection":
      return `${type.kind}<${type.of.map(printType).join(", ")}>`;
    case "ref":
      return printName(type.ref.name, "type");
    case "opaque":
      return ADDITIONS.opaque(type.text);
  }
}

const description = (text: string | undefined): string => (text === undefined ? "" : ` :: ${printString(text)}`);

/** A block of items, each followed by its grounding; `{ }` when there are none. */
function block(keyword: string, items: readonly { line: string; node: Grounded }[]): string[] {
  if (items.length === 0) return [`${keyword} { }`];
  return [`${keyword} {`, ...indent(items.flatMap((item) => [item.line, ...indent(grounded(item.node))])), "}"];
}

/** A condition's name: an identifier, else the string literal the grammar also accepts there. */
const conditionName = (name: string): string => (isBareName(name, "identifier") ? name : printString(name));

/** Whether the operation is written `"Label" on Command`: only the full form has it. */
const commandForm = (op: OperationDecl): boolean => op.handles !== undefined && op.form === "operation";

function operation(op: OperationDecl): string[] {
  const params = op.params.map((param) => `${printName(param.name, "identifier")} : ${printType(param.type)}`).join(", ");
  const returns = op.returns !== undefined ? ` : ${printType(op.returns)}` : op.form === "value" ? " : void" : "";
  const header = commandForm(op)
    ? `${printString(op.label)} on ${printName(op.handles?.name ?? "", "type")}${description(op.description)}`
    : `${printName(op.name, "identifier")}(${params})${returns}${description(op.description)}`;
  const notes: string[] = [...grounded(op)];
  if (op.description !== undefined && op.evidence.basis !== "claimed") notes.push(ADDITIONS.claimedDescription);
  if (op.handles !== undefined && !commandForm(op)) notes.push(ADDITIONS.unheld(`handles ${op.handles.name}, claimed`, `a ${op.form} operation has no command-triggered form`));
  const safety = `${op.safety.safe ? "safe" : "unsafe"}${op.safety.idempotent ? " idempotent" : ""}`;
  const clauses: string[] = [];
  if (op.form === "operation" || op.form === "value") clauses.push(safety, ...indent(grounded(op.safety)));
  else if (op.form === "safe" && op.safety.safe) clauses.push("safe", ...indent(grounded(op.safety)));
  else notes.push(ADDITIONS.unheld(`${safety}, claimed`, op.form === "safe" ? "a read-only entity holds safe operations only" : "a signature holds no safety"));
  for (const item of op.preconditions) {
    const raising = item.raising === undefined ? "" : ` raising ${printName(item.raising.name, "type")}`;
    clauses.push(`precondition ${conditionName(item.name)} { ${ADDITIONS.predicate(item.predicate)} } rejects ${printString(item.reason)}${raising}`, ...indent(grounded(item)));
  }
  for (const item of op.emits) {
    if (op.form === "operation" || op.form === "value") {
      clauses.push(`emits ${printName(item.target.name, "type")}`, ...indent(grounded(item)));
      if (item.condition !== undefined) clauses.push(...indent([ADDITIONS.unheld("when", item.condition)]));
    } else notes.push(ADDITIONS.unheld(`emits ${item.target.name}, claimed`, `a ${op.form === "safe" ? "read-only entity's" : "signature's"} operation holds no emits`));
  }
  if (op.form === "signature" && clauses.length === 0) return [header, ...indent(notes)];
  return [`${header} {`, ...indent([...notes, ...clauses]), "}"];
}

function invariant(item: InvariantDecl): string[] {
  const unheld = item.enforcement === "compensation" ? [ADDITIONS.unheld("observed", "no compensating command is stated")] : [];
  return [`${printName(item.name, "identifier")} { ${ADDITIONS.predicate(item.predicate)} enforcement ${item.enforcement} }`, ...indent([...grounded(item), ...unheld])];
}

function machine(item: StateMachineDecl): string[] {
  const body = [
    ...grounded(item),
    ...item.states.flatMap((state) => [`state ${printName(state.name, "identifier")}`, ...indent(grounded(state))]),
    ...item.transitions.flatMap((transition) => [
      `${printName(transition.from, "identifier")} --> ${printName(transition.to, "identifier")} on ${
        transition.operation.label === undefined ? printName(transition.operation.name, "identifier") : printString(transition.operation.label)
      }`,
      ...indent(grounded(transition)),
    ]),
  ];
  return [`machine ${printName(item.name, "type")} {`, ...indent(body), "}"];
}

function element(decl: ElementDecl): string[] {
  const forClause = decl.repositoryFor === undefined ? "" : ` for ${printName(decl.repositoryFor.target.name, "type")}`;
  const header = `${decl.kind} ${printName(decl.name, "type")}${forClause}${description(decl.description)} {`;
  const body: string[] = [...grounded(decl)];
  if (decl.description !== undefined && decl.evidence.basis !== "claimed") body.push(ADDITIONS.claimedDescription);
  if (decl.sourcedFrom !== undefined) body.push(`sourced-from ${printString(decl.sourcedFrom.text)}`, ...indent(grounded(decl.sourcedFrom)));
  if (decl.about !== undefined) body.push(`about ${printName(decl.about.target.name, "type")}`, ...indent(grounded(decl.about)));
  if (decl.identity !== undefined) {
    body.push(`identity ${printName(decl.identity.name, "identifier")} : ${printType(decl.identity.type)}`, ...indent(grounded(decl.identity)));
  }
  if (decl.fields !== undefined) {
    body.push(
      ...block(
        "fields",
        decl.fields.map((field) => ({
          line: `${printName(field.name, "identifier")} : ${printType(field.type)}${field.optional ? " optional" : ""}`,
          node: field,
        })),
      ),
    );
  }
  if (decl.contains.length > 0) body.push(...block("entities", decl.contains.map((item) => ({ line: printName(item.target.name, "type"), node: item }))));
  if (decl.references !== undefined && decl.references.length > 0) {
    body.push(
      ...block(
        "references",
        decl.references.map((reference) => ({
          line: `${printName(reference.name, "identifier")} : ${printName(reference.target.name, "type")} ${reference.cardinality.min}..${reference.cardinality.max}`,
          node: reference,
        })),
      ),
    );
  }
  const ops = decl.operations.flatMap(operation);
  if (decl.kind === "repository" || decl.kind === "read-only repository" || decl.kind === "api interface" || decl.kind === "spi interface") body.push(...ops);
  else if (KINDS_WITH_OPERATIONS.has(decl.kind) || ops.length > 0) body.push(...(ops.length === 0 ? ["operations { }"] : ["operations {", ...indent(ops), "}"]));
  if (decl.stateMachines.length > 0) body.push("states {", ...indent(decl.stateMachines.flatMap(machine)), "}");
  if (decl.invariants.length > 0) body.push("invariants {", ...indent(decl.invariants.flatMap(invariant)), "}");
  for (const value of decl.values) {
    body.push(`${printName(value.name, "identifier")}${value.value === undefined ? "" : ` = ${value.value}`}`, ...indent(grounded(value)));
  }
  return [header, ...indent(body), "}"];
}

function module(decl: ModuleDecl): string[] {
  const body: string[] = [...grounded(decl)];
  if (decl.description !== undefined) body.push(ADDITIONS.claimedDescription);
  if (decl.dependsOn.length > 0) {
    body.push(...block("depends on", decl.dependsOn.map((dependency) => ({ line: printName(dependency.target.name, "type"), node: dependency }))));
  }
  for (const item of decl.elements) body.push("", ...element(item));
  return [`module ${printName(decl.name, "type")}${description(decl.description)} {`, ...indent(body), "}"];
}

function context(decl: ContextDecl): string[] {
  const body = [...grounded(decl), ...decl.modules.flatMap((item) => ["", ...module(item)])];
  return [`${ADDITIONS.level(decl.name, decl.level)} {`, ...indent(body), "}"];
}

/** The header comment: what the lowering is, what it prints beyond the grammar, what it leaves to the next step. */
export function headerLines(model: DomainModel): string[] {
  return [
    "// A domain model lowered by codegraph from a code graph and explain's readings (observed, PLAN.md §31.7).",
    `// ${BASIS_SENTENCE}`,
    `// ${ADDITIONS_SENTENCE}`,
    ...(model.defaultContext ? ["// contexts: no contexts file was given, so one context, named after the model, holds every module."] : []),
    ...(model.fold === undefined
      ? []
      : [
          `// modules: the directory of each file${model.fold.depth === undefined ? "" : `, at most ${model.fold.depth} below the root`}, the fold of PLAN.md §28.`,
        ]),
    `// a concept answered below confidence ${model.minConfidence} is written with the finding candidate-concept.`,
    "// not lowered: reactions, temporal events, agreements, postconditions, resolves/creates/sets/service calls (PLAN.md §31.15).",
  ];
}

export function print(model: DomainModel): string {
  const lines = [...headerLines(model), ...model.contexts.flatMap((item) => ["", ...context(item)])];
  return `${lines.join("\n")}\n`;
}
