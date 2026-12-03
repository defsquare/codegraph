import type { NavigatorModel, NavNode } from "@codegraph/navigator";

/**
 * DIRECTORIES (PLAN §28), as the page reads them. A directory is a module
 * node the artifact flags `isDirectory`: never told by its `kind` string,
 * never by its name. Its depth is counted on the tree, one per directory on
 * the `parent` chain (itself included), never read off a path.
 *
 * The container of a node at depth N is the analyzer's `--level directory
 * --depth N` rule restated for display, the way the Graph tab's modules mode
 * restates the module fold: the node's module M, then the directory N levels
 * below the root on M's chain, or M's own directory when M is written higher
 * up, or M itself when no directory holds it (a file at the root, a stub, an
 * ambient module). No graph fact is derived: it only says which drawn node a
 * precomputed row's endpoint belongs to.
 */

export function isDirectory(node: NavNode | undefined): boolean {
  return node?.isDirectory === true;
}

export function hasDirectories(model: NavigatorModel): boolean {
  return model.nodes.some((node) => node.isDirectory === true);
}

/** What a row shows: the path under its directory when the artifact gives one, else the name. */
export function displayName(node: NavNode): string {
  return node.label ?? node.name;
}

/** Ancestors root-first by what their rows show — `packages › order › src`, not three full paths. */
export function pathText(model: NavigatorModel, node: number): string {
  const names: string[] = [];
  const seen = new Set<number>();
  for (let cursor = model.nodes[node]?.parent; cursor !== undefined && !seen.has(cursor); cursor = model.nodes[cursor]?.parent) {
    seen.add(cursor);
    const entry = model.nodes[cursor];
    names.unshift(entry === undefined ? "?" : displayName(entry));
  }
  return names.join(" › ");
}

/** The directories at or above `node`, ROOT FIRST. Empty for a node no directory holds. */
export function directoryChain(model: NavigatorModel, node: number): readonly number[] {
  const chain: number[] = [];
  const seen = new Set<number>();
  for (let cursor: number | undefined = node; cursor !== undefined && !seen.has(cursor); cursor = model.nodes[cursor]?.parent) {
    seen.add(cursor);
    if (model.nodes[cursor]?.isDirectory === true) chain.unshift(cursor);
  }
  return chain;
}

/** A directory's depth on the tree: 1 directly under the root. Undefined for anything else. */
export function directoryDepth(model: NavigatorModel, node: number): number | undefined {
  return model.nodes[node]?.isDirectory === true ? directoryChain(model, node).length : undefined;
}

/** The deepest directory's depth; 0 for a model without directories. */
export function deepestDirectory(model: NavigatorModel): number {
  let deepest = 0;
  for (const [index, node] of model.nodes.entries()) {
    if (node.isDirectory === true) deepest = Math.max(deepest, directoryChain(model, index).length);
  }
  return deepest;
}

/** Nearest self-or-ancestor module-category node. */
function moduleOf(model: NavigatorModel, node: number): number | undefined {
  const seen = new Set<number>();
  for (let cursor: number | undefined = node; cursor !== undefined && !seen.has(cursor); cursor = model.nodes[cursor]?.parent) {
    seen.add(cursor);
    if (model.nodes[cursor]?.category === "module") return cursor;
  }
  return undefined;
}

/**
 * One fold per (model, depth): the drawn node each node belongs to, memoized
 * because the Graph tab asks it twice per dependency row.
 */
export function directoryFolder(model: NavigatorModel, depth: number): (node: number) => number | undefined {
  const cache = new Map<number, number | undefined>();
  return (node) => {
    if (cache.has(node)) return cache.get(node);
    const module = moduleOf(model, node);
    let container = module;
    if (module !== undefined) {
      const chain = directoryChain(model, module);
      if (chain.length > 0) container = chain[Math.min(depth, chain.length) - 1];
    }
    cache.set(node, container);
    return container;
  };
}

/**
 * The depth the Graph tab opens at: 1 when it shows at least two directories,
 * else the smallest depth that does (a corpus under one `src/`), else 1.
 * Counted over every module a directory holds, whatever the filters draw.
 */
export function defaultDirectoryDepth(model: NavigatorModel): number {
  const deepest = deepestDirectory(model);
  const held: number[] = [];
  for (const [index, node] of model.nodes.entries()) {
    if (node.category === "module" && node.isDirectory !== true && directoryChain(model, index).length > 0) held.push(index);
  }
  for (let depth = 1; depth <= deepest; depth += 1) {
    const fold = directoryFolder(model, depth);
    const shown = new Set(held.map(fold));
    if (shown.size >= 2) return depth;
  }
  return 1;
}
