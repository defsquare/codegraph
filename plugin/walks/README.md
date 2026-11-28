# Shipped walks

Three `codegraph.walk/1` definitions, each a question `codegraph walk --walk FILE`
asks of the units it selects, with claims the engine checks on receipt: an
`anchor` must be a line the prompt showed, and the line must hold the name it
mentions, or the item is dropped and counted (`checks.dropped`). A walk calls
a model provider and costs money: run `--estimate` first, and the step that
uses one asks for a yes. `codegraph insights MODEL --claims` lists what was
kept, per entity, as claims, never as facts.

| File | Asks | Selects | Run with |
|---|---|---|---|
| `entry-residue.json` | what calls an operation nothing calls and no rule classifies, with the line that shows it | `entry:unclassified`, operations | a stack table or boundaries file: `--boundaries references/stacks/spring.json` |
| `outbound-systems.json` | which system an operation that crosses the boundary reaches, read or write, what goes out or comes back, at which call; its prompts name the member called (`lookup/2 of ets`) | `outbound`, operations | a boundaries file with an `outbound` half: `--boundaries walks/example.boundaries.json` |
| `process-state.json` | the keys of a process's state, each at a line that holds it, and whether the state is a record or a dictionary | Elixir types that `use GenServer` or implement it, by an edge selector | nothing more |

```bash
codegraph walk "$MODEL" --src "$REPO" --walk "${CLAUDE_PLUGIN_ROOT}/walks/entry-residue.json" --boundaries "${CLAUDE_PLUGIN_ROOT}/references/stacks/spring.json" --estimate
codegraph walk "$MODEL" --src "$REPO" --walk "${CLAUDE_PLUGIN_ROOT}/walks/outbound-systems.json" --boundaries "${CLAUDE_PLUGIN_ROOT}/walks/example.boundaries.json" --estimate
codegraph walk "$MODEL" --src "$REPO" --walk "${CLAUDE_PLUGIN_ROOT}/walks/process-state.json" --estimate
codegraph insights "$MODEL" --claims
```

`example.boundaries.json` is a fictional `codegraph.boundaries/1` file for an
Elixir application: ETS as a cache, `Ecto.Repo` as the database. The stack
tables of `references/stacks/` hold inbound rules only, so `outbound-systems`
needs a file like it, written for the code at hand.
