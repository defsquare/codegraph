import ts from "typescript";
import { Ids, isInvocable, isKeyedDeclaration, unwrap } from "./ids.js";
import { literalOf } from "./literals.js";
import type { Key } from "./model/keys.js";
import type { Anchor, ControlConstruct, Literal, NamedArgument } from "./model/model.js";

/**
 * MM-9 — what a call site and a throw site WRITE (docs/model-metamodel.md,
 * docs/typescript-extractor.md §5): the arguments, positional, each a value
 * the language fixes, a corpus invocable written or named as a value, a
 * written object literal, else the bounded source text; and the control
 * constructs the site is written under. Every rule here is syntax plus the
 * checker's binding of a name; nothing is run, nothing flows.
 */

/** Core's `SITE_TEXT_LIMIT`, restated (the extractor imports no @codegraph package). */
export const SITE_TEXT_LIMIT = 200;

/** Whitespace runs collapsed, cut to the limit with a trailing `…` — never a half surrogate pair. */
export function boundedText(node: ts.Node, source: ts.SourceFile): string {
  const text = node.getText(source).replace(/\s+/g, " ").trim() || "?";
  if (text.length <= SITE_TEXT_LIMIT) return text;
  let cut = SITE_TEXT_LIMIT - 1;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return `${text.slice(0, cut)}…`;
}

export class SiteFacts {
  constructor(
    private readonly ids: Ids,
    private readonly source: ts.SourceFile,
    private readonly anchorOf: (node: ts.Node) => Anchor,
  ) {}

  /** A call's or `new`'s arguments, each named by its position. */
  argumentsOf(call: ts.CallExpression | ts.NewExpression): NamedArgument[] {
    return (call.arguments ?? []).map((argument, index) => ({ name: String(index), value: this.value(argument) }));
  }

  /**
   * One written argument. `invocable` for a corpus arrow or function written
   * there, or a corpus function or method NAMED there (a `const` bound to an
   * arrow names that arrow, as a call through it does); `object` for an object
   * literal; the value door's own forms otherwise (§1.6), the text bounded.
   */
  value(expression: ts.Expression): Literal {
    const node = unwrap(expression) ?? expression;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const key = this.ids.declarationKey(node);
      return key === undefined ? this.text(node) : { k: "invocable", id: key };
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const key = this.namedInvocable(this.ids.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node));
      if (key !== undefined) return { k: "invocable", id: key };
    }
    if (ts.isObjectLiteralExpression(node)) {
      return { k: "object", entries: node.properties.map((property) => this.entry(property)) };
    }
    if (ts.isArrayLiteralExpression(node)) {
      return { k: "array", items: node.elements.map((element) => (ts.isSpreadElement(element) ? this.text(element) : this.value(element))) };
    }
    if (ts.isSpreadElement(node)) return this.text(node);
    const literal = literalOf(node, this.ids);
    return literal.k === "unevaluated" ? this.text(node) : literal;
  }

  /** One property of a written object literal: its written name, its value. */
  entry(property: ts.ObjectLiteralElementLike): NamedArgument {
    if (ts.isPropertyAssignment(property)) return { name: propertyName(property.name, this.source), value: this.value(property.initializer) };
    if (ts.isShorthandPropertyAssignment(property)) {
      // `{ handle }`: the name binds the PROPERTY; the value is the variable it reads.
      const key = this.namedInvocable(this.ids.checker.getShorthandAssignmentValueSymbol(property));
      return { name: property.name.text, value: key === undefined ? this.value(property.name) : { k: "invocable", id: key } };
    }
    if (ts.isSpreadAssignment(property)) return { name: "...", value: this.value(property.expression) };
    // A method or accessor written in the literal: a nameless invocable of the model.
    const key = this.ids.declarationKey(property);
    return { name: propertyName(property.name, this.source), value: key === undefined ? this.text(property) : { k: "invocable", id: key } };
  }

  /** A name that binds to a corpus invocable: a function, a method, or a `const` whose initializer is an arrow or function. */
  namedInvocable(symbol: ts.Symbol | undefined): Key | undefined {
    const resolved = symbol === undefined ? undefined : this.ids.resolveAlias(symbol);
    const declaration = resolved === undefined ? undefined : this.ids.primaryDeclaration(resolved);
    if (declaration === undefined || !this.ids.isCorpus(declaration)) return undefined;
    if (isInvocable(declaration) && isKeyedDeclaration(declaration)) return this.ids.declarationKey(declaration);
    if (ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) {
      const initializer = unwrap(declaration.initializer);
      if (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
        return this.ids.declarationKey(initializer);
      }
    }
    return undefined;
  }

  text(node: ts.Node): Literal {
    return { k: "unevaluated", source: boundedText(node, this.source) };
  }

  /**
   * The constructs `site` is written under, outermost first, up to the code
   * that owns it (an invocable, a class body, a field initializer, the file).
   * Only the arm the site is IN counts: a site in an `if`'s test is under
   * nothing that `if` decides. Undefined when there is none — never empty.
   */
  under(site: ts.Node): ControlConstruct[] | undefined {
    const out: ControlConstruct[] = [];
    let child: ts.Node = site;
    for (let parent = site.parent; parent !== undefined && !isOwnerBoundary(parent); child = parent, parent = parent.parent) {
      const construct = this.constructOf(parent, child);
      if (construct !== undefined) out.push(construct);
    }
    return out.length === 0 ? undefined : out.reverse();
  }

  constructOf(parent: ts.Node, child: ts.Node): ControlConstruct | undefined {
    const test = (node: ts.Node): { anchor: Anchor; source: string } => ({ anchor: this.anchorOf(node), source: boundedText(node, this.source) });
    if (ts.isIfStatement(parent)) {
      if (child === parent.thenStatement) return { k: "if", branch: "then", ...test(parent.expression) };
      if (child === parent.elseStatement) return { k: "if", branch: "else", ...test(parent.expression) };
      return undefined;
    }
    if (ts.isConditionalExpression(parent)) {
      if (child === parent.whenTrue) return { k: "conditional", branch: "then", ...test(parent.condition) };
      if (child === parent.whenFalse) return { k: "conditional", branch: "else", ...test(parent.condition) };
      return undefined;
    }
    if (ts.isBinaryExpression(parent) && child === parent.right) {
      const k = shortCircuit(parent.operatorToken.kind);
      return k === undefined ? undefined : { k, ...test(parent.left) };
    }
    if (ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      if (!parent.statements.some((statement) => statement === child)) return undefined;
      const switchStatement = parent.parent.parent;
      const discriminant = boundedText(switchStatement.expression, this.source);
      return ts.isCaseClause(parent)
        ? { k: "switch", anchor: this.anchorOf(parent.expression), source: discriminant, case: boundedText(parent.expression, this.source) }
        : { k: "switch", anchor: this.lineOf(parent), source: discriminant };
    }
    if (ts.isForStatement(parent) && child === parent.statement) {
      return parent.condition === undefined ? { k: "for", anchor: this.lineOf(parent) } : { k: "for", ...test(parent.condition) };
    }
    if (ts.isForOfStatement(parent) && child === parent.statement) return { k: "forOf", ...test(parent.expression) };
    if (ts.isForInStatement(parent) && child === parent.statement) return { k: "forIn", ...test(parent.expression) };
    if (ts.isWhileStatement(parent) && child === parent.statement) return { k: "while", ...test(parent.expression) };
    if (ts.isDoStatement(parent) && child === parent.statement) return { k: "doWhile", ...test(parent.expression) };
    if (ts.isTryStatement(parent)) {
      if (child === parent.tryBlock) return { k: "try", anchor: this.lineOf(parent) };
      if (child === parent.finallyBlock) return { k: "finally", anchor: this.lineOf(parent.finallyBlock) };
      return undefined;
    }
    if (ts.isCatchClause(parent) && child === parent.block) {
      const binding = parent.variableDeclaration;
      return binding === undefined ? { k: "catch", anchor: this.lineOf(parent) } : { k: "catch", ...test(binding) };
    }
    return undefined;
  }

  /** The first line of a construct with no test of its own (`try`, `default:`, `for (;;)`). */
  lineOf(node: ts.Node): Anchor {
    const anchor = this.anchorOf(node);
    return { file: anchor.file, span: [anchor.span[0], anchor.span[0]] };
  }
}

/** Where the walk up stops: the code that owns the site (edges.ts `codeOwner`'s boundaries). */
function isOwnerBoundary(node: ts.Node): boolean {
  return (
    isInvocable(node) ||
    ts.isClassLike(node) ||
    ts.isClassStaticBlockDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isModuleDeclaration(node) ||
    ts.isSourceFile(node)
  );
}

function shortCircuit(operator: ts.SyntaxKind): "and" | "or" | "nullish" | undefined {
  switch (operator) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      return "and";
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.BarBarEqualsToken:
      return "or";
    case ts.SyntaxKind.QuestionQuestionToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return "nullish";
    default:
      return undefined;
  }
}

/** A property's name as written: an identifier or literal's text, a computed name's bracketed source. */
function propertyName(name: ts.PropertyName, source: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text || "\"\"";
  return boundedText(name, source);
}

/**
 * Whether a value says more than its text: a value the language fixes, an
 * invocable, or an object or array holding one. The rule for a CALL
 * (`invocation`): its arguments ride only when one of them does.
 */
export function isInformative(value: Literal): boolean {
  switch (value.k) {
    case "unevaluated":
      return false;
    case "object":
      return value.entries.some((entry) => isInformative(entry.value));
    case "array":
      return value.items.some(isInformative);
    default:
      return true;
  }
}

/** Whether a value is, or holds inside an object or array, a corpus invocable. */
export function holdsInvocable(value: Literal): boolean {
  switch (value.k) {
    case "invocable":
      return true;
    case "object":
      return value.entries.some((entry) => holdsInvocable(entry.value));
    case "array":
      return value.items.some(holdsInvocable);
    default:
      return false;
  }
}
