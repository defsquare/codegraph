import type {
  ContextDecl,
  DomainModel,
  DomainType,
  ElementDecl,
  Evidence,
  Finding,
  Grounded,
  Level,
  ModuleDecl,
} from "./model.js";
import { KINDS_WITH_OPERATIONS } from "./model.js";
import { printName, printString } from "./names.js";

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
  if (KINDS_WITH_OPERATIONS.has(decl.kind)) body.push("operations { }");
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
    `// a concept answered below confidence ${model.minConfidence} is written with the finding candidate-concept.`,
    "// not lowered yet: operations, preconditions, invariants, state machines, events emitted, commands from entry points.",
  ];
}

export function print(model: DomainModel): string {
  const lines = [...headerLines(model), ...model.contexts.flatMap((item) => ["", ...context(item)])];
  return `${lines.join("\n")}\n`;
}
