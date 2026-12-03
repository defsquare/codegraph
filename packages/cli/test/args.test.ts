import { basename } from "node:path";
import { RULE_KINDS } from "@codegraph/insights";
import { SCOPE_LEVELS, TERM_CLASSES, WEIGHT_KEYS } from "@codegraph/vocabulary";
import { describe, expect, it } from "vitest";
import {
  ANALYZE_SPEC,
  CITY_SPEC,
  COMMAND_NAMES,
  COMMAND_SPECS,
  DEFAULT_LEVEL,
  DEFAULT_REPORT,
  defaultModelPath,
  EXPORT_SPEC,
  flagSyntax,
  INSIGHTS_SPEC,
  optionSummary,
  parseInvocation,
  PROFILES_SPEC,
  renderHelp,
  usageLine,
  VALIDATE_SPEC,
  VOCABULARY_SPEC,
  EXPLAIN_SPEC,
  WALK_SPEC,
  type Invocation,
} from "../src/args.js";
import { EXIT, UsageError } from "../src/exit.js";

/** Parse, or fail the test with what came back instead. */
function parse(argv: readonly string[]): Invocation {
  return parseInvocation(argv);
}

function usageErrorFor(argv: readonly string[]): UsageError {
  try {
    parseInvocation(argv);
  } catch (error) {
    expect(error, `expected a UsageError for: codegraph ${argv.join(" ")}`).toBeInstanceOf(UsageError);
    return error as UsageError;
  }
  throw new Error(`expected 'codegraph ${argv.join(" ")}' to be a usage error`);
}

describe("the option specs are data", () => {
  it("covers every command name exactly once", () => {
    expect(COMMAND_SPECS.map((spec) => spec.name)).toEqual([...COMMAND_NAMES]);
  });

  it("describes every option and gives value options a value shape", () => {
    for (const spec of COMMAND_SPECS) {
      for (const option of spec.options) {
        expect(option.describe.length, `${spec.name} --${option.name}`).toBeGreaterThan(0);
        if (option.type === "string") {
          const hasShape = option.choices !== undefined || option.placeholder !== undefined;
          expect(hasShape, `${spec.name} --${option.name} needs choices or a placeholder`).toBe(true);
        }
        // A choice list must be non-empty and free of duplicates. NOT "more
        // than one": `--framework` lists a REGISTRY (one profile ships today,
        // more later), and an optional flag with a single legal value is a
        // real flag — omitting it means something different from passing it.
        if (option.choices !== undefined) {
          expect(option.choices.length, `${spec.name} --${option.name}`).toBeGreaterThan(0);
          expect(new Set(option.choices).size).toBe(option.choices.length);
        }
        if (option.defaultValue !== undefined && option.choices !== undefined) {
          expect(option.choices).toContain(option.defaultValue);
        }
      }
    }
  });

  it("renders help from the specs, so help cannot promise a flag the parser rejects", () => {
    for (const spec of COMMAND_SPECS) {
      const help = renderHelp(spec);
      for (const option of spec.options) expect(help).toContain(`--${option.name}`);
      expect(help).toContain(usageLine(spec));
      expect(help).toContain("--help");
    }
  });

  it("names every command in the global help", () => {
    const help = renderHelp(undefined);
    for (const name of COMMAND_NAMES) expect(help).toContain(name);
    expect(help).toContain("--version");
  });

  it("renders a flag's syntax from its spec", () => {
    expect(flagSyntax({ name: "json", type: "boolean", describe: "" })).toBe("--json");
    expect(flagSyntax({ name: "out", type: "string", describe: "", placeholder: "FILE" })).toBe("--out FILE");
    expect(flagSyntax({ name: "level", type: "string", describe: "", choices: ["a", "b"] })).toBe(
      "--level <a|b>",
    );
  });

  it("summarises a command's options for an error message", () => {
    const summary = optionSummary(ANALYZE_SPEC);
    expect(summary).toContain("--report <deps|cycles|coupling|wiring|entrypoints|outbound|reach|flow>");
    expect(summary).toContain("--top N");
  });
});

describe("global parsing", () => {
  it("treats --help and -h as a request for the global help", () => {
    expect(parse(["--help"])).toEqual({ kind: "help", command: undefined });
    expect(parse(["-h"])).toEqual({ kind: "help", command: undefined });
  });

  it("treats --version and -v as a version request", () => {
    expect(parse(["--version"])).toEqual({ kind: "version" });
    expect(parse(["-v"])).toEqual({ kind: "version" });
  });

  it("rejects an empty argv, naming the commands", () => {
    const error = usageErrorFor([]);
    expect(error.exitCode).toBe(EXIT.USAGE);
    expect(`${error.message} ${error.hint ?? ""}`).toContain("analyze");
  });

  it("rejects an unknown command, naming the valid ones", () => {
    const error = usageErrorFor(["anlyze", "model.jsonl"]);
    expect(error.message).toContain("anlyze");
    // Against COMMAND_NAMES, not a literal: a command added to the CLI must
    // appear in the hint automatically, or the hint is a stale map.
    expect(error.hint ?? "").toContain(COMMAND_NAMES.join(", "));
  });

  it("rejects an unknown global option, naming what is global", () => {
    const error = usageErrorFor(["--report"]);
    expect(error.message).toContain("--report");
    expect(error.hint ?? "").toContain("--help");
  });

  it("gives a command its own help, even when the rest of the line is invalid", () => {
    expect(parse(["analyze", "--help"])).toEqual({ kind: "help", command: ANALYZE_SPEC });
    expect(parse(["analyze", "--nonsense", "--help"])).toEqual({ kind: "help", command: ANALYZE_SPEC });
  });
});

describe("validate", () => {
  it("takes one or more models and --json", () => {
    expect(parse(["validate", "a.json", "b.json", "--json"])).toEqual({
      kind: "run",
      command: "validate",
      options: { models: ["a.json", "b.json"], json: true },
    });
  });

  it("defaults --json to false", () => {
    const invocation = parse(["validate", "a.json"]);
    expect(invocation).toMatchObject({ command: "validate", options: { json: false } });
  });

  it("requires at least one model path", () => {
    const error = usageErrorFor(["validate"]);
    expect(error.message).toContain("model.jsonl");
    expect(error.hint ?? "").toContain(usageLine(VALIDATE_SPEC));
  });

  it("rejects an unknown flag, naming the valid options", () => {
    const error = usageErrorFor(["validate", "a.json", "--jsonn"]);
    expect(error.hint ?? "").toContain("--json");
  });
});

describe("analyze", () => {
  it("parses every option, camel-casing the two-word flags", () => {
    expect(
      parse([
        "analyze",
        "a.json",
        "--report",
        "coupling",
        "--level",
        "type",
        "--internal-only",
        "--declared-only",
        "--top",
        "5",
        "--json",
      ]),
    ).toEqual({
      kind: "run",
      command: "analyze",
      options: {
        models: ["a.json"],
        report: "coupling",
        level: "type",
        internalOnly: true,
        declaredOnly: true,
        noCache: false,
        top: 5,
        json: true,
        boundaries: undefined,
        from: undefined,
        via: "facts",
        maxDepth: undefined,
      },
    });
  });

  it("defaults the level to module and leaves --top unset", () => {
    expect(parse(["analyze", "a.json", "--report", "deps"])).toEqual({
      kind: "run",
      command: "analyze",
      options: {
        models: ["a.json"],
        report: "deps",
        level: DEFAULT_LEVEL,
        internalOnly: false,
        declaredOnly: false,
        noCache: false,
        top: undefined,
        json: false,
        boundaries: undefined,
        from: undefined,
        via: "facts",
        maxDepth: undefined,
      },
    });
  });

  it("defaults --report to the dependency report", () => {
    expect(parse(["analyze", "a.json"])).toMatchObject({
      command: "analyze",
      options: { report: DEFAULT_REPORT },
    });
    expect(DEFAULT_REPORT).toBe("deps");
  });

  it("offers the default as an optional flag, and says so in the help", () => {
    expect(usageLine(ANALYZE_SPEC)).toContain("[--report <deps|cycles|coupling|wiring|entrypoints|outbound|reach|flow>]");
    expect(renderHelp(ANALYZE_SPEC)).toContain(`default: ${DEFAULT_REPORT}`);
  });

  it("rejects a value outside the closed set, naming the set", () => {
    const error = usageErrorFor(["analyze", "a.json", "--report", "depps"]);
    expect(error.message).toContain("depps");
    expect(error.hint ?? "").toContain("deps, cycles, coupling");
  });

  it("rejects a level the analyzer cannot fold to", () => {
    const error = usageErrorFor(["analyze", "a.json", "--report", "deps", "--level", "package"]);
    expect(error.hint ?? "").toContain("module");
  });

  it("rejects a --top that is not a whole number >= 1", () => {
    for (const bad of ["0", "-3", "2.5", "ten"]) {
      const error = usageErrorFor(["analyze", "a.json", "--report", "deps", "--top", bad]);
      expect(error.message, bad).toContain("--top");
    }
  });

  it("rejects --report without a value", () => {
    const error = usageErrorFor(["analyze", "a.json", "--report"]);
    expect(error.exitCode).toBe(EXIT.USAGE);
  });
});

describe("export", () => {
  it("parses format, level, views and --out", () => {
    expect(parse(["export", "a.json", "--format", "dot", "--out", "graph.dot", "--internal-only"])).toEqual({
      kind: "run",
      command: "export",
      options: {
        models: ["a.json"],
        format: "dot",
        level: DEFAULT_LEVEL,
        internalOnly: true,
        declaredOnly: false,
        noCache: false,
        out: "graph.dot",
      },
    });
  });

  it("requires --format", () => {
    const error = usageErrorFor(["export", "a.json"]);
    expect(error.message).toContain("--format");
    expect(error.hint ?? "").toContain(usageLine(EXPORT_SPEC));
  });

  it("rejects an unknown format", () => {
    const error = usageErrorFor(["export", "a.json", "--format", "graphml"]);
    expect(error.hint ?? "").toContain("dot, json, csv, plantuml");
  });
});

describe("--level directory and --depth N (PLAN §28.3)", () => {
  it("offers the directory level on analyze and export, and leaves --depth unset without it", () => {
    expect(ANALYZE_SPEC.options.find((option) => option.name === "level")?.choices).toContain("directory");
    expect(EXPORT_SPEC.options.find((option) => option.name === "level")?.choices).toContain("directory");
    expect(parse(["analyze", "a.json", "--level", "directory"])).toMatchObject({ options: { level: "directory", depth: undefined } });
    expect(parse(["export", "a.json", "--format", "dot", "--level", "directory"])).toMatchObject({ options: { level: "directory", depth: undefined } });
  });

  it("parses --depth N with --level directory, on analyze and export", () => {
    for (const report of ["deps", "coupling", "cycles", "wiring"]) {
      expect(parse(["analyze", "a.json", "--report", report, "--level", "directory", "--depth", "2"]), report).toMatchObject({
        command: "analyze",
        options: { report, level: "directory", depth: 2 },
      });
    }
    expect(parse(["export", "a.json", "--format", "csv", "--level", "directory", "--depth", "1"])).toMatchObject({
      command: "export",
      options: { level: "directory", depth: 1 },
    });
  });

  it("refuses a depth that is not a whole number >= 1, naming the value", () => {
    for (const command of [["analyze", "a.json"], ["export", "a.json", "--format", "dot"]]) {
      for (const bad of ["0", "-1", "1.5", "abc"]) {
        const error = usageErrorFor([...command, "--level", "directory", `--depth=${bad}`]);
        expect(error.exitCode).toBe(EXIT.USAGE);
        expect(error.message, bad).toBe(`invalid value '${bad}' for --depth`);
        expect(error.hint).toBe("Expected a whole number >= 1.");
      }
      // Typed apart, a leading dash is refused by the parser before the value is read.
      expect(usageErrorFor([...command, "--level", "directory", "--depth", "-1"]).message).toContain("--depth");
    }
  });

  it("refuses --depth without --level directory: there is no directory to count from", () => {
    for (const command of [["analyze", "a.json"], ["export", "a.json", "--format", "dot"]]) {
      const bare = usageErrorFor([...command, "--depth", "2"]);
      expect(bare.exitCode).toBe(EXIT.USAGE);
      expect(bare.message).toBe("--depth 2 needs --level directory");
      for (const level of ["module", "type"]) {
        const error = usageErrorFor([...command, "--level", level, "--depth", "2"]);
        expect(error.message).toBe(`--depth 2 does not apply with --level ${level}`);
        expect(error.hint ?? "").toContain("--level directory");
      }
    }
  });

  it("refuses --depth on a report that reads the base graph, as it refuses --level", () => {
    const error = usageErrorFor(["analyze", "a.json", "--report", "outbound", "--boundaries", "b.json", "--depth", "2"]);
    expect(error.message).toBe("--depth does not apply with --report outbound");
    expect(usageErrorFor(["analyze", "a.json", "--report", "outbound", "--boundaries", "b.json", "--level", "directory"]).message).toBe(
      "--level does not apply with --report outbound",
    );
  });

  it("says what a directory fold is in the help of --level and --depth", () => {
    for (const spec of [ANALYZE_SPEC, EXPORT_SPEC]) {
      const level = spec.options.find((option) => option.name === "level");
      const depth = spec.options.find((option) => option.name === "depth");
      expect(level?.describe, spec.name).toContain("directory");
      expect(depth, spec.name).toMatchObject({ type: "string", integer: true, placeholder: "N" });
      expect(depth?.describe, spec.name).toContain("--level directory");
      expect(renderHelp(spec)).toContain("--depth N");
    }
  });
});

describe("profiles", () => {
  it("takes no model and defaults both options to unset", () => {
    expect(parse(["profiles"])).toEqual({
      kind: "run",
      command: "profiles",
      options: { lang: undefined, json: false },
    });
  });

  it("takes --lang and --json", () => {
    expect(parse(["profiles", "--lang", "java", "--json"])).toEqual({
      kind: "run",
      command: "profiles",
      options: { lang: "java", json: true },
    });
  });

  it("rejects a positional argument, in the command's own words", () => {
    const error = usageErrorFor(["profiles", "model.jsonl"]);
    expect(error.message).toContain("no positional arguments");
    expect(error.hint ?? "").toContain(usageLine(PROFILES_SPEC));
  });
});

describe("vocabulary", () => {
  it("defaults to the corpus's domain words, every flag unset", () => {
    expect(parse(["vocabulary", "a.json"])).toEqual({
      kind: "run",
      command: "vocabulary",
      options: {
        models: ["a.json"],
        level: "corpus",
        scope: undefined,
        top: undefined,
        termClass: "domain",
        weights: {},
        technical: undefined,
        drift: undefined,
        driftInsights: false,
        insights: undefined,
        out: undefined,
        svg: undefined,
        json: false,
        internalOnly: false,
        declaredOnly: false,
        noCache: false,
      },
    });
  });

  it("takes every flag", () => {
    const argv = ["vocabulary", "a.json", "--level", "module", "--top", "5", "--weights", "type=6, qualifier=0,local=0.5"];
    const flags = ["--technical", "tech.txt", "--drift", "glossary.txt", "--out", "v.json", "--json", "--internal-only", "--declared-only", "--no-cache"];
    expect(parse([...argv, ...flags])).toMatchObject({
      command: "vocabulary",
      options: {
        level: "module",
        top: 5,
        termClass: "domain",
        weights: { type: 6, qualifier: 0, local: 0.5 },
        technical: "tech.txt",
        drift: "glossary.txt",
        out: "v.json",
        json: true,
        internalOnly: true,
        declaredOnly: true,
        noCache: true,
      },
    });
    expect(parse(["vocabulary", "a.json", "--scope", "java:com.acme/Order", "--class", "all"])).toMatchObject({
      options: { scope: "java:com.acme/Order", termClass: "all" },
    });
    expect(parse(["vocabulary", "a.json", "--svg", "cloud.svg", "--level", "corpus"])).toMatchObject({
      options: { svg: "cloud.svg", level: "corpus" },
    });
    expect(parse(["vocabulary", "a.json", "--drift-insights", "--insights", "s.db", "--drift", "g.txt", "--top", "3"])).toMatchObject({
      options: { driftInsights: true, insights: "s.db", drift: "g.txt", top: 3 },
    });
  });

  it("offers the package's levels and classes, not a copy", () => {
    const help = renderHelp(VOCABULARY_SPEC);
    expect(help).toContain(`--level <${SCOPE_LEVELS.join("|")}>`);
    expect(help).toContain(`--class <${[...TERM_CLASSES, "all"].join("|")}>`);
    for (const key of WEIGHT_KEYS) expect(help).toContain(key);
  });

  it("rejects an unknown class, naming the valid ones", () => {
    const error = usageErrorFor(["vocabulary", "a.json", "--class", "nouns"]);
    expect(error.message).toContain("--class");
    expect(error.hint ?? "").toContain("domain, technical, keyword, short, all");
  });

  it("rejects an unknown role in --weights, naming the valid ones", () => {
    const error = usageErrorFor(["vocabulary", "a.json", "--weights", "class=8"]);
    expect(error.message).toBe("unknown role 'class' in --weights");
    expect(error.hint ?? "").toContain(WEIGHT_KEYS.join(", "));
  });

  it("rejects a --weights entry that is no role=number, or a number below 0", () => {
    for (const bad of ["type", "type=", "=8", "type=heavy", "type=-1", "type=Infinity", "", "type=8,,module=8"]) {
      const error = usageErrorFor(["vocabulary", "a.json", "--weights", bad]);
      expect(error.message, bad).toContain("--weights");
    }
  });

  it("rejects a role weighed twice", () => {
    expect(usageErrorFor(["vocabulary", "a.json", "--weights", "type=8,type=4"]).message).toBe(
      "--weights weighs type twice",
    );
  });

  it("refuses the flags --scope or --drift would leave unread", () => {
    for (const [argv, flag] of [
      [["--scope", "x", "--level", "module"], "--level"],
      [["--scope", "x", "--drift", "g.txt"], "--drift"],
      [["--drift", "g.txt", "--class", "all"], "--class"],
    ] as const) {
      const error = usageErrorFor(["vocabulary", "a.json", ...argv]);
      expect(error.message, argv.join(" ")).toContain(flag);
    }
  });

  // The list against the model is word by word over the corpus: no scope, level, class or cloud picks its words.
  it("refuses the flags --drift-insights would leave unread, and a store with nothing to read it", () => {
    for (const [argv, message] of [
      [["--drift-insights", "--scope", "x"], "--scope does not apply with --drift-insights"],
      [["--drift-insights", "--level", "corpus"], "--level does not apply with --drift-insights"],
      [["--drift-insights", "--class", "all"], "--class does not apply with --drift-insights"],
      [["--drift-insights", "--svg", "c.svg"], "--svg does not apply with --drift-insights"],
      [["--insights", "s.db"], "--insights does not apply without --drift-insights"],
    ] as const) {
      expect(usageErrorFor(["vocabulary", "a.json", ...argv]).message, argv.join(" ")).toBe(message);
    }
  });

  // A cloud is one scope's: the corpus, or the one --scope names.
  it("refuses --svg with a report of many scopes", () => {
    for (const [argv, message] of [
      [["--level", "module"], "--svg does not apply with --level module"],
      [["--level", "type"], "--svg does not apply with --level type"],
      [["--drift", "g.txt"], "--svg does not apply with --drift"],
    ] as const) {
      const error = usageErrorFor(["vocabulary", "a.json", "--svg", "c.svg", ...argv]);
      expect(error.message).toBe(message);
      expect(error.hint ?? "").toContain("--scope");
    }
  });
});

describe("parseArgs errors are re-said in codegraph's terms", () => {
  it("keeps the problem and drops node's advice about '--'", () => {
    const error = usageErrorFor(["analyze", "a.json", "--repot", "deps"]);
    expect(error.message).toBe("unknown option '--repot' for 'codegraph analyze'");
    expect(error.message).not.toContain("place it at the end");
    expect(error.hint ?? "").toContain("--report <deps|cycles|coupling|wiring|entrypoints|outbound|reach|flow>");
  });

  it("says which option is missing its value", () => {
    const error = usageErrorFor(["export", "a.json", "--out"]);
    expect(error.message).toContain("--out");
  });
});

describe("serve binding", () => {
  it("defaults the host to all interfaces and the port to 4177", () => {
    expect(parse(["serve", "a.json"])).toMatchObject({
      command: "serve",
      options: { host: "0.0.0.0", port: 4177 },
    });
  });

  it("lets --host narrow the binding", () => {
    expect(parse(["serve", "a.json", "--host", "127.0.0.1"])).toMatchObject({
      command: "serve",
      options: { host: "127.0.0.1" },
    });
  });

  it("takes the city's channel flags, so the page's city is the command's city", () => {
    expect(parse(["serve", "a.json", "--height", "methods", "--framework", "spring"])).toMatchObject({
      command: "serve",
      options: { height: "methods", framework: "spring", footprint: "members" },
    });
  });
});

/**
 * The extractor writes `<current-dir>-codegraph.jsonl` when run bare; the two
 * commands that consume a model day to day pick that same file up when no path
 * is typed. The default is only worth having if its absence explains itself,
 * which is why parsing — not loading — reports a missing default.
 */
describe("the model path defaults to what the extractor writes here", () => {
  it("makes the positional optional for analyze and city only", () => {
    expect(ANALYZE_SPEC.positional?.required).toBe(false);
    expect(CITY_SPEC.positional?.required).toBe(false);
    expect(VALIDATE_SPEC.positional?.required).toBe(true);
    expect(EXPORT_SPEC.positional?.required).toBe(true);
  });

  it("shows the default it would use, in the help and in the usage line", () => {
    for (const spec of [ANALYZE_SPEC, CITY_SPEC]) {
      expect(usageLine(spec), spec.name).toContain("[model.jsonl...]");
      expect(renderHelp(spec), spec.name).toContain(defaultModelPath());
    }
    expect(usageLine(VALIDATE_SPEC)).toContain("<model.jsonl...>");
  });

  it("names the current directory in the default, never a fixed path", () => {
    expect(defaultModelPath()).toBe(`${basename(process.cwd())}-codegraph.jsonl`);
  });

  it("explains the default when it is not there, and says how to make it", () => {
    // These tests run from packages/cli, where no such model exists.
    for (const command of ["analyze", "city"]) {
      const error = usageErrorFor(command === "analyze" ? [command, "--report", "deps"] : [command]);
      expect(error.exitCode, command).toBe(EXIT.USAGE);
      expect(error.message, command).toContain(defaultModelPath());
      expect(`${error.message} ${error.hint ?? ""}`, command).toContain("codegraph-java");
    }
  });

  it("leaves an explicitly typed path alone, existing or not", () => {
    const invocation = parse(["analyze", "nowhere.jsonl", "--report", "deps"]);
    expect(invocation).toMatchObject({ options: { models: ["nowhere.jsonl"] } });
  });
});

/**
 * `walk` and `explain` share ONE run-flag table (PLAN.md §22.5): every run flag
 * one takes, the other takes, in the same order; each adds its own. A walk is
 * parsed into a definition's overrides, a selector term at a time.
 */
describe("walk, and the run flags it shares with explain", () => {
  const run = (argv: readonly string[]) => {
    const invocation = parse(argv);
    if (invocation.kind !== "run" || (invocation.command !== "walk" && invocation.command !== "explain")) throw new Error("not a walk or explain");
    return invocation.options;
  };

  it("takes every run flag explain takes, through one table, in the same order", () => {
    const own = { explain: ["terms", "no-rules", "scope", "include", "exclude", "levels", "closure", "instructions", "walk"], walk: ["walk", "prompt", "prompt-file", "instructions", "name", "direction", "layering", "max-dependents", "quotes", "print-definition", "include", "exclude", "levels", "closure"] };
    const shared = (spec: typeof WALK_SPEC, mine: readonly string[]) => spec.options.map((o) => o.name).filter((name) => !mine.includes(name));
    expect(shared(WALK_SPEC, own.walk)).toEqual(shared(EXPLAIN_SPEC, own.explain));
    expect(shared(WALK_SPEC, own.walk)).toEqual(expect.arrayContaining(["src", "provider", "model", "rollup-model", "depth", "max-calls", "max-tokens", "concurrency", "max-lines", "max-scc", "internal-only", "declared-only", "dry-run", "estimate", "price-in", "price-out", "force", "retry-failed", "export", "import", "yes", "json"]));
    expect(renderHelp(WALK_SPEC)).toContain("usage: codegraph walk [model.jsonl...] [--walk FILE|explain] [--prompt TEXT]");
  });

  it("parses a walk's own flags: repeatable terms, a set of levels, a closure, the context as typed", () => {
    const options = run(["walk", "a.jsonl", "--prompt", "Why?", "--include", "kind:method", "--include", "edge:annotationUse>name:Audited", "--exclude", "name:get*", "--levels", "type, operation", "--closure", "containers", "--depth", "2", "--name", "why"]);
    expect(options).toMatchObject({
      models: ["a.jsonl"],
      prompt: "Why?",
      name: "why",
      include: [{ type: "kind", kind: "method" }, { type: "edge", kind: "annotationUse", to: { type: "name", glob: "Audited" } }],
      exclude: [{ type: "name", glob: "get*" }],
      levels: ["operation", "type"],
      closure: "containers",
      depth: 2,
      maxLines: 200,
      typed: { depth: 2, maxLines: undefined },
      printDefinition: undefined,
    });
    expect(run(["walk", "a.jsonl"])).toMatchObject({ include: [], exclude: [], levels: undefined, closure: undefined, typed: { depth: undefined, maxLines: undefined } });
  });

  it("refuses a bad term, level or closure when parsed, naming what is valid", () => {
    expect(usageErrorFor(["walk", "a.jsonl", "--include", "edge:calls"]).message).toMatch(/^--include "edge:calls": unknown edge kind "calls"; valid: /u);
    expect(usageErrorFor(["walk", "a.jsonl", "--include", "kind"]).hint).toContain("One selector term per flag, PREFIX:VALUE");
    expect(usageErrorFor(["walk", "a.jsonl", "--levels", ""]).message).toBe("--levels needs at least one level");
    expect(usageErrorFor(["walk", "a.jsonl", "--levels", "operation,class"]).hint).toBe("Valid levels: operation, type, module, directory, comma-separated.");
    expect(usageErrorFor(["walk", "a.jsonl", "--closure", "deps"]).hint).toBe("Valid values: none, dependencies, containers, all.");
  });

  it("refuses what cannot go together", () => {
    expect(usageErrorFor(["walk", "a.jsonl", "--prompt", "a", "--prompt-file", "b"]).message).toBe("--prompt and --prompt-file both give the task");
    expect(usageErrorFor(["walk", "a.jsonl", "--walk", "explain", "--name", "x"]).message).toBe("--name does not apply to --walk explain");
    expect(usageErrorFor(["walk", "a.jsonl", "--retry-failed", "--levels", "type"]).message).toBe("--retry-failed and --levels both choose what to ask");
    expect(usageErrorFor(["explain", "a.jsonl", "--retry-failed", "--closure", "all"]).message).toBe("--retry-failed and --closure both choose what to explain");
    expect(usageErrorFor(["walk", "a.jsonl", "--export", "--import", "f"]).message).toBe("--export and --import move the same records in opposite directions");
    expect(usageErrorFor(["walk", "a.jsonl", "b.jsonl", "--src", "d"]).message).toMatch(/^--src applies to one model/u);
  });

  it("M27d: --levels takes the level directory, in walk order; the default stays the three base levels", () => {
    expect(run(["walk", "a.jsonl", "--levels", "directory,module"])).toMatchObject({ levels: ["module", "directory"] });
    expect(run(["explain", "a.jsonl", "--levels", "operation,type,module,directory"])).toMatchObject({ levels: ["operation", "type", "module", "directory"] });
    expect(run(["explain", "a.jsonl"])).toMatchObject({ levels: undefined });
    expect(usageErrorFor(["walk", "a.jsonl", "--levels", "directory,directory"]).message).toBe('--levels: "directory" is listed twice');
    for (const spec of [WALK_SPEC, EXPLAIN_SPEC]) {
      expect(spec.options.find((option) => option.name === "levels")?.describe).toBe(
        "Comma-separated levels to ask: operation, type, module, directory. Unless given, the first three: a directory is asked only when named.",
      );
    }
  });

  it("M27d: --no-directories, a boolean both commands take; the section is shown unless given (PLAN §28.8)", () => {
    expect(run(["walk", "a.jsonl", "--no-directories"])).toMatchObject({ noDirectories: true });
    expect(run(["explain", "a.jsonl", "--no-directories"])).toMatchObject({ noDirectories: true });
    expect(run(["walk", "a.jsonl"])).toMatchObject({ noDirectories: false });
    expect(run(["explain", "a.jsonl"])).toMatchObject({ noDirectories: false });
    for (const spec of [WALK_SPEC, EXPLAIN_SPEC]) {
      const option = spec.options.find((candidate) => candidate.name === "no-directories");
      expect(option?.type).toBe("boolean");
      expect(option?.describe).toBe(
        "Do not show each prompt the directories above its unit (context.directories: false). Shown by default: adding or renaming a file then asks again every unit written below its directory.",
      );
      expect(spec.options.some((candidate) => candidate.name === "directories")).toBe(false);
    }
    expect(usageErrorFor(["walk", "a.jsonl", "--directories"]).message).toContain("--directories");
    expect(usageErrorFor(["walk", "--print-definition", "--no-directories"]).message).toBe("--print-definition takes no other option (got --no-directories)");
  });

  it("M30a: --no-rules is explain's alone; rules are asked unless given (PLAN §30.2)", () => {
    expect(run(["explain", "a.jsonl", "--src", "."])).toMatchObject({ noRules: false });
    expect(run(["explain", "a.jsonl", "--src", ".", "--no-rules"])).toMatchObject({ noRules: true });
    expect(renderHelp(EXPLAIN_SPEC)).toContain("--no-rules");
    expect(WALK_SPEC.options.map((option) => option.name)).not.toContain("no-rules");
  });

  it("M27d: --roots says directories, like types and modules, come in through --closure containers", () => {
    for (const spec of [WALK_SPEC, EXPLAIN_SPEC]) {
      expect(spec.options.find((option) => option.name === "roots")?.describe).toContain("Types, modules and directories come in through --closure containers.");
    }
  });

  it("M27d: insights --level directory lists a directory's records", () => {
    const invocation = parse(["insights", "a.jsonl", "--level", "directory"]);
    expect(invocation).toMatchObject({ kind: "run", command: "insights", options: { mode: "list", level: "directory" } });
  });

  it("M30d: insights --rules is a question of its own; --kind and --unmatched narrow it and nothing else", () => {
    expect(parse(["insights", "a.jsonl", "--rules"])).toMatchObject({ kind: "run", command: "insights", options: { mode: "rules", ruleKind: undefined, unmatched: false } });
    expect(parse(["insights", "a.jsonl", "--rules", "--kind", "guard", "--unmatched", "--json"])).toMatchObject({ options: { mode: "rules", ruleKind: "guard", unmatched: true, json: true } });
    expect(usageErrorFor(["insights", "a.jsonl", "--rules", "--failures"]).message).toBe("--rules and --failures ask different questions");
    expect(usageErrorFor(["insights", "a.jsonl", "--kind", "guard"]).message).toBe("--kind narrows --rules");
    expect(usageErrorFor(["insights", "a.jsonl", "--kind", "loop", "--unmatched", "--level", "operation"]).message).toBe("--kind and --unmatched narrow --rules");
    expect(usageErrorFor(["insights", "a.jsonl", "--rules", "--claims"]).message).toBe("--claims and --rules ask different questions");
    // The kinds are the package's, never a copy.
    expect(INSIGHTS_SPEC.options.find((option) => option.name === "kind")?.choices).toBe(RULE_KINDS);
  });

  it("--print-definition reads no model: none is defaulted, and only `explain` may follow it", () => {
    // These tests run from packages/cli, where no default model exists: a model command would refuse.
    expect(run(["walk", "--print-definition"])).toMatchObject({ printDefinition: "default", models: [] });
    expect(run(["walk", "--print-definition", "explain"])).toMatchObject({ printDefinition: "explain" });
    expect(usageErrorFor(["walk"]).message).toContain(defaultModelPath());
    expect(usageErrorFor(["walk", "--print-definition", "a.jsonl"]).message).toBe("--print-definition prints the default definition, or explain's: got 'a.jsonl'");
    expect(usageErrorFor(["walk", "--print-definition", "--name", "x"]).message).toBe("--print-definition takes no other option (got --name)");
  });

  it("explain parses the same selection, and keeps --scope as its own", () => {
    expect(run(["explain", "a.jsonl", "--scope", "java:a,java:b", "--include", "id:java:c", "--instructions", "@ctx.md", "--walk", "w.json"])).toMatchObject({
      scope: ["java:a", "java:b"],
      include: [{ type: "id", id: "java:c" }],
      instructions: "@ctx.md",
      walkFile: "w.json",
      terms: 60,
    });
  });

  it("serve's --insights says it reads a walk's store too", () => {
    const insights = COMMAND_SPECS.find((spec) => spec.name === "serve")?.options.find((option) => option.name === "insights");
    expect(insights?.describe).toContain("or a walk's");
  });
});
