import ts from "typescript";
import type { Ids } from "./ids.js";
import { canonicalNumber } from "./literals.js";
import type { ScalarLiteral, TypeExpr } from "./model/model.js";

/**
 * The type door (METAMODEL.md §1.7, MM-7 and MM-11): the type a declaration
 * WRITES, as a tree. Only a written type node is read, never the checker's
 * inferred type. A `named` target is the key the declaration's `reference`
 * edge reaches (`Ids.typeKeyOfSymbol`); a type the extractor cannot key, or a
 * form it does not structure, is `unevaluated` with its text.
 */

/** A keyword type is a primitive in the language's own word. */
const KEYWORDS = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.StringKeyword, "string"],
  [ts.SyntaxKind.NumberKeyword, "number"],
  [ts.SyntaxKind.BooleanKeyword, "boolean"],
  [ts.SyntaxKind.BigIntKeyword, "bigint"],
  [ts.SyntaxKind.SymbolKeyword, "symbol"],
  [ts.SyntaxKind.ObjectKeyword, "object"],
  [ts.SyntaxKind.AnyKeyword, "any"],
  [ts.SyntaxKind.UnknownKeyword, "unknown"],
  [ts.SyntaxKind.NeverKeyword, "never"],
  [ts.SyntaxKind.UndefinedKeyword, "undefined"],
  [ts.SyntaxKind.VoidKeyword, "void"],
]);

export class TypeExprs {
  constructor(
    private readonly ids: Ids,
    private readonly source: ts.SourceFile,
  ) {}

  /** The written type; `optional` (a `?:`) makes it nullable, once. */
  of(node: ts.TypeNode, optional = false): TypeExpr {
    const expr = this.expr(node);
    return optional ? nullable(expr) : expr;
  }

  private expr(node: ts.TypeNode): TypeExpr {
    if (ts.isParenthesizedTypeNode(node)) return this.expr(node.type);
    const word = KEYWORDS.get(node.kind);
    if (word !== undefined) return { k: "primitive", name: word };
    if (ts.isLiteralTypeNode(node)) {
      if (node.literal.kind === ts.SyntaxKind.NullKeyword) return { k: "primitive", name: "null" };
      const value = scalarOf(node.literal);
      return value === undefined ? this.unevaluated(node) : { k: "literal", value };
    }
    if (ts.isArrayTypeNode(node)) return { k: "array", of: this.expr(node.elementType) };
    // `readonly T[]` is an array the checker will not let you write to: still an array.
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(node.type)) {
      return this.expr(node.type);
    }
    if (ts.isUnionTypeNode(node)) return this.union(node.types);
    if (ts.isFunctionTypeNode(node)) return this.function(node);
    if (ts.isTypeReferenceNode(node)) return this.named(node);
    return this.unevaluated(node);
  }

  /** `T | undefined` and `T | null` are where TypeScript writes nullable: the rest is the type. */
  private union(types: ts.NodeArray<ts.TypeNode>): TypeExpr {
    const rest = types.filter((member) => !isNullish(member));
    const members = (rest.length === 0 ? types : rest).map((member) => this.expr(member));
    const of = members.length === 1 ? (members[0] as TypeExpr) : ({ k: "union", of: members } as TypeExpr);
    return rest.length === types.length || rest.length === 0 ? of : nullable(of);
  }

  /** A `void` return is core's "returns no value": `returns` absent. */
  private function(node: ts.FunctionTypeNode): TypeExpr {
    const params = node.parameters.map((param) =>
      param.type === undefined ? this.unevaluated(param) : this.of(param.type, param.questionToken !== undefined),
    );
    const returns = node.type.kind === ts.SyntaxKind.VoidKeyword ? undefined : this.expr(node.type);
    return returns === undefined ? { k: "function", params } : { k: "function", params, returns };
  }

  private named(node: ts.TypeReferenceNode): TypeExpr {
    const symbol = this.ids.checker.getSymbolAtLocation(node.typeName);
    const resolved = symbol === undefined ? undefined : this.ids.resolveAlias(symbol);
    if (resolved === undefined) return this.unevaluated(node);
    if (resolved.flags & ts.SymbolFlags.TypeParameter) return { k: "variable", name: resolved.name };
    const type = this.ids.typeKeyOfSymbol(resolved);
    if (type === undefined) return this.unevaluated(node);
    const args = node.typeArguments?.map((arg) => this.expr(arg));
    return args === undefined || args.length === 0 ? { k: "named", type } : { k: "named", type, args };
  }

  private unevaluated(node: ts.Node): TypeExpr {
    return { k: "unevaluated", source: node.getText(this.source).replace(/\s+/g, " ").trim() || "?" };
  }
}

function nullable(expr: TypeExpr): TypeExpr {
  return expr.k === "nullable" ? expr : { k: "nullable", of: expr };
}

function isNullish(node: ts.TypeNode): boolean {
  const bare = ts.isParenthesizedTypeNode(node) ? node.type : node;
  return bare.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isLiteralTypeNode(bare) && bare.literal.kind === ts.SyntaxKind.NullKeyword);
}

/** `'a'`, `` `a` ``, `42`, `-1`, `true`: the value door's spelling (§1.6). A bigint is not a number. */
function scalarOf(literal: ts.LiteralTypeNode["literal"]): ScalarLiteral | undefined {
  if (ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal)) return { k: "string", v: literal.text };
  if (ts.isNumericLiteral(literal)) return { k: "number", v: canonicalNumber(literal.text) };
  if (ts.isPrefixUnaryExpression(literal) && literal.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(literal.operand)) {
    const text = canonicalNumber(literal.operand.text);
    return { k: "number", v: text === "0" ? "0" : `-${text}` };
  }
  if (literal.kind === ts.SyntaxKind.TrueKeyword) return { k: "boolean", v: true };
  if (literal.kind === ts.SyntaxKind.FalseKeyword) return { k: "boolean", v: false };
  return undefined;
}
