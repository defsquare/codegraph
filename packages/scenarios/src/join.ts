import type { BehaviourDocument, BehaviourEntry } from "@codegraph/behaviour";
import type { CommandRefusals, JoinCommand, JoinFinding, JoinInput, JoinedRefusal, ModelRefusal, RuleRef, ScenariosDocument, Selection, Target, TargetsResult } from "./model.js";
import { targetsOf } from "./targets.js";

/**
 * THE JOIN (M32b, PLAN.md §32.4): for one entry and its targets, which refusal
 * of the model each raise site is. A DERIVATION, made by equality alone. BY
 * CODE (a refusals document) within the list of the operation that handles
 * the entry's command, nowhere else: several commands may share a code. BY
 * LINE (the lowered model) anywhere in the model: a line is the raise site's
 * own address, and a precondition another operation states is joined with
 * `statedIn` (the reviewer's decision, docs/scenarios.md SC-11). Nothing is
 * evaluated, no name or message compared. The targets are `targetsOf`'s,
 * unchanged but for `joined`.
 */
export function joinOf(behaviour: BehaviourDocument, selection: Selection, input: JoinInput): TargetsResult {
  const selected = targetsOf(behaviour, selection);
  if ("error" in selected) return selected;
  const document = selected.document;
  const entry = behaviour.entries.find((candidate) => candidate.id === document.entry.id)!;
  // The whole entry, whatever was selected: shared-code and model-only are about all of it.
  const whole = targetsOf(behaviour, { entry: entry.id, fail: [], pass: [] });
  const reach = "error" in whole ? [] : whole.document.targets;
  const stored = entry.rules.filter((rule) => rule.where === "stored").map((rule) => behaviour.rules[rule.rule]!);

  const found = commandOf(entry, input);
  if ("finding" in found) return { document: { ...document, join: { source: input.source, findings: [found.finding] } } };
  const { handling, command } = found;

  const by = input.source === "lowered" ? ("line" as const) : ("code" as const);
  const own = sortedRefusals(handling.refusals);
  const carries = (rule: { readonly code?: string | undefined; readonly at: { readonly file: string; readonly line: number } }) => (refusal: ModelRefusal): boolean =>
    by === "code" ? rule.code !== undefined && refusal.code === rule.code : refusal.at !== undefined && refusal.at.file === rule.at.file && refusal.at.line === rule.at.line;

  // By line, every precondition the model keeps on the rule's place: the handler's, and another operation's with `statedIn`.
  const others = sortedRefusals(
    input.refusals.placed.filter((item) => item.operation !== handling.operation).map((item) => ({ ...item.refusal, statedIn: item.refusal.statedIn ?? item.operation })),
  );
  const onLine = (target: Target): JoinedRefusal[] => sortedRefusals([...own, ...others].filter(carries(target))).map((refusal) => joined(refusal, by));

  // Grouped by code before joining: one code on several sites joins the same refusals (§32.14).
  const byCode = new Map<string, JoinedRefusal[]>();
  const joinedOf = (target: Target): JoinedRefusal[] => {
    if (by === "line") return onLine(target);
    if (target.code === undefined) return [];
    const cached = byCode.get(target.code);
    if (cached !== undefined) return cached;
    const list = own.filter(carries(target)).map((refusal) => joined(refusal, by));
    byCode.set(target.code, list);
    return list;
  };
  const targets = document.targets.map((target) => ({ ...target, joined: joinedOf(target) }));

  const findings: JoinFinding[] = [];
  for (const target of targets) if (target.joined.length === 0) findings.push(noModelRule(target, handling, input, by));
  findings.push(...sharedCodes(reach));
  const unreached = own.filter((refusal) => !reach.some((target) => carries(target)(refusal)));
  const carriersOf = (refusal: ModelRefusal): number[] => stored.filter((rule) => carries(rule)(refusal)).map((rule) => rule.id);
  for (const refusal of unreached) if (carriersOf(refusal).length === 0) findings.push(modelOnly(refusal, handling, by));
  for (const refusal of unreached) if (carriersOf(refusal).length > 0) findings.push(storedOnly(refusal, carriersOf(refusal), handling));

  const result: ScenariosDocument = { ...document, targets, join: { source: input.source, command, findings } };
  return { document: result };
}

// ---------------------------------------------------------------------------
// Entry to command
// ---------------------------------------------------------------------------

type Found = { readonly handling: CommandRefusals; readonly command: JoinCommand } | { readonly finding: JoinFinding };

/** The lowered model: the operation that handles a command and was lowered from the entry. A refusals document: through the twin. */
function commandOf(entry: BehaviourEntry, input: JoinInput): Found {
  if (input.source === "lowered") {
    const handlers = input.refusals.commands.filter((command) => command.entities?.includes(entry.id) === true);
    if (handlers.length === 1) {
      const handling = handlers[0]!;
      return { handling, command: { name: handling.command, operation: handling.operation, settled: { by: "lowered", entity: entry.id } } };
    }
    if (handlers.length === 0) {
      return noCommand("no-handler", `no operation of the lowered model that handles a command was lowered from the entry ${entry.id}: its reading names no command, or the lowering read it as a query`);
    }
    const operations = names(handlers);
    return noCommand("several-operations", `${operations.length} operations of the lowered model that handle a command were lowered from the entry ${entry.id}: ${operations.join(", ")}`, operations);
  }

  const name = entry.declared?.["name"];
  if (name === undefined) return noCommand("no-binding", "the entry declares no name, and a twin document binds its operations by the name an entry declares (BH-7)");
  const binding = input.twin.get(name);
  if (binding === undefined) return noCommand("no-binding", `the twin document has no operation ${JSON.stringify(name)}, the name the entry declares`);
  if (binding.kind === "unbound") return noCommand("unbound", `the twin document leaves ${JSON.stringify(name)} unbound: ${JSON.stringify(binding.why)}`);
  if (binding.kind === "view") return noCommand("view", `the twin document binds ${JSON.stringify(name)} to a ${binding.view} of ${binding.of}, not to a command`);
  const handlers = input.refusals.commands.filter((command) => command.command === binding.command && (binding.operation === undefined || command.operation === binding.operation));
  const bound = `the twin document binds ${JSON.stringify(name)} to ${binding.command}${binding.operation === undefined ? "" : ` handled by ${binding.operation}`}`;
  if (handlers.length === 0) return noCommand("not-in-refusals", `${bound}, which the refusals document does not hold`);
  if (handlers.length > 1) {
    const operations = names(handlers);
    return noCommand("several-operations", `${bound}, which ${operations.join(", ")} handle in the refusals document: the binding names none (its "operation")`, operations);
  }
  const handling = handlers[0]!;
  return {
    handling,
    command: { name: handling.command, operation: handling.operation, settled: { by: "twin", operationId: name, ...(binding.operation === undefined ? {} : { handler: binding.operation }) } },
  };
}

const names = (handlers: readonly CommandRefusals[]): string[] => [...new Set(handlers.map((command) => command.operation))].sort(compareText);

function noCommand(kind: Extract<JoinFinding, { finding: "no-command" }>["case"], text: string, operations?: readonly string[]): Found {
  return { finding: { finding: "no-command", case: kind, ...(operations === undefined ? {} : { operations }), text } };
}

// ---------------------------------------------------------------------------
// The findings
// ---------------------------------------------------------------------------

const where = (at: { readonly file: string; readonly line: number }): string => `${at.file}:${at.line}`;

/** A refusal as a finding names it: kind, name, code, and where the model states it. */
export function describeRefusal(refusal: ModelRefusal): string {
  return `${refusal.kind}${refusal.name === undefined ? "" : ` ${refusal.name}`}${refusal.code === undefined ? "" : ` (${refusal.code})`}${refusal.statedIn === undefined ? "" : `, stated in ${refusal.statedIn}`}`;
}

function noModelRule(target: Target, handling: CommandRefusals, input: JoinInput, by: "line" | "code"): JoinFinding {
  const rule = `rule ${target.rule} (${target.code ?? target.error} at ${where(target.at)})`;
  const scope = `${handling.command}, handled by ${handling.operation},`;
  // By line, the whole model was searched: there is nowhere else to name.
  if (by === "line") {
    return { finding: "no-model-rule", rule: target.rule, at: target.at, case: "no-refusal-on-line", elsewhere: [], text: `${rule}: no precondition of the lowered model keeps its line` };
  }
  if (target.code === undefined) {
    return { finding: "no-model-rule", rule: target.rule, at: target.at, case: "no-code", elsewhere: [], text: `${rule} carries no code, and a refusals document is joined by code alone` };
  }
  const code = target.code;
  const seen = new Set<string>();
  const elsewhere = input.refusals.commands
    .filter((command) => command !== handling && command.refusals.some((refusal) => refusal.code === code))
    .map((command) => ({ operation: command.operation, command: command.command }))
    .filter((item) => {
      const key = JSON.stringify([item.command, item.operation]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => compareText(a.command, b.command) || compareText(a.operation, b.operation));
  const also = elsewhere.map((item) => `${item.command} (handled by ${item.operation})`).join(", ");
  return {
    finding: "no-model-rule",
    rule: target.rule,
    at: target.at,
    case: "code-not-carried",
    elsewhere,
    text: `${rule}: no refusal of ${scope} carries ${code}${elsewhere.length === 0 ? "" : `; ${also} ${elsewhere.length === 1 ? "carries" : "carry"} it: another command's, not a join`}`,
  };
}

/** Several request-path sites of the entry with one code, by code; each group in flow order. */
function sharedCodes(reach: readonly Target[]): JoinFinding[] {
  const groups = new Map<string, Target[]>();
  for (const target of reach) if (target.code !== undefined) groups.set(target.code, [...(groups.get(target.code) ?? []), target]);
  return [...groups.entries()]
    .filter(([, group]) => group.length > 1)
    .sort(([a], [b]) => compareText(a, b))
    .map(([code, group]) => {
      const rules: RuleRef[] = group.map((target) => ({ rule: target.rule, at: target.at, ...(target.message === undefined ? {} : { message: target.message }) }));
      return {
        finding: "shared-code" as const,
        code,
        rules,
        text: `${group.length} raise sites of the entry answer ${code} (rules ${group.map((target) => target.rule).join(", ")}): the wire tells them apart by their message alone`,
      };
    });
}

/** "CompleteOrder's not-found (ORDER_NOT_FOUND), stated in Order,": the subject of a sentence. */
const owned = (handling: CommandRefusals, refusal: ModelRefusal): string => `${handling.command}'s ${describeRefusal(refusal)}${refusal.statedIn === undefined ? "" : ","}`;

function modelOnly(refusal: ModelRefusal, handling: CommandRefusals, by: "line" | "code"): JoinFinding {
  const why = by === "line" && refusal.at === undefined ? ": the model keeps no line for it" : by === "code" && refusal.code === undefined ? ": it has no code to join by" : "";
  return { finding: "model-only", refusal: canonical(refusal), text: `${owned(handling, refusal)} is carried by no rule within the entry's reach${why}` };
}

function storedOnly(refusal: ModelRefusal, rules: readonly number[], handling: CommandRefusals): JoinFinding {
  const sorted = [...rules].sort((a, b) => a - b);
  return {
    finding: "stored-only",
    refusal: canonical(refusal),
    rules: sorted,
    text: `${owned(handling, refusal)} is carried by the stored rule${sorted.length === 1 ? "" : "s"} ${sorted.join(", ")} alone, which no request triggers (BH-5)`,
  };
}

// ---------------------------------------------------------------------------
// Order: what a document gives in any order is printed in one
// ---------------------------------------------------------------------------

/** Code-unit order, never the locale's. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A refusal with its keys in one order. */
function canonical(refusal: ModelRefusal): ModelRefusal {
  return {
    kind: refusal.kind,
    ...(refusal.name === undefined ? {} : { name: refusal.name }),
    ...(refusal.code === undefined ? {} : { code: refusal.code }),
    ...(refusal.statedIn === undefined ? {} : { statedIn: refusal.statedIn }),
    ...(refusal.at === undefined ? {} : { at: { file: refusal.at.file, line: refusal.at.line } }),
    ...(refusal.text === undefined ? {} : { text: refusal.text }),
  };
}

function joined(refusal: ModelRefusal, by: "line" | "code"): JoinedRefusal {
  return { by, ...canonical(refusal) };
}

const sortKey = (refusal: ModelRefusal): string[] => [refusal.kind, refusal.name ?? "", refusal.code ?? "", refusal.statedIn ?? "", refusal.at?.file ?? "", String(refusal.at?.line ?? 0).padStart(10, "0"), refusal.text ?? ""];

function sortedRefusals(refusals: readonly ModelRefusal[]): ModelRefusal[] {
  return [...refusals].sort((a, b) => {
    const left = sortKey(a);
    const right = sortKey(b);
    for (let index = 0; index < left.length; index += 1) {
      const order = compareText(left[index]!, right[index]!);
      if (order !== 0) return order;
    }
    return 0;
  });
}

