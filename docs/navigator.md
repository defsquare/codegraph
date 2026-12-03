# The navigator — design record

`codegraph serve model.jsonl` opens a browsable view of a model: a
searchable tree on the left, and for whatever is selected there, the incoming
and outgoing dependencies broken down by what kind of dependency each one is,
which member carries it, and where in the source it was found.

The city answers *what does this codebase look like*. The navigator answers
*what is here, and what exactly depends on what* — the question you cannot ask
a 3D scene. Since the two merged into one page, the city is the navigator's
**City** tab (full-width, no tree), and a building selected there offers
*Open in navigator*: the page resolves the building's entity id against its
own type nodes — `NavNode.id`, carried on types and modules only — and reveals
the match on Navigate with its incoming and outgoing dependencies. The two
artifacts share ids and nothing else; nothing is re-derived in the browser.

---

## NV-1 · Two packages, mirroring the city split

```
@codegraph/navigator     pure computation: CodeGraph -> NavigatorModel -> navigator.json
@codegraph/navigator-ui  a Vite + React app that renders navigator.json and nothing else
```

The frontend gets a precomputed artifact rather than talking to a live
analyzer, for the same reason `viz` does: the analyzer cannot run in a browser
(zod, `node:fs`, the SQLite loader), and re-deriving graph facts in the
renderer is how a picture starts disagreeing with `codegraph analyze`. Every
role, owner, member attribution and coupling number in the UI was computed
once, on the Node side, by the analyzer's own primitives.

The CLI (`codegraph serve`) serves the artifact at `/navigator.json` — and the
laid-out city at `/city.json`, built from the same graph under the same view —
beside the frontend's static bundle (`packages/cli/src/serve.ts`,
`startArtifactServer`, one route per artifact). The frontend embeds the city
through `@codegraph/viz`'s `mountCityView(host)`; `three` stays confined to
that package.

**Which interface it binds** is `--host`, defaulting to `0.0.0.0` — every
interface — so the page opens from another machine without extra ceremony;
`startArtifactServer` takes it as a parameter rather than assuming.

A wildcard bind hands the whole model to anyone who can reach this machine, so
the server states the reach it actually has:

```
codegraph at http://localhost:4177/ (every interface — reachable from other machines) — Ctrl-C to stop.
codegraph at http://localhost:4177/ — Ctrl-C to stop.      # --host 127.0.0.1
```

It never prints `http://0.0.0.0:4177/`: that is a bind address, not one a
browser should be handed. A bad `--host` fails as `EADDRNOTAVAIL`, whose bare
message sends the reader looking at the port, so the failure names the address
and the flag instead. A blank `--host` is a usage error rather than a silent
wildcard, which is what `listen` would otherwise make of it.

## NV-2 · The artifact is index-addressed

`kind: "codegraph.navigator/1"`, no `schemaVersion` — that key marks extractor
output, and this is derived from such a file.

Entity ids never reach the browser. A node is its position in `nodes`, a file
its position in `files`, and every reference — parent, children, roots,
`declaredType`, both ends of a dependency row, the carrying members — is one
of those integers. A reference that cannot be closed onto an index is dropped
and counted in `diagnostics`, mirroring the interchange's own rule that a
dangling reference is unwritable rather than merely reportable.

`nodes` is in preorder: a parent always precedes its children, so the UI's
"reveal this node" walk and its virtualized flattening both hold without a
sort. Children are ordered by (category, name, id), a directory module before
its siblings that are none (a file tree's order; a model without a directory
keeps the old one).

## NV-3 · The tree comes from traits and the model's own parent chain

| tree level | selected by | nested under |
|---|---|---|
| module | `TModule` | nearest ancestor module the MODEL declares |
| type | `TType` | nearest ancestor type, else its containing module |
| operation | `TInvocable` | its containing type (the analyzer's folder walk) |
| attribute | `TStructural` whose parent is a type or module | that type or module |

Never from `kind` strings — those are per-profile (`class`, `struct`, `var`,
`defmethod`) and a navigator that switches on them stops working the day a
tenth language lands. Never by splitting a dotted name either (invariant 7):
`com.acme.order.adapter` sits under `com.acme.order` because the Java
extractor emitted that `parent`, and `java.lang` sits at the root because
nothing said otherwise.

Parameters and locals are deliberately NOT tree nodes. They are not things you
browse to; they are the reason a dependency exists, so they appear as the
`detail` on the row they explain (`parameter #4 (accountLockService)`).

Operations hang FLAT under their type — a lambda written inside a method lands
on the type, exactly as the city's member list does — because the alternative
is a tree whose depth tracks syntactic nesting nobody navigates by.

**Directories** (M27, PLAN §28.4). A directory module (the analyzer's
`isDirectoryModule`: its `definedIn` names a file-table row ending with `/`) is
a `module` node like any other, flagged `isDirectory: true`; a renderer reads
the flag, never `kind`. A module under a directory carries `label`, its path
relative to the nearest directory above it (`order.ts`, `src`; the analyzer's
`labelUnderDirectory`), only when that differs from `name`, which stays the
whole path so search and addressing by `id` are unchanged. A directory's
`metrics` are its row in the import layer folded to the `directory` level at
the directory's own depth (`directoryCoupling`): it is measured with its whole
subtree against the directories at that depth or shallower and the modules
outside every directory. A file module keeps the import graph's row. A
directory owns no dependency row: it carries no edge. `reports.cycles` gains a
third report, `level: "directory"`, over the import layer folded to each
file's own directory, written only when the view keeps at least one directory,
so a model without one gives the artifact it gave before, byte for byte.

## NV-4 · Recovering the role of a `reference` edge

The metamodel has nine edge kinds and **none of them is "type declaration"**.
A parameter's type, a return type, a local variable's type, a field's type, a
generic argument, a cast and an annotation are ALL `reference` edges, and they
are stored on the *member* entity, not on the type:

```
{"t":"e","i":3,"k":10,...,"d":"param:reference","declaredType":152,"parent":2}
{"t":"x","k":5,"f":3,"o":152,"p":0,"anchor":[0,10,10]}    reference: parameter -> String
```

So the role is classified once, in `roles.ts`, from the SOURCE entity:

```
source has TType                          -> typeReference   (generic, cast, annotation)
source in owner.parameters[]              -> parameterType   (+ its ordinal)
source in owner.localVariables[]          -> localVariableType
source has TInvocable, declaredType == to -> returnType
source has TStructural, declaredType == to-> fieldType
otherwise                                 -> typeReference
```

The parameter and local checks come FIRST and read the owner's *ordered*
`parameters[]` / `localVariables[]` arrays. A parameter also carries
`TStructural` and a `declaredType`, so trait checks alone would file it as a
field. The other eight edge kinds map one-to-one, except `access`: a compound
assignment sets `isRead` AND `isWrite`, and yields two rows — a read and a
write, sharing an anchor — rather than a blended third role.

## NV-5 · Owner and member

Both ends of every edge are resolved by walking `parent` to the nearest
type-or-module node. That node is the row's `from`/`to`; the first
operation/attribute passed on the way is its `member`. A parameter's edge
therefore attributes to the operation that declares it, and that operation's
type owns the dependency.

The walk is the analyzer's containment chain, never `parentOf` alone — a
parameter's parent is its method, not the type — and never an id.

An edge whose two ends resolve to the SAME owner is internal cohesion, not a
dependency: it is excluded and counted in `diagnostics.selfDeps`, the same
rule `coupling()` applies to fold self-loops, so the artifact's fan-in and
fan-out agree with `codegraph analyze` row for row.

## NV-6 · What the frontend may and may not import

`navigator-ui` imports `@codegraph/navigator` for **types only**. A value
import pulls navigator → analyzer → core into the browser bundle and the build
fails outright on `createReadStream is not exported by
__vite-browser-external`. That happened once, for one convenience import of
`DEP_ROLES`.

Constants the UI genuinely needs are restated as literals — the artifact
`kind` in `guard.ts`, the role vocabulary in `model/grouping.ts` — and
`guard.test.ts` asserts each equals the package's own, order included, plus
scans `src/` for any non-type import of the package. The rule is stated as a
test because remembering it is what failed.

## NV-7 · Load ceremony, and the two-second rule

Same order as the city viewer: `?src=URL` (loud) → `/navigator.json` (quiet
when absent) → drag & drop or the file picker. The dropped file is the
ARTIFACT, not a `model.jsonl`; the guard refuses anything else naming the
command that produces one.

A missing artifact and a malformed one are different facts and get opposite
treatment. Probing the sibling route when nothing is served raises
`ArtifactUnavailableError` and falls through to the empty state — that is the
ordinary "opened the page with no model" path and must not look like a
failure. Bytes that arrive and are not an artifact raise
`NavigatorLoadError`, which is always shown, on the quiet path too.

One pipeline serves both sources: **read bytes → parse JSON → build indexes**.
A timer starts with it; the progress overlay appears only if two seconds
elapse first, so a fast load never flashes it. The bar is determinate while
bytes stream (the server sends `Content-Length`; that is why
`startArtifactServer` sets it) and names its phase for parse and index, which
are single blocking calls with no honest sub-progress.

Measured on fineract — 103k nodes, 668k dependency rows, a 100 MB artifact:
1.3 s over localhost, so no overlay; throttled to 12 Mbps the overlay appears
at ~2.5 s and counts up to 99.9 MB.

## NV-8 · Why the tree is virtualized and the search is a linear scan

Only the rows in the viewport mount (`react-window`): after scrolling through
103k nodes, 45 row elements exist. The visible-row array is derived from
(roots, expanded, hideExternals) by a pure function in `model/flatten.ts` and
recomputed per toggle — one DFS over visible nodes, not the corpus.

Search is `String.includes` over precomputed lowercase keys, capped at 200
results. No trie, no index: 103k substring tests are milliseconds, and the cap
bounds the DOM long before the scan becomes the cost. The cap is stated in the
UI ("First 200 matches — keep typing to narrow") rather than silently applied.

## NV-9 · What the colours mean

Four meanings carry a hue, and nothing else does: **incoming** (cyan),
**outgoing** (amber), **inference** (violet — any row whose provenance is not
`declared`, so an inference never reads as a fact, CLAUDE.md invariant 2), and
**selection**. A stub is drawn muted and italic rather than in a colour of its
own: it is a degraded fact, not a fifth category.

Every identifier is set in mono so package prefixes align; the chrome around
them is sans, so labels never compete with the code.

## NV-10 · The page on a model with directories

A model whose modules are files (TypeScript today, PLAN §28) can hold
directory modules, flagged `isDirectory` in the artifact. The page reads the
flag, never `kind` or a name, and counts a directory's depth on the tree (one
per directory on the `parent` chain), never off a path. A model without a
directory renders as before: no control below appears.

- **Navigate.** The tree is the directory tree as the model declares it. A
  directory row is marked `D` where a module is marked `M` (a letterform, the
  module's colour); a row under a directory shows the artifact's `label`
  (`order.ts`, `src`), its tooltip and the search keep the whole path. The
  dotted package fold never takes a directory, nor a corpus module at the root
  of such a model (`index.ts` and `index.d.ts` are no package `index`); only
  its externals are still folded, after the corpus's own tree. A directory owns
  no dependency row, and the panel does not gather the rows of the files below
  it (it never gathers a module's types' rows either): it shows the
  directory's fan-in and fan-out, says they are of the files below it against
  its peers at its depth over imports, and points to the Graph tab.
- **Graph.** A third mode, **Directories**, offered only when the model has
  one. The modules rollup carried one step further: each dependency row's
  endpoints go to their module, then to that module's directory at the chosen
  **depth** (1 = under the root; a file written higher up stays in its own
  directory; a module under no directory, a root file or a stub, stands for
  itself), the rows are summed per pair, and the rows inside one node are not
  drawn. The deepest depth is "each file's own directory". It opens at depth 1
  when that shows two directories, else at the smallest depth that does. A
  node is sized by fan-in only for a directory at the drawn depth, the one
  grain its metric is measured at; any other node is drawn at the floor size.
- **Cycles.** The level switch gains **Directories** when the artifact carries
  that report (each file folded to its own directory, over imports).
- **Coupling.** Directories get their own ranking beside modules and types,
  never mixed into the modules': their numbers are of another grain.
- **Vocabulary.** A selected directory shows its own scope (the words of every
  name below it); the breadcrumb climbs through the directory scopes and
  reads each link as its tree row does.
