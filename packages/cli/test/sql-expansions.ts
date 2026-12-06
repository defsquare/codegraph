/**
 * How many CTE and view references a statement makes SQLite expand, each
 * counted once per time it is expanded: a CTE read twice has its body, and
 * every reference in it, expanded twice (MATERIALIZED changes when the rows
 * are computed, not this).
 *
 * SQLite 3.54 (Node 22.23) counts those expansions while it prepares a
 * statement and refuses it at 1000 with "VIEWs and/or subqueries nested too
 * deep"; measured there, a reference costs between 2 and 3. Older builds
 * count nothing, so only this count fails on every Node.
 */

/** Comments and string literals blanked: a parenthesis or a name in them is not SQL. */
const bare = (sql: string): string => sql.replace(/--[^\n]*/gu, "").replace(/'(?:[^']|'')*'/gu, "''");

/** The CTEs of a statement's leading WITH (name → body), and the statement after them. */
export function ctesOf(sql: string): { ctes: Map<string, string>; main: string } {
  const text = bare(sql);
  const ctes = new Map<string, string>();
  const head = /^\s*WITH\s+(?:RECURSIVE\s+)?/iu.exec(text);
  if (head === null) return { ctes, main: text };
  let at = head[0].length;
  for (;;) {
    const def = /^\s*([A-Za-z_]\w*)\s*(?:\([^()]*\))?\s*AS\s+(?:NOT\s+)?(?:MATERIALIZED\s*)?\(/iu.exec(text.slice(at));
    if (def === null) throw new Error(`not a CTE: ${text.slice(at, at + 40)}`);
    let depth = 1;
    let end = at + def[0].length;
    while (depth > 0) {
      const char = text[end];
      if (char === undefined) throw new Error(`unbalanced parentheses in ${def[1]!}`);
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      end += 1;
    }
    ctes.set(def[1]!.toLowerCase(), text.slice(at + def[0].length, end - 1));
    const comma = /^\s*,/u.exec(text.slice(end));
    if (comma === null) return { ctes, main: text.slice(end) };
    at = end + comma[0].length;
  }
}

/** The references `sql` expands; `views` are the names that are views of the store (each reads tables alone). */
export function expansions(sql: string, views: readonly string[]): number {
  const { ctes, main } = ctesOf(sql);
  const isView = (name: string) => views.includes(name) && !ctes.has(name);
  const refs = (body: string, self: string | null): string[] =>
    [...body.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)/giu)]
      .map((match) => match[1]!.toLowerCase())
      .filter((name) => name !== self && (ctes.has(name) || isView(name)));
  const known = new Map<string, number>();
  const costOf = (name: string, trail: readonly string[]): number => {
    if (isView(name)) return 1;
    const seen = known.get(name);
    if (seen !== undefined) return seen;
    if (trail.includes(name)) throw new Error(`circular reference: ${[...trail, name].join(" → ")}`);
    const cost = 1 + refs(ctes.get(name)!, name).reduce((sum, ref) => sum + costOf(ref, [...trail, name]), 0);
    known.set(name, cost);
    return cost;
  };
  return refs(main, null).reduce((sum, ref) => sum + costOf(ref, []), 0);
}
