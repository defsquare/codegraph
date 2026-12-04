---
name: behaviour
description: Extract what a codebase does when the outside calls it, with codegraph. Finds the architecture style and the frameworks, then every entry point (route, handler, listener, job, command), the systems the code calls out to, the data structures and operations, the ordered flow of calls behind each entry point, and the business rules met on the way — each with its file and line — and builds one page a person can browse, entry by entry, with a sequence diagram. Use for "what are the entry points and what does each do", "extract the business rules", "show me the call flow behind this endpoint", "give me a sequence diagram of this use case", "what does this system talk to", "document the behaviour of this codebase", or before writing test scenarios for an existing system. Free and deterministic up to the last step; the one step that asks a model for the rules a graph cannot state is announced and waits for a yes.
argument-hint: "<path-to-repository> [--entry ID]"
---

# Behaviour: every entry point, its flow, its rules

**The question.** What reacts to the outside, in what order does each
reaction call the code, where can it refuse, what data does it take and
touch, and which other systems does it reach?

**Arguments:** `$ARGUMENTS` — the repository's path, and optionally
`--entry ID` to work on one entry point.

**Cost.** Steps 1 to 6 are free and deterministic: no model call, nothing
leaves the machine. Step 7 calls a model provider and costs money: its
estimate is free and comes first, and nothing is sent without a yes
(`${CLAUDE_PLUGIN_ROOT}/references/consent.md`).

**The person holds, at the end:** `behaviour.html`, one page to browse; the
files it was built from; and the list of what was not found.

In the commands below `$REPO` is the repository's absolute path, `$WS` is
`$REPO/.codegraph`, `$ROOT` is a source root's short name (`main`), `$MODEL`
is `$WS/$ROOT.jsonl`. Everything this skill writes goes to `$WS/behaviour/`.

## What you hold to

1. **A fact, an inference and a model's claim are never mixed.** A call, a
   raise site, a crossing and a structure are facts of the graph, each with a
   file and a line. A call that goes through an interface reaches a
   *candidate* implementation. A rule a model wrote is a claim, kept only when
   its line holds the name it cites. Read
   `${CLAUDE_PLUGIN_ROOT}/references/evidence.md` before the first finding.
2. **A command that fails is reported, not replaced.** Never a script of your
   own, never another tool: an answer obtained that way cannot be checked.
3. **You run nothing of the project**, install nothing, and write only inside
   `$WS`. Read a saved result with your file tool or the command's own table.
4. **Zero rows is "this rule found none"**, never "there are none". Say what
   the tool cannot see for this language
   (`${CLAUDE_PLUGIN_ROOT}/references/capabilities.md`).

Begin every command with the line that puts the tools on the path:

```bash
[ -n "${CODEGRAPH_HOME:-}" ] && PATH="$CODEGRAPH_HOME/bin:$PATH"
```

## 1. The model: present, and of this commit

Read `$WS/discovery.json`. No workspace: read
`${CLAUDE_PLUGIN_ROOT}/skills/discover/SKILL.md` and do its section 1
(preflight) and the workspace creation of its section 3, without the intake
questions. No model for a main root: run the **Extract** commands of
`${CLAUDE_PLUGIN_ROOT}/skills/discover-1-structure/SKILL.md` for it.

A model is extracted from a **source root**, never from the repository root:
a model of the root holds build output, vendored copies and every worktree.
Compare the commit the state records for the model with `HEAD`:

```bash
git -C "$REPO" rev-parse HEAD
git -C "$REPO" diff --stat "$COMMIT" HEAD -- "$SRC"
```

`$COMMIT` is `corpus.commit` of the state and `$SRC` the root's path in the
repository. Any file of the root changed: the model is stale; extract again
(it is free and takes seconds) and say so. Then `mkdir -p "$WS/behaviour"`.

**Test code.** Where tests sit beside the code (`*.test.ts`, `*_test.py`,
`__fakes__/`), they are in the model, and a test double answers a call through
an interface. Find the patterns from the file list, confirm them with the
person in one line, and pass each as `--exclude 'file:PATTERN'` wherever a
command below takes it. Say which patterns you used: they are part of every
result.

## 2. Style and stack

```bash
cp "${CLAUDE_PLUGIN_ROOT}/queries/external-modules.sql" "$WS/queries/07-external-modules.sql"
codegraph query "$MODEL" --file "$WS/queries/07-external-modules.sql" --all --json > "$WS/queries/07-external-modules.json"
cp "${CLAUDE_PLUGIN_ROOT}/queries/supertypes.sql" "$WS/queries/10-supertypes.sql"
codegraph query "$MODEL" --file "$WS/queries/10-supertypes.sql" --json > "$WS/queries/10-supertypes.json"
codegraph analyze "$MODEL" --report deps --level module --internal-only --json > "$WS/behaviour/deps.json"
codegraph analyze "$MODEL" --report cycles --level module --internal-only --json > "$WS/behaviour/cycles.json"
```

Read them in this order, and say each reading is yours (`derived`):

- **The stack** is the external modules the code references most, the
  language's own library left out: the web framework, the persistence, the
  messaging, the validation. Name each with its reference count.
- **The style** is read from which way the module dependencies point. Group
  the modules by their top directories and look at the edges between groups:
  one group nothing of the code's own is imported by and that imports the
  others is the **outside** (routes, controllers); one that imports nothing of
  the others is the **core** (domain); one that only the composition root
  imports, and that implements types the core declares, is **driven
  infrastructure**. All three: ports and adapters (hexagonal, clean). A strict
  top-down chain: layered. Groups cut by business word, each with its own
  small stack: modular or vertical slices. Cycles between groups: say which,
  and that the style is not held.
- **How handlers are wired** decides step 3: by an annotation or a supertype
  (Spring, NestJS, ASP.NET, Rails), by a naming convention (Phoenix), or **by
  value** — a function passed to a registration call (`app.get(path, fn)`:
  Hono, Express, Fastify, minimal APIs) or placed in an object handed to a
  helper of the code's own.

## 3. Entry points and exits: the boundaries file

`$WS/behaviour/boundaries.json` is a `codegraph.boundaries/1` file
(https://codegraph.biz/docs/reference/boundaries/) you write with your file
tool: an inbound half, an outbound half.

- **Inbound.** Read `${CLAUDE_PLUGIN_ROOT}/references/stacks.md`. Start from
  the stack table of the framework when one fits. For handlers wired by
  value, start from `${CLAUDE_PLUGIN_ROOT}/references/boundaries/hono.json`
  or write its shape: a `registrations` rule per target and member, then a
  `declarations` rule per helper of the code's own that is handed a handler.
  Every name you add on your own reading is a guess: list them.
- **Outbound.** One `types` or `modules` rule per system the stack of step 2
  shows, with its kind — `database`, `cache`, `broker`, `filesystem`,
  `object storage`, `http api`, `mail`, `other service` — and `effects` for
  the members that read or write.

```bash
codegraph analyze "$MODEL" --report entrypoints --boundaries "$WS/behaviour/boundaries.json" --json > "$WS/behaviour/entrypoints.json"
codegraph analyze "$MODEL" --report outbound --boundaries "$WS/behaviour/boundaries.json" --json > "$WS/behaviour/outbound.json"
```

Show the entry points by kind and by rule, three a person will recognise
with their route, and the five busiest rows no rule classifies. A rule that
counts zero rows found nothing: say which. A route the person names that is
not in the list is usually a handler wrapped in a helper: add the helper to
`declarations`. Show the
crossings by system, apart in two groups: **infrastructure** the system owns
(`database`, `cache`, `broker`, `filesystem`, `object storage`) and
**external systems** it depends on (`http api`, `mail`, `other service`).
The second group is the list of what a test must stand in for.

Ask: are these the entry points; is a system missing. A yes or a correction
is a `said` finding, and a correction edits the file and runs both again.

## 4. Data and operations

```bash
codegraph dataop "$MODEL" --boundaries "$WS/behaviour/boundaries.json" --out "$WS/behaviour/model.dataop" 2> "$WS/behaviour/dataop.summary.txt"
```

Read the summary file whole: how many operations are marked `entry`, how
many types are `opaque`, how many edges were not declared and why. Show one
entry operation and the struct of its first parameter as the text prints
them. An `opaque` type is a type this language's table cannot say yet: it is
a limit of the tool, said as one.

## 5. Flows

```bash
codegraph analyze "$MODEL" --report flow --boundaries "$WS/behaviour/boundaries.json" --from entries --via dispatch --json > "$WS/behaviour/flows.json"
codegraph analyze "$MODEL" --report flow --boundaries "$WS/behaviour/boundaries.json" --from entries --via facts --json > "$WS/behaviour/flows-facts.json"
```

Add the `--exclude` patterns of step 1 to both. A flow is the ordered steps
behind one entry point: a **call** (which nests the callee's steps), a
**raise** (an error, with what the site writes and the condition it sits
under), an **exit** (a crossing to a system of step 3).

- `--via facts` stops at an interface: it is the lower bound, what is
  written. `--via dispatch` continues into every implementation of the same
  name below it: the upper bound. A step reached that way says so. Where one
  interface has one implementation outside the tests, the two agree in
  practice; where it has several, say that the flow shows candidates.
- For one entry point, print it as text and read it with the person:

```bash
codegraph analyze "$MODEL" --report flow --boundaries "$WS/behaviour/boundaries.json" --from "$ENTRY" --via dispatch --max-depth 4
```

`$ENTRY` is an entry point's id, pasted from `entrypoints.json` between
single quotes.

## 6. Rules the graph states

A raise step is a rule, as far as the graph can state one: **refused with**
what the site writes (an error type, and the code or message it is built
with), **when** the conditions it is written under hold, **in** the operation
that holds the site. Read them from `flows.json`; do not open the source to
complete one.

Sort the rules of an entry point in two groups, and say which is which:

- **on the request path**: reached without passing through an operation of
  the driven infrastructure (step 2). The caller's input can trigger them.
- **on stored data**: reached only while an aggregate is rebuilt from what
  storage returned. They guard the data, not the request, and a test of the
  entry point cannot trigger them through its input.

Then say what the graph does not state: an operation whose body branches
(`cyclomatic` above 1) and raises nothing decides something no raise step
shows. Count them, per entry point. They are what step 7 is for.

## 7. Rules a model reads — paid, after a yes

The walk `${CLAUDE_PLUGIN_ROOT}/walks/rules.json` asks, of every operation
within reach of an entry point, which rules it decides itself — guards,
branches, loops, state changes, computations — each with the line that
shows it. It does not ask for the flow: the flow is a fact of step 5. A
claim whose line does not hold the name it cites is dropped on receipt.

```bash
codegraph walk "$MODEL" --src "$REPO/$SRC" --walk "${CLAUDE_PLUGIN_ROOT}/walks/rules.json" --boundaries "$WS/behaviour/boundaries.json" --estimate
```

Add the `--exclude` patterns of step 1. Read
`${CLAUDE_PLUGIN_ROOT}/references/consent.md`, show the estimate per depth,
and ask: which provider, how deep, up to how many dollars. A store of the
walk written before prompt 3 is asked again once: say the estimate's
`reasked:` count, which that yes pays for. Without a
yes, stop here: steps 1 to 6 stand on their own. With one, run the same
command without `--estimate`, with `--max-depth N` and `--max-calls N` as
agreed, and `--yes`. Then:

```bash
codegraph insights "$MODEL" --claims --json > "$WS/behaviour/claims.json"
```

## 8. The page

```bash
codegraph behaviour "$MODEL" --boundaries "$WS/behaviour/boundaries.json" --out "$WS/behaviour/behaviour.json" --html "$WS/behaviour/behaviour.html"
```

Add the `--exclude` patterns of step 1. The page lists the entry points by
kind; each opens on its rules, its flow as a tree and as a sequence diagram,
the structures it names and the systems it reaches; rules and structures
have their own lists. It reads the walk's claims when step 7 ran, and shows
them apart from the facts. Give the path of the file; it is a file, nothing
is served.

## Write, and stop

Append one entry to `$WS/NOTEBOOK.md`, as `evidence.md` lays it out: the
style and the stack (`derived`), the entry points per kind and the rules you
added to the table (`derived`; your guesses in the note), the systems per
group (`declared` where an effect rule names the member), the flows and the
rules per entry point (`declared` on facts, `dynamic-candidate` for what
dispatch adds), the claims of step 7 (`explanation`, with the provider). Each
anchored to a file of `behaviour/`.

Then, in three lines: how many entry points, how many rules on the request
path, which external systems. List what was not found: the rows no rule
classifies, the raise sites no entry point reaches, the operations that
branch and that no model read. They are questions for the team.

If skills named `specy:…` are available, say once that `behaviour.json` is
what a scenario is written from: one per rule on the request path, with the
state that makes its condition hold.
