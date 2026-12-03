import type { Profile } from "../profile.js";

/**
 * Elixir profile (PLAN.md §16.2 — the parser-as-library extractor's
 * contract). The module is the FILE, the TypeScript rule verbatim: Elixir has
 * no namespace, so nothing contains a `defmodule` but the file it is written
 * in, and its dotted name is one atom, not a path. A `defmodule` is a `module`
 * kind carrying TType — the module IS the type (a struct is `%Mod{}`, a
 * behaviour is a module, a protocol is a module) — so a city draws one
 * building per `defmodule`. The directories that hold the files are
 * `directory` modules, parents of what is written in them (MM-10, PLAN.md §28).
 *
 * No `inheritance` and no `embedding`: the language has neither, and the
 * absence is the profile's statement about it (the Go and Clojure rule).
 */
export const elixirProfile: Profile = {
  lang: "ex",

  kinds: {
    // A source file, `.ex` or `.exs`. Scripts (`mix.exs`, `config/*.exs`)
    // call at top level, hence the markers. The reserved stub modules
    // `<otp>` and `<deps>` are this kind too, with `isStub: true`.
    // TChildOf: a corpus file's parent is its directory (MM-10); a file at
    // the model root and the reserved stub modules have none.
    file: {
      required: ["TNamed", "TModule", "TWithChildren"],
      optional: ["TChildOf", "TSourceAnchor", "TComment", "TMetrics", "TWithInvocations", "TWithAccesses"],
    },

    // Where a file is written (MM-10): a module holding files and directories,
    // keyed by its path with the disambiguator `dir`. No line, so no anchor and
    // no measure; its one `definedIn` is a file-table row ending in `/`.
    directory: {
      required: ["TNamed", "TModule", "TWithChildren"],
      optional: ["TChildOf"],
    },

    // `defmodule`. TWithImplements when it declares `@behaviour`, is a
    // `defimpl`, or carries `@derive`; TAttachedTo on a `defimpl` block
    // (attached to the type it implements FOR); TComment from `@moduledoc`.
    // A module body is compile-time code (`use X`, `plug :x`, a `for` that
    // defines): its calls and reads are edges FROM the module.
    // A stub module (an external `Enum`, `Ecto.Changeset`) is this kind,
    // `TChildOf` its reserved module, with the lower bound waived as for
    // every stub.
    module: {
      required: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TWithImplements", "TAttachedTo", "TComment", "TMetrics", "TWithInvocations", "TWithAccesses"],
    },

    // `defprotocol`: a module whose `def`s are `callback` children.
    protocol: {
      required: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TMetrics"],
    },

    // `def` / `defp`, every clause folded into ONE entity with arity as the
    // disambiguator. TWithChildren: its parameters carry `parent` (the M6
    // executable-containment rule). TWithLocalVariables is licensed but not
    // emitted in M15 (every match binds — deferred, see the notes).
    function: {
      required: [
        "TNamed",
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TWithLocalVariables", "TComment", "TMetrics"],
    },

    // `defmacro` / `defmacrop`: invocable like a function; what its expansion
    // produces is invisible before compilation.
    macro: {
      required: [
        "TNamed",
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TWithLocalVariables", "TComment", "TMetrics"],
    },

    // `@callback`, `@macrocallback`, a protocol's `def`: a signature with no
    // body — the interface-method analog, so no invocations or accesses.
    callback: {
      required: ["TNamed", "TInvocable", "TWithChildren", "TWithParameters", "TChildOf", "TSourceAnchor"],
      optional: ["TComment"],
    },

    // A `defstruct` / `defexception` key; TWithValue its default.
    field: {
      required: ["TNamed", "TStructural", "TChildOf", "TSourceAnchor"],
      optional: ["TWithValue", "TComment"],
    },

    // `@name value` for a non-reserved module attribute — the module
    // constant. Its value may name modules (references) and read other
    // attributes (accesses).
    attribute: {
      required: ["TNamed", "TStructural", "TChildOf", "TSourceAnchor"],
      optional: ["TWithValue", "TWithAccesses", "TWithInvocations", "TComment"],
    },

    // One per position of the folded function. TNamed from the first clause
    // that names the position (`_`-prefixed and bare `_` excluded);
    // TWithValue a `\\` default.
    parameter: {
      required: ["TStructural", "TChildOf"],
      optional: ["TNamed", "TSourceAnchor", "TWithValue"],
    },
  },

  // extraction.ex `close`: no merge, one edge per occurrence.
  edgeMultiplicity: "repeat",
  edges: ["import", "interfaceImplementation", "invocation", "access", "reference", "throws"],

  notes: [
    "The module is the file (the TypeScript rule): `TModule.definedIn` has exactly one entry, and every entity's module is the file it is written in. A `defmodule` is a `module` entity, child of its file, carrying TType — the module IS the type in Elixir (a struct is `%Mod{}`, a behaviour and a protocol are modules, `@spec f :: Mod.t()`). Nesting (`defmodule Inner` inside `defmodule Outer`) defines `Outer.Inner` as a second child of the file and aliases `Inner` inside `Outer`: it is an alias, not a containment. The file is written in a directory (MM-10, contract 1.4.0): every directory between the model root and a non-stub corpus file, whether or not it holds a file directly, is a `directory` module keyed by its path with the disambiguator `dir` (`ex:lib%2Facme_order#dir`), named by its path from the root (`lib/acme_order`), `definedIn` its one file-table row, the path ending with `/` (`lib/acme_order/`), and the `parent` of the files and directories written directly in it. The root is the common root of the `--src` roots, the one every file key is already a path from, and is itself none: a file or directory directly under it (`mix.exs`) has no `parent`, and `--src lib` and `--src .` give different directory sets. Read off the corpus files' paths, never off a name. A directory holds no keyed entity: a `defmodule` keeps its file as its parent. The reserved stub modules `<otp>` and `<deps>` stay flat, and nothing `--deps` reads is corpus, so no directory comes from a dependency.",
    "Key components are percent-encoded: `/`, `#` and `%` in every path segment and name, and `.` inside a module atom (`Acme%2EOrder`), because `.` is the nesting separator inside a symbol (`Acme%2EOrder.total`). Relying on the rule that alias segments start uppercase while function names do not would make raw dots injective for `defmodule A.B` and fail for `defmodule :\"a.b\"`, which is legal; the encoding is injective by construction, and the entity's `name` is the atom as written.",
    "Arity is identity: `f/1` and `f/2` are unrelated functions, so a `function`, `macro` or `callback` always carries its arity as the disambiguator (`total#1`). `def f(a, b \\\\ 1)` declares `f/1` and `f/2` and is ONE entity, `f#2`, to which a call `f(x)` resolves; every clause of one `f/2` is folded into that entity, anchored from the first clause's line to the last clause's `end`. `signature` is `name/arity`.",
    "No `inheritance` edge kind and no `embedding`: Elixir has neither class inheritance nor embedding. `interfaceImplementation` is emitted `declared` for `@behaviour B` and for `defimpl P, for: T` (an edge T -> P anchored at the block), and `generated` for `@derive P`, whose expansion the language itself defines (`Protocol.derive/3`).",
    "`defimpl P, for: T` is a named module on the BEAM (`P.T`, the compiler's own name): it is a `module` entity keyed by that name in the file where the block is written, `attachedTo` T — the containment-versus-attachment split of the Clojure `implBlock`, with the name Elixir gives it. `defimpl` written inside `defmodule T` with no `for:` implements for T.",
    "Corpus membership is a whitelist of the `defmodule`s under the roots, never a name-prefix test. Every other module is a stub `module` entity below one of two reserved stub modules: `<otp>` for a module the BEAM ships (Elixir's standard library and Erlang/OTP, decided by a module and export table embedded in the extractor at build time from the building toolchain — `Enum` and `:ets` side by side, one VM; the built-in protocol targets `Any`, `BitString`, `Function`, `PID`, `Port`, `Reference`, `Tuple` included), and `<deps>` for a module the roots do not declare and the table does not know (a dependency, whichever one: with no `deps/` read, the model cannot say which). Keys therefore never depend on what is checked out beside the corpus. A stub has no members (the C# fold): a call to `Enum.map/2` is an `invocation` of the stub module `<otp>/Enum` that names the member `map/2` (MM-6), and a field of an external struct is never an entity: it is an `access` to the stub module naming the field. An `alias` of a namespace PREFIX no module declares (`alias Plausible.Stats.SQL` then `SQL.Expression`) is dropped and counted as `prefix_alias`, never stubbed.",
    "`alias`, `import`, `require` and `use` are one `import` edge kind, file -> the target: another corpus file when the target is declared under the roots, else the stub `module` below `<otp>` or `<deps>`. Folded to the module layer by the analyzer, an external import reads as a dependency on the reserved module — the honest statement that the model does not know which dependency provides it. The four forms are counted separately on stderr; the edge itself does not say which was written. A form written inside a function body applies to that body alone and is still an edge from the file.",
    "`use X` is defined by the language as `require X` followed by `X.__using__(opts)` at compile time: it yields the `import` edge AND a `declared` invocation of `X.__using__#1`. What `__using__` injects — a `@behaviour`, imports, definitions — does not exist before expansion: it is absent from the baseline and every local call it would have bound is dropped and counted as `local-unbound` on stderr (a Phoenix router's routes, an Ecto schema's fields, a `plug` pipeline). The `--trace` enrichment recovers those as `generated`.",
    "A local call `f(a, b)` resolves in this order: a `def`/`defp`/`defmacro` of the enclosing module with that name and arity (defaults folded); an explicit `import M` that exports it (a corpus M, the OTP table, or the `--deps` exports), most recent import first; Kernel / Kernel.SpecialForms unless `import Kernel, except:` removed it — and a Kernel binding is the LANGUAGE, resolved but never an edge (`length/1`, `+/2`, the `to_string/1` of a string interpolation), counted as `kernel` on stderr; the SOLE foreign `import M` whose exports are unknown (a stub below `<deps>`, counted) — unless the module `use`s a foreign module whose `__using__` may have injected the name, when nothing honest can be said and the site is dropped as `local_injected`; two or more candidates: `ambiguous_import`; none: `local_unbound`. A remote call `M.f/n` on a corpus M that declares no `f/n` (an injected definition, a typo) is dropped as `remote_unbound`.",
    "Dynamic dispatch is reported, never guessed. A call to a corpus protocol function `P.f(x)` is an `invocation` with provenance `dynamic-candidate` whose candidates are every corpus `defimpl` of P's `f`; `GenServer.call(Server, msg)` / `GenServer.cast(Server, msg)` with `Server` a statically named corpus module (`__MODULE__` or an alias) is, beside the invocation of `<otp>/GenServer`, a `dynamic-candidate` invocation of that module's clause-folded `handle_call/3` / `handle_cast/2` — the one message-passing form that is statically honest, because the server is named in the source; a server the module does not define a handler for is dropped as `handler_unbound`. Any other first argument (a pid, a registered name, a variable), `apply/3`, `mod.f()` through a variable, `Module.concat`, `Code.eval_*` and `send/2` are dropped and counted as `dynamic-dispatch`.",
    "Higher-order use (`&M.f/2`, `&f/2`, `&M.f(&1, x)`) yields a `reference` edge to the function, never an `invocation`: the call happens elsewhere. A module atom in argument position (`children = [MyWorker, {Registry, keys: :unique}]`) is a `reference` to the module — how a supervision tree surfaces. `%M{…}` in an expression or a pattern is a `reference` to M (struct expansion) and each named key an `access` to `M.<key>` (`isRead` in a pattern, `isWrite` in a construction or update) — the only static field access Elixir has; `s.name` is a runtime map access, dropped and counted. `@attr` read in a body is an `access` to the `attribute`.",
    "`raise M`, `raise M, msg` and `reraise M, …` are `throws` edges to M (`RuntimeError` below `<otp>` for `raise \"text\"`); `throw` and `exit` are not exceptions and yield nothing. `@spec`, `@type`, `@typep` and `@opaque` yield `reference` edges to every named remote type's module; `@type` is not an entity. `@moduledoc` and `@doc` are the entity's `comments`, as is the `#` comment block written directly above a definition.",
    "A `defdelegate f(a), to: M, as: :g` is a `function` with one `declared` invocation of `M.g#1`: the delegation is written. `defp` and `def` are one kind — the metamodel has no visibility — and `private: true` rides as a pass-through key the container contract tolerates; `defaults: n` says how many lower arities a default-carrying head also declares.",
    "A module body is compile-time code: `use X`, `plug :x`, `schema \"t\" do field … end`, an `if Mix.env() == :test do def … end` — its calls and reads are edges FROM the `module` entity (hence the optional `TWithInvocations`/`TWithAccesses` on the kind), the calls injected macros would bind being counted rather than guessed. A module attribute's value owns the edges it writes (the narrowest declared owner): `@table :ets.new(…)` invokes from the `attribute`, `@names [Acme.A, Acme.B]` references from it, `@limit @max * 2` reads from it. A reserved attribute (`@moduledoc`, `@doc`, `@spec`, `@impl`, `@enforce_keys`, …) is metadata, never an entity; a redefined attribute keeps its first definition (accumulating attributes are written many times) and the rest are counted.",
    "Locals are deferred: `TWithLocalVariables` is licensed on invocables and not emitted in M15. Every match binds, so a local per `=` would multiply entities by ten for no edge the analyzer reads today; the trait stays licensed so adding them needs no profile change.",
    "Blind spots, stated: definitions a `use`d macro injects and the locals that call them; callback implementations as edges (`handle_call/3` under `@behaviour GenServer` — the analyzer recovers \"implements callback\" from `interfaceImplementation` plus name/arity, as it does for Java overrides); message passing beyond the `__MODULE__` form; process topology at runtime (`Registry`, `:via` tuples, dynamic supervisors); `.erl` files in a mixed corpus (an Erlang profile is its own phase). A file `Code.string_to_quoted/2` rejects (a syntax error, invalid UTF-8) is skipped and counted as `unparsed`; its `file` record is still written, with no entities.",
    "The `--trace` enrichment: `mix codegraph.trace` recompiles a project that COMPILES under a compilation tracer and writes every call the compiler resolved after macro expansion (remote, local, imported, macros, struct expansions) with its site and caller; the extractor merges the file after its own pass. An event the baseline already wrote at the same site is the same fact; a new one is an edge with provenance `generated`, resolved through the same rules (an external callee lands on its stub module); a call to a function the module does not declare in source (`__struct__/1`, an injected `greet/1`) has no entity to land on and is counted as `injected`, never invented; a Kernel binding is `kernel`. Keys never come from the trace — a model with and without it has the same entities, and every `declared` edge stays as it was. Phoenix (205 files): 16 797 events, 5 895 generated edges added to 14 314 declared ones.",
    "Kernel.SpecialForms are variadic (`for`, `try`, `with`, `case` take any number of arguments) and are matched by name alone; `x :: size(8)` inside a binary is a specifier, not a call. A repeated name in one head (`def f(mode, mode)` pins the second) names one position only; the other is keyed by ordinal.",
    "Audit (M15c, every model `validate`-clean and byte-identical to core's encoder, no `deps/` read): elixir-lang/elixir `lib` (557 files, 27 061 entities / 78 564 edges, 17 s) resolves 80.8 % of 164 123 sites (52 140 Kernel), the rest counted — 30 629 `local_injected` (its own tests' `assert`/`test` under `use ExUnit.Case`, `use MixTest.Case`), 2 659 map accesses, 736 dynamic dispatches, 460 remote calls to injected definitions; phoenixframework/phoenix (205 files, 5 828 / 14 314, 2.3 s) 76.7 % (6 616 injected, 1 900 map accesses); plausible/analytics (1 256 files, 16 369 / 43 661, 5 s) 58.2 % (46 793 injected — `use PlausibleWeb, :controller`, Ecto schemas, ExUnit; 14 401 map accesses). The injected share IS the macro ceiling the trace exists for: on Phoenix, `mix xref graph` (148 file-level compile and runtime edges) is witnessed 147 times by the baseline alone (the miss is a module reached only through `Code.ensure_loaded?`), and the trace adds 5 895 `generated` edges.",
    "Measures (TMetrics, METAMODEL.md §3.8): `sloc` on the file, every module and every invocable — lines of its own span that are neither blank nor comment-only, a comment being what the compiler's own parser reports as one: every non-blank line a heredoc, a sigil or a multi-line string spans is code, a `#` inside one included; `cyclomatic` on invocables: 1 + clause heads beyond the first + `case`/`cond`/`with`/`receive`/`try` clauses beyond the first + `if`/`unless` + `and`/`or`/`&&`/`||` + `rescue`/`catch` clauses. A nested `fn` contributes to its enclosing invocable: an anonymous function is not an entity.",
    "The metrics pass (`codegraph-metrics`, PLAN.md §18): big-code-analysis opens one space per `def` clause, so a function of several clauses is joined by containment and carries the charged keys only (cognitive, exits, ABC) — no `lloc`, Halstead or `mi`, which do not add up over clauses. `defprotocol` and `defimpl` bodies, `defguard` and `defdelegate` have no space and carry none of the pass's keys. The join's witness (`sloc` = big-code-analysis's `ploc`) cannot hold over a heredoc: big-code-analysis leaves a heredoc's text lines out of `ploc`, which METAMODEL's `sloc` counts (Phoenix's `mix_app_path`: `sloc` 19, `ploc` 13).",
    "MM-6 (an edge's `member`, contract 1.1.0; the header says 1.4.0 since directories, MM-10): an `invocation`, `access` or `reference` to a stub names the member its site writes, as `name/arity` with the arity the site really has — arity is identity on the BEAM. A remote call `M.f(a, b)`, a macro `Logger.info(msg)` and an Erlang call `:ets.lookup(t, k)` name `f/2`, `info/1`, `lookup/2`; a pipe counts its left side (`x |> Enum.map(f)` is `map/2`); a capture `&M.f/2` or `&M.f(&1, x)` is a `reference` naming `f/2`; a local call an `import` of the stub provides (`config :app, k: v` under `import Config`) names `config/2`; `use M` is the invocation of `__using__/1`; `defdelegate f(a), to: M, as: :g` names `g/1`; a remote type in a typespec (`String.t()`) is a `reference` naming `t/0`; a `--trace` edge names its call the same way. A field of a stub struct — `%Ecto.Changeset{valid?: v}` in a pattern, `%M{s | k: v}` in an update, `%M{k: v}` in a construction — is one `access` to the stub module per field written, naming the field as written, with no arity (`valid?`): `isRead` in a pattern, `isWrite` otherwise, as for a corpus struct. So `:ets.lookup` and `:ets.insert` on one table are two edges, a read and a write told apart. No member: a module written as a value (`{Registry, keys: :unique}`, `children = [Mod]`), an `import` edge, a `throws` or `interfaceImplementation` edge, and every edge to a corpus entity, which already points at the member. `codegraph validate` on the fixture prints `members named: 37 of 42 edges to stubs` — the 5 are 3 modules written as values and 2 `%Ecto.Changeset{…}` struct references, whose fields are the named accesses.",
    "MM-7 and MM-8 (contract 1.2.0) are not emitted by this language's extractor yet: no entity carries `typeExpr` (the type as written, a tree beside `declaredType`), the profile licenses `TWithReceiver` on no kind, and no `access` carries a `receiver`. Their absence here says nothing — not \"no written type\", not \"no receiver\" (PLAN.md §26.10).",
  ],

  lexicon: {
    // The Elixir syntax reference, Reserved words: the 15 words no variable, function or module
    // may be named.
    keywords: [
      "true", "false", "nil", "when", "and", "or", "not", "in", "fn", "do", "end", "catch",
      "rescue", "after", "else",
    ],
    // The compiler's callbacks and reflection, the OTP behaviours' callbacks (`GenServer`,
    // `Supervisor`), `String.Chars` and `Inspect`, and the module attributes the compiler reads,
    // spelled as the extractor names attributes (`@moduledoc`).
    conventional: [
      "__using__", "__before_compile__", "__after_compile__", "__after_verify__",
      "__on_definition__", "__struct__", "__info__", "__deriving__", "__impl__", "__protocol__",
      "start_link", "child_spec", "init", "handle_call", "handle_cast", "handle_info",
      "handle_continue", "terminate", "code_change", "format_status", "to_string", "inspect",
      "@moduledoc", "@doc", "@typedoc", "@spec", "@type", "@typep", "@opaque", "@callback",
      "@macrocallback", "@optional_callbacks", "@impl", "@behaviour", "@derive", "@enforce_keys",
      "@external_resource", "@compile", "@deprecated", "@dialyzer", "@on_load", "@vsn",
      "@before_compile", "@after_compile", "@after_verify", "@on_definition", "@nifs",
      "@fallback_to_any", "@file",
    ],
    technical: [
      "attrs", "behaviour", "changeset", "conn", "ecto", "ets", "gen", "live", "mix", "otp",
      "phoenix", "pid", "plug", "schema", "server", "socket", "sup", "supervisor", "web",
    ],
    fileKinds: ["file"],
    // A directory's name is a path too, with no extension to drop.
    qualified: { file: "/", module: ".", protocol: ".", directory: "/" },
  },
};
