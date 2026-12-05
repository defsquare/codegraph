import type { SourceAnchor } from "@codegraph/core";

/** UTF-16 code-unit order, the order every codegraph artifact uses. The lowering orders on names, never on ids. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The anchor that sorts first: file, then start line. Order of evidence, never of ids. */
export function firstAnchor(anchors: readonly (SourceAnchor | undefined)[]): SourceAnchor | undefined {
  let best: SourceAnchor | undefined;
  for (const anchor of anchors) {
    if (anchor === undefined) continue;
    if (best === undefined || compareText(anchor.file, best.file) < 0 || (anchor.file === best.file && anchor.span[0] < best.span[0])) best = anchor;
  }
  return best;
}
