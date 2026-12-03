import type { NavigatorModel } from "@codegraph/navigator";
import { hasDirectories, pathText } from "./directories.js";

/**
 * The Coupling tab's rows: every node the artifact carries metrics for, at one
 * level. Fan-in, fan-out and instability arrive precomputed from the analyzer;
 * this only picks the nodes of a level.
 *
 * A DIRECTORY IS ITS OWN LEVEL (M27). Its numbers are of another grain than a
 * module's (its whole subtree against its peers at its own depth, over
 * imports), so it is never ranked among the modules; the module ranking keeps
 * the files, as before directories existed.
 */
export type CouplingLevel = "module" | "type" | "directory";

export interface CouplingRow {
  readonly node: number;
  readonly name: string;
  readonly stub: boolean;
  readonly path: string;
  readonly fanIn: number;
  readonly fanOut: number;
  readonly instability: number;
}

/** The levels a model can rank: directories only when it has one. */
export function couplingLevels(model: NavigatorModel): readonly CouplingLevel[] {
  return hasDirectories(model) ? ["module", "type", "directory"] : ["module", "type"];
}

export function couplingRows(model: NavigatorModel, level: CouplingLevel, hideExternals: boolean): readonly CouplingRow[] {
  const out: CouplingRow[] = [];
  for (const [index, node] of model.nodes.entries()) {
    if (node.metrics === undefined) continue;
    const directory = node.isDirectory === true;
    if (level === "directory" ? !directory : directory || node.category !== level) continue;
    if (hideExternals && node.isStub) continue;
    out.push({
      node: index,
      name: node.name,
      stub: node.isStub,
      path: pathText(model, index),
      fanIn: node.metrics.fanIn,
      fanOut: node.metrics.fanOut,
      instability: node.metrics.instability,
    });
  }
  return out;
}
