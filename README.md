<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)"
            srcset="website/static/img/codegraph-logo-long-dark-blue-text-red-brackets.svg">
    <img src="website/static/img/codegraph-logo-long-dark-blue-text-red-brackets.svg"
         alt="Codegraph" width="340">
  </picture>
</p>

<p align="center">
  <strong>See the structure of your codebase.</strong>
</p>

<p align="center">
  <img src="website/static/img/gson-city.svg" width="860"
       alt="The code city of google/gson: nine package plates, 113 class blocks sized by lines of code, and thirty red arcs marking the dependencies whose removal would break every cycle.">
</p>

<p align="center">
  <sub>The model codegraph extracted from
  <a href="https://github.com/google/gson">google/gson</a>, drawn as it is laid
  out. Nine packages as plates, nested like the packages they are; 113 classes
  as blocks whose height is lines of code and whose footprint is member count;
  in red, the cyclic dependencies.</sub>
</p>

Codegraph turns source code into a dependency model you can query, draw as a
3D city, browse dependency by dependency, replay through its git history, and
have a language model explain bottom-up. It does this without building the
code: the extractors run on sources alone (no classpath, jars, etc.).

Five questions, five commands:

| Question | Command | What you get |
|---|---|---|
| What does this codebase look like? | `codegraph serve` → City tab | a 3D city: packages are districts, classes are buildings sized by real metrics, dependencies are arcs — click a building to open it in the navigator |
| What exactly depends on what? | `codegraph serve` → Navigate tab | a browsable tree with every incoming and outgoing dependency, the member that carries it, and the source line that proves it |
| How did it get this way? | `codegraph scm` / `replay` | churn, hotspots, ownership, co-change, and a city whose timeline scrubs the years |
| What does it mean? | `codegraph explain` | one plain-language explanation per method, class and package, written leaves-first so every summary rests on already-explained parts |
| What language does it speak? | `codegraph vocabulary` / `serve` → Vocabulary tab | the words of every name, split per language idiom and weighted by what carries them: a word cloud per package or class, drift against your glossary, one word across the city |
| What data and operations does it hold? | `codegraph dataop` | the model as a [Specy](https://specy.ai) Data & Operation model: structs with their fields, operations with what each calls, reads, writes and raises — and `opaque` or a finding wherever the code graph holds no fact ([docs/dataop.md](docs/dataop.md)) |

Plus the plumbing you need to trust the answers: `validate` for the model,
`analyze` for coupling and cycles, `export` for DOT, CSV, JSON and PlantUML.

## Quick start

Codegraph is installed from one Homebrew tap. The app and the `codegraph`
command are one install; every language extractor is its own, so a user of
one language never downloads the runtimes of the others:

```bash
brew install --cask defsquare/tap/codegraph      # Codegraph.app + the `codegraph` command (macOS)
brew install defsquare/tap/codegraph-java        # then one line per language you extract
brew install defsquare/tap/codegraph-csharp
brew install defsquare/tap/codegraph-typescript
brew install defsquare/tap/codegraph-elixir
brew install defsquare/tap/codegraph-ruby
brew install defsquare/tap/codegraph-python      # from v0.4.0
```

If a recent Homebrew answers *Refusing to load formula … from untrusted tap*,
run `brew trust defsquare/tap` once and retry. Nothing else is needed: the
Java extractor is a GraalVM native image, the C# one carries the .NET runtime
and the base class library, the Elixir one carries Erlang and Elixir, the Ruby
one is a single binary that needs no Ruby, the Python one a single binary that
needs no Python (released from v0.4.0), and the TypeScript one is the `codegraph-typescript` npm package on Homebrew's Node
(`npx codegraph-typescript` runs it anywhere Node 22 is).

On **Linux**, Homebrew installs the extractors the same way; the `codegraph`
command is the `codegraph-linux-x64` or `-arm64` asset of the
[latest release](https://github.com/defsquare/codegraph/releases/latest),
made executable and put on `PATH`. On **Windows**, the same release carries
`codegraph-win-x64.exe`, `codegraph-java-win-x64.exe` and
`codegraph-csharp-win-x64.exe`. What a release holds and how the tap is
rendered from it is in [`docs/distribution.md`](docs/distribution.md).

To work on codegraph itself, run it from a clone instead — Node 22+, pnpm
(`corepack enable pnpm`), then the toolchain of each extractor you build:

```bash
git clone --recurse-submodules https://github.com/defsquare/codegraph.git && cd codegraph
pnpm install && pnpm -r build                    # the CLI (bin/codegraph) and the TypeScript extractor
(cd extractors/java && ./mvnw -B package)        # Java: a JDK 17+; the wrapper, no local Maven needed
./build.sh --csharp                              # C#: the .NET 10 SDK
./build.sh --elixir                              # Elixir: Erlang/OTP 27 + Elixir
./build.sh --ruby                                # Ruby: Rust 1.94+ and libclang — to build; no Ruby, ever
./build.sh --python                              # Python: Rust 1.98+ and a C compiler — to build; no Python, ever
ln -s "$PWD/bin/codegraph" ~/.local/bin/codegraph   # optional, works from a symlink
```

Already cloned without `--recurse-submodules`? Run
`git submodule update --init --recursive` first: the website's theme lives in
`website/themes/hextra` as a submodule, and with it missing Hugo aborts
`pnpm -r build` with `unknown output format "llms" for kind "home"`.

Now point it at some Java. Any tree of `.java` files works; it does not have
to build, and no JDK is needed.

```bash
# 1. extract: sources in, one model file out (no compilation)
codegraph-java --src ~/src/gson/gson/src/main/java --out gson.jsonl

# 2. is the model sound?
codegraph validate gson.jsonl

# 3. look at it: one page, the navigator with the 3D city as a tab
codegraph serve gson.jsonl --host 127.0.0.1               # http://localhost:4177
```

On google/gson (about 3,600 entities) extraction takes seconds and every
report runs well under a second. On apache/fineract (a 127 MB model) each
command completes in about twelve seconds.

`--host 127.0.0.1` keeps the page on your machine. Without it the server
binds every interface, which is convenient on a LAN and wrong for a sensitive
codebase.

TypeScript: the extractor is the compiler used as a library, and it reads a
tree that neither builds nor has `node_modules`. Node 22 is its only
requirement, so `npx` is enough where Homebrew is not.

```bash
codegraph-typescript --src ~/src/some-app/src --out app.jsonl
npx codegraph-typescript --src packages --src extractors/typescript --out codegraph.jsonl   # codegraph on itself
```

Elixir: the extractor is the compiler's parser used as a library, and it
reads a tree that neither compiles nor has its `deps/` fetched. The binary
carries Erlang and Elixir (Apple silicon and Linux x64 today).

```bash
codegraph-elixir --src ~/src/some-app --out app.jsonl
codegraph-elixir --src ~/src/some-app --deps ~/src/some-app/deps --out app.jsonl   # dependency exports
codegraph-elixir --src ~/src/some-app --trace ~/src/some-app/codegraph-trace.jsonl --out app.jsonl
#   the trace: what the compiler bound after macro expansion — `mix codegraph.trace` inside the project
```

Ruby: the extractor is Prism, CRuby's own parser, linked into one Rust binary.
It needs no Ruby, loads no file and reads no bundle — a `Gemfile.lock` that no
longer resolves is no obstacle. A Zeitwerk application writes no `require`, so
a constant that resolves to another file is the import. The binary is built
for macOS and Linux, arm64 and x64 (since v0.2.0).

```bash
codegraph-ruby --src ~/src/some-app --out app.jsonl
codegraph-ruby --src ~/src/some-app --out app.jsonl --explain-dropped 2>&1 | grep '^dropped'   # what it would not guess, and why
codegraph-ruby --src ~/src/some-app --trace ~/src/some-app/codegraph-trace.jsonl --out app.jsonl
#   the trace: what the running program knows — one Ruby file required inside a project that still boots
```

Python: the extractor is Ruff's parser linked into one Rust binary, with a
table of the standard library distilled from typeshed embedded. It needs no
Python, imports nothing and reads no virtual environment — a `requirements.txt`
that no longer installs is no obstacle — and reads Python 2 files from the
tree the parser recovers. The binary is built for macOS and Linux, arm64 and
x64, and ships from v0.4.0.

```bash
codegraph-python --src ~/src/some-app --out app.jsonl
codegraph-python --src ~/src/some-app --out app.jsonl --explain-dropped 2>&1 | grep '^dropped'   # what it would not guess, and why
codegraph-python --src ~/src/some-app --trace ~/src/some-app/codegraph-trace.jsonl --out app.jsonl
#   the trace: what the running program knows — `python codegraph_trace.py -m pytest` inside a project that still imports
```

C#: the extractor is a Roslyn program that reads `*.cs` directly: no
solution, no project file, no MSBuild, and a missing NuGet package is a stub
rather than a build failure. The binary carries the runtime, the compiler and
the base class library, so the machine needs no .NET at all:

```bash
codegraph-csharp --src ~/src/eShop/src --out eshop.jsonl
```

Running it asks less than building it, and the three forms produce the same
bytes for the same corpus:

| The machine has | Run it as | Install |
|---|---|---|
| nothing | the self-contained binary from the tap or the release, about 64 MB | nothing |
| the .NET 10 **runtime** | `dotnet codegraph-csharp.dll` from a framework-dependent publish, about 15 MB, produced once by someone with the SDK | .NET 10 runtime |
| the .NET 10 **SDK** | `dotnet run` from source, or `./build.sh --csharp` in a clone | .NET 10 SDK |

The binary is built with invariant globalization, so a minimal Linux
container needs no `libicu`.
[`docs/csharp-extractor.md`](docs/csharp-extractor.md) has the rest: the five
platforms `./build.sh --csharp --publish-all` cross-publishes from one host,
and the one-time quarantine note for a binary a browser downloaded.

Every extractor takes the same flags and exit codes (`schemas/README.md` §8),
so every command below works on any model.

## Usage

### Ask the analyzer

```bash
codegraph analyze gson.jsonl --report coupling --top 20      # most depended-upon packages
codegraph analyze gson.jsonl --report cycles                  # tangles + the cheapest edges to cut; exit 3 if any
codegraph analyze gson.jsonl --report deps --level type       # class-level dependency list
codegraph export  gson.jsonl --format plantuml --level module > modules.puml
codegraph export  gson.jsonl --format dot > graph.dot
```

Two switches change every answer, and every answer says which were on:
`--internal-only` drops everything outside the corpus, `--declared-only`
drops every inference and keeps only what the source literally says.

### Build the city you want

Height and footprint are metrics you choose. The defaults are lines of code
and member count; the extractor also emits cyclomatic complexity:

```bash
codegraph serve gson.jsonl --height sum:cyclomatic --footprint loc
codegraph serve petclinic.jsonl --framework spring     # color by Spring role
codegraph city gson.jsonl --layout --out city.json     # the artifact alone
```

Arcs appear when you select something: orange for fan-in, blue for fan-out,
desaturated when the dependency is an inference rather than a declared fact,
and red for the edges whose cut would break a cycle. Hover a building for
its raw numbers. Unmeasured metrics are drawn at the minimum and labelled as
unmeasured rather than faked.

### Read its vocabulary

Every name in the model is split into words the way its language writes
names (`OrderItemImpl` → `order`, `item`, `impl`), and each word weighs what
carries it: 8 for a class or a package, 4 for a field, 3 for a method, 1 for
a parameter or a local. Words are tagged `domain`, `technical`, `keyword` or
`short`, never dropped. Only names are read, never source, and no language
model is called.

```bash
codegraph vocabulary broadleaf.jsonl                            # the 40 heaviest domain words
codegraph vocabulary broadleaf.jsonl --top 80 --svg cloud.svg   # and the cloud, as an SVG image
codegraph vocabulary broadleaf.jsonl --level module             # per package, most distinct words first
codegraph vocabulary broadleaf.jsonl --drift glossary.txt       # the business terms no name says; exit 3
codegraph serve broadleaf.jsonl --height vocabulary:order --height-scale sqrt   # where does `order` live?
```

<p align="center">
  <img src="docs/vocabulary-broadleaf.svg" width="860"
       alt="The word cloud of BroadleafCommerce: order, item, customer, offer, product, admin, group, fulfillment, category and payment are the largest of 80 domain words.">
</p>

<p align="center">
  <sub>The 80 heaviest domain words of
  <a href="https://github.com/BroadleafCommerce/BroadleafCommerce">BroadleafCommerce</a>'s
  names: <code>order item customer offer product admin group fulfillment
  category payment…</code> A word's area is its weight; the legend states the
  weights, the view and the technical list it was counted under.</sub>
</p>

<p align="center">
  <img src="docs/vocabulary-city-broadleaf.png" width="860"
       alt="BroadleafCommerce's code city with each building raised by the weight of the word order in its names: the order service and offer packages stand as towers, most other types stay flat, and the selected OrderServiceImpl shows vocabulary:order 203.">
</p>

<p align="center">
  <sub>The same corpus as a city, each class raised by how much its names say
  <code>order</code> (<code>--height vocabulary:order --height-scale sqrt</code>).
  The towers are <code>core.order.service</code> and <code>core.offer</code>;
  flat tiles never say the word. The selected tower is
  <code>OrderServiceImpl</code>, weight 203.</sub>
</p>

On `serve`'s Vocabulary tab, the cloud and its table follow the package or
class selected in Navigate, and clicking a word lists the names that carry it,
each one click from its node.

Once `explain` has run, each explained entity's record also carries the
words of its names with the sense and the concern the model gave each one in
that entity, and every module reconciles its types' senses into a glossary:
`codegraph insights --word order` lists every entity that defines the word,
`--polysemy` the words whose senses disagree, and `codegraph vocabulary
--drift-insights` sets the rules' classes against the model's judgements.
The tab shows these under a clicked word as inferences, never as facts.

### Mine the history

```bash
codegraph scm ~/src/gson --out gson-history.jsonl
codegraph history gson-history.jsonl --report hotspots --top 20
codegraph history gson-history.jsonl --report hidden --model gson.jsonl
#   ^ files that change together though no declared dependency links them
codegraph history gson-history.jsonl --report deadweight --model gson.jsonl
#   ^ declared dependencies that history never exercised together
```

To watch the structure evolve, sample the repository at its tags into a
temporal store and replay it:

```bash
codegraph snapshots ~/src/gson --extractor extractors/java/target/codegraph-java.jar --tags --src gson/src/main/java --store gson.db
codegraph timeline java:com.google.gson/Gson --store gson.db
codegraph replay --store gson.db --history gson-history.jsonl --serve
```

`snapshots` is resumable; rerunning it skips the revisions already held.

### Let a model explain it

```bash
codegraph explain gson.jsonl --src ~/src/gson/gson/src/main/java --dry-run   # the plan, no call
codegraph explain gson.jsonl --src ... --estimate --price-in 0.10 --price-out 0.60   # tokens and cost, no call
OPENROUTER_API_KEY=… codegraph explain gson.jsonl --src ... --max-calls 50   # shows the estimate, asks [y/N]
codegraph explain gson.jsonl --src ... --provider claude-code   # the installed, logged-in Claude Code instead (Sonnet, no key)
codegraph explain gson.jsonl --src ... --model openai/gpt-5.6-luna --rollup-model anthropic/claude-sonnet-5   # pick the models
codegraph insights gson.jsonl                          # what was bought: records, concepts, what is owed, the spend
codegraph insights gson.jsonl --concept aggregate      # the types the model read as aggregates
codegraph insights gson.jsonl --max-confidence 0.5     # what deserves a second look
codegraph insights gson.jsonl --id 'java:com.google.gson/Gson'   # one explanation, whole
```

Explanations go to `gson.insights.db` beside the model — every finished unit
committed as it arrives, so a killed run loses nothing it paid for — and to
its export, `gson.insights.jsonl`; never into the model. `codegraph serve`
shows them on the selected type or module, marked as a model's inference.
Re-running redoes only the units whose inputs changed. On the reference
fixture a full run was 68 calls and about six cents. `--model` sets the model
for every unit (default `openai/gpt-5.6-luna` on a key provider, `sonnet` on
Claude Code); `--rollup-model` overrides it for types and modules only.
Switching models re-explains the affected units. The calls go through one
port (`LlmClient`) and three adapters: OpenRouter (an API key), Cloudflare AI
Gateway (a token pair) and Claude Code headless (the `claude` CLI already
installed and logged in — found on `PATH` or named with `--claude-path`; no
key). `auto` prefers a key over the installed CLI; a direct Anthropic API
adapter is a named slot for later.

### Ask it your own question

`codegraph walk` runs the same bottom-up walk with a question of yours, over
the units a selector picks, into a store of its own (`<model>.NAME.walk.db`;
explain's is never touched):

```bash
codegraph walk fixtures/java/expected/model.jsonl --src fixtures/java/src \
  --prompt "Which of these is audited, and what does the audit record?" \
  --include 'edge:annotationUse>name:Audited' --dry-run      # 2 calls: the two @Audited operations
codegraph walk --print-definition > audit.json               # a file to edit: "name": "audit", a task per level, instructions, answer fields
codegraph walk fixtures/java/expected/model.jsonl --src fixtures/java/src --walk audit.json --estimate
codegraph insights fixtures/java/expected/model.jsonl --walk audit   # once it has run: its answers, field by field with --id
```

Every answer carries the fields the definition declares plus a one-line
`description`, which is what the units above it are shown. `explain` takes the
same selection flags and `--instructions` without changing its own question.
The output-token estimate of a defined walk uses 500 tokens per operation
answer and 620 per type answer, measured on one live run (Spring PetClinic,
`sonnet` through Claude Code); a module, not measured, takes the type's
figure, and declared fields add to an answer but not to the estimate. Design: [`docs/insights.md`](docs/insights.md)
IN-9; reference: [`docs/cli.md`](docs/cli.md).

### Walk it with an agent

The [discovery walk](https://codegraph.biz/docs/discover/) — structure,
boundaries, activity, stimuli and flows, meaning, domain — ships as a Claude
Code plugin, [`plugin/`](plugin/README.md). It runs each step's commands, shows
a few rows at a time, keeps facts and inferences apart, and writes what it
found to a hidden `.codegraph/` in the analyzed repository, so a walk stops and
resumes:

```text
/plugin marketplace add defsquare/codegraph
/plugin install codegraph@codegraph
/codegraph:discover path/to/repository          # --tour: steps 1–3, no question, a report
```

Text and SQL, nothing executable; the one paid step (`explain`) is planned and
priced first and runs only after a yes. It needs the `codegraph` of its own
version: `query` and the joined hotspot report arrive with v0.4.0.

### Feed it to something else

`codegraph export --format json|csv` gives you the folded graph;
`codegraph query gson.jsonl "SELECT …"` runs one read-only statement over its
SQLite store, with the `node` and `dep` views already there, and
`codegraph import gson.jsonl` gives you `gson.db` for any other SQLite client
(see the [SQL cookbook](docs/sql-cookbook.md));
`codegraph domain-facts` gives one pre-joined dossier per class for
domain-model extraction. Every artifact is deterministic, so it diffs cleanly
in a repository or a CI job.

The complete option list for every command is in
[`docs/cli.md`](docs/cli.md) and in `codegraph <command> --help`.

## Why codegraph

Plenty of tools draw dependency graphs. Codegraph exists because most of them
demand a build, and because the ones that don't tend to guess quietly. Its
design bets are:

- **Facts and inferences never mix.** Every edge carries a provenance:
  `declared`, `derived`, `dynamic-candidate` or `generated`. A dependency
  the extractor resolved from the source is a different thing from one it
  inferred from a framework annotation, and every report, picture and
  export keeps the two visibly apart. You can always ask for facts only.
- **Every claim points at a line.** Entities and edges carry a source anchor.
  If the navigator says class A depends on class B through method `m`, it
  shows you the file and span where that happens.
- **Legacy is the target, not the exception.** The Java extractor runs Spoon
  without a classpath, and the C# one parses every `*.cs` into one compilation
  without ever opening a project file. What cannot be resolved becomes an
  explicit stub whose edges are kept, and stubs are decided by a whitelist of
  what the corpus declares, never by guessing from a package name.
- **One model, many languages.** Extractors emit a versioned line-based JSON
  file against a published JSON Schema and know nothing about the metamodel.
  Everything clever, from validation to metrics to the city, lives once, in
  TypeScript, so adding a language is writing a producer for one contract.
  Entities are trait compositions rather than a class hierarchy, which is what
  lets a Clojure function var, a Go method with a receiver, and a Java class
  live in one graph.
- **Pictures mean something.** In the city every visual channel maps to a
  documented metric and colour is never decorative. The renderer draws the
  model and nothing the model does not contain.
- **Time is part of the structure.** History mining, temporal snapshots and
  replay are built in, because who changed what together is a dependency the
  source cannot show you.
- **Boring outputs on purpose.** stdout is the artifact and stderr is for
  humans; no colour codes; byte-identical output for identical input; exit
  codes that separate a bug in codegraph from a finding about your code.

## Limitations

Read these before you commit an afternoon.

- **No build means imperfect resolution.** Without a classpath Spoon cannot
  resolve every Java reference; on the reference corpus resolution is around
  94%, and the rest are stubs. The C# extractor carries the base class
  library inside it, so the standard library always resolves and it is your
  NuGet dependencies that become stubs. A stub is honest, but it is still a
  gap.
- **For Java, keep one package to one source root per run.** `--src` is
  repeatable, but the same package declared under several roots at once (main
  and test sources, or one package split across modules) confuses noClasspath
  resolution; pass such roots in separate runs.
- **`explain` and `walk` cost money and need a network** (or an installed
  Claude Code, which spends the subscription). They are the only commands that
  do. `--dry-run` and `--estimate` tell you what a run would do first, a real
  run asks for confirmation after showing the estimate (`--yes` in scripts),
  and `--max-calls` caps it.
- **Not a linter.** Codegraph reports structure, coupling and cycles; it does
  not judge style or find bugs.
- **Platform coverage is uneven.** macOS gets the app and every extractor
  from the tap. Linux gets the extractors from Homebrew and the `codegraph`
  command as a release download. Windows gets release binaries for the
  command, Java and C#, and `npx` for TypeScript. The Elixir extractor is
  built for Apple silicon and Linux x64 only; the Ruby and Python extractors
  and the metrics pass for macOS and Linux, not Windows.
- **Big models want memory.** A 100 MB model loads in the navigator in about
  a second, but the extractor and the analyzer are single-process Node and
  JVM tools; a monorepo of millions of lines is untested, we tested with Fineract that is close to 1M sloc (874 kSLOC precisely).

## How it works

```
   sources ──▶  extractor  ──▶  model.jsonl  ──▶  analyzer  ──▶  reports, exports
  (any state)  (Java: Spoon)  (the contract)      (TypeScript)      city.json ──▶ 3D city
               (C#: Roslyn)
               (TS: the compiler API)
               (Elixir: the parser)
               (Ruby: Prism)
               (Python: Ruff's parser)
                                   │                                navigator.json ──▶ navigator
                              schemas/*.json                        model.db ──▶ SQL, time
                            (published JSON Schema)                 *.insights.jsonl ──▶ explanations
```

The model is a graph of entities and edges. An entity is `{id, kind, traits}`
plus the attributes its traits contribute; an edge is `{from, to, kind,
provenance, anchor}`. Identity is a structured natural key
(`lang, module, symbol, disambiguator`), never a parsed string. Inverse
indexes (who calls me, who imports me) are derived in memory and never stored,
so a model file has one direction of truth. The full reference is
[`METAMODEL.md`](METAMODEL.md).

| Package | Role |
|---|---|
| `extractors/java` | Spoon-based extractor; emits `model.jsonl` |
| `extractors/csharp` | Roslyn-based extractor (no MSBuild, BCL embedded); one self-contained binary per OS |
| `extractors/typescript` | compiler-API extractor (no build, no `node_modules` needed); runs with `npx` |
| `extractors/elixir` | parser-as-library extractor (no compile, no `deps/`); an escript, plus `mix codegraph.trace` for the compiler-trace enrichment |
| `extractors/ruby` | Prism-as-a-library extractor in Rust (no Ruby, nothing run, no bundle read); one binary, plus `trace/codegraph_trace.rb` for what only the running program knows |
| `extractors/python` | Ruff's-parser extractor in Rust (no Python, nothing run, no virtual environment read; the standard library from a typeshed-distilled table); one binary, plus `trace/codegraph_trace.py` for what only the running program knows |
| `extractors/model-rs` | not an extractor: the writer the Rust extractors share — keys, canonical order, the header, core's bytes |
| `extractors/metrics` | not an extractor: a pass over any model that adds code metrics (cognitive complexity, Halstead, ABC…) per method and class |
| `schemas/` | the generated JSON Schema every extractor must satisfy |
| `packages/core` | traits, edges, language profiles, validation |
| `packages/analyzer` | graph, views, folding, cycles, coupling, exports, SQLite store |
| `packages/scm` | git history miner |
| `packages/city`, `packages/viz` | city model, Three.js renderer |
| `packages/navigator`, `packages/navigator-ui` | navigator model, React browser |
| `packages/insights`, `packages/llm` | the bottom-up walk (`explain`, and `walk`'s definitions and selection), the provider clients |
| `packages/cli` | the `codegraph` command |
| `plugin/` | the Claude Code plugin: the discovery walk as skills, the SQL they run, their eval cases — text and SQL, imported by nothing |

## Documentation

- [`docs/cli.md`](docs/cli.md) — every command and option
- [`METAMODEL.md`](METAMODEL.md) — every concept, attribute and relation in the model
- [`docs/analyzer.md`](docs/analyzer.md) — the analysis pipeline, its algorithms and costs
- [`docs/model-encoding.md`](docs/model-encoding.md) — the JSONL interchange and the SQLite store
- [`docs/sql-cookbook.md`](docs/sql-cookbook.md) — querying `model.db` yourself
- [`docs/city-model.md`](docs/city-model.md), [`docs/city-render.md`](docs/city-render.md) — how the city is built and drawn
- [`docs/csharp-extractor.md`](docs/csharp-extractor.md) — running the C# extractor: the self-contained binary, the .NET runtime alone, or the SDK from source
- [`docs/typescript-extractor.md`](docs/typescript-extractor.md) — running the TypeScript extractor, how it resolves without a build, reading its summary
- [`docs/elixir-extractor.md`](docs/elixir-extractor.md) — running the Elixir extractor, the OTP table and the stub discipline, the dropped-site reasons, `--deps` and the `--trace` enrichment
- [`docs/ruby-extractor.md`](docs/ruby-extractor.md) — running the Ruby extractor, how it resolves without running anything, the dropped-site reasons, `--trace`, and what the audit measured against Packwerk and a booted VM
- [`docs/python-extractor.md`](docs/python-extractor.md) — running the Python extractor, how it resolves without running anything, the dropped-site reasons, `--trace`, the audit and its oracles (CPython's `ast`, grimp, pyright, a running test suite), the limits as measured
- [`docs/metrics.md`](docs/metrics.md) — the metrics pass: what it measures, how it joins a model, change history
- [`docs/distribution.md`](docs/distribution.md) — the Homebrew tap, what a tagged release produces, what is signed and how, the plugin's marketplace and tag
- [`plugin/README.md`](plugin/README.md) — the Claude Code plugin: its skills, what it needs, what it writes to a repository
- [`docs/navigator.md`](docs/navigator.md) — the navigator's design
- [`docs/insights.md`](docs/insights.md) — the explanation walk's design, and `walk`: definitions, selectors, one store per walk
- [`docs/vocabulary.md`](docs/vocabulary.md) — the vocabulary's design: the lexicons, the split, the classes and weights, `vocabulary.json`, the cloud, the words a model defines and the glossary readers
- [`PLAN.md`](PLAN.md) — milestones, decisions and their rationale
- [`CLAUDE.md`](CLAUDE.md) — architecture boundaries and the metamodel invariants

## Status

Codegraph is pre-1.0 and is developed against real corpora
(google/gson, apache/commons-lang, apache/fineract, spring-petclinic). The
interchange format is versioned and the Java extractor's output over the
reference corpus is committed as a fixture, so any change in what it claims
about known code shows up as a diff.

| Milestone | State |
|---|---|
| Core metamodel, language profiles, JSON Schema | done |
| Java extractor (Spoon, no classpath) | done |
| Analyzer: dependencies, cycles, coupling, exports | done |
| CLI with conformance gate and property suite | done |
| JSONL interchange, SQLite analysis store | done |
| Git history mining, temporal store, city replay | done |
| 3D code city and the model navigator | done |
| Measures, literal values, Spring framework semantics | done |
| LLM explanations (`explain`) | done |
| Second language extractor (C#, Roslyn): one self-contained binary per OS, byte-identity smoke tests in CI on five platforms, audited on Humanizer, dotnet/eShop and OrchardCore | done |
| Third language extractor (TypeScript, the compiler API): no build, no `node_modules`, self-hosting — codegraph's own package boundaries recovered as graph queries; byte-identity smoke tests on three OSes; audited on TypeScript 4.9's compiler, nestjs and excalidraw | done |
| Fourth language extractor (Elixir, the compiler's parser): no compile, no `deps/`, the OTP export table baked in, `mix codegraph.trace` for what the compiler bound after macro expansion | done |
| Fifth language extractor (Ruby, Prism in a Rust binary): no Ruby, nothing run, the import layer derived from constant references; audited on rake, rubygems, Mastodon and rails/rails, checked against Packwerk (98.9 % of its cross-file references) and a booted VM | done (v0.2.0) |
| Sixth language extractor (Python, Ruff's parser in a Rust binary): no Python, nothing run, Python 2 read from the recovered tree, the standard library from a typeshed-distilled table; audited on requests, Django, Zulip and CPython's own `Lib/` (3.14 and 2.7), checked against CPython's `ast`, grimp, pyright and a running test suite | released in v0.4.0 |
| Desktop app (Tauri, macOS, signed and notarized) over the single-executable `codegraph` daemon | done |
| Releases: one binary per platform on a GitHub release, the Homebrew tap (app cask + one formula per extractor), `codegraph-typescript` on npm | done (v0.1.0) |
| The discovery walk as Claude Code skills (`plugin/`, `codegraph query`): six steps, a tour, a workspace that resumes, the paid step behind a yes | released in v0.4.0 |
| Clojure extractor (clj-kondo) | next |
| Project website and documentation site | planned, see [`WEBSITE.md`](WEBSITE.md) |

## Contributing

Bug fixes start with a failing test. The property suite, which checks graph
closure, provenance, determinism and profile validity over every extractor
output, is the acceptance gate for any new extractor. `pnpm run ci` runs what
the pipeline runs. Commits follow Conventional Commits with a package scope
(`feat(analyzer): …`). The architecture boundaries in
[`CLAUDE.md`](CLAUDE.md) are not negotiable; the open questions at the end of
each design doc are.

## Prior art and credits

- **Moose / FamixNG** (Pharo) — the trait-based metamodel is FamixNG's idea,
  reimplemented as data in TypeScript.
- **Spoon** (INRIA) — the Java source model that makes classpath-free
  extraction possible.
- **CodeCity** (Wettel & Lanza) — the city metaphor; codegraph adds
  provenance-aware arcs and time.
- **Structure101** — the tangle and feedback-set reports follow its
  "offending dependencies" idea.
- **Gource** and Adam Tornhill's *Your Code as a Crime Scene* — the history
  replay and the hotspot, ownership and co-change analyses.
- **Specy** — the domain vocabulary the explanations are written in.

## License

[MIT](LICENSE). Copyright (c) 2026 Defsquare.
