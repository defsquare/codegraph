import type { NavNode } from "@codegraph/navigator";
import type { ModelIndexes } from "./indexes.js";

/**
 * What a tree row shows for a node: its mark and its text. Category marks are
 * letterforms rather than colours — colour in this app is reserved for
 * direction, provenance and selection. A directory is a module (it keeps the
 * module's colour) told apart by its letter, read off the artifact's
 * `isDirectory` flag, never off its `kind`.
 */
const GLYPH: Readonly<Record<NavNode["category"], string>> = {
  module: "M",
  type: "T",
  operation: "ƒ",
  attribute: "·",
};

export interface Mark {
  readonly glyph: string;
  readonly className: string;
  readonly title: string;
}

export function markOf(node: NavNode): Mark {
  if (node.isDirectory === true) return { glyph: "D", className: "glyph-module glyph-directory", title: "directory" };
  return { glyph: GLYPH[node.category], className: `glyph-${node.category}`, title: node.kind };
}

/**
 * A node printed by itself: its signature when it has one, with its name put
 * before a signature that starts at the parameter list (TypeScript's, where
 * the other extractors spell the name). A nameless invocable is named after
 * its signature by the artifact, so nothing is added to it.
 */
export function nodeText(node: Pick<NavNode, "name" | "signature">): string {
  if (node.signature === undefined) return node.name;
  if (node.signature.startsWith("(") && node.name !== node.signature) return node.name + node.signature;
  return node.signature;
}

/**
 * A real node's row text: an operation's signature; else the artifact's label
 * (a path under its directory), else the package fold's relative name, else
 * the whole name. The whole name stays the row's tooltip and what search reads.
 */
export function rowText(ix: ModelIndexes, index: number): string {
  const node = ix.model.nodes[index];
  if (node === undefined) return "";
  if (node.category === "operation") return nodeText(node);
  return node.label ?? ix.fold.labels.get(index) ?? node.name;
}
