# `fixtures/scenarios` — the corpus written for `@codegraph/scenarios`

A small TypeScript corpus (13 files) whose entry point `complete_order` holds
every case the targets of PLAN.md §32.3 must get right, and, with
`ship_order` and three hand-written documents, every case of the join
(§32.4). It is not a program and does not need to type-check: it is read by
the extractor, never built or run.

```bash
pnpm -r build
./bin/codegraph-typescript --src fixtures/scenarios/src --out fixtures/scenarios/expected/model.jsonl
./bin/codegraph scenarios targets fixtures/scenarios/expected/model.jsonl \
  --boundaries fixtures/scenarios/boundaries.json --entry complete_order --exclude 'file:test/**'
./bin/codegraph scenarios join fixtures/scenarios/expected/model.jsonl \
  --boundaries fixtures/scenarios/boundaries.json --entry complete_order --exclude 'file:test/**' \
  --refusals fixtures/scenarios/refusals.json --twin fixtures/scenarios/twin.json
```

Run the extractor from the repository root with that relative `--src`: the
typed path is the header's `root`. `boundaries.json` classifies every
operation declared through `defineOperation` as an inbound request (BD-13's
declarations) and files the DOM's `Storage` as a database, so
`localStorage.getItem` is the repository's read.

## The flow of `complete_order`

```
handle (app/routes.ts:11)              raises UNAUTHORIZED, INPUT_INVALID
└─ complete (app/service.ts)           raises INPUT_INVALID under two ifs
   ├─ load (infra/repository.ts)       reads Storage: what it calls is below storage
   │  └─ hydrate (infra/mapper.ts)     raises CORRUPT_ROW
   │     └─ Money.of                   raises AMOUNT_NEGATIVE (below storage here)
   ├─ missing          under `order === undefined`     raises NotFound under nothing
   ├─ Order.complete   under `input.force !== true`    raises ORDER_ALREADY_COMPLETED
   ├─ Money.of  ×2     from the request, lines 32 and 33
   └─ Notifier.send → Mailer.send (dispatch)           raises MAIL_REJECTED
                    → FakeNotifier.send (test/, excluded) raises FAKE_REFUSAL
```

| Rule | What it pins |
|---|---|
| `INPUT_INVALID` in `complete` | a rule under two constructs: the inner is its own condition, the outer goes to `outer`; the code is also raised in the handler, so a code selects two rules |
| `NotFound` in `missing` | a site written under nothing (no `own`, no code) reached by a call written under a condition (`outer`) |
| `ORDER_ALREADY_COMPLETED` | a call step's condition in `outer`, in the calling operation's file |
| `AMOUNT_NEGATIVE` | met first below storage, then from the request: a target with its request path; two request-side calls (`entered` 2) |
| `MAIL_REJECTED` | a path through a dispatch candidate: the target is marked `candidate` |
| `CORRUPT_ROW` | `stored`: refused when a selector names it, counted when none does |
| `cancel_order` | two entries declare this name: `--entry cancel_order` is refused, listing both |
| `ORDER_NOT_FOUND` in `ship_order` (`shipping/routes.ts`) | the one rule of a second entry, added for the join; its file sorts after every other, so the rules above keep their numbers (it is rule 10) |

Numbered by file and line, the rules of `complete_order` are 1, 2, 4, 5, 6, 7,
8 (and 9, stored); the walk meets them as 1, 2, 5, 4, 7, 6, 8.

## The join (docs/scenarios.md, SC-10 to SC-14)

Three hand-written documents, in the fixture's own vocabulary:

- **`twin.json`**: the part of a twin document the join reads. `complete_order`
  and `ship_order` are bound to commands (`ship_order` names its handler, since
  two operations handle `ShipOrder`), `cancel_order` is `unbound`, and
  `get_order` is a read no entry of the corpus declares. Its other keys are
  there to be ignored.
- **`refusals.json`**: a `codegraph.refusals/1` document, as the synthesis is
  to write it (M32c): per command, the operation that handles it and every
  refusal trying the command can answer with, its code already resolved.
- **`readings.json`**: a `codegraph.readings/1` document, as explain's prompt 3
  would answer, from which the tests build a store and the lowered model (the
  join's first source): the handler of `complete_order` handles
  `CompleteOrder`, with one precondition on the line of `UNAUTHORIZED`'s raise
  and one with no line; `complete` and `Order.complete` keep preconditions on
  the lines of rules 5 and 7.

| Refusal (`refusals.json`) | What it pins for `complete_order` |
|---|---|
| `signedIn`, `UNAUTHORIZED` | rule 1 joins by code |
| `noteIsShort`, `INPUT_INVALID` | rules 2 and 5 both join it, and `shared-code` names the two sites; `CancelOrder` carries the code too and is never joined |
| `notCompleted` and the `not-in-state` refusal, both `ORDER_ALREADY_COMPLETED` | one code, two refusals: rule 7 joins both |
| `notNegative`, `AMOUNT_NEGATIVE`, stated in `Money` | joined, and printed with where the model states it |
| `ORDER_NOT_FOUND`, stated in `Order` | `model-only`: `complete_order` answers `NotFound` with no code (rule 4: `no-model-rule`) |
| `wholeRecord`, `CORRUPT_ROW` | carried by the stored rule 9 alone: not `model-only` |
| `hasAddress`, `MAIL_REJECTED`, under `NotifyCustomer` | rule 8's code is another command's: `no-model-rule`, naming that command |

For `ship_order`, rule 10 (`ORDER_NOT_FOUND`) joins the `not-found` refusal
`ShipOrder`'s handler `ship` states in `Order`, and not `CompleteOrder`'s.
