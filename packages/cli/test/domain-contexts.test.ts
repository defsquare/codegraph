import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parseContextsText, parseReadings, type Readings } from "@codegraph/domain";
import { fakeLlmClient, type LlmRequest } from "@codegraph/llm";
import { parseInvocation, type DomainContextsOptions } from "../src/args.js";
import { type BoundariesSeam } from "../src/commands/boundaries.js";
import { contextsPathFor, domainContextsCommand } from "../src/commands/domain-contexts.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";
import { FIXTURES, importSidecar, kindsOf, recordsFromReadings, scratchModel, sidecarOf } from "./domain-store.js";

/**
 * `codegraph domain contexts` (PLAN.md §31.8, DM-26) on the FAKE client, as `boundaries propose` is tested (BD-10):
 * one call, its answer checked on receipt — a module the model does not hold, a pattern matching nothing, one
 * module in two contexts — and the file that remains is read by `codegraph domain --contexts`; nothing is called
 * under --estimate and --dry-run; a file a person edited is never replaced. No provider is called.
 */

const TS_BOUNDARIES = fileURLToPath(new URL("../../domain/test/typescript.boundaries.json", import.meta.url));
const readings: Readings = parseReadings(JSON.parse(readFileSync(new URL("typescript/readings.json", FIXTURES), "utf8")));

/** An answer that names what the fixture holds, plus one invention of each kind the checks drop. */
const ANSWER = {
  organization: "Acme",
  contexts: [
    { name: "Ordering", shortname: "ORD", modules: ["packages/order/*", "packages/returns/src/index.ts"] },
    { name: "Pricing", shortname: "PRC", modules: ["packages/pricing/*", "packages/tariffs/*"] },
    { name: "Everything", shortname: null, modules: ["packages/*"] },
  ],
  map: [{ from: "Ordering", to: "Pricing", pattern: "ACL" }],
  subdomains: [{ name: "OrderTaking", classification: "core", contexts: ["Ordering"] }],
};

interface Disk {
  readonly files: Map<string, string>;
  readonly requests: LlmRequest[];
  readonly questions: string[];
  readonly seam: BoundariesSeam;
}

function disk(answer: unknown = ANSWER, confirm: boolean | null = true): Disk {
  const files = new Map<string, string>();
  const requests: LlmRequest[] = [];
  const questions: string[] = [];
  const client = fakeLlmClient({ respond: (request) => (requests.push(request), answer), usage: () => ({ promptTokens: 900, completionTokens: 120 }) });
  return {
    files,
    requests,
    questions,
    seam: {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
      fs: { readFile: (path) => files.get(resolve(path)), writeFile: (path, text) => void files.set(resolve(path), text), exists: (path) => files.has(resolve(path)) },
      clientFor: () => client,
      confirm: confirm === null ? undefined : (question) => (questions.push(question), Promise.resolve(confirm)),
    },
  };
}

function options(argv: readonly string[]): DomainContextsOptions {
  const invocation = parseInvocation(["domain", "contexts", ...argv]);
  if (invocation.kind !== "run" || invocation.command !== "domain-contexts") throw new Error("not a domain contexts invocation");
  return invocation.options;
}

let ts: { dir: string; model: string };
beforeAll(async () => {
  ts = scratchModel("typescript");
  await importSidecar(ts.model, sidecarOf(recordsFromReadings(readings, kindsOf(ts.model)), "ts"));
});

async function propose(d: Disk, argv: readonly string[] = []): Promise<{ code: number; stdout: string; stderr: string; out: string }> {
  const io = captureIo();
  const out = contextsPathFor(ts.model);
  const code = await domainContextsCommand(options([ts.model, ...argv]), io, d.seam);
  return { code, stdout: io.stdout(), stderr: io.stderr(), out: resolve(out) };
}

describe("the command line", () => {
  it("reads 'contexts' first as the verb, one model after it; each form refuses the other's flags", () => {
    expect(options(["m.jsonl"]).models).toEqual(["m.jsonl"]);
    expect(options(["m.jsonl", "--estimate"]).estimate).toBe(true);
    expect(() => options(["a.jsonl", "b.jsonl"])).toThrow(/one model/u);
    expect(() => options(["m.jsonl", "--boundaries", "b.json"])).toThrow(/--boundaries is a flag of 'domain', not of 'domain contexts'/u);
    expect(() => parseInvocation(["domain", "m.jsonl", "--yes"])).toThrow(/--yes is a flag of 'domain contexts', not of 'domain'/u);
    expect(contextsPathFor("x/model.jsonl")).toBe("x/model.contexts.json");
  });
});

describe("no call", () => {
  it("--estimate prints the one call and its volume, and calls nothing", async () => {
    const d = disk();
    const { code, stdout } = await propose(d, ["--estimate", "--price-in", "0.1", "--price-out", "0.6"]);
    expect(code).toBe(EXIT.OK);
    expect(d.requests).toEqual([]);
    expect(d.files.size).toBe(0);
    expect(stdout).toContain("domain contexts: 1 model call; writes ");
    expect(stdout).toMatch(/census: 13 modules \(\d+ bounded-context hints?\), 12 imports between them/u);
    expect(stdout).toContain("cost at $0.1/M in, $0.6/M out: $");
  });

  it("--dry-run prints the prompt as it would be sent, and calls nothing", async () => {
    const d = disk();
    const { stdout } = await propose(d, ["--dry-run"]);
    expect(d.requests).toEqual([]);
    expect(stdout).toContain("=== system\nYou propose the bounded contexts of a codebase");
    expect(stdout).toContain("- packages/order/src/order.ts -> packages/pricing/src/index.ts");
  });

  it("refuses with no terminal and no --yes; aborts on a no", async () => {
    const none = disk(ANSWER, null);
    await expect(propose(none)).rejects.toThrow(/no terminal to confirm on/u);
    expect(none.requests).toEqual([]);
    const no = disk(ANSWER, false);
    const { stderr } = await propose(no);
    expect(no.questions[0]).toMatch(/^Run 1 model call .*\? \[y\/N\] $/u);
    expect(no.requests).toEqual([]);
    expect(no.files.size).toBe(0);
    expect(stderr).toContain("aborted: no call was made, nothing was written.");
  });
});

describe("one call, checked on receipt", () => {
  it("drops a module the model does not hold, a pattern matching nothing, and settles one module in two contexts", async () => {
    const d = disk();
    const { code, stderr, out } = await propose(d);
    expect(code).toBe(EXIT.OK);
    expect(d.requests).toHaveLength(1);
    expect(d.requests[0]?.schema.name).toBe("codegraph_contexts");
    expect(stderr).toContain('  dropped pattern "packages/returns/src/index.ts" of Ordering: a module the model does not hold');
    expect(stderr).toContain('  dropped pattern "packages/tariffs/*" of Pricing: matches no module');
    expect(stderr).toMatch(/ {2}dropped pattern "packages\/\*" of Everything: names a module another context names \(packages\/\S+, which (Ordering|Pricing) names with "packages\/(order|pricing)\/\*"\)/u);
    expect(stderr).toContain("  dropped context Everything: no pattern left");
    const text = d.files.get(out) as string;
    const file = parseContextsText(text);
    expect(file.contexts.map((context) => [context.name, context.modules])).toEqual([
      ["Ordering", ["packages/order/*"]],
      ["Pricing", ["packages/pricing/*"]],
    ]);
    expect(file.proposal?.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(Object.keys(JSON.parse(text) as object)).toEqual(["kind", "proposal", "organization", "contexts", "map", "subdomains"]);

    // The file it wrote is the one `codegraph domain --contexts` reads.
    const path = join(ts.dir, "proposed.contexts.json");
    writeFileSync(path, text);
    const io = captureIo();
    expect(runSync(["domain", ts.model, "--boundaries", TS_BOUNDARIES, "--contexts", path], io)).toBe(EXIT.OK);
    expect(io.stdout()).toContain("    map {\n      downstream Pricing : ACL\n");
  });

  it("gives the same bytes for the same answer, and replaces its own unedited proposal", async () => {
    const d = disk();
    const first = await propose(d, ["--yes"]);
    const bytes = d.files.get(first.out);
    const second = await propose(d, ["--yes"]);
    expect(d.files.get(second.out)).toBe(bytes);
    expect(second.stderr).toContain("(it held the last proposal, untouched)");
  });

  it("never replaces a file a person edited: FILE.proposed beside it, and the diff on stdout", async () => {
    const d = disk();
    const { out } = await propose(d, ["--yes"]);
    const edited = (d.files.get(out) as string).replace('"Acme"', '"Acme Corp"');
    d.files.set(out, edited);
    const again = await propose(d, ["--yes"]);
    expect(d.files.get(out)).toBe(edited);
    expect(d.files.get(`${out}.proposed`)).toBeDefined();
    expect(again.stderr).toContain("was edited since it was proposed: it is left as it is");
    expect(again.stdout).toContain('-  "organization": "Acme Corp",');
    expect(again.stdout).toContain('+  "organization": "Acme",');
  });

  it("refuses an answer that is not the schema's shape, and writes nothing", async () => {
    const d = disk({ contexts: "all of it" });
    await expect(propose(d, ["--yes"])).rejects.toThrow(/not the schema's shape/u);
    expect(d.files.size).toBe(0);
  });
});
