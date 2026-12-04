import { Buffer } from "node:buffer";
import { applyBoundaries, buildGraph, type BoundaryResult, type CodeGraph } from "@codegraph/analyzer";
import { buildBehaviour, renderPage, type BehaviourDocument } from "@codegraph/behaviour";
import type { BehaviourOptions } from "../args.js";
import { EXIT, type ExitCode } from "../exit.js";
import { errLine, errLines, type IoSink } from "../io.js";
import { loadModelFiles } from "../load.js";
import { readBoundaries } from "./boundaries-reports.js";
import { asUsageError } from "./walk-input.js";

const count = (n: number, word: string, plural = `${word}s`): string => `${n} ${n === 1 ? word : plural}`;

/**
 * `codegraph behaviour <model.jsonl...> --boundaries FILE [--out FILE]
 * [--html FILE] [--via facts|candidates|dispatch] [--exclude SEL]...`
 * (PLAN.md §27).
 *
 * Writes the behaviour document (`codegraph.behaviour/1`, JSON) on stdout or
 * to `--out`, and the page that shows it to `--html`. The document and the
 * page are `@codegraph/behaviour`'s; this command reads the boundaries file
 * and the models, and moves bytes.
 *
 * STREAM PURITY: stdout carries the document and nothing else; what it holds
 * is counted on stderr. It reads no source file: a route, an error code and a
 * condition are in the document only when the model's extractor wrote them on
 * the edge (MM-9).
 */
export function behaviourCommand(options: BehaviourOptions, io: IoSink): ExitCode {
  const { document, loaded, result } = behaviourDocumentOf(options);

  if (!loaded.clean) {
    errLines(io, ["warning: the models are not clean; the document was built anyway.", `Run 'codegraph validate ${loaded.paths.join(" ")}' for the detail.`]);
  }
  const onRequest = new Set(document.entries.flatMap((entry) => entry.rules.filter((rule) => rule.where === "request").map((rule) => rule.rule)));
  errLine(io, `boundaries: ${options.boundaries} — ${count(result.entries.length, "entry row")}, ${count(document.entries.length, "classified invocable")} started a flow.`);
  errLine(io, `via: ${options.via}${options.exclude.length === 0 ? "" : `; exclude: ${options.exclude.map((entry) => entry.text).join(", ")}`}`);
  errLine(
    io,
    `behaviour: ${count(document.entries.length, "entry point")}, ${count(Object.keys(document.operations).length, "operation")}, ` +
      `${count(document.rules.length, "rule")} (${onRequest.size} on a request path), ${count(Object.keys(document.structures).length, "structure")}; ` +
      `${count(document.unreached.length, "raise site")} no entry point reaches.`,
  );

  const json = `${JSON.stringify(document, null, 2)}\n`;
  if (options.out !== undefined) {
    io.writeFile(options.out, json);
    errLine(io, `wrote ${Buffer.byteLength(json, "utf8")} bytes to ${options.out}.`);
  } else if (options.html === undefined) {
    io.out(json);
  }
  if (options.html !== undefined) {
    const page = renderPage(document);
    io.writeFile(options.html, page);
    errLine(io, `wrote ${Buffer.byteLength(page, "utf8")} bytes to ${options.html}.`);
  }
  return loaded.clean ? EXIT.OK : EXIT.FINDINGS;
}

/**
 * The behaviour document of the models under a boundaries file, as this
 * command builds it: `codegraph scenarios` reads the same one. A faulty
 * boundaries file is refused before any model is read.
 */
export function behaviourDocumentOf(options: Pick<BehaviourOptions, "models" | "boundaries" | "via" | "exclude">): {
  readonly document: BehaviourDocument;
  readonly loaded: ReturnType<typeof loadModelFiles>;
  readonly result: BoundaryResult;
  readonly graph: CodeGraph;
} {
  const boundaries = readBoundaries(options.boundaries);
  const loaded = loadModelFiles(options.models);
  const graph = buildGraph(loaded.union);
  const result = applyBoundaries(graph, boundaries);

  const models = loaded.union.models;
  const roots = [...new Set(models.map((model) => model.root))];
  const producers = [...new Set(models.map((model) => `${model.extractor.name} ${model.extractor.version}`))];
  try {
    return { document: buildBehaviour(graph, result, { name: roots.join(", "), producer: producers.join(", "), exclude: options.exclude, via: options.via }), loaded, result, graph };
  } catch (error) {
    throw asUsageError(error, "--exclude");
  }
}
