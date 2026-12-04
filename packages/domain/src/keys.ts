/** UTF-16 code-unit order, the order every codegraph artifact uses. The lowering orders on names, never on ids. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
