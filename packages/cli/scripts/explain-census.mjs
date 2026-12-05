// THE CENSUS OF EXPLAIN'S ANSWERS (PLAN.md §31.1, M31i). Reads a side-car and, optionally, what the model holds; calls
// no provider and writes nothing. Two modes, chosen by the records the side-car holds:
//
//   PROMPT 2 — a side-car with no prompt-3 record: the census §31.1 quotes, run before prompt 3 to decide which answer
//   fields a reshaped block keeps (explain-census-prompt2.mjs, unchanged). It needs the domain facts:
//     ./bin/codegraph domain-facts model.jsonl [--framework spring] --out model.domain-facts.json
//     node packages/cli/scripts/explain-census.mjs model.insights.jsonl model.domain-facts.json
//
//   PROMPT 3 — a side-car that holds prompt-3 records (`prompt: "3"`): what M31i counts on the stores a live run wrote.
//   Records of before in the same file are counted apart and left out of every other figure.
//     node packages/cli/scripts/explain-census.mjs model.insights.jsonl [--facts model.domain-facts.json]
//       [--domain-summary domain.stderr.txt] [--json]
//   per level, the records, failures and origins; per reference field of §31.3, what was answered, what is null as
//   stored, and what the checks removed on receipt (the record metadata's `checks.field.*.lost`); the operations' safe,
//   idempotent and handles; the rules' kinds, marks and input roles; the types' concepts, invariants and state machines;
//   the modules' service kinds and hints; tokens and answer bytes per level; with `--domain-summary` (the stderr of
//   `codegraph domain`), owners per rule, findings per code and the not-lowered reasons; with `--facts`, `safe` against
//   the writes the model holds.
import { readFileSync } from "node:fs";
import { censusPrompt2 } from "./explain-census-prompt2.mjs";

const USAGE = "usage: explain-census.mjs SIDECAR [FACTS] | SIDECAR [--facts FILE] [--domain-summary FILE] [--json]";

function parseArgs(argv) {
  const positional = [];
  const options = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--facts" || arg === "--domain-summary") {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a file\n${USAGE}`);
      options[arg === "--facts" ? "facts" : "domainSummary"] = value;
      i += 1;
    } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else positional.push(arg);
  }
  if (positional.length === 0 || positional.length > 2) throw new Error(USAGE);
  return { sidecar: positional[0], facts: options.facts ?? positional[1], domainSummary: options.domainSummary, json: options.json };
}

// ---------------------------------------------------------------------------------------------------------- reading

function readSidecar(path) {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return {
    header: lines.find((line) => line.t === "header"),
    records: lines.filter((line) => line.t === "i"),
    failures: lines.filter((line) => line.t === "f"),
  };
}

const LEVELS = ["operation", "type", "module", "directory"];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const inc = (map, key, by = 1) => {
  map[key] = (map[key] ?? 0) + by;
};

/** Nearest-rank statistics of a list of numbers. */
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (q) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]);
  return { count: sorted.length, sum: sorted.reduce((a, b) => a + b, 0), median: rank(0.5), p90: rank(0.9), max: sorted.length === 0 ? 0 : sorted[sorted.length - 1] };
}

// ---------------------------------------------------------------------------------------------------------- prompt 3

/** "Nothing" written as a name: a reference that names nothing, which the schema could not refuse. */
const NOTHING = new Set(["", "none", "null", "n/a", "unknown"]);
const isNothing = (value) => typeof value === "string" && NOTHING.has(value.trim().toLowerCase());

/**
 * The reference fields of §31.3: per row, the top-level field whose `checks.field.NAME.lost` counts it, and how its
 * values are read off a block — each value one candidate, null where the model answered none.
 */
const REFERENCES = {
  operation: [
    { field: "handles.command", top: "handles", values: (b) => (isObject(b.handles) ? [b.handles.command] : []) },
    { field: "emits[].event", top: "emits", values: (b) => list(b.emits).map((e) => e.event) },
    { field: "emits[].at", top: "emits", values: (b) => list(b.emits).map((e) => e.at) },
    { field: "preconditions[].at", top: "preconditions", values: (b) => list(b.preconditions).map((p) => p.at) },
    { field: "usesSpi[].port", top: "usesSpi", values: (b) => list(b.usesSpi).map((s) => s.port) },
  ],
  type: [
    { field: "identity", top: "identity", values: (b) => [b.identity] },
    { field: "contains[]", top: "contains", values: (b) => list(b.contains) },
    { field: "repositoryFor", top: "repositoryFor", values: (b) => [b.repositoryFor] },
    { field: "about", top: "about", values: (b) => [b.about] },
    { field: "invariants[].over[]", top: "invariants", values: (b) => list(b.invariants).flatMap((i) => list(i.over)) },
    { field: "invariants[].enforcedBy[]", top: "invariants", values: (b) => list(b.invariants).flatMap((i) => list(i.enforcedBy)) },
    { field: "stateMachine", top: "stateMachine", values: (b) => [b.stateMachine] },
    { field: "stateMachine.transitions[].operation", top: "stateMachine", values: (b) => (isObject(b.stateMachine) ? list(b.stateMachine.transitions).map((t) => t.operation) : []) },
  ],
};

/** What the checks removed, per top-level field: the metadata holds one total per field, items dropped and values nulled together. */
function removedOf(records) {
  const removed = {};
  const totals = { dropped: 0, nulled: 0 };
  for (const record of records) {
    const metadata = record.metadata ?? {};
    for (const [key, value] of Object.entries(metadata)) {
      const field = /^checks\.field\.(.+)\.lost$/u.exec(key)?.[1];
      if (field !== undefined) inc(removed, field, Number(value) || 0);
    }
    totals.dropped += Number(metadata["checks.dropped"] ?? 0) || 0;
    totals.nulled += Number(metadata["checks.nulled"] ?? 0) || 0;
  }
  return { byField: removed, ...totals };
}

function referencesOf(byLevel) {
  const rows = [];
  for (const level of ["operation", "type"]) {
    const records = byLevel[level].llm;
    const removed = removedOf(records).byField;
    let lastTop;
    for (const ref of REFERENCES[level]) {
      let answered = 0;
      let kept = 0;
      let nulled = 0;
      for (const record of records) {
        for (const value of ref.values(record.block)) {
          answered += 1;
          if (value === null || value === undefined) nulled += 1;
          else kept += 1;
        }
      }
      // The metadata's total is the top-level field's: shown on its first row only, so no count is read twice.
      const first = ref.top !== lastTop;
      lastTop = ref.top;
      rows.push({ level, field: ref.field, counted: ref.top, answered, kept, nullAsStored: nulled, removedOnReceipt: first ? (removed[ref.top] ?? 0) : null });
    }
  }
  return rows;
}

function operationsOf(records) {
  const safe = { true: 0, false: 0 };
  const idempotent = { true: 0, false: 0, null: 0 };
  const handles = { none: 0, withCommand: 0, nameAlone: 0 };
  const nothing = { "handles.name": 0, "emits[].name": 0 };
  const emits = { total: 0, byKind: {} };
  let preconditions = 0;
  let usesSpi = 0;
  for (const { block } of records) {
    inc(safe, String(block.safe === true));
    inc(idempotent, block.idempotent === null || block.idempotent === undefined ? "null" : String(block.idempotent));
    if (!isObject(block.handles)) handles.none += 1;
    else {
      if (typeof block.handles.command === "string") handles.withCommand += 1;
      else handles.nameAlone += 1;
      if (isNothing(block.handles.name)) nothing["handles.name"] += 1;
    }
    for (const e of list(block.emits)) {
      emits.total += 1;
      inc(emits.byKind, e.kind);
      if (isNothing(e.name)) nothing["emits[].name"] += 1;
    }
    preconditions += list(block.preconditions).length;
    usesSpi += list(block.usesSpi).length;
  }
  return { records: records.length, safe, idempotent, handles, nothingNames: nothing, emits, preconditions, usesSpi };
}

function rulesOf(records) {
  const result = { asked: 0, notAsked: 0, rules: 0, byKind: {}, effects: { matched: 0, unmatched: 0, unchecked: 0 }, inputsByRole: {} };
  for (const { block } of records) {
    if (!Array.isArray(block.rules)) {
      result.notAsked += 1;
      continue;
    }
    result.asked += 1;
    for (const rule of block.rules) {
      result.rules += 1;
      inc(result.byKind, rule.kind);
      for (const effect of [...list(rule.effects), ...list(rule.otherwise)]) {
        inc(result.effects, effect.matched === true ? "matched" : effect.matched === false ? "unmatched" : "unchecked");
      }
      for (const input of list(rule.inputs)) inc(result.inputsByRole, input.role);
    }
  }
  return result;
}

function typesOf(records) {
  const concepts = {};
  const answered = { eventKind: 0, interfaceRole: 0, syncPattern: 0, sourcedFrom: 0 };
  const invariantsByEnforcement = {};
  let stateMachines = 0;
  let transitions = 0;
  for (const { block } of records) {
    inc(concepts, block.concept);
    for (const key of Object.keys(answered)) if (block[key] !== null && block[key] !== undefined) answered[key] += 1;
    for (const invariant of list(block.invariants)) inc(invariantsByEnforcement, invariant.enforcement);
    if (isObject(block.stateMachine)) {
      stateMachines += 1;
      transitions += list(block.stateMachine.transitions).length;
    }
  }
  return { records: records.length, concepts, answered, invariantsByEnforcement, stateMachines, transitions };
}

function modulesOf(records) {
  const serviceKind = {};
  let contextHints = 0;
  let sharedKernelHints = 0;
  const names = new Set();
  for (const { block } of records) {
    inc(serviceKind, block.serviceKind ?? "null");
    if (isObject(block.boundedContextHint)) {
      contextHints += 1;
      names.add(String(block.boundedContextHint.name));
    }
    if (typeof block.sharedKernelHint === "string" && block.sharedKernelHint !== "") sharedKernelHints += 1;
  }
  return { records: records.length, serviceKind, boundedContextHint: contextHints, sharedKernelHint: sharedKernelHints, distinctHintNames: [...names].sort() };
}

/** Tokens per record (a cycle's call shared among its members) and where an answer's bytes go, per level. */
function usageOf(byLevel) {
  const out = {};
  for (const level of LEVELS) {
    const records = byLevel[level].llm;
    if (records.length === 0) continue;
    const withUsage = records.filter((r) => isObject(r.usage));
    const bytes = records.map((r) => JSON.stringify(r.block).length);
    const keys = {};
    for (const r of records) for (const [key, value] of Object.entries(r.block)) inc(keys, key, JSON.stringify(value).length + key.length + 3);
    const total = bytes.reduce((a, b) => a + b, 0);
    out[level] = {
      records: records.length,
      withUsage: withUsage.length,
      promptTokens: stats(withUsage.map((r) => r.usage.promptTokens)),
      completionTokens: stats(withUsage.map((r) => r.usage.completionTokens)),
      answerBytes: stats(bytes),
      keyShare: Object.fromEntries(Object.entries(keys).sort((a, b) => b[1] - a[1]).map(([key, n]) => [key, total === 0 ? 0 : Math.round((1000 * n) / total) / 10])),
    };
  }
  return out;
}

/** `codegraph domain`'s stderr summary, read back: owners per rule, findings per code, the not-lowered reasons; and the text. */
function domainOf(path) {
  const text = readFileSync(path, "utf8");
  const owners = {};
  const ownerLine = /owners: ([^)]*)\)/u.exec(text)?.[1] ?? "";
  for (const [, n, rule] of ownerLine.matchAll(/(\d+) by (rule \d+)/gu)) owners[rule] = Number(n);
  const findings = {};
  const findingLine = /findings written: (.*)\./u.exec(text)?.[1] ?? "";
  if (findingLine !== "none") for (const [, n, code] of findingLine.matchAll(/(\d+) ([\w-]+)/gu)) findings[code] = Number(n);
  const notLowered = {};
  for (const [, reason, n] of text.matchAll(/^not lowered — (.+): (\d+)$/gmu)) notLowered[reason] = Number(n);
  return { owners, findings, notLowered, text: text.trimEnd() };
}

/** `safe` against the writes the model holds — own, or through a corpus call — for the operations a type dossier holds. */
function factsOf(path, records) {
  const facts = JSON.parse(readFileSync(path, "utf8"));
  const opById = new Map();
  for (const type of facts.types) for (const op of type.operations) opById.set(op.id, op);
  const writeMemo = new Map();
  const reachWrite = (id, seen = new Set()) => {
    if (writeMemo.has(id)) return writeMemo.get(id);
    if (seen.has(id)) return false;
    seen.add(id);
    const op = opById.get(id);
    if (op === undefined) return false;
    const found = op.accesses.some((a) => a.isWrite) || op.invocations.some((i) => !i.external && reachWrite(i.to, seen));
    writeMemo.set(id, found);
    return found;
  };
  const leaves = (id, seen = new Set()) => {
    if (seen.has(id)) return false;
    seen.add(id);
    const op = opById.get(id);
    return op !== undefined && op.invocations.some((i) => i.external || leaves(i.to, seen));
  };
  const cells = { "safe & write": 0, "safe & no write": 0, "unsafe & write": 0, "unsafe & no write": 0 };
  let unsafeNoWriteNoExternal = 0;
  let compared = 0;
  for (const r of records) {
    if (!opById.has(r.id)) continue;
    compared += 1;
    const write = reachWrite(r.id);
    const key = `${r.block.safe === true ? "safe" : "unsafe"} & ${write ? "write" : "no write"}`;
    cells[key] += 1;
    if (key === "unsafe & no write" && !leaves(r.id)) unsafeNoWriteNoExternal += 1;
  }
  return { compared, cells, unsafeNoWriteNoExternalCall: unsafeNoWriteNoExternal };
}

function census3(file, options) {
  const byLevel = Object.fromEntries(LEVELS.map((level) => [level, { all: [], llm: [], template: [], before: [] }]));
  for (const record of file.records) {
    const bucket = byLevel[record.level];
    if (bucket === undefined) continue;
    bucket.all.push(record);
    if (record.prompt !== "3") bucket.before.push(record);
    else if (record.origin === "template") bucket.template.push(record);
    else bucket.llm.push(record);
  }
  const failures = {};
  for (const failure of file.failures) inc(failures, failure.level);
  const levels = Object.fromEntries(
    LEVELS.filter((level) => byLevel[level].all.length > 0 || failures[level] !== undefined).map((level) => [
      level,
      { records: byLevel[level].all.length, prompt3: byLevel[level].all.length - byLevel[level].before.length, modelWritten: byLevel[level].llm.length, templated: byLevel[level].template.length, beforePrompt3: byLevel[level].before.length, failures: failures[level] ?? 0 },
    ]),
  );
  const removed = removedOf(LEVELS.flatMap((level) => byLevel[level].llm));
  return {
    kind: "codegraph.explainCensus/3",
    header: { kind: file.header?.kind, promptVersion: file.header?.promptVersion, models: file.header?.models, provider: file.header?.provider },
    levels,
    checks: { dropped: removed.dropped, nulled: removed.nulled, granularity: "the record metadata holds, per top-level field, one total of the items dropped and the values nulled on receipt; a field that lost nothing writes no key" },
    references: referencesOf(byLevel),
    operations: operationsOf(byLevel.operation.llm),
    rules: rulesOf(byLevel.operation.llm),
    types: typesOf(byLevel.type.llm),
    modules: modulesOf(byLevel.module.llm),
    directories: modulesOf(byLevel.directory.llm),
    usage: usageOf(byLevel),
    ...(options.domainSummary === undefined ? {} : { domain: domainOf(options.domainSummary) }),
    ...(options.facts === undefined ? {} : { facts: factsOf(options.facts, byLevel.operation.llm) }),
  };
}

// ---------------------------------------------------------------------------------------------------------- text

const pad = (value, width) => String(value).padStart(width);
const pairs = (map) => (Object.keys(map).length === 0 ? "none" : Object.entries(map).map(([k, v]) => `${k} ${v}`).join(", "));

function print3(c) {
  const lines = [];
  const section = (title) => lines.push("", `== ${title}`);
  lines.push(`explain census, prompt 3 — side-car kind ${c.header.kind}, prompt version ${c.header.promptVersion}${c.header.provider === undefined ? "" : `, provider ${c.header.provider}`}`);
  section("Records per level");
  lines.push(`  ${"level".padEnd(10)}${pad("records", 9)}${pad("prompt 3", 10)}${pad("model", 7)}${pad("template", 10)}${pad("before 3", 10)}${pad("failures", 10)}`);
  for (const [level, l] of Object.entries(c.levels)) lines.push(`  ${level.padEnd(10)}${pad(l.records, 9)}${pad(l.prompt3, 10)}${pad(l.modelWritten, 7)}${pad(l.templated, 10)}${pad(l.beforePrompt3, 10)}${pad(l.failures, 10)}`);
  lines.push("  (every figure below counts the prompt-3 records a model wrote; a record of before and a template are left out)");
  section("References (§31.3): answered, kept (stored non-null), null as stored, removed on receipt");
  lines.push(`  ${"field".padEnd(48)}${pad("answered", 9)}${pad("kept", 7)}${pad("null", 7)}${pad("removed", 15)}`);
  for (const r of c.references) {
    lines.push(`  ${`${r.level} ${r.field}`.padEnd(48)}${pad(r.answered, 9)}${pad(r.kept, 7)}${pad(r.nullAsStored, 7)}${pad(r.removedOnReceipt === null ? `(${r.counted})` : r.removedOnReceipt, 15)}`);
  }
  lines.push(`  checks on receipt, over every level: ${c.checks.dropped} items dropped, ${c.checks.nulled} values nulled`);
  lines.push(`  granularity: ${c.checks.granularity}; "removed" is that total, on the first row of its field`);
  section("Operations");
  const o = c.operations;
  lines.push(`  records: ${o.records}; safe ${o.safe.true}, unsafe ${o.safe.false}; idempotent yes ${o.idempotent.true}, no ${o.idempotent.false}, null ${o.idempotent.null}`);
  lines.push(`  handles: none ${o.handles.none}, with a command id ${o.handles.withCommand}, a name alone ${o.handles.nameAlone}`);
  lines.push(`  names that say nothing (none, null, n/a, unknown, empty): handles.name ${o.nothingNames["handles.name"]}, emits[].name ${o.nothingNames["emits[].name"]}`);
  lines.push(`  emits: ${o.emits.total} (${pairs(o.emits.byKind)}); preconditions ${o.preconditions}; usesSpi ${o.usesSpi}`);
  section("Rules");
  const r = c.rules;
  lines.push(`  operations asked ${r.asked}, not asked ${r.notAsked}; rules ${r.rules} (${pairs(r.byKind)})`);
  lines.push(`  effects: matched ${r.effects.matched}, unmatched ${r.effects.unmatched}, unchecked ${r.effects.unchecked}`);
  lines.push(`  inputs by role: ${pairs(r.inputsByRole)}`);
  section("Types");
  const t = c.types;
  lines.push(`  records: ${t.records}; concepts: ${pairs(t.concepts)}`);
  lines.push(`  answered: ${pairs(t.answered)}`);
  lines.push(`  invariants by enforcement: ${pairs(t.invariantsByEnforcement)}; state machines ${t.stateMachines} (${t.transitions} transitions)`);
  for (const [name, m] of [["Modules", c.modules], ["Directories", c.directories]]) {
    if (m.records === 0) continue;
    section(name);
    lines.push(`  records: ${m.records}; serviceKind: ${pairs(m.serviceKind)}`);
    lines.push(`  boundedContextHint ${m.boundedContextHint} (${m.distinctHintNames.length} distinct names: ${m.distinctHintNames.join(", ")}); sharedKernelHint ${m.sharedKernelHint}`);
  }
  section("Usage per level (per record: a cycle's call shared among its members) and the answer's bytes");
  for (const [level, u] of Object.entries(c.usage)) {
    const s = (x) => `sum ${x.sum}, median ${x.median}, p90 ${x.p90}, max ${x.max}`;
    lines.push(`  ${level}: ${u.records} records, ${u.withUsage} with usage`);
    lines.push(`    prompt tokens      ${s(u.promptTokens)}`);
    lines.push(`    completion tokens  ${s(u.completionTokens)}`);
    lines.push(`    answer bytes       ${s(u.answerBytes)}`);
    lines.push(`    where the bytes go ${Object.entries(u.keyShare).map(([k, v]) => `${k} ${v}%`).join(", ")}`);
  }
  if (c.domain !== undefined) {
    section("codegraph domain (its summary)");
    lines.push(`  owners: ${pairs(c.domain.owners)}`, `  findings: ${pairs(c.domain.findings)}`, `  not lowered: ${pairs(c.domain.notLowered)}`, "  as printed:");
    lines.push(...c.domain.text.split("\n").map((line) => `    ${line}`));
  }
  if (c.facts !== undefined) {
    section("safe against the writes the model holds (own or through a corpus call; operations in a type dossier)");
    lines.push(`  compared ${c.facts.compared}: ${pairs(c.facts.cells)}`);
    lines.push(`  unsafe, no write held, no call leaving the corpus: ${c.facts.unsafeNoWriteNoExternalCall}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------- main

try {
  const args = parseArgs(process.argv.slice(2));
  const file = readSidecar(args.sidecar);
  if (file.records.some((record) => record.prompt === "3")) {
    const census = census3(file, args);
    console.log(args.json ? JSON.stringify(census) : print3(census));
  } else {
    if (args.json || args.domainSummary !== undefined) throw new Error("a side-car of before prompt 3 is read by the census of §31.1, which prints text and reads no domain summary");
    if (args.facts === undefined) throw new Error(`a side-car of before prompt 3 needs the domain facts\n${USAGE}`);
    censusPrompt2(args.sidecar, args.facts);
  }
} catch (error) {
  console.error(`explain-census: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
