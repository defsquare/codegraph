// THE REFIT OF EXPLAIN'S ESTIMATE (PLAN.md §31.12 M31i; docs/insights.md IN-9 "Cost"). After a live run, set what the
// plan estimated for each unit against what the provider reported, and fit the completion constants again by least
// squares. It reads the model, the source and the store (opened READ-ONLY, or its side-car); it calls no provider and
// writes nothing.
//
//   pnpm -r build    # the script imports the built packages
//   node packages/cli/scripts/estimate-fit.mjs model.jsonl --src DIR [--store FILE] [--boundaries FILE]
//     [--framework NAME] [--no-rules] [--no-directories] [--depth N] [--max-lines N] [--max-scc N] [--terms N] [--json]
//
// The store defaults to <model>.insights.db beside the model (its side-car <model>.insights.jsonl when there is no
// database). Pass the flags the run was given: the plan is rebuilt as explain builds it, every unit asked (--force),
// and a unit is compared only where the plan's fingerprint is the one its records hold — the prompt priced is then the
// prompt that was sent. The others are counted and left out.
//
// Per unit, the plan's terms are the estimate's (explain-spec.ts `estimateCompletionTokens`): the blocks asked, the
// words and glossary entries asked to define, the rules expected. The actual figures are the records' usage: a call
// shared among its members is summed back; a repaired answer's usage is its last call's alone (the record holds no
// more), so a repair's first call is not counted.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readModelFileSync } from "@codegraph/core";
import { FRAMEWORK_PROFILES, applyBoundaries, buildDomainFacts, buildGraph, identityView, loadDecodedModels, loadSqlite, parseBoundaries } from "@codegraph/analyzer";
import {
  COMPLETION_TOKENS_PER_BLOCK,
  COMPLETION_TOKENS_PER_GLOSSARY_ENTRY,
  COMPLETION_TOKENS_PER_RULE,
  COMPLETION_TOKENS_PER_WORD,
  EXPLAIN_WALK,
  buildWalk,
  collectUnits,
  createSourceReader,
  customizeExplain,
  decodeInsights,
  explainWithRules,
  insightsStorePathFor,
  planRun,
  sqliteStoreReader,
  standaloneEntries,
} from "@codegraph/insights";
import { promptOverhead } from "@codegraph/llm";
import { buildVocabulary, definitionSpeller, rankedWords } from "@codegraph/vocabulary";

const USAGE =
  "usage: estimate-fit.mjs MODEL --src DIR [--store FILE] [--boundaries FILE] [--framework NAME] [--no-rules] [--no-directories] [--depth N] [--max-lines N] [--max-scc N] [--terms N] [--json]";

function parseArgs(argv) {
  const options = { rules: true, directories: true, json: false, depth: undefined, maxLines: 200, maxScc: 12, terms: 60 };
  const valued = { "--src": "src", "--store": "store", "--boundaries": "boundaries", "--framework": "framework" };
  const numbers = { "--depth": "depth", "--max-lines": "maxLines", "--max-scc": "maxScc", "--terms": "terms" };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--no-rules") options.rules = false;
    else if (arg === "--no-directories") options.directories = false;
    else if (arg in valued || arg in numbers) {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value\n${USAGE}`);
      if (arg in numbers) {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0) throw new Error(`${arg} takes a whole number, not ${value}`);
        options[numbers[arg]] = n;
      } else options[valued[arg]] = value;
      i += 1;
    } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else positional.push(arg);
  }
  if (positional.length !== 1 || options.src === undefined) throw new Error(USAGE);
  return { ...options, model: positional[0] };
}

// ---------------------------------------------------------------------------------------------------------- the store

/** The records and header, read only: a database opened `readOnly` (and `query_only` by the reader), or a side-car. */
function readStore(path) {
  if (path.endsWith(".db")) {
    const db = loadSqlite().open(path, { readOnly: true });
    try {
      const { walk, store } = sqliteStoreReader(db, "explain");
      if (walk !== undefined) throw new Error(`${path} is the store of the walk ${walk}, not explain's`);
      return { header: store.header(), records: store.records() };
    } finally {
      db.close();
    }
  }
  const file = decodeInsights(readFileSync(path, "utf8"));
  return { header: file.header, records: file.records };
}

function storeOf(model, given) {
  if (given !== undefined) return given;
  const sidecar = model.endsWith(".jsonl") ? `${model.slice(0, -".jsonl".length)}.insights.jsonl` : `${model}.insights.jsonl`;
  const db = insightsStorePathFor(sidecar);
  if (existsSync(db)) return db;
  if (existsSync(sidecar)) return sidecar;
  throw new Error(`no store beside the model: neither ${db} nor ${sidecar}; pass --store FILE`);
}

// ---------------------------------------------------------------------------------------------------------- the plan

/**
 * The plan explain makes, every unit asked, and each llm step's terms. The terms are read where the plan reads them:
 * the spec's `completionTokens`, called once per prompt with that prompt's own `asked` (the rules' share calls it
 * again with the same object, and with a copy that lacks `rules`: both skipped).
 */
function planOf(args, header, records) {
  const loaded = loadDecodedModels([readModelFileSync(args.model)], { sources: [args.model] });
  const graph = buildGraph(loaded.union);
  const view = identityView;
  const profile = args.framework === undefined ? undefined : FRAMEWORK_PROFILES[args.framework];
  if (args.framework !== undefined && profile === undefined) throw new Error(`--framework ${args.framework}: none such (${Object.keys(FRAMEWORK_PROFILES).join(", ")})`);
  const boundaries = args.boundaries === undefined ? undefined : applyBoundaries(graph, parseBoundaries(JSON.parse(readFileSync(args.boundaries, "utf8"))));
  const standalone = boundaries === undefined ? undefined : standaloneEntries(graph, boundaries);
  const facts = buildDomainFacts(graph, { view, ...(profile === undefined ? {} : { framework: profile }), ...(standalone === undefined ? {} : { standalone }) });
  const directoryLevel = records.some((r) => r.level === "directory");
  const units = collectUnits(graph, facts, { members: false, ...(standalone === undefined ? {} : { standalone }), ...(directoryLevel ? { directories: true } : {}), view });
  const order = buildWalk(units, graph, view);
  const entityEnv = { graph, view, units, walk: order };
  const base = customizeExplain(args.rules ? explainWithRules(units) : EXPLAIN_WALK, { instructions: "", entities: [], ...(args.directories ? {} : { directories: false }), ...(args.rules ? {} : { rules: false }) }, entityEnv);

  const seen = new WeakSet();
  const asked = [];
  const spec = {
    ...base,
    completionTokens(level, blocks, terms) {
      const estimate = base.completionTokens(level, blocks, terms);
      if (!seen.has(terms) && (base.expects === undefined || "rules" in terms)) {
        seen.add(terms);
        asked.push({ level, blocks, words: terms.words, glossary: terms.glossary, rules: terms.rules ?? 0, estimate });
      }
      return estimate;
    },
  };
  const srcRoot = resolve(args.src);
  const reader = createSourceReader((relative) => {
    try {
      return readFileSync(join(srcRoot, relative), "utf8");
    } catch {
      return undefined;
    }
  });
  let vocabulary;
  const speller = { words: definitionSpeller(graph), ranked: (id) => rankedWords((vocabulary ??= buildVocabulary(graph, { view })), id) };
  const env = { graph, facts, units, reader, unitOf: order.unitOf, speller, spec, ...(args.directories ? { directories: true } : {}) };
  const existing = new Map(records.map((r) => [r.id, r]));
  const plan = planRun(order, existing, env, {
    models: { leaf: header.models.leaf, rollup: header.models.rollup },
    depth: args.depth ?? header.depth ?? 1,
    maxLines: args.maxLines,
    maxScc: args.maxScc,
    force: true,
    maxCalls: undefined,
    inScope: undefined,
    terms: args.terms,
  });

  const steps = [];
  let next = 0;
  for (const step of plan.steps) {
    if (step.status !== "llm") continue;
    const prompts = asked.slice(next, next + step.calls);
    next += step.calls;
    const estimate = prompts.reduce((sum, p) => sum + p.estimate, 0);
    if (prompts.length !== step.calls || estimate !== step.completionTokens) throw new Error(`the plan's terms could not be read for ${step.unit.id}: the spec was called otherwise than this script expects`);
    steps.push({ step, prompts });
  }
  if (next !== asked.length) throw new Error("the plan's terms could not be read: prompts left over");
  return steps;
}

// ---------------------------------------------------------------------------------------------------------- the fit

/**
 * Least squares without an intercept (the estimate has none), columns taken in order: a column that adds nothing the
 * earlier ones do not span (a Cholesky pivot below 1e-9 of its own norm) is reported, never fitted.
 */
export function leastSquares(rows, columns) {
  const present = columns.filter((c) => rows.some((r) => (r.x[c] ?? 0) !== 0));
  const absent = columns.filter((c) => !present.includes(c));
  const kept = [];
  const dependent = [];
  for (const column of present) {
    const trial = [...kept, column];
    if (cholesky(gram(rows, trial)) === undefined) dependent.push(column);
    else kept.push(column);
  }
  if (kept.length === 0 || rows.length === 0) return { coefficients: {}, absent, dependent, rms: undefined, relative: undefined };
  const g = gram(rows, kept);
  const l = cholesky(g);
  const b = kept.map((c) => rows.reduce((sum, r) => sum + (r.x[c] ?? 0) * r.y, 0));
  const beta = solve(l, b);
  const coefficients = Object.fromEntries(kept.map((c, i) => [c, beta[i]]));
  const residuals = rows.map((r) => r.y - kept.reduce((sum, c) => sum + coefficients[c] * (r.x[c] ?? 0), 0));
  const rms = Math.sqrt(residuals.reduce((sum, e) => sum + e * e, 0) / rows.length);
  const mean = rows.reduce((sum, r) => sum + r.y, 0) / rows.length;
  return { coefficients, absent, dependent, rms, relative: mean === 0 ? undefined : rms / mean };
}

function gram(rows, columns) {
  return columns.map((a) => columns.map((b) => rows.reduce((sum, r) => sum + (r.x[a] ?? 0) * (r.x[b] ?? 0), 0)));
}

function cholesky(a) {
  const n = a.length;
  const l = a.map(() => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = a[i][j];
      for (let k = 0; k < j; k += 1) sum -= l[i][k] * l[j][k];
      if (i === j) {
        if (sum <= 1e-9 * a[i][i]) return undefined;
        l[i][i] = Math.sqrt(sum);
      } else l[i][j] = sum / l[j][j];
    }
  }
  return l;
}

function solve(l, b) {
  const n = l.length;
  const y = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) y[i] = (b[i] - l[i].slice(0, i).reduce((s, v, k) => s + v * y[k], 0)) / l[i][i];
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = y[i];
    for (let k = i + 1; k < n; k += 1) sum -= l[k][i] * x[k];
    x[i] = sum / l[i][i];
  }
  return x;
}

// ---------------------------------------------------------------------------------------------------------- the comparison

const LEVELS = ["operation", "type", "module", "directory"];
const LEVEL_COLUMNS = { operation: ["block", "word", "rule"], type: ["block", "word"], module: ["block", "word", "glossary"], directory: ["block", "word", "glossary"] };
const CURRENT = { word: COMPLETION_TOKENS_PER_WORD, glossary: COMPLETION_TOKENS_PER_GLOSSARY_ENTRY, rule: COMPLETION_TOKENS_PER_RULE };

function compare(args) {
  const storePath = storeOf(args.model, args.store);
  const { header, records } = readStore(storePath);
  if (header === undefined) throw new Error(`${storePath} holds no header`);
  const byId = new Map(records.map((r) => [r.id, r]));
  const planned = planOf(args, header, records);
  const overhead = header.provider === undefined ? undefined : promptOverhead(header.provider);

  const units = [];
  const left = { noRecord: 0, notModel: 0, noUsage: 0, fingerprint: 0 };
  for (const { step, prompts } of planned) {
    const held = step.unit.members.map((id) => byId.get(id));
    if (held.some((r) => r === undefined)) left.noRecord += 1;
    else if (held.some((r) => r.origin !== "llm")) left.notModel += 1;
    else if (held.some((r) => r.fingerprint !== step.fingerprint)) left.fingerprint += 1;
    else if (held.some((r) => r.usage === undefined)) left.noUsage += 1;
    else {
      const sum = (key) => prompts.reduce((n, p) => n + p[key], 0);
      units.push({
        id: step.unit.id,
        level: step.unit.level,
        calls: step.calls,
        terms: { block: sum("blocks"), word: sum("words"), glossary: sum("glossary"), rule: sum("rules") },
        estimated: { prompt: step.promptTokens, completion: step.completionTokens },
        actual: { prompt: held.reduce((n, r) => n + r.usage.promptTokens, 0), completion: held.reduce((n, r) => n + r.usage.completionTokens, 0) },
      });
    }
  }

  const levels = {};
  for (const level of LEVELS) {
    const rows = units.filter((u) => u.level === level);
    if (rows.length === 0) continue;
    const total = (pick) => rows.reduce((n, u) => n + pick(u), 0);
    const calls = total((u) => u.calls);
    const prompt = { estimated: total((u) => u.estimated.prompt), actual: total((u) => u.actual.prompt) };
    const completion = { estimated: total((u) => u.estimated.completion), actual: total((u) => u.actual.completion) };
    const fit = leastSquares(rows.map((u) => ({ x: u.terms, y: u.actual.completion })), LEVEL_COLUMNS[level]);
    levels[level] = {
      units: rows.length,
      calls,
      terms: { block: total((u) => u.terms.block), word: total((u) => u.terms.word), glossary: total((u) => u.terms.glossary), rule: total((u) => u.terms.rule) },
      prompt: { ...prompt, ratio: ratio(prompt.actual, prompt.estimated), overheadPerCall: calls === 0 ? undefined : (prompt.actual - prompt.estimated) / calls },
      completion: { ...completion, ratio: ratio(completion.actual, completion.estimated) },
      fit,
      current: { block: COMPLETION_TOKENS_PER_BLOCK[level], ...Object.fromEntries(LEVEL_COLUMNS[level].filter((c) => c !== "block").map((c) => [c, CURRENT[c]])) },
    };
  }
  const joint = leastSquares(
    units.map((u) => ({ x: { [`block:${u.level}`]: u.terms.block, word: u.terms.word, glossary: u.terms.glossary, rule: u.terms.rule }, y: u.actual.completion })),
    [...LEVELS.map((level) => `block:${level}`), "rule", "word", "glossary"],
  );
  return {
    kind: "codegraph.estimateFit/1",
    store: { kind: header.kind, promptVersion: header.promptVersion, models: header.models, provider: header.provider, records: records.length },
    planned: planned.length,
    compared: units.length,
    left,
    promptEstimate: `characters of the rendered prompts / 4, no provider overhead${overhead === undefined ? "" : `; explain adds ${overhead.perCall} per call${overhead.schema ? " plus the response schema's tokens" : ""} for ${header.provider}`}`,
    levels,
    joint: { ...joint, current: { ...Object.fromEntries(LEVELS.map((level) => [`block:${level}`, COMPLETION_TOKENS_PER_BLOCK[level]])), ...CURRENT } },
  };
}

const ratio = (a, b) => (b === 0 ? undefined : a / b);

// ---------------------------------------------------------------------------------------------------------- text

const fixed = (n, digits = 2) => (n === undefined ? "n/a" : n.toFixed(digits));
const round = (n) => (n === undefined ? "n/a" : String(Math.round(n)));

function fitLines(fit, current) {
  const lines = [];
  for (const [column, value] of Object.entries(fit.coefficients)) lines.push(`    ${column.padEnd(18)} fitted ${round(value).padStart(7)}   now ${String(current[column] ?? "n/a").padStart(5)}`);
  for (const column of fit.dependent) lines.push(`    ${column.padEnd(18)} not separable from the columns above on these units: not fitted`);
  for (const column of fit.absent) lines.push(`    ${column.padEnd(18)} never asked on these units`);
  lines.push(`    residual           ${round(fit.rms)} tokens per unit (RMS), ${fit.relative === undefined ? "n/a" : `${Math.round(100 * fit.relative)}%`} of the mean`);
  return lines;
}

function print(r) {
  const lines = [];
  lines.push(`estimate fit — store ${r.store.kind}, prompt ${r.store.promptVersion}, models ${r.store.models.leaf} / ${r.store.models.rollup}${r.store.provider === undefined ? "" : `, provider ${r.store.provider}`}`);
  lines.push(`units asked by the plan: ${r.planned}; compared: ${r.compared}; left out: ${r.left.fingerprint} whose fingerprint is not the record's, ${r.left.noRecord} with no record, ${r.left.notModel} not written by a model, ${r.left.noUsage} with no usage`);
  lines.push(`prompt tokens estimated as ${r.promptEstimate}`);
  for (const [level, l] of Object.entries(r.levels)) {
    lines.push("", `== ${level}: ${l.units} units, ${l.calls} calls; terms: ${l.terms.block} blocks, ${l.terms.word} words, ${l.terms.glossary} glossary entries, ${l.terms.rule} rules`);
    lines.push(`  prompt      estimated ${l.prompt.estimated}, actual ${l.prompt.actual}, actual/estimated ${fixed(l.prompt.ratio)}; actual less estimated per call ${round(l.prompt.overheadPerCall)}`);
    lines.push(`  completion  estimated ${l.completion.estimated}, actual ${l.completion.actual}, actual/estimated ${fixed(l.completion.ratio)}`);
    lines.push("  least squares on this level alone:");
    lines.push(...fitLines(l.fit, l.current));
  }
  lines.push("", "== joint: the estimate's own constants (a block per level; a word, a glossary entry and a rule shared), fitted on every unit compared");
  lines.push(...fitLines(r.joint, r.joint.current));
  return lines.join("\n");
}

// Run as a script; imported (by its test), it only lends `leastSquares`.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!existsSync(args.model)) throw new Error(`no model at ${args.model}`);
    if (!existsSync(args.src)) throw new Error(`no source root at ${args.src}`);
    const result = compare(args);
    console.log(args.json ? JSON.stringify(result) : print(result));
  } catch (error) {
    console.error(`estimate-fit: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
