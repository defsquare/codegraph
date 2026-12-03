import { useMemo, useState } from "react";
import type { ModelIndexes } from "../model/indexes.js";
import { couplingLevels, couplingRows, type CouplingLevel, type CouplingRow } from "../model/coupling.js";

/**
 * The coupling report: every node the artifact carries metrics for, ranked.
 * Fan-in, fan-out and instability all arrive precomputed from the analyzer
 * (`coupling()` at each category's fold level); this tab sorts and shows.
 *
 * The instability bar renders I = Ce/(Ca+Ce) between its two poles: 0 = stable
 * (everything depends on it, it depends on nothing — cyan, the fan-in hue) and
 * 1 = unstable (amber, the fan-out hue). The bar reuses those hues because it
 * IS that ratio, not a new meaning.
 */

export interface CouplingViewProps {
  readonly ix: ModelIndexes;
  readonly hideExternals: boolean;
  readonly onReveal: (node: number) => void;
}

type SortKey = "fanIn" | "fanOut" | "instability" | "name";

/** Rows shown at once — search narrows, the cap keeps the DOM honest. */
const ROW_CAP = 500;

const LEVEL_LABEL: Readonly<Record<CouplingLevel, string>> = {
  module: "Modules",
  type: "Types",
  directory: "Directories",
};

export function CouplingView({ ix, hideExternals, onReveal }: CouplingViewProps) {
  const [chosen, setCategory] = useState<CouplingLevel>("type");
  const [sortKey, setSortKey] = useState<SortKey>("fanIn");
  const [descending, setDescending] = useState(true);
  const [query, setQuery] = useState("");
  const levels = couplingLevels(ix.model);
  // A level the loaded model does not have (the next job's model) falls back to types.
  const category: CouplingLevel = levels.includes(chosen) ? chosen : "type";

  const rows: readonly CouplingRow[] = useMemo(
    () => couplingRows(ix.model, category, hideExternals),
    [ix.model, category, hideExternals],
  );

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle === "" ? [...rows] : rows.filter((row) => row.name.toLowerCase().includes(needle));
    const direction = descending ? -1 : 1;
    filtered.sort((a, b) => {
      const delta =
        sortKey === "name" ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a[sortKey] - b[sortKey];
      return delta * direction || (a.name < b.name ? -1 : 1);
    });
    return filtered;
  }, [rows, query, sortKey, descending]);

  const header = (key: SortKey, label: string, title: string) => (
    <th scope="col" className={key === "name" ? undefined : "num"}>
      <button
        type="button"
        className={sortKey === key ? "sort sort-on" : "sort"}
        title={title}
        onClick={() => {
          if (sortKey === key) setDescending(!descending);
          else {
            setSortKey(key);
            setDescending(key !== "name");
          }
        }}
      >
        {label}
        {sortKey === key && <span className="sort-dir">{descending ? "▾" : "▴"}</span>}
      </button>
    </th>
  );

  return (
    <main className="report-view">
      <div className="report-toolbar">
        <div className="seg" role="group" aria-label="Coupling level">
          {levels.map((level) => (
            <button
              key={level}
              type="button"
              className={category === level ? "seg-on" : undefined}
              onClick={() => setCategory(level)}
            >
              {LEVEL_LABEL[level]}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="graph-search"
          placeholder={`Filter ${LEVEL_LABEL[category].toLowerCase()}…`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="report-summary">
          {shown.length > ROW_CAP
            ? `top ${ROW_CAP} of ${shown.length.toLocaleString()} — filter to narrow`
            : `${shown.length.toLocaleString()} ${LEVEL_LABEL[category].toLowerCase()}`}
        </span>
      </div>
      {category === "directory" && (
        <p className="report-caption">
          A directory&apos;s fan-in and fan-out count what imports, or is imported by, everything below
          it, against its peers at its own depth on the tree. Numbers of another grain than a
          module&apos;s, so directories are ranked apart.
        </p>
      )}
      <table className="coupling-table">
        <thead>
          <tr>
            {header("name", "Name", "Sort by name")}
            {header("fanIn", "Fan-in", "Distinct dependents (Ca)")}
            {header("fanOut", "Fan-out", "Distinct dependencies (Ce)")}
            {header("instability", "Instability", "I = Ce / (Ca + Ce): 0 stable — 1 unstable")}
          </tr>
        </thead>
        <tbody>
          {shown.slice(0, ROW_CAP).map((row) => (
            <tr key={row.node}>
              <td className="coupling-name">
                <button type="button" className="counterpart" onClick={() => onReveal(row.node)}>
                  <span className={row.stub ? "counterpart-name stub" : "counterpart-name"}>{row.name}</span>
                </button>
                {row.path !== "" && <span className="dep-path">{row.path}</span>}
              </td>
              <td className="num metric-in">{row.fanIn}</td>
              <td className="num metric-out">{row.fanOut}</td>
              <td className="num coupling-i">
                <span className="i-bar" aria-hidden="true">
                  <span className="i-fill" style={{ width: `${Math.round(row.instability * 100)}%` }} />
                </span>
                {row.instability.toFixed(2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
