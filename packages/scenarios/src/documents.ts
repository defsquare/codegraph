import type { CommandRefusals, ModelRefusal, ModelRefusals, TwinBinding, TwinOperations } from "./model.js";

/**
 * THE TWO DOCUMENTS THE JOIN IS HANDED (M32b, docs/scenarios.md SC-12): a
 * refusals document, which codegraph defines and the synthesis is to write
 * (M32c), and the part of Specy's twin document that binds an operation id to
 * a command. Both are checked on receipt: every fault is collected, each with
 * its JSON path, before the document is refused. Never a silent empty join.
 */

export const REFUSALS_KIND = "codegraph.refusals/1";

/** A document the join cannot read, with every fault found. */
export class JoinDocumentError extends Error {
  constructor(
    readonly document: "refusals" | "twin",
    readonly faults: readonly string[],
  ) {
    super(`not a ${document === "refusals" ? REFUSALS_KIND : "twin"} document:\n${faults.map((fault) => `  ${fault}`).join("\n")}`);
    this.name = "JoinDocumentError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const COMMAND_KEYS = ["command", "operation", "refusals"] as const;
const REFUSAL_KEYS = ["kind", "name", "reason", "code", "statedIn"] as const;
const OPTIONAL_TEXTS = ["name", "reason", "code", "statedIn"] as const;

/**
 * A `codegraph.refusals/1` document → {@link ModelRefusals} (`source: "document"`):
 * `{ kind, commands: [{ command, operation, refusals: [{ kind, name?, reason?, code?, statedIn? }] }] }`.
 * Strict: a key it does not declare is a fault, as an empty text is, and a (command, operation) pair given twice.
 */
export function parseRefusals(document: unknown): ModelRefusals {
  const faults: string[] = [];
  if (!isObject(document)) throw new JoinDocumentError("refusals", ["$: expected an object"]);
  if (document["kind"] !== REFUSALS_KIND) faults.push(`$.kind: expected "${REFUSALS_KIND}"`);
  for (const key of Object.keys(document)) if (key !== "kind" && key !== "commands") faults.push(`$.${key}: not a field of the document`);
  const commands: CommandRefusals[] = [];
  const raw = document["commands"];
  if (!Array.isArray(raw)) faults.push("$.commands: expected an array of commands");
  else {
    const seen = new Set<string>();
    raw.forEach((item: unknown, index) => {
      const path = `$.commands[${index}]`;
      if (!isObject(item)) {
        faults.push(`${path}: expected an object`);
        return;
      }
      for (const key of Object.keys(item)) if (!(COMMAND_KEYS as readonly string[]).includes(key)) faults.push(`${path}.${key}: not a field of a command`);
      const command = item["command"];
      const operation = item["operation"];
      if (!isText(command)) faults.push(`${path}.command: expected the command's name, a non-empty text`);
      if (!isText(operation)) faults.push(`${path}.operation: expected the name of the operation that handles it, a non-empty text`);
      if (isText(command) && isText(operation)) {
        const key = JSON.stringify([command, operation]);
        if (seen.has(key)) faults.push(`${path}: ${command} handled by ${operation} is given twice`);
        seen.add(key);
      }
      const refusals: ModelRefusal[] = [];
      const list = item["refusals"];
      if (!Array.isArray(list)) faults.push(`${path}.refusals: expected an array of refusals`);
      else list.forEach((refusal: unknown, at) => {
        const read = refusalOf(refusal, `${path}.refusals[${at}]`, faults);
        if (read !== undefined) refusals.push(read);
      });
      if (isText(command) && isText(operation)) commands.push({ command, operation, refusals });
    });
  }
  if (faults.length > 0) throw new JoinDocumentError("refusals", faults);
  return { source: "document", commands, placed: [] };
}

function refusalOf(value: unknown, path: string, faults: string[]): ModelRefusal | undefined {
  if (!isObject(value)) {
    faults.push(`${path}: expected an object`);
    return undefined;
  }
  const before = faults.length;
  for (const key of Object.keys(value)) if (!(REFUSAL_KEYS as readonly string[]).includes(key)) faults.push(`${path}.${key}: not a field of a refusal`);
  if (!isText(value["kind"])) faults.push(`${path}.kind: expected the kind of rejection, a non-empty text (precondition, not-in-state, not-found, invariant…)`);
  for (const key of OPTIONAL_TEXTS) if (value[key] !== undefined && !isText(value[key])) faults.push(`${path}.${key}: expected a non-empty text, or no key`);
  if (faults.length > before) return undefined;
  const text = (key: (typeof OPTIONAL_TEXTS)[number]): string | undefined => value[key] as string | undefined;
  const name = text("name");
  const reason = text("reason");
  const code = text("code");
  const statedIn = text("statedIn");
  return {
    kind: value["kind"] as string,
    ...(name === undefined ? {} : { name }),
    ...(reason === undefined ? {} : { text: reason }),
    ...(code === undefined ? {} : { code }),
    ...(statedIn === undefined ? {} : { statedIn }),
  };
}

const BINDING_KINDS = ["command", "read", "list", "created", "evaluate", "unbound"] as const;

/**
 * A twin document → its `operations`, by operation id: the only part the join reads. Every other key, of the
 * document and of a binding, is tolerated unread. A binding states exactly one of command, read, list, created,
 * evaluate or unbound, as a non-empty text; a command binding's `operation` (its handler), when given, is one too.
 */
export function parseTwin(document: unknown): TwinOperations {
  const faults: string[] = [];
  if (!isObject(document)) throw new JoinDocumentError("twin", ["$: expected an object"]);
  const operations = document["operations"];
  const out = new Map<string, TwinBinding>();
  if (!isObject(operations)) faults.push("$.operations: expected an object keyed by operation id");
  else {
    for (const [id, binding] of Object.entries(operations)) {
      const path = `$.operations[${JSON.stringify(id)}]`;
      if (!isObject(binding)) {
        faults.push(`${path}: expected an object`);
        continue;
      }
      const kinds = BINDING_KINDS.filter((kind) => binding[kind] !== undefined);
      if (kinds.length !== 1) {
        faults.push(`${path}: states ${kinds.length === 0 ? "none" : kinds.join(" and ")} of ${BINDING_KINDS.join(", ")}: exactly one is expected`);
        continue;
      }
      const kind = kinds[0]!;
      const value = binding[kind];
      if (!isText(value)) {
        faults.push(`${path}.${kind}: expected a non-empty text`);
        continue;
      }
      if (kind === "command") {
        const handler = binding["operation"];
        if (handler !== undefined && !isText(handler)) {
          faults.push(`${path}.operation: expected the handler's name, a non-empty text, or no key`);
          continue;
        }
        out.set(id, { kind: "command", command: value, ...(handler === undefined ? {} : { operation: handler as string }) });
      } else if (kind === "unbound") out.set(id, { kind: "unbound", why: value });
      else out.set(id, { kind: "view", view: kind, of: value });
    }
  }
  if (faults.length > 0) throw new JoinDocumentError("twin", faults);
  return out;
}
