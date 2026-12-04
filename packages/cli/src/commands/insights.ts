import {
  EXPLAIN_WALK_NAME,
  InsightsStoreError,
  WORD_CONCERNS,
  answerInsight,
  claimsOf,
  sqliteStoreReader,
  concernsReport,
  polysemyReport,
  effectMark,
  rulesReport,
  typesDisagree,
  walkStorePathFor,
  wordReport,
  wordsAbsence,
  type FailureRecord,
  type GlossaryEntry,
  type InsightRecord,
  type InsightRow,
  type Claim,
  type ClaimSource,
  type ClaimsDocument,
  type InsightStats,
  type InsightsStore,
  type PromptCounts,
  type StoredRule,
  type RuleEffect,
  type RunRow,
  type StoreHeader,
  type WalkRecord,
  type WalkRecordsHeader,
} from "@codegraph/insights";
import type { InsightsOptions } from "../args.js";
import { EXIT, UsageError, type ExitCode } from "../exit.js";
import { errLine, outLine, type IoSink } from "../io.js";
import { loadSqlite } from "@codegraph/analyzer";
import { openStoreReader, storePathForModel, walkStoresBeside } from "../insights-paths.js";

/**
 * `codegraph insights [model.jsonl] [--id ID | --level … --concept … | --failures | --runs] [--json]`
 *
 * THE FIRST READER of the insights store (PLAN.md §17.3, M16c). It answers from
 * `<model>.insights.db` alone: the model is never opened (its path only says
 * which store), no side-car is parsed, no provider is resolved — so a question
 * about a 45 MB corpus of explanations costs an index lookup, not a decode.
 *
 * IT WRITES NOTHING. The store is opened as a reader (SQLite's `query_only`),
 * a missing one is a usage error rather than a file that appears, and one this
 * build must not touch is named and left alone — it holds what was paid for.
 *
 * ONE QUESTION PER INVOCATION, each with its own shape: the summary (no flag),
 * a list of ROWS — envelope and description, never blocks — one explanation
 * whole (`--id`), the words (`--word`, `--glossary`, `--polysemy`,
 * `--concerns`: M19c's readers, `glossary.ts`), the rules the operations hold
 * (`--rules`, PLAN.md §30.5: `rules-report.ts`), what is owed (`--failures`),
 * the ledger (`--runs`). stdout is the answer; `--json` makes it one kind-tagged
 * document.
 *
 * A WALK'S STORE (`--walk N`, PLAN.md §22.5) is read the same way, with no
 * definition: its summary, lists, `--id` (the block by name), `--failures` and
 * `--runs` in the walk's words; what only explain's blocks carry — a concept,
 * words — is answered "none", never an empty table. `--store FILE` alone reads
 * whichever walk's store the file's header names; no flag is explain's store.
 *
 * CLAIMS (`--claims`, PLAN.md §25.4) read every walk's store beside the model at once, each as a reader with the
 * walk its file name says — one that cannot be read refuses the whole answer, named, so a consumer never takes a
 * partial list for the whole — and print each declared field as a claim (`claimsOf`). Explain's store is not read.
 */
export function insightsCommand(options: InsightsOptions, io: IoSink): ExitCode {
  if (options.mode === "claims") return claims(options, io);
  // No --walk: explain's store beside the model, or with --store FILE whichever walk's the file is.
  const walk = options.walk ?? (options.store === undefined ? EXPLAIN_WALK_NAME : undefined);
  const path = options.store ?? (walk === undefined || walk === EXPLAIN_WALK_NAME ? storePathForModel(options.model) : walkStorePathFor(options.model, walk));
  const reading = openStoreReader(path, walk, "--store");
  try {
    return reading.walk === undefined ? explainAnswer(reading.store, path, options, io) : walkAnswer(reading.store, reading.walk, path, options, io);
  } finally {
    reading.store.close();
  }
}

/** Any walk's store, explain's included: what the generic questions read. */
type AnyStore = InsightsStore<WalkRecord, StoreHeader>;

function explainAnswer(store: InsightsStore, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  switch (options.mode) {
    case "summary":
      return summary(store, path, options, io);
    case "list":
      return list(store, options, io);
    case "one":
      return one(store, options.id ?? "", path, options, io);
    case "word":
      return word(store, options.word ?? "", options, io);
    case "glossary":
      return glossary(store, options.glossary ?? "", path, options, io);
    case "polysemy":
      return polysemy(store, options, io);
    case "concerns":
      return concerns(store, options, io);
    case "rules":
      return rules(store, options, io);
    case "failures":
      return failures(store, options, io);
    case "runs":
      return runs(store, options, io);
    case "claims":
      return claims(options, io);
  }
}

function walkAnswer(store: InsightsStore<WalkRecord, WalkRecordsHeader>, walk: string, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  switch (options.mode) {
    case "summary":
      return walkSummary(store, walk, path, options, io);
    case "list":
      return options.concept === undefined ? list(store, options, io) : none(walk, "--concept", options, io);
    case "one":
      return walkOne(store, walk, options.id ?? "", path, options, io);
    case "word":
      return none(walk, "--word", options, io);
    case "glossary":
      return none(walk, "--glossary", options, io);
    case "polysemy":
      return none(walk, "--polysemy", options, io);
    case "concerns":
      return none(walk, "--concerns", options, io);
    case "rules":
      return none(walk, "--rules", options, io);
    case "failures":
      return failures(store, options, io);
    case "runs":
      return runs(store, options, io, "answered");
    case "claims":
      return claims(options, io);
  }
}

const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;
const usd = (cost: number | undefined): string => (cost === undefined ? "" : `, $${cost.toFixed(4)}`);

function summary(store: InsightsStore, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  const stats = store.stats();
  const header = store.header();
  const ledger = store.runs();
  const held = rulesReport(store);
  const prompts = store.promptCounts();
  if (options.json) {
    const ruled = { rules: held.counts.rules, operations: held.holding, asked: held.asked, withoutRules: held.withoutRules };
    outLine(io, JSON.stringify({ kind: "codegraph.insightsSummary/1", store: path, header: header ?? null, stats, rules: ruled, prompts, runs: ledger }));
    return EXIT.OK;
  }
  const lines = [`insights: ${path}`];
  const { byLevel, byOrigin } = stats;
  lines.push(
    `  ${plural(stats.records, "record")}: ${levelCounts(byLevel)} ` +
      `(${byOrigin.llm} explained, ${byOrigin.template} templated)`,
  );
  if (header !== undefined) lines.push(modelsLine(header));
  lines.push(...entriesLines(header));
  const concepts = Object.entries(stats.byConcept);
  if (concepts.length > 0) lines.push(`  concepts: ${concepts.map(([name, count]) => `${name} ${count}`).join(", ")}`);
  lines.push(stats.failures === 0 ? NOTHING_OWED : `  ${plural(stats.failures, "failure")} owed — 'codegraph insights --failures' lists them, 'codegraph explain --retry-failed' redoes them`);
  lines.push(costLine(stats), `  ledger: ${ledgerTotal(ledger)}`);
  if (stats.withoutWords > 0) {
    lines.push(`  ${stats.withoutWords} explained under prompt 1, before words were asked: the next 'codegraph explain' re-explains them`);
  }
  // Rules (PLAN.md §30.5): a line only where there is something to say, so a store that was never asked keeps its summary.
  if (held.asked > 0) lines.push(`  rules: ${held.counts.rules} held by ${held.holding} of the ${plural(held.asked, "operation")} asked`);
  lines.push(...promptLines(prompts));
  if (held.withoutRules > 0) lines.push(`  ${withoutRulesPhrase(held.withoutRules, "explained")}, --no-rules keeps ${held.withoutRules === 1 ? "it" : "them"}`);
  lines.push(...openLines(ledger));
  outLine(io, lines.join("\n"));
  return EXIT.OK;
}

/**
 * The records per prompt (PLAN.md §31.4): a record of before prompt 3 is replaced by the next explain run. The reader
 * cannot plan (it reads no model), so it says what the store holds and no more. Nothing on an empty store.
 */
function promptLines(prompts: PromptCounts): string[] {
  const p3 = prompts["3"];
  const { before } = prompts;
  if (p3 + before === 0) return [];
  if (before === 0) return [`  prompts: all ${plural(p3, "record")} of prompt 3`];
  const replaced = `'codegraph explain' replaces ${before === 1 ? "it" : `those ${before}`}`;
  return [p3 === 0 ? `  prompts: ${plural(before, "record")} from before prompt 3 — ${replaced}` : `  prompts: ${plural(p3, "record")} of prompt 3, ${before} from before it — ${replaced}`];
}

/** The records per level; directories only for a store that holds one (M27d), so every other summary keeps its bytes. */
function levelCounts(byLevel: InsightStats["byLevel"]): string {
  const counts = `${plural(byLevel.operation, "operation")}, ${plural(byLevel.type, "type")}, ${plural(byLevel.module, "module")}`;
  return byLevel.directory === undefined ? counts : `${counts}, ${plural(byLevel.directory, "directory", "directories")}`;
}

const NOTHING_OWED = "  nothing owed: every unit asked for has a record";

function modelsLine(header: StoreHeader): string {
  return `  models: ${header.models.leaf} (operations), ${header.models.rollup} (types, modules); depth ${header.depth}${header.provider === undefined ? "" : `; provider ${header.provider}`}`;
}

/** The entries the last run that wrote stood alone (PLAN.md §31.6): a line only on a store that names some, so every other summary keeps its bytes. */
function entriesLines(header: StoreHeader | undefined): string[] {
  const entries = header?.entries;
  if (entries === undefined) return [];
  const one = entries.count === 1;
  return [
    `  entries: ${entries.count} standing alone as ${one ? "an operation unit" : "operation units"}, from a boundaries file (set ${entries.digest.slice(0, 12)}): ` +
      `run with that file, or --no-boundaries to fold ${one ? "it" : "them"} back`,
  ];
}

function costLine(stats: InsightStats): string {
  return `  these records cost ${stats.usage.promptTokens} prompt + ${stats.usage.completionTokens} completion tokens${usd(stats.usage.cost)} (their own usage; failed and replaced calls are in the ledger only)`;
}

function openLines(ledger: readonly RunRow[]): string[] {
  const open = ledger.filter((run) => run.finishedAt === undefined);
  return open.length === 0 ? [] : [`  ${plural(open.length, "run")} never finished (still going, or killed): its records are kept`];
}

/** A walk's summary: whose store, under which definition, how many answers — and nothing of concepts or words. */
function walkSummary(store: InsightsStore<WalkRecord, WalkRecordsHeader>, walk: string, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  const stats = store.stats();
  const header = store.header();
  const ledger = store.runs();
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsSummary/1", walk, store: path, header: header ?? null, stats, runs: ledger }));
    return EXIT.OK;
  }
  const { byLevel, byOrigin } = stats;
  const lines = [
    `insights: ${path}`,
    header === undefined ? `  walk: ${walk}` : `  walk: ${walk}, version ${header.walk.version} (definition ${header.walk.digest.slice(0, 12)})`,
    `  ${plural(stats.records, "record")}: ${levelCounts(byLevel)} ` +
      `(${byOrigin.llm} answered${byOrigin.template === 0 ? "" : `, ${byOrigin.template} templated`})`,
  ];
  if (header !== undefined) lines.push(modelsLine(header));
  lines.push(...entriesLines(header));
  lines.push(
    stats.failures === 0
      ? NOTHING_OWED
      : `  ${plural(stats.failures, "failure")} owed — 'codegraph insights --walk ${walk} --failures' lists them, 'codegraph walk … --retry-failed' under the same definition redoes them`,
  );
  lines.push(costLine(stats), `  ledger: ${ledgerTotal(ledger)}`, ...openLines(ledger));
  outLine(io, lines.join("\n"));
  return EXIT.OK;
}

/** What the side-car's one trailer could never say: every run's spend, added up. */
function ledgerTotal(ledger: readonly RunRow[]): string {
  if (ledger.length === 0) return "no run recorded (the store was imported from a side-car)";
  let calls = 0;
  let prompt = 0;
  let completion = 0;
  let cost: number | undefined;
  for (const run of ledger) {
    calls += run.counts?.calls ?? 0;
    prompt += run.usage?.promptTokens ?? 0;
    completion += run.usage?.completionTokens ?? 0;
    if (run.usage?.cost !== undefined) cost = (cost ?? 0) + run.usage.cost;
  }
  return `${plural(ledger.length, "run")}, ${plural(calls, "call")}, ${prompt} prompt + ${completion} completion tokens${usd(cost)}`;
}

function list(store: AnyStore, options: InsightsOptions, io: IoSink): ExitCode {
  const rows = store.query({
    ...(options.level === undefined ? {} : { level: options.level }),
    ...(options.concept === undefined ? {} : { concept: options.concept }),
    ...(options.minConfidence === undefined ? {} : { minConfidence: options.minConfidence }),
    ...(options.maxConfidence === undefined ? {} : { maxConfidence: options.maxConfidence }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsList/1", rows }));
    return EXIT.OK;
  }
  if (rows.length === 0) {
    errLine(io, "no record matches.");
    return EXIT.OK;
  }
  outLine(io, rows.map(rowLine).join("\n"));
  return EXIT.OK;
}

/** Tab-separated, one record a line: what `cut`, `sort` and a spreadsheet all read. */
function rowLine(row: InsightRow): string {
  const firstLine = row.description.split("\n", 1)[0] ?? "";
  return [row.id, row.concept ?? row.level, row.confidence.toFixed(2), firstLine].join("\t");
}

function one(store: InsightsStore, id: string, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  // The same three answers the page's route gives (`answerInsight`): one rule, whoever asks.
  const answer = answerInsight(store, id);
  switch (answer.status) {
    case "explained":
      outLine(io, options.json ? JSON.stringify(answer.record) : recordText(answer.record));
      return EXIT.OK;
    case "failed":
      // Asked for and left without a record is an answer too — and a finding, not a typo.
      errLine(io, `${id} is not explained: ${failureReason(answer.failure)} (${plural(answer.failure.attempts, "attempt")}, model ${answer.failure.model}).`);
      errLine(io, "Once the cause is dealt with: codegraph explain … --retry-failed");
      return EXIT.FINDINGS;
    case "unknown":
      throw new UsageError(`no explanation for '${id}' in ${path}`, "Ids are the model's rendered entity ids. 'codegraph insights --level type' lists what the store holds.");
  }
}

const ABSENT_WORDS = {
  "prompt-1": "  words: not defined — explained under prompt 1, before words were asked; the next 'codegraph explain' re-explains it",
  templated: "  words: none — templated, no model judged it",
} as const;

/** An operation a model explained with no `rules` key: not asked, which is not "none found". */
const RULES_NOT_ASKED = "  rules: not asked — explained before rules were asked, or with --no-rules; 'codegraph explain' asks it again";
const rulesNotAsked = (record: InsightRecord): boolean => record.level === "operation" && record.origin === "llm" && record.block.rules === undefined;

/**
 * The envelope — its prompt said (PLAN.md §31.4) — what the checks removed on receipt, the description, then the
 * block: a prompt-3 record by its fields, references printed as ids (the join key a reader pastes back into `--id`;
 * the reader opens no model to name them); a record of before as it always printed, its block as JSON.
 */
function recordText(record: InsightRecord): string {
  const { description, confidence, ...rest } = record.block;
  const concept = typeConcept(record);
  const usage = record.usage === undefined ? undefined : `${record.usage.promptTokens} + ${record.usage.completionTokens} tokens${usd(record.usage.cost)}`;
  const absence = wordsAbsence(record);
  return [
    record.id,
    `  ${[`${record.level} (${record.kind})`, concept, `confidence ${confidence.toFixed(2)}`, `prompt ${promptOf(record)}`].filter((part) => part !== undefined).join(" · ")}`,
    `  ${[record.file, record.origin, record.model, usage].filter((part) => part !== undefined).join(" · ")}`,
    ...(absence === undefined ? [] : [ABSENT_WORDS[absence]]),
    ...(rulesNotAsked(record) ? [RULES_NOT_ASKED] : []),
    checksLine(record),
    "",
    description,
    "",
    ...(record.prompt === "3" ? prompt3Lines(record) : [JSON.stringify(rest, null, 2)]),
  ].join("\n");
}

/** A record's prompt: 3 by its key; before it, 1 when a model wrote it with no words (prompt 2 asked them), else 2. */
const promptOf = (record: InsightRecord): string => (record.prompt ?? (wordsAbsence(record) === "prompt-1" ? "1" : "2"));

/**
 * What the checks removed on receipt (PLAN.md §31.5, §30.3), in words, from the record's metadata: the fields that
 * lost something, each with the kinds checked in it. A prompt-3 record with no such key lost nothing; a template was
 * not answered; a record of before had its references never checked (its rules, if any, were).
 */
function checksLine(record: InsightRecord): string {
  if (record.origin === "template") return "  checks: none — templated, no model answered";
  const metadata = record.metadata ?? {};
  const lost = Object.entries(metadata).flatMap(([key, value]) => {
    const field = /^checks\.field\.(.+)\.lost$/u.exec(key)?.[1];
    const count = Number(value);
    return field === undefined || !(count > 0) ? [] : [{ field, count, kinds: (metadata[`checks.field.${field}`] ?? "").split(",").filter((kind) => kind !== "").join(", ") }];
  });
  const total = lost.reduce((sum, entry) => sum + entry.count, 0);
  const removed = lost.length === 0 ? undefined : `${total} removed on receipt: ${lost.map((entry) => `${entry.field} ${entry.count}${entry.kinds === "" ? "" : ` (${entry.kinds})`}`).join(", ")}`;
  if (record.prompt === "3") return `  checks: ${removed ?? "nothing removed on receipt"}`;
  const before = `explained under prompt ${promptOf(record)}, before references were checked; 'codegraph explain' replaces it`;
  return removed === undefined ? `  checks: none — ${before}` : `  checks: ${removed}; ${before}`;
}

const noneIfEmpty = (items: readonly string[]): string => (items.length === 0 ? "none" : items.join(", "));
const yesNo = (value: unknown): string => (value === true ? "yes" : value === false ? "no" : "unknown");
const asList = (value: unknown): readonly Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObject) : []);
const asText = (value: unknown, otherwise: string): string => (typeof value === "string" && value !== "" ? value : otherwise);
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
/** `name:` then its items, or `name: none`. */
const listed = (name: string, items: readonly string[]): string[] => (items.length === 0 ? [`${name}: none`] : [`${name}:`, ...items.map((item) => `  - ${item}`)]);

/** A prompt-3 block by its fields, in the block's order, each in words; ids as ids. */
function prompt3Lines(record: InsightRecord): string[] {
  const block = record.block as Readonly<Record<string, unknown>>;
  const lines = [`name: ${asText(block["name"], "—")}`];
  switch (record.level) {
    case "operation": {
      lines.push(`safe: ${yesNo(block["safe"])} · idempotent: ${yesNo(block["idempotent"])}`);
      const handles = block["handles"];
      lines.push(
        `handles: ${isObject(handles) ? `${asText(handles["name"], "—")} (${typeof handles["command"] === "string" ? `command ${handles["command"]}` : "no type shown"})` : "none"}`,
      );
      const line = (at: unknown): string => (typeof at === "number" ? `line ${at}` : "no line");
      lines.push(...listed("emits", asList(block["emits"]).map((e) => `${asText(e["name"], "—")} · ${asText(e["kind"], "—")} · ${asText(e["event"], "no type shown")} · ${line(e["at"])}`)));
      lines.push(
        ...listed(
          "preconditions",
          asList(block["preconditions"]).map((p) => `${asText(p["name"], "—")}: ${asText(p["predicate"], "—")} · refused: ${asText(p["violationReason"], "—")} · ${line(p["at"])}`),
        ),
      );
      lines.push(...listed("uses SPI", asList(block["usesSpi"]).map((s) => `${asText(s["name"], "—")} (${asText(s["capability"], "—")}) · ${typeof s["port"] === "string" ? `port ${s["port"]}` : "no port shown"}`)));
      if (Array.isArray(block["rules"])) lines.push(...rulesLines(block["rules"] as readonly StoredRule[]));
      break;
    }
    case "type": {
      for (const [key, label] of [["eventKind", "event kind"], ["interfaceRole", "interface role"]] as const) {
        if (typeof block[key] === "string") lines.push(`${label}: ${block[key]}`);
      }
      if (typeof block["sourcedFrom"] === "string" || typeof block["syncPattern"] === "string") {
        lines.push(`sourced from: ${asText(block["sourcedFrom"], "not said")}${typeof block["syncPattern"] === "string" ? ` (${block["syncPattern"]})` : ""}`);
      }
      lines.push(`identity: ${asText(block["identity"], "none")}`, `contains: ${noneIfEmpty(asStrings(block["contains"]))}`);
      lines.push(`repository for: ${asText(block["repositoryFor"], "none")}`, `about: ${asText(block["about"], "none")}`);
      lines.push(
        ...listed(
          "invariants",
          asList(block["invariants"]).map(
            (i) => `${asText(i["name"], "—")} (${asText(i["enforcement"], "—")}): ${asText(i["predicate"], "—")} · over ${noneIfEmpty(asStrings(i["over"]))} · enforced by ${noneIfEmpty(asStrings(i["enforcedBy"]))}`,
          ),
        ),
      );
      const machine = block["stateMachine"];
      if (!isObject(machine)) lines.push("state machine: none");
      else {
        lines.push(`state machine: on ${asText(machine["field"], "—")}: ${noneIfEmpty(asStrings(machine["states"]))}`);
        lines.push(...asList(machine["transitions"]).map((t) => `  - ${asText(t["from"], "—")} → ${asText(t["to"], "—")} by ${asText(t["operation"], "—")}`));
      }
      break;
    }
    case "module":
    case "directory": {
      lines.push(`service kind: ${asText(block["serviceKind"], "none")}`);
      const hint = block["boundedContextHint"];
      lines.push(`bounded context: ${isObject(hint) ? `${asText(hint["name"], "—")} — ${asText(hint["rationale"], "—")}` : "none"}`);
      if (typeof block["sharedKernelHint"] === "string") lines.push(`shared kernel: ${block["sharedKernelHint"]}`);
      lines.push(...listed("ubiquitous language", asList(block["ubiquitousLanguage"]).map((u) => `${asText(u["term"], "—")}: ${asText(u["definition"], "—")}`)));
      break;
    }
  }
  if (Array.isArray(block["words"])) lines.push(...listed("words", asList(block["words"]).map((w) => `${asText(w["word"], "—")} (${asText(w["concern"], "—")}, ${typeof w["confidence"] === "number" ? w["confidence"].toFixed(2) : "—"}): ${asText(w["sense"], "—")} — ${asText(w["meaning"], "—")}`)));
  if (Array.isArray(block["glossary"])) lines.push(...listed("glossary", asList(block["glossary"]).map((g) => `${asText(g["word"], "—")} (${asText(g["concern"], "—")}): ${asText(g["sense"], "—")} — ${asText(g["meaning"], "—")}${g["polysemous"] === true ? " (polysemous)" : ""}`)));
  return lines;
}

/** An operation's rules: kind, name and line; the predicate and the names it reads with their role; the effects of both arms. */
function rulesLines(rules: readonly StoredRule[]): string[] {
  if (rules.length === 0) return ["rules: none found"];
  return [
    "rules:",
    ...rules.flatMap((rule) => [
      `  - ${rule.kind}: ${rule.name} · ${rule.at.file}:${rule.at.line}`,
      `    when ${rule.when}${rule.inputs.length === 0 ? "" : `; reads ${rule.inputs.map((input) => `${input.name} (${input.role})`).join(", ")}`}`,
      `    then ${rule.effects.length === 0 ? "nothing" : rule.effects.map(effectText).join("; ")}${rule.otherwise.length === 0 ? "" : `; else ${rule.otherwise.map(effectText).join("; ")}`}`,
    ]),
  ];
}

/** The record's own word for what it is; the prompt-facing label ("owned by …") is for prompts. */
function typeConcept(record: InsightRecord): string | undefined {
  return record.level === "type" ? record.block.concept : undefined;
}

function failureReason(failure: FailureRecord): string {
  return `${failure.reason.kind}${failure.reason.status === undefined ? "" : ` ${failure.reason.status}`}: ${failure.reason.message}`;
}

function walkOne(store: InsightsStore<WalkRecord, WalkRecordsHeader>, walk: string, id: string, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  // The page's answer too (`answerInsight`), naming the walk.
  const answer = answerInsight(store, id, walk);
  switch (answer.status) {
    case "explained":
      outLine(io, options.json ? JSON.stringify(answer.record) : walkRecordText(answer.record, walk));
      return EXIT.OK;
    case "failed":
      errLine(io, `${id} is not answered by the walk "${walk}": ${failureReason(answer.failure)} (${plural(answer.failure.attempts, "attempt")}, model ${answer.failure.model}).`);
      errLine(io, "Once the cause is dealt with: codegraph walk … --retry-failed, under the same definition");
      return EXIT.FINDINGS;
    case "unknown":
      throw new UsageError(
        `no record of the walk "${walk}" for '${id}' in ${path}`,
        `Ids are the model's rendered entity ids. 'codegraph insights --walk ${walk} --level type' lists what the store holds.`,
      );
  }
}

/** The envelope, then the block BY NAME in its order — the answer, the declared fields, the description — read as stored. */
function walkRecordText(record: WalkRecord, walk: string): string {
  const confidence = record.block["confidence"];
  const usage = record.usage === undefined ? undefined : `${record.usage.promptTokens} + ${record.usage.completionTokens} tokens${usd(record.usage.cost)}`;
  return [
    record.id,
    `  ${[`${record.level} (${record.kind})`, `walk ${walk}`, typeof confidence === "number" ? `confidence ${confidence.toFixed(2)}` : undefined].filter((part) => part !== undefined).join(" · ")}`,
    `  ${[record.file, record.origin, record.model, usage].filter((part) => part !== undefined).join(" · ")}`,
    "",
    ...Object.entries(record.block).flatMap(([name, value]) => (name === "confidence" ? [] : valueLines(name, value, ""))),
  ].join("\n");
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A value says nothing — null, empty — as a dash; a string keeps its lines, the next ones indented under it. */
function scalarLines(value: unknown): string[] {
  if (value === null || value === undefined || value === "") return ["—"];
  return (typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value)).split("\n");
}

/** `name: value`; a list one `- item` a line, an object its fields one level in. */
function valueLines(name: string, value: unknown, indent: string): string[] {
  if (Array.isArray(value) || isObject(value)) {
    const inner = Array.isArray(value) ? value.flatMap((item) => itemLines(item, `${indent}  `)) : Object.entries(value).flatMap(([key, part]) => valueLines(key, part, `${indent}  `));
    return inner.length === 0 ? [`${indent}${name}: —`] : [`${indent}${name}:`, ...inner];
  }
  const [first = "", ...rest] = scalarLines(value);
  return [`${indent}${name}: ${first}`, ...rest.map((line) => `${indent}  ${line}`)];
}

/** `- item`; an object item's first field on the dash's line, the others aligned under it. */
function itemLines(item: unknown, indent: string): string[] {
  const inner = isObject(item)
    ? Object.entries(item).flatMap(([key, part]) => valueLines(key, part, `${indent}  `))
    : Array.isArray(item)
      ? item.flatMap((part) => itemLines(part, `${indent}  `))
      : scalarLines(item).map((line) => `${indent}  ${line}`);
  const [first, ...rest] = inner;
  return first === undefined ? [`${indent}- —`] : [`${indent}- ${first.slice(indent.length + 2)}`, ...rest];
}

/** What only explain's blocks carry, asked of a walk's store: the question has no answer there, and says so. */
const NONE = {
  "--concept": ["concept", "concepts"],
  "--word": ["words", "words"],
  "--glossary": ["words", "glossaries"],
  "--polysemy": ["words", "words"],
  "--concerns": ["words", "words"],
  // A walk may declare a field it names `rules`: those are its own, read with --id and --claims.
  "--rules": ["rules of explain's", "rules"],
} as const;

function none(walk: string, asked: keyof typeof NONE, options: InsightsOptions, io: IoSink): ExitCode {
  const [what, explains] = NONE[asked];
  if (options.json) outLine(io, JSON.stringify({ kind: "codegraph.insightsNone/1", walk, asked, none: `a walk's blocks carry no ${what}` }));
  else errLine(io, `none: a walk's blocks carry no ${what} — the walk "${walk}" answers its own fields; explain's ${explains} are read by 'codegraph insights ${asked} …' without --walk.`);
  return EXIT.OK;
}

const withoutRulesPhrase = (count: number, verb: string): string =>
  `${plural(count, "operation")} ${verb} without ${count === 1 ? "its" : "their"} rules (before rules were asked, or with --no-rules): 'codegraph explain' asks ${count === 1 ? "it" : "them"} again`;

/** `write total = total * 0.9`, `raise EmptyOrder "empty"`, `return sum`, `call ledger.post` — then what the facts said of it. */
function effectText(effect: RuleEffect): string {
  const said =
    effect.kind === "write"
      ? `${effect.target}${effect.value === null ? "" : ` = ${effect.value}`}`
      : effect.kind === "return" && effect.target === "result" && effect.value !== null
        ? effect.value
        : `${effect.target}${effect.value === null ? "" : ` ${effect.value}`}`;
  return `${effect.kind} ${said} [${effectMark(effect)}]`;
}

/** A cell is one line: an answer's tab or newline would break the row a pipe reads. */
const cell = (text: string): string => text.replace(/\s+/gu, " ");

/** Tab-separated: operation, file:line, kind, name, predicate, effects, the else arm (empty without one). */
function ruleLine(id: string, rule: StoredRule): string {
  const arm = (effects: readonly RuleEffect[]): string => effects.map(effectText).join("; ");
  return [id, `${rule.at.file}:${rule.at.line}`, rule.kind, rule.name, rule.when, arm(rule.effects), rule.otherwise.length === 0 ? "" : `else: ${arm(rule.otherwise)}`].map(cell).join("\t");
}

/** The legend, once, on stderr: `unmatched` is a reason to read the source, not a verdict. */
const MARKS = [
  "  [matched]: the operation's facts hold that write, raise or call",
  "  [unmatched]: they could have and do not — an extractor may have missed the site, the rule is not thereby wrong",
  "  [unchecked]: no fact could say (a return, an emit, a language whose extractor writes no such edge, a call into unresolved code)",
];

function rules(store: InsightsStore, options: InsightsOptions, io: IoSink): ExitCode {
  const report = rulesReport(store, { ...(options.ruleKind === undefined ? {} : { kind: options.ruleKind }), ...(options.unmatched ? { unmatched: true } : {}) });
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsRules/1", ...report }));
    return EXIT.OK;
  }
  const { counts } = report;
  if (counts.rules === 0) errLine(io, report.asked === 0 ? "no rule: no operation of this store was asked its rules." : "no rule matches.");
  else {
    outLine(io, report.operations.flatMap((operation) => operation.rules.map((rule) => ruleLine(operation.id, rule))).join("\n"));
    const kinds = Object.entries(counts.byKind).filter(([, count]) => count > 0).map(([kind, count]) => `${count} ${kind}`).join(", ");
    const none = report.asked - report.holding;
    errLine(io, `${plural(counts.rules, "rule")} in ${plural(counts.operations, "operation")} (${kinds}); ${plural(report.asked, "operation")} ${report.asked === 1 ? "was" : "were"} asked, ${none} hold${none === 1 ? "s" : ""} none.`);
    errLine(io, MARKS.join("\n"));
  }
  if (report.withoutRules > 0) errLine(io, `note: ${withoutRulesPhrase(report.withoutRules, report.withoutRules === 1 ? "was explained" : "were explained")}.`);
  return EXIT.OK;
}

/** What every word answer is blind to, on stderr, where a pipe does not read it. */
export function noteWithoutWords(count: number, io: IoSink): void {
  if (count === 0) return;
  errLine(io, `note: ${plural(count, "record")} a model wrote under prompt 1 define${count === 1 ? "s" : ""} no words; the next 'codegraph explain' re-explains ${count === 1 ? "it" : "them"}.`);
}

/** A cell for a placed-nowhere module: a record without a natural key. */
const moduleCell = (module: string | undefined): string => module ?? "-";

/** The types' senses of a word their module flagged, when two differ (`typesDisagree`); an empty cell when they agree. */
function polysemyCell(entry: GlossaryEntry): string {
  return typesDisagree(entry) ? `polysemous: ${entry.senses.map((s) => `${s.in} "${s.sense}"`).join(" · ")}` : "";
}

/** One tab-separated line per entry, the module first so the grouping survives `sort`: module, what, id, concern, confidence, sense, and the identifiers (or the flag). */
function word(store: InsightsStore, asked: string, options: InsightsOptions, io: IoSink): ExitCode {
  const report = wordReport(store, asked);
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsWord/1", ...report }));
    return EXIT.OK;
  }
  const lines = report.modules.flatMap((group) => [
    ...group.glossary.map((g) => [moduleCell(group.module), "glossary", g.id, g.entry.concern, "", g.entry.sense, polysemyCell(g.entry)].join("\t")),
    ...group.entries.map((e) => [moduleCell(group.module), e.level, e.id, e.entry.concern, e.entry.confidence.toFixed(2), e.entry.sense, e.entry.in.join(", ")].join("\t")),
  ]);
  if (lines.length === 0) errLine(io, `no explained entity defines '${report.word}'.`);
  else outLine(io, lines.join("\n"));
  noteWithoutWords(report.withoutWords, io);
  return EXIT.OK;
}

function glossary(store: InsightsStore, id: string, path: string, options: InsightsOptions, io: IoSink): ExitCode {
  const answer = answerInsight(store, id);
  if (answer.status !== "explained") return one(store, id, path, options, io);
  const record = answer.record;
  if (record.level !== "module") {
    throw new UsageError(`${id} is a ${record.level}: a glossary is a module's`, `'codegraph insights --id ${id}' shows the words its names spell.`);
  }
  const entries = record.block.glossary;
  if (entries === undefined) {
    // A module is never templated; one without a glossary was explained before glossaries were asked.
    const absence = wordsAbsence(record) ?? "prompt-1";
    if (options.json) outLine(io, JSON.stringify({ kind: "codegraph.insightsGlossary/1", id, glossary: null, absence }));
    else errLine(io, `${id} was explained under prompt 1, which asked for no glossary: the next 'codegraph explain' re-explains it.`);
    return EXIT.OK;
  }
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsGlossary/1", id, name: record.name, model: record.model, glossary: entries }));
    return EXIT.OK;
  }
  if (entries.length === 0) errLine(io, `${id}'s glossary is empty: its types spell no word to reconcile.`);
  else outLine(io, entries.map((e) => [e.word, e.concern, e.sense, e.meaning, polysemyCell(e)].join("\t")).join("\n"));
  return EXIT.OK;
}

/** One line per module's entry, grouped by word: word, module, concern, sense, the flag. */
function polysemy(store: InsightsStore, options: InsightsOptions, io: IoSink): ExitCode {
  const report = polysemyReport(store);
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsPolysemy/1", ...report }));
    return EXIT.OK;
  }
  if (report.words.length === 0) errLine(io, "no word has two senses: no module's types give one two, and no two modules' glossaries define one differently.");
  else outLine(io, report.words.flatMap((w) => w.entries.map((g) => [w.word, g.id, g.entry.concern, g.entry.sense, polysemyCell(g.entry)].join("\t"))).join("\n"));
  noteWithoutWords(report.withoutWords, io);
  return EXIT.OK;
}

function concerns(store: InsightsStore, options: InsightsOptions, io: IoSink): ExitCode {
  const report = concernsReport(store);
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsConcerns/1", ...report }));
    return EXIT.OK;
  }
  if (report.modules.length === 0) errLine(io, "no explained entity defines a word.");
  else outLine(io, report.modules.map((m) => [moduleCell(m.module), plural(m.words, "word"), ...WORD_CONCERNS.map((c) => `${m.concerns[c]} ${c}`)].join("\t")).join("\n"));
  noteWithoutWords(report.withoutWords, io);
  return EXIT.OK;
}

function failures(store: AnyStore, options: InsightsOptions, io: IoSink): ExitCode {
  const owed = store.failures();
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsFailures/1", failures: owed }));
    return EXIT.OK;
  }
  if (owed.length === 0) {
    errLine(io, "nothing owed: every unit asked for has a record.");
    return EXIT.OK;
  }
  outLine(
    io,
    owed
      .map((f) => [f.id, f.level, `${f.reason.kind}${f.reason.status === undefined ? "" : ` ${f.reason.status}`}`, plural(f.attempts, "attempt"), f.reason.message.split("\n", 1)[0] ?? ""].join("\t"))
      .join("\n"),
  );
  return EXIT.OK;
}

function runs(store: AnyStore, options: InsightsOptions, io: IoSink, did = "explained"): ExitCode {
  const ledger = store.runs();
  if (options.json) {
    outLine(io, JSON.stringify({ kind: "codegraph.insightsRuns/1", runs: ledger }));
    return EXIT.OK;
  }
  if (ledger.length === 0) {
    errLine(io, "no run recorded (the store was imported from a side-car).");
    return EXIT.OK;
  }
  outLine(io, ledger.map((run) => runLine(run, did)).join("\n"));
  return EXIT.OK;
}

/** `did`: what a model call made — explain's "explained", a walk's "answered". */
function runLine(run: RunRow, verb: string): string {
  const models = run.models.leaf === run.models.rollup ? run.models.leaf : `${run.models.leaf}, ${run.models.rollup}`;
  const did = run.counts === undefined ? "never finished" : `${run.counts.llm} ${verb}, ${run.counts.template} templated, ${run.counts.reused} reused, ${run.counts.failed} failed`;
  const spent = run.usage === undefined ? "" : `${plural(run.counts?.calls ?? 0, "call")}, ${run.usage.promptTokens} + ${run.usage.completionTokens} tokens${usd(run.usage.cost)}`;
  return [`#${run.id}`, `${run.startedAt} → ${run.finishedAt ?? "…"}`, models, `${did}${run.aborted === undefined ? "" : ` (${run.aborted})`}`, spent].join("\t");
}

/** Every walk's store beside the model, read and closed; a store that is not its file name's walk's, or not readable, refuses the answer. */
function readClaimSources(model: string): ClaimSource[] {
  const sources: ClaimSource[] = [];
  for (const { walk, path } of walkStoresBeside(model)) {
    const db = loadSqlite().open(path);
    let reading;
    try {
      reading = sqliteStoreReader(db, walk);
    } catch (error) {
      db.close();
      if (!(error instanceof InsightsStoreError)) throw error;
      throw new UsageError(
        `${path}: ${error.message}`,
        `--claims reads every <model>.N.walk.db beside the model, each as the walk N's, and answers for none when one cannot be read. Move it aside, or read the others with --walk N.`,
        { cause: error },
      );
    }
    try {
      // A walk's store, by the name it was opened with: `walk` is never explain's here.
      const store = reading.store as InsightsStore<WalkRecord, WalkRecordsHeader>;
      sources.push({ store: path, walk, header: store.header(), records: store.records() });
    } finally {
      reading.store.close();
    }
  }
  return sources;
}

function claims(options: InsightsOptions, io: IoSink): ExitCode {
  const doc = claimsOf(readClaimSources(options.model), options.model, options.id);
  if (options.json) {
    outLine(io, JSON.stringify(doc));
    return EXIT.OK;
  }
  if (doc.walks.length === 0) {
    errLine(io, `no claim: no walk's store beside ${options.model} (a walk N writes <model>.N.walk.db; explain's store holds no claims).`);
    return EXIT.OK;
  }
  if (doc.claims.length === 0) {
    errLine(io, options.id === undefined ? `no claim: the walks beside ${options.model} hold no declared field.` : `no claim for '${options.id}' in ${plural(doc.walks.length, "walk")}.`);
    return EXIT.OK;
  }
  outLine(io, claimsText(doc));
  return EXIT.OK;
}

const walkLabel = (name: string, version: string | null): string => (version === null ? name : `${name} v${version}`);

/** Per entity, per walk record: who said it, then each field. A claim reads as a claim: the first line says so. */
function claimsText(doc: ClaimsDocument): string {
  const lines = [
    `claims: ${plural(doc.claims.length, "claim")} from ${plural(doc.walks.length, "walk")} beside ${doc.model} (${doc.walks
      .map((w) => `${walkLabel(w.name, w.version)}${w.digest === null ? "" : `, definition ${w.digest.slice(0, 12)}`}`)
      .join("; ")}) — what a model answered, never a fact`,
  ];
  let entity: string | undefined;
  let said: string | undefined;
  for (const claim of doc.claims) {
    if (claim.entity !== entity) {
      entity = claim.entity;
      said = undefined;
      lines.push(`${claim.entity} (${claim.level} ${claim.kind})`);
    }
    const by = `${claim.walk}\u0000${claim.model ?? ""}\u0000${claim.confidence ?? ""}`;
    if (by !== said) {
      said = by;
      lines.push(`  ${[walkLabel(claim.walk, claim.version), claim.model ?? "no model", claim.confidence === null ? undefined : `confidence ${claim.confidence.toFixed(2)}`].filter((part) => part !== undefined).join(" · ")}`);
    }
    lines.push(`    ${claim.field}: ${claimValue(claim)}${checkedNote(claim)}`);
  }
  return lines.join("\n");
}

function claimValue(claim: Claim): string {
  if (claim.value === null || claim.value === "") return "—";
  return typeof claim.value === "string" ? claim.value.replace(/\s+/gu, " ").trim() : JSON.stringify(claim.value);
}

function checkedNote(claim: Claim): string {
  if (claim.checked === null) return "";
  const { kinds, lost } = claim.checked;
  const what = lost === 0 ? "" : Array.isArray(claim.value) ? `; ${lost} dropped` : "; nulled";
  return `  [checked: ${kinds.join(", ")}${what}]`;
}
