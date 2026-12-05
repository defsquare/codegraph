import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { applyBoundaries } from "@codegraph/analyzer";
import {
  AUDIT_WALK_NAME,
  PROPOSAL_COMPLETION_TOKENS,
  auditAnswers,
  auditRules,
  boundaryCensus,
  boundarySample,
  broadRules,
  estimateProposal,
  proposeBoundaries,
  proposalRequests,
  walkStorePathFor,
  writeDecision,
  type AuditReport,
  type BoundaryCensus,
  type Completer,
  type Proposal,
  type ProposalRequest,
  type WalkRecord,
} from "@codegraph/insights";
import { clientFromResolution, findClaudeCode, promptOverhead, resolveProvider, type LlmClient, type ProviderResolution } from "@codegraph/llm";
import { DEFAULT_CLAUDE_CODE_MODEL, DEFAULT_EXPLAIN_MODEL, type BoundariesOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, errLines, outLine, type IoSink } from "../io.js";
import { openStoreReader } from "../insights-paths.js";
import { openAnalysis } from "../source.js";
import { readBoundaries } from "./boundaries-reports.js";
import { estimatedCost } from "./walk-run.js";

/**
 * `codegraph boundaries propose|audit [model.jsonl]` (PLAN.md §25.3, BD-10).
 *
 * PROPOSE: the censuses of the model (`boundaryCensus`) are shown to a model in
 * two calls, one per half; its answers are checked on receipt
 * (`receiveProposal`) and written as a `codegraph.boundaries/1` file, unless
 * the file at that path was written or edited by a person: then the proposal
 * goes beside it as `.proposed`, and the diff is printed. Spending is
 * confirmed as a walk's is: the estimate first, then a question; `--yes`
 * skips it, no terminal refuses. `--estimate` and `--dry-run` make no call.
 *
 * AUDIT: reads the store of the shipped walk `boundaries-audit` (run with
 * `codegraph walk --walk plugin/walks/boundaries-audit.json --boundaries FILE`)
 * as a precision per rule over the same sample. It writes nothing.
 */

export const BOUNDARIES_KINDS = {
  estimate: "codegraph.boundariesEstimate/1",
  plan: "codegraph.boundariesPlan/1",
  proposal: "codegraph.boundariesProposal/1",
} as const;

/** What the command reaches outside: files, the environment, the client, the question. */
export interface BoundariesSeam {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fs: {
    readFile(path: string): string | undefined;
    writeFile(path: string, text: string): void;
    exists(path: string): boolean;
  };
  clientFor(resolution: ProviderResolution, env: Readonly<Record<string, string | undefined>>): LlmClient;
  readonly confirm: ((question: string) => Promise<boolean>) | undefined;
}

/** The seam of a real run: the disk, the environment, the provider, the terminal. `domain contexts` takes it too. */
export function realSeam(): BoundariesSeam {
  return {
    env: process.env,
    fs: {
      readFile: (path) => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return undefined;
        }
      },
      writeFile: (path, text) => writeFileSync(path, text),
      exists: (path) => existsSync(path),
    },
    clientFor: (resolution, env) => clientFromResolution(resolution, env),
    confirm:
      process.stdin.isTTY && process.stderr.isTTY
        ? async (question) => {
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            try {
              return /^y(es)?$/iu.test((await rl.question(question)).trim());
            } finally {
              rl.close();
            }
          }
        : undefined,
  };
}

export async function boundariesCommand(options: BoundariesOptions, io: IoSink, seam: BoundariesSeam = realSeam()): Promise<ExitCode> {
  return options.verb === "audit" ? audit(options, io) : propose(options, io, seam);
}

/** `X.jsonl` → `X.boundaries.json`, beside the model. */
export function boundariesPathFor(model: string): string {
  return `${model.endsWith(".jsonl") ? model.slice(0, -".jsonl".length) : model}.boundaries.json`;
}

const grouped = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/gu, " ");

// ---------------------------------------------------------------------------
// propose
// ---------------------------------------------------------------------------

async function propose(options: BoundariesOptions, io: IoSink, seam: BoundariesSeam): Promise<ExitCode> {
  const discovery = findClaudeCode({ explicit: options.claudePath, env: seam.env, exists: seam.fs.exists });
  const choice = options.provider === "auto" && options.claudePath !== undefined ? "claude-code" : options.provider;
  const resolution = resolveProvider(choice, seam.env, { claudeCode: discovery });
  const model = options.model ?? (resolution.provider === "claude-code" ? DEFAULT_CLAUDE_CODE_MODEL : DEFAULT_EXPLAIN_MODEL);
  const overhead = promptOverhead(resolution.provider);
  const out = options.out ?? boundariesPathFor(options.models[0] as string);

  const source = openAnalysis(options.models, { noCache: options.noCache }, io);
  try {
    const graph = source.graph();
    let census: BoundaryCensus;
    try {
      census = boundaryCensus(graph);
    } catch (error) {
      if (error instanceof RangeError) throw new UsageError(error.message, "Pass the model of one language: a boundaries file has one `lang`.", { cause: error });
      throw error;
    }
    const requests = proposalRequests(census, model);
    const estimate = estimateProposal(requests);
    const promptTokens = estimate.promptTokens + overhead.perCall * requests.length;
    const cost = estimatedCost(promptTokens, estimate.completionTokens, options.priceIn, options.priceOut);
    const summary = { lang: census.lang, model, provider: resolution.provider, out, calls: estimate.calls, promptTokens, completionTokens: estimate.completionTokens, ...(cost === undefined ? {} : { cost }) };

    if (options.dryRun) {
      if (options.json) outLine(io, JSON.stringify({ kind: BOUNDARIES_KINDS.plan, ...summary, census, requests }));
      else outLine(io, planText(requests));
      return EXIT.OK;
    }
    const lines = estimateLines(census, requests, summary, options, overhead);
    if (options.estimate) {
      if (options.json) outLine(io, JSON.stringify({ kind: BOUNDARIES_KINDS.estimate, ...summary, assumptions: assumptions(overhead) }));
      else outLine(io, lines.join("\n"));
      return EXIT.OK;
    }

    if (resolution.missing.length > 0) {
      const lacking = resolution.provider === "claude-code" ? resolution.reason : `${resolution.missing.join(" and ")} ${resolution.missing.length === 1 ? "is" : "are"} not set (${resolution.reason})`;
      throw new UsageError(`${lacking}, and boundaries propose needs ${requests.length} model calls`, "Add --estimate or --dry-run to see them without calling.");
    }
    if (!options.yes) {
      if (seam.confirm === undefined) {
        throw new UsageError(
          `boundaries propose needs ${requests.length} model calls (~${grouped(promptTokens)} input, ~${grouped(estimate.completionTokens)} output tokens) and there is no terminal to confirm on`,
          "Pass --yes to run without asking, or --estimate to see the volume first.",
        );
      }
      errLines(io, [...lines, ""]);
      const asked = `Run ${requests.length} model calls (~${grouped(promptTokens)} input + ~${grouped(estimate.completionTokens)} output tokens${cost === undefined ? "" : `, ~$${cost.toFixed(4)}`})? [y/N] `;
      if (!(await seam.confirm(asked))) {
        errLine(io, "aborted: no call was made, nothing was written.");
        return EXIT.OK;
      }
    }

    const client = seam.clientFor(resolution, seam.env);
    errLine(io, `provider: ${client.name} (${resolution.reason})`);
    let usage = { promptTokens: 0, completionTokens: 0 };
    const complete: Completer = async (request) => {
      const response = await client.complete({
        model: request.model,
        system: request.system,
        user: request.user,
        schema: { name: request.schemaName, jsonSchema: request.jsonSchema },
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      });
      if (response.usage !== undefined) usage = { promptTokens: usage.promptTokens + response.usage.promptTokens, completionTokens: usage.completionTokens + response.usage.completionTokens };
      return { json: response.json, model: response.model };
    };
    let proposal: Proposal & { readonly models: readonly string[] };
    try {
      proposal = await proposeBoundaries(graph, complete, { model, name: options.name });
    } catch (error) {
      if (error instanceof Error && error.name === "ZodError") throw new UsageError(`the model's answer does not follow the schema it was sent: ${error.message}`, "Nothing was written. Run again, or with another --model.", { cause: error });
      throw error;
    }

    const existing = seam.fs.readFile(out);
    const beside = `${out}.proposed`;
    const decision = writeDecision(existing, proposal.text, { from: out, to: beside });
    const written = decision.action === "write" ? out : beside;
    seam.fs.writeFile(written, proposal.text);

    const report = proposalLines(proposal, written, decision, out, usage);
    if (options.json) {
      errLines(io, report);
      outLine(
        io,
        JSON.stringify({
          kind: BOUNDARIES_KINDS.proposal,
          ...summary,
          written,
          action: decision.action,
          ...(decision.action === "beside" ? { why: decision.why, diff: decision.diff } : { previous: decision.previous }),
          digest: proposal.digest,
          broadShare: proposal.broadShare,
          kept: proposal.kept,
          dropped: proposal.dropped,
          conventional: proposal.conventional,
          models: proposal.models,
          usage,
        }),
      );
    } else {
      errLines(io, report);
      if (decision.action === "beside") outLine(io, decision.diff.trimEnd());
    }
    return EXIT.OK;
  } finally {
    source.close();
  }
}

function assumptions(overhead: { perCall: number; schema: boolean }): Record<string, string> {
  return {
    promptTokens: `characters of system, census and response schema / 4${overhead.perCall === 0 ? "" : `, + ${overhead.perCall} per call`}`,
    completionTokens: `${PROPOSAL_COMPLETION_TOKENS} per call, assumed: not measured`,
    excluded: "rate-limit retries; no repair re-ask is made",
  };
}

function estimateLines(census: BoundaryCensus, requests: readonly ProposalRequest[], summary: { calls: number; promptTokens: number; completionTokens: number; cost?: number; model: string; provider: string; out: string }, options: BoundariesOptions, overhead: { perCall: number }): string[] {
  const shown = (list: { shown: readonly unknown[]; omitted: number }): string => `${list.shown.length}${list.omitted === 0 ? "" : ` (+${list.omitted} not shown)`}`;
  const lines = [
    `boundaries propose (${census.lang}): ${summary.calls} model calls, one per half; writes ${summary.out}`,
    `  census: ${census.uncalled} uncalled operations; annotations ${shown(census.annotations)}, supertypes ${shown(census.supertypes)}, operation names ${shown(census.operations)}, types ${shown(census.types)}, suffixes ${shown(census.suffixes)}, stubs ${shown(census.stubs)}, containers ${shown(census.modules)}, wiring files ${shown(census.wiring)}`,
    `  model: ${summary.model} (${summary.provider})`,
    "",
    `  ${"call".padEnd(10)} ${"input tokens".padStart(14)} ${"output tokens".padStart(14)}`,
  ];
  const perCall = estimateProposal(requests.slice(0, 1)).completionTokens;
  for (const request of requests) {
    const input = estimateProposal([request]).promptTokens + overhead.perCall;
    lines.push(`  ${request.part.padEnd(10)} ${grouped(input).padStart(14)} ${grouped(perCall).padStart(14)}`);
  }
  lines.push(`  ${"total".padEnd(10)} ${grouped(summary.promptTokens).padStart(14)} ${grouped(summary.completionTokens).padStart(14)}`);
  lines.push("");
  lines.push(summary.cost === undefined ? "  cost: pass --price-in USD --price-out USD (per million tokens) for a figure" : `  cost at $${options.priceIn}/M in, $${options.priceOut}/M out: $${summary.cost.toFixed(4)}`);
  lines.push(`  input ≈ system, census and schema at 4 characters per token${overhead.perCall === 0 ? "" : `, plus ${grouped(overhead.perCall)} per call the provider adds`}; output ≈ ${PROPOSAL_COMPLETION_TOKENS} per call, assumed, not measured.`);
  return lines;
}

function planText(requests: readonly ProposalRequest[]): string {
  return requests.map((request) => [`=== ${request.part}: system`, request.system, `=== ${request.part}: user`, request.user, `=== ${request.part}: schema ${request.schemaName}`, JSON.stringify(request.jsonSchema)].join("\n")).join("\n\n");
}

function proposalLines(proposal: Proposal, written: string, decision: ReturnType<typeof writeDecision>, out: string, usage: { promptTokens: number; completionTokens: number }): string[] {
  const lines = [`proposed: ${proposal.kept.length} rule${proposal.kept.length === 1 ? "" : "s"} kept, ${proposal.dropped.length} dropped; ${proposal.conventional.kept.length} conventional name${proposal.conventional.kept.length === 1 ? "" : "s"}`];
  const width = Math.max(0, ...proposal.kept.map((rule) => rule.rule.length), ...proposal.dropped.map((rule) => rule.rule.length));
  for (const rule of proposal.kept) {
    lines.push(`  kept    ${rule.rule.padEnd(width)}  ${rule.kind}, ${rule.rows} row${rule.rows === 1 ? "" : "s"}${rule.broad ? `, BROAD (over ${Math.round(proposal.broadShare * 100)} % of the uncalled operations; unaudited)` : ""}`);
  }
  for (const rule of proposal.dropped) lines.push(`  dropped ${rule.rule.padEnd(width)}  ${rule.reason}`);
  if (proposal.conventional.dropped.length > 0) lines.push(`  dropped conventional (not in the census): ${proposal.conventional.dropped.join(", ")}`);
  if (decision.action === "write") lines.push(`wrote ${written}${decision.previous === "proposal" ? " (it held the last proposal, untouched)" : ""}.`);
  else lines.push(`${out} ${decision.why === "edited" ? "was edited since it was proposed" : decision.why === "no header" ? "was not written by a proposal" : "is not JSON"}: it is left as it is; wrote ${written}. The diff from it to the proposal is on stdout.`);
  lines.push(`usage: ${usage.promptTokens} prompt + ${usage.completionTokens} completion tokens. A broad rule is audited with: codegraph walk MODEL --walk plugin/walks/boundaries-audit.json --boundaries ${written}`);
  return lines;
}

// ---------------------------------------------------------------------------
// audit
// ---------------------------------------------------------------------------

function audit(options: BoundariesOptions, io: IoSink): ExitCode {
  const path = options.boundaries as string;
  const boundaries = readBoundaries(path);
  const model = options.models[0] as string;
  const storePath = options.store ?? walkStorePathFor(model, AUDIT_WALK_NAME);
  const source = openAnalysis(options.models, { noCache: options.noCache }, io);
  let report: AuditReport;
  try {
    const graph = source.graph();
    const result = applyBoundaries(graph, boundaries);
    const reading = openStoreReader(storePath, AUDIT_WALK_NAME, "--store");
    try {
      const records = reading.store.records() as Iterable<WalkRecord>;
      report = auditRules(boundaries, boundarySample(result, { perRule: options.perRule }), auditAnswers(records), { threshold: options.threshold, broad: broadRules(graph, result) });
    } finally {
      reading.store.close();
    }
  } finally {
    source.close();
  }
  if (options.json) {
    outLine(io, JSON.stringify({ ...report, boundaries: path, store: storePath }));
    return EXIT.OK;
  }
  const width = Math.max(4, ...report.rules.map((rule) => rule.rule.length));
  const lines = [
    `audit of ${path} (${report.perRule} sampled rows per rule, from ${storePath}); threshold ${report.threshold}`,
    `  ${"rule".padEnd(width)}  ${"rows".padStart(5)} ${"asked".padStart(5)} ${"yes".padStart(4)} ${"no".padStart(4)} ${"unsure".padStart(6)} ${"kind ok".padStart(7)}  precision`,
  ];
  for (const rule of report.rules) {
    const precision = rule.precision === null ? "unaudited" : rule.precision.toFixed(2);
    const flags = [rule.remove ? "REMOVE?" : "", rule.broad ? (rule.unaudited ? "broad, unaudited" : "broad") : ""].filter((flag) => flag !== "").join(", ");
    lines.push(
      `  ${rule.rule.padEnd(width)}  ${String(rule.rows).padStart(5)} ${String(rule.sampled).padStart(5)} ${String(rule.confirmed).padStart(4)} ${String(rule.answered - rule.confirmed).padStart(4)} ${String(rule.unsure).padStart(6)} ${String(rule.kindAgrees).padStart(7)}  ${precision}${flags === "" ? "" : `  ${flags}`}`,
    );
  }
  lines.push(report.remove.length === 0 ? "no rule is under the threshold." : `under the threshold, for you to remove or keep: ${report.remove.join(", ")}. Nothing was rewritten.`);
  outLine(io, lines.join("\n"));
  return EXIT.OK;
}
