import { existsSync } from "node:fs";
import { buildGraph, loadSqlite } from "@codegraph/analyzer";
import {
  CONTEXTS_COMPLETION_TOKENS,
  CONTEXTS_PROPOSAL_KEY,
  ContextsAnswerError,
  DomainError,
  contextsCensus,
  contextsRequest,
  lower,
  receiveContexts,
  type CensusWord,
  type ContextsCensus,
  type ContextsProposal,
  type ContextsRequest,
} from "@codegraph/domain";
import { InsightsStoreError, estimateTokens, polysemyReport, proposalDigest, sqliteInsightsStore, writeDecision, type InsightRecord } from "@codegraph/insights";
import { findClaudeCode, promptOverhead, resolveProvider } from "@codegraph/llm";
import { DEFAULT_CLAUDE_CODE_MODEL, DEFAULT_EXPLAIN_MODEL, type DomainContextsOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { storePathForModel } from "../insights-paths.js";
import { errLine, errLines, outLine, type IoSink } from "../io.js";
import { loadModelFiles } from "../load.js";
import { realSeam, type BoundariesSeam } from "./boundaries.js";
import { noStoreError, readingsFromRecords } from "./domain.js";
import { estimatedCost } from "./walk-run.js";

/**
 * `codegraph domain contexts [model.jsonl]` (PLAN.md §31.8, docs/domain.md DM-26): a model proposes the
 * `codegraph.contexts/1` file in ONE call, as `boundaries propose` proposes a boundaries file (BD-10), and in
 * every way the same: the estimate first, then a question (`--yes` skips it, no terminal refuses); `--estimate`
 * and `--dry-run` make no call; the answer is checked on receipt (`receiveContexts`) and the file that remains
 * parses and lowers with no fault; a file a person wrote or edited is never replaced (`FILE.proposed` and the diff).
 *
 * What the model is shown is what the lowering already holds: the modules `codegraph domain` prints (explain's
 * store, read-only) with their descriptions and hints, the folded import graph, the words two modules use in two
 * senses. Only `@codegraph/llm` talks to a provider, through the seam's client.
 */

export const DOMAIN_CONTEXTS_KINDS = {
  estimate: "codegraph.contextsEstimate/1",
  plan: "codegraph.contextsPlan/1",
  proposal: "codegraph.contextsProposal/1",
} as const;

/** `X.jsonl` → `X.contexts.json`, beside the model. */
export function contextsPathFor(model: string): string {
  return `${model.endsWith(".jsonl") ? model.slice(0, -".jsonl".length) : model}.contexts.json`;
}

const grouped = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/gu, " ");

/** The store, read-only: its prompt-3 records as readings, and its words in two senses (`insights --polysemy`). */
function readStore(path: string, explicit: boolean): { readonly records: readonly InsightRecord[]; readonly words: readonly CensusWord[] } {
  if (!existsSync(path)) throw noStoreError(path, explicit);
  const db = loadSqlite().open(path);
  try {
    const store = sqliteInsightsStore(db, { readOnly: true });
    const words = polysemyReport(store).words.map((word) => ({
      word: word.word,
      senses: word.entries.map((hit) => ({ module: hit.name ?? hit.id, sense: hit.entry.sense })),
    }));
    return { records: store.records(), words };
  } catch (error) {
    if (!(error instanceof InsightsStoreError)) throw error;
    throw new UsageError(`${path}: ${error.message}`, "Pass --insights FILE to read another store.", { cause: error });
  } finally {
    db.close();
  }
}

export async function domainContextsCommand(options: DomainContextsOptions, io: IoSink, seam: BoundariesSeam = realSeam()): Promise<ExitCode> {
  const discovery = findClaudeCode({ explicit: options.claudePath, env: seam.env, exists: seam.fs.exists });
  const choice = options.provider === "auto" && options.claudePath !== undefined ? "claude-code" : options.provider;
  const resolution = resolveProvider(choice, seam.env, { claudeCode: discovery });
  const model = options.model ?? (resolution.provider === "claude-code" ? DEFAULT_CLAUDE_CODE_MODEL : DEFAULT_EXPLAIN_MODEL);
  const overhead = promptOverhead(resolution.provider);
  const modelPath = options.models[0] as string;
  const out = options.out ?? contextsPathFor(modelPath);

  const storePath = options.insights ?? storePathForModel(modelPath);
  const stored = readStore(storePath, options.insights !== undefined);
  const { readings } = readingsFromRecords(stored.records);
  const graph = buildGraph(loadModelFiles(options.models).union);
  const lowerOptions = { name: options.name, level: options.level, depth: options.depth };
  let census: ContextsCensus;
  try {
    census = contextsCensus(lower(graph, readings, lowerOptions), readings, stored.words);
  } catch (error) {
    if (error instanceof DomainError) throw new UsageError(error.message, "codegraph domain --help names the flags.", { cause: error });
    throw error;
  }
  const request = contextsRequest(census, model);
  const promptTokens = estimateTokens(request.system) + estimateTokens(request.user) + estimateTokens(JSON.stringify(request.jsonSchema)) + overhead.perCall;
  const completionTokens = CONTEXTS_COMPLETION_TOKENS;
  const cost = estimatedCost(promptTokens, completionTokens, options.priceIn, options.priceOut);
  const summary = { model, provider: resolution.provider, out, calls: 1, promptTokens, completionTokens, ...(cost === undefined ? {} : { cost }) };

  if (options.dryRun) {
    if (options.json) outLine(io, JSON.stringify({ kind: DOMAIN_CONTEXTS_KINDS.plan, ...summary, census, request }));
    else outLine(io, planText(request));
    return EXIT.OK;
  }
  const lines = estimateLines(census, summary, options, overhead);
  if (options.estimate) {
    if (options.json) outLine(io, JSON.stringify({ kind: DOMAIN_CONTEXTS_KINDS.estimate, ...summary, assumptions: assumptions(overhead) }));
    else outLine(io, lines.join("\n"));
    return EXIT.OK;
  }

  if (resolution.missing.length > 0) {
    const lacking = resolution.provider === "claude-code" ? resolution.reason : `${resolution.missing.join(" and ")} ${resolution.missing.length === 1 ? "is" : "are"} not set (${resolution.reason})`;
    throw new UsageError(`${lacking}, and domain contexts needs 1 model call`, "Add --estimate or --dry-run to see it without calling.");
  }
  if (!options.yes) {
    if (seam.confirm === undefined) {
      throw new UsageError(
        `domain contexts needs 1 model call (~${grouped(promptTokens)} input, ~${grouped(completionTokens)} output tokens) and there is no terminal to confirm on`,
        "Pass --yes to run without asking, or --estimate to see the volume first.",
      );
    }
    errLines(io, [...lines, ""]);
    const asked = `Run 1 model call (~${grouped(promptTokens)} input + ~${grouped(completionTokens)} output tokens${cost === undefined ? "" : `, ~$${cost.toFixed(4)}`})? [y/N] `;
    if (!(await seam.confirm(asked))) {
      errLine(io, "aborted: no call was made, nothing was written.");
      return EXIT.OK;
    }
  }

  const client = seam.clientFor(resolution, seam.env);
  errLine(io, `provider: ${client.name} (${resolution.reason})`);
  const response = await client.complete({
    model: request.model,
    system: request.system,
    user: request.user,
    schema: { name: request.schemaName, jsonSchema: request.jsonSchema },
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
  });
  const usage = response.usage ?? { promptTokens: 0, completionTokens: 0 };
  let proposal: ContextsProposal;
  try {
    proposal = receiveContexts(graph, readings, response.json, lowerOptions);
  } catch (error) {
    if (error instanceof ContextsAnswerError) throw new UsageError(error.message, "Nothing was written. Run again, or with another --model.", { cause: error });
    throw error;
  }

  // The header first, after the kind: the digest of the rest, so an edit by a person is told from this text.
  const { kind, ...rest } = proposal.document;
  const text = `${JSON.stringify({ kind, [CONTEXTS_PROPOSAL_KEY]: { digest: proposalDigest(proposal.document) }, ...rest }, null, 2)}\n`;
  const existing = seam.fs.readFile(out);
  const beside = `${out}.proposed`;
  const decision = writeDecision(existing, text, { from: out, to: beside });
  const written = decision.action === "write" ? out : beside;
  seam.fs.writeFile(written, text);

  errLines(io, proposalLines(proposal, written, decision, out, usage, modelPath));
  if (options.json) {
    outLine(
      io,
      JSON.stringify({
        kind: DOMAIN_CONTEXTS_KINDS.proposal,
        ...summary,
        written,
        action: decision.action,
        ...(decision.action === "beside" ? { why: decision.why, diff: decision.diff } : { previous: decision.previous }),
        kept: proposal.kept,
        dropped: proposal.dropped,
        answeredBy: response.model,
        usage,
      }),
    );
  } else if (decision.action === "beside") outLine(io, decision.diff.trimEnd());
  return EXIT.OK;
}

function assumptions(overhead: { perCall: number }): Record<string, string> {
  return {
    promptTokens: `characters of system, census and response schema / 4${overhead.perCall === 0 ? "" : `, + ${overhead.perCall} per call`}`,
    completionTokens: `${CONTEXTS_COMPLETION_TOKENS} for the call, assumed: not measured`,
    excluded: "rate-limit retries; no repair re-ask is made",
  };
}

function estimateLines(
  census: ContextsCensus,
  summary: { promptTokens: number; completionTokens: number; cost?: number; model: string; provider: string; out: string },
  options: DomainContextsOptions,
  overhead: { perCall: number },
): string[] {
  const words = `${census.words.shown.length}${census.words.omitted === 0 ? "" : ` (+${census.words.omitted} not shown)`}`;
  const hints = census.modules.reduce((n, m) => n + m.hints.length, 0);
  return [
    `domain contexts: 1 model call; writes ${summary.out}`,
    `  census: ${census.modules.length} ${census.level === "directory" ? "directories" : "modules"} (${hints} bounded-context hint${hints === 1 ? "" : "s"}), ${census.imports.length} imports between them, ${words} words in two senses`,
    `  model: ${summary.model} (${summary.provider})`,
    "",
    `  ${"input tokens".padStart(14)} ${"output tokens".padStart(14)}`,
    `  ${grouped(summary.promptTokens).padStart(14)} ${grouped(summary.completionTokens).padStart(14)}`,
    "",
    summary.cost === undefined ? "  cost: pass --price-in USD --price-out USD (per million tokens) for a figure" : `  cost at $${options.priceIn}/M in, $${options.priceOut}/M out: $${summary.cost.toFixed(4)}`,
    `  input ≈ system, census and schema at 4 characters per token${overhead.perCall === 0 ? "" : `, plus ${grouped(overhead.perCall)} the provider adds`}; output ≈ ${CONTEXTS_COMPLETION_TOKENS}, assumed, not measured.`,
  ];
}

function planText(request: ContextsRequest): string {
  return ["=== system", request.system, "=== user", request.user, `=== schema ${request.schemaName}`, JSON.stringify(request.jsonSchema)].join("\n");
}

function proposalLines(
  proposal: ContextsProposal,
  written: string,
  decision: ReturnType<typeof writeDecision>,
  out: string,
  usage: { promptTokens: number; completionTokens: number },
  modelPath: string,
): string[] {
  const { kept } = proposal;
  const lines = [
    `proposed: ${kept.contexts} context${kept.contexts === 1 ? "" : "s"} (${kept.patterns} module pattern${kept.patterns === 1 ? "" : "s"}), ${kept.map} map entr${kept.map === 1 ? "y" : "ies"}, ${kept.subdomains} subdomain${kept.subdomains === 1 ? "" : "s"}; ${proposal.dropped.length} dropped`,
  ];
  for (const context of proposal.file.contexts) lines.push(`  kept    context ${context.name}${context.shortname === undefined ? "" : ` (${context.shortname})`}: ${context.modules.join(", ")}`);
  for (const item of proposal.dropped) lines.push(`  dropped ${item.what}: ${item.reason}${item.detail === undefined ? "" : ` (${item.detail})`}`);
  if (decision.action === "write") lines.push(`wrote ${written}${decision.previous === "proposal" ? " (it held the last proposal, untouched)" : ""}.`);
  else lines.push(`${out} ${decision.why === "edited" ? "was edited since it was proposed" : decision.why === "no header" ? "was not written by a proposal" : "is not JSON"}: it is left as it is; wrote ${written}. The diff from it to the proposal is on stdout.`);
  lines.push(`usage: ${usage.promptTokens} prompt + ${usage.completionTokens} completion tokens. Read it, edit it, then: codegraph domain ${modelPath} --contexts ${written}`);
  return lines;
}
