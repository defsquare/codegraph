# Running the Elixir extractor

`codegraph-elixir` reads Elixir source and writes a `model.jsonl` — the same
interchange the Java, C# and TypeScript extractors write, validated by the
same contract (`schemas/README.md`). It is the **parser as a library**
(PLAN.md §16): nothing is compiled, no `deps/` is read, and a file the parser
rejects is skipped and counted. This page is about running it; what the
model says is in `packages/core/src/profiles/elixir.ts` (the profile's
`notes`) and the fixture's `fixtures/elixir/README.md`.

> **Status (M15c):** the full model, `--deps`, and the `--trace` enrichment
> (`mix codegraph.trace` inside a project that compiles). Audited on the
> Elixir standard library, Phoenix and Plausible; a Burrito binary is the
> remaining distribution step.

## 1. From a clone

The extractor is a Mix project under `extractors/elixir`, built into an
**escript** — one file with Elixir embedded, which needs Erlang/OTP on the
machine that runs it (the jar's JDK):

```bash
./build.sh --elixir                     # mix escript.build → extractors/elixir/dist/codegraph-elixir
./bin/codegraph-elixir --src lib --out model.jsonl
./test.sh --elixir                      # mix test + the escript must reproduce fixtures/elixir/expected/model.jsonl
./build.sh --elixir --native            # + the Burrito binary for THIS host → extractors/elixir/dist/<rid>/codegraph-elixir
```

The **Burrito binary** is the release plus its own ERTS in one file: nothing
to install on the machine that runs it (the GraalVM image of the Java
extractor, the `dotnet publish` single file of the C# one). Building it needs
Zig 0.16.0 (`ensure_zig` in `scripts/lib.sh` looks on PATH, then under
`~/.local/share/zig`); CI's `elixir-native` job builds the Linux and macOS
ones and `test.sh` runs the same `cmp` against the snapshot on whichever
is present. Burrito caches the unpacked payload per app version under
`~/.local/share/.burrito/`: a rebuilt binary with the same version reuses
it — `codegraph-elixir maintenance uninstall` (or deleting that directory)
clears it.

`build.sh` and `test.sh` look for `elixir` on PATH, then in the user-local
install below, then in asdf/mise shims. Requirements: Elixir ≥ 1.18 (its
built-in `JSON` is the only encoder) on Erlang/OTP ≥ 27
(`extractors/elixir/.tool-versions` pins the versions CI builds with).

### Installing a toolchain without sudo

hex.pm publishes precompiled builds of both; unpacking them is enough:

```bash
base=~/.local/share/beam && mkdir -p "$base" && cd "$base"
curl -fsSL -o otp.tar.gz https://builds.hex.pm/builds/otp/ubuntu-24.04/OTP-27.3.4.tar.gz
mkdir otp && tar -xzf otp.tar.gz -C otp --strip-components=1 && (cd otp && ./Install -minimal "$base/otp")
curl -fsSL -o elixir.zip https://builds.hex.pm/builds/elixir/v1.18.4-otp-27.zip
mkdir elixir && (cd elixir && unzip -q ../elixir.zip)
export PATH="$base/otp/bin:$base/elixir/bin:$PATH"
```

(`ubuntu-24.04` is the distro the OTP build was made for; `builds.hex.pm/builds/otp/`
lists the others. On macOS, `brew install elixir`; anywhere, `mise use -g erlang@27 elixir@1.18`.)

## 2. What it reads, and how it resolves without a build

Every `*.ex` and `*.exs` under the `--src` roots (`_build`, `deps`, `.git`,
`node_modules` and `.elixir_ls` skipped), parsed with `Code.string_to_quoted/2`
— the compiler's own parser, positions included. Names resolve through a
**lexical scope** (alias/import/require/use as written, nested-`defmodule`
auto-aliases, `__MODULE__`) and an **OTP module table** the extractor embeds
at build time from the Elixir and Erlang/OTP it was built with (the ct.sym of
the Java image): a module in the table is a stub below `<otp>`, one nothing
declares below `<deps>`, and a module declared under the roots is corpus —
never decided by a name prefix. The header names the versions the table was
made from (`extractor.elixir`, `extractor.otp`).

A stub has no member entities, so an edge to one names the member its site
writes (MM-6, `docs/model-metamodel.md`, contract 1.1.0):
`"member":"lookup/2"` on the invocation `:ets.lookup(t, k)` makes,
`name/arity` with the arity the site really has. Remote calls and macros
(`Logger.info/1`), piped calls (the left side counts), captures (`&M.f/2`, a
`reference`), a local call an import of the stub provides (`config/2` under
`import Config`), `use M` (`__using__/1`), `defdelegate … to: M, as: :g`
(`g/arity`), a remote type in a typespec (`String.t()` → `t/0`, a
`reference`) and every `--trace` call name one. A field of a stub struct
(`%Ecto.Changeset{valid?: true} = cs`, `%Ecto.Changeset{cs | errors: []}`)
is one `access` to the stub module per field written, naming the field as
written with no arity (`valid?`), `isRead` in a pattern and `isWrite`
otherwise. A module written as a value or as the struct itself, an
`import`/`throws`/`interfaceImplementation` edge and any edge to a corpus
entity name none. The writer sorts `member` last among the edge's
tiebreaks, the absent one first, and writes it right after `p`.
`codegraph validate` states the coverage: `members named: 37 of 42 edges to
stubs` on the fixture, the 5 being 3 modules written as values and 2
`%Ecto.Changeset{…}` struct references.

The one thing it cannot see is code that exists only after macro expansion:
what `use Ecto.Schema` injects, a Phoenix router's routes. Those are counted
on stderr (`local_injected`) and recovered by the `--trace` enrichment
(M15c), never guessed.

**Directories** (MM-10, the header says `schemaVersion` 1.4.0). Every
directory between the model root and a corpus file is an entity of kind
`directory`, the ones that hold only directories included: `TNamed +
TModule + TWithChildren`, plus `TChildOf` with `parent` = the directory above
(none directly under the root). Its `name` is the path from the root
(`lib/acme_order`); its key is that path escaped as a file's is, an empty
symbol and the disambiguator `dir` (`ex:lib%2Facme_order#dir`). Its one
`definedIn` entry is a file-table row ending in `/`
(`{"t":"f","i":3,"path":"lib/acme_order/"}`), which no anchor names: a
directory has no line and no metrics. On the wire it names itself (`m` is
its own `i`, `s` its path, `d` `"dir"`), and every other record's `m` is the
undisambiguated module of its path. A corpus file gains `TChildOf` and
`parent` = its directory; a `defmodule` keeps its file as its parent, and
no key of a file, a module or a function changes.

The root is the one every file key already is a path from: the `--src`
root, or the deepest common ancestor of several (`--src apps/a/lib --src
apps/b/lib` keys `a/lib/a.ex` and makes the directories `a`, `a/lib`, `b`,
`b/lib`). It is no entity itself, so `mix.exs` at the root has no `parent`,
and `--src lib` and `--src .` give different directory sets by design. Read
off the corpus files' paths alone: the reserved stub modules `<otp>` and
`<deps>` stay flat; `deps/` and `_build/` are never walked and `--deps`
reads exports only, so no directory comes from a dependency; `--trace` adds
edges, never an entity, so a traced model has the same directories. The
fixture has eight (`config`, `lib`, `lib/acme_order`, …, `test/acme_order`);
`lib` and `test` hold no source file directly.

## 3. Options and exit codes

Same contract as every extractor (`schemas/README.md §8`):

```
codegraph-elixir [--src <dir>]… [--out <file>] [--progress auto|plain|none] [--no-progress]
                 [--repo-remote <url> --repo-commit <sha> --repo-root <path> [--repo-provider <p>]]
                 [--deps <dir>] [--trace <file>] [--version] [--help]
```

- `--src` is repeatable and defaults to the current directory; with several
  roots, anchors are relative to their deepest common ancestor, which becomes
  the header's `root`. `--out` defaults to `<current-dir>-codegraph.jsonl`.
- `--deps <dir>` parses dependency sources for their exports only — counts
  change, keys never do (§4). `--trace <file>` (M15c) merges a compiler trace
  made inside the project; it exits **3** (unimplemented) today.
- `stdout` carries nothing but `--help`/`--version`; progress and the
  summary go to `stderr`. Exit codes: `0` ok, `1` failure, `2` usage, `3`
  unimplemented.

## 4. Reading the summary

```
✓ parse      23 files, 1 unparsed  0.0s
✓ deps       0 modules' exports  0.0s
✓ entities   183 entities  0.0s
✓ whitelist  28 modules  0.0s
✓ edges      178 edges  0.0s
✓ trace      none  0.0s
✓ stubs      29 stubs  0.0s
✓ write      415 records  0.0s
unparsed (skipped): lib/acme_order/legacy/broken.ex: line 4: syntax error before: 'end'
RESOLUTION SUMMARY
  references      : 224
  resolved        : 180 (external: 58) + kernel: 25 (the language, never an edge)
  dropped         : 33 (dynamic_dispatch 5, field_unbound 5, local_injected 14, map_access 8, throw_dynamic 1)
  resolution rate : 91.5%
  imports         : 31 (alias 19, import 4, require 1, use 7; external: 11)
  files           : 23 (.ex 19, .exs 4; unparsed: 1)
  entities        : 212 (stubs: 27 — <otp> 20, <deps> 7)
  edges           : 178 (access 28, import 29, interfaceImplementation 7, invocation 61, reference 49, throws 4); self-edges dropped: 2, dynamic module names dropped: 0
  duplicates      : 0 same-keyed declarations re-keyed, 0 module names declared in more than one file (the first in file order is the import target)
  unclosable      : 0 edges dropped (an endpoint no entity declares)
wrote model.jsonl
```

`references` are the sites the walker read. `resolved` are the ones that
became an edge — to a corpus entity, or to a stub (`external`); a call to
the language itself (`length/1`, `+/2`, `case`) is `kernel`, resolved and
never an edge. Everything else is `dropped` under its reason, each a stated
ceiling of the baseline:

| reason | what it is |
|---|---|
| `local_injected` | a local call in a module that `use`s a foreign module — `field :sku, :string` under `use Ecto.Schema`, `assert` under `use ExUnit.Case`: the name was injected by a macro the parser cannot see. `--trace` (M15c) recovers these |
| `local_unbound` | a local call that binds to nothing at all |
| `ambiguous_import` | two foreign imports could each provide the name |
| `remote_unbound` | `M.f/n` on a corpus module that declares no `f/n` — injected, or a typo |
| `otp_unknown` / `deps_unknown` | a call the OTP table, or the `--deps` exports, say does not exist |
| `dynamic_dispatch` | `apply/3`, `mod.f()` through a variable, a `GenServer.call(pid, …)` |
| `map_access` | `m.field` on a variable — a runtime map access, not a struct field |
| `field_unbound` | `%M{k: …}` where the corpus module M declares no field `k` (Ecto-injected); a field of a stub struct is an `access` naming it, never dropped |
| `prefix_alias` | an `alias` of a namespace prefix no module declares |
| `handler_unbound` | a `GenServer.call(M, …)` on a corpus M that defines no handler |

`unparsed` names every file the parser rejected; `duplicates` every re-keyed
same-name declaration; `unclosable` must be zero (a non-zero count names an
id-scheme gap, and the edge was dropped rather than written dangling).

### `--deps <dir>`

```bash
./bin/codegraph-elixir --src lib --deps deps --out model.jsonl
```

reads every `deps/*/lib/**/*.ex` for its **exports only**: `import Ecto.Query`
then binds `from/2` as a fact, a call into a dependency that exports the
function counts as resolved, and one it does not export is dropped as
`deps_unknown`. No entity is emitted from `deps/` and keys never change — a
dependency stays a stub below `<deps>`.

### `--trace <file>`: the compiler as the second reader

Everything above is read from source, before macro expansion. What a
`use`d macro injects — a Phoenix router's routes, an Ecto schema's fields,
the `assert` of `use ExUnit.Case`, a `__struct__/1` — exists only after the
compiler expands it, and the parser counts those sites as `local_injected`.
When the project compiles, the compiler can be the second reader:

```bash
cd ~/src/some-app
mix codegraph.trace --out codegraph-trace.jsonl        # mix compile --force under a tracer
codegraph-elixir --src . --trace codegraph-trace.jsonl --out model.jsonl
```

`mix codegraph.trace` needs the task on the code path: add
`{:codegraph_elixir, "~> 0.1", only: :dev, runtime: false}` to the project's
deps, or point the VM at a compiled checkout without touching `mix.exs`:

```bash
ERL_FLAGS="-pa <codegraph>/extractors/elixir/_build/dev/lib/codegraph_elixir/ebin" mix codegraph.trace
```

The trace is JSONL: a header naming the Elixir version and the project root,
then one event per resolved call or struct expansion — file, line, the
caller (module, or module + function/arity), the callee (module, name,
arity). The extractor merges it AFTER its own pass: an event whose site the
baseline already wrote is the same fact (`known`); a new one becomes an edge
with provenance **`generated`**, resolved through the same rules (a stub for
an external callee); a call to a function the module does not declare in
source (`__struct__/1`, an injected `greet/1`) has no entity to land on and
is counted as `injected`; a call bound to Kernel is `kernel`. Keys never
come from the trace, so a model with and without it has the same entities,
and every `declared` edge stays exactly as it was:

```
  trace           : 16797 events — 5896 generated edges added, 4140 already in the model, 6174 kernel, 36 to injected definitions (no entity), 64 outside the corpus or its declarations, 487 unresolvable
```

`--explain-dropped` prints every dropped site (`dropped <reason>: file:line
name`) — the listing an audit reads to see what the parser lost and where.

## 5. Feeding the result to codegraph

```bash
./bin/codegraph validate model.jsonl
./bin/codegraph analyze model.jsonl --report deps
./bin/codegraph serve model.jsonl
```

The module layer is the **file**; a `defmodule` is a type below it, so the
city draws one building per module in a district per directory, and an
import of an external module folds to `<otp>` or `<deps>`.

## 6. Same bytes everywhere

Two runs over one unchanged corpus write the same bytes — from the escript
and from `mix test`, on Linux, macOS and Windows, with LF or CRLF sources.
`test.sh --elixir` and the `elixir-test` CI job `cmp` the escript's output
against the committed snapshot; run from the repository root with the
relative `--src fixtures/elixir/src`, since the typed path is the header's
`root`.
