import type { SourceAnchor } from "@codegraph/core";
import type {
  AccessItem,
  DataOpModel,
  DataOpType,
  ExternalDecl,
  FieldDecl,
  GlobalDecl,
  LanguageNote,
  ModuleDecl,
  OperationDecl,
  QName,
  StructDecl,
} from "./model.js";
import { printName, printQualified, printString } from "./names.js";

/**
 * THE PRINTER: a {@link DataOpModel} → `.dataop` text, in the grammar's clause
 * order (`operationDef`: errors, depends on, uses, reads, writes). It decides
 * nothing the lowering did not: it quotes names, writes references relative to
 * the module they sit in, and lays out comments where the grammar allows them
 * (between any two tokens). Pure, and deterministic to the byte.
 */

/** Said once, in the header, wherever a language takes the fallback of §26.4. */
export const RECEIVER_FALLBACK =
  "every field of a type is a schema field and every method is attached; an access to a field of the " +
  "operation's own struct or of a flattened supertype reads as `_`";

/** The header line on receivers for one language: which kinds the marker is read on, and why the fallback holds elsewhere. */
export function receiverSentence(note: LanguageNote): string {
  const at = `receivers (${note.lang}, contract ${note.schemaVersion}): `;
  switch (note.fallback) {
    case "licence":
      return `${at}the profile licenses TWithReceiver on no kind, so nothing in the model says which member needs an instance. Fallback: ${RECEIVER_FALLBACK}.`;
    case "contract":
      return `${at}the model states a contract before 1.2.0, where TWithReceiver says nothing. Fallback: ${RECEIVER_FALLBACK}.`;
    case undefined:
      return `${at}TWithReceiver is read as a fact on ${note.receiverKinds.join(", ")}, and its absence as no receiver; every other kind takes the fallback: ${RECEIVER_FALLBACK}.`;
  }
}

/** Said once, in the header, when the text holds an operation lowered from a nameless invocable (docs/dataop.md §2.1). */
export const STANDALONE_SENTENCE =
  "nameless invocables: one that no invocable encloses, or that a boundaries rule names an entry, is an operation of its " +
  'own, named after the declarations it is written in and the line it starts on (@"createApp#12"; @"#12.2", the second ' +
  "starting on that line); one written inside an operation folds into it.";

export function typeSentence(note: LanguageNote): string {
  const table = note.emptyTypeTable
    ? `the type table is empty: a primitive prints as opaque and a library type as an external struct`
    : `scalars, sequences and optionals from the type table`;
  const exprs = note.writesTypeExprs
    ? `types from typeExpr`
    : `the model writes no typeExpr: a type is its declared head (an erased struct reference), or opaque "?" where none is declared`;
  return `types (${note.lang}): ${table}; ${exprs}.`;
}

interface Scope {
  /** The module the text sits in: references into it drop the module. */
  readonly module: readonly string[] | null;
  /** Names a first segment would resolve to before the module (parameters, the struct's members). */
  readonly shadow: ReadonlySet<string>;
}

const NO_SHADOW: ReadonlySet<string> = new Set();

function sameModule(a: readonly string[] | null, b: readonly string[] | null): boolean {
  return a !== null && b !== null && a.length === b.length && a.every((segment, i) => segment === b[i]);
}

function reference(name: QName, scope: Scope): string {
  if (name.module === null) return printQualified(name.path);
  const first = name.path[0];
  const local = sameModule(name.module, scope.module) && name.path.length > 0 && (first === undefined || !scope.shadow.has(first));
  return printQualified(local ? name.path : [...name.module, ...name.path]);
}

export function printType(type: DataOpType, scope: Scope): string {
  switch (type.k) {
    case "scalar":
      return type.name;
    case "array":
      return `array<${printType(type.of, scope)}>`;
    case "nullable":
      return `${printType(type.of, scope)}?`;
    case "ref":
      return reference(type.ref.name, scope);
    case "function":
      return `(${type.params.map((param) => printType(param, scope)).join(", ")}) -> ${type.returns === undefined ? "void" : printType(type.returns, scope)}`;
    case "opaque":
      return `opaque ${printString(type.text)}`;
  }
}

function source(anchor: SourceAnchor | undefined): string[] {
  return anchor === undefined ? [] : [`// source: ${anchor.file}:${anchor.span[0]}-${anchor.span[1]}`];
}

const indent = (lines: readonly string[], by = "  "): string[] => lines.map((line) => (line === "" ? "" : `${by}${line}`));

function external(decl: ExternalDecl, scope: Scope): string {
  return decl.kind === "external-module"
    ? `external module ${printQualified(decl.name.module ?? [])}`
    : `external struct ${reference(decl.name, scope)}`;
}

function field(decl: FieldDecl, scope: Scope): string[] {
  return [`${printName(decl.name)}: ${printType(decl.type, scope)}`, ...indent(source(decl.anchor))];
}

function global(decl: GlobalDecl, scope: Scope): string[] {
  const value = decl.value.k === "json" ? decl.value.text : decl.value.text === undefined ? "opaque" : `opaque ${printString(decl.value.text)}`;
  return [`global ${printName(decl.name)}: ${printType(decl.type, scope)} = ${value}`, ...indent(source(decl.anchor))];
}

function access(item: AccessItem, scope: Scope): string {
  switch (item.k) {
    case "global":
      return reference(item.ref, scope);
    case "self":
      return `_.${printName(item.field)}`;
    case "param":
      return `${printName(item.param)}.${printName(item.field)}`;
  }
}

function clause(keyword: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [`${keyword} { ${items.join(", ")} }`];
}

function operation(decl: OperationDecl, outer: Scope, members: ReadonlySet<string>): string[] {
  const shadow = new Set<string>([...members, ...decl.params.map((param) => param.name)]);
  const scope: Scope = { module: outer.module, shadow };
  const params = decl.params.map((param) => `${printName(param.name)}: ${printType(param.type, outer)}`).join(", ");
  const returns = decl.returns === undefined ? "" : `: ${printType(decl.returns, outer)}`;
  const on = decl.on === undefined ? "" : decl.on === "module" ? " on module" : ` on ${reference(decl.on, outer)}`;
  const mark = decl.entry === "firm" ? "entry " : decl.entry === "candidate" ? "entry? " : "";
  const header = `${mark}operation ${printName(decl.name)}(${params})${returns}${on}`;
  const body = [
    ...source(decl.anchor),
    ...decl.findings.map((finding) => `// FINDING: ${finding.code}: ${finding.text.replace(/[\r\n]/gu, " ")}`),
    ...clause(
      "errors",
      decl.errors.map((error) => `${printName(error.name)} of ${reference(error.payload.name, outer)}`),
    ),
    ...clause(
      "depends on",
      decl.dependsOn.map(
        (item) =>
          `${reference(item.ref, scope)}${item.disambiguator === undefined ? "" : `(${item.disambiguator.map((type) => printType(type, outer)).join(", ")})`}${item.candidate ? "?" : ""}`,
      ),
    ),
    ...clause(
      "uses",
      decl.uses.map((item) => `${reference(item.ref.name, scope)}${item.candidate ? "?" : ""}`),
    ),
    ...clause("reads", decl.reads.map((item) => access(item, scope))),
    ...clause("writes", decl.writes.map((item) => access(item, scope))),
  ];
  return [header, ...indent(body)];
}

function struct(decl: StructDecl, outer: Scope): string[] {
  const members = new Set<string>([
    ...decl.fields.map((item) => item.name),
    ...decl.globals.map((item) => item.name),
    ...decl.operations.map((item) => item.name),
  ]);
  const notes: string[] = [];
  if (decl.flattened.length > 0) {
    notes.push(`// NOTE: the schema flattens the fields of ${decl.flattened.map((name) => reference(name, outer)).join(", ")}: Specy has no inheritance`);
  }
  if (decl.externalSupertypes.length > 0) {
    notes.push(`// NOTE: supertypes outside the model, their fields unknown: ${decl.externalSupertypes.map((name) => reference(name, outer)).join(", ")}`);
  }
  const schema = ["schema {", ...indent(decl.fields.flatMap((item) => field(item, outer))), "}"];
  const rest = [
    ...decl.globals.map((item) => global(item, outer)),
    ...decl.operations.map((item) => operation(item, outer, members)),
  ];
  return [
    `struct ${printName(decl.name)} {`,
    ...indent([...source(decl.anchor), ...notes, ...schema, ...rest.flatMap((block) => ["", ...block])]),
    "}",
  ];
}

function moduleBlock(decl: ModuleDecl): string[] {
  const scope: Scope = { module: decl.segments, shadow: NO_SHADOW };
  const blocks: string[][] = [];
  if (decl.externals.length > 0) blocks.push(decl.externals.map((item) => external(item, scope)));
  for (const item of decl.structs) blocks.push(struct(item, scope));
  for (const item of decl.globals) blocks.push(global(item, scope));
  for (const item of decl.operations) blocks.push(operation(item, scope, NO_SHADOW));
  const body = [...source(decl.anchor), ...blocks.flatMap((block, i) => (i === 0 && decl.anchor === undefined ? block : ["", ...block]))];
  return [`module ${printQualified(decl.segments)} {`, ...indent(body), "}"];
}

/** The header comment: what the lowering is, and what each language's model lets it say. */
export function headerLines(model: DataOpModel): string[] {
  return [
    "// A Data & Operation model lowered by codegraph from a code graph (observed): what the graph holds and",
    "// nothing else. Not lowered: states, contracts, flows, descriptions, lineage, domain links.",
    ...model.languages.flatMap((note) => [`// ${receiverSentence(note)}`, `// ${typeSentence(note)}`]),
    ...(model.summary.standaloneUnenclosed + model.summary.standaloneEntries === 0 ? [] : [`// ${STANDALONE_SENTENCE}`]),
  ];
}

export function print(model: DataOpModel): string {
  const top: Scope = { module: null, shadow: NO_SHADOW };
  const blocks: string[][] = [];
  if (model.externals.length > 0) blocks.push(model.externals.map((item) => external(item, top)));
  for (const module of model.modules) blocks.push(moduleBlock(module));
  const lines = [
    ...headerLines(model),
    `model ${model.name} observed {`,
    ...indent(blocks.flatMap((block) => ["", ...block])),
    "}",
  ];
  return `${lines.join("\n")}\n`;
}
