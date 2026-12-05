import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { claudeCodeClient, type ClaudeCodeProcess, type ClaudeCodeRun } from "../src/claude-code.js";
import type { LlmClient, LlmRequest } from "../src/client.js";
import { cloudflareGatewayClient } from "../src/cloudflare.js";
import { openRouterClient, type OpenRouterTransport } from "../src/openrouter.js";

/**
 * EXPLAIN'S RESPONSE SCHEMAS, AS EACH ADAPTER SENDS THEM (PLAN.md §31.13: "a strict-schema provider refuses a
 * nullable object"). The schemas are read from the explain golden suite (`packages/cli/test/golden/explain/`), the
 * bytes `explain` sends, so a regenerated suite is what is tested here: each must keep the strict dialect a provider's
 * strict mode accepts — every object requires all its properties and forbids others, a nullable value is an `anyOf`
 * with `null` — and each adapter must hand its fake transport the schema byte for byte, and read the answer back.
 * The live call per provider that proves the provider agrees is owed by M31i.
 */

type Json = { readonly [key: string]: unknown };

const GOLDEN = new URL("../../cli/test/golden/explain/", import.meta.url);
const SCHEMAS: readonly { readonly name: string; readonly schema: Json }[] = ["response-schemas.jsonl", "response-schemas-rules.jsonl"].flatMap((file) =>
  readFileSync(new URL(file, GOLDEN), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { name: string; schema: Json }),
);

/** What a strict provider refuses, as a list of paths: an object that does not require every property or allows others, a constraint keyword. */
function strictFaults(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) return node.flatMap((item, i) => strictFaults(item, `${path}[${i}]`));
  if (node === null || typeof node !== "object") return [];
  const record = node as Json;
  const faults: string[] = [];
  for (const keyword of ["minimum", "maximum", "minLength", "maxLength", "pattern", "format", "$schema", "$id"]) if (keyword in record) faults.push(`${path}: ${keyword}`);
  if (record["type"] === "object") {
    const properties = Object.keys((record["properties"] ?? {}) as Json);
    if (record["additionalProperties"] !== false) faults.push(`${path}: additionalProperties`);
    if (JSON.stringify([...((record["required"] ?? []) as string[])].sort()) !== JSON.stringify([...properties].sort())) faults.push(`${path}: required`);
  }
  for (const [key, value] of Object.entries(record)) faults.push(...strictFaults(value, `${path}.${key}`));
  return faults;
}

/** The nullable objects of a schema: an `anyOf` of an object and `null`, as `handles` and `stateMachine` are. */
function nullableObjects(node: unknown): number {
  if (Array.isArray(node)) return node.reduce((sum: number, item) => sum + nullableObjects(item), 0);
  if (node === null || typeof node !== "object") return 0;
  const anyOf = (node as Json)["anyOf"];
  const here = Array.isArray(anyOf) && anyOf.some((b) => (b as Json)["type"] === "object") && anyOf.some((b) => (b as Json)["type"] === "null") ? 1 : 0;
  return here + Object.values(node as Json).reduce((sum: number, value) => sum + nullableObjects(value), 0);
}

const ANSWER = { name: "Place an order", handles: null };
const requestOf = ({ name, schema }: (typeof SCHEMAS)[number]): LlmRequest => ({ model: "m", system: "s", user: "u", schema: { name, jsonSchema: schema } });
const noSleep = { sleep: () => Promise.resolve(), baseMs: 1 };

/** Each adapter over a fake transport, and the schema that transport was handed. */
const ADAPTERS: readonly { readonly name: string; readonly make: () => { client: LlmClient; sent: () => unknown } }[] = [
  {
    name: "openrouter",
    make: () => {
      const sent: unknown[] = [];
      const transport: OpenRouterTransport = {
        send(request) {
          sent.push(request);
          return Promise.resolve({ id: "g", model: "m", choices: [{ index: 0, finishReason: "stop", message: { role: "assistant", content: JSON.stringify(ANSWER) } }], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
        },
      };
      return { client: openRouterClient({ apiKey: "k", transport, retry: noSleep }), sent: () => (sent[0] as { responseFormat: { jsonSchema: { schema: unknown } } }).responseFormat.jsonSchema.schema };
    },
  },
  {
    name: "cloudflare",
    make: () => {
      const bodies: string[] = [];
      const fetch = ((_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(String(init?.body));
        const reply = { id: "c", model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(ANSWER) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
        return Promise.resolve(new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } }));
      }) as typeof globalThis.fetch;
      return {
        client: cloudflareGatewayClient({ accountId: "a", apiToken: "t", fetch, retry: noSleep }),
        sent: () => (JSON.parse(bodies[0] ?? "{}") as { response_format: { json_schema: { schema: unknown } } }).response_format.json_schema.schema,
      };
    },
  },
  {
    name: "claude-code",
    make: () => {
      const runs: ClaudeCodeRun[] = [];
      const process: ClaudeCodeProcess = {
        run(run) {
          runs.push(run);
          const stdout = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(ANSWER), structured_output: ANSWER });
          return Promise.resolve({ stdout, stderr: "", code: 0, signal: null });
        },
      };
      return {
        client: claudeCodeClient({ command: "/bin/claude", process, env: {}, retry: noSleep }),
        sent: () => {
          const argv = runs[0]?.argv ?? [];
          return JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? "null") as unknown;
        },
      };
    },
  },
];

describe("explain's response schemas, as the golden suite pins them", () => {
  it("are every level's, block and cycle, with and without rules", () => {
    const names = new Set(SCHEMAS.map((s) => s.name));
    for (const level of ["operation", "type", "module"]) for (const name of [`codegraph_${level}`, `codegraph_${level}_cycle`]) expect(names.has(name), name).toBe(true);
    expect(SCHEMAS.some((s) => JSON.stringify(s.schema).includes('"rules"'))).toBe(true);
  });

  it.each(SCHEMAS.map((s, i) => [`${s.name} #${i}`, s] as const))("%s keeps the strict dialect", (_name, { schema }) => {
    expect(strictFaults(schema)).toEqual([]);
  });

  it("hold a nullable object, which strict mode takes as an anyOf with null (the operation's `handles`)", () => {
    const operation = SCHEMAS.find((s) => s.name === "codegraph_operation")!;
    const handles = ((operation.schema["properties"] as Json)["handles"] ?? {}) as Json;
    expect(nullableObjects(handles)).toBe(1);
  });
});

describe.each(ADAPTERS)("the $name adapter, over a fake transport", ({ make }) => {
  it.each(SCHEMAS.map((s, i) => [`${s.name} #${i}`, s] as const))("sends %s as it is, and reads the answer back", async (_name, entry) => {
    const { client, sent } = make();
    const response = await client.complete(requestOf(entry));
    expect(JSON.stringify(sent())).toBe(JSON.stringify(entry.schema));
    expect(response.json).toEqual(ANSWER);
  });
});
