# Codegraph — CLAUDE.md

Codegraph extracts dependencies between code entities (classes, functions,
modules) from multi-language corpora — including non-compilable legacy — into a
trait-based metamodel (FamixNG-style), and analyzes the result in TypeScript:
dependency graphs, coupling, architecture, and eventually a **3D "code city"
visualization** (Three.js) of the code structure.

Pipeline: per-language **extractors** (Java/Spoon first) → versioned
**`model.jsonl`** interchange files → TypeScript **analyzer** → reports and the
**city renderer**.

The full implementation plan, milestones, and locked design decisions live in
`PLAN.md`; the conceptual reference for every concept, its attributes, and its
relations is `METAMODEL.md` — read them before structural changes.

## Architecture

```
extractors/java/     Maven project (Spoon, noClasspath) → emits model.jsonl. JVM code
                     only. Also builds a GraalVM native binary per platform, which
                     embeds the Java API distilled from ct.sym (an image has no JVM
                     class library for ECJ to borrow).
extractors/csharp/   .NET 10 project (Roslyn, NO MSBuild: one compilation over
                     every *.cs, BCL reference pack embedded) → emits
                     model.jsonl. Published as one self-contained binary per OS.
extractors/typescript/ pnpm workspace package `codegraph-typescript` (the
                     compiler API: ONE program over every *.ts under the roots,
                     a tsconfig read for resolution options only, no build, no
                     node_modules needed) → emits model.jsonl. Runtime dependency:
                     `typescript` alone — never @codegraph/* (a boundary test).
extractors/elixir/   Mix project `codegraph_elixir` (the compiler's PARSER as a
                     library: `Code.string_to_quoted/2` + a lexical resolver + an
                     OTP module/export table baked at compile time; no compile, no
                     deps/) → emits model.jsonl. Shipped as an escript (Elixir
                     embedded, Erlang/OTP on the machine). `mix codegraph.trace`
                     writes the compiler trace `--trace` merges as `generated`
                     edges. No runtime dependency.
extractors/ruby/     Cargo package `codegraph-ruby` (Prism, CRuby's own parser, as a
                     LIBRARY through its Rust bindings + a lexical constant resolver
                     + a table of what the VM defines, distilled from RBS `core/`
                     and committed; nothing is run, no bundle read) → emits
                     model.jsonl. ONE binary: no Ruby to build it or to run it.
                     Building needs libclang (bindgen reads Prism's C headers).
                     One dependency, `ruby-prism`, pinned exactly.
                     `trace/codegraph_trace.rb` (one Ruby file, run by the USER
                     inside a booting project) writes the trace `--trace` merges:
                     `generated` mixins, `dynamic-candidate` calls, never a key.
extractors/python/   Cargo package `codegraph-python` (Ruff's parser as a LIBRARY,
                     pinned to one tag + a lexical scope and import resolver + a
                     table of the standard library distilled from typeshed and
                     committed; nothing is run, no virtual environment or
                     site-packages read, Python 2 files recovered) → emits
                     model.jsonl. ONE binary: no Python to build it or to run it.
                     The module is the FILE, keyed by its path. Only
                     `declarations.rs` may name a `ruff_*` type (a boundary test).
                     `trace/codegraph_trace.py` (one Python file, run by the USER
                     around a program that still imports) writes the trace
                     `--trace` merges: `generated` bases, `dynamic-candidate`
                     calls, never a key.
extractors/model-rs/ Rust crate `codegraph-model`: the model.jsonl WRITER the Rust
                     extractors (ruby, python) share — canonical order, surrogates,
                     the file table, JSON byte for byte as core's encoder. It
                     holds no language and no vocabulary: kinds, traits and the id
                     scheme stay in each extractor. A change here changes every
                     Rust extractor's output: run each one's suite.
extractors/metrics/  Rust crate `codegraph-metrics` (big-code-analysis 2.2.0 as a
                     LIBRARY, six tree-sitter grammars). Not an extractor: a PASS
                     over any extractor's model.jsonl that joins bca's function and
                     class spaces to measured entities on their anchors and adds its
                     own `metrics` keys (METAMODEL §3.8), never the extractor's.
                     One binary for every language (PLAN §18). No runtime dependency.
schemas/             Generated per-record JSON Schemas + the container contract
                     (README.md) — THE cross-language contract, committed.
packages/core/       @codegraph/core — traits, edges, language profiles (data),
                     Zod validation, JSON Schema export. Pure data + validation.
packages/analyzer/   @codegraph/analyzer — graph construction, derived indexes,
                     queries, metrics (coupling, cycles), exports. Pure computation.
packages/city/       @codegraph/city — the city MODEL: modules → districts,
                     types → buildings (dimensions from configurable metrics),
                     dependencies → roof-to-roof arrows. No placement, no
                     rendering. Pure computation.
packages/navigator/  @codegraph/navigator — the navigator MODEL: the browsable
                     tree (modules → types → operations/attributes) plus one
                     classified dependency row per base edge, carrying member,
                     provenance and anchor included. Pure computation.
packages/vocabulary/ @codegraph/vocabulary — the words of the model's NAMES
                     (never source): the universal splitter driven by each
                     profile's lexicon, the word classes (domain, technical,
                     keyword, short) and the role weights; the cloud's layout
                     and SVG; the carriers lookup (which names carry a word).
                     Pure computation. Its `./cloud` entry is the layout alone
                     and imports nothing: the one value a frontend may take.
packages/dataop/     @codegraph/dataop — the model LOWERED into a Specy Data &
                     Operation model (`.dataop`, `observed` level): `lower(graph)`
                     → a typed DataOpModel (structs, globals, operations and their
                     clauses, each with its anchor), `print(model)` → the text.
                     States what the model holds and nothing else: `opaque`, `?`
                     or a finding where it holds no fact. Per-language type
                     tables are data. A projection, never read back. Pure
                     computation (PLAN §26, docs/dataop.md).
packages/domain/     @codegraph/domain — the model and explain's READINGS lowered
                     into a Specy domain model (`.domain`, Specy's `observed`
                     conformance level): `lower(graph, readings)` → a
                     typed DomainModel built on dataop's lowering (modules,
                     concept elements, enums, fields, references, identity,
                     an aggregate's entities, `for`, `about`) and behaviour
                     (`behaviour.ts`: operations and their owner by the five
                     rules, `safe` against the writes, preconditions joined
                     to throw sites, `emits`, invariants, state machines,
                     commands and queries implied by a boundaries value's
                     entry points), each element and clause with its code
                     entities, anchor and basis (declared | derived |
                     claimed | said); `print(model)` → the text. The
                     readings are DECLARED here (never @codegraph/insights)
                     and pinned to explain's blocks by a CLI test.
                     `codegraph domain` projects explain's prompt-3 records
                     into them; a contexts file folds modules into contexts.
                     Imports core, analyzer and dataop alone (a boundary
                     test). Pure computation (PLAN §31.7, docs/domain.md).
packages/behaviour/  @codegraph/behaviour — WHAT THE CODE DOES WHEN THE OUTSIDE
                     CALLS IT: `buildBehaviour(graph, boundaries)` → a
                     `codegraph.behaviour/1` document (every classified entry
                     point, each operation's own steps once, the raise sites as
                     rules, structures, exits), `renderPage(document)` → one
                     self-contained HTML page. Depends on core and analyzer
                     only; reads no source; never stored (PLAN §27,
                     docs/behaviour.md).
packages/scenarios/  @codegraph/scenarios — for each rule of an entry point, a
                     run it refuses and a run that succeeds (PLAN §32). Built:
                     the TARGETS (M32a): `targetsOf(document, selection)` →
                     a `codegraph.scenarios/1` document (one entry's request
                     rules in flow order, each with its path, `outer`, and the
                     readings `own` and `before`; stored rules refused or
                     counted). Reads a behaviour document and nothing else;
                     "request path" is behaviour's exported walk (`reachOf`),
                     never restated. And the JOIN (M32b): `joinOf` → the
                     same document plus `join` and each target's `joined`
                     (a DERIVATION: which refusal of the model a raise site
                     is, by line anywhere in the lowered model —
                     `refusalsOfDomain` — or by code within the entry's
                     command in a `codegraph.refusals/1` document through
                     a twin document — `parseRefusals`, `parseTwin` — with
                     its findings). Imports behaviour, analyzer, core, and
                     domain for its TYPES only (a boundary test). Pure
                     computation (docs/scenarios.md).
packages/insights/   @codegraph/insights — the bottom-up EXPLANATION walk: units
                     (operations → types → modules), SCC-condensed walk order,
                     context packs, prompts, Merkle fingerprints, plan/run, the
                     insights STORE (a port + a SQLite adapter handed an open
                     database) and its export, the `.insights.jsonl` side-car
                     (Specy domain vocabulary). The engine asks its question
                     through ONE seam (`WalkSpec`): explain is the built-in
                     spec; a `codegraph.walk/1` DEFINITION (data: a task per
                     level, instructions, a closed field grammar → Zod) is
                     another; a SELECTION (analyzer selectors, nearest-container
                     rule, closure) picks the units asked, never the units
                     walked. ONE STORE PER WALK: `<model>.N.walk.db`/`.jsonl`,
                     header `codegraph.walkRecords/1`, refused to any other
                     walk. Pure computation: source, model calls and the
                     database are injected.
packages/llm/        @codegraph/llm — LlmClient (the PORT) + its adapters: OpenRouter
                     (SDK), Cloudflare AI Gateway (REST), Claude Code headless
                     (subprocess: `claude -p`, found by discovery, no key) + a
                     deterministic fake. The Anthropic API (key) is a named empty
                     slot (PLAN §21.6). The ONLY package that may import @openrouter/sdk.
packages/cli/        @codegraph/cli — `codegraph` command.
packages/viz/        @codegraph/viz — Three.js code city: renders a laid-out
                     city.json artifact (its ONLY input; guard-enforced). The
                     ONLY package that may import three. Exports ONE thing,
                     `mountCityView(host)`, which navigator-ui embeds; its own
                     Vite app is the standalone page (replay/history).
packages/navigator-ui/ @codegraph/navigator-ui — React model navigator, six
                     tabs: Navigate (virtualized tree + fan-in/fan-out
                     evidence), City (the viz view, full-width, a building's
                     panel opens it in Navigate), Graph (Cytoscape+fcose
                     dependency graph, module/type modes), Cycles (the
                     artifact's precomputed tangle report), Coupling (ranked
                     metrics), Vocabulary (the selected scope's words as a
                     cloud and a table). Reads navigator.json + city.json +
                     vocabulary.json (guard-enforced), plus TWO lookups:
                     `insight.json?id=…`, the selected type's or module's LLM
                     explanation, shown as an inference, never a fact; and
                     `carriers.json?term=…`, the names that carry a word.
                     It imports @codegraph/insights not even for types, and
                     @codegraph/vocabulary for types plus its `./cloud` layout.
                     The ONLY package that may import react and cytoscape; the
                     city comes through @codegraph/viz, never through three.
                     Vite app, no library.
apps/desktop/        The desktop app (Tauri 2): a Cargo workspace — `discovery/`
                     (the extractor catalogue looked up on PATH/Homebrew, written as
                     the daemon's registry; pure Rust, tested anywhere) and
                     `src-tauri/` (window, menu, dialog, drag-and-drop, the
                     single-executable `codegraph` as its ONE sidecar; needs the
                     platform's WebKit to compile). No model logic in Rust; the
                     page it shows is the daemon's, with no Tauri IPC.
plugin/              The Claude Code plugin `codegraph` (PLAN §24): the discovery walk
                     as skills (`discover` + one per step + `query`), `references/`
                     (`capabilities.md` GENERATED from the profiles), `queries/*.sql`
                     (the SQL the website's discover pages show, held equal by a
                     test), `evals/` (`claude plugin eval` cases). Text and SQL,
                     nothing executable; versioned with the CLI. The repository
                     root's `.claude-plugin/marketplace.json` lists it alone.
fixtures/            Reference corpora + expected model.jsonl snapshots.
```

### Hard boundaries (convenience does not override architecture)

- **`core`, `analyzer`, `city`, `navigator`, `vocabulary`, `dataop` and `domain` never import Three.js or React**
  — they must run in Node with no DOM. `viz` reads the city model and
  `navigator-ui` the navigator model; neither mutates its model and neither
  re-derives graph facts the analyzer already computes.
- **A frontend imports its model package for TYPES ONLY.** A value import
  drags the whole Node pipeline (→ analyzer → core, zod, `node:sqlite`) into
  the browser bundle and breaks the build. Constants a frontend needs — the
  artifact `kind`, the dependency-role vocabulary — are restated as literals
  and pinned equal to the package's own by a test.
- **Extractors contain no metamodel intelligence.** They emit JSON conforming
  to `schemas/` — the per-record schemas AND the container contract — and
  nothing else. All trait/profile/validation
  logic lives once, in `core`. An extractor in any language (Java, Go, .NET…)
  must be able to conform using only the published schema.
- **The interchange is line-based and closed.** One JSON record per line,
  sections in order, identity as `(m, s, d)`, every reference a file-scoped
  surrogate — so a dangling reference is unwritable, not merely reportable. A
  producer that cannot close a reference drops it and says so.
- **`core` owns the vocabulary.** Trait names (`TNamed`, `TInvocable`,
  `TAttachedTo`…), edge kinds, and provenance values are canonical — never
  rename or alias them locally.
- **Only `packages/llm` talks to a model provider.** `@openrouter/sdk` is
  imported in exactly one file there (a boundary test scans the workspace);
  `insights`, `core`, `analyzer` and the CLI never open a socket, and every
  test in the workspace runs against the fake client or a fake transport.
  Explanations live in `<model>.insights.db` and its export, the side-car
  `<model>.insights.jsonl` — never in `model.jsonl`/`model.db`.
- **The plugin imports nothing and nothing imports it.** `plugin/` is
  markdown, SQL and JSON (and its eval cases): no binary, hook, MCP server or
  `package.json`, no executable file; the workspace does not list it. A skill
  reaches codegraph only through the command line, so every command a skill
  writes is parsed with its `CommandSpec` (`plugin-commands.test.ts`): a flag
  renamed in `args.ts` breaks a test, not a walk. Its version is the root
  `package.json`'s, in `plugin.json` and in the marketplace entry.
- **The insights store is not a cache.** `model.db` is rebuilt on any doubt
  because the model says everything it holds; `<model>.insights.db` holds what
  was PAID for, so it is migrated (never regenerated), a newer or foreign file
  is refused with its bytes untouched, and there is no silent fallback to the
  JSONL. `decode → import → export` of a side-car is the identity — a tested
  property; any change to the store must keep it.

## Stack

- TypeScript, strict mode, `"module": "NodeNext"`; Node ≥ 22; pnpm workspace
- Zod v4 — one definition per trait yields the TS type, the runtime validator,
  and the JSON Schema (`z.toJSONSchema()`)
- Vitest + fast-check (property-based tests); tsup for builds
- Java 17+ / Maven / Spoon / Jackson for `extractors/java`
- (future) Three.js + Vite for `packages/viz` — Three.js must never leak into
  other packages' dependency graphs

## Commands

```bash
pnpm install
pnpm -r build                 # build all TS packages
pnpm -r test                  # all tests (unit + property)
pnpm run gen:schemas          # regenerate schemas/*.schema.json from core (commit the result)

cd extractors/java && ./mvnw package    # Maven Wrapper — `mvn` is NOT installed
java -jar target/codegraph-java.jar --src <dir> --out model.jsonl
# the jar needs a JDK on PATH; non-interactive shells do not source sdkman:
#   export JAVA_HOME="$HOME/.sdkman/candidates/java/25.0.4-tem"
./bin/codegraph-java --src <dir> --out model.jsonl   # the jar, from the repo root, on the first Java 17+
#   in JAVA_HOME, on PATH or under ~/.sdkman — no export needed
./build.sh --java --native             # GraalVM binary for THIS platform only —
                                       # native-image cannot cross-compile, so CI
                                       # builds one RID per runner
extractors/java/dist/<rid>/codegraph-java --src <dir> --out model.jsonl
#   needs nothing installed: it carries the Java API distilled from ct.sym

cd extractors/csharp && dotnet test -c Release   # needs the .NET 10 SDK (see extractors/csharp/README.md)
./build.sh --csharp                              # publish the host binary → extractors/csharp/dist/<rid>/codegraph-csharp
./build.sh --csharp --publish-all                # linux-x64/arm64, osx-x64/arm64, win-x64 — all from this host
./test.sh --csharp                               # dotnet test + the published binary must reproduce the snapshot
extractors/csharp/dist/linux-x64/codegraph-csharp --src <dir> --out model.jsonl
./bin/codegraph-csharp --src <dir> --out model.jsonl   # the same, for THIS host's RID
#   runtime-only or SDK forms (dotnet <dll>, dotnet run): docs/csharp-extractor.md

./build.sh --ts --sea                  # ONE Node single-executable of the CLI + daemon + both frontends
packages/cli/dist-sea/<rid>/codegraph --version           # for THIS platform only (the image is this Node)
node packages/cli/scripts/sea-smoke.mjs packages/cli/dist-sea/<rid>/codegraph   # its five gates (test.sh runs it)

pnpm --filter @codegraph/desktop tauri:dev     # the desktop shell (after --sea): copies the image as the
#   sidecar, then `tauri dev` — needs Rust + the platform's WebKit (apps/desktop/README.md)
cd apps/desktop && cargo test -p codegraph-discovery   # the discovery crate alone, no WebKit needed
node scripts/homebrew/render.mjs --version X.Y.Z --sums SHA256SUMS [--npm-sha256 HEX] --out tap
#   the Homebrew cask + formulae the release job pushes to defsquare/homebrew-tap (docs/distribution.md);
#   `node --test scripts/homebrew/render.test.mjs` pins the templates to the release's asset names

./bin/codegraph-typescript --src <dir> --out model.jsonl   # after `pnpm -r build`; no other toolchain
./bin/codegraph-typescript --src packages --src extractors/typescript --out codegraph.jsonl   # self-hosting
#   docs/typescript-extractor.md; `test.sh --ts` checks the built bundle against fixtures/typescript

./build.sh --elixir                                 # mix escript.build → extractors/elixir/dist/codegraph-elixir
./bin/codegraph-elixir --src <dir> --out model.jsonl   # needs Erlang/OTP 27+ on PATH (or ~/.local/share/beam)
./bin/codegraph-elixir --src <dir> --deps <dir>/deps --trace <dir>/codegraph-trace.jsonl --out model.jsonl
#   docs/elixir-extractor.md; `test.sh --elixir` = mix test + the escript must reproduce fixtures/elixir
#   the trace, inside the project: ERL_FLAGS="-pa <repo>/extractors/elixir/_build/dev/lib/codegraph_elixir/ebin" mix codegraph.trace

./build.sh --ruby                                   # cargo build --release → extractors/ruby/target/release/codegraph-ruby
./bin/codegraph-ruby --src <dir> --out model.jsonl  # needs nothing installed — no Ruby
./bin/codegraph-ruby --src <dir> --out model.jsonl --explain-dropped   # + stderr: dropped <reason>: <file>:<line> <what>
./bin/codegraph-ruby --src <dir> --trace <dir>/codegraph-trace.jsonl --out model.jsonl
#   the trace, inside a project that boots (it RUNS the project's code — the extractor never does):
#   ruby -r<repo>/extractors/ruby/trace/codegraph_trace -e 'require "./config/environment"; Rails.application.eager_load!'
#   docs/ruby-extractor.md: the dropped-site reasons, the audit, the Packwerk and boot-time oracles
#   Rust ≥ 1.94 and libclang to BUILD (build.sh/test.sh lend bindgen GCC's builtin headers when clang's are
#   missing — a bare `cargo build` there fails on limits.h); `test.sh --ruby` = cargo test + the release
#   binary must reproduce fixtures/ruby. CODEGRAPH_UPDATE_SNAPSHOTS=1 cargo test --manifest-path
#   extractors/ruby/Cargo.toml rewrites the snapshot; the core table: extractors/ruby/README.md

./build.sh --python                                 # cargo build --release → extractors/python/target/release/codegraph-python
./bin/codegraph-python --src <dir> --out model.jsonl   # needs nothing installed — no Python
./bin/codegraph-python --src <dir> --out model.jsonl --explain-dropped   # + stderr: dropped <reason>: <file>:<line> <what>
./bin/codegraph-python --src <dir> --import-root <dir>/lib --out model.jsonl   # a root the layout does not betray (PYTHONPATH)
./bin/codegraph-python --src <dir> --trace <dir>/codegraph-trace.jsonl --out model.jsonl
#   the trace, inside a project that still imports (it RUNS the project's code — the extractor never does):
#   [CODEGRAPH_TRACE_CALLS=1] python <repo>/extractors/python/trace/codegraph_trace.py -m pytest
#   docs/python-extractor.md: the import order, the provenance tiers, the dropped-site reasons, the audit, the oracles
#   Rust ≥ 1.98 (the pinned Ruff tag's floor) and a C compiler to BUILD; `test.sh --python` = cargo test (the
#   shared writer's, the extractor's, the stdlib-table generator's) + the release binary must reproduce
#   fixtures/python. CODEGRAPH_UPDATE_SNAPSHOTS=1 cargo test --manifest-path extractors/python/Cargo.toml
#   rewrites the snapshot; a change to extractors/model-rs also needs `test.sh --ruby`
./bin/codegraph-python --licenses      # the embedded notice (every linked crate, typeshed's Apache-2.0/MIT);
#   after a dependency change: node extractors/python/scripts/licenses.mjs > extractors/python/THIRD-PARTY-LICENSES.txt

./build.sh --metrics                                # cargo build --release → extractors/metrics/target/release/codegraph-metrics
./bin/codegraph-metrics model.jsonl [--src DIR] [--out FILE] [--audit]   # after ANY extractor; in place by default
#   Rust ≥ 1.94 to build, nothing to run; docs/metrics.md. `test.sh --metrics` = cargo test: the join's unit
#   tests + the six fixtures/<lang>/expected/model.metrics.jsonl byte for byte (and a re-run is the identity);
#   CODEGRAPH_UPDATE_SNAPSHOTS=1 cargo test --manifest-path extractors/metrics/Cargo.toml rewrites them
./bin/codegraph-metrics model.jsonl --history [--ref REV]   # + model.history-metrics.jsonl: git history per
#   file and per entity at the model's commit — a SIDE-CAR, never the model (PLAN §18.2); then
./bin/codegraph serve model.jsonl --height history-file:churn_recent --carry history:risk_score
./bin/codegraph-metrics --licenses     # the embedded third-party notice (big-code-analysis is MPL-2.0);
#   after a dependency change: node extractors/metrics/scripts/licenses.mjs > extractors/metrics/THIRD-PARTY-LICENSES.txt

./bin/codegraph analyze model.jsonl --report deps  # after `pnpm -r build`
./bin/codegraph analyze model.jsonl --report deps|coupling|cycles --level directory [--depth N]
#   every entity folded to the directory of its file (N segments below the model root); a third fold
#   level, in fold.ts and fold-sql.ts, held equal. Only where the extractor writes directories
#   (TypeScript, PLAN §28): elsewhere it equals --level module. Also on `codegraph export`
./bin/codegraph analyze model.jsonl --report entrypoints --boundaries plugin/references/stacks/spring.json [--json]
./bin/codegraph analyze model.jsonl --report outbound --boundaries FILE   # one row per call into a stub a rule names
./bin/codegraph analyze model.jsonl --report reach --boundaries FILE --from entries|ID [--via facts|candidates|dispatch] [--max-depth N]
#   a codegraph.boundaries/1 file (an M23 stack table reads as its inbound half): rules as data, applied in
#   @codegraph/analyzer (src/boundaries/), never stored; the inventory equals entry-points.sql and the slice
#   reach.sql on every fixture (boundaries-oracle.test.ts); docs/boundaries.md, website reference/boundaries
#   inbound.concepts / outbound.concepts match explain's type concepts: the store beside the model is opened READ-ONLY
#   ([--insights FILE] names another, on analyze, walk and explain); without one those rules are not evaluated (BD-11)
./bin/codegraph boundaries propose model.jsonl [--out FILE] --estimate   # a model writes a boundaries file from censuses (two calls)
#   checked on receipt: a name the census did not show, a rule with no row, dropped and listed; a broad rule flagged;
#   a file a person edited is never replaced (FILE.proposed + a diff on stdout); docs/boundaries.md BD-10
./bin/codegraph boundaries audit model.jsonl --boundaries FILE [--threshold 0.8]   # after the shipped walk
#   plugin/walks/boundaries-audit.json (`sample`: 5 rows per inbound rule, docs/insights.md IN-14): precision per rule
./bin/codegraph serve model.jsonl                  # navigator + City tab at http://localhost:4177
#   binds EVERY interface by default; --host 127.0.0.1 keeps it local
./bin/codegraph serve --app --data-dir DIR --extractors registry.json   # the desktop app's daemon (M14a)
#   loopback, ephemeral port, ONE stdout line {"port","token"}; every route under /<token>/;
#   POST /jobs {src} runs a registry entry (or opens a model.jsonl) and builds the page;
#   exits when stdin closes. registry.json = [{ name, path, extensions: [".java"], launch?, env?, role? }]
#   role "pass" (codegraph-metrics): claims no files, runs `<pass> <model> --src <dir>` after the extractor
./bin/codegraph city model.jsonl --layout --out city.json        # the artifacts alone
./bin/codegraph navigator model.jsonl --out navigator.json
./bin/codegraph vocabulary model.jsonl [--level module|type] [--scope ID] [--drift FILE] [--svg FILE]   # the names' words
./bin/codegraph dataop model.jsonl [--out FILE] [--name NAME] [--boundaries FILE] [--scope SEL]   # a Specy Data & Operation
#   model (.dataop, observed): structs, globals, operations with depends on / uses / reads / writes / errors; the summary of
#   what was not lowered on stderr; docs/dataop.md. Snapshot: fixtures/java/expected/model.dataop
#   (CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/dataop test fixtures)
./bin/codegraph domain model.jsonl [--boundaries FILE] [--contexts FILE] [--insights FILE] [--level module|directory] [--depth N] [--out FILE]
#   explain's prompt-3 answers and the model as a Specy domain model (.domain, observed): concepts, fields, operations and
#   their owners, events, commands, each with its basis and findings; reads <model>.insights.db READ-ONLY and stops without
#   one; a note when the store's entries are not the file's; docs/domain.md. Snapshots: fixtures/{java,typescript}/expected/
#   model*.domain (CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/domain test)
#   --contexts: a codegraph.contexts/1 file (fixtures/typescript/contexts.json): each module in ONE context (named twice:
#   refused), the rest in one named after the model; the map's pattern the file's, its position the import graph's (DM-24/25)
./bin/codegraph domain contexts model.jsonl [--out FILE] --estimate   # a model proposes the contexts file in one call,
#   checked on receipt as boundaries propose's; a file a person edited is never replaced (FILE.proposed + a diff); DM-26
./bin/codegraph behaviour model.jsonl --boundaries FILE [--out behaviour.json] [--html behaviour.html] [--via dispatch] [--exclude SEL]...
#   every entry point with its flow, its rules (raise sites: code, message, conditions), its structures and its exits; the page
#   is one self-contained file; docs/behaviour.md
./bin/codegraph scenarios targets model.jsonl --boundaries FILE --entry ID|NAME [--fail RULE]... [--pass RULE]... [--exclude SEL]... [--json] [--out FILE]
#   one entry's rules on its request path in flow order (path, outer conditions, own and before as readings); a RULE is a
#   number, a code or CODE@file:line; a stored rule named is refused; docs/scenarios.md. Fixture: fixtures/scenarios (its
#   text and JSON pinned there: CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test scenarios)
./bin/codegraph scenarios join model.jsonl --boundaries FILE --entry ID|NAME [--fail RULE]... (--refusals FILE --twin FILE | [--insights FILE] [--contexts FILE]) [--json] [--out FILE]
#   the targets joined to the refusals of the entry's command: by code (a codegraph.refusals/1 document, the synthesis's,
#   through the twin document's binding of the entry's declared name) or by line (the model codegraph domain lowers from
#   <model>.insights.db, read-only); findings no-command, no-model-rule, shared-code, model-only, stored-only;
#   docs/scenarios.md SC-10..SC-14. Fixture: fixtures/scenarios (refusals.json, twin.json, readings.json; join pins there)
./bin/codegraph analyze model.jsonl --report flow --boundaries FILE --from entries|ID [--via dispatch] [--max-depth N] [--exclude SEL]... [--format mermaid]
#   the ordered call tree behind an entry point: calls, raises (with what the site writes), exits; docs/boundaries.md BD-12
./bin/codegraph serve model.jsonl --height vocabulary:order --height-scale sqrt   # where one word lives, in the city
./bin/codegraph explain model.jsonl --src DIR --dry-run   # the walk plan, no call
./bin/codegraph explain model.jsonl --src DIR --estimate --price-in 0.10 --price-out 0.60   # tokens in/out + cost, no call
OPENROUTER_API_KEY=… ./bin/codegraph explain model.jsonl --src DIR [--max-calls N] [--yes]
#   [--model SLUG] (default per provider: openai/gpt-5.6-luna on openrouter/cloudflare, sonnet on claude-code)
#   [--rollup-model SLUG] (types+modules; defaults to --model)
#   prints the estimate on stderr and asks [y/N] first; --yes (required without a TTY) skips it
#   or CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… [--provider cloudflare]
#   or ./bin/codegraph explain model.jsonl --src DIR --provider claude-code [--claude-path FILE]
#     the installed, logged-in Claude Code in headless mode (`claude -p`, one process per call, Sonnet, no key);
#     the binary: --claude-path, else CLAUDE_CODE_PATH, else `claude` on PATH, else the known install locations.
#     --provider auto (default) takes the one configured; with several: OpenRouter, Cloudflare, then Claude Code.
#     --max-tokens does not apply to claude-code (noted, ignored); --concurrency N is N processes
#   → model.insights.db (the working copy: one commit per finished unit) and its export
#     model.insights.jsonl, both beside the model; re-runs redo only what changed
./bin/codegraph explain model.jsonl --export               # the side-car from the store (after a killed run); no model read
./bin/codegraph explain model.jsonl --import FILE [--yes]  # REPLACE the store's records with a side-car's; asks first
./bin/codegraph insights model.jsonl                       # the store's summary: records, concepts, what is owed, spend
./bin/codegraph insights model.jsonl --concept aggregate   # a list (also --level, --min/--max-confidence, --limit)
./bin/codegraph insights model.jsonl --id ID               # one explanation whole; --failures, --runs, --json
#   reads <model>.insights.db and NOTHING else (not the model, no provider); writes nothing
#   a store holds prompt-3 records and records of before until a run replaces them: --id prints the prompt, what the
#   checks removed on receipt, a prompt-3 block field by field (references as ids), a record of before as JSON (IN-18)
./bin/codegraph serve model.jsonl --insights FILE          # the explanation panel's store, if not beside the model
./bin/codegraph query model.jsonl "SELECT …" [--param NAME=VALUE] [--param-file NAME=FILE] [--json|--csv]
#   ONE read-only statement over the store, views node + dep created; --views prints their SQL
./bin/codegraph history h.jsonl --report hotspots --model model.jsonl [--rank …]   # hotspots joined with a model
claude --plugin-dir plugin                                 # the discovery skills from this checkout
claude plugin validate . --strict                          # the marketplace + the plugin (the test suite validates plugin/ alone)
CODEGRAPH_UPDATE_SNAPSHOTS=1 pnpm --filter @codegraph/cli test plugin-capabilities   # regenerate capabilities.md
claude plugin eval plugin --scaffold                       # the eval suite: PAID sessions, before a release, never CI
claude plugin tag plugin --push                            # at a release: codegraph--vX.Y.Z (docs/distribution.md)
./bin/codegraph walk model.jsonl --src DIR --prompt "…" --include 'edge:annotationUse>name:Audited' --dry-run
#   your question, bottom-up, of the selected units (--include/--exclude SEL, --levels, --closure);
#   every explain run flag; → model.adhoc.walk.db + .jsonl (--name N: model.N.walk.*), never explain's store
./bin/codegraph walk model.jsonl --src DIR --prompt "…" --roots entries|sources|SEL [--max-depth N] [--via facts|candidates|dispatch] --boundaries FILE --estimate
#   ask only what lies within N breadth-first steps of the roots (definition keys roots, reach; docs/insights.md IN-11): the
#   plan prices units and tokens per depth first; --max-calls skips the farthest. The terms entry[:KIND], outbound[:KIND],
#   rule:NAME read --boundaries FILE (walk and explain; without it they are an error; docs/boundaries.md BD-9)
./bin/codegraph walk model.jsonl --src DIR --prompt "…" --name N --direction down --levels operation --roots SEL [--layering nearest|all-callers] [--max-dependents N] [--quotes explain|NAME] --dry-run
#   the order turned over (docs/insights.md IN-13): an operation is asked after the operations in reach that call it and is
#   shown their answers; the plan prints the cone an edit re-asks. --quotes reads another walk's store, read-only.
#   A walk only: explain walks up. A definition opts in to stub members with context.members (IN-12); plugin/walks/ ships three
./bin/codegraph walk --print-definition [explain]          # a codegraph.walk/1 file to start from; no model read
./bin/codegraph walk model.jsonl --src DIR --walk FILE [--name N] [--estimate]   # task per level, instructions, answer fields
#   output tokens per block: operation 500, type/module 620, measured on ONE PetClinic run (sonnet,
#   claude-code, no field declared; module and fields unmeasured); docs/insights.md IN-9 "Cost"
./bin/codegraph explain model.jsonl --src DIR --levels operation,type,module,directory [--no-directories] --estimate
#   where the extractor writes directories (PLAN §28, docs/insights.md IN-16), on explain and walk: each prompt
#   shows the directories above its unit BY DEFAULT (context.directories; adding a file then re-asks every unit
#   below its directory; --no-directories or `false` in a definition turns it off; a model without directories
#   keeps every byte). The level `directory` is opt-in: asked after its files and subdirectories, named or not
#   walked at all
./bin/codegraph explain model.jsonl --src DIR [--no-rules] --estimate
#   RULES (PLAN §30, docs/insights.md IN-17), explain only, ON by default: each asked operation also answers the
#   rules it holds itself (guard | branch | loop: predicate, inputs, effects, else arm, line), its source shown
#   numbered. Checked on receipt: a rule on a line its own source did not show is dropped; each effect gets
#   `matched` true | false | null from the facts, never from the model. `rules` absent = not asked, [] = none found.
#   The plan's `rules:` line prices them (145 output tokens per expected rule, fitted on two live runs of prompt 3) and counts the operations a store explained
#   before is asked again; --no-rules (a --walk file: answer.rules false) keeps every byte of before
./bin/codegraph explain model.jsonl --src DIR --no-boundaries --estimate   # a store whose header names `entries` refuses a run without its file; this folds them back (IN-15, PLAN §31.6; walk too)
./bin/codegraph insights model.jsonl --rules [--kind guard|branch|loop] [--unmatched] [--json]
#   every rule of explain's store, one line each, effects marked [matched] / [unmatched] / [unchecked]; the summary
#   and --id say which operations were explained without their rules
./bin/codegraph explain model.jsonl --src DIR --exclude 'file:**/generated/**' --instructions @context.md
#   explain customized (also --include, --levels, --closure, --walk FILE); --scope a,b = --include id:a --include id:b
./bin/codegraph insights model.jsonl --walk N [--id ID]    # a walk's store (or --store FILE: whichever walk its header names)
./bin/codegraph insights model.jsonl --claims [--id ID] [--json]   # every <model>.N.walk.db beside the model as claims
#   (codegraph.claims/1: per entity, each declared field + walk, version, digest, model, confidence, checks lost);
#   not explain's store; read-only; one unreadable store refuses the answer. A walk field "anchor" / "entity" is
#   checked on receipt against what the prompt showed: a list item dropped, a field nulled (docs/insights.md IN-10)
```

## Metamodel invariants (violating these is a bug, not a style choice)

1. **Traits, not hierarchy.** An entity is `{id, kind, traits[], ...trait keys}`.
   Never introduce an entity class hierarchy; capabilities compose as traits.
   The canonical test: a Clojure fn-var is `TNamed + TStructural + TInvocable`.
2. **Provenance on every edge**, always one of `declared | derived |
   dynamic-candidate | generated`. Never mix facts and inferences — an analysis
   that needs facts only filters on `declared`.
3. **Evidence everywhere:** entities and edges carry `anchor {file, span}`.
4. **Outgoing edges only.** Inverse indexes — incoming invocations, subtypes,
   importers, and `children` (the inverse of the stored `parent`) — are derived
   in memory by the analyzer, never serialized. v1 files still carry `children`;
   M6 drops the key while `TWithChildren` stays a declared trait.
5. **Containment ≠ attachment.** `TChildOf`/`TWithChildren` = where it is
   written; `TAttachedTo` = what it semantically belongs to. Distinct, both kept.
6. **Stub discipline:** external types are degraded `isStub` nodes; their edges
   are kept. Internal-only view = filter stubs. Membership is decided by a
   **whitelist of corpus-declared ids — never by package/name prefix**
   (Spoon noClasspath invents plausible FQNs).
7. **Identity is the natural key** `(lang, module, symbol, disambiguator?)`.
   A rendered id (`lang:module/symbol#disambiguator`, from core's `renderId`)
   is a display projection and is **never parsed** — v1 files carry only the
   rendered form, so the analyzer compares those strings as opaque tokens;
   from M6 the key is carried structurally and compared component-wise. `/` and
   `#` are reserved in the key's components so rendering stays injective (two
   keys can never collide into one id); encoding-level surrogates are not
   identity and never leave the file that assigns them.
8. **Profiles are data.** A language profile must be specifiable without being
   implemented. Validation: `required ⊆ traits ⊆ required ∪ optional` per kind.
9. **Import graph is the first-class layer** — the only one comparable across
   all languages. Cross-language analyses use the intersection of the profiles
   involved.
10. **Graph closure is a tested property:** no edge, parent, or child may point
    to an unknown id (stubs count as known). Enforced by the property suite,
    not by convention.

## Code city visualization rules (when `packages/viz` exists)

- **Meaning controls appearance.** Every visual channel (height, footprint,
  color, glow) maps to a documented metric (LOC, fan-in, kind, provenance…).
  Color is semantic — never reused for aesthetics alone; no decorative effects.
- **The city renders the model, honestly.** Derived/`dynamic-candidate` edges
  must be visually distinguishable from `declared` facts. Never draw a
  relationship the model does not contain.
- **Per-frame paths allocate nothing.** Reuse vectors, colors, materials;
  instanced meshes for buildings. Visual richness does not permit GC pressure
  in the render loop.
- **Judge visible work at user-facing camera angles** — review screenshots of
  the actual render, not coordinates in code.

## Engineering rules

### Red-Green TDD is mandatory, properties as contract
- Every bug fix starts with the smallest deterministic failing test.
- The property suite (closure, no self-reference `from !== to`, provenance set,
  profile validity, deterministic sorted output) runs against **every**
  extractor output — it is the acceptance gate for any new extractor.
- Extractor cross-validation: when two extractors cover one language, the
  richer one (Spoon) is the oracle; the other's edge set must be a subset.
  Any gap is a missed resolution case, not noise.
- Never move a knob to keep an assertion green — when a test breaks because
  the model improved, restate it as the durable property it guards.

### Verify the deliverable
- Before handing off: `pnpm -r test`, `pnpm -r build`, typecheck green; for the
  Java extractor, `./mvnw package` + schema validation of its output.
- Verify new code is actually **imported, constructed, and called** — an
  unwired subsystem is not delivered.
- If `schemas/` changed, it was regenerated (`pnpm run gen:schemas`) and
  committed together with the `core` change that caused it.
- For visual changes: exercise them in the browser and read the resulting
  screenshot before claiming they work.

### Style
- Strict typing throughout; make state ownership visible.
- Comments explain constraints and non-obvious invariants, not narration.
  Keep per-function comments to 1–3 lines.
- Language-specific extraction quirks (e.g. "Spoon invents FQNs in
  noClasspath") belong as documented `notes` in the language profile, not as
  tribal knowledge in comments.

### Git
- Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`,
  `test:`), subject < 50 chars, present tense; scope by package when useful
  (`feat(core): …`, `feat(extractor-java): …`).
- Describe what the commit actually did — inspect the diff before naming it.
- One logical change per commit/PR. Never amend or force-push without an
  explicit request.
